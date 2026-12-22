<?php

/*
|--------------------------------------------------------------------------
| AI Sales Order: sentence -> draft order
|--------------------------------------------------------------------------
|
| POST JSON: { "text": "Sales order for Sunrise Foods: 4 Air Cooler 50L at 8500, due in 7 days" }
|
| 1. Claude reads the sentence and returns the fields as JSON (party text,
|    items, qty, rate, dates...). It does no arithmetic and invents nothing.
| 2. Each party / item text is matched to your real Tally names
|    (salesdatalatest33, products_table), with the closest alternatives.
| 3. Totals and GST are computed here.
|
| Nothing is saved and nothing goes to Tally. The page shows the draft
| for checking; ai_sales_order_push.php saves and pushes it.
|
|--------------------------------------------------------------------------
*/

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';
require_once __DIR__ . '/ai_sales_order_common.php';

use Anthropic\Client;
use Anthropic\Core\Exceptions\APIConnectionException;
use Anthropic\Core\Exceptions\APIStatusException;

error_reporting(E_ALL);
ini_set('display_errors', 0);
ini_set('max_execution_time', 120);

$user = firebase_require_user();
$cfg = aiSoConfig();
$input = aiSoReadJsonBody();

$text = trim((string)($input["text"] ?? ""));

if ($text === "") {
    sendJson(["success" => false, "message" => "Type what the order is."], 400);
}
if (mb_strlen($text) > 4000) {
    sendJson(["success" => false, "message" => "That is too long for one order. Keep it under 4000 characters."], 400);
}
if (!class_exists(Client::class)) {
    sendJson([
        "success" => false,
        "message" => "The Claude SDK is not installed on the server. Run: composer install (in serverphp).",
    ], 500);
}
if (!getenv("ANTHROPIC_API_KEY")) {
    sendJson(["success" => false, "message" => "ANTHROPIC_API_KEY is not set on the server."], 500);
}


/*
|--------------------------------------------------------------------------
| 1. Ask Claude for the fields
|--------------------------------------------------------------------------
*/

$nullable = fn($type) => ["type" => [$type, "null"]];

$schema = [
    "type" => "object",
    "properties" => [
        "party" => array_merge($nullable("string"), [
            "description" => "Customer name exactly as written in the sentence, or null if none.",
        ]),
        "order_date" => array_merge($nullable("string"), [
            "description" => "Order date as YYYY-MM-DD, only if the sentence gives one.",
        ]),
        "due_date" => array_merge($nullable("string"), [
            "description" => "Delivery / due date as YYYY-MM-DD, only if the sentence gives one (e.g. 'within 7 days').",
        ]),
        "salesman" => $nullable("string"),
        "reference" => array_merge($nullable("string"), [
            "description" => "Customer PO number or reference, if given.",
        ]),
        "narration" => array_merge($nullable("string"), [
            "description" => "Any other instructions for the order (delivery, payment terms), in short.",
        ]),
        "items" => [
            "type" => "array",
            "items" => [
                "type" => "object",
                "properties" => [
                    "name" => ["type" => "string", "description" => "Item name as written."],
                    "qty" => ["type" => "number"],
                    "unit" => array_merge($nullable("string"), [
                        "description" => "Unit only if written (Nos, Mtr, Box, Pcs...).",
                    ]),
                    "rate" => array_merge($nullable("number"), [
                        "description" => "Rate per unit in rupees, before GST. 8.5k = 8500, 1.2 lakh = 120000. Null if not given.",
                    ]),
                    "discount_percent" => $nullable("number"),
                    "gst_percent" => array_merge($nullable("number"), [
                        "description" => "GST % only if written.",
                    ]),
                ],
                "required" => ["name", "qty", "unit", "rate", "discount_percent", "gst_percent"],
                "additionalProperties" => false,
            ],
        ],
        "questions" => [
            "type" => "array",
            "items" => ["type" => "string"],
            "description" => "Short questions about anything unclear or missing. Empty if all clear.",
        ],
    ],
    "required" => ["party", "order_date", "due_date", "salesman", "reference", "narration", "items", "questions"],
    "additionalProperties" => false,
];

$today = date("Y-m-d");

$system = <<<TXT
You read sales order requests for Everest Agencies, an electrical and electronics distributor in Kerala, India.
Staff type orders in English, Malayalam, Manglish or Hinglish, often in short form, or paste a customer's WhatsApp message or PO text.

Extract the order into the JSON schema. Rules:
- Copy the party and item names as written. Do not correct, expand or guess them: the app matches them to the books itself.
- Never invent a quantity, rate, discount or GST that is not in the text. Use null and add a question instead.
- Rates are per unit before GST unless the text says "inclusive"; if it says inclusive, put the rate as given and add a question asking to confirm.
- Indian amounts: 8.5k = 8500, 1 lakh = 100000, 1.5 L = 150000.
- Relative dates are from today, {$today}.
- One entry per item line. Do no totals.
TXT;

try {
    $client = new Client();

    $message = $client->beta->messages->create(
        model: $cfg["model"],
        maxTokens: 4000,
        system: $system,
        messages: [["role" => "user", "content" => $text]],
        outputConfig: [
            "effort" => "low",
            "format" => ["type" => "json_schema", "schema" => $schema],
        ],
        fallbacks: "default",
        betas: ["server-side-fallback-2026-07-01"],
    );
} catch (APIStatusException $e) {
    sendJson(["success" => false, "message" => "AI request failed: " . $e->getMessage()], 502);
} catch (APIConnectionException $e) {
    sendJson(["success" => false, "message" => "Could not reach the AI service: " . $e->getMessage()], 502);
} catch (Throwable $e) {
    sendJson(["success" => false, "message" => "AI error: " . $e->getMessage()], 500);
}

if ($message->stopReason === "refusal") {
    sendJson(["success" => false, "message" => "The AI declined this text. Please rephrase the order."], 422);
}
if ($message->stopReason === "max_tokens") {
    sendJson(["success" => false, "message" => "The order is too long to read in one go. Split it into smaller orders."], 422);
}

$parsed = null;
foreach ($message->content as $block) {
    if ($block->type === "text") {
        $parsed = json_decode($block->text, true);
        break;
    }
}

if (!is_array($parsed) || !isset($parsed["items"]) || !is_array($parsed["items"])) {
    sendJson(["success" => false, "message" => "The AI reply could not be read. Please try again."], 502);
}


/*
|--------------------------------------------------------------------------
| 2. Match names to your books
|--------------------------------------------------------------------------
*/

$master = aiSoMasterDb();

$warnings = [];
$questions = array_values(array_filter(array_map("strval", $parsed["questions"] ?? [])));

$partyText = trim((string)($parsed["party"] ?? ""));
$party = ["text" => $partyText, "name" => "", "gstin" => "", "confidence" => 0, "alternatives" => []];

if ($partyText !== "") {
    $m = aiSoMatchParty($master, $partyText);
    $party["alternatives"] = $m["alternatives"];
    $party["confidence"] = $m["confidence"];
    if ($m["match"]) {
        $party["name"] = $m["match"]["name"];
        $party["gstin"] = (string)($m["match"]["gstin"] ?? "");
    }
    if (!$m["match"]) {
        $warnings[] = "No party like \"$partyText\" found in your ledgers. Pick or type the exact Tally name.";
    } elseif ($m["confidence"] < 0.75) {
        $warnings[] = "Party \"$partyText\" is not a sure match. Check: " . $m["match"]["name"];
    }
} else {
    $warnings[] = "No customer name in the text.";
}

$items = [];
foreach ($parsed["items"] as $raw) {
    $itemText = trim((string)($raw["name"] ?? ""));
    if ($itemText === "") continue;

    $m = aiSoMatchItem($master, $itemText);

    $gstGiven = isset($raw["gst_percent"]) && $raw["gst_percent"] !== null;

    $item = [
        "text" => $itemText,
        "name" => $m["match"]["name"] ?? "",
        "confidence" => $m["confidence"],
        "alternatives" => $m["alternatives"],
        "qty" => (float)($raw["qty"] ?? 0),
        "unit" => (string)($raw["unit"] ?? ""),
        "rate" => isset($raw["rate"]) ? (float)$raw["rate"] : null,
        "discount_percent" => (float)($raw["discount_percent"] ?? 0),
        "gst_percent" => $gstGiven ? (float)$raw["gst_percent"] : $cfg["default_gst"],
        "gst_assumed" => !$gstGiven,
    ];

    if (!$m["match"]) {
        $warnings[] = "No stock item like \"$itemText\" found. Pick or type the exact Tally name.";
    } elseif ($m["confidence"] < 0.75) {
        $warnings[] = "Item \"$itemText\" is not a sure match. Check: " . $m["match"]["name"];
    }
    if ($item["rate"] === null) {
        $warnings[] = "No rate given for \"$itemText\".";
    }
    if ($item["qty"] <= 0) {
        $warnings[] = "No quantity for \"$itemText\".";
    }

    $items[] = $item;
}

if (count($items) === 0) {
    $warnings[] = "No items found in the text.";
}

$master->close();


/*
|--------------------------------------------------------------------------
| 3. Totals
|--------------------------------------------------------------------------
*/

$totals = aiSoComputeTotals(
    array_map(fn($i) => array_merge($i, ["rate" => $i["rate"] ?? 0]), $items),
    aiSoIsInterState($party["gstin"], $cfg["state_code"])
);

$ready = $party["name"] !== ""
    && $party["confidence"] >= 0.75
    && count($items) > 0
    && count(array_filter($items, fn($i) =>
        $i["name"] === "" || $i["confidence"] < 0.75 || $i["rate"] === null || $i["qty"] <= 0
    )) === 0
    && count($questions) === 0;

sendJson([
    "success" => true,
    "draft" => [
        "order_date" => $parsed["order_date"] ?: $today,
        "due_date" => $parsed["due_date"] ?: "",
        "salesman" => (string)($parsed["salesman"] ?? ""),
        "reference" => (string)($parsed["reference"] ?? ""),
        "narration" => (string)($parsed["narration"] ?? ""),
        "party" => $party,
        "items" => $items,
        "sales_ledger" => $cfg["sales_ledger"],
        "godown" => $cfg["godown"],
    ],
    "totals" => $totals,
    "warnings" => $warnings,
    "questions" => $questions,
    "ready" => $ready,
    "settings" => [
        "voucher_type" => $cfg["voucher_type"],
        "add_gst" => $cfg["add_gst"],
        "gst_ledgers" => $totals["inter_state"]
            ? [$cfg["igst_ledger"]]
            : [$cfg["cgst_ledger"], $cfg["sgst_ledger"]],
    ],
]);

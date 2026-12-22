<?php

/*
|--------------------------------------------------------------------------
| AI Sales Order: save the checked draft and create it in Tally
|--------------------------------------------------------------------------
|
| POST JSON, either a new order:
|   { "draft": { ...as returned by ai_sales_order_parse.php, after edits... },
|     "source_text": "the sentence", "mode": "push" | "xml" }
|
| or a retry of an order already saved here:
|   { "id": 12, "mode": "push" }
|
| mode "xml" saves the order and returns the Tally XML without sending it.
|
| Checks before anything reaches Tally:
|   - party and every item exist with that exact name in your books
|   - quantity and rate are above zero
|   - totals recomputed here (the page's numbers are not trusted)
|   - the same order (same party, date and lines) cannot be pushed twice
|   - above AI_SO_NON_ADMIN_LIMIT, only an admin can push
|
|--------------------------------------------------------------------------
*/

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';
require_once __DIR__ . '/ai_sales_order_common.php';

error_reporting(E_ALL);
ini_set('display_errors', 0);
ini_set('max_execution_time', 180);

$user = firebase_require_user();
$cfg = aiSoConfig();
$input = aiSoReadJsonBody();
$mode = ($input["mode"] ?? "push") === "xml" ? "xml" : "push";

$db = aiSoOrderDb();
$master = aiSoMasterDb();


/*
|--------------------------------------------------------------------------
| Load the order: a retry by id, or a new draft
|--------------------------------------------------------------------------
*/

$row = null;

if (!empty($input["id"])) {

    $id = (int)$input["id"];
    $stmt = $db->prepare("SELECT * FROM ai_sales_orders WHERE id = ?");
    $stmt->bind_param("i", $id);
    $stmt->execute();
    $row = $stmt->get_result()->fetch_assoc();
    $stmt->close();

    if (!$row) {
        sendJson(["success" => false, "message" => "Order not found."], 404);
    }
    if ($row["status"] === "pushed" && $mode === "push") {
        sendJson(["success" => false, "message" => "This order is already in Tally as {$row['voucher_no']}."], 409);
    }

    $stored = json_decode($row["items_json"], true) ?: [];
    $order = [
        "order_date" => $row["order_date"],
        "due_date" => $row["due_date"] ?? "",
        "party_name" => $row["party_name"],
        "party_gstin" => $row["party_gstin"] ?? "",
        "salesman" => $row["salesman"] ?? "",
        "reference" => $row["reference"] ?? "",
        "narration" => $row["narration"] ?? "",
        "sales_ledger" => $stored["sales_ledger"] ?? $cfg["sales_ledger"],
        "godown" => $stored["godown"] ?? $cfg["godown"],
        "voucher_no" => $row["voucher_no"],
    ];
    $items = $stored["items"] ?? [];

} else {

    $d = $input["draft"] ?? null;
    if (!is_array($d)) {
        sendJson(["success" => false, "message" => "No order to save."], 400);
    }

    $partyName = trim((string)($d["party"]["name"] ?? $d["party_name"] ?? ""));
    $orderDate = substr(trim((string)($d["order_date"] ?? "")), 0, 10);
    $dueDate = substr(trim((string)($d["due_date"] ?? "")), 0, 10);

    $order = [
        "order_date" => preg_match('/^\d{4}-\d{2}-\d{2}$/', $orderDate) ? $orderDate : date("Y-m-d"),
        "due_date" => preg_match('/^\d{4}-\d{2}-\d{2}$/', $dueDate) ? $dueDate : "",
        "party_name" => $partyName,
        "party_gstin" => "",
        "salesman" => mb_substr(trim((string)($d["salesman"] ?? "")), 0, 100),
        "reference" => mb_substr(trim((string)($d["reference"] ?? "")), 0, 255),
        "narration" => trim((string)($d["narration"] ?? "")),
        "sales_ledger" => trim((string)($d["sales_ledger"] ?? "")) ?: $cfg["sales_ledger"],
        "godown" => trim((string)($d["godown"] ?? $cfg["godown"])),
        "voucher_no" => "",
    ];

    $items = [];
    foreach (($d["items"] ?? []) as $it) {
        $items[] = [
            "name" => trim((string)($it["name"] ?? "")),
            "qty" => (float)($it["qty"] ?? 0),
            "unit" => trim((string)($it["unit"] ?? "")),
            "rate" => (float)($it["rate"] ?? 0),
            "discount_percent" => max(0, min(100, (float)($it["discount_percent"] ?? 0))),
            "gst_percent" => max(0, min(28, (float)($it["gst_percent"] ?? 0))),
        ];
    }
}


/*
|--------------------------------------------------------------------------
| Validate against the books
|--------------------------------------------------------------------------
*/

$errors = [];

if ($order["party_name"] === "") {
    $errors[] = "Choose the party.";
} else {
    $stmt = $master->prepare(
        "SELECT `Ledger.\$_PartyGSTIN` AS gstin FROM `salesdatalatest33` WHERE `PartyLedgerName` = ? LIMIT 1"
    );
    $stmt->bind_param("s", $order["party_name"]);
    $stmt->execute();
    $p = $stmt->get_result()->fetch_assoc();
    $stmt->close();

    if (!$p) {
        $errors[] = "Party \"{$order['party_name']}\" is not in your ledgers. Pick it from the list.";
    } else {
        $order["party_gstin"] = trim((string)($p["gstin"] ?? ""));
    }
}

if (count($items) === 0) {
    $errors[] = "Add at least one item.";
}

foreach ($items as $i => $it) {
    $n = $i + 1;
    if ($it["name"] === "" || !aiSoExists($master, "`products_table`", "`name`", $it["name"])) {
        $errors[] = "Line $n: \"{$it['name']}\" is not a stock item in your books.";
    }
    if ($it["qty"] <= 0) $errors[] = "Line $n: quantity must be more than 0.";
    if ($it["rate"] <= 0) $errors[] = "Line $n: rate must be more than 0.";
}

$master->close();

if ($errors) {
    sendJson(["success" => false, "message" => implode(" ", $errors), "errors" => $errors], 422);
}

$totals = aiSoComputeTotals($items, aiSoIsInterState($order["party_gstin"], $cfg["state_code"]));

if (
    $mode === "push"
    && $cfg["non_admin_limit"] > 0
    && $totals["grand_total"] > $cfg["non_admin_limit"]
    && !$user["is_admin"]
) {
    sendJson([
        "success" => false,
        "message" => "Orders above ₹" . number_format($cfg["non_admin_limit"]) . " need an admin to push to Tally. It has not been sent.",
    ], 403);
}


/*
|--------------------------------------------------------------------------
| Save (new orders only). The fingerprint blocks the same order twice.
|--------------------------------------------------------------------------
*/

if (!$row) {

    $fpLines = array_map(
        fn($it) => mb_strtolower($it["name"]) . "|" . $it["qty"] . "|" . $it["rate"] . "|" . $it["discount_percent"],
        $items
    );
    sort($fpLines);
    $fingerprint = hash("sha256", mb_strtolower($order["party_name"]) . "#" . $order["order_date"] . "#" . implode(";", $fpLines));

    $stmt = $db->prepare("SELECT * FROM ai_sales_orders WHERE fingerprint = ?");
    $stmt->bind_param("s", $fingerprint);
    $stmt->execute();
    $existing = $stmt->get_result()->fetch_assoc();
    $stmt->close();

    if ($existing && $existing["status"] === "pushed") {
        sendJson([
            "success" => false,
            "duplicate" => true,
            "id" => (int)$existing["id"],
            "message" => "The same order is already in Tally as {$existing['voucher_no']}. It was not sent again.",
        ], 409);
    }

    $stored = json_encode([
        "items" => $items,
        "sales_ledger" => $order["sales_ledger"],
        "godown" => $order["godown"],
    ], JSON_UNESCAPED_UNICODE);

    $sourceText = mb_substr((string)($input["source_text"] ?? ""), 0, 4000);
    $dueOrNull = $order["due_date"] !== "" ? $order["due_date"] : null;

    if ($existing) {
        // Saved earlier but not in Tally yet: update it and try again.
        $row = $existing;
        $stmt = $db->prepare("
            UPDATE ai_sales_orders
            SET due_date = ?, party_gstin = ?, salesman = ?, reference = ?, narration = ?, items_json = ?,
                taxable_total = ?, gst_total = ?, grand_total = ?
            WHERE id = ?
        ");
        $stmt->bind_param(
            "ssssssdddi",
            $dueOrNull, $order["party_gstin"], $order["salesman"], $order["reference"], $order["narration"], $stored,
            $totals["taxable_total"], $totals["gst_total"], $totals["grand_total"], $row["id"]
        );
        $stmt->execute();
        $stmt->close();
    } else {
        $stmt = $db->prepare("
            INSERT INTO ai_sales_orders
            (order_date, due_date, party_name, party_gstin, salesman, reference, narration, items_json,
             taxable_total, gst_total, grand_total, source_text, fingerprint, status, created_by, created_uid)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'saved', ?, ?)
        ");
        $stmt->bind_param(
            "ssssssssdddssss",
            $order["order_date"], $dueOrNull, $order["party_name"], $order["party_gstin"], $order["salesman"],
            $order["reference"], $order["narration"], $stored,
            $totals["taxable_total"], $totals["gst_total"], $totals["grand_total"],
            $sourceText, $fingerprint, $user["name"], $user["uid"]
        );
        $stmt->execute();
        $newId = $stmt->insert_id;
        $stmt->close();

        $voucherNo = "AI-SO/" . $newId;
        $upd = $db->prepare("UPDATE ai_sales_orders SET voucher_no = ? WHERE id = ?");
        $upd->bind_param("si", $voucherNo, $newId);
        $upd->execute();
        $upd->close();

        // Also list it on the existing Pending Orders page.
        $lines = implode(", ", array_map(fn($it) => $it["qty"] . " x " . $it["name"], $items));
        $soNarration = "$voucherNo (AI): $lines" . ($order["narration"] !== "" ? " | " . $order["narration"] : "");
        $soStatus = "Pending";
        $so = $db->prepare("INSERT INTO sales_orders (order_date, party_name, salesman, status, narration) VALUES (?, ?, ?, ?, ?)");
        if ($so) {
            $so->bind_param("sssss", $order["order_date"], $order["party_name"], $order["salesman"], $soStatus, $soNarration);
            $so->execute();
            $so->close();
        }

        $row = ["id" => $newId, "voucher_no" => $voucherNo];
    }

    $order["voucher_no"] = $row["voucher_no"];
}

$orderId = (int)$row["id"];


/*
|--------------------------------------------------------------------------
| Build the Tally voucher and send it
|--------------------------------------------------------------------------
*/

$xml = aiSoVoucherEnvelope(aiSoBuildVoucherXml($order, $totals, $cfg), $tallyCompany);

if ($mode === "xml") {
    sendJson([
        "success" => true,
        "mode" => "xml",
        "id" => $orderId,
        "voucher_no" => $order["voucher_no"],
        "totals" => $totals,
        "xml" => $xml,
    ]);
}

$tally = sendToTally($tallyUrl, $xml);

// sendToTally counts ALTERED too; a new voucher must be CREATED.
$created = $tally["ok"] && $tally["created"] > 0;

if ($created) {
    $stmt = $db->prepare("
        UPDATE ai_sales_orders
        SET status = 'pushed', tally_pushed_at = NOW(), tally_error = NULL, tally_response = ?
        WHERE id = ?
    ");
    $stmt->bind_param("si", $tally["raw"], $orderId);
} else {
    $err = $tally["error"] ?: "Tally did not create the order.";
    // The shared Tally helper words its fallback for ledgers; say it for orders.
    if (str_starts_with($err, "Tally did not alter the ledger")) {
        $err = "Tally did not create the Sales Order. Check that the company is open in Tally and the voucher type, "
            . "sales ledger and GST ledger names exist.";
    }
    $stmt = $db->prepare("UPDATE ai_sales_orders SET status = 'error', tally_error = ?, tally_response = ? WHERE id = ?");
    $stmt->bind_param("ssi", $err, $tally["raw"], $orderId);
}
$stmt->execute();
$stmt->close();
$db->close();

sendJson([
    "success" => $created,
    "mode" => "push",
    "id" => $orderId,
    "voucher_no" => $order["voucher_no"],
    "totals" => $totals,
    "message" => $created
        ? "Sales Order {$order['voucher_no']} created in Tally."
        : ($err ?? "Tally did not create the order."),
    "tally_response" => $created ? null : $tally["raw"],
], $created ? 200 : 502);

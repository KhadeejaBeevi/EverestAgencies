<?php
/**
 * read_lr.php
 *
 * Reads a photo of a Lorry Receipt (LR) and returns the details needed to
 * autofill the "Add LR" form on the Lorry Receipt page.
 *
 * Works for any transporter's LR format (JEYEM, Alleppey Parcel Service,
 * VRL, ...), including photos that are rotated or taken at an angle, by
 * sending the image to Claude's vision model and asking for a fixed JSON shape.
 *
 * Request : POST multipart/form-data, field "lrImage" (JPEG / PNG / WEBP / GIF)
 * Response: { status: "success", data: { ...fields... } }
 *           { status: "error",   message: "..." }
 *
 * Setup (server):
 *   1. composer install           (project root; installs anthropic-ai/sdk)
 *   2. Provide the Anthropic API key, either
 *        - environment variable ANTHROPIC_API_KEY, or
 *        - serverphp/anthropic_key.php containing:  <?php return 'sk-ant-...';
 *          (this file is git-ignored; never commit the key)
 */

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/../vendor/autoload.php';

use Anthropic\Client;

header("Content-Type: application/json");

set_time_limit(120);

function respondError(string $message, int $code = 400): void
{
    http_response_code($code);
    echo json_encode(["status" => "error", "message" => $message]);
    exit();
}

// ================= CHECK IMAGE =================

if (!isset($_FILES['lrImage']) || $_FILES['lrImage']['error'] !== UPLOAD_ERR_OK) {
    respondError("No image uploaded");
}

$tmpPath = $_FILES['lrImage']['tmp_name'];

// The API accepts images up to 5 MB. The page shrinks photos before upload,
// so this only trips if someone posts a huge file directly.
if (filesize($tmpPath) > 5 * 1024 * 1024) {
    respondError("Image is too large (max 5 MB)");
}

$imageInfo = @getimagesize($tmpPath);
$allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

if ($imageInfo === false || !in_array($imageInfo['mime'], $allowedTypes, true)) {
    respondError("Invalid image. Use a JPG or PNG photo of the LR.");
}

$mediaType = $imageInfo['mime'];
$imageData = base64_encode(file_get_contents($tmpPath));

// ================= API KEY =================

$apiKey = getenv('ANTHROPIC_API_KEY') ?: '';

if ($apiKey === '' && file_exists(__DIR__ . '/anthropic_key.php')) {
    $apiKey = (string) (include __DIR__ . '/anthropic_key.php');
}

if ($apiKey === '') {
    respondError("LR reading is not configured on the server (missing Anthropic API key)", 500);
}

// ================= PROMPT =================

// Keep these in sync with transporterOptions in src/pages/Sales/LorryReceipt.jsx
$knownTransporters = [
    "APS",
    "Professional Courier",
    "DTDC",
    "VRL",
    "Blue Dart",
    "TTC Cargo",
    "Jayem Courier",
    "Bullet Cargo",
];

$transporterList = implode(", ", $knownTransporters);

$instructions = <<<TXT
This photo is a Lorry Receipt (LR / consignment note / parcel booking slip) from an
Indian transport or courier company. The photo may be rotated, sideways or upside
down, and some LRs are faint dot-matrix prints. Read it carefully.

Our company is EVEREST AGENCIES (Chidambaram Chambers, D. I. Road, Cochin,
GSTIN 32AALFE1209Q1ZC). It appears on the LR either as the consignor (sender) or
the consignee (receiver). Abbreviations such as CNOR = consignor and CNEE = consignee.

Extract these fields. Use an empty string when a field is not on the LR or you
cannot read it with confidence; never guess.

- transporter_name: the transport company that issued the LR. If it is one of
  these known transporters, return exactly that spelling: {$transporterList}.
  JEYEM / Jeyem Express / Jeyem Express Cargo = "Jayem Courier".
  Otherwise return the company name in Title Case without "Pvt Ltd" / "LLP"
  (for example "Alleppey Parcel Service").
- lr_number: the LR / invoice / consignment number exactly as printed
  (for example "JEC3949343" or "T5AM1738502A").
- lr_date: the booking date in YYYY-MM-DD. Indian LRs write dates day-first,
  so 12-11-2026 is 12 November 2026 and 12-Nov-26 is 2026-11-12.
- lr_type: "OutGoing LR" if Everest Agencies is the consignor/sender,
  "InComing LR" if Everest Agencies is the consignee/receiver.
- party_name: the OTHER party (the consignee for an outgoing LR, the consignor
  for an incoming LR). Company or person name only: no phone number, address,
  GSTIN or slashes. Title Case.
- destination: the destination station / town the goods are booked TO, as a
  place name in Title Case without PIN code or branch code
  (for example "Pathirappally", "Vadavathoor", "Trivandrum", "Kottarakkara").
- origin: the station the goods are booked FROM, same style.
- delivery_terms: "Godown Delivery" or "Door Delivery" only if the LR says so
  (for example "GODOWN DELIVERY" or "DOOR DELIVERY"), else "".
- payment_status: "Paid" if the freight is marked PAID / prepaid,
  "Not Paid" if marked TO PAY / TOPAY, else "".
- freight_amount: the total / net / bill amount charged by the transporter as
  digits only (for example "500" or "228.00"), else "".
- number_of_articles: the total number of packages / articles as digits, else "".
- goods_value: the declared value of goods as digits, else "".
- invoice_number: our bill / invoice number written on the LR, else "".
TXT;

$fields = [
    "transporter_name",
    "lr_number",
    "lr_date",
    "lr_type",
    "party_name",
    "destination",
    "origin",
    "delivery_terms",
    "payment_status",
    "freight_amount",
    "number_of_articles",
    "goods_value",
    "invoice_number",
];

$properties = [];
foreach ($fields as $field) {
    $properties[$field] = ['type' => 'string'];
}
$properties['lr_type'] = ['type' => 'string', 'enum' => ['OutGoing LR', 'InComing LR', '']];
$properties['delivery_terms'] = ['type' => 'string', 'enum' => ['Godown Delivery', 'Door Delivery', '']];
$properties['payment_status'] = ['type' => 'string', 'enum' => ['Paid', 'Not Paid', '']];

// ================= CALL CLAUDE =================

try {
    $client = new Client(apiKey: $apiKey);

    $message = $client->beta->messages->create(
        model: 'claude-opus-5-5',
        maxTokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        // If the model declines the request, retry on its default fallback model.
        fallbacks: 'default',
        outputConfig: [
            'effort' => 'low',
            'format' => [
                'type' => 'json_schema',
                'schema' => [
                    'type' => 'object',
                    'properties' => $properties,
                    'required' => $fields,
                    'additionalProperties' => false,
                ],
            ],
        ],
        messages: [
            [
                'role' => 'user',
                'content' => [
                    [
                        'type' => 'image',
                        'source' => [
                            'type' => 'base64',
                            'mediaType' => $mediaType,
                            'data' => $imageData,
                        ],
                    ],
                    ['type' => 'text', 'text' => $instructions],
                ],
            ],
        ],
    );
} catch (\Throwable $e) {
    error_log("read_lr.php: " . $e->getMessage());
    respondError("Could not read the LR right now. Please try again or fill the form manually.", 502);
}

if ($message->stopReason === 'refusal') {
    respondError("Could not read this image. Please fill the form manually.", 422);
}

$json = null;
foreach ($message->content as $block) {
    if ($block->type === 'text') {
        $json = json_decode($block->text, true);
        break;
    }
}

if (!is_array($json)) {
    respondError("Could not read the LR. Please try a clearer photo.", 422);
}

// ================= CLEAN UP =================

$data = [];
foreach ($fields as $field) {
    $data[$field] = trim((string) ($json[$field] ?? ''));
}

// Only pass a date the <input type="date"> can take.
$date = DateTime::createFromFormat('!Y-m-d', $data['lr_date']);
if (!$date || $date->format('Y-m-d') !== $data['lr_date']) {
    $data['lr_date'] = '';
}

echo json_encode([
    "status" => "success",
    "data" => $data,
]);

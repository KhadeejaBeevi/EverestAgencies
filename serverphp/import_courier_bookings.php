<?php
// Saves Professional Courier bookings read from the courier's Excel.
// The browser reads the Excel and posts:
//   { "fileName": "...", "rows": [ { bookingDate, cnoteNo, consigneeName,
//     consigneeAddress, destination, pieces, weightGms, courierCharge, gst,
//     totalAmount }, ... ] }
// A C.Note number already saved is updated (its tracking status is kept).
// Only special users (see courier_schema.php) may import.

require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/courier_schema.php';
header("Content-Type: application/json");

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['success' => false, 'message' => 'Use POST']);
    exit;
}

$user = courier_require_special_user();

$data = json_decode(file_get_contents('php://input'), true);
$rows = $data['rows'] ?? null;

if (!is_array($rows) || count($rows) === 0) {
    echo json_encode(['success' => false, 'message' => 'No rows to import']);
    exit;
}
if (count($rows) > 5000) {
    echo json_encode(['success' => false, 'message' => 'Too many rows in one file (max 5000)']);
    exit;
}

$conn = db_connect("tally_db");
if ($conn->connect_error) {
    echo json_encode(['success' => false, 'message' => 'DB connection failed']);
    exit;
}
$conn->set_charset('utf8mb4');

ensureCourierBookingsTable($conn);

$courier    = 'Professional Courier';
$sourceFile = mb_substr(trim((string)($data['fileName'] ?? '')), 0, 150);
$importedBy = mb_substr($user['name'] ?: $user['email'], 0, 150);
$now        = date('Y-m-d H:i:s');

$stmt = $conn->prepare(
    "INSERT INTO courier_bookings
        (courier_name, booking_date, cnote_no, consignee_name, consignee_address,
         destination, pieces, weight_gms, courier_charge, gst, total_amount,
         source_file, imported_by, imported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
        booking_date = VALUES(booking_date),
        consignee_name = VALUES(consignee_name),
        consignee_address = VALUES(consignee_address),
        destination = VALUES(destination),
        pieces = VALUES(pieces),
        weight_gms = VALUES(weight_gms),
        courier_charge = VALUES(courier_charge),
        gst = VALUES(gst),
        total_amount = VALUES(total_amount),
        source_file = VALUES(source_file),
        imported_by = VALUES(imported_by),
        imported_at = VALUES(imported_at)"
);

$clean = fn($v, $len) => mb_substr(trim(preg_replace('/\s+/', ' ', (string)($v ?? ''))), 0, $len);
$num   = fn($v) => is_numeric($v) ? (float)$v : 0.0;

$inserted = 0;
$updated = 0;
$skipped = [];

$conn->begin_transaction();

foreach ($rows as $i => $row) {
    $cnote = strtoupper($clean($row['cnoteNo'] ?? '', 40));
    $date  = (string)($row['bookingDate'] ?? '');

    if ($cnote === '') {
        $skipped[] = "Row " . ($i + 1) . ": no C.Note number";
        continue;
    }
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        $date = null;
    }

    $name    = $clean($row['consigneeName'] ?? '', 150);
    $address = $clean($row['consigneeAddress'] ?? '', 255);
    $dest    = $clean($row['destination'] ?? '', 120);
    $pieces  = (int)$num($row['pieces'] ?? 0);
    $weight  = $num($row['weightGms'] ?? 0);
    $charge  = $num($row['courierCharge'] ?? 0);
    $gst     = $num($row['gst'] ?? 0);
    $total   = $num($row['totalAmount'] ?? 0);

    $stmt->bind_param(
        "ssssssiddddsss",
        $courier, $date, $cnote, $name, $address, $dest,
        $pieces, $weight, $charge, $gst, $total,
        $sourceFile, $importedBy, $now
    );

    if (!$stmt->execute()) {
        $conn->rollback();
        echo json_encode(['success' => false, 'message' => 'Save failed at ' . $cnote . ': ' . $stmt->error]);
        exit;
    }

    // MySQL reports 1 for a new row, 2 for an updated one, 0 for no change.
    if ($stmt->affected_rows === 1) {
        $inserted++;
    } else {
        $updated++;
    }
}

$conn->commit();
$stmt->close();
$conn->close();

echo json_encode([
    'success' => true,
    'inserted' => $inserted,
    'updated' => $updated,
    'skipped' => $skipped
]);

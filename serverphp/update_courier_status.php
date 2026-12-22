<?php
// Sets the tracking status of one courier booking.
// POST { id, status, deliveredOn (YYYY-MM-DD, optional), remarks (optional) }
// Any logged-in user may update the status.

require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/courier_schema.php';
header("Content-Type: application/json");

$user = courier_require_user();

$data = json_decode(file_get_contents('php://input'), true) ?: [];

$allowedStatus = ['Booked', 'In Transit', 'Out for Delivery', 'Delivered', 'Returned', 'Lost'];

$id      = (int)($data['id'] ?? 0);
$status  = (string)($data['status'] ?? '');
$on      = (string)($data['deliveredOn'] ?? '');
$remarks = mb_substr(trim((string)($data['remarks'] ?? '')), 0, 255);

if ($id <= 0 || !in_array($status, $allowedStatus, true)) {
    echo json_encode(['success' => false, 'message' => 'Invalid booking or status']);
    exit;
}

if ($status !== 'Delivered') {
    $on = null;
} elseif (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $on)) {
    $on = date('Y-m-d');
}

$conn = db_connect("tally_db");
if ($conn->connect_error) {
    echo json_encode(['success' => false, 'message' => 'DB connection failed']);
    exit;
}
$conn->set_charset('utf8mb4');

ensureCourierBookingsTable($conn);

$by  = mb_substr($user['name'] ?: $user['email'], 0, 150);
$now = date('Y-m-d H:i:s');

$stmt = $conn->prepare(
    "UPDATE courier_bookings
     SET status = ?, delivered_on = ?, remarks = ?, status_updated_by = ?, status_updated_at = ?
     WHERE id = ?"
);
$stmt->bind_param("sssssi", $status, $on, $remarks, $by, $now, $id);

echo json_encode(
    $stmt->execute()
        ? ['success' => true]
        : ['success' => false, 'message' => $stmt->error]
);

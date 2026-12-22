<?php
// Deletes one courier booking (e.g. a wrong import). Special users only.
// POST { id }

require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/courier_schema.php';
header("Content-Type: application/json");

courier_require_special_user();

$data = json_decode(file_get_contents('php://input'), true) ?: [];
$id = (int)($data['id'] ?? 0);

if ($id <= 0) {
    echo json_encode(['success' => false, 'message' => 'Invalid booking']);
    exit;
}

$conn = db_connect("tally_db");
if ($conn->connect_error) {
    echo json_encode(['success' => false, 'message' => 'DB connection failed']);
    exit;
}

ensureCourierBookingsTable($conn);

$stmt = $conn->prepare("DELETE FROM courier_bookings WHERE id = ?");
$stmt->bind_param("i", $id);

echo json_encode(
    $stmt->execute()
        ? ['success' => true]
        : ['success' => false, 'message' => $stmt->error]
);

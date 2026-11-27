<?php
require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/solar_lead_access.php';
header("Access-Control-Allow-Origin: *");
header("Content-Type: application/json");

$conn = db_connect("tally_db");

$lead_id = (int)($_GET['lead_id'] ?? 0);

ensure_solar_assign_columns($conn);
solar_require_lead_access($conn, firebase_require_user(), $lead_id);

$stmt = $conn->prepare(
    "SELECT * FROM solar_lead_notes WHERE lead_id = ? ORDER BY id DESC"
);
$stmt->bind_param("i", $lead_id);
$stmt->execute();
$result = $stmt->get_result();

$notes = [];

while($row = $result->fetch_assoc()) {

    $notes[] = $row;

}

echo json_encode($notes);

?>
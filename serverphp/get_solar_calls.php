<?php
// Solar calls for one date (Solar New Leads > "Calls by Date").
// GET ?date=YYYY-MM-DD  (default: today)
// Returns every note whose note_date is that date, with the lead's details.
require_once __DIR__ . '/api_auth.php';
header("Access-Control-Allow-Origin: *");
header("Content-Type: application/json");

$conn = new mysqli("localhost", "root", "", "tally_db");

if ($conn->connect_error) {
    echo json_encode(["success" => false, "message" => "DB Connection Failed"]);
    exit;
}

$conn->set_charset("utf8mb4");

$date = $_GET['date'] ?? date('Y-m-d');

if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
    echo json_encode(["success" => false, "message" => "Invalid date"]);
    exit;
}

$stmt = $conn->prepare(
    "SELECT n.id, n.lead_id, n.note, n.added_by, n.note_date,
            n.followup_date, n.followup_time, n.call_status,
            l.company_name, l.contact_no, l.address, l.decision_maker,
            l.lead_type
     FROM solar_lead_notes n
     LEFT JOIN solar_new_leads l ON l.id = n.lead_id
     WHERE n.note_date = ?
     ORDER BY n.id DESC"
);

$stmt->bind_param("s", $date);
$stmt->execute();

$result = $stmt->get_result();
$calls = [];

while ($row = $result->fetch_assoc()) {
    $calls[] = $row;
}

echo json_encode(["success" => true, "date" => $date, "data" => $calls]);

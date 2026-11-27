<?php
require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/solar_lead_access.php';
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Headers: *");
header("Access-Control-Allow-Methods: POST");
header("Content-Type: application/json");

$conn = db_connect("tally_db");

$data = json_decode(
    file_get_contents("php://input"),
    true
);

$note_id = (int)($data['note_id'] ?? 0);

// The note's lead must be one this user may work on.
$find = $conn->prepare("SELECT lead_id FROM solar_lead_notes WHERE id = ?");
$find->bind_param("i", $note_id);
$find->execute();
$noteRow = $find->get_result()->fetch_assoc();

if (!$noteRow) {
    solar_deny("Note not found.", 404);
}

ensure_solar_assign_columns($conn);
solar_require_lead_access($conn, firebase_require_user(), (int)$noteRow['lead_id']);

$stmt = $conn->prepare(
    "DELETE FROM solar_lead_notes WHERE id=?"
);

$stmt->bind_param("i", $note_id);

if ($stmt->execute()) {
    echo json_encode([
        "success" => true
    ]);
} else {
    echo json_encode([
        "success" => false
    ]);
}
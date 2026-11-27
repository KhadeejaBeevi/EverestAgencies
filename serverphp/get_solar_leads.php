<?php
require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/solar_lead_access.php';
header("Access-Control-Allow-Origin: *");
header("Content-Type: application/json");

$conn = db_connect("tally_db");

if ($conn->connect_error) {

    die(
        json_encode([
            "status" => "error",
            "message" => "DB Connection Failed"
        ])
    );

}

$user = firebase_require_user();

$conn->set_charset("utf8mb4");
ensure_solar_assign_columns($conn);

// Admin sees every lead; members only the leads assigned to them.
if ($user["is_admin"]) {
    $result = $conn->query("SELECT * FROM solar_new_leads ORDER BY id DESC");
} else {
    $stmt = $conn->prepare(
        "SELECT * FROM solar_new_leads WHERE assigned_uid = ? ORDER BY id DESC"
    );
    $stmt->bind_param("s", $user["uid"]);
    $stmt->execute();
    $result = $stmt->get_result();
}

$data = [];

while ($row = $result->fetch_assoc()) {

    $data[] = $row;

}

echo json_encode($data);
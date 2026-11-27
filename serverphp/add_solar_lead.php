<?php
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/solar_lead_source_column.php';
require_once __DIR__ . '/solar_lead_access.php';
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Headers: Content-Type");
header("Access-Control-Allow-Methods: POST");
header("Content-Type: application/json");

$conn = new mysqli(
    "localhost",
    "root",
    "",
    "tally_db"
);

$conn->set_charset("utf8mb4");

ensure_solar_source_column($conn);
ensure_solar_assign_columns($conn);

$user = firebase_require_user();

$data = json_decode(file_get_contents("php://input"), true);

$company_name = $data['company_name'] ?? '';
$address = $data['address'] ?? '';
$decision_maker = $data['decision_maker'] ?? '';
$contact_no = $data['contact_no'] ?? '';
$group_name = $data['group_name'] ?? '';
$sales_coordinator = $data['sales_coordinator'] ?? '';
$field_executive = $data['field_executive'] ?? '';
$lead_type = $data['lead_type'] ?? '';
$source = $data['source'] ?? '';

$stmt = $conn->prepare(
    "INSERT INTO solar_new_leads
    (
      company_name,
      address,
      decision_maker,
      contact_no,
      group_name,
      sales_coordinator,
      field_executive,
      lead_type,
      source
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
);

$stmt->bind_param(
    "sssssssss",
    $company_name,
    $address,
    $decision_maker,
    $contact_no,
    $group_name,
    $sales_coordinator,
    $field_executive,
    $lead_type,
    $source
);

if ($stmt->execute()) {

    $newId = $conn->insert_id;
    $assignedUid = null;
    $assignedName = null;

    // A lead added by a member is assigned to that member. Admin's new
    // leads stay unassigned until Admin splits them.
    if (!$user["is_admin"]) {
        $assignedUid = $user["uid"];
        $assignedName = $user["name"];

        $assign = $conn->prepare(
            "UPDATE solar_new_leads SET assigned_uid = ?, assigned_name = ? WHERE id = ?"
        );
        $assign->bind_param("ssi", $assignedUid, $assignedName, $newId);
        $assign->execute();
    }

    echo json_encode([
        "success" => true,
        "id" => $newId,
        "assigned_uid" => $assignedUid,
        "assigned_name" => $assignedName
    ]);

} else {

    echo json_encode([
        "success" => false
    ]);

}

?>

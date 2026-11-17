<?php
require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';

header("Content-Type: application/json");

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit();
}

$conn = db_connect("tally_db");

if ($conn->connect_error) {
    echo json_encode([
        "success" => false,
        "message" => "Database connection failed"
    ]);
    exit();
}

$data = json_decode(file_get_contents("php://input"), true);

if (!is_array($data)) {
    $data = [];
}

$id = intval($data["id"] ?? 0);

/*
|--------------------------------------------------------------------------
| VALIDATION
|--------------------------------------------------------------------------
*/

if ($id <= 0) {
    echo json_encode([
        "success" => false,
        "message" => "Tender ID missing"
    ]);
    exit();
}

/*
|--------------------------------------------------------------------------
| CHECK RECORD EXISTS
|--------------------------------------------------------------------------
*/

$checkStmt = $conn->prepare(
    "SELECT id FROM tender_details WHERE id = ?"
);

$checkStmt->bind_param("i", $id);
$checkStmt->execute();

$result = $checkStmt->get_result();

if ($result->num_rows === 0) {

    echo json_encode([
        "success" => false,
        "message" => "Tender not found"
    ]);

    exit();
}

$checkStmt->close();

/*
|--------------------------------------------------------------------------
| EDITABLE FIELDS
|--------------------------------------------------------------------------
| Only fields actually sent in the request are updated, so a page that
| doesn't send e.g. `comparison` (the comparison image path) can't wipe it.
|
| Fields marked true are DATE / ENUM columns: an empty value is saved
| as NULL instead of "".
*/

$editableFields = [
    "tender_info_given_to_gibin" => true,   // enum('Yes','No')
    "tender_info_given_date"     => true,   // date
    "rate_given_by_gibin"        => true,   // enum('Yes','No')
    "everest_quotation_no"       => false,
    "everest_quotation_date"     => true,   // date
    "sku_rate"                   => false,
    "formula"                    => false,
    "order_received_status"      => false,
    "comparison"                 => false,
    "comparison_text"            => false,

    // TENDER DISPATCHED DATE (editable from the Edit Tender modal)
    "tender_dispatched_date"     => true,   // date

    // SENT VIA: Mail / Courier / Both
    "dispatch_mode"              => true,
];

if (
    array_key_exists("dispatch_mode", $data) &&
    !in_array($data["dispatch_mode"], ["", "Mail", "Courier", "Both"], true)
) {
    echo json_encode([
        "success" => false,
        "message" => "Invalid dispatch mode"
    ]);
    exit();
}

$setParts = [];
$values = [];

foreach ($editableFields as $field => $nullable) {

    if (!array_key_exists($field, $data)) {
        continue;
    }

    $value = $data[$field];

    if (is_string($value)) {
        $value = trim($value);
    }

    if ($nullable && ($value === "" || $value === null)) {
        $value = null;
    } elseif ($value !== null) {
        $value = (string) $value;
    }

    $setParts[] = "`$field` = ?";
    $values[] = $value;
}

if (empty($setParts)) {
    echo json_encode([
        "success" => false,
        "message" => "Nothing to update"
    ]);
    exit();
}

/*
|--------------------------------------------------------------------------
| UPDATE
|--------------------------------------------------------------------------
*/

$sql = "UPDATE tender_details SET " .
    implode(", ", $setParts) .
    ", updated_at = NOW() WHERE id = ?";

$stmt = $conn->prepare($sql);

$values[] = $id;
$types = str_repeat("s", count($values) - 1) . "i";

$stmt->bind_param($types, ...$values);

if ($stmt->execute()) {

    echo json_encode([
        "success" => true,
        "message" => "Tender updated successfully"
    ]);

} else {

    echo json_encode([
        "success" => false,
        "message" => $stmt->error
    ]);
}

$stmt->close();
$conn->close();

?>

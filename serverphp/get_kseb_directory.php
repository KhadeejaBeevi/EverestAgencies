<?php
require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/kseb_ledger_master.php';

// Failed queries return false instead of stopping the page (PHP 8.1+)
mysqli_report(MYSQLI_REPORT_OFF);
header("Content-Type: application/json");

error_reporting(E_ALL);
ini_set('display_errors', '0');

$conn = db_connect("tally_db");

if ($conn->connect_error) {

    echo json_encode([
        "status" => "error",
        "message" => $conn->connect_error
    ]);

    exit;
}

$salesExecutiveName =
    $_GET['salesExecutiveName'] ?? '';

$sql = "
SELECT *
FROM kseb_directory
WHERE LOWER(TRIM(SALES_EXECUTIVE))
=
LOWER(TRIM(?))
";

$stmt = $conn->prepare($sql);

if (!$stmt) {

    echo json_encode([
        "status" => "error",
        "message" => $conn->error
    ]);

    exit;
}

$stmt->bind_param(
    "s",
    $salesExecutiveName
);

$stmt->execute();

$result = $stmt->get_result();

$data = [];

while ($row = $result->fetch_assoc()) {

    // tally_name = current ledger name for this card's MSID
    $data[] = resolveKsebTallyName($row);
}

echo json_encode($data);

$conn->close();

?>
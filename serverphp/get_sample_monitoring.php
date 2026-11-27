<?php
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/sample_monitoring_db.php';

header("Content-Type: application/json");

$conn = sample_monitoring_conn();

$result = $conn->query("
    SELECT *
    FROM kseb_sample_monitoring
    ORDER BY sample_date DESC, id DESC
");

if (!$result) {
    echo json_encode([
        "success" => false,
        "message" => "Query failed: " . $conn->error
    ]);
    $conn->close();
    exit;
}

$rows = [];

while ($row = $result->fetch_assoc()) {
    // Relative path; the frontend prefixes it with /serverphp
    $row["attachment_url"] = !empty($row["attachment"])
        ? "uploads/samples/" . rawurlencode($row["attachment"])
        : "";
    $rows[] = $row;
}

echo json_encode([
    "success" => true,
    "data" => $rows
]);

$conn->close();

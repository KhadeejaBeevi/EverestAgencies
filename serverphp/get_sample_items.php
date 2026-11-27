<?php
// Item list for the Sample Monitoring "Item Name" dropdown (crm_stock_item).
require_once __DIR__ . '/api_auth.php';

header("Content-Type: application/json");

$conn = new mysqli("localhost", "root", "", "salescollection");

if ($conn->connect_error) {
    echo json_encode(["success" => false, "message" => "Database connection failed"]);
    exit;
}

$conn->set_charset("utf8mb4");

$result = $conn->query("
    SELECT
        MIN(StockItemName) AS name,
        MIN(Parent) AS parent,
        MIN(Category) AS category,
        MIN(_EveProdBrand) AS brand
    FROM crm_stock_item
    WHERE TRIM(COALESCE(StockItemName, '')) <> ''
    GROUP BY TRIM(StockItemName)
    ORDER BY name
");

if (!$result) {
    echo json_encode(["success" => false, "message" => "Query failed: " . $conn->error]);
    $conn->close();
    exit;
}

$items = [];

while ($row = $result->fetch_assoc()) {
    $items[] = [
        "name" => trim($row["name"]),
        "parent" => trim($row["parent"] ?? ""),
        "category" => trim($row["category"] ?? ""),
        "brand" => trim($row["brand"] ?? ""),
    ];
}

echo json_encode(["success" => true, "data" => $items]);

$conn->close();

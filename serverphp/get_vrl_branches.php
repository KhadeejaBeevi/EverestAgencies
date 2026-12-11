<?php
// Returns the VRL Logistics branch list (table vrl_branches) for the
// VRL Branch Search page. The page filters it in the browser.
require_once __DIR__ . '/api_auth.php';

header("Content-Type: application/json; charset=UTF-8");

$host = "localhost";
$dbname = "tally_db";
$username = "root";
$password = "";

try {
    $db = new PDO(
        "mysql:host=$host;dbname=$dbname;charset=utf8mb4",
        $username,
        $password,
        [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]
    );

    $rows = $db->query("
        SELECT id, place, gstin, city_area, location, pin_code,
               office_type, branch_code, mobile_number
        FROM vrl_branches
        ORDER BY place, COALESCE(city_area, location), location, id
    ")->fetchAll();

    echo json_encode(["success" => true, "data" => $rows]);
} catch (PDOException $e) {
    http_response_code(500);
    echo json_encode([
        "success" => false,
        "message" => "Could not load VRL branches."
    ]);
}

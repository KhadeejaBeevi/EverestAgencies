<?php
/*
 * Admin only: give Solar leads to members.
 *
 * POST { "assignments": [ { "id": 12, "uid": "<firebase uid>", "name": "Anjali" }, ... ] }
 * An empty uid makes the lead unassigned again.
 */

require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/solar_lead_access.php';

header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key, x-api-key");
header("Content-Type: application/json; charset=UTF-8");

if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") {
    http_response_code(200);
    exit;
}

$user = firebase_require_user();
solar_require_admin($user);

$conn = db_connect("tally_db");
$conn->set_charset("utf8mb4");
ensure_solar_assign_columns($conn);

$data = json_decode(file_get_contents("php://input"), true);
$assignments = $data["assignments"] ?? null;

if (!is_array($assignments) || count($assignments) === 0) {
    solar_deny("Nothing to assign.", 400);
}

$stmt = $conn->prepare(
    "UPDATE solar_new_leads SET assigned_uid = ?, assigned_name = ? WHERE id = ?"
);

$conn->begin_transaction();

try {
    $updated = 0;

    foreach ($assignments as $row) {
        $id = (int)($row["id"] ?? 0);
        if ($id <= 0) {
            continue;
        }

        $uid = trim((string)($row["uid"] ?? ""));
        $name = trim((string)($row["name"] ?? ""));
        $uid = $uid === "" ? null : $uid;
        $name = $uid === null ? null : $name;

        $stmt->bind_param("ssi", $uid, $name, $id);
        $stmt->execute();
        $updated++;
    }

    $conn->commit();

    echo json_encode(["success" => true, "updated" => $updated]);
} catch (Throwable $e) {
    $conn->rollback();
    solar_deny("Assign failed: " . $e->getMessage(), 500);
}

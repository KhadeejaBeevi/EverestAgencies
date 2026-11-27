<?php
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/sample_monitoring_db.php';

header("Content-Type: application/json");

$data = json_decode(file_get_contents("php://input"), true);
$id = intval($data["id"] ?? 0);

if ($id <= 0) {
    echo json_encode(["success" => false, "message" => "Invalid sample ID."]);
    exit;
}

$conn = sample_monitoring_conn();

$get = $conn->prepare("SELECT attachment FROM kseb_sample_monitoring WHERE id = ?");
$get->bind_param("i", $id);
$get->execute();
$row = $get->get_result()->fetch_assoc();
$get->close();

$stmt = $conn->prepare("DELETE FROM kseb_sample_monitoring WHERE id = ?");
$stmt->bind_param("i", $id);

if ($stmt->execute()) {
    if ($row && !empty($row["attachment"])) {
        $path = sample_monitoring_upload_dir() . basename($row["attachment"]);
        if (file_exists($path)) {
            unlink($path);
        }
    }
    echo json_encode(["success" => true]);
} else {
    echo json_encode(["success" => false, "message" => $stmt->error]);
}

$stmt->close();
$conn->close();

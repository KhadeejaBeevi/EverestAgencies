<?php
/**
 * Sample dispatch details: sample letter and/or courier for a sample entry.
 *
 * GET                       -> all dispatch rows  { success, data: [...] }
 * POST (multipart form)     -> add a row (letter_file upload optional)
 * POST (JSON {action:"delete", id}) -> delete a row and its file
 */
require_once __DIR__ . '/api_auth.php';
header("Content-Type: application/json; charset=UTF-8");

function respond($payload, $code = 200)
{
    http_response_code($code);
    echo json_encode($payload);
    exit;
}

function clean($value, $max = 255)
{
    $value = trim((string)($value ?? ''));
    return mb_substr($value, 0, $max);
}

function validDate($value)
{
    if ($value === '') return null;
    $d = DateTime::createFromFormat('Y-m-d', $value);
    return ($d && $d->format('Y-m-d') === $value) ? $value : null;
}

try {
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS sample_dispatch (
            id INT AUTO_INCREMENT PRIMARY KEY,
            sample_id INT NOT NULL,
            letter_no VARCHAR(100) NULL,
            letter_date DATE NULL,
            letter_file VARCHAR(255) NULL,
            letter_file_name VARCHAR(255) NULL,
            courier_name VARCHAR(150) NULL,
            docket_no VARCHAR(100) NULL,
            courier_date DATE NULL,
            courier_to VARCHAR(255) NULL,
            remarks TEXT NULL,
            created_by VARCHAR(150) NULL,
            created_by_uid VARCHAR(128) NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_sample (sample_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    $method = $_SERVER['REQUEST_METHOD'];

    // ---------------- LIST ----------------
    if ($method === 'GET') {
        $rows = $pdo->query("SELECT * FROM sample_dispatch ORDER BY id ASC")->fetchAll();
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
            $r['sample_id'] = (int)$r['sample_id'];
        }
        respond(["success" => true, "data" => $rows]);
    }

    if ($method !== 'POST') {
        respond(["success" => false, "message" => "Method not allowed"], 405);
    }

    // ---------------- DELETE (JSON body) ----------------
    $contentType = $_SERVER['CONTENT_TYPE'] ?? '';
    if (stripos($contentType, 'application/json') !== false) {
        $body = json_decode(file_get_contents('php://input'), true) ?: [];
        if (($body['action'] ?? '') !== 'delete') {
            respond(["success" => false, "message" => "Unknown action"], 400);
        }
        $id = (int)($body['id'] ?? 0);
        if ($id <= 0) respond(["success" => false, "message" => "Invalid id"], 400);

        $stmt = $pdo->prepare("SELECT letter_file FROM sample_dispatch WHERE id = ?");
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        if (!$row) respond(["success" => false, "message" => "Entry not found"], 404);

        $pdo->prepare("DELETE FROM sample_dispatch WHERE id = ?")->execute([$id]);

        if (!empty($row['letter_file'])) {
            $path = __DIR__ . '/' . ltrim($row['letter_file'], '/');
            if (is_file($path)) @unlink($path);
        }
        respond(["success" => true]);
    }

    // ---------------- ADD (multipart form) ----------------
    $sampleId = (int)($_POST['sample_id'] ?? 0);
    if ($sampleId <= 0) respond(["success" => false, "message" => "Invalid sample"], 400);

    $letterNo     = clean($_POST['letter_no'] ?? '', 100);
    $letterDate   = validDate(clean($_POST['letter_date'] ?? '', 10));
    $courierName  = clean($_POST['courier_name'] ?? '', 150);
    $docketNo     = clean($_POST['docket_no'] ?? '', 100);
    $courierDate  = validDate(clean($_POST['courier_date'] ?? '', 10));
    $courierTo    = clean($_POST['courier_to'] ?? '', 255);
    $remarks      = clean($_POST['remarks'] ?? '', 2000);
    $createdBy    = clean($_POST['created_by'] ?? '', 150);
    $createdByUid = clean($_POST['created_by_uid'] ?? '', 128);

    $hasFile = isset($_FILES['letter_file']) && $_FILES['letter_file']['error'] !== UPLOAD_ERR_NO_FILE;
    $hasLetter = $letterNo !== '' || $hasFile;
    $hasCourier = $courierName !== '' || $docketNo !== '';

    if (!$hasLetter && !$hasCourier) {
        respond(["success" => false, "message" => "Enter sample letter or courier details."], 400);
    }

    $filePath = null;
    $fileName = null;
    if ($hasFile) {
        $file = $_FILES['letter_file'];
        if ($file['error'] !== UPLOAD_ERR_OK) {
            respond(["success" => false, "message" => "Letter upload failed."], 400);
        }
        if ($file['size'] > 10 * 1024 * 1024) {
            respond(["success" => false, "message" => "Letter must be 10 MB or smaller."], 400);
        }
        $ext = strtolower(pathinfo($file['name'], PATHINFO_EXTENSION));
        $allowed = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'doc', 'docx'];
        if (!in_array($ext, $allowed, true)) {
            respond(["success" => false, "message" => "Letter must be PDF, image or Word file."], 400);
        }

        $dir = 'uploads/sample_letters/';
        if (!is_dir(__DIR__ . '/' . $dir)) mkdir(__DIR__ . '/' . $dir, 0775, true);

        $stored = $dir . date('YmdHis') . '_' . bin2hex(random_bytes(4)) . '.' . $ext;
        if (!move_uploaded_file($file['tmp_name'], __DIR__ . '/' . $stored)) {
            respond(["success" => false, "message" => "Could not save the letter file."], 500);
        }
        $filePath = $stored;
        $fileName = mb_substr(basename($file['name']), 0, 255);
    }

    $stmt = $pdo->prepare("
        INSERT INTO sample_dispatch
            (sample_id, letter_no, letter_date, letter_file, letter_file_name,
             courier_name, docket_no, courier_date, courier_to, remarks,
             created_by, created_by_uid)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ");
    $stmt->execute([
        $sampleId,
        $letterNo ?: null,
        $letterDate,
        $filePath,
        $fileName,
        $courierName ?: null,
        $docketNo ?: null,
        $courierDate,
        $courierTo ?: null,
        $remarks ?: null,
        $createdBy ?: null,
        $createdByUid ?: null,
    ]);

    respond(["success" => true, "id" => (int)$pdo->lastInsertId()]);
} catch (Throwable $e) {
    error_log("sample_dispatch: " . $e->getMessage());
    respond(["success" => false, "message" => "Server error"], 500);
}

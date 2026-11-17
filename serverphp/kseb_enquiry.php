<?php
/* =====================================================
   KSEB ENQUIRY
   One endpoint for the KSEB Enquiry page.

   GET  ?action=list                 -> all enquiries (newest first)
   GET  ?action=download&id=ID       -> quotation PDF with its ORIGINAL name
        &file=N                         (enquiry attachment N instead)
        &inline=1                       (open in the browser instead of saving)
   GET  ?action=notifications&uid=UID[&special=1]
                                     -> special user: new enquiries not yet seen
                                        everyone: their enquiries whose quotation
                                        was attached and not yet seen
   POST action=add                   -> sales person adds an enquiry (multipart)
   POST action=upload_quotation      -> quotation team attaches a PDF (multipart)
   POST action=delete                -> remove an enquiry (JSON body)
   POST action=mark_seen             -> {"kind":"new"|"quotation","ids":[..]} (JSON body)

   The table is created automatically on first use.
===================================================== */

/* ---------------- DOWNLOAD (original file name) ----------------
   Handled before the API key check: a plain link / new tab cannot
   send the X-API-Key header (same as Enquiry Capture's
   enquiry_report.php?download=1). */
if (($_GET['action'] ?? '') === 'download') {
    try {
        $dl = new PDO("mysql:host=localhost;dbname=tally_db;charset=utf8mb4", "root", "", [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $st = $dl->prepare("SELECT quotation_pdf, quotation_original_name, enquiry_files FROM kseb_enquiries WHERE id = ?");
        $st->execute([(int)($_GET['id'] ?? 0)]);
        $row = $st->fetch();
    } catch (Throwable $e) {
        http_response_code(500);
        exit('Database error');
    }
    if (!$row) {
        http_response_code(404);
        exit('Enquiry not found');
    }

    if (isset($_GET['file'])) {
        $files = json_decode($row['enquiry_files'] ?: '[]', true) ?: [];
        $f     = $files[(int)$_GET['file']] ?? [];
        $path  = (string)($f['path'] ?? '');
        $name  = (string)($f['name'] ?? '');
    } else {
        $path = (string)$row['quotation_pdf'];
        $name = (string)$row['quotation_original_name'];
    }

    $full = realpath(__DIR__ . '/' . $path);
    $base = realpath(__DIR__ . '/uploads/kseb_enquiry');
    if ($path === '' || !$full || !$base || strpos($full, $base . DIRECTORY_SEPARATOR) !== 0 || !is_file($full)) {
        http_response_code(404);
        exit('File not found');
    }

    $name = trim(basename(str_replace(["\\", "\0", "\r", "\n", '"'], ['/', '', '', '', ''], $name)));
    if ($name === '') $name = basename($full);
    $ascii = preg_replace('/[^\x20-\x7E]/', '_', $name);

    $mime = (new finfo(FILEINFO_MIME_TYPE))->file($full) ?: 'application/octet-stream';

    while (ob_get_level()) ob_end_clean();
    header('Access-Control-Allow-Origin: *');
    header('Content-Type: ' . $mime);
    header('Content-Length: ' . filesize($full));
    header('Content-Disposition: ' . (!empty($_GET['inline']) ? 'inline' : 'attachment')
        . '; filename="' . $ascii . '"; filename*=UTF-8\'\'' . rawurlencode($name));
    header('X-Content-Type-Options: nosniff');
    readfile($full);
    exit;
}

require_once __DIR__ . '/api_auth.php';   // gives $pdo and checks the API key

header("Content-Type: application/json; charset=UTF-8");

function respond($payload, $code = 200)
{
    http_response_code($code);
    echo json_encode($payload);
    exit;
}

try {
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS kseb_enquiries (
            id INT AUTO_INCREMENT PRIMARY KEY,
            area_id INT NULL,
            area_name VARCHAR(255) NOT NULL,
            area_type VARCHAR(100) NULL,
            emails TEXT NULL,
            phones TEXT NULL,
            enquiry_details TEXT NULL,
            enquiry_files TEXT NULL,
            added_by VARCHAR(255) NULL,
            added_by_uid VARCHAR(128) NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            quotation_pdf VARCHAR(500) NULL,
            quotation_original_name VARCHAR(255) NULL,
            quotation_uploaded_by VARCHAR(255) NULL,
            quotation_uploaded_at DATETIME NULL,
            admin_seen TINYINT(1) NOT NULL DEFAULT 0,
            quotation_seen TINYINT(1) NOT NULL DEFAULT 0
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
    // Added later: enquiry attachments (PDF / images). Add the column to older tables.
    $hasFiles = $pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE 'enquiry_files'")->fetch();
    if (!$hasFiles) {
        $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN enquiry_files TEXT NULL AFTER enquiry_details");
        // Details can be empty when the enquiry comes only as an attachment
        $pdo->exec("ALTER TABLE kseb_enquiries MODIFY enquiry_details TEXT NULL");
    }
    // Added later: notification flags.
    //   admin_seen     = 0 -> special user has not seen this new enquiry yet
    //   quotation_seen = 0 -> person who added it has not seen the attached quotation yet
    // Existing rows are marked as seen (DEFAULT 1 while adding), so nobody gets
    // a flood of old alerts; new rows then default to 0.
    foreach (['admin_seen', 'quotation_seen'] as $col) {
        if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE '$col'")->fetch()) {
            $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN $col TINYINT(1) NOT NULL DEFAULT 1");
            $pdo->exec("ALTER TABLE kseb_enquiries ALTER COLUMN $col SET DEFAULT 0");
        }
    }
} catch (PDOException $e) {
    respond(["success" => false, "message" => "Could not prepare table"], 500);
}

/* Save uploaded enquiry attachments (PDF / images). Returns [{path, name, type}] */
function saveEnquiryFiles($field)
{
    if (empty($_FILES[$field]) || !is_array($_FILES[$field]['name'])) return [];

    $allowed = [
        'application/pdf' => 'pdf',
        'image/jpeg'      => 'jpg',
        'image/png'       => 'png',
        'image/webp'      => 'webp',
        'image/gif'       => 'gif',
    ];

    $relDir = "uploads/kseb_enquiry/";
    $absDir = __DIR__ . "/" . $relDir;
    if (!is_dir($absDir)) mkdir($absDir, 0755, true);

    $finfo = new finfo(FILEINFO_MIME_TYPE);
    $count = count($_FILES[$field]['name']);
    if ($count > 10) respond(["success" => false, "message" => "Attach at most 10 files"], 400);

    $saved = [];
    for ($i = 0; $i < $count; $i++) {
        if ($_FILES[$field]['error'][$i] !== UPLOAD_ERR_OK) {
            respond(["success" => false, "message" => "Upload failed for " . $_FILES[$field]['name'][$i]], 400);
        }
        $tmp  = $_FILES[$field]['tmp_name'][$i];
        $name = mb_substr(basename($_FILES[$field]['name'][$i]), 0, 200);
        $mime = $finfo->file($tmp);

        if (!isset($allowed[$mime])) {
            respond(["success" => false, "message" => "$name: only PDF or image files are allowed"], 400);
        }
        if ($_FILES[$field]['size'][$i] > 15 * 1024 * 1024) {
            respond(["success" => false, "message" => "$name is larger than 15 MB"], 400);
        }

        $fileName = "enq_" . time() . "_" . bin2hex(random_bytes(5)) . "." . $allowed[$mime];
        if (!move_uploaded_file($tmp, $absDir . $fileName)) {
            respond(["success" => false, "message" => "Could not save $name"], 500);
        }
        $saved[] = ["path" => $relDir . $fileName, "name" => $name, "type" => $mime];
    }
    return $saved;
}

/* Keep only non-empty, trimmed, unique strings */
function cleanList($list)
{
    if (!is_array($list)) return [];
    $out = [];
    foreach ($list as $v) {
        $v = trim((string)$v);
        if ($v !== "" && !in_array($v, $out, true)) $out[] = $v;
    }
    return $out;
}

/* Row as the page expects it: lists decoded, quotation_name = original name */
function formatRow($r)
{
    $r['emails'] = json_decode($r['emails'] ?: '[]', true) ?: [];
    $r['phones'] = json_decode($r['phones'] ?: '[]', true) ?: [];
    $r['enquiry_files'] = json_decode($r['enquiry_files'] ?: '[]', true) ?: [];
    $r['quotation_name'] = $r['quotation_original_name']
        ?: ($r['quotation_pdf'] ? basename($r['quotation_pdf']) : null);
    $r['admin_seen'] = (int)$r['admin_seen'];
    $r['quotation_seen'] = (int)$r['quotation_seen'];
    return $r;
}

$method = $_SERVER['REQUEST_METHOD'];
$json   = json_decode(file_get_contents("php://input"), true) ?: [];
$action = $_GET['action'] ?? $_POST['action'] ?? $json['action'] ?? 'list';

/* ---------------- LIST ---------------- */
if ($method === 'GET' && $action === 'list') {
    $rows = $pdo->query("SELECT * FROM kseb_enquiries ORDER BY created_at DESC, id DESC")->fetchAll();
    respond(["success" => true, "data" => array_map('formatRow', $rows)]);
}

/* ---------------- NOTIFICATIONS ---------------- */
if ($method === 'GET' && $action === 'notifications') {
    $uid = trim((string)($_GET['uid'] ?? ''));
    $out = ["success" => true, "new_enquiries" => [], "quotations_ready" => []];

    if (!empty($_GET['special'])) {
        $rows = $pdo->query("SELECT * FROM kseb_enquiries WHERE admin_seen = 0 ORDER BY created_at DESC")->fetchAll();
        $out['new_enquiries'] = array_map('formatRow', $rows);
    }
    if ($uid !== '') {
        $st = $pdo->prepare("
            SELECT * FROM kseb_enquiries
            WHERE added_by_uid = ?
              AND quotation_pdf IS NOT NULL AND quotation_pdf <> ''
              AND quotation_seen = 0
            ORDER BY quotation_uploaded_at DESC
        ");
        $st->execute([$uid]);
        $out['quotations_ready'] = array_map('formatRow', $st->fetchAll());
    }
    respond($out);
}

if ($method !== 'POST') {
    respond(["success" => false, "message" => "Unsupported request"], 405);
}

/* ---------------- MARK NOTIFICATION SEEN ---------------- */
if ($action === 'mark_seen') {
    $ids = array_values(array_filter(array_map('intval', (array)($json['ids'] ?? []))));
    $col = ($json['kind'] ?? '') === 'quotation' ? 'quotation_seen' : 'admin_seen';
    if ($ids) {
        $in = implode(',', array_fill(0, count($ids), '?'));
        $pdo->prepare("UPDATE kseb_enquiries SET $col = 1 WHERE id IN ($in)")->execute($ids);
    }
    respond(["success" => true]);
}

/* ---------------- ADD ---------------- */
if ($action === 'add') {
    // Sent as multipart form (so files can come with it); emails/phones are JSON strings
    $in = $_POST ?: $json;
    $listOf = function ($v) {
        return is_array($v) ? $v : (json_decode((string)$v, true) ?: []);
    };

    $areaName = trim($in['area_name'] ?? '');
    $details  = trim($in['enquiry_details'] ?? '');
    $emails   = cleanList($listOf($in['emails'] ?? []));
    $phones   = cleanList($listOf($in['phones'] ?? []));
    $hasUpload = !empty($_FILES['enquiry_files']['name'][0]);

    if ($areaName === '') respond(["success" => false, "message" => "Area is required"], 400);
    if ($details === '' && !$hasUpload) {
        respond(["success" => false, "message" => "Type the enquiry details or attach a file"], 400);
    }

    foreach ($emails as $e) {
        if (!filter_var($e, FILTER_VALIDATE_EMAIL)) {
            respond(["success" => false, "message" => "Invalid email: $e"], 400);
        }
    }

    $files = saveEnquiryFiles('enquiry_files');

    // admin_seen = 0 -> the special user gets the "new enquiry" notification
    $stmt = $pdo->prepare("
        INSERT INTO kseb_enquiries
            (area_id, area_name, area_type, emails, phones, enquiry_details, enquiry_files,
             added_by, added_by_uid, admin_seen, quotation_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
    ");
    $stmt->execute([
        isset($in['area_id']) && $in['area_id'] !== '' ? (int)$in['area_id'] : null,
        $areaName,
        trim($in['area_type'] ?? ''),
        json_encode($emails),
        json_encode($phones),
        $details,
        json_encode($files),
        trim($in['added_by'] ?? ''),
        trim($in['added_by_uid'] ?? ''),
    ]);

    respond(["success" => true, "message" => "Enquiry added", "id" => (int)$pdo->lastInsertId()]);
}

/* ---------------- UPLOAD QUOTATION PDF ---------------- */
if ($action === 'upload_quotation') {
    $id = (int)($_POST['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $existing = $pdo->prepare("SELECT quotation_pdf FROM kseb_enquiries WHERE id = ?");
    $existing->execute([$id]);
    $row = $existing->fetch();
    if (!$row) respond(["success" => false, "message" => "Enquiry not found"], 404);

    if (!isset($_FILES['quotation_pdf']) || $_FILES['quotation_pdf']['error'] !== UPLOAD_ERR_OK) {
        respond(["success" => false, "message" => "Please choose a PDF file"], 400);
    }

    $file = $_FILES['quotation_pdf'];
    $ext  = strtolower(pathinfo($file['name'], PATHINFO_EXTENSION));

    // Check the real file content, not just the name
    $handle = fopen($file['tmp_name'], 'rb');
    $magic  = $handle ? fread($handle, 5) : '';
    if ($handle) fclose($handle);

    if ($ext !== 'pdf' || $magic !== '%PDF-') {
        respond(["success" => false, "message" => "Only PDF files are allowed"], 400);
    }
    if ($file['size'] > 15 * 1024 * 1024) {
        respond(["success" => false, "message" => "PDF must be smaller than 15 MB"], 400);
    }

    $relDir = "uploads/kseb_enquiry/";
    $absDir = __DIR__ . "/" . $relDir;
    if (!is_dir($absDir)) mkdir($absDir, 0755, true);

    $fileName = "enquiry_{$id}_" . time() . "_" . bin2hex(random_bytes(4)) . ".pdf";
    if (!move_uploaded_file($file['tmp_name'], $absDir . $fileName)) {
        respond(["success" => false, "message" => "Could not save the file"], 500);
    }

    // Replace: remove the previous PDF if there was one
    if (!empty($row['quotation_pdf'])) {
        $old = __DIR__ . "/" . $row['quotation_pdf'];
        if (strpos(realpath($old) ?: '', realpath($absDir)) === 0) @unlink($old);
    }

    // quotation_seen = 0 -> the person who added the enquiry is notified
    // (again, when the quotation is replaced)
    $originalName = mb_substr(basename($file['name']), 0, 255);
    $stmt = $pdo->prepare("
        UPDATE kseb_enquiries
        SET quotation_pdf = ?, quotation_original_name = ?, quotation_uploaded_by = ?,
            quotation_uploaded_at = NOW(), quotation_seen = 0
        WHERE id = ?
    ");
    $stmt->execute([
        $relDir . $fileName,
        $originalName,
        trim($_POST['uploaded_by'] ?? ''),
        $id,
    ]);

    respond(["success" => true, "message" => "Quotation attached", "quotation_name" => $originalName]);
}

/* ---------------- DELETE ---------------- */
if ($action === 'delete') {
    $id = (int)($json['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $sel = $pdo->prepare("SELECT quotation_pdf, enquiry_files FROM kseb_enquiries WHERE id = ?");
    $sel->execute([$id]);
    $row = $sel->fetch();

    $pdo->prepare("DELETE FROM kseb_enquiries WHERE id = ?")->execute([$id]);

    if ($row) {
        $paths = array_column(json_decode($row['enquiry_files'] ?: '[]', true) ?: [], 'path');
        if (!empty($row['quotation_pdf'])) $paths[] = $row['quotation_pdf'];
        foreach ($paths as $p) {
            if (strpos($p, 'uploads/kseb_enquiry/') === 0 && strpos($p, '..') === false) {
                @unlink(__DIR__ . "/" . $p);
            }
        }
    }

    respond(["success" => true, "message" => "Enquiry deleted"]);
}

respond(["success" => false, "message" => "Unknown action"], 400);

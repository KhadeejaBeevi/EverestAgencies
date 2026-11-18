<?php
/* =====================================================
   KSEB ENQUIRY
   One endpoint for the KSEB Enquiry page.

   GET  ?action=list                 -> all enquiries (newest first)
   GET  ?action=download&id=ID       -> quotation PDF with its ORIGINAL name
        &quotation=N                    (quotation 1, 2 or 3; default 1)
        &file=N                         (enquiry attachment N instead)
        &inline=1                       (open in the browser instead of saving)
   GET  ?action=notifications&uid=UID[&special=1]
                                     -> special user: new enquiries not yet seen
                                        everyone: their enquiries whose quotation
                                        was attached and not yet seen
   POST action=add                   -> sales person adds an enquiry (multipart)
   POST action=update                -> edit an enquiry (multipart, keep_files = JSON paths)
   POST action=upload_quotation      -> quotation team attaches a PDF (multipart)
        slot=1|2|3                      (2 and 3 only when three_quotation = 1)
   POST action=delete                -> remove an enquiry (JSON body)
   POST action=mark_seen             -> {"kind":"new"|"quotation","ids":[..]} (JSON body)

   3 QUOTATION
     three_quotation = 1  -> the enquiry needs 3 quotations.
     Quotation 1 is stored in the original quotation_* columns (so the
     notifications keep working); quotations 2 and 3 are stored in
     extra_quotations as JSON: {"2": {path,name,uploaded_by,uploaded_at}, "3": {...}}

   The table is created / upgraded automatically on first use.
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
        $st = $dl->prepare("SELECT * FROM kseb_enquiries WHERE id = ?");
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

    $slot = (int)($_GET['quotation'] ?? 1);

    if (isset($_GET['file'])) {
        $files = json_decode($row['enquiry_files'] ?: '[]', true) ?: [];
        $f     = $files[(int)$_GET['file']] ?? [];
        $path  = (string)($f['path'] ?? '');
        $name  = (string)($f['name'] ?? '');
    } elseif ($slot === 2 || $slot === 3) {
        $extra = json_decode($row['extra_quotations'] ?? '' ?: '{}', true) ?: [];
        $q     = $extra[$slot] ?? [];
        $path  = (string)($q['path'] ?? '');
        $name  = (string)($q['name'] ?? '');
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
            three_quotation TINYINT(1) NOT NULL DEFAULT 0,
            quotation_pdf VARCHAR(500) NULL,
            quotation_original_name VARCHAR(255) NULL,
            quotation_uploaded_by VARCHAR(255) NULL,
            quotation_uploaded_at DATETIME NULL,
            extra_quotations TEXT NULL,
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
    // Added later: "3 Quotation" tick box + quotation 2 / 3 PDFs
    if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE 'three_quotation'")->fetch()) {
        $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN three_quotation TINYINT(1) NOT NULL DEFAULT 0 AFTER created_at");
    }
    if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE 'extra_quotations'")->fetch()) {
        $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN extra_quotations TEXT NULL AFTER quotation_uploaded_at");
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
        if ($_FILES[$field]['error'][$i] === UPLOAD_ERR_NO_FILE) continue;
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

/* Number of files actually chosen in a multi-file field */
function uploadCount($field)
{
    if (empty($_FILES[$field]['name']) || !is_array($_FILES[$field]['name'])) return 0;
    $n = 0;
    foreach ($_FILES[$field]['error'] as $err) {
        if ($err !== UPLOAD_ERR_NO_FILE) $n++;
    }
    return $n;
}

/* Delete a stored upload (only inside uploads/kseb_enquiry/) */
function removeUpload($rel)
{
    $rel = (string)$rel;
    if ($rel === '' || strpos($rel, 'uploads/kseb_enquiry/') !== 0 || strpos($rel, '..') !== false) return;
    @unlink(__DIR__ . "/" . $rel);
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

/* Form value that may be an array or a JSON string */
function listOf($v)
{
    return is_array($v) ? $v : (json_decode((string)$v, true) ?: []);
}

/* "1" / "true" / "on" -> 1, everything else -> 0 */
function flag($v)
{
    return in_array(strtolower(trim((string)$v)), ['1', 'true', 'on', 'yes'], true) ? 1 : 0;
}

/* Row as the page expects it: lists decoded, quotation_name = original name,
   quotations = [slot1, slot2, slot3] each {path, name, uploaded_by, uploaded_at} or null */
function formatRow($r)
{
    $r['emails'] = json_decode($r['emails'] ?: '[]', true) ?: [];
    $r['phones'] = json_decode($r['phones'] ?: '[]', true) ?: [];
    $r['enquiry_files'] = json_decode($r['enquiry_files'] ?: '[]', true) ?: [];
    $r['quotation_name'] = $r['quotation_original_name']
        ?: ($r['quotation_pdf'] ? basename($r['quotation_pdf']) : null);
    $r['admin_seen'] = (int)$r['admin_seen'];
    $r['quotation_seen'] = (int)$r['quotation_seen'];
    $r['three_quotation'] = (int)($r['three_quotation'] ?? 0);

    $extra = json_decode($r['extra_quotations'] ?? '' ?: '{}', true) ?: [];
    $r['quotations'] = [
        $r['quotation_pdf'] ? [
            "path"        => $r['quotation_pdf'],
            "name"        => $r['quotation_name'],
            "uploaded_by" => $r['quotation_uploaded_by'],
            "uploaded_at" => $r['quotation_uploaded_at'],
        ] : null,
        !empty($extra[2]['path']) ? $extra[2] : null,
        !empty($extra[3]['path']) ? $extra[3] : null,
    ];
    unset($r['extra_quotations']);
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

    $areaName = trim($in['area_name'] ?? '');
    $details  = trim($in['enquiry_details'] ?? '');
    $emails   = cleanList(listOf($in['emails'] ?? []));
    $phones   = cleanList(listOf($in['phones'] ?? []));
    $hasUpload = uploadCount('enquiry_files') > 0;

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
             added_by, added_by_uid, three_quotation, admin_seen, quotation_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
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
        flag($in['three_quotation'] ?? 0),
    ]);

    respond(["success" => true, "message" => "Enquiry added", "id" => (int)$pdo->lastInsertId()]);
}

/* ---------------- UPDATE (edit) ---------------- */
if ($action === 'update') {
    $in = $_POST ?: $json;
    $id = (int)($in['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $sel = $pdo->prepare("SELECT * FROM kseb_enquiries WHERE id = ?");
    $sel->execute([$id]);
    $row = $sel->fetch();
    if (!$row) respond(["success" => false, "message" => "Enquiry not found"], 404);

    $areaName = trim($in['area_name'] ?? '');
    $details  = trim($in['enquiry_details'] ?? '');
    $emails   = cleanList(listOf($in['emails'] ?? []));
    $phones   = cleanList(listOf($in['phones'] ?? []));
    $three    = flag($in['three_quotation'] ?? 0);

    if ($areaName === '') respond(["success" => false, "message" => "Area is required"], 400);
    foreach ($emails as $e) {
        if (!filter_var($e, FILTER_VALIDATE_EMAIL)) {
            respond(["success" => false, "message" => "Invalid email: $e"], 400);
        }
    }

    // Saved attachments: keep the ones still listed in keep_files, remove the rest
    $keepPaths = cleanList(listOf($in['keep_files'] ?? []));
    $existing  = json_decode($row['enquiry_files'] ?: '[]', true) ?: [];
    $kept = [];
    $removed = [];
    foreach ($existing as $f) {
        if (in_array($f['path'] ?? '', $keepPaths, true)) $kept[] = $f;
        else $removed[] = $f['path'] ?? '';
    }

    $newCount = uploadCount('enquiry_files');
    if (count($kept) + $newCount > 10) {
        respond(["success" => false, "message" => "Attach at most 10 files"], 400);
    }
    if ($details === '' && count($kept) + $newCount === 0) {
        respond(["success" => false, "message" => "Type the enquiry details or attach a file"], 400);
    }

    $files = array_merge($kept, saveEnquiryFiles('enquiry_files'));

    // "3 Quotation" unticked -> quotation 2 / 3 PDFs are removed
    $extra = json_decode($row['extra_quotations'] ?? '' ?: '{}', true) ?: [];
    if (!$three) {
        foreach ($extra as $q) $removed[] = $q['path'] ?? '';
        $extra = [];
    }

    $stmt = $pdo->prepare("
        UPDATE kseb_enquiries
        SET area_id = ?, area_name = ?, area_type = ?, emails = ?, phones = ?,
            enquiry_details = ?, enquiry_files = ?, three_quotation = ?, extra_quotations = ?
        WHERE id = ?
    ");
    $stmt->execute([
        isset($in['area_id']) && $in['area_id'] !== '' ? (int)$in['area_id'] : null,
        $areaName,
        trim($in['area_type'] ?? ''),
        json_encode($emails),
        json_encode($phones),
        $details,
        json_encode($files),
        $three,
        $extra ? json_encode($extra) : null,
        $id,
    ]);

    foreach ($removed as $p) removeUpload($p);

    respond(["success" => true, "message" => "Enquiry updated"]);
}

/* ---------------- UPLOAD QUOTATION PDF ---------------- */
if ($action === 'upload_quotation') {
    $id   = (int)($_POST['id'] ?? 0);
    $slot = (int)($_POST['slot'] ?? 1);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);
    if ($slot < 1 || $slot > 3) respond(["success" => false, "message" => "Invalid quotation number"], 400);

    $existing = $pdo->prepare("SELECT quotation_pdf, three_quotation, extra_quotations FROM kseb_enquiries WHERE id = ?");
    $existing->execute([$id]);
    $row = $existing->fetch();
    if (!$row) respond(["success" => false, "message" => "Enquiry not found"], 404);

    if ($slot > 1 && !(int)$row['three_quotation']) {
        respond(["success" => false, "message" => "This enquiry is not marked as 3 Quotation"], 400);
    }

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

    $fileName = "enquiry_{$id}_q{$slot}_" . time() . "_" . bin2hex(random_bytes(4)) . ".pdf";
    if (!move_uploaded_file($file['tmp_name'], $absDir . $fileName)) {
        respond(["success" => false, "message" => "Could not save the file"], 500);
    }

    $originalName = mb_substr(basename($file['name']), 0, 255);
    $uploadedBy   = trim($_POST['uploaded_by'] ?? '');

    if ($slot === 1) {
        // Replace: remove the previous PDF if there was one
        removeUpload($row['quotation_pdf'] ?? '');

        // quotation_seen = 0 -> the person who added the enquiry is notified
        // (again, when the quotation is replaced)
        $stmt = $pdo->prepare("
            UPDATE kseb_enquiries
            SET quotation_pdf = ?, quotation_original_name = ?, quotation_uploaded_by = ?,
                quotation_uploaded_at = NOW(), quotation_seen = 0
            WHERE id = ?
        ");
        $stmt->execute([$relDir . $fileName, $originalName, $uploadedBy, $id]);
    } else {
        $extra = json_decode($row['extra_quotations'] ?? '' ?: '{}', true) ?: [];
        removeUpload($extra[$slot]['path'] ?? '');

        $extra[$slot] = [
            "path"        => $relDir . $fileName,
            "name"        => $originalName,
            "uploaded_by" => $uploadedBy,
            "uploaded_at" => $pdo->query("SELECT NOW()")->fetchColumn(),
        ];
        ksort($extra);

        $stmt = $pdo->prepare("UPDATE kseb_enquiries SET extra_quotations = ?, quotation_seen = 0 WHERE id = ?");
        $stmt->execute([json_encode($extra, JSON_FORCE_OBJECT), $id]);
    }

    respond(["success" => true, "message" => "Quotation $slot attached", "quotation_name" => $originalName]);
}

/* ---------------- DELETE ---------------- */
if ($action === 'delete') {
    $id = (int)($json['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $sel = $pdo->prepare("SELECT quotation_pdf, enquiry_files, extra_quotations FROM kseb_enquiries WHERE id = ?");
    $sel->execute([$id]);
    $row = $sel->fetch();

    $pdo->prepare("DELETE FROM kseb_enquiries WHERE id = ?")->execute([$id]);

    if ($row) {
        $paths = array_column(json_decode($row['enquiry_files'] ?: '[]', true) ?: [], 'path');
        if (!empty($row['quotation_pdf'])) $paths[] = $row['quotation_pdf'];
        foreach (json_decode($row['extra_quotations'] ?? '' ?: '{}', true) ?: [] as $q) {
            $paths[] = $q['path'] ?? '';
        }
        foreach ($paths as $p) removeUpload($p);
    }

    respond(["success" => true, "message" => "Enquiry deleted"]);
}

respond(["success" => false, "message" => "Unknown action"], 400);

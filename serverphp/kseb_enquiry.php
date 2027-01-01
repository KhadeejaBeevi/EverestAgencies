<?php
/* =====================================================
   KSEB ENQUIRY
   One endpoint for the KSEB Enquiry page.

   GET  ?action=list                 -> all enquiries (newest first)
   GET  ?action=download&id=ID       -> quotation PDF with its ORIGINAL name
        &quotation=N                    (quotation 1 … quotation_count; default 1)
        &file=N                         (enquiry attachment N instead)
        &inline=1                       (open in the browser instead of saving)
   GET  ?action=notifications&uid=UID[&special=1]
                                     -> special user: new enquiries not yet seen
                                        + enquiries EDITED after a quotation was
                                        attached, not yet seen
                                        everyone: their enquiries whose quotation
                                        was attached (or replaced) and not yet seen
   POST action=add                   -> sales person adds an enquiry (multipart)
                                        quotation_count = number of quotation PDFs (1 – 10)
                                        quotation_no = Everest quotation number (optional)
                                        tender_id    = Tender Details row it came from (optional)
   POST action=update                -> edit an enquiry (multipart, keep_files = JSON paths,
                                        edited_by = name of the person editing,
                                        quotation_count, quotation_no = Everest quotation number)
   POST action=upload_quotation      -> quotation team attaches a PDF (multipart)
        slot=1 … quotation_count
   POST action=save_po               -> quotation converted to a PO (multipart):
                                        id, po_number, po_date (YYYY-MM-DD), quotation_number,
                                        po_added_by, po_file (PO PDF / image, optional on change)
                                        -> creates / updates the row in po_details (PO Details page)
   POST action=remove_po             -> {"id"} (JSON body) unlinks the PO and deletes its
                                        po_details row (refused once an invoice is entered)
   POST action=mark_lost             -> {"id","lost_reason","lost_note","lost_by"} (JSON body)
                                        quotation did not become an order (refused when a PO exists)
   POST action=clear_lost            -> {"id"} (JSON body) undo "Lost"
   POST action=save_imprest          -> order paid from IMPREST money, no PO (multipart):
                                        id, imprest_date (YYYY-MM-DD), imprest_note, imprest_by,
                                        imprest_invoice_no (optional),
                                        imprest_file (bill / receipt, optional)
   POST action=clear_imprest         -> {"id"} (JSON body) undo "Imprest"
   POST action=delete                -> remove an enquiry (JSON body)
   POST action=mark_seen             -> {"kind":"new"|"quotation"|"edited","ids":[..]} (JSON body)

   NUMBER OF QUOTATIONS
     quotation_count = how many quotation PDFs the enquiry needs (1 – MAX_QUOTATIONS).
     Usually 1 or 3; KSEB rarely asks for more.
     three_quotation is kept for older pages / Tender Details:
       1 = more than one quotation. A request that sends only three_quotation = 1
       (no quotation_count) means 3 quotations, as before.
     Quotation 1 is stored in the original quotation_* columns (so the
     notifications keep working); quotations 2, 3, 4 … are stored in
     extra_quotations as JSON: {"2": {path,name,uploaded_by,uploaded_at}, "3": {...}, ...}

   FROM TENDER DETAILS
     A tender (tender_details) can be added to KSEB Enquiry from the
     Tender Details page, by hand or automatically when the tender is
     marked "3 Quotation".
       tender_id    -> tender_details.id it came from (one enquiry per tender:
                       adding the same tender again returns duplicate = true)
       quotation_no -> the Everest quotation number (tender's everest_quotation_no),
                       shown with the enquiry details so the quotation team
                       knows which quotation the PDFs are for. Can also be typed for
                       enquiries added on the KSEB Enquiry page.

   EDITED / REPLACED
     Editing an enquiry that already has a quotation attached sets
       edited_after_quote = 1, edit_seen = 0, edited_at, edited_by
     -> the special user gets an "Edited" notification.
     The next quotation upload on that enquiry is a replacement for the
     edited enquiry: it sets quotation_replaced = 1 (and clears
     edited_after_quote) -> the person who added the enquiry gets a
     "Quotation replaced" notification.

   WHAT WAS EDITED
     edit_base = JSON {enquiry_details, emails, phones, quotation_no} as they
     were BEFORE the first edit since the quotations were last completed
     (or since the enquiry was added). The page compares it word by word
     with the current values and shows the added words in red. Set on the
     first edit only (later edits keep it, so every change since then stays
     red) and cleared when every quotation PDF has been uploaded again.
     Sent to the page as before_edit (null = nothing to show).

   EDIT COUNT
     edit_count = how many times the enquiry was saved with the Edit button
     (every edit, before or after a quotation). edited_at / edited_by hold
     the latest edit. The page shows it as "✎ 3×" and can filter 3+ edits.

   PO (purchase order) -> linked to the KSEB PO Details page
     When the quotation is converted into a purchase order, save_po writes
     ONE row in po_details (the table behind the PO Details page):
       area_name, area_executive (= added_by), account_status
       (Single Quotation / Three Quotations / "N Quotations"), quotation_number,
       quotation_date, quotation_image (copy of quotation 1 PDF),
       po_number, po_date, po_image (the PO file).
     The two rows point at each other:
       kseb_enquiries.po_details_id  -> po_details.id
       po_details.kseb_enquiry_id    -> kseb_enquiries.id
     The PO number / date / file shown on the enquiry are READ from
     po_details (LEFT JOIN), so editing the PO on the PO Details page
     shows here too, and deleting it there removes it here.
     Deleting an enquiry keeps its PO on the PO Details page.

   LOST (quotation did not become an order)
     is_lost = 1, lost_reason (chosen from a list on the page),
     lost_note (free text), lost_by, lost_at.
     Saving a PO or Imprest clears the Lost mark.

   IMPREST (order paid from the office's imprest money, so there is no PO)
     is_imprest = 1, imprest_date, imprest_note,
     imprest_file (bill / receipt, in uploads/kseb_enquiry/), imprest_by, imprest_at,
     imprest_invoice_no (our invoice number(s) for the order, typed on the page).
     The list adds imprest_invoice_date / imprest_invoice_amount from Tally's
     salesdata for that number, so Staff Performance counts it as billed.
     An enquiry has a PO OR Imprest, never both: each is refused while the other is saved.

   The table is created / upgraded automatically on first use.
===================================================== */

/* Most quotation PDFs one enquiry can have (same as MAX_QUOTATIONS on the page) */
const MAX_QUOTATIONS = 10;

/* Number of quotation PDFs a saved row needs.
   Rows saved before quotation_count existed: three_quotation = 1 -> 3, else 1. */
function quotationCount($row)
{
    $n = (int)($row['quotation_count'] ?? 0);
    if ($n >= 1) return min($n, MAX_QUOTATIONS);
    return (int)($row['three_quotation'] ?? 0) ? 3 : 1;
}

/* ---------------- DOWNLOAD (original file name) ----------------
   Handled before the API key check: a plain link / new tab cannot
   send the X-API-Key header (same as Enquiry Capture's
   enquiry_report.php?download=1). */
if (($_GET['action'] ?? '') === 'download') {
    try {
        // Shared connection settings (db_connect.php), no password in this file
        require_once __DIR__ . '/db_connect.php';
        $dl = db_connect("tally_db");
        if (!($dl instanceof mysqli) || $dl->connect_error) throw new Exception('No database connection');
        $dl->set_charset('utf8mb4');
        $id = (int)($_GET['id'] ?? 0);
        $st = $dl->prepare("SELECT * FROM kseb_enquiries WHERE id = ?");
        $st->bind_param("i", $id);
        $st->execute();
        $row = $st->get_result()->fetch_assoc();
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
    } elseif ($slot >= 2 && $slot <= MAX_QUOTATIONS) {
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

    // detectUploadType also recognises damaged PDFs saved before the fix
    $mime = detectUploadType($full) ?: ((new finfo(FILEINFO_MIME_TYPE))->file($full) ?: 'application/octet-stream');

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
require_once __DIR__ . '/po_invoice_lookup.php';   // PO number -> invoice in salesdata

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
            quotation_count TINYINT UNSIGNED NOT NULL DEFAULT 1,
            quotation_pdf VARCHAR(500) NULL,
            quotation_original_name VARCHAR(255) NULL,
            quotation_uploaded_by VARCHAR(255) NULL,
            quotation_uploaded_at DATETIME NULL,
            extra_quotations TEXT NULL,
            admin_seen TINYINT(1) NOT NULL DEFAULT 0,
            quotation_seen TINYINT(1) NOT NULL DEFAULT 0,
            edited_after_quote TINYINT(1) NOT NULL DEFAULT 0,
            edit_seen TINYINT(1) NOT NULL DEFAULT 1,
            edited_at DATETIME NULL,
            edited_by VARCHAR(255) NULL,
            quotation_replaced TINYINT(1) NOT NULL DEFAULT 0,
            edit_count INT NOT NULL DEFAULT 0,
            po_details_id INT NULL,
            po_added_by VARCHAR(255) NULL,
            po_added_at DATETIME NULL,
            is_lost TINYINT(1) NOT NULL DEFAULT 0,
            lost_reason VARCHAR(255) NULL,
            lost_note TEXT NULL,
            lost_by VARCHAR(255) NULL,
            lost_at DATETIME NULL,
            is_imprest TINYINT(1) NOT NULL DEFAULT 0,
            imprest_date DATE NULL,
            imprest_note TEXT NULL,
            imprest_file VARCHAR(500) NULL,
            imprest_file_name VARCHAR(255) NULL,
            imprest_by VARCHAR(255) NULL,
            imprest_at DATETIME NULL,
            tender_id INT NULL,
            quotation_no VARCHAR(150) NULL,
            KEY idx_tender_id (tender_id)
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
    // Added later: any number of quotations (1 – MAX_QUOTATIONS).
    // Old rows: "3 Quotation" ticked -> 3, the rest -> 1.
    if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE 'quotation_count'")->fetch()) {
        $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN quotation_count TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER three_quotation");
        $pdo->exec("UPDATE kseb_enquiries SET quotation_count = 3 WHERE three_quotation = 1");
    }
    // Added later: "Edited" (after quotation) / "Replaced" notifications.
    //   edited_after_quote = 1 -> enquiry was edited after a quotation was attached
    //   edit_seen          = 0 -> special user has not seen that edit yet
    //   quotation_replaced = 1 -> quotation uploaded again after that edit
    // Old rows get the "nothing to notify" values.
    $editCols = [
        'edited_after_quote' => "TINYINT(1) NOT NULL DEFAULT 0",
        'edit_seen'          => "TINYINT(1) NOT NULL DEFAULT 1",
        'edited_at'          => "DATETIME NULL",
        'edited_by'          => "VARCHAR(255) NULL",
        'quotation_replaced' => "TINYINT(1) NOT NULL DEFAULT 0",
    ];
    foreach ($editCols as $col => $def) {
        if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE '$col'")->fetch()) {
            $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN $col $def");
        }
    }
    // Added later: how many times each enquiry was edited.
    // Edits were not counted before, so old rows that are known to have been
    // edited (marked Edited / Replaced) start at 1, the rest at 0.
    if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE 'edit_count'")->fetch()) {
        $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN edit_count INT NOT NULL DEFAULT 0");
        $pdo->exec("UPDATE kseb_enquiries SET edit_count = 1 WHERE edited_after_quote = 1 OR quotation_replaced = 1");
    }
    // Added later: values before the edit (see WHAT WAS EDITED)
    if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE 'edit_base'")->fetch()) {
        $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN edit_base TEXT NULL");
    }
    // Added later: link to the PO Details page when the quotation becomes a PO
    $poCols = [
        'po_details_id' => "INT NULL",
        'po_added_by'   => "VARCHAR(255) NULL",
        'po_added_at' => "DATETIME NULL",
    ];
    foreach ($poCols as $col => $def) {
        if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE '$col'")->fetch()) {
            $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN $col $def");
        }
    }
    // Added later: quotation LOST (no order) + the reason
    $lostCols = [
        'is_lost'     => "TINYINT(1) NOT NULL DEFAULT 0",
        'lost_reason' => "VARCHAR(255) NULL",
        'lost_note'   => "TEXT NULL",
        'lost_by'     => "VARCHAR(255) NULL",
        'lost_at'     => "DATETIME NULL",
    ];
    foreach ($lostCols as $col => $def) {
        if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE '$col'")->fetch()) {
            $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN $col $def");
        }
    }
    // Added later: order paid from IMPREST money (no PO)
    $imprestCols = [
        'is_imprest'        => "TINYINT(1) NOT NULL DEFAULT 0",
        'imprest_date'      => "DATE NULL",
        'imprest_note'      => "TEXT NULL",
        'imprest_file'      => "VARCHAR(500) NULL",
        'imprest_file_name' => "VARCHAR(255) NULL",
        'imprest_by'        => "VARCHAR(255) NULL",
        'imprest_at'        => "DATETIME NULL",
        'imprest_invoice_no'=> "VARCHAR(150) NULL",
    ];
    foreach ($imprestCols as $col => $def) {
        if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE '$col'")->fetch()) {
            $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN $col $def");
        }
    }
    // Added later: enquiry added from Tender Details + Everest quotation number
    $tenderCols = [
        'tender_id'    => "INT NULL",
        'quotation_no' => "VARCHAR(150) NULL",
    ];
    foreach ($tenderCols as $col => $def) {
        if (!$pdo->query("SHOW COLUMNS FROM kseb_enquiries LIKE '$col'")->fetch()) {
            $pdo->exec("ALTER TABLE kseb_enquiries ADD COLUMN $col $def");
            if ($col === 'tender_id') $pdo->exec("ALTER TABLE kseb_enquiries ADD INDEX idx_tender_id (tender_id)");
        }
    }
} catch (PDOException $e) {
    respond(["success" => false, "message" => "Could not prepare table"], 500);
}

// po_details (PO Details page): add the link back to the enquiry.
// Kept separate so the enquiry page still works if po_details is missing.
$poTableReady = false;
try {
    if ($pdo->query("SHOW TABLES LIKE 'po_details'")->fetch()) {
        if (!$pdo->query("SHOW COLUMNS FROM po_details LIKE 'kseb_enquiry_id'")->fetch()) {
            $pdo->exec("ALTER TABLE po_details ADD COLUMN kseb_enquiry_id INT NULL");
        }
        // PO added on the Tender Details page -> tender_details.id
        if (!$pdo->query("SHOW COLUMNS FROM po_details LIKE 'tender_id'")->fetch()) {
            $pdo->exec("ALTER TABLE po_details ADD COLUMN tender_id INT NULL");
        }
        $poTableReady = true;
    }
} catch (PDOException $e) {
    $poTableReady = false;
}

/* Folder the PO Details page keeps its files in (get_po.php serves /serverphp/uploads/po/NAME) */
define('PO_DIR', __DIR__ . '/uploads/po/');

/* Work out the real type of an uploaded file from its content.
   finfo alone rejects some valid files (e.g. PDFs from scanners/mail apps
   that have a few bytes before "%PDF-", or servers whose magic DB reports
   application/x-pdf / application/octet-stream), so fall back to checking
   the file signature ourselves. Returns one of the allowed MIME types or null. */
function detectUploadType($tmp)
{
    static $aliases = [
        'application/pdf'   => 'application/pdf',
        'application/x-pdf' => 'application/pdf',
        'application/acrobat' => 'application/pdf',
        'image/jpeg'  => 'image/jpeg',
        'image/pjpeg' => 'image/jpeg',
        'image/png'   => 'image/png',
        'image/x-png' => 'image/png',
        'image/webp'  => 'image/webp',
        'image/gif'   => 'image/gif',
    ];

    $mime = class_exists('finfo') ? (new finfo(FILEINFO_MIME_TYPE))->file($tmp) : '';
    if ($mime && isset($aliases[$mime])) return $aliases[$mime];

    $h = @fopen($tmp, 'rb');
    $head = $h ? (string)fread($h, 1024) : '';
    if ($h) fclose($h);

    // PDF readers accept "%PDF-" anywhere in the first 1 KB
    if (strpos($head, '%PDF-') !== false) return 'application/pdf';
    if (strncmp($head, "\xFF\xD8\xFF", 3) === 0) return 'image/jpeg';
    if (strncmp($head, "\x89PNG\r\n\x1A\n", 8) === 0) return 'image/png';
    if (strncmp($head, 'GIF87a', 6) === 0 || strncmp($head, 'GIF89a', 6) === 0) return 'image/gif';
    if (strncmp($head, 'RIFF', 4) === 0 && substr($head, 8, 4) === 'WEBP') return 'image/webp';
    return null;
}

/* Fix common damage in saved PDFs so every viewer opens them:
   - junk/blank lines before "%PDF-" (offsets inside such files are counted
     from "%PDF-", so dropping the prefix makes them line up again)
   - a cut-off ending: "startxref" with no offset and/or no "%%EOF"
   Only touches the file when one of these problems is found. */
function repairPdf($path)
{
    $data = @file_get_contents($path);
    if ($data === false || $data === '') return;

    $changed = false;
    $start = strpos($data, '%PDF-');
    if ($start === false) return;
    if ($start > 0) {
        $data = substr($data, $start);
        $changed = true;
    }

    $tail = substr($data, -1024);
    if (strpos($tail, '%%EOF') === false) {
        $trimmed = rtrim($data);
        if (substr($trimmed, -9) === 'startxref') {
            // Offset is missing: point it at the last classic xref table
            if (preg_match_all('/(?:^|[\r\n])xref[\r\n ]/', $trimmed, $m, PREG_OFFSET_CAPTURE)) {
                $last = end($m[0]);
                $pos  = $last[1] + (($last[0][0] === "\r" || $last[0][0] === "\n") ? 1 : 0);
                $data = $trimmed . "\n" . $pos . "\n%%EOF\n";
            } else {
                $data = $trimmed . "\n0\n%%EOF\n"; // viewers rebuild the table
            }
        } else {
            $data = rtrim($data) . "\n%%EOF\n";
        }
        $changed = true;
    }

    if ($changed) @file_put_contents($path, $data);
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
        if ((int)$_FILES[$field]['size'][$i] === 0) {
            respond(["success" => false, "message" => "$name is empty (0 bytes) - please re-save or re-download it and attach again"], 400);
        }
        $mime = detectUploadType($tmp);

        if ($mime === null || !isset($allowed[$mime])) {
            respond(["success" => false, "message" => "$name: only PDF or image files are allowed (this file looks damaged or is not a real PDF/image)"], 400);
        }
        if ($_FILES[$field]['size'][$i] > 15 * 1024 * 1024) {
            respond(["success" => false, "message" => "$name is larger than 15 MB"], 400);
        }

        $fileName = "enq_" . time() . "_" . bin2hex(random_bytes(5)) . "." . $allowed[$mime];
        if (!move_uploaded_file($tmp, $absDir . $fileName)) {
            respond(["success" => false, "message" => "Could not save $name"], 500);
        }
        if ($mime === 'application/pdf') repairPdf($absDir . $fileName);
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

/* Number of quotations asked for in an add / update request.
   quotation_count (new page) wins; otherwise three_quotation (older page,
   Tender Details): ticked -> keep a saved count above 1, or 3; unticked -> 1. */
function requestedQuotationCount($in, $row = null)
{
    if (isset($in['quotation_count']) && trim((string)$in['quotation_count']) !== '') {
        return max(1, min(MAX_QUOTATIONS, (int)$in['quotation_count']));
    }
    if (!flag($in['three_quotation'] ?? 0)) return 1;
    $saved = $row ? quotationCount($row) : 0;
    return $saved > 1 ? $saved : 3;
}

/* PO Details "Account Status" for a number of quotations */
function accountStatusFor($count)
{
    if ($count <= 1) return 'Single Quotation';
    if ($count === 3) return 'Three Quotations';
    return "$count Quotations";
}

/* True when the row has at least one quotation PDF attached (any slot) */
function hasAnyQuotation($row)
{
    if (!empty($row['quotation_pdf'])) return true;
    $extra = json_decode($row['extra_quotations'] ?? '' ?: '{}', true) ?: [];
    foreach ($extra as $q) {
        if (!empty($q['path'])) return true;
    }
    return false;
}

/* Quotation number = the "EV-…" part of a text / quotation file name:
   "SUSPENSION CLAMP, DEAD END CLAMP EV-1563.pdf" -> "EV-1563",
   "200 FUSE UNIT EV 1583.pdf" -> "EV-1583", "X_EV.1600" -> "EV-1600".
   Returns "" when there is no EV number. */
function evNumberFrom($text)
{
    if (!preg_match('~(?<![A-Za-z0-9])EV[\s._\-/\x{2010}-\x{2015}]*(\d+(?:\s*[-/]\s*\d+)*)~iu', (string)$text, $m)) {
        return '';
    }
    return 'EV-' . preg_replace('/\s+/', '', $m[1]);
}

/* Row as the page expects it: lists decoded, quotation_name = original name,
   quotations = [slot1, slot2, … slotN] (N = quotation_count),
   each {path, name, uploaded_by, uploaded_at} or null */
function formatRow($r)
{
    $r['emails'] = json_decode($r['emails'] ?: '[]', true) ?: [];
    $r['phones'] = json_decode($r['phones'] ?: '[]', true) ?: [];
    $r['enquiry_files'] = json_decode($r['enquiry_files'] ?: '[]', true) ?: [];
    $r['quotation_name'] = $r['quotation_original_name']
        ?: ($r['quotation_pdf'] ? basename($r['quotation_pdf']) : null);
    $r['admin_seen'] = (int)$r['admin_seen'];
    $r['quotation_seen'] = (int)$r['quotation_seen'];
    $r['quotation_count'] = quotationCount($r);
    $r['three_quotation'] = $r['quotation_count'] > 1 ? 1 : 0;
    $r['edited_after_quote'] = (int)($r['edited_after_quote'] ?? 0);
    $r['edit_seen'] = (int)($r['edit_seen'] ?? 1);
    $r['quotation_replaced'] = (int)($r['quotation_replaced'] ?? 0);
    $r['edit_count'] = (int)($r['edit_count'] ?? 0);
    // Values before the edit -> the page shows what was added in red
    $base = json_decode((string)($r['edit_base'] ?? ''), true);
    $r['before_edit'] = is_array($base) ? $base : null;
    unset($r['edit_base']);
    // From Tender Details + Everest quotation number
    $r['tender_id'] = !empty($r['tender_id']) ? (int)$r['tender_id'] : null;
    $r['quotation_no'] = (string)($r['quotation_no'] ?? '');
    // PO fields come from the linked po_details row (see LIST)
    $r['po_details_id'] = $r['po_details_id'] ? (int)$r['po_details_id'] : null;
    $r['po_number'] = $r['po_number'] ?? null;
    $r['po_date'] = $r['po_date'] ?? null;
    $r['po_file'] = !empty($r['po_image']) ? 'uploads/po/' . $r['po_image'] : null;
    $r['po_invoice_number'] = $r['po_invoice_number'] ?? null;
    unset($r['po_image']);
    // Lost (no order)
    $r['is_lost'] = (int)($r['is_lost'] ?? 0);
    $r['lost_reason'] = $r['lost_reason'] ?? null;
    $r['lost_note'] = $r['lost_note'] ?? null;
    $r['lost_by'] = $r['lost_by'] ?? null;
    $r['lost_at'] = $r['lost_at'] ?? null;
    // Imprest (paid from imprest money, no PO)
    $r['is_imprest'] = (int)($r['is_imprest'] ?? 0);
    $r['imprest_date'] = $r['imprest_date'] ?? null;
    $r['imprest_note'] = $r['imprest_note'] ?? null;
    $r['imprest_file'] = $r['imprest_file'] ?? null;
    $r['imprest_file_name'] = $r['imprest_file_name'] ?? null;
    $r['imprest_by'] = $r['imprest_by'] ?? null;
    $r['imprest_at'] = $r['imprest_at'] ?? null;
    $r['imprest_invoice_no'] = (string)($r['imprest_invoice_no'] ?? '');
    $r['imprest_invoice_date'] = $r['imprest_invoice_date'] ?? null;
    $r['imprest_invoice_amount'] = isset($r['imprest_invoice_amount']) ? (float)$r['imprest_invoice_amount'] : null;

    $extra = json_decode($r['extra_quotations'] ?? '' ?: '{}', true) ?: [];
    $quotations = [
        $r['quotation_pdf'] ? [
            "path"        => $r['quotation_pdf'],
            "name"        => $r['quotation_name'],
            "uploaded_by" => $r['quotation_uploaded_by'],
            "uploaded_at" => $r['quotation_uploaded_at'],
        ] : null,
    ];
    for ($slot = 2; $slot <= $r['quotation_count']; $slot++) {
        $quotations[] = !empty($extra[$slot]['path']) ? $extra[$slot] : null;
    }
    $r['quotations'] = $quotations;
    unset($r['extra_quotations']);
    return $r;
}

$method = $_SERVER['REQUEST_METHOD'];
$json   = json_decode(file_get_contents("php://input"), true) ?: [];
$action = $_GET['action'] ?? $_POST['action'] ?? $json['action'] ?? 'list';

/* ---------------- LIST ---------------- */
if ($method === 'GET' && $action === 'list') {
    // Linked POs saved earlier with the full quotation file name as the
    // quotation number ("200 FUSE UNIT EV 1583") -> just "EV-1583"
    if ($poTableReady) {
        try {
            $fix = $pdo->prepare("UPDATE po_details SET quotation_number = ? WHERE id = ?");
            $old = $pdo->query("SELECT id, quotation_number FROM po_details
                                WHERE kseb_enquiry_id IS NOT NULL AND quotation_number LIKE '%EV%'");
            foreach ($old->fetchAll() as $p) {
                $ev = evNumberFrom($p['quotation_number']);
                if ($ev !== '' && $ev !== $p['quotation_number']) $fix->execute([$ev, $p['id']]);
            }
        } catch (PDOException $e) {
            // never stop the list because of this clean-up
        }
    }

    // PO number / date / file are read live from the PO Details page's table
    $sql = $poTableReady
        ? "SELECT e.*, p.po_number, p.po_date, p.po_image, p.invoice_number AS po_invoice_number
           FROM kseb_enquiries e
           LEFT JOIN po_details p ON p.id = e.po_details_id
           ORDER BY e.created_at DESC, e.id DESC"
        : "SELECT * FROM kseb_enquiries ORDER BY created_at DESC, id DESC";
    $rows = $pdo->query($sql)->fetchAll();

    // Billed? Invoice from Tally's salesdata (PO number in EveInvVchOrderNos),
    // same as the PO Details page. Falls back to the invoice typed on PO Details.
    if (array_filter(array_column($rows, 'po_number'))) {
        try {
            $invoiceMap = loadPoInvoiceMap();   // salesdata is in the salescollection database
            foreach ($rows as &$row) {
                $inv = poInvoiceSummary($invoiceMap, $row['po_number'] ?? '');
                if ($inv) {
                    $row['po_invoice_number'] = $inv['invoice_number'];
                    $row['po_invoice_date']   = $inv['invoice_date'];
                    $row['po_invoice_amount'] = $inv['invoice_amount'];
                }
            }
            unset($row);
        } catch (Throwable $e) {
            // salesdata not readable -> keep the typed invoice number
        }
    }

    // Imprest orders: invoice typed on the page -> date / amount from salesdata
    $typedInvoices = [];
    foreach ($rows as $row) {
        if ((int)($row['is_imprest'] ?? 0) === 1 && trim((string)($row['imprest_invoice_no'] ?? '')) !== '') {
            $typedInvoices[] = $row['imprest_invoice_no'];
        }
    }
    if ($typedInvoices) {
        $byNumber = loadInvoicesByNumber($typedInvoices);
        foreach ($rows as &$row) {
            if ((int)($row['is_imprest'] ?? 0) !== 1) continue;
            $inv = invoiceNumbersSummary($byNumber, $row['imprest_invoice_no'] ?? '');
            if ($inv) {
                $row['imprest_invoice_date']   = $inv['invoice_date'];
                $row['imprest_invoice_amount'] = $inv['invoice_amount'];
            }
        }
        unset($row);
    }

    respond(["success" => true, "data" => array_map('formatRow', $rows)]);
}

/* ---------------- NOTIFICATIONS ---------------- */
if ($method === 'GET' && $action === 'notifications') {
    $uid = trim((string)($_GET['uid'] ?? ''));
    $out = ["success" => true, "new_enquiries" => [], "edited_enquiries" => [], "quotations_ready" => []];

    if (!empty($_GET['special'])) {
        $rows = $pdo->query("SELECT * FROM kseb_enquiries WHERE admin_seen = 0 ORDER BY created_at DESC")->fetchAll();
        $out['new_enquiries'] = array_map('formatRow', $rows);

        // Edited after the quotation was attached, not yet seen
        $rows = $pdo->query("SELECT * FROM kseb_enquiries WHERE edit_seen = 0 ORDER BY edited_at DESC")->fetchAll();
        $out['edited_enquiries'] = array_map('formatRow', $rows);
    }
    if ($uid !== '') {
        // quotation_replaced = 1 in a row -> show it as "Quotation replaced"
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

/* ---------------- TENDER POs (Tender Details page, see TENDER PO below) ---------------- */
if ($method === 'GET' && $action === 'tender_pos') {
    if (!$poTableReady) respond(["success" => true, "pos" => (object)[]]);

    $rows = $pdo->query("
        SELECT p.id, p.tender_id, p.po_number, p.po_date, p.po_image, p.invoice_number, p.quotation_number
        FROM po_details p WHERE p.tender_id IS NOT NULL
        UNION
        SELECT p.id, e.tender_id, p.po_number, p.po_date, p.po_image, p.invoice_number, p.quotation_number
        FROM kseb_enquiries e JOIN po_details p ON p.id = e.po_details_id
        WHERE e.tender_id IS NOT NULL
    ")->fetchAll();

    $pos = [];
    foreach ($rows as $r) {
        $pos[(string)(int)$r['tender_id']] = [
            "po_details_id"    => (int)$r['id'],
            "po_number"        => (string)$r['po_number'],
            "po_date"          => $r['po_date'],
            "po_image"         => (string)$r['po_image'],
            "invoice_number"   => (string)$r['invoice_number'],
            "quotation_number" => (string)$r['quotation_number'],
        ];
    }
    respond(["success" => true, "pos" => (object)$pos]);
}

if ($method !== 'POST') {
    respond(["success" => false, "message" => "Unsupported request"], 405);
}

/* ---------------- MARK NOTIFICATION SEEN ---------------- */
if ($action === 'mark_seen') {
    $ids  = array_values(array_filter(array_map('intval', (array)($json['ids'] ?? []))));
    $kind = $json['kind'] ?? '';
    $col  = $kind === 'quotation' ? 'quotation_seen' : ($kind === 'edited' ? 'edit_seen' : 'admin_seen');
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
    $tenderId    = (int)($in['tender_id'] ?? 0);
    $quotationNo = mb_substr(trim((string)($in['quotation_no'] ?? '')), 0, 150);
    $qCount      = requestedQuotationCount($in);

    if ($areaName === '') respond(["success" => false, "message" => "Area is required"], 400);
    if ($details === '' && !$hasUpload) {
        respond(["success" => false, "message" => "Type the enquiry details or attach a file"], 400);
    }

    foreach ($emails as $e) {
        if (!filter_var($e, FILTER_VALIDATE_EMAIL)) {
            respond(["success" => false, "message" => "Invalid email: $e"], 400);
        }
    }

    // One enquiry per tender
    if ($tenderId > 0) {
        $dup = $pdo->prepare("SELECT id FROM kseb_enquiries WHERE tender_id = ? LIMIT 1");
        $dup->execute([$tenderId]);
        if ($existingId = $dup->fetchColumn()) {
            respond([
                "success" => false,
                "duplicate" => true,
                "existing_id" => (int)$existingId,
                "message" => "This tender is already in KSEB Enquiry",
            ]);
        }
    }

    $files = saveEnquiryFiles('enquiry_files');

    // admin_seen = 0 -> the special user gets the "new enquiry" notification
    $stmt = $pdo->prepare("
        INSERT INTO kseb_enquiries
            (area_id, area_name, area_type, emails, phones, enquiry_details, enquiry_files,
             added_by, added_by_uid, three_quotation, quotation_count, tender_id, quotation_no,
             admin_seen, quotation_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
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
        $qCount > 1 ? 1 : 0,
        $qCount,
        $tenderId > 0 ? $tenderId : null,
        $quotationNo !== '' ? $quotationNo : null,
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
    $qCount   = requestedQuotationCount($in, $row);
    // Not sent (older page) -> keep the saved quotation number
    $quotationNo = array_key_exists('quotation_no', $in)
        ? mb_substr(trim((string)$in['quotation_no']), 0, 150)
        : (string)($row['quotation_no'] ?? '');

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

    // Edited after a quotation was attached -> "Edited" notification for the
    // special user (checked before extra quotation PDFs may be removed below)
    $editedAfterQuote = hasAnyQuotation($row);

    $files = array_merge($kept, saveEnquiryFiles('enquiry_files'));

    // Fewer quotations than before -> PDFs above the new number are removed
    $extra = json_decode($row['extra_quotations'] ?? '' ?: '{}', true) ?: [];
    foreach ($extra as $slot => $q) {
        if ((int)$slot > $qCount) {
            $removed[] = $q['path'] ?? '';
            unset($extra[$slot]);
        }
    }
    ksort($extra);

    $editedBy = mb_substr(trim($in['edited_by'] ?? ''), 0, 255);

    // First edit since the quotations were completed: keep the values as they
    // were, so the page can show what this and any later edit changed.
    $editBase = $row['edit_base'] ?? null;
    if ($editBase === null || $editBase === '') {
        $editBase = json_encode([
            "enquiry_details" => (string)($row['enquiry_details'] ?? ''),
            "emails"          => json_decode($row['emails'] ?: '[]', true) ?: [],
            "phones"          => json_decode($row['phones'] ?: '[]', true) ?: [],
            "quotation_no"    => (string)($row['quotation_no'] ?? ''),
        ], JSON_UNESCAPED_UNICODE);
    }

    // Every save counts as one edit; edited_at / edited_by = the latest edit
    $stmt = $pdo->prepare("
        UPDATE kseb_enquiries
        SET area_id = ?, area_name = ?, area_type = ?, emails = ?, phones = ?,
            enquiry_details = ?, enquiry_files = ?, three_quotation = ?, quotation_count = ?,
            extra_quotations = ?, quotation_no = ?, edit_base = ?,
            edit_count = edit_count + 1, edited_at = NOW(), edited_by = ?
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
        $qCount > 1 ? 1 : 0,
        $qCount,
        $extra ? json_encode($extra, JSON_FORCE_OBJECT) : null,
        $quotationNo !== '' ? $quotationNo : null,
        $editBase,
        $editedBy,
        $id,
    ]);

    if ($editedAfterQuote) {
        // A new edit starts a new round: any earlier "Replaced" mark is cleared
        $pdo->prepare("
            UPDATE kseb_enquiries
            SET edited_after_quote = 1, edit_seen = 0, quotation_replaced = 0
            WHERE id = ?
        ")->execute([$id]);
    }

    foreach ($removed as $p) removeUpload($p);

    respond([
        "success" => true,
        "message" => "Enquiry updated",
        "edited_after_quote" => $editedAfterQuote,
        "edit_count" => (int)$row['edit_count'] + 1,
    ]);
}

/* ---------------- UPLOAD QUOTATION PDF ---------------- */
if ($action === 'upload_quotation') {
    $id   = (int)($_POST['id'] ?? 0);
    $slot = (int)($_POST['slot'] ?? 1);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);
    if ($slot < 1 || $slot > MAX_QUOTATIONS) respond(["success" => false, "message" => "Invalid quotation number"], 400);

    $existing = $pdo->prepare("SELECT quotation_pdf, three_quotation, quotation_count, extra_quotations, edited_after_quote, edited_at, edit_base FROM kseb_enquiries WHERE id = ?");
    $existing->execute([$id]);
    $row = $existing->fetch();
    if (!$row) respond(["success" => false, "message" => "Enquiry not found"], 404);

    $qCount = quotationCount($row);
    if ($slot > $qCount) {
        respond([
            "success" => false,
            "message" => $qCount === 1
                ? "This enquiry needs only 1 quotation"
                : "This enquiry needs only $qCount quotations",
        ], 400);
    }

    if (!isset($_FILES['quotation_pdf']) || $_FILES['quotation_pdf']['error'] !== UPLOAD_ERR_OK) {
        respond(["success" => false, "message" => "Please choose a PDF file"], 400);
    }

    $file = $_FILES['quotation_pdf'];
    $ext  = strtolower(pathinfo($file['name'], PATHINFO_EXTENSION));

    // Check the real file content, not just the name
    if ($ext !== 'pdf' || detectUploadType($file['tmp_name']) !== 'application/pdf') {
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
    repairPdf($absDir . $fileName);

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

    // Uploaded after the enquiry was edited -> it is the replacement quotation:
    // the person who added the enquiry gets "Quotation replaced"
    $replaced = (int)($row['edited_after_quote'] ?? 0) === 1;
    if ($replaced) {
        $pdo->prepare("UPDATE kseb_enquiries SET quotation_replaced = 1, edited_after_quote = 0 WHERE id = ?")
            ->execute([$id]);
    }

    // Every quotation PDF uploaded after the edit -> the edit is handled:
    // the red "what was edited" marks go (see WHAT WAS EDITED)
    if (!empty($row['edit_base'])) {
        $sel = $pdo->prepare("SELECT * FROM kseb_enquiries WHERE id = ?");
        $sel->execute([$id]);
        $now = $sel->fetch();
        $after = (string)($row['edited_at'] ?? '');
        $fresh = fn($at) => $at !== null && $at !== '' && (string)$at >= $after;
        $all = $now && !empty($now['quotation_pdf']) && $fresh($now['quotation_uploaded_at'] ?? '');
        $extraNow = $now ? (json_decode($now['extra_quotations'] ?? '' ?: '{}', true) ?: []) : [];
        for ($q = 2; $all && $q <= quotationCount($now); $q++) {
            if (empty($extraNow[$q]['path']) || !$fresh($extraNow[$q]['uploaded_at'] ?? '')) $all = false;
        }
        if ($all) {
            $pdo->prepare("UPDATE kseb_enquiries SET edit_base = NULL WHERE id = ?")->execute([$id]);
        }
    }

    respond([
        "success" => true,
        "message" => "Quotation $slot " . ($replaced ? "replaced" : "attached"),
        "quotation_name" => $originalName,
        "replaced" => $replaced,
    ]);
}

/* ---------------- SAVE PO (-> PO Details page) ----------------
   Creates the po_details row the first time, updates it afterwards. */
if ($action === 'save_po') {
    if (!$poTableReady) respond(["success" => false, "message" => "PO Details table (po_details) not found"], 500);

    $id = (int)($_POST['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $sel = $pdo->prepare("SELECT * FROM kseb_enquiries WHERE id = ?");
    $sel->execute([$id]);
    $row = $sel->fetch();
    if (!$row) respond(["success" => false, "message" => "Enquiry not found"], 404);
    if (!hasAnyQuotation($row)) {
        respond(["success" => false, "message" => "Attach the quotation before adding the PO"], 400);
    }
    if ((int)($row['is_imprest'] ?? 0)) {
        respond(["success" => false, "message" => "This enquiry is marked as Imprest — remove the Imprest first"], 400);
    }

    $poNumber = mb_substr(trim((string)($_POST['po_number'] ?? '')), 0, 100);
    if ($poNumber === '') respond(["success" => false, "message" => "PO number is required"], 400);

    $poDate = trim((string)($_POST['po_date'] ?? ''));
    if ($poDate !== '') {
        $d = DateTime::createFromFormat('Y-m-d', $poDate);
        if (!$d || $d->format('Y-m-d') !== $poDate) respond(["success" => false, "message" => "Invalid PO date"], 400);
    }
    $quotationNumber = mb_substr(trim((string)($_POST['quotation_number'] ?? '')), 0, 100);
    $addedBy = mb_substr(trim((string)($_POST['po_added_by'] ?? '')), 0, 255);

    // Linked po_details row (may have been deleted on the PO Details page)
    $po = null;
    if (!empty($row['po_details_id'])) {
        $st = $pdo->prepare("SELECT * FROM po_details WHERE id = ?");
        $st->execute([(int)$row['po_details_id']]);
        $po = $st->fetch() ?: null;
    }

    if (!is_dir(PO_DIR)) mkdir(PO_DIR, 0755, true);

    // New PO file (PDF or image)
    $poImage = $po['po_image'] ?? '';
    if (isset($_FILES['po_file']) && $_FILES['po_file']['error'] !== UPLOAD_ERR_NO_FILE) {
        if ($_FILES['po_file']['error'] !== UPLOAD_ERR_OK) respond(["success" => false, "message" => "PO file upload failed"], 400);
        if ($_FILES['po_file']['size'] > 15 * 1024 * 1024) respond(["success" => false, "message" => "PO file must be smaller than 15 MB"], 400);
        $allowed = ['application/pdf' => 'pdf', 'image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp'];
        $mime = detectUploadType($_FILES['po_file']['tmp_name']);
        if ($mime === null || !isset($allowed[$mime])) respond(["success" => false, "message" => "PO file must be a PDF or image"], 400);
        $newName = time() . "_" . bin2hex(random_bytes(4)) . "." . $allowed[$mime];
        if (!move_uploaded_file($_FILES['po_file']['tmp_name'], PO_DIR . $newName)) {
            respond(["success" => false, "message" => "Could not save the PO file"], 500);
        }
        if ($mime === 'application/pdf') repairPdf(PO_DIR . $newName);
        if ($poImage !== '' && basename($poImage) === $poImage && is_file(PO_DIR . $poImage)) @unlink(PO_DIR . $poImage);
        $poImage = $newName;
    }
    if ($poImage === '' && !$po) {
        respond(["success" => false, "message" => "Attach the PO PDF / image"], 400);
    }

    // Quotation 1 PDF copied into the PO folder (the PO Details page owns / deletes its own files)
    $quotationImage = $po['quotation_image'] ?? '';
    if ($quotationImage === '' && !empty($row['quotation_pdf'])) {
        $src = __DIR__ . '/' . $row['quotation_pdf'];
        if (strpos($row['quotation_pdf'], '..') === false && is_file($src)) {
            $copy = time() . "_" . bin2hex(random_bytes(4)) . "_quotation.pdf";
            if (@copy($src, PO_DIR . $copy)) $quotationImage = $copy;
        }
    }

    // Only the "EV-…" number is kept, also when the page sends a full file name.
    // Nothing sent / no EV in it: the EV number in a quotation PDF's name.
    $quotationNumber = evNumberFrom($quotationNumber) ?: $quotationNumber;
    if ($quotationNumber === '' || evNumberFrom($quotationNumber) === '') {
        $names = [(string)($row['quotation_original_name'] ?? '')];
        $extra = json_decode($row['extra_quotations'] ?? '' ?: '{}', true) ?: [];
        ksort($extra);
        foreach ($extra as $q) {
            $names[] = (string)($q['name'] ?? '');
        }
        foreach ($names as $n) {
            if (($ev = evNumberFrom($n)) !== '') {
                $quotationNumber = $ev;
                break;
            }
        }
    }
    if ($quotationNumber === '' && $po) $quotationNumber = (string)$po['quotation_number'];

    $values = [
        'area_name'        => trim($row['area_name'] . ($row['area_type'] ? " ({$row['area_type']})" : '')),
        'area_executive'   => (string)$row['added_by'],
        'account_status'   => accountStatusFor(quotationCount($row)),
        'quotation_number' => (string)$quotationNumber,
        'quotation_date'   => $row['quotation_uploaded_at'] ? substr($row['quotation_uploaded_at'], 0, 10) : null,
        'quotation_image'  => $quotationImage,
        'po_number'        => $poNumber,
        'po_date'          => $poDate !== '' ? $poDate : null,
        'po_image'         => $poImage,
        'kseb_enquiry_id'  => $id,
    ];

    if ($po) {
        $set = implode(', ', array_map(fn($c) => "$c = ?", array_keys($values)));
        $pdo->prepare("UPDATE po_details SET $set WHERE id = ?")
            ->execute([...array_values($values), (int)$po['id']]);
        $poId = (int)$po['id'];
    } else {
        $cols = implode(', ', array_keys($values));
        $marks = implode(', ', array_fill(0, count($values), '?'));
        $pdo->prepare("INSERT INTO po_details ($cols) VALUES ($marks)")->execute(array_values($values));
        $poId = (int)$pdo->lastInsertId();
    }

    // A PO arrived -> the enquiry is no longer "Lost"
    $pdo->prepare("
        UPDATE kseb_enquiries
        SET po_details_id = ?, po_added_by = ?, po_added_at = NOW(),
            is_lost = 0, lost_reason = NULL, lost_note = NULL, lost_by = NULL, lost_at = NULL
        WHERE id = ?
    ")->execute([$poId, $addedBy, $id]);

    respond(["success" => true, "message" => $po ? "PO updated" : "PO added to PO Details", "po_details_id" => $poId]);
}

/* ---------------- REMOVE PO ---------------- */
if ($action === 'remove_po') {
    $id = (int)($json['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $sel = $pdo->prepare("SELECT po_details_id FROM kseb_enquiries WHERE id = ?");
    $sel->execute([$id]);
    $poId = (int)($sel->fetchColumn() ?: 0);

    if ($poId && $poTableReady) {
        $st = $pdo->prepare("SELECT * FROM po_details WHERE id = ?");
        $st->execute([$poId]);
        if ($po = $st->fetch()) {
            if (trim((string)$po['invoice_number']) !== '') {
                respond(["success" => false, "message" => "An invoice is already entered for this PO — remove it from the PO Details page"], 400);
            }
            $pdo->prepare("DELETE FROM po_details WHERE id = ?")->execute([$poId]);
            foreach (['quotation_image', 'po_image', 'invoice_image'] as $c) {
                $f = (string)$po[$c];
                if ($f !== '' && basename($f) === $f && is_file(PO_DIR . $f)) @unlink(PO_DIR . $f);
            }
        }
    }
    $pdo->prepare("UPDATE kseb_enquiries SET po_details_id = NULL, po_added_by = NULL, po_added_at = NULL WHERE id = ?")
        ->execute([$id]);
    respond(["success" => true, "message" => "PO removed"]);
}

/* ================= TENDER PO (Tender Details page) =================
   The PO of a tender goes into po_details (PO Details page), like an
   enquiry's PO, with po_details.tender_id -> tender_details.id.
   When the tender was sent to KSEB Enquiry, that enquiry gets the same
   po_details row (shown as "PO Received" there), so the PO is never
   entered twice. Saving a PO marks the tender "Won".

   GET  ?action=tender_pos              { tender_id: {po_number, ...}, ... }
   POST action=save_tender_po           tender_id, po_number, po_date,
                                        quotation_number, po_added_by, po_file
   POST {action: remove_tender_po, tender_id}                              */

/* po_details row of a tender: its own, or the one of the tender's enquiry */
function tenderPoRow($pdo, $tenderId, $enquiry)
{
    $st = $pdo->prepare("SELECT * FROM po_details WHERE tender_id = ? ORDER BY id DESC LIMIT 1");
    $st->execute([$tenderId]);
    if ($po = $st->fetch()) return $po;
    if ($enquiry && !empty($enquiry['po_details_id'])) {
        $st = $pdo->prepare("SELECT * FROM po_details WHERE id = ?");
        $st->execute([(int)$enquiry['po_details_id']]);
        if ($po = $st->fetch()) return $po;
    }
    return null;
}

function tenderEnquiry($pdo, $tenderId)
{
    $st = $pdo->prepare("SELECT * FROM kseb_enquiries WHERE tender_id = ? ORDER BY id LIMIT 1");
    $st->execute([$tenderId]);
    return $st->fetch() ?: null;
}

if ($action === 'save_tender_po') {
    if (!$poTableReady) respond(["success" => false, "message" => "PO Details table (po_details) not found"], 500);

    $tenderId = (int)($_POST['tender_id'] ?? 0);
    $st = $pdo->prepare("SELECT * FROM tender_details WHERE id = ?");
    $st->execute([$tenderId]);
    $tender = $st->fetch();
    if (!$tender) respond(["success" => false, "message" => "Tender not found"], 404);

    $poNumber = mb_substr(trim((string)($_POST['po_number'] ?? '')), 0, 100);
    if ($poNumber === '') respond(["success" => false, "message" => "PO number is required"], 400);

    $poDate = trim((string)($_POST['po_date'] ?? ''));
    if ($poDate !== '') {
        $d = DateTime::createFromFormat('Y-m-d', $poDate);
        if (!$d || $d->format('Y-m-d') !== $poDate) respond(["success" => false, "message" => "Invalid PO date"], 400);
    }
    $addedBy = mb_substr(trim((string)($_POST['po_added_by'] ?? '')), 0, 255);
    $quotationNumber = mb_substr(trim((string)($_POST['quotation_number'] ?? '')), 0, 100);
    if ($quotationNumber === '') $quotationNumber = (string)($tender['everest_quotation_no'] ?? '');

    $enquiry = tenderEnquiry($pdo, $tenderId);
    $po = tenderPoRow($pdo, $tenderId, $enquiry);

    if (!is_dir(PO_DIR)) mkdir(PO_DIR, 0755, true);

    $poImage = $po['po_image'] ?? '';
    if (isset($_FILES['po_file']) && $_FILES['po_file']['error'] !== UPLOAD_ERR_NO_FILE) {
        if ($_FILES['po_file']['error'] !== UPLOAD_ERR_OK) respond(["success" => false, "message" => "PO file upload failed"], 400);
        if ($_FILES['po_file']['size'] > 15 * 1024 * 1024) respond(["success" => false, "message" => "PO file must be smaller than 15 MB"], 400);
        $allowed = ['application/pdf' => 'pdf', 'image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp'];
        $mime = detectUploadType($_FILES['po_file']['tmp_name']);
        if ($mime === null || !isset($allowed[$mime])) respond(["success" => false, "message" => "PO file must be a PDF or image"], 400);
        $newName = time() . "_" . bin2hex(random_bytes(4)) . "." . $allowed[$mime];
        if (!move_uploaded_file($_FILES['po_file']['tmp_name'], PO_DIR . $newName)) {
            respond(["success" => false, "message" => "Could not save the PO file"], 500);
        }
        if ($mime === 'application/pdf') repairPdf(PO_DIR . $newName);
        if ($poImage !== '' && basename($poImage) === $poImage && is_file(PO_DIR . $poImage)) @unlink(PO_DIR . $poImage);
        $poImage = $newName;
    }
    if ($poImage === '' && !$po) {
        respond(["success" => false, "message" => "Attach the PO PDF / image"], 400);
    }

    $executive = trim((string)($tender['executive_name'] ?? ''));
    if ($executive === '' || strcasecmp($executive, 'Other') === 0) {
        $executive = trim((string)($tender['other_executive'] ?? '')) ?: $executive;
    }

    $values = [
        'area_name'        => (string)$tender['tender_invited_kseb_office'],
        'area_executive'   => $enquiry ? (string)$enquiry['added_by'] : $executive,
        'account_status'   => $enquiry ? accountStatusFor(quotationCount($enquiry)) : 'Single Quotation',
        'quotation_number' => $quotationNumber,
        'quotation_date'   => !empty($tender['quotation_date']) ? substr((string)$tender['quotation_date'], 0, 10) : null,
        'po_number'        => $poNumber,
        'po_date'          => $poDate !== '' ? $poDate : null,
        'po_image'         => $poImage,
        'tender_id'        => $tenderId,
    ];
    if ($enquiry) $values['kseb_enquiry_id'] = (int)$enquiry['id'];
    // An existing row keeps what the PO Details page set (quotation file, executive).
    if ($po) {
        unset($values['area_executive']);
        if ((string)$po['account_status'] !== '') unset($values['account_status']);
    }

    if ($po) {
        $set = implode(', ', array_map(fn($c) => "$c = ?", array_keys($values)));
        $pdo->prepare("UPDATE po_details SET $set WHERE id = ?")
            ->execute([...array_values($values), (int)$po['id']]);
        $poId = (int)$po['id'];
    } else {
        $cols = implode(', ', array_keys($values));
        $marks = implode(', ', array_fill(0, count($values), '?'));
        $pdo->prepare("INSERT INTO po_details ($cols) VALUES ($marks)")->execute(array_values($values));
        $poId = (int)$pdo->lastInsertId();
    }

    if ($enquiry) {
        $pdo->prepare("
            UPDATE kseb_enquiries
            SET po_details_id = ?, po_added_by = COALESCE(NULLIF(po_added_by, ''), ?), po_added_at = COALESCE(po_added_at, NOW()),
                is_lost = 0, lost_reason = NULL, lost_note = NULL, lost_by = NULL, lost_at = NULL
            WHERE id = ?
        ")->execute([$poId, $addedBy, (int)$enquiry['id']]);
    }

    $pdo->prepare("UPDATE tender_details SET order_received_status = 'Won' WHERE id = ?")->execute([$tenderId]);

    respond(["success" => true, "message" => $po ? "PO updated" : "PO added to PO Details", "po_details_id" => $poId]);
}

if ($action === 'remove_tender_po') {
    $tenderId = (int)($json['tender_id'] ?? 0);
    if ($tenderId <= 0) respond(["success" => false, "message" => "Invalid tender"], 400);
    if (!$poTableReady) respond(["success" => true, "message" => "PO removed"]);

    $enquiry = tenderEnquiry($pdo, $tenderId);
    $po = tenderPoRow($pdo, $tenderId, $enquiry);

    if ($po) {
        if (trim((string)$po['invoice_number']) !== '') {
            respond(["success" => false, "message" => "An invoice is already entered for this PO — remove it from the PO Details page"], 400);
        }
        $pdo->prepare("DELETE FROM po_details WHERE id = ?")->execute([(int)$po['id']]);
        foreach (['quotation_image', 'po_image', 'invoice_image'] as $c) {
            $f = (string)$po[$c];
            if ($f !== '' && basename($f) === $f && is_file(PO_DIR . $f)) @unlink(PO_DIR . $f);
        }
        $pdo->prepare("UPDATE kseb_enquiries SET po_details_id = NULL, po_added_by = NULL, po_added_at = NULL WHERE po_details_id = ?")
            ->execute([(int)$po['id']]);
    }
    $pdo->prepare("UPDATE tender_details SET order_received_status = 'Active' WHERE id = ? AND order_received_status = 'Won'")
        ->execute([$tenderId]);
    respond(["success" => true, "message" => "PO removed"]);
}

/* ---------------- MARK AS LOST ----------------
   The quotation did not become an order. Needs a reason. */
if ($action === 'mark_lost') {
    $id     = (int)($json['id'] ?? $_POST['id'] ?? 0);
    $reason = mb_substr(trim((string)($json['lost_reason'] ?? $_POST['lost_reason'] ?? '')), 0, 255);
    $note   = mb_substr(trim((string)($json['lost_note'] ?? $_POST['lost_note'] ?? '')), 0, 1000);
    $by     = mb_substr(trim((string)($json['lost_by'] ?? $_POST['lost_by'] ?? '')), 0, 255);

    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);
    if ($reason === '') respond(["success" => false, "message" => "Lost reason is required"], 400);

    $sel = $pdo->prepare("SELECT * FROM kseb_enquiries WHERE id = ?");
    $sel->execute([$id]);
    $row = $sel->fetch();
    if (!$row) respond(["success" => false, "message" => "Enquiry not found"], 404);
    if (!hasAnyQuotation($row)) {
        respond(["success" => false, "message" => "Attach the quotation before marking it lost"], 400);
    }
    if ((int)($row['is_imprest'] ?? 0)) {
        respond(["success" => false, "message" => "This enquiry is marked as Imprest — remove the Imprest first"], 400);
    }

    // Has a PO (the linked po_details row still exists) -> cannot be lost
    if (!empty($row['po_details_id']) && $poTableReady) {
        $st = $pdo->prepare("SELECT COUNT(*) FROM po_details WHERE id = ?");
        $st->execute([(int)$row['po_details_id']]);
        if ((int)$st->fetchColumn() > 0) {
            respond(["success" => false, "message" => "This enquiry already has a PO — remove the PO first"], 400);
        }
    }

    $pdo->prepare("
        UPDATE kseb_enquiries
        SET is_lost = 1, lost_reason = ?, lost_note = ?, lost_by = ?, lost_at = NOW()
        WHERE id = ?
    ")->execute([$reason, $note, $by, $id]);

    respond(["success" => true, "message" => "Marked as lost"]);
}

/* ---------------- UNDO LOST ---------------- */
if ($action === 'clear_lost') {
    $id = (int)($json['id'] ?? $_POST['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $pdo->prepare("
        UPDATE kseb_enquiries
        SET is_lost = 0, lost_reason = NULL, lost_note = NULL, lost_by = NULL, lost_at = NULL
        WHERE id = ?
    ")->execute([$id]);

    respond(["success" => true, "message" => "Lost mark removed"]);
}

/* ---------------- SAVE IMPREST ----------------
   The order was paid from imprest money, so there is no PO.
   Date + an optional note and bill / receipt file. */
if ($action === 'save_imprest') {
    $id = (int)($_POST['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $sel = $pdo->prepare("SELECT * FROM kseb_enquiries WHERE id = ?");
    $sel->execute([$id]);
    $row = $sel->fetch();
    if (!$row) respond(["success" => false, "message" => "Enquiry not found"], 404);
    if (!hasAnyQuotation($row)) {
        respond(["success" => false, "message" => "Attach the quotation before marking it Imprest"], 400);
    }

    // Has a PO (the linked po_details row still exists) -> cannot be Imprest
    if (!empty($row['po_details_id']) && $poTableReady) {
        $st = $pdo->prepare("SELECT COUNT(*) FROM po_details WHERE id = ?");
        $st->execute([(int)$row['po_details_id']]);
        if ((int)$st->fetchColumn() > 0) {
            respond(["success" => false, "message" => "This enquiry already has a PO — remove the PO first"], 400);
        }
    }

    $date = trim((string)($_POST['imprest_date'] ?? ''));
    if ($date !== '') {
        $d = DateTime::createFromFormat('Y-m-d', $date);
        if (!$d || $d->format('Y-m-d') !== $date) respond(["success" => false, "message" => "Invalid date"], 400);
    }
    $note = mb_substr(trim((string)($_POST['imprest_note'] ?? '')), 0, 1000);
    $by   = mb_substr(trim((string)($_POST['imprest_by'] ?? '')), 0, 255);
    $invoiceNo = mb_substr(trim((string)($_POST['imprest_invoice_no'] ?? '')), 0, 150);

    // Bill / receipt (optional). Same folder and checks as the enquiry attachments.
    $file = $row['imprest_file'] ?? null;
    $fileName = $row['imprest_file_name'] ?? null;
    if (isset($_FILES['imprest_file']) && $_FILES['imprest_file']['error'] !== UPLOAD_ERR_NO_FILE) {
        // saveEnquiryFiles() expects a multi-file field
        $_FILES['imprest_files'] = array_map(fn($v) => [$v], $_FILES['imprest_file']);
        $saved = saveEnquiryFiles('imprest_files');
        if ($saved) {
            if ($file) removeUpload($file);
            $file = $saved[0]['path'];
            $fileName = $saved[0]['name'];
        }
    } elseif (flag($_POST['remove_imprest_file'] ?? 0) && $file) {
        removeUpload($file);
        $file = null;
        $fileName = null;
    }

    // Imprest -> the enquiry is no longer "Lost"
    $pdo->prepare("
        UPDATE kseb_enquiries
        SET is_imprest = 1, imprest_date = ?, imprest_note = ?,
            imprest_file = ?, imprest_file_name = ?, imprest_by = ?, imprest_at = NOW(),
            imprest_invoice_no = ?,
            is_lost = 0, lost_reason = NULL, lost_note = NULL, lost_by = NULL, lost_at = NULL
        WHERE id = ?
    ")->execute([$date !== '' ? $date : null, $note, $file, $fileName, $by, $invoiceNo !== '' ? $invoiceNo : null, $id]);

    respond(["success" => true, "message" => "Saved as Imprest"]);
}

/* ---------------- UNDO IMPREST ---------------- */
if ($action === 'clear_imprest') {
    $id = (int)($json['id'] ?? $_POST['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $sel = $pdo->prepare("SELECT imprest_file FROM kseb_enquiries WHERE id = ?");
    $sel->execute([$id]);
    $f = $sel->fetchColumn();
    if ($f) removeUpload($f);

    $pdo->prepare("
        UPDATE kseb_enquiries
        SET is_imprest = 0, imprest_date = NULL, imprest_note = NULL,
            imprest_file = NULL, imprest_file_name = NULL, imprest_by = NULL, imprest_at = NULL,
            imprest_invoice_no = NULL
        WHERE id = ?
    ")->execute([$id]);

    respond(["success" => true, "message" => "Imprest removed"]);
}

/* ---------------- DELETE ---------------- */
if ($action === 'delete') {
    $id = (int)($json['id'] ?? 0);
    if ($id <= 0) respond(["success" => false, "message" => "Invalid enquiry"], 400);

    $sel = $pdo->prepare("SELECT quotation_pdf, enquiry_files, extra_quotations, imprest_file FROM kseb_enquiries WHERE id = ?");
    $sel->execute([$id]);
    $row = $sel->fetch();

    $pdo->prepare("DELETE FROM kseb_enquiries WHERE id = ?")->execute([$id]);

    // Its PO stays on the PO Details page, only the link is cleared
    if ($poTableReady) {
        $pdo->prepare("UPDATE po_details SET kseb_enquiry_id = NULL WHERE kseb_enquiry_id = ?")->execute([$id]);
    }

    if ($row) {
        $paths = array_column(json_decode($row['enquiry_files'] ?: '[]', true) ?: [], 'path');
        if (!empty($row['quotation_pdf'])) $paths[] = $row['quotation_pdf'];
        if (!empty($row['imprest_file'])) $paths[] = $row['imprest_file'];
        foreach (json_decode($row['extra_quotations'] ?? '' ?: '{}', true) ?: [] as $q) {
            $paths[] = $q['path'] ?? '';
        }
        foreach ($paths as $p) removeUpload($p);
    }

    respond(["success" => true, "message" => "Enquiry deleted"]);
}

respond(["success" => false, "message" => "Unknown action"], 400);

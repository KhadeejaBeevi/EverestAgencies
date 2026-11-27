<?php
/* =====================================================
   PDF READER
   One endpoint for the PDF Reader page (web + Android app).
   The text is read from the PDF in the browser; this file stores it
   and sends invoices to Tally.

   GET  ?action=list[&q=text]          -> saved documents (newest first, no text)
   GET  ?action=get&id=ID              -> one document with its full text
   GET  ?action=file&id=ID             -> the original PDF
   GET  ?action=tally_ledgers          -> ledger names from Tally (for the form)

   POST action=save (multipart)        -> store the PDF + its text
        pdf          the PDF file (optional, text alone is fine)
        file_name    original file name
        text         extracted text
        fields       JSON of the detected / edited invoice fields
        page_count, used_ocr, uploaded_by, uploaded_by_uid

   POST action=tally (JSON)            -> build a voucher and send it to Tally
        {
          "mode": "push" | "xml",       // xml = only return the XML (manual import)
          "doc_id": 12,                 // optional, links the result to a saved document
          "force": false,               // send again although already sent
          "voucher": {
            "nature": "purchase" | "sales",
            "voucher_type": "Purchase",  // voucher type name in Tally
            "date": "2026-11-26",
            "voucher_number": "",        // optional, Tally numbers it when empty
            "reference": "INV/123",      // supplier invoice no
            "party_ledger": "ABC Traders",
            "narration": "",
            "entries": [                 // the other side of the party
              {"ledger": "Purchase 18%", "amount": 1000},
              {"ledger": "Input CGST 9%", "amount": 90},
              {"ledger": "Input SGST 9%", "amount": 90},
              {"ledger": "Round Off", "amount": -0.4}
            ]
          }
        }
        The party amount is the sum of the entries, so the voucher always balances.

   POST action=delete (JSON {"id":ID})

   Tally connection: TALLY_URL / TALLY_COMPANY, same as the ledger push
   (ledger_tally_common.php). The table is created on first use.
===================================================== */

require_once __DIR__ . '/api_auth.php';            // CORS, API key, $pdo (tally_db)
require_once __DIR__ . '/ledger_tally_common.php'; // $tallyUrl, $tallyCompany, sendToTally(), xmlEscape()

header("Content-Type: application/json; charset=UTF-8");
ini_set('max_execution_time', 300);

const PDF_READER_DIR = "uploads/pdf_reader/";
const PDF_READER_MAX_BYTES = 25 * 1024 * 1024;

function respond($data, $status = 200)
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function ensurePdfReaderTable(PDO $pdo)
{
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS `pdf_reader_documents` (
            `id`                 INT AUTO_INCREMENT PRIMARY KEY,
            `file_name`          VARCHAR(255) NOT NULL DEFAULT '',
            `file_path`          VARCHAR(255) NULL,
            `file_size`          INT NULL,
            `page_count`         INT NULL,
            `used_ocr`           TINYINT(1) NOT NULL DEFAULT 0,
            `text_content`       MEDIUMTEXT NULL,
            `fields_json`        TEXT NULL,
            `uploaded_by`        VARCHAR(150) NULL,
            `uploaded_by_uid`    VARCHAR(64) NULL,
            `created_at`         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            `tally_status`       VARCHAR(20) NULL,
            `tally_voucher_type` VARCHAR(80) NULL,
            `tally_reference`    VARCHAR(80) NULL,
            `tally_party`        VARCHAR(255) NULL,
            `tally_pushed_at`    DATETIME NULL,
            `tally_error`        TEXT NULL,
            KEY `idx_created` (`created_at`),
            KEY `idx_tally_ref` (`tally_party`(100), `tally_reference`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
}

function jsonBody()
{
    $input = json_decode(file_get_contents("php://input"), true);
    return is_array($input) ? $input : [];
}

/* Tally amount: 2 decimals, no thousands separator */
function tallyAmount($n)
{
    return number_format((float)$n, 2, ".", "");
}

/* ---------------------------------------------------------
   Tally voucher XML
   Tally sign rule: debit = negative AMOUNT + ISDEEMEDPOSITIVE Yes,
                    credit = positive AMOUNT + ISDEEMEDPOSITIVE No.
   Purchase: party is credited, purchase/tax ledgers debited.
   Sales:    party is debited,  sales/tax ledgers credited.
--------------------------------------------------------- */
function buildVoucherXml(array $v, $company)
{
    $nature = ($v["nature"] ?? "purchase") === "sales" ? "sales" : "purchase";
    $type = trim((string)($v["voucher_type"] ?? "")) ?: ($nature === "sales" ? "Sales" : "Purchase");
    $party = trim((string)($v["party_ledger"] ?? ""));
    $date = preg_replace('/\D/', '', (string)($v["date"] ?? ""));
    $reference = trim((string)($v["reference"] ?? ""));
    $number = trim((string)($v["voucher_number"] ?? ""));
    $narration = trim((string)($v["narration"] ?? ""));

    if ($party === "") throw new InvalidArgumentException("Party ledger is required");
    if (!preg_match('/^\d{8}$/', $date)) throw new InvalidArgumentException("Voucher date is required");

    $entries = [];
    $sum = 0.0;
    foreach (($v["entries"] ?? []) as $e) {
        $ledger = trim((string)($e["ledger"] ?? ""));
        $amount = round((float)($e["amount"] ?? 0), 2);
        if ($ledger === "" || $amount == 0.0) continue;
        if (strcasecmp($ledger, $party) === 0) {
            throw new InvalidArgumentException("\"$ledger\" is the party ledger; use a different ledger for the entries");
        }
        $entries[] = ["ledger" => $ledger, "amount" => $amount];
        $sum += $amount;
    }
    $sum = round($sum, 2);

    if (count($entries) === 0) throw new InvalidArgumentException("Add at least one ledger entry with an amount");
    if ($sum <= 0) throw new InvalidArgumentException("The voucher total must be more than zero");

    // Party side: purchase = credit (+), sales = debit (-)
    $partySign = $nature === "sales" ? -1 : 1;

    $ledgerXml = function ($name, $amount, $isParty, $billRef = "") {
        $deemedPositive = $amount < 0 ? "Yes" : "No";
        $xml = "<ALLLEDGERENTRIES.LIST>\n"
            . "<LEDGERNAME>" . xmlEscape($name) . "</LEDGERNAME>\n"
            . "<ISDEEMEDPOSITIVE>$deemedPositive</ISDEEMEDPOSITIVE>\n"
            . "<ISPARTYLEDGER>" . ($isParty ? "Yes" : "No") . "</ISPARTYLEDGER>\n"
            . "<AMOUNT>" . tallyAmount($amount) . "</AMOUNT>\n";
        if ($isParty && $billRef !== "") {
            // Bill-wise details: a new reference = the invoice number
            $xml .= "<BILLALLOCATIONS.LIST>\n"
                . "<NAME>" . xmlEscape($billRef) . "</NAME>\n"
                . "<BILLTYPE>New Ref</BILLTYPE>\n"
                . "<AMOUNT>" . tallyAmount($amount) . "</AMOUNT>\n"
                . "</BILLALLOCATIONS.LIST>\n";
        }
        return $xml . "</ALLLEDGERENTRIES.LIST>\n";
    };

    $body = $ledgerXml($party, $partySign * $sum, true, $reference);
    foreach ($entries as $e) {
        // Entries sit on the opposite side of the party. A negative entry
        // (e.g. round off down, discount) flips side by itself.
        $body .= $ledgerXml($e["ledger"], -$partySign * $e["amount"], false);
    }

    $voucher = "<VOUCHER VCHTYPE=\"" . xmlEscape($type) . "\" ACTION=\"Create\" OBJVIEW=\"Accounting Voucher View\">\n"
        . "<DATE>$date</DATE>\n"
        . "<EFFECTIVEDATE>$date</EFFECTIVEDATE>\n"
        . "<VOUCHERTYPENAME>" . xmlEscape($type) . "</VOUCHERTYPENAME>\n"
        . ($number !== "" ? "<VOUCHERNUMBER>" . xmlEscape($number) . "</VOUCHERNUMBER>\n" : "")
        . ($reference !== "" ? "<REFERENCE>" . xmlEscape($reference) . "</REFERENCE>\n<REFERENCEDATE>$date</REFERENCEDATE>\n" : "")
        . "<PARTYLEDGERNAME>" . xmlEscape($party) . "</PARTYLEDGERNAME>\n"
        . ($narration !== "" ? "<NARRATION>" . xmlEscape($narration) . "</NARRATION>\n" : "")
        . "<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>\n"
        . $body
        . "</VOUCHER>";

    $companyXml = trim((string)$company) !== ""
        ? "<STATICVARIABLES><SVCURRENTCOMPANY>" . xmlEscape($company) . "</SVCURRENTCOMPANY></STATICVARIABLES>\n"
        : "";

    $xml = "<ENVELOPE>\n"
        . "<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>\n"
        . "<BODY>\n<IMPORTDATA>\n"
        . "<REQUESTDESC>\n<REPORTNAME>Vouchers</REPORTNAME>\n$companyXml</REQUESTDESC>\n"
        . "<REQUESTDATA>\n<TALLYMESSAGE xmlns:UDF=\"TallyUDF\">\n$voucher\n</TALLYMESSAGE>\n</REQUESTDATA>\n"
        . "</IMPORTDATA>\n</BODY>\n</ENVELOPE>";

    return [
        "xml" => $xml,
        "type" => $type,
        "party" => $party,
        "reference" => $reference,
        "total" => $sum,
    ];
}

/* Ledger names (and their group) from the company open in Tally */
function fetchTallyLedgers($url, $company)
{
    $companyXml = trim((string)$company) !== ""
        ? "<SVCURRENTCOMPANY>" . xmlEscape($company) . "</SVCURRENTCOMPANY>"
        : "";

    $xml = "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>"
        . "<TYPE>Collection</TYPE><ID>EverestPdfReaderLedgers</ID></HEADER>"
        . "<BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>\$\$SysName:XML</SVEXPORTFORMAT>$companyXml</STATICVARIABLES>"
        . "<TDL><TDLMESSAGE><COLLECTION NAME=\"EverestPdfReaderLedgers\" ISMODIFY=\"No\">"
        . "<TYPE>Ledger</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>Parent</NATIVEMETHOD>"
        . "</COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>";

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $xml,
        CURLOPT_HTTPHEADER => ["Content-Type: text/xml; charset=utf-8", "Expect:"],
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => 60,
    ]);
    $response = curl_exec($ch);
    $err = curl_error($ch);
    curl_close($ch);

    if ($response === false) {
        throw new RuntimeException("Could not reach Tally at $url: $err");
    }

    // Tally may answer in UTF-16
    if (strncmp($response, "\xFF\xFE", 2) === 0 || strncmp($response, "\xFE\xFF", 2) === 0) {
        $response = mb_convert_encoding($response, "UTF-8", "UTF-16");
    }

    preg_match_all('/<LEDGER\s+NAME="([^"]*)"[^>]*>(.*?)<\/LEDGER>/is', $response, $m, PREG_SET_ORDER);

    $ledgers = [];
    foreach ($m as $row) {
        $name = html_entity_decode($row[1], ENT_QUOTES | ENT_XML1, "UTF-8");
        $parent = preg_match('/<PARENT[^>]*>(.*?)<\/PARENT>/is', $row[2], $p)
            ? html_entity_decode(trim($p[1]), ENT_QUOTES | ENT_XML1, "UTF-8")
            : "";
        if ($name !== "") $ledgers[$name] = $parent;
    }
    ksort($ledgers, SORT_NATURAL | SORT_FLAG_CASE);

    $out = [];
    foreach ($ledgers as $name => $parent) $out[] = ["name" => $name, "group" => $parent];
    return $out;
}


try {
    ensurePdfReaderTable($pdo);

    $method = $_SERVER["REQUEST_METHOD"];
    $body = ($method === "POST" && empty($_POST)) ? jsonBody() : [];
    $action = $_GET["action"] ?? $_POST["action"] ?? $body["action"] ?? "";

    /* ---------------- LIST ---------------- */
    if ($method === "GET" && $action === "list") {
        $q = trim((string)($_GET["q"] ?? ""));
        $sql = "SELECT id, file_name, file_path IS NOT NULL AS has_file, file_size, page_count, used_ocr,
                       fields_json, uploaded_by, created_at, tally_status, tally_voucher_type,
                       tally_reference, tally_party, tally_pushed_at, tally_error
                FROM pdf_reader_documents";
        $params = [];
        if ($q !== "") {
            $sql .= " WHERE file_name LIKE :q OR text_content LIKE :q OR tally_party LIKE :q OR tally_reference LIKE :q";
            $params[":q"] = "%$q%";
        }
        $sql .= " ORDER BY id DESC LIMIT 200";
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        foreach ($rows as &$r) {
            $r["fields"] = $r["fields_json"] ? json_decode($r["fields_json"], true) : null;
            unset($r["fields_json"]);
        }
        respond(["success" => true, "data" => $rows]);
    }

    /* ---------------- GET ONE ---------------- */
    if ($method === "GET" && $action === "get") {
        $stmt = $pdo->prepare("SELECT * FROM pdf_reader_documents WHERE id = ?");
        $stmt->execute([(int)($_GET["id"] ?? 0)]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) respond(["success" => false, "message" => "Document not found"], 404);
        $row["fields"] = $row["fields_json"] ? json_decode($row["fields_json"], true) : null;
        unset($row["fields_json"]);
        respond(["success" => true, "data" => $row]);
    }

    /* ---------------- ORIGINAL PDF ---------------- */
    if ($method === "GET" && $action === "file") {
        $stmt = $pdo->prepare("SELECT file_name, file_path FROM pdf_reader_documents WHERE id = ?");
        $stmt->execute([(int)($_GET["id"] ?? 0)]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        $abs = $row && $row["file_path"] ? __DIR__ . "/" . $row["file_path"] : "";
        if (!$abs || strpos($row["file_path"], PDF_READER_DIR) !== 0 || !is_file($abs)) {
            respond(["success" => false, "message" => "File not found"], 404);
        }
        $name = str_replace(['"', "\r", "\n"], "", $row["file_name"] ?: "document.pdf");
        header("Content-Type: application/pdf");
        header("Content-Length: " . filesize($abs));
        header("Content-Disposition: attachment; filename=\"" . addslashes($name) . "\"; filename*=UTF-8''" . rawurlencode($name));
        readfile($abs);
        exit;
    }

    /* ---------------- LEDGERS FROM TALLY ---------------- */
    if ($method === "GET" && $action === "tally_ledgers") {
        try {
            $ledgers = fetchTallyLedgers($tallyUrl, $tallyCompany);
        } catch (RuntimeException $e) {
            respond(["success" => false, "message" => $e->getMessage()], 502);
        }
        respond(["success" => true, "data" => $ledgers]);
    }

    /* ---------------- SAVE ---------------- */
    if ($method === "POST" && $action === "save") {
        $text = (string)($_POST["text"] ?? "");
        $fileName = mb_substr(basename((string)($_POST["file_name"] ?? "")), 0, 255);
        $fields = $_POST["fields"] ?? "";
        if ($fields !== "" && json_decode($fields, true) === null) $fields = "";

        if (trim($text) === "" && empty($_FILES["pdf"])) {
            respond(["success" => false, "message" => "Nothing to save"], 400);
        }

        $relPath = null;
        $size = null;
        if (!empty($_FILES["pdf"]) && $_FILES["pdf"]["error"] !== UPLOAD_ERR_NO_FILE) {
            $f = $_FILES["pdf"];
            if ($f["error"] !== UPLOAD_ERR_OK) {
                respond(["success" => false, "message" => "PDF upload failed (error {$f['error']}). The file may be larger than the server allows."], 400);
            }
            if ($f["size"] > PDF_READER_MAX_BYTES) {
                respond(["success" => false, "message" => "The PDF is larger than 25 MB"], 400);
            }
            $mime = (new finfo(FILEINFO_MIME_TYPE))->file($f["tmp_name"]);
            if ($mime !== "application/pdf") {
                respond(["success" => false, "message" => "Only PDF files can be saved"], 400);
            }
            $subDir = PDF_READER_DIR . date("Y/m") . "/";
            $absDir = __DIR__ . "/" . $subDir;
            if (!is_dir($absDir)) mkdir($absDir, 0755, true);
            $stored = "pdf_" . time() . "_" . bin2hex(random_bytes(5)) . ".pdf";
            if (!move_uploaded_file($f["tmp_name"], $absDir . $stored)) {
                respond(["success" => false, "message" => "Could not store the PDF on the server"], 500);
            }
            $relPath = $subDir . $stored;
            $size = (int)$f["size"];
            if ($fileName === "") $fileName = mb_substr(basename($f["name"]), 0, 255);
        }

        $stmt = $pdo->prepare("
            INSERT INTO pdf_reader_documents
                (file_name, file_path, file_size, page_count, used_ocr, text_content, fields_json, uploaded_by, uploaded_by_uid)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ");
        $stmt->execute([
            $fileName ?: "document.pdf",
            $relPath,
            $size,
            (int)($_POST["page_count"] ?? 0) ?: null,
            !empty($_POST["used_ocr"]) && $_POST["used_ocr"] !== "0" ? 1 : 0,
            $text,
            $fields !== "" ? $fields : null,
            mb_substr((string)($_POST["uploaded_by"] ?? ""), 0, 150),
            mb_substr((string)($_POST["uploaded_by_uid"] ?? ""), 0, 64),
        ]);

        respond(["success" => true, "id" => (int)$pdo->lastInsertId(), "message" => "Saved"]);
    }

    /* ---------------- TALLY ---------------- */
    if ($method === "POST" && $action === "tally") {
        $mode = ($body["mode"] ?? "push") === "xml" ? "xml" : "push";
        $docId = (int)($body["doc_id"] ?? 0);
        $voucherIn = is_array($body["voucher"] ?? null) ? $body["voucher"] : [];

        try {
            $built = buildVoucherXml($voucherIn, $tallyCompany);
        } catch (InvalidArgumentException $e) {
            respond(["success" => false, "message" => $e->getMessage()], 400);
        }

        if ($mode === "xml") {
            respond(["success" => true, "mode" => "xml", "xml" => $built["xml"], "total" => $built["total"]]);
        }

        // Stop the same invoice going into Tally twice.
        if (empty($body["force"]) && $built["reference"] !== "") {
            $dup = $pdo->prepare("
                SELECT id, tally_pushed_at FROM pdf_reader_documents
                WHERE tally_status = 'pushed' AND tally_party = ? AND tally_reference = ? AND id <> ?
                LIMIT 1
            ");
            $dup->execute([$built["party"], $built["reference"], $docId]);
            $already = $dup->fetch(PDO::FETCH_ASSOC);
            if (!$already && $docId) {
                $self = $pdo->prepare("SELECT tally_pushed_at FROM pdf_reader_documents WHERE id = ? AND tally_status = 'pushed'");
                $self->execute([$docId]);
                $already = $self->fetch(PDO::FETCH_ASSOC);
            }
            if ($already) {
                respond([
                    "success" => false,
                    "duplicate" => true,
                    "message" => "Invoice {$built['reference']} of {$built['party']} was already sent to Tally on {$already['tally_pushed_at']}.",
                ], 409);
            }
        }

        $result = sendToTally($tallyUrl, $built["xml"]);
        $ok = $result["ok"] && $result["created"] > 0;

        $error = null;
        if (!$ok) {
            $error = $result["error"];
            if (!$result["line_errors"] && $result["created"] === 0 && $result["altered"] === 0 && strpos((string)$error, "Could not reach") === false) {
                $error = "Tally did not create the voucher. Check that the voucher type and every ledger exist with exactly these names in the open company.";
            }
        }

        if ($docId) {
            $upd = $pdo->prepare("
                UPDATE pdf_reader_documents
                SET tally_status = ?, tally_voucher_type = ?, tally_reference = ?, tally_party = ?,
                    tally_pushed_at = IF(? = 'pushed', NOW(), tally_pushed_at), tally_error = ?
                WHERE id = ?
            ");
            $status = $ok ? "pushed" : "error";
            $upd->execute([$status, $built["type"], $built["reference"], $built["party"], $status, $error, $docId]);
        }

        respond([
            "success" => $ok,
            "message" => $ok ? "Voucher created in Tally" : $error,
            "created" => $result["created"],
            "line_errors" => $result["line_errors"],
            "total" => $built["total"],
        ], $ok ? 200 : 502);
    }

    /* ---------------- DELETE ---------------- */
    if ($method === "POST" && $action === "delete") {
        $id = (int)($body["id"] ?? 0);
        $stmt = $pdo->prepare("SELECT file_path FROM pdf_reader_documents WHERE id = ?");
        $stmt->execute([$id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if (!$row) respond(["success" => false, "message" => "Document not found"], 404);
        if ($row["file_path"] && strpos($row["file_path"], PDF_READER_DIR) === 0) {
            @unlink(__DIR__ . "/" . $row["file_path"]);
        }
        $pdo->prepare("DELETE FROM pdf_reader_documents WHERE id = ?")->execute([$id]);
        respond(["success" => true]);
    }

    respond(["success" => false, "message" => "Unknown action"], 400);

} catch (Throwable $e) {
    error_log("pdf_reader.php: " . $e->getMessage());
    respond(["success" => false, "message" => "Server error: " . $e->getMessage()], 500);
}

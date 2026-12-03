<?php
/*
|--------------------------------------------------------------------------
| KSEB SALES COORDINATOR INCENTIVE
|--------------------------------------------------------------------------
|
| Each converted order of a sales coordinator is one row in
| kseb_incentives (database tally_db). The tables are created here on
| first use, so no SQL needs to be run by hand.
|
| Rule: incentive is given only after the payment is received.
|
|   KSEB_PO     KSEB pays by bill. Payment is expected `credit_days`
|               (default 45) after the invoice date. The incentive is on
|               hold until the payment received date is entered.
|   IMPREST     KSEB office paid from its imprest money. Paid at once,
|               so the incentive is due straight away.
|   CONTRACTOR  Contractor order the coordinator converted. Paid at once.
|
| Who can do what (checked here with the verified Firebase login):
|   Manager (admin role or a UID in MANAGER_UIDS):
|       sees everyone, adds rows for anyone, enters payments,
|       marks incentive paid, changes rates.
|   Coordinator: sees and adds only their own rows, and can edit or
|       delete a row only while its payment is still pending.
|
| Converted orders are also fetched automatically from Call History
| (kseb_calls): every call with status "PO Received" or "Impress Money"
| on or after the "fetch from" date becomes one row (see syncFromCalls).
| Contractor orders are not in Call History, so they are added by hand.
|
| Billing and payment are then checked in Tally automatically (checkTally):
|   billed  -> the PO number is found on a KSEB sales invoice in
|              salescollection.salesdata (OrderNo / EveInvVchOrderNos);
|              invoice number, date and amount are filled in from it.
|   paid    -> kseb_invoice_tracking.php (the KSEB Invoices page's receipt
|              matching) says Payment Completed for every invoice of the PO;
|              the payment is recorded with the last receipt date.
|
| Request: POST JSON { "action": "...", ... }
|   list | save | delete | mark_payment | undo_payment |
|   mark_incentive_paid | undo_incentive | settings | save_settings
*/

// Hosted server: shared database login (same as kseb_invoice_tracking.php).
if (file_exists(__DIR__ . '/db_connect.php')) {
    require_once __DIR__ . '/db_connect.php';
}
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';

header("Content-Type: application/json; charset=UTF-8");
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key, x-api-key, X-Firebase-Token");

if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") {
    http_response_code(200);
    exit;
}

// Same people as src/config/specialUsers.js, plus anyone with the admin role.
const MANAGER_UIDS = [
    "Zj0y6xogiIQLiP0qnYWoHFSLGrf2",
    "2vxxNvRH2tfl1YsoC7HcMcMNd0m2",
];

const ORDER_TYPES = ["KSEB_PO", "IMPREST", "CONTRACTOR"];

const DEFAULT_SETTINGS = [
    "credit_days" => 45,
    "rate_KSEB_PO" => 1,
    "rate_IMPREST" => 1,
    "rate_CONTRACTOR" => 1,
    // Call History sale calls on or after this date are fetched.
    // Empty = 1st April of the current financial year.
    "sync_from" => "",
];

function respond(array $body, int $status = 200): void
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function fail(string $message, int $status = 400): void
{
    respond(["success" => false, "message" => $message], $status);
}

function str($value, int $max = 255): string
{
    return mb_substr(trim((string)($value ?? "")), 0, $max);
}

function num($value): float
{
    $value = str_replace([",", "₹", " "], "", (string)($value ?? ""));
    return is_numeric($value) ? round((float)$value, 2) : 0.0;
}

// "YYYY-MM-DD" or null
function dateOrNull($value): ?string
{
    $value = substr(trim((string)($value ?? "")), 0, 10);
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $value)) {
        return null;
    }
    [$y, $m, $d] = array_map("intval", explode("-", $value));
    return checkdate($m, $d, $y) ? $value : null;
}

function addDays(string $date, int $days): string
{
    return date("Y-m-d", strtotime($date . " +" . $days . " days"));
}

/* --------------------------------------------------------------------------
| DATABASE
-------------------------------------------------------------------------- */

mysqli_report(MYSQLI_REPORT_OFF);

/*
| Database login, same as the other pages:
|   1. db_connect("<database>") from db_connect.php when it exists (server)
|   2. else the login api_auth.php sets ($host / $username / $password)
|   3. else root without password (local testing)
*/
define("KSEB_DB_HOST", isset($host) ? $host : "localhost");
define("KSEB_DB_USER", isset($username) ? $username : "root");
define("KSEB_DB_PASS", isset($password) ? $password : "");
define("KSEB_DB_MAIN", "tally_db");   // kseb_incentives, kseb_calls, kseb_directory
define("KSEB_DB_SALES", "salescollection");                      // Tally salesdata

function kseb_inc_connect(string $database): mysqli
{
    if (function_exists("db_connect")) {
        $link = db_connect($database);
        if ($link instanceof mysqli) {
            return $link;
        }
    }
    return @new mysqli(KSEB_DB_HOST, KSEB_DB_USER, KSEB_DB_PASS, $database);
}

$conn = kseb_inc_connect(KSEB_DB_MAIN);
if ($conn->connect_error) {
    fail("Database connection failed: " . $conn->connect_error, 500);
}
$conn->set_charset("utf8mb4");

$conn->query("
    CREATE TABLE IF NOT EXISTS kseb_incentives (
        id INT AUTO_INCREMENT PRIMARY KEY,
        coordinator_uid VARCHAR(64) NOT NULL DEFAULT '',
        coordinator_name VARCHAR(150) NOT NULL,
        order_type VARCHAR(20) NOT NULL,
        kseb_office VARCHAR(255) NOT NULL DEFAULT '',
        contractor_name VARCHAR(255) NOT NULL DEFAULT '',
        po_number VARCHAR(100) NOT NULL DEFAULT '',
        po_date DATE NULL,
        invoice_number VARCHAR(100) NOT NULL DEFAULT '',
        invoice_date DATE NOT NULL,
        order_amount DECIMAL(14,2) NOT NULL DEFAULT 0,
        credit_days INT NOT NULL DEFAULT 0,
        payment_due_date DATE NOT NULL,
        payment_received_date DATE NULL,
        payment_amount DECIMAL(14,2) NULL,
        payment_ref VARCHAR(150) NOT NULL DEFAULT '',
        payment_entered_by VARCHAR(150) NOT NULL DEFAULT '',
        incentive_rate DECIMAL(6,3) NOT NULL DEFAULT 0,
        incentive_paid_date DATE NULL,
        incentive_paid_amount DECIMAL(14,2) NULL,
        incentive_paid_ref VARCHAR(150) NOT NULL DEFAULT '',
        incentive_paid_by VARCHAR(150) NOT NULL DEFAULT '',
        remarks TEXT NULL,
        created_by VARCHAR(150) NOT NULL DEFAULT '',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_coordinator (coordinator_name),
        INDEX idx_due (payment_due_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
") or fail("Could not create kseb_incentives: " . $conn->error, 500);

$conn->query("
    CREATE TABLE IF NOT EXISTS kseb_incentive_settings (
        setting_key VARCHAR(50) PRIMARY KEY,
        setting_value VARCHAR(50) NOT NULL,
        updated_by VARCHAR(150) NOT NULL DEFAULT '',
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
") or fail("Could not create kseb_incentive_settings: " . $conn->error, 500);

// Columns added after the first version: add them to an existing table.
$existingColumns = [];
$columnResult = $conn->query("SHOW COLUMNS FROM kseb_incentives");
while ($columnResult && $c = $columnResult->fetch_assoc()) {
    $existingColumns[$c["Field"]] = true;
}
foreach ([
    "source" => "ADD COLUMN source VARCHAR(20) NOT NULL DEFAULT 'MANUAL'",
    "call_id" => "ADD COLUMN call_id INT NULL",
    "needs_details" => "ADD COLUMN needs_details TINYINT(1) NOT NULL DEFAULT 0",
    "billed_from_tally" => "ADD COLUMN billed_from_tally TINYINT(1) NOT NULL DEFAULT 0",
    "tally_received" => "ADD COLUMN tally_received DECIMAL(14,2) NULL",
    "tally_checked_at" => "ADD COLUMN tally_checked_at DATETIME NULL",
] as $column => $sql) {
    if (!isset($existingColumns[$column])) {
        // 1060 = another request added it at the same moment: fine.
        if (!$conn->query("ALTER TABLE kseb_incentives " . $sql) && $conn->errno !== 1060) {
            fail("Could not add column $column: " . $conn->error, 500);
        }
    }
}

// Every Call History call already taken (even if its row was deleted later,
// so a deleted order does not come back on the next fetch).
$conn->query("
    CREATE TABLE IF NOT EXISTS kseb_incentive_call_links (
        call_id INT PRIMARY KEY,
        incentive_id INT NULL,
        note VARCHAR(100) NOT NULL DEFAULT '',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
") or fail("Could not create kseb_incentive_call_links: " . $conn->error, 500);

function loadSettings(mysqli $conn): array
{
    $settings = DEFAULT_SETTINGS;
    $result = $conn->query("SELECT setting_key, setting_value FROM kseb_incentive_settings");
    if ($result) {
        while ($row = $result->fetch_assoc()) {
            $key = $row["setting_key"];
            if (array_key_exists($key, $settings)) {
                $settings[$key] = $key === "sync_from" ? $row["setting_value"] : (float)$row["setting_value"];
            }
        }
    }
    $settings["credit_days"] = (int)$settings["credit_days"];

    // Start of the financial year (1st April).
    $fyStart = (int)date("n") >= 4 ? date("Y") . "-04-01" : ((int)date("Y") - 1) . "-04-01";

    // First use (or a date the system chose itself, not a manager):
    // fetch from 1st April of this financial year.
    $auto = $conn->query("SELECT updated_by FROM kseb_incentive_settings WHERE setting_key = 'sync_from'");
    $autoRow = $auto ? $auto->fetch_assoc() : null;
    $systemChosen = !$autoRow || $autoRow["updated_by"] === "system";
    if (!dateOrNull($settings["sync_from"]) || ($systemChosen && $settings["sync_from"] > $fyStart)) {
        $settings["sync_from"] = $fyStart;
        $stmt = $conn->prepare("
            INSERT INTO kseb_incentive_settings (setting_key, setting_value, updated_by)
            VALUES ('sync_from', ?, 'system')
            ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)
        ");
        $stmt->bind_param("s", $settings["sync_from"]);
        $stmt->execute();
        $stmt->close();
    }
    return $settings;
}

/*
| Fetch converted orders from Call History (tally_db.kseb_calls).
|
|   status "PO Received"   -> KSEB_PO, invoice date taken as the PO date
|                             (or call date) until the office enters the bill
|   status "Impress Money" -> IMPREST, money received on the call date
|
| Coordinator = telecaller_name. Office = kseb_directory PLACE + AREA.
| Amount = the call's quotation_amount, else the latest quotation amount
| logged for the same office on or before the sale call.
| Rows that still need the invoice number / amount get needs_details = 1.
| Returns how many new orders were added.
*/
/* --------------------------------------------------------------------------
| TALLY: BILLED? PAID?
-------------------------------------------------------------------------- */

const TALLY_CHECK_MINUTES = 10; // Reload button always checks again

// Same rule as poKeyOf in KSEBInvoices.jsx: "LPO/61/24-25/1, dt 24-5-24"
// and "lpo/61/24-25/1 dt 24-05-2024" are the same PO. No digit = no PO.
function poKey($value): string
{
    $text = strtolower((string)($value ?? ""));
    $text = preg_split('/[\s,.(]*\b(?:dt|dtd|dated|date)\b/', $text)[0];
    $text = preg_replace('/\s+/', '', $text);
    $text = preg_replace('/[.,;:\/-]+$/', '', $text);
    return preg_match('/\d/', $text) ? $text : "";
}

// Tally dates come as 2026-11-27, 27-11-2026, 27/11/2026 or 27-Nov-26.
function tallyDate($value): ?string
{
    $text = trim((string)($value ?? ""));
    if (preg_match('/^(\d{4})-(\d{2})-(\d{2})/', $text, $m)) {
        return dateOrNull("$m[1]-$m[2]-$m[3]");
    }
    if (preg_match('/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})/', $text, $m)) {
        $year = strlen($m[3]) === 2 ? "20" . $m[3] : $m[3];
        return dateOrNull(sprintf("%s-%02d-%02d", $year, $m[2], $m[1]));
    }
    $time = strtotime($text);
    return $time ? date("Y-m-d", $time) : null;
}

// KSEB sales invoices in Tally, grouped by voucher, with their PO keys.
function loadTallyInvoices(array &$warnings): array
{
    $sales = kseb_inc_connect(KSEB_DB_SALES);
    if ($sales->connect_error) {
        $warnings[] = "Tally sales data not reachable: " . $sales->connect_error;
        return [];
    }
    $sales->set_charset("utf8mb4");

    $result = $sales->query("
        SELECT VoucherNumber, Date, OrderNo, EveInvVchOrderNos, Amount, EveItemGstRate, EveItemTaxAmt
        FROM salesdata
        WHERE LOWER(TRIM(COALESCE(PartyLedgerName, ''))) LIKE 'kseb%'
          AND LOWER(TRIM(COALESCE(VoucherTypeName, ''))) IN ('gst sales b2b', 'gst sales b2c')
          AND TRIM(COALESCE(VoucherNumber, '')) <> ''
          AND (TRIM(COALESCE(OrderNo, '')) <> '' OR TRIM(COALESCE(EveInvVchOrderNos, '')) <> '')
    ");
    if (!$result) {
        $warnings[] = "Tally sales data query failed: " . $sales->error;
        return [];
    }

    $invoices = [];
    while ($row = $result->fetch_assoc()) {
        $no = trim((string)$row["VoucherNumber"]);
        if (!isset($invoices[$no])) {
            $invoices[$no] = ["invoice_no" => $no, "date" => tallyDate($row["Date"]), "amount" => 0.0, "po_keys" => []];
        }
        // Line amount + GST, as on the KSEB Invoices page.
        $amount = num($row["Amount"]);
        $gst = num($row["EveItemTaxAmt"]);
        if ($gst == 0 && num($row["EveItemGstRate"]) != 0) {
            $gst = $amount * num($row["EveItemGstRate"]) / 100;
        }
        $invoices[$no]["amount"] += $amount + $gst;

        foreach ([$row["OrderNo"], $row["EveInvVchOrderNos"]] as $field) {
            foreach (preg_split('/[;\n]+/', (string)$field) as $part) {
                $key = poKey($part);
                if ($key !== "") {
                    $invoices[$no]["po_keys"][$key] = true;
                }
            }
        }
    }
    $sales->close();

    // po key -> invoices
    $byPo = [];
    foreach ($invoices as $invoice) {
        $invoice["amount"] = round($invoice["amount"], 2);
        foreach (array_keys($invoice["po_keys"]) as $key) {
            $byPo[$key][] = $invoice;
        }
    }
    return $byPo;
}

// POST to kseb_invoice_tracking.php on this same server, as the logged-in user.
function callTrackingApi(array $body, array &$warnings): ?array
{
    $url = getenv("KSEB_TRACKING_URL");
    if (!$url) {
        $https = (!empty($_SERVER["HTTPS"]) && $_SERVER["HTTPS"] !== "off")
            || strtolower($_SERVER["HTTP_X_FORWARDED_PROTO"] ?? "") === "https";
        $host = $_SERVER["HTTP_HOST"] ?? "localhost";
        $dir = rtrim(str_replace("\\", "/", dirname($_SERVER["SCRIPT_NAME"] ?? "/serverphp/x.php")), "/");
        $url = ($https ? "https" : "http") . "://" . $host . $dir . "/kseb_invoice_tracking.php";
    }

    $headers = ["Content-Type: application/json"];
    foreach (["HTTP_X_API_KEY" => "X-API-Key", "HTTP_AUTHORIZATION" => "Authorization", "HTTP_X_FIREBASE_TOKEN" => "X-Firebase-Token"] as $server => $name) {
        if (!empty($_SERVER[$server])) {
            $headers[] = $name . ": " . $_SERVER[$server];
        }
    }

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => json_encode($body),
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 30,
    ]);
    $response = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $error = curl_error($ch);
    curl_close($ch);

    $json = is_string($response) ? json_decode($response, true) : null;
    if ($status !== 200 || !is_array($json) || empty($json["success"])) {
        $warnings[] = "Payment check (kseb_invoice_tracking.php) failed: " .
            ($error ?: (is_array($json) && !empty($json["message"]) ? $json["message"] : "HTTP $status"));
        return null;
    }
    return $json;
}

/*
| For every KSEB PO order whose payment is not yet entered:
|   1. not billed yet -> look for its PO number in Tally sales invoices
|   2. billed         -> ask the tracking API whether it is paid
| Runs at most every TALLY_CHECK_MINUTES unless $force.
*/
function checkTally(mysqli $conn, array $settings, bool $force): array
{
    $summary = ["billed" => 0, "paid" => 0, "checked" => false, "warnings" => [], "checked_at" => null];

    $last = $conn->query("SELECT setting_value FROM kseb_incentive_settings WHERE setting_key = 'tally_checked_at'");
    $lastAt = ($last && ($r = $last->fetch_assoc())) ? $r["setting_value"] : null;
    $summary["checked_at"] = $lastAt;
    if (!$force && $lastAt && strtotime($lastAt) > time() - TALLY_CHECK_MINUTES * 60) {
        return $summary;
    }

    $result = $conn->query("
        SELECT * FROM kseb_incentives
        WHERE order_type = 'KSEB_PO' AND payment_received_date IS NULL AND incentive_paid_date IS NULL
    ");
    $rows = $result ? $result->fetch_all(MYSQLI_ASSOC) : [];
    $now = date("Y-m-d H:i:s");
    $summary["checked"] = true;
    $summary["checked_at"] = $now;
    $stmt = $conn->prepare("
        INSERT INTO kseb_incentive_settings (setting_key, setting_value, updated_by) VALUES ('tally_checked_at', ?, 'system')
        ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)
    ");
    $stmt->bind_param("s", $now);
    $stmt->execute();
    $stmt->close();
    if (!$rows) {
        return $summary;
    }

    // ---- 1. billed? ----
    $byPo = null;
    $bill = $conn->prepare("
        UPDATE kseb_incentives
        SET invoice_number = ?, invoice_date = ?, order_amount = ?, payment_due_date = ?,
            billed_from_tally = 1, needs_details = 0
        WHERE id = ?
    ");
    foreach ($rows as &$row) {
        if (trim($row["invoice_number"]) !== "") {
            continue; // already billed (from Tally or typed)
        }
        $key = poKey($row["po_number"]);
        if ($key === "") {
            continue;
        }
        if ($byPo === null) {
            $byPo = loadTallyInvoices($summary["warnings"]);
        }
        $found = $byPo[$key] ?? [];
        if (!$found) {
            continue;
        }
        usort($found, fn($a, $b) => strcmp((string)$a["date"], (string)$b["date"]));
        $numbers = implode(", ", array_column($found, "invoice_no"));
        $amount = round(array_sum(array_column($found, "amount")), 2);
        // Due date counts from the last invoice of the PO.
        $invoiceDate = end($found)["date"] ?: $row["invoice_date"];
        $due = addDays($invoiceDate, (int)$row["credit_days"]);
        $id = (int)$row["id"];
        $bill->bind_param("ssdsi", $numbers, $invoiceDate, $amount, $due, $id);
        $bill->execute();
        $row["invoice_number"] = $numbers;
        $row["invoice_date"] = $invoiceDate;
        $row["order_amount"] = $amount;
        $row["_invoices"] = $found;
        $summary["billed"]++;
    }
    unset($row);
    $bill->close();

    // ---- 2. paid? ----
    $invoiceList = [];
    foreach ($rows as $row) {
        foreach (preg_split('/\s*[,;]\s*/', trim($row["invoice_number"])) as $no) {
            if ($no !== "") {
                $invoiceList[strtolower($no)] = ["invoice_no" => $no, "amount" => 0];
            }
        }
        foreach ($row["_invoices"] ?? [] as $inv) {
            $invoiceList[strtolower($inv["invoice_no"])]["amount"] = $inv["amount"];
        }
    }
    if (!$invoiceList) {
        return $summary;
    }
    $tracking = callTrackingApi(["action" => "summary", "invoices" => array_values($invoiceList)], $summary["warnings"]);
    if ($tracking === null) {
        return $summary;
    }
    $data = is_array($tracking["data"] ?? null) ? $tracking["data"] : [];

    $seen = $conn->prepare("UPDATE kseb_incentives SET tally_received = ?, tally_checked_at = ? WHERE id = ?");
    $pay = $conn->prepare("
        UPDATE kseb_incentives
        SET payment_received_date = ?, payment_amount = ?, payment_ref = ?, payment_entered_by = 'Tally (auto)',
            tally_received = ?, tally_checked_at = ?
        WHERE id = ? AND payment_received_date IS NULL
    ");
    foreach ($rows as $row) {
        $numbers = array_values(array_filter(preg_split('/\s*[,;]\s*/', trim($row["invoice_number"]))));
        if (!$numbers) {
            continue;
        }
        $received = 0.0;
        $allPaid = true;
        foreach ($numbers as $no) {
            $t = $data[strtolower($no)] ?? null;
            $received += (float)($t["received_amount"] ?? 0);
            if (($t["current_step"] ?? "") !== "PAYMENT_COMPLETED") {
                $allPaid = false;
            }
        }
        $id = (int)$row["id"];
        $received = round($received, 2);

        if (!$allPaid) {
            $seen->bind_param("dsi", $received, $now, $id);
            $seen->execute();
            continue;
        }

        // Paid: the payment date is the last receipt of its invoices
        // (last_receipt_date from the tracking summary).
        $paidOn = null;
        foreach ($numbers as $no) {
            $d = tallyDate($data[strtolower($no)]["last_receipt_date"] ?? "");
            if ($d && (!$paidOn || $d > $paidOn)) {
                $paidOn = $d;
            }
        }
        $paidOn = $paidOn ?: date("Y-m-d");
        $amount = $received > 0 ? $received : (float)$row["order_amount"];
        $ref = "Tally receipt · " . implode(", ", $numbers);
        $pay->bind_param("sdsdsi", $paidOn, $amount, $ref, $received, $now, $id);
        $pay->execute();
        if ($pay->affected_rows > 0) {
            $summary["paid"]++;
        }
    }
    $seen->close();
    $pay->close();
    return $summary;
}

function syncFromCalls(mysqli $conn, array $settings): int
{
    $tables = $conn->query("SHOW TABLES LIKE 'kseb_calls'");
    if (!$tables || $tables->num_rows === 0) {
        return 0;
    }

    $stmt = $conn->prepare("
        SELECT c.id, c.kseb_id, c.call_date, c.telecaller_name, c.status,
               c.quotation_no, c.quotation_amount, c.po_no, c.po_date, c.remarks,
               k.PLACE, k.AREA
        FROM kseb_calls c
        LEFT JOIN kseb_directory k ON k.id = c.kseb_id
        LEFT JOIN kseb_incentive_call_links l ON l.call_id = c.id
        WHERE l.call_id IS NULL
          AND LOWER(TRIM(c.status)) IN ('po received', 'po', 'impress money')
          AND c.call_date >= ?
        ORDER BY c.call_date ASC, c.id ASC
    ");
    if (!$stmt) {
        return 0;
    }
    $stmt->bind_param("s", $settings["sync_from"]);
    $stmt->execute();
    $calls = $stmt->get_result()->fetch_all(MYSQLI_ASSOC);
    $stmt->close();
    if (!$calls) {
        return 0;
    }

    $quoteStmt = $conn->prepare("
        SELECT quotation_amount, quotation_no FROM kseb_calls
        WHERE kseb_id = ? AND call_date <= ? AND id <> ?
          AND quotation_amount IS NOT NULL AND TRIM(quotation_amount) NOT IN ('', '0', '-')
        ORDER BY call_date DESC, id DESC
        LIMIT 1
    ");
    $dupStmt = $conn->prepare("
        SELECT id FROM kseb_incentives
        WHERE po_number <> '' AND LOWER(TRIM(po_number)) = LOWER(TRIM(?))
          AND LOWER(TRIM(kseb_office)) = LOWER(TRIM(?))
        LIMIT 1
    ");
    $insert = $conn->prepare("
        INSERT INTO kseb_incentives (
            coordinator_uid, coordinator_name, order_type, kseb_office,
            po_number, po_date, invoice_date, order_amount, credit_days, payment_due_date,
            payment_received_date, payment_amount, payment_entered_by,
            incentive_rate, remarks, created_by, source, call_id, needs_details
        ) VALUES ('', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Call History', ?, ?, 'Call History', 'CALL', ?, ?)
    ");
    $link = $conn->prepare("INSERT IGNORE INTO kseb_incentive_call_links (call_id, incentive_id, note) VALUES (?, ?, ?)");

    $added = 0;
    foreach ($calls as $call) {
        $callId = (int)$call["id"];
        $isImprest = strtolower(trim($call["status"])) === "impress money";
        $type = $isImprest ? "IMPREST" : "KSEB_PO";
        $office = trim(trim((string)$call["PLACE"]) . " " . trim((string)$call["AREA"]));
        $coordinator = trim((string)$call["telecaller_name"]);
        $callDate = dateOrNull($call["call_date"]);
        $poNumber = $isImprest ? "" : str($call["po_no"], 100);
        $poNumber = $poNumber === "-" ? "" : $poNumber;
        $poDate = dateOrNull($call["po_date"]);

        if ($coordinator === "" || !$callDate) {
            $note = "skipped: no coordinator or date";
            $none = null;
            $link->bind_param("iis", $callId, $none, $note);
            $link->execute();
            continue;
        }
        if ($office === "") {
            $office = "KSEB office #" . (int)$call["kseb_id"];
        }

        // Same PO already here (logged twice, or added by hand): just link it.
        if ($poNumber !== "") {
            $dupStmt->bind_param("ss", $poNumber, $office);
            $dupStmt->execute();
            $dup = $dupStmt->get_result()->fetch_assoc();
            if ($dup) {
                $dupId = (int)$dup["id"];
                $note = "same PO already added";
                $link->bind_param("iis", $callId, $dupId, $note);
                $link->execute();
                continue;
            }
        }

        $amount = num($call["quotation_amount"]);
        $quotationNo = trim((string)$call["quotation_no"]);
        if ($amount <= 0) {
            $ksebId = (int)$call["kseb_id"];
            $quoteStmt->bind_param("isi", $ksebId, $callDate, $callId);
            $quoteStmt->execute();
            $quote = $quoteStmt->get_result()->fetch_assoc();
            if ($quote) {
                $amount = num($quote["quotation_amount"]);
                if ($quotationNo === "" || $quotationNo === "-") {
                    $quotationNo = trim((string)$quote["quotation_no"]);
                }
            }
        }

        $invoiceDate = $isImprest ? $callDate : ($poDate ?: $callDate);
        $creditDays = $isImprest ? 0 : (int)$settings["credit_days"];
        $dueDate = addDays($invoiceDate, $creditDays);
        $paidDate = $isImprest ? $callDate : null;
        $paidAmount = $isImprest ? $amount : null;
        $rate = (float)$settings["rate_" . $type];
        $needsDetails = ($amount <= 0 || !$isImprest) ? 1 : 0; // PO: invoice no / date still to come
        $remarkParts = [];
        if ($quotationNo !== "" && $quotationNo !== "-") {
            $remarkParts[] = "Quotation " . $quotationNo;
        }
        $callRemarks = trim((string)$call["remarks"]);
        if ($callRemarks !== "" && $callRemarks !== "-") {
            $remarkParts[] = $callRemarks;
        }
        $remarks = mb_substr(implode(" · ", $remarkParts), 0, 2000);

        $insert->bind_param(
            "ssssssdissddsii",
            $coordinator, $type, $office,
            $poNumber, $poDate, $invoiceDate, $amount, $creditDays, $dueDate,
            $paidDate, $paidAmount,
            $rate, $remarks, $callId, $needsDetails
        );
        if (!$insert->execute()) {
            continue; // try again on the next load
        }
        $newId = (int)$conn->insert_id;
        $note = "imported";
        $link->bind_param("iis", $callId, $newId, $note);
        $link->execute();
        $added++;
    }
    return $added;
}

function findRow(mysqli $conn, int $id): ?array
{
    $stmt = $conn->prepare("SELECT * FROM kseb_incentives WHERE id = ?");
    $stmt->bind_param("i", $id);
    $stmt->execute();
    $row = $stmt->get_result()->fetch_assoc();
    $stmt->close();
    return $row ?: null;
}

function ownsRow(array $user, array $row): bool
{
    if ($row["coordinator_uid"] !== "" && $row["coordinator_uid"] === $user["uid"]) {
        return true;
    }
    return strcasecmp(trim($row["coordinator_name"]), trim($user["name"])) === 0;
}

// Row as sent to the page, with the incentive worked out.
function shapeRow(array $row): array
{
    $paid = $row["payment_received_date"] !== null;
    $base = $paid && $row["payment_amount"] !== null
        ? (float)$row["payment_amount"]
        : (float)$row["order_amount"];

    return [
        "id" => (int)$row["id"],
        "coordinator_uid" => $row["coordinator_uid"],
        "coordinator_name" => $row["coordinator_name"],
        "order_type" => $row["order_type"],
        "kseb_office" => $row["kseb_office"],
        "contractor_name" => $row["contractor_name"],
        "po_number" => $row["po_number"],
        "po_date" => $row["po_date"],
        "invoice_number" => $row["invoice_number"],
        "invoice_date" => $row["invoice_date"],
        "order_amount" => (float)$row["order_amount"],
        "credit_days" => (int)$row["credit_days"],
        "payment_due_date" => $row["payment_due_date"],
        "payment_received_date" => $row["payment_received_date"],
        "payment_amount" => $row["payment_amount"] !== null ? (float)$row["payment_amount"] : null,
        "payment_ref" => $row["payment_ref"],
        "payment_entered_by" => $row["payment_entered_by"],
        "incentive_rate" => (float)$row["incentive_rate"],
        // On the amount actually received once paid, else on the order value.
        "incentive_amount" => round($base * (float)$row["incentive_rate"] / 100, 2),
        "incentive_paid_date" => $row["incentive_paid_date"],
        "incentive_paid_amount" => $row["incentive_paid_amount"] !== null ? (float)$row["incentive_paid_amount"] : null,
        "incentive_paid_ref" => $row["incentive_paid_ref"],
        "incentive_paid_by" => $row["incentive_paid_by"],
        "remarks" => (string)($row["remarks"] ?? ""),
        "source" => $row["source"] ?? "MANUAL",
        "call_id" => isset($row["call_id"]) ? (int)$row["call_id"] : null,
        "needs_details" => (int)($row["needs_details"] ?? 0),
        "billed_from_tally" => (int)($row["billed_from_tally"] ?? 0),
        "tally_received" => isset($row["tally_received"]) ? (float)$row["tally_received"] : null,
        "tally_checked_at" => $row["tally_checked_at"] ?? null,
        "created_by" => $row["created_by"],
        "created_at" => $row["created_at"],
        "updated_at" => $row["updated_at"],
    ];
}

/* --------------------------------------------------------------------------
| REQUEST
-------------------------------------------------------------------------- */

$user = firebase_require_user();
$isManager = $user["is_admin"] || in_array($user["uid"], MANAGER_UIDS, true);

$input = json_decode(file_get_contents("php://input"), true);
if (!is_array($input)) {
    $input = [];
}
$action = strtolower(str($input["action"] ?? "list", 40));
$settings = loadSettings($conn);

/* ----- list ----- */
if ($action === "list") {
    // Two page loads at once (React often sends two) must not import the
    // same call twice or check Tally twice: one waits for the other.
    $locked = (int)($conn->query("SELECT GET_LOCK('kseb_incentive_sync', 60) AS l")->fetch_assoc()["l"] ?? 0);
    $fetched = syncFromCalls($conn, $settings);
    $tally = checkTally($conn, $settings, !empty($input["refresh"]));
    if ($locked) {
        $conn->query("SELECT RELEASE_LOCK('kseb_incentive_sync')");
    }

    if ($isManager) {
        $stmt = $conn->prepare("SELECT * FROM kseb_incentives ORDER BY invoice_date DESC, id DESC");
    } else {
        $stmt = $conn->prepare("
            SELECT * FROM kseb_incentives
            WHERE coordinator_uid = ? OR LOWER(TRIM(coordinator_name)) = LOWER(TRIM(?))
            ORDER BY invoice_date DESC, id DESC
        ");
        $stmt->bind_param("ss", $user["uid"], $user["name"]);
    }
    $stmt->execute();
    $result = $stmt->get_result();
    $data = [];
    while ($row = $result->fetch_assoc()) {
        $data[] = shapeRow($row);
    }
    $stmt->close();

    respond([
        "success" => true,
        "data" => $data,
        "settings" => $settings,
        "fetched_from_calls" => $fetched,
        "tally" => $tally,
        "user" => [
            "uid" => $user["uid"],
            "name" => $user["name"],
            "is_manager" => $isManager,
        ],
        "today" => date("Y-m-d"),
    ]);
}

/* ----- settings ----- */
if ($action === "settings") {
    respond(["success" => true, "settings" => $settings]);
}

if ($action === "save_settings") {
    if (!$isManager) {
        fail("Only a manager can change incentive rates.", 403);
    }
    $values = [
        "credit_days" => max(0, min(365, (int)($input["credit_days"] ?? $settings["credit_days"]))),
        "sync_from" => dateOrNull($input["sync_from"] ?? "") ?: $settings["sync_from"],
    ];
    foreach (ORDER_TYPES as $type) {
        $rate = num($input["rate_" . $type] ?? $settings["rate_" . $type]);
        if ($rate < 0 || $rate > 100) {
            fail("Rate for $type must be between 0 and 100.");
        }
        $values["rate_" . $type] = $rate;
    }
    $stmt = $conn->prepare("
        INSERT INTO kseb_incentive_settings (setting_key, setting_value, updated_by)
        VALUES (?, ?, ?)
        ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)
    ");
    foreach ($values as $key => $value) {
        $text = (string)$value;
        $stmt->bind_param("sss", $key, $text, $user["name"]);
        $stmt->execute();
    }
    $stmt->close();
    respond(["success" => true, "settings" => loadSettings($conn)]);
}

/* ----- save (add or edit) ----- */
if ($action === "save") {
    $id = (int)($input["id"] ?? 0);
    $existing = $id ? findRow($conn, $id) : null;
    if ($id && !$existing) {
        fail("Entry not found.", 404);
    }

    if (!$isManager && $existing) {
        if (!ownsRow($user, $existing)) {
            fail("You can only change your own entries.", 403);
        }
        if ($existing["payment_received_date"] !== null) {
            fail("Payment is already entered for this order. Ask the office to change it.", 403);
        }
    }

    $orderType = strtoupper(str($input["order_type"] ?? "", 20));
    if (!in_array($orderType, ORDER_TYPES, true)) {
        fail("Choose the order type.");
    }

    // Coordinators always save under their own (verified) name.
    if ($isManager) {
        $coordinatorName = str($input["coordinator_name"] ?? "", 150);
        $coordinatorUid = str($input["coordinator_uid"] ?? "", 64);
    } else {
        $coordinatorName = $user["name"];
        $coordinatorUid = $user["uid"];
    }
    if ($coordinatorName === "") {
        fail("Choose the sales coordinator.");
    }

    $ksebOffice = str($input["kseb_office"] ?? "");
    $contractor = str($input["contractor_name"] ?? "");
    if ($orderType === "CONTRACTOR" && $contractor === "") {
        fail("Enter the contractor name.");
    }
    if ($orderType !== "CONTRACTOR" && $ksebOffice === "") {
        fail("Choose the KSEB office.");
    }

    $invoiceDate = dateOrNull($input["invoice_date"] ?? "");
    if (!$invoiceDate) {
        fail("Enter the invoice date.");
    }
    $orderAmount = num($input["order_amount"] ?? 0);
    if ($orderAmount <= 0) {
        fail("Enter the order / invoice amount.");
    }

    // KSEB bills: paid after the credit period. Imprest / contractor: same day.
    $creditDays = $orderType === "KSEB_PO" ? $settings["credit_days"] : 0;
    if ($existing && $existing["order_type"] === $orderType) {
        $creditDays = (int)$existing["credit_days"]; // keep the period the order was taken with
    }
    $dueDate = addDays($invoiceDate, $creditDays);

    // Rate: managers can set any rate; coordinators get the current default.
    $defaultRate = (float)$settings["rate_" . $orderType];
    if ($isManager && isset($input["incentive_rate"]) && $input["incentive_rate"] !== "") {
        $rate = num($input["incentive_rate"]);
    } elseif ($existing && $existing["order_type"] === $orderType) {
        $rate = (float)$existing["incentive_rate"];
    } else {
        $rate = $defaultRate;
    }
    if ($rate < 0 || $rate > 100) {
        fail("Incentive rate must be between 0 and 100.");
    }

    $poNumber = str($input["po_number"] ?? "", 100);
    $poDate = dateOrNull($input["po_date"] ?? "");
    $invoiceNumber = str($input["invoice_number"] ?? "", 100);
    $remarks = str($input["remarks"] ?? "", 2000);

    if ($existing) {
        $stmt = $conn->prepare("
            UPDATE kseb_incentives SET
                coordinator_uid = ?, coordinator_name = ?, order_type = ?,
                kseb_office = ?, contractor_name = ?, po_number = ?, po_date = ?,
                invoice_number = ?, invoice_date = ?, order_amount = ?,
                credit_days = ?, payment_due_date = ?, incentive_rate = ?, remarks = ?,
                -- a Call History PO still needs its bill number
                needs_details = IF(source = 'CALL' AND order_type = 'KSEB_PO' AND invoice_number = '', 1, 0)
            WHERE id = ?
        ");
        $stmt->bind_param(
            "sssssssssdisdsi",
            $coordinatorUid, $coordinatorName, $orderType,
            $ksebOffice, $contractor, $poNumber, $poDate,
            $invoiceNumber, $invoiceDate, $orderAmount,
            $creditDays, $dueDate, $rate, $remarks,
            $id
        );
    } else {
        $stmt = $conn->prepare("
            INSERT INTO kseb_incentives (
                coordinator_uid, coordinator_name, order_type,
                kseb_office, contractor_name, po_number, po_date,
                invoice_number, invoice_date, order_amount,
                credit_days, payment_due_date, incentive_rate, remarks, created_by
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ");
        $stmt->bind_param(
            "sssssssssdisdss",
            $coordinatorUid, $coordinatorName, $orderType,
            $ksebOffice, $contractor, $poNumber, $poDate,
            $invoiceNumber, $invoiceDate, $orderAmount,
            $creditDays, $dueDate, $rate, $remarks, $user["name"]
        );
    }
    if (!$stmt->execute()) {
        fail("Save failed: " . $stmt->error, 500);
    }
    if (!$existing) {
        $id = (int)$conn->insert_id;
    }
    $stmt->close();

    // Imprest / contractor money comes at once: record it with the order.
    $paidNow = !empty($input["paid_now"]) && $orderType !== "KSEB_PO";
    if ($paidNow && (!$existing || $existing["payment_received_date"] === null)) {
        $stmt = $conn->prepare("
            UPDATE kseb_incentives
            SET payment_received_date = ?, payment_amount = ?, payment_entered_by = ?
            WHERE id = ?
        ");
        $stmt->bind_param("sdsi", $invoiceDate, $orderAmount, $user["name"], $id);
        $stmt->execute();
        $stmt->close();
    }

    respond(["success" => true, "data" => shapeRow(findRow($conn, $id))]);
}

/* Everything below changes one existing row. */
$id = (int)($input["id"] ?? 0);
$row = $id ? findRow($conn, $id) : null;

/* ----- delete ----- */
if ($action === "delete") {
    if (!$row) {
        fail("Entry not found.", 404);
    }
    if (!$isManager && (!ownsRow($user, $row) || $row["payment_received_date"] !== null)) {
        fail("You can delete only your own entries that are still waiting for payment.", 403);
    }
    if ($row["incentive_paid_date"] !== null) {
        fail("Incentive is already paid for this order. Undo the incentive payment first.");
    }
    $stmt = $conn->prepare("DELETE FROM kseb_incentives WHERE id = ?");
    $stmt->bind_param("i", $id);
    $stmt->execute();
    $stmt->close();
    respond(["success" => true]);
}

/* ----- payment ----- */
if ($action === "mark_payment" || $action === "undo_payment") {
    if (!$isManager) {
        fail("Only the office can enter KSEB payments.", 403);
    }
    if (!$row) {
        fail("Entry not found.", 404);
    }
    if ($row["incentive_paid_date"] !== null) {
        fail("Incentive is already paid for this order. Undo the incentive payment first.");
    }

    if ($action === "undo_payment") {
        $stmt = $conn->prepare("
            UPDATE kseb_incentives
            SET payment_received_date = NULL, payment_amount = NULL, payment_ref = '', payment_entered_by = ''
            WHERE id = ?
        ");
        $stmt->bind_param("i", $id);
    } else {
        $date = dateOrNull($input["payment_received_date"] ?? "");
        if (!$date) {
            fail("Enter the payment received date.");
        }
        $amount = num($input["payment_amount"] ?? $row["order_amount"]);
        if ($amount <= 0) {
            fail("Enter the amount received.");
        }
        $ref = str($input["payment_ref"] ?? "", 150);
        $stmt = $conn->prepare("
            UPDATE kseb_incentives
            SET payment_received_date = ?, payment_amount = ?, payment_ref = ?, payment_entered_by = ?
            WHERE id = ?
        ");
        $stmt->bind_param("sdssi", $date, $amount, $ref, $user["name"], $id);
    }
    $stmt->execute();
    $stmt->close();
    respond(["success" => true, "data" => shapeRow(findRow($conn, $id))]);
}

/* ----- incentive paid (one or many rows) ----- */
if ($action === "mark_incentive_paid") {
    if (!$isManager) {
        fail("Only a manager can mark incentive as paid.", 403);
    }
    $ids = array_values(array_unique(array_filter(array_map("intval", (array)($input["ids"] ?? [])))));
    if (!$ids) {
        fail("Select at least one order.");
    }
    $date = dateOrNull($input["incentive_paid_date"] ?? "");
    if (!$date) {
        fail("Enter the incentive paid date.");
    }
    $ref = str($input["incentive_paid_ref"] ?? "", 150);

    $updated = [];
    $skipped = 0;
    $conn->begin_transaction();
    $stmt = $conn->prepare("
        UPDATE kseb_incentives
        SET incentive_paid_date = ?, incentive_paid_amount = ?, incentive_paid_ref = ?, incentive_paid_by = ?
        WHERE id = ?
    ");
    foreach ($ids as $rowId) {
        $current = findRow($conn, $rowId);
        // Never before the money is in, never twice.
        if (!$current || $current["payment_received_date"] === null || $current["incentive_paid_date"] !== null) {
            $skipped++;
            continue;
        }
        $amount = shapeRow($current)["incentive_amount"];
        $stmt->bind_param("sdssi", $date, $amount, $ref, $user["name"], $rowId);
        $stmt->execute();
        $updated[] = $rowId;
    }
    $stmt->close();
    $conn->commit();

    respond(["success" => true, "updated" => $updated, "skipped" => $skipped]);
}

if ($action === "undo_incentive") {
    if (!$isManager) {
        fail("Only a manager can change incentive payments.", 403);
    }
    if (!$row) {
        fail("Entry not found.", 404);
    }
    $stmt = $conn->prepare("
        UPDATE kseb_incentives
        SET incentive_paid_date = NULL, incentive_paid_amount = NULL, incentive_paid_ref = '', incentive_paid_by = ''
        WHERE id = ?
    ");
    $stmt->bind_param("i", $id);
    $stmt->execute();
    $stmt->close();
    respond(["success" => true, "data" => shapeRow(findRow($conn, $id))]);
}

fail("Unknown action.");

<?php

/*
|--------------------------------------------------------------------------
| AI Sales Order: shared code
|--------------------------------------------------------------------------
|
| Used by:
|   ai_sales_order_parse.php   sentence -> draft order (AI + name matching)
|   ai_sales_order_push.php    draft    -> saved order + Tally Sales Order
|   ai_sales_order_list.php    orders created here, with their Tally status
|
| The AI only reads the sentence. Party and item names are then matched
| against your own tables (salesdatalatest33, products_table) in PHP, and
| amounts and GST are computed in PHP, never by the model.
|
|--------------------------------------------------------------------------
*/

require_once __DIR__ . '/ledger_tally_common.php'; // $tallyUrl, $tallyCompany, sendToTally(), xmlEscape(), sendJson()

$composerAutoload = __DIR__ . '/vendor/autoload.php';
if (is_file($composerAutoload)) {
    require_once $composerAutoload;
}


/*
|--------------------------------------------------------------------------
| Settings (environment variables, with defaults)
|--------------------------------------------------------------------------
|
| ANTHROPIC_API_KEY        Claude API key (console.anthropic.com).
| AI_SO_MODEL              Claude model, default claude-opus-5-5.
| TALLY_SO_VOUCHER_TYPE    Voucher type in Tally, default "Sales Order".
| TALLY_SO_SALES_LEDGER    Sales ledger for item lines, default "Sales Account".
| TALLY_SO_GODOWN          Godown name; empty = not sent (Tally's default).
| TALLY_SO_ADD_GST         "1" to add GST ledger lines to the order, "0" not.
| TALLY_CGST_LEDGER / TALLY_SGST_LEDGER / TALLY_IGST_LEDGER
|                          GST ledger names, defaults "CGST", "SGST", "IGST".
| COMPANY_STATE_CODE       Your GST state code, default 32 (Kerala).
| AI_SO_DEFAULT_GST        GST % used when the sentence gives none, default 18.
| AI_SO_NON_ADMIN_LIMIT    Orders above this total need an admin to push.
|                          0 = no limit.
|
|--------------------------------------------------------------------------
*/

function aiSoConfig(): array
{
    $env = function ($name, $default) {
        $v = getenv($name);
        return ($v === false || $v === "") ? $default : $v;
    };

    return [
        "model"            => $env("AI_SO_MODEL", "claude-opus-5-5"),
        "voucher_type"     => $env("TALLY_SO_VOUCHER_TYPE", "Sales Order"),
        "sales_ledger"     => $env("TALLY_SO_SALES_LEDGER", "Sales Account"),
        "godown"           => $env("TALLY_SO_GODOWN", ""),
        "add_gst"          => $env("TALLY_SO_ADD_GST", "1") === "1",
        "cgst_ledger"      => $env("TALLY_CGST_LEDGER", "CGST"),
        "sgst_ledger"      => $env("TALLY_SGST_LEDGER", "SGST"),
        "igst_ledger"      => $env("TALLY_IGST_LEDGER", "IGST"),
        "state_code"       => $env("COMPANY_STATE_CODE", "32"),
        "default_gst"      => (float)$env("AI_SO_DEFAULT_GST", "18"),
        "non_admin_limit"  => (float)$env("AI_SO_NON_ADMIN_LIMIT", "0"),
    ];
}


/*
|--------------------------------------------------------------------------
| Databases
|--------------------------------------------------------------------------
*/

// Parties (salesdatalatest33) and items (products_table) live here.
function aiSoMasterDb(): mysqli
{
    $conn = new mysqli("localhost", "root", "", "salescollection");
    if ($conn->connect_error) {
        sendJson(["success" => false, "message" => "Database connection failed (salescollection)"], 500);
    }
    $conn->set_charset("utf8mb4");
    return $conn;
}

// Orders created by this feature are stored next to sales_orders.
function aiSoOrderDb(): mysqli
{
    $conn = new mysqli("localhost", "root", "", "tally_db");
    if ($conn->connect_error) {
        sendJson(["success" => false, "message" => "Database connection failed (tally_db)"], 500);
    }
    $conn->set_charset("utf8mb4");

    $conn->query("
        CREATE TABLE IF NOT EXISTS ai_sales_orders (
            id INT AUTO_INCREMENT PRIMARY KEY,
            voucher_no VARCHAR(50) NULL,
            order_date DATE NOT NULL,
            due_date DATE NULL,
            party_name VARCHAR(255) NOT NULL,
            party_gstin VARCHAR(20) NULL,
            salesman VARCHAR(100) NULL,
            reference VARCHAR(255) NULL,
            narration TEXT NULL,
            items_json MEDIUMTEXT NOT NULL,
            taxable_total DECIMAL(15,2) NOT NULL DEFAULT 0,
            gst_total DECIMAL(15,2) NOT NULL DEFAULT 0,
            grand_total DECIMAL(15,2) NOT NULL DEFAULT 0,
            source_text TEXT NULL,
            fingerprint CHAR(64) NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'saved',
            tally_error TEXT NULL,
            tally_response TEXT NULL,
            tally_pushed_at DATETIME NULL,
            created_by VARCHAR(255) NULL,
            created_uid VARCHAR(128) NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_fingerprint (fingerprint)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");

    return $conn;
}


/*
|--------------------------------------------------------------------------
| Name matching
|--------------------------------------------------------------------------
|
| "sunrise foods" finds "SUNRISE FOODS AND NATURALS PVT LTD": lower-case,
| punctuation and company suffixes removed, then scored by shared words
| and by character similarity.
|
|--------------------------------------------------------------------------
*/

function aiSoNormalize(string $s): string
{
    $s = mb_strtolower($s, "UTF-8");
    $s = str_replace(["&", "m/s", "m/s."], [" and ", " ", " "], $s);
    $s = preg_replace('/[^\p{L}\p{N}]+/u', ' ', $s);
    $s = preg_replace('/\b(pvt|private|ltd|limited|llp|co|company|the|and)\b/u', ' ', $s);
    return trim(preg_replace('/\s+/', ' ', $s));
}

function aiSoTokens(string $s): array
{
    return array_values(array_filter(
        explode(" ", aiSoNormalize($s)),
        fn($t) => mb_strlen($t) >= 2
    ));
}

function aiSoScore(string $query, string $candidate): float
{
    $q = aiSoNormalize($query);
    $c = aiSoNormalize($candidate);

    if ($q === "" || $c === "") return 0.0;
    if ($q === $c) return 1.0;

    $qt = aiSoTokens($query);
    $ct = aiSoTokens($candidate);

    $hits = 0;
    foreach ($qt as $t) {
        foreach ($ct as $u) {
            if ($t === $u || (mb_strlen($t) >= 3 && str_starts_with($u, $t))) {
                $hits++;
                break;
            }
        }
    }
    $tokenScore = count($qt) ? $hits / count($qt) : 0;

    similar_text($q, $c, $pct);
    $charScore = $pct / 100;

    // All typed words present and the name starts the same way: strong match.
    $bonus = ($tokenScore == 1 && str_starts_with($c, $qt[0] ?? "")) ? 0.1 : 0;

    return min(0.99, 0.65 * $tokenScore + 0.35 * $charScore + $bonus);
}

/*
| Look up candidates with LIKE on each word, then rank them.
| Returns ["match" => best|null, "confidence" => 0..1, "alternatives" => [...]]
*/
function aiSoMatch(mysqli $conn, string $table, string $nameCol, array $extraCols, string $query, int $limit = 5): array
{
    $tokens = aiSoTokens($query);

    if (count($tokens) === 0) {
        return ["match" => null, "confidence" => 0, "alternatives" => []];
    }

    $where = [];
    $params = [];
    foreach (array_slice($tokens, 0, 6) as $t) {
        $where[] = "$nameCol LIKE ?";
        $params[] = "%" . $t . "%";
    }

    $cols = implode(", ", array_merge(["$nameCol AS name"], $extraCols));
    $sql = "SELECT DISTINCT $cols FROM $table WHERE " . implode(" OR ", $where) . " LIMIT 400";

    $stmt = $conn->prepare($sql);
    if (!$stmt) {
        return ["match" => null, "confidence" => 0, "alternatives" => [], "error" => $conn->error];
    }
    $stmt->bind_param(str_repeat("s", count($params)), ...$params);
    $stmt->execute();
    $res = $stmt->get_result();

    $scored = [];
    $seen = [];
    while ($row = $res->fetch_assoc()) {
        $name = trim((string)$row["name"]);
        if ($name === "" || isset($seen[$name])) continue;
        $seen[$name] = true;
        $row["name"] = $name;
        $row["score"] = round(aiSoScore($query, $name), 3);
        $scored[] = $row;
    }
    $stmt->close();

    usort($scored, fn($a, $b) => $b["score"] <=> $a["score"]);
    $top = array_slice($scored, 0, $limit);

    return [
        "match" => $top[0] ?? null,
        "confidence" => $top[0]["score"] ?? 0,
        "alternatives" => $top,
    ];
}

function aiSoMatchParty(mysqli $conn, string $query): array
{
    return aiSoMatch(
        $conn,
        "`salesdatalatest33`",
        "`PartyLedgerName`",
        ["`Ledger.\$_PartyGSTIN` AS gstin", "`Ledger.\$_LedGroup` AS ledger_group"],
        $query
    );
}

function aiSoMatchItem(mysqli $conn, string $query): array
{
    return aiSoMatch($conn, "`products_table`", "`name`", ["`parent`", "`category`"], $query);
}

// Exact name check before anything goes to Tally.
function aiSoExists(mysqli $conn, string $table, string $nameCol, string $name): bool
{
    $stmt = $conn->prepare("SELECT 1 FROM $table WHERE $nameCol = ? LIMIT 1");
    $stmt->bind_param("s", $name);
    $stmt->execute();
    $ok = (bool)$stmt->get_result()->fetch_row();
    $stmt->close();
    return $ok;
}


/*
|--------------------------------------------------------------------------
| Totals and GST (computed here, never by the AI)
|--------------------------------------------------------------------------
*/

function aiSoIsInterState(?string $gstin, string $companyStateCode): bool
{
    $gstin = strtoupper(trim((string)$gstin));
    if (!preg_match('/^\d{2}/', $gstin)) {
        return false; // no GSTIN: treat as within the state
    }
    return substr($gstin, 0, 2) !== str_pad($companyStateCode, 2, "0", STR_PAD_LEFT);
}

function aiSoComputeTotals(array $items, bool $interState): array
{
    $lines = [];
    $taxable = 0.0;
    $gstTotal = 0.0;
    $cgst = 0.0;
    $sgst = 0.0;
    $igst = 0.0;

    foreach ($items as $it) {
        $qty = (float)($it["qty"] ?? 0);
        $rate = (float)($it["rate"] ?? 0);
        $disc = (float)($it["discount_percent"] ?? 0);
        $gstPct = (float)($it["gst_percent"] ?? 0);

        $amount = round($qty * $rate * (1 - $disc / 100), 2);
        $gst = round($amount * $gstPct / 100, 2);

        if ($interState) {
            $igst += $gst;
        } else {
            $half = round($gst / 2, 2);
            $cgst += $half;
            $sgst += round($gst - $half, 2);
        }

        $taxable += $amount;
        $gstTotal += $gst;

        $it["amount"] = $amount;
        $it["gst_amount"] = $gst;
        $lines[] = $it;
    }

    return [
        "items" => $lines,
        "inter_state" => $interState,
        "taxable_total" => round($taxable, 2),
        "cgst" => round($cgst, 2),
        "sgst" => round($sgst, 2),
        "igst" => round($igst, 2),
        "gst_total" => round($gstTotal, 2),
        "grand_total" => round($taxable + $gstTotal, 2),
    ];
}


/*
|--------------------------------------------------------------------------
| Tally Sales Order voucher XML
|--------------------------------------------------------------------------
|
| Tally signs: debit = negative AMOUNT with ISDEEMEDPOSITIVE Yes.
| Party is debited with the grand total; sales and GST ledgers credited.
|
|--------------------------------------------------------------------------
*/

function aiSoTallyDate(string $ymd): string
{
    return str_replace("-", "", substr($ymd, 0, 10));
}

function aiSoAmt(float $v): string
{
    return number_format($v, 2, ".", "");
}

function aiSoQty(float $qty, string $unit): string
{
    $q = rtrim(rtrim(number_format($qty, 3, ".", ""), "0"), ".");
    return " " . $q . ($unit !== "" ? " " . $unit : "");
}

function aiSoBuildVoucherXml(array $order, array $totals, array $cfg): string
{
    $date = aiSoTallyDate($order["order_date"]);
    $due = !empty($order["due_date"]) ? aiSoTallyDate($order["due_date"]) : "";
    $party = xmlEscape($order["party_name"]);
    $vno = xmlEscape($order["voucher_no"]);
    $vtype = xmlEscape($cfg["voucher_type"]);
    $salesLedger = xmlEscape($order["sales_ledger"] ?: $cfg["sales_ledger"]);
    $godown = trim((string)($order["godown"] ?? $cfg["godown"]));

    $x = [];
    $x[] = '<VOUCHER VCHTYPE="' . $vtype . '" ACTION="Create" OBJVIEW="Invoice Voucher View">';
    $x[] = "<DATE>$date</DATE>";
    $x[] = "<EFFECTIVEDATE>$date</EFFECTIVEDATE>";
    $x[] = "<VOUCHERTYPENAME>$vtype</VOUCHERTYPENAME>";
    $x[] = "<VOUCHERNUMBER>$vno</VOUCHERNUMBER>";
    if (!empty($order["reference"])) {
        $x[] = "<REFERENCE>" . xmlEscape($order["reference"]) . "</REFERENCE>";
    }
    $x[] = "<PARTYLEDGERNAME>$party</PARTYLEDGERNAME>";
    $x[] = "<PARTYNAME>$party</PARTYNAME>";
    $x[] = "<BASICBUYERNAME>$party</BASICBUYERNAME>";
    if (!empty($order["party_gstin"])) {
        $x[] = "<PARTYGSTIN>" . xmlEscape($order["party_gstin"]) . "</PARTYGSTIN>";
    }
    $x[] = "<PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>";
    $x[] = "<ISINVOICE>Yes</ISINVOICE>";
    if (!empty($order["narration"])) {
        $x[] = "<NARRATION>" . xmlEscape($order["narration"]) . "</NARRATION>";
    }

    foreach ($totals["items"] as $it) {
        $unit = trim((string)($it["unit"] ?? ""));
        $qty = aiSoQty((float)$it["qty"], $unit);
        $rate = aiSoAmt((float)$it["rate"]) . ($unit !== "" ? "/" . xmlEscape($unit) : "");
        $amt = aiSoAmt($it["amount"]);

        $x[] = "<ALLINVENTORYENTRIES.LIST>";
        $x[] = "<STOCKITEMNAME>" . xmlEscape($it["name"]) . "</STOCKITEMNAME>";
        $x[] = "<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>";
        $x[] = "<RATE>$rate</RATE>";
        if (!empty($it["discount_percent"])) {
            $x[] = "<DISCOUNT>" . (float)$it["discount_percent"] . "</DISCOUNT>";
        }
        $x[] = "<AMOUNT>$amt</AMOUNT>";
        $x[] = "<ACTUALQTY>" . xmlEscape($qty) . "</ACTUALQTY>";
        $x[] = "<BILLEDQTY>" . xmlEscape($qty) . "</BILLEDQTY>";
        $x[] = "<BATCHALLOCATIONS.LIST>";
        if ($godown !== "") {
            $x[] = "<GODOWNNAME>" . xmlEscape($godown) . "</GODOWNNAME>";
        }
        $x[] = "<BATCHNAME>Primary Batch</BATCHNAME>";
        $x[] = "<ORDERNO>$vno</ORDERNO>";
        $x[] = "<AMOUNT>$amt</AMOUNT>";
        $x[] = "<ACTUALQTY>" . xmlEscape($qty) . "</ACTUALQTY>";
        $x[] = "<BILLEDQTY>" . xmlEscape($qty) . "</BILLEDQTY>";
        if ($due !== "") {
            $x[] = "<ORDERDUEDATE P=\"" . date("j-M-Y", strtotime($order["due_date"])) . "\">$due</ORDERDUEDATE>";
        }
        $x[] = "</BATCHALLOCATIONS.LIST>";
        $x[] = "<ACCOUNTINGALLOCATIONS.LIST>";
        $x[] = "<LEDGERNAME>$salesLedger</LEDGERNAME>";
        $x[] = "<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>";
        $x[] = "<AMOUNT>$amt</AMOUNT>";
        $x[] = "</ACCOUNTINGALLOCATIONS.LIST>";
        $x[] = "</ALLINVENTORYENTRIES.LIST>";
    }

    $withGst = $cfg["add_gst"] && $totals["gst_total"] > 0;
    $partyTotal = $withGst ? $totals["grand_total"] : $totals["taxable_total"];

    // Party: debit
    $x[] = "<LEDGERENTRIES.LIST>";
    $x[] = "<LEDGERNAME>$party</LEDGERNAME>";
    $x[] = "<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>";
    $x[] = "<ISPARTYLEDGER>Yes</ISPARTYLEDGER>";
    $x[] = "<AMOUNT>-" . aiSoAmt($partyTotal) . "</AMOUNT>";
    $x[] = "</LEDGERENTRIES.LIST>";

    // GST: credit
    if ($withGst) {
        $gstLines = $totals["inter_state"]
            ? [[$cfg["igst_ledger"], $totals["igst"]]]
            : [[$cfg["cgst_ledger"], $totals["cgst"]], [$cfg["sgst_ledger"], $totals["sgst"]]];

        foreach ($gstLines as [$ledger, $amount]) {
            if ($amount <= 0) continue;
            $x[] = "<LEDGERENTRIES.LIST>";
            $x[] = "<LEDGERNAME>" . xmlEscape($ledger) . "</LEDGERNAME>";
            $x[] = "<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>";
            $x[] = "<AMOUNT>" . aiSoAmt($amount) . "</AMOUNT>";
            $x[] = "</LEDGERENTRIES.LIST>";
        }
    }

    $x[] = "</VOUCHER>";

    return implode("\n", $x);
}

function aiSoVoucherEnvelope(string $voucherXml, string $company): string
{
    $staticVariables = $company !== ""
        ? "<STATICVARIABLES>\n<SVCURRENTCOMPANY>" . xmlEscape($company) . "</SVCURRENTCOMPANY>\n</STATICVARIABLES>\n"
        : "";

    return "<ENVELOPE>\n"
        . "<HEADER>\n<TALLYREQUEST>Import Data</TALLYREQUEST>\n</HEADER>\n"
        . "<BODY>\n<IMPORTDATA>\n"
        . "<REQUESTDESC>\n<REPORTNAME>Vouchers</REPORTNAME>\n" . $staticVariables . "</REQUESTDESC>\n"
        . "<REQUESTDATA>\n<TALLYMESSAGE xmlns:UDF=\"TallyUDF\">\n" . $voucherXml . "\n</TALLYMESSAGE>\n</REQUESTDATA>\n"
        . "</IMPORTDATA>\n</BODY>\n"
        . "</ENVELOPE>";
}

function aiSoReadJsonBody(): array
{
    $input = json_decode(file_get_contents("php://input"), true);
    return is_array($input) ? $input : [];
}

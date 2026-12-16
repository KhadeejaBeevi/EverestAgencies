<?php

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/ledger_tally_common.php';

header("Content-Type: application/json; charset=UTF-8");
ini_set('max_execution_time', 300);

const EQ_UPLOAD_DIR = "uploads/enquiry_quotation/";

function eqRespond($data, $status = 200)
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function eqDb()
{
    static $db = null;
    if ($db === null) {
        $db = db_pdo("salescollection", [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $db->exec("
            CREATE TABLE IF NOT EXISTS `enquiry_item_aliases` (
                `phrase`     VARCHAR(255) NOT NULL PRIMARY KEY,
                `stock_item` VARCHAR(255) NOT NULL,
                `uses`       INT NOT NULL DEFAULT 1,
                `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        ");
        $db->exec("
            CREATE TABLE IF NOT EXISTS `enquiry_quotations` (
                `id`              INT AUTO_INCREMENT PRIMARY KEY,
                `file_name`       VARCHAR(255) NULL,
                `file_path`       VARCHAR(255) NULL,
                `party`           VARCHAR(255) NULL,
                `reference`       VARCHAR(120) NULL,
                `items_json`      MEDIUMTEXT NULL,
                `charges_json`    TEXT NULL,
                `enquiry_id`      INT NULL,
                `enquiry_text`    MEDIUMTEXT NULL,
                `total`           DECIMAL(14,2) NULL,
                `created_by`      VARCHAR(150) NULL,
                `created_by_uid`  VARCHAR(64) NULL,
                `created_at`      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                `tally_status`    VARCHAR(20) NULL,
                `tally_order_no`  VARCHAR(60) NULL,
                `tally_pushed_at` DATETIME NULL,
                `tally_error`     TEXT NULL,
                KEY `idx_created` (`created_at`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        ");
        // tables made before charges existed
        $cols = eqColumns($db, "enquiry_quotations");
        if ($cols && !isset($cols["charges_json"])) {
            $db->exec("ALTER TABLE `enquiry_quotations` ADD COLUMN `charges_json` TEXT NULL AFTER `items_json`");
        }
        // link to Enquiry Capture (enquiry_report.id)
        if ($cols && !isset($cols["enquiry_id"])) {
            $db->exec("ALTER TABLE `enquiry_quotations` ADD COLUMN `enquiry_id` INT NULL AFTER `charges_json`, ADD KEY `idx_enquiry` (`enquiry_id`)");
        }
    }
    return $db;
}

function eqColumns(PDO $db, $table)
{
    try {
        $cols = [];
        foreach ($db->query("SHOW COLUMNS FROM `$table`") as $row) $cols[$row["Field"]] = true;
        return $cols;
    } catch (Throwable $e) {
        return null;
    }
}

function eqNum($v)
{
    if ($v === null || $v === "") return null;
    $n = (float)preg_replace('/[^0-9.\-]/', '', (string)$v);
    return is_finite($n) ? $n : null;
}


function eqBuildItems(PDO $db)
{
    $items = [];
    $add = function ($name) use (&$items) {
        $name = trim((string)$name);
        if ($name === "") return null;
        $key = mb_strtolower($name);
        if (!isset($items[$key])) {
            $items[$key] = ["name" => $name, "group" => "", "category" => "", "brand" => "",
                "price" => null, "gst" => null, "unit" => "", "hsn" => "", "godown" => "", "last_rate" => null];
        }
        return $key;
    };

    if (eqColumns($db, "products_table")) {
        foreach ($db->query("SELECT name, parent, category FROM products_table") as $r) {
            $k = $add($r["name"]);
            if ($k === null) continue;
            $items[$k]["group"] = (string)$r["parent"];
            $items[$k]["category"] = (string)$r["category"];
        }
    }

    $crm = eqColumns($db, "crm_stock_item");
    if ($crm) {
        $brand = isset($crm["_EveProdBrand"]) ? "`_EveProdBrand`" : "''";
        foreach ($db->query("SELECT StockItemName, Parent, Category, $brand AS brand, EveSellPrice FROM crm_stock_item") as $r) {
            $k = $add($r["StockItemName"]);
            if ($k === null) continue;
            if ($items[$k]["group"] === "") $items[$k]["group"] = (string)$r["Parent"];
            if ($items[$k]["category"] === "") $items[$k]["category"] = (string)$r["Category"];
            $items[$k]["brand"] = (string)$r["brand"];
            $p = eqNum($r["EveSellPrice"]);
            if ($p) $items[$k]["price"] = $p;
        }
    }


    $sd = eqColumns($db, "salesdata");
    if ($sd && isset($sd["StockItemName"])) {
        $pick = function ($col, $alias) use ($sd) {
            return isset($sd[$col]) ? "s.`$col` AS `$alias`" : "NULL AS `$alias`";
        };
        $sql = "SELECT s.StockItemName, " . implode(", ", [
                $pick("Rate", "rate"), $pick("EveItemGstRate", "gst"), $pick("JasBaseUnit", "unit"),
                $pick("SafHSNSACCode", "hsn"), $pick("GodownName", "godown"),
            ]) . "
            FROM salesdata s
            JOIN (SELECT StockItemName, MAX(`Sl No`) AS mx FROM salesdata
                  WHERE StockItemName IS NOT NULL AND StockItemName <> '' GROUP BY StockItemName) t
              ON s.`Sl No` = t.mx";
        foreach ($db->query($sql) as $r) {
            $k = $add($r["StockItemName"]);
            if ($k === null) continue;
            $it = &$items[$k];
            $g = eqNum($r["gst"]);
            if ($g !== null) $it["gst"] = $g;
            if (trim((string)$r["unit"]) !== "") $it["unit"] = trim((string)$r["unit"]);
            if (trim((string)$r["hsn"]) !== "") $it["hsn"] = trim((string)$r["hsn"]);
            if (trim((string)$r["godown"]) !== "") $it["godown"] = trim((string)$r["godown"]);
            $rate = eqNum($r["rate"]);
            if ($rate) $it["last_rate"] = $rate;
            unset($it);
        }
    }

    $out = array_values($items);
    usort($out, function ($a, $b) { return strnatcasecmp($a["name"], $b["name"]); });
    return $out;
}


function eqQty($qty, $unit)
{
    $q = rtrim(rtrim(number_format((float)$qty, 3, ".", ""), "0"), ".");
    return " " . $q . ($unit !== "" ? " " . $unit : "");
}

function eqAmount($n)
{
    return number_format((float)$n, 2, ".", "");
}

// One ledger line of the voucher. Positive amount = credit (charges, tax); negative = debit (discount).
function eqLedgerEntry($ledger, $amount)
{
    return "<LEDGERENTRIES.LIST>\n<LEDGERNAME>" . xmlEscape($ledger) . "</LEDGERNAME>\n"
        . "<ISDEEMEDPOSITIVE>" . ($amount < 0 ? "Yes" : "No") . "</ISDEEMEDPOSITIVE>\n"
        . "<AMOUNT>" . eqAmount($amount) . "</AMOUNT>\n</LEDGERENTRIES.LIST>\n";
}

// GST state codes -> state names as Tally spells them (place of supply)
const EQ_GST_STATES = [
    "01" => "Jammu & Kashmir", "02" => "Himachal Pradesh", "03" => "Punjab", "04" => "Chandigarh", "05" => "Uttarakhand",
    "06" => "Haryana", "07" => "Delhi", "08" => "Rajasthan", "09" => "Uttar Pradesh", "10" => "Bihar", "11" => "Sikkim",
    "12" => "Arunachal Pradesh", "13" => "Nagaland", "14" => "Manipur", "15" => "Mizoram", "16" => "Tripura", "17" => "Meghalaya",
    "18" => "Assam", "19" => "West Bengal", "20" => "Jharkhand", "21" => "Odisha", "22" => "Chhattisgarh", "23" => "Madhya Pradesh",
    "24" => "Gujarat", "26" => "Dadra & Nagar Haveli and Daman & Diu", "27" => "Maharashtra", "29" => "Karnataka", "30" => "Goa",
    "31" => "Lakshadweep", "32" => "Kerala", "33" => "Tamil Nadu", "34" => "Puducherry", "35" => "Andaman & Nicobar Islands",
    "36" => "Telangana", "37" => "Andhra Pradesh", "38" => "Ladakh", "97" => "Other Territory",
];

function eqBuildSalesOrderXml(array $o, $company)
{
    $type = trim((string)($o["voucher_type"] ?? "")) ?: "Sales Order";
    $party = trim((string)($o["party_ledger"] ?? ""));
    $date = preg_replace('/\D/', '', (string)($o["date"] ?? ""));
    $orderNo = trim((string)($o["order_no"] ?? ""));
    $reference = trim((string)($o["reference"] ?? ""));
    $narration = trim((string)($o["narration"] ?? ""));
    $salesLedger = trim((string)($o["sales_ledger"] ?? ""));
    $defaultGodown = trim((string)($o["godown"] ?? ""));
    $tax = in_array($o["tax"] ?? "", ["intra", "inter", "none"], true) ? $o["tax"] : "intra";

    // place of supply = delivery state; the page picks CGST+SGST (same state) or IGST (other state)
    $posCode = preg_replace('/\D/', '', (string)($o["place_of_supply_code"] ?? ""));
    $placeOfSupply = EQ_GST_STATES[$posCode] ?? trim((string)($o["place_of_supply"] ?? ""));

    if ($party === "") throw new InvalidArgumentException("Choose the party (customer ledger)");
    if (!preg_match('/^\d{8}$/', $date)) throw new InvalidArgumentException("Order date is required");
    if ($salesLedger === "") throw new InvalidArgumentException("Choose the sales ledger");

    $taxLedgers = [];
    if ($tax === "intra") {
        $taxLedgers = ["cgst" => trim((string)($o["cgst_ledger"] ?? "")), "sgst" => trim((string)($o["sgst_ledger"] ?? ""))];
    } elseif ($tax === "inter") {
        $taxLedgers = ["igst" => trim((string)($o["igst_ledger"] ?? ""))];
    }

    $inventory = "";
    $subtotal = 0.0;
    $taxTotals = ["cgst" => 0.0, "sgst" => 0.0, "igst" => 0.0];
    $addTax = function ($amount, $gst) use ($tax, &$taxTotals) {
        if ($tax === "intra") {
            $taxTotals["cgst"] += $amount * $gst / 200;
            $taxTotals["sgst"] += $amount * $gst / 200;
        } elseif ($tax === "inter") {
            $taxTotals["igst"] += $amount * $gst / 100;
        }
    };
    $count = 0;

    foreach (($o["lines"] ?? []) as $i => $l) {
        $item = trim((string)($l["item"] ?? ""));
        $qty = (float)($l["qty"] ?? 0);
        $rate = round((float)($l["rate"] ?? 0), 2);
        $unit = trim((string)($l["unit"] ?? ""));
        $disc = max(0, min(100, (float)($l["discount"] ?? 0)));
        $gst = max(0, (float)($l["gst"] ?? 0));
        $godown = trim((string)($l["godown"] ?? "")) ?: $defaultGodown;
        $desc = trim((string)($l["description"] ?? ""));

        if ($item === "") throw new InvalidArgumentException("Line " . ($i + 1) . ": choose a stock item");
        if ($qty <= 0) throw new InvalidArgumentException("Line " . ($i + 1) . " ($item): quantity is missing");

        $amount = round($qty * $rate * (1 - $disc / 100), 2);
        $subtotal += $amount;
        $addTax($amount, $gst);

        $q = eqQty($qty, $unit);
        $inventory .= "<ALLINVENTORYENTRIES.LIST>\n"
            . ($desc !== "" ? "<BASICUSERDESCRIPTION.LIST TYPE=\"String\"><BASICUSERDESCRIPTION>" . xmlEscape($desc) . "</BASICUSERDESCRIPTION></BASICUSERDESCRIPTION.LIST>\n" : "")
            . "<STOCKITEMNAME>" . xmlEscape($item) . "</STOCKITEMNAME>\n"
            . "<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n"
            . "<RATE>" . eqAmount($rate) . ($unit !== "" ? "/" . xmlEscape($unit) : "") . "</RATE>\n"
            . ($disc > 0 ? "<DISCOUNT>" . rtrim(rtrim(number_format($disc, 2, ".", ""), "0"), ".") . "</DISCOUNT>\n" : "")
            . "<AMOUNT>" . eqAmount($amount) . "</AMOUNT>\n"
            . "<ACTUALQTY>" . xmlEscape($q) . "</ACTUALQTY>\n"
            . "<BILLEDQTY>" . xmlEscape($q) . "</BILLEDQTY>\n"
            . "<BATCHALLOCATIONS.LIST>\n"
            . ($godown !== "" ? "<GODOWNNAME>" . xmlEscape($godown) . "</GODOWNNAME>\n" : "")
            . "<BATCHNAME>Primary Batch</BATCHNAME>\n"
            . ($orderNo !== "" ? "<ORDERNO>" . xmlEscape($orderNo) . "</ORDERNO>\n" : "")
            . "<ORDERDUEDATE P=\"$date\">$date</ORDERDUEDATE>\n"
            . "<AMOUNT>" . eqAmount($amount) . "</AMOUNT>\n"
            . "<ACTUALQTY>" . xmlEscape($q) . "</ACTUALQTY>\n"
            . "<BILLEDQTY>" . xmlEscape($q) . "</BILLEDQTY>\n"
            . "</BATCHALLOCATIONS.LIST>\n"
            . "<ACCOUNTINGALLOCATIONS.LIST>\n"
            . "<LEDGERNAME>" . xmlEscape($salesLedger) . "</LEDGERNAME>\n"
            . "<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>\n"
            . "<AMOUNT>" . eqAmount($amount) . "</AMOUNT>\n"
            . "</ACCOUNTINGALLOCATIONS.LIST>\n"
            . "</ALLINVENTORYENTRIES.LIST>\n";
        $count++;
    }

    if ($count === 0) throw new InvalidArgumentException("Add at least one item");

    // handling / transport / packing charges (+) and discount (-): taxable, after the items
    $ledgerEntries = "";
    $chargesSum = 0.0;
    $chargesOut = [];
    foreach (($o["charges"] ?? []) as $c) {
        if (!is_array($c)) continue;
        $name = trim((string)($c["name"] ?? "")) ?: "Charge";
        $ledger = trim((string)($c["ledger"] ?? ""));
        $amount = round((float)($c["amount"] ?? 0), 2);
        $gst = max(0, (float)($c["gst"] ?? 0));
        if ($amount == 0.0) continue;
        if ($ledger === "") throw new InvalidArgumentException("$name: choose the Tally ledger");
        $chargesSum += $amount;
        $addTax($amount, $gst);
        $ledgerEntries .= eqLedgerEntry($ledger, $amount);
        $chargesOut[] = ["name" => $name, "ledger" => $ledger, "amount" => $amount, "gst" => $gst];
    }
    $subtotal = round($subtotal + $chargesSum, 2);
    if ($subtotal < 0) throw new InvalidArgumentException("The discount is more than the items total");

    $taxSum = 0.0;
    foreach ($taxLedgers as $key => $ledger) {
        $amt = round($taxTotals[$key], 2);
        if ($amt == 0.0) continue;
        if ($ledger === "") throw new InvalidArgumentException("Choose the " . strtoupper($key) . " ledger");
        $taxSum += $amt;
        $ledgerEntries .= eqLedgerEntry($ledger, $amt);
    }

    $beforeRound = round($subtotal + $taxSum, 2);
    $total = $beforeRound;
    $roundLedger = trim((string)($o["round_off_ledger"] ?? ""));
    if ($roundLedger !== "") {
        $total = round($beforeRound);
        $diff = round($total - $beforeRound, 2);
        if ($diff != 0.0) $ledgerEntries .= eqLedgerEntry($roundLedger, $diff);
    }

    $partyEntry = "<LEDGERENTRIES.LIST>\n<LEDGERNAME>" . xmlEscape($party) . "</LEDGERNAME>\n"
        . "<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>\n<ISPARTYLEDGER>Yes</ISPARTYLEDGER>\n"
        . "<AMOUNT>" . eqAmount(-$total) . "</AMOUNT>\n</LEDGERENTRIES.LIST>\n";

    $voucher = "<VOUCHER VCHTYPE=\"" . xmlEscape($type) . "\" ACTION=\"Create\" OBJVIEW=\"Invoice Voucher View\">\n"
        . "<DATE>$date</DATE>\n<EFFECTIVEDATE>$date</EFFECTIVEDATE>\n"
        . "<VOUCHERTYPENAME>" . xmlEscape($type) . "</VOUCHERTYPENAME>\n"
        . ($orderNo !== "" ? "<VOUCHERNUMBER>" . xmlEscape($orderNo) . "</VOUCHERNUMBER>\n" : "")
        . ($reference !== "" ? "<REFERENCE>" . xmlEscape($reference) . "</REFERENCE>\n" : "")
        . "<PARTYLEDGERNAME>" . xmlEscape($party) . "</PARTYLEDGERNAME>\n"
        . "<PARTYNAME>" . xmlEscape($party) . "</PARTYNAME>\n"
        . "<BASICBUYERNAME>" . xmlEscape($party) . "</BASICBUYERNAME>\n"
        . ($placeOfSupply !== "" ? "<PLACEOFSUPPLY>" . xmlEscape($placeOfSupply) . "</PLACEOFSUPPLY>\n" : "")
        . ($narration !== "" ? "<NARRATION>" . xmlEscape($narration) . "</NARRATION>\n" : "")
        . "<ISINVOICE>Yes</ISINVOICE>\n<PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>\n"
        . $partyEntry . $ledgerEntries . $inventory
        . "</VOUCHER>";

    $companyXml = trim((string)$company) !== ""
        ? "<STATICVARIABLES><SVCURRENTCOMPANY>" . xmlEscape($company) . "</SVCURRENTCOMPANY></STATICVARIABLES>\n" : "";

    $xml = "<ENVELOPE>\n<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>\n<BODY>\n<IMPORTDATA>\n"
        . "<REQUESTDESC>\n<REPORTNAME>Vouchers</REPORTNAME>\n$companyXml</REQUESTDESC>\n"
        . "<REQUESTDATA>\n<TALLYMESSAGE xmlns:UDF=\"TallyUDF\">\n$voucher\n</TALLYMESSAGE>\n</REQUESTDATA>\n"
        . "</IMPORTDATA>\n</BODY>\n</ENVELOPE>";

    return [
        "xml" => $xml,
        "party" => $party,
        "order_no" => $orderNo,
        "subtotal" => $subtotal,
        "charges" => $chargesOut,
        "tax" => round($taxSum, 2),
        "total" => $total,
        "place_of_supply" => $placeOfSupply,
    ];
}


function eqFetchTallyCollection($url, $company, $type)
{
    $companyXml = trim((string)$company) !== "" ? "<SVCURRENTCOMPANY>" . xmlEscape($company) . "</SVCURRENTCOMPANY>" : "";
    $id = "EverestEnq" . $type . "s";
    $xml = "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>"
        . "<TYPE>Collection</TYPE><ID>$id</ID></HEADER>"
        . "<BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>\$\$SysName:XML</SVEXPORTFORMAT>$companyXml</STATICVARIABLES>"
        . "<TDL><TDLMESSAGE><COLLECTION NAME=\"$id\" ISMODIFY=\"No\">"
        . "<TYPE>$type</TYPE><NATIVEMETHOD>Name</NATIVEMETHOD><NATIVEMETHOD>Parent</NATIVEMETHOD>"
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
    if ($response === false) throw new RuntimeException("Could not reach Tally at $url: $err");

    if (strncmp($response, "\xFF\xFE", 2) === 0 || strncmp($response, "\xFE\xFF", 2) === 0) {
        $response = mb_convert_encoding($response, "UTF-8", "UTF-16");
    }
    $tag = strtoupper($type);
    preg_match_all('/<' . $tag . '\s+NAME="([^"]*)"[^>]*>(.*?)<\/' . $tag . '>/is', $response, $m, PREG_SET_ORDER);
    $out = [];
    foreach ($m as $row) {
        $name = html_entity_decode($row[1], ENT_QUOTES | ENT_XML1, "UTF-8");
        $parent = preg_match('/<PARENT[^>]*>(.*?)<\/PARENT>/is', $row[2], $pm)
            ? html_entity_decode(trim($pm[1]), ENT_QUOTES | ENT_XML1, "UTF-8") : "";
        if ($name !== "") $out[$name] = ["name" => $name, "group" => $parent];
    }
    ksort($out, SORT_NATURAL | SORT_FLAG_CASE);
    return array_values($out);
}


/*
 * The number Tally gave a voucher it has just created. Tally's import reply only has
 * its MasterID (LASTVCHID), so ask Tally for the voucher with that MasterID on that date.
 */
function eqFetchVoucherNumber($url, $company, $masterId, $date)
{
    $masterId = (int)$masterId;
    if ($masterId <= 0 || !preg_match('/^\d{8}$/', (string)$date)) return "";
    $companyXml = trim((string)$company) !== "" ? "<SVCURRENTCOMPANY>" . xmlEscape($company) . "</SVCURRENTCOMPANY>" : "";
    $xml = "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>"
        . "<TYPE>Collection</TYPE><ID>EverestEnqNewVch</ID></HEADER>"
        . "<BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>\$\$SysName:XML</SVEXPORTFORMAT>"
        . "<SVFROMDATE>$date</SVFROMDATE><SVTODATE>$date</SVTODATE>$companyXml</STATICVARIABLES>"
        . "<TDL><TDLMESSAGE><COLLECTION NAME=\"EverestEnqNewVch\" ISMODIFY=\"No\">"
        . "<TYPE>Voucher</TYPE><NATIVEMETHOD>VoucherNumber</NATIVEMETHOD><NATIVEMETHOD>MasterID</NATIVEMETHOD>"
        . "<FILTER>EverestEnqByMasterId</FILTER></COLLECTION>"
        . "<SYSTEM TYPE=\"Formulae\" NAME=\"EverestEnqByMasterId\">\$MasterID = $masterId</SYSTEM>"
        . "</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>";

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $xml,
        CURLOPT_HTTPHEADER => ["Content-Type: text/xml; charset=utf-8", "Expect:"],
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => 30,
    ]);
    $response = curl_exec($ch);
    curl_close($ch);
    if ($response === false) return "";
    if (strncmp($response, "\xFF\xFE", 2) === 0 || strncmp($response, "\xFE\xFF", 2) === 0) {
        $response = mb_convert_encoding($response, "UTF-8", "UTF-16");
    }
    return preg_match('/<VOUCHERNUMBER[^>]*>\s*([^<]+?)\s*<\/VOUCHERNUMBER>/i', $response, $m)
        ? html_entity_decode($m[1], ENT_QUOTES | ENT_XML1, "UTF-8") : "";
}

/*
 * Writes the new quotation number onto the enquiry in Enquiry Capture
 * (enquiry_report.sales_order_no, a comma separated list). That also stops
 * its quotation timer and tells the person who added the enquiry.
 */
function eqLinkEnquiry(PDO $db, $enquiryId, $quotationNo)
{
    $enquiryId = (int)$enquiryId;
    $quotationNo = trim((string)$quotationNo);
    if ($enquiryId <= 0 || $quotationNo === "") return false;
    try {
        $stmt = $db->prepare("SELECT sales_order_no FROM enquiry_report WHERE id = ?");
        $stmt->execute([$enquiryId]);
        $row = $stmt->fetch();
        if (!$row) return false;
        $list = array_values(array_filter(array_map("trim", explode(",", (string)$row["sales_order_no"])), "strlen"));
        foreach ($list as $q) {
            if (strcasecmp($q, $quotationNo) === 0) return true;
        }
        $list[] = $quotationNo;
        $db->prepare("UPDATE enquiry_report SET sales_order_no = ? WHERE id = ?")->execute([implode(", ", $list), $enquiryId]);
        return true;
    } catch (Throwable $e) {
        error_log("enquiry_quotation.php link enquiry: " . $e->getMessage());
        return false;
    }
}


if (basename($_SERVER["SCRIPT_FILENAME"] ?? "") !== basename(__FILE__)) return;

try {
    $db = eqDb();
    $method = $_SERVER["REQUEST_METHOD"];
    $body = ($method === "POST" && empty($_POST)) ? (json_decode(file_get_contents("php://input"), true) ?: []) : [];
    $action = $_GET["action"] ?? $_POST["action"] ?? $body["action"] ?? "";

    /* ---------------- ITEMS ---------------- */
    if ($method === "GET" && $action === "items") {
        $cache = sys_get_temp_dir() . "/everest_enquiry_items_" . md5(__DIR__) . ".json";
        if (empty($_GET["refresh"]) && is_file($cache) && filemtime($cache) > time() - 600) {
            echo '{"success":true,"cached":true,"data":' . file_get_contents($cache) . '}';
            exit;
        }
        $items = eqBuildItems($db);
        $json = json_encode($items, JSON_UNESCAPED_UNICODE);
        @file_put_contents($cache, $json);
        echo '{"success":true,"cached":false,"data":' . $json . '}';
        exit;
    }


    if ($method === "GET" && $action === "tally_masters") {
        try {
            $ledgers = eqFetchTallyCollection($tallyUrl, $tallyCompany, "Ledger");
            $godowns = eqFetchTallyCollection($tallyUrl, $tallyCompany, "Godown");
        } catch (RuntimeException $e) {
            eqRespond(["success" => false, "message" => $e->getMessage()], 502);
        }
        eqRespond(["success" => true, "ledgers" => $ledgers, "godowns" => $godowns]);
    }


    if ($method === "GET" && $action === "aliases") {
        $rows = $db->query("SELECT phrase, stock_item AS item FROM enquiry_item_aliases ORDER BY uses DESC LIMIT 20000")->fetchAll();
        eqRespond(["success" => true, "data" => $rows]);
    }

    if ($method === "POST" && $action === "learn") {
        $stmt = $db->prepare("
            INSERT INTO enquiry_item_aliases (phrase, stock_item) VALUES (?, ?)
            ON DUPLICATE KEY UPDATE stock_item = VALUES(stock_item), uses = uses + 1
        ");
        $n = 0;
        foreach (($body["pairs"] ?? []) as $p) {
            $phrase = mb_substr(trim(mb_strtolower((string)($p["phrase"] ?? ""))), 0, 255);
            $item = mb_substr(trim((string)($p["item"] ?? "")), 0, 255);
            if (mb_strlen($phrase) < 2 || $item === "") continue;
            $stmt->execute([$phrase, $item]);
            $n++;
        }
        eqRespond(["success" => true, "learned" => $n]);
    }


    if ($method === "GET" && $action === "parties") {
        $q = trim((string)($_GET["q"] ?? ""));
        if (mb_strlen($q) < 2) eqRespond(["success" => true, "data" => []]);
        $sd = eqColumns($db, "salesdata") ?: [];
        $gstinCol = isset($sd["EvePartyGSTIN"]) ? "MAX(EvePartyGSTIN)" : "''";
        $addrCol = isset($sd["EveInvMailingAdd"]) ? "MAX(EveInvMailingAdd)" : "''";
        $where = "PartyLedgerName LIKE :q";
        $params = [":q" => "%$q%"];
        if (isset($sd["EvePartyGSTIN"]) && preg_match('/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i', $q)) {
            $where = "EvePartyGSTIN = :g";
            $params = [":g" => strtoupper($q)];
        }
        $stmt = $db->prepare("
            SELECT PartyLedgerName AS name, $gstinCol AS gstin, $addrCol AS address
            FROM salesdata WHERE PartyLedgerName IS NOT NULL AND PartyLedgerName <> '' AND $where
            GROUP BY PartyLedgerName ORDER BY MAX(`Date`) DESC LIMIT 20
        ");
        $stmt->execute($params);
        eqRespond(["success" => true, "data" => $stmt->fetchAll()]);
    }


    if ($method === "GET" && $action === "last_rates") {
        $party = trim((string)($_GET["party"] ?? ""));
        $stmt = $db->prepare("
            SELECT StockItemName, Rate, `Date`, VoucherTypeName FROM salesdata
            WHERE PartyLedgerName = ? AND StockItemName IS NOT NULL AND StockItemName <> '' AND Rate > 0
            ORDER BY `Date` DESC, `Sl No` DESC LIMIT 5000
        ");
        $stmt->execute([$party]);
        $rates = [];
        foreach ($stmt->fetchAll() as $r) {
            $k = $r["StockItemName"];
            if (isset($rates[$k])) continue;
            $rates[$k] = ["rate" => eqNum($r["Rate"]), "date" => $r["Date"], "voucher_type" => $r["VoucherTypeName"]];
        }
        eqRespond(["success" => true, "data" => (object)$rates]);
    }


    if ($method === "GET" && $action === "list") {
        $rows = $db->query("
            SELECT id, file_name, file_path IS NOT NULL AS has_file, party, reference, items_json, charges_json, enquiry_id, total,
                   created_by, created_at, tally_status, tally_order_no, tally_pushed_at, tally_error
            FROM enquiry_quotations ORDER BY id DESC LIMIT 100
        ")->fetchAll();
        foreach ($rows as &$r) {
            $r["items"] = $r["items_json"] ? json_decode($r["items_json"], true) : [];
            $r["charges"] = $r["charges_json"] ? json_decode($r["charges_json"], true) : [];
            unset($r["items_json"], $r["charges_json"]);
        }
        eqRespond(["success" => true, "data" => $rows]);
    }

    if ($method === "GET" && $action === "file") {
        $stmt = $db->prepare("SELECT file_name, file_path FROM enquiry_quotations WHERE id = ?");
        $stmt->execute([(int)($_GET["id"] ?? 0)]);
        $row = $stmt->fetch();
        if (!$row || !$row["file_path"] || strpos($row["file_path"], EQ_UPLOAD_DIR) !== 0 || !is_file(__DIR__ . "/" . $row["file_path"])) {
            eqRespond(["success" => false, "message" => "File not found"], 404);
        }
        $abs = __DIR__ . "/" . $row["file_path"];
        $name = str_replace(['"', "\r", "\n"], "", $row["file_name"] ?: basename($abs));
        header("Content-Type: " . ((new finfo(FILEINFO_MIME_TYPE))->file($abs) ?: "application/octet-stream"));
        header("Content-Length: " . filesize($abs));
        header("Content-Disposition: attachment; filename=\"$name\"; filename*=UTF-8''" . rawurlencode($name));
        readfile($abs);
        exit;
    }


    if ($method === "POST" && $action === "save") {
        $relPath = null;
        $fileName = mb_substr(basename((string)($_POST["file_name"] ?? "")), 0, 255);
        if (!empty($_FILES["file"]) && $_FILES["file"]["error"] === UPLOAD_ERR_OK) {
            $f = $_FILES["file"];
            if ($f["size"] > 20 * 1024 * 1024) eqRespond(["success" => false, "message" => "File is larger than 20 MB"], 400);
            $allowed = ["application/pdf" => "pdf", "image/jpeg" => "jpg", "image/png" => "png", "image/webp" => "webp"];
            $mime = (new finfo(FILEINFO_MIME_TYPE))->file($f["tmp_name"]);
            if (!isset($allowed[$mime])) eqRespond(["success" => false, "message" => "Only PDF or image files"], 400);
            $dir = EQ_UPLOAD_DIR . date("Y/m") . "/";
            if (!is_dir(__DIR__ . "/" . $dir)) mkdir(__DIR__ . "/" . $dir, 0755, true);
            $stored = "enq_" . time() . "_" . bin2hex(random_bytes(5)) . "." . $allowed[$mime];
            if (!move_uploaded_file($f["tmp_name"], __DIR__ . "/" . $dir . $stored)) {
                eqRespond(["success" => false, "message" => "Could not store the file"], 500);
            }
            $relPath = $dir . $stored;
            if ($fileName === "") $fileName = mb_substr(basename($f["name"]), 0, 255);
        }
        $items = $_POST["items"] ?? "[]";
        if (json_decode($items, true) === null) $items = "[]";
        $charges = $_POST["charges"] ?? "[]";
        if (!is_array(json_decode($charges, true))) $charges = "[]";
        $enquiryId = (int)($_POST["enquiry_id"] ?? 0) ?: null;
        $id = (int)($_POST["id"] ?? 0);
        if ($id) {
            $stmt = $db->prepare("UPDATE enquiry_quotations SET party = ?, reference = ?, items_json = ?, charges_json = ?, enquiry_id = COALESCE(?, enquiry_id), total = ? WHERE id = ?");
            $stmt->execute([$_POST["party"] ?? "", $_POST["reference"] ?? "", $items, $charges, $enquiryId, eqNum($_POST["total"] ?? null), $id]);
        } else {
            $stmt = $db->prepare("
                INSERT INTO enquiry_quotations (file_name, file_path, party, reference, items_json, charges_json, enquiry_id, enquiry_text, total, created_by, created_by_uid)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ");
            $stmt->execute([
                $fileName ?: null, $relPath, $_POST["party"] ?? "", $_POST["reference"] ?? "", $items, $charges, $enquiryId,
                (string)($_POST["text"] ?? ""), eqNum($_POST["total"] ?? null),
                mb_substr((string)($_POST["created_by"] ?? ""), 0, 150), mb_substr((string)($_POST["created_by_uid"] ?? ""), 0, 64),
            ]);
            $id = (int)$db->lastInsertId();
        }
        eqRespond(["success" => true, "id" => $id]);
    }


    if ($method === "POST" && $action === "tally") {
        $mode = ($body["mode"] ?? "push") === "xml" ? "xml" : "push";
        $id = (int)($body["id"] ?? 0);
        try {
            $built = eqBuildSalesOrderXml(is_array($body["order"] ?? null) ? $body["order"] : [], $tallyCompany);
        } catch (InvalidArgumentException $e) {
            eqRespond(["success" => false, "message" => $e->getMessage()], 400);
        }
        if ($mode === "xml") {
            eqRespond(["success" => true, "xml" => $built["xml"], "total" => $built["total"]]);
        }

        if ($id && empty($body["force"])) {
            $chk = $db->prepare("SELECT tally_pushed_at FROM enquiry_quotations WHERE id = ? AND tally_status = 'pushed'");
            $chk->execute([$id]);
            if ($row = $chk->fetch()) {
                eqRespond(["success" => false, "duplicate" => true,
                    "message" => "This enquiry was already sent to Tally on {$row['tally_pushed_at']}."], 409);
            }
        }

        $result = sendToTally($tallyUrl, $built["xml"]);
        $ok = $result["ok"] && $result["created"] > 0;
        $error = null;
        if (!$ok) {
            $error = $result["error"];
            if (!$result["line_errors"] && strpos((string)$error, "Could not reach") === false) {
                $error = "Tally did not create the Sales Order. Check that the voucher type, party, sales/tax/charge ledgers, stock items, units and godown exist with exactly these names.";
            }
        }
        $orderNo = $built["order_no"];
        if ($ok && $orderNo === "" && preg_match('/<LASTVCHID>\s*(\d+)\s*<\/LASTVCHID>/i', (string)$result["raw"], $m)) {
            // Tally numbered it (e.g. EV/SO/9074/2026-27): read the number back
            $date = preg_replace('/\D/', '', (string)($body["order"]["date"] ?? ""));
            $orderNo = eqFetchVoucherNumber($tallyUrl, $tallyCompany, $m[1], $date) ?: "VchID " . $m[1];
        }

        // opened from Enquiry Capture: put the quotation number on that enquiry
        $enquiryId = (int)($body["enquiry_id"] ?? 0);
        if (!$enquiryId && $id) {
            $q = $db->prepare("SELECT enquiry_id FROM enquiry_quotations WHERE id = ?");
            $q->execute([$id]);
            $enquiryId = (int)$q->fetchColumn();
        }
        $enquiryLinked = false;
        if ($ok && $enquiryId && strpos($orderNo, "VchID ") !== 0) {
            $enquiryLinked = eqLinkEnquiry($db, $enquiryId, $orderNo);
        }
        if ($id) {
            $upd = $db->prepare("
                UPDATE enquiry_quotations SET tally_status = ?, tally_order_no = ?, tally_error = ?, total = ?,
                       tally_pushed_at = IF(? = 'pushed', NOW(), tally_pushed_at)
                WHERE id = ?
            ");
            $status = $ok ? "pushed" : "error";
            $upd->execute([$status, $orderNo ?: null, $error, $built["total"], $status, $id]);
        }
        eqRespond([
            "success" => $ok,
            "message" => $ok ? "Sales Order created in Tally" : $error,
            "line_errors" => $result["line_errors"],
            "total" => $built["total"],
            "order_no" => $orderNo,
            "enquiry_id" => $enquiryId ?: null,
            "enquiry_linked" => $enquiryLinked,
        ], $ok ? 200 : 502);
    }

    eqRespond(["success" => false, "message" => "Unknown action"], 400);

} catch (Throwable $e) {
    error_log("enquiry_quotation.php: " . $e->getMessage());
    eqRespond(["success" => false, "message" => "Server error: " . $e->getMessage()], 500);
}

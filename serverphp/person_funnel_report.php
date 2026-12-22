<?php
/*
 * PERSON FUNNEL REPORT
 * Calls -> Enquiry -> Quotation -> Converted for every person, split by
 * module, plus the list of converted leads / quotations.
 *
 * POST JSON: { "from_date": "YYYY-MM-DD", "to_date": "YYYY-MM-DD",
 *              "names": ["Bainu", "Bainu Sibi"] }   (names optional)
 *
 * MODULES
 *   sales_crm / lead_gen  (salescollection.notes, by username = first name)
 *     A note on a party in newpartyledgerdetails is New Lead GEN,
 *     any other note is Sales CRM.
 *     Calls      notes saved in the period
 *     Enquiry    parties called with "Enquiry: Yes"
 *     Quotation  parties called that have a Sales Order dated on/after
 *                the person's first call to them in the period
 *     Converted  those Sales Orders that have been invoiced
 *
 *   solar  (tally_db.solar_lead_notes, by added_by = full name)
 *     Calls      notes saved in the period
 *     Enquiry    leads called with Interested / Meeting Scheduled /
 *                Quotation Sent / Converted (or an Enquiry Capture entry)
 *     Quotation  leads marked "Quotation Sent" on/after the first call
 *     Converted  leads marked "Converted" on/after the first call
 *
 *   quotation_followup  (salescollection.quotation_followups,
 *                        by telecaller = full name)
 *     Calls      follow-ups saved in the period
 *     Enquiry    not applicable (these start from a quotation): null
 *     Quotation  quotations followed in the period
 *     Converted  those quotations invoiced on/after the first follow-up
 *
 * Billed value = invoice amount WITH GST (Amount + EveItemTaxAmt, or
 * Amount x EveItemGstRate % when the tax is empty), rounded to the rupee,
 * same as telecaller_report.php / Quotation Wise.
 *
 * A later stage may happen after the period ends: a lead called in March
 * and billed in April shows as converted in the March report.
 */
require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
header("Content-Type: application/json; charset=utf-8");
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization, x-api-key");
if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") exit;

mysqli_report(MYSQLI_REPORT_OFF);

function fail($msg, $code = 400) {
    http_response_code($code);
    echo json_encode(["success" => false, "message" => $msg]);
    exit;
}

/* ---------------- helpers ---------------- */

function pf_key($v) { return strtolower(trim(preg_replace('/\s+/', ' ', (string)$v))); }
function pf_ref($v) { return strtolower(trim((string)$v)); }

// One salesdata item line: Amount + GST (Tally-style, as telecaller_report.php).
function pf_line_with_gst($r) {
    $amount = (float)($r["Amount"] ?? 0);
    $gst = (float)($r["EveItemTaxAmt"] ?? 0);
    $rate = (float)($r["EveItemGstRate"] ?? 0);
    if ($gst == 0 && $rate != 0 && $amount != 0) $gst = $amount * $rate / 100;
    return $amount + $gst;
}

// Any stored date (YYYY-MM-DD..., DD-MM-YYYY..., text) -> YYYY-MM-DD or "".
function pf_day($v) {
    $v = trim((string)$v);
    if ($v === "" || strpos($v, "0000-00-00") === 0) return "";
    if (preg_match('/^(\d{4})-(\d{2})-(\d{2})/', $v, $m)) return "$m[1]-$m[2]-$m[3]";
    if (preg_match('/^(\d{2})[-\/.](\d{2})[-\/.](\d{4})/', $v, $m)) return "$m[3]-$m[2]-$m[1]";
    $t = strtotime($v);
    return $t === false ? "" : date("Y-m-d", $t);
}

function pf_columns($conn, $table) {
    $cols = [];
    $res = $conn->query("SHOW COLUMNS FROM `$table`");
    if (!$res) return null; // table missing
    while ($r = $res->fetch_assoc()) $cols[strtolower($r["Field"])] = $r["Field"];
    return $cols;
}

// Same connection as every other page: db_connect() from db_connect.php.
function pf_connect($db) {
    try {
        $c = db_connect($db);
    } catch (Throwable $e) {
        return null;
    }
    if (!$c || $c->connect_error) return null;
    // Missing optional tables/columns are skipped, not fatal.
    mysqli_report(MYSQLI_REPORT_OFF);
    $c->set_charset("utf8mb4");
    return $c;
}

function pf_new_person() {
    return [
        "calls" => 0, "leads" => [], "enquiries" => [], "quoted" => [],
        "billed" => [], "billed_value" => 0.0, "last_call" => "",
        // lead key -> [calls, first, last, last_status] for the unique calls list
        "touch" => [],
    ];
}

// One call of a lead: counted in the person's unique calls list.
function pf_touch(&$p, $lead, $d, $status = "") {
    $t = &$p["touch"][$lead];
    if ($t === null) $t = ["calls" => 0, "first" => $d, "last" => $d, "status" => $status];
    $t["calls"]++;
    if ($d < $t["first"]) $t["first"] = $d;
    if ($d >= $t["last"]) { $t["last"] = $d; if ($status !== "") $t["status"] = $status; }
    unset($t);
}

// Leads converted, each once (Solar keys "lead|n" are one lead).
function pf_converted_leads($p) {
    $leads = [];
    foreach (array_keys($p["billed"]) as $k) $leads[explode("|", (string)$k)[0]] = true;
    return $leads;
}

// Unique calls list rows of one module.
function pf_unique_rows($people, $displayNames, $label, $leadLabel) {
    $out = [];
    foreach ($people as $pk => $p) {
        $converted = pf_converted_leads($p);
        foreach ($p["touch"] as $lead => $t) {
            $out[] = [
                "module" => $label,
                "person" => $displayNames[$pk] ?? $pk,
                "party" => $leadLabel($lead, $p),
                "calls" => $t["calls"],
                "first_call" => $t["first"],
                "last_call" => $t["last"],
                "last_status" => $t["status"],
                "converted" => isset($converted[(string)$lead]),
            ];
        }
    }
    return $out;
}

function pf_finish($people, $displayNames, $hasEnquiry = true, $hasValue = true) {
    $out = [];
    foreach ($people as $k => $p) {
        $out[] = [
            "name" => $displayNames[$k] ?? $k,
            "calls" => $p["calls"],
            "leads_called" => count($p["leads"]),
            "enquiries" => $hasEnquiry ? count($p["enquiries"]) : null,
            "quoted" => count($p["quoted"]),
            "billed" => count($p["billed"]),
            "converted_leads" => count(pf_converted_leads($p)),
            "billed_value" => $hasValue ? round($p["billed_value"], 2) : null,
            "last_call" => $p["last_call"],
        ];
    }
    usort($out, fn($a, $b) => $b["calls"] <=> $a["calls"] ?: strcmp($a["name"], $b["name"]));
    return $out;
}

/* ---------------- input ---------------- */

$input = json_decode(file_get_contents("php://input"), true) ?: [];
$from = pf_day($input["from_date"] ?? date("Y-m-01"));
$to = pf_day($input["to_date"] ?? date("Y-m-d"));
if ($from === "" || $to === "") fail("Invalid dates");
if ($from > $to) fail("From date is after To date");

$onlyNames = null;
if (!empty($input["names"]) && is_array($input["names"])) {
    $onlyNames = [];
    foreach ($input["names"] as $n) if (pf_key($n) !== "") $onlyNames[pf_key($n)] = true;
}
$wanted = fn($name) => $onlyNames === null || isset($onlyNames[pf_key($name)]);

$sales = pf_connect("salescollection");
if (!$sales) fail("Database connection failed", 500);
$tally = pf_connect("tally_db");

$modules = [];
$conversions = [];
$uniqueCalls = [];
$warnings = [];

/* =========================================================
   SALES ORDERS + INVOICES (salesdata)
   Same quotation / invoice matching as telecaller_report.php.
========================================================= */

$quotes = [];       // id -> quotation
$ref = [];          // reference -> quotation id
$quotesByParty = []; // party key -> [quotation ids]

$res = $sales->query("SELECT VoucherNumber, OrderNo, Date, PartyLedgerName, EveInvMailingName, enquiry_no
    FROM salesdata
    WHERE LOWER(TRIM(COALESCE(VoucherTypeName,''))) = 'sales order'
      AND (TRIM(COALESCE(VoucherNumber,'')) <> '' OR TRIM(COALESCE(OrderNo,'')) <> '')
    ORDER BY Date DESC, `Sl No` DESC");
if (!$res) {
    // Older tables without enquiry_no.
    $res = $sales->query("SELECT VoucherNumber, OrderNo, Date, PartyLedgerName, EveInvMailingName, '' AS enquiry_no
        FROM salesdata
        WHERE LOWER(TRIM(COALESCE(VoucherTypeName,''))) = 'sales order'
          AND (TRIM(COALESCE(VoucherNumber,'')) <> '' OR TRIM(COALESCE(OrderNo,'')) <> '')
        ORDER BY Date DESC, `Sl No` DESC");
}
if (!$res) fail("salesdata: " . $sales->error, 500);

while ($r = $res->fetch_assoc()) {
    $voucher = trim((string)$r["VoucherNumber"]);
    $order = trim((string)$r["OrderNo"]);
    $id = $voucher !== "" ? $voucher : $order;
    if ($id === "") continue;
    if (!isset($quotes[$id])) {
        $party = trim((string)$r["PartyLedgerName"]) ?: trim((string)$r["EveInvMailingName"]);
        $quotes[$id] = [
            "quotation_no" => $id,
            "date" => pf_day($r["Date"]),
            "party" => $party,
            "billed_value" => 0.0,
            "invoices" => [],
            "invoice_date" => "",
        ];
        foreach ([trim((string)$r["PartyLedgerName"]), trim((string)$r["EveInvMailingName"])] as $p) {
            if ($p !== "") $quotesByParty[pf_key($p)][$id] = true;
        }
    }
    if ($quotes[$id]["date"] === "") $quotes[$id]["date"] = pf_day($r["Date"]);
    if ($voucher !== "") $ref[pf_ref($voucher)] = $id;
    if ($order !== "" && !isset($ref[pf_ref($order)])) $ref[pf_ref($order)] = $id;
}

$res = $sales->query("SELECT VoucherNumber, Date, Amount, EveItemGstRate, EveItemTaxAmt, EveInvVchOrderNos FROM salesdata
    WHERE LOWER(TRIM(COALESCE(VoucherTypeName,''))) <> 'sales order'
      AND TRIM(COALESCE(EveInvVchOrderNos,'')) <> ''");
if (!$res) fail("salesdata invoices: " . $sales->error, 500);

while ($r = $res->fetch_assoc()) {
    $reference = trim((string)$r["EveInvVchOrderNos"]);
    $refs = preg_split('/\s*[,;\r\n]+\s*/', $reference);
    $refs[] = $reference;
    $refs = array_values(array_unique(array_filter(array_map("trim", $refs))));
    $done = [];
    foreach ($refs as $x) {
        $k = pf_ref($x);
        if ($k === "" || !isset($ref[$k])) continue;
        $id = $ref[$k];
        if (isset($done[$id])) continue; // one invoice row counts once per quotation
        $done[$id] = true;
        $quotes[$id]["billed_value"] += pf_line_with_gst($r);
        $inv = trim((string)$r["VoucherNumber"]);
        if ($inv !== "" && !in_array($inv, $quotes[$id]["invoices"], true)) $quotes[$id]["invoices"][] = $inv;
        $d = pf_day($r["Date"]);
        if ($d !== "" && ($quotes[$id]["invoice_date"] === "" || $d < $quotes[$id]["invoice_date"])) {
            $quotes[$id]["invoice_date"] = $d;
        }
    }
}

// With-GST totals rounded to the rupee per quotation (as Quotation Wise)
foreach ($quotes as &$q) $q["billed_value"] = round($q["billed_value"], 0);
unset($q);

$isBilled = fn($q) => !empty($q["invoices"]) || $q["billed_value"] > 0;

// Invoice number -> quotation id (for Solar "Converted" notes with an invoice no).
$quoteOfInvoice = [];
foreach ($quotes as $id => $q) {
    foreach ($q["invoices"] as $inv) $quoteOfInvoice[pf_ref($inv)] = $id;
}

// Every invoice by its own number, also the ones billed without a Sales Order
// (no quotation): value + date for a "Converted" note that names the invoice.
// Read only when a Solar note has an invoice number (see pf_invoice_value).
$invoiceInfo = null;
function pf_invoice_value($sales, &$invoiceInfo, $invoiceText) {
    if ($invoiceInfo === null) {
        $invoiceInfo = [];
        $res = $sales->query("SELECT VoucherNumber, Date, Amount, EveItemGstRate, EveItemTaxAmt FROM salesdata
            WHERE LOWER(TRIM(COALESCE(VoucherTypeName,''))) <> 'sales order'
              AND TRIM(COALESCE(VoucherNumber,'')) <> ''");
        if ($res) while ($r = $res->fetch_assoc()) {
            $k = pf_ref($r["VoucherNumber"]);
            if (!isset($invoiceInfo[$k])) $invoiceInfo[$k] = ["amount" => 0.0, "date" => ""];
            $invoiceInfo[$k]["amount"] += pf_line_with_gst($r);
            $d = pf_day($r["Date"]);
            if ($d !== "" && ($invoiceInfo[$k]["date"] === "" || $d < $invoiceInfo[$k]["date"])) {
                $invoiceInfo[$k]["date"] = $d;
            }
        }
    }
    // A note may name several invoices: "EV/26-27/BB1, EV/26-27/BB2"
    $value = 0.0;
    $date = "";
    $found = false;
    foreach (preg_split('/\s*[,;\r\n]+\s*/', (string)$invoiceText) as $inv) {
        $k = pf_ref($inv);
        if ($k === "" || !isset($invoiceInfo[$k])) continue;
        $found = true;
        $value += round($invoiceInfo[$k]["amount"], 0); // bill total with GST, to the rupee
        $d = $invoiceInfo[$k]["date"];
        if ($d !== "" && ($date === "" || $d < $date)) $date = $d;
    }
    return $found ? ["amount" => $value, "date" => $date] : null;
}

/* =========================================================
   SALES CRM + NEW LEAD GEN (notes)
========================================================= */

$leadGenParties = [];
$res = $sales->query("SELECT party_ledger_name FROM newpartyledgerdetails");
if ($res) {
    while ($r = $res->fetch_assoc()) {
        $k = pf_key($r["party_ledger_name"]);
        if ($k !== "") $leadGenParties[$k] = true;
    }
} else {
    $warnings[] = "newpartyledgerdetails not readable: every note is counted as Sales CRM";
}

$noteCols = pf_columns($sales, "notes");
if ($noteCols === null) {
    $warnings[] = "notes table not found";
} else {
    $enqCol = isset($noteCols["enquired"]) ? ", enquired" : ", '' AS enquired";
    $res = $sales->query("SELECT id, username, partyLedger, date $enqCol FROM notes ORDER BY date, id");
    if (!$res) fail("notes: " . $sales->error, 500);

    // module -> person -> data, plus each person's first call per party
    $crm = ["sales_crm" => [], "lead_gen" => []];
    $first = ["sales_crm" => [], "lead_gen" => []];
    $names = [];

    while ($r = $res->fetch_assoc()) {
        $d = pf_day($r["date"]);
        if ($d === "" || $d < $from || $d > $to) continue;
        $name = trim((string)$r["username"]);
        $pk = pf_key($name);
        $party = trim((string)$r["partyLedger"]);
        $party_k = pf_key($party);
        if ($pk === "" || $party_k === "" || !$wanted($name)) continue;

        $mod = isset($leadGenParties[$party_k]) ? "lead_gen" : "sales_crm";
        $names[$pk] = $names[$pk] ?? $name;
        $p = &$crm[$mod][$pk];
        if ($p === null) $p = pf_new_person();
        $p["calls"]++;
        $p["leads"][$party_k] = $party;
        pf_touch($p, $party_k, $d, strtolower(trim((string)$r["enquired"])) === "yes" ? "Enquiry" : "");
        if (strtolower(trim((string)$r["enquired"])) === "yes") $p["enquiries"][$party_k] = true;
        if ($d > $p["last_call"]) $p["last_call"] = $d;
        unset($p);
        if (!isset($first[$mod][$pk][$party_k]) || $d < $first[$mod][$pk][$party_k]) {
            $first[$mod][$pk][$party_k] = $d;
        }
    }

    foreach (["sales_crm" => "Sales CRM", "lead_gen" => "New Lead GEN"] as $mod => $label) {
        foreach ($crm[$mod] as $pk => &$p) {
            foreach ($p["leads"] as $party_k => $party) {
                $firstCall = $first[$mod][$pk][$party_k];
                foreach (array_keys($quotesByParty[$party_k] ?? []) as $qid) {
                    $q = $quotes[$qid];
                    if ($q["date"] === "" || $q["date"] < $firstCall) continue;
                    $p["quoted"][$party_k] = true;
                    if ($isBilled($q)) {
                        $p["billed"][$party_k] = true;
                        $p["billed_value"] += $q["billed_value"];
                        $conversions[] = [
                            "module" => $label,
                            "person" => $names[$pk],
                            "party" => $party,
                            "first_call" => $firstCall,
                            "quotation_no" => $q["quotation_no"],
                            "quotation_date" => $q["date"],
                            "invoice_no" => implode(", ", $q["invoices"]),
                            "invoice_date" => $q["invoice_date"],
                            "billed_value" => round($q["billed_value"], 2),
                        ];
                    }
                }
            }
        }
        unset($p);
        $uniqueCalls = array_merge($uniqueCalls, pf_unique_rows($crm[$mod], $names, $label,
            fn($lead, $p) => $p["leads"][$lead] ?? $lead));
        $modules[$mod] = ["label" => $label, "match" => "first_name",
            "people" => pf_finish($crm[$mod], $names, isset($noteCols["enquired"]))];
    }
}

/* =========================================================
   QUOTATION WISE FOLLOW-UP (quotation_followups)
========================================================= */

$res = $sales->query("SELECT quotation_no, call_date, followup_date, telecaller, created_at FROM quotation_followups");
if (!$res) {
    $warnings[] = "quotation_followups not readable: " . $sales->error;
} else {
    $qf = [];
    $qfFirst = [];
    $names = [];
    while ($r = $res->fetch_assoc()) {
        $d = pf_day($r["call_date"]) ?: pf_day($r["created_at"]);
        if ($d === "" || $d < $from || $d > $to) continue;
        $name = trim((string)$r["telecaller"]);
        $pk = pf_key($name);
        $raw = trim((string)$r["quotation_no"]);
        if ($pk === "" || $raw === "" || !$wanted($name)) continue;
        $qid = $ref[pf_ref($raw)] ?? $raw;
        $names[$pk] = $names[$pk] ?? $name;
        if (!isset($qf[$pk])) $qf[$pk] = pf_new_person();
        $qf[$pk]["calls"]++;
        $qf[$pk]["leads"][$qid] = true;
        pf_touch($qf[$pk], $qid, $d);
        $qf[$pk]["quoted"][$qid] = true;
        if ($d > $qf[$pk]["last_call"]) $qf[$pk]["last_call"] = $d;
        if (!isset($qfFirst[$pk][$qid]) || $d < $qfFirst[$pk][$qid]) $qfFirst[$pk][$qid] = $d;
    }
    foreach ($qf as $pk => &$p) {
        foreach (array_keys($p["quoted"]) as $qid) {
            $q = $quotes[$qid] ?? null;
            if (!$q || !$isBilled($q)) continue;
            // Billed before this person's first follow-up: not their conversion.
            if ($q["invoice_date"] !== "" && $q["invoice_date"] < $qfFirst[$pk][$qid]) continue;
            $p["billed"][$qid] = true;
            $p["billed_value"] += $q["billed_value"];
            $conversions[] = [
                "module" => "Quotation Wise Followup",
                "person" => $names[$pk],
                "party" => $q["party"],
                "first_call" => $qfFirst[$pk][$qid],
                "quotation_no" => $q["quotation_no"],
                "quotation_date" => $q["date"],
                "invoice_no" => implode(", ", $q["invoices"]),
                "invoice_date" => $q["invoice_date"],
                "billed_value" => round($q["billed_value"], 2),
            ];
        }
    }
    unset($p);
    $uniqueCalls = array_merge($uniqueCalls, pf_unique_rows($qf, $names, "Quotation Wise Followup",
        fn($qid, $p) => isset($quotes[$qid]) && $quotes[$qid]["party"] !== "" ? $quotes[$qid]["party"] . " ($qid)" : $qid));
    $modules["quotation_followup"] = ["label" => "Quotation Wise Followup", "match" => "full_name",
        "people" => pf_finish($qf, $names, false)];
}

/* =========================================================
   SOLAR NEW LEADS (tally_db.solar_lead_notes)
========================================================= */

$solarCols = $tally ? pf_columns($tally, "solar_lead_notes") : null;
if ($solarCols === null) {
    $warnings[] = "solar_lead_notes not readable";
} else {
    $extra = (isset($solarCols["quotation_no"]) ? ", n.quotation_no" : ", '' AS quotation_no")
           . (isset($solarCols["invoice_no"]) ? ", n.invoice_no" : ", '' AS invoice_no");
    $res = $tally->query("SELECT n.lead_id, n.added_by, n.note_date, n.call_status $extra,
            l.company_name, l.decision_maker
        FROM solar_lead_notes n
        LEFT JOIN solar_new_leads l ON l.id = n.lead_id
        ORDER BY n.note_date");
    if (!$res) {
        $warnings[] = "solar_lead_notes: " . $tally->error;
    } else {
        // Leads that reached Enquiry Capture from a Solar call.
        $solarEnquiry = [];
        $ecols = pf_columns($sales, "enquiry_report");
        if ($ecols && isset($ecols["source_page"]) && isset($ecols["source_ref"])) {
            $er = $sales->query("SELECT source_ref FROM enquiry_report WHERE source_page = 'Solar New Leads'");
            if ($er) while ($x = $er->fetch_assoc()) {
                if (preg_match('/solar_lead:(\d+)/', (string)$x["source_ref"], $m)) $solarEnquiry[$m[1]] = true;
            }
        }

        $ENQ = ["interested", "meeting scheduled", "quotation sent", "converted"];
        $all = [];      // every solar note, to find later stages
        $sp = [];
        $spFirst = [];
        $names = [];
        $leadName = [];
        while ($r = $res->fetch_assoc()) {
            $d = pf_day($r["note_date"]);
            $lead = (string)$r["lead_id"];
            if ($d === "" || $lead === "") continue;
            $leadName[$lead] = trim((string)$r["company_name"]) ?: trim((string)$r["decision_maker"]) ?: "Lead #$lead";
            $status = strtolower(trim((string)$r["call_status"]));
            $all[$lead][] = ["d" => $d, "status" => $status,
                "quotation_no" => trim((string)$r["quotation_no"]), "invoice_no" => trim((string)$r["invoice_no"])];

            if ($d < $from || $d > $to) continue;
            $name = trim((string)$r["added_by"]);
            $pk = pf_key($name);
            if ($pk === "" || !$wanted($name)) continue;
            $names[$pk] = $names[$pk] ?? $name;
            if (!isset($sp[$pk])) $sp[$pk] = pf_new_person();
            $sp[$pk]["calls"]++;
            $sp[$pk]["leads"][$lead] = true;
            pf_touch($sp[$pk], $lead, $d, trim((string)$r["call_status"]));
            if (in_array($status, $ENQ, true) || isset($solarEnquiry[$lead])) $sp[$pk]["enquiries"][$lead] = true;
            if ($d > $sp[$pk]["last_call"]) $sp[$pk]["last_call"] = $d;
            if (!isset($spFirst[$pk][$lead]) || $d < $spFirst[$pk][$lead]) $spFirst[$pk][$lead] = $d;
        }

        foreach ($sp as $pk => &$p) {
            foreach (array_keys($p["leads"]) as $lead) {
                $firstCall = $spFirst[$pk][$lead];
                // Notes from the first call on, oldest first
                $notes = array_values(array_filter($all[$lead], fn($n) => $n["d"] >= $firstCall));
                usort($notes, fn($a, $b) => strcmp($a["d"], $b["d"]));
                $quoteNotes = array_values(array_filter($notes, fn($n) => $n["status"] === "quotation sent"));
                $convertNotes = array_values(array_filter($notes, fn($n) => $n["status"] === "converted"));

                if ($quoteNotes || $convertNotes) {
                    $p["quoted"][$lead] = true;
                    $p["enquiries"][$lead] = true;
                }
                if (!$convertNotes) continue;

                // One order per invoice: a lead can be converted again later with a new
                // invoice ("Converted" note with another invoice number). Converted notes
                // without an invoice number count as one order, only when no note has one.
                $orders = [];
                foreach ($convertNotes as $n) {
                    if ($n["invoice_no"] === "") continue;
                    $key = pf_ref($n["invoice_no"]);
                    if (!isset($orders[$key])) $orders[$key] = $n;
                }
                if (!$orders) $orders = [$convertNotes[0]];

                foreach (array_values($orders) as $i => $convert) {
                    $p["billed"][$lead . "|" . $i] = true;

                    // Quotation of this order: the latest "Quotation Sent" on or before it
                    $quote = null;
                    foreach ($quoteNotes as $n) if ($n["d"] <= $convert["d"]) $quote = $n;
                    if (!$quote && $quoteNotes) $quote = $quoteNotes[0];
                    $qno = $quote["quotation_no"] ?? ""; $qdate = $quote["d"] ?? "";
                    if ($qno === "") {
                        foreach ($all[$lead] as $n) if ($n["quotation_no"] !== "") { $qno = $n["quotation_no"]; $qdate = $n["d"]; }
                    }

                    // Billed value: the invoice typed on the note (its own amount),
                    // else the quotation's invoices when they match Tally.
                    $value = 0.0;
                    $invoice = $convert["invoice_no"];
                    $invDate = $convert["d"];
                    $direct = $invoice !== "" ? pf_invoice_value($sales, $invoiceInfo, $invoice) : null;
                    $q = null;
                    if ($invoice !== "" && isset($quoteOfInvoice[pf_ref($invoice)])) $q = $quotes[$quoteOfInvoice[pf_ref($invoice)]];
                    elseif ($qno !== "" && isset($ref[pf_ref($qno)])) $q = $quotes[$ref[pf_ref($qno)]];
                    if ($q && $qno === "") { $qno = $q["quotation_no"]; $qdate = $q["date"]; }

                    if ($direct) {
                        $value = $direct["amount"];
                        if ($direct["date"] !== "") $invDate = $direct["date"];
                    } elseif ($q && $isBilled($q)) {
                        $value = $q["billed_value"];
                        if ($invoice === "") $invoice = implode(", ", $q["invoices"]);
                        if ($q["invoice_date"] !== "") $invDate = $q["invoice_date"];
                    }
                    $p["billed_value"] += $value;
                    $conversions[] = [
                        "module" => "Solar New Leads",
                        "person" => $names[$pk],
                        "party" => $leadName[$lead],
                        "first_call" => $firstCall,
                        "quotation_no" => $qno,
                        "quotation_date" => $qdate,
                        "invoice_no" => $invoice,
                        "invoice_date" => $invDate,
                        "billed_value" => round($value, 2),
                    ];
                }
            }
        }
        unset($p);
        $uniqueCalls = array_merge($uniqueCalls, pf_unique_rows($sp, $names, "Solar New Leads",
            fn($lead, $p) => $leadName[$lead] ?? "Lead #$lead"));
        $modules["solar"] = ["label" => "Solar New Leads", "match" => "full_name",
            "people" => pf_finish($sp, $names)];
    }
}

usort($conversions, fn($a, $b) => strcmp($b["invoice_date"] ?: $b["quotation_date"], $a["invoice_date"] ?: $a["quotation_date"]));

echo json_encode([
    "success" => true,
    "from_date" => $from,
    "to_date" => $to,
    "modules" => $modules,
    "conversions" => $conversions,
    "unique_calls" => $uniqueCalls,
    "warnings" => $warnings,
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

<?php
/* =====================================================
   PO -> INVOICE LOOKUP (from Tally's salesdata table)

   salesdata has one row per invoice ITEM. The PO number the
   invoice was billed against is in EveInvVchOrderNos, or in OrderNo
   when EveInvVchOrderNos is empty (same as kseb_payment.php).
   Either can hold several numbers: "PO1, PO2" / ";" / new lines.

   Used by:
     get_po.php         -> PO Details page
     kseb_enquiry.php   -> PO column of the KSEB Enquiry page

   salesdata is in the SALESCOLLECTION database (not tally_db),
   so it is read through its own connection: db_connect("salescollection").

   Same invoices as the KSEB Invoices page (kseb_payment.php):
     - only "GST Sales B2B" / "GST Sales B2C" vouchers
   Amount = Amount, GST = EveItemTaxAmt (or Amount x EveItemGstRate %),
   as in quotation_wise.php.
===================================================== */

require_once __DIR__ . '/db_connect.php';

const PO_INVOICE_SQL = "
    SELECT VoucherNumber, Date, Amount, EveItemGstRate, EveItemTaxAmt, EveInvVchOrderNos, OrderNo
    FROM salesdata
    WHERE LOWER(TRIM(COALESCE(VoucherTypeName, ''))) IN ('gst sales b2b', 'gst sales b2c')
      AND TRIM(COALESCE(VoucherNumber, '')) <> ''
      AND (TRIM(COALESCE(EveInvVchOrderNos, '')) <> '' OR TRIM(COALESCE(OrderNo, '')) <> '')
";

/* Why the last lookup found nothing ("" when it worked) */
$GLOBALS['po_invoice_error'] = '';
/* How many invoice rows / PO numbers the last lookup read (shown on PO Details) */
$GLOBALS['po_invoice_rows'] = 0;

/* Reads salesdata from the salescollection database and returns the
   PO -> invoice map. Returns [] (and sets po_invoice_error) on failure,
   so the pages still load with the typed invoice details. */
function loadPoInvoiceMap()
{
    try {
        $conn = db_connect("salescollection");
        if (!$conn || $conn->connect_error) {
            $GLOBALS['po_invoice_error'] = 'Cannot connect to salescollection: ' . ($conn->connect_error ?? '');
            return [];
        }
        $result = $conn->query(PO_INVOICE_SQL);
        if (!$result) {
            $GLOBALS['po_invoice_error'] = 'salesdata query failed: ' . $conn->error;
            return [];
        }
        $map = buildPoInvoiceMap($result);
        $result->free();
        return $map;
    } catch (Throwable $e) {
        $GLOBALS['po_invoice_error'] = $e->getMessage();
        return [];
    }
}

/* PO numbers are compared without case and spaces: "PO / 123" = "po/123" */
function normalizePoNumber($value)
{
    return strtolower(preg_replace('/\s+/', '', (string)$value));
}

/* salesdata rows -> [normalized PO number => [invoice number => {number, date, amount, gst}]] */
function buildPoInvoiceMap(iterable $rows)
{
    $map = [];
    foreach ($rows as $row) {
        $GLOBALS['po_invoice_rows'] = ($GLOBALS['po_invoice_rows'] ?? 0) + 1;
        // PO number: EveInvVchOrderNos, or OrderNo when that is empty
        $raw = trim((string)($row['EveInvVchOrderNos'] ?? ''));
        if ($raw === '') $raw = trim((string)($row['OrderNo'] ?? ''));
        $invoiceNo = trim((string)($row['VoucherNumber'] ?? ''));
        if ($raw === '' || $invoiceNo === '') continue;

        $amount = (float)($row['Amount'] ?? 0);
        $rate   = (float)($row['EveItemGstRate'] ?? 0);
        $gst    = (float)($row['EveItemTaxAmt'] ?? 0);
        if ($gst == 0 && $rate != 0 && $amount != 0) $gst = $amount * $rate / 100;

        $refs = preg_split('/\s*[,;\r\n]+\s*/', $raw);
        $refs[] = $raw;
        $refs = array_unique(array_filter(array_map('normalizePoNumber', $refs)));

        foreach ($refs as $ref) {
            if (!isset($map[$ref][$invoiceNo])) {
                $map[$ref][$invoiceNo] = [
                    'number' => $invoiceNo,
                    'date'   => trim((string)($row['Date'] ?? '')),
                    'amount' => 0.0,
                    'gst'    => 0.0,
                ];
            }
            $map[$ref][$invoiceNo]['amount'] += $amount;
            $map[$ref][$invoiceNo]['gst']    += $gst;
        }
    }
    return $map;
}

/* Invoice summary for one PO number, or null when it is not billed yet.
   With several invoices against the same PO, numbers are joined and
   amounts added; the date is the first invoice's. */
function poInvoiceSummary(array $map, $poNumber)
{
    $key = normalizePoNumber($poNumber);
    if ($key === '' || empty($map[$key])) return null;

    $invoices = array_values($map[$key]);
    usort($invoices, fn($a, $b) => strcmp($a['date'], $b['date']));

    $amount = array_sum(array_column($invoices, 'amount'));
    $gst    = array_sum(array_column($invoices, 'gst'));

    return [
        'invoice_number'          => implode(', ', array_column($invoices, 'number')),
        'invoice_date'            => $invoices[0]['date'],
        'invoice_taxable_amount'  => round($amount, 2),
        'invoice_gst_amount'      => round($gst, 2),
        'invoice_amount'          => round($amount + $gst, 2),   // with GST
        'invoice_count'           => count($invoices),
        'invoices'                => array_map(fn($i) => [
            'number' => $i['number'],
            'date'   => $i['date'],
            'amount' => round($i['amount'] + $i['gst'], 2),
        ], $invoices),
    ];
}

/* Invoices by their own number (no PO needed), e.g. an Imprest order on
   the KSEB Enquiry page. $numbers = invoice numbers as typed.
   Returns [normalized number => {number, date, amount (with GST)}];
   [] when salesdata cannot be read. Same vouchers / GST rule as above. */
function loadInvoicesByNumber(array $numbers)
{
    $wanted = [];
    foreach ($numbers as $n) {
        foreach (preg_split('/\s*[,;\r\n]+\s*/', (string)$n) as $one) {
            $one = trim($one);
            if ($one !== '') $wanted[normalizePoNumber($one)] = $one;
        }
    }
    if (!$wanted) return [];

    try {
        $conn = db_connect("salescollection");
        if (!$conn || $conn->connect_error) return [];
        $result = $conn->query("
            SELECT VoucherNumber, Date, Amount, EveItemGstRate, EveItemTaxAmt
            FROM salesdata
            WHERE LOWER(TRIM(COALESCE(VoucherTypeName, ''))) IN ('gst sales b2b', 'gst sales b2c')
              AND TRIM(COALESCE(VoucherNumber, '')) <> ''
        ");
        if (!$result) return [];
        $out = [];
        while ($row = $result->fetch_assoc()) {
            $key = normalizePoNumber($row['VoucherNumber']);
            if (!isset($wanted[$key])) continue;
            $amount = (float)($row['Amount'] ?? 0);
            $rate   = (float)($row['EveItemGstRate'] ?? 0);
            $gst    = (float)($row['EveItemTaxAmt'] ?? 0);
            if ($gst == 0 && $rate != 0 && $amount != 0) $gst = $amount * $rate / 100;
            if (!isset($out[$key])) {
                $out[$key] = ['number' => trim((string)$row['VoucherNumber']), 'date' => trim((string)($row['Date'] ?? '')), 'amount' => 0.0];
            }
            $out[$key]['amount'] += $amount + $gst;
        }
        $result->free();
        foreach ($out as &$i) $i['amount'] = round($i['amount'], 2);
        unset($i);
        return $out;
    } catch (Throwable $e) {
        return [];
    }
}

/* Typed invoice number(s) -> {invoice_number, invoice_date, invoice_amount}
   from the map above, or null when none of them is in Tally yet. */
function invoiceNumbersSummary(array $map, $typed)
{
    $found = [];
    foreach (preg_split('/\s*[,;\r\n]+\s*/', (string)$typed) as $one) {
        $key = normalizePoNumber($one);
        if ($key !== '' && isset($map[$key])) $found[$key] = $map[$key];
    }
    if (!$found) return null;
    usort($found, fn($a, $b) => strcmp($a['date'], $b['date']));
    return [
        'invoice_number' => implode(', ', array_column($found, 'number')),
        'invoice_date'   => $found[0]['date'],
        'invoice_amount' => round(array_sum(array_column($found, 'amount')), 2),
    ];
}

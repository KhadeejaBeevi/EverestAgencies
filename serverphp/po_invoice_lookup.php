<?php
/* =====================================================
   PO -> INVOICE LOOKUP (from Tally's salesdata table)

   salesdata has one row per invoice ITEM. The PO number the
   invoice was billed against is in EveInvVchOrderNos
   (can hold several numbers: "PO1, PO2" / ";" / new lines).

   Used by:
     get_po.php         -> PO Details page
     kseb_enquiry.php   -> PO column of the KSEB Enquiry page

   Same matching rules as quotation_wise.php:
     - sales orders are skipped (only real invoices)
     - amount = Amount, GST = EveItemTaxAmt (or Amount x EveItemGstRate %)
===================================================== */

const PO_INVOICE_SQL = "
    SELECT VoucherNumber, Date, Amount, EveItemGstRate, EveItemTaxAmt, EveInvVchOrderNos
    FROM salesdata
    WHERE LOWER(TRIM(COALESCE(VoucherTypeName, ''))) <> 'sales order'
      AND EveInvVchOrderNos IS NOT NULL
      AND TRIM(EveInvVchOrderNos) <> ''
";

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
        $raw = trim((string)($row['EveInvVchOrderNos'] ?? ''));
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

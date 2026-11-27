<?php
require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/po_invoice_lookup.php';
header("Content-Type: application/json");

if ($_SERVER['REQUEST_METHOD'] == 'OPTIONS') {
    exit(0);
}
$conn = db_connect("tally_db");  // Your database connection
$API_BASE = "/serverphp";

// Link to the KSEB Enquiry the PO came from (added by kseb_enquiry.php; added here too if missing)
$hasLink = mysqli_query($conn, "SHOW COLUMNS FROM po_details LIKE 'kseb_enquiry_id'");
if ($hasLink && mysqli_num_rows($hasLink) === 0) {
    mysqli_query($conn, "ALTER TABLE po_details ADD COLUMN kseb_enquiry_id INT NULL");
}

$sql = "
SELECT
    p.id,
    p.area_name,
    p.area_executive,
    p.account_status,
    p.quotation_number,
    p.quotation_date,

    p.quotation_image,

    p.po_number,
    p.po_date,
    p.po_image,

    p.invoice_number,
    p.invoice_date,
    p.invoice_amount,
    p.invoice_image,

    p.kseb_enquiry_id,

    p.created_at

FROM po_details p



ORDER BY p.id DESC
";

$result = mysqli_query($conn, $sql);

/* Invoices billed against each PO number, from Tally's salesdata table
   (PO number is in EveInvVchOrderNos). If the table cannot be read, the
   page still works with the invoice details typed in by hand. */
$invoiceMap = [];
$salesResult = mysqli_query($conn, PO_INVOICE_SQL);
if ($salesResult) {
    $invoiceMap = buildPoInvoiceMap($salesResult);
    mysqli_free_result($salesResult);
}

$data = [];

while ($row = mysqli_fetch_assoc($result)) {

    if (!empty($row["quotation_image"])) {
        $row["quotation_image_url"] =
            $API_BASE . "/uploads/po/" . $row["quotation_image"];
    } else {
        $row["quotation_image_url"] = "";
    }

    if (!empty($row["po_image"])) {
        $row["po_image_url"] =
            $API_BASE . "/uploads/po/" . $row["po_image"];
    } else {
        $row["po_image_url"] = "";
    }

    if (!empty($row["invoice_image"])) {
        $row["invoice_image_url"] =
            $API_BASE . "/uploads/po/" . $row["invoice_image"];
    } else {
        $row["invoice_image_url"] = "";
    }

    /* ---- Billed? Invoice details come from salesdata automatically ----
       invoice_source = "tally"  -> found in salesdata (overrides typed values)
                        "manual" -> typed in on the PO Details page
                        ""       -> not billed yet
       The typed values are kept in manual_invoice_* */
    $row["manual_invoice_number"] = $row["invoice_number"];
    $row["manual_invoice_date"]   = $row["invoice_date"];
    $row["manual_invoice_amount"] = $row["invoice_amount"];

    $tally = poInvoiceSummary($invoiceMap, $row["po_number"] ?? "");

    if ($tally) {
        $row = array_merge($row, $tally);
        $row["invoice_source"] = "tally";
    } else {
        $row["invoice_source"] = trim((string)$row["invoice_number"]) !== "" ? "manual" : "";
    }
    $row["billed"] = $row["invoice_source"] !== "";

    $data[] = $row;
}

echo json_encode($data);

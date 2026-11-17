<?php

/*
|--------------------------------------------------------------------------
| ERROR REPORTING
|--------------------------------------------------------------------------
|
| Never print PHP warnings into the JSON. If PHP stops with a fatal
| error, send the real message back as JSON instead of a blank 500.
|
*/

ini_set('display_errors', 0);
error_reporting(E_ALL);
ob_start();

// Shared hosting often has small limits; this report loads every KSEB
// invoice with its items. (Ignored where the host does not allow it.)
@set_time_limit(120);
@ini_set('memory_limit', '512M');

// JSON flags for every response. INVALID_UTF8_SUBSTITUTE stops one bad
// character in Tally data from making json_encode() return nothing.
const KSEB_JSON_FLAGS =
    JSON_UNESCAPED_UNICODE |
    JSON_UNESCAPED_SLASHES |
    JSON_INVALID_UTF8_SUBSTITUTE;

register_shutdown_function(function () {
    $e = error_get_last();

    if (
        $e &&
        in_array(
            $e['type'],
            [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR],
            true
        )
    ) {
        while (ob_get_level() > 0) {
            ob_end_clean();
        }

        if (!headers_sent()) {
            http_response_code(500);
            header("Content-Type: application/json; charset=UTF-8");
        }

        echo json_encode(
            [
                "success" => false,
                "count" => 0,
                "data" => [],
                "message" => $e['message'] . " (" . basename($e['file']) . " line " . $e['line'] . ")"
            ],
            KSEB_JSON_FLAGS
        );
    }
});


/*
|--------------------------------------------------------------------------
| SHARED DB CONNECTION (OPTIONAL)
|--------------------------------------------------------------------------
|
| Uses db_connect.php when it is on the server. Without it, this file
| connects directly, so the page works either way.
|
*/

if (file_exists(__DIR__ . '/db_connect.php')) {
    require_once __DIR__ . '/db_connect.php';
}

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/kseb_ledger_master.php';

// Drop anything the included files printed (stray spaces, notices)
// so the response stays valid JSON.
if (ob_get_length()) {
    ob_clean();
}

header("Content-Type: application/json; charset=UTF-8");

if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") {
    http_response_code(200);
    exit;
}

mysqli_report(MYSQLI_REPORT_OFF);


/*
|--------------------------------------------------------------------------
| DATABASE
|--------------------------------------------------------------------------
|
| Local testing:
|
| salescollection
|     -> salesdata
|
| tally_db
|     -> kseb_directory
|
*/

$conn = null;

if (function_exists('db_connect')) {

    // Hosted server: always use the shared connection settings.
    $conn = db_connect("salescollection");

    if (!($conn instanceof mysqli)) {

        http_response_code(500);

        echo json_encode(
            [
                "success" => false,
                "count" => 0,
                "data" => [],
                "message" => "db_connect('salescollection') did not return a database connection. Check db_connect.php."
            ],
            KSEB_JSON_FLAGS
        );

        exit;
    }

} else {

    // Local testing without db_connect.php.
    $conn = new mysqli(
        "localhost",
        "root",
        "",
        "salescollection"
    );
}

if ($conn->connect_error) {

    http_response_code(500);

    echo json_encode(
        [
            "success" => false,
            "count" => 0,
            "data" => [],
            "message" => "Database connection failed: " . $conn->connect_error
        ],
        KSEB_JSON_FLAGS
    );

    exit;
}

$conn->set_charset("utf8mb4");


/*
|--------------------------------------------------------------------------
| HELPERS
|--------------------------------------------------------------------------
*/

function cleanValue($value): string
{
    return trim((string)($value ?? ""));
}




// Lowercase + trimmed name used to match PartyLedgerName with
// kseb_directory.tally_name.
function kseb_name_key($value): string
{
    $value = trim((string)($value ?? ""));

    return function_exists("mb_strtolower")
        ? mb_strtolower($value, "UTF-8")
        : strtolower($value);
}


function normalizeDirectoryAreaType($value): string
{
    $value = strtoupper(trim((string)($value ?? "")));
    $value = preg_replace('/\s+/', ' ', $value);
    $value = str_replace('-', ' ', $value);

    if (strpos($value, 'CIRCLE') !== false) return 'CIRCLE';
    if ($value === 'DIVISION' || strpos($value, 'DIVISION') !== false) return 'DIVISION';
    if ($value === 'SUB DIVISION' || $value === 'SUBDIVISION' || strpos($value, 'SUB DIVISION') !== false) return 'SUBDIVISION';
    if (strpos($value, 'SECTION') !== false) return 'SECTION';

    return '';
}

function numberValue($value): float
{
    if ($value === null || $value === "") {
        return 0.0;
    }

    $value = str_replace(
        [",", "₹", " "],
        "",
        (string)$value
    );

    return is_numeric($value)
        ? (float)$value
        : 0.0;
}


/*
|--------------------------------------------------------------------------
| DISTRIBUTION
|--------------------------------------------------------------------------
|
| THIS IS YOUR ORIGINAL DISTRIBUTION FUNCTION.
|
| Priority:
|
| 1. Transmission / Substation / Transco
| 2. South
| 3. North
| 4. Central
|
| Transmission returns exactly:
| "Transmission"
|
*/

function getDistribution(
    $tallyName,
    $directoryName,
    $parentArea,
    $place,
    $area
): string {
    // kseb_directory.PARENT_AREA is the authoritative
    // KSEB distribution classification.
    $parentArea = cleanValue($parentArea);

    return $parentArea !== ""
        ? $parentArea
        : "Unmapped";
}


try {


    /*
    |--------------------------------------------------------------------------
    | KSEB DIRECTORY (LOADED ONCE)
    |--------------------------------------------------------------------------
    |
    | Matching used to run inside the SQL: for every sales row MySQL
    | scanned the whole kseb_directory with FIND_IN_SET, which was very
    | slow. Now the directory is read once and matched in PHP.
    |
    | Uses its OWN tally_db connection: on cPanel every database has its
    | own MySQL user, and the salescollection user cannot read tally_db
    | (locally root can read both, which is why it worked there).
    |
    | tally_name can hold several comma-separated Tally ledger names.
    | Each name is matched case-insensitively and trimmed. When the same
    | name is in more than one row, the lowest id wins (as before).
    |
    */

    $directoryByTallyName = [];

    $directoryConn = function_exists('db_connect')
        ? db_connect("tally_db")
        : new mysqli("localhost", "root", "", "tally_db");

    if (!($directoryConn instanceof mysqli) || $directoryConn->connect_error) {
        throw new Exception(
            "KSEB directory connection failed" .
            ($directoryConn instanceof mysqli ? ": " . $directoryConn->connect_error : ".")
        );
    }

    $directoryConn->set_charset("utf8mb4");

    /*
    | Matched by ledger MSID: every name the card's ledger has had
    | (old names on older invoices + current name) points to the card.
    | tally_name = current ledger name. See kseb_ledger_master.php.
    */
    kseb_use_sales_conn($conn, "");   // $conn = salescollection

    $directoryByTallyName = buildKsebLedgerNameIndex($directoryConn);

    $directoryConn->close();



    /*
    |--------------------------------------------------------------------------
    | SALES QUERY
    |--------------------------------------------------------------------------
    |
    | IMPORTANT:
    |
    | kseb_ledger_mapping IS NOT USED ANYMORE.
    |
    | PartyLedgerName from salesdata is compared directly with
    | kseb_directory.tally_name.
    |
    | Example:
    |
    | salesdata.PartyLedgerName
    |
    |             =
    |
    | kseb_directory.tally_name
    |
    |
    | Only ONE directory record is selected for each tally_name.
    |
    | MIN(id) is used when duplicate tally_name values exist.
    |
    |--------------------------------------------------------------------------
    */

    $sql = "

        SELECT

            /* SOURCE ROW */

            sd.`Sl No` AS id,

            sd.VoucherTypeName,
            sd.Date,
            sd.VoucherNumber,
            sd.Reference,
            sd.OrderNo,

            sd.PartyLedgerName,
            sd.ParentLedgerName,

            sd.StockItemName,
            sd.StockItemAlias,
            sd.StockItemParent,
            sd.StockItemGrandParent,
            sd.StockItemDescription,
            sd.StockItemCategory,

            sd.GodownName,
            sd.BatchName,

            sd.BilledQty,
            sd.BatchRate,
            sd.BatchDiscount,

            sd.Amount,

            /* GST */

            sd.EveItemGstRate,
            sd.EveItemTaxAmt,

            sd.Rate,
            sd.Discount,

            sd.Narration,
            sd.EnteredBy,
            sd.AlteredBy,

            sd.JasSalesLedName,
            sd.MyDateMonth,
            sd.EvePartyCrPeriod,
            sd.EveLandedCost,

            sd.`Sales ID` AS sales_id,

            sd.EveInvVchOrderNos,
            sd.EveInvMailingName,
            sd.EveInvMailingAdd,

            sd.walkin_cust_no,
            sd.assigned_to,
            sd.brought_by,
            sd.enquiry_no,

            sd.temp_item_desc,
            sd.ledger_grand_parent


        FROM salesdata sd


        /*
        |--------------------------------------------------------------------------
        | FILTER
        |--------------------------------------------------------------------------
        */

        WHERE

            LOWER(
                TRIM(
                    COALESCE(
                        sd.PartyLedgerName,
                        ''
                    )
                )
            ) LIKE 'kseb%'


            AND LOWER(
                TRIM(
                    COALESCE(
                        sd.VoucherTypeName,
                        ''
                    )
                )
            ) IN (

                'gst sales b2b',
                'gst sales b2c'

            )


            AND TRIM(
                COALESCE(
                    sd.VoucherNumber,
                    ''
                )
            ) <> ''


        /*
        |--------------------------------------------------------------------------
        | ORDER
        |--------------------------------------------------------------------------
        */

        ORDER BY

            sd.Date DESC,
            sd.`Sl No` DESC

    ";


    /*
    |--------------------------------------------------------------------------
    | EXECUTE SALES QUERY
    |--------------------------------------------------------------------------
    */

    $result = $conn->query($sql);


    if (!$result) {

        throw new Exception(
            "KSEB invoice query failed: " .
            $conn->error
        );
    }


    /*
    |--------------------------------------------------------------------------
    | INVOICES
    |--------------------------------------------------------------------------
    */

    $invoices = [];


    /*
    |--------------------------------------------------------------------------
    | PROCESS SALES ROWS
    |--------------------------------------------------------------------------
    |
    | Every salesdata row is processed.
    |
    | No duplicate-item filtering.
    |
    */

    while ($row = $result->fetch_assoc()) {


        /*
        |--------------------------------------------------------------------------
        | SOURCE ROW ID
        |--------------------------------------------------------------------------
        */

        $sourceRowId =
            cleanValue(
                $row["id"]
            );


        /*
        |--------------------------------------------------------------------------
        | INVOICE NUMBER
        |--------------------------------------------------------------------------
        */

        $invoiceNo =
            cleanValue(
                $row["VoucherNumber"]
            );


        if ($invoiceNo === "") {
            continue;
        }


        /*
        |--------------------------------------------------------------------------
        | BASIC VALUES
        |--------------------------------------------------------------------------
        */

        $salesId =
            cleanValue(
                $row["sales_id"]
            );


        // Ledger name as posted on this invoice
        $invoicePartyName =
            cleanValue(
                $row["PartyLedgerName"]
            );

        /*
        | Current ledger name, looked up by the ledger's MSID
        | (edited in ledger_mirror / renamed in Tally). Overall Sales,
        | Location / Detail report and Invoices show and group by this
        | name, so old and new invoices of a renamed ledger stay together.
        */
        $party = $invoicePartyName;

        $partyMsid = findKsebLedgerMsid($invoicePartyName);

        if ($partyMsid !== "") {
            $currentPartyName = getKsebLedgerName($partyMsid);

            if ($currentPartyName !== "") {
                $party = $currentPartyName;
            }
        }


        $itemName =
            cleanValue(
                $row["StockItemName"]
            );


        $quantity =
            numberValue(
                $row["BilledQty"]
            );


        $rate =
            numberValue(
                $row["Rate"]
            );


        $amount =
            numberValue(
                $row["Amount"]
            );


        $gstRate =
            numberValue(
                $row["EveItemGstRate"]
            );


        $gstAmount =
            numberValue(
                $row["EveItemTaxAmt"]
            );


        $godown =
            cleanValue(
                $row["GodownName"]
            );


        $batch =
            cleanValue(
                $row["BatchName"]
            );


        /*
        |--------------------------------------------------------------------------
        | GST CALCULATION
        |--------------------------------------------------------------------------
        |
        | 1. Use EveItemTaxAmt.
        | 2. If zero, calculate using GST rate.
        |
        */

        if (
            $gstAmount == 0
            &&
            $gstRate != 0
            &&
            $amount != 0
        ) {

            $gstAmount =
                $amount
                *
                $gstRate
                /
                100;
        }


        /*
        |--------------------------------------------------------------------------
        | FINAL ITEM AMOUNT
        |--------------------------------------------------------------------------
        */

        $amountWithGst =
            $amount
            +
            $gstAmount;


        /*
        |--------------------------------------------------------------------------
        | RATE INCLUDING GST
        |--------------------------------------------------------------------------
        */

        $rateWithGst =
            $rate;


        if ($quantity != 0) {

            $rateWithGst =
                $amountWithGst
                /
                $quantity;

        } elseif ($gstRate != 0) {

            $rateWithGst =
                $rate
                *
                (
                    1
                    +
                    ($gstRate / 100)
                );
        }


        /*
        |--------------------------------------------------------------------------
        | DIRECT KSEB DIRECTORY
        |--------------------------------------------------------------------------
        |
        | This is now the ONLY mapping source.
        |
        */

        $directoryMatch =
            $directoryByTallyName[
                kseb_name_key($invoicePartyName)
            ] ?? $directoryByTallyName[
                kseb_name_key($party)
            ] ?? null;


        $directDirectoryId =
            cleanValue($directoryMatch["id"] ?? "");

        $directTallyName =
            cleanValue($directoryMatch["tally_name"] ?? "");

        $directDirectoryName =
            cleanValue($directoryMatch["NAME"] ?? "");

        $directParentArea =
            cleanValue($directoryMatch["PARENT_AREA"] ?? "");

        $directPlace =
            cleanValue($directoryMatch["PLACE"] ?? "");

        $directArea =
            cleanValue($directoryMatch["AREA"] ?? "");


        /*
        |--------------------------------------------------------------------------
        | SELECT DIRECTORY
        |--------------------------------------------------------------------------
        |
        | Since there is no ledger mapping anymore:
        |
        | MATCHED
        |     -> use kseb_directory
        |
        | NOT MATCHED
        |     -> Unmapped
        |
        */

        if ($directDirectoryId !== "") {

            $finalDirectoryId =
                $directDirectoryId;

            $finalTallyName =
                $directTallyName;

            $finalDirectoryName =
                $directDirectoryName;

            $finalParentArea =
                $directParentArea;

            $finalPlace =
                $directPlace;

            $finalArea =
                $directArea;

            $finalMappingMethod =
                "DIRECT_TALLY_NAME";

        } else {

            $finalDirectoryId =
                "";

            $finalTallyName =
                "";

            $finalDirectoryName =
                "";

            $finalParentArea =
                "";

            $finalPlace =
                "";

            $finalArea =
                "";

            $finalMappingMethod =
                "UNMAPPED";
        }


        /*
        |--------------------------------------------------------------------------
        | DISTRIBUTION
        |--------------------------------------------------------------------------
        */

        $distribution =
            getDistribution(
                $finalTallyName,
                $finalDirectoryName,
                $finalParentArea,
                $finalPlace,
                $finalArea
            );


        /*
        |--------------------------------------------------------------------------
        | ORDER NUMBER
        |--------------------------------------------------------------------------
        |
        | Taken from salesdata.EveInvVchOrderNos. OrderNo is used only
        | when EveInvVchOrderNos is empty.
        |
        */

        $orderNo =
            cleanValue(
                $row["EveInvVchOrderNos"]
            );


        if ($orderNo === "") {

            $orderNo =
                cleanValue(
                    $row["OrderNo"]
                );
        }


        /*
        |--------------------------------------------------------------------------
        | INVOICE KEY
        |--------------------------------------------------------------------------
        */

        $invoiceKey =
            strtolower(
                $invoiceNo
            );


        /*
        |--------------------------------------------------------------------------
        | CREATE INVOICE
        |--------------------------------------------------------------------------
        */

        if (
            !isset(
                $invoices[$invoiceKey]
            )
        ) {

            $invoices[$invoiceKey] = [

                /*
                |--------------------------------------------------------------------------
                | BASIC
                |--------------------------------------------------------------------------
                */

                "invoice_no" =>
                    $invoiceNo,

                "invoice_date" =>
                    cleanValue(
                        $row["Date"]
                    ),

                "voucher_type" =>
                    cleanValue(
                        $row["VoucherTypeName"]
                    ),

                "reference" =>
                    cleanValue(
                        $row["Reference"]
                    ),

                /*
                | Order number comes from EveInvVchOrderNos
                | (falls back to OrderNo when that is empty).
                */
                "order_no" =>
                    $orderNo,

                "party_name" =>
                    $party,

                /*
                | Actual Tally Party Ledger Name from salesdata.
                | This is used by the frontend table display.
                */
                "party_ledger_name" =>
                    $party,

                /*
                | Ledger name exactly as posted on the invoice
                | (can be an old name when the ledger was renamed).
                */
                "invoice_party_name" =>
                    $invoicePartyName,

                "party_msid" =>
                    $partyMsid,

                "parent_ledger_name" =>
                    cleanValue(
                        $row["ParentLedgerName"]
                    ),

                "grandparent" =>
                    cleanValue(
                        $row["ledger_grand_parent"]
                    ),


                /*
                |--------------------------------------------------------------------------
                | MAPPING
                |--------------------------------------------------------------------------
                */

                "tally_name" =>
                    $finalTallyName,

                /*
                | No kseb_ledger_mapping is used now.
                |
                | Kept as empty string so the existing frontend
                | response structure does not break.
                */

                "mapped_kseb_code" =>
                    "",

                "directory_id" =>
                    $finalDirectoryId,

                "kseb_directory_name" =>
                    $finalDirectoryName,

                "distribution_type" =>
                    $finalParentArea,

                "distribution_name" =>
                    $finalPlace,

                "directory_area" =>
                    $finalArea,

                "hierarchy_level" =>
                    normalizeDirectoryAreaType($finalArea),

                "hierarchy_name" =>
                    $finalPlace,

                "area_type" =>
                    normalizeDirectoryAreaType($finalArea),

                "area_name" =>
                    $finalPlace,

                "place" =>
                    $finalPlace,

                "area" =>
                    $finalArea,

                "distribution" =>
                    $distribution,

                "mapping_method" =>
                    $finalMappingMethod,

                /*
                | No confidence value because
                | kseb_ledger_mapping is no longer used.
                */

                "mapping_confidence" =>
                    0,

                "mapping_status" =>
                    $finalDirectoryId !== ""
                    ? "MAPPED"
                    : "UNMAPPED",


                /*
                |--------------------------------------------------------------------------
                | CUSTOMER
                |--------------------------------------------------------------------------
                */

                "mailing_name" =>
                    cleanValue(
                        $row["EveInvMailingName"]
                    ),

                "mailing_address" =>
                    cleanValue(
                        $row["EveInvMailingAdd"]
                    ),

                "mobile" =>
                    cleanValue(
                        $row["walkin_cust_no"]
                    ),


                /*
                |--------------------------------------------------------------------------
                | OTHER
                |--------------------------------------------------------------------------
                */

                "credit_period" =>
                    cleanValue(
                        $row["EvePartyCrPeriod"]
                    ),

                "assigned_to" =>
                    cleanValue(
                        $row["assigned_to"]
                    ),

                "brought_by" =>
                    cleanValue(
                        $row["brought_by"]
                    ),

                "enquiry_no" =>
                    cleanValue(
                        $row["enquiry_no"]
                    ),

                "narration" =>
                    cleanValue(
                        $row["Narration"]
                    ),

                "entered_by" =>
                    cleanValue(
                        $row["EnteredBy"]
                    ),

                "altered_by" =>
                    cleanValue(
                        $row["AlteredBy"]
                    ),

                "sales_ledger" =>
                    cleanValue(
                        $row["JasSalesLedName"]
                    ),


                /*
                |--------------------------------------------------------------------------
                | GODOWNS
                |--------------------------------------------------------------------------
                */

                "godown_names" =>
                    [],


                /*
                |--------------------------------------------------------------------------
                | TOTALS
                |--------------------------------------------------------------------------
                */

                "invoice_amount" =>
                    0.0,

                "gst_amount" =>
                    0.0,

                "base_amount" =>
                    0.0,


                /*
                |--------------------------------------------------------------------------
                | ITEM COUNT
                |--------------------------------------------------------------------------
                */

                "item_count" =>
                    0,


                /*
                |--------------------------------------------------------------------------
                | SOURCE ROW COUNT
                |--------------------------------------------------------------------------
                */

                "source_row_count" =>
                    0,


                /*
                |--------------------------------------------------------------------------
                | ITEMS
                |--------------------------------------------------------------------------
                */

                "items" =>
                    []

            ];
        }


        /*
        |--------------------------------------------------------------------------
        | REFERENCE
        |--------------------------------------------------------------------------
        */

        $invoice =&
            $invoices[$invoiceKey];


        /*
        |--------------------------------------------------------------------------
        | ORDER NUMBER FROM A LATER ROW
        |--------------------------------------------------------------------------
        |
        | If the first row of the invoice had no order number,
        | use the first later row that has one.
        |
        */

        if (
            $invoice["order_no"] === ""
            &&
            $orderNo !== ""
        ) {

            $invoice["order_no"] =
                $orderNo;
        }


        /*
        |--------------------------------------------------------------------------
        | UPDATE MAPPING IF CURRENT ROW HAS A DIRECTORY MATCH
        |--------------------------------------------------------------------------
        */

        if (
            $finalDirectoryId !== ""
        ) {

            $invoice["tally_name"] =
                $finalTallyName;

            $invoice["directory_id"] =
                $finalDirectoryId;

            $invoice["kseb_directory_name"] =
                $finalDirectoryName;

            $invoice["distribution_type"] =
                $finalParentArea;

            $invoice["distribution_name"] =
                $finalPlace;

            $invoice["directory_area"] =
                $finalArea;

            $invoice["hierarchy_level"] =
                normalizeDirectoryAreaType($finalArea);

            $invoice["hierarchy_name"] =
                $finalPlace;

            $invoice["area_type"] =
                normalizeDirectoryAreaType($finalArea);

            $invoice["area_name"] =
                $finalPlace;

            $invoice["place"] =
                $finalPlace;

            $invoice["area"] =
                $finalArea;

            $invoice["distribution"] =
                $distribution;

            $invoice["mapping_method"] =
                "DIRECT_TALLY_NAME";

            $invoice["mapping_status"] =
                "MAPPED";
        }


        /*
        |--------------------------------------------------------------------------
        | BASE TOTAL
        |--------------------------------------------------------------------------
        */

        $invoice["base_amount"] +=
            $amount;


        /*
        |--------------------------------------------------------------------------
        | GST TOTAL
        |--------------------------------------------------------------------------
        */

        $invoice["gst_amount"] +=
            $gstAmount;


        /*
        |--------------------------------------------------------------------------
        | FINAL INVOICE TOTAL
        |--------------------------------------------------------------------------
        */

        $invoice["invoice_amount"] +=
            $amountWithGst;


        /*
        |--------------------------------------------------------------------------
        | SOURCE ROW COUNT
        |--------------------------------------------------------------------------
        */

        $invoice["source_row_count"]++;


        /*
        |--------------------------------------------------------------------------
        | GODOWN
        |--------------------------------------------------------------------------
        */

        if ($godown !== "") {

            $invoice["godown_names"][] =
                $godown;
        }


        /*
        |--------------------------------------------------------------------------
        | ITEM
        |--------------------------------------------------------------------------
        */

        $itemDescription =
            cleanValue(
                $row["StockItemDescription"]
            );


        $tempDescription =
            cleanValue(
                $row["temp_item_desc"]
            );


        $discount =
            numberValue(
                $row["Discount"]
            );


        /*
        |--------------------------------------------------------------------------
        | ADD ITEM
        |--------------------------------------------------------------------------
        |
        | NO DUPLICATE CHECK.
        |
        */

        if (

            $itemName !== ""

            ||

            $itemDescription !== ""

            ||

            $tempDescription !== ""

            ||

            $quantity != 0

            ||

            $rate != 0

            ||

            $amount != 0

        ) {

            $invoice["items"][] = [

                /*
                |--------------------------------------------------------------------------
                | ORIGINAL SALESDATA ROW
                |--------------------------------------------------------------------------
                */

                "source_row_id" =>
                    $sourceRowId,


                /*
                |--------------------------------------------------------------------------
                | ITEM
                |--------------------------------------------------------------------------
                */

                "item_name" =>
                    $itemName,

                "item_alias" =>
                    cleanValue(
                        $row["StockItemAlias"]
                    ),

                "item_parent" =>
                    cleanValue(
                        $row["StockItemParent"]
                    ),

                "item_grand_parent" =>
                    cleanValue(
                        $row["StockItemGrandParent"]
                    ),

                "description" =>
                    $itemDescription,

                "temp_description" =>
                    $tempDescription,

                "category" =>
                    cleanValue(
                        $row["StockItemCategory"]
                    ),


                /*
                |--------------------------------------------------------------------------
                | GODOWN / BATCH
                |--------------------------------------------------------------------------
                */

                "godown" =>
                    $godown,

                "batch" =>
                    $batch,


                /*
                |--------------------------------------------------------------------------
                | QUANTITY
                |--------------------------------------------------------------------------
                */

                "quantity" =>
                    $quantity,


                /*
                |--------------------------------------------------------------------------
                | BATCH
                |--------------------------------------------------------------------------
                */

                "batch_rate" =>
                    numberValue(
                        $row["BatchRate"]
                    ),

                "batch_discount" =>
                    numberValue(
                        $row["BatchDiscount"]
                    ),


                /*
                |--------------------------------------------------------------------------
                | RATE
                |--------------------------------------------------------------------------
                */

                "rate" =>
                    round(
                        $rate,
                        2
                    ),

                "rate_with_gst" =>
                    round(
                        $rateWithGst,
                        2
                    ),


                /*
                |--------------------------------------------------------------------------
                | DISCOUNT
                |--------------------------------------------------------------------------
                */

                "discount" =>
                    $discount,


                /*
                |--------------------------------------------------------------------------
                | GST
                |--------------------------------------------------------------------------
                */

                "gst_rate" =>
                    round(
                        $gstRate,
                        4
                    ),

                "gst_amount" =>
                    round(
                        $gstAmount,
                        2
                    ),


                /*
                |--------------------------------------------------------------------------
                | BASE AMOUNT
                |--------------------------------------------------------------------------
                */

                "amount" =>
                    round(
                        $amount,
                        2
                    ),


                /*
                |--------------------------------------------------------------------------
                | FINAL AMOUNT
                |--------------------------------------------------------------------------
                */

                "amount_with_gst" =>
                    round(
                        $amountWithGst,
                        2
                    ),


                /*
                |--------------------------------------------------------------------------
                | SALES ID
                |--------------------------------------------------------------------------
                */

                "sales_id" =>
                    $salesId
            ];


            $invoice["item_count"]++;
        }


        unset($invoice);
    }


    $result->free();


    /*
    |--------------------------------------------------------------------------
    | UPLOADED DOCUMENTS (PO / INVOICE / OTHER)
    |--------------------------------------------------------------------------
    |
    | Documents are uploaded from the KSEB Invoices page through
    | kseb_invoice_tracking.php and saved in kseb_invoice_documents
    | (one row per file, doc_type = PO, INVOICE, DD, BANK_GUARANTEE,
    | DELIVERY_NOTE or OTHER).
    |
    | Every invoice gets three lists:
    |
    |   po_documents       -> doc_type PO
    |   invoice_documents  -> doc_type INVOICE
    |   other_documents    -> every other doc_type
    |
    | If the table does not exist yet, the lists stay empty.
    |
    */

    $documentTypeLabels = [
        "PO"             => "Purchase Order (PO)",
        "INVOICE"        => "Invoice",
        "DD"             => "Demand Draft (DD)",
        "BANK_GUARANTEE" => "Bank Guarantee",
        "DELIVERY_NOTE"  => "Delivery Note / DC",
        "OTHER"          => "Other"
    ];

    foreach ($invoices as &$invoice) {
        $invoice["po_documents"] = [];
        $invoice["invoice_documents"] = [];
        $invoice["other_documents"] = [];
    }

    unset($invoice);

    $documentResult = $conn->query(
        "SELECT id, invoice_key, doc_type, original_name, mime_type,
                file_size, remarks, uploaded_by, uploaded_at
         FROM kseb_invoice_documents
         ORDER BY uploaded_at ASC, id ASC"
    );

    if ($documentResult) {

        while ($documentRow = $documentResult->fetch_assoc()) {

            $documentKey = (string)$documentRow["invoice_key"];

            if (!isset($invoices[$documentKey])) {
                $documentKey = strtolower($documentKey);
            }

            if (!isset($invoices[$documentKey])) {
                continue;
            }

            $documentType = strtoupper(cleanValue($documentRow["doc_type"]));

            $document = [
                "id" => (int)$documentRow["id"],
                "doc_type" => $documentType,
                "doc_type_label" => $documentTypeLabels[$documentType] ?? $documentType,
                "original_name" => cleanValue($documentRow["original_name"]),
                "mime_type" => cleanValue($documentRow["mime_type"]),
                "file_size" => (int)$documentRow["file_size"],
                "remarks" => cleanValue($documentRow["remarks"]),
                "uploaded_by" => cleanValue($documentRow["uploaded_by"]),
                "uploaded_at" => cleanValue($documentRow["uploaded_at"])
            ];

            if ($documentType === "PO") {
                $invoices[$documentKey]["po_documents"][] = $document;
            } elseif ($documentType === "INVOICE") {
                $invoices[$documentKey]["invoice_documents"][] = $document;
            } else {
                $invoices[$documentKey]["other_documents"][] = $document;
            }
        }

        $documentResult->free();
    }


    /*
    |--------------------------------------------------------------------------
    | FINALIZE INVOICES
    |--------------------------------------------------------------------------
    */

    foreach (
        $invoices as &$invoice
    ) {


        /*
        |--------------------------------------------------------------------------
        | GODOWN UNIQUE LIST
        |--------------------------------------------------------------------------
        */

        $invoice["godown_names"] =
            array_values(
                array_unique(
                    array_filter(
                        array_map(
                            "trim",
                            $invoice["godown_names"]
                        )
                    )
                )
            );


        /*
        |--------------------------------------------------------------------------
        | GODOWN STRING
        |--------------------------------------------------------------------------
        */

        $invoice["godown"] =
            implode(
                ", ",
                $invoice["godown_names"]
            );


        /*
        |--------------------------------------------------------------------------
        | ROUND TOTALS
        |--------------------------------------------------------------------------
        */

        $invoice["base_amount"] =
            round(
                (float)$invoice["base_amount"],
                2
            );


        $invoice["gst_amount"] =
            round(
                (float)$invoice["gst_amount"],
                2
            );


        $invoice["invoice_amount"] =
            round(
                (float)$invoice["invoice_amount"],
                2
            );


        /*
        |--------------------------------------------------------------------------
        | DISTRIBUTION SAFETY
        |--------------------------------------------------------------------------
        */

        if (
            cleanValue(
                $invoice["distribution"]
            ) === ""
        ) {

            $invoice["distribution"] =
                "Unmapped";
        }


        /*
        |--------------------------------------------------------------------------
        | ITEM COUNT SAFETY
        |--------------------------------------------------------------------------
        */

        $invoice["item_count"] =
            count(
                $invoice["items"]
            );


        /*
        |--------------------------------------------------------------------------
        | SOURCE ROW COUNT SAFETY
        |--------------------------------------------------------------------------
        */

        $invoice["source_row_count"] =
            (int)$invoice["source_row_count"];
    }


    unset($invoice);


    /*
    |--------------------------------------------------------------------------
    | ARRAY
    |--------------------------------------------------------------------------
    */

    $data =
        array_values(
            $invoices
        );


    /*
    |--------------------------------------------------------------------------
    | SORT
    |--------------------------------------------------------------------------
    */

    usort(
        $data,
        function ($a, $b) {

            $dateA =
                strtotime(
                    $a["invoice_date"] ?? ""
                ) ?: 0;


            $dateB =
                strtotime(
                    $b["invoice_date"] ?? ""
                ) ?: 0;


            if ($dateA === $dateB) {

                return strnatcasecmp(
                    (string)(
                        $b["invoice_no"] ?? ""
                    ),
                    (string)(
                        $a["invoice_no"] ?? ""
                    )
                );
            }


            return $dateB <=> $dateA;
        }
    );


    /*
    |--------------------------------------------------------------------------
    | RESPONSE
    |--------------------------------------------------------------------------
    */

    $json = json_encode(

        [
            "success" =>
                true,

            "count" =>
                count($data),

            "data" =>
                $data
        ],

        KSEB_JSON_FLAGS

    );


    if ($json === false) {

        throw new Exception(
            "Could not build the JSON response: " .
            json_last_error_msg()
        );
    }


    echo $json;


} catch (Throwable $e) {

    http_response_code(500);

    echo json_encode(

        [
            "success" =>
                false,

            "count" =>
                0,

            "data" =>
                [],

            "message" =>
                $e->getMessage()
        ],

        KSEB_JSON_FLAGS

    );

} finally {

    if ($conn) {
        $conn->close();
    }
}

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
                "status" => "error",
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
| CONNECT
|--------------------------------------------------------------------------
|
| On cPanel every database has its own MySQL user: the tally_db user
| cannot read salescollection. So each database gets its OWN
| connection (locally root can read both).
|
|   tally_db         -> kseb_directory
|   salescollection  -> salesdatalatest33, sales_summary_table4
|
*/

function kseb_connect(string $database)
{
    $conn = function_exists('db_connect')
        ? db_connect($database)
        : @new mysqli("localhost", "root", "", $database);

    if (!($conn instanceof mysqli) || $conn->connect_error) {
        return null;
    }

    $conn->set_charset("utf8mb4");

    return $conn;
}

function kseb_name_key($value): string
{
    $value = trim((string)($value ?? ""));

    return function_exists("mb_strtolower")
        ? mb_strtolower($value, "UTF-8")
        : strtolower($value);
}


/*
|--------------------------------------------------------------------------
| SALES CONNECTION  (salescollection) - opened first
|--------------------------------------------------------------------------
|
| Also used to look up ledger names by MSID (kseb_ledger_master.php).
|
*/

$warnings = [];

$salesConn = kseb_connect("salescollection");

kseb_use_sales_conn($salesConn, "");


/*
|--------------------------------------------------------------------------
| KSEB DIRECTORY  (tally_db)
|--------------------------------------------------------------------------
*/

$directoryConn = kseb_connect("tally_db");

if (!$directoryConn) {
    http_response_code(500);
    echo json_encode(
        [
            "status" => "error",
            "message" => "Database connection failed (tally_db)"
        ],
        KSEB_JSON_FLAGS
    );
    exit;
}

/*
| MSID (ledger master ID): adds kseb_directory.msid if missing and
| fills it for Tally Names saved before (matched by ledger name).
| Any failure is skipped and reported in msidErrors.
*/
backfillKsebMsid($directoryConn);

// Display KSEB directory according to display_order
$result = $directoryConn->query("
    SELECT *
    FROM kseb_directory
    ORDER BY display_order ASC, id ASC
");

if (!$result) {
    http_response_code(500);
    echo json_encode(
        [
            "status" => "error",
            "message" => "KSEB directory query failed: " . $directoryConn->error
        ],
        KSEB_JSON_FLAGS
    );
    $directoryConn->close();
    exit;
}

$data = [];

while ($row = $result->fetch_assoc()) {
    // tally_name = current ledger name for this card's MSID
    // (the saved name stays in tally_name_saved)
    $data[] = resolveKsebTallyName($row);
}

$result->free();

$msidStatus = kseb_msid_status($directoryConn);

$directoryConn->close();


/*
|--------------------------------------------------------------------------
| SALES DATA  (salescollection)
|--------------------------------------------------------------------------
|
| If this part fails, the directory still loads; tallyLedgers and
| salesPercentMap come back empty and "warning" says why.
|
*/

$tallyLedgers = [];
$salesPercentMap = [];

// current ledger name => MSID (sent back when a ledger is chosen)
$tallyLedgerMsids = [];

if (!$salesConn) {

    $warnings[] = "Database connection failed (salescollection)";

} else {

    /*
    | KSEB TALLY LEDGERS  (salesdatalatest33)
    */

    // MSID read in the same query (no lookup by name)
    $ledgerResult = $salesConn->query("
        SELECT
            PartyLedgerName,
            MAX(TRIM(`Ledger.\$_EveLedMstID`)) AS msid
        FROM salesdatalatest33
        WHERE `\$_PrimaryParentLed` = 'KSEB'
          AND PartyLedgerName IS NOT NULL
          AND PartyLedgerName <> ''
          AND PartyLedgerName LIKE 'KSEB%'
        GROUP BY PartyLedgerName
        ORDER BY PartyLedgerName
    ");

    if ($ledgerResult) {
        while ($row = $ledgerResult->fetch_assoc()) {
            $ledgerName = trim($row["PartyLedgerName"]);

            if ($ledgerName === "") {
                continue;
            }

            // Show the ledger name of this MSID (edited name in
            // ledger_mirror when there is one)
            $msid = trim((string)($row["msid"] ?? ""));

            if ($msid !== "") {
                $currentName = getKsebLedgerName($msid);

                if ($currentName !== "") {
                    $ledgerName = $currentName;
                }
            }

            if (!isset($tallyLedgerMsids[$ledgerName])) {
                $tallyLedgers[] = $ledgerName;
                $tallyLedgerMsids[$ledgerName] = $msid;
            }
        }

        $ledgerResult->free();

        sort($tallyLedgers, SORT_NATURAL | SORT_FLAG_CASE);
    } else {
        $warnings[] = "Tally ledger query failed: " . $salesConn->error;
    }


    /*
    | SALES PERCENTAGE PER LEDGER  (sales_summary_table4)
    | Same percentage the Sales CRM pie chart uses:
    |   blank / NULL / <= 0 -> Lost Clients (No Sale This Year)
    |   > 0 and < 0.10      -> Low Sale This Year
    | Keys are lower-case ledger names.
    */

    $ledgerNames = $tallyLedgers;

    // Every name of each card's ledger: sales_summary_table4 may still
    // hold the old name when the ledger was renamed.
    foreach ($data as $row) {
        $names = array_merge(
            explode(",", (string)($row["tally_name"] ?? "")),
            explode(",", (string)($row["tally_name_saved"] ?? "")),
            getKsebLedgerAllNames($row["msid"] ?? "")
        );

        foreach ($names as $name) {
            $name = trim((string)$name);

            if ($name !== "") {
                $ledgerNames[] = $name;
            }
        }
    }

    $ledgerNames = array_values(array_unique($ledgerNames));

    if (!empty($ledgerNames)) {
        $escapedNames = array_map(function ($name) use ($salesConn) {
            return "'" . $salesConn->real_escape_string($name) . "'";
        }, $ledgerNames);

        $percentResult = $salesConn->query("
            SELECT PartyLedgerName,
                   ROUND(AVG(CAST(COALESCE(NULLIF(TRIM(percentage), ''), '0') AS DECIMAL(10,6))), 6) AS percentage
            FROM sales_summary_table4
            WHERE PartyLedgerName IN (" . implode(",", $escapedNames) . ")
            GROUP BY PartyLedgerName
        ");

        if ($percentResult) {
            while ($row = $percentResult->fetch_assoc()) {
                // Blank / NULL percentage counts as 0 (Lost Clients),
                // same as grouped_pie.php
                $salesPercentMap[kseb_name_key($row["PartyLedgerName"])] =
                    (float) $row["percentage"];
            }

            $percentResult->free();
        } else {
            $warnings[] = "Sales percentage query failed: " . $salesConn->error;
        }
    }

    // The page looks the percentage up by the current name: copy it
    // from the ledger's other (old) names when needed.
    foreach ($data as $row) {
        $currentKey = kseb_name_key($row["tally_name"] ?? "");

        if ($currentKey === "" || isset($salesPercentMap[$currentKey])) {
            continue;
        }

        $otherNames = array_merge(
            explode(",", (string)($row["tally_name_saved"] ?? "")),
            getKsebLedgerAllNames($row["msid"] ?? "")
        );

        foreach ($otherNames as $name) {
            $key = kseb_name_key($name);

            if ($key !== "" && isset($salesPercentMap[$key])) {
                $salesPercentMap[$currentKey] = $salesPercentMap[$key];
                break;
            }
        }
    }

    $salesConn->close();
}


/*
|--------------------------------------------------------------------------
| RESPONSE
|--------------------------------------------------------------------------
*/

$response = [
    "status" => "success",
    "data" => $data,
    "tallyLedgers" => $tallyLedgers,
    "tallyLedgerMsids" => (object) $tallyLedgerMsids,
    // Object so an empty map is {} in JSON, not []
    "salesPercentMap" => (object) $salesPercentMap,
    // Empty when the MSID lookup worked; otherwise why it was skipped
    // (the directory still loads with the saved names).
    "msidErrors" => kseb_msid_errors(),
    "msidStatus" => $msidStatus
];

if (!empty($warnings)) {
    $response["warning"] = implode("; ", $warnings);
}

echo json_encode($response, KSEB_JSON_FLAGS);

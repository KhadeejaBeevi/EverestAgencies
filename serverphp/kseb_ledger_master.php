<?php

/*
|--------------------------------------------------------------------------
| KSEB directory <-> ledger MSID
|--------------------------------------------------------------------------
|
| kseb_directory.msid holds the ledger master ID
| (salesdatalatest33.`Ledger.$_EveLedMstID`, the same MSID used by
| ledger_mirror). The ID never changes, even when the ledger name is
| edited, so it is what links a KSEB card to its ledger.
|
| The Tally Name shown for a KSEB card is looked up from the MSID:
|
|   1. ledger_mirror.PartyLedgerName     (name edited in this app)
|   2. salesdatalatest33.PartyLedgerName (name in Tally)
|   3. kseb_directory.tally_name         (fallback: no MSID / not found)
|
| SAFE BY DESIGN: every step is wrapped in try/catch. If anything fails
| (no permission, missing table, connection error) the page still works
| with the saved tally_name, and the reason is collected in
| kseb_msid_errors() so the API can return it.
|
| Ledger tables (salesdatalatest33 / ledger_mirror) are read through:
|   - the connection given to kseb_use_sales_conn()  (preferred), or
|   - a new db_connect("salescollection") connection.
|
|--------------------------------------------------------------------------
*/


/*
| Errors collected while working (returned by the APIs as msidErrors).
*/
function kseb_msid_errors($add = null)
{
    static $errors = [];

    if ($add !== null) {
        $errors[] = (string)$add;
    }

    return $errors;
}


/*
| Which connection reads the ledger tables.
|   $conn   mysqli connection that can read salescollection tables
|   $prefix "salescollection." when $conn is connected to another DB
*/
function kseb_sales_conn_state($set = false, $conn = null, $prefix = "")
{
    static $state = ["conn" => null, "prefix" => "", "tried" => false];

    if ($set) {
        $state = ["conn" => $conn, "prefix" => $prefix, "tried" => true];
    }

    return $state;
}

function kseb_use_sales_conn($conn, $prefix = "")
{
    kseb_sales_conn_state(true, $conn, $prefix);
}

function kseb_sales_conn()
{
    $state = kseb_sales_conn_state();

    if ($state["tried"]) {
        return $state;
    }

    $conn = null;
    $obLevel = ob_get_level();

    try {
        if (!function_exists('db_connect') && file_exists(__DIR__ . '/db_connect.php')) {
            require_once __DIR__ . '/db_connect.php';
        }

        // Swallow anything db_connect() prints so the JSON stays valid
        ob_start();

        $conn = function_exists('db_connect')
            ? db_connect("salescollection")
            : new mysqli("localhost", "root", "", "salescollection");

        if (!($conn instanceof mysqli) || $conn->connect_error) {
            kseb_msid_errors("salescollection connection failed" .
                ($conn instanceof mysqli ? ": " . $conn->connect_error : ""));
            $conn = null;
        } else {
            $conn->set_charset("utf8mb4");
        }

    } catch (Throwable $e) {
        kseb_msid_errors("salescollection connection failed: " . $e->getMessage());
        $conn = null;
    } finally {
        while (ob_get_level() > $obLevel) {
            ob_end_clean();
        }
    }

    kseb_use_sales_conn($conn, "");

    return kseb_sales_conn_state();
}


function ksebLedgerKey($name)
{
    // Lower case, every run of spaces / tabs / non-breaking spaces = one space
    $name = (string)$name;
    $clean = @preg_replace('/[\s\x{00A0}\x{200B}]+/u', ' ', $name);
    $name = trim($clean === null ? $name : $clean);

    return function_exists("mb_strtolower")
        ? mb_strtolower($name, "UTF-8")
        : strtolower($name);
}

/*
| Loose key: letters and digits only ("KSEB E.D-Adoor" = "ksebedadoor").
| Used only when the normal key finds nothing and the loose key points
| to exactly one ledger.
*/
function ksebLedgerLooseKey($name)
{
    $key = ksebLedgerKey($name);
    $loose = @preg_replace('/[^\p{L}\p{N}]+/u', '', $key);

    return $loose === null ? preg_replace('/[^a-z0-9]+/', '', $key) : $loose;
}


/*
| Does kseb_directory have the msid column? Adds it when missing.
| $dirConn = tally_db connection. Never throws.
*/
function ensureKsebMsidColumn($dirConn)
{
    static $has = null;

    if ($has !== null) {
        return $has;
    }

    $has = false;

    try {
        $check = $dirConn->query("SHOW COLUMNS FROM kseb_directory LIKE 'msid'");

        if ($check && $check->num_rows > 0) {
            $has = true;
            return $has;
        }

        $ok = $dirConn->query(
            "ALTER TABLE kseb_directory
             ADD COLUMN msid VARCHAR(64) NULL DEFAULT NULL AFTER tally_name"
        );

        if ($ok) {
            $has = true;
            @$dirConn->query("ALTER TABLE kseb_directory ADD INDEX idx_kseb_msid (msid)");
        } else {
            kseb_msid_errors("Could not add kseb_directory.msid: " . $dirConn->error);
        }

    } catch (Throwable $e) {
        kseb_msid_errors("Could not add kseb_directory.msid: " . $e->getMessage());
    }

    return $has;
}


/*
| All KSEB ledger names keyed by MSID (loaded once per request).
|
| [
|   "current"    => [ msid => current name ],
|   "allNames"   => [ msid => [ every name this ledger has had ] ],
|   "nameToMsid" => [ lower(name) => msid ],
| ]
*/
function loadKsebLedgerNames()
{
    static $cache = null;

    if ($cache !== null) {
        return $cache;
    }

    $current = [];
    $allNames = [];
    $nameToMsid = [];
    $looseToMsid = [];

    $state = kseb_sales_conn();
    $salesConn = $state["conn"];
    $p = $state["prefix"];

    if ($salesConn) {

        // Every ledger name in Tally that has an MSID (any group:
        // a card can hold a Security Deposit or other ledger too)
        try {
            $result = $salesConn->query("
                SELECT
                    TRIM(`Ledger.\$_EveLedMstID`) AS msid,
                    TRIM(PartyLedgerName) AS ledger_name
                FROM {$p}salesdatalatest33
                WHERE `Ledger.\$_EveLedMstID` IS NOT NULL
                  AND TRIM(`Ledger.\$_EveLedMstID`) <> ''
                  AND PartyLedgerName IS NOT NULL
                  AND TRIM(PartyLedgerName) <> ''
                GROUP BY msid, ledger_name
            ");

            if ($result) {
                while ($row = $result->fetch_assoc()) {
                    $msid = (string)$row["msid"];
                    $name = (string)$row["ledger_name"];

                    if (!isset($current[$msid])) {
                        $current[$msid] = $name;
                    }

                    $allNames[$msid][$name] = true;

                    $key = ksebLedgerKey($name);

                    if (!isset($nameToMsid[$key])) {
                        $nameToMsid[$key] = $msid;
                    }

                    // false = this loose key belongs to 2+ ledgers
                    $loose = ksebLedgerLooseKey($name);

                    if ($loose !== "") {
                        if (!isset($looseToMsid[$loose])) {
                            $looseToMsid[$loose] = $msid;
                        } elseif ($looseToMsid[$loose] !== $msid) {
                            $looseToMsid[$loose] = false;
                        }
                    }
                }

                $result->free();
            } else {
                kseb_msid_errors("Ledger MSID query failed: " . $salesConn->error);
            }
        } catch (Throwable $e) {
            kseb_msid_errors("Ledger MSID query failed: " . $e->getMessage());
        }

        // Names edited in this app (ledger_mirror) win
        try {
            $mirror = $salesConn->query("
                SELECT
                    TRIM(`MSID`) AS msid,
                    TRIM(`PartyLedgerName`) AS ledger_name
                FROM {$p}ledger_mirror
                WHERE `PartyLedgerName` IS NOT NULL
                  AND TRIM(`PartyLedgerName`) <> ''
            ");

            if ($mirror) {
                while ($row = $mirror->fetch_assoc()) {
                    $msid = (string)$row["msid"];
                    $name = (string)$row["ledger_name"];

                    // Only ledgers we know are KSEB ledgers
                    if ($msid === "" || !isset($current[$msid])) {
                        continue;
                    }

                    $current[$msid] = $name;
                    $allNames[$msid][$name] = true;
                    $nameToMsid[ksebLedgerKey($name)] = $msid;

                    $loose = ksebLedgerLooseKey($name);

                    if ($loose !== "" && !isset($looseToMsid[$loose])) {
                        $looseToMsid[$loose] = $msid;
                    }
                }

                $mirror->free();
            } else {
                kseb_msid_errors("ledger_mirror query failed: " . $salesConn->error);
            }
        } catch (Throwable $e) {
            kseb_msid_errors("ledger_mirror query failed: " . $e->getMessage());
        }
    }

    foreach ($allNames as $msid => $names) {
        $allNames[$msid] = array_keys($names);
    }

    $cache = [
        "current" => $current,
        "allNames" => $allNames,
        "nameToMsid" => $nameToMsid,
        "looseToMsid" => $looseToMsid,
    ];

    return $cache;
}


/*
| MSID for a ledger name ("" when not found).
| tally_name may hold several comma-separated names: first match wins.
*/
function findKsebLedgerMsid($tallyName)
{
    $maps = loadKsebLedgerNames();

    $parts = explode(",", (string)$tallyName);

    // 1. exact name (case and extra spaces ignored)
    foreach ($parts as $part) {
        $key = ksebLedgerKey($part);

        if ($key !== "" && isset($maps["nameToMsid"][$key])) {
            return $maps["nameToMsid"][$key];
        }
    }

    // 2. letters and digits only, when that points to one ledger
    foreach ($parts as $part) {
        $loose = ksebLedgerLooseKey($part);

        if ($loose !== "" && !empty($maps["looseToMsid"][$loose])) {
            return $maps["looseToMsid"][$loose];
        }
    }

    return "";
}


/*
| Current ledger name for an MSID ("" when not found).
*/
function getKsebLedgerName($msid)
{
    $maps = loadKsebLedgerNames();
    $msid = trim((string)$msid);

    return $maps["current"][$msid] ?? "";
}


/*
| Every name (old and current) of an MSID.
*/
function getKsebLedgerAllNames($msid)
{
    $maps = loadKsebLedgerNames();
    $msid = trim((string)$msid);

    return $maps["allNames"][$msid] ?? [];
}


/*
| Save the MSID on cards that have a Tally Name but no MSID yet.
| $dirConn = tally_db connection. Never throws.
*/
function backfillKsebMsid($dirConn)
{
    if (!ensureKsebMsidColumn($dirConn)) {
        return 0;
    }

    $count = 0;

    try {
        $rows = $dirConn->query("
            SELECT id, tally_name
            FROM kseb_directory
            WHERE tally_name IS NOT NULL
              AND TRIM(tally_name) <> ''
              AND (msid IS NULL OR TRIM(msid) = '')
        ");

        if (!$rows) {
            kseb_msid_errors("MSID backfill query failed: " . $dirConn->error);
            return 0;
        }

        if ($rows->num_rows === 0) {
            return 0;
        }

        $update = $dirConn->prepare("UPDATE kseb_directory SET msid = ? WHERE id = ?");

        if (!$update) {
            kseb_msid_errors("MSID backfill update failed: " . $dirConn->error);
            return 0;
        }

        while ($row = $rows->fetch_assoc()) {
            $msid = findKsebLedgerMsid($row["tally_name"]);

            if ($msid === "") {
                continue;
            }

            $id = (int)$row["id"];

            $update->bind_param("si", $msid, $id);

            if ($update->execute()) {
                $count++;
            }
        }

    } catch (Throwable $e) {
        kseb_msid_errors("MSID backfill failed: " . $e->getMessage());
    }

    return $count;
}


/*
| Replace tally_name in a kseb_directory row with the ledger name of
| its MSID. ONLY the saved msid is used (no lookup by name here).
| The saved name is kept in tally_name_saved and shown only when the
| card has no MSID (see msidStatus.cardsWithoutMsid).
*/
function resolveKsebTallyName(array $row)
{
    $saved = trim((string)($row["tally_name"] ?? ""));
    $msid = trim((string)($row["msid"] ?? ""));

    $row["tally_name_saved"] = $saved;

    if ($msid !== "") {
        $current = getKsebLedgerName($msid);

        if ($current !== "") {
            $row["tally_name"] = $current;
        }
    }

    return $row;
}


/*
| Every ledger name (old and current) that belongs to a KSEB card,
| lower-cased => directory row (tally_name = current name).
| Used to match sales vouchers, which keep the ledger name they were
| posted with. Lowest id wins when a name is on several cards.
| $dirConn = tally_db connection. Read only.
*/
function buildKsebLedgerNameIndex($dirConn)
{
    $index = [];

    $hasMsid = false;

    try {
        $check = $dirConn->query("SHOW COLUMNS FROM kseb_directory LIKE 'msid'");
        $hasMsid = $check && $check->num_rows > 0;
    } catch (Throwable $e) {
        $hasMsid = false;
    }

    $rows = $dirConn->query("
        SELECT id, tally_name, " . ($hasMsid ? "msid" : "'' AS msid") . ",
               NAME, PARENT_AREA, PLACE, AREA
        FROM kseb_directory
        WHERE TRIM(COALESCE(tally_name, '')) <> ''
           " . ($hasMsid ? "OR TRIM(COALESCE(msid, '')) <> ''" : "") . "
        ORDER BY id ASC
    ");

    if (!$rows) {
        throw new Exception("KSEB directory query failed: " . $dirConn->error);
    }

    while ($row = $rows->fetch_assoc()) {

        $row = resolveKsebTallyName($row);

        $names = explode(",", (string)$row["tally_name_saved"]);
        $names[] = $row["tally_name"];
        $names = array_merge($names, getKsebLedgerAllNames($row["msid"]));

        foreach ($names as $name) {
            $key = ksebLedgerKey($name);

            if ($key !== "" && !isset($index[$key])) {
                $index[$key] = $row;
            }
        }
    }

    $rows->free();

    return $index;
}


/*
| Short status for troubleshooting (returned as msidStatus).
*/
function kseb_msid_status($dirConn = null)
{
    $maps = loadKsebLedgerNames();
    $state = kseb_sales_conn_state();

    $status = [
        "php" => PHP_VERSION,
        "salesConnection" => $state["conn"] ? "ok" : "failed",
        "ledgersWithMsid" => count($maps["current"]),
        "msidColumn" => null,
        "cardsWithTallyName" => null,
        "cardsWithMsid" => null,
    ];

    if ($dirConn) {
        try {
            $check = $dirConn->query("SHOW COLUMNS FROM kseb_directory LIKE 'msid'");
            $status["msidColumn"] = ($check && $check->num_rows > 0) ? "yes" : "no";

            $count = $dirConn->query("
                SELECT
                    SUM(TRIM(COALESCE(tally_name, '')) <> '') AS with_name
                    " . ($status["msidColumn"] === "yes"
                        ? ", SUM(TRIM(COALESCE(msid, '')) <> '') AS with_msid"
                        : "") . "
                FROM kseb_directory
            ");

            if ($count && ($row = $count->fetch_assoc())) {
                $status["cardsWithTallyName"] = (int)$row["with_name"];
                $status["cardsWithMsid"] = isset($row["with_msid"]) ? (int)$row["with_msid"] : 0;
            }

            // Cards with a Tally Name that still have no MSID: their saved
            // name is not a ledger name in salesdatalatest33 (renamed
            // before the MSID was saved, or no voucher for that ledger).
            $status["cardsWithoutMsid"] = [];

            if ($status["msidColumn"] === "yes") {
                $missing = $dirConn->query("
                    SELECT id, PLACE, AREA, tally_name
                    FROM kseb_directory
                    WHERE TRIM(COALESCE(tally_name, '')) <> ''
                      AND TRIM(COALESCE(msid, '')) = ''
                    ORDER BY id
                    LIMIT 200
                ");

                if ($missing) {
                    while ($m = $missing->fetch_assoc()) {
                        $status["cardsWithoutMsid"][] = [
                            "id" => (int)$m["id"],
                            "place" => $m["PLACE"],
                            "area" => $m["AREA"],
                            "tally_name" => $m["tally_name"],
                        ];
                    }
                }
            }
        } catch (Throwable $e) {
            kseb_msid_errors("Status check failed: " . $e->getMessage());
        }
    }

    return $status;
}


<?php
require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/kseb_ledger_master.php';

// Failed queries return false instead of stopping the page (PHP 8.1+)
mysqli_report(MYSQLI_REPORT_OFF);
error_reporting(E_ALL);
ini_set('display_errors', '0');

header("Content-Type: application/json");

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    exit(0);
}

$conn = db_connect("tally_db");

if ($conn->connect_error) {
    echo json_encode([
        "status" => "error",
        "message" => $conn->connect_error
    ]);
    exit;
}

$data = json_decode(file_get_contents("php://input"), true);

if (!$data || !isset($data['id'])) {
    echo json_encode([
        "status" => "error",
        "message" => "Invalid data"
    ]);
    exit;
}

$id = (int)$data['id'];


// =====================================================
// MAKE SURE THE SECURITY DEPOSIT LEDGER COLUMN EXISTS
// =====================================================

$columnCheck = $conn->query("
    SHOW COLUMNS FROM kseb_directory LIKE 'security_deposit_ledger'
");

if ($columnCheck && $columnCheck->num_rows === 0) {
    $conn->query("
        ALTER TABLE kseb_directory
        ADD COLUMN security_deposit_ledger VARCHAR(255) NULL DEFAULT NULL
        AFTER tally_name
    ");
}


// =====================================================
// MAKE SURE THE MSID (LEDGER MASTER ID) COLUMN EXISTS
// false when it is missing and could not be added:
// then saving works as before, without the MSID.
// =====================================================

$hasMsidColumn = ensureKsebMsidColumn($conn);


// =====================================================
// GET EXISTING KSEB RECORD
// =====================================================

$stmt = $conn->prepare(
    "SELECT NAME, tally_name, security_deposit_ledger" . ($hasMsidColumn ? ", msid" : "") . "
     FROM kseb_directory
     WHERE id = ?"
);

$stmt->bind_param("i", $id);
$stmt->execute();

$result = $stmt->get_result();
$oldRow = $result->fetch_assoc();

if (!$oldRow) {
    echo json_encode([
        "status" => "error",
        "message" => "KSEB record not found"
    ]);
    exit;
}

$oldTallyName = trim($oldRow['tally_name'] ?? '');
$oldMsid = trim($oldRow['msid'] ?? '');

$newTallyName = trim($data['tally_name'] ?? '');
$requestMsid = trim($data['msid'] ?? '');


// =====================================================
// TALLY NAME + MSID
//
// The MSID (ledger master ID) links the card to the ledger.
// It never changes when the ledger name is edited, so the
// name shown on every page is looked up from it.
// =====================================================

if ($oldTallyName !== '' || $oldMsid !== '') {

    // Already assigned: it cannot be changed. The page may send
    // the newer ledger name, so keep the saved values.
    $newTallyName = $oldTallyName;

    $newMsid = $oldMsid !== ''
        ? $oldMsid
        : findKsebLedgerMsid($oldTallyName);

} elseif ($newTallyName !== '') {

    // New assignment: the MSID of the chosen ledger, sent by the page
    // (from the ledger list). The name is used only when an older page
    // sends no MSID.
    if ($requestMsid !== '') {

        if (
            count(loadKsebLedgerNames()["current"]) > 0 &&
            getKsebLedgerName($requestMsid) === ''
        ) {
            echo json_encode([
                "status" => "error",
                "message" => "The chosen ledger (MSID " . $requestMsid . ") was not found. Please choose the Tally Name from the list again."
            ]);
            exit;
        }

        $newMsid = $requestMsid;

        // Save the ledger's own name for this MSID
        $ledgerNameForMsid = getKsebLedgerName($requestMsid);

        if ($ledgerNameForMsid !== '') {
            $newTallyName = $ledgerNameForMsid;
        }

    } else {
        $newMsid = findKsebLedgerMsid($newTallyName);
    }

    // Only when the ledger list could be read: a name that is not a
    // ledger is refused. (If the lookup failed, save without MSID.)
    if ($newMsid === '' && count(loadKsebLedgerNames()["current"]) > 0) {
        echo json_encode([
            "status" => "error",
            "message" => "Ledger \"" . $newTallyName . "\" was not found. Please choose a Tally Name from the list."
        ]);
        exit;
    }

} else {

    $newMsid = '';
}


// =====================================================
// IF THIS IS A NEW TALLY ASSIGNMENT,
// CHECK WHETHER IT IS ALREADY USED
// =====================================================

if ($oldTallyName === '' && $newTallyName !== '') {

    $duplicateStmt = $conn->prepare("
        SELECT id, PLACE
        FROM kseb_directory
        WHERE (tally_name = ? OR (? <> '' AND " . ($hasMsidColumn ? "msid" : "''") . " = ?))
          AND id <> ?
        LIMIT 1
    ");

    $duplicateStmt->bind_param(
        "sssi",
        $newTallyName,
        $newMsid,
        $newMsid,
        $id
    );

    $duplicateStmt->execute();

    $duplicateResult = $duplicateStmt->get_result();

    if ($duplicateResult->num_rows > 0) {

        $duplicateRow = $duplicateResult->fetch_assoc();

        echo json_encode([
            "status" => "error",
            "message" => "This Tally Name is already assigned to another KSEB card: " .
                         $duplicateRow['PLACE']
        ]);

        exit;
    }
}


// =====================================================
// SECURITY DEPOSIT LEDGER
// Can be changed or cleared, but one ledger
// belongs to only one KSEB card
// =====================================================

// When the page does not send this field at all, keep the saved value
// (an older page without the Security Deposit field must not clear it).
$newSecurityDepositLedger = array_key_exists('security_deposit_ledger', $data)
    ? trim((string)($data['security_deposit_ledger'] ?? ''))
    : trim((string)($oldRow['security_deposit_ledger'] ?? ''));

if ($newSecurityDepositLedger !== '') {

    $sdDuplicateStmt = $conn->prepare("
        SELECT id, PLACE
        FROM kseb_directory
        WHERE security_deposit_ledger = ?
          AND id <> ?
        LIMIT 1
    ");

    $sdDuplicateStmt->bind_param(
        "si",
        $newSecurityDepositLedger,
        $id
    );

    $sdDuplicateStmt->execute();

    $sdDuplicateResult = $sdDuplicateStmt->get_result();

    if ($sdDuplicateResult->num_rows > 0) {

        $sdDuplicateRow = $sdDuplicateResult->fetch_assoc();

        echo json_encode([
            "status" => "error",
            "message" => "This Security Deposit Ledger is already assigned to another KSEB card: " .
                         $sdDuplicateRow['PLACE']
        ]);

        exit;
    }
}

// Store an empty selection as NULL
$securityDepositLedgerValue =
    $newSecurityDepositLedger !== '' ? $newSecurityDepositLedger : null;


// =====================================================
// CHECK DECISION MAKER NAME CHANGE
// =====================================================

$decisionMakerDate = null;

if (
    trim($oldRow['NAME'] ?? '') !==
    trim($data['NAME'] ?? '')
) {
    $decisionMakerDate = date("Y-m-d H:i:s");
}


// =====================================================
// UPDATE
// =====================================================

$sql = "
UPDATE kseb_directory SET

    NAME=?,
    DECISION_MAKER_DESIGNATION=?,
    DEPUTY_CHIEF_ENGINEER_OFF_PER=?,
    EXECUTIVE_ENGINEER=?,
    ASSISTANT_EXECUTIVE_ENGINEER=?,
    ASSISTANT_ENGINEER=?,
    SUB_REGIONAL_STORE=?,
    SRS_ASSISTANT_EXECUTIVE_ENGINEER=?,
    MAIL_ID=?,
    tally_name=?,
    " . ($hasMsidColumn ? "msid=?," : "") . "
    security_deposit_ledger=?,

    decision_maker_updated_at =
        CASE
            WHEN ? IS NOT NULL
            THEN ?
            ELSE decision_maker_updated_at
        END

WHERE id=?
";

$stmt = $conn->prepare($sql);

if (!$stmt) {
    echo json_encode([
        "status" => "error",
        "message" => $conn->error
    ]);
    exit;
}

$params = [
    $data['NAME'],
    $data['DECISION_MAKER_DESIGNATION'],
    $data['DEPUTY_CHIEF_ENGINEER_OFF_PER'],
    $data['EXECUTIVE_ENGINEER'],
    $data['ASSISTANT_EXECUTIVE_ENGINEER'],
    $data['ASSISTANT_ENGINEER'],
    $data['SUB_REGIONAL_STORE'],
    $data['SRS_ASSISTANT_EXECUTIVE_ENGINEER'],
    $data['MAIL_ID'],
    $newTallyName,
];

if ($hasMsidColumn) {
    $params[] = $newMsid;
}

$params[] = $securityDepositLedgerValue;
$params[] = $decisionMakerDate;
$params[] = $decisionMakerDate;
$params[] = $id;

$stmt->bind_param(
    str_repeat("s", count($params) - 1) . "i",
    ...$params
);


if ($stmt->execute()) {

    echo json_encode([
        "status" => "success",
        // current ledger name for the MSID (what every page shows)
        "tally_name" => ($newMsid !== '' && getKsebLedgerName($newMsid) !== '')
            ? getKsebLedgerName($newMsid)
            : $newTallyName,
        "tally_name_saved" => $newTallyName,
        "msid" => $newMsid,
        "security_deposit_ledger" => $newSecurityDepositLedger
    ]);

} else {

    echo json_encode([
        "status" => "error",
        "message" => $stmt->error
    ]);
}

$conn->close();
?>
<?php
/* =====================================================
   PO SUPPLY: reminders, supply status, balance supply entries

   GET  ?action=due
        POs not fully supplied whose supply date is tomorrow, today or
        already past (shown to the special users on every page by
        src/components/PoSupplyAlert.jsx). A PO billed for the whole PO
        amount counts as supplied; billed for less = partially supplied.

   POST {action:"set_date", id, supply_date, supply_date_text, supply_date_source}
        save the supply date (read from the PO file, or typed by hand)

   POST {action:"set_status", id, status:"auto"|"partial"|"done", note, by}
        auto    = status follows billing (default)
        partial = partially supplied (e.g. every item billed, part delivered)
        done    = fully supplied, the reminder stops
   POST {action:"mark_done", id, done:true|false, done_by}   (same as set_status done / auto)

   POST {action:"set_amount", id, po_amount}
        PO value (incl. tax), used to see if the billing covers the whole PO

   POST {action:"add_entry", id, entry_type:"DC"|"Invoice", doc_number,
         entry_date, amount, note, by}
        balance supplied later, through a DC or an invoice
   POST {action:"delete_entry", entry_id}
===================================================== */

require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/po_invoice_lookup.php';
require_once __DIR__ . '/po_supply_common.php';
header("Content-Type: application/json");

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    exit(0);
}

$conn = db_connect("tally_db");
if ($conn->connect_error) {
    echo json_encode(["success" => false, "message" => $conn->connect_error]);
    exit;
}
$conn->set_charset("utf8mb4");

ensurePoSupplyColumns($conn);

function reply($data)
{
    echo json_encode($data);
    exit;
}

function fail($message)
{
    reply(["success" => false, "message" => $message]);
}

function cleanText($value, $max)
{
    return mb_substr(trim((string)$value), 0, $max);
}

$action = $_GET['action'] ?? '';
$input = [];
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $input = json_decode(file_get_contents("php://input"), true) ?: [];
    $action = $input['action'] ?? $action;
}

/* ---------------- due reminders ---------------- */

if ($action === 'due') {
    // Due tomorrow (one day before), today, or overdue - until fully supplied
    $tomorrow = date('Y-m-d', strtotime('+1 day'));

    $stmt = $conn->prepare("
        SELECT id, area_name, area_executive, po_number, po_date, po_image, po_amount,
               invoice_number, invoice_date, invoice_amount,
               supply_date, supply_date_text, supply_status, supply_note
        FROM po_details
        WHERE COALESCE(supply_status, 'pending') <> 'done'
          AND supply_date IS NOT NULL
          AND supply_date <= ?
        ORDER BY supply_date ASC, id ASC
    ");
    $stmt->bind_param("s", $tomorrow);
    $stmt->execute();
    $candidates = $stmt->get_result()->fetch_all(MYSQLI_ASSOC);
    $stmt->close();

    $rows = [];
    if ($candidates) {
        $invoiceMap = poSupplyInvoiceMap($conn);
        $entries = loadPoSupplyEntries($conn, array_column($candidates, 'id'));

        foreach ($candidates as $row) {
            // Same invoice rule as get_po.php: Tally invoice first, else typed one
            $tally = function_exists('poInvoiceSummary') ? poInvoiceSummary($invoiceMap, $row['po_number'] ?? '') : null;
            if ($tally) {
                $row = array_merge($row, $tally);
                $row['invoice_source'] = 'tally';
            } else {
                $row['invoice_source'] = trim((string)$row['invoice_number']) !== '' ? 'manual' : '';
            }

            $row = poSupplyEffective($row, $entries[(int)$row['id']] ?? []);
            if ($row['supply_state'] === 'supplied') continue; // billed in full

            $row['due_date'] = poSupplyDueDate($row);
            $row['days_left'] = poSupplyDaysLeft($row);
            $row['po_image_url'] = !empty($row['po_image']) ? "/serverphp/uploads/po/" . $row['po_image'] : "";
            $rows[] = $row;
        }
    }

    reply(["success" => true, "today" => date('Y-m-d'), "rows" => $rows]);
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    fail("Unknown action");
}

/* ---------------- delete a supply entry ---------------- */

if ($action === 'delete_entry') {
    $entryId = intval($input['entry_id'] ?? 0);
    $stmt = $conn->prepare("DELETE FROM po_supply_entries WHERE id = ?");
    $stmt->bind_param("i", $entryId);
    $ok = $stmt->execute() && $stmt->affected_rows > 0;
    $stmt->close();
    reply(["success" => $ok, "message" => $ok ? "" : "Entry not found"]);
}

$id = intval($input['id'] ?? 0);
$stmt = $conn->prepare("SELECT id FROM po_details WHERE id = ?");
$stmt->bind_param("i", $id);
$stmt->execute();
$exists = $stmt->get_result()->fetch_assoc();
$stmt->close();
if (!$exists) {
    fail("Purchase Order not found");
}

/* ---------------- save supply date ---------------- */

if ($action === 'set_date') {
    $date = cleanSupplyDate($input['supply_date'] ?? '');
    $text = cleanText($input['supply_date_text'] ?? '', 500);
    $source = ($input['supply_date_source'] ?? '') === 'auto' ? 'auto' : 'manual';
    if ($date === null) {
        $text = '';
        $source = null;
    }

    $stmt = $conn->prepare("
        UPDATE po_details SET supply_date = ?, supply_date_text = ?, supply_date_source = ? WHERE id = ?
    ");
    $stmt->bind_param("sssi", $date, $text, $source, $id);
    $ok = $stmt->execute();
    $stmt->close();

    reply(["success" => $ok, "supply_date" => $date]);
}

/* ---------------- PO amount ---------------- */

if ($action === 'set_amount') {
    $amount = cleanPoAmount($input['po_amount'] ?? '');
    $stmt = $conn->prepare("UPDATE po_details SET po_amount = ? WHERE id = ?");
    $stmt->bind_param("di", $amount, $id);
    $ok = $stmt->execute();
    $stmt->close();
    reply(["success" => $ok, "po_amount" => $amount]);
}

/* ---------------- supply status ---------------- */

if ($action === 'mark_done') {
    $action = 'set_status';
    $input['status'] = (!isset($input['done']) || $input['done']) ? 'done' : 'auto';
    $input['by'] = $input['done_by'] ?? '';
}

if ($action === 'set_status') {
    $status = $input['status'] ?? 'auto';
    if (!in_array($status, ['auto', 'partial', 'done'], true)) fail("Unknown status");

    $dbStatus = $status === 'auto' ? 'pending' : $status;
    $by = cleanText($input['by'] ?? '', 150);
    $now = $status === 'auto' ? null : date('Y-m-d H:i:s');
    if ($status === 'auto') $by = null;

    if (array_key_exists('note', $input)) {
        $note = cleanText($input['note'], 5000);
        $stmt = $conn->prepare("
            UPDATE po_details SET supply_status = ?, supply_note = ?, supply_done_at = ?, supply_done_by = ? WHERE id = ?
        ");
        $stmt->bind_param("ssssi", $dbStatus, $note, $now, $by, $id);
    } else {
        $stmt = $conn->prepare("
            UPDATE po_details SET supply_status = ?, supply_done_at = ?, supply_done_by = ? WHERE id = ?
        ");
        $stmt->bind_param("sssi", $dbStatus, $now, $by, $id);
    }
    $ok = $stmt->execute();
    $stmt->close();

    reply(["success" => $ok]);
}

/* ---------------- balance supply entry ---------------- */

if ($action === 'add_entry') {
    $type = ($input['entry_type'] ?? '') === 'Invoice' ? 'Invoice' : 'DC';
    $number = cleanText($input['doc_number'] ?? '', 100);
    $date = cleanSupplyDate($input['entry_date'] ?? '');
    $amount = cleanPoAmount($input['amount'] ?? '');
    $note = cleanText($input['note'] ?? '', 5000);
    $by = cleanText($input['by'] ?? '', 150);
    $now = date('Y-m-d H:i:s');

    if ($number === '' && $note === '') fail("Enter the $type number or a note.");

    $stmt = $conn->prepare("
        INSERT INTO po_supply_entries (po_id, entry_type, doc_number, entry_date, amount, note, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ");
    $stmt->bind_param("isssdsss", $id, $type, $number, $date, $amount, $note, $by, $now);
    $ok = $stmt->execute();
    $newId = $conn->insert_id;
    $stmt->close();

    reply(["success" => $ok, "entry_id" => $newId]);
}

fail("Unknown action");

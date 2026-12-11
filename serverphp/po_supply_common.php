<?php
/* =====================================================
   PO SUPPLY (shared)

   Supply date: written in the Purchase Order, read from the PO PDF /
   photo in the browser (src/pages/kseb/PODetails/poSupplyDate.js) and
   can always be corrected by hand.

   Supply status (poSupplyEffective):
     - billed for the whole PO amount        -> supplied (billed)
     - billed for less than the PO amount    -> partially supplied
     - set by hand "Partially supplied"      -> partially supplied
       (e.g. every item billed but only part delivered)
     - set by hand "Supplied"                -> supplied
     - not billed                            -> pending
   The balance supplied later is entered as supply entries (DC or
   Invoice) in po_supply_entries.

   Columns added to po_details (created here if missing):
     po_amount            DECIMAL      PO value (incl. tax), read from the PO
     supply_date          DATE         date written in the PO
     supply_date_text     VARCHAR(500) the PO sentence the date came from
     supply_date_source   VARCHAR(10)  "auto" (read from file) / "manual"
     supply_status        VARCHAR(10)  "pending" (automatic, from billing)
                                       / "partial" / "done" (set by hand)
     supply_note          TEXT         note about the supply
     supply_done_at       DATETIME     when the status was set by hand
     supply_done_by       VARCHAR(150) who set it

   Used by: get_po.php, add_po.php, update_po.php, po_supply.php
===================================================== */

date_default_timezone_set('Asia/Kolkata');

function ensurePoSupplyColumns($conn)
{
    static $done = false;
    if ($done) return;
    $done = true;

    $columns = [
        'po_amount'          => "DECIMAL(14,2) NULL",
        'supply_date'        => "DATE NULL",
        'supply_date_text'   => "VARCHAR(500) NULL",
        'supply_date_source' => "VARCHAR(10) NULL",
        'supply_status'      => "VARCHAR(10) NOT NULL DEFAULT 'pending'",
        'supply_note'        => "TEXT NULL",
        'supply_done_at'     => "DATETIME NULL",
        'supply_done_by'     => "VARCHAR(150) NULL",
        // link to KSEB Enquiry (also added by get_po.php / kseb_enquiry.php)
        'kseb_enquiry_id'    => "INT NULL",
    ];

    $existing = [];
    $res = mysqli_query($conn, "SHOW COLUMNS FROM po_details");
    if ($res) {
        while ($row = mysqli_fetch_assoc($res)) {
            $existing[strtolower($row['Field'])] = true;
        }
    }

    foreach ($columns as $name => $definition) {
        if (!isset($existing[$name])) {
            mysqli_query($conn, "ALTER TABLE po_details ADD COLUMN `$name` $definition");
        }
    }

    // Balance supplied after the first supply / invoice: one row per DC or invoice
    mysqli_query($conn, "
        CREATE TABLE IF NOT EXISTS po_supply_entries (
            id INT AUTO_INCREMENT PRIMARY KEY,
            po_id INT NOT NULL,
            entry_type VARCHAR(10) NOT NULL,
            doc_number VARCHAR(100) NULL,
            entry_date DATE NULL,
            amount DECIMAL(14,2) NULL,
            note TEXT NULL,
            created_by VARCHAR(150) NULL,
            created_at DATETIME NOT NULL,
            INDEX (po_id)
        )
    ");
}

/* "2026-12-31" (or "") -> valid Y-m-d or null */
function cleanSupplyDate($value)
{
    $value = trim((string)$value);
    if ($value === '' || strpos($value, '0000-00-00') === 0) return null;
    $d = DateTime::createFromFormat('Y-m-d', substr($value, 0, 10));
    return $d ? $d->format('Y-m-d') : null;
}

/* "73,750.00" / "" -> 73750.00 or null */
function cleanPoAmount($value)
{
    $value = preg_replace('/[^0-9.]/', '', (string)$value);
    if ($value === '' || !is_numeric($value) || (float)$value <= 0) return null;
    return round((float)$value, 2);
}

/* Saves the supply date and PO amount sent with add_po.php or update_po.php.
   Fields that were not sent are left alone; sent as "" clears them. */
function savePoSupplyFromPost($conn, $id)
{
    if (array_key_exists('supply_date', $_POST)) {
        $date   = cleanSupplyDate($_POST['supply_date']);
        $text   = mb_substr(trim((string)($_POST['supply_date_text'] ?? '')), 0, 500);
        $source = ($_POST['supply_date_source'] ?? '') === 'auto' ? 'auto' : 'manual';

        if ($date === null) {
            $text = '';
            $source = null;
        }

        $stmt = $conn->prepare("
            UPDATE po_details
            SET supply_date = ?, supply_date_text = ?, supply_date_source = ?
            WHERE id = ?
        ");
        $stmt->bind_param("sssi", $date, $text, $source, $id);
        $stmt->execute();
        $stmt->close();
    }

    if (array_key_exists('po_amount', $_POST)) {
        $amount = cleanPoAmount($_POST['po_amount']);
        $stmt = $conn->prepare("UPDATE po_details SET po_amount = ? WHERE id = ?");
        $stmt->bind_param("di", $amount, $id);
        $stmt->execute();
        $stmt->close();
    }
}

/* Date the supply is due (written in the PO) */
function poSupplyDueDate($row)
{
    return cleanSupplyDate($row['supply_date'] ?? '');
}

/* Days from today to the due date (negative = overdue), or null */
function poSupplyDaysLeft($row)
{
    $due = poSupplyDueDate($row);
    if (!$due) return null;
    $today = new DateTime(date('Y-m-d'));
    $dueDt = new DateTime($due);
    return (int)$today->diff($dueDt)->format('%r%a');
}

/* Supply entries of the given POs -> [po_id => [entry, ...]] */
function loadPoSupplyEntries($conn, array $poIds = null)
{
    $sql = "SELECT id, po_id, entry_type, doc_number, entry_date, amount, note, created_by, created_at
            FROM po_supply_entries";
    if ($poIds !== null) {
        $ids = array_filter(array_map('intval', $poIds));
        if (!$ids) return [];
        $sql .= " WHERE po_id IN (" . implode(',', $ids) . ")";
    }
    $sql .= " ORDER BY entry_date ASC, id ASC";

    $map = [];
    $res = mysqli_query($conn, $sql);
    if ($res) {
        while ($e = mysqli_fetch_assoc($res)) {
            $e['amount'] = $e['amount'] !== null ? (float)$e['amount'] : null;
            $map[(int)$e['po_id']][] = $e;
        }
    }
    return $map;
}

/* Invoices billed against each PO number (Tally salesdata). Works with both
   versions of po_invoice_lookup.php; an empty map if salesdata can't be read. */
function poSupplyInvoiceMap($conn)
{
    try {
        if (function_exists('loadPoInvoiceMap')) {
            return loadPoInvoiceMap() ?: [];
        }
        if (defined('PO_INVOICE_SQL') && function_exists('buildPoInvoiceMap')) {
            $res = mysqli_query($conn, PO_INVOICE_SQL);
            if ($res) {
                $map = buildPoInvoiceMap($res);
                mysqli_free_result($res);
                return $map;
            }
        }
    } catch (Throwable $e) {
        // page still works with typed invoice details
    }
    return [];
}

/**
 * Supply status of a PO row. $row must already hold the invoice shown on the
 * page (Tally invoice merged in by get_po.php: invoice_amount, invoice_source,
 * invoices). $entries = this PO's supply entries.
 *
 * Adds:
 *   supply_state            "supplied" | "partial" | "pending"
 *   supply_state_reason     "manual" | "billed" | "entries" | ""
 *   supply_billed_amount    amount invoiced (with GST)
 *   supply_supplied_amount  billed + balance entries
 *   supply_balance_amount   PO amount - supplied (null when PO amount unknown)
 *   supply_entries          the entries
 */
function poSupplyEffective(array $row, array $entries = [])
{
    $poAmount = cleanPoAmount($row['po_amount'] ?? '');
    $billed = ($row['invoice_source'] ?? '') !== '' ? (float)($row['invoice_amount'] ?? 0) : 0.0;

    // Balance invoices already counted in the Tally invoice are not added twice
    $billedNumbers = [];
    foreach (($row['invoices'] ?? []) as $inv) {
        $billedNumbers[strtolower(preg_replace('/\s+/', '', (string)($inv['number'] ?? '')))] = true;
    }
    foreach (preg_split('/\s*,\s*/', (string)($row['invoice_number'] ?? '')) as $n) {
        if ($n !== '' && $billed > 0) $billedNumbers[strtolower(preg_replace('/\s+/', '', $n))] = true;
    }

    $entriesAmount = 0.0;
    foreach ($entries as $e) {
        if ($e['amount'] === null) continue;
        $key = strtolower(preg_replace('/\s+/', '', (string)$e['doc_number']));
        if ($e['entry_type'] === 'Invoice' && $key !== '' && isset($billedNumbers[$key])) continue;
        $entriesAmount += (float)$e['amount'];
    }

    $supplied = round($billed + $entriesAmount, 2);
    $balance = $poAmount !== null ? round(max(0, $poAmount - $supplied), 2) : null;
    // Rounding / small differences up to Rs.1 or 0.5 % count as fully supplied
    $tolerance = $poAmount !== null ? max(1.0, $poAmount * 0.005) : 0;
    $fullyCovered = $poAmount !== null && $supplied >= $poAmount - $tolerance;

    $manual = $row['supply_status'] ?? 'pending';

    if ($manual === 'done') {
        $state = 'supplied';  $reason = 'manual';
    } elseif ($manual === 'partial') {
        $state = 'partial';   $reason = 'manual';
    } elseif ($billed > 0) {
        $reason = 'billed';
        $state = ($poAmount === null || $fullyCovered) ? 'supplied' : 'partial';
    } elseif ($entries) {
        $reason = 'entries';
        $state = $fullyCovered ? 'supplied' : 'partial';
    } else {
        $state = 'pending';   $reason = '';
    }

    $row['supply_state'] = $state;
    $row['supply_state_reason'] = $reason;
    $row['supply_billed_amount'] = round($billed, 2);
    $row['supply_supplied_amount'] = $supplied;
    $row['supply_balance_amount'] = $balance;
    $row['supply_entries'] = $entries;
    return $row;
}

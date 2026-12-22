<?php
// Shared by the Import Excel button (import_courier_bookings.php) and the
// mail fetch (courier_mail_fetch.php):
//   courier_parse_excel($path)  reads the courier's "Credit booking statement"
//   courier_save_rows(...)      saves rows (C.Note already saved = updated,
//                               its tracking status is kept)

require_once __DIR__ . '/courier_schema.php';

/*
 * Reads every day sheet of the courier's Excel. Same rules as
 * src/pages/Sales/professionalCourierExcel.js: find the header row with
 * "C.Note No.", read rows under it, skip rows without a C.Note number
 * (totals) and sheets without that header (the "total" sheet).
 * Returns ['rows' => [...], 'sheets' => n, 'warnings' => [...]].
 */
function courier_parse_excel(string $path): array
{
    // Composer's vendor/ sits in serverphp/ on the server (like the other
    // endpoints use it); the project root is checked too.
    foreach ([__DIR__ . '/vendor/autoload.php', __DIR__ . '/../vendor/autoload.php'] as $autoload) {
        if (is_file($autoload)) { require_once $autoload; break; }
    }
    if (!class_exists(\PhpOffice\PhpSpreadsheet\IOFactory::class)) {
        throw new RuntimeException('PhpSpreadsheet not found: unzip vendor.zip into serverphp/vendor/');
    }

    $columns = [
        'bookingDate' => ['booking dt', 'booking date', 'date'],
        'cnoteNo' => ['c.note no.', 'c.note no', 'cnote no', 'c note no', 'consignment no', 'awb no'],
        'consigneeName' => ['consignee name', 'consignee'],
        'consigneeAddress' => ['consignee address 1', 'consignee address', 'address'],
        'destination' => ['destination'],
        'pieces' => ['pieces', 'pcs'],
        'weightGms' => ['weight(gms)', 'weight (gms)', 'weight'],
        'courierCharge' => ['courier charge', 'charge'],
        'gst' => ['gst'],
        'totalAmount' => ['total amount', 'total'],
    ];
    $norm = fn($v) => strtolower(preg_replace('/\s+/', ' ', trim((string)($v ?? ''))));
    $text = fn($v) => preg_replace('/\s+/', ' ', trim((string)($v ?? '')));
    $num = function ($v) {
        if (is_numeric($v)) return (float)$v;
        $v = str_replace(',', '', (string)($v ?? ''));
        return is_numeric($v) ? (float)$v : 0.0;
    };
    $date = function ($v) {
        if ($v === null || $v === '') return '';
        if ($v instanceof DateTimeInterface) return $v->format('Y-m-d');
        if (is_numeric($v)) {
            return \PhpOffice\PhpSpreadsheet\Shared\Date::excelToDateTimeObject((float)$v)->format('Y-m-d');
        }
        $s = trim((string)$v);
        if (preg_match('#^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})#', $s, $m)) {
            $y = strlen($m[3]) === 2 ? '20' . $m[3] : $m[3];
            return sprintf('%04d-%02d-%02d', $y, $m[2], $m[1]);
        }
        if (preg_match('#^(\d{4})-(\d{2})-(\d{2})#', $s, $m)) return "$m[1]-$m[2]-$m[3]";
        return '';
    };

    $reader = \PhpOffice\PhpSpreadsheet\IOFactory::createReaderForFile($path);
    $reader->setReadDataOnly(true);
    $book = $reader->load($path);

    $rows = [];
    $warnings = [];
    $sheets = 0;

    foreach ($book->getWorksheetIterator() as $sheet) {
        $name = $sheet->getTitle();
        $data = $sheet->toArray(null, true, false, false);

        $headerRow = -1;
        $map = [];
        for ($r = 0; $r < min(count($data), 40); $r++) {
            $cells = array_map($norm, $data[$r]);
            $hasCnote = false;
            foreach ($cells as $c) {
                if (in_array($c, $columns['cnoteNo'], true)) $hasCnote = true;
            }
            if (!$hasCnote) continue;

            foreach ($columns as $field => $names) {
                foreach ($cells as $i => $c) {
                    if (in_array($c, $names, true)) { $map[$field] = $i; break; }
                }
            }
            $headerRow = $r;
            break;
        }
        if ($headerRow < 0) continue;
        $sheets++;

        for ($r = $headerRow + 1; $r < count($data); $r++) {
            $line = $data[$r];
            $get = fn($f) => isset($map[$f]) ? ($line[$map[$f]] ?? null) : null;

            $cnote = strtoupper(trim((string)($get('cnoteNo') ?? '')));
            if ($cnote === '') continue;

            $row = [
                'bookingDate' => $date($get('bookingDate')),
                'cnoteNo' => $cnote,
                'consigneeName' => $text($get('consigneeName')),
                'consigneeAddress' => $text($get('consigneeAddress')),
                'destination' => $text($get('destination')),
                'pieces' => $num($get('pieces')),
                'weightGms' => $num($get('weightGms')),
                'courierCharge' => $num($get('courierCharge')),
                'gst' => $num($get('gst')),
                'totalAmount' => $num($get('totalAmount')),
            ];
            if ($row['bookingDate'] === '') {
                $warnings[] = "Sheet $name: $cnote has no booking date";
            }
            $rows[$cnote] = $row; // a repeated C.Note keeps the last one
        }
    }

    return ['rows' => array_values($rows), 'sheets' => $sheets, 'warnings' => $warnings];
}

// Saves rows. Returns ['inserted' => n, 'updated' => n, 'skipped' => [...]].
// Throws on a database error (nothing is saved then).
function courier_save_rows(mysqli $conn, array $rows, string $sourceFile, string $importedBy): array
{
    ensureCourierBookingsTable($conn);

    $courier = 'Professional Courier';
    $sourceFile = mb_substr(trim($sourceFile), 0, 150);
    $importedBy = mb_substr($importedBy, 0, 150);
    $now = date('Y-m-d H:i:s');

    $stmt = $conn->prepare(
        "INSERT INTO courier_bookings
            (courier_name, booking_date, cnote_no, consignee_name, consignee_address,
             destination, pieces, weight_gms, courier_charge, gst, total_amount,
             source_file, imported_by, imported_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
            booking_date = VALUES(booking_date),
            consignee_name = VALUES(consignee_name),
            consignee_address = VALUES(consignee_address),
            destination = VALUES(destination),
            pieces = VALUES(pieces),
            weight_gms = VALUES(weight_gms),
            courier_charge = VALUES(courier_charge),
            gst = VALUES(gst),
            total_amount = VALUES(total_amount),
            source_file = VALUES(source_file),
            imported_by = VALUES(imported_by),
            imported_at = VALUES(imported_at)"
    );

    $clean = fn($v, $len) => mb_substr(trim(preg_replace('/\s+/', ' ', (string)($v ?? ''))), 0, $len);
    $num = fn($v) => is_numeric($v) ? (float)$v : 0.0;

    $inserted = 0;
    $updated = 0;
    $skipped = [];

    $conn->begin_transaction();

    foreach ($rows as $i => $row) {
        $cnote = strtoupper($clean($row['cnoteNo'] ?? '', 40));
        $date = (string)($row['bookingDate'] ?? '');

        if ($cnote === '') {
            $skipped[] = "Row " . ($i + 1) . ": no C.Note number";
            continue;
        }
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
            $date = null;
        }

        $name = $clean($row['consigneeName'] ?? '', 150);
        $address = $clean($row['consigneeAddress'] ?? '', 255);
        $dest = $clean($row['destination'] ?? '', 120);
        $pieces = (int)$num($row['pieces'] ?? 0);
        $weight = $num($row['weightGms'] ?? 0);
        $charge = $num($row['courierCharge'] ?? 0);
        $gst = $num($row['gst'] ?? 0);
        $total = $num($row['totalAmount'] ?? 0);

        $stmt->bind_param(
            "ssssssiddddsss",
            $courier, $date, $cnote, $name, $address, $dest,
            $pieces, $weight, $charge, $gst, $total,
            $sourceFile, $importedBy, $now
        );

        if (!$stmt->execute()) {
            $error = $stmt->error;
            $conn->rollback();
            throw new RuntimeException("Save failed at $cnote: $error");
        }

        // MySQL reports 1 for a new row, 2 for an updated one, 0 for no change.
        if ($stmt->affected_rows === 1) {
            $inserted++;
        } else {
            $updated++;
        }
    }

    $conn->commit();
    $stmt->close();

    return ['inserted' => $inserted, 'updated' => $updated, 'skipped' => $skipped];
}

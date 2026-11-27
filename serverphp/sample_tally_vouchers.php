<?php
/*
|--------------------------------------------------------------------------
| SAMPLE MONITORING <-> TALLY VOUCHERS
|--------------------------------------------------------------------------
|
| Links a Sample Monitoring entry to the Tally voucher(s) the sample went
| out on (Delivery Note / Receipt Note, imported into
| salescollection.salesdata from the Tally Excel).
|
| GET  ?party=<Tally ledger name>&around=<YYYY-MM-DD>
|        -> vouchers for that ledger, one row per voucher with its items,
|           plus our own godown vouchers within GODOWN_DAYS of `around`
|           (a sample goes out of godown on a Delivery Note to
|           "Everest Agencies (Godown)" and is booked to the KSEB party
|           on a Receipt Note)
| GET  (no party)
|        -> every saved link, with the voucher's items from salesdata
| POST {"action":"link",   "sample_id", "voucher_type", "voucher_no", "voucher_date", "party"}
| POST {"action":"unlink", "sample_id", "voucher_type", "voucher_no"}
|
| Links are kept in tally_db.sample_tally_link (created on first use), so
| the Sample Monitoring table itself is not changed.
|
*/

require_once __DIR__ . '/api_auth.php';   // gives $pdo on tally_db

// Voucher types that carry samples
const SAMPLE_VOUCHER_TYPES = ["Delivery Note", "Receipt Note"];

// Our own godown ledgers in Tally (LIKE pattern) and how many days either
// side of the sample date their vouchers are offered
const GODOWN_PARTY_LIKE = "Everest Agencies%";
const GODOWN_DAYS = 30;

function respond($payload, $code = 200)
{
    http_response_code($code);
    echo json_encode($payload);
    exit;
}

try {
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS sample_tally_link (
            id            INT AUTO_INCREMENT PRIMARY KEY,
            sample_id     INT          NOT NULL,
            voucher_type  VARCHAR(100) NOT NULL,
            voucher_no    VARCHAR(100) NOT NULL,
            voucher_date  DATE         NULL,
            party_ledger  VARCHAR(255) NULL,
            linked_by     VARCHAR(150) NULL,
            linked_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uq_sample_voucher (sample_id, voucher_type, voucher_no),
            KEY idx_sample (sample_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
} catch (PDOException $e) {
    respond(["success" => false, "message" => "Could not prepare link table: " . $e->getMessage()], 500);
}

$typePlaceholders = implode(",", array_fill(0, count(SAMPLE_VOUCHER_TYPES), "?"));

/* Group salesdata item rows into vouchers */
function groupVouchers(array $rows)
{
    $vouchers = [];
    foreach ($rows as $r) {
        $key = $r["VoucherTypeName"] . "|" . $r["VoucherNumber"] . "|" . $r["vdate"];
        if (!isset($vouchers[$key])) {
            $vouchers[$key] = [
                "voucher_type" => $r["VoucherTypeName"],
                "voucher_no"   => $r["VoucherNumber"],
                "voucher_date" => $r["vdate"],
                "party"        => $r["PartyLedgerName"],
                "narration"    => $r["Narration"] ?? "",
                "is_godown"    => (bool)($r["is_godown"] ?? false),
                "items"        => [],
            ];
        }
        if (trim((string)$r["StockItemName"]) !== "") {
            $vouchers[$key]["items"][] = [
                "name" => $r["StockItemName"],
                "qty"  => $r["BilledQty"] !== null ? (float)$r["BilledQty"] : null,
            ];
        }
    }
    return array_values($vouchers);
}

/* =========================
   POST: link / unlink
========================= */

if ($_SERVER["REQUEST_METHOD"] === "POST") {
    $body = json_decode(file_get_contents("php://input"), true) ?: $_POST;

    $action      = $body["action"] ?? "";
    $sampleId    = (int)($body["sample_id"] ?? 0);
    $voucherType = trim($body["voucher_type"] ?? "");
    $voucherNo   = trim($body["voucher_no"] ?? "");

    if ($sampleId <= 0 || $voucherType === "" || $voucherNo === "") {
        respond(["success" => false, "message" => "sample_id, voucher_type and voucher_no are required"], 400);
    }

    try {
        if ($action === "link") {
            $date = trim($body["voucher_date"] ?? "");
            $stmt = $pdo->prepare("
                INSERT INTO sample_tally_link
                    (sample_id, voucher_type, voucher_no, voucher_date, party_ledger, linked_by)
                VALUES (?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                    voucher_date = VALUES(voucher_date),
                    party_ledger = VALUES(party_ledger),
                    linked_by    = VALUES(linked_by),
                    linked_at    = CURRENT_TIMESTAMP
            ");
            $stmt->execute([
                $sampleId,
                $voucherType,
                $voucherNo,
                preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) ? $date : null,
                trim($body["party"] ?? ""),
                trim($body["linked_by"] ?? ""),
            ]);
            respond(["success" => true, "message" => "Linked"]);
        }

        if ($action === "unlink") {
            $stmt = $pdo->prepare("
                DELETE FROM sample_tally_link
                WHERE sample_id = ? AND voucher_type = ? AND voucher_no = ?
            ");
            $stmt->execute([$sampleId, $voucherType, $voucherNo]);
            respond(["success" => true, "message" => "Unlinked"]);
        }

        respond(["success" => false, "message" => "Unknown action"], 400);
    } catch (PDOException $e) {
        respond(["success" => false, "message" => $e->getMessage()], 500);
    }
}

/* =========================
   GET ?party= : candidate vouchers
========================= */

$party  = trim($_GET["party"] ?? "");
$around = trim($_GET["around"] ?? "");
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $around)) $around = "";

try {
    if ($party !== "") {
        $stmt = $pdo->prepare("
            SELECT
                sd.VoucherTypeName,
                sd.VoucherNumber,
                DATE(sd.Date) AS vdate,
                sd.PartyLedgerName,
                sd.StockItemName,
                sd.BilledQty,
                sd.Narration,
                (TRIM(sd.PartyLedgerName) <> ?) AS is_godown
            FROM salescollection.salesdata sd
            WHERE TRIM(sd.VoucherTypeName) IN ($typePlaceholders)
              AND (
                    TRIM(sd.PartyLedgerName) = ?
                    OR (
                        ? <> ''
                        AND TRIM(sd.PartyLedgerName) LIKE ?
                        AND DATE(sd.Date) BETWEEN DATE_SUB(?, INTERVAL ? DAY)
                                              AND DATE_ADD(?, INTERVAL ? DAY)
                    )
              )
            ORDER BY sd.Date DESC, sd.VoucherNumber DESC
            LIMIT 2000
        ");
        $stmt->execute(array_merge(
            [$party],
            SAMPLE_VOUCHER_TYPES,
            [$party, $around, GODOWN_PARTY_LIKE, $around ?: null, GODOWN_DAYS, $around ?: null, GODOWN_DAYS]
        ));

        respond(["success" => true, "data" => groupVouchers($stmt->fetchAll())]);
    }

    /* =========================
       GET : all saved links with their items
    ========================= */

    $links = $pdo->query("
        SELECT sample_id, voucher_type, voucher_no, voucher_date, party_ledger, linked_by, linked_at
        FROM sample_tally_link
        ORDER BY linked_at ASC
    ")->fetchAll();

    $itemStmt = $pdo->prepare("
        SELECT StockItemName, BilledQty
        FROM salescollection.salesdata
        WHERE TRIM(VoucherTypeName) = ?
          AND TRIM(VoucherNumber) = ?
          AND (? IS NULL OR DATE(Date) = ?)
          AND (? = '' OR TRIM(PartyLedgerName) = ?)
    ");

    foreach ($links as &$link) {
        $party = $link["party_ledger"] ?? "";
        $itemStmt->execute([
            $link["voucher_type"],
            $link["voucher_no"],
            $link["voucher_date"],
            $link["voucher_date"],
            $party,
            $party,
        ]);
        $link["items"] = array_map(fn($r) => [
            "name" => $r["StockItemName"],
            "qty"  => $r["BilledQty"] !== null ? (float)$r["BilledQty"] : null,
        ], array_filter($itemStmt->fetchAll(), fn($r) => trim((string)$r["StockItemName"]) !== ""));
        $link["items"] = array_values($link["items"]);
        $link["sample_id"] = (int)$link["sample_id"];
    }
    unset($link);

    respond(["success" => true, "data" => $links]);
} catch (PDOException $e) {
    respond(["success" => false, "message" => $e->getMessage()], 500);
}

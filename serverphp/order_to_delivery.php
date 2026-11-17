<?php
/*
 * Order To Delivery (step before billing)
 *
 * Every quotation / PO that comes in is passed here to a salesman, who
 * checks each item: is it in stock, and is it exactly the item the
 * customer asked for. Only a fully verified order can be billed. After
 * billing, the invoice goes on to Customer PO / Order To Delivery.
 *
 *   New -> Assigned (with salesman) -> Verified (ready to bill) -> Billed
 *                                  \-> On Hold (problem found, re-check)
 *   Any order not yet billed can be Cancelled.
 *
 * GET  ?action=list[&user=Name]          orders (only that salesman's if user given)
 * POST action=stock    {names:[...]}     current Tally stock for item names
 * POST action=quotations {days, refs:[...]} Tally quotations (Sales Orders) from the
 *                                         last N days, plus any quotation numbers in
 *                                         refs (linked to Customer POs), with
 *                                         items and whether each is billed
 * POST action=create   {source_origin, source_id, ...}  pass a Tally quotation or a
 *                                         Customer PO (with its quotation items) to a salesman
 * POST action=assign   {id, assigned_to, user}
 * POST action=verify   {id, items:[...], result, remark, user}
 * POST action=bill     {id, invoice_no, invoice_date, user}
 * POST action=cancel   {id, remark, user}
 */

require_once __DIR__ . '/api_auth.php';

/* =========================================================
   SETTINGS — change these to match your hosted site
========================================================= */

// Shared connection helper (db_connect.php + db_credentials.php). On cPanel it
// maps "salescollection" to the prefixed database name and its MySQL user.
const OTD_DB_HELPER = __DIR__ . "/db_connect.php";

// Tally sales table (Sales Orders = quotations, other vouchers = invoices)
const OTD_SALES_TABLE = "salesdata";

// Tables used by this page, in the "salescollection" database
// (created automatically if missing)
const OTD_ORDERS_TABLE = "order_to_delivery";
const OTD_ITEMS_TABLE  = "order_to_delivery_items";

// Tally stock table (the one the Stock Check page reads) and its columns
const OTD_STOCK_TABLE       = "products_table";
const OTD_STOCK_NAME_COLUMN = "name";
const OTD_STOCK_QTY_COLUMNS = [   // label shown => closing balance column
    "GD1" => "GD1ITEMCLBAL",
    "GD2" => "GD2ITEMCLBAL",
    "GD3" => "GD3ITEMCLBAL",
    "GD4" => "GD4ITEMCLBAL",
    "GD5" => "GD5ITEMCLBAL",
    "GD6" => "GD6ITEMCLBAL",
    "GD7" => "GD7ITEMCLBAL",
];

header("Content-Type: application/json; charset=UTF-8");

if (is_file(OTD_DB_HELPER)) {
    require_once OTD_DB_HELPER;
}

// Connection to the "salescollection" database. Uses the shared db_connect()
// helper when it is there, otherwise the local XAMPP defaults.
function otd_salescollection()
{
    if (function_exists("db_connect")) {
        return db_connect("salescollection");
    }

    return new mysqli("localhost", "root", "", "salescollection");
}

// Errors are sent as a normal (200) JSON reply so the page can show the
// message; apiFetch hides the body of 4xx/5xx replies.
function o2d_fail($message, $code = 400)
{
    echo json_encode(["success" => false, "message" => $message]);
    exit;
}

function o2d_conn()
{
    $conn = otd_salescollection();

    if ($conn->connect_error) {
        o2d_fail("Database connection failed", 500);
    }

    $conn->set_charset("utf8mb4");

    $conn->query("
        CREATE TABLE IF NOT EXISTS " . OTD_ORDERS_TABLE . " (
            id INT AUTO_INCREMENT PRIMARY KEY,
            source_type VARCHAR(20) NOT NULL DEFAULT 'Quotation',
            source_origin VARCHAR(20) NOT NULL DEFAULT 'Tally',
            source_id VARCHAR(100) DEFAULT NULL,
            source_files TEXT,
            ref_no VARCHAR(100) DEFAULT NULL,
            ref_date DATE DEFAULT NULL,
            customer_name VARCHAR(255) NOT NULL,
            customer_phone VARCHAR(50) DEFAULT NULL,
            customer_address TEXT,
            notes TEXT,
            status VARCHAR(20) NOT NULL DEFAULT 'New',
            assigned_to VARCHAR(255) DEFAULT NULL,
            assigned_uid VARCHAR(128) DEFAULT NULL,
            assigned_by VARCHAR(255) DEFAULT NULL,
            assigned_at DATETIME DEFAULT NULL,
            verified_by VARCHAR(255) DEFAULT NULL,
            verified_at DATETIME DEFAULT NULL,
            verification_remark TEXT,
            invoice_no VARCHAR(100) DEFAULT NULL,
            invoice_date DATE DEFAULT NULL,
            billed_by VARCHAR(255) DEFAULT NULL,
            billed_at DATETIME DEFAULT NULL,
            cancel_remark TEXT,
            history MEDIUMTEXT,
            created_by VARCHAR(255) DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_status (status),
            INDEX idx_assigned (assigned_to),
            INDEX idx_source (source_origin, source_id)
        )
    ");

    $conn->query("
        CREATE TABLE IF NOT EXISTS " . OTD_ITEMS_TABLE . " (
            id INT AUTO_INCREMENT PRIMARY KEY,
            order_id INT NOT NULL,
            sort_order INT NOT NULL DEFAULT 0,
            item_name VARCHAR(255) NOT NULL,
            description TEXT,
            qty DECIMAL(14,3) DEFAULT 0,
            unit VARCHAR(30) DEFAULT NULL,
            rate DECIMAL(14,2) DEFAULT 0,
            stock_qty DECIMAL(14,3) DEFAULT NULL,
            is_available VARCHAR(10) NOT NULL DEFAULT '',
            is_correct VARCHAR(10) NOT NULL DEFAULT '',
            remark TEXT,
            INDEX idx_order (order_id)
        )
    ");

    return $conn;
}

function o2d_input()
{
    if (!empty($_POST["action"])) {
        return $_POST;
    }

    $raw = file_get_contents("php://input");
    $json = json_decode($raw ?: "", true);

    return is_array($json) ? $json : [];
}

function o2d_str($value)
{
    return trim((string) ($value ?? ""));
}

function o2d_date($value)
{
    $value = o2d_str($value);
    return preg_match('/^\d{4}-\d{2}-\d{2}$/', $value) ? $value : null;
}

function o2d_get_order($conn, $id)
{
    $stmt = $conn->prepare("SELECT * FROM " . OTD_ORDERS_TABLE . " WHERE id = ?");
    $stmt->bind_param("i", $id);
    $stmt->execute();
    $order = $stmt->get_result()->fetch_assoc();
    $stmt->close();

    if (!$order) {
        o2d_fail("Order not found", 404);
    }

    return $order;
}

// Appends one line to the order's history and returns the new JSON.
function o2d_history($order, $user, $text)
{
    $history = json_decode($order["history"] ?? "", true);
    if (!is_array($history)) {
        $history = [];
    }

    $history[] = [
        "at" => date("Y-m-d H:i:s"),
        "by" => $user,
        "text" => $text,
    ];

    return json_encode($history, JSON_UNESCAPED_UNICODE);
}

function o2d_require_status($order, $allowed, $actionLabel)
{
    if (!in_array($order["status"], $allowed, true)) {
        o2d_fail("Cannot $actionLabel an order that is " . $order["status"] . ".");
    }
}

/* ------------------------------------------------------------------ */

function o2d_list($conn)
{
    $orders = [];
    $user = o2d_str($_GET["user"] ?? "");

    if ($user !== "") {
        $stmt = $conn->prepare("
            SELECT * FROM " . OTD_ORDERS_TABLE . "
            WHERE LOWER(TRIM(assigned_to)) = LOWER(TRIM(?))
            ORDER BY id DESC LIMIT 2000
        ");
        $stmt->bind_param("s", $user);
        $stmt->execute();
        $result = $stmt->get_result();
    } else {
        $result = $conn->query("SELECT * FROM " . OTD_ORDERS_TABLE . " ORDER BY id DESC LIMIT 2000");
    }

    while ($row = $result->fetch_assoc()) {
        $row["id"] = (int) $row["id"];
        $row["order_no"] = "OTD-" . str_pad($row["id"], 4, "0", STR_PAD_LEFT);
        $row["history"] = json_decode($row["history"] ?? "", true) ?: [];
        $row["source_files"] = json_decode($row["source_files"] ?? "", true) ?: [];
        $row["items"] = [];
        $orders[$row["id"]] = $row;
    }

    if ($orders) {
        $ids = implode(",", array_keys($orders));
        $items = $conn->query("
            SELECT * FROM " . OTD_ITEMS_TABLE . "
            WHERE order_id IN ($ids)
            ORDER BY order_id, sort_order, id
        ");

        while ($item = $items->fetch_assoc()) {
            $item["id"] = (int) $item["id"];
            $item["qty"] = (float) $item["qty"];
            $item["rate"] = (float) $item["rate"];
            $item["stock_qty"] = $item["stock_qty"] === null ? null : (float) $item["stock_qty"];
            $orders[(int) $item["order_id"]]["items"][] = $item;
        }
    }

    echo json_encode([
        "success" => true,
        "data" => array_values($orders),
    ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

// Current stock (sum of closing balance across all godowns) from the
// Tally stock table that the Stock Check page also uses.
function o2d_stock_map($names)
{
    $names = array_values(array_unique(array_filter(array_map("o2d_str", (array) $names))));
    $map = [];

    if (!$names) {
        return $map;
    }

    $conn = otd_salescollection();
    if ($conn->connect_error) {
        return $map;
    }
    $conn->set_charset("utf8mb4");

    $placeholders = implode(",", array_fill(0, count($names), "?"));
    $nameCol = OTD_STOCK_NAME_COLUMN;
    $stmt = $conn->prepare("SELECT * FROM `" . OTD_STOCK_TABLE . "` WHERE `$nameCol` IN ($placeholders)");
    $stmt->bind_param(str_repeat("s", count($names)), ...$names);
    $stmt->execute();
    $result = $stmt->get_result();

    while ($row = $result->fetch_assoc()) {
        $key = strtolower(trim($row[$nameCol]));
        if (isset($map[$key])) {
            continue;
        }

        $godowns = [];
        $total = 0;

        foreach (OTD_STOCK_QTY_COLUMNS as $label => $column) {
            // Values can come from Tally as text like "12.00 Nos".
            $raw = (string) ($row[$column] ?? "");
            $qty = preg_match('/-?\d+(\.\d+)?/', str_replace(",", "", $raw), $m) ? (float) $m[0] : 0;
            if ($qty != 0) {
                $godowns[$label] = $qty;
            }
            $total += $qty;
        }

        $map[$key] = [
            "name" => $row[$nameCol],
            "total" => $total,
            "godowns" => $godowns,
        ];
    }

    $stmt->close();
    $conn->close();

    return $map;
}

// Tally quotations (Sales Orders) with their items. Light version of
// quotation_wise.php: only the period asked for plus the quotation numbers
// linked to Customer POs. A quotation counts as billed when any invoice's
// EveInvVchOrderNos refers to its voucher number or order number.
function o2d_quotations($in)
{
    $days = max(1, min(400, (int) ($in["days"] ?? 30)));
    $from = date("Y-m-d", strtotime("-$days days"));
    $refs = array_values(array_unique(array_filter(array_map(
        function ($ref) { return strtolower(o2d_str($ref)); },
        (array) ($in["refs"] ?? [])
    ))));

    $conn = otd_salescollection();
    if ($conn->connect_error) {
        o2d_fail("Database connection failed", 500);
    }
    $conn->set_charset("utf8mb4");
    $table = "`" . OTD_SALES_TABLE . "`";

    $where = "s.Date >= ?";
    $types = "s";
    $params = [$from];
    if ($refs) {
        $marks = implode(",", array_fill(0, count($refs), "?"));
        $where = "($where OR LOWER(TRIM(s.VoucherNumber)) IN ($marks) OR LOWER(TRIM(s.OrderNo)) IN ($marks))";
        $types .= str_repeat("s", count($refs) * 2);
        $params = array_merge($params, $refs, $refs);
    }

    $stmt = $conn->prepare("
        SELECT s.VoucherNumber, s.OrderNo, s.Date, s.PartyLedgerName,
               s.EveInvMailingName, s.EveInvMailingAdd, s.EveExecutive,
               s.StockItemName, s.StockItemDescription, s.BilledQty,
               s.JasBaseUnit, s.Rate, s.Amount
        FROM $table s
        WHERE LOWER(TRIM(COALESCE(s.VoucherTypeName, ''))) = 'sales order'
          AND $where
        ORDER BY s.Date DESC, s.`Sl No`
    ");
    if (!$stmt) {
        o2d_fail("Quotation query failed: " . $conn->error, 500);
    }
    $stmt->bind_param($types, ...$params);
    $stmt->execute();
    $result = $stmt->get_result();

    $quotations = [];
    $match = [];
    $oldest = $from;

    while ($row = $result->fetch_assoc()) {
        $voucher = o2d_str($row["VoucherNumber"]);
        $orderNo = o2d_str($row["OrderNo"]);
        $key = $voucher !== "" ? $voucher : $orderNo;
        if ($key === "") {
            continue;
        }

        $rowDate = o2d_str($row["Date"]);
        if ($rowDate !== "" && $rowDate < $oldest) {
            $oldest = $rowDate;
        }

        if (!isset($quotations[$key])) {
            $quotations[$key] = [
                "quotation_no" => $key,
                "order_no" => $orderNo,
                "date" => o2d_str($row["Date"]),
                "party_name" => o2d_str($row["PartyLedgerName"]),
                "mailing_name" => o2d_str($row["EveInvMailingName"]),
                "mailing_address" => o2d_str($row["EveInvMailingAdd"]),
                "executive" => o2d_str($row["EveExecutive"]),
                "quotation_amount" => 0,
                "invoice_no" => "",
                "items" => [],
            ];
            $match[strtolower($key)] = $key;
            if ($orderNo !== "" && !isset($match[strtolower($orderNo)])) {
                $match[strtolower($orderNo)] = $key;
            }
        }

        $name = o2d_str($row["StockItemName"]);
        $desc = o2d_str($row["StockItemDescription"]);
        $amount = (float) $row["Amount"];
        $quotations[$key]["quotation_amount"] += $amount;

        if ($name !== "" || $desc !== "") {
            $quotations[$key]["items"][] = [
                "item_name" => $name !== "" ? $name : $desc,
                "description" => $name !== "" ? $desc : "",
                "quantity" => (float) $row["BilledQty"],
                "unit" => o2d_str($row["JasBaseUnit"]),
                "rate" => (float) $row["Rate"],
            ];
        }
    }
    $stmt->close();

    if ($match) {
        $invoices = $conn->query("
            SELECT VoucherNumber, EveInvVchOrderNos
            FROM $table
            WHERE LOWER(TRIM(COALESCE(VoucherTypeName, ''))) <> 'sales order'
              AND TRIM(COALESCE(EveInvVchOrderNos, '')) <> ''
              AND Date >= '" . $conn->real_escape_string($oldest) . "'
        ");
        if (!$invoices) {
            o2d_fail("Invoice query failed: " . $conn->error, 500);
        }
        while ($inv = $invoices->fetch_assoc()) {
            $refsOnInvoice = preg_split('/\s*[,;\r\n]+\s*/', o2d_str($inv["EveInvVchOrderNos"]));
            $refsOnInvoice[] = o2d_str($inv["EveInvVchOrderNos"]);
            foreach ($refsOnInvoice as $ref) {
                $ref = strtolower(trim($ref));
                if ($ref !== "" && isset($match[$ref])) {
                    $q =& $quotations[$match[$ref]];
                    $no = o2d_str($inv["VoucherNumber"]);
                    if ($no !== "" && strpos(", " . $q["invoice_no"] . ",", ", $no,") === false) {
                        $q["invoice_no"] = ltrim($q["invoice_no"] . ", " . $no, ", ");
                    }
                    unset($q);
                }
            }
        }
    }

    $conn->close();

    echo json_encode([
        "success" => true,
        "data" => array_values($quotations),
    ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

function o2d_create($conn, $in)
{
    $origin = o2d_str($in["source_origin"] ?? "") === "CustomerPO" ? "CustomerPO" : "Tally";
    $sourceType = $origin === "CustomerPO" ? "PO" : "Quotation";
    $sourceId = o2d_str($in["source_id"] ?? "");
    $sourceFiles = $in["source_files"] ?? [];
    if (is_string($sourceFiles)) {
        $sourceFiles = json_decode($sourceFiles, true);
    }
    $sourceFiles = json_encode(is_array($sourceFiles) ? $sourceFiles : [], JSON_UNESCAPED_UNICODE);
    $refNo = o2d_str($in["ref_no"] ?? "");
    $refDate = o2d_date($in["ref_date"] ?? "");
    $customer = o2d_str($in["customer_name"] ?? "");
    $phone = o2d_str($in["customer_phone"] ?? "");
    $address = o2d_str($in["customer_address"] ?? "");
    $notes = o2d_str($in["notes"] ?? "");
    $user = o2d_str($in["user"] ?? "");
    $assignedTo = o2d_str($in["assigned_to"] ?? "");

    $items = $in["items"] ?? [];
    if (is_string($items)) {
        $items = json_decode($items, true);
    }
    $items = array_values(array_filter((array) $items, function ($it) {
        return is_array($it) && o2d_str($it["item_name"] ?? "") !== "";
    }));

    if ($customer === "") {
        o2d_fail("Customer name is required.");
    }
    if (!$items) {
        o2d_fail("Add at least one item.");
    }

    if ($sourceId === "") {
        o2d_fail("Missing quotation / PO reference.");
    }

    $stmt = $conn->prepare("
        SELECT id FROM " . OTD_ORDERS_TABLE . "
        WHERE source_origin = ? AND source_id = ? AND status <> 'Cancelled'
        LIMIT 1
    ");
    $stmt->bind_param("ss", $origin, $sourceId);
    $stmt->execute();
    $exists = $stmt->get_result()->fetch_assoc();
    $stmt->close();
    if ($exists) {
        o2d_fail("$sourceType $refNo is already in Order To Delivery.");
    }

    $history = o2d_history([], $user, "Received $sourceType" . ($refNo ? " $refNo" : ""));
    if ($assignedTo !== "") {
        $history = o2d_history(["history" => $history], $user, "Assigned to $assignedTo");
    }
    $status = $assignedTo !== "" ? "Assigned" : "New";
    $assignedBy = $assignedTo !== "" ? $user : null;
    $assignedToDb = $assignedTo !== "" ? $assignedTo : null;

    $conn->begin_transaction();

    $stmt = $conn->prepare("
        INSERT INTO " . OTD_ORDERS_TABLE . "
            (source_type, source_origin, source_id, source_files, ref_no, ref_date,
             customer_name, customer_phone, customer_address, notes, status,
             assigned_to, assigned_by, assigned_at, history, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? IS NULL, NULL, NOW()), ?, ?)
    ");
    $stmt->bind_param(
        "ssssssssssssssss",
        $sourceType, $origin, $sourceId, $sourceFiles, $refNo, $refDate,
        $customer, $phone, $address, $notes, $status,
        $assignedToDb, $assignedBy, $assignedToDb, $history, $user
    );
    $stmt->execute();
    $orderId = $conn->insert_id;
    $stmt->close();

    $stmt = $conn->prepare("
        INSERT INTO " . OTD_ITEMS_TABLE . " (order_id, sort_order, item_name, description, qty, unit, rate)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    ");
    foreach ($items as $i => $it) {
        $name = o2d_str($it["item_name"]);
        $desc = o2d_str($it["description"] ?? "");
        $qty = (float) ($it["qty"] ?? 0);
        $unit = o2d_str($it["unit"] ?? "");
        $rate = (float) ($it["rate"] ?? 0);
        $stmt->bind_param("iissdsd", $orderId, $i, $name, $desc, $qty, $unit, $rate);
        $stmt->execute();
    }
    $stmt->close();

    $conn->commit();

    echo json_encode(["success" => true, "id" => $orderId, "message" => $assignedTo !== "" ? "Passed to $assignedTo for checking" : "Added to Order To Delivery"]);
}

function o2d_assign($conn, $in)
{
    $id = (int) ($in["id"] ?? 0);
    $salesman = o2d_str($in["assigned_to"] ?? "");
    $uid = o2d_str($in["assigned_uid"] ?? "");
    $user = o2d_str($in["user"] ?? "");

    if ($salesman === "") {
        o2d_fail("Select a salesman.");
    }

    $order = o2d_get_order($conn, $id);
    o2d_require_status($order, ["New", "Assigned", "On Hold"], "assign");

    $history = o2d_history($order, $user, "Assigned to $salesman");

    $stmt = $conn->prepare("
        UPDATE " . OTD_ORDERS_TABLE . "
        SET status = IF(status = 'New', 'Assigned', status),
            assigned_to = ?, assigned_uid = ?, assigned_by = ?, assigned_at = NOW(),
            history = ?
        WHERE id = ?
    ");
    $stmt->bind_param("ssssi", $salesman, $uid, $user, $history, $id);
    $stmt->execute();
    $stmt->close();

    echo json_encode(["success" => true, "message" => "Assigned to $salesman"]);
}

function o2d_verify($conn, $in)
{
    $id = (int) ($in["id"] ?? 0);
    $result = o2d_str($in["result"] ?? "");
    $remark = o2d_str($in["remark"] ?? "");
    $user = o2d_str($in["user"] ?? "");
    $checks = (array) ($in["items"] ?? []);

    if (!in_array($result, ["Verified", "On Hold", "Save"], true)) {
        o2d_fail("Invalid verification result.");
    }

    $order = o2d_get_order($conn, $id);
    o2d_require_status($order, ["Assigned", "On Hold"], "verify");

    $stmt = $conn->prepare("SELECT id, item_name FROM " . OTD_ITEMS_TABLE . " WHERE order_id = ?");
    $stmt->bind_param("i", $id);
    $stmt->execute();
    $res = $stmt->get_result();
    $existing = [];
    while ($row = $res->fetch_assoc()) {
        $existing[(int) $row["id"]] = $row["item_name"];
    }
    $stmt->close();

    $byId = [];
    foreach ($checks as $c) {
        $itemId = (int) ($c["id"] ?? 0);
        if (isset($existing[$itemId])) {
            $byId[$itemId] = $c;
        }
    }

    $stock = o2d_stock_map(array_values($existing));
    $allOk = count($byId) === count($existing);

    $conn->begin_transaction();

    $stmt = $conn->prepare("
        UPDATE " . OTD_ITEMS_TABLE . "
        SET is_available = ?, is_correct = ?, remark = ?, stock_qty = ?
        WHERE id = ? AND order_id = ?
    ");
    foreach ($byId as $itemId => $c) {
        $available = in_array($c["is_available"] ?? "", ["Yes", "No", "Partial"], true) ? $c["is_available"] : "";
        $correct = in_array($c["is_correct"] ?? "", ["Yes", "No"], true) ? $c["is_correct"] : "";
        $itemRemark = o2d_str($c["remark"] ?? "");
        $key = strtolower(trim($existing[$itemId]));
        $stockQty = isset($stock[$key]) ? $stock[$key]["total"] : null;

        if ($available !== "Yes" || $correct !== "Yes") {
            $allOk = false;
        }

        $stmt->bind_param("sssdii", $available, $correct, $itemRemark, $stockQty, $itemId, $id);
        $stmt->execute();
    }
    $stmt->close();

    if ($result === "Verified" && !$allOk) {
        $conn->rollback();
        o2d_fail("Every item must be marked Available = Yes and Correct item = Yes before it can be sent for billing.");
    }

    if ($result === "On Hold" && $remark === "") {
        $conn->rollback();
        o2d_fail("Write what the problem is before putting the order on hold.");
    }

    if ($result === "Save") {
        $conn->commit();
        echo json_encode(["success" => true, "message" => "Checks saved"]);
        return;
    }

    $text = $result === "Verified"
        ? "Verified all items – ready to bill"
        : "Put on hold: $remark";
    $history = o2d_history($order, $user, $text);

    $stmt = $conn->prepare("
        UPDATE " . OTD_ORDERS_TABLE . "
        SET status = ?, verified_by = ?, verified_at = NOW(),
            verification_remark = ?, history = ?
        WHERE id = ?
    ");
    $stmt->bind_param("ssssi", $result, $user, $remark, $history, $id);
    $stmt->execute();
    $stmt->close();

    $conn->commit();

    echo json_encode([
        "success" => true,
        "message" => $result === "Verified" ? "Verified – ready to bill" : "Order put on hold",
    ]);
}

function o2d_bill($conn, $in)
{
    $id = (int) ($in["id"] ?? 0);
    $invoiceNo = o2d_str($in["invoice_no"] ?? "");
    $invoiceDate = o2d_date($in["invoice_date"] ?? "");
    $user = o2d_str($in["user"] ?? "");

    if ($invoiceNo === "" || !$invoiceDate) {
        o2d_fail("Invoice number and date are required.");
    }

    $order = o2d_get_order($conn, $id);
    o2d_require_status($order, ["Verified"], "bill");

    $history = o2d_history($order, $user, "Billed – invoice $invoiceNo");

    $stmt = $conn->prepare("
        UPDATE " . OTD_ORDERS_TABLE . "
        SET status = 'Billed', invoice_no = ?, invoice_date = ?,
            billed_by = ?, billed_at = NOW(), history = ?
        WHERE id = ?
    ");
    $stmt->bind_param("ssssi", $invoiceNo, $invoiceDate, $user, $history, $id);
    $stmt->execute();
    $stmt->close();

    echo json_encode(["success" => true, "message" => "Marked as billed"]);
}

function o2d_cancel($conn, $in)
{
    $id = (int) ($in["id"] ?? 0);
    $remark = o2d_str($in["remark"] ?? "");
    $user = o2d_str($in["user"] ?? "");

    if ($remark === "") {
        o2d_fail("Give a reason for cancelling.");
    }

    $order = o2d_get_order($conn, $id);
    o2d_require_status($order, ["New", "Assigned", "On Hold", "Verified"], "cancel");

    $history = o2d_history($order, $user, "Cancelled: $remark");

    $stmt = $conn->prepare("
        UPDATE " . OTD_ORDERS_TABLE . " SET status = 'Cancelled', cancel_remark = ?, history = ? WHERE id = ?
    ");
    $stmt->bind_param("ssi", $remark, $history, $id);
    $stmt->execute();
    $stmt->close();

    echo json_encode(["success" => true, "message" => "Order cancelled"]);
}

/* ------------------------------------------------------------------ */

try {
    $in = o2d_input();
    $action = o2d_str($_GET["action"] ?? ($in["action"] ?? "list"));

    if ($action === "quotations") {
        o2d_quotations($in);
        exit;
    }

    if ($action === "stock") {
        echo json_encode([
            "success" => true,
            "data" => o2d_stock_map($in["names"] ?? []),
        ], JSON_UNESCAPED_UNICODE);
        exit;
    }

    $conn = o2d_conn();

    switch ($action) {
        case "list":    o2d_list($conn); break;
        case "create":  o2d_create($conn, $in); break;
        case "assign":  o2d_assign($conn, $in); break;
        case "verify":  o2d_verify($conn, $in); break;
        case "bill":    o2d_bill($conn, $in); break;
        case "cancel":  o2d_cancel($conn, $in); break;
        default:        o2d_fail("Unknown action");
    }

    $conn->close();
} catch (Throwable $e) {
    o2d_fail($e->getMessage(), 500);
}

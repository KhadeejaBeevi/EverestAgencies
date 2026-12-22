<?php

/*
|--------------------------------------------------------------------------
| AI Sales Order: orders created here, newest first, with Tally status
|--------------------------------------------------------------------------
|
| GET ?limit=50
|
|--------------------------------------------------------------------------
*/

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';
require_once __DIR__ . '/ai_sales_order_common.php';

error_reporting(E_ALL);
ini_set('display_errors', 0);

firebase_require_user();

$limit = max(1, min(200, (int)($_GET["limit"] ?? 50)));

$db = aiSoOrderDb();

$res = $db->query("
    SELECT id, voucher_no, order_date, due_date, party_name, salesman, reference, narration, items_json,
           taxable_total, gst_total, grand_total, status, tally_error, tally_pushed_at, created_by, created_at
    FROM ai_sales_orders
    ORDER BY id DESC
    LIMIT $limit
");

$orders = [];
while ($r = $res->fetch_assoc()) {
    $stored = json_decode($r["items_json"], true) ?: [];
    $r["items"] = $stored["items"] ?? [];
    unset($r["items_json"]);
    $r["id"] = (int)$r["id"];
    foreach (["taxable_total", "gst_total", "grand_total"] as $k) {
        $r[$k] = (float)$r[$k];
    }
    $orders[] = $r;
}

$db->close();

sendJson(["success" => true, "orders" => $orders]);

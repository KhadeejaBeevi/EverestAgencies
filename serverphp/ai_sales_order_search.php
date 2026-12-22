<?php

/*
|--------------------------------------------------------------------------
| AI Sales Order: name search for the draft card
|--------------------------------------------------------------------------
|
| GET ?type=party&q=sunrise   -> closest ledger names (with GSTIN)
| GET ?type=item&q=cooler     -> closest stock item names
|
|--------------------------------------------------------------------------
*/

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';
require_once __DIR__ . '/ai_sales_order_common.php';

error_reporting(E_ALL);
ini_set('display_errors', 0);

firebase_require_user();

$type = ($_GET["type"] ?? "item") === "party" ? "party" : "item";
$q = trim((string)($_GET["q"] ?? ""));

if (mb_strlen($q) < 2) {
    sendJson(["success" => true, "results" => []]);
}

$conn = aiSoMasterDb();
$m = $type === "party" ? aiSoMatchParty($conn, $q) : aiSoMatchItem($conn, $q);
$conn->close();

sendJson(["success" => true, "results" => $m["alternatives"]]);

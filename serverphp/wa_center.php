<?php
/*
 * WhatsApp Center page (src/pages/WhatsAppCenter/WhatsAppCenter.jsx).
 * All requests: POST JSON {action: ..., number_id: ...} with the Firebase login token.
 *
 * Business numbers (wac_numbers): every list below shows the data of ONE
 * number, and every send goes out from one number.
 *   - Admin: "number_id" chooses the number; "all" (lists only) shows
 *     every number. Sends without a number use the default number.
 *   - Everyone else: always the number Admin assigned to them
 *     (wac_number_users); "number_id" is ignored. Users without an
 *     assigned number use the default number.
 *
 * Read (any logged-in user):
 *   numbers     the numbers this user can see (Admin: all, with assignments)
 *   number_stats  message and chat figures per number (Admin: all numbers)
 *   templates   approved templates from Meta (name, language, category, parameters)
 *   messages    every message from the number (this web app, the
 *               WhatsApp Business phone app and other apps; see
 *               wa_center_capture.php) with sent / delivered / read / replied / failed
 *   template_names  template names used in messages (Messages tab filter)
 *   campaigns   bulk sends with counts
 *   inbox       conversations (one row per customer number and business number)
 *   thread      every message to and from one customer
 *   summary     totals for the dashboard cards (same filters as messages)
 *
 * Numbers (Admin only):
 *   number_save    add or change a number (checked with Meta)
 *   number_assign  which number a user sends from (number_id 0 removes it)
 *
 * Send (Admin, users with page access "WhatsApp Center", or users Admin
 * assigned a number to):
 *   campaign       one approved template to many numbers (marketing or utility)
 *   send_template  one approved template to one customer (Solar leads and
 *                  other pages)
 *   reply          free text to one customer (only inside WhatsApp's 24-hour window)
 *   mark_seen      marks a conversation as seen (and shows the customer blue ticks)
 *   optout / optin manage the "do not send marketing" list
 */

require_once __DIR__ . '/wa_center_lib.php';
wac_begin_json();

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';
require_once __DIR__ . '/wa_center_capture.php';

wac_clean_output();

header("Content-Type: application/json; charset=UTF-8");
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key, x-api-key");

if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") {
    http_response_code(200);
    exit;
}

set_time_limit(600);

// Times in the tables are stored in this zone (see wa_center_webhook.php).
date_default_timezone_set((string)(wac_config()["timezone"] ?? "Asia/Kolkata") ?: "Asia/Kolkata");

function wc_respond(int $status, array $data)
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function wc_str(array $input, string $key, int $max = 255)
{
    return mb_substr(trim((string)($input[$key] ?? "")), 0, $max);
}

function wc_rows(mysqli $db, string $sql, string $types = "", array $params = [])
{
    $stmt = $db->prepare($sql);
    if ($params) {
        $stmt->bind_param($types, ...$params);
    }
    $stmt->execute();
    $rows = $stmt->get_result()->fetch_all(MYSQLI_ASSOC);
    $stmt->close();
    return $rows;
}

function wc_exec(mysqli $db, string $sql, string $types = "", array $params = [])
{
    $stmt = $db->prepare($sql);
    if ($params) {
        $stmt->bind_param($types, ...$params);
    }
    $stmt->execute();
    $affected = $stmt->affected_rows;
    $stmt->close();
    return $affected;
}

// "column = ?" for the number being viewed, or "1 = 1" for all numbers:
// [sql, types, params].
function wc_scope(string $column, $scopeId)
{
    return $scopeId === null ? ["1 = 1", "", []] : [$column . " = ?", "i", [(int)$scopeId]];
}

// A template message: has a template name, or Meta billed it as a template
// category (messages from other apps have no template name, only the category).
const WC_IS_TEMPLATE = "(COALESCE(m.template_name, '') <> '' OR m.category IN ('marketing', 'utility', 'authentication'))";

/*
 * WHERE for the Messages tab and its summary cards: [sql, types, params].
 * $withState: false for the summary (the cards are the status counts).
 */
function wc_message_filters(array $input, bool $withState, $scopeId)
{
    $where = ["1 = 1"];
    $types = "";
    $params = [];

    if ($scopeId !== null) {
        $where[] = "m.number_id = ?";
        $types .= "i";
        $params[] = (int)$scopeId;
    }

    $from = wc_str($input, "from_date", 10);
    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $from)) {
        $where[] = "m.created_at >= ?";
        $types .= "s";
        $params[] = $from . " 00:00:00";
    }
    $to = wc_str($input, "to_date", 10);
    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $to)) {
        $where[] = "m.created_at <= ?";
        $types .= "s";
        $params[] = $to . " 23:59:59";
    }
    $campaignId = (int)($input["campaign_id"] ?? 0);
    if ($campaignId > 0) {
        $where[] = "m.campaign_id = ?";
        $types .= "i";
        $params[] = $campaignId;
    }
    // Where it was sent from / what it was for.
    $purpose = wc_str($input, "purpose", 30);
    if ($purpose === "web_app") {
        $where[] = "m.purpose NOT IN ('phone_app', 'other_app')";
    } elseif ($purpose === "outside") {
        $where[] = "m.purpose IN ('phone_app', 'other_app')";
    } elseif ($purpose !== "") {
        $where[] = "m.purpose = ?";
        $types .= "s";
        $params[] = $purpose;
    }
    // Template or normal (free text) message.
    $kind = wc_str($input, "kind", 20);
    if ($kind === "template") {
        $where[] = WC_IS_TEMPLATE;
    } elseif ($kind === "text") {
        $where[] = "NOT " . WC_IS_TEMPLATE;
    }
    $templateName = wc_str($input, "template_name");
    if ($templateName !== "") {
        $where[] = "m.template_name = ?";
        $types .= "s";
        $params[] = $templateName;
    }
    $category = wc_str($input, "category", 30);
    if ($category !== "") {
        $where[] = "m.category = ?";
        $types .= "s";
        $params[] = $category;
    }
    if ($withState) {
        $state = wc_str($input, "state", 20);
        $stateSql = [
            "failed" => "m.status = 'failed'",
            "not_delivered" => "m.status <> 'failed' AND m.delivered_at IS NULL",
            "delivered" => "m.delivered_at IS NOT NULL AND m.read_at IS NULL",
            "seen" => "m.read_at IS NOT NULL",
            "not_seen" => "m.status <> 'failed' AND m.read_at IS NULL",
            "replied" => "m.replied_at IS NOT NULL",
            "not_replied" => "m.status <> 'failed' AND m.replied_at IS NULL"
        ];
        if (isset($stateSql[$state])) {
            $where[] = $stateSql[$state];
        }
    }
    $search = wc_str($input, "search", 100);
    if ($search !== "") {
        $where[] = "(m.to_number LIKE ? OR m.customer_name LIKE ? OR m.reference LIKE ? OR m.template_name LIKE ? OR m.reply_text LIKE ? OR m.message LIKE ?)";
        $like = "%" . $search . "%";
        $types .= "ssssss";
        array_push($params, $like, $like, $like, $like, $like, $like);
    }
    return [implode(" AND ", $where), $types, $params];
}

// Template body values: {{1}}, {{2}} ... (list) or named parameters.
function wc_body_params(array $paramNames, array $paramValues, callable $fill)
{
    $bodyParams = [];
    foreach ($paramNames as $index => $paramName) {
        $value = $fill((string)($paramValues[$index] ?? ""));
        if (ctype_digit($paramName)) {
            $bodyParams[] = $value;
        } else {
            $bodyParams[$paramName] = $value;
        }
    }
    return $bodyParams;
}

// Number as the page shows it (no Meta IDs for other users).
function wc_public_number(array $number, bool $isAdmin)
{
    $row = [
        "id" => $number["id"],
        "label" => $number["label"],
        "display_number" => $number["display_number"],
        "verified_name" => $number["verified_name"],
        "is_default" => $number["is_default"],
        "active" => $number["active"]
    ];
    if ($isAdmin) {
        $row["phone_number_id"] = $number["phone_number_id"];
        $row["business_account_id"] = $number["business_account_id"];
    }
    return $row;
}

if ($_SERVER["REQUEST_METHOD"] !== "POST") {
    wc_respond(405, ["success" => false, "message" => "POST required"]);
}

// JSON, or multipart/form-data for the template sample file upload.
$isMultipart = stripos((string)($_SERVER["CONTENT_TYPE"] ?? ""), "multipart/form-data") !== false;
$input = $isMultipart ? $_POST : json_decode((string)file_get_contents("php://input"), true);
if (!is_array($input)) {
    $input = [];
}
$action = strtolower(wc_str($input, "action", 30));

wac_use_body_token($input);
$user = firebase_require_user();
$isAdmin = !empty($user["is_admin"]);

$db = wac_db();
if (!$db) {
    wc_respond(500, ["success" => false, "message" => "Database connection failed."]);
}

// ---------------------------------------------------------------------
// Which number this request is about.
//   $sendNumber: the number messages go out from (and whose templates load).
//   $scopeId:    the number whose data is listed; null = every number (Admin only).
// ---------------------------------------------------------------------
$defaultNumber = wac_default_number($db);
$myNumber = wac_user_number($db, (string)$user["uid"]);
$requested = strtolower(trim((string)($input["number_id"] ?? "")));

if ($isAdmin) {
    $chosen = ctype_digit($requested) ? wac_find_number($db, (int)$requested) : null;
    $sendNumber = $chosen ?: $defaultNumber;
    $scopeId = $chosen ? $chosen["id"] : (in_array($requested, ["", "all", "0"], true) ? null : ($defaultNumber["id"] ?? null));
} else {
    $sendNumber = $myNumber ?: $defaultNumber;
    // -1 matches nothing: a user never sees data without a number.
    $scopeId = $sendNumber ? $sendNumber["id"] : -1;
}
wac_use_number($sendNumber);

// Sending needs Admin, the "WhatsApp Center" page permission, or a number
// Admin assigned to this user.
$canSend = function () use ($user, $isAdmin, $myNumber) {
    if ($isAdmin || $myNumber) {
        return true;
    }
    try {
        $permissions = firebase_read_document("PagePermissions/" . rawurlencode($user["uid"]), firebase_bearer_token());
        return ($permissions["WhatsApp Center"] ?? false) === true;
    } catch (Throwable $e) {
        return false;
    }
};

// Messages sent from the phone app or other apps (saved by the webhook)
// join the lists. Never fails the request.
if (in_array($action, ["messages", "summary", "inbox", "thread", "template_names"], true)) {
    wacx_adopt($db);
}

try {
    // -----------------------------------------------------------------
    // NUMBERS: what the number switcher shows.
    // -----------------------------------------------------------------
    if ($action === "numbers") {
        $list = $isAdmin ? wac_numbers($db) : ($sendNumber ? [$sendNumber] : []);
        $data = [
            "success" => true,
            "data" => array_map(function ($n) use ($isAdmin) { return wc_public_number($n, $isAdmin); }, $list),
            "my_number_id" => $sendNumber ? $sendNumber["id"] : null,
            "assigned" => (bool)$myNumber,
            "default_number_id" => $defaultNumber ? $defaultNumber["id"] : null,
            "is_admin" => $isAdmin,
            "can_send" => $canSend()
        ];
        if ($isAdmin) {
            $data["assignments"] = wc_rows($db, "SELECT uid, user_name, number_id, assigned_by, updated_at FROM wac_number_users ORDER BY user_name");
            foreach ($data["assignments"] as &$row) {
                $row["number_id"] = (int)$row["number_id"];
            }
            unset($row);
        }
        wc_respond(200, $data);
    }

    // Add or change a number (Admin). The Phone number ID is checked with
    // Meta, which also gives the number and its verified business name.
    if ($action === "number_save") {
        if (!$isAdmin) {
            wc_respond(403, ["success" => false, "message" => "Only Admin can add or change WhatsApp numbers."]);
        }
        $id = (int)($input["id"] ?? 0);
        $label = wc_str($input, "label", 100);
        $phoneId = preg_replace('/\D/', '', wc_str($input, "phone_number_id", 64));
        $wabaId = preg_replace('/\D/', '', wc_str($input, "business_account_id", 64));
        $makeDefault = !empty($input["is_default"]);
        $active = !array_key_exists("active", $input) || !empty($input["active"]);

        if ($label === "" || $phoneId === "" || $wabaId === "") {
            wc_respond(400, ["success" => false, "message" => "Name, Phone number ID and WhatsApp Business Account ID are required (developers.facebook.com → your app → WhatsApp → API Setup)."]);
        }
        $existing = $id > 0 ? wac_find_number($db, $id) : null;
        if ($id > 0 && !$existing) {
            wc_respond(404, ["success" => false, "message" => "Number not found."]);
        }
        if ($existing && $existing["is_default"] && !$active) {
            wc_respond(400, ["success" => false, "message" => "The default number cannot be switched off. Make another number the default first."]);
        }
        $same = wc_rows($db, "SELECT id FROM wac_numbers WHERE phone_number_id = ? AND id <> ?", "si", [$phoneId, $id]);
        if ($same) {
            wc_respond(400, ["success" => false, "message" => "This Phone number ID is already added."]);
        }

        // Check it with Meta (same token as the other numbers).
        wac_use_number(["id" => $id, "phone_number_id" => $phoneId, "business_account_id" => $wabaId]);
        try {
            $phone = wac_graph_get($phoneId, ["fields" => "display_phone_number,verified_name"]);
        } catch (Throwable $e) {
            wc_respond(400, ["success" => false, "message" => "Meta did not accept this Phone number ID: " . $e->getMessage() . " Check the ID, and that the access token in wa_center_config.php has access to this number's WhatsApp account."]);
        }
        // The WhatsApp Business Account ID is what templates load from: check
        // it is the account this number belongs to.
        try {
            $wabaPhones = wac_graph_get($wabaId . "/phone_numbers", ["fields" => "id", "limit" => 100]);
        } catch (Throwable $e) {
            wc_respond(400, ["success" => false, "message" => "Meta did not accept the WhatsApp Business Account ID " . $wabaId . ": " . $e->getMessage()
                . " Copy the \"WhatsApp Business Account ID\" shown under the number in Meta (API Setup), not the App ID, Business portfolio ID or Phone number ID."
                . " If the ID is right, give the System User of the token access to this WhatsApp account (Business settings → Users → System users → Assign assets → WhatsApp accounts → Full control)."]);
        }
        $wabaPhoneIds = array_map(fn($row) => (string)($row["id"] ?? ""), $wabaPhones["data"] ?? []);
        if (!in_array($phoneId, $wabaPhoneIds, true)) {
            wc_respond(400, ["success" => false, "message" => "Phone number ID " . $phoneId . " is not in WhatsApp Business Account " . $wabaId
                . ". Copy both IDs from the same number in Meta (API Setup → choose the number in \"From\")."]);
        }

        $display = mb_substr((string)($phone["display_phone_number"] ?? ""), 0, 30);
        $verified = mb_substr((string)($phone["verified_name"] ?? ""), 0, 255);

        $isDefault = $makeDefault || ($existing && $existing["is_default"]) || !$defaultNumber ? 1 : 0;
        $activeValue = $active ? 1 : 0;
        if ($existing) {
            wc_exec($db, "
                UPDATE wac_numbers
                SET label = ?, phone_number_id = ?, business_account_id = ?, display_number = ?, verified_name = ?, is_default = ?, active = ?
                WHERE id = ?
            ", "sssssiii", [$label, $phoneId, $wabaId, $display, $verified, $isDefault, $activeValue, $id]);
        } else {
            $stmt = $db->prepare("
                INSERT INTO wac_numbers (label, phone_number_id, business_account_id, display_number, verified_name, is_default, active)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            ");
            $stmt->bind_param("sssssii", $label, $phoneId, $wabaId, $display, $verified, $isDefault, $activeValue);
            $stmt->execute();
            $id = $stmt->insert_id;
            $stmt->close();
        }
        if ($isDefault) {
            wc_exec($db, "UPDATE wac_numbers SET is_default = 0 WHERE id <> ?", "i", [$id]);
        }
        wc_respond(200, ["success" => true, "id" => $id, "display_number" => $display, "verified_name" => $verified]);
    }

    // Which number a user sends from (Admin). number_id 0 removes it: the
    // user then uses the default number.
    if ($action === "number_assign") {
        if (!$isAdmin) {
            wc_respond(403, ["success" => false, "message" => "Only Admin can assign WhatsApp numbers."]);
        }
        $uid = wc_str($input, "uid", 128);
        $userName = wc_str($input, "user_name", 255);
        $numberId = (int)($input["assign_number_id"] ?? 0);
        if ($uid === "") {
            wc_respond(400, ["success" => false, "message" => "Choose a user."]);
        }
        if ($numberId <= 0) {
            wc_exec($db, "DELETE FROM wac_number_users WHERE uid = ?", "s", [$uid]);
            wc_respond(200, ["success" => true]);
        }
        if (!wac_find_number($db, $numberId)) {
            wc_respond(404, ["success" => false, "message" => "Number not found."]);
        }
        wc_exec($db, "
            INSERT INTO wac_number_users (uid, user_name, number_id, assigned_by) VALUES (?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE user_name = VALUES(user_name), number_id = VALUES(number_id), assigned_by = VALUES(assigned_by)
        ", "ssis", [$uid, $userName, $numberId, $user["name"]]);
        wc_respond(200, ["success" => true]);
    }

    // -----------------------------------------------------------------
    if ($action === "templates") {
        $wabaId = wac_waba_id();

        $templates = [];
        $after = null;
        do {
            $query = ["fields" => "id,name,language,status,category,components,parameter_format,rejected_reason", "limit" => 100];
            if ($after) {
                $query["after"] = $after;
            }
            try {
                $page = wac_graph_get($wabaId . "/message_templates", $query);
            } catch (Throwable $e) {
                $current = wac_current_number();
                wc_respond(502, ["success" => false, "message" => $e->getMessage()
                    . " (WhatsApp Business Account ID " . $wabaId . " of " . ($current["label"] ?? "this number") . "). "
                    . ($isAdmin
                        ? "Admin: in WhatsApp Center → Numbers, edit this number and check its WhatsApp Business Account ID, and that the token's System User has access to that WhatsApp account."
                        : "Ask Admin to check this number in WhatsApp Center → Numbers.")]);
            }
            foreach ($page["data"] ?? [] as $template) {
                // all=1 (Templates tab): every status; otherwise approved only.
                if (empty($input["all"]) && ($template["status"] ?? "") !== "APPROVED") {
                    continue;
                }
                $header = null;
                $body = "";
                $footer = "";
                $buttons = [];
                foreach ($template["components"] ?? [] as $component) {
                    $type = strtoupper((string)($component["type"] ?? ""));
                    if ($type === "HEADER") {
                        $header = [
                            "format" => strtoupper((string)($component["format"] ?? "TEXT")),
                            "text" => (string)($component["text"] ?? "")
                        ];
                    } elseif ($type === "BODY") {
                        $body = (string)($component["text"] ?? "");
                    } elseif ($type === "FOOTER") {
                        $footer = (string)($component["text"] ?? "");
                    } elseif ($type === "BUTTONS") {
                        foreach ($component["buttons"] ?? [] as $button) {
                            $buttons[] = (string)($button["text"] ?? "");
                        }
                    }
                }
                preg_match_all('/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/', $body, $matches);
                $headerParams = $header && $header["format"] === "TEXT"
                    ? preg_match('/\{\{\s*[A-Za-z0-9_]+\s*\}\}/', $header["text"])
                    : 0;

                $templates[] = [
                    "id" => (string)($template["id"] ?? ""),
                    "status" => strtoupper((string)($template["status"] ?? "")),
                    "rejected_reason" => (string)($template["rejected_reason"] ?? ""),
                    "name" => $template["name"],
                    "language" => $template["language"],
                    "category" => strtolower((string)($template["category"] ?? "")),
                    "header" => $header,
                    "header_has_param" => (bool)$headerParams,
                    "body" => $body,
                    "footer" => $footer,
                    "buttons" => $buttons,
                    "params" => array_values(array_unique($matches[1]))
                ];
            }
            $after = $page["paging"]["cursors"]["after"] ?? null;
            if (empty($page["paging"]["next"])) {
                $after = null;
            }
        } while ($after);

        usort($templates, function ($a, $b) { return strcmp($a["name"], $b["name"]); });
        wc_respond(200, [
            "success" => true,
            "data" => $templates,
            "number" => $sendNumber ? wc_public_number($sendNumber, $isAdmin) : null
        ]);
    }

    // -----------------------------------------------------------------
    // Cards on the Messages tab. Without filters (page load): last 30 days.
    if ($action === "summary") {
        $filters = $input;
        $filters["from_date"] = wc_str($input, "from_date", 10) ?: date("Y-m-d", strtotime("-30 days"));
        $filters["to_date"] = wc_str($input, "to_date", 10) ?: date("Y-m-d");
        [$whereSql, $types, $params] = wc_message_filters($filters, false, $scopeId);
        $row = wc_rows($db, "
            SELECT
                COUNT(*) AS total,
                SUM(m.status <> 'failed') AS sent,
                SUM(m.delivered_at IS NOT NULL) AS delivered,
                SUM(m.read_at IS NOT NULL) AS seen,
                SUM(m.replied_at IS NOT NULL) AS replied,
                SUM(m.status = 'failed') AS failed,
                SUM(" . WC_IS_TEMPLATE . ") AS templates,
                SUM(NOT " . WC_IS_TEMPLATE . ") AS texts,
                SUM(m.purpose IN ('phone_app', 'other_app')) AS outside
            FROM wac_messages m
            WHERE " . $whereSql, $types, $params)[0];

        [$scopeSql, $scopeTypes, $scopeParams] = wc_scope("number_id", $scopeId);
        $unread = wc_rows($db, "SELECT COUNT(DISTINCT number_id, from_number) AS n FROM wac_incoming WHERE seen_by_staff = 0 AND " . $scopeSql, $scopeTypes, $scopeParams)[0]["n"];

        wc_respond(200, [
            "success" => true,
            "data" => array_map("intval", $row) + ["unread_chats" => (int)$unread],
            "can_send" => $canSend(),
            "is_admin" => $isAdmin
        ]);
    }

    // -----------------------------------------------------------------
    // Figures per business number (number cards on Messages and Inbox).
    // Admin: every number; everyone else: only their own number.
    // Same date range as the Messages tab (default: last 30 days).
    if ($action === "number_stats") {
        $from = wc_str($input, "from_date", 10);
        $to = wc_str($input, "to_date", 10);
        $from = preg_match('/^\d{4}-\d{2}-\d{2}$/', $from) ? $from : date("Y-m-d", strtotime("-30 days"));
        $to = preg_match('/^\d{4}-\d{2}-\d{2}$/', $to) ? $to : date("Y-m-d");
        $ownId = $isAdmin ? null : $scopeId;
        [$ownSql, $ownTypes, $ownParams] = wc_scope("number_id", $ownId);

        $stats = [];
        $rows = wc_rows($db, "
            SELECT number_id,
                   COUNT(*) AS total,
                   SUM(status <> 'failed') AS sent,
                   SUM(delivered_at IS NOT NULL) AS delivered,
                   SUM(read_at IS NOT NULL) AS seen,
                   SUM(replied_at IS NOT NULL) AS replied,
                   SUM(status = 'failed') AS failed
            FROM wac_messages
            WHERE created_at >= ? AND created_at <= ? AND " . $ownSql . "
            GROUP BY number_id
        ", "ss" . $ownTypes, array_merge([$from . " 00:00:00", $to . " 23:59:59"], $ownParams));
        foreach ($rows as $row) {
            $id = (int)$row["number_id"];
            unset($row["number_id"]);
            $stats[$id] = array_map("intval", $row) + ["unread_chats" => 0, "chats_today" => 0];
        }

        $empty = ["total" => 0, "sent" => 0, "delivered" => 0, "seen" => 0, "replied" => 0, "failed" => 0];
        $chatRows = wc_rows($db, "
            SELECT number_id,
                   COUNT(DISTINCT IF(seen_by_staff = 0, from_number, NULL)) AS unread_chats,
                   COUNT(DISTINCT IF(received_at >= CURDATE(), from_number, NULL)) AS chats_today
            FROM wac_incoming
            WHERE " . $ownSql . "
            GROUP BY number_id
        ", $ownTypes, $ownParams);
        foreach ($chatRows as $row) {
            $id = (int)$row["number_id"];
            $stats[$id] = ($stats[$id] ?? $empty + ["unread_chats" => 0, "chats_today" => 0]);
            $stats[$id]["unread_chats"] = (int)$row["unread_chats"];
            $stats[$id]["chats_today"] = (int)$row["chats_today"];
        }

        $data = [];
        foreach ($stats as $id => $values) {
            $data[] = ["number_id" => $id] + $values;
        }
        wc_respond(200, ["success" => true, "data" => $data, "from_date" => $from, "to_date" => $to]);
    }

    // -----------------------------------------------------------------
    // Template names used in sent messages, for the Messages tab filter.
    if ($action === "template_names") {
        [$scopeSql, $scopeTypes, $scopeParams] = wc_scope("number_id", $scopeId);
        $rows = wc_rows($db, "
            SELECT template_name AS name, COUNT(*) AS count, MAX(created_at) AS last_at
            FROM wac_messages
            WHERE COALESCE(template_name, '') <> '' AND " . $scopeSql . "
            GROUP BY template_name
            ORDER BY template_name
        ", $scopeTypes, $scopeParams);
        wc_respond(200, ["success" => true, "data" => $rows]);
    }

    // -----------------------------------------------------------------
    // "Check setup": why messages stay at "Sent". Meta accepted them, but
    // either they were not delivered, or the delivered / failed update
    // never reached wa_center_webhook.php. Each check: level ok / warn / error.
    // Checks the number being viewed (Admin "all": the default number).
    if ($action === "diagnose") {
        if (!$canSend()) {
            wc_respond(403, ["success" => false, "message" => "Only Admin or users with WhatsApp Center access can check the setup."]);
        }
        $config = wac_config();
        $checks = [];
        $add = function ($label, $level, $detail, $fix = "") use (&$checks) {
            $checks[] = ["label" => $label, "level" => $level, "detail" => $detail, "fix" => $fix];
        };

        $phoneId = wac_phone_id();
        try {
            $wabaId = wac_waba_id();
        } catch (Throwable $e) {
            $wabaId = "";
        }

        // 1) Settings file and this number.
        $missing = [];
        foreach (["access_token", "webhook_verify_token", "app_secret"] as $key) {
            if (trim((string)($config[$key] ?? "")) === "") {
                $missing[] = $key;
            }
        }
        if ($phoneId === "") {
            $missing[] = "phone_number_id";
        }
        if ($wabaId === "") {
            $missing[] = "business_account_id";
        }
        $add(
            "Settings (wa_center_config.php and WhatsApp Center → Numbers)",
            $missing ? (in_array("access_token", $missing) || in_array("phone_number_id", $missing) ? "error" : "warn") : "ok",
            $missing ? "Empty: " . implode(", ", $missing) : "All values filled in." . ($sendNumber ? " Checking number: " . $sendNumber["label"] . "." : "")
        );

        $healthText = function ($health) {
            $lines = [];
            foreach ($health["entities"] ?? [] as $entity) {
                foreach ($entity["errors"] ?? [] as $error) {
                    // 138xxx: WhatsApp voice calling (SIP) is not set up.
                    // Not needed for messages, so not shown.
                    if (preg_match('/^138\d{3}$/', (string)($error["error_code"] ?? ""))) {
                        continue;
                    }
                    $lines[] = ($entity["entity_type"] ?? "") . ": " . ($error["error_description"] ?? "") .
                        (!empty($error["possible_solution"]) ? " → " . $error["possible_solution"] : "") .
                        (isset($error["error_code"]) ? " (code " . $error["error_code"] . ")" : "");
                }
            }
            return implode("\n", $lines);
        };

        // 2) Business phone number.
        if ($phoneId !== "" && wac_is_configured()) {
            try {
                $phone = wac_graph_get($phoneId, [
                    "fields" => "display_phone_number,verified_name,status,quality_rating,code_verification_status,name_status,platform_type,account_mode,messaging_limit_tier,health_status"
                ]);
                $problems = [];
                if (($phone["status"] ?? "") !== "" && strtoupper($phone["status"]) !== "CONNECTED") {
                    $problems[] = "Status is " . $phone["status"] . " (must be CONNECTED). Register the number in WhatsApp Manager → Phone numbers.";
                }
                if (strtoupper((string)($phone["account_mode"] ?? "")) === "SANDBOX") {
                    $problems[] = "This is Meta's TEST number: it only delivers to the 5 numbers added under API Setup → \"To\". Add your real business number and use its Phone number ID.";
                }
                if (($phone["platform_type"] ?? "") !== "" && strtoupper($phone["platform_type"]) !== "CLOUD_API") {
                    $problems[] = "Platform is " . $phone["platform_type"] . " (must be CLOUD_API).";
                }
                if (in_array(strtoupper((string)($phone["quality_rating"] ?? "")), ["RED", "FLAGGED"], true)) {
                    $problems[] = "Quality rating is " . $phone["quality_rating"] . ": Meta is limiting this number.";
                }
                $health = $phone["health_status"] ?? [];
                $blocked = strtoupper((string)($health["can_send_message"] ?? "")) === "BLOCKED";
                $healthLines = $healthText($health);
                $limited = strtoupper((string)($health["can_send_message"] ?? "")) === "LIMITED" && $healthLines !== "";
                if ($healthLines !== "") {
                    $problems[] = $healthLines;
                }
                $add(
                    "Business number " . ($phone["display_phone_number"] ?? $phoneId) . (!empty($phone["verified_name"]) ? " (" . $phone["verified_name"] . ")" : ""),
                    $blocked || ($problems && !$limited) ? "error" : ($limited ? "warn" : "ok"),
                    $problems ? implode("\n", $problems) : "Connected, " . ($phone["account_mode"] ?? "LIVE") .
                        ", quality " . ($phone["quality_rating"] ?? "-") .
                        ", limit " . ($phone["messaging_limit_tier"] ?? "-") . "."
                );
            } catch (Throwable $e) {
                $add("Business number", "error", $e->getMessage() . "\nThe access token may be expired (the 24-hour test token) or the Phone number ID is wrong.");
            }
        }

        if ($wabaId !== "" && wac_is_configured()) {
            // 3) WhatsApp account: payment method, review, health.
            try {
                $waba = wac_graph_get($wabaId, ["fields" => "name,account_review_status,health_status"]);
                $problems = [];
                if (($waba["account_review_status"] ?? "") !== "" && strtoupper($waba["account_review_status"]) !== "APPROVED") {
                    $problems[] = "Account review: " . $waba["account_review_status"];
                }
                $healthLines = $healthText($waba["health_status"] ?? []);
                if ($healthLines !== "") {
                    $problems[] = $healthLines;
                }
                $can = strtoupper((string)($waba["health_status"]["can_send_message"] ?? ""));
                $add(
                    "WhatsApp Business Account " . ($waba["name"] ?? $wabaId),
                    $can === "BLOCKED" ? "error" : ($problems ? "warn" : "ok"),
                    $problems ? implode("\n", $problems) : "Approved and able to send (payment method and business checks OK)."
                );
            } catch (Throwable $e) {
                $add("WhatsApp Business Account", "warn", $e->getMessage());
            }

            // 4) Is the app subscribed to this account's updates? Without
            //    this, Meta never calls the webhook and every message stays
            //    at "Sent", even a failed one.
            try {
                $subscribed = wac_graph_get($wabaId . "/subscribed_apps");
                $apps = [];
                foreach ($subscribed["data"] ?? [] as $app) {
                    $apps[] = (string)($app["whatsapp_business_api_data"]["name"] ?? ($app["name"] ?? ($app["whatsapp_business_api_data"]["id"] ?? "app")));
                }
                $add(
                    "App subscribed to this account's updates",
                    $apps ? "ok" : "error",
                    $apps ? "Subscribed: " . implode(", ", $apps) . "."
                        : "No app is subscribed, so Meta sends no delivered / seen / failed updates and no customer replies. Press \"Connect webhook\".",
                    $apps ? "" : "subscribe"
                );
            } catch (Throwable $e) {
                $add("App subscribed to this account's updates", "warn", $e->getMessage());
            }
        }

        // 5) Has Meta called the webhook? (one webhook for every number)
        $log = wc_rows($db, "
            SELECT
                COUNT(*) AS total,
                MAX(received_at) AS last_any,
                MAX(IF(result = 'ok', received_at, NULL)) AS last_ok,
                SUM(result = 'bad_signature' AND received_at >= NOW() - INTERVAL 1 DAY) AS bad_day,
                SUM(result = 'ok' AND received_at >= NOW() - INTERVAL 1 DAY) AS ok_day
            FROM wac_webhook_log
        ")[0];
        if ((int)$log["total"] === 0) {
            $add(
                "Webhook calls from Meta",
                "error",
                "Meta has not called wa_center_webhook.php since this check was added.\n" .
                "In developers.facebook.com → your app → WhatsApp → Configuration → Webhook, the Callback URL must be\n" .
                "https://<your domain>/serverphp/wa_center_webhook.php, the Verify token must match webhook_verify_token, and the \"messages\" field must be Subscribed. The app must be Live, not in Development."
            );
        } elseif ((int)$log["bad_day"] > 0 && (int)$log["ok_day"] === 0) {
            $add(
                "Webhook calls from Meta",
                "error",
                $log["bad_day"] . " calls in the last 24 hours were rejected because the signature did not match. " .
                "app_secret in wa_center_config.php is wrong: copy it again from App settings → Basic → App secret."
            );
        } else {
            $add(
                "Webhook calls from Meta",
                (int)$log["bad_day"] > 0 ? "warn" : "ok",
                "Last call " . $log["last_any"] . ($log["last_ok"] ? ", last accepted " . $log["last_ok"] : "") .
                ". Last 24 h: " . (int)$log["ok_day"] . " accepted, " . (int)$log["bad_day"] . " rejected."
            );
        }

        // 6) Messages sent outside this web app (phone app / other apps).
        $numberId = (int)wac_current_number_id();
        $outside = wc_rows($db, "
            SELECT SUM(purpose = 'phone_app') AS phone, SUM(purpose = 'other_app') AS other, MAX(created_at) AS last_at
            FROM wac_messages
            WHERE purpose IN ('phone_app', 'other_app') AND number_id = ?
        ", "i", [$numberId])[0];
        $add(
            "Messages sent outside this web app",
            ((int)$outside["phone"] + (int)$outside["other"]) > 0 ? "ok" : "warn",
            ((int)$outside["phone"] + (int)$outside["other"]) > 0
                ? (int)$outside["phone"] . " from the phone app, " . (int)$outside["other"] . " from other apps. Last " . $outside["last_at"] . "."
                : "None listed yet. For messages typed in the WhatsApp Business app on the phone, subscribe the \"smb_message_echoes\" webhook field (app → WhatsApp → Configuration). " .
                  "Messages from other apps appear once Meta sends their delivery updates. Messages sent before this was set up cannot be fetched."
        );

        $recentLog = wc_rows($db, "SELECT result, statuses, incoming, matched, note, received_at FROM wac_webhook_log ORDER BY id DESC LIMIT 15");

        // 7) Messages stuck at "Sent".
        $stuck = wc_rows($db, "
            SELECT COUNT(*) AS n, MIN(created_at) AS oldest
            FROM wac_messages
            WHERE status = 'sent' AND delivered_at IS NULL AND created_at < NOW() - INTERVAL 10 MINUTE
              AND created_at >= NOW() - INTERVAL 30 DAY AND number_id = ?
        ", "i", [$numberId])[0];
        $add(
            "Messages stuck at \"Sent\" (older than 10 minutes)",
            (int)$stuck["n"] > 0 ? "warn" : "ok",
            (int)$stuck["n"] > 0
                ? $stuck["n"] . " message(s), oldest " . $stuck["oldest"] . ". Meta accepted them but no delivered / failed update arrived. Fix the red items above; updates for new messages will then come in. Old ones stay at \"Sent\"."
                : "None."
        );

        wc_respond(200, [
            "success" => true,
            "checks" => $checks,
            "webhook_log" => $recentLog,
            "is_admin" => $isAdmin
        ]);
    }

    // Subscribes the app to the WhatsApp account of the number being
    // viewed, so Meta sends status updates and replies to the webhook (Admin only).
    if ($action === "webhook_subscribe") {
        if (!$isAdmin) {
            wc_respond(403, ["success" => false, "message" => "Only Admin can connect the webhook."]);
        }
        $result = wac_graph_call("POST", wac_graph_url(wac_waba_id() . "/subscribed_apps"));
        wc_respond(200, [
            "success" => !empty($result["success"]),
            "message" => !empty($result["success"]) ? "Webhook connected. Send a new test message to check." : "Meta did not confirm the subscription."
        ]);
    }

    // -----------------------------------------------------------------
    if ($action === "messages") {
        [$whereSql, $types, $params] = wc_message_filters($input, true, $scopeId);

        $limit = max(1, min(5000, (int)($input["limit"] ?? 1000)));
        $rows = wc_rows($db, "
            SELECT m.id, m.number_id, m.purpose, m.to_number, m.customer_name, m.template_name, m.category,
                   m.campaign_id, c.name AS campaign_name, m.reference, m.message,
                   m.status, m.error, m.sent_by, m.created_at,
                   m.delivered_at, m.read_at, m.replied_at, m.failed_at, m.reply_text,
                   " . WC_IS_TEMPLATE . " AS is_template
            FROM wac_messages m
            LEFT JOIN wac_campaigns c ON c.id = m.campaign_id
            WHERE " . $whereSql . "
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT " . $limit, $types, $params);

        foreach ($rows as &$row) {
            $row["is_template"] = (bool)$row["is_template"];
            $row["number_id"] = $row["number_id"] === null ? null : (int)$row["number_id"];
        }
        unset($row);

        wc_respond(200, ["success" => true, "data" => $rows]);
    }

    // -----------------------------------------------------------------
    if ($action === "campaigns") {
        [$scopeSql, $scopeTypes, $scopeParams] = wc_scope("c.number_id", $scopeId);
        $rows = wc_rows($db, "
            SELECT c.id, c.number_id, c.name, c.template_name, c.language, c.category, c.total, c.sent_by, c.created_at,
                   COUNT(m.id) AS attempted,
                   SUM(m.status <> 'failed') AS sent,
                   SUM(m.delivered_at IS NOT NULL) AS delivered,
                   SUM(m.read_at IS NOT NULL) AS seen,
                   SUM(m.replied_at IS NOT NULL) AS replied,
                   SUM(m.status = 'failed') AS failed
            FROM wac_campaigns c
            LEFT JOIN wac_messages m ON m.campaign_id = c.id
            WHERE " . $scopeSql . "
            GROUP BY c.id
            ORDER BY c.created_at DESC
            LIMIT 500
        ", $scopeTypes, $scopeParams);
        wc_respond(200, ["success" => true, "data" => $rows]);
    }

    // -----------------------------------------------------------------
    if ($action === "inbox") {
        // Every customer we messaged or that messaged us, newest activity
        // first. One row per customer AND business number: the same
        // customer on two numbers is two conversations.
        [$inSql, $inTypes, $inParams] = wc_scope("number_id", $scopeId);
        $rows = wc_rows($db, "
            SELECT t.number_id, t.number,
                   MAX(t.at) AS last_at,
                   SUBSTRING_INDEX(GROUP_CONCAT(t.preview ORDER BY t.at DESC SEPARATOR '|~|'), '|~|', 1) AS last_text,
                   SUBSTRING_INDEX(GROUP_CONCAT(t.direction ORDER BY t.at DESC), ',', 1) AS last_direction,
                   MAX(t.name) AS name,
                   SUM(t.unseen) AS unseen,
                   MAX(IF(t.direction = 'in', t.at, NULL)) AS last_in_at
            FROM (
                SELECT number_id, from_number AS number, received_at AS at, 'in' AS direction,
                       COALESCE(NULLIF(body, ''), CONCAT('[', type, ']')) AS preview,
                       profile_name AS name, (seen_by_staff = 0) AS unseen
                FROM wac_incoming
                WHERE " . $inSql . "
                UNION ALL
                SELECT number_id, to_number, created_at, 'out',
                       COALESCE(NULLIF(template_name, ''), NULLIF(LEFT(message, 200), ''), purpose),
                       customer_name, 0
                FROM wac_messages
                WHERE created_at >= NOW() - INTERVAL 90 DAY AND " . $inSql . "
            ) t
            GROUP BY t.number_id, t.number
            ORDER BY (SUM(t.unseen) > 0) DESC, last_at DESC
            LIMIT 500
        ", $inTypes . $inTypes, array_merge($inParams, $inParams));
        foreach ($rows as &$row) {
            $row["number_id"] = $row["number_id"] === null ? null : (int)$row["number_id"];
            $row["unseen"] = (int)$row["unseen"];
            $row["can_reply"] = $row["last_in_at"] && strtotime($row["last_in_at"]) > time() - 24 * 3600;
        }
        unset($row);
        wc_respond(200, ["success" => true, "data" => $rows]);
    }

    // -----------------------------------------------------------------
    if ($action === "thread") {
        $number = wac_normalize_number(wc_str($input, "number", 30));
        if ($number === "") {
            wc_respond(400, ["success" => false, "message" => "Invalid number."]);
        }
        [$scopeSql, $scopeTypes, $scopeParams] = wc_scope("number_id", $scopeId);
        $rows = wc_rows($db, "
            SELECT * FROM (
                SELECT CONCAT('in-', id) AS id, number_id, 'in' AS direction, received_at AS at, type,
                       body AS text, NULL AS template_name, NULL AS status, NULL AS error,
                       NULL AS sent_by, NULL AS delivered_at, NULL AS read_at
                FROM wac_incoming WHERE from_number = ? AND " . $scopeSql . "
                UNION ALL
                SELECT CONCAT('out-', id), number_id, 'out', created_at, purpose,
                       message, template_name, status, error,
                       sent_by, delivered_at, read_at
                FROM wac_messages WHERE to_number = ? AND " . $scopeSql . "
            ) t
            ORDER BY at ASC
            LIMIT 1000
        ", "s" . $scopeTypes . "s" . $scopeTypes, array_merge([$number], $scopeParams, [$number], $scopeParams));

        $lastIn = wc_rows($db, "SELECT MAX(received_at) AS at FROM wac_incoming WHERE from_number = ? AND " . $scopeSql, "s" . $scopeTypes, array_merge([$number], $scopeParams))[0]["at"];
        $optedOut = (bool)wc_rows($db, "SELECT 1 FROM wac_optout WHERE number = ?", "s", [$number]);

        wc_respond(200, [
            "success" => true,
            "data" => $rows,
            "can_reply" => $lastIn && strtotime($lastIn) > time() - 24 * 3600,
            "opted_out" => $optedOut
        ]);
    }

    // =================================================================
    // Everything below sends or changes something, from $sendNumber.
    // =================================================================
    if (!in_array($action, ["campaign", "send_template", "reply", "mark_seen", "optout", "optin", "template_create", "template_sample", "template_delete"], true)) {
        wc_respond(400, ["success" => false, "message" => "Invalid action."]);
    }
    if (!$canSend()) {
        wc_respond(403, ["success" => false, "message" => "You don't have permission to send WhatsApp messages. Ask Admin to assign you a WhatsApp number or give you \"WhatsApp Center\" page access."]);
    }
    if (!$sendNumber && !in_array($action, ["optout", "optin"], true)) {
        wc_respond(503, ["success" => false, "message" => "No WhatsApp number is set up. Admin: add one in WhatsApp Center → Numbers."]);
    }
    if ($sendNumber && !$sendNumber["active"] && in_array($action, ["campaign", "send_template", "reply"], true)) {
        wc_respond(400, ["success" => false, "message" => "The number \"" . $sendNumber["label"] . "\" is switched off. Admin can switch it on in WhatsApp Center → Numbers."]);
    }
    $sendNumberId = $sendNumber ? (int)$sendNumber["id"] : null;
    $log = ["sent_by" => $user["name"], "sent_by_uid" => $user["uid"], "number_id" => $sendNumberId];

    // -----------------------------------------------------------------
    // TEMPLATES: sample file for an image/document/video header
    // -----------------------------------------------------------------
    if ($action === "template_sample") {
        $file = $_FILES["file"] ?? null;
        if (!$file || $file["error"] !== UPLOAD_ERR_OK) {
            wc_respond(400, ["success" => false, "message" => "Choose a file (upload_max_filesize is " . ini_get("upload_max_filesize") . ")."]);
        }
        $allowed = [
            "IMAGE" => ["image/jpeg" => 5, "image/png" => 5],
            "VIDEO" => ["video/mp4" => 16, "video/3gpp" => 16],
            "DOCUMENT" => ["application/pdf" => 100]
        ];
        $format = strtoupper(wc_str($input, "format", 20));
        $mime = function_exists("mime_content_type") ? (string)mime_content_type($file["tmp_name"]) : (string)$file["type"];
        if (!isset($allowed[$format][$mime])) {
            wc_respond(400, ["success" => false, "message" => "For a " . strtolower($format) . " header use: " . implode(", ", array_keys($allowed[$format] ?? [])) . " (this file is " . $mime . ")."]);
        }
        if ($file["size"] > $allowed[$format][$mime] * 1024 * 1024) {
            wc_respond(400, ["success" => false, "message" => "File too large: at most " . $allowed[$format][$mime] . " MB."]);
        }
        $handle = wac_upload_template_sample($file["tmp_name"], $mime, preg_replace('/[^A-Za-z0-9_.-]+/', '_', (string)$file["name"]));
        wc_respond(200, ["success" => true, "handle" => $handle]);
    }

    // -----------------------------------------------------------------
    // TEMPLATES: create (sent to Meta for review, in the number's account)
    // -----------------------------------------------------------------
    if ($action === "template_create") {
        $name = strtolower(wc_str($input, "name", 512));
        $language = wc_str($input, "language", 20) ?: "en";
        $category = strtoupper(wc_str($input, "category", 30));
        $body = trim((string)($input["body"] ?? ""));
        $footer = trim((string)($input["footer"] ?? ""));
        $header = is_array($input["header"] ?? null) ? $input["header"] : [];
        $buttons = is_array($input["buttons"] ?? null) ? $input["buttons"] : [];
        $bodyExamples = array_values((array)($input["body_examples"] ?? []));

        $errors = [];
        if (!preg_match('/^[a-z0-9_]{1,512}$/', $name)) {
            $errors[] = "Name: only small letters, numbers and _ (e.g. diwali_offer_2026).";
        }
        if (!in_array($category, ["MARKETING", "UTILITY"], true)) {
            $errors[] = "Choose Marketing or Utility.";
        }
        if ($body === "" || mb_strlen($body) > 1024) {
            $errors[] = "Body is required (at most 1024 characters).";
        }
        if (mb_strlen($footer) > 60) {
            $errors[] = "Footer: at most 60 characters.";
        }

        // {{1}}, {{2}}, ... must be numbered from 1 without gaps, and each
        // needs a sample value.
        preg_match_all('/\{\{\s*(\d+)\s*\}\}/', $body, $m);
        $numbers = array_values(array_unique(array_map("intval", $m[1])));
        sort($numbers);
        if ($numbers && $numbers !== range(1, count($numbers))) {
            $errors[] = "Variables must be {{1}}, {{2}}, {{3}} ... without gaps.";
        }
        if (preg_match('/^\s*\{\{|\}\}\s*$/', $body)) {
            $errors[] = "The body cannot start or end with a variable. Add some text before/after it.";
        }
        foreach ($numbers as $n) {
            if (trim((string)($bodyExamples[$n - 1] ?? "")) === "") {
                $errors[] = "Give a sample value for {{" . $n . "}}.";
            }
        }

        $components = [];
        $headerFormat = strtoupper((string)($header["format"] ?? "NONE"));
        if ($headerFormat === "TEXT") {
            $headerText = trim((string)($header["text"] ?? ""));
            if ($headerText === "" || mb_strlen($headerText) > 60) {
                $errors[] = "Header text is required (at most 60 characters).";
            }
            $component = ["type" => "HEADER", "format" => "TEXT", "text" => $headerText];
            if (preg_match('/\{\{\s*1\s*\}\}/', $headerText)) {
                $sample = trim((string)($header["example"] ?? ""));
                if ($sample === "") {
                    $errors[] = "Give a sample value for the header {{1}}.";
                }
                $component["example"] = ["header_text" => [$sample]];
            } elseif (preg_match('/\{\{/', $headerText)) {
                $errors[] = "The header can only have one variable: {{1}}.";
            }
            $components[] = $component;
        } elseif (in_array($headerFormat, ["IMAGE", "DOCUMENT", "VIDEO"], true)) {
            $handle = trim((string)($header["handle"] ?? ""));
            if ($handle === "") {
                $errors[] = "Upload a sample " . strtolower($headerFormat) . " for the header.";
            }
            $components[] = ["type" => "HEADER", "format" => $headerFormat, "example" => ["header_handle" => [$handle]]];
        }

        $bodyComponent = ["type" => "BODY", "text" => $body];
        if ($numbers) {
            $bodyComponent["example"] = ["body_text" => [array_map(function ($n) use ($bodyExamples) {
                return trim((string)($bodyExamples[$n - 1] ?? ""));
            }, $numbers)]];
        }
        $components[] = $bodyComponent;

        if ($footer !== "") {
            $components[] = ["type" => "FOOTER", "text" => $footer];
        }

        $buttonList = [];
        foreach (array_slice($buttons, 0, 10) as $button) {
            $type = strtoupper((string)($button["type"] ?? ""));
            $text = mb_substr(trim((string)($button["text"] ?? "")), 0, 25);
            if ($text === "") {
                $errors[] = "Every button needs a text.";
                continue;
            }
            if ($type === "QUICK_REPLY") {
                $buttonList[] = ["type" => "QUICK_REPLY", "text" => $text];
            } elseif ($type === "URL") {
                $url = trim((string)($button["url"] ?? ""));
                if (!preg_match('#^https?://#i', $url) || strpos($url, "{{") !== false) {
                    $errors[] = "Website button: a full link like https://everestagencies.in (no variables).";
                }
                $buttonList[] = ["type" => "URL", "text" => $text, "url" => $url];
            } elseif ($type === "PHONE_NUMBER") {
                $phone = preg_replace('/[^\d+]/', '', (string)($button["phone_number"] ?? ""));
                if (strlen(preg_replace('/\D/', '', $phone)) < 10) {
                    $errors[] = "Call button: a phone number with country code, e.g. +919876543210.";
                }
                if ($phone !== "" && $phone[0] !== "+") {
                    $phone = "+" . (strlen($phone) === 10 ? "91" . $phone : $phone);
                }
                $buttonList[] = ["type" => "PHONE_NUMBER", "text" => $text, "phone_number" => $phone];
            }
        }
        if ($buttonList) {
            $components[] = ["type" => "BUTTONS", "buttons" => $buttonList];
        }

        if ($errors) {
            wc_respond(400, ["success" => false, "message" => implode(" ", $errors)]);
        }

        $result = wac_create_template([
            "name" => $name,
            "language" => $language,
            "category" => $category,
            "components" => $components
        ]);

        wc_respond(200, [
            "success" => true,
            "id" => (string)($result["id"] ?? ""),
            "status" => (string)($result["status"] ?? "PENDING"),
            "category" => (string)($result["category"] ?? $category)
        ]);
    }

    // -----------------------------------------------------------------
    // TEMPLATES: delete (Admin only)
    // -----------------------------------------------------------------
    if ($action === "template_delete") {
        if (!$isAdmin) {
            wc_respond(403, ["success" => false, "message" => "Only Admin can delete templates."]);
        }
        $name = strtolower(wc_str($input, "name", 512));
        if (!preg_match('/^[a-z0-9_]{1,512}$/', $name)) {
            wc_respond(400, ["success" => false, "message" => "Invalid template name."]);
        }
        wac_delete_template($name);
        wc_respond(200, ["success" => true]);
    }

    // -----------------------------------------------------------------
    if ($action === "campaign") {
        if (!wac_is_configured()) {
            wc_respond(503, ["success" => false, "message" => "WhatsApp API is not set up."]);
        }

        $templateName = wc_str($input, "template_name");
        $language = wc_str($input, "language", 20) ?: "en";
        $category = strtolower(wc_str($input, "category", 30));
        $name = wc_str($input, "name") ?: ($templateName . " " . date("d-m-Y H:i"));
        $paramNames = array_values(array_filter((array)($input["param_names"] ?? []), "is_string"));
        $paramValues = (array)($input["params"] ?? []);
        $headerFormat = strtoupper(wc_str($input, "header_format", 20));
        $headerValue = wc_str($input, "header_value", 1000);
        $recipients = (array)($input["recipients"] ?? []);

        if ($templateName === "") {
            wc_respond(400, ["success" => false, "message" => "Choose a template."]);
        }
        if (!$recipients) {
            wc_respond(400, ["success" => false, "message" => "Add at least one mobile number."]);
        }
        if (count($recipients) > 200) {
            wc_respond(400, ["success" => false, "message" => "Send at most 200 numbers per request."]);
        }

        $header = null;
        if (in_array($headerFormat, ["IMAGE", "DOCUMENT", "VIDEO"], true)) {
            if (!preg_match('#^https://#i', $headerValue)) {
                wc_respond(400, ["success" => false, "message" => "This template needs a public https link to the " . strtolower($headerFormat) . "."]);
            }
            $key = strtolower($headerFormat);
            $header = ["type" => $key, $key => ["link" => $headerValue]];
        }

        $optedOut = [];
        foreach (wc_rows($db, "SELECT number FROM wac_optout") as $row) {
            $optedOut[$row["number"]] = true;
        }

        // The page sends big lists in batches; the first batch creates the
        // campaign, later batches pass its campaign_id.
        $campaignId = (int)($input["campaign_id"] ?? 0);
        if ($campaignId > 0) {
            $existing = wc_rows($db, "SELECT name, number_id FROM wac_campaigns WHERE id = ?", "i", [$campaignId]);
            if (!$existing) {
                wc_respond(400, ["success" => false, "message" => "Campaign not found."]);
            }
            if ((int)$existing[0]["number_id"] !== $sendNumberId) {
                wc_respond(400, ["success" => false, "message" => "This campaign was started from another WhatsApp number."]);
            }
            $name = $existing[0]["name"];
        } else {
            $insert = $db->prepare("
                INSERT INTO wac_campaigns (name, template_name, language, category, total, sent_by, sent_by_uid, number_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ");
            $total = max(count($recipients), (int)($input["total"] ?? 0));
            $insert->bind_param("ssssissi", $name, $templateName, $language, $category, $total, $user["name"], $user["uid"], $sendNumberId);
            $insert->execute();
            $campaignId = $insert->insert_id;
            $insert->close();
        }

        // {name} in a value is replaced with the customer's name;
        // {col:xyz} with the "xyz" column of the uploaded sheet.
        $fill = function (string $value, array $recipient) {
            $value = str_replace("{name}", (string)($recipient["name"] ?? "") ?: "Customer", $value);
            return preg_replace_callback('/\{col:([^}]+)\}/', function ($m) use ($recipient) {
                return (string)($recipient["extra"][trim($m[1])] ?? "");
            }, $value);
        };

        $results = ["sent" => 0, "failed" => 0, "skipped" => 0, "opted_out" => 0, "errors" => []];
        $seen = [];

        foreach ($recipients as $recipient) {
            $recipient = is_array($recipient) ? $recipient : ["mobile" => (string)$recipient];
            $number = wac_normalize_number((string)($recipient["mobile"] ?? ""));
            $customer = mb_substr(trim((string)($recipient["name"] ?? "")), 0, 255);

            if ($number === "" || isset($seen[$number])) {
                $results["skipped"]++;
                continue;
            }
            $seen[$number] = true;

            if ($category === "marketing" && isset($optedOut[$number])) {
                $results["opted_out"]++;
                continue;
            }

            $bodyParams = wc_body_params($paramNames, $paramValues, function ($value) use ($fill, $recipient) {
                return $fill($value, $recipient);
            });
            $rowHeader = $header;
            if ($headerFormat === "TEXT" && $headerValue !== "") {
                $rowHeader = ["type" => "text", "text" => $fill($headerValue, $recipient)];
            }

            try {
                wac_send_logged($log + [
                    "purpose" => "campaign",
                    "to_number" => $number,
                    "template_name" => $templateName,
                    "category" => $category,
                    "campaign_id" => $campaignId,
                    "customer_name" => $customer,
                    "reference" => $name,
                    "message" => implode(" | ", array_values($bodyParams))
                ], function () use ($number, $templateName, $language, $bodyParams, $rowHeader) {
                    return wac_send_template($number, $templateName, $language, $bodyParams, $rowHeader);
                });
                $results["sent"]++;
            } catch (Throwable $e) {
                $results["failed"]++;
                if (count($results["errors"]) < 20) {
                    $results["errors"][] = $number . ": " . $e->getMessage();
                }
                // Wrong template/parameters fail for everyone: stop early.
                if ($results["sent"] === 0 && $results["failed"] >= 3) {
                    $results["errors"][] = "Stopped after 3 failures in a row. Check the template and its values.";
                    break;
                }
            }
        }

        wc_respond(200, ["success" => true, "campaign_id" => $campaignId] + $results);
    }

    // -----------------------------------------------------------------
    // One approved template to one customer (Solar New Leads and other
    // pages). Same values as "campaign", for a single number.
    // -----------------------------------------------------------------
    if ($action === "send_template") {
        if (!wac_is_configured()) {
            wc_respond(503, ["success" => false, "message" => "WhatsApp API is not set up."]);
        }
        $number = wac_normalize_number(wc_str($input, "to", 30));
        $templateName = wc_str($input, "template_name");
        $language = wc_str($input, "language", 20) ?: "en";
        $category = strtolower(wc_str($input, "category", 30));
        $paramNames = array_values(array_filter((array)($input["param_names"] ?? []), "is_string"));
        $paramValues = (array)($input["params"] ?? []);
        $headerFormat = strtoupper(wc_str($input, "header_format", 20));
        $headerValue = wc_str($input, "header_value", 1000);
        $headerFileName = wc_str($input, "header_filename", 200);
        $customer = wc_str($input, "customer_name");
        $reference = wc_str($input, "reference");
        $purpose = strtolower(wc_str($input, "purpose", 30));
        if (!preg_match('/^[a-z_]{1,30}$/', $purpose) || in_array($purpose, ["campaign", "reply", "phone_app", "other_app", "password_link", "alert"], true)) {
            $purpose = "template";
        }

        if ($number === "") {
            wc_respond(400, ["success" => false, "message" => "Invalid mobile number."]);
        }
        if ($templateName === "") {
            wc_respond(400, ["success" => false, "message" => "Choose a template."]);
        }
        if ($category === "marketing" && wc_rows($db, "SELECT 1 FROM wac_optout WHERE number = ?", "s", [$number])) {
            wc_respond(400, ["success" => false, "message" => "This customer asked not to get marketing messages (opted out)."]);
        }

        $header = null;
        if (in_array($headerFormat, ["IMAGE", "DOCUMENT", "VIDEO"], true)) {
            if (!preg_match('#^https://#i', $headerValue)) {
                wc_respond(400, ["success" => false, "message" => "This template needs a public https link to the " . strtolower($headerFormat) . "."]);
            }
            $key = strtolower($headerFormat);
            $header = ["type" => $key, $key => ["link" => $headerValue]];
            if ($key === "document" && $headerFileName !== "") {
                $header["document"]["filename"] = $headerFileName;
            }
        } elseif ($headerFormat === "TEXT" && $headerValue !== "") {
            $header = ["type" => "text", "text" => $headerValue];
        }

        $bodyParams = wc_body_params($paramNames, $paramValues, function ($value) { return $value; });

        $messageId = wac_send_logged($log + [
            "purpose" => $purpose,
            "to_number" => $number,
            "template_name" => $templateName,
            "category" => $category,
            "customer_name" => $customer,
            "reference" => $reference,
            "message" => implode(" | ", array_values($bodyParams))
        ], function () use ($number, $templateName, $language, $bodyParams, $header) {
            return wac_send_template($number, $templateName, $language, $bodyParams, $header);
        });

        wc_respond(200, [
            "success" => true,
            "message_id" => $messageId,
            "number" => wc_public_number($sendNumber, $isAdmin)
        ]);
    }

    // -----------------------------------------------------------------
    if ($action === "reply") {
        $number = wac_normalize_number(wc_str($input, "number", 30));
        $text = trim(mb_substr((string)($input["text"] ?? ""), 0, 4096));
        if ($number === "" || $text === "") {
            wc_respond(400, ["success" => false, "message" => "Number and message are required."]);
        }
        // The 24-hour window counts per business number.
        $lastIn = wc_rows($db, "SELECT MAX(received_at) AS at FROM wac_incoming WHERE from_number = ? AND number_id = ?", "si", [$number, $sendNumberId])[0]["at"];
        if (!$lastIn || strtotime($lastIn) <= time() - 24 * 3600) {
            wc_respond(400, ["success" => false, "message" => "The customer hasn't messaged this number in the last 24 hours, so WhatsApp only allows an approved template. Use Send Campaign with this number."]);
        }

        $id = wac_send_logged($log + [
            "purpose" => "reply",
            "to_number" => $number,
            "category" => "service",
            "message" => $text
        ], function () use ($number, $text) {
            return wac_send_text($number, $text);
        });

        wc_respond(200, ["success" => true, "message_id" => $id]);
    }

    // -----------------------------------------------------------------
    if ($action === "mark_seen") {
        $number = wac_normalize_number(wc_str($input, "number", 30));
        $latest = wc_rows($db, "
            SELECT wa_message_id FROM wac_incoming
            WHERE from_number = ? AND number_id = ? AND seen_by_staff = 0
            ORDER BY received_at DESC LIMIT 1
        ", "si", [$number, $sendNumberId]);

        wc_exec($db, "UPDATE wac_incoming SET seen_by_staff = 1 WHERE from_number = ? AND number_id = ?", "si", [$number, $sendNumberId]);

        // Blue ticks for the customer (marks earlier messages read too).
        if ($latest && wac_is_configured()) {
            try {
                wac_mark_incoming_read($latest[0]["wa_message_id"]);
            } catch (Throwable $e) {
                error_log("WhatsApp mark read error: " . $e->getMessage());
            }
        }
        wc_respond(200, ["success" => true]);
    }

    // -----------------------------------------------------------------
    // The opt-out list is shared: a customer who sent STOP to one number
    // gets no marketing from any number.
    if ($action === "optout" || $action === "optin") {
        $number = wac_normalize_number(wc_str($input, "number", 30));
        if ($number === "") {
            wc_respond(400, ["success" => false, "message" => "Invalid number."]);
        }
        if ($action === "optout") {
            $reason = "Added by " . $user["name"];
            wc_exec($db, "INSERT IGNORE INTO wac_optout (number, reason) VALUES (?, ?)", "ss", [$number, $reason]);
        } else {
            wc_exec($db, "DELETE FROM wac_optout WHERE number = ?", "s", [$number]);
        }
        wc_respond(200, ["success" => true]);
    }

} catch (Throwable $e) {
    wc_respond(500, ["success" => false, "message" => $e->getMessage()]);
}

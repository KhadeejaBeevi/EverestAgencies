<?php
/*
 * WhatsApp Center page (src/pages/WhatsAppCenter/WhatsAppCenter.jsx).
 * All requests: POST JSON {action: ...} with the Firebase login token.
 *
 * Read (any logged-in user):
 *   templates   approved templates from Meta (name, language, category, parameters)
 *   messages    sent messages with sent / delivered / read / replied / failed
 *   campaigns   bulk sends with counts
 *   inbox       conversations (one row per customer number)
 *   thread      every message to and from one number
 *   summary     totals for the dashboard cards
 *
 * Send (Admin, or users with page access "WhatsApp Center"):
 *   campaign    one approved template to many numbers (marketing or utility)
 *   reply       free text to one customer (only inside WhatsApp's 24-hour window)
 *   mark_seen   marks a conversation as seen (and shows the customer blue ticks)
 *   optout / optin   manage the "do not send marketing" list
 */

require_once __DIR__ . '/wa_center_lib.php';
wac_begin_json();

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';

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

// Sending needs Admin or the "WhatsApp Center" page permission.
$canSend = function () use ($user) {
    if (!empty($user["is_admin"])) {
        return true;
    }
    try {
        $permissions = firebase_read_document("PagePermissions/" . rawurlencode($user["uid"]), firebase_bearer_token());
        return ($permissions["WhatsApp Center"] ?? false) === true;
    } catch (Throwable $e) {
        return false;
    }
};

$db = wac_db();
if (!$db) {
    wc_respond(500, ["success" => false, "message" => "Database connection failed."]);
}

try {
    // -----------------------------------------------------------------
    if ($action === "templates") {
        $wabaId = trim((string)(wac_config()["business_account_id"] ?? ""));
        if ($wabaId === "") {
            wc_respond(400, ["success" => false, "message" => "Set business_account_id in wa_center_config.php to list templates."]);
        }

        $templates = [];
        $after = null;
        do {
            $query = ["fields" => "id,name,language,status,category,components,parameter_format,rejected_reason", "limit" => 100];
            if ($after) {
                $query["after"] = $after;
            }
            $page = wac_graph_get($wabaId . "/message_templates", $query);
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
        wc_respond(200, ["success" => true, "data" => $templates]);
    }

    // -----------------------------------------------------------------
    if ($action === "summary") {
        $from = wc_str($input, "from_date", 10) ?: date("Y-m-d", strtotime("-30 days"));
        $to = wc_str($input, "to_date", 10) ?: date("Y-m-d");
        $row = wc_rows($db, "
            SELECT
                COUNT(*) AS total,
                SUM(status <> 'failed') AS sent,
                SUM(delivered_at IS NOT NULL) AS delivered,
                SUM(read_at IS NOT NULL) AS seen,
                SUM(replied_at IS NOT NULL) AS replied,
                SUM(status = 'failed') AS failed
            FROM wac_messages
            WHERE created_at BETWEEN ? AND ?
        ", "ss", [$from . " 00:00:00", $to . " 23:59:59"])[0];

        $unread = wc_rows($db, "SELECT COUNT(DISTINCT from_number) AS n FROM wac_incoming WHERE seen_by_staff = 0")[0]["n"];

        wc_respond(200, [
            "success" => true,
            "data" => array_map("intval", $row) + ["unread_chats" => (int)$unread],
            "can_send" => $canSend(),
            "is_admin" => !empty($user["is_admin"])
        ]);
    }

    // -----------------------------------------------------------------
    if ($action === "messages") {
        $where = ["1 = 1"];
        $types = "";
        $params = [];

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
        $purpose = wc_str($input, "purpose", 30);
        if ($purpose !== "") {
            $where[] = "m.purpose = ?";
            $types .= "s";
            $params[] = $purpose;
        }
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
        $search = wc_str($input, "search", 100);
        if ($search !== "") {
            $where[] = "(m.to_number LIKE ? OR m.customer_name LIKE ? OR m.reference LIKE ? OR m.template_name LIKE ? OR m.reply_text LIKE ?)";
            $like = "%" . $search . "%";
            $types .= "sssss";
            array_push($params, $like, $like, $like, $like, $like);
        }

        $limit = max(1, min(5000, (int)($input["limit"] ?? 1000)));
        $rows = wc_rows($db, "
            SELECT m.id, m.purpose, m.to_number, m.customer_name, m.template_name, m.category,
                   m.campaign_id, c.name AS campaign_name, m.reference, m.message,
                   m.status, m.error, m.sent_by, m.created_at,
                   m.delivered_at, m.read_at, m.replied_at, m.failed_at, m.reply_text
            FROM wac_messages m
            LEFT JOIN wac_campaigns c ON c.id = m.campaign_id
            WHERE " . implode(" AND ", $where) . "
            ORDER BY m.created_at DESC, m.id DESC
            LIMIT " . $limit, $types, $params);

        wc_respond(200, ["success" => true, "data" => $rows]);
    }

    // -----------------------------------------------------------------
    if ($action === "campaigns") {
        $rows = wc_rows($db, "
            SELECT c.id, c.name, c.template_name, c.language, c.category, c.total, c.sent_by, c.created_at,
                   COUNT(m.id) AS attempted,
                   SUM(m.status <> 'failed') AS sent,
                   SUM(m.delivered_at IS NOT NULL) AS delivered,
                   SUM(m.read_at IS NOT NULL) AS seen,
                   SUM(m.replied_at IS NOT NULL) AS replied,
                   SUM(m.status = 'failed') AS failed
            FROM wac_campaigns c
            LEFT JOIN wac_messages m ON m.campaign_id = c.id
            GROUP BY c.id
            ORDER BY c.created_at DESC
            LIMIT 500
        ");
        wc_respond(200, ["success" => true, "data" => $rows]);
    }

    // -----------------------------------------------------------------
    if ($action === "inbox") {
        // Every number we messaged or that messaged us, newest activity first.
        $rows = wc_rows($db, "
            SELECT t.number,
                   MAX(t.at) AS last_at,
                   SUBSTRING_INDEX(GROUP_CONCAT(t.preview ORDER BY t.at DESC SEPARATOR '|~|'), '|~|', 1) AS last_text,
                   SUBSTRING_INDEX(GROUP_CONCAT(t.direction ORDER BY t.at DESC), ',', 1) AS last_direction,
                   MAX(t.name) AS name,
                   SUM(t.unseen) AS unseen,
                   MAX(IF(t.direction = 'in', t.at, NULL)) AS last_in_at
            FROM (
                SELECT from_number AS number, received_at AS at, 'in' AS direction,
                       COALESCE(NULLIF(body, ''), CONCAT('[', type, ']')) AS preview,
                       profile_name AS name, (seen_by_staff = 0) AS unseen
                FROM wac_incoming
                UNION ALL
                SELECT to_number, created_at, 'out',
                       COALESCE(NULLIF(template_name, ''), LEFT(message, 200), purpose),
                       customer_name, 0
                FROM wac_messages
                WHERE created_at >= NOW() - INTERVAL 90 DAY
            ) t
            GROUP BY t.number
            ORDER BY (SUM(t.unseen) > 0) DESC, last_at DESC
            LIMIT 500
        ");
        foreach ($rows as &$row) {
            $row["unseen"] = (int)$row["unseen"];
            $row["can_reply"] = $row["last_in_at"] && strtotime($row["last_in_at"]) > time() - 24 * 3600;
        }
        wc_respond(200, ["success" => true, "data" => $rows]);
    }

    // -----------------------------------------------------------------
    if ($action === "thread") {
        $number = wac_normalize_number(wc_str($input, "number", 30));
        if ($number === "") {
            wc_respond(400, ["success" => false, "message" => "Invalid number."]);
        }
        $rows = wc_rows($db, "
            SELECT * FROM (
                SELECT CONCAT('in-', id) AS id, 'in' AS direction, received_at AS at, type,
                       body AS text, NULL AS template_name, NULL AS status, NULL AS error,
                       NULL AS sent_by, NULL AS delivered_at, NULL AS read_at
                FROM wac_incoming WHERE from_number = ?
                UNION ALL
                SELECT CONCAT('out-', id), 'out', created_at, purpose,
                       message, template_name, status, error,
                       sent_by, delivered_at, read_at
                FROM wac_messages WHERE to_number = ?
            ) t
            ORDER BY at ASC
            LIMIT 1000
        ", "ss", [$number, $number]);

        $lastIn = wc_rows($db, "SELECT MAX(received_at) AS at FROM wac_incoming WHERE from_number = ?", "s", [$number])[0]["at"];
        $optedOut = (bool)wc_rows($db, "SELECT 1 FROM wac_optout WHERE number = ?", "s", [$number]);

        wc_respond(200, [
            "success" => true,
            "data" => $rows,
            "can_reply" => $lastIn && strtotime($lastIn) > time() - 24 * 3600,
            "opted_out" => $optedOut
        ]);
    }

    // =================================================================
    // Everything below sends or changes something.
    // =================================================================
    if (!in_array($action, ["campaign", "reply", "mark_seen", "optout", "optin", "template_create", "template_sample", "template_delete"], true)) {
        wc_respond(400, ["success" => false, "message" => "Invalid action."]);
    }
    if (!$canSend()) {
        wc_respond(403, ["success" => false, "message" => "You don't have permission to send WhatsApp messages. Ask Admin for \"WhatsApp Center\" page access."]);
    }
    $log = ["sent_by" => $user["name"], "sent_by_uid" => $user["uid"]];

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
    // TEMPLATES: create (sent to Meta for review)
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
        if (empty($user["is_admin"])) {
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
            $existing = wc_rows($db, "SELECT name FROM wac_campaigns WHERE id = ?", "i", [$campaignId]);
            if (!$existing) {
                wc_respond(400, ["success" => false, "message" => "Campaign not found."]);
            }
            $name = $existing[0]["name"];
        } else {
            $insert = $db->prepare("
                INSERT INTO wac_campaigns (name, template_name, language, category, total, sent_by, sent_by_uid)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            ");
            $total = max(count($recipients), (int)($input["total"] ?? 0));
            $insert->bind_param("ssssiss", $name, $templateName, $language, $category, $total, $user["name"], $user["uid"]);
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

            $bodyParams = [];
            foreach ($paramNames as $index => $paramName) {
                $value = $fill((string)($paramValues[$index] ?? ""), $recipient);
                if (ctype_digit($paramName)) {
                    $bodyParams[] = $value;
                } else {
                    $bodyParams[$paramName] = $value;
                }
            }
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
    if ($action === "reply") {
        $number = wac_normalize_number(wc_str($input, "number", 30));
        $text = trim(mb_substr((string)($input["text"] ?? ""), 0, 4096));
        if ($number === "" || $text === "") {
            wc_respond(400, ["success" => false, "message" => "Number and message are required."]);
        }
        $lastIn = wc_rows($db, "SELECT MAX(received_at) AS at FROM wac_incoming WHERE from_number = ?", "s", [$number])[0]["at"];
        if (!$lastIn || strtotime($lastIn) <= time() - 24 * 3600) {
            wc_respond(400, ["success" => false, "message" => "The customer hasn't messaged in the last 24 hours, so WhatsApp only allows an approved template. Use Send Campaign with this number."]);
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
            WHERE from_number = ? AND seen_by_staff = 0
            ORDER BY received_at DESC LIMIT 1
        ", "s", [$number]);

        $stmt = $db->prepare("UPDATE wac_incoming SET seen_by_staff = 1 WHERE from_number = ?");
        $stmt->bind_param("s", $number);
        $stmt->execute();
        $stmt->close();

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
    if ($action === "optout" || $action === "optin") {
        $number = wac_normalize_number(wc_str($input, "number", 30));
        if ($number === "") {
            wc_respond(400, ["success" => false, "message" => "Invalid number."]);
        }
        if ($action === "optout") {
            $reason = "Added by " . $user["name"];
            $stmt = $db->prepare("INSERT IGNORE INTO wac_optout (number, reason) VALUES (?, ?)");
            $stmt->bind_param("ss", $number, $reason);
        } else {
            $stmt = $db->prepare("DELETE FROM wac_optout WHERE number = ?");
            $stmt->bind_param("s", $number);
        }
        $stmt->execute();
        $stmt->close();
        wc_respond(200, ["success" => true]);
    }

} catch (Throwable $e) {
    wc_respond(500, ["success" => false, "message" => $e->getMessage()]);
}

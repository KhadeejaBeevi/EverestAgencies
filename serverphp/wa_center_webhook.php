<?php
/*
 * Meta WhatsApp webhook for the WhatsApp Center add-on: delivered / read /
 * replied for its messages, the Inbox, and STOP opt-outs. Each notification
 * is also passed on, unchanged, to "forward_webhook_url" (your existing
 * webhook), so both systems get every update.
 *
 * One webhook for every business number: each notification says which
 * number it is for (value.metadata.phone_number_id), and incoming messages
 * are saved with that number (wac_numbers.id) so each number has its own Inbox.
 * Every number's WhatsApp Business Account must be subscribed to the app
 * (WhatsApp Center → Check setup → "Connect webhook", per number).
 *
 * Callback URL (must be public HTTPS):
 *     https://YOUR-DOMAIN/serverphp/wa_center_webhook.php
 * Verify token: the "webhook_verify_token" in wa_center_config.php.
 * Subscribe to the "messages" field.
 *
 * Meta calls this file directly, so it does not use api_auth.php; requests
 * are checked with the X-Hub-Signature-256 header and the app secret.
 */

require_once __DIR__ . '/wa_center_lib.php';

ini_set('display_errors', 0);
error_reporting(E_ALL);
mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);

header("Content-Type: text/plain; charset=UTF-8");

$config = wac_config();

// 1) Verification when the webhook is saved in Meta.
if ($_SERVER["REQUEST_METHOD"] === "GET") {
    $verifyToken = (string)($config["webhook_verify_token"] ?? "");
    if (
        ($_GET["hub_mode"] ?? "") === "subscribe" &&
        $verifyToken !== "" &&
        hash_equals($verifyToken, (string)($_GET["hub_verify_token"] ?? ""))
    ) {
        echo (string)($_GET["hub_challenge"] ?? "");
        exit;
    }
    http_response_code(403);
    echo "Verification failed";
    exit;
}

if ($_SERVER["REQUEST_METHOD"] !== "POST") {
    http_response_code(405);
    exit;
}

// 2) Event notifications.
$raw = (string)file_get_contents("php://input");

$appSecret = (string)($config["app_secret"] ?? "");
if ($appSecret !== "") {
    $signature = (string)($_SERVER["HTTP_X_HUB_SIGNATURE_256"] ?? "");
    $expected = "sha256=" . hash_hmac("sha256", $raw, $appSecret);
    if (!hash_equals($expected, $signature)) {
        // Usually a wrong "app_secret" in wa_center_config.php: every
        // delivered / seen / failed update is then thrown away.
        wac_log_webhook("bad_signature", "", 0, 0, $signature === "" ? "No X-Hub-Signature-256 header" : "Signature does not match app_secret");
        http_response_code(401);
        echo "Bad signature";
        exit;
    }
}

// Pass the notification on to the existing webhook first (same body and
// signature header, so its own checks still pass). Short timeout: Meta
// expects a quick 200.
$forward = trim((string)($config["forward_webhook_url"] ?? ""));
if ($forward !== "" && function_exists("curl_init")) {
    $ch = curl_init($forward);
    $headers = ["Content-Type: application/json"];
    if (!empty($_SERVER["HTTP_X_HUB_SIGNATURE_256"])) {
        $headers[] = "X-Hub-Signature-256: " . $_SERVER["HTTP_X_HUB_SIGNATURE_256"];
    }
    if (!empty($_SERVER["HTTP_X_HUB_SIGNATURE"])) {
        $headers[] = "X-Hub-Signature: " . $_SERVER["HTTP_X_HUB_SIGNATURE"];
    }
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $raw,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 8
    ]);
    if (curl_exec($ch) === false) {
        error_log("WhatsApp webhook forward failed: " . curl_error($ch));
    }
    curl_close($ch);
}

$payload = json_decode($raw, true);
$db = wac_db();

// Meta sends Unix timestamps; store them as local DATETIME like the rest
// of the CRM (MySQL NOW()).
function wac_ts($value)
{
    $time = is_numeric($value) ? (int)$value : time();
    $zone = (string)(wac_config()["timezone"] ?? "Asia/Kolkata");
    try {
        return (new DateTime("@" . $time))->setTimezone(new DateTimeZone($zone))->format("Y-m-d H:i:s");
    } catch (Throwable $e) {
        return date("Y-m-d H:i:s", $time);
    }
}

if (is_array($payload) && $db) {
    $states = [];
    $incoming = 0;
    $matched = 0;
    $note = "";
    try {
        foreach ($payload["entry"] ?? [] as $entry) {
            foreach ($entry["changes"] ?? [] as $change) {
                $value = $change["value"] ?? [];

                // Which of our numbers this is for. A number not added in
                // WhatsApp Center → Numbers is saved under the default number.
                $phoneId = (string)($value["metadata"]["phone_number_id"] ?? "");
                $number = wac_find_number_by_phone_id($db, $phoneId) ?: wac_default_number($db);
                $numberId = $number ? (int)$number["id"] : null;
                if ($phoneId !== "" && $number && $number["phone_number_id"] !== $phoneId && $note === "") {
                    $note = "Unknown phone_number_id " . $phoneId . ": add it in WhatsApp Center → Numbers";
                }

                foreach ($value["statuses"] ?? [] as $status) {
                    $state = (string)($status["status"] ?? "?");
                    $states[] = $state;
                    if ($state === "failed" && $note === "") {
                        $first = $status["errors"][0] ?? [];
                        $note = trim((string)($first["title"] ?? "") . (isset($first["code"]) ? " (code " . $first["code"] . ")" : ""));
                    }
                }
                $incoming += count($value["messages"] ?? []);
                $matched += wac_handle_statuses($db, $value["statuses"] ?? []);
                wac_handle_incoming($db, $value["messages"] ?? [], $value["contacts"] ?? [], $numberId);
            }
        }
    } catch (Throwable $e) {
        error_log("WhatsApp webhook error: " . $e->getMessage());
        $note = "Error: " . $e->getMessage();
    }
    wac_log_webhook("ok", implode(",", $states), $incoming, $matched, $note);
} else {
    wac_log_webhook("unreadable", "", 0, 0, $db ? "Body is not JSON" : "Database connection failed");
}

/*
 * sent → delivered → read, or failed. Each step stores its time; a late
 * "delivered" never overwrites "read". Matched by WhatsApp message ID, which
 * is unique across numbers.
 */
function wac_handle_statuses(mysqli $db, array $statuses)
{
    $matched = 0;
    $rank = ["sent" => 1, "delivered" => 2, "read" => 3, "failed" => 4];

    foreach ($statuses as $status) {
        $id = (string)($status["id"] ?? "");
        $state = (string)($status["status"] ?? "");
        if ($id === "" || !isset($rank[$state])) {
            continue;
        }
        $time = wac_ts($status["timestamp"] ?? null);
        $category = (string)($status["pricing"]["category"] ?? "");

        $error = null;
        if ($state === "failed") {
            $first = $status["errors"][0] ?? [];
            $error = trim(
                (string)($first["title"] ?? "") . " " .
                (string)($first["error_data"]["details"] ?? "") .
                (isset($first["code"]) ? " (code " . $first["code"] . ")" : "")
            );
        }

        $timeColumn = ["sent" => null, "delivered" => "delivered_at", "read" => "read_at", "failed" => "failed_at"][$state];
        $sets = [
            "status = IF(FIELD(status, 'sent', 'delivered', 'read', 'failed') < ?, ?, status)",
            "error = COALESCE(?, error)",
            "category = COALESCE(NULLIF(?, ''), category)"
        ];
        if ($timeColumn) {
            $sets[] = "$timeColumn = COALESCE($timeColumn, ?)";
        }
        // A read message was also delivered.
        if ($state === "read") {
            $sets[] = "delivered_at = COALESCE(delivered_at, ?)";
        }

        $stmt = $db->prepare("UPDATE wac_messages SET " . implode(", ", $sets) . " WHERE wa_message_id = ?");
        if (!$stmt) {
            continue;
        }
        $params = [$rank[$state], $state, $error, $category];
        $types = "isss";
        if ($timeColumn) {
            $params[] = $time;
            $types .= "s";
        }
        if ($state === "read") {
            $params[] = $time;
            $types .= "s";
        }
        $params[] = $id;
        $types .= "s";
        $stmt->bind_param($types, ...$params);
        $stmt->execute();
        $stmt->close();

        // For "Check setup": is this one of our messages?
        $find = $db->prepare("SELECT COUNT(*) FROM wac_messages WHERE wa_message_id = ?");
        $find->bind_param("s", $id);
        $find->execute();
        $matched += (int)$find->get_result()->fetch_row()[0];
        $find->close();
    }
    return $matched;
}

/*
 * Customer messages: saved for the Inbox of the number they wrote to,
 * marked as "replied" on the message they answered (the quoted one, else our
 * latest message to that customer from the same number in the last 7 days),
 * and STOP adds the customer to the opt-out list (shared by every number).
 */
function wac_handle_incoming(mysqli $db, array $messages, array $contacts, $numberId = null)
{
    $names = [];
    foreach ($contacts as $contact) {
        $names[(string)($contact["wa_id"] ?? "")] = (string)($contact["profile"]["name"] ?? "");
    }

    foreach ($messages as $message) {
        $id = (string)($message["id"] ?? "");
        $from = (string)($message["from"] ?? "");
        if ($id === "" || $from === "") {
            continue;
        }

        $type = (string)($message["type"] ?? "text");
        $part = $message[$type] ?? [];
        switch ($type) {
            case "text":
                $body = (string)($part["body"] ?? "");
                break;
            case "button":
                $body = (string)($part["text"] ?? "");
                break;
            case "interactive":
                $body = (string)($part["button_reply"]["title"] ?? ($part["list_reply"]["title"] ?? ""));
                break;
            case "image":
            case "video":
            case "document":
                $body = trim((string)($part["caption"] ?? "") . " " . (string)($part["filename"] ?? ""));
                break;
            case "location":
                $body = trim((string)($part["name"] ?? "") . " " . ($part["latitude"] ?? "") . "," . ($part["longitude"] ?? ""));
                break;
            case "reaction":
                $body = (string)($part["emoji"] ?? "");
                break;
            default:
                $body = "";
        }
        $mediaId = isset($part["id"]) && $type !== "interactive" ? (string)$part["id"] : null;
        $context = (string)($message["context"]["id"] ?? ($type === "reaction" ? ($part["message_id"] ?? "") : ""));
        $time = wac_ts($message["timestamp"] ?? null);
        $profile = $names[$from] ?? "";

        $stmt = $db->prepare("
            INSERT IGNORE INTO wac_incoming
                (wa_message_id, from_number, profile_name, type, body, media_id, context_message_id, received_at, number_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ");
        if ($stmt) {
            $contextValue = $context !== "" ? $context : null;
            $stmt->bind_param("ssssssssi", $id, $from, $profile, $type, $body, $mediaId, $contextValue, $time, $numberId);
            $stmt->execute();
            $isNew = $stmt->affected_rows > 0;
            $stmt->close();
            if (!$isNew) {
                continue; // Meta resent the same message.
            }
        }

        $preview = mb_substr($body !== "" ? $body : "[" . $type . "]", 0, 1000);

        // Which of our messages did the customer answer?
        $targetId = null;
        if ($context !== "") {
            $find = $db->prepare("SELECT id FROM wac_messages WHERE wa_message_id = ? LIMIT 1");
            $find->bind_param("s", $context);
            $find->execute();
            $found = $find->get_result()->fetch_row();
            $targetId = $found ? (int)$found[0] : null;
            $find->close();
        }
        if (!$targetId) {
            $find = $db->prepare("
                SELECT id FROM wac_messages
                WHERE to_number = ? AND (? IS NULL OR number_id = ?)
                  AND status <> 'failed' AND created_at >= (? - INTERVAL 7 DAY) AND created_at <= ?
                ORDER BY created_at DESC, id DESC LIMIT 1
            ");
            $find->bind_param("siiss", $from, $numberId, $numberId, $time, $time);
            $find->execute();
            $found = $find->get_result()->fetch_row();
            $targetId = $found ? (int)$found[0] : null;
            $find->close();
        }
        if ($targetId) {
            $update = $db->prepare("
                UPDATE wac_messages
                SET replied_at = COALESCE(replied_at, ?),
                    reply_text = IF(reply_text IS NULL, ?, reply_text),
                    read_at = COALESCE(read_at, ?),
                    delivered_at = COALESCE(delivered_at, ?),
                    status = IF(status IN ('sent', 'delivered'), 'read', status)
                WHERE id = ?
            ");
            $update->bind_param("ssssi", $time, $preview, $time, $time, $targetId);
            $update->execute();
            $update->close();
        }

        // Opt-out words, or the "Stop promotions" button on marketing templates.
        if (preg_match('/^\s*(stop|unsubscribe|stop promotions)\s*$/i', $body)) {
            $opt = $db->prepare("INSERT IGNORE INTO wac_optout (number, reason) VALUES (?, ?)");
            $reason = "Customer sent: " . mb_substr($body, 0, 200);
            $opt->bind_param("ss", $from, $reason);
            $opt->execute();
            $opt->close();
        }
    }
}

// Always answer 200 quickly, or Meta keeps retrying.
http_response_code(200);
echo "OK";

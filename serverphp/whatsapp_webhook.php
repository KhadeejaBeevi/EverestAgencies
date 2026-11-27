<?php
/*
 * Meta WhatsApp webhook: delivery / read receipts and failures for the
 * messages sent by whatsapp_api.php.
 *
 * Callback URL (must be public HTTPS):
 *     https://YOUR-DOMAIN/serverphp/whatsapp_webhook.php
 * Verify token: the "webhook_verify_token" in whatsapp_config.php.
 * Subscribe to the "messages" field.
 *
 * Meta calls this file directly, so it does not use api_auth.php; requests
 * are checked with the X-Hub-Signature-256 header and the app secret.
 */

require_once __DIR__ . '/whatsapp_api.php';

header("Content-Type: text/plain; charset=UTF-8");

$config = wa_config();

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
        http_response_code(401);
        echo "Bad signature";
        exit;
    }
}

$payload = json_decode($raw, true);
$db = wa_db();

// Meta sends Unix timestamps; store them as local DATETIME like the rest
// of the CRM (MySQL NOW()).
function wa_ts($value): string
{
    $time = is_numeric($value) ? (int)$value : time();
    $zone = (string)(wa_config()["timezone"] ?? "Asia/Kolkata");
    try {
        return (new DateTime("@" . $time))->setTimezone(new DateTimeZone($zone))->format("Y-m-d H:i:s");
    } catch (Throwable $e) {
        return date("Y-m-d H:i:s", $time);
    }
}

if (is_array($payload) && $db) {
    try {
        foreach ($payload["entry"] ?? [] as $entry) {
            foreach ($entry["changes"] ?? [] as $change) {
                $value = $change["value"] ?? [];
                wa_handle_statuses($db, $value["statuses"] ?? []);
                wa_handle_incoming($db, $value["messages"] ?? [], $value["contacts"] ?? []);
            }
        }
    } catch (Throwable $e) {
        error_log("WhatsApp webhook error: " . $e->getMessage());
    }
}

/*
 * sent → delivered → read, or failed. Each step stores its time; a late
 * "delivered" never overwrites "read".
 */
function wa_handle_statuses(mysqli $db, array $statuses): void
{
    $rank = ["sent" => 1, "delivered" => 2, "read" => 3, "failed" => 4];

    foreach ($statuses as $status) {
        $id = (string)($status["id"] ?? "");
        $state = (string)($status["status"] ?? "");
        if ($id === "" || !isset($rank[$state])) {
            continue;
        }
        $time = wa_ts($status["timestamp"] ?? null);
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

        $stmt = $db->prepare("UPDATE whatsapp_api_messages SET " . implode(", ", $sets) . " WHERE wa_message_id = ?");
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
    }
}

/*
 * Customer messages: saved for the Inbox, marked as "replied" on the
 * message they answered (the quoted one, else our latest message to that
 * number in the last 7 days), and STOP adds the number to the opt-out list.
 */
function wa_handle_incoming(mysqli $db, array $messages, array $contacts): void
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
        $body = match ($type) {
            "text" => (string)($part["body"] ?? ""),
            "button" => (string)($part["text"] ?? ""),
            "interactive" => (string)($part["button_reply"]["title"] ?? ($part["list_reply"]["title"] ?? "")),
            "image", "video", "document" => trim((string)($part["caption"] ?? "") . " " . (string)($part["filename"] ?? "")),
            "location" => trim((string)($part["name"] ?? "") . " " . ($part["latitude"] ?? "") . "," . ($part["longitude"] ?? "")),
            "reaction" => (string)($part["emoji"] ?? ""),
            default => ""
        };
        $mediaId = isset($part["id"]) && $type !== "interactive" ? (string)$part["id"] : null;
        $context = (string)($message["context"]["id"] ?? ($type === "reaction" ? ($part["message_id"] ?? "") : ""));
        $time = wa_ts($message["timestamp"] ?? null);
        $profile = $names[$from] ?? "";

        $stmt = $db->prepare("
            INSERT IGNORE INTO whatsapp_incoming
                (wa_message_id, from_number, profile_name, type, body, media_id, context_message_id, received_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ");
        if ($stmt) {
            $contextValue = $context !== "" ? $context : null;
            $stmt->bind_param("ssssssss", $id, $from, $profile, $type, $body, $mediaId, $contextValue, $time);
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
            $find = $db->prepare("SELECT id FROM whatsapp_api_messages WHERE wa_message_id = ? LIMIT 1");
            $find->bind_param("s", $context);
            $find->execute();
            $targetId = $find->get_result()->fetch_column() ?: null;
            $find->close();
        }
        if (!$targetId) {
            $find = $db->prepare("
                SELECT id FROM whatsapp_api_messages
                WHERE to_number = ? AND status <> 'failed' AND created_at >= (? - INTERVAL 7 DAY) AND created_at <= ?
                ORDER BY created_at DESC, id DESC LIMIT 1
            ");
            $find->bind_param("sss", $from, $time, $time);
            $find->execute();
            $targetId = $find->get_result()->fetch_column() ?: null;
            $find->close();
        }
        if ($targetId) {
            $update = $db->prepare("
                UPDATE whatsapp_api_messages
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
            $opt = $db->prepare("INSERT IGNORE INTO whatsapp_optout (number, reason) VALUES (?, ?)");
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

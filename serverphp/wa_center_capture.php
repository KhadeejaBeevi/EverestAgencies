<?php
/*
 * WhatsApp Center: messages sent from the business numbers OUTSIDE this web
 * app, so the Messages tab lists every message from each number.
 *
 *   - Sent from the WhatsApp Business app on the phone (number connected to
 *     both the app and the API, "coexistence"): Meta sends a copy of each
 *     message in the "smb_message_echoes" webhook field, with its text.
 *   - Sent through the API by another tool or script: Meta sends their
 *     sent / delivered / read / failed updates to our webhook too. The text
 *     is not included, but the number, time, status and pricing category
 *     (marketing / utility / authentication / service) are.
 *
 * How it works:
 *   1. wa_center_webhook.php calls wacx_capture_webhook($payload) for every
 *      webhook call. It keeps every status and echo in wac_outside_pending,
 *      with the business number's Phone number ID.
 *   2. wa_center.php calls wacx_adopt($db) before lists load. Pending rows
 *      older than 2 minutes whose message is still not in wac_messages are
 *      added to wac_messages (purpose "phone_app" or "other_app"), under the
 *      business number they were sent from. Rows that belong to messages
 *      this web app sent are deleted.
 *   The 2-minute wait matters: Meta's "sent" update can arrive before this
 *   web app has saved its own message, and that message must not be listed twice.
 *
 * Nothing here ever stops the webhook or a page: every error is only logged.
 * Messages sent before this file was installed cannot be fetched from Meta.
 */

const WACX_WAIT_SECONDS = 120;

function wacx_ensure_table(mysqli $db)
{
    static $done = false;
    if ($done) {
        return;
    }
    $db->query("
        CREATE TABLE IF NOT EXISTS wac_outside_pending (
            id INT AUTO_INCREMENT PRIMARY KEY,
            wa_message_id VARCHAR(191) NOT NULL,
            source VARCHAR(20) NOT NULL DEFAULT 'other_app',
            to_number VARCHAR(30) NOT NULL DEFAULT '',
            type VARCHAR(30) NULL,
            body TEXT NULL,
            category VARCHAR(40) NULL,
            sent_at DATETIME NULL,
            delivered_at DATETIME NULL,
            read_at DATETIME NULL,
            failed_at DATETIME NULL,
            error VARCHAR(500) NULL,
            received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uq_wamid (wa_message_id),
            KEY idx_received (received_at)
        ) DEFAULT CHARSET=utf8mb4
    ");
    // Business number it was sent from (value.metadata.phone_number_id).
    $column = $db->query("SHOW COLUMNS FROM wac_outside_pending LIKE 'phone_number_id'");
    if ($column && $column->num_rows === 0) {
        $db->query("ALTER TABLE wac_outside_pending ADD COLUMN phone_number_id VARCHAR(64) NULL");
    }
    $done = true;
}

// Times are stored in the same zone as the rest of WhatsApp Center.
function wacx_time($unix)
{
    $unix = (int)$unix ?: time();
    $zone = "Asia/Kolkata";
    if (function_exists("wac_config")) {
        $zone = (string)(wac_config()["timezone"] ?? $zone) ?: $zone;
    }
    try {
        $date = new DateTime("@" . $unix);
        $date->setTimezone(new DateTimeZone($zone));
        return $date->format("Y-m-d H:i:s");
    } catch (Throwable $e) {
        return date("Y-m-d H:i:s", $unix);
    }
}

function wacx_number($value)
{
    $value = (string)$value;
    if (function_exists("wac_normalize_number")) {
        $normalized = wac_normalize_number($value);
        if ($normalized !== "") {
            return $normalized;
        }
    }
    return preg_replace('/\D/', '', $value);
}

// Short text for a message that is not plain text (image, document...).
function wacx_echo_text(array $message)
{
    $type = (string)($message["type"] ?? "");
    if ($type === "text") {
        return (string)($message["text"]["body"] ?? "");
    }
    $part = $message[$type] ?? [];
    $caption = is_array($part) ? (string)($part["caption"] ?? ($part["filename"] ?? "")) : "";
    if ($type === "template") {
        return "[template] " . (string)($part["name"] ?? "");
    }
    if ($type === "interactive") {
        return (string)($part["body"]["text"] ?? "[interactive]");
    }
    return "[" . ($type ?: "message") . "]" . ($caption !== "" ? " " . $caption : "");
}

/*
 * Call from wa_center_webhook.php with the decoded JSON body of every webhook
 * call (after the signature check). Never throws.
 */
function wacx_capture_webhook($payload, ?mysqli $db = null)
{
    try {
        if (!is_array($payload)) {
            return;
        }
        $db = $db ?: (function_exists("wac_db") ? wac_db() : null);
        if (!$db) {
            return;
        }
        wacx_ensure_table($db);

        $upsert = $db->prepare("
            INSERT INTO wac_outside_pending
                (wa_message_id, source, to_number, type, body, category, sent_at, delivered_at, read_at, failed_at, error, phone_number_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                source = IF(VALUES(source) = 'phone_app', 'phone_app', source),
                to_number = IF(to_number = '', VALUES(to_number), to_number),
                type = COALESCE(VALUES(type), type),
                body = COALESCE(VALUES(body), body),
                category = COALESCE(VALUES(category), category),
                sent_at = COALESCE(LEAST(sent_at, VALUES(sent_at)), sent_at, VALUES(sent_at)),
                delivered_at = COALESCE(delivered_at, VALUES(delivered_at)),
                read_at = COALESCE(read_at, VALUES(read_at)),
                failed_at = COALESCE(failed_at, VALUES(failed_at)),
                error = COALESCE(VALUES(error), error),
                phone_number_id = COALESCE(phone_number_id, VALUES(phone_number_id))
        ");

        $save = function (array $row) use ($upsert) {
            $values = [
                (string)$row["id"], (string)$row["source"], (string)($row["to"] ?? ""),
                $row["type"] ?? null, $row["body"] ?? null, $row["category"] ?? null,
                $row["sent_at"] ?? null, $row["delivered_at"] ?? null, $row["read_at"] ?? null,
                $row["failed_at"] ?? null, $row["error"] ?? null, $row["phone_number_id"] ?? null
            ];
            $upsert->bind_param("ssssssssssss", ...$values);
            $upsert->execute();
        };

        foreach ($payload["entry"] ?? [] as $entry) {
            foreach ($entry["changes"] ?? [] as $change) {
                $field = (string)($change["field"] ?? "");
                $value = $change["value"] ?? [];
                $phoneId = (string)($value["metadata"]["phone_number_id"] ?? "");
                $phoneId = $phoneId !== "" ? $phoneId : null;

                // Delivery updates (for every message from the number).
                foreach ($value["statuses"] ?? [] as $status) {
                    $id = (string)($status["id"] ?? "");
                    if ($id === "") {
                        continue;
                    }
                    $at = wacx_time($status["timestamp"] ?? 0);
                    $state = strtolower((string)($status["status"] ?? ""));
                    $category = strtolower((string)($status["pricing"]["category"] ?? ($status["conversation"]["origin"]["type"] ?? "")));
                    $error = null;
                    if ($state === "failed") {
                        $first = $status["errors"][0] ?? [];
                        $error = mb_substr(trim(($first["title"] ?? "") . " " . ($first["error_data"]["details"] ?? ($first["message"] ?? ""))), 0, 500) ?: "Failed";
                    }
                    $save([
                        "id" => $id,
                        "source" => "other_app",
                        "to" => wacx_number($status["recipient_id"] ?? ""),
                        "category" => $category !== "" ? $category : null,
                        "sent_at" => $at,
                        "delivered_at" => in_array($state, ["delivered", "read"], true) ? $at : null,
                        "read_at" => $state === "read" ? $at : null,
                        "failed_at" => $state === "failed" ? $at : null,
                        "error" => $error,
                        "phone_number_id" => $phoneId
                    ]);
                }

                // Copies of messages typed in the WhatsApp Business app.
                if ($field === "smb_message_echoes") {
                    foreach ($value["message_echoes"] ?? [] as $message) {
                        $id = (string)($message["id"] ?? "");
                        if ($id === "") {
                            continue;
                        }
                        $save([
                            "id" => $id,
                            "source" => "phone_app",
                            "to" => wacx_number($message["to"] ?? ""),
                            "type" => (string)($message["type"] ?? "text"),
                            "body" => mb_substr(wacx_echo_text($message), 0, 4096),
                            "category" => (($message["type"] ?? "") === "template") ? null : "service",
                            "sent_at" => wacx_time($message["timestamp"] ?? 0),
                            "phone_number_id" => $phoneId
                        ]);
                    }
                }
            }
        }
        $upsert->close();
    } catch (Throwable $e) {
        error_log("WhatsApp Center capture error: " . $e->getMessage());
    }
}

// Columns of wac_messages: name => type.
function wacx_message_columns(mysqli $db)
{
    static $columns = null;
    if ($columns === null) {
        $columns = [];
        $result = $db->query("SHOW COLUMNS FROM wac_messages");
        while ($row = $result->fetch_assoc()) {
            $columns[$row["Field"]] = (string)$row["Type"];
        }
    }
    return $columns;
}

function wacx_enum_values($type)
{
    if (stripos($type, "enum(") !== 0) {
        return null;
    }
    preg_match_all("/'((?:[^']|'')*)'/", $type, $m);
    return array_map(function ($v) { return str_replace("''", "'", $v); }, $m[1]);
}

/*
 * Moves waiting outside messages into wac_messages. Called by wa_center.php
 * before lists load. Never throws.
 */
function wacx_adopt(mysqli $db)
{
    try {
        wacx_ensure_table($db);
        $columns = wacx_message_columns($db);

        $idColumn = null;
        foreach (["wa_message_id", "message_id", "wamid", "meta_message_id"] as $candidate) {
            if (isset($columns[$candidate])) {
                $idColumn = $candidate;
                break;
            }
        }
        if (!$idColumn) {
            error_log("WhatsApp Center capture: wac_messages has no WhatsApp message id column.");
            return;
        }

        // Pending rows for messages this web app sent: not needed.
        $db->query("
            DELETE p FROM wac_outside_pending p
            JOIN wac_messages m ON m.`$idColumn` = p.wa_message_id
        ");

        // purpose may be an ENUM: add the two new values once.
        $purposeValues = wacx_enum_values($columns["purpose"] ?? "");
        if ($purposeValues !== null && array_diff(["phone_app", "other_app"], $purposeValues)) {
            $all = array_values(array_unique(array_merge($purposeValues, ["phone_app", "other_app"])));
            $list = implode(",", array_map(function ($v) use ($db) { return "'" . $db->real_escape_string($v) . "'"; }, $all));
            $db->query("ALTER TABLE wac_messages MODIFY purpose ENUM($list) NOT NULL");
        }
        $categoryValues = wacx_enum_values($columns["category"] ?? "");

        $rows = $db->query("
            SELECT * FROM wac_outside_pending
            WHERE received_at <= NOW() - INTERVAL " . WACX_WAIT_SECONDS . " SECOND
              AND to_number <> ''
            ORDER BY id
            LIMIT 500
        ")->fetch_all(MYSQLI_ASSOC);
        if (!$rows) {
            return;
        }

        // Business number of each row (default number when unknown).
        $default = function_exists("wac_default_number") ? wac_default_number($db) : null;
        $numberIdFor = function ($phoneId) use ($db, $default) {
            $number = ($phoneId !== null && $phoneId !== "" && function_exists("wac_find_number_by_phone_id"))
                ? wac_find_number_by_phone_id($db, (string)$phoneId)
                : null;
            $number = $number ?: $default;
            return $number ? (int)$number["id"] : null;
        };

        foreach ($rows as $row) {
            $category = $row["category"];
            if ($category !== null && $categoryValues !== null && !in_array($category, $categoryValues, true)) {
                $category = null;
            }
            $isPhone = $row["source"] === "phone_app";
            $fields = [
                $idColumn => $row["wa_message_id"],
                "purpose" => $isPhone ? "phone_app" : "other_app",
                "to_number" => $row["to_number"],
                "category" => $category,
                "message" => $isPhone ? (string)$row["body"] : "",
                "status" => $row["failed_at"] ? "failed" : "sent",
                "error" => $row["error"],
                "sent_by" => $isPhone ? "Phone app" : "Other app",
                "created_at" => $row["sent_at"] ?: $row["received_at"],
                "delivered_at" => $row["delivered_at"],
                "read_at" => $row["read_at"],
                "failed_at" => $row["failed_at"],
                "number_id" => $numberIdFor($row["phone_number_id"] ?? null)
            ];
            if ($isPhone && strpos((string)$row["body"], "[template] ") === 0) {
                $fields["template_name"] = mb_substr(substr((string)$row["body"], 11), 0, 255);
            }
            $fields = array_filter($fields, function ($value, $key) use ($columns) {
                return isset($columns[$key]) && $value !== null;
            }, ARRAY_FILTER_USE_BOTH);

            $names = "`" . implode("`, `", array_keys($fields)) . "`";
            $marks = implode(", ", array_fill(0, count($fields), "?"));
            $values = array_map("strval", array_values($fields));

            // Saved by the web app in the meantime? Then skip it.
            $check = $db->prepare("SELECT 1 FROM wac_messages WHERE `$idColumn` = ? LIMIT 1");
            $check->bind_param("s", $row["wa_message_id"]);
            $check->execute();
            $exists = (bool)$check->get_result()->fetch_row();
            $check->close();

            if (!$exists) {
                $insert = $db->prepare("INSERT INTO wac_messages ($names) VALUES ($marks)");
                $insert->bind_param(str_repeat("s", count($values)), ...$values);
                $insert->execute();
                $insert->close();
            }

            $delete = $db->prepare("DELETE FROM wac_outside_pending WHERE id = ?");
            $delete->bind_param("i", $row["id"]);
            $delete->execute();
            $delete->close();
        }
    } catch (Throwable $e) {
        error_log("WhatsApp Center adopt error: " . $e->getMessage());
    }
}

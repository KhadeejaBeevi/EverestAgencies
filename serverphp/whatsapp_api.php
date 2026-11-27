<?php
/*
 * WhatsApp Business Platform (Meta Cloud API) helpers.
 *
 * Sends messages from the business mobile number configured in
 * whatsapp_config.php. No output and no headers here, so any PHP file can
 * include it, e.g. to send an alert:
 *
 *     require_once __DIR__ . '/whatsapp_api.php';
 *     wa_send_alert("New enquiry EV/123 from Rahul");
 *
 * Every message sent is stored in the whatsapp_api_messages table, and
 * whatsapp_webhook.php updates its status (sent / delivered / read / failed).
 *
 * Needs PHP's curl extension and outbound HTTPS to graph.facebook.com.
 */

function wa_config(): array
{
    static $config = null;
    if ($config !== null) {
        return $config;
    }

    $file = __DIR__ . "/whatsapp_config.php";
    $loaded = is_file($file) ? require $file : [];
    $config = is_array($loaded) ? $loaded : [];
    return $config;
}

function wa_is_configured(): bool
{
    $config = wa_config();
    return trim((string)($config["access_token"] ?? "")) !== ""
        && trim((string)($config["phone_number_id"] ?? "")) !== "";
}

function wa_template(string $key): array
{
    $template = wa_config()["templates"][$key] ?? [];
    return [
        "name" => trim((string)($template["name"] ?? "")),
        "language" => trim((string)($template["language"] ?? "en")) ?: "en"
    ];
}

// "98765 43210", "09876543210", "+91 98765-43210" → "919876543210".
function wa_normalize_number(string $number): string
{
    $digits = preg_replace('/\D/', '', $number);
    $country = (string)(wa_config()["default_country_code"] ?? "91");

    if (strlen($digits) === 11 && $digits[0] === "0") {
        $digits = substr($digits, 1);
    }
    if (strlen($digits) === 10) {
        $digits = $country . $digits;
    }
    return (strlen($digits) >= 11 && strlen($digits) <= 15) ? $digits : "";
}

// Template parameters may not contain new lines, tabs or more than four
// spaces in a row (WhatsApp rejects the message otherwise).
function wa_param_text($value, int $max = 1000): string
{
    $text = preg_replace('/[\r\n\t]+/', ' | ', trim((string)$value));
    $text = preg_replace('/ {2,}/', ' ', $text);
    $text = mb_substr($text, 0, $max);
    return $text === "" ? "-" : $text;
}

function wa_graph_url(string $path): string
{
    $version = trim((string)(wa_config()["graph_version"] ?? "v23.0")) ?: "v23.0";
    return "https://graph.facebook.com/" . $version . "/" . ltrim($path, "/");
}

// Sends a request to the Graph API. $body: array (sent as JSON) or, with
// $multipart, an array for multipart/form-data (CURLFile allowed).
function wa_graph_request(string $path, array $body, bool $multipart = false): array
{
    if (!wa_is_configured()) {
        throw new Exception("WhatsApp API is not set up. Fill in serverphp/whatsapp_config.php.");
    }

    $headers = ["Authorization: Bearer " . trim((string)(wa_config()["access_token"] ?? ""))];
    if (!$multipart) {
        $headers[] = "Content-Type: application/json";
    }

    $ch = curl_init(wa_graph_url($path));
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 60,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_POSTFIELDS => $multipart ? $body : json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)
    ]);

    $response = curl_exec($ch);
    if ($response === false) {
        $error = curl_error($ch);
        curl_close($ch);
        throw new Exception("Could not reach WhatsApp: " . $error);
    }
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    $data = json_decode((string)$response, true);
    if ($status < 200 || $status >= 300 || !is_array($data)) {
        $error = is_array($data) ? ($data["error"] ?? []) : [];
        $message = (string)($error["error_user_msg"] ?? ($error["message"] ?? "HTTP " . $status));
        $code = isset($error["code"]) ? " (code " . $error["code"] . ")" : "";
        throw new Exception("WhatsApp error: " . $message . $code);
    }

    return $data;
}

// Uploads a file to WhatsApp and returns its media ID (valid for 30 days).
function wa_upload_media(string $filePath, string $mimeType, string $fileName): string
{
    $data = wa_graph_request(trim((string)(wa_config()["phone_number_id"] ?? "")) . "/media", [
        "messaging_product" => "whatsapp",
        "type" => $mimeType,
        "file" => new CURLFile($filePath, $mimeType, $fileName)
    ], true);

    $id = (string)($data["id"] ?? "");
    if ($id === "") {
        throw new Exception("WhatsApp did not return a media ID.");
    }
    return $id;
}

// Sends one message. $message is the type-specific part, e.g.
// ["type" => "text", "text" => ["body" => "Hi"]]. Returns the message ID.
function wa_send_message(string $to, array $message): string
{
    $number = wa_normalize_number($to);
    if ($number === "") {
        throw new Exception("Invalid mobile number: " . $to);
    }

    $data = wa_graph_request(trim((string)(wa_config()["phone_number_id"] ?? "")) . "/messages", array_merge([
        "messaging_product" => "whatsapp",
        "recipient_type" => "individual",
        "to" => $number
    ], $message));

    return (string)($data["messages"][0]["id"] ?? "");
}

function wa_send_text(string $to, string $text): string
{
    return wa_send_message($to, [
        "type" => "text",
        "text" => ["preview_url" => true, "body" => mb_substr($text, 0, 4096)]
    ]);
}

function wa_send_document(string $to, string $mediaId, string $fileName, string $caption = ""): string
{
    $document = ["id" => $mediaId, "filename" => $fileName];
    if ($caption !== "") {
        $document["caption"] = mb_substr($caption, 0, 1024);
    }
    return wa_send_message($to, ["type" => "document", "document" => $document]);
}

// $bodyParams: values for {{1}}, {{2}}, ... (list) or, for templates with
// named parameters, ["customer_name" => "Rahul", ...].
// $header: optional header parameter, e.g.
// ["type" => "document", "document" => ["id" => ..., "filename" => ...]]
// or ["type" => "text", "text" => "..."].
function wa_send_template(string $to, string $name, string $language, array $bodyParams = [], ?array $header = null): string
{
    return wa_send_message($to, [
        "type" => "template",
        "template" => wa_build_template($name, $language, $bodyParams, $header)
    ]);
}

function wa_build_template(string $name, string $language, array $bodyParams = [], ?array $header = null): array
{
    $toParams = function (array $values): array {
        $params = [];
        foreach ($values as $key => $value) {
            $param = ["type" => "text", "text" => wa_param_text($value)];
            if (is_string($key) && !ctype_digit($key)) {
                $param["parameter_name"] = $key;
            }
            $params[] = $param;
        }
        return $params;
    };

    $components = [];
    if ($header) {
        if (($header["type"] ?? "") === "text") {
            $header["text"] = wa_param_text($header["text"] ?? "", 60);
        }
        $components[] = ["type" => "header", "parameters" => [$header]];
    }
    if ($bodyParams) {
        $components[] = ["type" => "body", "parameters" => $toParams($bodyParams)];
    }

    $template = ["name" => $name, "language" => ["code" => $language]];
    if ($components) {
        $template["components"] = $components;
    }
    return $template;
}

function wa_graph_get(string $path, array $query = []): array
{
    if (!wa_is_configured()) {
        throw new Exception("WhatsApp API is not set up. Fill in serverphp/whatsapp_config.php.");
    }

    $ch = curl_init(wa_graph_url($path) . ($query ? "?" . http_build_query($query) : ""));
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 30,
        CURLOPT_HTTPHEADER => ["Authorization: Bearer " . trim((string)(wa_config()["access_token"] ?? ""))]
    ]);
    $response = curl_exec($ch);
    if ($response === false) {
        $error = curl_error($ch);
        curl_close($ch);
        throw new Exception("Could not reach WhatsApp: " . $error);
    }
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    $data = json_decode((string)$response, true);
    if ($status < 200 || $status >= 300 || !is_array($data)) {
        $error = is_array($data) ? ($data["error"] ?? []) : [];
        throw new Exception("WhatsApp error: " . (string)($error["message"] ?? "HTTP " . $status));
    }
    return $data;
}

// Shows the customer blue ticks for a message they sent us.
function wa_mark_incoming_read(string $waMessageId): void
{
    wa_graph_request(trim((string)(wa_config()["phone_number_id"] ?? "")) . "/messages", [
        "messaging_product" => "whatsapp",
        "status" => "read",
        "message_id" => $waMessageId
    ]);
}

// ---------------------------------------------------------------------
// Message log (whatsapp_api_messages, database salescollection)
// ---------------------------------------------------------------------
function wa_db(): ?mysqli
{
    static $conn = null;
    if ($conn instanceof mysqli) {
        return $conn;
    }

    try {
        $db = @new mysqli("localhost", "root", "", "salescollection");
        if ($db->connect_error) {
            throw new Exception($db->connect_error);
        }
        $db->set_charset("utf8mb4");

        $db->query("
        CREATE TABLE IF NOT EXISTS whatsapp_api_messages (
            id INT AUTO_INCREMENT PRIMARY KEY,
            purpose VARCHAR(30) NOT NULL,
            to_number VARCHAR(20) NOT NULL,
            wa_message_id VARCHAR(128) DEFAULT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'sent',
            error TEXT,
            reference VARCHAR(255) DEFAULT NULL,
            message TEXT,
            sent_by VARCHAR(255) DEFAULT NULL,
            sent_by_uid VARCHAR(128) DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_wa_message (wa_message_id),
            INDEX idx_purpose (purpose),
            INDEX idx_reference (reference),
            INDEX idx_created (created_at)
        )
        ");

        // Added for delivery/read/reply tracking and campaigns.
        $columns = [
            "template_name" => "VARCHAR(255) DEFAULT NULL",
            "category" => "VARCHAR(30) DEFAULT NULL",
            "campaign_id" => "INT DEFAULT NULL",
            "customer_name" => "VARCHAR(255) DEFAULT NULL",
            "delivered_at" => "DATETIME DEFAULT NULL",
            "read_at" => "DATETIME DEFAULT NULL",
            "failed_at" => "DATETIME DEFAULT NULL",
            "replied_at" => "DATETIME DEFAULT NULL",
            "reply_text" => "TEXT"
        ];
        $existing = [];
        $result = $db->query("SHOW COLUMNS FROM whatsapp_api_messages");
        while ($result && ($row = $result->fetch_assoc())) {
            $existing[$row["Field"]] = true;
        }
        foreach ($columns as $name => $definition) {
            if (empty($existing[$name])) {
                $db->query("ALTER TABLE whatsapp_api_messages ADD COLUMN `$name` $definition");
            }
        }
        if (empty($existing["campaign_id"])) {
            $db->query("ALTER TABLE whatsapp_api_messages ADD INDEX idx_campaign (campaign_id), ADD INDEX idx_to (to_number)");
        }

        // Messages customers send to the business number (webhook).
        $db->query("
        CREATE TABLE IF NOT EXISTS whatsapp_incoming (
            id INT AUTO_INCREMENT PRIMARY KEY,
            wa_message_id VARCHAR(128) NOT NULL,
            from_number VARCHAR(20) NOT NULL,
            profile_name VARCHAR(255) DEFAULT NULL,
            type VARCHAR(30) NOT NULL DEFAULT 'text',
            body TEXT,
            media_id VARCHAR(128) DEFAULT NULL,
            context_message_id VARCHAR(128) DEFAULT NULL,
            seen_by_staff TINYINT(1) NOT NULL DEFAULT 0,
            received_at DATETIME NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_incoming (wa_message_id),
            INDEX idx_from (from_number),
            INDEX idx_received (received_at)
        )
        ");

        // Bulk sends (marketing / utility campaigns).
        $db->query("
        CREATE TABLE IF NOT EXISTS whatsapp_campaigns (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            template_name VARCHAR(255) NOT NULL,
            language VARCHAR(20) NOT NULL,
            category VARCHAR(30) DEFAULT NULL,
            total INT NOT NULL DEFAULT 0,
            sent_by VARCHAR(255) DEFAULT NULL,
            sent_by_uid VARCHAR(128) DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        ");

        // Customers who replied STOP: never sent marketing again.
        $db->query("
        CREATE TABLE IF NOT EXISTS whatsapp_optout (
            number VARCHAR(20) PRIMARY KEY,
            reason VARCHAR(255) DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        ");
    } catch (Throwable $e) {
        error_log("WhatsApp log DB error: " . $e->getMessage());
        return null;
    }

    $conn = $db;
    return $conn;
}

function wa_log_message(array $row): void
{
    $db = wa_db();
    if (!$db) {
        return;
    }

    try {
        wa_insert_log($db, $row);
    } catch (Throwable $e) {
        error_log("WhatsApp log save failed: " . $e->getMessage());
    }
}

function wa_insert_log(mysqli $db, array $row): void
{
    $stmt = $db->prepare("
        INSERT INTO whatsapp_api_messages
            (purpose, to_number, wa_message_id, status, error, reference, message, sent_by, sent_by_uid,
             template_name, category, campaign_id, customer_name, failed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? = 'failed', NOW(), NULL))
    ");
    if (!$stmt) {
        error_log("WhatsApp log prepare failed: " . $db->error);
        return;
    }

    $values = [
        mb_substr((string)($row["purpose"] ?? ""), 0, 30),
        mb_substr((string)($row["to_number"] ?? ""), 0, 20),
        ($row["wa_message_id"] ?? "") !== "" ? (string)$row["wa_message_id"] : null,
        (string)($row["status"] ?? "sent"),
        isset($row["error"]) ? (string)$row["error"] : null,
        isset($row["reference"]) ? mb_substr((string)$row["reference"], 0, 255) : null,
        isset($row["message"]) ? (string)$row["message"] : null,
        isset($row["sent_by"]) ? mb_substr((string)$row["sent_by"], 0, 255) : null,
        isset($row["sent_by_uid"]) ? (string)$row["sent_by_uid"] : null,
        isset($row["template_name"]) ? mb_substr((string)$row["template_name"], 0, 255) : null,
        isset($row["category"]) ? mb_substr((string)$row["category"], 0, 30) : null,
        isset($row["campaign_id"]) ? (int)$row["campaign_id"] : null,
        isset($row["customer_name"]) ? mb_substr((string)$row["customer_name"], 0, 255) : null,
        (string)($row["status"] ?? "sent")
    ];
    $stmt->bind_param("sssssssssssiss", ...$values);
    if (!$stmt->execute()) {
        error_log("WhatsApp log save failed: " . $stmt->error);
    }
    $stmt->close();
}

// Runs $send (returns a message ID) and logs the result either way.
function wa_send_logged(array $log, callable $send): string
{
    try {
        $messageId = $send();
        wa_log_message($log + ["wa_message_id" => $messageId, "status" => "sent"]);
        return $messageId;
    } catch (Throwable $e) {
        wa_log_message($log + ["status" => "failed", "error" => $e->getMessage()]);
        throw $e;
    }
}

// ---------------------------------------------------------------------
// Ready-made sends
// ---------------------------------------------------------------------

/*
 * Quotation PDF to a customer. Uses the approved "quotation" template
 * (document header + customer name / quotation no / amount). Without a
 * template it sends the PDF with $message as caption (24-hour window only).
 */
function wa_send_quotation(string $to, string $pdfPath, string $fileName, array $details, array $log = []): string
{
    $template = wa_template("quotation");
    $number = wa_normalize_number($to);

    return wa_send_logged($log + [
        "purpose" => "quotation",
        "template_name" => $template["name"] ?: null,
        "category" => "utility",
        "customer_name" => (string)($details["customer_name"] ?? ""),
        "to_number" => $number ?: $to,
        "reference" => (string)($details["quotation_no"] ?? ""),
        "message" => (string)($details["message"] ?? "")
    ], function () use ($to, $pdfPath, $fileName, $details, $template) {
        $mediaId = wa_upload_media($pdfPath, "application/pdf", $fileName);

        if ($template["name"] === "") {
            return wa_send_document($to, $mediaId, $fileName, (string)($details["message"] ?? ""));
        }

        return wa_send_template($to, $template["name"], $template["language"], [
            $details["customer_name"] ?? "Customer",
            $details["quotation_no"] ?? "-",
            $details["amount"] ?? "-"
        ], [
            "type" => "document",
            "document" => ["id" => $mediaId, "filename" => $fileName]
        ]);
    });
}

function wa_send_password_link(string $to, string $name, string $link, string $loginId, array $log = []): string
{
    $template = wa_template("password_link");
    $number = wa_normalize_number($to);
    $text = "Hi " . ($name ?: "there") . ", use this link to set a new password for your Everest Agencies login:\n"
        . $link . "\n\nLogin ID: " . $loginId . "\nThe link works once and expires in 1 hour.";

    return wa_send_logged($log + [
        "purpose" => "password_link",
        "template_name" => $template["name"] ?: null,
        "category" => "utility",
        "customer_name" => $name,
        "to_number" => $number ?: $to,
        "reference" => $loginId,
        "message" => $text
    ], function () use ($to, $name, $link, $loginId, $template, $text) {
        if ($template["name"] === "") {
            return wa_send_text($to, $text);
        }
        return wa_send_template($to, $template["name"], $template["language"], [
            $name ?: "there",
            $link,
            $loginId
        ]);
    });
}

/*
 * Internal alert to every number in "alert_numbers". Never throws: returns
 * ["sent" => n, "errors" => [...]] so a failed alert cannot break the page
 * that triggered it.
 */
function wa_send_alert(string $text, array $log = []): array
{
    $result = ["sent" => 0, "errors" => []];

    if (!wa_is_configured()) {
        $result["errors"][] = "WhatsApp API is not set up.";
        return $result;
    }

    $numbers = wa_config()["alert_numbers"] ?? [];
    if (!is_array($numbers) || !$numbers) {
        $result["errors"][] = "No alert_numbers in whatsapp_config.php.";
        return $result;
    }

    $template = wa_template("alert");

    foreach ($numbers as $to) {
        $to = (string)$to;
        try {
            wa_send_logged($log + [
                "purpose" => "alert",
                "template_name" => $template["name"] ?: null,
                "category" => "utility",
                "to_number" => wa_normalize_number($to) ?: $to,
                "message" => $text
            ], function () use ($to, $text, $template) {
                if ($template["name"] === "") {
                    return wa_send_text($to, $text);
                }
                return wa_send_template($to, $template["name"], $template["language"], [$text]);
            });
            $result["sent"]++;
        } catch (Throwable $e) {
            error_log("WhatsApp alert error: " . $e->getMessage());
            $result["errors"][] = $e->getMessage();
        }
    }

    return $result;
}

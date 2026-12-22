<?php
/*
 * WhatsApp Center add-on: Meta Cloud API helpers (prefix wac_, tables wac_*),
 * separate from the existing whatsapp_api.php so both can run side by side.
 *
 * Sends messages from the business mobile numbers in the wac_numbers table
 * (WhatsApp Center → Numbers, Admin only). The first number is created from
 * phone_number_id / business_account_id in wa_center_config.php and is the
 * default: password links, alerts and every page that does not choose a
 * number use it. The access token always comes from wa_center_config.php
 * (one System User token can send from every number it has access to).
 *
 * No output and no headers here, so any PHP file can include it, e.g. to
 * send an alert:
 *
 *     require_once __DIR__ . '/wa_center_lib.php';
 *     wac_send_alert("New enquiry EV/123 from Rahul");
 *
 * To send from another number: wac_use_number(wac_find_number($db, $id));
 *
 * Every message sent is stored in the wac_messages table (with number_id),
 * and wa_center_webhook.php updates its status (sent / delivered / read / failed).
 *
 * Needs PHP's curl extension and outbound HTTPS to graph.facebook.com.
 */

// ---------------------------------------------------------------------
// Database connection: uses db_connect.php when it is on the server
// (cPanel: each database has its own MySQL user), otherwise localhost root.
// ---------------------------------------------------------------------
if (file_exists(__DIR__ . '/db_connect.php')) {
    require_once __DIR__ . '/db_connect.php';
}

function wac_connect($database)
{
    try {
        $conn = function_exists('db_connect')
            ? db_connect($database)
            : @new mysqli("localhost", "root", "", $database);
    } catch (Throwable $e) {
        error_log("WhatsApp Center DB connect error: " . $e->getMessage());
        return null;
    }

    if (!($conn instanceof mysqli) || $conn->connect_error) {
        return null;
    }

    $conn->set_charset("utf8mb4");
    return $conn;
}

/*
 * Start of every WhatsApp Center endpoint (same pattern as the other
 * serverphp files): PHP warnings never go into the JSON, and a fatal
 * error comes back as a JSON message instead of a blank 500.
 */
function wac_begin_json()
{
    ini_set('display_errors', 0);
    error_reporting(E_ALL);
    ob_start();

    register_shutdown_function(function () {
        $e = error_get_last();
        if ($e && in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) {
            while (ob_get_level() > 0) {
                ob_end_clean();
            }
            if (!headers_sent()) {
                http_response_code(500);
                header("Content-Type: application/json; charset=UTF-8");
            }
            echo json_encode([
                "success" => false,
                "status" => "error",
                "message" => $e['message'] . " (" . basename($e['file']) . " line " . $e['line'] . ")"
            ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        }
    });

    // Database errors become exceptions, caught and returned as JSON.
    mysqli_report(MYSQLI_REPORT_ERROR | MYSQLI_REPORT_STRICT);
}

// Drops anything the included files printed (stray spaces, notices).
function wac_clean_output()
{
    if (ob_get_level() > 0 && ob_get_length()) {
        ob_clean();
    }
}

/*
 * Some servers (cPanel/Apache CGI) drop the Authorization header. The page
 * also sends the Firebase token as "idToken" in the body; put it back in
 * place so firebase_auth.php finds it.
 */
function wac_use_body_token(array $input)
{
    $hasHeader = !empty($_SERVER["HTTP_AUTHORIZATION"]) || !empty($_SERVER["REDIRECT_HTTP_AUTHORIZATION"]);
    $token = trim((string)($input["idToken"] ?? ""));
    if (!$hasHeader && $token !== "") {
        $_SERVER["HTTP_AUTHORIZATION"] = "Bearer " . $token;
    }
}

function wac_config()
{
    static $config = null;
    if ($config !== null) {
        return $config;
    }

    $file = __DIR__ . "/wa_center_config.php";
    $loaded = is_file($file) ? require $file : [];
    $config = is_array($loaded) ? $loaded : [];
    return $config;
}

// ---------------------------------------------------------------------
// Business numbers (wac_numbers). The "current" number is the one every
// send, upload and template call below uses; the default number unless a
// page chose another one with wac_use_number().
// ---------------------------------------------------------------------
$GLOBALS["wac_current_number"] = null;

function wac_use_number($number)
{
    $GLOBALS["wac_current_number"] = is_array($number) ? $number : null;
}

function wac_current_number()
{
    if (is_array($GLOBALS["wac_current_number"] ?? null)) {
        return $GLOBALS["wac_current_number"];
    }
    $db = wac_db();
    return $db ? wac_default_number($db) : null;
}

function wac_current_number_id()
{
    $number = wac_current_number();
    return $number ? (int)$number["id"] : null;
}

// Phone number ID of the current number (wa_center_config.php if the
// numbers table cannot be read).
function wac_phone_id()
{
    $number = wac_current_number();
    $id = $number ? trim((string)$number["phone_number_id"]) : "";
    return $id !== "" ? $id : trim((string)(wac_config()["phone_number_id"] ?? ""));
}

function wac_number_clean(array $row)
{
    $row["id"] = (int)$row["id"];
    $row["is_default"] = (bool)$row["is_default"];
    $row["active"] = (bool)$row["active"];
    return $row;
}

function wac_numbers(mysqli $db, bool $activeOnly = false)
{
    $result = $db->query("
        SELECT id, label, phone_number_id, business_account_id, display_number, verified_name, is_default, active
        FROM wac_numbers " . ($activeOnly ? "WHERE active = 1" : "") . "
        ORDER BY is_default DESC, label ASC, id ASC
    ");
    return array_map("wac_number_clean", $result->fetch_all(MYSQLI_ASSOC));
}

function wac_find_number(mysqli $db, int $id)
{
    if ($id <= 0) {
        return null;
    }
    $stmt = $db->prepare("SELECT id, label, phone_number_id, business_account_id, display_number, verified_name, is_default, active FROM wac_numbers WHERE id = ?");
    $stmt->bind_param("i", $id);
    $stmt->execute();
    $row = $stmt->get_result()->fetch_assoc();
    $stmt->close();
    return $row ? wac_number_clean($row) : null;
}

// For the webhook: which of our numbers a notification belongs to.
function wac_find_number_by_phone_id(mysqli $db, string $phoneId)
{
    static $cache = [];
    $phoneId = trim($phoneId);
    if ($phoneId === "") {
        return null;
    }
    if (!array_key_exists($phoneId, $cache)) {
        $stmt = $db->prepare("SELECT id, label, phone_number_id, business_account_id, display_number, verified_name, is_default, active FROM wac_numbers WHERE phone_number_id = ?");
        $stmt->bind_param("s", $phoneId);
        $stmt->execute();
        $row = $stmt->get_result()->fetch_assoc();
        $stmt->close();
        $cache[$phoneId] = $row ? wac_number_clean($row) : null;
    }
    return $cache[$phoneId];
}

function wac_default_number(mysqli $db)
{
    $result = $db->query("
        SELECT id, label, phone_number_id, business_account_id, display_number, verified_name, is_default, active
        FROM wac_numbers ORDER BY is_default DESC, active DESC, id ASC LIMIT 1
    ");
    $row = $result ? $result->fetch_assoc() : null;
    return $row ? wac_number_clean($row) : null;
}

// The active number Admin assigned to this user, or null.
function wac_user_number(mysqli $db, string $uid)
{
    if ($uid === "") {
        return null;
    }
    $stmt = $db->prepare("
        SELECT n.id, n.label, n.phone_number_id, n.business_account_id, n.display_number, n.verified_name, n.is_default, n.active
        FROM wac_number_users u
        JOIN wac_numbers n ON n.id = u.number_id AND n.active = 1
        WHERE u.uid = ?
    ");
    $stmt->bind_param("s", $uid);
    $stmt->execute();
    $row = $stmt->get_result()->fetch_assoc();
    $stmt->close();
    return $row ? wac_number_clean($row) : null;
}

function wac_is_configured()
{
    return trim((string)(wac_config()["access_token"] ?? "")) !== "" && wac_phone_id() !== "";
}

function wac_template(string $key)
{
    $template = wac_config()["templates"][$key] ?? [];
    return [
        "name" => trim((string)($template["name"] ?? "")),
        "language" => trim((string)($template["language"] ?? "en")) ?: "en"
    ];
}

// "98765 43210", "09876543210", "+91 98765-43210" → "919876543210".
function wac_normalize_number(string $number)
{
    $digits = preg_replace('/\D/', '', $number);
    $country = (string)(wac_config()["default_country_code"] ?? "91");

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
function wac_param_text($value, int $max = 1000)
{
    $text = preg_replace('/[\r\n\t]+/', ' | ', trim((string)$value));
    $text = preg_replace('/ {2,}/', ' ', $text);
    $text = mb_substr($text, 0, $max);
    return $text === "" ? "-" : $text;
}

function wac_graph_url(string $path)
{
    $version = trim((string)(wac_config()["graph_version"] ?? "v23.0")) ?: "v23.0";
    $base = rtrim((string)(wac_config()["graph_base_url"] ?? "https://graph.facebook.com"), "/");
    return $base . "/" . $version . "/" . ltrim($path, "/");
}

// Sends a request to the Graph API. $body: array (sent as JSON) or, with
// $multipart, an array for multipart/form-data (CURLFile allowed).
function wac_graph_request(string $path, array $body, bool $multipart = false)
{
    if (!wac_is_configured()) {
        throw new Exception("WhatsApp API is not set up. Fill in serverphp/wa_center_config.php.");
    }

    $headers = ["Authorization: Bearer " . trim((string)(wac_config()["access_token"] ?? ""))];
    if (!$multipart) {
        $headers[] = "Content-Type: application/json";
    }

    $ch = curl_init(wac_graph_url($path));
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
function wac_upload_media(string $filePath, string $mimeType, string $fileName)
{
    $data = wac_graph_request(wac_phone_id() . "/media", [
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

// Sends one message from the current number. $message is the type-specific
// part, e.g. ["type" => "text", "text" => ["body" => "Hi"]]. Returns the message ID.
function wac_send_message(string $to, array $message)
{
    $number = wac_normalize_number($to);
    if ($number === "") {
        throw new Exception("Invalid mobile number: " . $to);
    }

    $data = wac_graph_request(wac_phone_id() . "/messages", array_merge([
        "messaging_product" => "whatsapp",
        "recipient_type" => "individual",
        "to" => $number
    ], $message));

    return (string)($data["messages"][0]["id"] ?? "");
}

function wac_send_text(string $to, string $text)
{
    return wac_send_message($to, [
        "type" => "text",
        "text" => ["preview_url" => true, "body" => mb_substr($text, 0, 4096)]
    ]);
}

function wac_send_document(string $to, string $mediaId, string $fileName, string $caption = "")
{
    $document = ["id" => $mediaId, "filename" => $fileName];
    if ($caption !== "") {
        $document["caption"] = mb_substr($caption, 0, 1024);
    }
    return wac_send_message($to, ["type" => "document", "document" => $document]);
}

// $bodyParams: values for {{1}}, {{2}}, ... (list) or, for templates with
// named parameters, ["customer_name" => "Rahul", ...].
// $header: optional header parameter, e.g.
// ["type" => "document", "document" => ["id" => ..., "filename" => ...]]
// or ["type" => "text", "text" => "..."].
function wac_send_template(string $to, string $name, string $language, array $bodyParams = [], array $header = null)
{
    return wac_send_message($to, [
        "type" => "template",
        "template" => wac_build_template($name, $language, $bodyParams, $header)
    ]);
}

function wac_build_template(string $name, string $language, array $bodyParams = [], array $header = null)
{
    $toParams = function (array $values) {
        $params = [];
        foreach ($values as $key => $value) {
            $param = ["type" => "text", "text" => wac_param_text($value)];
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
            $header["text"] = wac_param_text($header["text"] ?? "", 60);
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

function wac_graph_get(string $path, array $query = [])
{
    if (!wac_is_configured()) {
        throw new Exception("WhatsApp API is not set up. Fill in serverphp/wa_center_config.php.");
    }

    $ch = curl_init(wac_graph_url($path) . ($query ? "?" . http_build_query($query) : ""));
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 30,
        CURLOPT_HTTPHEADER => ["Authorization: Bearer " . trim((string)(wac_config()["access_token"] ?? ""))]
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

// ---------------------------------------------------------------------
// Message templates (create / delete from the web app)
// ---------------------------------------------------------------------

// Any Graph call: $method GET/POST/DELETE, $body string (raw) or array (JSON).
function wac_graph_call($method, $url, $body = null, array $extraHeaders = [], $auth = "Bearer")
{
    if (!wac_is_configured()) {
        throw new Exception("WhatsApp API is not set up. Fill in serverphp/wa_center_config.php.");
    }
    $headers = array_merge(
        ["Authorization: " . $auth . " " . trim((string)(wac_config()["access_token"] ?? ""))],
        $extraHeaders
    );
    if (is_array($body)) {
        $headers[] = "Content-Type: application/json";
        $body = json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    }

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 120,
        CURLOPT_HTTPHEADER => $headers
    ]);
    if ($body !== null) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
    }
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
        if (!empty($error["error_user_title"])) {
            $message = $error["error_user_title"] . ": " . $message;
        }
        throw new Exception("WhatsApp error: " . $message);
    }
    return $data;
}

// WhatsApp Business Account of the current number (templates live there).
function wac_waba_id()
{
    $number = wac_current_number();
    $id = $number ? trim((string)($number["business_account_id"] ?? "")) : "";
    if ($id === "") {
        $id = trim((string)(wac_config()["business_account_id"] ?? ""));
    }
    if ($id === "") {
        throw new Exception("Set the WhatsApp Business Account ID for this number (WhatsApp Center → Numbers).");
    }
    return $id;
}

// Creates a template; Meta reviews it (usually minutes). Returns {id, status, category}.
function wac_create_template(array $template)
{
    return wac_graph_call("POST", wac_graph_url(wac_waba_id() . "/message_templates"), $template);
}

// Deletes a template (every language with this name).
function wac_delete_template($name)
{
    return wac_graph_call("DELETE", wac_graph_url(wac_waba_id() . "/message_templates") . "?" . http_build_query(["name" => $name]));
}

/*
 * Sample image/document/video for a template header. Meta needs it
 * uploaded with the Resumable Upload API, which uses the App ID
 * ("app_id" in wa_center_config.php). Returns the handle for
 * example.header_handle.
 */
function wac_upload_template_sample($filePath, $mimeType, $fileName)
{
    $appId = trim((string)(wac_config()["app_id"] ?? ""));
    if ($appId === "") {
        throw new Exception("Set app_id in wa_center_config.php to use image/document/video headers.");
    }
    $size = filesize($filePath);
    $session = wac_graph_call("POST", wac_graph_url($appId . "/uploads") . "?" . http_build_query([
        "file_name" => $fileName,
        "file_length" => $size,
        "file_type" => $mimeType
    ]));
    $sessionId = (string)($session["id"] ?? "");
    if ($sessionId === "") {
        throw new Exception("WhatsApp did not start the upload.");
    }
    $result = wac_graph_call(
        "POST",
        wac_graph_url($sessionId),
        (string)file_get_contents($filePath),
        ["file_offset: 0", "Content-Type: application/octet-stream"],
        "OAuth"
    );
    $handle = (string)($result["h"] ?? "");
    if ($handle === "") {
        throw new Exception("WhatsApp did not return an upload handle.");
    }
    return $handle;
}

// Shows the customer blue ticks for a message they sent us (to the current number).
function wac_mark_incoming_read(string $waMessageId)
{
    wac_graph_request(wac_phone_id() . "/messages", [
        "messaging_product" => "whatsapp",
        "status" => "read",
        "message_id" => $waMessageId
    ]);
}

// ---------------------------------------------------------------------
// Message log (wac_messages, database salescollection)
// ---------------------------------------------------------------------

// Adds a column (and an index on it) when the table does not have it yet.
function wac_add_column(mysqli $db, string $table, string $column, string $definition, bool $index = false)
{
    $result = $db->query("SHOW COLUMNS FROM `$table` LIKE '" . $db->real_escape_string($column) . "'");
    if ($result && $result->num_rows === 0) {
        $db->query("ALTER TABLE `$table` ADD COLUMN `$column` $definition" . ($index ? ", ADD INDEX idx_$column (`$column`)" : ""));
    }
}

function wac_db()
{
    static $conn = null;
    static $connecting = false;
    if ($conn instanceof mysqli) {
        return $conn;
    }
    if ($connecting) {
        return null;
    }
    $connecting = true;

    try {
        $db = wac_connect((string)(wac_config()["database"] ?? "salescollection") ?: "salescollection");
        if (!$db) {
            throw new Exception("Could not connect to the database.");
        }

        $db->query("
        CREATE TABLE IF NOT EXISTS wac_messages (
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
        $result = $db->query("SHOW COLUMNS FROM wac_messages");
        while ($result && ($row = $result->fetch_assoc())) {
            $existing[$row["Field"]] = true;
        }
        foreach ($columns as $name => $definition) {
            if (empty($existing[$name])) {
                $db->query("ALTER TABLE wac_messages ADD COLUMN `$name` $definition");
            }
        }
        if (empty($existing["campaign_id"])) {
            $db->query("ALTER TABLE wac_messages ADD INDEX idx_campaign (campaign_id), ADD INDEX idx_to (to_number)");
        }

        // Messages customers send to the business numbers (webhook).
        $db->query("
        CREATE TABLE IF NOT EXISTS wac_incoming (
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
        CREATE TABLE IF NOT EXISTS wac_campaigns (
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

        // Customers who replied STOP: never sent marketing again (from any number).
        $db->query("
        CREATE TABLE IF NOT EXISTS wac_optout (
            number VARCHAR(20) PRIMARY KEY,
            reason VARCHAR(255) DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        ");

        // Every call Meta makes to wa_center_webhook.php (for "Check setup":
        // shows whether Meta reaches the webhook and whether the signature
        // matches). Only a short summary is kept, not the customer data.
        $db->query("
        CREATE TABLE IF NOT EXISTS wac_webhook_log (
            id INT AUTO_INCREMENT PRIMARY KEY,
            result VARCHAR(20) NOT NULL,
            statuses VARCHAR(255) DEFAULT NULL,
            incoming INT NOT NULL DEFAULT 0,
            matched INT NOT NULL DEFAULT 0,
            note VARCHAR(500) DEFAULT NULL,
            received_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_received (received_at)
        )
        ");

        // Business numbers messages are sent from (WhatsApp Center → Numbers).
        $db->query("
        CREATE TABLE IF NOT EXISTS wac_numbers (
            id INT AUTO_INCREMENT PRIMARY KEY,
            label VARCHAR(100) NOT NULL,
            phone_number_id VARCHAR(64) NOT NULL,
            business_account_id VARCHAR(64) DEFAULT NULL,
            display_number VARCHAR(30) DEFAULT NULL,
            verified_name VARCHAR(255) DEFAULT NULL,
            is_default TINYINT(1) NOT NULL DEFAULT 0,
            active TINYINT(1) NOT NULL DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uniq_phone_number_id (phone_number_id)
        )
        ");

        // Which number each user sends from (one number per user).
        $db->query("
        CREATE TABLE IF NOT EXISTS wac_number_users (
            uid VARCHAR(128) PRIMARY KEY,
            user_name VARCHAR(255) DEFAULT NULL,
            number_id INT NOT NULL,
            assigned_by VARCHAR(255) DEFAULT NULL,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_number (number_id)
        )
        ");

        // Every message, incoming message and campaign belongs to one number.
        wac_add_column($db, "wac_messages", "number_id", "INT DEFAULT NULL", true);
        wac_add_column($db, "wac_incoming", "number_id", "INT DEFAULT NULL", true);
        wac_add_column($db, "wac_campaigns", "number_id", "INT DEFAULT NULL", true);

        // The number in wa_center_config.php is the first (default) number.
        $configPhoneId = trim((string)(wac_config()["phone_number_id"] ?? ""));
        $count = (int)$db->query("SELECT COUNT(*) FROM wac_numbers")->fetch_row()[0];
        if ($count === 0 && $configPhoneId !== "") {
            $label = "Main number";
            $waba = trim((string)(wac_config()["business_account_id"] ?? ""));
            $stmt = $db->prepare("INSERT INTO wac_numbers (label, phone_number_id, business_account_id, is_default, active) VALUES (?, ?, ?, 1, 1)");
            $stmt->bind_param("sss", $label, $configPhoneId, $waba);
            $stmt->execute();
            $stmt->close();
        }

        // Rows saved before numbers existed, or by other files that do not
        // know about numbers (whatsapp_api.php sync), belong to the default.
        $default = wac_default_number($db);
        if ($default) {
            foreach (["wac_messages", "wac_incoming", "wac_campaigns"] as $table) {
                $stmt = $db->prepare("UPDATE `$table` SET number_id = ? WHERE number_id IS NULL");
                $stmt->bind_param("i", $default["id"]);
                $stmt->execute();
                $stmt->close();
            }
        }
    } catch (Throwable $e) {
        error_log("WhatsApp log DB error: " . $e->getMessage());
        $connecting = false;
        return null;
    }

    $conn = $db;
    $connecting = false;
    return $conn;
}

// One row per webhook call; keeps the newest 500.
function wac_log_webhook(string $result, string $statuses = "", int $incoming = 0, int $matched = 0, string $note = "")
{
    $db = wac_db();
    if (!$db) {
        return;
    }
    try {
        $stmt = $db->prepare("INSERT INTO wac_webhook_log (result, statuses, incoming, matched, note) VALUES (?, ?, ?, ?, ?)");
        $statuses = mb_substr($statuses, 0, 255);
        $note = mb_substr($note, 0, 500);
        $stmt->bind_param("ssiis", $result, $statuses, $incoming, $matched, $note);
        $stmt->execute();
        $stmt->close();
        if (mt_rand(1, 50) === 1) {
            $db->query("DELETE FROM wac_webhook_log WHERE id < (SELECT id FROM (SELECT id FROM wac_webhook_log ORDER BY id DESC LIMIT 1 OFFSET 500) AS t)");
        }
    } catch (Throwable $e) {
        error_log("WhatsApp webhook log failed: " . $e->getMessage());
    }
}

function wac_log_message(array $row)
{
    $db = wac_db();
    if (!$db) {
        return;
    }

    try {
        wac_insert_log($db, $row);
    } catch (Throwable $e) {
        error_log("WhatsApp log save failed: " . $e->getMessage());
    }
}

function wac_insert_log(mysqli $db, array $row)
{
    $stmt = $db->prepare("
        INSERT INTO wac_messages
            (purpose, to_number, wa_message_id, status, error, reference, message, sent_by, sent_by_uid,
             template_name, category, campaign_id, customer_name, number_id, failed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? = 'failed', NOW(), NULL))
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
        isset($row["number_id"]) ? (int)$row["number_id"] : wac_current_number_id(),
        (string)($row["status"] ?? "sent")
    ];
    $stmt->bind_param("sssssssssssisis", ...$values);
    if (!$stmt->execute()) {
        error_log("WhatsApp log save failed: " . $stmt->error);
    }
    $stmt->close();
}

// Runs $send (returns a message ID) and logs the result either way.
function wac_send_logged(array $log, callable $send)
{
    try {
        $messageId = $send();
        wac_log_message($log + ["wa_message_id" => $messageId, "status" => "sent"]);
        return $messageId;
    } catch (Throwable $e) {
        wac_log_message($log + ["status" => "failed", "error" => $e->getMessage()]);
        throw $e;
    }
}

// ---------------------------------------------------------------------
// Ready-made sends (from the current number: the default one unless the
// page chose another)
// ---------------------------------------------------------------------

function wac_send_password_link(string $to, string $name, string $link, string $loginId, array $log = [])
{
    $template = wac_template("password_link");
    $number = wac_normalize_number($to);
    $text = "Hi " . ($name ?: "there") . ", use this link to set a new password for your Everest Agencies login:\n"
        . $link . "\n\nLogin ID: " . $loginId . "\nThe link works once and expires in 1 hour.";

    return wac_send_logged($log + [
        "purpose" => "password_link",
        "template_name" => $template["name"] ?: null,
        "category" => "utility",
        "customer_name" => $name,
        "to_number" => $number ?: $to,
        "reference" => $loginId,
        "message" => $text
    ], function () use ($to, $name, $link, $loginId, $template, $text) {
        if ($template["name"] === "") {
            return wac_send_text($to, $text);
        }
        return wac_send_template($to, $template["name"], $template["language"], [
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
function wac_send_alert(string $text, array $log = [])
{
    $result = ["sent" => 0, "errors" => []];

    if (!wac_is_configured()) {
        $result["errors"][] = "WhatsApp API is not set up.";
        return $result;
    }

    $numbers = wac_config()["alert_numbers"] ?? [];
    if (!is_array($numbers) || !$numbers) {
        $result["errors"][] = "No alert_numbers in wa_center_config.php.";
        return $result;
    }

    $template = wac_template("alert");

    foreach ($numbers as $to) {
        $to = (string)$to;
        try {
            wac_send_logged($log + [
                "purpose" => "alert",
                "template_name" => $template["name"] ?: null,
                "category" => "utility",
                "to_number" => wac_normalize_number($to) ?: $to,
                "message" => $text
            ], function () use ($to, $text, $template) {
                if ($template["name"] === "") {
                    return wac_send_text($to, $text);
                }
                return wac_send_template($to, $template["name"], $template["language"], [$text]);
            });
            $result["sent"]++;
        } catch (Throwable $e) {
            error_log("WhatsApp alert error: " . $e->getMessage());
            $result["errors"][] = $e->getMessage();
        }
    }

    return $result;
}

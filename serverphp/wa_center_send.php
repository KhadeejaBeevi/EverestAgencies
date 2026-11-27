<?php
/*
 * Sends WhatsApp messages from the business number (Meta Cloud API).
 *
 * POST JSON {action: "password_link", mobile, name, link, login_id}  (Admin)
 * POST JSON {action: "alert", message}       (any logged-in user)
 *     → to the alert_numbers in wa_center_config.php.
 * POST JSON {action: "status"}               (any logged-in user)
 *     → {configured: true/false} so pages can show or hide API buttons.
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

function wac_respond(int $status, array $data)
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

if ($_SERVER["REQUEST_METHOD"] !== "POST") {
    wac_respond(405, ["success" => false, "message" => "POST required"]);
}

$isMultipart = stripos((string)($_SERVER["CONTENT_TYPE"] ?? ""), "multipart/form-data") !== false;
$input = $isMultipart ? $_POST : json_decode((string)file_get_contents("php://input"), true);
if (!is_array($input)) {
    $input = [];
}

$field = function (string $key, int $max = 255) use ($input) {
    return mb_substr(trim((string)($input[$key] ?? "")), 0, $max);
};

$action = strtolower($field("action", 30));

// Who sends it always comes from the verified login.
wac_use_body_token($input);
$user = firebase_require_user();
$log = ["sent_by" => $user["name"], "sent_by_uid" => $user["uid"]];

try {
    if ($action === "status") {
        $config = wac_config();
        wac_respond(200, [
            "success" => true,
            "configured" => wac_is_configured(),
            "templates" => [
                "password_link" => wac_template("password_link")["name"] !== "",
                "alert" => wac_template("alert")["name"] !== ""
            ],
            "alert_numbers" => is_array($config["alert_numbers"] ?? null) ? count($config["alert_numbers"]) : 0
        ]);
    }

    if (!wac_is_configured()) {
        wac_respond(503, [
            "success" => false,
            "message" => "WhatsApp API is not set up yet. Ask the admin to fill in serverphp/wa_center_config.php."
        ]);
    }

    // -----------------------------------------------------------------
    // PASSWORD RESET LINK → USER (Admin only)
    // -----------------------------------------------------------------
    if ($action === "password_link") {
        if (empty($user["is_admin"])) {
            wac_respond(403, ["success" => false, "message" => "Only Admin can send password links."]);
        }

        $mobile = $field("mobile", 30);
        $link = $field("link", 2000);
        if (wac_normalize_number($mobile) === "") {
            wac_respond(400, ["success" => false, "message" => "Invalid mobile number."]);
        }
        if (!preg_match('#^https://#i', $link)) {
            wac_respond(400, ["success" => false, "message" => "Invalid reset link."]);
        }

        $messageId = wac_send_password_link($mobile, $field("name", 100), $link, $field("login_id"), $log);
        wac_respond(200, ["success" => true, "message_id" => $messageId]);
    }

    // -----------------------------------------------------------------
    // ALERT → ADMIN / OWNER NUMBER(S)
    // -----------------------------------------------------------------
    if ($action === "alert") {
        $message = trim(mb_substr((string)($input["message"] ?? ""), 0, 900));
        if ($message === "") {
            wac_respond(400, ["success" => false, "message" => "Alert message is empty."]);
        }

        $result = wac_send_alert($message . " (by " . $user["name"] . ")", $log);
        wac_respond($result["sent"] > 0 ? 200 : 502, [
            "success" => $result["sent"] > 0,
            "sent" => $result["sent"],
            "message" => $result["errors"] ? implode(" ", $result["errors"]) : "Alert sent."
        ]);
    }

    wac_respond(400, ["success" => false, "message" => "Invalid action."]);

} catch (Throwable $e) {
    wac_respond(502, ["success" => false, "message" => $e->getMessage()]);
}

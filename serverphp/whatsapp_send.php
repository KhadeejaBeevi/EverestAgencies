<?php
/*
 * Sends WhatsApp messages from the business number (Meta Cloud API).
 *
 * POST multipart/form-data, action=quotation   (any logged-in user)
 *     pdf, mobile, quotation_no, customer_name, amount, message,
 *     order_no, party_name, template_id, template_name, quotation_amount
 *     → uploads the PDF and sends it to the customer; also recorded in
 *       whatsapp_send_log (send_type "api") for the WhatsApp log screen.
 *
 * POST JSON {action: "password_link", mobile, name, link, login_id}  (Admin)
 * POST JSON {action: "alert", message}       (any logged-in user)
 *     → to the alert_numbers in whatsapp_config.php.
 * POST JSON {action: "status"}               (any logged-in user)
 *     → {configured: true/false} so pages can show or hide API buttons.
 */

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';
require_once __DIR__ . '/whatsapp_api.php';

header("Content-Type: application/json; charset=UTF-8");
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key, x-api-key");

if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") {
    http_response_code(200);
    exit;
}

function wa_respond(int $status, array $data): void
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

if ($_SERVER["REQUEST_METHOD"] !== "POST") {
    wa_respond(405, ["success" => false, "message" => "POST required"]);
}

$isMultipart = stripos((string)($_SERVER["CONTENT_TYPE"] ?? ""), "multipart/form-data") !== false;
$input = $isMultipart ? $_POST : json_decode((string)file_get_contents("php://input"), true);
if (!is_array($input)) {
    $input = [];
}

$field = function (string $key, int $max = 255) use ($input): string {
    return mb_substr(trim((string)($input[$key] ?? "")), 0, $max);
};

$action = strtolower($field("action", 30));

// Who sends it always comes from the verified login.
$user = firebase_require_user();
$log = ["sent_by" => $user["name"], "sent_by_uid" => $user["uid"]];

try {
    if ($action === "status") {
        $config = wa_config();
        wa_respond(200, [
            "success" => true,
            "configured" => wa_is_configured(),
            "templates" => [
                "quotation" => wa_template("quotation")["name"] !== "",
                "password_link" => wa_template("password_link")["name"] !== "",
                "alert" => wa_template("alert")["name"] !== ""
            ],
            "alert_numbers" => is_array($config["alert_numbers"] ?? null) ? count($config["alert_numbers"]) : 0
        ]);
    }

    if (!wa_is_configured()) {
        wa_respond(503, [
            "success" => false,
            "message" => "WhatsApp API is not set up yet. Ask the admin to fill in serverphp/whatsapp_config.php."
        ]);
    }

    // -----------------------------------------------------------------
    // QUOTATION PDF → CUSTOMER
    // -----------------------------------------------------------------
    if ($action === "quotation") {
        $mobile = $field("mobile", 30);
        if (wa_normalize_number($mobile) === "") {
            wa_respond(400, ["success" => false, "message" => "Invalid mobile number."]);
        }

        $file = $_FILES["pdf"] ?? null;
        if (!$file || $file["error"] !== UPLOAD_ERR_OK) {
            wa_respond(400, ["success" => false, "message" => "Quotation PDF is missing or failed to upload."]);
        }
        if ($file["size"] <= 0 || $file["size"] > 100 * 1024 * 1024) {
            wa_respond(400, ["success" => false, "message" => "Invalid PDF size."]);
        }
        $handle = fopen($file["tmp_name"], "rb");
        $signature = $handle ? fread($handle, 5) : "";
        if ($handle) {
            fclose($handle);
        }
        if ($signature !== "%PDF-") {
            wa_respond(400, ["success" => false, "message" => "Uploaded file is not a PDF."]);
        }

        $quotationNo = $field("quotation_no", 100);
        $fileName = preg_replace('/[^A-Za-z0-9_.-]+/', '_', $field("file_name") ?: ("Quotation_" . $quotationNo . ".pdf"));
        if (!preg_match('/\.pdf$/i', $fileName)) {
            $fileName .= ".pdf";
        }
        $message = mb_substr((string)($input["message"] ?? ""), 0, 4000);

        $messageId = wa_send_quotation($mobile, $file["tmp_name"], $fileName, [
            "customer_name" => $field("customer_name") ?: "Customer",
            "quotation_no" => $quotationNo,
            "amount" => $field("amount", 50),
            "message" => $message
        ], $log);

        // Same log the WhatsApp log screen already shows.
        $logId = null;
        $db = wa_db();
        if ($db) try {
            $hasColumn = $db->query("SHOW COLUMNS FROM whatsapp_send_log LIKE 'wa_message_id'");
            if ($hasColumn && $hasColumn->num_rows === 0) {
                $db->query("ALTER TABLE whatsapp_send_log ADD COLUMN wa_message_id VARCHAR(128) DEFAULT NULL");
            }

            $stmt = $db->prepare("
                INSERT INTO whatsapp_send_log
                    (quotation_no, order_no, party_name, customer_name, mobile, quotation_amount,
                     send_type, template_id, template_name, message, pdf_attached,
                     sent_by, sent_by_uid, sent_by_email, wa_message_id)
                VALUES (?, ?, ?, ?, ?, ?, 'api', ?, ?, ?, 1, ?, ?, ?, ?)
            ");
            if ($stmt) {
                $orderNo = $field("order_no", 100);
                $partyName = $field("party_name");
                $customerName = $field("customer_name");
                $number = wa_normalize_number($mobile);
                $amount = is_numeric($input["quotation_amount"] ?? null) ? (float)$input["quotation_amount"] : null;
                $templateId = $field("template_id", 100);
                $templateName = $field("template_name");
                $stmt->bind_param(
                    "sssssdsssssss",
                    $quotationNo, $orderNo, $partyName, $customerName, $number, $amount,
                    $templateId, $templateName, $message,
                    $user["name"], $user["uid"], $user["email"], $messageId
                );
                if ($stmt->execute()) {
                    $logId = $stmt->insert_id;
                }
                $stmt->close();
            }
        } catch (Throwable $e) {
            // The message is already sent; only the log entry failed.
            error_log("WhatsApp send log error: " . $e->getMessage());
        }

        wa_respond(200, [
            "success" => true,
            "message_id" => $messageId,
            "log_id" => $logId,
            "sent_by" => $user["name"]
        ]);
    }

    // -----------------------------------------------------------------
    // PASSWORD RESET LINK → USER (Admin only)
    // -----------------------------------------------------------------
    if ($action === "password_link") {
        if (empty($user["is_admin"])) {
            wa_respond(403, ["success" => false, "message" => "Only Admin can send password links."]);
        }

        $mobile = $field("mobile", 30);
        $link = $field("link", 2000);
        if (wa_normalize_number($mobile) === "") {
            wa_respond(400, ["success" => false, "message" => "Invalid mobile number."]);
        }
        if (!preg_match('#^https://#i', $link)) {
            wa_respond(400, ["success" => false, "message" => "Invalid reset link."]);
        }

        $messageId = wa_send_password_link($mobile, $field("name", 100), $link, $field("login_id"), $log);
        wa_respond(200, ["success" => true, "message_id" => $messageId]);
    }

    // -----------------------------------------------------------------
    // ALERT → ADMIN / OWNER NUMBER(S)
    // -----------------------------------------------------------------
    if ($action === "alert") {
        $message = trim(mb_substr((string)($input["message"] ?? ""), 0, 900));
        if ($message === "") {
            wa_respond(400, ["success" => false, "message" => "Alert message is empty."]);
        }

        $result = wa_send_alert($message . " (by " . $user["name"] . ")", $log);
        wa_respond($result["sent"] > 0 ? 200 : 502, [
            "success" => $result["sent"] > 0,
            "sent" => $result["sent"],
            "message" => $result["errors"] ? implode(" ", $result["errors"]) : "Alert sent."
        ]);
    }

    wa_respond(400, ["success" => false, "message" => "Invalid action."]);

} catch (Throwable $e) {
    wa_respond(502, ["success" => false, "message" => $e->getMessage()]);
}

<?php

header("Content-Type: application/json; charset=UTF-8");
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key, x-api-key, X-Firebase-Token");

if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") {
    http_response_code(200);
    exit;
}

/*
 * Public "Is this really Everest Agencies?" page (/verify).
 *
 * No login: customers open it from a link in your Instagram bio, invoices
 * or WhatsApp auto-reply. It only reveals what is meant to be public (your
 * official WhatsApp numbers) and whether a number was confirmed fake.
 *
 * action "check":  {number} -> official / fake / unknown
 * action "report": {number, message} -> saved for Admin on the
 *                  Sales Desk's Protection tab
 *
 * Limits per IP address: 40 checks and 5 reports an hour.
 */

require_once __DIR__ . '/wa_protection_tables.php';

const WA_VERIFY_CHECKS_PER_HOUR = 40;
const WA_VERIFY_REPORTS_PER_HOUR = 5;

function verify_out(array $data): void
{
    echo json_encode(["success" => true] + $data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function verify_fail(string $message, int $status = 400): void
{
    http_response_code($status);
    echo json_encode(["success" => false, "message" => $message]);
    exit;
}

function verify_count(mysqli $conn, string $sql, string $types, array $params): int
{
    $stmt = $conn->prepare($sql);
    $stmt->bind_param($types, ...$params);
    $stmt->execute();
    $row = $stmt->get_result()->fetch_row();
    $stmt->close();
    return (int)($row[0] ?? 0);
}

$conn = new mysqli(
    "localhost",
    "root",
    "",
    "salescollection"
);

if ($conn->connect_error) {
    verify_fail("Service unavailable. Please try again later.", 500);
}

$conn->set_charset("utf8mb4");

try {
    wa_protection_create_tables($conn);

    $input = json_decode(file_get_contents("php://input"), true);
    if (!is_array($input)) {
        $input = [];
    }
    $action = strtolower(trim((string)($input["action"] ?? "")));
    $ip = substr((string)($_SERVER["REMOTE_ADDR"] ?? ""), 0, 64);
    $hourAgo = date("Y-m-d H:i:s", strtotime("-1 hour"));
    $now = date("Y-m-d H:i:s");

    // Official numbers, shown on the page before any check.
    if ($action === "official") {
        $result = $conn->query("SELECT number, label FROM wa_official_numbers ORDER BY id ASC");
        verify_out(["official" => $result->fetch_all(MYSQLI_ASSOC)]);
    }

    if ($action === "check") {
        $number = wa_normalize_number((string)($input["number"] ?? ""));
        if ($number === "") {
            verify_fail("Enter the full WhatsApp number, for example +91 98765 43210.");
        }
        $recent = verify_count($conn, "SELECT COUNT(*) FROM wa_verify_checks WHERE ip = ? AND created_at >= ?", "ss", [$ip, $hourAgo]);
        if ($recent >= WA_VERIFY_CHECKS_PER_HOUR) {
            verify_fail("Too many checks. Please try again in an hour.", 429);
        }

        $stmt = $conn->prepare("SELECT label FROM wa_official_numbers WHERE number = ?");
        $stmt->bind_param("s", $number);
        $stmt->execute();
        $official = $stmt->get_result()->fetch_assoc();
        $stmt->close();

        $fakeReports = verify_count($conn, "SELECT COUNT(*) FROM wa_reported_numbers WHERE number = ? AND verdict = 'fake'", "s", [$number]);

        $result = $official ? "official" : ($fakeReports > 0 ? "fake" : "unknown");

        $stmt = $conn->prepare("INSERT INTO wa_verify_checks (number, result, ip, created_at) VALUES (?, ?, ?, ?)");
        $stmt->bind_param("ssss", $number, $result, $ip, $now);
        $stmt->execute();
        $stmt->close();

        verify_out([
            "number" => $number,
            "result" => $result,
            "label" => $official["label"] ?? "",
            "reports" => $fakeReports,
        ]);
    }

    if ($action === "report") {
        $number = wa_normalize_number((string)($input["number"] ?? ""));
        if ($number === "") {
            verify_fail("Enter the full WhatsApp number that messaged you.");
        }
        $message = mb_substr(trim((string)($input["message"] ?? "")), 0, 1000);

        $recent = verify_count($conn, "SELECT COUNT(*) FROM wa_reported_numbers WHERE reporter_ip = ? AND created_at >= ?", "ss", [$ip, $hourAgo]);
        if ($recent >= WA_VERIFY_REPORTS_PER_HOUR) {
            verify_fail("Too many reports. Please try again in an hour.", 429);
        }

        // A new report keeps the verdict Admin already gave this number.
        $stmt = $conn->prepare("SELECT verdict, reviewed_by, reviewed_at FROM wa_reported_numbers WHERE number = ? ORDER BY id DESC LIMIT 1");
        $stmt->bind_param("s", $number);
        $stmt->execute();
        $previous = $stmt->get_result()->fetch_assoc() ?: ["verdict" => "", "reviewed_by" => null, "reviewed_at" => null];
        $stmt->close();

        $stmt = $conn->prepare("
            INSERT INTO wa_reported_numbers (number, message, reporter_ip, verdict, reviewed_by, reviewed_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        ");
        $stmt->bind_param(
            "sssssss",
            $number,
            $message,
            $ip,
            $previous["verdict"],
            $previous["reviewed_by"],
            $previous["reviewed_at"],
            $now
        );
        $stmt->execute();
        $stmt->close();

        verify_out([]);
    }

    verify_fail("Unknown action.");
} catch (Throwable $error) {
    error_log("wa_verify.php: " . $error->getMessage());
    verify_fail("Something went wrong. Please try again.", 500);
}

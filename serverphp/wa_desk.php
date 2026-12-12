<?php

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';

header("Content-Type: application/json; charset=UTF-8");
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key, x-api-key, X-Firebase-Token");

if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") {
    http_response_code(200);
    exit;
}

/*
 * WhatsApp Sales Desk (src/pages/WhatsAppDesk).
 *
 * The messages themselves still come from WhatsApp Center
 * (wa_center.php: inbox / thread / reply). This file only keeps what the
 * team adds on top of each chat:
 *   - who owns the chat, its stage (New, Talking, Quotation sent, Won, Lost),
 *     customer type, and whether it is done
 *   - internal notes and an activity log ("Anita took this chat")
 *   - shared quick replies
 *   - brand protection: official numbers and numbers customers reported
 *     on the public verify page (wa_verify.php)
 *
 * Every action needs a logged-in user. Changing quick replies, official
 * numbers and report verdicts needs Admin.
 */

// Minutes a customer may wait for a reply before the chat shows as Late.
const WA_DESK_REPLY_MINUTES = 15;

const WA_DESK_STAGES = ["new", "talking", "quoted", "won", "lost"];
const WA_DESK_SEGMENTS = ["", "retail", "dealer", "contractor", "institution"];

$conn = new mysqli(
    "localhost",
    "root",
    "",
    "salescollection"
);

if ($conn->connect_error) {
    http_response_code(500);
    echo json_encode([
        "success" => false,
        "message" => "Database connection failed: " . $conn->connect_error
    ]);
    exit;
}

$conn->set_charset("utf8mb4");

$conn->query("
    CREATE TABLE IF NOT EXISTS wa_desk_chats (
        number VARCHAR(20) PRIMARY KEY,
        stage VARCHAR(20) NOT NULL DEFAULT 'new',
        segment VARCHAR(20) NOT NULL DEFAULT '',
        assigned_uid VARCHAR(128) DEFAULT NULL,
        assigned_name VARCHAR(255) DEFAULT NULL,
        status VARCHAR(10) NOT NULL DEFAULT 'open',
        done_at DATETIME DEFAULT NULL,
        updated_by VARCHAR(255) DEFAULT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
");

$conn->query("
    CREATE TABLE IF NOT EXISTS wa_desk_notes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        number VARCHAR(20) NOT NULL,
        note TEXT NOT NULL,
        created_by VARCHAR(255) NOT NULL,
        created_at DATETIME NOT NULL,
        INDEX (number)
    )
");

$conn->query("
    CREATE TABLE IF NOT EXISTS wa_desk_events (
        id INT AUTO_INCREMENT PRIMARY KEY,
        number VARCHAR(20) NOT NULL,
        event VARCHAR(500) NOT NULL,
        created_by VARCHAR(255) NOT NULL,
        created_at DATETIME NOT NULL,
        INDEX (number)
    )
");

$conn->query("
    CREATE TABLE IF NOT EXISTS wa_desk_staff (
        uid VARCHAR(128) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        last_seen DATETIME NOT NULL
    )
");

$conn->query("
    CREATE TABLE IF NOT EXISTS wa_desk_quick_replies (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(100) NOT NULL,
        body TEXT NOT NULL,
        sort_order INT NOT NULL DEFAULT 0,
        updated_by VARCHAR(255) DEFAULT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
");

require_once __DIR__ . '/wa_protection_tables.php';
wa_protection_create_tables($conn);

function desk_out(array $data): void
{
    echo json_encode(["success" => true] + $data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function desk_fail(string $message, int $status = 400): void
{
    http_response_code($status);
    echo json_encode(["success" => false, "message" => $message]);
    exit;
}

// Runs a prepared statement. Returns the result set for SELECT, else true.
function desk_query(mysqli $conn, string $sql, string $types = "", array $params = [])
{
    $stmt = $conn->prepare($sql);
    if (!$stmt) {
        throw new Exception("Prepare failed: " . $conn->error);
    }
    if ($types !== "") {
        $stmt->bind_param($types, ...$params);
    }
    if (!$stmt->execute()) {
        throw new Exception("Query failed: " . $stmt->error);
    }
    $result = $stmt->get_result();
    $stmt->close();
    return $result ?: true;
}

function desk_rows($result): array
{
    $rows = [];
    while ($row = $result->fetch_assoc()) {
        $rows[] = $row;
    }
    $result->free();
    return $rows;
}

function desk_number(array $input): string
{
    $number = wa_normalize_number((string)($input["number"] ?? ""));
    if ($number === "") {
        desk_fail("A valid WhatsApp number is required.");
    }
    return $number;
}

function desk_require_admin(array $user): void
{
    if (!$user["is_admin"]) {
        desk_fail("Only Admin can change this.", 403);
    }
}

// Makes sure the chat has a row, so UPDATEs always hit something.
function desk_ensure_chat(mysqli $conn, string $number): void
{
    desk_query($conn, "INSERT IGNORE INTO wa_desk_chats (number) VALUES (?)", "s", [$number]);
}

function desk_event(mysqli $conn, string $number, string $event, string $by): void
{
    $now = date("Y-m-d H:i:s");
    desk_query(
        $conn,
        "INSERT INTO wa_desk_events (number, event, created_by, created_at) VALUES (?, ?, ?, ?)",
        "ssss",
        [$number, mb_substr($event, 0, 500), $by, $now]
    );
}

function desk_stage_label(string $stage): string
{
    return [
        "new" => "New",
        "talking" => "Talking",
        "quoted" => "Quotation sent",
        "won" => "Won",
        "lost" => "Lost",
    ][$stage] ?? $stage;
}

try {
    $user = firebase_require_user();
    $me = $user["name"];

    $input = json_decode(file_get_contents("php://input"), true);
    if (!is_array($input)) {
        $input = [];
    }
    $action = strtolower(trim((string)($input["action"] ?? "")));

    // Everyone who opens the desk can be given chats.
    desk_query(
        $conn,
        "INSERT INTO wa_desk_staff (uid, name, last_seen) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name), last_seen = VALUES(last_seen)",
        "sss",
        [$user["uid"], $me, date("Y-m-d H:i:s")]
    );

    // ---------------------------------------------------------------
    // Everything the desk needs on load (and on each refresh).
    // ---------------------------------------------------------------
    if ($action === "load") {
        $chats = desk_rows(desk_query($conn, "
            SELECT number, stage, segment, assigned_uid, assigned_name, status, done_at, updated_by, updated_at
            FROM wa_desk_chats
        "));
        $staff = desk_rows(desk_query($conn, "
            SELECT uid, name FROM wa_desk_staff ORDER BY name ASC
        "));
        $quickReplies = desk_rows(desk_query($conn, "
            SELECT id, title, body, sort_order FROM wa_desk_quick_replies
            ORDER BY sort_order ASC, id ASC
        "));
        $noteCounts = desk_rows(desk_query($conn, "
            SELECT number, COUNT(*) AS notes FROM wa_desk_notes GROUP BY number
        "));

        desk_out([
            "me" => ["uid" => $user["uid"], "name" => $me, "is_admin" => $user["is_admin"]],
            "chats" => $chats,
            "staff" => $staff,
            "quick_replies" => $quickReplies,
            "note_counts" => array_column($noteCounts, "notes", "number"),
            "settings" => ["reply_minutes" => WA_DESK_REPLY_MINUTES],
        ]);
    }

    // Notes and activity for one chat.
    if ($action === "chat_info") {
        $number = desk_number($input);
        $notes = desk_rows(desk_query(
            $conn,
            "SELECT id, note, created_by, created_at FROM wa_desk_notes WHERE number = ? ORDER BY created_at DESC, id DESC",
            "s",
            [$number]
        ));
        $events = desk_rows(desk_query(
            $conn,
            "SELECT id, event, created_by, created_at FROM wa_desk_events WHERE number = ? ORDER BY created_at ASC, id ASC LIMIT 200",
            "s",
            [$number]
        ));
        desk_out(["notes" => $notes, "events" => $events]);
    }

    // Give the chat to a team member ("" = nobody). Taking it yourself
    // is the same call with your own uid.
    if ($action === "assign") {
        $number = desk_number($input);
        $uid = trim((string)($input["uid"] ?? ""));
        desk_ensure_chat($conn, $number);

        if ($uid === "") {
            desk_query($conn, "UPDATE wa_desk_chats SET assigned_uid = NULL, assigned_name = NULL, updated_by = ? WHERE number = ?", "ss", [$me, $number]);
            desk_event($conn, $number, "$me unassigned this chat", $me);
            desk_out([]);
        }

        $rows = desk_rows(desk_query($conn, "SELECT name FROM wa_desk_staff WHERE uid = ?", "s", [$uid]));
        if (!$rows) {
            desk_fail("That team member has not opened the Sales Desk yet.");
        }
        $name = $rows[0]["name"];
        desk_query(
            $conn,
            "UPDATE wa_desk_chats SET assigned_uid = ?, assigned_name = ?, updated_by = ? WHERE number = ?",
            "ssss",
            [$uid, $name, $me, $number]
        );
        desk_event($conn, $number, $uid === $user["uid"] ? "$me took this chat" : "$me gave this chat to $name", $me);
        desk_out(["assigned_uid" => $uid, "assigned_name" => $name]);
    }

    // Stage and/or customer type.
    if ($action === "update") {
        $number = desk_number($input);
        desk_ensure_chat($conn, $number);

        if (array_key_exists("stage", $input)) {
            $stage = (string)$input["stage"];
            if (!in_array($stage, WA_DESK_STAGES, true)) {
                desk_fail("Unknown stage.");
            }
            desk_query($conn, "UPDATE wa_desk_chats SET stage = ?, updated_by = ? WHERE number = ?", "sss", [$stage, $me, $number]);
            desk_event($conn, $number, "$me moved this lead to " . desk_stage_label($stage), $me);
        }
        if (array_key_exists("segment", $input)) {
            $segment = (string)$input["segment"];
            if (!in_array($segment, WA_DESK_SEGMENTS, true)) {
                desk_fail("Unknown customer type.");
            }
            desk_query($conn, "UPDATE wa_desk_chats SET segment = ?, updated_by = ? WHERE number = ?", "sss", [$segment, $me, $number]);
        }
        desk_out([]);
    }

    if ($action === "done" || $action === "reopen") {
        $number = desk_number($input);
        desk_ensure_chat($conn, $number);
        if ($action === "done") {
            desk_query($conn, "UPDATE wa_desk_chats SET status = 'done', done_at = ?, updated_by = ? WHERE number = ?", "sss", [date("Y-m-d H:i:s"), $me, $number]);
            desk_event($conn, $number, "$me marked this chat done", $me);
        } else {
            desk_query($conn, "UPDATE wa_desk_chats SET status = 'open', done_at = NULL, updated_by = ? WHERE number = ?", "ss", [$me, $number]);
            desk_event($conn, $number, "$me reopened this chat", $me);
        }
        desk_out([]);
    }

    if ($action === "add_note") {
        $number = desk_number($input);
        $note = trim((string)($input["note"] ?? ""));
        if ($note === "") {
            desk_fail("Write a note first.");
        }
        desk_ensure_chat($conn, $number);
        desk_query(
            $conn,
            "INSERT INTO wa_desk_notes (number, note, created_by, created_at) VALUES (?, ?, ?, ?)",
            "ssss",
            [$number, mb_substr($note, 0, 2000), $me, date("Y-m-d H:i:s")]
        );
        desk_out([]);
    }

    // ---------------------------------------------------------------
    // Quick replies (Admin edits, everyone uses).
    // ---------------------------------------------------------------
    if ($action === "quick_reply_save") {
        desk_require_admin($user);
        $id = (int)($input["id"] ?? 0);
        $title = mb_substr(trim((string)($input["title"] ?? "")), 0, 100);
        $body = trim((string)($input["body"] ?? ""));
        $sort = (int)($input["sort_order"] ?? 0);
        if ($title === "" || $body === "") {
            desk_fail("Title and message are required.");
        }
        if ($id > 0) {
            desk_query($conn, "UPDATE wa_desk_quick_replies SET title = ?, body = ?, sort_order = ?, updated_by = ? WHERE id = ?", "ssisi", [$title, $body, $sort, $me, $id]);
        } else {
            desk_query($conn, "INSERT INTO wa_desk_quick_replies (title, body, sort_order, updated_by) VALUES (?, ?, ?, ?)", "ssis", [$title, $body, $sort, $me]);
            $id = $conn->insert_id;
        }
        desk_out(["id" => $id]);
    }

    if ($action === "quick_reply_delete") {
        desk_require_admin($user);
        desk_query($conn, "DELETE FROM wa_desk_quick_replies WHERE id = ?", "i", [(int)($input["id"] ?? 0)]);
        desk_out([]);
    }

    // ---------------------------------------------------------------
    // Brand protection.
    // ---------------------------------------------------------------
    if ($action === "protection") {
        $official = desk_rows(desk_query($conn, "
            SELECT id, number, label, created_by, created_at FROM wa_official_numbers ORDER BY id ASC
        "));
        // One row per reported number, newest report first.
        $reports = desk_rows(desk_query($conn, "
            SELECT number,
                   COUNT(*) AS reports,
                   MIN(created_at) AS first_at,
                   MAX(created_at) AS last_at,
                   SUBSTRING_INDEX(GROUP_CONCAT(NULLIF(message, '') ORDER BY created_at DESC SEPARATOR '\n---\n'), '\n---\n', 3) AS messages,
                   MAX(verdict) AS verdict,
                   MAX(reviewed_by) AS reviewed_by,
                   MAX(reviewed_at) AS reviewed_at
            FROM wa_reported_numbers
            GROUP BY number
            ORDER BY (MAX(verdict) = '') DESC, MAX(created_at) DESC
            LIMIT 300
        "));
        $since = date("Y-m-d H:i:s", strtotime("-7 days"));
        $stats = desk_rows(desk_query($conn, "
            SELECT COUNT(*) AS checks,
                   SUM(result = 'fake') AS warned
            FROM wa_verify_checks WHERE created_at >= ?
        ", "s", [$since]))[0];
        $fakeCount = desk_rows(desk_query($conn, "
            SELECT COUNT(DISTINCT number) AS c FROM wa_reported_numbers WHERE verdict = 'fake'
        "))[0]["c"];

        desk_out([
            "official" => $official,
            "reports" => $reports,
            "stats" => [
                "checks_7d" => (int)$stats["checks"],
                "warned_7d" => (int)$stats["warned"],
                "fake_numbers" => (int)$fakeCount,
            ],
            "is_admin" => $user["is_admin"],
        ]);
    }

    if ($action === "official_save") {
        desk_require_admin($user);
        $number = desk_number($input);
        $label = mb_substr(trim((string)($input["label"] ?? "")), 0, 100);
        desk_query(
            $conn,
            "INSERT INTO wa_official_numbers (number, label, created_by, created_at) VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE label = VALUES(label)",
            "ssss",
            [$number, $label, $me, date("Y-m-d H:i:s")]
        );
        desk_out([]);
    }

    if ($action === "official_delete") {
        desk_require_admin($user);
        desk_query($conn, "DELETE FROM wa_official_numbers WHERE id = ?", "i", [(int)($input["id"] ?? 0)]);
        desk_out([]);
    }

    // verdict: "fake" (verify page warns everyone), "ours" (a real staff
    // number, not a scam) or "" (back to Needs review).
    if ($action === "report_review") {
        desk_require_admin($user);
        $number = desk_number($input);
        $verdict = (string)($input["verdict"] ?? "");
        if (!in_array($verdict, ["fake", "ours", ""], true)) {
            desk_fail("Unknown verdict.");
        }
        desk_query(
            $conn,
            "UPDATE wa_reported_numbers SET verdict = ?, reviewed_by = ?, reviewed_at = ? WHERE number = ?",
            "ssss",
            [$verdict, $verdict === "" ? null : $me, $verdict === "" ? null : date("Y-m-d H:i:s"), $number]
        );
        desk_out([]);
    }

    desk_fail("Unknown action.");
} catch (Throwable $error) {
    http_response_code(500);
    echo json_encode([
        "success" => false,
        "message" => $error->getMessage()
    ]);
}

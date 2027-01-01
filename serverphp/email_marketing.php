<?php

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';
require_once __DIR__ . '/email_marketing_common.php';

header("Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key, x-api-key");

/*
 * Email Marketing API: POST { action, ... } with the user's Firebase token.
 * Needs the "Email Marketing" page permission (Page Access). Sender accounts
 * can be changed by Admin only.
 *
 * Mistakes the user can fix are answered with HTTP 200 and success:false,
 * because apiFetch drops the message of other error codes.
 */

function em_reply(array $data): void
{
    echo json_encode(["success" => true] + $data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function em_forbid(string $message): void
{
    http_response_code(403);
    echo json_encode(["success" => false, "message" => $message]);
    exit;
}

function em_text(array $input, string $key, int $max, bool $required = false, string $label = ""): string
{
    $value = mb_substr(trim((string)($input[$key] ?? "")), 0, $max);
    if ($required && $value === "") {
        throw new EmUserError(($label ?: ucfirst($key)) . " is required.");
    }
    return $value;
}

function em_email($value): string
{
    $email = strtolower(trim((string)$value));
    return strlen($email) <= 190 && filter_var($email, FILTER_VALIDATE_EMAIL) ? $email : "";
}

function em_campaign(PDO $pdo, $id): array
{
    $campaign = em_row($pdo, "SELECT * FROM em_campaigns WHERE id = ?", [(int)$id]);
    if (!$campaign) {
        throw new EmUserError("Campaign not found.");
    }
    return $campaign;
}

function em_campaign_public(array $campaign): array
{
    foreach (["list_ids", "attachments"] as $key) {
        $campaign[$key] = em_json($campaign[$key]);
    }
    $campaign["mapping"] = (object)em_json($campaign["mapping"]);
    foreach (["id", "sender_id", "track_opens", "track_clicks", "delay_seconds", "max_emails", "skip_shared"] as $key) {
        $campaign[$key] = (int)$campaign[$key];
    }
    return $campaign;
}

const EM_COUNTS = "
    COUNT(r.id) AS total,
    COALESCE(SUM(r.status = 'sent'), 0) AS sent,
    COALESCE(SUM(r.status IN ('pending', 'sending')), 0) AS pending,
    COALESCE(SUM(r.status = 'failed'), 0) AS failed,
    COALESCE(SUM(r.status = 'skipped'), 0) AS skipped,
    COUNT(r.opened_at) AS opened,
    COUNT(r.clicked_at) AS clicked,
    COUNT(r.unsubscribed_at) AS unsubscribed
";

function em_int_counts(array $row): array
{
    foreach (["total", "sent", "pending", "failed", "skipped", "opened", "clicked", "unsubscribed"] as $key) {
        $row[$key] = (int)$row[$key];
    }
    return $row;
}

function em_known_attachments(array $attachments): array
{
    $clean = [];
    foreach ($attachments as $file) {
        $stored = basename((string)($file["file"] ?? ""));
        if (preg_match('/^[a-f0-9]{32}\.[a-z]+$/', $stored) && is_file(EM_UPLOAD_DIR . "/" . $stored)) {
            $clean[] = [
                "file" => $stored,
                "name" => mb_substr((string)($file["name"] ?? $stored), 0, 200),
                "size" => filesize(EM_UPLOAD_DIR . "/" . $stored)
            ];
        }
    }
    if (array_sum(array_column($clean, "size")) > 10 * 1024 * 1024) {
        throw new EmUserError("Attachments can be 10 MB in total.");
    }
    return $clean;
}

// Everything that must be right before a campaign may send.
function em_check_ready(PDO $pdo, array $campaign): void
{
    if (!em_row($pdo, "SELECT id FROM em_senders WHERE id = ?", [$campaign["sender_id"]])) {
        throw new EmUserError("Choose a sender account.");
    }
    if (trim($campaign["subject"]) === "" || trim(strip_tags($campaign["body"], "<img>")) === "") {
        throw new EmUserError("Write a subject and a message.");
    }
    if (!em_json($campaign["list_ids"])) {
        throw new EmUserError("Choose at least one contact list.");
    }
    if (count(em_known_attachments(em_json($campaign["attachments"]))) !== count(em_json($campaign["attachments"]))) {
        throw new EmUserError("An attachment is missing. Upload it again.");
    }

    $mapping = em_json($campaign["mapping"]);
    $fields = array_keys(em_audience($pdo, em_json($campaign["list_ids"]), [])["fields"]);
    foreach (em_variables($campaign["subject"] . " " . $campaign["body"]) as $variable) {
        $field = ($mapping[$variable]["field"] ?? "") ?: $variable;
        if (!in_array($field, $fields, true) && trim((string)($mapping[$variable]["fallback"] ?? "")) === "") {
            throw new EmUserError("Choose a column or default text for {{" . $variable . "}}.");
        }
    }
}

// Who the chosen lists reach, which columns they have and how many are blank.
function em_audience(PDO $pdo, array $listIds, array $variables, array $mapping = []): array
{
    $listIds = array_map("intval", $listIds);
    $result = ["total" => 0, "sendable" => 0, "unsubscribed" => 0, "invalid" => 0, "shared" => 0,
        "fields" => ["email" => 0], "blank" => [], "sample" => []];
    if (!$listIds) {
        return $result;
    }

    $marks = implode(",", array_fill(0, count($listIds), "?"));
    $rows = em_rows($pdo, "
        SELECT c.email, c.fields, c.check_status, u.email AS unsubscribed
        FROM em_contacts c LEFT JOIN em_unsubscribes u ON u.email = c.email
        WHERE c.list_id IN ($marks) ORDER BY c.id
    ", $listIds);

    $seen = [];
    foreach ($rows as $row) {
        $contact = ["email" => $row["email"]] + em_json($row["fields"]);
        foreach ($contact as $key => $value) {
            $result["fields"][$key] = ($result["fields"][$key] ?? 0) + 1;
        }
        if (isset($seen[$row["email"]])) {
            continue;
        }
        $seen[$row["email"]] = true;
        $result["total"]++;
        if ($row["unsubscribed"] !== null) {
            $result["unsubscribed"]++;
        } elseif ($row["check_status"] === "invalid") {
            $result["invalid"]++;
        } else {
            $result["sendable"]++;
            $result["shared"] += $row["check_status"] === "risky" ? 1 : 0;
            if (count($result["sample"]) < 50) {
                $result["sample"][] = $row["email"];
            }
            foreach (em_resolve($variables, $mapping, $contact) as $variable => $value) {
                if ($value === "") {
                    $result["blank"][$variable] = ($result["blank"][$variable] ?? 0) + 1;
                }
            }
        }
    }
    return $result;
}

/*
 * Address check: format, throw-away providers, and whether the domain accepts
 * mail. It cannot tell whether the mailbox itself exists.
 */
function em_check_address(string $email, array &$domains): array
{
    [$local, $domain] = explode("@", $email);
    if (in_array($domain, ["mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "yopmail.com", "trashmail.com"], true)) {
        return ["invalid", "Temporary email address"];
    }
    if (!isset($domains[$domain])) {
        $domains[$domain] = checkdnsrr($domain . ".", "MX") || checkdnsrr($domain . ".", "A");
    }
    if (!$domains[$domain]) {
        return ["invalid", "Domain does not receive email"];
    }
    if (in_array($local, ["admin", "info", "support", "sales", "contact", "office", "noreply", "no-reply", "postmaster", "webmaster"], true)) {
        return ["risky", "Shared mailbox"];
    }
    return ["ok", ""];
}

// Without this, a DNS outage would make every address look invalid.
function em_require_dns(): void
{
    if (!checkdnsrr("gmail.com.", "MX")) {
        throw new EmUserError("The server cannot look up email domains right now. Nothing was changed.");
    }
}

// The TXT record of a name that contains $marker, or null.
function em_txt(string $name, string $marker): ?string
{
    foreach (@dns_get_record("$name.", DNS_TXT) ?: [] as $record) {
        $text = isset($record["entries"]) ? implode("", $record["entries"]) : ($record["txt"] ?? "");
        if (stripos($text, $marker) !== false) {
            return $text;
        }
    }
    return null;
}

try {
    $user = firebase_require_user();
    if (!$user["is_admin"]) {
        $permissions = firebase_read_document("PagePermissions/" . rawurlencode($user["uid"]), firebase_bearer_token());
        if (($permissions["Email Marketing"] ?? false) !== true) {
            em_forbid("You do not have access to Email Marketing.");
        }
    }

    $pdo = em_db();

    $input = json_decode((string)file_get_contents("php://input"), true);
    if (!is_array($input)) {
        $input = $_POST;
    }
    $action = (string)($input["action"] ?? "");
    $id = (int)($input["id"] ?? 0);

    if (in_array($action, ["sender_save", "sender_delete", "sender_test"], true) && !$user["is_admin"]) {
        em_forbid("Only Admin can change sender accounts.");
    }

    switch ($action) {

        case "init":
            em_create_tables($pdo);
            em_reply([
                "is_admin" => $user["is_admin"],
                "senders" => array_map(fn($s) => $s + ["limit_today" => em_sender_limit($s)], em_rows($pdo, "
                    SELECT s.id, s.from_name, s.from_email, s.reply_to, s.host, s.port, s.security, s.username,
                        s.daily_limit, s.footer_text, s.warmup_start, s.warmup_step, s.warmup_from,
                        (SELECT COUNT(*) FROM em_recipients r JOIN em_campaigns c ON c.id = r.campaign_id
                         WHERE c.sender_id = s.id AND r.sent_at >= CURDATE()) AS sent_today
                    FROM em_senders s ORDER BY s.id")),
                "templates" => em_rows($pdo, "SELECT * FROM em_templates ORDER BY favourite DESC, name"),
                "lists" => em_rows($pdo, "
                    SELECT l.id, l.name, l.tags, l.created_by, l.created_at, COUNT(c.id) AS contacts,
                        COALESCE(SUM(c.check_status = 'unchecked'), 0) AS unchecked,
                        COALESCE(SUM(c.check_status = 'invalid'), 0) AS invalid,
                        COALESCE(SUM(c.check_status = 'risky'), 0) AS risky
                    FROM em_lists l LEFT JOIN em_contacts c ON c.list_id = l.id
                    GROUP BY l.id, l.name, l.tags, l.created_by, l.created_at ORDER BY l.id DESC"),
                "worker_ok" => (bool)em_row($pdo, "SELECT v FROM em_meta
                    WHERE k = 'worker_last_run' AND v >= NOW() - INTERVAL 5 MINUTE"),
                "worker_path" => __DIR__ . DIRECTORY_SEPARATOR . "email_marketing_worker.php"
            ]);

        /* ---------- Sender accounts (Admin) ---------- */

        case "sender_save":
            $fromEmail = em_email($input["from_email"] ?? "");
            $replyTo = trim((string)($input["reply_to"] ?? ""));
            if ($fromEmail === "" || ($replyTo !== "" && em_email($replyTo) === "")) {
                throw new EmUserError("Enter a valid email address.");
            }
            $password = (string)($input["password"] ?? "");
            // Google shows app passwords in groups of four with spaces.
            if (stripos((string)($input["host"] ?? ""), "gmail") !== false) {
                $password = str_replace(" ", "", $password);
            }
            $old = $id ? em_row($pdo, "SELECT * FROM em_senders WHERE id = ?", [$id]) : null;
            $host = em_text($input, "host", 255, true, "SMTP server");
            $username = em_text($input, "username", 255);
            // Never send a saved password to a different server.
            if ($username !== "" && $password === "" && (!$old || $old["host"] !== $host || $old["username"] !== $username)) {
                throw new EmUserError("Enter the SMTP password.");
            }
            $security = (string)($input["security"] ?? "tls");
            $values = [
                em_text($input, "from_name", 255, true, "Sender name"), $fromEmail, em_email($replyTo), $host,
                max(1, min(65535, (int)($input["port"] ?? 587))),
                in_array($security, ["tls", "ssl", "none"], true) ? $security : "tls",
                $username, $password !== "" ? em_encrypt($password) : ($old["password_enc"] ?? ""),
                max(1, min(100000, (int)($input["daily_limit"] ?? 400))),
                em_text($input, "footer_text", 500),
                $warmup = max(0, min(100000, (int)($input["warmup_start"] ?? 0))),
                max(1, min(100000, (int)($input["warmup_step"] ?? 0))),
                // Editing the account must not restart a warm-up in progress.
                $warmup ? (($old["warmup_from"] ?? null) ?: date("Y-m-d")) : null
            ];
            if ($old) {
                em_exec($pdo, "UPDATE em_senders SET from_name=?, from_email=?, reply_to=?, host=?, port=?, security=?,
                    username=?, password_enc=?, daily_limit=?, footer_text=?,
                    warmup_start=?, warmup_step=?, warmup_from=? WHERE id=?", [...$values, $id]);
                // A changed limit or password should take effect now.
                em_exec($pdo, "UPDATE em_campaigns SET next_send_at = NULL WHERE sender_id = ? AND status = 'sending'", [$id]);
            } else {
                em_exec($pdo, "INSERT INTO em_senders (from_name, from_email, reply_to, host, port, security, username,
                    password_enc, daily_limit, footer_text, warmup_start, warmup_step, warmup_from)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", $values);
                $id = (int)$pdo->lastInsertId();
            }
            em_reply(["id" => $id]);

        case "sender_delete":
            if (em_row($pdo, "SELECT id FROM em_campaigns WHERE sender_id = ? AND status IN ('sending','scheduled','paused') LIMIT 1", [$id])) {
                throw new EmUserError("A running or scheduled campaign uses this account. Cancel it first.");
            }
            em_exec($pdo, "DELETE FROM em_senders WHERE id = ?", [$id]);
            em_reply([]);

        case "sender_test":
            $sender = em_row($pdo, "SELECT * FROM em_senders WHERE id = ?", [$id]);
            $to = em_email($input["to"] ?? "");
            if (!$sender || $to === "") {
                throw new EmUserError("Enter a valid email address to test with.");
            }
            try {
                $mail = em_mailer($sender);
                $mail->addAddress($to);
                $mail->Subject = "Test from Everest Email Marketing";
                $mail->Body = "<p>This sender account works.</p>";
                $mail->send();
            } catch (EmUserError $e) {
                throw $e;
            } catch (Throwable $e) {
                throw new EmUserError("Not sent: " . $e->getMessage());
            }
            em_reply([]);

        /* ---------- Templates ---------- */

        case "template_save":
            $values = [
                em_text($input, "name", 255, true, "Template name"), em_text($input, "subject", 500, true),
                (string)($input["body"] ?? ""), $user["name"],
                (string)($input["design"] ?? "")
            ];
            if (strlen($values[2]) + strlen($values[4]) > 2000000) {
                throw new EmUserError("The message is too large. Use links to images instead of pasting them.");
            }
            if ($id) {
                em_exec($pdo, "UPDATE em_templates SET name=?, subject=?, body=?, updated_by=?, design=? WHERE id=?", [...$values, $id]);
            } else {
                em_exec($pdo, "INSERT INTO em_templates (name, subject, body, updated_by, design) VALUES (?,?,?,?,?)", $values);
                $id = (int)$pdo->lastInsertId();
            }
            em_reply(["id" => $id]);

        case "template_favourite":
            em_exec($pdo, "UPDATE em_templates SET favourite = 1 - favourite WHERE id = ?", [$id]);
            em_reply([]);

        case "template_delete":
            em_exec($pdo, "DELETE FROM em_templates WHERE id = ?", [$id]);
            em_reply([]);

        /* ---------- Contact lists ---------- */

        case "list_save":
            $name = em_text($input, "name", 255, true, "List name");
            if ($id) {
                em_exec($pdo, "UPDATE em_lists SET name = ?, tags = ? WHERE id = ?", [$name, em_text($input, "tags", 255), $id]);
            } else {
                em_exec($pdo, "INSERT INTO em_lists (name, tags, created_by) VALUES (?, ?, ?)", [$name, em_text($input, "tags", 255), $user["name"]]);
                $id = (int)$pdo->lastInsertId();
            }
            em_reply(["id" => $id]);

        case "list_delete":
            em_exec($pdo, "DELETE FROM em_contacts WHERE list_id = ?", [$id]);
            em_exec($pdo, "DELETE FROM em_lists WHERE id = ?", [$id]);
            em_reply([]);

        // contacts: [{ email, fields: { column: value } }], up to 1000 per call
        case "contacts_add":
            if (!em_row($pdo, "SELECT id FROM em_lists WHERE id = ?", [$id])) {
                throw new EmUserError("Contact list not found.");
            }
            $added = $updated = 0;
            $rejected = [];
            $insert = $pdo->prepare("INSERT INTO em_contacts (list_id, email, fields) VALUES (?, ?, ?)
                ON DUPLICATE KEY UPDATE fields = VALUES(fields)");
            $pdo->beginTransaction();
            foreach (array_slice((array)($input["contacts"] ?? []), 0, 1000) as $contact) {
                $email = em_email($contact["email"] ?? "");
                if ($email === "") {
                    $rejected[] = mb_substr((string)($contact["email"] ?? ""), 0, 100);
                    continue;
                }
                $fields = [];
                foreach (array_slice((array)($contact["fields"] ?? []), 0, 40) as $key => $value) {
                    $key = em_slug((string)$key);
                    if ($key !== "" && $key !== "email" && is_scalar($value)) {
                        $fields[$key] = mb_substr(trim((string)$value), 0, 300);
                    }
                }
                $insert->execute([$id, $email, json_encode((object)$fields, JSON_UNESCAPED_UNICODE)]);
                $insert->rowCount() === 1 ? $added++ : $updated++;
            }
            $pdo->commit();
            em_reply(["added" => $added, "updated" => $updated, "rejected" => $rejected]);

        case "contacts":
            $search = "%" . addcslashes(em_text($input, "search", 100), "%_\\") . "%";
            $page = max(0, (int)($input["page"] ?? 0));
            $where = "c.list_id = ? AND (c.email LIKE ? OR c.fields LIKE ?)";
            $rows = em_rows($pdo, "
                SELECT c.id, c.email, c.fields, c.check_status, c.check_reason, u.email IS NOT NULL AS unsubscribed
                FROM em_contacts c LEFT JOIN em_unsubscribes u ON u.email = c.email
                WHERE $where ORDER BY c.id LIMIT 50 OFFSET " . $page * 50, [$id, $search, $search]);
            foreach ($rows as &$row) {
                $row["fields"] = (object)em_json($row["fields"]);
            }
            unset($row);
            em_reply([
                "contacts" => $rows,
                "total" => (int)em_row($pdo, "SELECT COUNT(*) AS n FROM em_contacts c WHERE $where", [$id, $search, $search])["n"]
            ]);

        case "contact_delete":
            em_exec($pdo, "DELETE FROM em_contacts WHERE id = ?", [$id]);
            em_reply([]);

        // Checks the next addresses of a list; the page repeats until remaining is 0.
        case "contacts_check":
            em_require_dns();
            set_time_limit(120);
            $end = time() + 10;
            $domains = [];
            foreach (em_rows($pdo, "SELECT id, email FROM em_contacts
                WHERE list_id = ? AND check_status = 'unchecked' ORDER BY SUBSTRING_INDEX(email, '@', -1) LIMIT 1000", [$id]) as $row) {
                [$status, $reason] = em_check_address($row["email"], $domains);
                em_exec($pdo, "UPDATE em_contacts SET check_status = ?, check_reason = ? WHERE id = ?", [$status, $reason, $row["id"]]);
                if (time() >= $end) {
                    break;
                }
            }
            em_reply(["remaining" => (int)em_row($pdo, "SELECT COUNT(*) AS n FROM em_contacts
                WHERE list_id = ? AND check_status = 'unchecked'", [$id])["n"]]);

        case "verify_one":
            $email = em_email($input["email"] ?? "");
            if ($email === "") {
                em_reply(["status" => "invalid", "reason" => "Not a valid email address"]);
            }
            em_require_dns();
            $domains = [];
            [$status, $reason] = em_check_address($email, $domains);
            em_reply(["status" => $status, "reason" => $reason]);

        case "list_export":
            $status = (string)($input["status"] ?? "");
            $rows = em_rows($pdo, "SELECT email, fields, check_status, check_reason FROM em_contacts
                WHERE list_id = ? AND (? = '' OR check_status = ?) ORDER BY id", [$id, $status, $status]);
            foreach ($rows as &$row) {
                $row["fields"] = (object)em_json($row["fields"]);
            }
            unset($row);
            em_reply(["rows" => $rows]);

        // SPF, DKIM and DMARC of a sender's domain: do inboxes trust it?
        case "domain_check":
            $domain = strtolower(trim((string)($input["domain"] ?? "")));
            if (!preg_match('/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/', $domain)) {
                throw new EmUserError("Enter a domain such as example.com.");
            }
            $selector = strtolower(trim((string)($input["selector"] ?? "")));
            if ($selector !== "" && !preg_match('/^[a-z0-9._-]{1,63}$/', $selector)) {
                throw new EmUserError("The DKIM selector is not valid.");
            }
            em_require_dns();
            $dkim = null;
            foreach ($selector !== "" ? [$selector] : ["google", "default", "selector1", "selector2", "zoho", "zmail", "k1", "s1", "mail", "dkim"] as $name) {
                if ($dkim = em_txt("$name._domainkey.$domain", "p=")) {
                    $dkim = ["selector" => $name, "value" => $dkim];
                    break;
                }
            }
            em_reply([
                "domain" => $domain, "mx" => checkdnsrr("$domain.", "MX"),
                "spf" => em_txt($domain, "v=spf1"), "dkim" => $dkim, "dmarc" => em_txt("_dmarc.$domain", "v=DMARC1")
            ]);

        case "unsubscribes":
            em_reply(["rows" => em_rows($pdo, "SELECT * FROM em_unsubscribes ORDER BY created_at DESC LIMIT 1000")]);

        case "unsubscribe_add":
            $email = em_email($input["email"] ?? "");
            if ($email === "") {
                throw new EmUserError("Enter a valid email address.");
            }
            em_exec($pdo, "INSERT IGNORE INTO em_unsubscribes (email, source) VALUES (?, ?)", [$email, "Added by " . $user["name"]]);
            em_reply([]);

        /* ---------- Campaigns ---------- */

        case "overview":
            em_reply([
                "days" => em_rows($pdo, "SELECT DATE(sent_at) AS day, COUNT(*) AS sent, COUNT(opened_at) AS opened
                    FROM em_recipients WHERE sent_at >= CURDATE() - INTERVAL 29 DAY GROUP BY DATE(sent_at)"),
                "today" => date("Y-m-d"),
                "totals" => array_map("intval", em_row($pdo, "SELECT
                    (SELECT COUNT(*) FROM em_recipients WHERE status = 'sent') AS sent,
                    (SELECT COUNT(*) FROM em_recipients r JOIN em_campaigns c ON c.id = r.campaign_id
                        WHERE r.status = 'sent' AND c.track_opens = 1) AS tracked,
                    (SELECT COUNT(*) FROM em_recipients WHERE opened_at IS NOT NULL) AS opened,
                    (SELECT COUNT(*) FROM em_contacts) AS contacts,
                    (SELECT COUNT(*) FROM em_contacts WHERE check_status <> 'unchecked') AS checked,
                    (SELECT COUNT(*) FROM em_campaigns WHERE status IN ('sending', 'scheduled')) AS active,
                    (SELECT COUNT(*) FROM em_unsubscribes) AS unsubscribed"))
            ]);

        // An email to a few people, written on the "Send email" tab.
        case "direct_send":
            $to = array_values(array_unique(array_filter(preg_split('/[\s,;]+/', (string)($input["to"] ?? "")))));
            if (!$to || count($to) > 20) {
                throw new EmUserError($to ? "Send to up to 20 people here. Use a campaign for more." : "Enter who should get the email.");
            }
            foreach ($to as $address) {
                if (em_email($address) === "") {
                    throw new EmUserError("This email address is wrong: " . mb_substr($address, 0, 100));
                }
            }
            $subject = em_text($input, "subject", 500, true);
            $body = (string)($input["body"] ?? "");
            if (trim(strip_tags($body, "<img>")) === "" || strlen($body) > 2000000) {
                throw new EmUserError("Write a message.");
            }
            if ($left = em_variables("$subject $body")) {
                throw new EmUserError("Replace {{" . $left[0] . "}} with the real text before sending.");
            }
            if (!em_row($pdo, "SELECT id FROM em_senders WHERE id = ?", [(int)($input["sender_id"] ?? 0)])) {
                throw new EmUserError("Choose a sender account.");
            }
            $pdo->beginTransaction();
            em_exec($pdo, "INSERT INTO em_campaigns (name, kind, status, sender_id, subject, body, list_ids, mapping, attachments,
                track_opens, track_clicks, delay_seconds, created_by, started_at) VALUES (?, 'direct', 'sending', ?, ?, ?, '[]', '{}', ?, 0, 0, 1, ?, NOW())",
                [mb_substr($subject, 0, 255), (int)$input["sender_id"], $subject, $body,
                json_encode(em_known_attachments((array)($input["attachments"] ?? [])), JSON_UNESCAPED_UNICODE), $user["name"]]);
            $id = (int)$pdo->lastInsertId();
            foreach (array_unique(array_map("em_email", $to)) as $address) {
                em_exec($pdo, "INSERT INTO em_recipients (campaign_id, email, fields, token) VALUES (?, ?, '{}', ?)",
                    [$id, $address, bin2hex(random_bytes(16))]);
            }
            $pdo->commit();
            em_reply(["id" => $id]);

        case "campaigns":
            em_reply([
                "campaigns" => array_map("em_int_counts", em_rows($pdo, "
                    SELECT c.id, c.name, c.kind, c.subject, c.status, c.notice, c.schedule_at, c.repeat_rule, c.created_by,
                        c.created_at, " . EM_COUNTS . "
                    FROM em_campaigns c LEFT JOIN em_recipients r ON r.campaign_id = c.id
                    GROUP BY c.id ORDER BY c.id DESC LIMIT 200"))
            ]);

        case "campaign_get":
            $campaign = em_campaign($pdo, $id);
            em_reply([
                "campaign" => em_campaign_public($campaign),
                "counts" => em_int_counts(em_row($pdo, "SELECT " . EM_COUNTS . " FROM em_recipients r WHERE r.campaign_id = ?", [$id])),
                "links" => em_rows($pdo, "SELECT url, clicks FROM em_links WHERE campaign_id = ? AND clicks > 0 ORDER BY clicks DESC LIMIT 20", [$id])
            ]);

        case "campaign_save":
            $repeat = (string)($input["repeat_rule"] ?? "none");
            $schedule = trim((string)($input["schedule_at"] ?? ""));
            $body = (string)($input["body"] ?? "");
            if (strlen($body) > 2000000) {
                throw new EmUserError("The message is too large. Use links to images instead of pasting them.");
            }
            $replyTo = trim((string)($input["reply_to"] ?? ""));
            if ($replyTo !== "" && em_email($replyTo) === "") {
                throw new EmUserError("The reply address is wrong.");
            }
            $mapping = [];
            foreach ((array)($input["mapping"] ?? []) as $variable => $map) {
                $mapping[em_slug((string)$variable)] = [
                    "field" => em_slug((string)($map["field"] ?? "")),
                    "fallback" => mb_substr((string)($map["fallback"] ?? ""), 0, 300)
                ];
            }
            $values = [
                em_text($input, "name", 255, true, "Campaign name"), (int)($input["sender_id"] ?? 0),
                em_text($input, "subject", 500), $body,
                json_encode(array_values(array_unique(array_map("intval", (array)($input["list_ids"] ?? []))))),
                json_encode((object)$mapping, JSON_UNESCAPED_UNICODE),
                json_encode(em_known_attachments((array)($input["attachments"] ?? [])), JSON_UNESCAPED_UNICODE),
                empty($input["track_opens"]) ? 0 : 1, empty($input["track_clicks"]) ? 0 : 1,
                max(1, min(3600, (int)($input["delay_seconds"] ?? 5))),
                $schedule !== "" && strtotime($schedule) ? date("Y-m-d H:i:s", strtotime($schedule)) : null,
                in_array($repeat, ["none", "daily", "weekdays", "weekly", "monthly"], true) ? $repeat : "none",
                $replyTo, max(0, (int)($input["max_emails"] ?? 0)), empty($input["skip_shared"]) ? 0 : 1
            ];
            if ($id) {
                if (em_campaign($pdo, $id)["status"] !== "draft") {
                    throw new EmUserError("Only drafts can be edited.");
                }
                em_exec($pdo, "UPDATE em_campaigns SET name=?, sender_id=?, subject=?, body=?, list_ids=?, mapping=?,
                    attachments=?, track_opens=?, track_clicks=?, delay_seconds=?, schedule_at=?, repeat_rule=?,
                    reply_to=?, max_emails=?, skip_shared=?
                    WHERE id=? AND status='draft'", [...$values, $id]);
            } else {
                em_exec($pdo, "INSERT INTO em_campaigns (name, sender_id, subject, body, list_ids, mapping, attachments,
                    track_opens, track_clicks, delay_seconds, schedule_at, repeat_rule, reply_to, max_emails,
                    skip_shared, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [...$values, $user["name"]]);
                $id = (int)$pdo->lastInsertId();
            }
            em_reply(["id" => $id]);

        case "campaign_start":
            if (empty($input["consent"])) {
                throw new EmUserError("Confirm that these people agreed to receive email from you.");
            }
            $campaign = em_campaign($pdo, $id);
            if ($campaign["status"] !== "draft") {
                throw new EmUserError("This campaign has already been started.");
            }
            em_check_ready($pdo, $campaign);
            if ($campaign["schedule_at"] !== null && strtotime($campaign["schedule_at"]) < time()) {
                throw new EmUserError("The scheduled time has passed. Choose a later time.");
            }
            set_time_limit(300);
            $pdo->beginTransaction();
            // The row lock stops a double click from starting it twice.
            $locked = em_row($pdo, "SELECT status FROM em_campaigns WHERE id = ? FOR UPDATE", [$id]);
            if ($locked["status"] !== "draft") {
                $pdo->rollBack();
                throw new EmUserError("This campaign has already been started.");
            }
            if (em_build_recipients($pdo, $campaign) === 0) {
                $pdo->rollBack();
                throw new EmUserError("Nobody in these lists can be emailed.");
            }
            em_exec($pdo, "UPDATE em_campaigns SET status = ?, started_at = IF(? = 'sending', NOW(), NULL),
                notice = '', next_send_at = NULL, consent_by = ?, consent_at = NOW() WHERE id = ?",
                [$status = $campaign["schedule_at"] ? "scheduled" : "sending", $status, $user["name"], $id]);
            $pdo->commit();
            em_reply(["status" => $status]);

        case "campaign_pause":
            em_exec($pdo, "UPDATE em_campaigns SET status = 'paused', notice = '' WHERE id = ? AND status = 'sending'", [$id]);
            em_reply([]);

        case "campaign_resume":
            em_exec($pdo, "UPDATE em_campaigns SET status = 'sending', notice = '', connect_failures = 0, next_send_at = NULL
                WHERE id = ? AND status = 'paused'", [$id]);
            em_reply([]);

        case "campaign_cancel":
            em_exec($pdo, "UPDATE em_campaigns SET status = 'cancelled', notice = '', finished_at = NOW()
                WHERE id = ? AND status IN ('sending', 'paused', 'scheduled')", [$id]);
            em_reply([]);

        case "campaign_copy":
            $campaign = em_campaign($pdo, $id);
            em_exec($pdo, "INSERT INTO em_campaigns (name, sender_id, subject, body, list_ids, mapping, attachments,
                track_opens, track_clicks, delay_seconds, reply_to, max_emails, skip_shared, created_by)
                SELECT ?, sender_id, subject, body, list_ids, mapping, attachments, track_opens, track_clicks, delay_seconds,
                    reply_to, max_emails, skip_shared, ?
                FROM em_campaigns WHERE id = ?", [mb_substr($campaign["name"] . " (copy)", 0, 255), $user["name"], $id]);
            em_reply(["id" => (int)$pdo->lastInsertId()]);

        // Only drafts: a sent campaign is the record behind its unsubscribe links.
        case "campaign_delete":
            if (!em_exec($pdo, "DELETE FROM em_campaigns WHERE id = ? AND status = 'draft'", [$id])) {
                throw new EmUserError("Only drafts can be deleted.");
            }
            em_reply([]);

        case "recipients":
            $status = (string)($input["status"] ?? "all");
            $filters = [
                "all" => "1", "pending" => "status IN ('pending','sending')", "sent" => "status = 'sent'",
                "failed" => "status = 'failed'", "skipped" => "status = 'skipped'", "opened" => "opened_at IS NOT NULL",
                "clicked" => "clicked_at IS NOT NULL", "unsubscribed" => "unsubscribed_at IS NOT NULL"
            ];
            $where = "campaign_id = ? AND " . ($filters[$status] ?? "1");
            $limit = empty($input["export"]) ? " LIMIT 50 OFFSET " . max(0, (int)($input["page"] ?? 0)) * 50 : "";
            em_reply([
                "rows" => em_rows($pdo, "SELECT id, email, status, reason, sent_at, opened_at, clicked_at, unsubscribed_at
                    FROM em_recipients WHERE $where ORDER BY id$limit", [$id]),
                "total" => (int)em_row($pdo, "SELECT COUNT(*) AS n FROM em_recipients WHERE $where", [$id])["n"]
            ]);

        case "audience":
            em_reply(em_audience($pdo, (array)($input["list_ids"] ?? []),
                em_variables(($input["subject"] ?? "") . " " . ($input["body"] ?? "")), (array)($input["mapping"] ?? [])));

        // Preview, or with "to" a real test email, filled in for one contact.
        case "preview":
            $listIds = array_map("intval", (array)($input["list_ids"] ?? []));
            $contact = null;
            if ($listIds) {
                $marks = implode(",", array_fill(0, count($listIds), "?"));
                $contact = em_row($pdo, "SELECT email, fields FROM em_contacts WHERE list_id IN ($marks)
                    ORDER BY email = ? DESC, id LIMIT 1", [...$listIds, (string)($input["email"] ?? "")]);
            }
            $subject = (string)($input["subject"] ?? "");
            $body = (string)($input["body"] ?? "");
            $values = em_resolve(em_variables("$subject $body"), (array)($input["mapping"] ?? []),
                $contact ? ["email" => $contact["email"]] + em_json($contact["fields"]) : []);
            $sender = em_row($pdo, "SELECT * FROM em_senders WHERE id = ?", [(int)($input["sender_id"] ?? 0)]);
            $subject = em_fill($subject, $values, false);
            $html = em_layout(em_fill($body, $values, true), $sender ?? ["footer_text" => "", "from_name" => "Everest Agencies"], "#");

            if (!empty($input["to"])) {
                $to = em_email($input["to"]);
                if (!$sender || $to === "") {
                    throw new EmUserError("Choose a sender account and enter a valid email address.");
                }
                try {
                    $mail = em_mailer($sender);
                    $mail->addAddress($to);
                    $mail->Subject = "[Test] " . $subject;
                    $mail->Body = $html;
                    $mail->AltBody = $mail->html2text($html);
                    em_attach($mail, em_known_attachments((array)($input["attachments"] ?? [])));
                    $mail->send();
                } catch (EmUserError $e) {
                    throw $e;
                } catch (Throwable $e) {
                    throw new EmUserError("Not sent: " . $e->getMessage());
                }
            }
            em_reply(["subject" => $subject, "html" => $html, "email" => $contact["email"] ?? ""]);

        case "attachment_upload":
            $file = $_FILES["file"] ?? null;
            if (!$file || $file["error"] !== UPLOAD_ERR_OK) {
                throw new EmUserError("Upload failed. The file may be larger than the server allows.");
            }
            $extension = strtolower(pathinfo($file["name"], PATHINFO_EXTENSION));
            if (!in_array($extension, ["pdf", "jpg", "jpeg", "png", "docx", "xlsx", "pptx"], true)) {
                throw new EmUserError("Attach a PDF, image, Word, Excel or PowerPoint file.");
            }
            if ($file["size"] > 10 * 1024 * 1024) {
                throw new EmUserError("Attachments can be 10 MB in total.");
            }
            if (!is_dir(EM_UPLOAD_DIR) && !mkdir(EM_UPLOAD_DIR, 0755, true)) {
                throw new EmUserError("Cannot save files: the uploads folder is not writable.");
            }
            $stored = bin2hex(random_bytes(16)) . "." . $extension;
            if (!move_uploaded_file($file["tmp_name"], EM_UPLOAD_DIR . "/" . $stored)) {
                throw new EmUserError("Cannot save files: the uploads folder is not writable.");
            }
            em_reply(["file" => ["file" => $stored, "name" => mb_substr(basename($file["name"]), 0, 200), "size" => (int)$file["size"]],
                "url" => EM_PUBLIC_URL . "/uploads/email_marketing/" . $stored]);

        // While the page is open it also drives the sending.
        case "tick":
            ignore_user_abort(true);
            set_time_limit(180);
            em_reply(["processed" => em_process($pdo, 8)]);

        default:
            http_response_code(400);
            echo json_encode(["success" => false, "message" => "Unknown action."]);
    }
} catch (EmUserError $e) {
    echo json_encode(["success" => false, "message" => $e->getMessage()], JSON_UNESCAPED_UNICODE);
} catch (Throwable $e) {
    error_log("email_marketing: " . $e->getMessage());
    http_response_code(500);
    echo json_encode(["success" => false, "message" => "Server error."]);
}

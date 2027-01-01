<?php
/*
 * Email Marketing: shared code for
 *   email_marketing.php         (JSON API used by the React page)
 *   email_marketing_worker.php  (background sender, run every minute)
 *   email_marketing_track.php   (public open / click / unsubscribe links)
 */

date_default_timezone_set("Asia/Kolkata");

use PHPMailer\PHPMailer\PHPMailer;

// Public address of this folder. Goes into tracking and unsubscribe links, so
// it must be reachable from the internet, also when testing on localhost.
define("EM_PUBLIC_URL", rtrim(getenv("EM_PUBLIC_URL") ?: "https://app.everestagencies.com/serverphp", "/"));
const EM_KEY_FILE = __DIR__ . "/email_marketing_key.php";
const EM_UPLOAD_DIR = __DIR__ . "/uploads/email_marketing";
const EM_MAX_ATTEMPTS = 3;

// An error whose text is meant for the user.
class EmUserError extends Exception {}

function em_db(): PDO
{
    $pdo = new PDO("mysql:host=localhost;dbname=salescollection;charset=utf8mb4", "root", "", [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false
    ]);
    $pdo->exec("SET time_zone = '+05:30'");
    return $pdo;
}

function em_create_tables(PDO $pdo): void
{
    $tables = [
        "em_meta (
            k VARCHAR(50) PRIMARY KEY,
            v VARCHAR(255) NOT NULL
        )",
        "em_senders (
            id INT AUTO_INCREMENT PRIMARY KEY,
            from_name VARCHAR(255) NOT NULL,
            from_email VARCHAR(255) NOT NULL,
            reply_to VARCHAR(255) NOT NULL DEFAULT '',
            host VARCHAR(255) NOT NULL,
            port INT NOT NULL,
            security VARCHAR(10) NOT NULL,
            username VARCHAR(255) NOT NULL,
            password_enc TEXT NOT NULL,
            daily_limit INT NOT NULL DEFAULT 400,
            footer_text VARCHAR(500) NOT NULL DEFAULT '',
            warmup_start INT NOT NULL DEFAULT 0,
            warmup_step INT NOT NULL DEFAULT 0,
            warmup_from DATE NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )",
        "em_templates (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            subject VARCHAR(500) NOT NULL,
            body MEDIUMTEXT NOT NULL,
            design MEDIUMTEXT NOT NULL,
            favourite TINYINT NOT NULL DEFAULT 0,
            updated_by VARCHAR(255) NOT NULL DEFAULT '',
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        )",
        "em_lists (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            tags VARCHAR(255) NOT NULL DEFAULT '',
            created_by VARCHAR(255) NOT NULL DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )",
        "em_contacts (
            id INT AUTO_INCREMENT PRIMARY KEY,
            list_id INT NOT NULL,
            email VARCHAR(190) NOT NULL,
            fields TEXT NOT NULL,
            check_status VARCHAR(20) NOT NULL DEFAULT 'unchecked',
            check_reason VARCHAR(255) NOT NULL DEFAULT '',
            UNIQUE KEY uq_list_email (list_id, email)
        )",
        "em_campaigns (
            id INT AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            kind VARCHAR(10) NOT NULL DEFAULT 'campaign',
            status VARCHAR(20) NOT NULL DEFAULT 'draft',
            sender_id INT NOT NULL DEFAULT 0,
            subject VARCHAR(500) NOT NULL DEFAULT '',
            body MEDIUMTEXT NOT NULL,
            list_ids TEXT NOT NULL,
            mapping TEXT NOT NULL,
            attachments TEXT NOT NULL,
            track_opens TINYINT NOT NULL DEFAULT 1,
            track_clicks TINYINT NOT NULL DEFAULT 1,
            delay_seconds INT NOT NULL DEFAULT 5,
            reply_to VARCHAR(255) NOT NULL DEFAULT '',
            max_emails INT NOT NULL DEFAULT 0,
            skip_shared TINYINT NOT NULL DEFAULT 0,
            schedule_at DATETIME NULL,
            repeat_rule VARCHAR(10) NOT NULL DEFAULT 'none',
            next_send_at DATETIME NULL,
            connect_failures INT NOT NULL DEFAULT 0,
            notice VARCHAR(500) NOT NULL DEFAULT '',
            consent_by VARCHAR(255) NOT NULL DEFAULT '',
            consent_at DATETIME NULL,
            created_by VARCHAR(255) NOT NULL DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            started_at DATETIME NULL,
            finished_at DATETIME NULL,
            KEY idx_status (status)
        )",
        "em_recipients (
            id INT AUTO_INCREMENT PRIMARY KEY,
            campaign_id INT NOT NULL,
            email VARCHAR(190) NOT NULL,
            fields TEXT NOT NULL,
            token CHAR(32) NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            reason VARCHAR(500) NOT NULL DEFAULT '',
            attempts INT NOT NULL DEFAULT 0,
            retry_at DATETIME NULL,
            sent_at DATETIME NULL,
            opened_at DATETIME NULL,
            clicked_at DATETIME NULL,
            unsubscribed_at DATETIME NULL,
            UNIQUE KEY uq_campaign_email (campaign_id, email),
            UNIQUE KEY uq_token (token),
            KEY idx_campaign_status (campaign_id, status),
            KEY idx_sent (sent_at)
        )",
        "em_links (
            id INT AUTO_INCREMENT PRIMARY KEY,
            campaign_id INT NOT NULL,
            url_hash CHAR(40) NOT NULL,
            url TEXT NOT NULL,
            clicks INT NOT NULL DEFAULT 0,
            UNIQUE KEY uq_link (campaign_id, url_hash)
        )",
        "em_unsubscribes (
            email VARCHAR(190) PRIMARY KEY,
            source VARCHAR(255) NOT NULL DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )"
    ];
    foreach ($tables as $table) {
        $pdo->exec("CREATE TABLE IF NOT EXISTS $table DEFAULT CHARSET=utf8mb4");
    }
}

function em_rows(PDO $pdo, string $sql, array $params = []): array
{
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    return $stmt->fetchAll();
}

function em_row(PDO $pdo, string $sql, array $params = []): ?array
{
    return em_rows($pdo, $sql, $params)[0] ?? null;
}

function em_exec(PDO $pdo, string $sql, array $params = []): int
{
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    return $stmt->rowCount();
}

function em_json(?string $text): array
{
    $value = json_decode((string)$text, true);
    return is_array($value) ? $value : [];
}

/* ---------- SMTP password encryption ---------- */

// The key is created once, in a PHP file (so the web server never shows it)
// that is not in git. If it is lost, SMTP passwords must be entered again.
function em_key(): string
{
    if (!is_file(EM_KEY_FILE)) {
        $code = "<?php\nreturn '" . base64_encode(random_bytes(32)) . "';\n";
        $temp = EM_KEY_FILE . "." . bin2hex(random_bytes(6)) . ".php";
        if (@file_put_contents($temp, $code) === false) {
            throw new EmUserError("Cannot save the encryption key: the serverphp folder is not writable.");
        }
        if (!is_file(EM_KEY_FILE)) {
            rename($temp, EM_KEY_FILE);
        } else {
            unlink($temp);
        }
    }
    return base64_decode(require EM_KEY_FILE);
}

function em_encrypt(string $plain): string
{
    $iv = random_bytes(12);
    $cipher = openssl_encrypt($plain, "aes-256-gcm", em_key(), OPENSSL_RAW_DATA, $iv, $tag);
    return base64_encode($iv . $tag . $cipher);
}

function em_decrypt(string $stored): string
{
    $raw = base64_decode($stored);
    $plain = openssl_decrypt(
        substr($raw, 28), "aes-256-gcm", em_key(), OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16)
    );
    if ($plain === false) {
        throw new EmUserError("The saved SMTP password cannot be read. Enter it again under Sender accounts.");
    }
    return $plain;
}

/* ---------- Personalisation: {{name}}, {{company}} ... ---------- */

function em_slug(string $name): string
{
    return trim(preg_replace('/[^a-z0-9]+/', "_", strtolower($name)), "_");
}

const EM_VARIABLE = '/\{\{\s*([A-Za-z0-9_ ]+?)\s*\}\}/';

function em_variables(string $text): array
{
    preg_match_all(EM_VARIABLE, $text, $match);
    return array_values(array_unique(array_map("em_slug", $match[1])));
}

// mapping: { variable: { field: "contact column", fallback: "text" } }
function em_resolve(array $variables, array $mapping, array $contact): array
{
    $values = [];
    foreach ($variables as $variable) {
        $field = ($mapping[$variable]["field"] ?? "") ?: $variable;
        $value = trim((string)($contact[$field] ?? ""));
        $values[$variable] = $value !== "" ? $value : (string)($mapping[$variable]["fallback"] ?? "");
    }
    return $values;
}

function em_fill(string $text, array $values, bool $html): string
{
    return preg_replace_callback(EM_VARIABLE, function ($match) use ($values, $html) {
        $value = (string)($values[em_slug($match[1])] ?? "");
        return $html ? htmlspecialchars($value, ENT_QUOTES, "UTF-8") : preg_replace('/[\r\n]+/', " ", $value);
    }, $text);
}

// Adds the unsubscribe footer (always present) and wraps the message.
function em_layout(string $body, array $sender, string $unsubscribeUrl, string $pixel = ""): string
{
    $who = htmlspecialchars($sender["footer_text"] ?: $sender["from_name"], ENT_QUOTES, "UTF-8");
    $footer = '<div style="margin-top:32px;padding-top:12px;border-top:1px solid #e2e8f0;'
        . 'font:12px Arial,sans-serif;color:#64748b">' . $who
        . '<br><a href="' . htmlspecialchars($unsubscribeUrl) . '" style="color:#64748b">Unsubscribe</a></div>' . $pixel;

    $position = strripos($body, "</body>");
    if ($position !== false) {
        return substr($body, 0, $position) . $footer . substr($body, $position);
    }
    return em_wrap($body . $footer);
}

function em_wrap(string $body): string
{
    if (stripos($body, "</body>") !== false) {
        return $body;
    }
    return '<!DOCTYPE html><html><head><meta charset="utf-8"></head>'
        . '<body style="margin:0;padding:16px;font:15px/1.6 Arial,sans-serif;color:#1e293b">'
        . $body . '</body></html>';
}

/* ---------- Recipients ---------- */

// Fills em_recipients from the campaign's lists. One row per address.
function em_build_recipients(PDO $pdo, array $campaign): int
{
    $listIds = array_map("intval", em_json($campaign["list_ids"]));
    em_exec($pdo, "DELETE FROM em_recipients WHERE campaign_id = ?", [$campaign["id"]]);
    if (!$listIds) {
        return 0;
    }

    $variables = em_variables($campaign["subject"] . " " . $campaign["body"]);
    $mapping = em_json($campaign["mapping"]);
    $marks = implode(",", array_fill(0, count($listIds), "?"));
    $contacts = em_rows($pdo, "
        SELECT c.email, c.fields, c.check_status, c.check_reason, u.email AS unsubscribed
        FROM em_contacts c
        LEFT JOIN em_unsubscribes u ON u.email = c.email
        WHERE c.list_id IN ($marks)
        ORDER BY c.id
    ", $listIds);

    $insert = $pdo->prepare("
        INSERT IGNORE INTO em_recipients (campaign_id, email, fields, token, status, reason)
        VALUES (?, ?, ?, ?, ?, ?)
    ");
    $pending = 0;
    $max = (int)$campaign["max_emails"];
    foreach ($contacts as $contact) {
        if ($max > 0 && $pending >= $max) {
            break;
        }
        $status = "pending";
        $reason = "";
        if ($contact["unsubscribed"] !== null) {
            $status = "skipped";
            $reason = "Unsubscribed";
        } elseif ($contact["check_status"] === "invalid") {
            $status = "skipped";
            $reason = $contact["check_reason"];
        } elseif ((int)$campaign["skip_shared"] && $contact["check_status"] === "risky") {
            $status = "skipped";
            $reason = $contact["check_reason"];
        }
        $values = em_resolve($variables, $mapping, ["email" => $contact["email"]] + em_json($contact["fields"]));
        $insert->execute([
            $campaign["id"], $contact["email"], json_encode($values, JSON_UNESCAPED_UNICODE),
            bin2hex(random_bytes(16)), $status, $reason
        ]);
        if ($insert->rowCount() && $status === "pending") {
            $pending++;
        }
    }
    return $pending;
}

/* ---------- Sending ---------- */

function em_mailer(array $sender): PHPMailer
{
    require_once __DIR__ . "/vendor/autoload.php";

    $mail = new PHPMailer(true);
    $mail->isSMTP();
    $mail->CharSet = "UTF-8";
    $mail->Timeout = 20;
    $mail->getSMTPInstance()->Timelimit = 40; // default is 5 minutes per reply
    $mail->Host = $sender["host"];
    $mail->Port = (int)$sender["port"];
    $mail->SMTPAuth = $sender["username"] !== "";
    $mail->Username = $sender["username"];
    $mail->Password = $sender["password_enc"] !== "" ? em_decrypt($sender["password_enc"]) : "";
    $mail->SMTPSecure = ["tls" => "tls", "ssl" => "ssl"][$sender["security"]] ?? "";
    $mail->SMTPAutoTLS = $sender["security"] !== "none";
    $mail->setFrom($sender["from_email"], $sender["from_name"]);
    if ($sender["reply_to"] !== "") {
        $mail->addReplyTo($sender["reply_to"]);
    }
    $mail->isHTML(true);
    return $mail;
}

function em_attach(PHPMailer $mail, array $attachments): void
{
    foreach ($attachments as $file) {
        $mail->addAttachment(EM_UPLOAD_DIR . "/" . basename($file["file"]), $file["name"]);
    }
}

// Builds the complete message for one recipient, with tracking.
function em_compose(PDO $pdo, PHPMailer $mail, array $campaign, array $sender, array $recipient): void
{
    if ($campaign["kind"] === "direct") {
        // A personal email: exactly as written, without tracking or footer.
        $mail->addAddress($recipient["email"]);
        $mail->Subject = $campaign["subject"];
        $mail->Body = em_wrap($campaign["body"]);
        $mail->AltBody = trim($mail->html2text($campaign["body"]));
        em_attach($mail, em_json($campaign["attachments"]));
        return;
    }

    $values = em_json($recipient["fields"]);
    $track = EM_PUBLIC_URL . "/email_marketing_track.php";
    $unsubscribe = "$track?u=" . $recipient["token"];
    $body = em_fill($campaign["body"], $values, true);

    if ((int)$campaign["track_clicks"]) {
        $body = preg_replace_callback(
            '/(<a\b[^>]*?\shref\s*=\s*)(["\'])(https?:\/\/.*?)\2/is',
            function ($match) use ($pdo, $campaign, $recipient, $track) {
                $url = html_entity_decode($match[3], ENT_QUOTES, "UTF-8");
                em_exec($pdo, "
                    INSERT INTO em_links (campaign_id, url_hash, url) VALUES (?, ?, ?)
                    ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)
                ", [$campaign["id"], sha1($url), $url]);
                $link = "$track?c=" . $recipient["token"] . "&amp;l=" . $pdo->lastInsertId();
                return $match[1] . '"' . $link . '"';
            },
            $body
        );
    }

    $pixel = (int)$campaign["track_opens"]
        ? '<img src="' . $track . '?o=' . $recipient["token"] . '" width="1" height="1" alt="">'
        : "";

    $mail->addAddress($recipient["email"]);
    $mail->Subject = em_fill($campaign["subject"], $values, false);
    $mail->Body = em_layout($body, $sender, $unsubscribe, $pixel);
    $mail->AltBody = trim($mail->html2text(em_fill($campaign["body"], $values, true)))
        . "\n\nUnsubscribe: $unsubscribe";
    $mail->addCustomHeader("List-Unsubscribe", "<$unsubscribe>");
    $mail->addCustomHeader("List-Unsubscribe-Post", "List-Unsubscribe=One-Click");
    em_attach($mail, em_json($campaign["attachments"]));
}

/*
 * How many emails the account may send today. During warm-up it starts low
 * and grows every day until the normal limit is reached.
 */
function em_sender_limit(array $sender): int
{
    $limit = (int)$sender["daily_limit"];
    if ((int)$sender["warmup_start"] < 1 || !$sender["warmup_from"]) {
        return $limit;
    }
    $days = max(0, (int)floor((strtotime("today") - strtotime($sender["warmup_from"])) / 86400));
    return min($limit, (int)$sender["warmup_start"] + $days * (int)$sender["warmup_step"]);
}

function em_pause(PDO $pdo, int $campaignId, string $notice): void
{
    em_exec($pdo, "UPDATE em_campaigns SET status = 'paused', notice = ? WHERE id = ? AND status = 'sending'",
        [mb_substr($notice, 0, 500), $campaignId]);
}

// Sends to one recipient and records the outcome.
function em_send_one(PDO $pdo, array $campaign, array $sender, array $recipient): void
{
    $id = $recipient["id"];
    $back = "UPDATE em_recipients SET status = 'pending' WHERE id = ?";

    // Recorded before the attempt: if the server dies mid-send the row stays
    // "sending", and is then closed instead of being emailed twice.
    em_exec($pdo, "UPDATE em_recipients SET status = 'sending', attempts = attempts + 1 WHERE id = ?", [$id]);

    // 1. Problems with our own account or message: nobody was emailed.
    try {
        if ($campaign["reply_to"] !== "") {
            $sender["reply_to"] = $campaign["reply_to"];
        }
        $mail = em_mailer($sender);
        em_compose($pdo, $mail, $campaign, $sender, $recipient);
    } catch (PDOException $e) {
        throw $e;
    } catch (Throwable $e) {
        em_exec($pdo, $back, [$id]);
        if ((strpos($e->getMessage(), "Invalid address") !== false)) {
            em_exec($pdo, "UPDATE em_recipients SET status = 'failed', reason = 'Invalid email address' WHERE id = ?", [$id]);
            return;
        }
        em_pause($pdo, $campaign["id"], $e->getMessage());
        return;
    }

    // PHPMailer's error text drops the reply code, so the server's own
    // rejection is recorded here. It must be set before connecting.
    $rejection = "";
    $mail->SMTPDebug = 2;
    $mail->Debugoutput = function ($line) use (&$rejection) {
        if (preg_match('/SERVER -> CLIENT: ([45]\d\d.*)/s', $line, $match)) {
            $rejection = trim($match[1]);
        }
    };

    try {
        $mail->smtpConnect();
    } catch (Throwable $e) {
        em_exec($pdo, "UPDATE em_recipients SET status = 'pending', attempts = attempts - 1 WHERE id = ?", [$id]);
        $failures = (int)$campaign["connect_failures"] + 1;
        if ($failures >= 3 || stripos($e->getMessage(), "authenticate") !== false) {
            em_pause($pdo, $campaign["id"], "Mail server problem: " . $e->getMessage());
        } else {
            em_exec($pdo, "
                UPDATE em_campaigns SET connect_failures = ?, notice = 'Mail server not reachable. Trying again in 5 minutes.',
                    next_send_at = NOW() + INTERVAL 5 MINUTE WHERE id = ?
            ", [$failures, $campaign["id"]]);
        }
        return;
    }

    // 2. The message itself.
    $rejection = "";
    try {
        $mail->send();
    } catch (Throwable $e) {
        $error = $rejection !== "" ? $rejection : trim($e->getMessage());
        $senderRefused = (strpos($e->getMessage(), "From address failed") !== false);
        $mail->smtpClose();

        if ($senderRefused || preg_match('/5\.4\.5|sending limit/i', $error)) {
            em_exec($pdo, $back, [$id]);
            em_pause($pdo, $campaign["id"], "Mail server refused to send: $error");
        } elseif (preg_match('/^4\d\d/', $error) && (int)$recipient["attempts"] + 1 < EM_MAX_ATTEMPTS) {
            em_exec($pdo, "
                UPDATE em_recipients SET status = 'pending', reason = ?, retry_at = NOW() + INTERVAL 15 MINUTE WHERE id = ?
            ", [mb_substr("Will retry: $error", 0, 500), $id]);
        } else {
            em_exec($pdo, "UPDATE em_recipients SET status = 'failed', reason = ? WHERE id = ?",
                [mb_substr($error, 0, 500), $id]);
        }
        return;
    }

    $mail->smtpClose();
    em_exec($pdo, "UPDATE em_recipients SET status = 'sent', reason = '', sent_at = NOW() WHERE id = ?", [$id]);
    em_exec($pdo, "UPDATE em_campaigns SET connect_failures = 0, notice = '' WHERE id = ? AND status = 'sending'",
        [$campaign["id"]]);
}

function em_next_occurrence(string $from, string $rule): string
{
    $date = new DateTime($from);
    $day = (int)$date->format("j");
    do {
        if ($rule === "monthly") {
            $date->modify("first day of next month");
            $date->setDate((int)$date->format("Y"), (int)$date->format("n"), min($day, (int)$date->format("t")));
        } else {
            $date->modify($rule === "weekly" ? "+7 days" : "+1 day");
        }
    } while ($date <= new DateTime() || ($rule === "weekdays" && (int)$date->format("N") > 5));
    return $date->format("Y-m-d H:i:s");
}

function em_finish(PDO $pdo, array $campaign): void
{
    $done = em_exec($pdo, "UPDATE em_campaigns SET status = 'completed', notice = '', finished_at = NOW()
        WHERE id = ? AND status = 'sending'", [$campaign["id"]]);

    if (!$done || $campaign["repeat_rule"] === "none") {
        return;
    }

    // Recurring: queue the next run with the lists as they are now.
    $next = em_next_occurrence($campaign["schedule_at"] ?: $campaign["started_at"], $campaign["repeat_rule"]);
    em_exec($pdo, "
        INSERT INTO em_campaigns (name, status, sender_id, subject, body, list_ids, mapping, attachments, track_opens,
            track_clicks, delay_seconds, reply_to, max_emails, skip_shared, schedule_at, repeat_rule, consent_by, consent_at, created_by)
        SELECT name, 'draft', sender_id, subject, body, list_ids, mapping, attachments, track_opens,
            track_clicks, delay_seconds, reply_to, max_emails, skip_shared, ?, repeat_rule, consent_by, consent_at, created_by
        FROM em_campaigns WHERE id = ?
    ", [$next, $campaign["id"]]);
    $newId = (int)$pdo->lastInsertId();
    $copy = em_row($pdo, "SELECT * FROM em_campaigns WHERE id = ?", [$newId]);
    if (em_build_recipients($pdo, $copy) > 0) {
        em_exec($pdo, "UPDATE em_campaigns SET status = 'scheduled' WHERE id = ?", [$newId]);
    } else {
        em_exec($pdo, "UPDATE em_campaigns SET notice = 'Not repeated: the lists have nobody left to email.' WHERE id = ?", [$newId]);
    }
}

/*
 * Sends due emails for up to $seconds. Called by the worker every minute and
 * by the page while it is open; the lock lets only one of them send.
 */
function em_process(PDO $pdo, int $seconds): int
{
    if (!(int)$pdo->query("SELECT GET_LOCK('everest_em_sender', 0)")->fetchColumn()) {
        return 0;
    }

    $sent = 0;
    $end = time() + $seconds;

    try {
        // We hold the lock, so rows still "sending" come from a run that died.
        $pdo->exec("UPDATE em_recipients SET status = 'failed',
            reason = 'Interrupted while sending; it may have been delivered, so it was not sent again.'
            WHERE status = 'sending'");

        while (true) {
            $pdo->exec("UPDATE em_campaigns SET status = 'sending', started_at = NOW()
                WHERE status = 'scheduled' AND schedule_at <= NOW()");

            $campaign = em_row($pdo, "
                SELECT * FROM em_campaigns
                WHERE status = 'sending' AND (next_send_at IS NULL OR next_send_at <= NOW())
                ORDER BY next_send_at, id LIMIT 1
            ");

            if (!$campaign) {
                $wait = em_row($pdo, "SELECT TIMESTAMPDIFF(SECOND, NOW(), MIN(next_send_at)) AS s
                    FROM em_campaigns WHERE status = 'sending'")["s"];
                if ($wait === null || time() + max(1, (int)$wait) >= $end) {
                    break;
                }
                sleep(max(1, (int)$wait));
                continue;
            }

            $recipient = em_row($pdo, "
                SELECT * FROM em_recipients
                WHERE campaign_id = ? AND status = 'pending' AND (retry_at IS NULL OR retry_at <= NOW())
                ORDER BY id LIMIT 1
            ", [$campaign["id"]]);

            if (!$recipient) {
                $retry = em_row($pdo, "SELECT MIN(retry_at) AS t FROM em_recipients
                    WHERE campaign_id = ? AND status = 'pending'", [$campaign["id"]])["t"];
                if ($retry === null) {
                    em_finish($pdo, $campaign);
                } else {
                    em_exec($pdo, "UPDATE em_campaigns SET next_send_at = ? WHERE id = ?", [$retry, $campaign["id"]]);
                }
                continue;
            }

            if ($campaign["kind"] !== "direct"
                && em_row($pdo, "SELECT email FROM em_unsubscribes WHERE email = ?", [$recipient["email"]])) {
                em_exec($pdo, "UPDATE em_recipients SET status = 'skipped', reason = 'Unsubscribed' WHERE id = ?",
                    [$recipient["id"]]);
                continue;
            }

            $sender = em_row($pdo, "SELECT * FROM em_senders WHERE id = ?", [$campaign["sender_id"]]);
            if (!$sender) {
                em_pause($pdo, $campaign["id"], "The sender account was deleted.");
                continue;
            }

            $today = (int)em_row($pdo, "
                SELECT COUNT(*) AS n FROM em_recipients r JOIN em_campaigns c ON c.id = r.campaign_id
                WHERE c.sender_id = ? AND r.sent_at >= CURDATE()
            ", [$sender["id"]])["n"];
            if ($today >= em_sender_limit($sender)) {
                em_exec($pdo, "
                    UPDATE em_campaigns SET notice = 'Daily limit reached. Sending continues tomorrow at 9:00 AM.',
                        next_send_at = CURDATE() + INTERVAL 1 DAY + INTERVAL 9 HOUR WHERE id = ?
                ", [$campaign["id"]]);
                continue;
            }

            em_exec($pdo, "UPDATE em_campaigns SET next_send_at = NOW() + INTERVAL ? SECOND WHERE id = ?",
                [(int)$campaign["delay_seconds"], $campaign["id"]]);
            em_send_one($pdo, $campaign, $sender, $recipient);
            $sent++;

            if (time() >= $end) {
                break;
            }
        }
    } finally {
        $pdo->query("SELECT RELEASE_LOCK('everest_em_sender')")->fetchColumn();
    }

    return $sent;
}

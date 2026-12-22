<?php
/*
 * Professional Courier statements from the mailbox -> courier_bookings.
 *
 * Reads the mailbox over IMAP (recommended, works with Gmail) or POP3,
 * finds new mails from the courier with an Excel attachment, saves the file
 * in uploads/courier_mail/ and imports it like the Import Excel button.
 * Mails are NEVER deleted, and over IMAP not even marked as read; each mail
 * is handled once (remembered by its IMAP UID / POP3 UIDL).
 *
 * Run it:
 *   - cPanel -> Cron Jobs, e.g. every hour:
 *       /usr/local/bin/php /home/<cpanel user>/public_html/serverphp/courier_mail_fetch.php
 *   - or the "Check mail now" button on the LR page (special users only).
 *
 * Settings (serverphp/config.local.php, never in git):
 *   "COURIER_MAIL_PROTOCOL"=> "imap",              "imap" (default) or "pop3"
 *   "COURIER_MAIL_HOST"    => "imap.gmail.com",    Gmail: imap.gmail.com
 *                                                  cPanel: mail.everestagencies.com
 *   "COURIER_MAIL_PORT"    => "993",               993 = IMAP over SSL, 995 = POP3 over SSL
 *   "COURIER_MAIL_FOLDER"  => "INBOX",             IMAP only. Gmail all mail: "[Gmail]/All Mail"
 *   "COURIER_MAIL_SSL"     => "1",                 "0" only if the server has no SSL
 *   "COURIER_MAIL_USER"    => "info@everestagencies.com",
 *   "COURIER_MAIL_PASS"    => "...",               mailbox password. Gmail: a 16-letter
 *                                                  App Password (Google Account -> Security
 *                                                  -> 2-Step Verification -> App passwords),
 *                                                  NOT the normal Gmail password
 *   "COURIER_MAIL_FROM"    => "tpc",               part of the courier's sender address
 *                                                  (comma-separated for several)
 *   "COURIER_MAIL_SUBJECT" => "booking statement", optional: part of the subject
 *   "COURIER_MAIL_DAYS"    => "45",                ignore mails older than this
 */

require_once __DIR__ . '/db_connect.php';

$isCli = PHP_SAPI === 'cli';

if (!$isCli) {
    // Web: the LR page's "Check mail now" button. Special users only.
    require_once __DIR__ . '/api_auth.php';
    require_once __DIR__ . '/courier_import_lib.php';
    header("Content-Type: application/json");
    courier_require_special_user();
} else {
    require_once __DIR__ . '/config.php';
    require_once __DIR__ . '/courier_import_lib.php';
}

set_time_limit(300);

// ---------------------------------------------------------------- tables

function courier_mail_tables(mysqli $conn): void
{
    $conn->query(
        "CREATE TABLE IF NOT EXISTS courier_mail_log (
            mail_uid VARCHAR(120) NOT NULL PRIMARY KEY,
            mail_from VARCHAR(255) NOT NULL DEFAULT '',
            subject VARCHAR(255) NOT NULL DEFAULT '',
            mail_date DATETIME NULL,
            status VARCHAR(20) NOT NULL DEFAULT '',
            message VARCHAR(500) NOT NULL DEFAULT '',
            saved_file VARCHAR(255) NOT NULL DEFAULT '',
            processed_at DATETIME NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
    );
    $conn->query(
        "CREATE TABLE IF NOT EXISTS courier_mail_state (
            k VARCHAR(40) NOT NULL PRIMARY KEY,
            v TEXT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
    );
}

function courier_mail_log(mysqli $conn, string $uid, array $h, string $status, string $message, string $file = ''): void
{
    $from = mb_substr($h['from'] ?? '', 0, 255);
    $subject = mb_substr($h['subject'] ?? '', 0, 255);
    $date = $h['date_sql'] ?? null;
    $message = mb_substr($message, 0, 500);
    $stmt = $conn->prepare(
        "REPLACE INTO courier_mail_log
            (mail_uid, mail_from, subject, mail_date, status, message, saved_file, processed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW())"
    );
    $stmt->bind_param("sssssss", $uid, $from, $subject, $date, $status, $message, $file);
    $stmt->execute();
}

function courier_mail_set_state(mysqli $conn, array $state): void
{
    $k = 'last_check';
    $v = json_encode($state);
    $stmt = $conn->prepare("REPLACE INTO courier_mail_state (k, v) VALUES (?, ?)");
    $stmt->bind_param("ss", $k, $v);
    $stmt->execute();
}

// ------------------------------------------------------------------ POP3

class CourierPop3
{
    private $fp;

    public function __construct(string $host, int $port, bool $ssl)
    {
        $context = stream_context_create(['ssl' => ['SNI_enabled' => true, 'peer_name' => $host]]);
        $this->fp = @stream_socket_client(
            ($ssl ? 'ssl://' : 'tcp://') . $host . ':' . $port,
            $errno,
            $errstr,
            30,
            STREAM_CLIENT_CONNECT,
            $context
        );
        if (!$this->fp) {
            throw new RuntimeException("Cannot connect to $host:$port ($errstr)");
        }
        stream_set_timeout($this->fp, 60);
        $this->expectOk($this->line());
    }

    private function line(): string
    {
        $line = fgets($this->fp);
        if ($line === false) {
            throw new RuntimeException('Mail server closed the connection');
        }
        return rtrim($line, "\r\n");
    }

    private function expectOk(string $line): string
    {
        if (strncmp($line, '+OK', 3) !== 0) {
            throw new RuntimeException('Mail server: ' . substr($line, 0, 200));
        }
        return $line;
    }

    public function cmd(string $command): string
    {
        fwrite($this->fp, $command . "\r\n");
        return $this->expectOk($this->line());
    }

    // Reads a multi-line answer (ends with a line holding only ".").
    public function multi(string $command): string
    {
        $this->cmd($command);
        $out = [];
        while (true) {
            $line = $this->line();
            if ($line === '.') break;
            if (isset($line[0]) && $line[0] === '.') $line = substr($line, 1); // dot-stuffing
            $out[] = $line;
        }
        return implode("\r\n", $out);
    }

    public function login(string $user, string $pass): void
    {
        $this->cmd('USER ' . $user);
        try {
            $this->cmd('PASS ' . $pass);
        } catch (RuntimeException $e) {
            throw new RuntimeException('Login failed: check COURIER_MAIL_USER / COURIER_MAIL_PASS');
        }
    }

    // [message number => unique id]
    public function uidl(): array
    {
        $list = [];
        foreach (explode("\r\n", $this->multi('UIDL')) as $line) {
            if (preg_match('/^(\d+)\s+(\S+)/', $line, $m)) {
                $list[(int)$m[1]] = $m[2];
            }
        }
        return $list;
    }

    public function headers(int $n): string
    {
        return $this->multi("TOP $n 0");
    }

    public function message(int $n): string
    {
        return $this->multi("RETR $n");
    }

    public function quit(): void
    {
        // QUIT only; nothing was marked for deletion.
        try { $this->cmd('QUIT'); } catch (Throwable $e) {}
        fclose($this->fp);
    }
}

// ------------------------------------------------------------------ IMAP

class CourierImap
{
    private $fp;
    private int $tag = 0;
    private string $folder;
    private string $validity = '';

    public function __construct(string $host, int $port, bool $ssl, string $folder = 'INBOX')
    {
        $context = stream_context_create(['ssl' => ['SNI_enabled' => true, 'peer_name' => $host]]);
        $this->fp = @stream_socket_client(
            ($ssl ? 'ssl://' : 'tcp://') . $host . ':' . $port,
            $errno,
            $errstr,
            30,
            STREAM_CLIENT_CONNECT,
            $context
        );
        if (!$this->fp) {
            throw new RuntimeException("Cannot connect to $host:$port ($errstr)");
        }
        stream_set_timeout($this->fp, 120);
        $greeting = $this->line();
        if (strncmp($greeting, '* OK', 4) !== 0 && strncmp($greeting, '* PREAUTH', 9) !== 0) {
            throw new RuntimeException('Mail server: ' . substr($greeting, 0, 200));
        }
        $this->folder = $folder;
    }

    private function line(): string
    {
        $line = fgets($this->fp);
        if ($line === false) {
            throw new RuntimeException('Mail server closed the connection');
        }
        return rtrim($line, "\r\n");
    }

    private function read(int $bytes): string
    {
        $data = '';
        while (strlen($data) < $bytes) {
            $chunk = fread($this->fp, min(65536, $bytes - strlen($data)));
            if ($chunk === false || $chunk === '') {
                if (feof($this->fp) || stream_get_meta_data($this->fp)['timed_out']) {
                    throw new RuntimeException('Mail server closed the connection');
                }
                continue;
            }
            $data .= $chunk;
        }
        return $data;
    }

    public static function quote(string $s): string
    {
        return '"' . str_replace(['\\', '"'], ['\\\\', '\\"'], $s) . '"';
    }

    // Sends one command. Returns ['lines' => untagged lines, 'literals' => [bytes, ...]].
    public function cmd(string $command): array
    {
        $tag = 'A' . (++$this->tag);
        fwrite($this->fp, "$tag $command\r\n");
        $lines = [];
        $literals = [];
        while (true) {
            $line = $this->line();
            // A literal: "... {1234}" then exactly 1234 bytes, then the rest of the line.
            while (preg_match('/\{(\d+)\}$/', $line, $m)) {
                $literals[] = $this->read((int)$m[1]);
                $line = substr($line, 0, -strlen($m[0])) . '{}' . $this->line();
            }
            if (strncmp($line, "$tag ", strlen($tag) + 1) === 0) {
                $status = substr($line, strlen($tag) + 1);
                if (strncmp($status, 'OK', 2) !== 0) {
                    throw new RuntimeException('Mail server: ' . substr($status, 0, 200));
                }
                return ['lines' => $lines, 'literals' => $literals];
            }
            $lines[] = $line;
        }
    }

    public function login(string $user, string $pass): void
    {
        try {
            $this->cmd('LOGIN ' . self::quote($user) . ' ' . self::quote($pass));
        } catch (RuntimeException $e) {
            throw new RuntimeException('Login failed: check COURIER_MAIL_USER / COURIER_MAIL_PASS (Gmail needs an App Password). ' . $e->getMessage());
        }
        // EXAMINE = read-only: nothing in the mailbox can change.
        $res = $this->cmd('EXAMINE ' . self::quote($this->folder));
        foreach ($res['lines'] as $l) {
            if (preg_match('/UIDVALIDITY (\d+)/i', $l, $m)) $this->validity = $m[1];
        }
    }

    // [uid key => IMAP UID] of mails since $sinceTs from any of $from (server-side search).
    public function search(int $sinceTs, array $from, string $subject): array
    {
        $criteria = 'SINCE ' . date('j-M-Y', $sinceTs);
        if ($from) {
            $parts = array_map(fn($f) => 'FROM ' . self::quote($f), array_values($from));
            $or = array_pop($parts);
            while ($parts) {
                $or = 'OR ' . array_pop($parts) . ' ' . $or;
            }
            $criteria .= ' ' . $or;
        }
        if ($subject !== '') {
            $criteria .= ' SUBJECT ' . self::quote($subject);
        }
        $res = $this->cmd('UID SEARCH ' . $criteria);
        $uids = [];
        foreach ($res['lines'] as $l) {
            if (stripos($l, '* SEARCH') === 0) {
                foreach (preg_split('/\s+/', trim(substr($l, 8))) as $u) {
                    if (ctype_digit($u)) $uids[] = (int)$u;
                }
            }
        }
        rsort($uids); // newest first
        $list = [];
        foreach ($uids as $u) {
            $list['imap:' . $this->folder . ':' . $this->validity . ':' . $u] = $u;
        }
        return $list;
    }

    public function headers(int $uid): string
    {
        $res = $this->cmd("UID FETCH $uid (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])");
        return $res['literals'][0] ?? '';
    }

    public function message(int $uid): string
    {
        $res = $this->cmd("UID FETCH $uid (BODY.PEEK[])");
        if (!isset($res['literals'][0])) {
            throw new RuntimeException("Mail $uid could not be read");
        }
        return $res['literals'][0];
    }

    public function quit(): void
    {
        try { $this->cmd('LOGOUT'); } catch (Throwable $e) {}
        fclose($this->fp);
    }
}

// ------------------------------------------------------------------ MIME

function mime_split(string $raw): array
{
    $raw = str_replace("\r\n", "\n", $raw);
    $pos = strpos($raw, "\n\n");
    $head = $pos === false ? $raw : substr($raw, 0, $pos);
    $body = $pos === false ? '' : substr($raw, $pos + 2);

    $head = preg_replace("/\n[ \t]+/", ' ', $head); // unfold
    $headers = [];
    foreach (explode("\n", $head) as $line) {
        $c = strpos($line, ':');
        if ($c === false) continue;
        $name = strtolower(trim(substr($line, 0, $c)));
        $headers[$name] = trim(substr($line, $c + 1));
    }
    return [$headers, $body];
}

function mime_decode_header(string $v): string
{
    if (function_exists('iconv_mime_decode')) {
        $d = @iconv_mime_decode($v, ICONV_MIME_DECODE_CONTINUE_ON_ERROR, 'UTF-8');
        if ($d !== false) return $d;
    }
    return mb_decode_mimeheader($v);
}

function mime_param(string $header, string $name): string
{
    // name*=UTF-8''file%20name.xlsx
    if (preg_match('/' . $name . '\*=([^\']*)\'[^\']*\'([^;]+)/i', $header, $m)) {
        return rawurldecode(trim($m[2], " \""));
    }
    if (preg_match('/' . $name . '="([^"]*)"/i', $header, $m) || preg_match('/' . $name . '=([^;\s]+)/i', $header, $m)) {
        return mime_decode_header($m[1]);
    }
    return '';
}

// Excel attachments: [ ['name' => ..., 'data' => bytes], ... ]
function mime_excel_attachments(string $raw, int $depth = 0): array
{
    if ($depth > 6) return [];
    [$h, $body] = mime_split($raw);
    $type = $h['content-type'] ?? 'text/plain';
    $found = [];

    if (stripos($type, 'multipart/') === 0) {
        $boundary = mime_param($type, 'boundary');
        if ($boundary === '') return [];
        $parts = explode('--' . $boundary, $body);
        array_shift($parts); // preamble
        foreach ($parts as $part) {
            if (strncmp($part, '--', 2) === 0) break; // closing boundary
            $found = array_merge($found, mime_excel_attachments(ltrim($part, "\n"), $depth + 1));
        }
        return $found;
    }

    if (stripos($type, 'message/rfc822') === 0) {
        return mime_excel_attachments($body, $depth + 1); // forwarded mail
    }

    $name = mime_param($h['content-disposition'] ?? '', 'filename');
    if ($name === '') $name = mime_param($type, 'name');
    if (!preg_match('/\.xlsx?$/i', $name)) return [];

    $enc = strtolower(trim($h['content-transfer-encoding'] ?? ''));
    if ($enc === 'base64') {
        $data = base64_decode(preg_replace('/\s+/', '', $body));
    } elseif ($enc === 'quoted-printable') {
        $data = quoted_printable_decode($body);
    } else {
        $data = $body;
    }

    return [['name' => $name, 'data' => $data]];
}

function courier_mail_headers(string $raw): array
{
    [$h] = mime_split($raw);
    $from = mime_decode_header($h['from'] ?? '');
    $subject = mime_decode_header($h['subject'] ?? '');
    $ts = isset($h['date']) ? strtotime(preg_replace('/\s*\(.*\)$/', '', $h['date'])) : false;
    return [
        'from' => $from,
        'subject' => $subject,
        'ts' => $ts ?: null,
        'date_sql' => $ts ? date('Y-m-d H:i:s', $ts) : null,
    ];
}

// ------------------------------------------------------------------- run

function courier_mail_run(): array
{
    $host = trim((string)everest_config('COURIER_MAIL_HOST', ''));
    $user = trim((string)everest_config('COURIER_MAIL_USER', ''));
    $pass = (string)everest_config('COURIER_MAIL_PASS', '');
    $protocol = strtolower(trim((string)everest_config('COURIER_MAIL_PROTOCOL', 'imap')));
    $imap = $protocol !== 'pop3' && $protocol !== 'pop';
    $port = (int)everest_config('COURIER_MAIL_PORT', $imap ? '993' : '995');
    $folder = trim((string)everest_config('COURIER_MAIL_FOLDER', 'INBOX')) ?: 'INBOX';
    $ssl = (string)everest_config('COURIER_MAIL_SSL', '1') !== '0';
    $days = max(1, (int)everest_config('COURIER_MAIL_DAYS', '45'));
    $fromFilter = array_filter(array_map(
        fn($s) => strtolower(trim($s)),
        explode(',', (string)everest_config('COURIER_MAIL_FROM', ''))
    ));
    $subjectFilter = strtolower(trim((string)everest_config('COURIER_MAIL_SUBJECT', '')));

    if ($host === '' || $user === '' || $pass === '') {
        throw new RuntimeException('Mail settings missing: set COURIER_MAIL_HOST, COURIER_MAIL_USER and COURIER_MAIL_PASS in config.local.php');
    }
    if (!$fromFilter && $subjectFilter === '') {
        throw new RuntimeException('Set COURIER_MAIL_FROM (part of the courier\'s sender address) or COURIER_MAIL_SUBJECT in config.local.php');
    }

    $conn = db_connect("tally_db");
    if ($conn->connect_error) {
        throw new RuntimeException('DB connection failed');
    }
    $conn->set_charset('utf8mb4');
    courier_mail_tables($conn);
    ensureCourierBookingsTable($conn);

    // One run at a time (cron and the button together).
    $lock = $conn->query("SELECT GET_LOCK('courier_mail_fetch', 1) AS l")->fetch_assoc();
    if ((int)($lock['l'] ?? 0) !== 1) {
        return ['message' => 'A mail check is already running', 'imported' => []];
    }

    $done = [];
    $res = $conn->query("SELECT mail_uid FROM courier_mail_log");
    while ($res && ($r = $res->fetch_assoc())) {
        $done[$r['mail_uid']] = true;
    }

    $oldest = time() - $days * 86400;

    try {
        if ($imap) {
            // IMAP: the server finds the courier's mails; newest first.
            $pop = new CourierImap($host, $port, $ssl, $folder);
            $pop->login($user, $pass);
            $list = $pop->search($oldest, $fromFilter, $subjectFilter);
        } else {
            $pop = new CourierPop3($host, $port, $ssl);
            $pop->login($user, $pass);
            // [uid => message number], newest first.
            $list = array_flip($pop->uidl());
            arsort($list);
        }
    } catch (Throwable $e) {
        $conn->query("SELECT RELEASE_LOCK('courier_mail_fetch')");
        throw $e;
    }

    // At most 300 new mails a run.
    $checked = 0;
    $imported = [];
    $errors = [];

    foreach ($list as $uid => $n) {
        if (isset($done[$uid])) continue;
        if (++$checked > 300) break;

        $h = courier_mail_headers($pop->headers($n));

        if ($h['ts'] && $h['ts'] < $oldest) {
            courier_mail_log($conn, $uid, $h, 'old', "Older than $days days");
            continue;
        }

        $fromOk = !$fromFilter || (bool)array_filter($fromFilter, fn($f) => strpos(strtolower($h['from']), $f) !== false);
        $subjectOk = $subjectFilter === '' || strpos(strtolower($h['subject']), $subjectFilter) !== false;
        if (!$fromOk || !$subjectOk) {
            courier_mail_log($conn, $uid, $h, 'other', 'Not a courier statement');
            continue;
        }

        try {
            $attachments = mime_excel_attachments($pop->message($n));
            if (!$attachments) {
                courier_mail_log($conn, $uid, $h, 'no_excel', 'No Excel attachment');
                continue;
            }

            $dir = __DIR__ . '/uploads/courier_mail/';
            if (!is_dir($dir)) mkdir($dir, 0755, true);
            if (!is_file($dir . '.htaccess')) {
                // Saved statements are not for the public web.
                file_put_contents($dir . '.htaccess', "Require all denied\nDeny from all\n");
            }

            $notes = [];
            $savedFiles = [];
            foreach ($attachments as $att) {
                $safe = preg_replace('/[^A-Za-z0-9._-]+/', '_', basename($att['name']));
                $file = date('Ymd_His') . '_' . substr(md5($uid), 0, 6) . '_' . $safe;
                file_put_contents($dir . $file, $att['data']);
                $savedFiles[] = 'uploads/courier_mail/' . $file;

                $parsed = courier_parse_excel($dir . $file);
                if (!$parsed['rows']) {
                    $notes[] = "{$att['name']}: no bookings found";
                    continue;
                }
                $saved = courier_save_rows($conn, $parsed['rows'], $att['name'], 'Mail: ' . $user);
                $notes[] = "{$att['name']}: {$saved['inserted']} new, {$saved['updated']} updated";
                $imported[] = [
                    'file' => $att['name'],
                    'subject' => $h['subject'],
                    'inserted' => $saved['inserted'],
                    'updated' => $saved['updated'],
                ];
            }

            courier_mail_log($conn, $uid, $h, 'imported', implode('; ', $notes), implode(', ', $savedFiles));
        } catch (Throwable $e) {
            // Not logged as done, so the next run tries this mail again.
            $errors[] = ($h['subject'] ?: $uid) . ': ' . $e->getMessage();
        }
    }

    $pop->quit();

    $inserted = array_sum(array_column($imported, 'inserted'));
    $updated = array_sum(array_column($imported, 'updated'));
    $message = $imported
        ? count($imported) . " statement(s) imported: $inserted new, $updated updated"
        : 'No new courier statements';
    if ($errors) $message .= '. Problems: ' . implode(' | ', $errors);

    courier_mail_set_state($conn, [
        'at' => date('Y-m-d H:i:s'),
        'ok' => !$errors,
        'message' => $message,
    ]);

    $conn->query("SELECT RELEASE_LOCK('courier_mail_fetch')");

    return ['message' => $message, 'imported' => $imported, 'errors' => $errors];
}

try {
    $result = courier_mail_run();
    $out = ['success' => empty($result['errors'])] + $result;
} catch (Throwable $e) {
    $out = ['success' => false, 'message' => $e->getMessage()];
    try {
        $conn = db_connect("tally_db");
        if (!$conn->connect_error) {
            courier_mail_tables($conn);
            courier_mail_set_state($conn, ['at' => date('Y-m-d H:i:s'), 'ok' => false, 'message' => $e->getMessage()]);
        }
    } catch (Throwable $ignored) {}
}

if ($isCli) {
    echo date('Y-m-d H:i:s') . ' ' . $out['message'] . PHP_EOL;
    exit($out['success'] ? 0 : 1);
}

echo json_encode($out);

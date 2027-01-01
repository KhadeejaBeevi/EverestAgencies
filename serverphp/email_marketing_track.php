<?php
/*
 * Public links inside marketing emails. No login: each link carries the
 * recipient's own random token.
 *   ?o=token        open pixel
 *   ?c=token&l=id   click, then redirect (only to links stored for that campaign)
 *   ?u=token        unsubscribe
 */

ini_set("display_errors", "0");
require_once __DIR__ . "/email_marketing_common.php";

function em_track_recipient(PDO $pdo, $token): ?array
{
    if (!is_string($token) || !preg_match('/^[a-f0-9]{32}$/', $token)) {
        return null;
    }
    return em_row($pdo, "SELECT id, campaign_id, email FROM em_recipients WHERE token = ?", [$token]);
}

function em_track_page(string $title, string $html, int $code = 200): void
{
    http_response_code($code);
    header("Content-Type: text/html; charset=UTF-8");
    echo '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">'
        . '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' . $title . '</title></head>'
        . '<body style="margin:0;padding:15vh 20px;background:#f4f7fb;text-align:center;font:16px/1.6 Arial,sans-serif;color:#172033">'
        . '<h1 style="font-size:24px">' . $title . '</h1>' . $html . '</body></html>';
    exit;
}

header("Cache-Control: no-store");

if (isset($_GET["o"])) {
    try {
        $pdo = em_db();
        if ($recipient = em_track_recipient($pdo, $_GET["o"])) {
            em_exec($pdo, "UPDATE em_recipients SET opened_at = COALESCE(opened_at, NOW()) WHERE id = ?", [$recipient["id"]]);
        }
    } catch (Throwable $e) {
        error_log("email tracking: " . $e->getMessage());
    }
    header("Content-Type: image/gif");
    echo base64_decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7");
    exit;
}

try {
    $pdo = em_db();

    if (isset($_GET["c"])) {
        $recipient = em_track_recipient($pdo, $_GET["c"]);
        $link = $recipient ? em_row($pdo, "SELECT id, url FROM em_links WHERE id = ? AND campaign_id = ?",
            [(int)($_GET["l"] ?? 0), $recipient["campaign_id"]]) : null;
        if (!$link) {
            em_track_page("Link not found", "<p>This link is no longer available.</p>", 404);
        }
        // A click also proves the email was opened, even with images blocked.
        em_exec($pdo, "UPDATE em_recipients SET clicked_at = COALESCE(clicked_at, NOW()),
            opened_at = COALESCE(opened_at, NOW()) WHERE id = ?", [$recipient["id"]]);
        em_exec($pdo, "UPDATE em_links SET clicks = clicks + 1 WHERE id = ?", [$link["id"]]);
        header("Location: " . $link["url"], true, 302);
        exit;
    }

    $recipient = em_track_recipient($pdo, $_GET["u"] ?? "");
    if (!$recipient) {
        em_track_page("Link not found", "<p>This link is no longer available.</p>", 404);
    }
    $email = htmlspecialchars($recipient["email"], ENT_QUOTES, "UTF-8");

    // Only a POST unsubscribes: mail scanners open every link with GET.
    if ($_SERVER["REQUEST_METHOD"] !== "POST") {
        em_track_page("Unsubscribe", "<p>Stop marketing emails to <b>$email</b>?</p>"
            . '<form method="post"><button style="padding:12px 28px;border:0;border-radius:8px;background:#2563eb;'
            . 'color:#fff;font-size:16px;cursor:pointer">Unsubscribe</button></form>');
    }

    em_exec($pdo, "INSERT IGNORE INTO em_unsubscribes (email, source) VALUES (?, ?)",
        [$recipient["email"], "Campaign " . $recipient["campaign_id"]]);
    em_exec($pdo, "UPDATE em_recipients SET unsubscribed_at = COALESCE(unsubscribed_at, NOW()) WHERE id = ?",
        [$recipient["id"]]);
    em_track_page("You are unsubscribed", "<p><b>$email</b> will not receive our marketing emails any more.</p>");
} catch (Throwable $e) {
    error_log("email tracking: " . $e->getMessage());
    em_track_page("Something went wrong", "<p>Please try again in a few minutes.</p>", 500);
}

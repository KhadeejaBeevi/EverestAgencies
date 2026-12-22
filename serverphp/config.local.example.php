<?php
// Copy this file to config.local.php (same folder, NOT in git) and fill in.
// Used by courier_mail_fetch.php to read Professional Courier statements
// from the mailbox and import the attached Excel.
return [
    // --- Gmail ---------------------------------------------------------
    // Use a 16-letter App Password, not the normal Gmail password:
    // Google Account -> Security -> 2-Step Verification (turn on) -> App passwords.
    "COURIER_MAIL_PROTOCOL" => "imap",
    "COURIER_MAIL_HOST"     => "imap.gmail.com",
    "COURIER_MAIL_PORT"     => "993",
    "COURIER_MAIL_SSL"      => "1",
    "COURIER_MAIL_USER"     => "yourname@gmail.com",
    "COURIER_MAIL_PASS"     => "abcd efgh ijkl mnop",

    // --- Mailbox opened in the Outlook app (e.g. info@everestagencies.com) -
    // In Outlook: File -> Account Settings -> Account Settings -> select the
    // account -> Change (or Repair) -> copy the "Incoming mail server".
    // Use that server here with IMAP port 993 (or POP3 port 995).
    // --- cPanel mailbox instead (e.g. info@everestagencies.com) ----------
    // "COURIER_MAIL_HOST"  => "mail.everestagencies.com",
    // "COURIER_MAIL_USER"  => "info@everestagencies.com",
    // "COURIER_MAIL_PASS"  => "mailbox password",

    // Part of the courier's sender address (comma-separated for several).
    // Open one courier mail and copy part of the "From" address, e.g. "tpcindia".
    "COURIER_MAIL_FROM"     => "tpcindia",
    // Optional: part of the subject, e.g. "booking statement".
    "COURIER_MAIL_SUBJECT"  => "",
    // Ignore mails older than this many days.
    "COURIER_MAIL_DAYS"     => "45",
    // IMAP folder. Gmail label or all mail: "[Gmail]/All Mail".
    "COURIER_MAIL_FOLDER"   => "INBOX",
];

<?php
/*
 * Shared by wa_desk.php (staff) and wa_verify.php (public verify page):
 * number format and the brand-protection tables.
 */

// "+91 98765 43210", "098765 43210" and "9876543210" all become
// "919876543210" (the format WhatsApp Center uses). Other countries keep
// their code. Returns "" for anything that is not a phone number.
function wa_normalize_number(string $value): string
{
    $digits = preg_replace('/\D/', '', $value);
    if (strlen($digits) === 11 && $digits[0] === "0") {
        $digits = substr($digits, 1);
    }
    if (strlen($digits) === 10) {
        $digits = "91" . $digits;
    }
    if (strlen($digits) < 11 || strlen($digits) > 15) {
        return "";
    }
    return $digits;
}

function wa_protection_create_tables(mysqli $conn): void
{
    $conn->query("
        CREATE TABLE IF NOT EXISTS wa_official_numbers (
            id INT AUTO_INCREMENT PRIMARY KEY,
            number VARCHAR(20) NOT NULL UNIQUE,
            label VARCHAR(100) NOT NULL DEFAULT '',
            created_by VARCHAR(255) DEFAULT NULL,
            created_at DATETIME NOT NULL
        )
    ");

    // One row per report. verdict: '' = needs review, 'fake', 'ours'.
    $conn->query("
        CREATE TABLE IF NOT EXISTS wa_reported_numbers (
            id INT AUTO_INCREMENT PRIMARY KEY,
            number VARCHAR(20) NOT NULL,
            message TEXT,
            reporter_ip VARCHAR(64) NOT NULL DEFAULT '',
            verdict VARCHAR(10) NOT NULL DEFAULT '',
            reviewed_by VARCHAR(255) DEFAULT NULL,
            reviewed_at DATETIME DEFAULT NULL,
            created_at DATETIME NOT NULL,
            INDEX (number),
            INDEX (reporter_ip, created_at)
        )
    ");

    // Every lookup on the verify page, for the Protection page counts and
    // the per-IP limit. result: official / fake / unknown.
    $conn->query("
        CREATE TABLE IF NOT EXISTS wa_verify_checks (
            id INT AUTO_INCREMENT PRIMARY KEY,
            number VARCHAR(20) NOT NULL,
            result VARCHAR(10) NOT NULL,
            ip VARCHAR(64) NOT NULL DEFAULT '',
            created_at DATETIME NOT NULL,
            INDEX (created_at),
            INDEX (ip, created_at)
        )
    ");
}

<?php
// Professional Courier bookings imported from the courier's monthly Excel
// ("Credit booking statement"). Created the first time it is needed.

require_once __DIR__ . '/config.php';

function ensureCourierBookingsTable($conn)
{
    $conn->query(
        "CREATE TABLE IF NOT EXISTS courier_bookings (
            id INT AUTO_INCREMENT PRIMARY KEY,
            courier_name VARCHAR(80) NOT NULL DEFAULT 'Professional Courier',
            booking_date DATE NULL,
            cnote_no VARCHAR(40) NOT NULL,
            consignee_name VARCHAR(150) NOT NULL DEFAULT '',
            consignee_address VARCHAR(255) NOT NULL DEFAULT '',
            destination VARCHAR(120) NOT NULL DEFAULT '',
            pieces INT NOT NULL DEFAULT 0,
            weight_gms DECIMAL(12,2) NOT NULL DEFAULT 0,
            courier_charge DECIMAL(12,2) NOT NULL DEFAULT 0,
            gst DECIMAL(12,2) NOT NULL DEFAULT 0,
            total_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
            status VARCHAR(30) NOT NULL DEFAULT 'Booked',
            delivered_on DATE NULL,
            remarks VARCHAR(255) NOT NULL DEFAULT '',
            source_file VARCHAR(150) NOT NULL DEFAULT '',
            imported_by VARCHAR(150) NOT NULL DEFAULT '',
            imported_at DATETIME NULL,
            status_updated_by VARCHAR(150) NOT NULL DEFAULT '',
            status_updated_at DATETIME NULL,
            UNIQUE KEY uniq_cnote (courier_name, cnote_no),
            KEY idx_booking_date (booking_date)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
    );
}

/*
 * "Special user" for the courier import: an Admin (roles/{uid}.role = admin
 * in Firebase), or an email listed in COURIER_IMPORT_EMAILS
 * (comma-separated, set in config.local.php or as an environment variable),
 * e.g.  return ["COURIER_IMPORT_EMAILS" => "accounts1@example.com"];
 */
function courier_is_special_user(array $user): bool
{
    if (!empty($user['is_admin'])) {
        return true;
    }

    $allowed = array_filter(array_map(
        fn($e) => strtolower(trim($e)),
        explode(',', (string)everest_config('COURIER_IMPORT_EMAILS', ''))
    ));

    return $user['email'] !== '' && in_array(strtolower($user['email']), $allowed, true);
}

// Logged-in user, or sends 401 and exits.
function courier_require_user(): array
{
    require_once __DIR__ . '/firebase_auth.php';
    return firebase_require_user();
}

// Special user, or sends 403 and exits.
function courier_require_special_user(): array
{
    $user = courier_require_user();

    if (!courier_is_special_user($user)) {
        http_response_code(403);
        echo json_encode([
            'success' => false,
            'message' => 'Only Admin or allowed users can do this.'
        ]);
        exit;
    }

    return $user;
}

<?php
// Lists Professional Courier bookings for the LR page.
// Optional ?month=YYYY-MM. Also says whether the caller may import
// (can_import), so the page shows the Import button only to special users.

require_once __DIR__ . '/db_connect.php';
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/courier_schema.php';
header("Content-Type: application/json");

$user = courier_require_user();

$conn = db_connect("tally_db");
if ($conn->connect_error) {
    echo json_encode(['success' => false, 'message' => 'DB connection failed']);
    exit;
}
$conn->set_charset('utf8mb4');

ensureCourierBookingsTable($conn);

$month = (string)($_GET['month'] ?? '');

if (preg_match('/^\d{4}-\d{2}$/', $month)) {
    $from = $month . '-01';
    $to   = date('Y-m-t', strtotime($from));
    $stmt = $conn->prepare(
        "SELECT * FROM courier_bookings
         WHERE booking_date BETWEEN ? AND ?
         ORDER BY booking_date DESC, id DESC"
    );
    $stmt->bind_param("ss", $from, $to);
} else {
    $stmt = $conn->prepare(
        "SELECT * FROM courier_bookings ORDER BY booking_date DESC, id DESC LIMIT 3000"
    );
}

$stmt->execute();
$result = $stmt->get_result();

$rows = [];
while ($row = $result->fetch_assoc()) {
    $rows[] = $row;
}

// Months that have bookings, for the month filter.
$months = [];
$res = $conn->query(
    "SELECT DISTINCT DATE_FORMAT(booking_date, '%Y-%m') AS m
     FROM courier_bookings WHERE booking_date IS NOT NULL ORDER BY m DESC"
);
while ($res && ($m = $res->fetch_assoc())) {
    $months[] = $m['m'];
}

echo json_encode([
    'success' => true,
    'can_import' => courier_is_special_user($user),
    'months' => $months,
    'rows' => $rows
]);

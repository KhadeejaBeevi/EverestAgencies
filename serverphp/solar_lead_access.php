<?php
/*
 * Lead assignment for Solar New Leads.
 *
 * Each lead has assigned_uid / assigned_name (the Firebase user it is given
 * to). Admin sees and changes every lead; everyone else only the leads
 * assigned to them. The user is taken from the verified Firebase login
 * (firebase_auth.php), never from the request body.
 */

require_once __DIR__ . '/firebase_auth.php';

// Adds the assignment columns the first time they are needed.
function ensure_solar_assign_columns(mysqli $conn): void
{
    $columns = [
        "assigned_uid" => "VARCHAR(128) DEFAULT NULL",
        "assigned_name" => "VARCHAR(255) DEFAULT NULL",
    ];

    foreach ($columns as $name => $definition) {
        $result = $conn->query("SHOW COLUMNS FROM solar_new_leads LIKE '$name'");

        if ($result && $result->num_rows === 0) {
            $conn->query("ALTER TABLE solar_new_leads ADD COLUMN $name $definition");
            $conn->query("ALTER TABLE solar_new_leads ADD INDEX ($name)");
        }
    }
}

function solar_deny(string $message, int $status = 403): void
{
    http_response_code($status);
    echo json_encode(["success" => false, "message" => $message]);
    exit;
}

function solar_require_admin(array $user): void
{
    if (empty($user["is_admin"])) {
        solar_deny("Only Admin can do this.");
    }
}

// Admin: any lead. Others: only a lead assigned to them.
function solar_require_lead_access(mysqli $conn, array $user, int $leadId): void
{
    if (!empty($user["is_admin"])) {
        return;
    }

    $stmt = $conn->prepare("SELECT assigned_uid FROM solar_new_leads WHERE id = ?");
    $stmt->bind_param("i", $leadId);
    $stmt->execute();
    $row = $stmt->get_result()->fetch_assoc();
    $stmt->close();

    if (!$row || (string)($row["assigned_uid"] ?? "") !== (string)$user["uid"]) {
        solar_deny("This lead is not assigned to you.");
    }
}

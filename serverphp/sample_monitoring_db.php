<?php
// Shared helpers for the KSEB Sample Monitoring endpoints.

function sample_monitoring_conn()
{
    $conn = new mysqli("localhost", "root", "", "tally_db");

    if ($conn->connect_error) {
        echo json_encode([
            "success" => false,
            "message" => "Database connection failed"
        ]);
        exit;
    }

    $conn->set_charset("utf8mb4");

    $conn->query("
        CREATE TABLE IF NOT EXISTS kseb_sample_monitoring (
            id INT AUTO_INCREMENT PRIMARY KEY,
            area_id INT DEFAULT NULL,
            area_name VARCHAR(255) NOT NULL,
            area_type VARCHAR(255) DEFAULT NULL,
            item_name VARCHAR(255) NOT NULL,
            sample_date DATE NOT NULL,
            request_source ENUM('Call', 'Quotation Notice') NOT NULL,
            caller_name VARCHAR(255) DEFAULT NULL,
            caller_designation VARCHAR(255) DEFAULT NULL,
            caller_office VARCHAR(255) DEFAULT NULL,
            caller_phone VARCHAR(30) DEFAULT NULL,
            sales_executive VARCHAR(255) DEFAULT NULL,
            quotation_notice_no VARCHAR(255) DEFAULT NULL,
            attachment VARCHAR(255) DEFAULT NULL,
            attachment_name VARCHAR(255) DEFAULT NULL,
            remarks TEXT,
            created_by VARCHAR(255) DEFAULT NULL,
            created_by_uid VARCHAR(128) DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_sample_date (sample_date),
            INDEX idx_area (area_name)
        )
    ");

    // Add columns introduced after the first version, if the table was created earlier
    $newColumns = [
        "area_id" => "INT DEFAULT NULL AFTER id",
        "area_type" => "VARCHAR(255) DEFAULT NULL AFTER area_name",
        "sales_executive" => "VARCHAR(255) DEFAULT NULL AFTER caller_phone",
        "created_by_uid" => "VARCHAR(128) DEFAULT NULL AFTER created_by",
    ];

    $existing = [];
    $cols = $conn->query("SHOW COLUMNS FROM kseb_sample_monitoring");
    if ($cols) {
        while ($c = $cols->fetch_assoc()) {
            $existing[$c["Field"]] = true;
        }
    }

    foreach ($newColumns as $name => $definition) {
        if (!isset($existing[$name])) {
            $conn->query("ALTER TABLE kseb_sample_monitoring ADD COLUMN $name $definition");
        }
    }

    return $conn;
}

function sample_monitoring_upload_dir()
{
    return __DIR__ . "/uploads/samples/";
}

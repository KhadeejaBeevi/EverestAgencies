<?php
require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/sample_monitoring_db.php';

header("Content-Type: application/json");

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(["success" => false, "message" => "POST required"]);
    exit;
}

$area_id             = trim($_POST["area_id"] ?? "");
$area_name           = trim($_POST["area_name"] ?? "");
$area_type           = trim($_POST["area_type"] ?? "");
$item_name           = trim($_POST["item_name"] ?? "");
$sample_date         = trim($_POST["sample_date"] ?? "");
$request_source      = trim($_POST["request_source"] ?? "");
$caller_name         = trim($_POST["caller_name"] ?? "");
$caller_designation  = trim($_POST["caller_designation"] ?? "");
$caller_office       = trim($_POST["caller_office"] ?? "");
$caller_phone        = trim($_POST["caller_phone"] ?? "");
$sales_executive     = trim($_POST["sales_executive"] ?? "");
$quotation_notice_no = trim($_POST["quotation_notice_no"] ?? "");
$remarks             = trim($_POST["remarks"] ?? "");
$created_by          = trim($_POST["created_by"] ?? "");
$created_by_uid      = trim($_POST["created_by_uid"] ?? "");

$area_id = ctype_digit($area_id) ? (int)$area_id : null;

/* ---------------- VALIDATION ---------------- */

if ($area_name === "" || $item_name === "" || $sample_date === "") {
    echo json_encode(["success" => false, "message" => "Area name, item name and date are required."]);
    exit;
}

if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $sample_date)) {
    echo json_encode(["success" => false, "message" => "Invalid date."]);
    exit;
}

if (!in_array($request_source, ["Call", "Quotation Notice"], true)) {
    echo json_encode(["success" => false, "message" => "Choose how the sample request came."]);
    exit;
}

$hasFile = isset($_FILES["attachment"]) && $_FILES["attachment"]["error"] === UPLOAD_ERR_OK;

if ($request_source === "Call") {
    if ($caller_name === "") {
        echo json_encode(["success" => false, "message" => "Name of the KSEB officer who called is required."]);
        exit;
    }
    if ($sales_executive === "") {
        echo json_encode(["success" => false, "message" => "Sales executive who received the call is required."]);
        exit;
    }
    // Quotation fields don't apply to a call
    $quotation_notice_no = "";
    $hasFile = false;
} else {
    if ($quotation_notice_no === "") {
        echo json_encode(["success" => false, "message" => "Quotation notice number is required."]);
        exit;
    }
    if (!$hasFile) {
        echo json_encode(["success" => false, "message" => "Quotation notice attachment is required."]);
        exit;
    }
    // Caller fields don't apply to a quotation notice
    $caller_name = $caller_designation = $caller_office = $caller_phone = $sales_executive = "";
}

/* ---------------- ATTACHMENT UPLOAD ---------------- */

$attachment = "";
$attachment_name = "";

if ($hasFile) {
    $allowed = ["pdf", "jpg", "jpeg", "png", "webp", "doc", "docx", "xls", "xlsx"];
    $original = basename($_FILES["attachment"]["name"]);
    $ext = strtolower(pathinfo($original, PATHINFO_EXTENSION));

    if (!in_array($ext, $allowed, true)) {
        echo json_encode(["success" => false, "message" => "File type not allowed. Use PDF, image, Word or Excel."]);
        exit;
    }

    if ($_FILES["attachment"]["size"] > 10 * 1024 * 1024) {
        echo json_encode(["success" => false, "message" => "Attachment must be 10 MB or smaller."]);
        exit;
    }

    $dir = sample_monitoring_upload_dir();
    if (!file_exists($dir)) {
        mkdir($dir, 0777, true);
    }

    $attachment = time() . "_" . bin2hex(random_bytes(6)) . "." . $ext;

    if (!move_uploaded_file($_FILES["attachment"]["tmp_name"], $dir . $attachment)) {
        echo json_encode(["success" => false, "message" => "Failed to save attachment."]);
        exit;
    }

    $attachment_name = $original;
}

/* ---------------- INSERT ---------------- */

$conn = sample_monitoring_conn();

$stmt = $conn->prepare("
    INSERT INTO kseb_sample_monitoring (
        area_id, area_name, area_type, item_name, sample_date, request_source,
        caller_name, caller_designation, caller_office, caller_phone, sales_executive,
        quotation_notice_no, attachment, attachment_name, remarks, created_by, created_by_uid
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
");

$stmt->bind_param(
    "issssssssssssssss",
    $area_id, $area_name, $area_type, $item_name, $sample_date, $request_source,
    $caller_name, $caller_designation, $caller_office, $caller_phone, $sales_executive,
    $quotation_notice_no, $attachment, $attachment_name, $remarks, $created_by, $created_by_uid
);

if ($stmt->execute()) {
    echo json_encode([
        "success" => true,
        "message" => "Sample added successfully",
        "insert_id" => $conn->insert_id
    ]);
} else {
    if ($attachment !== "") {
        @unlink(sample_monitoring_upload_dir() . $attachment);
    }
    echo json_encode(["success" => false, "message" => $stmt->error]);
}

$stmt->close();
$conn->close();

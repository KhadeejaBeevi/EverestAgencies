<?php
/*
 * GUEST CATALOG (light fittings not on display at the showroom)
 *
 * Public (no login, used by the /guest page):
 *   GET  ?action=list                 -> active items
 *   POST action=confirm               -> customer confirms the items they want
 *
 * Staff (Firebase login + admin or Page Access "Guest Catalog"):
 *   GET  ?action=list&all=1           -> every item, including hidden ones
 *   POST action=add                   -> new item (multipart, field "image")
 *   POST action=update                -> edit item, optional new "image"
 *   POST action=delete                -> remove item and its image
 *   GET  ?action=confirmations        -> customer confirmations
 *   POST action=confirmation_status   -> set status / remark of a confirmation
 *
 * Images are saved in serverphp/guest_catalog_images/ (created on first upload).
 *
 * "manufacturer" is for staff only: it is never sent to the public list,
 * so customers cannot see whose product it is.
 */

require_once __DIR__ . '/api_auth.php';
require_once __DIR__ . '/firebase_auth.php';

header("Content-Type: application/json; charset=UTF-8");
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: GET, POST, OPTIONS");
header("Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key, x-api-key, X-Firebase-Token");

if ($_SERVER["REQUEST_METHOD"] === "OPTIONS") {
    http_response_code(200);
    exit;
}

const GC_PERMISSION = "Guest Catalog";
const GC_IMAGE_DIR = __DIR__ . "/guest_catalog_images";
const GC_IMAGE_URL = "/serverphp/guest_catalog_images/";
const GC_MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const GC_STATUSES = ["New", "Contacted", "Ordered", "Cancelled"];

function gc_respond(int $status, array $data): void
{
    http_response_code($status);
    echo json_encode($data);
    exit;
}

function gc_text($value, int $max): string
{
    $value = trim((string)$value);
    return function_exists("mb_substr") ? mb_substr($value, 0, $max) : substr($value, 0, $max);
}

/* Logged-in staff with admin role or the "Guest Catalog" page permission. */
function gc_require_staff(): array
{
    $user = firebase_require_user();
    if ($user["is_admin"]) {
        return $user;
    }

    $token = firebase_bearer_token();
    if ($token === "" && !empty($_SERVER["HTTP_X_FIREBASE_TOKEN"])) {
        $token = trim($_SERVER["HTTP_X_FIREBASE_TOKEN"]);
    }
    $permissions = firebase_read_document("PagePermissions/" . rawurlencode($user["uid"]), $token) ?? [];

    if (($permissions[GC_PERMISSION] ?? false) !== true) {
        gc_respond(403, ["success" => false, "message" => "You do not have access to manage the guest catalog."]);
    }
    return $user;
}

function gc_tables(PDO $pdo): void
{
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS guest_catalog_items (
            id INT AUTO_INCREMENT PRIMARY KEY,
            title VARCHAR(200) NOT NULL,
            category VARCHAR(100) DEFAULT NULL,
            description TEXT,
            price VARCHAR(50) DEFAULT NULL,
            manufacturer VARCHAR(200) DEFAULT NULL,
            image VARCHAR(255) NOT NULL,
            is_active TINYINT(1) NOT NULL DEFAULT 1,
            added_by VARCHAR(255) DEFAULT NULL,
            added_by_uid VARCHAR(128) DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_active (is_active),
            INDEX idx_category (category)
        ) CHARACTER SET utf8mb4
    ");

    // Tables created before the manufacturer field existed.
    $hasManufacturer = $pdo->query("SHOW COLUMNS FROM guest_catalog_items LIKE 'manufacturer'")->fetch();
    if (!$hasManufacturer) {
        $pdo->exec("ALTER TABLE guest_catalog_items ADD COLUMN manufacturer VARCHAR(200) DEFAULT NULL AFTER price");
    }

    $pdo->exec("
        CREATE TABLE IF NOT EXISTS guest_catalog_confirmations (
            id INT AUTO_INCREMENT PRIMARY KEY,
            customer_name VARCHAR(200) NOT NULL,
            phone VARCHAR(30) NOT NULL,
            place VARCHAR(200) DEFAULT NULL,
            message TEXT,
            items TEXT NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'New',
            remark TEXT,
            handled_by VARCHAR(255) DEFAULT NULL,
            client_ip VARCHAR(64) DEFAULT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_phone (phone),
            INDEX idx_status (status),
            INDEX idx_created (created_at)
        ) CHARACTER SET utf8mb4
    ");
}

function gc_item_out(array $row): array
{
    return [
        "id" => (int)$row["id"],
        "title" => $row["title"],
        "category" => $row["category"] ?? "",
        "description" => $row["description"] ?? "",
        "price" => $row["price"] ?? "",
        "manufacturer" => $row["manufacturer"] ?? "",
        "image_url" => GC_IMAGE_URL . rawurlencode($row["image"]),
        "is_active" => (int)$row["is_active"] === 1,
        "added_by" => $row["added_by"] ?? "",
        "created_at" => $row["created_at"] ?? null,
    ];
}

/* Validates the uploaded "image" and saves it. Returns the stored file name. */
function gc_save_image(): string
{
    $file = $_FILES["image"] ?? null;
    if (!$file || ($file["error"] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_NO_FILE) {
        gc_respond(400, ["success" => false, "message" => "Please choose an image."]);
    }
    if ($file["error"] !== UPLOAD_ERR_OK) {
        gc_respond(400, ["success" => false, "message" => "Image upload failed (error " . $file["error"] . ", upload_max_filesize=" . ini_get("upload_max_filesize") . ")."]);
    }
    if ($file["size"] <= 0 || $file["size"] > GC_MAX_IMAGE_BYTES) {
        gc_respond(400, ["success" => false, "message" => "Image must be smaller than 8 MB."]);
    }

    $info = @getimagesize($file["tmp_name"]);
    $extensions = [IMAGETYPE_JPEG => "jpg", IMAGETYPE_PNG => "png", IMAGETYPE_WEBP => "webp"];
    if (!$info || !isset($extensions[$info[2]])) {
        gc_respond(400, ["success" => false, "message" => "Only JPG, PNG or WEBP images are allowed."]);
    }

    if (!is_dir(GC_IMAGE_DIR) && !mkdir(GC_IMAGE_DIR, 0755, true)) {
        gc_respond(500, ["success" => false, "message" => "Cannot create folder guest_catalog_images (check write permission)."]);
    }

    $name = "light_" . date("Ymd") . "_" . bin2hex(random_bytes(8)) . "." . $extensions[$info[2]];
    if (!move_uploaded_file($file["tmp_name"], GC_IMAGE_DIR . "/" . $name)) {
        gc_respond(500, ["success" => false, "message" => "Could not save the image (check write permission)."]);
    }
    return $name;
}

function gc_delete_image(?string $name): void
{
    $name = basename((string)$name);
    if ($name !== "" && is_file(GC_IMAGE_DIR . "/" . $name)) {
        @unlink(GC_IMAGE_DIR . "/" . $name);
    }
}

try {
    gc_tables($pdo);

    $method = $_SERVER["REQUEST_METHOD"];
    $action = $method === "GET" ? ($_GET["action"] ?? "list") : ($_POST["action"] ?? "");

    /* ---------------- PUBLIC ---------------- */

    if ($method === "GET" && $action === "list") {
        $showAll = ($_GET["all"] ?? "") === "1";
        if ($showAll) {
            gc_require_staff();
        }

        $sql = "SELECT * FROM guest_catalog_items" . ($showAll ? "" : " WHERE is_active = 1") .
            " ORDER BY created_at DESC, id DESC";
        $items = array_map("gc_item_out", $pdo->query($sql)->fetchAll());

        if (!$showAll) {
            // Staff-only details: never send the manufacturer or who added it to guests.
            $items = array_map(function ($item) {
                unset($item["manufacturer"], $item["added_by"], $item["is_active"]);
                return $item;
            }, $items);
        }

        gc_respond(200, ["success" => true, "items" => $items]);
    }

    if ($method === "POST" && $action === "confirm") {
        $name = gc_text($_POST["customer_name"] ?? "", 200);
        $phone = gc_text($_POST["phone"] ?? "", 30);
        $place = gc_text($_POST["place"] ?? "", 200);
        $message = gc_text($_POST["message"] ?? "", 2000);
        $digits = preg_replace('/\D/', '', $phone);

        if ($name === "") {
            gc_respond(400, ["success" => false, "message" => "Please enter your name."]);
        }
        if (strlen($digits) < 10 || strlen($digits) > 13) {
            gc_respond(400, ["success" => false, "message" => "Please enter a valid mobile number."]);
        }

        $ids = json_decode((string)($_POST["item_ids"] ?? "[]"), true);
        $ids = array_values(array_unique(array_filter(array_map("intval", is_array($ids) ? $ids : []))));
        if (!$ids || count($ids) > 100) {
            gc_respond(400, ["success" => false, "message" => "Please select at least one item."]);
        }

        // Basic flood protection: at most 5 confirmations per number per hour.
        $recent = $pdo->prepare("SELECT COUNT(*) FROM guest_catalog_confirmations WHERE phone = ? AND created_at > NOW() - INTERVAL 1 HOUR");
        $recent->execute([$digits]);
        if ((int)$recent->fetchColumn() >= 5) {
            gc_respond(429, ["success" => false, "message" => "We have already received your request. Our team will contact you soon."]);
        }

        $placeholders = implode(",", array_fill(0, count($ids), "?"));
        $stmt = $pdo->prepare("SELECT id, title, category, price, manufacturer, image FROM guest_catalog_items WHERE is_active = 1 AND id IN ($placeholders)");
        $stmt->execute($ids);
        $rows = $stmt->fetchAll();
        if (!$rows) {
            gc_respond(400, ["success" => false, "message" => "The selected items are no longer available."]);
        }

        // Snapshot, so the request still makes sense if an item is later edited or removed.
        $snapshot = array_map(function ($row) {
            return [
                "id" => (int)$row["id"],
                "title" => $row["title"],
                "category" => $row["category"] ?? "",
                "price" => $row["price"] ?? "",
                "manufacturer" => $row["manufacturer"] ?? "",
                "image_url" => GC_IMAGE_URL . rawurlencode($row["image"]),
            ];
        }, $rows);

        $insert = $pdo->prepare("
            INSERT INTO guest_catalog_confirmations (customer_name, phone, place, message, items, client_ip)
            VALUES (?, ?, ?, ?, ?, ?)
        ");
        $insert->execute([
            $name,
            $digits,
            $place !== "" ? $place : null,
            $message !== "" ? $message : null,
            json_encode($snapshot, JSON_UNESCAPED_UNICODE),
            gc_text($_SERVER["REMOTE_ADDR"] ?? "", 64),
        ]);

        gc_respond(200, ["success" => true, "id" => (int)$pdo->lastInsertId()]);
    }

    /* ---------------- STAFF ---------------- */

    if ($method === "POST" && $action === "add") {
        $user = gc_require_staff();
        $title = gc_text($_POST["title"] ?? "", 200);
        if ($title === "") {
            gc_respond(400, ["success" => false, "message" => "Please enter a name for the item."]);
        }

        $image = gc_save_image();
        $stmt = $pdo->prepare("
            INSERT INTO guest_catalog_items (title, category, description, price, manufacturer, image, is_active, added_by, added_by_uid)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ");
        $stmt->execute([
            $title,
            gc_text($_POST["category"] ?? "", 100) ?: null,
            gc_text($_POST["description"] ?? "", 2000) ?: null,
            gc_text($_POST["price"] ?? "", 50) ?: null,
            gc_text($_POST["manufacturer"] ?? "", 200) ?: null,
            $image,
            ($_POST["is_active"] ?? "1") === "0" ? 0 : 1,
            $user["name"],
            $user["uid"],
        ]);

        $row = $pdo->query("SELECT * FROM guest_catalog_items WHERE id = " . (int)$pdo->lastInsertId())->fetch();
        gc_respond(200, ["success" => true, "item" => gc_item_out($row)]);
    }

    if ($method === "POST" && $action === "update") {
        gc_require_staff();
        $id = (int)($_POST["id"] ?? 0);

        $stmt = $pdo->prepare("SELECT * FROM guest_catalog_items WHERE id = ?");
        $stmt->execute([$id]);
        $existing = $stmt->fetch();
        if (!$existing) {
            gc_respond(404, ["success" => false, "message" => "Item not found."]);
        }

        $fields = [];
        $values = [];
        if (array_key_exists("title", $_POST)) {
            $title = gc_text($_POST["title"], 200);
            if ($title === "") {
                gc_respond(400, ["success" => false, "message" => "Name cannot be empty."]);
            }
            $fields[] = "title = ?";
            $values[] = $title;
        }
        foreach (["category" => 100, "description" => 2000, "price" => 50, "manufacturer" => 200] as $key => $max) {
            if (array_key_exists($key, $_POST)) {
                $fields[] = "$key = ?";
                $values[] = gc_text($_POST[$key], $max) ?: null;
            }
        }
        if (array_key_exists("is_active", $_POST)) {
            $fields[] = "is_active = ?";
            $values[] = $_POST["is_active"] === "0" ? 0 : 1;
        }

        $newImage = null;
        if (isset($_FILES["image"]) && $_FILES["image"]["error"] !== UPLOAD_ERR_NO_FILE) {
            $newImage = gc_save_image();
            $fields[] = "image = ?";
            $values[] = $newImage;
        }

        if ($fields) {
            $values[] = $id;
            $pdo->prepare("UPDATE guest_catalog_items SET " . implode(", ", $fields) . " WHERE id = ?")->execute($values);
        }
        if ($newImage) {
            gc_delete_image($existing["image"]);
        }

        $stmt->execute([$id]);
        gc_respond(200, ["success" => true, "item" => gc_item_out($stmt->fetch())]);
    }

    if ($method === "POST" && $action === "delete") {
        gc_require_staff();
        $id = (int)($_POST["id"] ?? 0);

        $stmt = $pdo->prepare("SELECT image FROM guest_catalog_items WHERE id = ?");
        $stmt->execute([$id]);
        $image = $stmt->fetchColumn();
        if ($image === false) {
            gc_respond(404, ["success" => false, "message" => "Item not found."]);
        }

        $pdo->prepare("DELETE FROM guest_catalog_items WHERE id = ?")->execute([$id]);
        // Keep the file if an old confirmation still shows it.
        $used = $pdo->prepare("SELECT COUNT(*) FROM guest_catalog_confirmations WHERE items LIKE ?");
        $used->execute(["%" . rawurlencode($image) . "%"]);
        if ((int)$used->fetchColumn() === 0) {
            gc_delete_image($image);
        }

        gc_respond(200, ["success" => true]);
    }

    if ($method === "GET" && $action === "confirmations") {
        gc_require_staff();
        $rows = $pdo->query("SELECT * FROM guest_catalog_confirmations ORDER BY created_at DESC, id DESC LIMIT 500")->fetchAll();

        $out = array_map(function ($row) {
            return [
                "id" => (int)$row["id"],
                "customer_name" => $row["customer_name"],
                "phone" => $row["phone"],
                "place" => $row["place"] ?? "",
                "message" => $row["message"] ?? "",
                "items" => json_decode($row["items"], true) ?: [],
                "status" => $row["status"],
                "remark" => $row["remark"] ?? "",
                "handled_by" => $row["handled_by"] ?? "",
                "created_at" => $row["created_at"],
                "updated_at" => $row["updated_at"],
            ];
        }, $rows);

        gc_respond(200, ["success" => true, "confirmations" => $out]);
    }

    if ($method === "POST" && $action === "confirmation_status") {
        $user = gc_require_staff();
        $id = (int)($_POST["id"] ?? 0);
        $status = (string)($_POST["status"] ?? "");
        if (!in_array($status, GC_STATUSES, true)) {
            gc_respond(400, ["success" => false, "message" => "Invalid status."]);
        }

        $stmt = $pdo->prepare("UPDATE guest_catalog_confirmations SET status = ?, remark = ?, handled_by = ? WHERE id = ?");
        $stmt->execute([$status, gc_text($_POST["remark"] ?? "", 2000) ?: null, $user["name"], $id]);
        if ($stmt->rowCount() === 0) {
            $check = $pdo->prepare("SELECT COUNT(*) FROM guest_catalog_confirmations WHERE id = ?");
            $check->execute([$id]);
            if ((int)$check->fetchColumn() === 0) {
                gc_respond(404, ["success" => false, "message" => "Request not found."]);
            }
        }

        gc_respond(200, ["success" => true, "handled_by" => $user["name"]]);
    }

    gc_respond(400, ["success" => false, "message" => "Unknown action."]);
} catch (Throwable $e) {
    gc_respond(500, ["success" => false, "message" => "Server error: " . $e->getMessage()]);
}

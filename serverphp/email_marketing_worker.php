<?php
/*
 * Email Marketing background sender. Run it every minute (cron or Windows
 * Task Scheduler), so campaigns keep sending when nobody has the page open:
 *   php email_marketing_worker.php
 */

if (PHP_SAPI !== "cli") {
    http_response_code(404);
    exit;
}

require_once __DIR__ . "/email_marketing_common.php";

$pdo = em_db();
em_create_tables($pdo);
em_exec($pdo, "REPLACE INTO em_meta (k, v) VALUES ('worker_last_run', NOW())");
echo date("Y-m-d H:i:s") . " processed " . em_process($pdo, 50) . "\n";

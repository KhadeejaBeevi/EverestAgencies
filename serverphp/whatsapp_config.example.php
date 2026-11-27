<?php
/*
 * WhatsApp Business Platform (Meta Cloud API) settings.
 *
 * 1. Copy this file to whatsapp_config.php (same folder). The real file
 *    is listed in .gitignore, so the access token never goes to GitHub.
 * 2. Fill in the values from developers.facebook.com → your app →
 *    WhatsApp → API Setup. See WHATSAPP_API_SETUP.md for the full steps.
 */

return [
    // Permanent System User access token (Business Settings → System users).
    // The temporary 24-hour token on the API Setup page also works for testing.
    "access_token" => "",

    // "Phone number ID" of the business mobile number (NOT the number itself).
    "phone_number_id" => "",

    // WhatsApp Business Account ID (optional, only for your reference).
    "business_account_id" => "",

    // Graph API version.
    "graph_version" => "v23.0",

    // Time zone of the MySQL server (delivery/read/reply times are stored in it).
    "timezone" => "Asia/Kolkata",

    // Country code added to 10-digit numbers.
    "default_country_code" => "91",

    // Webhook (delivery / read receipts). Pick any secret string and type the
    // same string in Meta's webhook "Verify token" box.
    "webhook_verify_token" => "",

    // App secret (App settings → Basic). Used to check that webhook calls
    // really come from Meta. Leave empty to skip the check (not recommended).
    "app_secret" => "",

    // Mobile number(s) that receive internal alerts, e.g. ["9876543210"].
    "alert_numbers" => [],

    // Approved message templates (WhatsApp Manager → Message templates).
    // Business-started chats MUST use an approved template. Leave a name
    // empty to send plain text instead, which WhatsApp only delivers when
    // the person messaged your number in the last 24 hours.
    "templates" => [
        // Header: Document. Body: {{1}} customer name, {{2}} quotation no,
        // {{3}} amount.
        "quotation" => ["name" => "quotation_document", "language" => "en"],

        // Body: {{1}} name, {{2}} reset link, {{3}} login ID.
        "password_link" => ["name" => "password_reset_link", "language" => "en"],

        // Body: {{1}} alert text.
        "alert" => ["name" => "staff_alert", "language" => "en"],
    ],
];

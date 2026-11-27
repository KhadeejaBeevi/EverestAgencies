<?php
/*
 * WhatsApp Business Platform (Meta Cloud API) settings.
 *
 * 1. Copy this file to wa_center_config.php (same folder). The real file
 *    is listed in .gitignore, so the access token never goes to GitHub.
 * 2. Fill in the values from developers.facebook.com → your app →
 *    WhatsApp → API Setup. See WHATSAPP_CENTER_README.md for the full steps.
 */

return [
    // Permanent System User access token (Business Settings → System users).
    // The temporary 24-hour token on the API Setup page also works for testing.
    "access_token" => "EAAhy7gahgzUBTBLv3sxpFJAjZBfZCd9xs4OygjeGWydqIr0jPe6iaScGKqDjDtZCUqfPhZCLmZC4XphZAflKvPbq1OthQvxmsK5SNZBNzCT4Gj1IdsqxFwQTEGsBPF7HtOiCUcLwy2VgUD0x21XemH63pcflsT2qmMCO7VwVWj90fhQLdYzHOZCZBCJSsX5ndQ157hgZDZD",

    // "Phone number ID" of the business mobile number (NOT the number itself).
    "phone_number_id" => "469240636275543",

    // WhatsApp Business Account ID (optional, only for your reference).
    "business_account_id" => "444270958765679",

    // App ID (developers.facebook.com → your app; also in the page address,
    // e.g. .../apps/2378166452716341/...). Only needed to create templates
    // with an image / document / video header from the web app.
    "app_id" => "2378166452716341",

    // Graph API version.
    "graph_version" => "v23.0",

    // Database for the WhatsApp Center tables (wac_*). On cPanel, db_connect.php
    // (if present) is used to connect, same as the other serverphp files.
    "database" => "salescollection",

    // Time zone of the MySQL server (delivery/read/reply times are stored in it).
    "timezone" => "Asia/Kolkata",

    // Country code added to 10-digit numbers.
    "default_country_code" => "91",

    // Webhook (delivery / read receipts). Pick any secret string and type the
    // same string in Meta's webhook "Verify token" box.
    "webhook_verify_token" => "everest_wa_secret_2026",

    // App secret (App settings → Basic). Used to check that webhook calls
    // really come from Meta. Leave empty to skip the check (not recommended).
    "app_secret" => "5d9566f60ea7de869d9cd37f3bfbbe8f",

    // Your existing webhook (the one whatsapp_api.php uses for the send log).
    // Meta allows ONE webhook URL per app, so point Meta at
    // wa_center_webhook.php and put the old webhook's full URL here: every
    // notification is passed on to it unchanged (same signature), so the
    // old send log keeps getting delivered / seen / replied.
    "forward_webhook_url" => "",

    // Mobile number(s) that receive internal alerts, e.g. ["9876543210"].
    "alert_numbers" => [],

    // Approved message templates (WhatsApp Manager → Message templates).
    // Business-started chats MUST use an approved template. Leave a name
    // empty to send plain text instead, which WhatsApp only delivers when
    // the person messaged your number in the last 24 hours.
    "templates" => [
        // Body: {{1}} name, {{2}} reset link, {{3}} login ID.
        "password_link" => ["name" => "password_reset_link", "language" => "en"],

        // Body: {{1}} alert text.
        "alert" => ["name" => "staff_alert", "language" => "en"],
    ],
];

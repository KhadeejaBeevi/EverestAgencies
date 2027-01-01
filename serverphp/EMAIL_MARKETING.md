# Email Marketing setup

Page: `/emailmarketing` (Menu > CRM > Email Marketing).

1. Upload the `email_marketing*.php` files with the rest of `serverphp`, and the new frontend build.
   PHPMailer must be in `serverphp/vendor` (`send_bulk_email.php` already needs it).
2. Page Access: turn on "Email Marketing" for each user who needs it, Admins included.
3. Open the page as Admin > Sender accounts > add the email account > "Send test".
   Tables (`em_...`) are created in `salescollection` the first time the page opens.
4. Background sending: run this every minute with Windows Task Scheduler or cron.
   Without it, campaigns send only while someone has the Campaigns tab open.

       php C:\path\to\serverphp\email_marketing_worker.php

Notes

- `email_marketing_key.php` is created on the server and encrypts the SMTP passwords. Keep it private and
  include it in backups. If it is lost, enter the passwords again.
- Unsubscribe and tracking links use `https://app.everestagencies.com/serverphp`. Set the environment
  variable `EM_PUBLIC_URL` to change this. `email_marketing_track.php` must be reachable without login.
- Attachments and template images are stored in `serverphp/uploads/email_marketing`. Images in emails load from
  there, so that folder must be reachable from the internet.
- "Send email" sends as written, without tracking or an unsubscribe link, to at most 20 people.
- Warm-up only limits how many emails an account sends per day. It does not exchange emails with other mailboxes.
- Address checks look at spelling and the domain (DNS), not at whether the mailbox exists.
- "Failed" covers addresses the mail server rejects while sending. Bounce messages that arrive later go
  to the sender's inbox and are not counted.

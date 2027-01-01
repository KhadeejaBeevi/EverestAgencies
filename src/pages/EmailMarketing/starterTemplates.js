// Starting points shown under Templates. Saving one creates the team's own copy.
export const STARTER_TEMPLATES = [
  {
    name: "Introduction",
    subject: "Introducing Everest Agencies to {{company}}",
    body: `<p>Dear {{name}},</p>
<p>We are Everest Agencies. I am writing to introduce our company and see whether we can support {{company}} with your upcoming requirements.</p>
<p>If you share your current requirement, we will send you a quotation.</p>
<p>Regards,<br>Everest Agencies</p>`,
  },
  {
    name: "Quotation follow-up",
    subject: "Following up on our quotation, {{name}}",
    body: `<p>Dear {{name}},</p>
<p>I wanted to follow up on the quotation we sent to {{company}}. Do you have any questions, or would you like us to change anything?</p>
<p>Just reply to this email and we will get back to you.</p>
<p>Regards,<br>Everest Agencies</p>`,
  },
  {
    name: "Product offer",
    subject: "A new offer for {{company}}",
    body: `<div style="max-width:600px;margin:0 auto">
<div style="background:#1d4ed8;color:#ffffff;padding:32px 24px;text-align:center;border-radius:10px">
<h1 style="margin:0;font-size:26px">Write your offer here</h1>
<p style="margin:10px 0 0">Add the product and the last date</p>
</div>
<p>Dear {{name}},</p>
<p>Describe the product, the price and why it suits {{company}}.</p>
<p>Reply to this email to order or to ask a question.</p>
<p>Regards,<br>Everest Agencies</p>
</div>`,
  },
  {
    name: "Festival greeting",
    subject: "Warm wishes from Everest Agencies",
    body: `<div style="max-width:600px;margin:0 auto;text-align:center">
<div style="background:#b45309;color:#ffffff;padding:36px 24px;border-radius:10px">
<h1 style="margin:0;font-size:28px">Warm wishes, {{name}}</h1>
</div>
<p>Thank you for your trust and support. We wish you and your family happiness and prosperity.</p>
<p>Everest Agencies</p>
</div>`,
  },
];

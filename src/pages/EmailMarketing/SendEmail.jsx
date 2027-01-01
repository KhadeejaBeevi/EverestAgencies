import React, { useState } from "react";
import { toast } from "react-toastify";
import { Paperclip, Send, X } from "lucide-react";
import { emailApi, uploadAttachment } from "./emailApi";
import { STARTER_TEMPLATES } from "./starterTemplates";
import HtmlEditor from "./HtmlEditor";

export default function SendEmail({ data, onSent, openSenders }) {
  const { senders, templates } = data;
  const [mail, setMail] = useState({ sender_id: senders[0]?.id || 0, to: "", subject: "", body: "<p></p>", attachments: [] });
  const [busy, setBusy] = useState(false);
  const all = [...templates, ...STARTER_TEMPLATES];
  const set = (values) => setMail((old) => ({ ...old, ...values }));

  const run = async (work) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };

  const send = (event) => {
    event.preventDefault();
    run(async () => onSent((await emailApi("direct_send", mail)).id));
  };

  const attach = (file) => file && run(async () => {
    const { file: stored } = await uploadAttachment(file);
    setMail((old) => ({ ...old, attachments: [...old.attachments, stored] }));
  });

  if (!senders.length) {
    return (
      <div className="em-panel">
        <h2>Send email</h2>
        <p className="em-empty">
          {data.is_admin ? "First add the email account to send from. " : "An Admin must first add the email account to send from. "}
          {data.is_admin && <button type="button" className="em-link" onClick={openSenders}>Add sender account</button>}
        </p>
      </div>
    );
  }

  return (
    <form className="em-panel" onSubmit={send}>
      <h2>Send email</h2>
      <p className="em-muted">For up to 20 people. Each person gets their own email and cannot see the others.</p>
      <div className="em-grid">
        <label>From
          <select value={mail.sender_id} onChange={(e) => set({ sender_id: Number(e.target.value) })}>
            {senders.map((s) => <option key={s.id} value={s.id}>{s.from_name} ({s.from_email})</option>)}
          </select>
        </label>
        <label>To
          <input required value={mail.to} placeholder="one@example.com, two@example.com" onChange={(e) => set({ to: e.target.value })} />
        </label>
        <label>Subject
          <input required value={mail.subject} onChange={(e) => set({ subject: e.target.value })} />
        </label>
        <label>Start from a template (optional)
          <select value="" onChange={(e) => set({ subject: all[e.target.value].subject, body: all[e.target.value].body })}>
            <option value="" disabled>Choose (replaces the message below)</option>
            {all.map((t, i) => <option key={i} value={i}>{t.name}</option>)}
          </select>
        </label>
      </div>
      <HtmlEditor value={mail.body} variables={[]} onChange={(body) => set({ body })} />
      <div className="em-files">
        {mail.attachments.map((file) => (
          <span key={file.file} className="em-file"><Paperclip size={14} /> {file.name}
            <button type="button" aria-label={`Remove ${file.name}`} onClick={() => set({ attachments: mail.attachments.filter((f) => f !== file) })}><X size={14} /></button>
          </span>
        ))}
        <label className="em-btn"><Paperclip size={16} /> Attach file
          <input type="file" hidden disabled={busy} accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx,.pptx"
            onChange={(e) => { attach(e.target.files[0]); e.target.value = ""; }} />
        </label>
      </div>
      <div className="em-actions">
        <button className="em-btn em-primary" disabled={busy}><Send size={16} /> Send email</button>
      </div>
    </form>
  );
}

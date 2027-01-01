import React, { useState } from "react";
import { toast } from "react-toastify";
import { Plus } from "lucide-react";
import { emailApi } from "./emailApi";
import DomainCheck from "./DomainCheck";

const NEW_SENDER = {
  from_name: "Everest Agencies", from_email: "", reply_to: "", host: "smtp.gmail.com", port: 587,
  security: "tls", username: "", password: "", daily_limit: 400, footer_text: "", warmup_start: 0, warmup_step: 10,
};

export default function Senders({ data, reload }) {
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const { senders, is_admin: isAdmin, worker_ok: workerOk, worker_path: workerPath } = data;

  const run = async (work, message) => {
    setBusy(true);
    try {
      await work();
      toast.success(message);
      setEditing(null);
      reload();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };

  const test = (sender) => {
    const to = window.prompt("Send a test email to:", sender.from_email);
    if (to) run(() => emailApi("sender_test", { id: sender.id, to }), `Test email sent to ${to}.`);
  };

  const field = (key, label, props = {}, hint = "") => (
    <label>{label}
      <input value={editing[key]} onChange={(e) => setEditing({ ...editing, [key]: e.target.value })} {...props} />
      {hint && <small>{hint}</small>}
    </label>
  );

  return (
    <>
      <div className="em-panel">
        <div className="em-panel-head">
          <h2>Sender accounts</h2>
          {isAdmin && !editing && (
            <button type="button" className="em-btn em-primary" onClick={() => setEditing(NEW_SENDER)}>
              <Plus size={16} /> Add account
            </button>
          )}
        </div>

        {editing ? (
          <form onSubmit={(e) => { e.preventDefault(); run(() => emailApi("sender_save", editing), "Sender account saved."); }}>
            <div className="em-grid">
              {field("from_name", "Sender name", { required: true })}
              {field("from_email", "Sender email", { type: "email", required: true })}
              {field("host", "SMTP server", { required: true })}
              {field("port", "Port", { type: "number", required: true })}
              <label>Security
                <select value={editing.security} onChange={(e) => setEditing({ ...editing, security: e.target.value })}>
                  <option value="tls">TLS (port 587)</option>
                  <option value="ssl">SSL (port 465)</option>
                  <option value="none">None</option>
                </select>
              </label>
              {field("username", "Username", { autoComplete: "off" })}
              {field("password", "Password", { type: "password", autoComplete: "new-password",
                placeholder: editing.id ? "Leave empty to keep the saved one" : "" },
                "Gmail needs an app password, not the normal password.")}
              {field("reply_to", "Replies go to (optional)", { type: "email" })}
              {field("daily_limit", "Emails per day", { type: "number", min: 1 },
                "Stay below your provider's own limit.")}
              {field("footer_text", "Footer text (optional)", {}, "Company name and address, shown above the unsubscribe link.")}
            </div>
            <label className="em-check">
              <input type="checkbox" checked={Number(editing.warmup_start) > 0}
                onChange={(e) => setEditing({ ...editing, warmup_start: e.target.checked ? 20 : 0, warmup_step: editing.warmup_step || 10 })} />
              Warm up this account: start with few emails and send more every day
            </label>
            {Number(editing.warmup_start) > 0 && (
              <div className="em-grid em-warmup">
                {field("warmup_start", "Emails on the first day", { type: "number", min: 1 })}
                {field("warmup_step", "More emails each day", { type: "number", min: 1 })}
              </div>
            )}
            <div className="em-actions">
              <button type="button" className="em-btn" onClick={() => setEditing(null)}>Cancel</button>
              <button className="em-btn em-primary" disabled={busy}>Save account</button>
            </div>
          </form>
        ) : senders.length === 0 ? (
          <p className="em-empty">
            {isAdmin ? "Add the email account that campaigns are sent from." : "Ask an Admin to add a sender account."}
          </p>
        ) : (
          <div className="em-table-wrap">
            <table className="em-table">
              <thead><tr><th>Sender</th><th>Server</th><th>Sent today</th>{isAdmin && <th></th>}</tr></thead>
              <tbody>
                {senders.map((s) => (
                  <tr key={s.id}>
                    <td><strong>{s.from_name}</strong><br />{s.from_email}</td>
                    <td>{s.host}:{s.port}</td>
                    <td>
                      {s.sent_today} of {s.limit_today}
                      {s.limit_today < s.daily_limit && <small>Warming up to {s.daily_limit} a day</small>}
                    </td>
                    {isAdmin && (
                      <td className="em-row-actions">
                        <button type="button" className="em-link" disabled={busy} onClick={() => test(s)}>Send test</button>
                        <button type="button" className="em-link" onClick={() => setEditing({ ...s, password: "" })}>Edit</button>
                        <button type="button" className="em-link em-danger-text" onClick={() =>
                          window.confirm(`Delete ${s.from_email}?`) &&
                          run(() => emailApi("sender_delete", { id: s.id }), "Sender account deleted.")}>Delete</button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <DomainCheck senders={senders} />

      {isAdmin && (
        <div className="em-panel">
          <h2>Background sending</h2>
          {workerOk
            ? <p className="em-note em-good">Running. Campaigns continue when this page is closed.</p>
            : <>
                <p className="em-note em-warn">
                  Not running. Campaigns send only while someone has the Campaigns tab open, and schedules start late.
                </p>
                <p>On the server, run this command every minute (Windows Task Scheduler or cron):</p>
                <code className="em-code">php "{workerPath}"</code>
              </>}
        </div>
      )}
    </>
  );
}

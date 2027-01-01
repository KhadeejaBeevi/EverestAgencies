import React, { useEffect, useMemo, useState } from "react";
import { toast } from "react-toastify";
import { ArrowLeft, Paperclip, X } from "lucide-react";
import { emailApi, findVariables, showDate, uploadAttachment } from "./emailApi";
import { STARTER_TEMPLATES } from "./starterTemplates";
import HtmlEditor from "./HtmlEditor";
import SpamReport from "./SpamReport";

const STEPS = ["Details", "Message", "Recipients", "Options", "Review"];
const EMPTY_AUDIENCE = { total: 0, sendable: 0, unsubscribed: 0, invalid: 0, shared: 0, fields: { email: 0 }, blank: {}, sample: [] };

const NEW_CAMPAIGN = {
  id: 0, name: "", sender_id: 0, subject: "", body: "<p>Dear {{name}},</p><p></p>", list_ids: [], mapping: {},
  attachments: [], track_opens: 1, track_clicks: 1, delay_seconds: 5, schedule_at: "", repeat_rule: "none",
  reply_to: "", max_emails: 0, skip_shared: 0,
};

const duration = (seconds) => {
  if (seconds < 90) return "about a minute";
  if (seconds < 5400) return `about ${Math.round(seconds / 60)} minutes`;
  return `about ${Math.round(seconds / 3600)} hours`;
};

export default function CampaignWizard({ id, data, onClose, onStarted }) {
  const { senders, templates, lists } = data;
  const [c, setC] = useState(id ? null : { ...NEW_CAMPAIGN, sender_id: senders[0]?.id || 0 });
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [audience, setAudience] = useState(EMPTY_AUDIENCE);
  const [preview, setPreview] = useState(null);
  const [previewEmail, setPreviewEmail] = useState("");
  const [testTo, setTestTo] = useState("");
  const [consent, setConsent] = useState(false);

  const set = (values) => setC((old) => ({ ...old, ...values }));

  useEffect(() => {
    if (!id) return;
    emailApi("campaign_get", { id })
      .then(({ campaign }) => setC({ ...campaign, schedule_at: (campaign.schedule_at || "").replace(" ", "T").slice(0, 16) }))
      .catch((error) => { toast.error(error.message); onClose(); });
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const text = c ? `${c.subject} ${c.body}` : "";
  const variables = useMemo(() => findVariables(text), [text]);
  const audienceKey = c && step >= 2 ? JSON.stringify([c.list_ids, c.mapping, variables]) : "";

  useEffect(() => {
    if (!audienceKey) return undefined;
    let current = true;
    const timer = setTimeout(() => {
      emailApi("audience", c)
        .then((result) => current && setAudience(result))
        .catch((error) => toast.error(error.message));
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [audienceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 4) return;
    emailApi("preview", { ...c, email: previewEmail }).then(setPreview).catch((error) => toast.error(error.message));
  }, [step, previewEmail]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!c) return <p className="em-empty">Loading...</p>;

  const sender = senders.find((s) => s.id === Number(c.sender_id));
  const fields = Object.keys(audience.fields);
  const possible = audience.sendable - (c.skip_shared ? audience.shared : 0);
  const planned = Number(c.max_emails) > 0 ? Math.min(possible, Number(c.max_emails)) : possible;
  const unmapped = variables.filter((v) => {
    const map = c.mapping[v] || {};
    return !fields.includes(map.field || v) && !(map.fallback || "").trim();
  });

  const save = async () => {
    const result = await emailApi("campaign_save", c);
    set({ id: result.id });
    return result.id;
  };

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

  // Every step is saved as a draft on the way.
  const go = (next) => run(async () => { await save(); setStep(next); });

  const start = () => run(async () => {
    const savedId = await save();
    const { status } = await emailApi("campaign_start", { id: savedId, consent });
    toast.success(status === "scheduled" ? "Campaign scheduled." : "Sending started.");
    onStarted(savedId);
  });

  const sendTest = () => run(async () => {
    await emailApi("preview", { ...c, email: previewEmail, to: testTo });
    toast.success(`Test email sent to ${testTo}.`);
  });

  const attach = (file) => file && run(async () => {
    const result = await uploadAttachment(file);
    set({ attachments: [...c.attachments, result.file] });
  });

  const applyTemplate = (key) => {
    const template = key.startsWith("s") ? STARTER_TEMPLATES[key.slice(1)] : templates.find((t) => String(t.id) === key);
    if (template) set({ subject: template.subject, body: template.body });
  };

  const setMap = (variable, values) =>
    set({ mapping: { ...c.mapping, [variable]: { field: "", fallback: "", ...c.mapping[variable], ...values } } });

  return (
    <div className="em-panel">
      <div className="em-panel-head">
        <div className="em-title">
          <button type="button" className="em-icon" aria-label="Back to campaigns" onClick={onClose}><ArrowLeft size={18} /></button>
          <h2>{c.name || "New campaign"}</h2>
        </div>
        <button type="button" className="em-btn" disabled={busy} onClick={() => run(async () => { await save(); toast.success("Draft saved."); onClose(); })}>
          Save draft
        </button>
      </div>

      <nav className="em-steps" aria-label="Campaign steps">
        {STEPS.map((label, i) => (
          <button type="button" key={label} aria-current={i === step ? "step" : undefined} disabled={busy || (!c.id && i > step)} onClick={() => go(i)}>
            {label}
          </button>
        ))}
      </nav>

      {step === 0 && (
        <div className="em-grid">
          <label>Campaign name
            <input value={c.name} placeholder="Only your team sees this" onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label>Send from
            <select value={c.sender_id} onChange={(e) => set({ sender_id: Number(e.target.value) })}>
              <option value={0}>Choose an account</option>
              {senders.map((s) => <option key={s.id} value={s.id}>{s.from_name} ({s.from_email})</option>)}
            </select>
            {senders.length === 0 && <small>An Admin must first add an account under Sender accounts.</small>}
          </label>
          <label>Replies go to (optional)
            <input type="email" value={c.reply_to} placeholder={sender?.reply_to || sender?.from_email || ""} onChange={(e) => set({ reply_to: e.target.value })} />
          </label>
        </div>
      )}

      {step === 1 && (
        <>
          <div className="em-grid">
            <label>Start from a template
              <select value="" onChange={(e) => applyTemplate(e.target.value)}>
                <option value="" disabled>Choose (replaces the message below)</option>
                {templates.length > 0 && (
                  <optgroup label="Your templates">
                    {templates.map((t) => <option key={t.id} value={String(t.id)}>{t.name}</option>)}
                  </optgroup>
                )}
                <optgroup label="Starters">
                  {STARTER_TEMPLATES.map((t, i) => <option key={t.name} value={`s${i}`}>{t.name}</option>)}
                </optgroup>
              </select>
            </label>
            <label>Subject
              <input value={c.subject} onChange={(e) => set({ subject: e.target.value })} />
            </label>
          </div>
          <HtmlEditor value={c.body} variables={["name", "company", "email", "phone", "place"]} onChange={(body) => set({ body })} />
          <div className="em-files">
            {c.attachments.map((file) => (
              <span key={file.file} className="em-file">
                <Paperclip size={14} /> {file.name}
                <button type="button" aria-label={`Remove ${file.name}`}
                  onClick={() => set({ attachments: c.attachments.filter((f) => f !== file) })}><X size={14} /></button>
              </span>
            ))}
            <label className="em-btn">
              <Paperclip size={16} /> Attach file
              <input type="file" hidden disabled={busy} accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx,.pptx"
                onChange={(e) => { attach(e.target.files[0]); e.target.value = ""; }} />
            </label>
          </div>
        </>
      )}

      {step === 2 && (
        <>
          <h3>Who should get it?</h3>
          {lists.length === 0 && <p className="em-empty">No contact lists yet. Save this draft and add one under Contacts.</p>}
          <div className="em-choices">
            {lists.map((l) => (
              <label key={l.id} className="em-check">
                <input type="checkbox" checked={c.list_ids.includes(l.id)} onChange={(e) =>
                  set({ list_ids: e.target.checked ? [...c.list_ids, l.id] : c.list_ids.filter((x) => x !== l.id) })} />
                {l.name} <span className="em-muted">{l.contacts} contacts</span>
              </label>
            ))}
          </div>
          {c.list_ids.length > 0 && (
            <p className="em-note em-info">
              {audience.sendable} will be emailed.
              {audience.unsubscribed > 0 && ` ${audience.unsubscribed} skipped: unsubscribed.`}
              {audience.invalid > 0 && ` ${audience.invalid} skipped: invalid address.`}
            </p>
          )}
          {c.list_ids.length > 0 && variables.length > 0 && (
            <>
              <h3>Fill in the contact details</h3>
              <div className="em-table-wrap">
                <table className="em-table">
                  <thead><tr><th>In the message</th><th>Column in the list</th><th>If empty, write</th></tr></thead>
                  <tbody>
                    {variables.map((v) => {
                      const map = c.mapping[v] || {};
                      const field = map.field || (fields.includes(v) ? v : "");
                      return (
                        <tr key={v} className={unmapped.includes(v) ? "em-row-error" : ""}>
                          <td><code>{`{{${v}}}`}</code></td>
                          <td>
                            <select aria-label={`Column for ${v}`} value={field} onChange={(e) => setMap(v, { field: e.target.value })}>
                              <option value="">Not chosen</option>
                              {fields.map((f) => <option key={f}>{f}</option>)}
                            </select>
                          </td>
                          <td>
                            <input aria-label={`Default text for ${v}`} value={map.fallback || ""} onChange={(e) => setMap(v, { fallback: e.target.value })} />
                            {audience.blank[v] > 0 && <small>Empty for {audience.blank[v]} contacts</small>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      {step === 3 && (
        <>
          <h3>When</h3>
          <div className="em-grid">
            <label>Start
              <select value={c.schedule_at ? "later" : "now"} onChange={(e) => {
                const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
                const day = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
                set({ schedule_at: e.target.value === "later" ? `${day}T10:00` : "" });
              }}>
                <option value="now">As soon as I press Start</option>
                <option value="later">On a date and time</option>
              </select>
            </label>
            {c.schedule_at && (
              <label>Date and time (India)
                <input type="datetime-local" value={c.schedule_at} onChange={(e) => e.target.value && set({ schedule_at: e.target.value })} />
              </label>
            )}
            <label>Repeat
              <select value={c.repeat_rule} onChange={(e) => set({ repeat_rule: e.target.value })}>
                <option value="none">Do not repeat</option>
                <option value="daily">Every day</option>
                <option value="weekdays">Monday to Friday</option>
                <option value="weekly">Every week</option>
                <option value="monthly">Every month</option>
              </select>
              {c.repeat_rule !== "none" && <small>Contacts added to the lists later are included in the next run.</small>}
            </label>
            <label>Seconds between emails
              <input type="number" min="1" max="3600" value={c.delay_seconds} onChange={(e) => set({ delay_seconds: e.target.value })} />
              <small>Sending too fast makes providers treat it as spam.</small>
            </label>
            <label>Most emails to send
              <input type="number" min="0" value={c.max_emails || ""} placeholder="Everyone" onChange={(e) => set({ max_emails: e.target.value })} />
              <small>Leave empty to send to everyone in the lists.</small>
            </label>
          </div>
          <h3>Tracking</h3>
          <div className="em-choices">
            <label className="em-check">
              <input type="checkbox" checked={!!c.track_opens} onChange={(e) => set({ track_opens: e.target.checked ? 1 : 0 })} />
              Record who opens the email
            </label>
            <label className="em-check">
              <input type="checkbox" checked={!!c.track_clicks} onChange={(e) => set({ track_clicks: e.target.checked ? 1 : 0 })} />
              Record who clicks links
            </label>
          </div>
          <h3>Recipients</h3>
          <label className="em-check">
            <input type="checkbox" checked={!!c.skip_shared} onChange={(e) => set({ skip_shared: e.target.checked ? 1 : 0 })} />
            Skip shared mailboxes such as info@ and sales@ {audience.shared > 0 && <span className="em-muted">{audience.shared} found</span>}
          </label>
          <p className="em-muted">An unsubscribe link is always added at the bottom of every email.</p>
        </>
      )}

      {step === 4 && (
        <>
          <dl className="em-summary">
            <div><dt>From</dt><dd>{sender ? `${sender.from_name} (${sender.from_email})` : "Not chosen"}</dd></div>
            <div><dt>Recipients</dt><dd>{planned}</dd></div>
            <div><dt>Start</dt><dd>{c.schedule_at ? showDate(c.schedule_at) : "Immediately"}{c.repeat_rule !== "none" && `, repeats ${c.repeat_rule}`}</dd></div>
            <div><dt>Time needed</dt><dd>
              {sender && planned > sender.limit_today
                ? `More than a day: ${sender.from_email} may send ${sender.limit_today} today`
                : duration(planned * c.delay_seconds)}
            </dd></div>
          </dl>

          <SpamReport subject={c.subject} body={c.body} />

          {unmapped.length > 0 && (
            <p className="em-note em-warn">Choose a column or default text under Recipients for: {unmapped.join(", ")}</p>
          )}

          <div className="em-grid">
            <label>Preview as
              <select value={previewEmail} onChange={(e) => setPreviewEmail(e.target.value)}>
                <option value="">First contact</option>
                {audience.sample.map((e) => <option key={e}>{e}</option>)}
              </select>
            </label>
            <div className="em-field">
              <label htmlFor="em-test">Send yourself a test</label>
              <div className="em-inline">
                <input id="em-test" type="email" placeholder="Your email" value={testTo} onChange={(e) => setTestTo(e.target.value)} />
                <button type="button" className="em-btn" disabled={busy || !testTo} onClick={sendTest}>Send test</button>
              </div>
            </div>
          </div>
          {preview && (
            <div className="em-preview">
              <p><span>To</span> {preview.email || "No contact"}</p>
              <p><span>Subject</span> <strong>{preview.subject}</strong></p>
              <iframe title="Email preview" sandbox="" srcDoc={preview.html} />
            </div>
          )}

          <label className="em-check em-consent">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            These people agreed to receive email from us, or are our customers.
          </label>
        </>
      )}

      <div className="em-actions">
        {step > 0 && <button type="button" className="em-btn" disabled={busy} onClick={() => go(step - 1)}>Back</button>}
        {step < 4
          ? <button type="button" className="em-btn em-primary" disabled={busy} onClick={() => go(step + 1)}>Next</button>
          : <button type="button" className="em-btn em-primary" disabled={busy || !consent || !planned || unmapped.length > 0} onClick={start}>
              {c.schedule_at ? "Schedule campaign" : `Start sending to ${planned}`}
            </button>}
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { ArrowLeft, Copy, Download, Pause, Play, XCircle } from "lucide-react";
import * as XLSX from "xlsx";
import { emailApi, percent, showDate, STATUS_LABEL } from "./emailApi";

const FILTERS = [
  ["all", "All"], ["pending", "Waiting"], ["sent", "Sent"], ["opened", "Opened"], ["clicked", "Clicked"],
  ["unsubscribed", "Unsubscribed"], ["failed", "Failed"], ["skipped", "Skipped"],
];
const RECIPIENT_LABEL = { pending: "Waiting", sending: "Sending", sent: "Sent", failed: "Failed", skipped: "Skipped" };

export default function CampaignDetail({ id, onBack, onCopied, version }) {
  const [detail, setDetail] = useState(null);
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [recipients, setRecipients] = useState({ rows: [], total: 0 });

  const load = useCallback(async () => {
    try {
      const [one, two] = await Promise.all([
        emailApi("campaign_get", { id }),
        emailApi("recipients", { id, status: filter, page }),
      ]);
      setDetail(one);
      setRecipients(two);
    } catch (error) {
      toast.error(error.message, { toastId: "em-detail" });
    }
  }, [id, filter, page]);

  // "version" changes whenever the page has sent something.
  useEffect(() => { load(); }, [load, version]);

  if (!detail) return <p className="em-empty">Loading...</p>;
  const { campaign, counts, links } = detail;
  const planned = counts.total - counts.skipped;
  const done = counts.sent + counts.failed;

  const act = async (action) => {
    try {
      await emailApi(action, { id });
      load();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const copy = async () => {
    try {
      onCopied((await emailApi("campaign_copy", { id })).id);
    } catch (error) {
      toast.error(error.message);
    }
  };

  const exportExcel = async () => {
    try {
      const { rows } = await emailApi("recipients", { id, status: filter, export: true });
      const sheet = XLSX.utils.json_to_sheet(rows.map((r) => ({
        Email: r.email, Status: RECIPIENT_LABEL[r.status], Reason: r.reason, "Sent at": r.sent_at,
        "Opened at": r.opened_at, "Clicked at": r.clicked_at, "Unsubscribed at": r.unsubscribed_at,
      })));
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, "Recipients");
      XLSX.writeFile(book, `${campaign.name.replace(/[^\w -]/g, "")}.xlsx`);
    } catch (error) {
      toast.error(error.message);
    }
  };

  const tiles = [
    ["Recipients", planned, ""],
    ["Sent", counts.sent, percent(counts.sent, planned)],
    ["Opened", counts.opened, campaign.track_opens ? percent(counts.opened, counts.sent) : "Not tracked"],
    ["Clicked", counts.clicked, campaign.track_clicks ? percent(counts.clicked, counts.sent) : "Not tracked"],
    ["Unsubscribed", counts.unsubscribed, percent(counts.unsubscribed, counts.sent)],
    ["Failed", counts.failed, percent(counts.failed, planned)],
  ];

  return (
    <>
      <div className="em-panel">
        <div className="em-panel-head">
          <div className="em-title">
            <button type="button" className="em-icon" aria-label="Back to campaigns" onClick={onBack}><ArrowLeft size={18} /></button>
            <h2>{campaign.name}</h2>
            <span className={`em-badge em-${campaign.status}`}>{STATUS_LABEL[campaign.status]}</span>
          </div>
          <div className="em-actions em-tight">
            {campaign.status === "sending" && <button type="button" className="em-btn" onClick={() => act("campaign_pause")}><Pause size={16} /> Pause</button>}
            {campaign.status === "paused" && <button type="button" className="em-btn em-primary" onClick={() => act("campaign_resume")}><Play size={16} /> Resume</button>}
            {["sending", "paused", "scheduled"].includes(campaign.status) && (
              <button type="button" className="em-btn em-danger" onClick={() =>
                window.confirm("Cancel this campaign? The remaining people will not be emailed.") && act("campaign_cancel")}>
                <XCircle size={16} /> Cancel
              </button>
            )}
            {campaign.kind !== "direct" && <button type="button" className="em-btn" onClick={copy}><Copy size={16} /> Copy</button>}
          </div>
        </div>

        <progress className="em-progress" max={planned || 1} value={done}>{done} of {planned}</progress>
        <p className="em-muted">
          {campaign.status === "scheduled" ? `Starts ${showDate(campaign.schedule_at)}` : `${done} of ${planned} processed`}
          {campaign.repeat_rule !== "none" && `, repeats ${campaign.repeat_rule}`}
        </p>
        {campaign.notice && <p className="em-note em-warn">{campaign.notice}</p>}

        <div className="em-tiles">
          {tiles.map(([label, value, note]) => (
            <div key={label}><span>{label}</span><strong>{value}</strong><small>{note}</small></div>
          ))}
        </div>
        <p className="em-muted" hidden={!campaign.track_opens}>
          Opens are an estimate: some mail apps hide them and others open every email automatically.
        </p>
      </div>

      {links.length > 0 && (
        <div className="em-panel">
          <h2>Most clicked links</h2>
          <table className="em-table"><tbody>
            {links.map((l) => <tr key={l.url}><td className="em-break">{l.url}</td><td>{l.clicks} clicks</td></tr>)}
          </tbody></table>
        </div>
      )}

      <div className="em-panel">
        <div className="em-panel-head">
          <div className="em-filters">
            {FILTERS.map(([key, label]) => (
              <button type="button" key={key} aria-pressed={filter === key} onClick={() => { setFilter(key); setPage(0); }}>{label}</button>
            ))}
          </div>
          <button type="button" className="em-btn" onClick={exportExcel}><Download size={16} /> Excel</button>
        </div>
        <div className="em-table-wrap">
          <table className="em-table">
            <thead><tr><th>Email</th><th>Status</th><th>Sent</th><th>Opened</th><th>Clicked</th></tr></thead>
            <tbody>
              {recipients.rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.email}</td>
                  <td>
                    <span className={`em-badge em-${r.status}`}>{RECIPIENT_LABEL[r.status]}</span>
                    {r.unsubscribed_at && <span className="em-badge em-failed">Unsubscribed</span>}
                    {r.reason && <small className="em-reason">{r.reason}</small>}
                  </td>
                  <td>{showDate(r.sent_at)}</td><td>{showDate(r.opened_at)}</td><td>{showDate(r.clicked_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {recipients.total === 0 && <p className="em-empty">Nobody here.</p>}
        {recipients.total > 50 && (
          <div className="em-pager">
            <button type="button" className="em-btn" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
            <span>{page + 1} of {Math.ceil(recipients.total / 50)}</span>
            <button type="button" className="em-btn" disabled={(page + 1) * 50 >= recipients.total} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </div>
    </>
  );
}

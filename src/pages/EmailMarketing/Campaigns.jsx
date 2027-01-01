import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { Plus, Trash2 } from "lucide-react";
import { emailApi, percent, showDate, STATUS_LABEL } from "./emailApi";
import CampaignDetail from "./CampaignDetail";
import CampaignWizard from "./CampaignWizard";

export default function Campaigns({ data, start }) {
  const [campaigns, setCampaigns] = useState(null);
  const [view, setView] = useState(start || null); // { edit: id } or { open: id }
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      const result = await emailApi("campaigns");
      setCampaigns(result.campaigns);
      return result.campaigns;
    } catch (error) {
      toast.error(error.message, { toastId: "em-campaigns" });
      return [];
    }
  }, []);

  // While this tab is open it keeps running campaigns moving; the server
  // worker does the same when it is closed. The server lets only one send.
  useEffect(() => {
    let timer;
    let stopped = false;
    const loop = async () => {
      const rows = await load();
      if (stopped) return;
      setVersion((v) => v + 1);
      if (rows.some((c) => c.status === "sending" || c.status === "scheduled")) {
        try {
          await emailApi("tick");
        } catch (error) {
          console.error("Email sending:", error);
        }
      }
      if (!stopped) timer = setTimeout(loop, 4000);
    };
    loop();
    return () => { stopped = true; clearTimeout(timer); };
  }, [load]);

  const back = () => { setView(null); load(); };

  if (view && "edit" in view) {
    return <CampaignWizard key={view.edit} id={view.edit} data={data} onClose={back}
      onStarted={(id) => { setView({ open: id }); load(); }} />;
  }
  if (view) {
    return <CampaignDetail key={view.open} id={view.open} version={version} onBack={back} onCopied={(id) => setView({ edit: id })} />;
  }
  if (!campaigns) return <p className="em-empty">Loading...</p>;

  const sum = (key) => campaigns.reduce((total, c) => total + c[key], 0);
  const sent = sum("sent");

  const remove = async (c) => {
    if (!window.confirm(`Delete the draft "${c.name}"?`)) return;
    try {
      await emailApi("campaign_delete", { id: c.id });
      load();
    } catch (error) {
      toast.error(error.message);
    }
  };

  return (
    <div className="em-panel">
      <div className="em-panel-head">
        <h2>Campaigns and sent emails</h2>
        <button type="button" className="em-btn em-primary" onClick={() => setView({ edit: 0 })}><Plus size={16} /> New campaign</button>
      </div>

      {campaigns.length === 0 ? (
        <p className="em-empty">
          No campaigns yet. You need {data.senders.length ? "" : "a sender account and "}{data.lists.length ? "a message" : "a contact list"} to start.
        </p>
      ) : (
        <>
          <div className="em-tiles">
            <div><span>Emails sent</span><strong>{sent}</strong><small>in {campaigns.length} {campaigns.length === 1 ? "campaign" : "campaigns"}</small></div>
            <div><span>Opened</span><strong>{sum("opened")}</strong><small>{percent(sum("opened"), sent)}</small></div>
            <div><span>Clicked</span><strong>{sum("clicked")}</strong><small>{percent(sum("clicked"), sent)}</small></div>
            <div><span>Unsubscribed</span><strong>{sum("unsubscribed")}</strong><small>{percent(sum("unsubscribed"), sent)}</small></div>
          </div>
          <div className="em-table-wrap">
            <table className="em-table">
              <thead><tr><th>Campaign</th><th>Status</th><th>Sent</th><th>Opened</th><th>Clicked</th><th>Created</th><th></th></tr></thead>
              <tbody>
                {campaigns.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <button type="button" className="em-link" onClick={() => setView(c.status === "draft" ? { edit: c.id } : { open: c.id })}>{c.name}</button>
                      <small className="em-reason">{c.notice || (c.kind === "direct" ? "Single email" : c.subject)}</small>
                    </td>
                    <td>
                      <span className={`em-badge em-${c.status}`}>{STATUS_LABEL[c.status]}</span>
                      {c.status === "scheduled" && <small className="em-reason">{showDate(c.schedule_at)}</small>}
                    </td>
                    <td>{c.status === "draft" ? "" : `${c.sent} of ${c.total - c.skipped}`}</td>
                    <td>{c.sent && c.kind !== "direct" ? percent(c.opened, c.sent) : ""}</td>
                    <td>{c.sent && c.kind !== "direct" ? percent(c.clicked, c.sent) : ""}</td>
                    <td>{showDate(c.created_at)}<small className="em-reason">{c.created_by}</small></td>
                    <td>{c.status === "draft" && (
                      <button type="button" className="em-icon" aria-label={`Delete ${c.name}`} onClick={() => remove(c)}><Trash2 size={16} /></button>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

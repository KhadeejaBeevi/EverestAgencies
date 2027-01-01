import React, { useEffect, useState } from "react";
import { toast } from "react-toastify";
import { CheckCircle2, Mail, Megaphone, Upload } from "lucide-react";
import { emailApi, percent } from "./emailApi";

const dayLabel = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

// The last 30 days, including days on which nothing was sent.
const fillDays = (rows, today) => {
  const known = Object.fromEntries(rows.map((r) => [r.day, r]));
  const [y, m, d] = today.split("-").map(Number);
  return Array.from({ length: 30 }, (_, i) => {
    const day = new Date(Date.UTC(y, m - 1, d - 29 + i)).toISOString().slice(0, 10);
    return { day, sent: known[day]?.sent || 0, opened: known[day]?.opened || 0 };
  });
};

function SentChart({ days }) {
  const [active, setActive] = useState(null);
  const max = Math.max(...days.map((d) => d.sent), 1);
  const shown = active ?? days.length - 1;

  return (
    <>
      <p className="em-chart-tip" aria-live="polite">
        <strong>{days[shown].sent}</strong> sent, {days[shown].opened} opened on {dayLabel(days[shown].day)}
      </p>
      <div className="em-chart">
        <span className="em-chart-max">{max}</span>
        <div className="em-chart-bars" onMouseLeave={() => setActive(null)}>
          {days.map((d, i) => (
            <button type="button" key={d.day} aria-label={`${dayLabel(d.day)}: ${d.sent} sent, ${d.opened} opened`}
              className={active === i ? "em-active" : ""} onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}>
              {d.sent > 0 && <span style={{ height: `${Math.max(2, (d.sent / max) * 100)}%` }} />}
            </button>
          ))}
        </div>
        <div className="em-chart-axis"><span>{dayLabel(days[0].day)}</span><span>{dayLabel(days[14].day)}</span><span>{dayLabel(days[29].day)}</span></div>
      </div>
    </>
  );
}

export default function Overview({ go }) {
  const [data, setData] = useState(null);
  useEffect(() => { emailApi("overview").then(setData).catch((error) => toast.error(error.message)); }, []);
  if (!data) return <p className="em-empty">Loading...</p>;
  const { totals } = data;

  return (
    <>
      <div className="em-quick">
        <button type="button" onClick={() => go("send")}><Mail size={20} /> Send an email</button>
        <button type="button" onClick={() => go("campaigns", { new: 1 })}><Megaphone size={20} /> New campaign</button>
        <button type="button" onClick={() => go("contacts")}><Upload size={20} /> Add contacts</button>
        <button type="button" onClick={() => go("verify")}><CheckCircle2 size={20} /> Verify addresses</button>
      </div>
      <div className="em-panel">
        <div className="em-tiles">
          <div><span>Emails sent</span><strong>{totals.sent}</strong></div>
          <div><span>Open rate</span><strong>{percent(totals.opened, totals.tracked)}</strong></div>
          <div><span>Active campaigns</span><strong>{totals.active}</strong></div>
          <div><span>Contacts</span><strong>{totals.contacts}</strong></div>
          <div><span>Addresses verified</span><strong>{totals.checked}</strong></div>
          <div><span>Unsubscribed</span><strong>{totals.unsubscribed}</strong></div>
        </div>
      </div>
      <div className="em-panel">
        <h2>Emails sent per day, last 30 days</h2>
        <SentChart days={fillDays(data.days, data.today)} />
      </div>
    </>
  );
}

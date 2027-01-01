import React, { useState } from "react";
import { toast } from "react-toastify";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { emailApi } from "./emailApi";

const FREE_MAIL = ["gmail.com", "googlemail.com", "yahoo.com", "yahoo.in", "yahoo.co.in", "outlook.com", "hotmail.com", "live.com", "rediffmail.com", "icloud.com"];

const spfFor = (host) => {
  if (/gmail|google/i.test(host)) return "v=spf1 include:_spf.google.com ~all";
  if (/office365|outlook/i.test(host)) return "v=spf1 include:spf.protection.outlook.com ~all";
  if (/zoho\.in/i.test(host)) return "v=spf1 include:zoho.in ~all";
  if (/zoho/i.test(host)) return "v=spf1 include:zoho.com ~all";
  return "";
};

export default function DomainCheck({ senders }) {
  const [domain, setDomain] = useState(senders[0]?.from_email.split("@")[1] || "");
  const [selector, setSelector] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const check = async (e) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      setResult(await emailApi("domain_check", { domain, selector }));
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };

  const free = FREE_MAIL.includes(domain.trim().toLowerCase());
  const host = senders.find((s) => s.from_email.endsWith(`@${result?.domain}`))?.host || "";
  const spf = spfFor(host);
  const rows = result && [
    ["SPF", "Lists the servers that may send for you", result.spf,
      spf ? `Add a TXT record. Name: @  Value: ${spf}` : "Ask your email provider for the SPF record and add it as a TXT record."],
    ["DKIM", "Signs your emails so they cannot be changed", result.dkim && `${result.dkim.selector}: ${result.dkim.value}`,
      "Not found under the usual names. Turn on DKIM at your email provider, or enter its selector above and check again."],
    ["DMARC", "Tells inboxes what to do with fakes", result.dmarc, "Add a TXT record. Name: _dmarc  Value: v=DMARC1; p=none"],
  ];

  return (
    <div className="em-panel">
      <h2>Sending domain</h2>
      <p className="em-muted">Gmail and Outlook trust your emails more when these three records exist for your domain.</p>
      <form className="em-inline" onSubmit={check}>
        <input required placeholder="example.com" aria-label="Domain" value={domain} onChange={(e) => setDomain(e.target.value)} />
        <input placeholder="DKIM selector (optional)" aria-label="DKIM selector" value={selector} onChange={(e) => setSelector(e.target.value)} />
        <button className="em-btn" disabled={busy || free}>Check domain</button>
      </form>
      {free && (
        <p className="em-note em-info">
          {domain} belongs to the mail provider, who manages these records. For large campaigns, use an address on your own domain.
        </p>
      )}
      {result && !free && (
        <div className="em-table-wrap">
          <table className="em-table">
            <tbody>
              {rows.map(([name, purpose, found, fix]) => (
                <tr key={name}>
                  <td><strong>{name}</strong><small>{purpose}</small></td>
                  <td>{found
                    ? <span className="em-key-ok"><CheckCircle2 size={16} /> Found</span>
                    : <span className="em-key-risky"><AlertTriangle size={16} /> Missing</span>}</td>
                  <td className="em-break">{found || fix}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

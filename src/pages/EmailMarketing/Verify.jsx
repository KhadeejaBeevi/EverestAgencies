import React, { useState } from "react";
import { toast } from "react-toastify";
import { AlertTriangle, CheckCircle2, Download, HelpCircle, XCircle } from "lucide-react";
import * as XLSX from "xlsx";
import { emailApi } from "./emailApi";
import { ImportFile } from "./Contacts";

const RESULTS = [
  ["ok", "OK", CheckCircle2, "The domain accepts email"],
  ["risky", "Shared mailbox", AlertTriangle, "Addresses such as info@ or sales@"],
  ["invalid", "Invalid", XCircle, "Skipped when you send"],
  ["unchecked", "Not checked", HelpCircle, "Waiting to be checked"],
];

export default function Verify({ lists, reload }) {
  const [email, setEmail] = useState("");
  const [answer, setAnswer] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [left, setLeft] = useState(null);
  const open = lists.find((l) => l.id === openId);

  const verifyOne = async (e) => {
    e.preventDefault();
    setAnswer(null);
    try {
      setAnswer({ email, ...(await emailApi("verify_one", { email })) });
    } catch (error) {
      toast.error(error.message);
    }
  };

  const verifyList = async (id) => {
    setOpenId(id);
    setLeft("");
    try {
      let remaining;
      do {
        ({ remaining } = await emailApi("contacts_check", { id }));
        setLeft(remaining);
      } while (remaining > 0);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setLeft(null);
      reload();
    }
  };

  const download = async (list, status) => {
    try {
      const { rows } = await emailApi("list_export", { id: list.id, status });
      const sheet = XLSX.utils.json_to_sheet(rows.map((r) => ({
        ...r.fields, email: r.email, result: RESULTS.find(([key]) => key === r.check_status)[1], reason: r.check_reason,
      })));
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, "Contacts");
      XLSX.writeFile(book, `${list.name.replace(/[^\w -]/g, "")} ${status || "all"}.xlsx`);
    } catch (error) {
      toast.error(error.message);
    }
  };

  const counts = open && {
    ok: open.contacts - open.unchecked - open.invalid - open.risky,
    risky: Number(open.risky), invalid: Number(open.invalid), unchecked: Number(open.unchecked),
  };

  return (
    <>
      <div className="em-panel">
        <h2>Verify one address</h2>
        <form className="em-inline" onSubmit={verifyOne}>
          <input required placeholder="name@example.com" aria-label="Email address" value={email} onChange={(e) => setEmail(e.target.value)} />
          <button className="em-btn em-primary">Verify</button>
        </form>
        {answer && (
          <p className={`em-note ${answer.status === "ok" ? "em-good" : "em-warn"}`}>
            {answer.email}: {answer.status === "ok" ? "OK, the domain accepts email." : answer.reason}
          </p>
        )}
        <p className="em-muted">
          This checks the spelling, the domain and throw-away providers. It cannot see whether the person's mailbox exists.
        </p>
      </div>

      <div className="em-panel">
        <h2>Verify a file</h2>
        <ImportFile onDone={async (id) => { await reload(); if (id) verifyList(id); }} />
        <p className="em-muted">The file is saved as a contact list, ready for a campaign.</p>
      </div>

      {open && (
        <div className="em-panel">
          <div className="em-panel-head">
            <h2>{open.name}</h2>
            <button type="button" className="em-btn" onClick={() => download(open, "")}><Download size={16} /> Download all</button>
          </div>
          {left !== null && <p className="em-note em-info">Checking{left === "" ? "" : `, ${left} left`}...</p>}
          {open.contacts > 0 && (
            <div className="em-split" aria-hidden="true">
              {RESULTS.map(([key]) => counts[key] > 0 && <span key={key} className={`em-part-${key}`} style={{ flexGrow: counts[key] }} />)}
            </div>
          )}
          <div className="em-tiles">
            {RESULTS.map(([key, label, icon, hint]) => (
              <div key={key} className="em-result">
                <span className={`em-key-${key}`}>{React.createElement(icon, { size: 16 })} {label}</span>
                <strong>{counts[key]}</strong>
                <small>{hint}</small>
                <button type="button" className="em-link" disabled={!counts[key]} onClick={() => download(open, key)}>Download</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {lists.length > 0 && (
        <div className="em-panel">
          <h2>Contact lists</h2>
          <div className="em-table-wrap">
            <table className="em-table">
              <thead><tr><th>List</th><th>Emails</th><th>Verified</th><th></th></tr></thead>
              <tbody>
                {lists.map((l) => (
                  <tr key={l.id}>
                    <td>{l.name}</td><td>{l.contacts}</td><td>{l.contacts - l.unchecked} of {l.contacts}</td>
                    <td className="em-row-actions">
                      <button type="button" className="em-link" onClick={() => setOpenId(l.id)}>Results</button>
                      {Number(l.unchecked) > 0 && <button type="button" className="em-link" disabled={left !== null} onClick={() => verifyList(l.id)}>Verify now</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}

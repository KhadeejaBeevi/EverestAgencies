import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { ArrowLeft, Plus, Trash2, Upload } from "lucide-react";
import * as XLSX from "xlsx";
import { emailApi, slug } from "./emailApi";

const CHECK_LABEL = { unchecked: "Not checked", ok: "OK", risky: "Shared mailbox", invalid: "Invalid" };

/* ---------- Upload an Excel / CSV file ---------- */

// Without a list, the file becomes a new list with the file's name.
export function ImportFile({ list, onDone }) {
  const [file, setFile] = useState(null); // { name, columns, rows }
  const [emailColumn, setEmailColumn] = useState("");
  const [progress, setProgress] = useState(null);
  const [rejected, setRejected] = useState([]);

  const read = async (picked) => {
    if (!picked) return;
    try {
      const book = XLSX.read(await picked.arrayBuffer());
      const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: "", raw: false });
      if (!rows.length) throw new Error("The first sheet is empty. It needs a heading row and contacts below it.");
      const columns = Object.keys(rows[0]);
      setRejected([]);
      setFile({ name: picked.name, columns, rows });
      setEmailColumn(
        columns.find((c) => /e-?mail/i.test(c)) ||
        columns.find((c) => rows.slice(0, 20).some((r) => String(r[c]).includes("@"))) || ""
      );
    } catch (error) {
      toast.error(error.message);
    }
  };

  const upload = async () => {
    const contacts = file.rows
      .filter((row) => String(row[emailColumn]).trim() !== "")
      .map((row) => {
        const fields = {};
        file.columns.forEach((c) => {
          if (c !== emailColumn && slug(c)) fields[slug(c)] = String(row[c]);
        });
        return { email: String(row[emailColumn]), fields };
      });
    let added = 0;
    let listId = list?.id;
    let updated = 0;
    const wrong = [];
    try {
      if (!listId) {
        setProgress("...");
        ({ id: listId } = await emailApi("list_save", { name: file.name.replace(/\.\w+$/, "") }));
      }
      for (let i = 0; i < contacts.length; i += 500) {
        setProgress(`${i} of ${contacts.length}`);
        const result = await emailApi("contacts_add", { id: listId, contacts: contacts.slice(i, i + 500) });
        added += result.added;
        updated += result.updated;
        wrong.push(...result.rejected);
      }
      toast.success(`${added} added, ${updated} already in the list.`);
      setFile(null);
    } catch (error) {
      toast.error(`Stopped after ${added + updated} contacts: ${error.message}`);
    } finally {
      setRejected(wrong);
      setProgress(null);
      onDone(listId);
    }
  };

  if (!file) {
    return (
      <>
      <label className="em-drop" onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); read(e.dataTransfer.files[0]); }}>
        <Upload size={22} />
        <strong>Choose an Excel or CSV file</strong>
        <span>First row: headings such as Name, Company, Email</span>
        <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => { read(e.target.files[0]); e.target.value = ""; }} />
      </label>
      {rejected.length > 0 && (
        <p className="em-note em-warn">
          {rejected.length} not added, the email address is wrong: {rejected.slice(0, 10).join(", ")}{rejected.length > 10 && " ..."}
        </p>
      )}
      </>
    );
  }

  return (
    <div className="em-import">
      <p><strong>{file.name}</strong>: {file.rows.length} rows</p>
      <label>Which column has the email address?
        <select value={emailColumn} onChange={(e) => setEmailColumn(e.target.value)}>
          <option value="">Choose a column</option>
          {file.columns.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      <p className="em-muted">
        Other columns can be used in messages:{" "}
        {file.columns.filter((c) => c !== emailColumn && slug(c)).map((c) => `{{${slug(c)}}}`).join(", ") || "none"}
      </p>
      <div className="em-actions">
        <button type="button" className="em-btn" disabled={progress !== null} onClick={() => setFile(null)}>Cancel</button>
        <button type="button" className="em-btn em-primary" disabled={!emailColumn || progress !== null} onClick={upload}>
          {progress ? `Adding ${progress}` : "Add contacts"}
        </button>
      </div>
    </div>
  );
}

/* ---------- One list ---------- */

function ListDetail({ list, onBack, reload }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [result, setResult] = useState({ contacts: [], total: 0 });
  const [single, setSingle] = useState({ email: "", name: "", company: "" });
  const [checking, setChecking] = useState(null);

  const load = useCallback(async () => {
    try {
      setResult(await emailApi("contacts", { id: list.id, search, page }));
    } catch (error) {
      toast.error(error.message);
    }
  }, [list.id, search, page]);

  useEffect(() => {
    const timer = setTimeout(load, 250);
    return () => clearTimeout(timer);
  }, [load]);

  const refresh = () => { load(); reload(); };

  const addSingle = async (e) => {
    e.preventDefault();
    const { email, ...fields } = single;
    try {
      const { rejected } = await emailApi("contacts_add", { id: list.id, contacts: [{ email, fields }] });
      if (rejected.length) throw new Error("Enter a valid email address.");
      setSingle({ email: "", name: "", company: "" });
      refresh();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const edit = async () => {
    const name = window.prompt("List name:", list.name);
    if (name === null) return;
    const tags = window.prompt("Tags, separated by commas (optional):", list.tags);
    if (tags === null) return;
    try {
      await emailApi("list_save", { id: list.id, name, tags });
      reload();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const check = async () => {
    try {
      let remaining;
      do {
        ({ remaining } = await emailApi("contacts_check", { id: list.id }));
        setChecking(remaining);
      } while (remaining > 0);
      toast.success("All addresses checked. Invalid ones will be skipped.");
    } catch (error) {
      toast.error(error.message);
    } finally {
      setChecking(null);
      refresh();
    }
  };

  const columns = [...new Set(result.contacts.flatMap((c) => Object.keys(c.fields)))].slice(0, 5);
  const pages = Math.ceil(result.total / 50);

  return (
    <>
      <div className="em-panel">
        <div className="em-panel-head">
          <div className="em-title">
            <button type="button" className="em-icon" aria-label="Back to lists" onClick={onBack}><ArrowLeft size={18} /></button>
            <h2>{list.name}</h2>
            <button type="button" className="em-link" onClick={edit}>Rename or tag</button>
          </div>
          <button type="button" className="em-btn" disabled={checking !== null || !Number(list.unchecked)} onClick={check}>
            {checking !== null ? `Checking, ${checking} left` : "Check addresses"}
          </button>
        </div>
        <ImportFile list={list} onDone={refresh} />
        <form className="em-inline" onSubmit={addSingle}>
          <input type="email" required placeholder="Email" aria-label="Email" value={single.email}
            onChange={(e) => setSingle({ ...single, email: e.target.value })} />
          <input placeholder="Name" aria-label="Name" value={single.name}
            onChange={(e) => setSingle({ ...single, name: e.target.value })} />
          <input placeholder="Company" aria-label="Company" value={single.company}
            onChange={(e) => setSingle({ ...single, company: e.target.value })} />
          <button className="em-btn"><Plus size={16} /> Add one</button>
        </form>
      </div>

      <div className="em-panel">
        <div className="em-panel-head">
          <h2>{result.total} contacts</h2>
          <input type="search" placeholder="Search" aria-label="Search contacts" value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(0); }} />
        </div>
        <div className="em-table-wrap">
          <table className="em-table">
            <thead><tr><th>Email</th>{columns.map((c) => <th key={c}>{c}</th>)}<th>Address check</th><th></th></tr></thead>
            <tbody>
              {result.contacts.map((c) => (
                <tr key={c.id}>
                  <td>{c.email}</td>
                  {columns.map((col) => <td key={col}>{c.fields[col]}</td>)}
                  <td title={c.check_reason}>
                    <span className={`em-badge em-${c.check_status}`}>{CHECK_LABEL[c.check_status]}</span>
                    {!!Number(c.unsubscribed) && <span className="em-badge em-failed">Unsubscribed</span>}
                  </td>
                  <td>
                    <button type="button" className="em-icon" aria-label={`Remove ${c.email}`} onClick={async () => {
                      try { await emailApi("contact_delete", { id: c.id }); refresh(); } catch (error) { toast.error(error.message); }
                    }}><Trash2 size={16} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <div className="em-pager">
            <button type="button" className="em-btn" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
            <span>{page + 1} of {pages}</span>
            <button type="button" className="em-btn" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </div>
    </>
  );
}

/* ---------- People who unsubscribed ---------- */

function Unsubscribed() {
  const [rows, setRows] = useState([]);
  const [email, setEmail] = useState("");

  const load = () => emailApi("unsubscribes").then((r) => setRows(r.rows)).catch((e) => toast.error(e.message));
  useEffect(() => { load(); }, []);

  const add = async (e) => {
    e.preventDefault();
    try {
      await emailApi("unsubscribe_add", { email });
      setEmail("");
      load();
    } catch (error) {
      toast.error(error.message);
    }
  };

  return (
    <div className="em-panel">
      <h2>Unsubscribed</h2>
      <p className="em-muted">These people are skipped in every campaign, whichever list they are in.</p>
      <form className="em-inline" onSubmit={add}>
        <input type="email" required placeholder="Email" aria-label="Email to unsubscribe" value={email}
          onChange={(e) => setEmail(e.target.value)} />
        <button className="em-btn">Add someone who asked to stop</button>
      </form>
      {rows.length > 0 && (
        <div className="em-table-wrap em-scroll">
          <table className="em-table">
            <tbody>{rows.map((r) => <tr key={r.email}><td>{r.email}</td><td>{r.source}</td><td>{r.created_at}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function Contacts({ lists, reload }) {
  const [openId, setOpenId] = useState(null);
  const [name, setName] = useState("");
  const open = lists.find((l) => l.id === openId);

  if (open) return <ListDetail list={open} reload={reload} onBack={() => setOpenId(null)} />;

  const create = async (e) => {
    e.preventDefault();
    try {
      const { id } = await emailApi("list_save", { name });
      setName("");
      await reload();
      setOpenId(id);
    } catch (error) {
      toast.error(error.message);
    }
  };

  const remove = async (list) => {
    if (!window.confirm(`Delete "${list.name}" and its ${list.contacts} contacts?`)) return;
    try {
      await emailApi("list_delete", { id: list.id });
      reload();
    } catch (error) {
      toast.error(error.message);
    }
  };

  return (
    <>
      <div className="em-panel">
        <h2>Contact lists</h2>
        <form className="em-inline" onSubmit={create}>
          <input required placeholder="New list name" aria-label="New list name" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="em-btn em-primary"><Plus size={16} /> Create list</button>
        </form>
        {lists.length === 0
          ? <p className="em-empty">No lists yet. Create one, then add contacts from Excel.</p>
          : <div className="em-table-wrap">
              <table className="em-table">
                <thead><tr><th>List</th><th>Contacts</th><th>Invalid</th><th>Not checked</th><th></th></tr></thead>
                <tbody>
                  {lists.map((l) => (
                    <tr key={l.id}>
                      <td><button type="button" className="em-link" onClick={() => setOpenId(l.id)}>{l.name}</button>{l.tags && <small>{l.tags}</small>}</td>
                      <td>{l.contacts}</td><td>{l.invalid}</td><td>{l.unchecked}</td>
                      <td><button type="button" className="em-icon" aria-label={`Delete ${l.name}`} onClick={() => remove(l)}><Trash2 size={16} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>}
      </div>
      <Unsubscribed />
    </>
  );
}

import React, { useEffect, useMemo, useRef, useState } from "react";
import Banner from "../../components/Banner/Banner.jsx";
import { auth } from "../../components/firebase";
import {
  Sparkles, Send, Check, AlertTriangle, Plus, Trash2, Download,
  RefreshCw, ChevronDown, ChevronUp, Loader2, CircleCheck, CircleX, Clock,
} from "lucide-react";
import "./AISalesOrder.css";

/*
 * AI Sales Order
 *
 * Type an order in one sentence ("4 Air Cooler 50L for Sunrise Foods at 8500").
 * The AI reads it, the server matches party and items to your Tally names and
 * computes GST, you check the card, and one click creates the Sales Order in
 * Tally. With "Push automatically" on, an order where everything matched with
 * confidence goes straight to Tally without the extra click.
 */

const API_KEY = import.meta.env.VITE_API_KEY;
const SURE = 0.75;

const EXAMPLES = [
  "Sales order for Sunrise Foods: 4 Air Cooler 50L at 8,500 each, deliver within 7 days",
  "Kothari Traders 10 nos ceiling fan 1200mm @ 2150, 5% discount, PO 4471",
  "ABC Electricals ku 2 box 2.5 sq mm wire rate 3.2k, 18% GST",
];

// fetch that always returns the JSON body, also for error statuses, so the
// server's own message ("Party X is not in your ledgers") reaches the user.
async function callApi(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (API_KEY) headers.set("X-API-Key", API_KEY);
  try {
    await auth.authStateReady();
    const user = auth.currentUser;
    if (user) {
      const token = await user.getIdToken();
      headers.set("Authorization", `Bearer ${token}`);
      // Copy for hosts that strip Authorization (firebase_auth.php reads both).
      headers.set("X-Firebase-Token", token);
    }
  } catch {
    // Not logged in: the server answers with its own message.
  }
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");

  let res;
  try {
    res = await fetch(url, { ...options, headers });
  } catch {
    return { success: false, message: "Could not reach the server. Check your connection." };
  }
  try {
    return await res.json();
  } catch {
    return { success: false, message: `Server error (${res.status}).` };
  }
}

const inr = (n) =>
  "₹" + Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const isInterState = (gstin, stateCode = "32") => {
  const g = String(gstin || "").trim();
  return /^\d{2}/.test(g) && g.slice(0, 2) !== stateCode;
};

// Same arithmetic as the server (ai_sales_order_common.php); the server
// recomputes it before anything goes to Tally.
function computeTotals(items, interState) {
  let taxable = 0, gst = 0, cgst = 0, sgst = 0, igst = 0;
  const lines = items.map((it) => {
    const amount = Math.round(Number(it.qty || 0) * Number(it.rate || 0) * (1 - Number(it.discount_percent || 0) / 100) * 100) / 100;
    const g = Math.round(amount * Number(it.gst_percent || 0)) / 100;
    if (interState) igst += g;
    else {
      const half = Math.round((g / 2) * 100) / 100;
      cgst += half;
      sgst += Math.round((g - half) * 100) / 100;
    }
    taxable += amount;
    gst += g;
    return { amount, gst: g };
  });
  const r = (v) => Math.round(v * 100) / 100;
  return { lines, taxable: r(taxable), gst: r(gst), cgst: r(cgst), sgst: r(sgst), igst: r(igst), grand: r(taxable + gst) };
}

function ConfidenceChip({ value, name }) {
  if (!name) return <span className="aso-chip aso-chip-bad">not found</span>;
  if (value >= SURE) return <span className="aso-chip aso-chip-ok"><Check size={12} /> from your books</span>;
  return <span className="aso-chip aso-chip-warn">check · {Math.round(value * 100)}%</span>;
}

// Name picker: closest matches first, plus a live search of your books.
function NamePicker({ type, value, alternatives, onPick, placeholder }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState(null);
  const timer = useRef(null);
  const box = useRef(null);

  useEffect(() => {
    const close = (e) => box.current && !box.current.contains(e.target) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const search = (q) => {
    setQuery(q);
    clearTimeout(timer.current);
    if (q.trim().length < 2) return setResults(null);
    timer.current = setTimeout(async () => {
      const data = await callApi(`/serverphp/ai_sales_order_search.php?type=${type}&q=${encodeURIComponent(q)}`);
      setResults(data.results || []);
    }, 300);
  };

  const list = results ?? alternatives ?? [];

  return (
    <div className="aso-picker" ref={box}>
      <button type="button" className={`aso-picker-btn ${value ? "" : "empty"}`} onClick={() => setOpen(!open)}>
        <span>{value || placeholder}</span>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="aso-picker-pop">
          <input autoFocus placeholder={`Search ${type === "party" ? "ledgers" : "stock items"}…`} value={query} onChange={(e) => search(e.target.value)} />
          {list.length === 0 && <div className="aso-picker-empty">No match. Type part of the name.</div>}
          {list.map((alt) => (
            <button type="button" key={alt.name} className="aso-picker-row" onClick={() => { onPick(alt); setOpen(false); setQuery(""); setResults(null); }}>
              <span>{alt.name}</span>
              <small>{type === "party" ? (alt.gstin || alt.ledger_group || "") : (alt.parent || "")}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AISalesOrder() {
  const [text, setText] = useState("");
  const [autoPush, setAutoPush] = useState(() => localStorage.getItem("aso_auto_push") === "1");
  const [stage, setStage] = useState("idle"); // idle | reading | draft | pushing | done
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(null);
  const [warnings, setWarnings] = useState([]);
  const [questions, setQuestions] = useState([]);
  const [settings, setSettings] = useState(null);
  const [result, setResult] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [orders, setOrders] = useState([]);
  const [busyId, setBusyId] = useState(null);

  useEffect(() => { localStorage.setItem("aso_auto_push", autoPush ? "1" : "0"); }, [autoPush]);
  useEffect(() => { loadOrders(); }, []);

  const loadOrders = async () => {
    const data = await callApi("/serverphp/ai_sales_order_list.php?limit=30");
    if (data.success) setOrders(data.orders);
  };

  const interState = isInterState(draft?.party?.gstin);
  const totals = useMemo(() => (draft ? computeTotals(draft.items, interState) : null), [draft, interState]);

  const problems = useMemo(() => {
    if (!draft) return [];
    const p = [];
    if (!draft.party.name) p.push("Choose the party.");
    else if (draft.party.confidence < SURE) p.push("Confirm the party.");
    if (draft.items.length === 0) p.push("Add an item.");
    draft.items.forEach((it, i) => {
      if (!it.name) p.push(`Line ${i + 1}: choose the item.`);
      else if (it.confidence < SURE) p.push(`Line ${i + 1}: confirm the item.`);
      if (!(Number(it.qty) > 0)) p.push(`Line ${i + 1}: quantity.`);
      if (!(Number(it.rate) > 0)) p.push(`Line ${i + 1}: rate.`);
    });
    return p;
  }, [draft]);

  const readOrder = async () => {
    if (!text.trim() || stage === "reading") return;
    setStage("reading");
    setError("");
    setResult(null);
    const data = await callApi("/serverphp/ai_sales_order_parse.php", { method: "POST", body: JSON.stringify({ text }) });
    if (!data.success) {
      setError(data.message || "Could not read the order.");
      setStage(draft ? "draft" : "idle");
      return;
    }
    const d = { ...data.draft, items: data.draft.items.map((it) => ({ ...it, rate: it.rate ?? "" })) };
    setDraft(d);
    setWarnings(data.warnings || []);
    setQuestions(data.questions || []);
    setSettings(data.settings);
    setStage("draft");

    if (autoPush && data.ready) {
      await push("push", d);
    }
  };

  const push = async (mode = "push", d = draft) => {
    setStage("pushing");
    setError("");
    const data = await callApi("/serverphp/ai_sales_order_push.php", {
      method: "POST",
      body: JSON.stringify({ draft: d, mode, source_text: text }),
    });

    if (mode === "xml" && data.success) {
      const blob = new Blob([data.xml], { type: "text/xml" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${String(data.voucher_no).replace(/\W+/g, "-")}.xml`;
      a.click();
      URL.revokeObjectURL(a.href);
      setStage("draft");
      loadOrders();
      return;
    }

    if (data.success) {
      setResult({ ok: true, message: data.message, voucher_no: data.voucher_no, total: data.totals?.grand_total });
      setStage("done");
      setDraft(null);
      setText("");
    } else {
      setError(data.message || "Could not push the order.");
      setStage("draft");
    }
    loadOrders();
  };

  const retry = async (id) => {
    setBusyId(id);
    const data = await callApi("/serverphp/ai_sales_order_push.php", { method: "POST", body: JSON.stringify({ id, mode: "push" }) });
    setBusyId(null);
    if (!data.success) setError(data.message);
    loadOrders();
  };

  const setField = (k, v) => setDraft((d) => ({ ...d, [k]: v }));
  const setItem = (i, patch) => setDraft((d) => ({ ...d, items: d.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) }));

  return (
    <div className="aso-page">
      <Banner />

      <div className="aso-wrap">
        <div className="aso-head">
          <div>
            <h1>AI Sales Order</h1>
            <p>Type the order in one line. Party and items are matched to Tally, GST is calculated, and the Sales Order is created in Tally when you confirm.</p>
          </div>
        </div>

        {/* Ask */}
        <div className="aso-ask">
          <textarea
            rows={3}
            value={text}
            placeholder="e.g. Sales order for Sunrise Foods: 4 Air Cooler 50L at 8,500 each, deliver in 7 days"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) readOrder(); }}
          />
          <div className="aso-ask-bar">
            <div className="aso-examples">
              {EXAMPLES.map((ex) => (
                <button key={ex} type="button" onClick={() => setText(ex)}>{ex.length > 46 ? ex.slice(0, 46) + "…" : ex}</button>
              ))}
            </div>
            <label className="aso-toggle" title="When party, items, quantities and rates all match with confidence, the order is created in Tally straight away.">
              <input type="checkbox" checked={autoPush} onChange={(e) => setAutoPush(e.target.checked)} />
              <span className="aso-switch" />
              Push automatically when everything matches
            </label>
            <button className="aso-primary" onClick={readOrder} disabled={!text.trim() || stage === "reading" || stage === "pushing"}>
              {stage === "reading" ? <Loader2 size={16} className="aso-spin" /> : <Sparkles size={16} />}
              {stage === "reading" ? "Reading…" : "Draft order"}
            </button>
          </div>
        </div>

        {error && <div className="aso-alert aso-alert-bad"><CircleX size={16} /> {error}</div>}

        {result?.ok && (
          <div className="aso-alert aso-alert-ok">
            <CircleCheck size={18} />
            <div>
              <b>{result.message}</b>
              <div>Total {inr(result.total)}. It is in Tally under Sales Orders. The same order cannot be pushed twice.</div>
            </div>
          </div>
        )}

        {/* Draft card */}
        {draft && (
          <div className="aso-card">
            <div className="aso-card-head">
              <div>
                <span className="aso-badge">{settings?.voucher_type || "Sales Order"}</span>
                <span className="aso-muted"> — draft, nothing is saved until you push</span>
              </div>
              <button className="aso-link" onClick={() => setShowSettings(!showSettings)}>
                Tally settings {showSettings ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
            </div>

            {showSettings && (
              <div className="aso-grid aso-settings">
                <label>Sales ledger<input value={draft.sales_ledger} onChange={(e) => setField("sales_ledger", e.target.value)} /></label>
                <label>Godown<input value={draft.godown} placeholder="Tally default" onChange={(e) => setField("godown", e.target.value)} /></label>
                <div className="aso-muted aso-small">
                  GST lines: {settings?.add_gst ? (interState ? "IGST" : "CGST + SGST") : "not added (set TALLY_SO_ADD_GST=1)"}.
                  Ledger names come from the server settings.
                </div>
              </div>
            )}

            {(warnings.length > 0 || questions.length > 0) && (
              <div className="aso-warn-box">
                {[...questions, ...warnings].map((w, i) => (
                  <div key={i}><AlertTriangle size={14} /> {w}</div>
                ))}
              </div>
            )}

            <div className="aso-grid">
              <label className="aso-span2">
                Customer {draft.party.text && <small className="aso-muted">you wrote “{draft.party.text}”</small>}
                <div className="aso-row">
                  <NamePicker
                    type="party"
                    value={draft.party.name}
                    alternatives={draft.party.alternatives}
                    placeholder="Choose party"
                    onPick={(alt) => setField("party", { ...draft.party, name: alt.name, gstin: alt.gstin || "", confidence: 1 })}
                  />
                  <ConfidenceChip value={draft.party.confidence} name={draft.party.name} />
                </div>
                {draft.party.gstin && <small className="aso-muted">GSTIN {draft.party.gstin} · {interState ? "inter-state (IGST)" : "within state (CGST+SGST)"}</small>}
              </label>
              <label>Order date<input type="date" value={draft.order_date} onChange={(e) => setField("order_date", e.target.value)} /></label>
              <label>Due date<input type="date" value={draft.due_date} onChange={(e) => setField("due_date", e.target.value)} /></label>
              <label>Salesman<input value={draft.salesman} onChange={(e) => setField("salesman", e.target.value)} /></label>
              <label>Customer PO / ref<input value={draft.reference} onChange={(e) => setField("reference", e.target.value)} /></label>
              <label className="aso-span2">Narration<input value={draft.narration} onChange={(e) => setField("narration", e.target.value)} /></label>
            </div>

            <div className="aso-table-wrap">
              <table className="aso-table">
                <thead>
                  <tr><th>#</th><th>Item</th><th>Qty</th><th>Unit</th><th>Rate (₹)</th><th>Disc %</th><th>GST %</th><th className="r">Amount</th><th /></tr>
                </thead>
                <tbody>
                  {draft.items.map((it, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      <td className="aso-item-cell">
                        <NamePicker
                          type="item"
                          value={it.name}
                          alternatives={it.alternatives}
                          placeholder="Choose item"
                          onPick={(alt) => setItem(i, { name: alt.name, confidence: 1 })}
                        />
                        <div className="aso-row aso-small">
                          <ConfidenceChip value={it.confidence} name={it.name} />
                          {it.text && <span className="aso-muted">“{it.text}”</span>}
                        </div>
                      </td>
                      <td><input type="number" min="0" value={it.qty} onChange={(e) => setItem(i, { qty: e.target.value })} /></td>
                      <td><input value={it.unit} placeholder="item's" onChange={(e) => setItem(i, { unit: e.target.value })} /></td>
                      <td><input type="number" min="0" value={it.rate} className={Number(it.rate) > 0 ? "" : "aso-missing"} onChange={(e) => setItem(i, { rate: e.target.value })} /></td>
                      <td><input type="number" min="0" max="100" value={it.discount_percent} onChange={(e) => setItem(i, { discount_percent: e.target.value })} /></td>
                      <td>
                        <input type="number" min="0" max="28" value={it.gst_percent} onChange={(e) => setItem(i, { gst_percent: e.target.value, gst_assumed: false })} />
                        {it.gst_assumed && <small className="aso-muted">assumed</small>}
                      </td>
                      <td className="r">{inr(totals.lines[i]?.amount)}</td>
                      <td><button className="aso-icon" title="Remove line" onClick={() => setDraft((d) => ({ ...d, items: d.items.filter((_, j) => j !== i) }))}><Trash2 size={15} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button className="aso-link" onClick={() => setDraft((d) => ({ ...d, items: [...d.items, { text: "", name: "", confidence: 0, alternatives: [], qty: 1, unit: "", rate: "", discount_percent: 0, gst_percent: 18 }] }))}>
                <Plus size={14} /> Add line
              </button>
            </div>

            <div className="aso-foot">
              <div className="aso-totals">
                <div><span>Taxable</span><b>{inr(totals.taxable)}</b></div>
                {interState
                  ? <div><span>IGST</span><b>{inr(totals.igst)}</b></div>
                  : <><div><span>CGST</span><b>{inr(totals.cgst)}</b></div><div><span>SGST</span><b>{inr(totals.sgst)}</b></div></>}
                <div className="aso-grand"><span>Total</span><b>{inr(totals.grand)}</b></div>
              </div>

              <div className="aso-actions">
                {problems.length > 0 && <div className="aso-muted aso-small">To push: {problems.join(" ")}</div>}
                <div className="aso-row">
                  <button className="aso-secondary" onClick={() => { setDraft(null); setStage("idle"); }}>Discard</button>
                  <button className="aso-secondary" disabled={problems.length > 0 || stage === "pushing"} onClick={() => push("xml")} title="Save and download the Tally XML without sending it">
                    <Download size={15} /> Tally XML
                  </button>
                  <button className="aso-primary" disabled={problems.length > 0 || stage === "pushing"} onClick={() => push("push")}>
                    {stage === "pushing" ? <Loader2 size={16} className="aso-spin" /> : <Send size={16} />}
                    {stage === "pushing" ? "Pushing to Tally…" : "Create in Tally"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Recent */}
        <div className="aso-recent">
          <div className="aso-card-head">
            <h3>Created here</h3>
            <button className="aso-link" onClick={loadOrders}><RefreshCw size={14} /> Refresh</button>
          </div>
          {orders.length === 0 && <div className="aso-muted">No AI orders yet.</div>}
          {orders.map((o) => (
            <div key={o.id} className="aso-order">
              <div>
                <b>{o.voucher_no}</b> · {o.party_name}
                <div className="aso-muted aso-small">
                  {o.order_date} · {o.items.map((it) => `${it.qty} × ${it.name}`).join(", ")} · by {o.created_by || "—"}
                </div>
                {o.status === "error" && <div className="aso-err-text">{o.tally_error}</div>}
              </div>
              <div className="aso-order-right">
                <b>{inr(o.grand_total)}</b>
                {o.status === "pushed" && <span className="aso-chip aso-chip-ok"><Check size={12} /> Pushed to Tally</span>}
                {o.status === "saved" && <span className="aso-chip aso-chip-warn"><Clock size={12} /> Saved, not sent</span>}
                {o.status === "error" && <span className="aso-chip aso-chip-bad"><CircleX size={12} /> Not in Tally</span>}
                {o.status !== "pushed" && (
                  <button className="aso-secondary aso-small-btn" disabled={busyId === o.id} onClick={() => retry(o.id)}>
                    {busyId === o.id ? <Loader2 size={13} className="aso-spin" /> : <Send size={13} />} Push
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

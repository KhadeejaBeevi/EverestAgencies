import Banner from "../../components/Banner/Banner.jsx";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { auth, db } from "../../components/firebase";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import {
    FileText, Upload, Copy, Download, Save, Send, RefreshCw, Trash2, Eye, Search, Loader2, FileCode,
} from "lucide-react";
import { apiFetch } from "../../api/apiClient";
import { extractPdfText } from "./pdfText";
import { detectInvoiceFields } from "./invoiceFields";

/*
 * PDF Reader (web + Android app)
 *   1. Pick a PDF -> its text is read in the browser (OCR for scanned pages).
 *   2. Copy / download the text, or save it with the PDF on the server.
 *   3. Invoice fields are detected; check them, map the ledgers and send
 *      the voucher straight into Tally (or download the Tally XML).
 */

const API = "/serverphp/pdf_reader.php";
const SETTINGS_KEY = "pdfReaderSettings.v1";

const DEFAULT_SETTINGS = {
    ocr: "auto",
    ownGstin: "",
    purchase: { voucherType: "Purchase", mainLedger: "", cgst: "", sgst: "", igst: "", roundOff: "" },
    sales: { voucherType: "Sales", mainLedger: "", cgst: "", sgst: "", igst: "", roundOff: "" },
};

const loadSettings = () => {
    try {
        const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
        if (saved) {
            return {
                ...DEFAULT_SETTINGS,
                ...saved,
                purchase: { ...DEFAULT_SETTINGS.purchase, ...(saved.purchase || {}) },
                sales: { ...DEFAULT_SETTINGS.sales, ...(saved.sales || {}) },
            };
        }
    } catch {
        // storage blocked: use defaults
    }
    return DEFAULT_SETTINGS;
};

const storeSettings = (s) => {
    try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch {
        // storage blocked: settings just aren't remembered
    }
};

const EMPTY_FIELDS = {
    invoice_no: "", invoice_date: "", party_name: "", party_gstin: "",
    taxable_value: "", cgst: "", sgst: "", igst: "", round_off: "", total: "",
};

const num = (v) => {
    const n = Number(String(v ?? "").replace(/,/g, ""));
    return Number.isFinite(n) ? n : 0;
};
const money = (n) => num(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const round2 = (n) => Math.round(n * 100) / 100;
const toStr = (v) => (v === null || v === undefined ? "" : String(v));

const formatDateTime = (value) => {
    if (!value) return "";
    const d = new Date(String(value).replace(" ", "T"));
    return isNaN(d)
        ? value
        : d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};

// Save a file. Phones (and the Android app) get the share sheet when they
// support it, since plain downloads of generated files don't work there.
const saveBlob = async (blob, fileName) => {
    const touch = window.matchMedia?.("(pointer: coarse)").matches;
    if (touch && navigator.canShare) {
        const file = new File([blob], fileName, { type: blob.type || "application/octet-stream" });
        if (navigator.canShare({ files: [file] })) {
            try {
                await navigator.share({ files: [file], title: fileName });
                return;
            } catch (err) {
                if (err?.name === "AbortError") return;
            }
        }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
};

const baseName = (name) => String(name || "document").replace(/\.pdf$/i, "");

const inputCls =
    "w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white";
const labelCls = "block text-xs font-semibold text-gray-600 mb-1";
const btn = "inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold shadow-sm disabled:opacity-50 disabled:cursor-not-allowed";

function Field({ label, children, className = "" }) {
    return (
        <label className={`block ${className}`}>
            <span className={labelCls}>{label}</span>
            {children}
        </label>
    );
}

export default function PdfReader() {
    const [user, setUser] = useState({ name: "", uid: "" });
    const [settings, setSettings] = useState(loadSettings);

    const [file, setFile] = useState(null);
    const [reading, setReading] = useState(false);
    const [progress, setProgress] = useState("");
    const [error, setError] = useState("");
    const [result, setResult] = useState(null); // {pageCount, pages, usedOcr}
    const [text, setText] = useState("");
    const [tab, setTab] = useState("text");
    const [dragOver, setDragOver] = useState(false);

    const [nature, setNature] = useState("purchase");
    const [fields, setFields] = useState(EMPTY_FIELDS);
    const [voucherNo, setVoucherNo] = useState("");
    const [narration, setNarration] = useState("");
    const [docId, setDocId] = useState(null); // saved document the text belongs to

    const [saving, setSaving] = useState(false);
    const [pushing, setPushing] = useState(false);
    const [message, setMessage] = useState(null); // {type: "ok"|"error", text}

    const [ledgers, setLedgers] = useState([]);
    const [ledgersLoading, setLedgersLoading] = useState(false);
    const [ledgersError, setLedgersError] = useState("");

    const [history, setHistory] = useState([]);
    const [historyLoading, setHistoryLoading] = useState(false);
    const [historySearch, setHistorySearch] = useState("");

    const fileInput = useRef(null);
    const map = settings[nature];

    /* ---------- current user ---------- */
    useEffect(() => {
        const unsub = onAuthStateChanged(auth, async (u) => {
            if (!u) return;
            let name = u.displayName || u.email || "";
            try {
                const snap = await getDoc(doc(db, "Users", u.uid));
                if (snap.exists()) {
                    const d = snap.data();
                    const full = `${d.firstName || ""} ${d.lastName || ""}`.trim();
                    if (full) name = full;
                }
            } catch (err) {
                console.error("User lookup failed:", err);
            }
            setUser({ name, uid: u.uid });
        });
        return () => unsub();
    }, []);

    const updateSettings = (patch) => {
        setSettings((prev) => {
            const next = { ...prev, ...patch };
            storeSettings(next);
            return next;
        });
    };
    const updateMap = (key, value) =>
        updateSettings({ [nature]: { ...settings[nature], [key]: value } });

    /* ---------- history ---------- */
    const loadHistory = useCallback(async (q = "") => {
        setHistoryLoading(true);
        try {
            const res = await apiFetch(`${API}?action=list${q ? `&q=${encodeURIComponent(q)}` : ""}`);
            const json = await res.json();
            setHistory(json.data || []);
        } catch (err) {
            console.error(err);
        } finally {
            setHistoryLoading(false);
        }
    }, []);

    useEffect(() => {
        loadHistory();
    }, [loadHistory]);

    /* ---------- Tally ledgers (for the dropdowns) ---------- */
    const loadLedgers = async () => {
        setLedgersLoading(true);
        setLedgersError("");
        try {
            const res = await apiFetch(`${API}?action=tally_ledgers`);
            const json = await res.json();
            setLedgers(json.data || []);
            if (!json.data?.length) setLedgersError("Tally returned no ledgers. Is a company open in Tally?");
        } catch (err) {
            setLedgersError(err.message);
        } finally {
            setLedgersLoading(false);
        }
    };

    useEffect(() => {
        if (tab === "tally" && ledgers.length === 0 && !ledgersLoading && !ledgersError) loadLedgers();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab]);

    // "KERALA ELECTRICALS PVT. LTD." on the PDF -> "Kerala Electricals Pvt Ltd" in Tally
    const ledgerKey = (n) =>
        String(n || "")
            .toLowerCase()
            .replace(/\bm\/s\.?/g, "")
            .replace(/\bprivate\b/g, "pvt")
            .replace(/\blimited\b/g, "ltd")
            .replace(/[^a-z0-9]/g, "");
    const ledgerByKey = useMemo(() => {
        const m = new Map();
        ledgers.forEach((l) => m.set(ledgerKey(l.name), l.name));
        return m;
    }, [ledgers]);

    // Party ledger: use Tally's exact name when the PDF name clearly matches one.
    useEffect(() => {
        if (!ledgerByKey.size || !fields.party_name) return;
        const exact = ledgerByKey.get(ledgerKey(fields.party_name));
        if (exact && exact !== fields.party_name) setFields((f) => ({ ...f, party_name: exact }));
         
    }, [ledgerByKey, fields.party_name]);

    const ledgerNames = useMemo(() => new Set(ledgers.map((l) => l.name.toLowerCase())), [ledgers]);
    const unknownLedger = (name) => ledgers.length > 0 && name.trim() !== "" && !ledgerNames.has(name.trim().toLowerCase());

    /* ---------- read a PDF ---------- */
    const applyDetected = (fullText, nat = nature) => {
        const d = detectInvoiceFields(fullText, { ownGstin: settings.ownGstin, nature: nat });
        setFields({
            invoice_no: d.invoice_no,
            invoice_date: d.invoice_date,
            party_name: d.party_name,
            party_gstin: d.party_gstin,
            taxable_value: toStr(d.taxable_value),
            cgst: toStr(d.cgst),
            sgst: toStr(d.sgst),
            igst: toStr(d.igst),
            round_off: toStr(d.round_off),
            total: toStr(d.total),
        });
        setVoucherNo("");
        setNarration(d.invoice_no ? `Bill No. ${d.invoice_no}${d.invoice_date ? ` dt. ${d.invoice_date.split("-").reverse().join("-")}` : ""}` : "");
    };

    const readFile = async (f) => {
        if (!f) return;
        const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
        if (!isPdf) {
            setError("Please choose a PDF file.");
            return;
        }
        setFile(f);
        setError("");
        setMessage(null);
        setResult(null);
        setText("");
        setDocId(null);
        setReading(true);
        setProgress("Opening PDF…");
        try {
            const r = await extractPdfText(f, {
                ocr: settings.ocr,
                onProgress: ({ page, total, stage }) =>
                    setProgress(stage === "ocr" ? `Scanned page: reading page ${page} of ${total} with OCR…` : `Reading page ${page} of ${total}…`),
                askPassword: (wrong) => window.prompt(wrong ? "Wrong password. Enter the PDF password:" : "This PDF is protected. Enter its password:"),
            });
            setResult(r);
            setText(r.text);
            applyDetected(r.text);
            if (!r.text.replace(/\s/g, "")) setError("No text was found in this PDF. Try OCR mode \"Always\".");
        } catch (err) {
            console.error(err);
            setError(err.message || "Could not read this PDF.");
        } finally {
            setReading(false);
            setProgress("");
        }
    };

    const onPick = (e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        readFile(f);
    };

    const onDrop = (e) => {
        e.preventDefault();
        setDragOver(false);
        readFile(e.dataTransfer.files?.[0]);
    };

    /* ---------- text actions ---------- */
    const copyText = async () => {
        try {
            await navigator.clipboard.writeText(text);
            setMessage({ type: "ok", text: "Text copied" });
        } catch {
            setMessage({ type: "error", text: "Copy is blocked here. Select the text and copy it manually." });
        }
    };

    const downloadText = () =>
        saveBlob(new Blob([text], { type: "text/plain;charset=utf-8" }), `${baseName(file?.name)}.txt`);

    const fieldsForSave = () => ({ nature, ...fields });

    const saveToServer = async () => {
        setSaving(true);
        setMessage(null);
        try {
            const fd = new FormData();
            fd.append("action", "save");
            if (file && file.size > 0) fd.append("pdf", file, file.name);
            fd.append("file_name", file?.name || "document.pdf");
            fd.append("text", text);
            fd.append("fields", JSON.stringify(fieldsForSave()));
            fd.append("page_count", String(result?.pageCount || ""));
            fd.append("used_ocr", result?.usedOcr ? "1" : "0");
            fd.append("uploaded_by", user.name);
            fd.append("uploaded_by_uid", user.uid);
            const res = await apiFetch(API, { method: "POST", body: fd });
            const json = await res.json();
            setDocId(json.id);
            setMessage({ type: "ok", text: `Saved on the server (document #${json.id})` });
            loadHistory(historySearch);
            return json.id;
        } catch (err) {
            setMessage({ type: "error", text: err.message });
            return null;
        } finally {
            setSaving(false);
        }
    };

    /* ---------- Tally voucher ---------- */
    const entries = useMemo(() => {
        const list = [
            { key: "mainLedger", label: nature === "sales" ? "Sales ledger" : "Purchase ledger", amount: num(fields.taxable_value) },
            { key: "cgst", label: "CGST ledger", amount: num(fields.cgst) },
            { key: "sgst", label: "SGST ledger", amount: num(fields.sgst) },
            { key: "igst", label: "IGST ledger", amount: num(fields.igst) },
            { key: "roundOff", label: "Round off ledger", amount: num(fields.round_off) },
        ];
        return list.map((e) => ({ ...e, ledger: map[e.key] || "" }));
    }, [fields, map, nature]);

    const entriesSum = round2(entries.reduce((s, e) => s + e.amount, 0));
    const invoiceTotal = num(fields.total);
    const difference = round2(invoiceTotal - entriesSum);

    const buildVoucher = () => ({
        nature,
        voucher_type: map.voucherType,
        date: fields.invoice_date,
        voucher_number: voucherNo,
        reference: fields.invoice_no,
        party_ledger: fields.party_name,
        narration,
        entries: entries.filter((e) => e.amount !== 0).map((e) => ({ ledger: e.ledger, amount: e.amount })),
    });

    const voucherProblems = () => {
        const p = [];
        if (!fields.party_name.trim()) p.push("Party ledger is empty");
        if (!fields.invoice_date) p.push("Invoice date is empty");
        if (!map.voucherType.trim()) p.push("Voucher type is empty");
        entries.forEach((e) => {
            if (e.amount !== 0 && !e.ledger.trim()) p.push(`${e.label} is not chosen`);
        });
        if (entriesSum <= 0) p.push("Taxable value is empty");
        if (invoiceTotal && Math.abs(difference) >= 0.01)
            p.push(`Ledger amounts (${money(entriesSum)}) do not match the invoice total (${money(invoiceTotal)}). Fix the amounts or enter the round off.`);
        return p;
    };

    const sendToTally = async ({ mode = "push", force = false } = {}) => {
        const problems = voucherProblems();
        if (problems.length) {
            setMessage({ type: "error", text: problems.join(" · ") });
            return;
        }
        if (mode === "push") {
            const unknown = [fields.party_name, ...entries.filter((e) => e.amount !== 0).map((e) => e.ledger)].filter(unknownLedger);
            if (unknown.length && !window.confirm(`These ledgers were not found in Tally:\n\n${unknown.join("\n")}\n\nSend anyway?`)) return;
            if (!force && !window.confirm(`Create a ${map.voucherType} voucher in Tally for ₹${money(entriesSum)} (${fields.party_name})?`)) return;
        }

        setPushing(true);
        setMessage(null);
        try {
            // Keep a record of what was sent: save first if not saved yet.
            let id = docId;
            if (mode === "push" && !id) id = await saveToServer();

            const res = await fetchTally({ mode, force, doc_id: id, voucher: buildVoucher() });
            if (mode === "xml") {
                await saveBlob(new Blob([res.xml], { type: "application/xml" }), `${baseName(file?.name)}_tally.xml`);
                setMessage({ type: "ok", text: "Tally XML downloaded. In Tally: Import > Transactions, and choose this file." });
            } else {
                setMessage({ type: "ok", text: `${res.message} (₹${money(res.total)})` });
                loadHistory(historySearch);
            }
        } catch (err) {
            if (err.duplicate) {
                if (window.confirm(`${err.message}\n\nSend it again?`)) {
                    setPushing(false);
                    return sendToTally({ mode, force: true });
                }
            } else {
                setMessage({ type: "error", text: err.message });
            }
            loadHistory(historySearch);
        } finally {
            setPushing(false);
        }
    };

    // Like apiFetch, but keeps the "duplicate" flag of a 409 answer.
    const fetchTally = async (payload) => {
        let res;
        try {
            res = await apiFetch(API, { method: "POST", body: JSON.stringify({ action: "tally", ...payload }) });
        } catch (err) {
            if (/already sent to Tally/i.test(err.message)) err.duplicate = true;
            throw err;
        }
        return res.json();
    };

    /* ---------- history actions ---------- */
    const openSaved = async (row) => {
        try {
            const res = await apiFetch(`${API}?action=get&id=${row.id}`);
            const { data } = await res.json();
            setFile(new File([], data.file_name || "document.pdf"));
            setResult({ pageCount: data.page_count, pages: [], usedOcr: !!Number(data.used_ocr) });
            setText(data.text_content || "");
            setDocId(data.id);
            const f = data.fields || {};
            if (f.nature) setNature(f.nature === "sales" ? "sales" : "purchase");
            setFields({ ...EMPTY_FIELDS, ...Object.fromEntries(Object.keys(EMPTY_FIELDS).map((k) => [k, toStr(f[k])])) });
            setMessage({ type: "ok", text: `Opened saved document #${data.id}` });
            setError("");
            window.scrollTo({ top: 0, behavior: "smooth" });
        } catch (err) {
            setMessage({ type: "error", text: err.message });
        }
    };

    const downloadSaved = async (row) => {
        try {
            const res = await apiFetch(`${API}?action=file&id=${row.id}`);
            await saveBlob(await res.blob(), row.file_name || "document.pdf");
        } catch (err) {
            alert(err.message);
        }
    };

    const deleteSaved = async (row) => {
        if (!window.confirm(`Delete "${row.file_name}" from the server?`)) return;
        try {
            await apiFetch(API, { method: "POST", body: JSON.stringify({ action: "delete", id: row.id }) });
            if (docId === row.id) setDocId(null);
            loadHistory(historySearch);
        } catch (err) {
            alert(err.message);
        }
    };

    const hasDoc = !!text || !!result;
    const setField = (k) => (e) => setFields((f) => ({ ...f, [k]: e.target.value }));

    const ledgerInput = (value, onChange, placeholder) => (
        <>
            <input
                className={`${inputCls} ${unknownLedger(value) ? "border-amber-500 ring-1 ring-amber-400" : ""}`}
                list="pdfreader-ledgers"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
            />
            {unknownLedger(value) && <span className="text-[11px] text-amber-700">Not found in Tally</span>}
        </>
    );

    return (
        <>
            <Banner />
            <div className="max-w-6xl mx-auto px-4 py-6">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div>
                        <h2 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
                            <FileText className="text-blue-600" /> PDF Reader
                        </h2>
                        <p className="text-sm text-gray-500">Read text from a PDF, save it, or send the invoice to Tally.</p>
                    </div>
                    <label className="text-sm text-gray-600 flex items-center gap-2">
                        OCR
                        <select
                            className="border border-gray-300 rounded-lg px-2 py-1 text-sm"
                            value={settings.ocr}
                            onChange={(e) => updateSettings({ ocr: e.target.value })}
                            title="OCR reads scanned pages (images). Auto uses it only for pages with no text."
                        >
                            <option value="auto">Auto (scanned pages)</option>
                            <option value="always">Always</option>
                            <option value="never">Off</option>
                        </select>
                    </label>
                </div>

                {/* ---------- pick a file ---------- */}
                <div
                    onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={onDrop}
                    onClick={() => !reading && fileInput.current?.click()}
                    className={`cursor-pointer rounded-2xl border-2 border-dashed p-6 sm:p-8 text-center transition ${
                        dragOver ? "border-blue-500 bg-blue-50" : "border-gray-300 bg-white hover:border-blue-400"
                    }`}
                >
                    <input ref={fileInput} type="file" accept="application/pdf,.pdf" className="hidden" onChange={onPick} />
                    {reading ? (
                        <div className="flex flex-col items-center gap-2 text-blue-700">
                            <Loader2 className="animate-spin" size={32} />
                            <span className="text-sm font-medium">{progress}</span>
                        </div>
                    ) : (
                        <div className="flex flex-col items-center gap-2 text-gray-600">
                            <Upload size={32} className="text-blue-600" />
                            <span className="font-semibold">Tap to choose a PDF</span>
                            <span className="text-xs text-gray-400">or drop it here · invoices, bills, statements, quotations</span>
                            {file && <span className="text-xs text-gray-500 mt-1">Current: {file.name}</span>}
                        </div>
                    )}
                </div>

                {error && <div className="mt-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-2">{error}</div>}
                {message && (
                    <div
                        className={`mt-3 rounded-lg text-sm px-4 py-2 border ${
                            message.type === "ok" ? "bg-green-50 border-green-200 text-green-800" : "bg-red-50 border-red-200 text-red-700"
                        }`}
                    >
                        {message.text}
                    </div>
                )}

                {/* ---------- result ---------- */}
                {hasDoc && (
                    <div className="mt-5 bg-white rounded-2xl shadow border border-gray-100">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 pt-3">
                            <div className="flex gap-1">
                                {[
                                    ["text", "Text"],
                                    ["tally", "Invoice → Tally"],
                                ].map(([key, label]) => (
                                    <button
                                        key={key}
                                        onClick={() => setTab(key)}
                                        className={`px-4 py-2 text-sm font-semibold rounded-t-lg border-b-2 ${
                                            tab === key ? "border-blue-600 text-blue-700" : "border-transparent text-gray-500"
                                        }`}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                            <div className="text-xs text-gray-500 pb-2">
                                {result?.pageCount ? `${result.pageCount} page${result.pageCount > 1 ? "s" : ""}` : ""}
                                {result?.usedOcr ? " · OCR used" : ""}
                                {docId ? ` · saved #${docId}` : ""}
                            </div>
                        </div>

                        {tab === "text" && (
                            <div className="p-4">
                                <textarea
                                    className="w-full h-[50vh] min-h-[260px] font-mono text-xs sm:text-sm border border-gray-300 rounded-lg p-3 focus:outline-none focus:ring-2 focus:ring-blue-500 whitespace-pre"
                                    value={text}
                                    onChange={(e) => setText(e.target.value)}
                                    spellCheck={false}
                                />
                                <div className="flex flex-wrap gap-2 mt-3">
                                    <button className={`${btn} bg-gray-100 text-gray-800`} onClick={copyText} disabled={!text}>
                                        <Copy size={16} /> Copy
                                    </button>
                                    <button className={`${btn} bg-gray-100 text-gray-800`} onClick={downloadText} disabled={!text}>
                                        <Download size={16} /> Download .txt
                                    </button>
                                    <button className={`${btn} bg-blue-600 text-white`} onClick={saveToServer} disabled={saving || !text}>
                                        {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Save to server
                                    </button>
                                    <button className={`${btn} bg-emerald-600 text-white`} onClick={() => setTab("tally")}>
                                        <Send size={16} /> Send to Tally…
                                    </button>
                                </div>
                            </div>
                        )}

                        {tab === "tally" && (
                            <div className="p-4 space-y-5">
                                <datalist id="pdfreader-ledgers">
                                    {ledgers.map((l) => (
                                        <option key={l.name} value={l.name}>{l.group}</option>
                                    ))}
                                </datalist>

                                <div className="flex flex-wrap items-end gap-3">
                                    <Field label="This invoice is a">
                                        <select
                                            className={inputCls}
                                            value={nature}
                                            onChange={(e) => {
                                                setNature(e.target.value);
                                                applyDetected(text, e.target.value);
                                            }}
                                        >
                                            <option value="purchase">Purchase (bill from a supplier)</option>
                                            <option value="sales">Sales (our invoice to a customer)</option>
                                        </select>
                                    </Field>
                                    <Field label="Our GSTIN (to pick the other party's)" className="min-w-[220px]">
                                        <input
                                            className={inputCls}
                                            value={settings.ownGstin}
                                            onChange={(e) => updateSettings({ ownGstin: e.target.value.toUpperCase() })}
                                            onBlur={() => applyDetected(text)}
                                            placeholder="32XXXXX0000X1Z5"
                                        />
                                    </Field>
                                    <button className={`${btn} bg-gray-100 text-gray-700`} onClick={() => applyDetected(text)} title="Detect the fields again from the text">
                                        <RefreshCw size={16} /> Detect again
                                    </button>
                                </div>

                                {/* invoice fields */}
                                <section>
                                    <h3 className="font-bold text-gray-800 mb-2">Invoice details <span className="text-xs font-normal text-gray-400">(check them: detected automatically)</span></h3>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                                        <Field label="Invoice no"><input className={inputCls} value={fields.invoice_no} onChange={setField("invoice_no")} /></Field>
                                        <Field label="Invoice date"><input type="date" className={inputCls} value={fields.invoice_date} onChange={setField("invoice_date")} /></Field>
                                        <Field label="Party GSTIN"><input className={inputCls} value={fields.party_gstin} onChange={setField("party_gstin")} /></Field>
                                        <Field label={`Party ledger in Tally (${nature === "sales" ? "customer" : "supplier"})`} className="sm:col-span-2 lg:col-span-1">
                                            {ledgerInput(fields.party_name, (v) => setFields((f) => ({ ...f, party_name: v })), "Exact ledger name")}
                                        </Field>
                                        <Field label="Taxable value"><input inputMode="decimal" className={inputCls} value={fields.taxable_value} onChange={setField("taxable_value")} /></Field>
                                        <Field label="CGST"><input inputMode="decimal" className={inputCls} value={fields.cgst} onChange={setField("cgst")} /></Field>
                                        <Field label="SGST"><input inputMode="decimal" className={inputCls} value={fields.sgst} onChange={setField("sgst")} /></Field>
                                        <Field label="IGST"><input inputMode="decimal" className={inputCls} value={fields.igst} onChange={setField("igst")} /></Field>
                                        <Field label="Round off (+/−)"><input inputMode="decimal" className={inputCls} value={fields.round_off} onChange={setField("round_off")} /></Field>
                                        <Field label="Invoice total"><input inputMode="decimal" className={inputCls} value={fields.total} onChange={setField("total")} /></Field>
                                    </div>
                                </section>

                                {/* ledger mapping */}
                                <section>
                                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                                        <h3 className="font-bold text-gray-800">Tally voucher <span className="text-xs font-normal text-gray-400">(ledgers are remembered on this device)</span></h3>
                                        <button className="text-xs text-blue-700 inline-flex items-center gap-1" onClick={loadLedgers} disabled={ledgersLoading}>
                                            {ledgersLoading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                                            {ledgers.length ? `${ledgers.length} ledgers from Tally` : "Load ledgers from Tally"}
                                        </button>
                                    </div>
                                    {ledgersError && <p className="text-xs text-amber-700 mb-2">Could not load ledgers from Tally: {ledgersError}. You can still type the names.</p>}

                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
                                        <Field label="Voucher type"><input className={inputCls} value={map.voucherType} onChange={(e) => updateMap("voucherType", e.target.value)} /></Field>
                                        <Field label="Voucher no (empty = Tally numbers it)"><input className={inputCls} value={voucherNo} onChange={(e) => setVoucherNo(e.target.value)} /></Field>
                                        <Field label="Narration"><input className={inputCls} value={narration} onChange={(e) => setNarration(e.target.value)} /></Field>
                                    </div>

                                    <div className="overflow-x-auto">
                                        <table className="w-full text-sm">
                                            <thead>
                                                <tr className="text-left text-xs text-gray-500 border-b">
                                                    <th className="py-2 pr-2">Entry</th>
                                                    <th className="py-2 pr-2">Tally ledger</th>
                                                    <th className="py-2 text-right">{nature === "sales" ? "Cr" : "Dr"} amount</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {entries.map((e) => (
                                                    <tr key={e.key} className={`border-b last:border-0 ${e.amount === 0 ? "opacity-50" : ""}`}>
                                                        <td className="py-2 pr-2 text-gray-700 text-xs sm:text-sm sm:whitespace-nowrap">{e.label}</td>
                                                        <td className="py-2 pr-2 w-full">{ledgerInput(e.ledger, (v) => updateMap(e.key, v), "Ledger name")}</td>
                                                        <td className="py-2 text-right font-mono whitespace-nowrap text-xs sm:text-sm">{e.amount ? money(e.amount) : "—"}</td>
                                                    </tr>
                                                ))}
                                                <tr className="font-semibold">
                                                    <td className="py-2 pr-2" colSpan={2}>
                                                        {fields.party_name || "Party"} <span className="text-xs font-normal text-gray-500">({nature === "sales" ? "Dr" : "Cr"})</span>
                                                    </td>
                                                    <td className="py-2 text-right font-mono whitespace-nowrap text-xs sm:text-sm">{money(entriesSum)}</td>
                                                </tr>
                                            </tbody>
                                        </table>
                                    </div>
                                    {invoiceTotal > 0 && Math.abs(difference) >= 0.01 && (
                                        <p className="text-xs text-red-600 mt-1">
                                            Differs from the invoice total {money(invoiceTotal)} by {money(difference)}.
                                            {Math.abs(difference) < 1 && (
                                                <button className="ml-2 underline" onClick={() => setFields((f) => ({ ...f, round_off: toStr(round2(num(f.round_off) + difference)) }))}>
                                                    Put it in round off
                                                </button>
                                            )}
                                        </p>
                                    )}
                                </section>

                                <div className="flex flex-wrap gap-2">
                                    <button className={`${btn} bg-emerald-600 text-white`} onClick={() => sendToTally({ mode: "push" })} disabled={pushing}>
                                        {pushing ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Send to Tally
                                    </button>
                                    <button className={`${btn} bg-gray-100 text-gray-800`} onClick={() => sendToTally({ mode: "xml" })} disabled={pushing}>
                                        <FileCode size={16} /> Download Tally XML
                                    </button>
                                    <button className={`${btn} bg-blue-600 text-white`} onClick={saveToServer} disabled={saving}>
                                        {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Save to server
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* ---------- saved documents ---------- */}
                <div className="mt-8 bg-white rounded-2xl shadow border border-gray-100 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                        <h3 className="font-bold text-gray-800">Saved documents</h3>
                        <form
                            className="flex gap-2"
                            onSubmit={(e) => {
                                e.preventDefault();
                                loadHistory(historySearch);
                            }}
                        >
                            <input
                                className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm w-48 sm:w-64"
                                placeholder="Search file, text, party, invoice"
                                value={historySearch}
                                onChange={(e) => setHistorySearch(e.target.value)}
                            />
                            <button className={`${btn} bg-gray-100 text-gray-700 px-3 py-1.5`} type="submit">
                                {historyLoading ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}
                            </button>
                        </form>
                    </div>

                    {history.length === 0 ? (
                        <p className="text-sm text-gray-400">{historyLoading ? "Loading…" : "Nothing saved yet."}</p>
                    ) : (
                        <ul className="divide-y">
                            {history.map((row) => (
                                <li key={row.id} className="py-3 flex flex-wrap items-center gap-3 justify-between">
                                    <div className="min-w-0">
                                        <div className="font-medium text-gray-800 truncate max-w-[70vw] sm:max-w-md">{row.file_name}</div>
                                        <div className="text-xs text-gray-500">
                                            #{row.id} · {formatDateTime(row.created_at)}
                                            {row.uploaded_by ? ` · ${row.uploaded_by}` : ""}
                                            {row.page_count ? ` · ${row.page_count} pg` : ""}
                                            {row.fields?.invoice_no ? ` · Inv ${row.fields.invoice_no}` : ""}
                                            {row.fields?.total ? ` · ₹${money(row.fields.total)}` : ""}
                                        </div>
                                        {row.tally_status === "pushed" && (
                                            <span className="inline-block mt-1 text-[11px] font-semibold bg-green-100 text-green-800 rounded px-2 py-0.5">
                                                In Tally ({row.tally_voucher_type}) · {formatDateTime(row.tally_pushed_at)}
                                            </span>
                                        )}
                                        {row.tally_status === "error" && (
                                            <span className="inline-block mt-1 text-[11px] font-semibold bg-red-100 text-red-700 rounded px-2 py-0.5" title={row.tally_error}>
                                                Tally error: {String(row.tally_error || "").slice(0, 80)}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex gap-1">
                                        <button className="p-2 rounded-lg hover:bg-gray-100 text-blue-700" title="Open text" onClick={() => openSaved(row)}>
                                            <Eye size={18} />
                                        </button>
                                        {!!Number(row.has_file) && (
                                            <button className="p-2 rounded-lg hover:bg-gray-100 text-gray-700" title="Download PDF" onClick={() => downloadSaved(row)}>
                                                <Download size={18} />
                                            </button>
                                        )}
                                        <button className="p-2 rounded-lg hover:bg-gray-100 text-red-600" title="Delete" onClick={() => deleteSaved(row)}>
                                            <Trash2 size={18} />
                                        </button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>
        </>
    );
}

import Banner from "../../components/Banner/Banner.jsx";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { auth, db } from "../../components/firebase";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import {
    ArrowLeft, Camera, ClipboardPaste, Paperclip, FileCode, FileSearch, Loader2, Plus, RefreshCw, Send, Settings, Trash2, Upload, X,
} from "lucide-react";
import { apiFetch } from "../../api/apiClient";
import { extractDocumentText } from "./docText";
import { buildMatcher, confidenceOf, parseEnquiryLines, parseOrderInfo, phraseKey } from "./enquiryMatcher";

/*
 * Enquiry → Quotation (Tally Sales Order). Free: no paid AI.
 *   1. Upload the enquiry PDF / photo (or paste a WhatsApp message).
 *   2. It is read in the browser (pdf.js, Tesseract OCR) and split into lines.
 *   3. Each line is matched to a stock item; corrections are remembered.
 *   4. Rates: last rate to this party, else the selling price.
 *   5. Create the Sales Order in Tally (or download the XML).
 */

const API = "/serverphp/enquiry_quotation.php";
const ENQUIRY_API = "/serverphp/enquiry_report.php"; // Enquiry Capture

// enquiry attachments this page can read (PDF / photo)
const isReadable = (f) => /pdf|image\//i.test(f?.file_type || "") || /\.(pdf|jpe?g|png|webp)$/i.test(f?.original_name || "");
const attachmentUrl = (f) => {
    const stored = f?.stored_name || (f?.file_url ? decodeURIComponent(String(f.file_url).split("/").pop().split("?")[0]) : "");
    return `${ENQUIRY_API}?download=1&stored_name=${encodeURIComponent(stored)}&filename=${encodeURIComponent(f?.original_name || stored)}`;
};
const SETTINGS_KEY = "enquiryQuotationSettings.v1";

const DEFAULTS = {
    voucherType: "Sales Order",
    salesLedger: "",
    cgstLedger: "",
    sgstLedger: "",
    igstLedger: "",
    roundOffLedger: "",
    godown: "",
    ownStateCode: "32",
    ownGstin: "32AALFE1209Q1ZC", // Everest Agencies
    rateMode: "party", // party | price | none
    // Extra lines below the items (handling, transport, discount…), set up in "Charges setup".
    // sign 1 = added to the bill, -1 = less (discount). gst "" = same as the items' highest rate.
    chargeTypes: [
        { name: "Handling Charges", ledger: "", sign: 1, mode: "amt", gst: "" },
        { name: "Transportation Charges", ledger: "", sign: 1, mode: "amt", gst: "" },
        { name: "Packing & Forwarding", ledger: "", sign: 1, mode: "amt", gst: "" },
        { name: "Discount", ledger: "", sign: -1, mode: "amt", gst: "" },
    ],
};

// Used to suggest a Tally ledger for a charge type that has none yet
const CHARGE_HINTS = [
    [/handling/i, /handling/i],
    [/transport|freight/i, /transport|freight|carriage|cartage/i],
    [/packing|forwarding/i, /packing|forwarding/i],
    [/loading|hamali/i, /loading|unloading|hamali/i],
    [/discount/i, /discount/i],
];
let chargeSeq = 1;

// GST state codes, for the place of supply (delivery state)
const GST_STATES = [
    ["01", "Jammu & Kashmir"], ["02", "Himachal Pradesh"], ["03", "Punjab"], ["04", "Chandigarh"], ["05", "Uttarakhand"],
    ["06", "Haryana"], ["07", "Delhi"], ["08", "Rajasthan"], ["09", "Uttar Pradesh"], ["10", "Bihar"], ["11", "Sikkim"],
    ["12", "Arunachal Pradesh"], ["13", "Nagaland"], ["14", "Manipur"], ["15", "Mizoram"], ["16", "Tripura"], ["17", "Meghalaya"],
    ["18", "Assam"], ["19", "West Bengal"], ["20", "Jharkhand"], ["21", "Odisha"], ["22", "Chhattisgarh"], ["23", "Madhya Pradesh"],
    ["24", "Gujarat"], ["26", "Dadra & Nagar Haveli and Daman & Diu"], ["27", "Maharashtra"], ["29", "Karnataka"], ["30", "Goa"],
    ["31", "Lakshadweep"], ["32", "Kerala"], ["33", "Tamil Nadu"], ["34", "Puducherry"], ["35", "Andaman & Nicobar Islands"],
    ["36", "Telangana"], ["37", "Andhra Pradesh"], ["38", "Ladakh"], ["97", "Other Territory"],
];
const stateName = (code) => GST_STATES.find(([c]) => c === code)?.[1] || code;

const loadSettings = () => {
    try {
        return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null") || {}) };
    } catch {
        return DEFAULTS;
    }
};
const storeSettings = (s) => {
    try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch {
        // storage blocked
    }
};

const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z][Z72][0-9A-Z]\b/g;
const num = (v) => {
    const n = Number(String(v ?? "").replace(/,/g, ""));
    return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;
const money = (n) => num(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const fmtDate = (v) => {
    if (!v) return "";
    const d = new Date(String(v).replace(" ", "T"));
    return isNaN(d) ? v : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};
let rowSeq = 1;
const chargeAmount = (c, itemsSub) => {
    const v = num(c.value);
    const amt = c.mode === "pct" ? round2((itemsSub * v) / 100) : round2(v);
    return c.sign < 0 ? -amt : amt;
};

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

const input = "w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500";
const btn = "inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold shadow-sm disabled:opacity-50 disabled:cursor-not-allowed";
const BADGE = {
    learned: "bg-purple-100 text-purple-800",
    high: "bg-green-100 text-green-800",
    check: "bg-amber-100 text-amber-800",
    low: "bg-red-100 text-red-700",
    none: "bg-red-100 text-red-700",
    manual: "bg-blue-100 text-blue-800",
};
const BADGE_TEXT = { learned: "learned", high: "good match", check: "please check", low: "weak match", none: "not found", manual: "chosen" };

function Labeled({ label, children, className = "" }) {
    return (
        <label className={`block ${className}`}>
            <span className="block text-[11px] font-semibold text-gray-500 mb-0.5">{label}</span>
            {children}
        </label>
    );
}

/* ---------- item picker: type to search, suggestions under it ---------- */
function ItemPicker({ row, matcher, onPick }) {
    const [text, setText] = useState(row.item?.name || "");
    const [open, setOpen] = useState(false);
    useEffect(() => setText(row.item?.name || ""), [row.item]);

    const results = useMemo(() => {
        if (!open || !matcher) return [];
        const q = text && text !== row.item?.name ? text : row.description;
        const fromSearch = matcher.search(q, 12);
        const cands = row.candidates.map((c) => c.item);
        return [...new Map([...cands, ...fromSearch].map((it) => [it.name, it])).values()].slice(0, 12);
    }, [open, text, matcher, row]);

    return (
        <div className="relative">
            <input
                className={`${input} ${row.item ? "" : "border-red-400"}`}
                value={text}
                placeholder="Search stock item…"
                onFocus={() => setOpen(true)}
                onBlur={() => setTimeout(() => setOpen(false), 200)}
                onChange={(e) => {
                    setText(e.target.value);
                    setOpen(true);
                }}
            />
            {open && results.length > 0 && (
                <ul className="absolute z-30 mt-1 w-full max-h-64 overflow-auto bg-white border border-gray-200 rounded-lg shadow-lg text-sm">
                    {results.map((it) => (
                        <li
                            key={it.name}
                            onMouseDown={(e) => {
                                e.preventDefault();
                                onPick(it);
                                setOpen(false);
                            }}
                            className={`px-3 py-2 cursor-pointer hover:bg-blue-50 ${it.name === row.item?.name ? "bg-blue-50 font-semibold" : ""}`}
                        >
                            <div>{it.name}</div>
                            <div className="text-[11px] text-gray-400">
                                {[it.group, it.unit, it.price ? `₹${money(it.price)}` : ""].filter(Boolean).join(" · ")}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

export default function EnquiryQuotation() {
    const [user, setUser] = useState({ name: "", uid: "" });
    const [settings, setSettings] = useState(loadSettings);
    const [showSettings, setShowSettings] = useState(false);

    const [items, setItems] = useState([]);
    const [aliases, setAliases] = useState([]);
    const [itemsLoading, setItemsLoading] = useState(false);
    const [itemsError, setItemsError] = useState("");

    const [file, setFile] = useState(null);
    const [pasteMode, setPasteMode] = useState(false);
    const [pasteText, setPasteText] = useState("");
    const [reading, setReading] = useState(false);
    const [progress, setProgress] = useState("");
    const [enquiryText, setEnquiryText] = useState("");
    const [showText, setShowText] = useState(false);

    const [rows, setRows] = useState([]);
    const [party, setParty] = useState(null); // {name, gstin, address}
    const [partyQuery, setPartyQuery] = useState("");
    const [partyResults, setPartyResults] = useState([]);
    const [partyRates, setPartyRates] = useState({});
    const [orderDate, setOrderDate] = useState(today());
    const [orderNo, setOrderNo] = useState("");
    const [reference, setReference] = useState("");
    const [narration, setNarration] = useState("");
    const [taxMode, setTaxMode] = useState("auto"); // auto | intra | inter | none
    const [charges, setCharges] = useState([]); // {id, name, ledger, sign, mode: amt|pct, value, gst}
    const [showChargeSetup, setShowChargeSetup] = useState(false);
    const [deliveryState, setDeliveryState] = useState(""); // GST state code of the delivery address; "" = party's state

    const [recordId, setRecordId] = useState(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState(null);
    const [history, setHistory] = useState([]);
    const [masters, setMasters] = useState({ ledgers: [], godowns: [] });
    const [mastersState, setMastersState] = useState(""); // "", "loading", "ok", error text

    // opened from Enquiry Capture: /enquiryquotation?enquiry=<id>
    const [searchParams, setSearchParams] = useSearchParams();
    const [linked, setLinked] = useState(null); // the enquiry_report row
    const [linkedState, setLinkedState] = useState(""); // "", "loading", "ready", "done", error text
    const linkedRef = useRef(null);
    linkedRef.current = linked;
    const enquiryNarration = () => (linkedRef.current?.enquiry_no ? `Enquiry ${linkedRef.current.enquiry_no}` : "");

    const fileInput = useRef(null);
    const cameraInput = useRef(null);

    const matcher = useMemo(() => (items.length ? buildMatcher(items, aliases) : null), [items, aliases]);

    const updateSettings = (patch) =>
        setSettings((prev) => {
            const next = { ...prev, ...patch };
            storeSettings(next);
            return next;
        });

    /* ---------- user ---------- */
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
                console.error(err);
            }
            setUser({ name, uid: u.uid });
        });
        return () => unsub();
    }, []);

    /* ---------- stock items + learned matches ---------- */
    const loadItems = useCallback(async (refresh = false) => {
        setItemsLoading(true);
        setItemsError("");
        try {
            const [r1, r2] = await Promise.all([
                apiFetch(`${API}?action=items${refresh ? "&refresh=1" : ""}`),
                apiFetch(`${API}?action=aliases`),
            ]);
            setItems((await r1.json()).data || []);
            setAliases((await r2.json()).data || []);
        } catch (err) {
            setItemsError(err.message);
        } finally {
            setItemsLoading(false);
        }
    }, []);

    const loadHistory = useCallback(async () => {
        try {
            const res = await apiFetch(`${API}?action=list`);
            setHistory((await res.json()).data || []);
        } catch (err) {
            console.error(err);
        }
    }, []);

    useEffect(() => {
        loadItems();
        loadHistory();
    }, [loadItems, loadHistory]);

    /* ---------- ledger + godown names from Tally; fills empty settings ---------- */
    const loadMasters = useCallback(async ({ fillEmpty = true } = {}) => {
        setMastersState("loading");
        try {
            const res = await apiFetch(`${API}?action=tally_masters`);
            const json = await res.json();
            const ledgers = json.ledgers || [];
            const godowns = json.godowns || [];
            setMasters({ ledgers, godowns });
            setMastersState(ledgers.length ? "ok" : "Tally returned no ledgers. Is a company open in Tally?");
            if (!fillEmpty || !ledgers.length) return;

            const inGroup = (re) => ledgers.filter((l) => re.test(l.group || ""));
            const pick = (list, ...prefs) => {
                for (const re of prefs) {
                    const hit = list.find((l) => re.test(l.name));
                    if (hit) return hit.name;
                }
                return "";
            };
            const taxes = inGroup(/duties\s*&?\s*taxes|tax/i);
            const sales = inGroup(/sales\s*accounts?/i);
            const suggestion = {
                salesLedger: pick(sales, /gst.*18|18.*gst/i, /\bgst\b/i, /local|intra|kerala/i, /sales/i) || sales[0]?.name || "",
                cgstLedger: pick(taxes, /output.*cgst|cgst.*output/i, /cgst/i),
                sgstLedger: pick(taxes, /output.*sgst|sgst.*output/i, /sgst|utgst/i),
                igstLedger: pick(taxes, /output.*igst|igst.*output/i, /igst/i),
                roundOffLedger: pick(ledgers, /round(?:ed)?\s*-?\s*off|rounding/i),
                godown: pick(godowns, /main\s*location/i) || godowns[0]?.name || "",
            };
            setSettings((prev) => {
                const next = { ...prev };
                Object.entries(suggestion).forEach(([k, v]) => {
                    if (v && !String(prev[k] || "").trim()) next[k] = v;
                });
                storeSettings(next);
                return next;
            });
        } catch (err) {
            setMastersState(err.message);
        }
    }, []);

    // First use on a device: fetch the names from Tally instead of asking for them.
    useEffect(() => {
        if (!settings.salesLedger || !settings.cgstLedger || !settings.sgstLedger) loadMasters();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const salesLedgers = useMemo(() => masters.ledgers.filter((l) => /sales/i.test(l.group || "")), [masters]);
    const taxLedgers = useMemo(() => masters.ledgers.filter((l) => /tax/i.test(l.group || "")), [masters]);

    /* ---------- rates ---------- */
    const rateFor = useCallback(
        (item, rates = partyRates) => {
            if (!item || settings.rateMode === "none") return { rate: "", source: "" };
            const pr = rates[item.name];
            if (settings.rateMode === "party" && pr?.rate) {
                return { rate: pr.rate, source: `last to party ${fmtDate(pr.date)}` };
            }
            if (item.price) return { rate: item.price, source: "selling price" };
            if (item.last_rate) return { rate: item.last_rate, source: "last sale rate" };
            return { rate: "", source: "no rate" };
        },
        [partyRates, settings.rateMode]
    );

    const rowFromItem = (row, item, rates) => {
        const r = rateFor(item, rates);
        return {
            ...row,
            item,
            unit: item?.unit || row.enquiryUnit || "Nos",
            // the customer's PO rate / GST % win over our price list
            gst: row.poGst ?? item?.gst ?? row.gst ?? 18,
            rate: row.rateEdited ? row.rate : row.poRate ?? r.rate,
            rateSource: row.rateEdited ? row.rateSource : row.poRate != null ? "PO rate" : r.source,
            godown: item?.godown || "",
        };
    };

    /* ---------- read the enquiry ---------- */
    const processText = (text) => {
        setEnquiryText(text);
        if (!matcher) {
            setMessage({ type: "error", text: "Stock items are not loaded yet. Press “Reload items” and try again." });
            return;
        }
        const lines = parseEnquiryLines(text);
        const newRows = [];
        lines.forEach((l) => {
            const candidates = matcher.match(l.description, 6);
            const best = candidates[0];
            // headings / addresses: no quantity and nothing in stock looks like them
            if (l.qty === null && (!best || best.score < 0.55)) return;
            const conf = best ? confidenceOf(best.score, best.learned) : "none";
            const base = {
                id: rowSeq++,
                raw: l.raw,
                description: l.description,
                qty: l.qty ?? 1,
                qtyGuessed: l.qty === null,
                enquiryUnit: l.unit,
                candidates,
                confidence: conf,
                discount: l.discount ?? 0,
                rateEdited: false,
                poRate: l.rate ?? null,
                poGst: l.gst ?? null,
                poCheck: !!l.check,
            };
            newRows.push(rowFromItem(base, best && best.score >= 0.35 ? best.item : null, partyRates));
        });
        setRows(newRows);

        // customer's PO number / date -> reference and narration
        const info = parseOrderInfo(text);
        const isPo = lines.some((l) => l.rate != null) || /purchase\s*order|p\.?\s*o\.?\s*no/i.test(text);
        if (info.number) setReference((r) => r || info.number);
        if (info.number || info.project || info.place) {
            const dt = info.date ? info.date.split("-").reverse().join("-") : "";
            const parts = [
                info.number ? `${isPo ? "PO" : "Ref"} ${info.number}${dt ? ` dt ${dt}` : ""}` : "",
                info.project ? `Project: ${info.project}` : "",
                info.place && info.place !== info.project ? `Delivery: ${info.place}` : "",
            ].filter(Boolean);
            const base = enquiryNarration();
            setNarration((n) => (!n || n === base ? [base, ...parts].filter(Boolean).join(", ") : n));
        }

        // party from a GSTIN printed on the enquiry
        const own = settings.ownGstin.trim().toUpperCase();
        const gstins = [...new Set((text.toUpperCase().match(GSTIN_RE) || []).map((g) => g.slice(0, 13) + "Z" + g.slice(14)))].filter((g) => g !== own);
        if (gstins.length) findPartyByGstin(gstins[0]);

        const found = newRows.filter((r) => r.item).length;
        setMessage({
            type: newRows.length ? "ok" : "error",
            text: newRows.length
                ? `${isPo && info.number ? `Purchase order ${info.number}: ` : ""}${newRows.length} item lines found, ${found} matched to stock items. Check the yellow and red ones.`
                : "No item lines were found in this enquiry. Try a clearer photo, or paste the text.",
        });
        return { rows: newRows.length, gstinFound: gstins.length > 0 };
    };

    const readFile = async (f) => {
        if (!f) return;
        setFile(f);
        setRows([]);
        setRecordId(null);
        setMessage(null);
        setReference("");
        setNarration(enquiryNarration());
        setParty(null);
        setPartyQuery("");
        setPartyRates({});
        setCharges([]);
        setDeliveryState("");
        setReading(true);
        let result = null;
        try {
            const r = await extractDocumentText(f, {
                onProgress: ({ page, total, stage }) =>
                    setProgress(stage === "ocr" ? `Reading ${total > 1 ? `page ${page} of ${total} ` : ""}with OCR… (photos take a few seconds)` : `Reading page ${page} of ${total}…`),
                askPassword: (wrong) => window.prompt(wrong ? "Wrong password. Enter the PDF password:" : "This PDF is protected. Enter its password:"),
            });
            result = processText(r.text);
        } catch (err) {
            setMessage({ type: "error", text: err.message || "Could not read this file." });
        } finally {
            setReading(false);
            setProgress("");
        }
        return result;
    };

    const onPick = (e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        readFile(f);
    };

    /* ---------- party ---------- */
    const findPartyByGstin = async (gstin) => {
        try {
            const res = await apiFetch(`${API}?action=parties&q=${encodeURIComponent(gstin)}`);
            const list = (await res.json()).data || [];
            if (list.length === 1) chooseParty(list[0]);
            else if (list.length > 1) {
                setPartyQuery(gstin);
                setPartyResults(list);
            }
        } catch (err) {
            console.error(err);
        }
    };

    useEffect(() => {
        if (party && partyQuery === party.name) return;
        const q = partyQuery.trim();
        if (q.length < 2) {
            setPartyResults([]);
            return;
        }
        const t = setTimeout(async () => {
            try {
                const res = await apiFetch(`${API}?action=parties&q=${encodeURIComponent(q)}`);
                setPartyResults((await res.json()).data || []);
            } catch (err) {
                console.error(err);
            }
        }, 300);
        return () => clearTimeout(t);
    }, [partyQuery, party]);

    const chooseParty = async (p) => {
        setParty(p);
        setPartyQuery(p.name);
        setDeliveryState(""); // follows the new party until changed
        setPartyResults([]);
        let rates = {};
        try {
            const res = await apiFetch(`${API}?action=last_rates&party=${encodeURIComponent(p.name)}`);
            rates = (await res.json()).data || {};
        } catch (err) {
            console.error(err);
        }
        setPartyRates(rates);
        setRows((rs) => rs.map((r) => (r.item ? rowFromItem(r, r.item, rates) : r)));
    };

    // the enquiry's customer name: choose it when only one ledger matches, else show the matches
    const findPartyByName = async (name) => {
        const q = String(name || "").trim();
        if (q.length < 2) return;
        try {
            const res = await apiFetch(`${API}?action=parties&q=${encodeURIComponent(q)}`);
            const list = (await res.json()).data || [];
            const exact = list.filter((p) => p.name.trim().toLowerCase() === q.toLowerCase());
            if (list.length === 1 || exact.length === 1) chooseParty(exact[0] || list[0]);
            else setPartyQuery(q);
        } catch (err) {
            console.error(err);
            setPartyQuery(q);
        }
    };

    /* ---------- opened from Enquiry Capture ---------- */
    const enquiryId = searchParams.get("enquiry");
    useEffect(() => {
        if (!enquiryId) {
            setLinked(null);
            setLinkedState("");
            return;
        }
        let gone = false;
        setLinkedState("loading");
        (async () => {
            try {
                const res = await apiFetch(`${ENQUIRY_API}?id=${encodeURIComponent(enquiryId)}`);
                const json = await res.json();
                if (!json.data) throw new Error(json.message || "Enquiry not found");
                if (!gone) {
                    setLinked(json.data);
                    setLinkedState("ready");
                }
            } catch (err) {
                if (!gone) setLinkedState(`Could not open the enquiry: ${err.message}`);
            }
        })();
        return () => {
            gone = true;
        };
    }, [enquiryId]);

    const readAttachment = async (f) => {
        setReading(true);
        setProgress(`Opening ${f.original_name || "attachment"}…`);
        try {
            const res = await apiFetch(attachmentUrl(f));
            const blob = await res.blob();
            const name = f.original_name || "enquiry";
            return await readFile(new File([blob], name, { type: blob.type || f.file_type || "" }));
        } catch (err) {
            setReading(false);
            setProgress("");
            setMessage({ type: "error", text: `Could not open ${f.original_name || "the attachment"}: ${err.message}` });
            return null;
        }
    };

    // once the enquiry and the stock items are both loaded: read it and fill the form
    useEffect(() => {
        if (linkedState !== "ready" || !linked || !matcher) return;
        setLinkedState("done");
        (async () => {
            setReference("");
            setNarration(enquiryNarration());
            const files = (Array.isArray(linked.attachments) ? linked.attachments : []).filter(isReadable);
            let result = files.length ? await readAttachment(files[0]) : null;
            // nothing usable in the attachment: use the enquiry's description
            if ((!result || !result.rows) && String(linked.description || "").trim()) {
                result = processText(linked.description);
            }
            if (!result?.gstinFound) findPartyByName(linked.customer_name);
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [linkedState, linked, matcher]);

    /* ---------- rows ---------- */
    const updateRow = (id, patch) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    const pickItem = (id, item) =>
        setRows((rs) => rs.map((r) => (r.id === id ? { ...rowFromItem({ ...r, rateEdited: false }, item, partyRates), confidence: "manual" } : r)));
    const removeRow = (id) => setRows((rs) => rs.filter((r) => r.id !== id));
    const addRow = () =>
        setRows((rs) => [
            ...rs,
            { id: rowSeq++, raw: "", description: "", qty: 1, enquiryUnit: "", candidates: [], confidence: "none", discount: 0, rate: "", unit: "Nos", gst: 18, item: null },
        ]);

    /* ---------- other charges / discount ---------- */
    const chargeTypes = settings.chargeTypes || [];
    const guessLedger = (name) => {
        if (!name) return "";
        const exact = masters.ledgers.find((l) => l.name.toLowerCase() === name.toLowerCase());
        if (exact) return exact.name;
        const hint = CHARGE_HINTS.find(([nameRe]) => nameRe.test(name));
        const hit = hint && masters.ledgers.find((l) => hint[1].test(l.name));
        return hit ? hit.name : "";
    };
    const setChargeTypes = (list) => updateSettings({ chargeTypes: list });
    const updateChargeType = (i, patch) => setChargeTypes(chargeTypes.map((t, j) => (j === i ? { ...t, ...patch } : t)));
    const openChargeSetup = () => {
        setShowChargeSetup(true);
        if (!masters.ledgers.length && mastersState !== "loading") loadMasters({ fillEmpty: false });
    };
    // fill in ledgers for charge types that have none, once the names come from Tally
    useEffect(() => {
        if (!masters.ledgers.length) return;
        const list = settings.chargeTypes || [];
        if (!list.some((t) => !t.ledger && guessLedger(t.name))) return;
        updateSettings({ chargeTypes: list.map((t) => (t.ledger ? t : { ...t, ledger: guessLedger(t.name) })) });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [masters]);

    const addCharge = (type) => {
        if (!masters.ledgers.length && mastersState !== "loading") loadMasters({ fillEmpty: false });
        const itemGst = Math.max(0, ...rows.map((r) => num(r.gst))) || 18;
        setCharges((cs) => [
            ...cs,
            {
                id: chargeSeq++,
                name: type.name,
                ledger: type.ledger || guessLedger(type.name),
                sign: type.sign < 0 ? -1 : 1,
                mode: type.mode === "pct" ? "pct" : "amt",
                value: "",
                gst: String(type.gst ?? "").trim() === "" ? itemGst : num(type.gst),
            },
        ]);
    };
    const updateCharge = (id, patch) => setCharges((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    const removeCharge = (id) => setCharges((cs) => cs.filter((c) => c.id !== id));

    /* ---------- totals ---------- */
    // Place of supply = the state goods are delivered to. Same state as ours: CGST + SGST, else IGST.
    const partyState = (party?.gstin || "").slice(0, 2);
    const supplyState = deliveryState || partyState || settings.ownStateCode;
    const tax = taxMode !== "auto" ? taxMode : supplyState !== settings.ownStateCode ? "inter" : "intra";
    const totals = useMemo(() => {
        let itemsSub = 0;
        let rawTax = 0;
        rows.forEach((r) => {
            const amt = round2(num(r.qty) * num(r.rate) * (1 - num(r.discount) / 100));
            itemsSub += amt;
            if (tax !== "none") rawTax += (amt * num(r.gst)) / 100;
        });
        itemsSub = round2(itemsSub);
        // charges are part of the taxable value (GST on handling / transport; a discount lowers it)
        const chargeAmts = charges.map((c) => chargeAmount(c, itemsSub));
        charges.forEach((c, i) => {
            if (tax !== "none") rawTax += (chargeAmts[i] * num(c.gst)) / 100;
        });
        const sub = round2(itemsSub + chargeAmts.reduce((a, b) => a + b, 0));
        // same rounding as the server / Tally: CGST and SGST each rounded
        const taxAmt = tax === "intra" ? round2(round2(rawTax / 2) * 2) : round2(rawTax);
        const before = round2(sub + taxAmt);
        const total = settings.roundOffLedger ? Math.round(before) : before;
        return { itemsSub, chargeAmts, sub, tax: taxAmt, round: round2(total - before), total };
    }, [rows, charges, tax, settings.roundOffLedger]);

    const chargesPayload = () =>
        charges
            .map((c, i) => ({ name: c.name, ledger: c.ledger, amount: totals.chargeAmts[i], gst: num(c.gst) }))
            .filter((c) => c.amount !== 0);

    /* ---------- save / learn / Tally ---------- */
    const linesPayload = () =>
        rows.map((r) => ({
            item: r.item?.name || "",
            qty: num(r.qty),
            unit: r.unit || "",
            rate: num(r.rate),
            discount: num(r.discount),
            gst: num(r.gst),
            godown: r.godown || "",
            description: "",
            enquiry_text: r.description,
        }));

    const problems = () => {
        const p = [];
        if (!party?.name) p.push("Choose the party");
        if (!settings.salesLedger.trim()) p.push("Set the sales ledger (⚙ Tally settings)");
        if (tax === "intra" && (!settings.cgstLedger.trim() || !settings.sgstLedger.trim())) p.push("Set the CGST and SGST ledgers (⚙ Tally settings)");
        if (tax === "inter" && !settings.igstLedger.trim()) p.push("Set the IGST ledger (⚙ Tally settings)");
        if (!rows.length) p.push("No items");
        rows.forEach((r, i) => {
            if (!r.item) p.push(`Line ${i + 1}: choose a stock item`);
            else if (!num(r.qty)) p.push(`Line ${i + 1}: quantity`);
            else if (!num(r.rate)) p.push(`Line ${i + 1}: rate`);
        });
        charges.forEach((c, i) => {
            if (!totals.chargeAmts[i]) return; // empty charge lines are ignored
            if (!c.ledger.trim()) p.push(`${c.name || "Charge"}: choose the Tally ledger`);
        });
        return p;
    };

    const learn = async () => {
        const pairs = rows
            .filter((r) => r.item && r.description && !(r.confidence === "learned" && r.candidates[0]?.item?.name === r.item.name))
            .map((r) => ({ phrase: phraseKey(r.description), item: r.item.name }));
        if (!pairs.length) return;
        try {
            await apiFetch(API, { method: "POST", body: JSON.stringify({ action: "learn", pairs }) });
            setAliases((a) => {
                const m = new Map(a.map((x) => [x.phrase, x]));
                pairs.forEach((p) => m.set(p.phrase, p));
                return [...m.values()];
            });
        } catch (err) {
            console.error("learn failed", err);
        }
    };

    const saveRecord = async () => {
        const fd = new FormData();
        fd.append("action", "save");
        if (recordId) fd.append("id", String(recordId));
        else if (file) {
            fd.append("file", file, file.name);
            fd.append("file_name", file.name);
        }
        fd.append("party", party?.name || "");
        if (linked?.id) fd.append("enquiry_id", String(linked.id));
        fd.append("reference", reference);
        fd.append("items", JSON.stringify(linesPayload()));
        fd.append("charges", JSON.stringify(chargesPayload()));
        fd.append("text", enquiryText);
        fd.append("total", String(totals.total));
        fd.append("created_by", user.name);
        fd.append("created_by_uid", user.uid);
        const res = await apiFetch(API, { method: "POST", body: fd });
        const id = (await res.json()).id;
        setRecordId(id);
        return id;
    };

    const orderPayload = () => ({
        voucher_type: settings.voucherType,
        date: orderDate,
        order_no: orderNo,
        reference,
        party_ledger: party?.name || "",
        narration,
        sales_ledger: settings.salesLedger,
        godown: settings.godown,
        tax,
        place_of_supply: stateName(supplyState),
        place_of_supply_code: supplyState,
        cgst_ledger: settings.cgstLedger,
        sgst_ledger: settings.sgstLedger,
        igst_ledger: settings.igstLedger,
        round_off_ledger: settings.roundOffLedger,
        lines: linesPayload(),
        // [{name, ledger, amount (negative = discount), gst}]; taxable, added after the items
        charges: chargesPayload(),
        total: totals.total,
    });

    const sendToTally = async (mode = "push", force = false) => {
        const p = problems();
        if (p.length) {
            setMessage({ type: "error", text: p.slice(0, 6).join(" · ") + (p.length > 6 ? ` · +${p.length - 6} more` : "") });
            if (p.some((x) => x.includes("settings"))) {
                setShowSettings(true);
                if (!masters.ledgers.length && mastersState !== "loading") loadMasters();
            }
            return;
        }
        if (mode === "push" && !force && !window.confirm(`Create a ${settings.voucherType} in Tally for ${party.name}, ${rows.length} items${charges.some((c, i) => totals.chargeAmts[i]) ? " + charges" : ""}, ₹${money(totals.total)}?`)) return;

        setBusy(true);
        setMessage(null);
        try {
            learn();
            const id = mode === "push" ? await saveRecord() : recordId;
            let res;
            try {
                res = await apiFetch(API, { method: "POST", body: JSON.stringify({ action: "tally", mode, id, force, enquiry_id: linked?.id || null, order: orderPayload() }) });
            } catch (err) {
                if (/already sent to Tally/i.test(err.message) && window.confirm(`${err.message}\n\nSend it again?`)) {
                    setBusy(false);
                    return sendToTally(mode, true);
                }
                throw err;
            }
            const json = await res.json();
            if (mode === "xml") {
                await saveBlob(new Blob([json.xml], { type: "application/xml" }), `SalesOrder_${(party?.name || "enquiry").replace(/[^\w]+/g, "_")}.xml`);
                setMessage({ type: "ok", text: "Tally XML downloaded. In Tally: Import > Transactions, and choose this file." });
            } else {
                const toEnquiry = linked
                    ? json.enquiry_linked
                        ? ` Added to enquiry ${linked.enquiry_no}.`
                        : ` Could not read the quotation number back from Tally; enter it on enquiry ${linked.enquiry_no} in Enquiry Capture.`
                    : "";
                setMessage({ type: "ok", text: `${json.message}${json.order_no ? ` (${json.order_no})` : ""}: ₹${money(json.total)}.${toEnquiry} It will appear in Quotation Wise after the next Tally sync.` });
                if (linked && json.enquiry_linked && json.order_no) {
                    setLinked((l) => (l ? { ...l, sales_order_no: [l.sales_order_no, json.order_no].filter(Boolean).join(", ") } : l));
                }
            }
        } catch (err) {
            setMessage({ type: "error", text: err.message });
        } finally {
            setBusy(false);
            loadHistory();
        }
    };

    const reset = () => {
        setFile(null);
        setRows([]);
        setEnquiryText("");
        setParty(null);
        setPartyQuery("");
        setPartyRates({});
        setOrderNo("");
        setReference("");
        setNarration("");
        setCharges([]);
        setDeliveryState("");
        setRecordId(null);
        setMessage(null);
        if (enquiryId) setSearchParams({}, { replace: true });
    };

    const matched = rows.filter((r) => r.item).length;

    return (
        <>
            <Banner />
            <div className="max-w-7xl mx-auto px-4 py-6">
                <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                    <div>
                        <h2 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
                            <FileSearch className="text-blue-600" /> Enquiry → Quotation
                        </h2>
                        <p className="text-sm text-gray-500">Upload the customer's enquiry; items are matched to stock and sent to Tally as a Sales Order.</p>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-gray-500">
                        {itemsLoading ? (
                            <span className="inline-flex items-center gap-1"><Loader2 size={14} className="animate-spin" /> Loading stock items…</span>
                        ) : (
                            <span>{items.length} stock items · {aliases.length} learned</span>
                        )}
                        <button className="p-1.5 rounded hover:bg-gray-100" title="Reload items" onClick={() => loadItems(true)}>
                            <RefreshCw size={16} />
                        </button>
                        <button className="p-1.5 rounded hover:bg-gray-100" title="Tally settings" onClick={() => setShowSettings((s) => !s)}>
                            <Settings size={16} />
                        </button>
                    </div>
                </div>
                {itemsError && <div className="mb-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-2">Could not load stock items: {itemsError}</div>}

                {/* ---------- the enquiry from Enquiry Capture ---------- */}
                {enquiryId && (
                    <div className="mb-4 rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm">
                        {linkedState === "loading" && (
                            <span className="inline-flex items-center gap-2 text-indigo-800"><Loader2 size={16} className="animate-spin" /> Opening the enquiry…</span>
                        )}
                        {linked && (
                            <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
                                <div className="min-w-0">
                                    <div className="font-semibold text-indigo-900">
                                        Enquiry {linked.enquiry_no} · {linked.customer_name || "—"}
                                    </div>
                                    <div className="text-xs text-indigo-800/80">
                                        {[fmtDate(linked.enquiry_date), linked.phone_number, linked.brought_by && `brought by ${linked.brought_by}`].filter(Boolean).join(" · ")}
                                    </div>
                                    {linked.description && <div className="mt-1 text-xs text-gray-700 line-clamp-2 whitespace-pre-line">{linked.description}</div>}
                                    {linked.sales_order_no && (
                                        <div className="mt-1 text-xs font-semibold text-amber-800">Quotation already on this enquiry: {linked.sales_order_no}</div>
                                    )}
                                </div>
                                {(linked.attachments || []).filter(isReadable).length > 0 && (
                                    <div className="flex flex-wrap gap-1.5">
                                        {(linked.attachments || []).filter(isReadable).map((f, i) => (
                                            <button
                                                key={f.id || f.stored_name || i}
                                                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs ${file?.name === f.original_name ? "border-indigo-400 bg-white font-semibold" : "border-indigo-200 bg-white/60 hover:bg-white"}`}
                                                title="Read this file"
                                                disabled={reading || !matcher}
                                                onClick={() => readAttachment(f)}
                                            >
                                                <Paperclip size={12} /> {f.original_name || "Attachment"}
                                            </button>
                                        ))}
                                    </div>
                                )}
                                <Link to="/enquiryreport" className="ml-auto inline-flex items-center gap-1 text-xs text-indigo-700 underline">
                                    <ArrowLeft size={14} /> Enquiry Capture
                                </Link>
                            </div>
                        )}
                        {linkedState && !["loading", "ready", "done"].includes(linkedState) && <span className="text-red-700">{linkedState}</span>}
                    </div>
                )}

                <datalist id="eq-sales-ledgers">{(salesLedgers.length ? salesLedgers : masters.ledgers).map((l) => <option key={l.name} value={l.name}>{l.group}</option>)}</datalist>
                <datalist id="eq-tax-ledgers">{(taxLedgers.length ? taxLedgers : masters.ledgers).map((l) => <option key={l.name} value={l.name}>{l.group}</option>)}</datalist>
                <datalist id="eq-all-ledgers">{masters.ledgers.map((l) => <option key={l.name} value={l.name}>{l.group}</option>)}</datalist>
                <datalist id="eq-godowns">{masters.godowns.map((g) => <option key={g.name} value={g.name} />)}</datalist>

                {/* ---------- settings ---------- */}
                {showSettings && (
                    <div className="mb-4 bg-white border border-gray-200 rounded-2xl p-4 shadow-sm">
                        <div className="flex items-center justify-between mb-3">
                            <h3 className="font-bold text-gray-800">Tally settings <span className="text-xs font-normal text-gray-400">(saved on this device; names exactly as in Tally)</span></h3>
                            <button className="ml-auto mr-2 text-xs text-blue-700 inline-flex items-center gap-1" onClick={() => loadMasters()} disabled={mastersState === "loading"}>
                                {mastersState === "loading" ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                                {masters.ledgers.length ? `${masters.ledgers.length} ledgers from Tally` : "Load from Tally"}
                            </button>
                            <button onClick={() => setShowSettings(false)} className="p-1 rounded hover:bg-gray-100"><X size={16} /></button>
                        </div>
                        {mastersState && !["loading", "ok"].includes(mastersState) && (
                            <p className="mb-2 text-xs text-amber-700">Could not load names from Tally: {mastersState}. You can type them.</p>
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                            <Labeled label="Voucher type"><input className={input} value={settings.voucherType} onChange={(e) => updateSettings({ voucherType: e.target.value })} /></Labeled>
                            <Labeled label="Sales ledger"><input className={input} list="eq-sales-ledgers" value={settings.salesLedger} onChange={(e) => updateSettings({ salesLedger: e.target.value })} placeholder="e.g. Sales GST" /></Labeled>
                            <Labeled label="Default godown"><input className={input} list="eq-godowns" value={settings.godown} onChange={(e) => updateSettings({ godown: e.target.value })} placeholder="e.g. Main Location" /></Labeled>
                            <Labeled label="Round off ledger (empty = no rounding)"><input className={input} list="eq-all-ledgers" value={settings.roundOffLedger} onChange={(e) => updateSettings({ roundOffLedger: e.target.value })} /></Labeled>
                            <Labeled label="CGST ledger"><input className={input} list="eq-tax-ledgers" value={settings.cgstLedger} onChange={(e) => updateSettings({ cgstLedger: e.target.value })} placeholder="e.g. Output CGST" /></Labeled>
                            <Labeled label="SGST ledger"><input className={input} list="eq-tax-ledgers" value={settings.sgstLedger} onChange={(e) => updateSettings({ sgstLedger: e.target.value })} placeholder="e.g. Output SGST" /></Labeled>
                            <Labeled label="IGST ledger"><input className={input} list="eq-tax-ledgers" value={settings.igstLedger} onChange={(e) => updateSettings({ igstLedger: e.target.value })} placeholder="e.g. Output IGST" /></Labeled>
                            <Labeled label="Default rate">
                                <select className={input} value={settings.rateMode} onChange={(e) => updateSettings({ rateMode: e.target.value })}>
                                    <option value="party">Last rate to party, else selling price</option>
                                    <option value="price">Selling price</option>
                                    <option value="none">Leave empty</option>
                                </select>
                            </Labeled>
                            <Labeled label="Our GSTIN (ignored when finding the party)"><input className={input} value={settings.ownGstin} onChange={(e) => updateSettings({ ownGstin: e.target.value.toUpperCase() })} /></Labeled>
                            <Labeled label="Our state code (GST)"><input className={input} value={settings.ownStateCode} onChange={(e) => updateSettings({ ownStateCode: e.target.value.replace(/\D/g, "").slice(0, 2) })} /></Labeled>
                        </div>
                    </div>
                )}

                {/* ---------- step 1: the enquiry ---------- */}
                <div className="bg-white border border-gray-200 rounded-2xl p-4 shadow-sm">
                    <input ref={fileInput} type="file" accept="application/pdf,.pdf,image/*" className="hidden" onChange={onPick} />
                    <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={onPick} />
                    <div className="flex flex-wrap items-center gap-2">
                        <button className={`${btn} bg-blue-600 text-white`} onClick={() => fileInput.current?.click()} disabled={reading || !matcher}>
                            <Upload size={16} /> Upload enquiry (PDF / photo)
                        </button>
                        <button className={`${btn} bg-gray-100 text-gray-800 sm:hidden`} onClick={() => cameraInput.current?.click()} disabled={reading || !matcher}>
                            <Camera size={16} /> Take photo
                        </button>
                        <button className={`${btn} bg-gray-100 text-gray-800`} onClick={() => setPasteMode((m) => !m)} disabled={reading}>
                            <ClipboardPaste size={16} /> Paste text
                        </button>
                        {(rows.length > 0 || file) && (
                            <button className={`${btn} bg-white text-gray-600 border border-gray-200`} onClick={reset}>New enquiry</button>
                        )}
                        {file && <span className="text-xs text-gray-500">{file.name}</span>}
                    </div>
                    {reading && (
                        <div className="mt-3 flex items-center gap-2 text-blue-700 text-sm">
                            <Loader2 size={18} className="animate-spin" /> {progress}
                        </div>
                    )}
                    {pasteMode && (
                        <div className="mt-3">
                            <textarea
                                className="w-full h-40 border border-gray-300 rounded-lg p-3 text-sm font-mono"
                                placeholder={"Paste the enquiry (WhatsApp / email), one item per line, e.g.\n4 sqmm FR wire - 3 coil\nMCB 32A DP 10 nos"}
                                value={pasteText}
                                onChange={(e) => setPasteText(e.target.value)}
                            />
                            <button
                                className={`${btn} bg-blue-600 text-white mt-2`}
                                disabled={!pasteText.trim() || !matcher}
                                onClick={() => {
                                    setFile(null);
                                    setRecordId(null);
                                    processText(pasteText);
                                    setPasteMode(false);
                                }}
                            >
                                Find items
                            </button>
                        </div>
                    )}
                    {enquiryText && (
                        <button className="mt-2 text-xs text-blue-700 underline" onClick={() => setShowText((s) => !s)}>
                            {showText ? "Hide" : "Show"} the text read from the enquiry
                        </button>
                    )}
                    {showText && <pre className="mt-2 max-h-64 overflow-auto bg-gray-50 border rounded-lg p-3 text-xs whitespace-pre-wrap">{enquiryText}</pre>}
                </div>

                {message && (
                    <div className={`mt-3 rounded-lg text-sm px-4 py-2 border ${message.type === "ok" ? "bg-green-50 border-green-200 text-green-800" : "bg-red-50 border-red-200 text-red-700"}`}>
                        {message.text}
                    </div>
                )}

                {/* ---------- step 2: party + order ---------- */}
                {(rows.length > 0 || enquiryText) && (
                    <div className="mt-4 bg-white border border-gray-200 rounded-2xl p-4 shadow-sm">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                            <Labeled label="Party (customer ledger in Tally)" className="relative sm:col-span-2">
                                <input
                                    className={`${input} ${party ? "" : "border-red-400"}`}
                                    value={partyQuery}
                                    placeholder="Type name or GSTIN…"
                                    onChange={(e) => {
                                        setPartyQuery(e.target.value);
                                        if (party) setParty(null);
                                    }}
                                />
                                {partyResults.length > 0 && (
                                    <ul className="absolute z-30 mt-1 w-full max-h-64 overflow-auto bg-white border border-gray-200 rounded-lg shadow-lg text-sm">
                                        {partyResults.map((p) => (
                                            <li key={p.name} className="px-3 py-2 cursor-pointer hover:bg-blue-50" onMouseDown={(e) => { e.preventDefault(); chooseParty(p); }}>
                                                <div className="font-medium">{p.name}</div>
                                                <div className="text-[11px] text-gray-400">{[p.gstin, (p.address || "").slice(0, 60)].filter(Boolean).join(" · ")}</div>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                {party?.gstin && <span className="text-[11px] text-gray-500">GSTIN {party.gstin}</span>}
                            </Labeled>
                            <Labeled label="Date"><input type="date" className={input} value={orderDate} onChange={(e) => setOrderDate(e.target.value)} /></Labeled>
                            <Labeled label="Order no (empty = Tally numbers it)"><input className={input} value={orderNo} onChange={(e) => setOrderNo(e.target.value)} /></Labeled>
                            <Labeled label="Customer ref / enquiry no"><input className={input} value={reference} onChange={(e) => setReference(e.target.value)} /></Labeled>
                            <Labeled label="Narration" className="sm:col-span-2 lg:col-span-3"><input className={input} value={narration} onChange={(e) => setNarration(e.target.value)} /></Labeled>
                            <Labeled label="Delivery state (place of supply)">
                                <select
                                    className={`${input} ${supplyState !== settings.ownStateCode ? "border-amber-400" : ""}`}
                                    value={supplyState}
                                    onChange={(e) => setDeliveryState(e.target.value === partyState ? "" : e.target.value)}
                                >
                                    {GST_STATES.map(([c, n]) => (
                                        <option key={c} value={c}>{c} · {n}{c === partyState ? " (party)" : ""}</option>
                                    ))}
                                </select>
                                <span className="text-[11px] text-gray-500">
                                    {supplyState === settings.ownStateCode ? "Same state: CGST + SGST" : "Other state: IGST"}
                                    {deliveryState && deliveryState !== partyState ? " · changed from party's state" : ""}
                                </span>
                            </Labeled>
                            <Labeled label="GST">
                                <select className={input} value={taxMode} onChange={(e) => setTaxMode(e.target.value)}>
                                    <option value="auto">Auto ({tax === "inter" ? "IGST" : "CGST + SGST"})</option>
                                    <option value="intra">CGST + SGST</option>
                                    <option value="inter">IGST</option>
                                    <option value="none">No tax</option>
                                </select>
                            </Labeled>
                        </div>
                    </div>
                )}

                {/* ---------- step 3: items ---------- */}
                {(rows.length > 0 || enquiryText) && (
                    <div className="mt-4 bg-white border border-gray-200 rounded-2xl p-4 shadow-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                            <h3 className="font-bold text-gray-800">
                                Items <span className="text-sm font-normal text-gray-500">{matched} of {rows.length} matched</span>
                            </h3>
                            <button className={`${btn} bg-gray-100 text-gray-700 px-3 py-1.5`} onClick={addRow}><Plus size={16} /> Add item</button>
                        </div>

                        <div className="hidden lg:grid grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)_80px_70px_100px_70px_60px_110px_36px] gap-2 text-[11px] font-semibold text-gray-500 border-b pb-2 px-1">
                            <div>From enquiry</div><div>Stock item</div><div>Qty</div><div>Unit</div><div>Rate</div><div>Disc %</div><div>GST %</div><div className="text-right">Amount</div><div />
                        </div>

                        <div className="divide-y">
                            {rows.map((r, i) => {
                                const amount = round2(num(r.qty) * num(r.rate) * (1 - num(r.discount) / 100));
                                const unitMismatch = r.enquiryUnit && r.unit && r.enquiryUnit.toLowerCase() !== r.unit.toLowerCase();
                                return (
                                    <div key={r.id} className="py-3 grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,2fr)_80px_70px_100px_70px_60px_110px_36px] gap-2 items-start px-1">
                                        <div className="col-span-3 sm:col-span-6 lg:col-span-1 text-sm">
                                            <div className="flex items-center gap-2">
                                                <span className="text-xs text-gray-400">{i + 1}.</span>
                                                <input className="w-full text-sm text-gray-700 bg-transparent border-b border-dashed border-gray-300 focus:outline-none" value={r.description} placeholder="Enquiry text" onChange={(e) => updateRow(r.id, { description: e.target.value })} />
                                                <button className="lg:hidden p-1 rounded hover:bg-red-50 text-red-500" title="Remove" onClick={() => removeRow(r.id)}><Trash2 size={16} /></button>
                                            </div>
                                            <span className={`inline-block mt-1 text-[10px] font-semibold rounded px-1.5 py-0.5 ${BADGE[r.item ? r.confidence : "none"]}`}>
                                                {BADGE_TEXT[r.item ? r.confidence : "none"]}
                                            </span>
                                            {r.enquiryUnit && <span className="ml-2 text-[11px] text-gray-400">asked: {r.qty} {r.enquiryUnit}</span>}
                                        </div>
                                        <div className="col-span-3 sm:col-span-6 lg:col-span-1">
                                            <ItemPicker row={r} matcher={matcher} onPick={(it) => pickItem(r.id, it)} />
                                            {r.item && r.confidence !== "learned" && r.confidence !== "manual" && r.candidates.length > 1 && r.candidates[0].score - r.candidates[1].score < 0.15 && (
                                                <div className="mt-1 text-[11px] text-gray-500">
                                                    or:{" "}
                                                    {r.candidates.slice(1, 3).map((c) => (
                                                        <button key={c.item.name} className="underline text-blue-700 mr-2" onClick={() => pickItem(r.id, c.item)}>{c.item.name}</button>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                        <Labeled label="Qty" className="lg:[&>span]:hidden">
                                            <input inputMode="decimal" className={`${input} ${r.qtyGuessed || r.poCheck ? "border-amber-400" : ""}`} title={r.poCheck ? "Qty × rate does not match the amount on the PO" : ""} value={r.qty} onChange={(e) => updateRow(r.id, { qty: e.target.value, qtyGuessed: false })} />
                                        </Labeled>
                                        <Labeled label="Unit" className="lg:[&>span]:hidden">
                                            <input className={`${input} ${unitMismatch ? "border-amber-400" : ""}`} value={r.unit} onChange={(e) => updateRow(r.id, { unit: e.target.value })} title={unitMismatch ? `Enquiry asked in ${r.enquiryUnit}; Tally item unit is ${r.unit}` : ""} />
                                        </Labeled>
                                        <Labeled label="Rate" className="lg:[&>span]:hidden">
                                            <input inputMode="decimal" className={`${input} ${r.item && !num(r.rate) ? "border-red-400" : ""}`} value={r.rate} onChange={(e) => updateRow(r.id, { rate: e.target.value, rateEdited: true, rateSource: "typed" })} />
                                            {r.rateSource && <span className="block text-[10px] text-gray-400 mt-0.5">{r.rateSource}</span>}
                                        </Labeled>
                                        <Labeled label="Disc %" className="lg:[&>span]:hidden">
                                            <input inputMode="decimal" className={input} value={r.discount} onChange={(e) => updateRow(r.id, { discount: e.target.value })} />
                                        </Labeled>
                                        <Labeled label="GST %" className="lg:[&>span]:hidden">
                                            <input inputMode="decimal" className={input} value={r.gst} onChange={(e) => updateRow(r.id, { gst: e.target.value })} />
                                        </Labeled>
                                        <div className="text-right font-mono text-sm pt-5 lg:pt-1.5">{money(amount)}</div>
                                        <button className="hidden lg:block p-1.5 rounded hover:bg-red-50 text-red-500 justify-self-end" title="Remove" onClick={() => removeRow(r.id)}><Trash2 size={16} /></button>
                                    </div>
                                );
                            })}
                        </div>

                        {/* ---------- other charges / discount (optional) ---------- */}
                        <div className="mt-4 border-t pt-3">
                            <div className="flex flex-wrap items-center gap-2 mb-2">
                                <h4 className="font-semibold text-gray-700 text-sm mr-1">Other charges / discount <span className="font-normal text-gray-400">(only if needed)</span></h4>
                                {chargeTypes.map((t, i) => (
                                    <button key={`${t.name}-${i}`} className={`text-xs rounded-full px-3 py-1 border ${t.sign < 0 ? "border-rose-200 text-rose-700 hover:bg-rose-50" : "border-gray-200 text-gray-700 hover:bg-gray-50"}`} onClick={() => addCharge(t)}>
                                        <Plus size={12} className="inline -mt-0.5" /> {t.name || "Charge"}
                                    </button>
                                ))}
                                <button className="text-xs rounded-full px-3 py-1 border border-dashed border-gray-300 text-gray-600 hover:bg-gray-50" onClick={() => addCharge({ name: "", sign: 1, mode: "amt", gst: "" })}>
                                    <Plus size={12} className="inline -mt-0.5" /> Other
                                </button>
                                <button className="ml-auto text-xs text-blue-700 inline-flex items-center gap-1" onClick={openChargeSetup}>
                                    <Settings size={14} /> Charges setup
                                </button>
                            </div>
                            {charges.length > 0 && (
                                <div className="space-y-2">
                                    <div className="hidden lg:grid grid-cols-[minmax(0,1.3fr)_minmax(0,1.6fr)_90px_110px_70px_110px_36px] gap-2 text-[11px] font-semibold text-gray-500 px-1">
                                        <div>Charge</div><div>Tally ledger</div><div>Type</div><div>Value</div><div>GST %</div><div className="text-right">Amount</div><div />
                                    </div>
                                    {charges.map((c, i) => (
                                        <div key={c.id} className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1.6fr)_90px_110px_70px_110px_36px] gap-2 items-start px-1">
                                            <div className="col-span-3 sm:col-span-3 lg:col-span-1 flex items-center gap-2">
                                                <select className={`${input} w-14 shrink-0 px-1`} value={c.sign} title="Add to the total, or less (discount)" onChange={(e) => updateCharge(c.id, { sign: Number(e.target.value) })}>
                                                    <option value={1}>+</option>
                                                    <option value={-1}>−</option>
                                                </select>
                                                <input className={input} value={c.name} placeholder="e.g. Handling Charges" onChange={(e) => updateCharge(c.id, { name: e.target.value })} />
                                                <button className="lg:hidden p-1 rounded hover:bg-red-50 text-red-500" title="Remove" onClick={() => removeCharge(c.id)}><Trash2 size={16} /></button>
                                            </div>
                                            <Labeled label="Tally ledger" className="col-span-3 sm:col-span-3 lg:col-span-1 lg:[&>span]:hidden">
                                                <input className={`${input} ${c.ledger.trim() || !totals.chargeAmts[i] ? "" : "border-red-400"}`} list="eq-all-ledgers" value={c.ledger} placeholder="Ledger name as in Tally" onChange={(e) => updateCharge(c.id, { ledger: e.target.value })} />
                                            </Labeled>
                                            <Labeled label="Type" className="lg:[&>span]:hidden">
                                                <select className={input} value={c.mode} onChange={(e) => updateCharge(c.id, { mode: e.target.value })}>
                                                    <option value="amt">₹ amount</option>
                                                    <option value="pct">% of items</option>
                                                </select>
                                            </Labeled>
                                            <Labeled label={c.mode === "pct" ? "Percent" : "Amount"} className="lg:[&>span]:hidden">
                                                <input inputMode="decimal" className={input} value={c.value} placeholder={c.mode === "pct" ? "%" : "₹"} onChange={(e) => updateCharge(c.id, { value: e.target.value })} />
                                            </Labeled>
                                            <Labeled label="GST %" className="lg:[&>span]:hidden">
                                                <input inputMode="decimal" className={input} value={c.gst} onChange={(e) => updateCharge(c.id, { gst: e.target.value })} />
                                            </Labeled>
                                            <div className={`text-right font-mono text-sm pt-5 lg:pt-1.5 ${totals.chargeAmts[i] < 0 ? "text-rose-700" : ""}`}>{money(totals.chargeAmts[i])}</div>
                                            <button className="hidden lg:block p-1.5 rounded hover:bg-red-50 text-red-500 justify-self-end" title="Remove" onClick={() => removeCharge(c.id)}><Trash2 size={16} /></button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* totals */}
                        <div className="mt-4 flex flex-col items-end gap-1 text-sm">
                            {charges.some((c, i) => totals.chargeAmts[i]) && (
                                <>
                                    <div className="flex gap-6"><span className="text-gray-500">Items</span><span className="font-mono w-32 text-right">{money(totals.itemsSub)}</span></div>
                                    {charges.map((c, i) =>
                                        totals.chargeAmts[i] ? (
                                            <div key={c.id} className="flex gap-6"><span className="text-gray-500">{c.name || "Charge"}</span><span className="font-mono w-32 text-right">{money(totals.chargeAmts[i])}</span></div>
                                        ) : null
                                    )}
                                </>
                            )}
                            <div className="flex gap-6"><span className="text-gray-500">Taxable</span><span className="font-mono w-32 text-right">{money(totals.sub)}</span></div>
                            {tax === "intra" && <div className="flex gap-6"><span className="text-gray-500">CGST + SGST</span><span className="font-mono w-32 text-right">{money(totals.tax)}</span></div>}
                            {tax === "inter" && <div className="flex gap-6"><span className="text-gray-500">IGST</span><span className="font-mono w-32 text-right">{money(totals.tax)}</span></div>}
                            {totals.round !== 0 && <div className="flex gap-6"><span className="text-gray-500">Round off</span><span className="font-mono w-32 text-right">{money(totals.round)}</span></div>}
                            <div className="flex gap-6 text-base font-bold"><span>Total</span><span className="font-mono w-32 text-right">₹{money(totals.total)}</span></div>
                        </div>

                        <div className="mt-4 flex flex-wrap gap-2 justify-end">
                            <button className={`${btn} bg-gray-100 text-gray-800`} onClick={() => sendToTally("xml")} disabled={busy || !rows.length}>
                                <FileCode size={16} /> Download Tally XML
                            </button>
                            <button className={`${btn} bg-emerald-600 text-white`} onClick={() => sendToTally("push")} disabled={busy || !rows.length}>
                                {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Create Sales Order in Tally
                            </button>
                        </div>
                    </div>
                )}

                {/* ---------- charges setup window ---------- */}
                {showChargeSetup && (
                    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-0 sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && setShowChargeSetup(false)}>
                        <div className="bg-white w-full sm:max-w-3xl max-h-[90vh] overflow-auto rounded-t-2xl sm:rounded-2xl shadow-xl p-4">
                            <div className="flex items-center gap-2 mb-1">
                                <h3 className="font-bold text-gray-800">Charges setup</h3>
                                <button className="ml-auto text-xs text-blue-700 inline-flex items-center gap-1" onClick={() => loadMasters({ fillEmpty: false })} disabled={mastersState === "loading"}>
                                    {mastersState === "loading" ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                                    {masters.ledgers.length ? `${masters.ledgers.length} ledgers from Tally` : "Load ledgers from Tally"}
                                </button>
                                <button onClick={() => setShowChargeSetup(false)} className="p-1 rounded hover:bg-gray-100"><X size={16} /></button>
                            </div>
                            <p className="text-xs text-gray-500 mb-3">
                                The charges you use on quotations. Each one shows as a button under the items; add it only when a quotation needs it.
                                Saved on this device. GST % empty = same as the items.
                            </p>
                            <div className="hidden sm:grid grid-cols-[minmax(0,1.3fr)_minmax(0,1.5fr)_90px_110px_70px_36px] gap-2 text-[11px] font-semibold text-gray-500 px-1 mb-1">
                                <div>Name on quotation</div><div>Tally ledger</div><div>Add / less</div><div>Entered as</div><div>GST %</div><div />
                            </div>
                            <div className="space-y-2">
                                {chargeTypes.map((t, i) => (
                                    <div key={i} className="grid grid-cols-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.5fr)_90px_110px_70px_36px] gap-2 items-center border sm:border-0 rounded-lg p-2 sm:p-0">
                                        <input className={`${input} col-span-2 sm:col-span-1`} value={t.name} placeholder="e.g. Handling Charges" onChange={(e) => updateChargeType(i, { name: e.target.value })} />
                                        <input className={`${input} col-span-2 sm:col-span-1 ${t.ledger ? "" : "border-amber-400"}`} list="eq-all-ledgers" value={t.ledger} placeholder="Ledger name as in Tally" onChange={(e) => updateChargeType(i, { ledger: e.target.value })} />
                                        <select className={input} value={t.sign < 0 ? -1 : 1} onChange={(e) => updateChargeType(i, { sign: Number(e.target.value) })}>
                                            <option value={1}>+ Add</option>
                                            <option value={-1}>− Less</option>
                                        </select>
                                        <select className={input} value={t.mode === "pct" ? "pct" : "amt"} onChange={(e) => updateChargeType(i, { mode: e.target.value })}>
                                            <option value="amt">₹ amount</option>
                                            <option value="pct">% of items</option>
                                        </select>
                                        <input inputMode="decimal" className={input} value={t.gst ?? ""} placeholder="auto" onChange={(e) => updateChargeType(i, { gst: e.target.value.replace(/[^\d.]/g, "") })} />
                                        <button className="p-1.5 rounded hover:bg-red-50 text-red-500 justify-self-end" title="Remove" onClick={() => setChargeTypes(chargeTypes.filter((_, j) => j !== i))}><Trash2 size={16} /></button>
                                    </div>
                                ))}
                            </div>
                            <div className="mt-3 flex flex-wrap gap-2">
                                <button className={`${btn} bg-gray-100 text-gray-700 px-3 py-1.5`} onClick={() => setChargeTypes([...chargeTypes, { name: "", ledger: "", sign: 1, mode: "amt", gst: "" }])}>
                                    <Plus size={16} /> Add charge type
                                </button>
                                <button className="text-xs text-gray-500 underline" onClick={() => window.confirm("Put back the default charge list?") && setChargeTypes(DEFAULTS.chargeTypes)}>Reset to defaults</button>
                                <button className={`${btn} bg-blue-600 text-white ml-auto`} onClick={() => setShowChargeSetup(false)}>Done</button>
                            </div>
                        </div>
                    </div>
                )}

                {/* ---------- history ---------- */}
                <div className="mt-8 bg-white border border-gray-200 rounded-2xl p-4 shadow-sm">
                    <h3 className="font-bold text-gray-800 mb-2">Recent enquiries</h3>
                    {history.length === 0 ? (
                        <p className="text-sm text-gray-400">None yet.</p>
                    ) : (
                        <ul className="divide-y text-sm">
                            {history.map((h) => (
                                <li key={h.id} className="py-2 flex flex-wrap justify-between gap-2">
                                    <div className="min-w-0">
                                        <div className="font-medium text-gray-800 truncate">{h.party || "—"} <span className="text-gray-400 font-normal">· {h.items?.length || 0} items · ₹{money(h.total)}</span></div>
                                        <div className="text-xs text-gray-500">#{h.id} · {fmtDate(h.created_at)} · {h.created_by}{h.file_name ? ` · ${h.file_name}` : ""}</div>
                                    </div>
                                    <div>
                                        {h.tally_status === "pushed" && <span className="text-[11px] font-semibold bg-green-100 text-green-800 rounded px-2 py-0.5">In Tally {h.tally_order_no ? `· ${h.tally_order_no}` : ""}</span>}
                                        {h.tally_status === "error" && <span className="text-[11px] font-semibold bg-red-100 text-red-700 rounded px-2 py-0.5" title={h.tally_error}>Tally error</span>}
                                        {!h.tally_status && <span className="text-[11px] text-gray-400">not sent</span>}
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

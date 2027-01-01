import Banner from "../../components/Banner/Banner.jsx";
import React, { useEffect, useMemo, useRef, useState } from "react";
import "./KsebEnquiry.css";
import "./KsebEnquiryActions.css";
import { Pencil, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { auth, db } from "../../components/firebase";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { apiFetch } from "../../api/apiClient";
import { useSpecialUsers } from "../../config/specialUsers";
import { Capacitor } from "@capacitor/core";
import { Share } from "@capacitor/share";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { EditedText, isNewInList, removedFromList, addedStyle, removedStyle } from "./editDiff.jsx";

const API = "/serverphp";

// MAIL_ID / phone cells in the directory sometimes hold several values
const splitValues = (value) =>
    String(value || "")
        .split(/[,;/\n]+/)
        .map((v) => v.trim())
        .filter((v) => v && v.toLowerCase() !== "n/a" && v !== "-");

const unique = (list) => [...new Set(list)];

const formatDateTime = (value) => {
    if (!value) return "";
    const d = new Date(value.replace(" ", "T"));
    if (isNaN(d)) return value;
    return d.toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    });
};

// "2026-11-21" -> "21 Nov 2026"
const formatDate = (value) => {
    if (!value) return "";
    const d = new Date(`${String(value).slice(0, 10)}T00:00`);
    if (isNaN(d)) return value;
    return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};

// Today as YYYY-MM-DD in the phone's / computer's own time zone
const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const emptyForm = {
    id: null, // set when editing an existing enquiry
    added_by: "",
    keptFiles: [], // attachments already saved on the enquiry (edit only)
    area: null,
    emails: [""],
    phones: [""],
    enquiry_details: "",
    quotation_no: "", // Everest quotation number (filled in from the tender)
    tender_id: null, // set when the enquiry came from Tender Details (edit only)
    files: [],
    quotation_count: 1, // how many quotation PDFs the quotation team attaches (1 – MAX_QUOTATIONS)
    savedQuotations: [], // quotation PDFs already attached, by slot (edit only)
};

const MAX_FILES = 10;
const AUTO_REFRESH_SECONDS = 30; // list reloads by itself this often (only while the page is visible)
const MAX_FILE_MB = 15;
// Most quotation PDFs one enquiry can have. Usually 1 or 3; KSEB rarely asks for more.
const MAX_QUOTATIONS = 10;
const isAllowedFile = (f) =>
    f.type === "application/pdf" ||
    f.type.startsWith("image/") ||
    /\.(pdf|jpe?g|png|webp|gif)$/i.test(f.name);

// Name the quotation was uploaded with (older rows fall back to the stored file name)
const quotationFileName = (r) => r.quotation_name || String(r.quotation_pdf || "").split("/").pop();

/* =====================================================
   FILES IN THE ANDROID APP (no new app release needed)
   The app shows app.everestagencies.com inside a WebView, which ignores
   downloads. Links to ANOTHER web address are handed to the phone's
   browser (Chrome), which opens / downloads the PDF normally.
   So inside the app, file links go through APP_FILE_HOST: a second
   address that serves the SAME /serverphp folder (e.g. a subdomain
   such as files.everestagencies.com with the same document root).
   Set it to "" to turn this off.
===================================================== */
const APP_FILE_HOST = "https://files.everestagencies.com";

const inAndroidApp = () => {
    try {
        return !!window.Capacitor?.isNativePlatform?.() || /; wv\)/.test(navigator.userAgent);
    } catch {
        return false;
    }
};

// Link used on screen: inside the app it points at APP_FILE_HOST, everywhere else unchanged
export const fileLink = (url) => (APP_FILE_HOST && inAndroidApp() ? APP_FILE_HOST.replace(/\/$/, "") + url : url);

/* Link to enquiry attachment number `index`, served with its original file name.
   Real file links (not script downloads) so they also work on phones and in the
   Android app, where the download is handed to Android's Download Manager. */
const ksebFileUrl = (id, { file, inline = false } = {}) =>
    `${API}/kseb_enquiry.php?action=download&id=${id}&file=${file}${inline ? "&inline=1" : ""}`;

/* Link to quotation PDF number `slot` (1, 2, 3 … quotation_count) with its original file name */
const quotationUrl = (id, slot, inline = false) =>
    `${API}/kseb_enquiry.php?action=download&id=${id}&quotation=${slot}${inline ? "&inline=1" : ""}`;

/* How many quotation PDFs the enquiry needs.
   quotation_count is saved by kseb_enquiry.php. Older rows only have
   three_quotation (1 = 3 quotations, 0 = 1 quotation). */
const quotationCountOf = (r) => {
    const n = parseInt(r.quotation_count, 10);
    if (n >= 1) return Math.min(n, MAX_QUOTATIONS);
    return Number(r.three_quotation) ? 3 : 1;
};
const isMultiQuotation = (r) => quotationCountOf(r) > 1;

/* Every quotation PDF saved on the enquiry, by slot (index 0 = quotation 1).
   Each is { path, name, uploaded_by, uploaded_at } or null. */
const savedQuotationsOf = (r) =>
    r.quotations || [
        r.quotation_pdf
            ? {
                  path: r.quotation_pdf,
                  name: quotationFileName(r),
                  uploaded_by: r.quotation_uploaded_by,
                  uploaded_at: r.quotation_uploaded_at,
              }
            : null,
    ];

/* Quotation slots of an enquiry: one per quotation needed (quotation_count).
   A slot is null when that PDF is not attached yet. */
const quotationSlots = (r) => {
    const list = savedQuotationsOf(r);
    return Array.from({ length: quotationCountOf(r) }, (_, i) => list[i] || null);
};

// Quoted only when every slot has its PDF (all of them for a multi-quotation enquiry)
const isQuoted = (r) => quotationSlots(r).every(Boolean);

/* Edited after the quotation was attached and not yet re-quoted.
   The server clears edited_after_quote as soon as ONE new quotation is uploaded.
   For a multi-quotation enquiry the row must stay pending (on top, orange badge)
   until EVERY slot has a PDF uploaded after the edit. */
const isEditedPending = (r) => {
    if (Number(r.edited_after_quote)) return true;
    if (!isMultiQuotation(r) || !Number(r.quotation_replaced) || !r.edited_at) return false;
    const editedAt = String(r.edited_at);
    return quotationSlots(r).some((q) => !q || String(q.uploaded_at || "") < editedAt);
};

/* PO: the quotation was converted to a purchase order.
   The PO itself lives on the KSEB PO Details page (po_details table);
   kseb_enquiry.php links the two and sends po_number / po_date / po_file here. */
const hasPo = (r) => !!String(r.po_number || "").trim();
const hasAnyQuotation = (r) => quotationSlots(r).some(Boolean);
const PO_DETAILS_PATH = "/podetails";
/* Opens PO Details on this PO, same link as Call History (/podetails?po=<PO no>) */
const poDetailsUrl = (poNo) => `${PO_DETAILS_PATH}?po=${encodeURIComponent(String(poNo).trim())}`;

/* LOST: the quotation was sent but the order did not come to us.
   Saved by kseb_enquiry.php (action=mark_lost) in the columns
   is_lost / lost_reason / lost_note / lost_by / lost_at. */
/* IMPREST: KSEB paid for the order from their imprest money, so there is no PO.
   Saved by kseb_enquiry.php (action=save_imprest / clear_imprest) in the columns
   is_imprest / imprest_date / imprest_note / imprest_file / imprest_by / imprest_at.
   An enquiry has a PO or Imprest, never both. */
const hasImprest = (r) => !hasPo(r) && !!Number(r.is_imprest);
// Order received: by PO or from imprest money
const hasOrder = (r) => hasPo(r) || hasImprest(r);

const isLost = (r) => !hasOrder(r) && !!Number(r.is_lost);
const LOST_REASONS = [
    "Rate high / price not accepted",
    "Order given to competitor",
    "Enquiry cancelled by KSEB",
    "No response from KSEB",
    "Delivery time not suitable",
    "Item / make not available",
    "Other",
];

/* An enquiry's attached PDFs / images: click downloads with the original name */
function Attachments({ enquiryId, files }) {
    if (!files || files.length === 0) return null;
    return (
        <div className="kenq-attachments">
            {files.map((f, index) => {
                const isImage = (f.type || "").startsWith("image/");
                return (
                    <a
                        key={f.path}
                        href={fileLink(ksebFileUrl(enquiryId, { file: index }))}
                        download={f.name || ""}
                        className="kenq-link-btn"
                        style={{ display: "block", textAlign: "left", wordBreak: "break-all" }}
                        title={`Download ${f.name}`}
                    >
                        {isImage ? (
                            <img src={`${API}/${f.path}`} alt={f.name} className="kenq-thumb" />
                        ) : (
                            <span className="kenq-file-chip">📄 {f.name}</span>
                        )}
                    </a>
                );
            })}
        </div>
    );
}

/* =====================================================
   SHARING REAL FILES FROM THE ANDROID APP
   The app's WebView cannot share files with navigator.share, so
   the files are saved to the app's cache and handed to Android's
   share menu by the Share plugin. WhatsApp then gets the real PDF,
   with the message as its caption.
   Only works in an app build that includes @capacitor/share and
   @capacitor/filesystem. Older installed apps fall back to links.
===================================================== */
const canShareNatively = () => {
    try {
        return (
            Capacitor.isNativePlatform() &&
            Capacitor.isPluginAvailable("Share") &&
            Capacitor.isPluginAvailable("Filesystem")
        );
    } catch {
        return false;
    }
};

const blobToBase64 = (blob) =>
    new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
        reader.onerror = () => reject(reader.error || new Error("Could not read file"));
        reader.readAsDataURL(blob);
    });

// Characters Android file names cannot have
const safeFileName = (name, i) =>
    String(name || `file-${i + 1}`).replace(/[\\/:*?"<>|\n\r]+/g, "_").trim() || `file-${i + 1}`;

/* Apps WITHOUT the Share plugin (installed before it was added): the files are
   sent from Chrome instead. wa_share.html on APP_FILE_HOST opens in Chrome
   (the WebView hands other addresses to the browser), loads the files and
   shares them to WhatsApp as real attachments. No app update needed. */
const canShareViaBrowser = () => !!APP_FILE_HOST && inAndroidApp() && !canShareNatively();

const browserShareUrl = (text, files) => {
    const json = JSON.stringify({
        text,
        files: files.map((f) => ({ url: f.url, name: f.name, type: f.type })),
    });
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    bytes.forEach((b) => (binary += String.fromCharCode(b)));
    const b64 = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return `${APP_FILE_HOST.replace(/\/$/, "")}${API}/wa_share.html#${b64}`;
};

async function shareFilesNatively(files, text) {
    const uris = [];
    for (const [i, file] of files.entries()) {
        const { uri } = await Filesystem.writeFile({
            path: `whatsapp-share/${Date.now()}-${i}/${safeFileName(file.name, i)}`,
            data: await blobToBase64(file),
            directory: Directory.Cache,
            recursive: true,
        });
        uris.push(uri);
    }
    await Share.share({ text, files: uris, dialogTitle: "Send on WhatsApp" });
}

/* =====================================================
   SEND ON WHATSAPP
   Two kinds of message, chosen at the top of the box:
     • Enquiry for rate -> area + enquiry details + the enquiry's
                           attached PDFs / images (to a manager /
                           colleague for rates)
     • Quotation PDF    -> short message + the quotation PDF(s)
                           (1, or all of them for a multi-quotation enquiry)
   Each file has its own tick box. WhatsApp opens its contact
   list to choose who gets it.
===================================================== */

const areaTitle = (r) => `${r.area_name}${r.area_type ? ` (${r.area_type})` : ""}`;

const buildRateMessage = (r) =>
    [areaTitle(r), "", (r.enquiry_details || "").trim()].join("\n").trim();

const buildQuotationMessage = (r, count) =>
    [
        `Quotation – ${areaTitle(r)}`,
        "",
        count > 1 ? `Please find the attached ${count} quotations.` : "Please find the attached quotation.",
    ].join("\n");

// Files that can go with each kind of message: { key, name, type, url, tag }
const enquiryFilesOf = (r) =>
    (r.enquiry_files || []).map((f, i) => ({
        key: `e${i}`,
        name: f.name,
        type: f.type || "",
        url: ksebFileUrl(r.id, { file: i, inline: true }),
        tag: "",
    }));

const quotationFilesOf = (r) => {
    const slots = quotationSlots(r);
    return slots
        .map((q, i) =>
            q
                ? {
                      key: `q${i + 1}`,
                      name: q.name || `Quotation ${i + 1}.pdf`,
                      type: "application/pdf",
                      url: quotationUrl(r.id, i + 1, true),
                      tag: slots.length > 1 ? `Q${i + 1}` : "",
                  }
                : null
        )
        .filter(Boolean);
};

function WhatsAppSend({ enquiry, onClose }) {
    const enqFiles = useMemo(() => enquiryFilesOf(enquiry), [enquiry]);
    const quoteFiles = useMemo(() => quotationFilesOf(enquiry), [enquiry]);
    const hasQuotation = quoteFiles.length > 0;

    const [mode, setMode] = useState("rate"); // "rate" | "quotation"
    const files = mode === "rate" ? enqFiles : quoteFiles;
    const buildMessage = (m) =>
        m === "rate" ? buildRateMessage(enquiry) : buildQuotationMessage(enquiry, quoteFiles.length);

    const [message, setMessage] = useState(() => buildMessage("rate"));
    // Every file is ticked by default; untick the ones you do not want to send
    const [selected, setSelected] = useState(() => new Set(enqFiles.map((f) => f.key)));
    const [busy, setBusy] = useState(false);

    // Android app (Share plugin) and phone browsers (Android / iPhone) can hand the
    // actual PDF / image files to WhatsApp
    const [nativeShare] = useState(canShareNatively);
    const [viaBrowser] = useState(canShareViaBrowser);
    const [canShareFiles] = useState(() => {
        if (nativeShare) return true;
        try {
            return (
                typeof navigator !== "undefined" &&
                !!navigator.canShare &&
                navigator.canShare({ files: [new File([""], "x.pdf", { type: "application/pdf" })] })
            );
        } catch {
            return false;
        }
    });

    // Files are downloaded as soon as a mode is opened, so tapping "Send" can open
    // the share menu straight away (phones refuse to share after a long wait).
    const [ready, setReady] = useState({}); // key -> File
    const [prepError, setPrepError] = useState("");
    useEffect(() => {
        if (!canShareFiles) return;
        const missing = files.filter((f) => !ready[f.key]);
        if (missing.length === 0) return;
        let cancelled = false;
        Promise.all(
            missing.map(async (f) => {
                const res = await fetch(f.url);
                if (!res.ok) throw new Error(`Could not load ${f.name}`);
                const blob = await res.blob();
                return [f.key, new File([blob], f.name, { type: f.type || blob.type })];
            })
        )
            .then((entries) => !cancelled && setReady((r) => ({ ...r, ...Object.fromEntries(entries) })))
            .catch((err) => !cancelled && setPrepError(err.message));
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, canShareFiles]);

    const switchMode = (m) => {
        if (m === mode) return;
        const list = m === "rate" ? enqFiles : quoteFiles;
        setMode(m);
        setMessage(buildMessage(m));
        setSelected(new Set(list.map((f) => f.key)));
        setPrepError("");
    };

    const toggle = (key) =>
        setSelected((s) => {
            const next = new Set(s);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });

    const chosen = files.filter((f) => selected.has(f.key));
    const prepared = chosen.every((f) => ready[f.key]) ? chosen.map((f) => ready[f.key]) : null;
    const shareFiles = chosen.length > 0 && canShareFiles && !prepError;
    const waitingForFiles = shareFiles && !prepared;

    // Full link to a file, for the message when the files cannot be attached
    const absoluteLink = (f) => `${window.location.origin}${f.url}`;

    // Opens the installed WhatsApp app directly (no WhatsApp Web step).
    // No number: WhatsApp asks which chat / contact to send it to.
    const openWhatsApp = (text) => {
        window.location.href = `whatsapp://send?text=${encodeURIComponent(text)}`;
    };

    const send = async () => {
        if (!message.trim() && chosen.length === 0) return alert("Message is empty");

        // Phone: share message + the real files through the share menu (pick WhatsApp)
        if (shareFiles && prepared && (nativeShare || navigator.canShare({ files: prepared }))) {
            setBusy(true);
            try {
                if (nativeShare) await shareFilesNatively(prepared, message);
                else await navigator.share({ text: message, files: prepared });
                onClose();
            } catch (err) {
                const cancelled = err?.name === "AbortError" || /cancel/i.test(err?.message || "");
                if (!cancelled) alert("Could not share: " + (err?.message || err));
            } finally {
                setBusy(false);
            }
            return;
        }

        // Older Android app: Chrome sends the real files (see wa_share.html)
        if (viaBrowser && chosen.length) {
            window.location.href = browserShareUrl(message, chosen);
            onClose();
            return;
        }

        // Computer / files could not be loaded:
        // WhatsApp with the text + links to the ticked files
        const text = chosen.length
            ? `${message}\n\n*${mode === "rate" ? "Attachments" : "Quotation"}:*\n${chosen
                  .map((f) => `${f.name}: ${absoluteLink(f)}`)
                  .join("\n")}`
            : message;
        openWhatsApp(text);
        onClose();
    };

    const modeBtn = (m, label, disabled, title) => (
        <button
            type="button"
            className={mode === m ? "active" : ""}
            disabled={disabled}
            title={title}
            style={disabled ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
            onClick={() => switchMode(m)}
        >
            {label}
        </button>
    );

    return (
        <div className="kenq-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="kenq-modal kenq-wa-modal">
                <div className="kenq-modal-head">
                    <h3>📲 Send on WhatsApp</h3>
                    <button type="button" className="kenq-icon-btn" onClick={onClose}>
                        ×
                    </button>
                </div>

                {/* WHAT TO SEND */}
                <div style={{ padding: "12px 16px 0" }}>
                    <div className="kenq-tabs">
                        {modeBtn("rate", "📝 Enquiry for rate", false, "Area + enquiry details + enquiry attachments")}
                        {modeBtn(
                            "quotation",
                            `📕 Quotation PDF${quoteFiles.length > 1 ? ` (${quoteFiles.length})` : ""}`,
                            !hasQuotation,
                            hasQuotation ? "Send the quotation PDF(s)" : "No quotation attached yet"
                        )}
                    </div>
                </div>

                <div className={`kenq-modal-body kenq-wa-body${files.length ? "" : " kenq-wa-single"}`}>
                    <div className="kenq-box">
                        <h4>Message</h4>
                        <textarea
                            className="kenq-input kenq-textarea"
                            style={{ minHeight: 220 }}
                            value={message}
                            onChange={(e) => setMessage(e.target.value)}
                        />
                        <button type="button" className="kenq-link-btn" onClick={() => setMessage(buildMessage(mode))}>
                            Reset message
                        </button>
                    </div>

                    {files.length > 0 && (
                        <div className="kenq-box">
                            <h4>
                                {mode === "rate" ? "Enquiry attachments" : "Quotation PDF"} ({chosen.length} of{" "}
                                {files.length} selected)
                            </h4>
                            <ul className="kenq-file-list">
                                {files.map((f) => (
                                    <li key={f.key}>
                                        <label
                                            style={{ display: "flex", gap: 8, alignItems: "center", cursor: "pointer", minWidth: 0 }}
                                        >
                                            <input
                                                type="checkbox"
                                                checked={selected.has(f.key)}
                                                onChange={() => toggle(f.key)}
                                            />
                                            <span style={{ wordBreak: "break-all" }}>
                                                {f.type.startsWith("image/") ? "🖼️" : "📄"}{" "}
                                                {f.tag && <strong>{f.tag} </strong>}
                                                {f.name}
                                            </span>
                                        </label>
                                    </li>
                                ))}
                            </ul>
                            <small className="kenq-muted">
                                {chosen.length === 0
                                    ? "No file selected — only the message is sent."
                                    : viaBrowser
                                    ? "Chrome opens to attach the files — tap Send on WhatsApp there, then choose WhatsApp."
                                    : !canShareFiles
                                    ? "Links to the selected files are added to the message (this device cannot attach files to WhatsApp directly)."
                                    : prepError
                                    ? `Files could not be loaded (${prepError}) — links are added to the message instead.`
                                    : waitingForFiles
                                    ? "Loading the files…"
                                    : "The files are sent as attachments — choose WhatsApp in the share menu."}
                            </small>
                        </div>
                    )}
                </div>

                <div className="kenq-modal-foot">
                    <button type="button" className="kenq-secondary" onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="kenq-primary"
                        style={{ background: "#25D366", borderColor: "#25D366" }}
                        disabled={busy || waitingForFiles}
                        onClick={send}
                    >
                        {busy || waitingForFiles ? "Preparing…" : "Send on WhatsApp"}
                    </button>
                </div>
            </div>
        </div>
    );
}

/* =====================================================
   PO (QUOTATION CONVERTED TO PURCHASE ORDER)
   Saving here also adds / updates the PO on the KSEB
   PO Details page (kseb_enquiry.php -> po_details table),
   with the area, executive, quotation PDF, PO number,
   PO date and PO file. Invoices are then entered on the
   PO Details page as usual.
===================================================== */

/* Quotation number = the "EV-…" part of the quotation PDF's name:
   "SUSPENSION CLAMP, DEAD END CLAMP EV-1563.pdf" -> "EV-1563",
   "200 FUSE UNIT EV 1583.pdf" -> "EV-1583", "X_EV.1600.pdf" -> "EV-1600".
   Checks quotation 1, 2, 3 … in turn; "" when no name has an EV number.
   (kseb_enquiry.php applies the same rule when saving.) */
const EV_NUMBER = /(?:^|[^A-Za-z0-9])EV[\s._\-/‐-―]*(\d+(?:\s*[-/]\s*\d+)*)/i;

const quotationNumberOf = (r) => {
    for (const q of quotationSlots(r)) {
        const match = String(q?.name || "").match(EV_NUMBER);
        if (match) return `EV-${match[1].replace(/\s+/g, "")}`;
    }
    return "";
};

function PoModal({ enquiry: r, currentUserName, onClose, onSaved }) {
    const editing = hasPo(r);
    const [poNumber, setPoNumber] = useState(r.po_number || "");
    const [poDate, setPoDate] = useState(r.po_date ? String(r.po_date).slice(0, 10) : todayStr());
    const [quotationNumber, setQuotationNumber] = useState(() => quotationNumberOf(r));
    const [poFile, setPoFile] = useState(null);
    const [saving, setSaving] = useState(false);

    const pickFile = (e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        if (!isAllowedFile(f)) return alert("The PO must be a PDF or image file");
        if (f.size > MAX_FILE_MB * 1024 * 1024) return alert(`The PO file must be smaller than ${MAX_FILE_MB} MB`);
        setPoFile(f);
    };

    const save = async (e) => {
        e.preventDefault();
        if (!poNumber.trim()) return alert("Enter the PO number");
        if (!editing && !poFile) return alert("Attach the PO PDF / image");

        const fd = new FormData();
        fd.append("action", "save_po");
        fd.append("id", r.id);
        fd.append("po_number", poNumber.trim());
        fd.append("po_date", poDate);
        fd.append("quotation_number", quotationNumber.trim());
        fd.append("po_added_by", currentUserName);
        if (poFile) fd.append("po_file", poFile);

        setSaving(true);
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php`, { method: "POST", body: fd });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            onSaved();
        } catch (err) {
            alert("Could not save the PO: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    const remove = async () => {
        if (!window.confirm("Remove this PO? It is also removed from the PO Details page.")) return;
        setSaving(true);
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php`, {
                method: "POST",
                body: JSON.stringify({ action: "remove_po", id: r.id }),
            });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            onSaved();
        } catch (err) {
            alert("Could not remove the PO: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="kenq-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <form className="kenq-modal" style={{ maxWidth: 520 }} onSubmit={save}>
                <div className="kenq-modal-head">
                    <h3>{editing ? "Change PO" : "Converted to PO"}</h3>
                    <button type="button" className="kenq-icon-btn" onClick={onClose}>
                        ×
                    </button>
                </div>

                <div className="kenq-modal-body" style={{ display: "block" }}>
                    <div className="kenq-box">
                        <h4>{areaTitle(r)}</h4>
                        <div className="kenq-muted" style={{ marginBottom: 10 }}>
                            Added by {r.added_by || "—"} ·{" "}
                            {isMultiQuotation(r) ? `${quotationCountOf(r)} Quotations` : "Single Quotation"}
                        </div>

                        <div className="kenq-field">
                            <label>PO Number *</label>
                            <input
                                autoFocus
                                className="kenq-input"
                                value={poNumber}
                                maxLength={100}
                                placeholder="Purchase order number"
                                onChange={(e) => setPoNumber(e.target.value)}
                            />
                        </div>

                        <div className="kenq-field">
                            <label>PO Date</label>
                            <input
                                type="date"
                                className="kenq-input"
                                value={poDate}
                                onChange={(e) => setPoDate(e.target.value)}
                            />
                        </div>

                        <div className="kenq-field">
                            <label>Quotation Number</label>
                            <input
                                className="kenq-input"
                                value={quotationNumber}
                                maxLength={100}
                                placeholder="EV-…"
                                onChange={(e) => setQuotationNumber(e.target.value)}
                            />
                        </div>

                        <div className="kenq-field">
                            <label>PO PDF / Image {editing ? "" : "*"}</label>
                            {r.po_file && !poFile && (
                                <div style={{ marginBottom: 6 }}>
                                    <a href={fileLink(`${API}/${r.po_file}`)} target="_blank" rel="noreferrer">
                                        📎 Current PO file
                                    </a>
                                </div>
                            )}
                            <label className="kenq-upload">
                                <input type="file" accept="application/pdf,.pdf,image/*" onChange={pickFile} />
                                📎 {r.po_file || poFile ? "Choose another PO file" : "Attach PO PDF / image"}
                            </label>
                            {poFile && (
                                <ul className="kenq-file-list">
                                    <li>
                                        <span>
                                            {poFile.type.startsWith("image/") ? "🖼️" : "📄"} {poFile.name}
                                            <small> ({(poFile.size / 1024 / 1024).toFixed(1)} MB)</small>
                                        </span>
                                        <button
                                            type="button"
                                            className="kenq-icon-btn"
                                            title="Remove"
                                            onClick={() => setPoFile(null)}
                                        >
                                            ×
                                        </button>
                                    </li>
                                </ul>
                            )}
                        </div>

                        <small className="kenq-muted">
                            Saving also adds this PO to the KSEB PO Details page, with the quotation PDF.
                        </small>
                    </div>
                </div>

                <div className="kenq-modal-foot">
                    {editing && (
                        <button
                            type="button"
                            className="kenq-secondary"
                            style={{ marginRight: "auto", color: "#b91c1c" }}
                            disabled={saving}
                            onClick={remove}
                        >
                            Remove PO
                        </button>
                    )}
                    <button type="button" className="kenq-secondary" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" className="kenq-primary" disabled={saving}>
                        {saving ? "Saving…" : editing ? "Update PO" : "Save PO"}
                    </button>
                </div>
            </form>
        </div>
    );
}

/* =====================================================
   LOST (QUOTATION DID NOT BECOME AN ORDER)
   Reason is picked from LOST_REASONS; a note is optional
   (required for "Other"). Saved by kseb_enquiry.php
   (action=mark_lost / clear_lost).
===================================================== */
function LostModal({ enquiry: r, currentUserName, onClose, onSaved }) {
    const editing = isLost(r);
    const savedReason = r.lost_reason || "";
    const knownReason = LOST_REASONS.includes(savedReason);
    const [reason, setReason] = useState(savedReason ? (knownReason ? savedReason : "Other") : "");
    const [note, setNote] = useState(() =>
        // an old free-text reason that is not in the list is kept in the note
        savedReason && !knownReason ? [savedReason, r.lost_note].filter(Boolean).join(" – ") : r.lost_note || ""
    );
    const [saving, setSaving] = useState(false);

    const post = async (body) => {
        const res = await apiFetch(`${API}/kseb_enquiry.php`, { method: "POST", body: JSON.stringify(body) });
        const json = await res.json();
        if (!json.success) throw new Error(json.message);
    };

    const save = async (e) => {
        e.preventDefault();
        if (!reason) return alert("Choose the reason the order was lost");
        if (reason === "Other" && !note.trim()) return alert("Type the reason in the note");
        setSaving(true);
        try {
            await post({
                action: "mark_lost",
                id: r.id,
                lost_reason: reason,
                lost_note: note.trim(),
                lost_by: currentUserName,
            });
            onSaved();
        } catch (err) {
            alert("Could not save: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    const undo = async () => {
        if (!window.confirm("Mark this enquiry as NOT lost again?")) return;
        setSaving(true);
        try {
            await post({ action: "clear_lost", id: r.id });
            onSaved();
        } catch (err) {
            alert("Could not undo: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="kenq-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <form className="kenq-modal" style={{ maxWidth: 520 }} onSubmit={save}>
                <div className="kenq-modal-head">
                    <h3>{editing ? "Change Lost Reason" : "Quotation Lost"}</h3>
                    <button type="button" className="kenq-icon-btn" onClick={onClose}>
                        ×
                    </button>
                </div>

                <div className="kenq-modal-body" style={{ display: "block" }}>
                    <div className="kenq-box">
                        <h4>{areaTitle(r)}</h4>
                        <div className="kenq-muted" style={{ marginBottom: 10 }}>
                            Added by {r.added_by || "—"}
                            {quotationNumberOf(r) ? ` · ${quotationNumberOf(r)}` : ""}
                        </div>

                        <div className="kenq-field">
                            <label>Lost Reason *</label>
                            <select
                                autoFocus
                                className="kenq-input"
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                            >
                                <option value="">Select reason…</option>
                                {LOST_REASONS.map((x) => (
                                    <option key={x} value={x}>
                                        {x}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div className="kenq-field">
                            <label>Note {reason === "Other" ? "*" : "(optional)"}</label>
                            <textarea
                                className="kenq-input kenq-textarea"
                                style={{ minHeight: 90 }}
                                maxLength={1000}
                                value={note}
                                placeholder="e.g. competitor name, their rate, who told us…"
                                onChange={(e) => setNote(e.target.value)}
                            />
                        </div>
                    </div>
                </div>

                <div className="kenq-modal-foot">
                    {editing && (
                        <button
                            type="button"
                            className="kenq-secondary"
                            style={{ marginRight: "auto" }}
                            disabled={saving}
                            onClick={undo}
                        >
                            Undo Lost
                        </button>
                    )}
                    <button type="button" className="kenq-secondary" onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        type="submit"
                        className="kenq-primary"
                        style={{ background: "#b91c1c", borderColor: "#b91c1c" }}
                        disabled={saving}
                    >
                        {saving ? "Saving…" : editing ? "Update" : "Mark as Lost"}
                    </button>
                </div>
            </form>
        </div>
    );
}

/* =====================================================
   IMPREST (ORDER PAID FROM IMPREST MONEY — NO PO)
   Date + an optional note and bill / receipt file. Saved by kseb_enquiry.php
   (action=save_imprest / clear_imprest).
===================================================== */
function ImprestModal({ enquiry: r, currentUserName, onClose, onSaved }) {
    const editing = hasImprest(r);
    const [date, setDate] = useState(r.imprest_date ? String(r.imprest_date).slice(0, 10) : todayStr());
    const [note, setNote] = useState(r.imprest_note || "");
    // Our invoice number for the order: Staff Performance counts it as billed
    const [invoiceNo, setInvoiceNo] = useState(r.imprest_invoice_no || "");
    const [file, setFile] = useState(null);
    const [removeSaved, setRemoveSaved] = useState(false);
    const [saving, setSaving] = useState(false);

    const pickFile = (e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        if (!isAllowedFile(f)) return alert("The bill / receipt must be a PDF or image file");
        if (f.size === 0) return alert(`${f.name} is empty (0 bytes)`);
        if (f.size > MAX_FILE_MB * 1024 * 1024) return alert(`The file must be smaller than ${MAX_FILE_MB} MB`);
        setFile(f);
    };

    const save = async (e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.append("action", "save_imprest");
        fd.append("id", r.id);
        fd.append("imprest_date", date);
        fd.append("imprest_note", note.trim());
        fd.append("imprest_invoice_no", invoiceNo.trim());
        fd.append("imprest_by", currentUserName);
        if (file) fd.append("imprest_file", file);
        else if (removeSaved) fd.append("remove_imprest_file", "1");

        setSaving(true);
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php`, { method: "POST", body: fd });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            onSaved();
        } catch (err) {
            alert("Could not save: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    const undo = async () => {
        if (!window.confirm("Remove the Imprest from this enquiry?")) return;
        setSaving(true);
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php`, {
                method: "POST",
                body: JSON.stringify({ action: "clear_imprest", id: r.id }),
            });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            onSaved();
        } catch (err) {
            alert("Could not remove: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    const showSaved = r.imprest_file && !file && !removeSaved;

    return (
        <div className="kenq-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <form className="kenq-modal" style={{ maxWidth: 520 }} onSubmit={save}>
                <div className="kenq-modal-head">
                    <h3>{editing ? "Change Imprest" : "Paid from Imprest (no PO)"}</h3>
                    <button type="button" className="kenq-icon-btn" onClick={onClose}>
                        ×
                    </button>
                </div>

                <div className="kenq-modal-body" style={{ display: "block" }}>
                    <div className="kenq-box">
                        <h4>{areaTitle(r)}</h4>
                        <div className="kenq-muted" style={{ marginBottom: 10 }}>
                            Added by {r.added_by || "—"}
                            {quotationNumberOf(r) ? ` · ${quotationNumberOf(r)}` : ""}
                        </div>

                        <div className="kenq-field">
                            <label>Date</label>
                            <input
                                autoFocus
                                type="date"
                                className="kenq-input"
                                value={date}
                                onChange={(e) => setDate(e.target.value)}
                            />
                        </div>

                        <div className="kenq-field">
                            <label>Invoice No</label>
                            <input
                                className="kenq-input"
                                value={invoiceNo}
                                maxLength={150}
                                placeholder="e.g. EV/26-27/BB11299"
                                onChange={(e) => setInvoiceNo(e.target.value)}
                            />
                            <small className="kenq-muted">
                                Our invoice for this order — Staff Performance shows it as billed.
                            </small>
                        </div>

                        <div className="kenq-field">
                            <label>Note (optional)</label>
                            <textarea
                                className="kenq-input kenq-textarea"
                                style={{ minHeight: 70 }}
                                maxLength={1000}
                                value={note}
                                placeholder="e.g. cash / cheque, who paid, bill number…"
                                onChange={(e) => setNote(e.target.value)}
                            />
                        </div>

                        <div className="kenq-field">
                            <label>Bill / Receipt (optional)</label>
                            {showSaved && (
                                <div style={{ marginBottom: 6, display: "flex", gap: 10, alignItems: "center" }}>
                                    <a href={fileLink(`${API}/${r.imprest_file}`)} target="_blank" rel="noreferrer">
                                        📎 {r.imprest_file_name || "Current file"}
                                    </a>
                                    <button
                                        type="button"
                                        className="kenq-icon-btn"
                                        title="Remove this file"
                                        onClick={() => setRemoveSaved(true)}
                                    >
                                        ×
                                    </button>
                                </div>
                            )}
                            <label className="kenq-upload">
                                <input type="file" accept="application/pdf,.pdf,image/*" onChange={pickFile} />
                                📎 {showSaved || file ? "Choose another file" : "Attach bill / receipt"}
                            </label>
                            {file && (
                                <ul className="kenq-file-list">
                                    <li>
                                        <span>
                                            {file.type.startsWith("image/") ? "🖼️" : "📄"} {file.name}
                                            <small> ({(file.size / 1024 / 1024).toFixed(1)} MB)</small>
                                        </span>
                                        <button
                                            type="button"
                                            className="kenq-icon-btn"
                                            title="Remove"
                                            onClick={() => setFile(null)}
                                        >
                                            ×
                                        </button>
                                    </li>
                                </ul>
                            )}
                        </div>
                    </div>
                </div>

                <div className="kenq-modal-foot">
                    {editing && (
                        <button
                            type="button"
                            className="kenq-secondary"
                            style={{ marginRight: "auto", color: "#b91c1c" }}
                            disabled={saving}
                            onClick={undo}
                        >
                            Remove Imprest
                        </button>
                    )}
                    <button type="button" className="kenq-secondary" onClick={onClose}>
                        Cancel
                    </button>
                    <button
                        type="submit"
                        className="kenq-primary"
                        style={{ background: "#b45309", borderColor: "#b45309" }}
                        disabled={saving}
                    >
                        {saving ? "Saving…" : editing ? "Update" : "Save Imprest"}
                    </button>
                </div>
            </form>
        </div>
    );
}

/* PO column: PO details, Imprest, Lost + reason, or "+ Add PO No." / "₹ Imprest" / "✕ Lost" */
function PoCell({ enquiry: r, onOpen, onLost, onImprest }) {
    if (hasPo(r)) {
        const byLine = [r.po_added_by, formatDateTime(r.po_added_at)].filter(Boolean).join(" · ");
        return (
            <div
                style={{
                    padding: "4px 8px",
                    border: "1px solid #86efac",
                    background: "#f0fdf4",
                    borderRadius: 6,
                    fontSize: 12,
                    maxWidth: 230,
                    boxSizing: "border-box",
                }}
            >
                <div style={{ fontWeight: 700, color: "#166534", wordBreak: "break-all" }}>
                    ✅ PO No:{" "}
                    <Link
                        to={poDetailsUrl(r.po_number)}
                        style={{ color: "#166534", textDecoration: "underline" }}
                        title="Open in PO Details"
                    >
                        {r.po_number}
                    </Link>
                </div>
                {r.po_date && <div className="kenq-muted">PO date: {formatDate(r.po_date)}</div>}
                {r.po_file && (
                    <a href={fileLink(`${API}/${r.po_file}`)} target="_blank" rel="noreferrer" style={{ display: "block" }}>
                        📎 PO file
                    </a>
                )}
                {/* Billed: invoice found in Tally (salesdata) against this PO number */}
                {r.po_invoice_number && (
                    <div style={{ marginTop: 2, color: "#1e3a8a", fontWeight: 600, wordBreak: "break-all" }}>
                        🧾 Billed: {r.po_invoice_number}
                        {(r.po_invoice_date || r.po_invoice_amount) && (
                            <div className="kenq-muted" style={{ fontWeight: 400 }}>
                                {[
                                    r.po_invoice_date ? formatDate(r.po_invoice_date) : "",
                                    r.po_invoice_amount
                                        ? `₹${Number(r.po_invoice_amount).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
                                        : "",
                                ]
                                    .filter(Boolean)
                                    .join(" · ")}
                            </div>
                        )}
                    </div>
                )}
                {byLine && (
                    <div className="kenq-muted" style={{ fontSize: 11 }}>
                        {byLine}
                    </div>
                )}
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <button type="button" className="kenq-link-btn" style={{ padding: 0 }} onClick={() => onOpen(r)}>
                        Change
                    </button>
                    <Link
                        to={poDetailsUrl(r.po_number)}
                        className="kenq-link-btn"
                        style={{ padding: 0 }}
                        title="Open in PO Details"
                    >
                        PO Details →
                    </Link>
                </div>
            </div>
        );
    }

    if (hasImprest(r)) {
        const byLine = [r.imprest_by, formatDateTime(r.imprest_at)].filter(Boolean).join(" · ");
        return (
            <div
                style={{
                    padding: "4px 8px",
                    border: "1px solid #fcd34d",
                    background: "#fffbeb",
                    borderRadius: 6,
                    fontSize: 12,
                    maxWidth: 230,
                    boxSizing: "border-box",
                }}
            >
                <div style={{ fontWeight: 700, color: "#92400e" }}>💰 Imprest Money</div>
                {r.imprest_date && <div className="kenq-muted">Date: {formatDate(r.imprest_date)}</div>}
                {r.imprest_invoice_no && (
                    <div style={{ marginTop: 2, color: "#1e3a8a", fontWeight: 600, wordBreak: "break-all" }}>
                        🧾 Invoice: {r.imprest_invoice_no}
                        {(r.imprest_invoice_date || r.imprest_invoice_amount) && (
                            <div className="kenq-muted" style={{ fontWeight: 400 }}>
                                {[
                                    r.imprest_invoice_date ? formatDate(r.imprest_invoice_date) : "",
                                    r.imprest_invoice_amount
                                        ? `₹${Number(r.imprest_invoice_amount).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
                                        : "",
                                ]
                                    .filter(Boolean)
                                    .join(" · ")}
                            </div>
                        )}
                    </div>
                )}
                {r.imprest_note && (
                    <div className="kenq-muted" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                        {r.imprest_note}
                    </div>
                )}
                {r.imprest_file && (
                    <a
                        href={fileLink(`${API}/${r.imprest_file}`)}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                            display: "block",
                            maxWidth: 180,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                        }}
                        title={r.imprest_file_name || "Bill / receipt"}
                    >
                        📎 {r.imprest_file_name || "Bill / receipt"}
                    </a>
                )}
                {byLine && (
                    <div className="kenq-muted" style={{ fontSize: 11 }}>
                        {byLine}
                    </div>
                )}
                <button type="button" className="kenq-link-btn" style={{ padding: 0 }} onClick={() => onImprest(r)}>
                    Change
                </button>
            </div>
        );
    }

    if (isLost(r)) {
        const byLine = [r.lost_by, formatDateTime(r.lost_at)].filter(Boolean).join(" · ");
        return (
            <div
                style={{
                    padding: "4px 8px",
                    border: "1px solid #fca5a5",
                    background: "#fef2f2",
                    borderRadius: 6,
                    fontSize: 12,
                    maxWidth: 230,
                    boxSizing: "border-box",
                }}
            >
                <div style={{ fontWeight: 700, color: "#b91c1c" }}>❌ Lost</div>
                {r.lost_reason && <div style={{ fontWeight: 600, wordBreak: "break-word" }}>{r.lost_reason}</div>}
                {r.lost_note && (
                    <div className="kenq-muted" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                        {r.lost_note}
                    </div>
                )}
                {byLine && (
                    <div className="kenq-muted" style={{ fontSize: 11 }}>
                        {byLine}
                    </div>
                )}
                <button type="button" className="kenq-link-btn" style={{ padding: 0 }} onClick={() => onLost(r)}>
                    Change
                </button>
            </div>
        );
    }

    // No quotation yet -> nothing to convert to a PO / lose
    if (!hasAnyQuotation(r)) return <span className="kenq-muted">—</span>;
    return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
            <button
                type="button"
                className="kenq-link-btn"
                style={{ padding: 0, fontWeight: 600 }}
                onClick={() => onOpen(r)}
                title="The quotation was converted to a purchase order"
            >
                + Add PO No.
            </button>
            <button
                type="button"
                className="kenq-link-btn"
                style={{ padding: 0, fontWeight: 600, color: "#b45309" }}
                onClick={() => onImprest(r)}
                title="KSEB paid from imprest money — no PO"
            >
                ₹ Imprest
            </button>
            <button
                type="button"
                className="kenq-link-btn"
                style={{ padding: 0, fontWeight: 600, color: "#b91c1c" }}
                onClick={() => onLost(r)}
                title="The order did not come to us — save the reason"
            >
                ✕ Mark Lost
            </button>
        </div>
    );
}

/* =====================================================
   SEARCHABLE AREA DROPDOWN
===================================================== */

export function AreaPicker({ areas, value, onChange }) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const boxRef = useRef(null);

    useEffect(() => {
        const close = (e) => {
            if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
        };
        document.addEventListener("mousedown", close);
        return () => document.removeEventListener("mousedown", close);
    }, []);

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return areas;
        return areas.filter(
            (a) =>
                a.place.toLowerCase().includes(q) ||
                a.type.toLowerCase().includes(q) ||
                (a.tally || "").toLowerCase().includes(q)
        );
    }, [areas, query]);

    return (
        <div className="kenq-picker" ref={boxRef}>
            <button
                type="button"
                className={`kenq-picker-btn ${value ? "" : "kenq-placeholder"}`}
                onClick={() => setOpen((o) => !o)}
            >
                <span>
                    {value ? (
                        <>
                            {value.place}
                            {value.type && <em> · {value.type}</em>}
                        </>
                    ) : (
                        "Select area"
                    )}
                </span>
                <span className="kenq-caret">▾</span>
            </button>

            {open && (
                <div className="kenq-picker-menu">
                    <input
                        autoFocus
                        className="kenq-input"
                        placeholder={`Search ${areas.length} areas…`}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                    />
                    <ul>
                        {filtered.length === 0 && <li className="kenq-empty">No area found</li>}
                        {filtered.map((a) => (
                            <li
                                key={a.id}
                                className={value?.id === a.id ? "active" : ""}
                                onClick={() => {
                                    onChange(a);
                                    setOpen(false);
                                    setQuery("");
                                }}
                            >
                                <span>{a.place}</span>
                                {a.type && <small>{a.type}</small>}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
}

/* =====================================================
   MULTI VALUE INPUT (emails / phones)
===================================================== */

export function MultiInput({ label, type, values, onChange, addLabel, placeholder }) {
    const update = (i, v) => onChange(values.map((x, idx) => (idx === i ? v : x)));
    const remove = (i) => {
        const next = values.filter((_, idx) => idx !== i);
        onChange(next.length ? next : [""]);
    };

    return (
        <div className="kenq-field">
            <label>{label}</label>
            {values.map((v, i) => (
                <div className="kenq-multi-row" key={i}>
                    <input
                        className="kenq-input"
                        type={type}
                        value={v}
                        placeholder={placeholder}
                        onChange={(e) => update(i, e.target.value)}
                    />
                    {(values.length > 1 || v) && (
                        <button
                            type="button"
                            className="kenq-icon-btn"
                            title="Remove"
                            onClick={() => remove(i)}
                        >
                            ×
                        </button>
                    )}
                </div>
            ))}
            <button
                type="button"
                className="kenq-link-btn"
                onClick={() => onChange([...values, ""])}
            >
                + {addLabel}
            </button>
        </div>
    );
}

/* =====================================================
   QUOTATION COLUMN
   1 PDF normally; quotation_count PDFs (Quotation 1, 2, 3 …)
   when the enquiry needs more than one quotation.
===================================================== */

function QuotationCell({ enquiry: r, uploadingKey, onChoose }) {
    const slots = quotationSlots(r);
    const busySlot = slots.findIndex((_, i) => uploadingKey === `${r.id}-${i + 1}`) + 1;

    /* ---- normal enquiry: one quotation (same as before) ---- */
    if (slots.length === 1) {
        const q = slots[0];
        const busy = busySlot === 1;
        return q ? (
            <div className="kenq-quoted">
                <a
                    href={fileLink(quotationUrl(r.id, 1, true))}
                    target="_blank"
                    rel="noreferrer"
                    className="kenq-pdf"
                    title={q.name}
                >
                    View PDF
                </a>
                <a
                    href={fileLink(quotationUrl(r.id, 1))}
                    download={q.name || ""}
                    className="kenq-link-btn"
                    style={{
                        display: "block",
                        maxWidth: 220,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        textAlign: "left",
                    }}
                    title={`Download ${q.name}`}
                >
                    📕 {q.name}
                </a>
                <div className="kenq-muted">
                    {q.uploaded_by}
                    {q.uploaded_by && " · "}
                    {formatDateTime(q.uploaded_at)}
                </div>
                <button className="kenq-link-btn" disabled={busy} onClick={() => onChoose(r.id, 1)}>
                    {busy ? "Uploading…" : "Replace"}
                </button>
            </div>
        ) : (
            <>
                <span className="kenq-badge">Pending</span>
                <button className="kenq-attach" disabled={busy} onClick={() => onChoose(r.id, 1)}>
                    {busy ? "Uploading…" : "Attach PDF"}
                </button>
            </>
        );
    }

    /* ---- several quotations: compact stack ----
         2/5
         [Q1 file.pdf ⬇ ↻]
         [Q2 file.pdf ⬇ ↻]
         [+]
       "+" attaches the next PDF into the first empty slot. */
    const total = slots.length;
    const attached = slots.filter(Boolean).length;
    const nextSlot = slots.findIndex((q) => !q) + 1; // 0 when all are attached
    const done = attached === total;

    // After an edit: slots whose PDF is older than the edit still need replacing
    const editedAt = isEditedPending(r) && r.edited_at ? String(r.edited_at) : "";
    const isOld = (q) => !!editedAt && !!q && String(q.uploaded_at || "") < editedAt;

    const chip = {
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        width: "100%",
        maxWidth: 230,
        boxSizing: "border-box",
        padding: "2px 6px",
        border: "1px solid #c7d2fe",
        background: "#eef2ff",
        borderRadius: 6,
        fontSize: 12,
        lineHeight: "18px",
    };
    const oldChip = { ...chip, border: "1px solid #fdba74", background: "#fff7ed" };
    const iconBtn = {
        border: "none",
        background: "none",
        padding: 0,
        cursor: "pointer",
        fontSize: 12,
        lineHeight: 1,
        color: "#1e3a8a",
        textDecoration: "none",
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
            <span
                className="kenq-badge"
                style={done ? { background: "#dcfce7", color: "#166534" } : undefined}
                title={done ? `All ${total} quotations attached` : "Quotations attached"}
            >
                {attached}/{total}
            </span>

            {slots.map((q, i) => {
                const slot = i + 1;
                if (!q) return null;
                const busy = busySlot === slot;
                const old = isOld(q);
                const info = [q.name, q.uploaded_by, formatDateTime(q.uploaded_at)].filter(Boolean).join(" · ");
                const byLine = [q.uploaded_by, formatDateTime(q.uploaded_at)].filter(Boolean).join(" · ");
                return (
                    <div key={slot} style={{ width: "100%", maxWidth: 230 }}>
                    <span
                        style={old ? oldChip : chip}
                        title={old ? `${info} · uploaded before the edit — replace it` : info}
                    >
                        <a
                            href={fileLink(quotationUrl(r.id, slot, true))}
                            target="_blank"
                            rel="noreferrer"
                            style={{
                                flex: 1,
                                minWidth: 0,
                                color: "#1e3a8a",
                                fontWeight: 600,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                            }}
                        >
                            📕 Q{slot} {q.name}
                        </a>
                        <a href={fileLink(quotationUrl(r.id, slot))} download={q.name || ""} style={iconBtn} title={`Download ${q.name}`}>
                            ⬇
                        </a>
                        <button
                            type="button"
                            style={iconBtn}
                            disabled={busy}
                            onClick={() => onChoose(r.id, slot)}
                            title={`Replace quotation ${slot}`}
                        >
                            {busy ? "…" : "↻"}
                        </button>
                    </span>
                    {/* Who attached this quotation and when */}
                    {byLine && (
                        <div className="kenq-muted" style={{ fontSize: 11, lineHeight: "14px", margin: "1px 0 2px 2px" }}>
                            {byLine}
                            {old && <span style={{ color: "#ea580c", fontWeight: 600 }}> · replace</span>}
                        </div>
                    )}
                    </div>
                );
            })}

            {!done && (
                <button
                    type="button"
                    className="kenq-attach"
                    style={{ margin: 0, padding: "2px 10px", minWidth: 0, lineHeight: "20px" }}
                    disabled={busySlot === nextSlot}
                    onClick={() => onChoose(r.id, nextSlot)}
                    title={`Attach quotation ${nextSlot} of ${total}`}
                >
                    {busySlot === nextSlot ? "Uploading…" : attached === 0 ? "+ Attach PDF" : "+"}
                </button>
            )}
        </div>
    );
}

/* WhatsApp glyph for the row action button */
const WhatsAppIcon = ({ size = 18 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21h.01c5.46 0 9.91-4.45 9.91-9.91C21.96 6.45 17.5 2 12.04 2Zm0 18.15h-.01a8.2 8.2 0 0 1-4.19-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.23 8.23 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.25-8.24 2.2 0 4.27.86 5.83 2.42a8.18 8.18 0 0 1 2.41 5.83c0 4.54-3.7 8.23-8.24 8.23Zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.16.24-.64.8-.78.97-.14.16-.29.18-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.12-.15.16-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.22.25-.86.85-.86 2.07 0 1.22.89 2.4 1.01 2.56.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.15-1.18-.06-.1-.23-.17-.48-.29Z" />
    </svg>
);

/* =====================================================
   PAGE
===================================================== */

export default function KsebEnquiry() {
    const [areas, setAreas] = useState([]);
    const [enquiries, setEnquiries] = useState([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [lastRefresh, setLastRefresh] = useState(null); // Date of the last successful load
    const [refreshError, setRefreshError] = useState("");
    const loadingRef = useRef(false); // stops two loads running at the same time
    const reloadAgainRef = useRef(false); // a save happened during a load -> load once more after it

    const [form, setForm] = useState(emptyForm);
    const [showForm, setShowForm] = useState(false);
    const [saving, setSaving] = useState(false);

    const [currentUser, setCurrentUser] = useState({ name: "", uid: "", role: "" });

    const [search, setSearch] = useState("");
    const [statusFilter, setStatusFilter] = useState("All");
    const [addedByFilter, setAddedByFilter] = useState("All"); // name in "Added By", or "All"
    // Enquiry date (created_at) filters: month "YYYY-MM" and one day "YYYY-MM-DD"
    const [monthFilter, setMonthFilter] = useState("");
    const [dateFilter, setDateFilter] = useState("");

    const [uploadingKey, setUploadingKey] = useState(null); // "id-slot" being uploaded
    const [whatsappEnquiry, setWhatsappEnquiry] = useState(null);
    const [poEnquiry, setPoEnquiry] = useState(null); // enquiry whose PO box is open
    const [lostEnquiry, setLostEnquiry] = useState(null); // enquiry whose Lost box is open
    const [imprestEnquiry, setImprestEnquiry] = useState(null); // enquiry whose Imprest box is open
    const fileInputRef = useRef(null);
    const uploadTargetRef = useRef(null);

    const { isSpecial: isSpecialUid } = useSpecialUsers();
    const isSpecial = isSpecialUid(currentUser.uid);
    const canDelete = currentUser.role === "admin" || isSpecial;
    // Admin and the special user see every enquiry; everyone else only their own
    const canSeeAll = canDelete;
    // The person who added the enquiry, admins and the special user can edit it
    const canEdit = (r) => canDelete || (!!currentUser.uid && r.added_by_uid === currentUser.uid);
    const isEditing = !!form.id;
    // Everest quotation number: only for enquiries added from Tender Details
    // (not shown when adding a new enquiry here with "+ New Enquiry")
    const showQuotationNo = isEditing && (!!form.tender_id || !!form.quotation_no);
    // Login + role loaded (both are set together after the Firestore lookup)
    const userReady = !!currentUser.uid;

    /* ---------- current user ("Added by") ---------- */
    useEffect(() => {
        const unsub = onAuthStateChanged(auth, async (user) => {
            if (!user) return;
            let name = user.displayName || user.email || "";
            let role = "";
            try {
                const snap = await getDoc(doc(db, "Users", user.uid));
                if (snap.exists()) {
                    const d = snap.data();
                    const full = `${d.firstName || ""} ${d.lastName || ""}`.trim();
                    if (full) name = full;
                    role = d.role || "";
                }
                if (!role) {
                    const roleSnap = await getDoc(doc(db, "roles", user.uid));
                    if (roleSnap.exists()) role = roleSnap.data().role || "";
                }
            } catch (err) {
                console.error("User lookup failed:", err);
            }
            setCurrentUser({ name, uid: user.uid, role: String(role).trim().toLowerCase() });
        });
        return () => unsub();
    }, []);

    /* ---------- data ---------- */
    const loadAreas = async () => {
        try {
            const res = await apiFetch(`${API}/ksebdirectory.php`);
            const json = await res.json();
            const rows = Array.isArray(json) ? json : json.data || [];
            const list = rows
                .filter((r) => (r.PLACE || "").trim())
                .map((r) => ({
                    id: r.id,
                    place: r.PLACE.trim(),
                    type: (r.AREA || "").trim(),
                    // Tally ledger name linked to this area on the KSEB Directory page
                    tally: (r.tally_name || r.TALLY_NAME || "").trim(),
                    emails: unique(splitValues(r.MAIL_ID)),
                    phones: unique([
                        ...splitValues(r.RECEIPTION_CUG),
                        ...splitValues(r.RECEIPTION_LAND),
                    ]),
                }))
                .sort((a, b) => a.place.localeCompare(b.place));
            setAreas(list);
        } catch (err) {
            console.error(err);
            alert("Could not load areas: " + err.message);
        }
    };

    // silent = automatic refresh: no alert pop-up when it fails, just a note in the header
    const loadEnquiries = async ({ silent = false } = {}) => {
        if (loadingRef.current) {
            if (!silent) reloadAgainRef.current = true;
            return;
        }
        loadingRef.current = true;
        setRefreshing(true);
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php?action=list`);
            const json = await res.json();
            if (json.success === false) throw new Error(json.message || "Server error");
            setEnquiries(json.data || []);
            setLastRefresh(new Date());
            setRefreshError("");
        } catch (err) {
            console.error(err);
            setRefreshError(err.message);
            if (!silent) alert("Could not load enquiries: " + err.message);
        } finally {
            loadingRef.current = false;
            setRefreshing(false);
            setLoading(false);
            if (reloadAgainRef.current) {
                reloadAgainRef.current = false;
                loadEnquiries({ silent: true });
            }
        }
    };

    useEffect(() => {
        loadAreas();
        loadEnquiries();
    }, []);

    /* ---------- auto refresh ----------
       Every AUTO_REFRESH_SECONDS while the page is on screen, and straight
       away when you come back to the tab / app. Nothing is reloaded while
       the tab is hidden. */
    useEffect(() => {
        const tick = () => {
            if (document.visibilityState === "visible") loadEnquiries({ silent: true });
        };
        const timer = setInterval(tick, AUTO_REFRESH_SECONDS * 1000);
        document.addEventListener("visibilitychange", tick);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", tick);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /* ---------- only the enquiries this login may see ----------
       Admin / special user: everything.
       Everyone else: only the enquiries they added themselves.
       Nothing is shown until the login (and role) has loaded, so
       other people's rows never flash on screen. */
    const myEnquiries = useMemo(() => {
        if (!userReady) return [];
        if (canSeeAll) return enquiries;
        return enquiries.filter((r) => r.added_by_uid === currentUser.uid);
    }, [enquiries, userReady, canSeeAll, currentUser.uid]);

    /* ---------- Tally name of each area (from the KSEB Directory) ----------
       Matched by area_id, so changing the Tally name on the directory page
       shows up here on the next load. */
    const tallyByAreaId = useMemo(() => {
        const map = {};
        areas.forEach((a) => {
            if (a.tally) map[String(a.id)] = a.tally;
        });
        return map;
    }, [areas]);
    const tallyNameOf = (r) => tallyByAreaId[String(r.area_id)] || "";

    /* ---------- form ---------- */
    const pickArea = (area) => {
        setForm((f) => ({
            ...f,
            area,
            emails: area.emails.length ? [...area.emails] : [""],
            phones: area.phones.length ? [...area.phones] : [""],
        }));
    };

    /* Opens the form filled with an existing enquiry */
    const openEdit = (r) => {
        const area = areas.find((a) => String(a.id) === String(r.area_id)) || {
            id: r.area_id,
            place: r.area_name,
            type: r.area_type || "",
            tally: "",
            emails: [],
            phones: [],
        };
        setForm({
            ...emptyForm,
            id: r.id,
            added_by: r.added_by || "",
            area,
            emails: r.emails?.length ? [...r.emails] : [""],
            phones: r.phones?.length ? [...r.phones] : [""],
            enquiry_details: r.enquiry_details || "",
            quotation_no: r.quotation_no || "",
            tender_id: r.tender_id || null,
            keptFiles: [...(r.enquiry_files || [])],
            files: [],
            quotation_count: quotationCountOf(r),
            savedQuotations: savedQuotationsOf(r),
        });
        setShowForm(true);
    };

    const setQuotationCount = (n) =>
        setForm((f) => ({ ...f, quotation_count: Math.min(MAX_QUOTATIONS, Math.max(1, Number(n) || 1)) }));

    const removeKeptFile = (index) =>
        setForm((f) => ({ ...f, keptFiles: f.keptFiles.filter((_, i) => i !== index) }));

    const closeForm = () => {
        setShowForm(false);
        setForm(emptyForm);
    };

    const addFiles = (e) => {
        const picked = Array.from(e.target.files || []);
        e.target.value = "";
        const bad = picked.find((f) => !isAllowedFile(f));
        if (bad) return alert(`${bad.name}: only PDF or image files can be attached`);
        const empty = picked.find((f) => f.size === 0);
        if (empty) return alert(`${empty.name} is empty (0 bytes). Please re-save or re-download it and attach again.`);
        const big = picked.find((f) => f.size > MAX_FILE_MB * 1024 * 1024);
        if (big) return alert(`${big.name} is larger than ${MAX_FILE_MB} MB`);
        setForm((f) => {
            const files = [...f.files, ...picked];
            if (files.length + f.keptFiles.length > MAX_FILES) {
                alert(`You can attach at most ${MAX_FILES} files`);
                return f;
            }
            return { ...f, files };
        });
    };

    const removeFile = (index) =>
        setForm((f) => ({ ...f, files: f.files.filter((_, i) => i !== index) }));

    const submit = async (e) => {
        e.preventDefault();
        if (!form.area) return alert("Please select an area");
        if (!form.enquiry_details.trim() && form.files.length + form.keptFiles.length === 0) {
            return alert("Type the enquiry details or attach the enquiry PDF / image");
        }

        const emails = form.emails.map((x) => x.trim()).filter(Boolean);
        const bad = emails.find((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
        if (bad) return alert(`"${bad}" is not a valid email`);

        // Lowering the number of quotations removes the PDFs above the new number
        const count = form.quotation_count;
        const removedPdfs = form.savedQuotations.slice(count).filter(Boolean).length;
        if (
            isEditing &&
            removedPdfs > 0 &&
            !window.confirm(
                `Changing to ${count} quotation${count === 1 ? "" : "s"} removes ${removedPdfs} quotation PDF${
                    removedPdfs === 1 ? "" : "s"
                } already attached (quotation ${count + 1} and above). Continue?`
            )
        ) {
            return;
        }

        const fd = new FormData();
        if (isEditing) {
            fd.append("action", "update");
            fd.append("id", form.id);
            fd.append("keep_files", JSON.stringify(form.keptFiles.map((f) => f.path)));
            // Shown in the special user's "Edited" notification
            fd.append("edited_by", currentUser.name);
        } else {
            fd.append("action", "add");
            fd.append("added_by", currentUser.name);
            fd.append("added_by_uid", currentUser.uid);
        }
        fd.append("area_id", form.area.id ?? "");
        fd.append("area_name", form.area.place);
        fd.append("area_type", form.area.type);
        fd.append("emails", JSON.stringify(emails));
        fd.append("phones", JSON.stringify(form.phones.map((x) => x.trim()).filter(Boolean)));
        fd.append("enquiry_details", form.enquiry_details);
        // Only enquiries from Tender Details have the quotation number field
        if (showQuotationNo) fd.append("quotation_no", form.quotation_no.trim());
        // Number of quotation PDFs needed (1 – MAX_QUOTATIONS).
        // three_quotation is still sent for older server code / reports: 1 = more than one quotation.
        fd.append("quotation_count", String(count));
        fd.append("three_quotation", count > 1 ? "1" : "0");
        form.files.forEach((file) => fd.append("enquiry_files[]", file));

        setSaving(true);
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php`, {
                method: "POST",
                body: fd,
            });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            closeForm();
            loadEnquiries();
        } catch (err) {
            alert("Could not save: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    /* ---------- quotation PDF ---------- */
    // slot = 1, 2, 3 … up to the enquiry's quotation_count
    const chooseQuotation = (id, slot = 1) => {
        uploadTargetRef.current = { id, slot };
        fileInputRef.current.value = "";
        fileInputRef.current.click();
    };

    const uploadQuotation = async (e) => {
        const file = e.target.files?.[0];
        const { id, slot } = uploadTargetRef.current || {};
        if (!file || !id) return;

        if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
            return alert("Please choose a PDF file");
        }

        const fd = new FormData();
        fd.append("action", "upload_quotation");
        fd.append("id", id);
        fd.append("slot", slot);
        fd.append("uploaded_by", currentUser.name);
        fd.append("quotation_pdf", file);

        setUploadingKey(`${id}-${slot}`);
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php`, { method: "POST", body: fd });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            loadEnquiries();
        } catch (err) {
            alert("Upload failed: " + err.message);
        } finally {
            setUploadingKey(null);
        }
    };

    const deleteEnquiry = async (id) => {
        if (!window.confirm("Delete this enquiry?")) return;
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php`, {
                method: "POST",
                body: JSON.stringify({ action: "delete", id }),
            });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            loadEnquiries();
        } catch (err) {
            alert("Delete failed: " + err.message);
        }
    };

    /* ---------- filtering ---------- */
    /* Serial number: the first enquiry ever added is 1, each new one
       continues the count. It stays with the enquiry wherever it is shown
       (search / filter / edited-on-top do not renumber). */
    const serialById = useMemo(() => {
        const byAge = [...myEnquiries].sort(
            (a, b) =>
                String(a.created_at || "").localeCompare(String(b.created_at || "")) ||
                Number(a.id) - Number(b.id)
        );
        const map = {};
        byAge.forEach((r, i) => {
            map[r.id] = i + 1;
        });
        return map;
    }, [myEnquiries]);

    // How many times the enquiry was edited (saved with the Edit button). Kept by kseb_enquiry.php.
    const editCount = (r) => Number(r.edit_count) || 0;
    const MANY_EDITS = 3; // highlighted from this many edits

    // People in the "Added By" column, with how many enquiries each added
    const addedByOptions = useMemo(() => {
        const counts = {};
        myEnquiries.forEach((r) => {
            const name = (r.added_by || "").trim() || "—";
            counts[name] = (counts[name] || 0) + 1;
        });
        return Object.entries(counts).sort((a, b) => a[0].localeCompare(b[0]));
    }, [myEnquiries]);

    // Months that have enquiries, newest first, with how many each
    const monthOptions = useMemo(() => {
        const counts = {};
        myEnquiries.forEach((r) => {
            const m = String(r.created_at || "").slice(0, 7);
            if (/^\d{4}-\d{2}$/.test(m)) counts[m] = (counts[m] || 0) + 1;
        });
        return Object.entries(counts).sort((a, b) => b[0].localeCompare(a[0]));
    }, [myEnquiries]);

    const monthName = (m) => {
        const [y, mo] = m.split("-").map(Number);
        return new Date(y, mo - 1, 1).toLocaleString("en-IN", { month: "long", year: "numeric" });
    };

    // A day outside the chosen month clears the month, so the day still shows.
    const changeDateFilter = (value) => {
        setDateFilter(value);
        if (value && monthFilter && value.slice(0, 7) !== monthFilter) setMonthFilter("");
    };

    const changeMonthFilter = (value) => {
        setMonthFilter(value);
        if (value && dateFilter && dateFilter.slice(0, 7) !== value) setDateFilter("");
    };

    const visible = useMemo(() => {
        const q = search.trim().toLowerCase();
        const list = myEnquiries.filter((r) => {
            const day = String(r.created_at || "").slice(0, 10);
            if (monthFilter && day.slice(0, 7) !== monthFilter) return false;
            if (dateFilter && day !== dateFilter) return false;
            const quoted = isQuoted(r);
            if (statusFilter === "Pending" && quoted) return false;
            if (statusFilter === "Quoted" && !quoted) return false;
            if (statusFilter === "PO Received" && !hasPo(r)) return false;
            if (statusFilter === "Imprest" && !hasImprest(r)) return false;
            if (statusFilter === "Lost" && !isLost(r)) return false;
            if (addedByFilter !== "All" && ((r.added_by || "").trim() || "—") !== addedByFilter) return false;
            if (!q) return true;
            return [
                r.area_name,
                tallyByAreaId[String(r.area_id)] || "",
                r.enquiry_details,
                r.quotation_no || "",
                r.tender_id ? `tender ${r.tender_id}` : "",
                r.added_by,
                r.po_number || "",
                isLost(r) ? `lost ${r.lost_reason || ""} ${r.lost_note || ""}` : "",
                hasImprest(r)
                    ? `imprest ${r.imprest_note || ""} ${r.imprest_file_name || ""} ${r.imprest_invoice_no || ""}`
                    : "",
                ...quotationSlots(r).map((q) => q?.name || ""),
                ...(r.emails || []),
                ...(r.phones || []),
                ...(r.enquiry_files || []).map((f) => f.name),
            ]
                .join(" ")
                .toLowerCase()
                .includes(q);
        });
        // Edited enquiries go to the top (latest edit first) so they are not
        // forgotten; the rest keep the list order (newest first).
        // Multi-quotation enquiries stay on top until every PDF is re-attached.
        const edited = list
            .filter(isEditedPending)
            .sort((a, b) => String(b.edited_at || "").localeCompare(String(a.edited_at || "")));
        return [...edited, ...list.filter((r) => !isEditedPending(r))];
    }, [myEnquiries, search, statusFilter, addedByFilter, monthFilter, dateFilter, tallyByAreaId]);

    const pendingCount = myEnquiries.filter((r) => !isQuoted(r)).length;
    const poCount = myEnquiries.filter(hasPo).length;
    const lostCount = myEnquiries.filter(isLost).length;
    const imprestCount = myEnquiries.filter(hasImprest).length;
    const showLoading = loading || !userReady;

    return (
        <>
            <Banner />
            <div className="kenq-container">
                <div className="kenq-header">
                    <div>
                        <h2>KSEB Enquiry</h2>
                        <p className="kenq-sub">
                            {myEnquiries.length} {canSeeAll ? "enquiries" : "of your enquiries"} ·{" "}
                            {pendingCount} waiting for quotation · {poCount} converted to PO · {imprestCount} imprest · {lostCount} lost
                        </p>
                        <div
                            className="kenq-muted"
                            style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12 }}
                        >
                            <span title={`Refreshes automatically every ${AUTO_REFRESH_SECONDS} seconds`}>
                                {refreshing
                                    ? "Refreshing…"
                                    : lastRefresh
                                    ? `Last refreshed: ${lastRefresh.toLocaleTimeString("en-IN", {
                                          hour: "2-digit",
                                          minute: "2-digit",
                                          second: "2-digit",
                                      })}`
                                    : "Not refreshed yet"}
                                {" · auto every "}
                                {AUTO_REFRESH_SECONDS}s
                            </span>
                            <button
                                type="button"
                                className="kenq-link-btn"
                                style={{ padding: 0 }}
                                disabled={refreshing}
                                onClick={() => loadEnquiries()}
                                title="Refresh now"
                            >
                                ⟳ Refresh
                            </button>
                            {refreshError && !refreshing && (
                                <span style={{ color: "#b91c1c" }} title={refreshError}>
                                    ⚠ Last refresh failed
                                </span>
                            )}
                        </div>
                    </div>
                    <button className="kenq-primary" onClick={() => setShowForm(true)}>
                        + New Enquiry
                    </button>
                </div>

                <div className="kenq-toolbar">
                    <input
                        className="kenq-input"
                        placeholder="Search area, tally name, item, person, phone, PO no, imprest, lost reason…"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                    {/* Only useful when the list has more than one person's enquiries */}
                    {addedByOptions.length > 1 && (
                        <select
                            className="kenq-input"
                            style={{ width: "auto", minWidth: 170, flex: "0 0 auto" }}
                            value={addedByFilter}
                            onChange={(e) => setAddedByFilter(e.target.value)}
                            title="Show only the enquiries added by one person"
                        >
                            <option value="All">Added by: Everyone ({myEnquiries.length})</option>
                            {addedByOptions.map(([name, count]) => (
                                <option key={name} value={name}>
                                    {name} ({count})
                                </option>
                            ))}
                        </select>
                    )}
                    <select
                        className="kenq-input"
                        style={{ width: "auto", minWidth: 150, flex: "0 0 auto" }}
                        value={monthFilter}
                        onChange={(e) => changeMonthFilter(e.target.value)}
                        title="Show only the enquiries added in one month"
                    >
                        <option value="">All months</option>
                        {monthOptions.map(([m, count]) => (
                            <option key={m} value={m}>
                                {monthName(m)} ({count})
                            </option>
                        ))}
                    </select>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flex: "0 0 auto" }}>
                        <input
                            type="date"
                            className="kenq-input"
                            style={{ width: "auto" }}
                            value={dateFilter}
                            onChange={(e) => changeDateFilter(e.target.value)}
                            title="Show only the enquiries added on one day"
                        />
                        {dateFilter && (
                            <button
                                type="button"
                                className="kenq-link-btn"
                                onClick={() => setDateFilter("")}
                                title="Clear date"
                            >
                                ✕
                            </button>
                        )}
                    </div>
                    <div className="kenq-tabs">
                        {["All", "Pending", "Quoted", "PO Received", "Imprest", "Lost"].map((s) => (
                            <button
                                key={s}
                                className={statusFilter === s ? "active" : ""}
                                onClick={() => setStatusFilter(s)}
                            >
                                {s}
                            </button>
                        ))}
                    </div>
                </div>

                <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/pdf,.pdf"
                    style={{ display: "none" }}
                    onChange={uploadQuotation}
                />

                <div className="kenq-table-wrap">
                    <table className="kenq-table">
                        <thead>
                            <tr>
                                <th>Sl No</th>
                                <th>Area</th>
                                <th>Mail ID</th>
                                <th>Phone</th>
                                <th>Enquiry Details</th>
                                <th>Added By</th>
                                <th>Quotation</th>
                                <th className="kenq-actions-col">Actions</th>
                                <th>PO / Imprest / Lost</th>
                            </tr>
                        </thead>
                        <tbody>
                            {showLoading && (
                                <tr>
                                    <td colSpan={9} className="kenq-empty">Loading…</td>
                                </tr>
                            )}
                            {!showLoading && visible.length === 0 && (
                                <tr>
                                    <td colSpan={9} className="kenq-empty">No enquiries</td>
                                </tr>
                            )}
                            {visible.map((r, i) => {
                                const editedPending = isEditedPending(r);
                                const tallyName = tallyNameOf(r);
                                const qCount = quotationCountOf(r);
                                return (
                                <tr
                                    key={r.id}
                                    style={editedPending ? { background: "#fff7ed" } : undefined}
                                >
                                    <td data-label="Sl No">{serialById[r.id] ?? i + 1}</td>
                                    <td data-label="Area" style={{ width: 180, minWidth: 180, maxWidth: 180 }}>
                                        {/* Fixed-width box: long names wrap inside the column instead of
                                            running over the Mail ID column */}
                                        <div
                                            style={{
                                                width: "100%",
                                                maxWidth: 180,
                                                whiteSpace: "normal",
                                                overflowWrap: "anywhere",
                                                wordBreak: "break-word",
                                            }}
                                        >
                                        <strong>{r.area_name}</strong>
                                        {r.area_type && <div className="kenq-muted">{r.area_type}</div>}
                                        {/* Tally ledger name linked to this area in the KSEB Directory */}
                                        {tallyName && (
                                            <div
                                                style={{
                                                    marginTop: 2,
                                                    fontSize: 11,
                                                    lineHeight: "14px",
                                                    color: "#1e3a8a",
                                                    fontWeight: 600,
                                                    whiteSpace: "normal",
                                                    overflowWrap: "anywhere",
                                                }}
                                                title={`Tally name: ${tallyName}`}
                                            >
                                                Tally: {tallyName}
                                            </div>
                                        )}
                                        {/* Badges on their own line(s) below the area so the column stays narrow */}
                                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 4 }}>
                                            {isSpecial && r.admin_seen === 0 && (
                                                <span
                                                    className="kenq-badge"
                                                    style={{ background: "#2563eb", color: "#fff" }}
                                                >
                                                    New
                                                </span>
                                            )}
                                            {/* "Edited (N)": N = how many times the enquiry was edited.
                                                Orange = edited after the quotation, waiting for a new one
                                                (every one for a multi-quotation enquiry);
                                                red = edited MANY_EDITS or more times; grey = edited earlier. */}
                                            {(editedPending || editCount(r) > 0) && (
                                                <span
                                                    className="kenq-badge"
                                                    style={{
                                                        color: "#fff",
                                                        background:
                                                            editCount(r) >= MANY_EDITS
                                                                ? "#b91c1c"
                                                                : editedPending
                                                                ? "#ea580c"
                                                                : "#6b7280",
                                                    }}
                                                    title={[
                                                        editCount(r) > 0
                                                            ? `Edited ${editCount(r)} time${editCount(r) === 1 ? "" : "s"}`
                                                            : "Edited",
                                                        r.edited_by ? `last by ${r.edited_by}` : "",
                                                        r.edited_at ? formatDateTime(r.edited_at) : "",
                                                        editedPending
                                                            ? qCount > 1
                                                                ? `all ${qCount} quotations need to be replaced`
                                                                : "quotation needs to be replaced"
                                                            : "",
                                                    ]
                                                        .filter(Boolean)
                                                        .join(" · ")}
                                                >
                                                    Edited{editCount(r) > 0 ? ` (${editCount(r)})` : ""}
                                                </span>
                                            )}
                                            {/* Quotation uploaded again after that edit (every one for multi-quotation) */}
                                            {!!Number(r.quotation_replaced) && !editedPending && (
                                                <span
                                                    className="kenq-badge"
                                                    style={{ background: "#15803d", color: "#fff" }}
                                                    title={`Quotation replaced after the enquiry was edited${
                                                        r.edited_by ? ` by ${r.edited_by}` : ""
                                                    }`}
                                                >
                                                    Replaced
                                                </span>
                                            )}
                                            {qCount > 1 && (
                                                <span
                                                    className="kenq-badge"
                                                    style={{ background: "#7c3aed", color: "#fff" }}
                                                >
                                                    {qCount} Quotation
                                                </span>
                                            )}
                                            {/* Quotation converted to a purchase order */}
                                            {hasPo(r) && (
                                                <span
                                                    className="kenq-badge"
                                                    style={{ background: "#166534", color: "#fff" }}
                                                    title={`PO No: ${r.po_number}`}
                                                >
                                                    PO
                                                </span>
                                            )}
                                            {/* Paid from imprest money (no PO) */}
                                            {hasImprest(r) && (
                                                <span
                                                    className="kenq-badge"
                                                    style={{ background: "#b45309", color: "#fff" }}
                                                    title={`Imprest${r.imprest_date ? `: ${formatDate(r.imprest_date)}` : ""}`}
                                                >
                                                    Imprest
                                                </span>
                                            )}
                                            {/* Order lost */}
                                            {isLost(r) && (
                                                <span
                                                    className="kenq-badge"
                                                    style={{ background: "#b91c1c", color: "#fff" }}
                                                    title={`Lost: ${r.lost_reason || ""}`}
                                                >
                                                    Lost
                                                </span>
                                            )}
                                        </div>
                                        </div>
                                    </td>
                                    {/* Added in the edit -> red; removed -> crossed out (see editDiff.jsx) */}
                                    <td data-label="Mail ID">
                                        {(r.emails || []).map((m) => (
                                            <div key={m}>
                                                <a
                                                    href={`mailto:${m}`}
                                                    style={isNewInList(r.before_edit?.emails, m) ? addedStyle : undefined}
                                                    title={isNewInList(r.before_edit?.emails, m) ? "Added in the edit" : undefined}
                                                >
                                                    {m}
                                                </a>
                                            </div>
                                        ))}
                                        {removedFromList(r.before_edit?.emails, r.emails).map((m) => (
                                            <div key={`x-${m}`} style={removedStyle} title="Removed in the edit">
                                                {m}
                                            </div>
                                        ))}
                                    </td>
                                    <td data-label="Phone">
                                        {(r.phones || []).map((p) => (
                                            <div key={p}>
                                                <a
                                                    href={`tel:${p.replace(/\s/g, "")}`}
                                                    style={isNewInList(r.before_edit?.phones, p) ? addedStyle : undefined}
                                                    title={isNewInList(r.before_edit?.phones, p) ? "Added in the edit" : undefined}
                                                >
                                                    {p}
                                                </a>
                                            </div>
                                        ))}
                                        {removedFromList(r.before_edit?.phones, r.phones).map((p) => (
                                            <div key={`x-${p}`} style={removedStyle} title="Removed in the edit">
                                                {p}
                                            </div>
                                        ))}
                                    </td>
                                    <td data-label="Enquiry Details" className="kenq-details">
                                        {(r.quotation_no || r.tender_id) && (
                                            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 4 }}>
                                                {r.quotation_no && (
                                                    <span
                                                        className="kenq-badge"
                                                        style={{
                                                            background: "#e0e7ff",
                                                            color: "#1e3a8a",
                                                            fontWeight: 700,
                                                            whiteSpace: "normal",
                                                            wordBreak: "break-all",
                                                        }}
                                                        title="Everest quotation number"
                                                    >
                                                        Quotation No:{" "}
                                                        <EditedText
                                                            before={r.before_edit?.quotation_no}
                                                            text={r.quotation_no}
                                                        />
                                                    </span>
                                                )}
                                                {r.tender_id && (
                                                    <a
                                                        href="/tenderdetails"
                                                        className="kenq-badge"
                                                        style={{ background: "#f1f5f9", color: "#334155", textDecoration: "none" }}
                                                        title="Added from Tender Details"
                                                    >
                                                        From Tender #{r.tender_id}
                                                    </a>
                                                )}
                                            </div>
                                        )}
                                        {/* Words added in the edit are red, removed ones crossed out */}
                                        <EditedText before={r.before_edit?.enquiry_details} text={r.enquiry_details} />
                                        <Attachments enquiryId={r.id} files={r.enquiry_files} />
                                    </td>
                                    <td data-label="Added By">
                                        {/* Added by (always) and the latest edit (only when edited) */}
                                        <div>
                                            <span className="kenq-muted">Added by </span>
                                            {r.added_by || "—"}
                                        </div>
                                        <div className="kenq-muted">{formatDateTime(r.created_at)}</div>
                                        {r.edited_at && (editCount(r) > 0 || r.edited_by) && (
                                            <div style={{ marginTop: 6 }}>
                                                <div>
                                                    <span className="kenq-muted">Edited by </span>
                                                    {r.edited_by || "—"}
                                                </div>
                                                <div className="kenq-muted">{formatDateTime(r.edited_at)}</div>
                                            </div>
                                        )}
                                    </td>
                                    <td data-label="Quotation">
                                        <QuotationCell
                                            enquiry={r}
                                            uploadingKey={uploadingKey}
                                            onChoose={chooseQuotation}
                                        />
                                    </td>
                                    <td data-label="" className="kenq-actions-col">
                                        <div className="kenq-actions">
                                            <button
                                                type="button"
                                                className="kenq-action-btn kenq-action-whatsapp"
                                                onClick={() => setWhatsappEnquiry(r)}
                                                title="Send on WhatsApp"
                                                aria-label="Send on WhatsApp"
                                            >
                                                <WhatsAppIcon />
                                            </button>
                                            {canEdit(r) && (
                                                <button
                                                    type="button"
                                                    className="kenq-action-btn kenq-action-edit"
                                                    onClick={() => openEdit(r)}
                                                    title="Edit"
                                                    aria-label="Edit"
                                                >
                                                    <Pencil size={16} />
                                                </button>
                                            )}
                                            {canDelete && (
                                                <button
                                                    type="button"
                                                    className="kenq-action-btn kenq-action-delete"
                                                    onClick={() => deleteEnquiry(r.id)}
                                                    title="Delete"
                                                    aria-label="Delete"
                                                >
                                                    <Trash2 size={16} />
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                    <td data-label="PO / Imprest / Lost">
                                        <PoCell
                                            enquiry={r}
                                            onOpen={setPoEnquiry}
                                            onLost={setLostEnquiry}
                                            onImprest={setImprestEnquiry}
                                        />
                                    </td>
                                </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>

            {whatsappEnquiry && (
                <WhatsAppSend enquiry={whatsappEnquiry} onClose={() => setWhatsappEnquiry(null)} />
            )}

            {poEnquiry && (
                <PoModal
                    enquiry={poEnquiry}
                    currentUserName={currentUser.name}
                    onClose={() => setPoEnquiry(null)}
                    onSaved={() => {
                        setPoEnquiry(null);
                        loadEnquiries();
                    }}
                />
            )}

            {imprestEnquiry && (
                <ImprestModal
                    enquiry={imprestEnquiry}
                    currentUserName={currentUser.name}
                    onClose={() => setImprestEnquiry(null)}
                    onSaved={() => {
                        setImprestEnquiry(null);
                        loadEnquiries();
                    }}
                />
            )}

            {lostEnquiry && (
                <LostModal
                    enquiry={lostEnquiry}
                    currentUserName={currentUser.name}
                    onClose={() => setLostEnquiry(null)}
                    onSaved={() => {
                        setLostEnquiry(null);
                        loadEnquiries();
                    }}
                />
            )}

            {showForm && (
                <div className="kenq-overlay" onMouseDown={(e) => e.target === e.currentTarget && closeForm()}>
                    <form className="kenq-modal" onSubmit={submit}>
                        <div className="kenq-modal-head">
                            <h3>{isEditing ? "Edit KSEB Enquiry" : "New KSEB Enquiry"}</h3>
                            <button type="button" className="kenq-icon-btn" onClick={closeForm}>
                                ×
                            </button>
                        </div>

                        <div className="kenq-modal-body">
                            {/* BOX 1: AREA + CONTACTS */}
                            <div className="kenq-box">
                                <h4>Area & Contact</h4>
                                <div className="kenq-field">
                                    <label>Area</label>
                                    <AreaPicker areas={areas} value={form.area} onChange={pickArea} />
                                    {form.area?.tally && (
                                        <div className="kenq-muted" style={{ marginTop: 4, fontSize: 12 }}>
                                            🧾 Tally name: <strong>{form.area.tally}</strong>
                                        </div>
                                    )}
                                </div>

                                {form.area && (
                                    <>
                                        <MultiInput
                                            label="Mail ID"
                                            type="email"
                                            values={form.emails}
                                            placeholder="name@kseb.in"
                                            addLabel="Add another mail ID"
                                            onChange={(emails) => setForm((f) => ({ ...f, emails }))}
                                        />
                                        <MultiInput
                                            label="Phone"
                                            type="tel"
                                            values={form.phones}
                                            placeholder="Phone number"
                                            addLabel="Add another phone"
                                            onChange={(phones) => setForm((f) => ({ ...f, phones }))}
                                        />
                                    </>
                                )}
                            </div>

                            {/* BOX 2: ENQUIRY DETAILS (free text) */}
                            <div className="kenq-box">
                                <h4>Enquiry Details</h4>
                                {showQuotationNo && (
                                <div className="kenq-field">
                                    <label>Everest Quotation No</label>
                                    <input
                                        className="kenq-input"
                                        value={form.quotation_no}
                                        maxLength={150}
                                        placeholder="Optional"
                                        onChange={(e) => setForm((f) => ({ ...f, quotation_no: e.target.value }))}
                                    />
                                </div>
                                )}
                                <textarea
                                    className="kenq-input kenq-textarea"
                                    placeholder={"Type the enquiry here, e.g.\nItem name – Qty – Rate (optional)"}
                                    value={form.enquiry_details}
                                    onChange={(e) =>
                                        setForm((f) => ({ ...f, enquiry_details: e.target.value }))
                                    }
                                />

                                <label className="kenq-upload">
                                    <input
                                        type="file"
                                        multiple
                                        accept="application/pdf,.pdf,image/*"
                                        onChange={addFiles}
                                    />
                                    📎 Attach enquiry PDF / image
                                </label>

                                {form.keptFiles.length > 0 && (
                                    <ul className="kenq-file-list">
                                        {form.keptFiles.map((f, i) => (
                                            <li key={f.path}>
                                                <span>
                                                    {(f.type || "").startsWith("image/") ? "🖼️" : "📄"} {f.name}
                                                    <small> (saved)</small>
                                                </span>
                                                <button
                                                    type="button"
                                                    className="kenq-icon-btn"
                                                    title="Remove this attachment"
                                                    onClick={() => removeKeptFile(i)}
                                                >
                                                    ×
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}

                                {form.files.length > 0 && (
                                    <ul className="kenq-file-list">
                                        {form.files.map((f, i) => (
                                            <li key={`${f.name}-${i}`}>
                                                <span>
                                                    {f.type.startsWith("image/") ? "🖼️" : "📄"} {f.name}
                                                    <small> ({(f.size / 1024 / 1024).toFixed(1)} MB)</small>
                                                </span>
                                                <button
                                                    type="button"
                                                    className="kenq-icon-btn"
                                                    title="Remove"
                                                    onClick={() => removeFile(i)}
                                                >
                                                    ×
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>

                            {/* BOX 3: NUMBER OF QUOTATIONS
                                Same "3 Quotation" tick box as before (unticked = 1 quotation).
                                When ticked, "+" adds a 4th, 5th … quotation (up to MAX_QUOTATIONS)
                                for the rare enquiry that needs more; "−" goes back down to 3. */}
                            <div className="kenq-box">
                                <h4>Quotation</h4>
                                <label
                                    style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}
                                >
                                    <input
                                        type="checkbox"
                                        style={{ marginTop: 3 }}
                                        checked={form.quotation_count > 1}
                                        onChange={(e) =>
                                            setQuotationCount(e.target.checked ? Math.max(3, form.quotation_count) : 1)
                                        }
                                    />
                                    <span>
                                        <strong>3 Quotation</strong>
                                        <div className="kenq-muted">
                                            Tick when 3 quotations are needed — the quotation team can then attach
                                            3 PDFs. Use + if KSEB needs more than 3.
                                        </div>
                                    </span>
                                </label>

                                {form.quotation_count > 1 && (
                                    <div
                                        style={{
                                            display: "flex",
                                            alignItems: "center",
                                            gap: 10,
                                            marginTop: 10,
                                            marginLeft: 24,
                                            flexWrap: "wrap",
                                        }}
                                    >
                                        <button
                                            type="button"
                                            className="kenq-secondary"
                                            style={{ minWidth: 36, padding: "4px 10px", fontWeight: 700 }}
                                            disabled={form.quotation_count <= 3}
                                            onClick={() => setQuotationCount(form.quotation_count - 1)}
                                            title="One quotation less"
                                            aria-label="One quotation less"
                                        >
                                            −
                                        </button>
                                        <strong style={{ minWidth: 110, textAlign: "center" }}>
                                            {form.quotation_count} Quotations
                                        </strong>
                                        <button
                                            type="button"
                                            className="kenq-secondary"
                                            style={{ minWidth: 36, padding: "4px 10px", fontWeight: 700 }}
                                            disabled={form.quotation_count >= MAX_QUOTATIONS}
                                            onClick={() => setQuotationCount(form.quotation_count + 1)}
                                            title="Add one more quotation"
                                            aria-label="Add one more quotation"
                                        >
                                            +
                                        </button>
                                        {form.quotation_count >= MAX_QUOTATIONS && (
                                            <small className="kenq-muted">Maximum {MAX_QUOTATIONS}</small>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* BOX 4: ADDED BY (automatic) */}
                            <div className="kenq-box">
                                <h4>Added By</h4>
                                <input
                                    className="kenq-input"
                                    value={(isEditing ? form.added_by : currentUser.name) || "Loading…"}
                                    readOnly
                                />
                            </div>
                        </div>

                        <div className="kenq-modal-foot">
                            <button type="button" className="kenq-secondary" onClick={closeForm}>
                                Cancel
                            </button>
                            <button type="submit" className="kenq-primary" disabled={saving}>
                                {saving ? "Saving…" : isEditing ? "Update Enquiry" : "Save Enquiry"}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </>
    );
}

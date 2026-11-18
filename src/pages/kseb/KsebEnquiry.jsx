import Banner from "../../components/Banner/Banner.jsx";
import React, { useEffect, useMemo, useRef, useState } from "react";
import "./KsebEnquiry.css";
import "./KsebEnquiryActions.css";
import { Pencil, Trash2 } from "lucide-react";
import { auth, db } from "../../components/firebase";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { apiFetch } from "../../api/apiClient";
import { downloadKsebFile, ksebFileUrl } from "../../utils/downloadFile";

const API = "/serverphp";
const SPECIAL_UID = "Zj0y6xogiIQLiP0qnYWoHFSLGrf2";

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

const emptyForm = {
    id: null, // set when editing an existing enquiry
    added_by: "",
    keptFiles: [], // attachments already saved on the enquiry (edit only)
    area: null,
    emails: [""],
    phones: [""],
    enquiry_details: "",
    files: [],
    three_quotation: false, // ticked -> quotation team attaches 3 PDFs
    extraCount: 0, // quotation 2 / 3 PDFs already attached (edit only)
};

const MAX_FILES = 10;
const AUTO_REFRESH_SECONDS = 30; // list reloads by itself this often (only while the page is visible)
const MAX_FILE_MB = 15;
const isAllowedFile = (f) =>
    f.type === "application/pdf" ||
    f.type.startsWith("image/") ||
    /\.(pdf|jpe?g|png|webp|gif)$/i.test(f.name);

// Name the quotation was uploaded with (older rows fall back to the stored file name)
const quotationFileName = (r) => r.quotation_name || String(r.quotation_pdf || "").split("/").pop();

/* Link to quotation PDF number `slot` (1, 2 or 3) with its original file name */
const quotationUrl = (id, slot, inline = false) =>
    `${API}/kseb_enquiry.php?action=download&id=${id}&quotation=${slot}${inline ? "&inline=1" : ""}`;

/* Quotation slots of an enquiry: 1 slot normally, 3 when "3 Quotation" is ticked.
   Each slot is { path, name, uploaded_by, uploaded_at } or null (not attached yet). */
const quotationSlots = (r) => {
    const list = r.quotations || [
        r.quotation_pdf
            ? {
                  path: r.quotation_pdf,
                  name: quotationFileName(r),
                  uploaded_by: r.quotation_uploaded_by,
                  uploaded_at: r.quotation_uploaded_at,
              }
            : null,
    ];
    return Array.from({ length: Number(r.three_quotation) ? 3 : 1 }, (_, i) => list[i] || null);
};

// Quoted only when every slot has its PDF (all 3 for a "3 Quotation" enquiry)
const isQuoted = (r) => quotationSlots(r).every(Boolean);

/* An enquiry's attached PDFs / images: click downloads with the original name */
function Attachments({ enquiryId, files }) {
    if (!files || files.length === 0) return null;
    return (
        <div className="kenq-attachments">
            {files.map((f, index) => {
                const isImage = (f.type || "").startsWith("image/");
                return (
                    <button
                        type="button"
                        key={f.path}
                        className="kenq-link-btn"
                        style={{ display: "block", textAlign: "left", wordBreak: "break-all" }}
                        title={`Download ${f.name}`}
                        onClick={() => downloadKsebFile(enquiryId, { file: index })}
                    >
                        {isImage ? (
                            <img src={`${API}/${f.path}`} alt={f.name} className="kenq-thumb" />
                        ) : (
                            <span className="kenq-file-chip">📄 {f.name}</span>
                        )}
                    </button>
                );
            })}
        </div>
    );
}

/* =====================================================
   SEND ENQUIRY ON WHATSAPP (to a manager / colleague for rates)
   Message is only the area name + enquiry details
   (no mail ID / phone). WhatsApp opens its contact list
   to choose who gets it.
===================================================== */

const buildRateMessage = (r) =>
    [
        `${r.area_name}${r.area_type ? ` (${r.area_type})` : ""}`,
        "",
        (r.enquiry_details || "").trim(),
    ]
        .join("\n")
        .trim();

function WhatsAppSend({ enquiry, onClose }) {
    const files = enquiry.enquiry_files || [];
    const [message, setMessage] = useState(() => buildRateMessage(enquiry));
    // Attachments are sent by default (untick to send only the text)
    const [withFiles, setWithFiles] = useState(true);
    const [busy, setBusy] = useState(false);

    // Phones (Android / iPhone browsers) can hand the actual PDF / image files to WhatsApp
    const [canShareFiles] = useState(() => {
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

    // Files are downloaded as soon as this box opens, so tapping "Send" can open
    // the share menu straight away (phones refuse to share after a long wait).
    const [prepared, setPrepared] = useState(null); // File[] once ready
    const [prepError, setPrepError] = useState("");
    useEffect(() => {
        if (!canShareFiles || files.length === 0) return;
        let cancelled = false;
        Promise.all(
            files.map(async (f, i) => {
                const res = await fetch(ksebFileUrl(enquiry.id, { file: i, inline: true }));
                if (!res.ok) throw new Error(`Could not load ${f.name}`);
                const blob = await res.blob();
                return new File([blob], f.name, { type: f.type || blob.type });
            })
        )
            .then((list) => !cancelled && setPrepared(list))
            .catch((err) => !cancelled && setPrepError(err.message));
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enquiry.id, canShareFiles]);

    const shareFiles = withFiles && files.length > 0 && canShareFiles && !prepError;
    const waitingForFiles = shareFiles && !prepared;

    const fileLink = (index) =>
        `${window.location.origin}${ksebFileUrl(enquiry.id, { file: index, inline: true })}`;

    // Opens the installed WhatsApp app directly (no WhatsApp Web step).
    // No number: WhatsApp asks which chat / contact to send it to.
    const openWhatsApp = (text) => {
        window.location.href = `whatsapp://send?text=${encodeURIComponent(text)}`;
    };

    const send = async () => {
        if (!message.trim()) return alert("Message is empty");

        // Phone: share message + the real files through the share menu (pick WhatsApp)
        if (shareFiles && prepared && navigator.canShare({ files: prepared })) {
            setBusy(true);
            try {
                await navigator.share({ text: message, files: prepared });
                onClose();
            } catch (err) {
                if (err.name !== "AbortError") alert("Could not share: " + err.message);
            } finally {
                setBusy(false);
            }
            return;
        }

        // Computer / app / files could not be loaded:
        // WhatsApp with the text + links to every attachment
        const text =
            withFiles && files.length
                ? `${message}\n\n*Attachments:*\n${files.map((f, i) => `${f.name}: ${fileLink(i)}`).join("\n")}`
                : message;
        openWhatsApp(text);
        onClose();
    };

    return (
        <div className="kenq-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="kenq-modal kenq-wa-modal">
                <div className="kenq-modal-head">
                    <h3>📲 Send on WhatsApp</h3>
                    <button type="button" className="kenq-icon-btn" onClick={onClose}>
                        ×
                    </button>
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
                        <button
                            type="button"
                            className="kenq-link-btn"
                            onClick={() => setMessage(buildRateMessage(enquiry))}
                        >
                            Reset message
                        </button>
                    </div>

                    {files.length > 0 && (
                        <div className="kenq-box">
                            <label style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 600 }}>
                                <input
                                    type="checkbox"
                                    checked={withFiles}
                                    onChange={(e) => setWithFiles(e.target.checked)}
                                />
                                Send the enquiry attachments ({files.length})
                            </label>
                            <ul className="kenq-file-list">
                                {files.map((f) => (
                                    <li key={f.path}>
                                        <span>
                                            {(f.type || "").startsWith("image/") ? "🖼️" : "📄"} {f.name}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                            <small className="kenq-muted">
                                {!canShareFiles
                                    ? "Links to these files are added to the message (this device cannot attach files to WhatsApp directly)."
                                    : prepError
                                    ? `Files could not be loaded (${prepError}) — links are added to the message instead.`
                                    : !prepared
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
   SEARCHABLE AREA DROPDOWN
===================================================== */

function AreaPicker({ areas, value, onChange }) {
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
                a.type.toLowerCase().includes(q)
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

function MultiInput({ label, type, values, onChange, addLabel, placeholder }) {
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
   1 PDF normally; 3 PDFs (Quotation 1 / 2 / 3) when the
   enquiry was ticked as "3 Quotation".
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
                    href={quotationUrl(r.id, 1, true)}
                    target="_blank"
                    rel="noreferrer"
                    className="kenq-pdf"
                    title={q.name}
                >
                    View PDF
                </a>
                <a
                    href={quotationUrl(r.id, 1)}
                    download={q.name || ""}
                    className="kenq-link-btn"
                    style={{ display: "block", wordBreak: "break-all", textAlign: "left" }}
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

    /* ---- "3 Quotation": compact stack ----
         2/3
         [Q1 file.pdf ⬇ ↻]
         [Q2 file.pdf ⬇ ↻]
         [+]
       "+" attaches the next PDF into the first empty slot. */
    const attached = slots.filter(Boolean).length;
    const nextSlot = slots.findIndex((q) => !q) + 1; // 0 when all 3 are attached
    const done = attached === 3;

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
                title={done ? "All 3 quotations attached" : "Quotations attached"}
            >
                {attached}/3
            </span>

            {slots.map((q, i) => {
                const slot = i + 1;
                if (!q) return null;
                const busy = busySlot === slot;
                const info = [q.name, q.uploaded_by, formatDateTime(q.uploaded_at)].filter(Boolean).join(" · ");
                return (
                    <span key={slot} style={chip} title={info}>
                        <a
                            href={quotationUrl(r.id, slot, true)}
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
                        <a href={quotationUrl(r.id, slot)} download={q.name || ""} style={iconBtn} title={`Download ${q.name}`}>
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
                );
            })}

            {!done && (
                <button
                    type="button"
                    className="kenq-attach"
                    style={{ margin: 0, padding: "2px 10px", minWidth: 0, lineHeight: "20px" }}
                    disabled={busySlot === nextSlot}
                    onClick={() => onChoose(r.id, nextSlot)}
                    title={`Attach quotation ${nextSlot} of 3`}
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

    const [uploadingKey, setUploadingKey] = useState(null); // "id-slot" being uploaded
    const [whatsappEnquiry, setWhatsappEnquiry] = useState(null);
    const fileInputRef = useRef(null);
    const uploadTargetRef = useRef(null);

    const isSpecial = currentUser.uid === SPECIAL_UID;
    const canDelete = currentUser.role === "admin" || isSpecial;
    // Admin and the special user see every enquiry; everyone else only their own
    const canSeeAll = canDelete;
    // The person who added the enquiry, admins and the special user can edit it
    const canEdit = (r) => canDelete || (!!currentUser.uid && r.added_by_uid === currentUser.uid);
    const isEditing = !!form.id;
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
            keptFiles: [...(r.enquiry_files || [])],
            files: [],
            three_quotation: !!Number(r.three_quotation),
            extraCount: quotationSlots({ ...r, three_quotation: 1 }).slice(1).filter(Boolean).length,
        });
        setShowForm(true);
    };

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

        if (
            isEditing &&
            !form.three_quotation &&
            form.extraCount > 0 &&
            !window.confirm(
                "Unticking \"3 Quotation\" removes the quotation 2 / 3 PDFs already attached. Continue?"
            )
        ) {
            return;
        }

        const fd = new FormData();
        if (isEditing) {
            fd.append("action", "update");
            fd.append("id", form.id);
            fd.append("keep_files", JSON.stringify(form.keptFiles.map((f) => f.path)));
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
        fd.append("three_quotation", form.three_quotation ? "1" : "0");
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
    // slot = 1, 2 or 3 (2 and 3 only for "3 Quotation" enquiries)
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
    const visible = useMemo(() => {
        const q = search.trim().toLowerCase();
        return myEnquiries.filter((r) => {
            const quoted = isQuoted(r);
            if (statusFilter === "Pending" && quoted) return false;
            if (statusFilter === "Quoted" && !quoted) return false;
            if (!q) return true;
            return [
                r.area_name,
                r.enquiry_details,
                r.added_by,
                ...quotationSlots(r).map((q) => q?.name || ""),
                ...(r.emails || []),
                ...(r.phones || []),
                ...(r.enquiry_files || []).map((f) => f.name),
            ]
                .join(" ")
                .toLowerCase()
                .includes(q);
        });
    }, [myEnquiries, search, statusFilter]);

    const pendingCount = myEnquiries.filter((r) => !isQuoted(r)).length;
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
                            {pendingCount} waiting for quotation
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
                        placeholder="Search area, item, person, phone…"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                    <div className="kenq-tabs">
                        {["All", "Pending", "Quoted"].map((s) => (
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
                                <th>#</th>
                                <th>Area</th>
                                <th>Mail ID</th>
                                <th>Phone</th>
                                <th>Enquiry Details</th>
                                <th>Added By</th>
                                <th>Quotation</th>
                                <th className="kenq-actions-col">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {showLoading && (
                                <tr>
                                    <td colSpan={8} className="kenq-empty">Loading…</td>
                                </tr>
                            )}
                            {!showLoading && visible.length === 0 && (
                                <tr>
                                    <td colSpan={8} className="kenq-empty">No enquiries</td>
                                </tr>
                            )}
                            {visible.map((r, i) => (
                                <tr key={r.id}>
                                    <td data-label="#">{i + 1}</td>
                                    <td data-label="Area">
                                        <strong>{r.area_name}</strong>
                                        {isSpecial && r.admin_seen === 0 && (
                                            <span
                                                className="kenq-badge"
                                                style={{ marginLeft: 6, background: "#2563eb", color: "#fff" }}
                                            >
                                                New
                                            </span>
                                        )}
                                        {!!Number(r.three_quotation) && (
                                            <span
                                                className="kenq-badge"
                                                style={{ marginLeft: 6, background: "#7c3aed", color: "#fff" }}
                                            >
                                                3 Quotation
                                            </span>
                                        )}
                                        {r.area_type && <div className="kenq-muted">{r.area_type}</div>}
                                    </td>
                                    <td data-label="Mail ID">
                                        {(r.emails || []).map((m) => (
                                            <div key={m}>
                                                <a href={`mailto:${m}`}>{m}</a>
                                            </div>
                                        ))}
                                    </td>
                                    <td data-label="Phone">
                                        {(r.phones || []).map((p) => (
                                            <div key={p}>
                                                <a href={`tel:${p.replace(/\s/g, "")}`}>{p}</a>
                                            </div>
                                        ))}
                                    </td>
                                    <td data-label="Enquiry Details" className="kenq-details">
                                        {r.enquiry_details}
                                        <Attachments enquiryId={r.id} files={r.enquiry_files} />
                                    </td>
                                    <td data-label="Added By">
                                        {r.added_by || "—"}
                                        <div className="kenq-muted">{formatDateTime(r.created_at)}</div>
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
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {whatsappEnquiry && (
                <WhatsAppSend enquiry={whatsappEnquiry} onClose={() => setWhatsappEnquiry(null)} />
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

                            {/* BOX 3: NUMBER OF QUOTATIONS */}
                            <div className="kenq-box">
                                <h4>Quotation</h4>
                                <label
                                    style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}
                                >
                                    <input
                                        type="checkbox"
                                        style={{ marginTop: 3 }}
                                        checked={form.three_quotation}
                                        onChange={(e) =>
                                            setForm((f) => ({ ...f, three_quotation: e.target.checked }))
                                        }
                                    />
                                    <span>
                                        <strong>3 Quotation</strong>
                                        <div className="kenq-muted">
                                            Tick when 3 quotations are needed — the quotation team can then attach
                                            3 PDFs.
                                        </div>
                                    </span>
                                </label>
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

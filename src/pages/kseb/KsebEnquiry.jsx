import Banner from "../../components/Banner/Banner.jsx";
import React, { useEffect, useMemo, useRef, useState } from "react";
import "./KsebEnquiry.css";
import { auth, db } from "../../components/firebase";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { apiFetch } from "../../api/apiClient";
import { downloadFile, namedFileUrl } from "../../utils/downloadFile";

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
    area: null,
    emails: [""],
    phones: [""],
    enquiry_details: "",
    files: [],
};

const MAX_FILES = 10;
const MAX_FILE_MB = 15;
const isAllowedFile = (f) =>
    f.type === "application/pdf" ||
    f.type.startsWith("image/") ||
    /\.(pdf|jpe?g|png|webp|gif)$/i.test(f.name);

// Name the quotation was uploaded with (older rows fall back to the stored file name)
const quotationFileName = (r) => r.quotation_name || String(r.quotation_pdf || "").split("/").pop();

/* Links for an enquiry's attached PDFs / images */
function Attachments({ files }) {
    if (!files || files.length === 0) return null;
    return (
        <div className="kenq-attachments">
            {files.map((f) => {
                const isImage = (f.type || "").startsWith("image/");
                return (
                    <a
                        key={f.path}
                        href={namedFileUrl(f.path, f.name)}
                        target="_blank"
                        rel="noreferrer"
                        title={f.name}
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
   PAGE
===================================================== */

export default function KsebEnquiry() {
    const [areas, setAreas] = useState([]);
    const [enquiries, setEnquiries] = useState([]);
    const [loading, setLoading] = useState(true);

    const [form, setForm] = useState(emptyForm);
    const [showForm, setShowForm] = useState(false);
    const [saving, setSaving] = useState(false);

    const [currentUser, setCurrentUser] = useState({ name: "", uid: "", role: "" });

    const [search, setSearch] = useState("");
    const [statusFilter, setStatusFilter] = useState("All");

    const [uploadingId, setUploadingId] = useState(null);
    const fileInputRef = useRef(null);
    const uploadTargetRef = useRef(null);

    const isSpecial = currentUser.uid === SPECIAL_UID;
    const canDelete = currentUser.role === "admin" || isSpecial;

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

    const loadEnquiries = async () => {
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php?action=list`);
            const json = await res.json();
            setEnquiries(json.data || []);
        } catch (err) {
            console.error(err);
            alert("Could not load enquiries: " + err.message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadAreas();
        loadEnquiries();
    }, []);

    /* ---------- form ---------- */
    const pickArea = (area) => {
        setForm((f) => ({
            ...f,
            area,
            emails: area.emails.length ? [...area.emails] : [""],
            phones: area.phones.length ? [...area.phones] : [""],
        }));
    };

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
            if (files.length > MAX_FILES) {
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
        if (!form.enquiry_details.trim() && form.files.length === 0) {
            return alert("Type the enquiry details or attach the enquiry PDF / image");
        }

        const emails = form.emails.map((x) => x.trim()).filter(Boolean);
        const bad = emails.find((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
        if (bad) return alert(`"${bad}" is not a valid email`);

        const fd = new FormData();
        fd.append("action", "add");
        fd.append("area_id", form.area.id);
        fd.append("area_name", form.area.place);
        fd.append("area_type", form.area.type);
        fd.append("emails", JSON.stringify(emails));
        fd.append("phones", JSON.stringify(form.phones.map((x) => x.trim()).filter(Boolean)));
        fd.append("enquiry_details", form.enquiry_details);
        fd.append("added_by", currentUser.name);
        fd.append("added_by_uid", currentUser.uid);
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
    const chooseQuotation = (id) => {
        uploadTargetRef.current = id;
        fileInputRef.current.value = "";
        fileInputRef.current.click();
    };

    const uploadQuotation = async (e) => {
        const file = e.target.files?.[0];
        const id = uploadTargetRef.current;
        if (!file || !id) return;

        if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
            return alert("Please choose a PDF file");
        }

        const fd = new FormData();
        fd.append("action", "upload_quotation");
        fd.append("id", id);
        fd.append("uploaded_by", currentUser.name);
        fd.append("quotation_pdf", file);

        setUploadingId(id);
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php`, { method: "POST", body: fd });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            loadEnquiries();
        } catch (err) {
            alert("Upload failed: " + err.message);
        } finally {
            setUploadingId(null);
        }
    };

    // Saves the quotation with the same file name it was uploaded with
    const downloadQuotation = (r) => downloadFile(r.quotation_pdf, quotationFileName(r));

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
        return enquiries.filter((r) => {
            const quoted = !!r.quotation_pdf;
            if (statusFilter === "Pending" && quoted) return false;
            if (statusFilter === "Quoted" && !quoted) return false;
            if (!q) return true;
            return [
                r.area_name,
                r.enquiry_details,
                r.added_by,
                r.quotation_name,
                ...(r.emails || []),
                ...(r.phones || []),
                ...(r.enquiry_files || []).map((f) => f.name),
            ]
                .join(" ")
                .toLowerCase()
                .includes(q);
        });
    }, [enquiries, search, statusFilter]);

    const pendingCount = enquiries.filter((r) => !r.quotation_pdf).length;

    return (
        <>
            <Banner />
            <div className="kenq-container">
                <div className="kenq-header">
                    <div>
                        <h2>KSEB Enquiry</h2>
                        <p className="kenq-sub">
                            {enquiries.length} enquiries · {pendingCount} waiting for quotation
                        </p>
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
                                {canDelete && <th></th>}
                            </tr>
                        </thead>
                        <tbody>
                            {loading && (
                                <tr>
                                    <td colSpan={8} className="kenq-empty">Loading…</td>
                                </tr>
                            )}
                            {!loading && visible.length === 0 && (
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
                                        <Attachments files={r.enquiry_files} />
                                    </td>
                                    <td data-label="Added By">
                                        {r.added_by || "—"}
                                        <div className="kenq-muted">{formatDateTime(r.created_at)}</div>
                                    </td>
                                    <td data-label="Quotation">
                                        {r.quotation_pdf ? (
                                            <div className="kenq-quoted">
                                                <a
                                                    href={namedFileUrl(r.quotation_pdf, quotationFileName(r))}
                                                    target="_blank"
                                                    rel="noreferrer"
                                                    className="kenq-pdf"
                                                    title={quotationFileName(r)}
                                                >
                                                    View PDF
                                                </a>
                                                <button
                                                    className="kenq-link-btn"
                                                    style={{ display: "block", wordBreak: "break-all", textAlign: "left" }}
                                                    onClick={() => downloadQuotation(r)}
                                                    title="Download"
                                                >
                                                    ⬇ {quotationFileName(r)}
                                                </button>
                                                <div className="kenq-muted">
                                                    {r.quotation_uploaded_by}
                                                    {r.quotation_uploaded_by && " · "}
                                                    {formatDateTime(r.quotation_uploaded_at)}
                                                </div>
                                                <button
                                                    className="kenq-link-btn"
                                                    disabled={uploadingId === r.id}
                                                    onClick={() => chooseQuotation(r.id)}
                                                >
                                                    {uploadingId === r.id ? "Uploading…" : "Replace"}
                                                </button>
                                            </div>
                                        ) : (
                                            <>
                                                <span className="kenq-badge">Pending</span>
                                                <button
                                                    className="kenq-attach"
                                                    disabled={uploadingId === r.id}
                                                    onClick={() => chooseQuotation(r.id)}
                                                >
                                                    {uploadingId === r.id ? "Uploading…" : "Attach PDF"}
                                                </button>
                                            </>
                                        )}
                                    </td>
                                    {canDelete && (
                                        <td data-label="">
                                            <button
                                                className="kenq-delete"
                                                onClick={() => deleteEnquiry(r.id)}
                                            >
                                                Delete
                                            </button>
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {showForm && (
                <div className="kenq-overlay" onMouseDown={(e) => e.target === e.currentTarget && closeForm()}>
                    <form className="kenq-modal" onSubmit={submit}>
                        <div className="kenq-modal-head">
                            <h3>New KSEB Enquiry</h3>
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

                            {/* BOX 3: ADDED BY (automatic) */}
                            <div className="kenq-box">
                                <h4>Added By</h4>
                                <input
                                    className="kenq-input"
                                    value={currentUser.name || "Loading…"}
                                    readOnly
                                />
                            </div>
                        </div>

                        <div className="kenq-modal-foot">
                            <button type="button" className="kenq-secondary" onClick={closeForm}>
                                Cancel
                            </button>
                            <button type="submit" className="kenq-primary" disabled={saving}>
                                {saving ? "Saving…" : "Save Enquiry"}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </>
    );
}

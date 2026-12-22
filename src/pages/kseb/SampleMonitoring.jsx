import Banner from "../../components/Banner/Banner.jsx";
import ImageZoomViewer from "../../components/ImageZoomViewer/ImageZoomViewer.jsx";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Plus, X, Trash2, Paperclip, Phone, FileText, Search, ChevronDown, Link2, Truck, Mail, Package } from "lucide-react";
import { auth, db } from "../../components/firebase";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { apiFetch } from "../../api/apiClient";
import SampleLetterModal from "./SampleLetterModal";
import { joinItems, splitItems } from "./sampleItems";
import { findTrackingLink, openTracking } from "../Sales/trackingLinks";
import "./SampleMonitoring.css";
import "./SampleMonitoringTally.css";
import "./SampleMonitoringDispatch.css";

const API = "/serverphp";

const API_ENDPOINTS = {
    GET: `${API}/get_sample_monitoring.php`,
    ADD: `${API}/add_sample_monitoring.php`,
    DELETE: `${API}/delete_sample_monitoring.php`,
    AREAS: `${API}/ksebdirectory.php`,
    ITEMS: `${API}/get_sample_items.php`,
    TALLY: `${API}/sample_tally_vouchers.php`,
    DISPATCH: `${API}/sample_dispatch.php`,
};

// Always offered in the sales executive list, plus every name found in the KSEB directory
const DEFAULT_EXECUTIVES = ["LIBIN", "THOMSON", "SREELAL"];

// Suggested courier names; any other name can be typed
const COURIER_OPTIONS = ["Professional Courier", "DTDC", "ST Courier", "Shree Maruti Courier", "India Post (Speed Post)", "Trackon", "Blue Dart"];

const SOURCE_CALL = "Call";
const SOURCE_QUOTATION = "Quotation Notice";

const todayISO = () => {
    const d = new Date();
    const off = d.getTimezoneOffset();
    return new Date(d.getTime() - off * 60000).toISOString().split("T")[0];
};

// Most rows the dropdown draws at once; typing narrows the list
const MAX_ITEM_ROWS = 200;

const emptySample = () => ({
    area: null,
    items: [], // one or more products for this place
    typedItem: "",
    sample_date: todayISO(),
    request_source: "",
    caller_name: "",
    caller_designation: "",
    caller_office: "",
    caller_phone: "",
    sales_executive: "",
    quotation_notice_no: "",
    attachment: null,
    remarks: "",
});

const emptyDispatch = () => ({
    has_letter: true,
    letter_no: "",
    letter_date: todayISO(),
    letter_file: null,
    has_courier: false,
    courier_name: "",
    docket_no: "",
    courier_date: todayISO(),
    courier_to: "",
    remarks: "",
});

const formatDate = (value) => {
    if (!value) return "";
    const [y, m, d] = String(value).split("T")[0].split("-");
    return y && m && d ? `${d}-${m}-${y}` : value;
};

const isImagePath = (path) => /\.(jpe?g|png|webp|gif)(?:[?#]|$)/i.test(String(path || ""));

const fileUrl = (path) => {
    if (!path) return "";
    if (/^https?:\/\//i.test(path)) return path;
    return `${API}/${path.replace(/^\/+/, "")}`;
};

/* =====================================================
   TALLY VOUCHER MATCHING
   A voucher is suggested for a sample when its date is close to the
   sample date and/or its items share words with the sample item
   ("Electrical Safety Shoe (Pair)" ~ "KARAM FS 05 SAFETY SHOES").
===================================================== */

const STOP_WORDS = new Set(["the", "and", "for", "with", "pair", "nos", "set", "pcs"]);

const itemWords = (text) =>
    String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .split(" ")
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
        .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));

const daysBetween = (a, b) => {
    if (!a || !b) return Infinity;
    const da = new Date(String(a).split("T")[0]);
    const dbt = new Date(String(b).split("T")[0]);
    return Math.round(Math.abs(da - dbt) / 86400000);
};

const scoreVoucher = (voucher, sample) => {
    const wanted = new Set(itemWords(sample.item_name));
    const matchedItems = voucher.items.filter((it) => itemWords(it.name).some((w) => wanted.has(w)));
    const days = daysBetween(voucher.voucher_date, sample.sample_date);
    // Godown vouchers carry every party's goods, so they need the item to match
    // and a close date; the KSEB party's own vouchers are matched more loosely
    const suggested = voucher.is_godown
        ? matchedItems.length > 0 && days <= 7
        : (matchedItems.length > 0 && days <= 30) || days <= 3;
    return { ...voucher, days, matchedItems: matchedItems.map((it) => it.name), suggested };
};

const voucherKey = (v) => `${v.voucher_type}|${v.voucher_no}`;

const formatQty = (qty) => (qty == null ? "" : Number.isInteger(qty) ? qty : qty.toFixed(2));

// The products of one sample entry, one per line when there are several.
function ItemNames({ value }) {
    const list = splitItems(value);
    if (list.length <= 1) return <>{list[0] || value || ""}</>;
    return (
        <ul className="sm-item-list">
            {list.map((name, i) => (
                <li key={i}>{name}</li>
            ))}
        </ul>
    );
}

/* =====================================================
   SEARCHABLE DROPDOWN (areas and items)
   options: [{ key, label, sub }]
===================================================== */

function SearchPicker({ options, value, onChange, placeholder, noun, maxRows }) {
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
        const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
        if (!words.length) return options;
        return options.filter((o) => {
            const text = `${o.label} ${o.sub || ""} ${o.search || ""}`.toLowerCase();
            return words.every((w) => text.includes(w));
        });
    }, [options, query]);

    const shown = maxRows ? filtered.slice(0, maxRows) : filtered;

    return (
        <div className="sm-picker" ref={boxRef}>
            <button
                type="button"
                className={`sm-picker-btn ${value ? "" : "sm-placeholder"}`}
                onClick={() => setOpen((o) => !o)}
            >
                <span>
                    {value ? (
                        <>
                            {value.label}
                            {value.sub && <em> · {value.sub}</em>}
                        </>
                    ) : (
                        placeholder
                    )}
                </span>
                <ChevronDown size={16} />
            </button>

            {open && (
                <div className="sm-picker-menu">
                    <input
                        autoFocus
                        placeholder={`Search ${options.length} ${noun}…`}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                    />
                    <ul>
                        {shown.length === 0 && <li className="sm-picker-empty">No {noun} found</li>}
                        {shown.map((o) => (
                            <li
                                key={o.key}
                                className={value?.key === o.key ? "active" : ""}
                                onClick={() => {
                                    onChange(o);
                                    setOpen(false);
                                    setQuery("");
                                }}
                            >
                                <span>{o.label}</span>
                                {o.sub && <small>{o.sub}</small>}
                            </li>
                        ))}
                        {filtered.length > shown.length && (
                            <li className="sm-picker-empty">
                                Showing {shown.length} of {filtered.length}. Type to narrow down.
                            </li>
                        )}
                    </ul>
                </div>
            )}
        </div>
    );
}

export default function SampleMonitoring() {

    // Photo attachments open full screen in the app (with a close button)
    const [previewImage, setPreviewImage] = useState(null);

    const openAttachment = (e, path) => {
        if (!isImagePath(path)) return; // PDFs / documents open as before
        e.preventDefault();
        setPreviewImage(fileUrl(path));
    };

    const [samples, setSamples] = useState([]);
    const [areas, setAreas] = useState([]);
    const [items, setItems] = useState([]);
    const [itemsError, setItemsError] = useState("");
    const [currentUser, setCurrentUser] = useState({ name: "", uid: "" });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const [showModal, setShowModal] = useState(false);
    const [form, setForm] = useState(emptySample);
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState("");

    const [search, setSearch] = useState("");
    const [sourceFilter, setSourceFilter] = useState("All");
    const [fromDate, setFromDate] = useState("");
    const [toDate, setToDate] = useState("");

    // Tally voucher links: { [sample_id]: [voucher, ...] }
    const [tallyLinks, setTallyLinks] = useState({});
    const [linkSample, setLinkSample] = useState(null);
    const [vouchers, setVouchers] = useState([]);
    const [vouchersLoading, setVouchersLoading] = useState(false);
    const [vouchersError, setVouchersError] = useState("");
    const [linkBusy, setLinkBusy] = useState("");

    // Sample letter / courier details: { [sample_id]: [dispatch, ...] }
    const [dispatches, setDispatches] = useState({});
    const [dispatchSample, setDispatchSample] = useState(null);
    const [dispatchForm, setDispatchForm] = useState(emptyDispatch);
    const [dispatchSaving, setDispatchSaving] = useState(false);
    const [dispatchError, setDispatchError] = useState("");
    const [letterSample, setLetterSample] = useState(null);

    // =========================================================
    // FETCH
    // =========================================================

    const fetchSamples = async () => {
        setLoading(true);
        setError("");
        try {
            const res = await apiFetch(API_ENDPOINTS.GET);
            const result = await res.json();
            if (result.success) {
                setSamples(result.data || []);
            } else {
                setError(result.message || "Failed to load samples.");
            }
        } catch (err) {
            console.error(err);
            setError(err.message || "Failed to load samples.");
        }
        setLoading(false);
    };

    // Areas from the KSEB directory (same source as the KSEB Enquiry page)
    const loadAreas = async () => {
        try {
            const res = await apiFetch(API_ENDPOINTS.AREAS);
            const json = await res.json();
            const rows = Array.isArray(json) ? json : json.data || [];
            const list = rows
                .filter((r) => (r.PLACE || "").trim())
                .map((r) => {
                    const place = r.PLACE.trim();
                    const type = (r.AREA || "").trim();
                    const tallyName = (r.tally_name || "").trim();
                    return {
                        key: `area-${r.id}`,
                        id: r.id,
                        place,
                        type,
                        tallyName,
                        label: place,
                        sub: type,
                        search: tallyName,
                        salesExecutive: (r.SALES_EXECUTIVE || "").trim(),
                    };
                })
                .sort((a, b) => a.place.localeCompare(b.place));
            setAreas(list);
        } catch (err) {
            console.error(err);
        }
    };

    // Items from crm_stock_item
    const loadItems = async () => {
        try {
            const res = await apiFetch(API_ENDPOINTS.ITEMS);
            const result = await res.json();
            if (!result.success) throw new Error(result.message || "Could not load items");
            setItems(
                (result.data || []).map((r, i) => ({
                    key: `item-${i}`,
                    name: r.name,
                    label: r.name,
                    sub: r.parent || r.category || r.brand || "",
                }))
            );
            setItemsError("");
        } catch (err) {
            console.error(err);
            setItemsError(err.message || "Could not load items");
        }
    };

    // Saved sample <-> Tally voucher links
    const loadTallyLinks = async () => {
        try {
            const res = await apiFetch(API_ENDPOINTS.TALLY);
            const result = await res.json();
            if (!result.success) throw new Error(result.message || "Could not load Tally links");
            const map = {};
            (result.data || []).forEach((l) => {
                (map[l.sample_id] = map[l.sample_id] || []).push(l);
            });
            setTallyLinks(map);
        } catch (err) {
            console.error(err);
        }
    };

    // Saved sample letter / courier details
    const loadDispatches = async () => {
        try {
            const res = await apiFetch(API_ENDPOINTS.DISPATCH);
            const result = await res.json();
            if (!result.success) throw new Error(result.message || "Could not load letter / courier details");
            const map = {};
            (result.data || []).forEach((d) => {
                (map[d.sample_id] = map[d.sample_id] || []).push(d);
            });
            setDispatches(map);
        } catch (err) {
            console.error(err);
        }
    };

    useEffect(() => {
        fetchSamples();
        loadAreas();
        loadItems();
        loadTallyLinks();
        loadDispatches();
    }, []);

    // Logged-in user's name for "Added By" (first + last name from Users, like KSEB Enquiry)
    useEffect(() => {
        const unsub = onAuthStateChanged(auth, async (user) => {
            if (!user) return;
            let name = user.displayName || user.email || "";
            try {
                const snap = await getDoc(doc(db, "Users", user.uid));
                if (snap.exists()) {
                    const d = snap.data();
                    const full = `${d.firstName || ""} ${d.lastName || ""}`.trim();
                    if (full) name = full;
                }
            } catch (err) {
                console.error("User lookup failed:", err);
            }
            setCurrentUser({ name, uid: user.uid });
        });
        return () => unsub();
    }, []);

    const executiveOptions = useMemo(() => {
        const seen = new Map();
        [...DEFAULT_EXECUTIVES, ...areas.map((a) => a.salesExecutive)].forEach((n) => {
            const name = (n || "").trim();
            if (name && !seen.has(name.toUpperCase())) seen.set(name.toUpperCase(), name);
        });
        return [...seen.values()].sort((a, b) => a.localeCompare(b));
    }, [areas]);

    // Couriers used before come first in the suggestions, then the defaults
    const courierOptions = useMemo(() => {
        const seen = new Map();
        [...Object.values(dispatches).flat().map((d) => d.courier_name), ...COURIER_OPTIONS].forEach((n) => {
            const name = (n || "").trim();
            if (name && !seen.has(name.toUpperCase())) seen.set(name.toUpperCase(), name);
        });
        return [...seen.values()];
    }, [dispatches]);

    // Tally name of each area, by directory id (and by place name as a fallback),
    // so entries saved before this column existed still show it
    const tallyLookup = useMemo(() => {
        const byId = new Map();
        const byPlace = new Map();
        areas.forEach((a) => {
            if (!a.tallyName) return;
            if (a.id != null) byId.set(String(a.id), a.tallyName);
            const placeKey = `${a.place}|${a.type}`.toUpperCase();
            if (!byPlace.has(placeKey)) byPlace.set(placeKey, a.tallyName);
        });
        return { byId, byPlace };
    }, [areas]);

    const tallyNameOf = (s) =>
        (s.tally_name || "").trim() ||
        tallyLookup.byId.get(String(s.area_id ?? "")) ||
        tallyLookup.byPlace.get(`${s.area_name || ""}|${s.area_type || ""}`.toUpperCase()) ||
        "";

    // =========================================================
    // FORM
    // =========================================================

    const openModal = () => {
        setForm(emptySample());
        setFormError("");
        setShowModal(true);
    };

    const closeModal = () => {
        if (saving) return;
        setShowModal(false);
    };

    const handleChange = (e) => {
        const { name, value, files } = e.target;
        setForm((prev) => ({
            ...prev,
            [name]: files ? files[0] || null : value,
        }));
    };

    const pickArea = (area) => {
        setForm((prev) => ({
            ...prev,
            area,
            // Fill the area's sales executive; keep anything already typed
            sales_executive: prev.sales_executive || area.salesExecutive || "",
        }));
    };

    // Items: one place can ask for more than one product.
    const addItem = (item) =>
        setForm((prev) =>
            prev.items.some((it) => it.key === item.key) ? prev : { ...prev, items: [...prev.items, item] }
        );

    const addTypedItem = () =>
        setForm((prev) => {
            const name = prev.typedItem.replace(/\|/g, " ").trim();
            if (!name || prev.items.some((it) => it.name.toLowerCase() === name.toLowerCase())) {
                return { ...prev, typedItem: "" };
            }
            return { ...prev, typedItem: "", items: [...prev.items, { key: `typed:${name}`, name, label: name }] };
        });

    const removeItem = (idx) =>
        setForm((prev) => ({ ...prev, items: prev.items.filter((_, i) => i !== idx) }));

    const validate = () => {
        if (!form.area) return "Select the area.";
        if (!form.items.length) return "Select at least one item.";
        if (!form.sample_date) return "Select the date.";
        if (!form.request_source) return "Choose how the sample request came.";

        if (form.request_source === SOURCE_CALL) {
            if (!form.caller_name.trim()) return "Enter the KSEB officer who called.";
            if (!form.sales_executive.trim()) return "Enter the sales executive who received the call.";
            if (form.caller_phone && !/^[0-9+\-\s]{6,15}$/.test(form.caller_phone.trim())) {
                return "Enter a valid phone number.";
            }
        }

        if (form.request_source === SOURCE_QUOTATION) {
            if (!form.quotation_notice_no.trim()) return "Enter the quotation notice number.";
            if (!form.attachment) return "Attach the quotation notice.";
            if (form.attachment.size > 10 * 1024 * 1024) return "Attachment must be 10 MB or smaller.";
        }

        return "";
    };

    const handleSubmit = async (e) => {
        e.preventDefault();

        const message = validate();
        if (message) {
            setFormError(message);
            return;
        }

        const formData = new FormData();
        formData.append("area_id", form.area.id ?? "");
        formData.append("area_name", form.area.place);
        formData.append("area_type", form.area.type || "");
        formData.append("tally_name", form.area.tallyName || "");
        formData.append("item_name", joinItems(form.items.map((i) => i.name)));
        formData.append("sample_date", form.sample_date);
        formData.append("request_source", form.request_source);
        formData.append("remarks", form.remarks.trim());

        if (form.request_source === SOURCE_CALL) {
            formData.append("caller_name", form.caller_name.trim());
            formData.append("caller_designation", form.caller_designation.trim());
            formData.append("caller_office", form.caller_office.trim());
            formData.append("caller_phone", form.caller_phone.trim());
            formData.append("sales_executive", form.sales_executive.trim());
        } else {
            formData.append("quotation_notice_no", form.quotation_notice_no.trim());
            formData.append("attachment", form.attachment);
        }

        formData.append("created_by", currentUser.name);
        formData.append("created_by_uid", currentUser.uid);

        setSaving(true);
        setFormError("");

        try {
            const res = await apiFetch(API_ENDPOINTS.ADD, {
                method: "POST",
                body: formData,
            });
            const result = await res.json();

            if (result.success) {
                setShowModal(false);
                setForm(emptySample());
                fetchSamples();
            } else {
                setFormError(result.message || "Failed to add sample.");
            }
        } catch (err) {
            console.error(err);
            setFormError(err.message || "Failed to add sample.");
        }

        setSaving(false);
    };

    // =========================================================
    // SAMPLE LETTER / COURIER
    // =========================================================

    const openDispatchModal = (sample) => {
        const hasDC = (tallyLinks[sample.id] || []).some((l) => l.voucher_type === "Delivery Note");
        setDispatchSample(sample);
        // If the sample already went on a DC, the usual thing to add is just the courier
        setDispatchForm({ ...emptyDispatch(), has_letter: !hasDC, has_courier: hasDC });
        setDispatchError("");
    };

    const closeDispatchModal = () => {
        if (dispatchSaving) return;
        setDispatchSample(null);
    };

    const handleDispatchChange = (e) => {
        const { name, value, files, type, checked } = e.target;
        setDispatchForm((prev) => ({
            ...prev,
            [name]: type === "checkbox" ? checked : files ? files[0] || null : value,
        }));
    };

    const validateDispatch = () => {
        const f = dispatchForm;
        if (!f.has_letter && !f.has_courier) return "Choose sample letter, courier, or both.";
        if (f.has_letter) {
            if (!f.letter_no.trim() && !f.letter_file) return "Enter the letter number or attach the letter.";
            if (f.letter_file && f.letter_file.size > 10 * 1024 * 1024) return "Letter must be 10 MB or smaller.";
        }
        if (f.has_courier) {
            if (!f.courier_name.trim()) return "Enter the courier name.";
        }
        return "";
    };

    const handleDispatchSubmit = async (e) => {
        e.preventDefault();
        const message = validateDispatch();
        if (message) {
            setDispatchError(message);
            return;
        }

        const f = dispatchForm;
        const formData = new FormData();
        formData.append("sample_id", dispatchSample.id);
        if (f.has_letter) {
            formData.append("letter_no", f.letter_no.trim());
            formData.append("letter_date", f.letter_date || "");
            if (f.letter_file) formData.append("letter_file", f.letter_file);
        }
        if (f.has_courier) {
            formData.append("courier_name", f.courier_name.trim());
            formData.append("docket_no", f.docket_no.trim());
            formData.append("courier_date", f.courier_date || "");
            formData.append("courier_to", f.courier_to.trim());
        }
        formData.append("remarks", f.remarks.trim());
        formData.append("created_by", currentUser.name);
        formData.append("created_by_uid", currentUser.uid);

        setDispatchSaving(true);
        setDispatchError("");
        try {
            const res = await apiFetch(API_ENDPOINTS.DISPATCH, { method: "POST", body: formData });
            const result = await res.json();
            if (!result.success) throw new Error(result.message || "Failed to save.");
            await loadDispatches();
            setDispatchSample(null);
        } catch (err) {
            console.error(err);
            setDispatchError(err.message || "Failed to save.");
        }
        setDispatchSaving(false);
    };

    const deleteDispatch = async (d) => {
        if (!window.confirm("Remove this letter / courier entry?")) return;
        try {
            const res = await apiFetch(API_ENDPOINTS.DISPATCH, {
                method: "POST",
                body: JSON.stringify({ action: "delete", id: d.id }),
            });
            const result = await res.json();
            if (!result.success) throw new Error(result.message || "Failed to delete.");
            await loadDispatches();
        } catch (err) {
            console.error(err);
            alert(err.message || "Failed to delete.");
        }
    };

    // Opens the courier's tracking site for this docket number
    const trackCourier = async (d) => {
        const message = await openTracking(d.courier_name, d.docket_no, "docket number");
        if (message) alert(message);
    };

    const dispatchCard = (d) => {
        const hasLetter = d.letter_no || d.letter_file;
        const hasCourier = d.courier_name || d.docket_no;
        return (
            <div className="sm-tally-voucher sm-dispatch" key={`dispatch-${d.id}`}>
                <div className="sm-tally-head">
                    <span className={`sm-badge ${hasLetter ? "sm-badge-letter" : "sm-badge-courier"}`}>
                        {hasLetter ? "Sample Letter" : "Courier"}
                    </span>
                    <button
                        type="button"
                        className="sm-tally-unlink"
                        title="Remove"
                        onClick={() => deleteDispatch(d)}
                    >
                        <X size={12} />
                    </button>
                </div>

                {hasLetter && (
                    <>
                        {d.letter_no && <strong>{d.letter_no}</strong>}
                        {d.letter_date && <span>{formatDate(d.letter_date)}</span>}
                        {d.letter_file && (
                            <a
                                href={fileUrl(d.letter_file)}
                                onClick={(e) => openAttachment(e, d.letter_file)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="sm-attachment-link"
                            >
                                <Paperclip size={12} />
                                {d.letter_file_name || "View letter"}
                            </a>
                        )}
                    </>
                )}

                {hasCourier && (
                    <div className={hasLetter ? "sm-courier-block" : ""}>
                        {hasLetter && (
                            <span className="sm-courier-label">
                                <Package size={11} /> Courier
                            </span>
                        )}
                        <strong>{d.courier_name}</strong>
                        {d.docket_no && <span>Docket: {d.docket_no}</span>}
                        {d.docket_no && (
                            <button
                                type="button"
                                className="sm-tally-link-btn"
                                style={{ marginTop: 4, alignSelf: "flex-start" }}
                                onClick={() => trackCourier(d)}
                                title={
                                    findTrackingLink(d.courier_name)
                                        ? `Track on ${findTrackingLink(d.courier_name).name} site`
                                        : "No tracking site set up for this courier"
                                }
                            >
                                <Truck size={14} /> Track
                            </button>
                        )}
                        {d.courier_date && <span>{formatDate(d.courier_date)}</span>}
                        {d.courier_to && <small>To: {d.courier_to}</small>}
                    </div>
                )}

                {d.remarks && <small className="sm-voucher-party">{d.remarks}</small>}
            </div>
        );
    };

    // =========================================================
    // TALLY VOUCHER LINKING
    // =========================================================

    const openLinkModal = async (sample) => {
        const party = tallyNameOf(sample);
        setLinkSample({ ...sample, party });
        setVouchers([]);
        setVouchersError("");
        if (!party) {
            setVouchersError("This area has no Tally name in the KSEB directory. Link it there first.");
            return;
        }
        setVouchersLoading(true);
        try {
            const res = await apiFetch(`${API_ENDPOINTS.TALLY}?party=${encodeURIComponent(party)}&around=${encodeURIComponent(
                    String(sample.sample_date || "").split("T")[0]
                )}`);
            const result = await res.json();
            if (!result.success) throw new Error(result.message || "Could not load Tally vouchers");
            setVouchers(result.data || []);
        } catch (err) {
            console.error(err);
            setVouchersError(err.message || "Could not load Tally vouchers");
        }
        setVouchersLoading(false);
    };

    const closeLinkModal = () => {
        if (linkBusy) return;
        setLinkSample(null);
    };

    const rankedVouchers = useMemo(() => {
        if (!linkSample) return [];
        return vouchers
            .map((v) => scoreVoucher(v, linkSample))
            .sort((a, b) => (b.suggested - a.suggested) || (a.days - b.days));
    }, [vouchers, linkSample]);

    const linkVoucher = async (sample, voucher, action) => {
        const key = `${action}:${voucherKey(voucher)}`;
        if (action === "unlink" && !window.confirm(`Unlink ${voucher.voucher_type} ${voucher.voucher_no}?`)) return;
        setLinkBusy(key);
        try {
            const res = await apiFetch(API_ENDPOINTS.TALLY, {
                method: "POST",
                body: JSON.stringify({
                    action,
                    sample_id: sample.id,
                    voucher_type: voucher.voucher_type,
                    voucher_no: voucher.voucher_no,
                    voucher_date: voucher.voucher_date,
                    party: voucher.party || voucher.party_ledger || tallyNameOf(sample),
                    linked_by: currentUser.name,
                }),
            });
            const result = await res.json();
            if (!result.success) throw new Error(result.message || "Failed");
            await loadTallyLinks();
        } catch (err) {
            console.error(err);
            alert(err.message || "Failed to update Tally link.");
        }
        setLinkBusy("");
    };

    const tallyVoucherCell = (s) => {
        const links = tallyLinks[s.id] || [];
        const sent = dispatches[s.id] || [];
        return (
            <div className="sm-tally">
                {links.map((l) => (
                    <div className="sm-tally-voucher" key={voucherKey(l)}>
                        <div className="sm-tally-head">
                            <span className={`sm-badge ${l.voucher_type === "Delivery Note" ? "call" : "quotation"}`}>
                                {l.voucher_type}
                            </span>
                            <button
                                type="button"
                                className="sm-tally-unlink"
                                title="Unlink"
                                onClick={() => linkVoucher(s, l, "unlink")}
                                disabled={!!linkBusy}
                            >
                                <X size={12} />
                            </button>
                        </div>
                        <strong>{l.voucher_no}</strong>
                        <span>{formatDate(l.voucher_date)}</span>
                        {l.party_ledger && l.party_ledger !== tallyNameOf(s) && (
                            <small className="sm-voucher-party">{l.party_ledger}</small>
                        )}
                        {l.items?.map((it, i) => (
                            <small key={i}>
                                {it.name}
                                {it.qty != null && ` × ${formatQty(it.qty)}`}
                            </small>
                        ))}
                    </div>
                ))}
                {sent.map(dispatchCard)}
                <div className="sm-tally-actions">
                    <button type="button" className="sm-tally-link-btn" onClick={() => openLinkModal(s)}>
                        <Link2 size={14} /> {links.length ? "Add DC" : "Link DC"}
                    </button>
                    <button type="button" className="sm-tally-link-btn sm-letter-btn" onClick={() => openDispatchModal(s)}>
                        <Mail size={14} /> Letter / Courier
                    </button>
                    <button type="button" className="sm-tally-link-btn sm-letter-btn" onClick={() => setLetterSample(s)}>
                        <FileText size={14} /> Make Letter
                    </button>
                </div>
            </div>
        );
    };

    // =========================================================
    // DELETE
    // =========================================================

    const deleteSample = async (id) => {
        if (!window.confirm("Delete this sample entry?")) return;
        try {
            const res = await apiFetch(API_ENDPOINTS.DELETE, {
                method: "POST",
                body: JSON.stringify({ id }),
            });
            const result = await res.json();
            if (result.success) {
                setSamples((prev) => prev.filter((s) => s.id !== id));
            } else {
                alert(result.message || "Failed to delete.");
            }
        } catch (err) {
            console.error(err);
            alert(err.message || "Failed to delete.");
        }
    };

    // =========================================================
    // FILTER
    // =========================================================

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return samples.filter((s) => {
            if (sourceFilter !== "All" && s.request_source !== sourceFilter) return false;
            if (fromDate && s.sample_date < fromDate) return false;
            if (toDate && s.sample_date > toDate) return false;
            if (!q) return true;
            return [
                s.area_name,
                tallyNameOf(s),
                s.item_name,
                s.caller_name,
                s.caller_designation,
                s.caller_office,
                s.caller_phone,
                s.sales_executive,
                s.quotation_notice_no,
                s.created_by,
                s.remarks,
                ...(dispatches[s.id] || []).flatMap((d) => [d.letter_no, d.courier_name, d.docket_no]),
            ].some((v) => String(v || "").toLowerCase().includes(q));
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [samples, search, sourceFilter, fromDate, toDate, tallyLookup, dispatches]);

    const requestDetails = (s) => {
        if (s.request_source === SOURCE_CALL) {
            return (
                <div className="sm-details">
                    <span className="sm-detail-label">KSEB officer</span>
                    <strong>{s.caller_name}</strong>
                    {s.caller_designation && <span>{s.caller_designation}</span>}
                    {s.caller_office && <span>{s.caller_office}</span>}
                    {s.caller_phone && (
                        <a href={`tel:${s.caller_phone}`}>{s.caller_phone}</a>
                    )}
                    {s.sales_executive && (
                        <>
                            <span className="sm-detail-label">Informed by sales executive</span>
                            <strong>{s.sales_executive}</strong>
                        </>
                    )}
                </div>
            );
        }
        return (
            <div className="sm-details">
                <strong>QN: {s.quotation_notice_no}</strong>
                {s.attachment_url && (
                    <a
                        href={fileUrl(s.attachment_url)}
                        onClick={(e) => openAttachment(e, s.attachment_url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="sm-attachment-link"
                    >
                        <Paperclip size={14} />
                        {s.attachment_name || "View attachment"}
                    </a>
                )}
            </div>
        );
    };

    // =========================================================
    // RENDER
    // =========================================================

    return (
        <div className="sm-container">
            <Banner />

            <div className="sm-header">
                <h2>Sample Monitoring</h2>
                <button
                    type="button"
                    className="sm-add-btn"
                    onClick={openModal}
                    title="Add sample"
                    aria-label="Add sample"
                >
                    <Plus size={22} />
                </button>
            </div>

            <div className="sm-filters">
                <div className="sm-search">
                    <Search size={16} />
                    <input
                        type="text"
                        placeholder="Search area, tally name, item, caller, quotation no, letter no, docket no..."
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                </div>
                <select value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
                    <option value="All">All sources</option>
                    <option value={SOURCE_CALL}>Call</option>
                    <option value={SOURCE_QUOTATION}>Quotation Notice</option>
                </select>
                <label>
                    From
                    <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
                </label>
                <label>
                    To
                    <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
                </label>
            </div>

            {loading ? (
                <p className="sm-status">Loading...</p>
            ) : error ? (
                <p className="sm-status sm-error">{error}</p>
            ) : filtered.length === 0 ? (
                <p className="sm-status">
                    {samples.length === 0
                        ? "No samples yet. Tap + to add one."
                        : "No samples match the filters."}
                </p>
            ) : (
                <>
                    {/* DESKTOP TABLE */}
                    <div className="sm-table-wrap">
                        <table className="sm-table">
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>Date</th>
                                    <th>Area Name</th>
                                    <th>Tally Name</th>
                                    <th>Item Name</th>
                                    <th>Details</th>
                                    <th>Remarks</th>
                                    <th>Request Via</th>
                                    <th>Tally Voucher / Letter</th>
                                    <th>Added By</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {filtered.map((s, i) => (
                                    <tr key={s.id}>
                                        <td>{i + 1}</td>
                                        <td>{formatDate(s.sample_date)}</td>
                                        <td>
                                            {s.area_name}
                                            {s.area_type && <div className="sm-area-type">{s.area_type}</div>}
                                        </td>
                                        <td>{tallyNameOf(s) || "-"}</td>
                                        <td><ItemNames value={s.item_name} /></td>
                                        <td>{requestDetails(s)}</td>
                                        <td>{s.remarks}</td>
                                        <td>
                                            <span className={`sm-badge ${s.request_source === SOURCE_CALL ? "call" : "quotation"}`}>
                                                {s.request_source}
                                            </span>
                                        </td>
                                        <td>{tallyVoucherCell(s)}</td>
                                        <td>{s.created_by}</td>
                                        <td>
                                            <button
                                                type="button"
                                                className="sm-delete-btn"
                                                onClick={() => deleteSample(s.id)}
                                                title="Delete"
                                            >
                                                <Trash2 size={16} />
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>

                    {/* MOBILE CARDS */}
                    <div className="sm-cards">
                        {filtered.map((s) => (
                            <div className="sm-card" key={s.id}>
                                <div className="sm-card-top">
                                    <span className="sm-card-date">{formatDate(s.sample_date)}</span>
                                    <span className={`sm-badge ${s.request_source === SOURCE_CALL ? "call" : "quotation"}`}>
                                        {s.request_source}
                                    </span>
                                </div>
                                <div className="sm-card-title"><ItemNames value={s.item_name} /></div>
                                <div className="sm-card-area">
                                    {s.area_name}
                                    {s.area_type && <span className="sm-area-type"> · {s.area_type}</span>}
                                </div>
                                {tallyNameOf(s) && (
                                    <div className="sm-card-area">
                                        <span className="sm-area-type">Tally: </span>
                                        {tallyNameOf(s)}
                                    </div>
                                )}
                                {requestDetails(s)}
                                {s.remarks && <p className="sm-card-remarks">{s.remarks}</p>}
                                <div className="sm-card-tally">
                                    <span className="sm-detail-label">Tally voucher / letter</span>
                                    {tallyVoucherCell(s)}
                                </div>
                                <div className="sm-card-bottom">
                                    <span>{s.created_by}</span>
                                    <button
                                        type="button"
                                        className="sm-delete-btn"
                                        onClick={() => deleteSample(s.id)}
                                        title="Delete"
                                    >
                                        <Trash2 size={16} />
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                </>
            )}

            {/* AUTOMATIC SAMPLE LETTER */}
            {letterSample && (
                <SampleLetterModal
                    sample={letterSample}
                    ledgerName={tallyNameOf(letterSample)}
                    onClose={() => setLetterSample(null)}
                />
            )}

            {/* SAMPLE LETTER / COURIER MODAL */}
            {dispatchSample && (
                <div className="sm-modal-overlay" onClick={closeDispatchModal}>
                    <form
                        className="sm-modal"
                        onClick={(e) => e.stopPropagation()}
                        onSubmit={handleDispatchSubmit}
                    >
                        <div className="sm-modal-header">
                            <h3>Sample Letter / Courier</h3>
                            <button type="button" className="sm-close-btn" onClick={closeDispatchModal} aria-label="Close">
                                <X size={20} />
                            </button>
                        </div>

                        <div className="sm-modal-body">
                            <div className="sm-link-sample">
                                <strong><ItemNames value={dispatchSample.item_name} /></strong>
                                <span>
                                    {formatDate(dispatchSample.sample_date)} · {dispatchSample.area_name}
                                    {tallyNameOf(dispatchSample) && <> · {tallyNameOf(dispatchSample)}</>}
                                </span>
                            </div>

                            <div className="sm-field">
                                <span>What are you adding? *</span>
                                <div className="sm-source-options">
                                    <label className={dispatchForm.has_letter ? "active" : ""}>
                                        <input
                                            type="checkbox"
                                            name="has_letter"
                                            checked={dispatchForm.has_letter}
                                            onChange={handleDispatchChange}
                                        />
                                        <Mail size={16} /> Sample Letter
                                    </label>
                                    <label className={dispatchForm.has_courier ? "active" : ""}>
                                        <input
                                            type="checkbox"
                                            name="has_courier"
                                            checked={dispatchForm.has_courier}
                                            onChange={handleDispatchChange}
                                        />
                                        <Package size={16} /> Courier
                                    </label>
                                </div>
                                <small>Sample sent on DC by courier? Link the DC, then add only the courier here.</small>
                            </div>

                            {dispatchForm.has_letter && (
                                <fieldset className="sm-subsection">
                                    <legend>Sample Letter</legend>
                                    <label className="sm-field">
                                        <span>Letter Number</span>
                                        <input name="letter_no" value={dispatchForm.letter_no} onChange={handleDispatchChange} />
                                    </label>
                                    <label className="sm-field">
                                        <span>Letter Date</span>
                                        <input
                                            type="date"
                                            name="letter_date"
                                            value={dispatchForm.letter_date}
                                            onChange={handleDispatchChange}
                                        />
                                    </label>
                                    <label className="sm-field">
                                        <span>Letter Copy</span>
                                        <input
                                            type="file"
                                            name="letter_file"
                                            accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx"
                                            onChange={handleDispatchChange}
                                        />
                                        <small>PDF, image or Word, up to 10 MB. Letter number or copy is required.</small>
                                    </label>
                                </fieldset>
                            )}

                            {dispatchForm.has_courier && (
                                <fieldset className="sm-subsection">
                                    <legend>Courier Details</legend>
                                    <label className="sm-field">
                                        <span>Courier Name *</span>
                                        <input
                                            list="sm-couriers"
                                            name="courier_name"
                                            value={dispatchForm.courier_name}
                                            onChange={handleDispatchChange}
                                            placeholder="Select or type courier"
                                        />
                                        <datalist id="sm-couriers">
                                            {courierOptions.map((n) => (
                                                <option key={n} value={n} />
                                            ))}
                                        </datalist>
                                    </label>
                                    <label className="sm-field">
                                        <span>Docket / Tracking Number</span>
                                        <input name="docket_no" value={dispatchForm.docket_no} onChange={handleDispatchChange} />
                                    </label>
                                    <label className="sm-field">
                                        <span>Sent Date</span>
                                        <input
                                            type="date"
                                            name="courier_date"
                                            value={dispatchForm.courier_date}
                                            onChange={handleDispatchChange}
                                        />
                                    </label>
                                    <label className="sm-field">
                                        <span>Sent To</span>
                                        <input
                                            name="courier_to"
                                            value={dispatchForm.courier_to}
                                            onChange={handleDispatchChange}
                                            placeholder="e.g. AE, Circle Store, Palakkad"
                                        />
                                    </label>
                                </fieldset>
                            )}

                            <label className="sm-field">
                                <span>Remarks</span>
                                <textarea name="remarks" rows={2} value={dispatchForm.remarks} onChange={handleDispatchChange} />
                            </label>

                            {dispatchError && <p className="sm-form-error">{dispatchError}</p>}
                        </div>

                        <div className="sm-modal-footer">
                            <button type="button" className="sm-cancel-btn" onClick={closeDispatchModal} disabled={dispatchSaving}>
                                Cancel
                            </button>
                            <button type="submit" className="sm-save-btn" disabled={dispatchSaving}>
                                {dispatchSaving ? "Saving..." : "Save"}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* LINK TALLY VOUCHER MODAL */}
            {linkSample && (
                <div className="sm-modal-overlay" onClick={closeLinkModal}>
                    <div className="sm-modal sm-link-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="sm-modal-header">
                            <h3>Link Tally Voucher</h3>
                            <button type="button" className="sm-close-btn" onClick={closeLinkModal} aria-label="Close">
                                <X size={20} />
                            </button>
                        </div>

                        <div className="sm-modal-body">
                            <div className="sm-link-sample">
                                <strong><ItemNames value={linkSample.item_name} /></strong>
                                <span>
                                    {formatDate(linkSample.sample_date)} · {linkSample.area_name}
                                    {linkSample.party && <> · {linkSample.party}</>}
                                </span>
                            </div>

                            {vouchersLoading && <p className="sm-status">Loading Tally vouchers...</p>}
                            {vouchersError && <p className="sm-form-error">{vouchersError}</p>}
                            {!vouchersLoading && !vouchersError && rankedVouchers.length === 0 && (
                                <p className="sm-status">
                                    No Delivery Note or Receipt Note found in Tally for this ledger.
                                    Import the latest Tally data and try again.
                                </p>
                            )}

                            <ul className="sm-voucher-list">
                                {rankedVouchers.map((v) => {
                                    const linked = (tallyLinks[linkSample.id] || []).some(
                                        (l) => voucherKey(l) === voucherKey(v)
                                    );
                                    const busy = linkBusy === `link:${voucherKey(v)}`;
                                    return (
                                        <li key={`${voucherKey(v)}|${v.voucher_date}`} className={v.suggested ? "suggested" : ""}>
                                            <div className="sm-voucher-info">
                                                <div className="sm-voucher-top">
                                                    <Truck size={14} />
                                                    <strong>{v.voucher_type} {v.voucher_no}</strong>
                                                    <span>{formatDate(v.voucher_date)}</span>
                                                    {v.suggested && <span className="sm-suggest-tag">Suggested</span>}
                                                </div>
                                                {v.is_godown && <small className="sm-voucher-party">{v.party}</small>}
                                                {v.items.map((it, i) => (
                                                    <small
                                                        key={i}
                                                        className={v.matchedItems.includes(it.name) ? "match" : ""}
                                                    >
                                                        {it.name}
                                                        {it.qty != null && ` × ${formatQty(it.qty)}`}
                                                    </small>
                                                ))}
                                            </div>
                                            <button
                                                type="button"
                                                className={linked ? "sm-cancel-btn" : "sm-save-btn"}
                                                disabled={linked || !!linkBusy}
                                                onClick={() => linkVoucher(linkSample, v, "link")}
                                            >
                                                {linked ? "Linked" : busy ? "Linking..." : "Link"}
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    </div>
                </div>
            )}

            {/* ADD MODAL */}
            {showModal && (
                <div className="sm-modal-overlay" onClick={closeModal}>
                    <form
                        className="sm-modal"
                        onClick={(e) => e.stopPropagation()}
                        onSubmit={handleSubmit}
                    >
                        <div className="sm-modal-header">
                            <h3>Add Sample</h3>
                            <button type="button" className="sm-close-btn" onClick={closeModal} aria-label="Close">
                                <X size={20} />
                            </button>
                        </div>

                        <div className="sm-modal-body">
                            <div className="sm-field">
                                <span>Area Name *</span>
                                <SearchPicker
                                    options={areas}
                                    value={form.area}
                                    onChange={pickArea}
                                    placeholder="Select area"
                                    noun="areas"
                                />
                                {form.area && (
                                    <small>Tally name: {form.area.tallyName || "Not linked in KSEB directory"}</small>
                                )}
                            </div>

                            <div className="sm-field">
                                <span>Item Name * <em className="sm-items-hint">(add one or more)</em></span>
                                {form.items.length > 0 && (
                                    <div className="sm-item-chips">
                                        {form.items.map((it, idx) => (
                                            <span key={`${it.key}-${idx}`} className="sm-item-chip">
                                                {it.name}
                                                <button
                                                    type="button"
                                                    title="Remove"
                                                    onClick={() => removeItem(idx)}
                                                >
                                                    <X size={12} />
                                                </button>
                                            </span>
                                        ))}
                                    </div>
                                )}
                                {itemsError && !items.length ? (
                                    // Item list didn't load: allow typing so entries aren't blocked
                                    <>
                                        <div className="sm-item-typed">
                                            <input
                                                value={form.typedItem}
                                                onChange={(e) =>
                                                    setForm((prev) => ({ ...prev, typedItem: e.target.value }))
                                                }
                                                onKeyDown={(e) => {
                                                    if (e.key === "Enter") {
                                                        e.preventDefault();
                                                        addTypedItem();
                                                    }
                                                }}
                                                placeholder="Type item name"
                                            />
                                            <button type="button" onClick={addTypedItem}>
                                                <Plus size={14} /> Add
                                            </button>
                                        </div>
                                        <small className="sm-warn">Item list unavailable: {itemsError}</small>
                                    </>
                                ) : (
                                    <SearchPicker
                                        options={items.filter((o) => !form.items.some((it) => it.key === o.key))}
                                        value={null}
                                        onChange={addItem}
                                        placeholder={form.items.length ? "+ Add another item" : "Select item"}
                                        noun="items"
                                        maxRows={MAX_ITEM_ROWS}
                                    />
                                )}
                            </div>

                            <label className="sm-field">
                                <span>Date *</span>
                                <input type="date" name="sample_date" value={form.sample_date} onChange={handleChange} />
                            </label>

                            <div className="sm-field">
                                <span>How did the sample request come? *</span>
                                <div className="sm-source-options">
                                    <label className={form.request_source === SOURCE_CALL ? "active" : ""}>
                                        <input
                                            type="radio"
                                            name="request_source"
                                            value={SOURCE_CALL}
                                            checked={form.request_source === SOURCE_CALL}
                                            onChange={handleChange}
                                        />
                                        <Phone size={16} /> Through Call
                                    </label>
                                    <label className={form.request_source === SOURCE_QUOTATION ? "active" : ""}>
                                        <input
                                            type="radio"
                                            name="request_source"
                                            value={SOURCE_QUOTATION}
                                            checked={form.request_source === SOURCE_QUOTATION}
                                            onChange={handleChange}
                                        />
                                        <FileText size={16} /> Through Quotation Notice
                                    </label>
                                </div>
                            </div>

                            {form.request_source === SOURCE_CALL && (
                                <fieldset className="sm-subsection">
                                    <legend>KSEB Officer Who Called</legend>
                                    <label className="sm-field">
                                        <span>Officer Name *</span>
                                        <input name="caller_name" value={form.caller_name} onChange={handleChange} />
                                    </label>
                                    <label className="sm-field">
                                        <span>Designation</span>
                                        <input
                                            name="caller_designation"
                                            value={form.caller_designation}
                                            onChange={handleChange}
                                            placeholder="e.g. AE, AEE, Sub Engineer"
                                        />
                                    </label>
                                    <label className="sm-field">
                                        <span>KSEB Office / Section</span>
                                        <input name="caller_office" value={form.caller_office} onChange={handleChange} />
                                    </label>
                                    <label className="sm-field">
                                        <span>Phone Number</span>
                                        <input
                                            type="tel"
                                            name="caller_phone"
                                            value={form.caller_phone}
                                            onChange={handleChange}
                                            inputMode="tel"
                                        />
                                    </label>
                                </fieldset>
                            )}

                            {form.request_source === SOURCE_CALL && (
                                <fieldset className="sm-subsection">
                                    <legend>Sales Executive Who Received the Call</legend>
                                    <label className="sm-field">
                                        <span>Sales Executive *</span>
                                        <input
                                            list="sm-executives"
                                            name="sales_executive"
                                            value={form.sales_executive}
                                            onChange={handleChange}
                                            placeholder="Select or type name"
                                        />
                                        <datalist id="sm-executives">
                                            {executiveOptions.map((n) => (
                                                <option key={n} value={n} />
                                            ))}
                                        </datalist>
                                        {form.area?.salesExecutive && (
                                            <small>Area executive: {form.area.salesExecutive}</small>
                                        )}
                                    </label>
                                </fieldset>
                            )}

                            {form.request_source === SOURCE_QUOTATION && (
                                <fieldset className="sm-subsection">
                                    <legend>Quotation Notice</legend>
                                    <label className="sm-field">
                                        <span>Quotation Notice Number *</span>
                                        <input
                                            name="quotation_notice_no"
                                            value={form.quotation_notice_no}
                                            onChange={handleChange}
                                        />
                                    </label>
                                    <label className="sm-field">
                                        <span>Attachment *</span>
                                        <input
                                            type="file"
                                            name="attachment"
                                            accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx"
                                            onChange={handleChange}
                                        />
                                        <small>PDF, image, Word or Excel, up to 10 MB</small>
                                    </label>
                                </fieldset>
                            )}

                            <label className="sm-field">
                                <span>Remarks</span>
                                <textarea name="remarks" rows={2} value={form.remarks} onChange={handleChange} />
                            </label>

                            {formError && <p className="sm-form-error">{formError}</p>}
                        </div>

                        <div className="sm-modal-footer">
                            <button type="button" className="sm-cancel-btn" onClick={closeModal} disabled={saving}>
                                Cancel
                            </button>
                            <button type="submit" className="sm-save-btn" disabled={saving}>
                                {saving ? "Saving..." : "Save"}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {previewImage && (
                <ImageZoomViewer
                    src={previewImage}
                    onClose={() => setPreviewImage(null)}
                />
            )}
        </div>
    );
}

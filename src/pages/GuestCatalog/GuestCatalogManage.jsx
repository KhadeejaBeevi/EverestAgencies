import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-toastify";
import {
    Copy,
    Eye,
    EyeOff,
    ExternalLink,
    ImagePlus,
    Lightbulb,
    Loader2,
    Lock,
    Pencil,
    Phone,
    RefreshCw,
    Search,
    Trash2,
    Upload,
    X,
} from "lucide-react";
import Banner from "../../components/Banner/Banner";
import ImageZoomViewer from "../../components/ImageZoomViewer/ImageZoomViewer.jsx";
import {
    CONFIRMATION_STATUSES,
    gcApi,
    guestLink,
    prepareImage,
    titleFromFileName,
} from "./guestCatalogApi";

/* =========================================================
   GUEST CATALOG – STAFF PAGE (/guestcatalog)
   Add / edit / hide light fitting images shown on /guest and
   follow up the customers who confirmed a selection.
========================================================= */

const STATUS_STYLES = {
    New: "bg-blue-100 text-blue-800",
    Contacted: "bg-amber-100 text-amber-800",
    Ordered: "bg-green-100 text-green-800",
    Cancelled: "bg-slate-200 text-slate-600",
};

const formatDate = (value) => {
    if (!value) return "";
    const date = new Date(String(value).replace(" ", "T"));
    return Number.isNaN(date.getTime())
        ? value
        : date.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};

const whatsappNumber = (phone) => {
    const digits = String(phone || "").replace(/\D/g, "");
    return digits.length === 10 ? `91${digits}` : digits;
};

export default function GuestCatalogManage() {
    const [tab, setTab] = useState("images");
    const [items, setItems] = useState([]);
    const [confirmations, setConfirmations] = useState([]);
    const [loading, setLoading] = useState(true);

    const loadItems = async () => {
        const result = await gcApi("list", { params: { all: "1" } });
        setItems(result.items || []);
    };

    const loadConfirmations = async () => {
        const result = await gcApi("confirmations");
        setConfirmations(result.confirmations || []);
    };

    const loadAll = async () => {
        setLoading(true);
        try {
            await Promise.all([loadItems(), loadConfirmations()]);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadAll();
    }, []);

    const newCount = confirmations.filter((c) => c.status === "New").length;

    const copyLink = async () => {
        try {
            await navigator.clipboard.writeText(guestLink());
            toast.success("Guest link copied");
        } catch {
            toast.info(guestLink());
        }
    };

    const shareOnWhatsapp = () => {
        const text = `View our exclusive light fittings collection (not on display at the showroom): ${guestLink()}`;
        window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
    };

    return (
        <div className="min-h-screen bg-slate-100">
            <Banner />

            <div className="max-w-7xl mx-auto px-3 md:px-6 py-5">
                {/* TITLE + GUEST LINK */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-5">
                    <div>
                        <h1 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
                            <Lightbulb className="text-amber-500" /> Guest Catalog
                        </h1>
                        <p className="text-sm text-slate-500">
                            Light fittings not at the showroom. Customers open the guest page without login.
                        </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                        <a
                            href="/guest"
                            target="_blank"
                            rel="noreferrer"
                            className="h-10 px-4 rounded-lg bg-white border border-slate-300 text-sm font-semibold text-slate-700 flex items-center gap-2 hover:bg-slate-50"
                        >
                            <ExternalLink size={16} /> Open guest page
                        </a>
                        <button
                            type="button"
                            onClick={copyLink}
                            className="h-10 px-4 rounded-lg bg-white border border-slate-300 text-sm font-semibold text-slate-700 flex items-center gap-2 hover:bg-slate-50"
                        >
                            <Copy size={16} /> Copy link
                        </button>
                        <button
                            type="button"
                            onClick={shareOnWhatsapp}
                            className="h-10 px-4 rounded-lg bg-green-600 text-white text-sm font-semibold flex items-center gap-2 hover:bg-green-700"
                        >
                            Share on WhatsApp
                        </button>
                    </div>
                </div>

                {/* TABS */}
                <div className="flex items-center gap-2 border-b border-slate-300 mb-5">
                    {[
                        { key: "images", label: `Images (${items.length})` },
                        { key: "confirmations", label: "Customer Confirmations", badge: newCount },
                    ].map((t) => (
                        <button
                            key={t.key}
                            type="button"
                            onClick={() => setTab(t.key)}
                            className={`px-4 py-2.5 -mb-px text-sm font-semibold border-b-2 flex items-center gap-2 ${
                                tab === t.key ? "border-red-600 text-red-700" : "border-transparent text-slate-500 hover:text-slate-800"
                            }`}
                        >
                            {t.label}
                            {t.badge > 0 && (
                                <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-red-600 text-white text-xs flex items-center justify-center">
                                    {t.badge}
                                </span>
                            )}
                        </button>
                    ))}
                    <button
                        type="button"
                        onClick={loadAll}
                        className="ml-auto p-2 text-slate-500 hover:text-slate-800"
                        title="Refresh"
                    >
                        <RefreshCw size={18} className={loading ? "animate-spin" : ""} />
                    </button>
                </div>

                {loading ? (
                    <div className="flex justify-center py-20 text-slate-500">
                        <Loader2 className="animate-spin" size={30} />
                    </div>
                ) : tab === "images" ? (
                    <ImagesTab items={items} setItems={setItems} />
                ) : (
                    <ConfirmationsTab confirmations={confirmations} setConfirmations={setConfirmations} />
                )}
            </div>
        </div>
    );
}

/* =========================================================
   IMAGES TAB
========================================================= */
function ImagesTab({ items, setItems }) {
    const [editing, setEditing] = useState(null);
    const [zoom, setZoom] = useState(null);
    const [search, setSearch] = useState("");
    const [manufacturerFilter, setManufacturerFilter] = useState("");

    const categories = useMemo(
        () => [...new Set(items.map((i) => i.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
        [items]
    );

    const manufacturers = useMemo(
        () => [...new Set(items.map((i) => i.manufacturer).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
        [items]
    );

    const visible = useMemo(() => {
        const term = search.trim().toLowerCase();
        return items.filter((i) => {
            if (manufacturerFilter && i.manufacturer !== manufacturerFilter) return false;
            if (!term) return true;
            return [i.title, i.category, i.description, i.manufacturer].some((v) => String(v || "").toLowerCase().includes(term));
        });
    }, [items, search, manufacturerFilter]);

    const replaceItem = (item) => setItems((prev) => prev.map((i) => (i.id === item.id ? item : i)));

    const toggleActive = async (item) => {
        try {
            const result = await gcApi("update", { form: { id: item.id, is_active: item.is_active ? "0" : "1" } });
            replaceItem(result.item);
            toast.success(result.item.is_active ? "Now visible to customers" : "Hidden from customers");
        } catch (err) {
            toast.error(err.message);
        }
    };

    const remove = async (item) => {
        if (!window.confirm(`Delete "${item.title}"? This cannot be undone.`)) return;
        try {
            await gcApi("delete", { form: { id: item.id } });
            setItems((prev) => prev.filter((i) => i.id !== item.id));
            toast.success("Deleted");
        } catch (err) {
            toast.error(err.message);
        }
    };

    return (
        <>
            <UploadPanel categories={categories} manufacturers={manufacturers} onAdded={(item) => setItems((prev) => [item, ...prev])} />

            {items.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-4">
                    <div className="relative flex-1 min-w-[200px] max-w-sm">
                        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Search name, category, manufacturer"
                            className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-sm outline-none focus:ring-2 focus:ring-red-300"
                        />
                    </div>
                    {manufacturers.length > 0 && (
                        <select
                            value={manufacturerFilter}
                            onChange={(e) => setManufacturerFilter(e.target.value)}
                            className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                        >
                            <option value="">All manufacturers</option>
                            {manufacturers.map((m) => <option key={m} value={m}>{m}</option>)}
                        </select>
                    )}
                </div>
            )}

            {items.length === 0 ? (
                <p className="text-center text-slate-500 py-16">No images yet. Upload the first light fitting above.</p>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                    {visible.map((item) => (
                        <div
                            key={item.id}
                            className={`bg-white rounded-xl overflow-hidden border shadow-sm ${item.is_active ? "border-slate-200" : "border-dashed border-slate-400 opacity-70"}`}
                        >
                            <button type="button" onClick={() => setZoom(item)} className="relative block w-full aspect-square bg-slate-100">
                                <img src={item.image_url} alt={item.title} loading="lazy" className="w-full h-full object-cover" />
                                {!item.is_active && (
                                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-slate-800 text-white text-[11px] font-semibold">
                                        Hidden
                                    </span>
                                )}
                            </button>
                            <div className="p-2.5">
                                {item.category && <p className="text-[11px] uppercase text-amber-700 font-semibold truncate">{item.category}</p>}
                                <p className="text-sm font-semibold text-slate-800 truncate" title={item.title}>{item.title}</p>
                                {item.price && <p className="text-xs text-slate-600">{item.price}</p>}
                                {item.manufacturer && (
                                    <p className="mt-1 text-xs text-slate-500 flex items-center gap-1 truncate" title="Staff only. Customers cannot see this">
                                        <Lock size={11} className="shrink-0" /> {item.manufacturer}
                                    </p>
                                )}
                                <div className="mt-2 flex gap-1">
                                    <button type="button" onClick={() => setEditing(item)} className="flex-1 h-8 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center" title="Edit">
                                        <Pencil size={15} />
                                    </button>
                                    <button type="button" onClick={() => toggleActive(item)} className="flex-1 h-8 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center" title={item.is_active ? "Hide from customers" : "Show to customers"}>
                                        {item.is_active ? <EyeOff size={15} /> : <Eye size={15} />}
                                    </button>
                                    <button type="button" onClick={() => remove(item)} className="flex-1 h-8 rounded-md bg-red-50 hover:bg-red-100 text-red-600 flex items-center justify-center" title="Delete">
                                        <Trash2 size={15} />
                                    </button>
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {zoom && <ImageZoomViewer src={zoom.image_url} alt={zoom.title} onClose={() => setZoom(null)} />}
            {editing && (
                <EditModal
                    item={editing}
                    categories={categories}
                    manufacturers={manufacturers}
                    onClose={() => setEditing(null)}
                    onSaved={(item) => {
                        replaceItem(item);
                        setEditing(null);
                    }}
                />
            )}
        </>
    );
}

/* Several images can be picked at once; each gets its own name. */
function UploadPanel({ categories, manufacturers, onAdded }) {
    const fileRef = useRef(null);
    const [rows, setRows] = useState([]);
    const [category, setCategory] = useState("");
    const [manufacturer, setManufacturer] = useState("");
    const [uploading, setUploading] = useState(false);

    // Free the preview URLs when the page closes.
    const rowsRef = useRef(rows);
    rowsRef.current = rows;
    useEffect(() => () => rowsRef.current.forEach((r) => URL.revokeObjectURL(r.preview)), []);

    const pickFiles = (e) => {
        const files = [...(e.target.files || [])].filter((f) => f.type.startsWith("image/"));
        setRows((prev) => [
            ...prev,
            ...files.map((file) => ({
                key: `${file.name}-${file.size}-${Math.random()}`,
                file,
                preview: URL.createObjectURL(file),
                title: titleFromFileName(file.name),
                price: "",
                description: "",
            })),
        ]);
        e.target.value = "";
    };

    const updateRow = (key, field, value) =>
        setRows((prev) => prev.map((r) => (r.key === key ? { ...r, [field]: value } : r)));

    const removeRow = (key) =>
        setRows((prev) => {
            prev.filter((r) => r.key === key).forEach((r) => URL.revokeObjectURL(r.preview));
            return prev.filter((r) => r.key !== key);
        });

    const uploadAll = async () => {
        if (rows.some((r) => !r.title.trim())) {
            toast.error("Every image needs a name");
            return;
        }

        setUploading(true);
        let done = 0;
        const failed = [];

        for (const row of rows) {
            try {
                const image = await prepareImage(row.file);
                const result = await gcApi("add", {
                    form: {
                        title: row.title.trim(),
                        category: category.trim(),
                        price: row.price.trim(),
                        manufacturer: manufacturer.trim(),
                        description: row.description.trim(),
                        image,
                    },
                });
                onAdded(result.item);
                URL.revokeObjectURL(row.preview);
                done += 1;
            } catch (err) {
                failed.push(row);
                toast.error(`${row.title}: ${err.message}`);
            }
        }

        setRows(failed);
        setUploading(false);
        if (done) toast.success(`${done} image${done === 1 ? "" : "s"} added`);
    };

    return (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 mb-5">
            <div className="flex flex-wrap items-end gap-3">
                <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="h-10 px-4 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold flex items-center gap-2"
                >
                    <ImagePlus size={17} /> Choose images
                </button>
                <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={pickFiles} />

                <label className="flex-1 min-w-[200px] max-w-xs">
                    <span className="text-xs font-medium text-slate-600">Category for these images</span>
                    <input
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                        list="gc-categories"
                        placeholder="e.g. Chandelier, Pendant, Wall Light"
                        className="mt-1 w-full h-10 px-3 rounded-lg border border-slate-300 text-sm outline-none focus:ring-2 focus:ring-red-300"
                    />
                    <datalist id="gc-categories">
                        {categories.map((c) => <option key={c} value={c} />)}
                    </datalist>
                </label>

                <label className="flex-1 min-w-[200px] max-w-xs">
                    <span className="text-xs font-medium text-slate-600 flex items-center gap-1">
                        <Lock size={11} /> Manufacturer (staff only, hidden from customers)
                    </span>
                    <input
                        value={manufacturer}
                        onChange={(e) => setManufacturer(e.target.value)}
                        list="gc-manufacturers"
                        placeholder="Whose product is this?"
                        className="mt-1 w-full h-10 px-3 rounded-lg border border-slate-300 text-sm outline-none focus:ring-2 focus:ring-red-300"
                    />
                    <datalist id="gc-manufacturers">
                        {manufacturers.map((m) => <option key={m} value={m} />)}
                    </datalist>
                </label>

                {rows.length > 0 && (
                    <button
                        type="button"
                        onClick={uploadAll}
                        disabled={uploading}
                        className="h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-700 disabled:opacity-60 text-white text-sm font-semibold flex items-center gap-2"
                    >
                        {uploading ? <Loader2 size={17} className="animate-spin" /> : <Upload size={17} />}
                        Upload {rows.length}
                    </button>
                )}
            </div>

            {rows.length > 0 && (
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {rows.map((row) => (
                        <div key={row.key} className="flex gap-3 p-2 rounded-lg border border-slate-200 bg-slate-50">
                            <img src={row.preview} alt="" className="w-20 h-20 rounded-md object-cover bg-white shrink-0" />
                            <div className="flex-1 min-w-0 space-y-1.5">
                                <input
                                    value={row.title}
                                    onChange={(e) => updateRow(row.key, "title", e.target.value)}
                                    placeholder="Name shown to customer *"
                                    className="w-full h-8 px-2 rounded border border-slate-300 text-sm"
                                />
                                <input
                                    value={row.price}
                                    onChange={(e) => updateRow(row.key, "price", e.target.value)}
                                    placeholder="Price (optional, shown to customer)"
                                    className="w-full h-8 px-2 rounded border border-slate-300 text-sm"
                                />
                                <input
                                    value={row.description}
                                    onChange={(e) => updateRow(row.key, "description", e.target.value)}
                                    placeholder="Details (optional)"
                                    className="w-full h-8 px-2 rounded border border-slate-300 text-sm"
                                />
                            </div>
                            <button type="button" onClick={() => removeRow(row.key)} disabled={uploading} className="self-start p-1 text-slate-400 hover:text-red-600">
                                <X size={16} />
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

function EditModal({ item, categories, manufacturers, onClose, onSaved }) {
    const [form, setForm] = useState({
        title: item.title,
        category: item.category || "",
        price: item.price || "",
        manufacturer: item.manufacturer || "",
        description: item.description || "",
        is_active: item.is_active,
    });
    const [newImage, setNewImage] = useState(null);
    const [saving, setSaving] = useState(false);
    const preview = useMemo(() => (newImage ? URL.createObjectURL(newImage) : item.image_url), [newImage, item.image_url]);

    useEffect(() => () => {
        if (newImage) URL.revokeObjectURL(preview);
    }, [newImage, preview]);

    const update = (key) => (e) => setForm((prev) => ({ ...prev, [key]: e.target.value }));

    const save = async (e) => {
        e.preventDefault();
        if (!form.title.trim()) {
            toast.error("Name cannot be empty");
            return;
        }
        setSaving(true);
        try {
            const result = await gcApi("update", {
                form: {
                    id: item.id,
                    title: form.title.trim(),
                    category: form.category.trim(),
                    price: form.price.trim(),
                    manufacturer: form.manufacturer.trim(),
                    description: form.description.trim(),
                    is_active: form.is_active ? "1" : "0",
                    image: newImage ? await prepareImage(newImage) : null,
                },
            });
            toast.success("Saved");
            onSaved(result.item);
        } catch (err) {
            toast.error(err.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-[100001] bg-black/50 flex items-center justify-center p-4">
            <form onSubmit={save} className="bg-white w-full max-w-md rounded-2xl shadow-2xl max-h-[92vh] overflow-y-auto">
                <div className="flex items-center justify-between px-5 py-4 border-b">
                    <h2 className="font-bold text-lg">Edit item</h2>
                    <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700"><X size={20} /></button>
                </div>
                <div className="p-5 space-y-3">
                    <div className="flex items-center gap-3">
                        <img src={preview} alt="" className="w-24 h-24 rounded-lg object-cover bg-slate-100" />
                        <label className="h-9 px-3 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 flex items-center gap-2 cursor-pointer hover:bg-slate-50">
                            <ImagePlus size={16} /> Replace image
                            <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => setNewImage(e.target.files?.[0] || null)} />
                        </label>
                    </div>
                    <Field label="Name shown to customer *"><input value={form.title} onChange={update("title")} className={INPUT} /></Field>
                    <Field label="Category">
                        <input value={form.category} onChange={update("category")} list="gc-edit-categories" className={INPUT} />
                        <datalist id="gc-edit-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
                    </Field>
                    <Field label="Price (shown to customer)"><input value={form.price} onChange={update("price")} className={INPUT} /></Field>
                    <Field label="Manufacturer (staff only, hidden from customers)">
                        <input value={form.manufacturer} onChange={update("manufacturer")} list="gc-edit-manufacturers" className={INPUT} />
                        <datalist id="gc-edit-manufacturers">{manufacturers.map((m) => <option key={m} value={m} />)}</datalist>
                    </Field>
                    <Field label="Details"><textarea value={form.description} onChange={update("description")} rows={3} className={`${INPUT} py-2`} /></Field>
                    <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={form.is_active} onChange={(e) => setForm((p) => ({ ...p, is_active: e.target.checked }))} />
                        Visible to customers
                    </label>
                </div>
                <div className="px-5 py-4 border-t flex justify-end gap-2">
                    <button type="button" onClick={onClose} className="h-10 px-4 rounded-lg border border-slate-300 text-sm font-semibold">Cancel</button>
                    <button type="submit" disabled={saving} className="!w-auto !h-10 !m-0 !px-5 !py-0 !rounded-lg !shadow-none !bg-red-600 hover:!bg-red-700 disabled:opacity-60 !text-white !text-sm !font-semibold flex items-center gap-2">
                        {saving && <Loader2 size={16} className="animate-spin" />} Save
                    </button>
                </div>
            </form>
        </div>
    );
}

const INPUT = "w-full min-h-[40px] px-3 rounded-lg border border-slate-300 text-sm outline-none focus:ring-2 focus:ring-red-300";

const Field = ({ label, children }) => (
    <label className="block">
        <span className="text-xs font-medium text-slate-600">{label}</span>
        <div className="mt-1">{children}</div>
    </label>
);

/* =========================================================
   CONFIRMATIONS TAB
========================================================= */
function ConfirmationsTab({ confirmations, setConfirmations }) {
    const [statusFilter, setStatusFilter] = useState("All");
    const [zoom, setZoom] = useState(null);

    const visible = statusFilter === "All" ? confirmations : confirmations.filter((c) => c.status === statusFilter);

    const setStatus = async (row, status, remark = row.remark) => {
        try {
            const result = await gcApi("confirmation_status", { form: { id: row.id, status, remark } });
            setConfirmations((prev) =>
                prev.map((c) => (c.id === row.id ? { ...c, status, remark, handled_by: result.handled_by } : c))
            );
        } catch (err) {
            toast.error(err.message);
        }
    };

    const editRemark = (row) => {
        const remark = window.prompt("Remark", row.remark || "");
        if (remark === null) return;
        setStatus(row, row.status, remark.trim());
    };

    return (
        <>
            <div className="flex flex-wrap gap-2 mb-4">
                {["All", ...CONFIRMATION_STATUSES].map((s) => {
                    const count = s === "All" ? confirmations.length : confirmations.filter((c) => c.status === s).length;
                    return (
                        <button
                            key={s}
                            type="button"
                            onClick={() => setStatusFilter(s)}
                            className={`px-3 py-1.5 rounded-full text-sm font-medium border ${
                                statusFilter === s ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 border-slate-300"
                            }`}
                        >
                            {s} ({count})
                        </button>
                    );
                })}
            </div>

            {visible.length === 0 ? (
                <p className="text-center text-slate-500 py-16">No customer confirmations{statusFilter !== "All" ? ` with status ${statusFilter}` : ""}.</p>
            ) : (
                <div className="space-y-3">
                    {visible.map((row) => (
                        <div key={row.id} className="bg-white rounded-xl border border-slate-200 shadow-sm p-4">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="font-bold text-slate-800">{row.customer_name}</p>
                                    <p className="text-sm text-slate-600">
                                        {row.phone}{row.place ? ` · ${row.place}` : ""}
                                    </p>
                                    <p className="text-xs text-slate-400 mt-0.5">{formatDate(row.created_at)}</p>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                    <a href={`tel:${row.phone}`} className="h-9 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 text-sm font-semibold text-slate-700 flex items-center gap-1.5">
                                        <Phone size={15} /> Call
                                    </a>
                                    <a
                                        href={`https://wa.me/${whatsappNumber(row.phone)}?text=${encodeURIComponent(`Hello ${row.customer_name}, thank you for your interest in our light fittings. `)}`}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="h-9 px-3 rounded-lg bg-green-600 hover:bg-green-700 text-sm font-semibold text-white flex items-center"
                                    >
                                        WhatsApp
                                    </a>
                                    <select
                                        value={row.status}
                                        onChange={(e) => setStatus(row, e.target.value)}
                                        className={`h-9 px-2 rounded-lg text-sm font-semibold border-0 ${STATUS_STYLES[row.status] || ""}`}
                                    >
                                        {CONFIRMATION_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                </div>
                            </div>

                            {row.message && (
                                <p className="mt-3 text-sm text-slate-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
                                    {row.message}
                                </p>
                            )}

                            <div className="mt-3 flex flex-wrap gap-2">
                                {row.items.map((it) => (
                                    <button
                                        key={it.id}
                                        type="button"
                                        onClick={() => setZoom(it)}
                                        className="flex items-center gap-2 pr-3 rounded-lg bg-slate-50 border border-slate-200 hover:border-slate-400 text-left"
                                    >
                                        <img
                                            src={it.image_url}
                                            alt=""
                                            className="w-12 h-12 rounded-l-lg object-cover bg-white"
                                            onError={(e) => {
                                                e.currentTarget.onerror = null;
                                                e.currentTarget.src = "/imagenotfound.png";
                                            }}
                                        />
                                        <span className="text-sm">
                                            <span className="block font-medium text-slate-800">{it.title}</span>
                                            {(it.category || it.price) && (
                                                <span className="block text-xs text-slate-500">{[it.category, it.price].filter(Boolean).join(" · ")}</span>
                                            )}
                                            {it.manufacturer && (
                                                <span className="block text-xs font-semibold text-slate-700">Manufacturer: {it.manufacturer}</span>
                                            )}
                                        </span>
                                    </button>
                                ))}
                            </div>

                            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                                <button type="button" onClick={() => editRemark(row)} className="text-blue-700 hover:underline font-medium">
                                    {row.remark ? "Edit remark" : "Add remark"}
                                </button>
                                {row.remark && <span className="text-slate-700">Remark: {row.remark}</span>}
                                {row.handled_by && <span>Updated by {row.handled_by}</span>}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {zoom && <ImageZoomViewer src={zoom.image_url} alt={zoom.title} onClose={() => setZoom(null)} />}
        </>
    );
}

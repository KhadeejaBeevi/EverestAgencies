import React, { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
    ArrowLeft,
    Check,
    CheckCircle2,
    ChevronRight,
    LayoutGrid,
    Lightbulb,
    Loader2,
    Plus,
    Search,
    ShoppingBag,
    X,
    ZoomIn,
} from "lucide-react";
import ImageZoomViewer from "../../components/ImageZoomViewer/ImageZoomViewer.jsx";
import { gcApi } from "./guestCatalogApi";

/* =========================================================
   GUEST CATALOG (public, no login)
   Shows light fittings that are not on display at the showroom.
   The customer picks the ones they like and confirms with their
   name and mobile number; staff follow up from /guestcatalog.
========================================================= */

const SELECTION_KEY = "guestCatalogSelection";

// Items without a category are grouped under this key.
const OTHER = "__other__";
const categoryName = (key) => (key === OTHER ? "Other designs" : key);

const readSelection = () => {
    try {
        const saved = JSON.parse(sessionStorage.getItem(SELECTION_KEY) || "[]");
        return Array.isArray(saved) ? saved.map(Number).filter(Boolean) : [];
    } catch {
        return [];
    }
};

export default function GuestCatalog() {
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    // Chosen category lives in the URL (?c=...), so the phone's back
    // button returns from a category to the category tiles.
    const [params, setParams] = useSearchParams();
    const category = params.get("c") || "";

    const [search, setSearch] = useState("");
    const [selected, setSelected] = useState(readSelection);
    const [zoomItem, setZoomItem] = useState(null);

    const [showConfirm, setShowConfirm] = useState(false);
    const [done, setDone] = useState(false);

    const loadItems = async () => {
        setLoading(true);
        setError("");
        try {
            const result = await gcApi("list");
            setItems(result.items || []);
        } catch (err) {
            setError(err.message || "Could not load the collection");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        loadItems();
    }, []);

    // Drop selections for items that were removed since the last visit.
    useEffect(() => {
        if (loading) return;
        const ids = new Set(items.map((item) => item.id));
        setSelected((prev) => prev.filter((id) => ids.has(id)));
    }, [items, loading]);

    useEffect(() => {
        try {
            sessionStorage.setItem(SELECTION_KEY, JSON.stringify(selected));
        } catch {
            // Storage blocked (private mode); selection just won't survive a reload.
        }
    }, [selected]);

    // One entry per category with a cover photo (newest item) and a count.
    // Items without a category are grouped under "Other designs", shown last.
    const categories = useMemo(() => {
        const map = new Map();
        items.forEach((item) => {
            const key = item.category || OTHER;
            if (!map.has(key)) map.set(key, { key, name: categoryName(key), cover: item, count: 0 });
            map.get(key).count += 1;
        });
        return [...map.values()].sort((a, b) => {
            if (a.key === OTHER) return 1;
            if (b.key === OTHER) return -1;
            return a.name.localeCompare(b.name);
        });
    }, [items]);

    const current = categories.find((c) => c.key === category) || null;
    const term = search.trim().toLowerCase();

    const visibleItems = useMemo(() => {
        if (term) {
            return items.filter((item) =>
                [item.title, item.category, item.description].some((v) => String(v || "").toLowerCase().includes(term))
            );
        }
        if (!category) return [];
        return items.filter((item) => (item.category || OTHER) === category);
    }, [items, term, category]);

    // What the page shows: category tiles, one category, or search results.
    const view = term ? "search" : current ? "category" : "categories";

    const openCategory = (key) => {
        setSearch("");
        setParams(key ? { c: key } : {});
        window.scrollTo({ top: 0, behavior: "smooth" });
    };

    const selectedItems = items.filter((item) => selected.includes(item.id));

    const toggle = (id) =>
        setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

    const handleConfirmed = () => {
        setShowConfirm(false);
        setSelected([]);
        setDone(true);
    };

    const searchBox = (dark) => (
        <div className="relative w-full max-w-xl">
            <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search all designs, e.g. chandelier, pendant…"
                className={`w-full h-12 m-0 pl-11 pr-4 rounded-xl outline-none focus:ring-2 focus:ring-amber-400 text-slate-900 placeholder-slate-400 ${
                    dark ? "border-0 bg-white" : "border border-stone-300 bg-white"
                }`}
            />
        </div>
    );

    return (
        <div className="min-h-screen bg-stone-50 text-slate-900">
            {/* HEADER */}
            <header className="sticky top-0 z-30 bg-slate-950/95 backdrop-blur border-b border-white/10">
                <div className="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
                    <button
                        type="button"
                        onClick={() => openCategory("")}
                        className="flex items-center gap-3 min-w-0 text-left"
                        aria-label="All categories"
                    >
                        <img src="/everestlogo.png" alt="Everest Agencies" className="h-10 w-auto shrink-0" />
                        <span className="hidden sm:block min-w-0">
                            <span className="block text-white font-semibold leading-tight truncate">Everest Agencies</span>
                            <span className="block text-xs text-slate-400 leading-tight">Light Fittings Collection</span>
                        </span>
                    </button>

                    <Link
                        to="/"
                        className="flex items-center gap-1.5 text-sm text-slate-300 hover:text-white transition"
                    >
                        <ArrowLeft size={16} />
                        Home
                    </Link>
                </div>
            </header>

            {view === "categories" ? (
                /* INTRO (divs only: other pages' global CSS styles <section> and <main>) */
                <div className="relative overflow-hidden bg-slate-950 text-white">
                    <div className="pointer-events-none absolute -top-32 left-1/2 -translate-x-1/2 w-[900px] h-[500px] rounded-full bg-amber-500/20 blur-3xl" />
                    <div className="relative max-w-7xl mx-auto px-4 py-8 md:py-12 text-center">
                        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-400/15 text-amber-300 text-xs font-semibold tracking-wide mb-4">
                            <Lightbulb size={14} />
                            EXCLUSIVE COLLECTION
                        </div>
                        <h1 className="text-3xl md:text-4xl lg:text-5xl font-bold tracking-tight leading-tight m-0">
                            Light fittings beyond <span className="text-amber-400">our showroom</span>
                        </h1>
                        <p className="mt-3 mx-auto max-w-2xl text-slate-300 text-base md:text-lg leading-relaxed">
                            Not on display at our showroom, but we can arrange any of them for you.
                            Choose a category to see the designs.
                        </p>
                        <div className="mt-6 flex justify-center">{searchBox(true)}</div>
                    </div>
                </div>
            ) : (
                /* COMPACT BAR: back to categories + search */
                <div className="sticky top-16 z-20 bg-stone-50/95 backdrop-blur border-b border-stone-200">
                    <div className="max-w-7xl mx-auto px-4 py-3 flex flex-col md:flex-row md:items-center gap-3">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                            <button
                                type="button"
                                onClick={() => openCategory("")}
                                className="shrink-0 h-10 px-3 rounded-xl bg-white border border-stone-300 text-sm font-semibold text-slate-700 hover:border-slate-500 flex items-center gap-1.5"
                            >
                                <LayoutGrid size={16} /> All categories
                            </button>
                            <div className="min-w-0">
                                <h1 className="text-lg md:text-xl font-bold leading-tight truncate m-0">
                                    {view === "search" ? `Results for “${search.trim()}”` : current.name}
                                </h1>
                                <p className="text-xs text-slate-500">
                                    {visibleItems.length} design{visibleItems.length === 1 ? "" : "s"}
                                </p>
                            </div>
                        </div>
                        <div className="md:w-96">{searchBox(false)}</div>
                    </div>

                    {/* Quick switch between categories */}
                    {view === "category" && categories.length > 1 && (
                        <div className="max-w-7xl mx-auto px-4 pb-3 flex gap-2 overflow-x-auto">
                            {categories.map((c) => (
                                <button
                                    key={c.key}
                                    type="button"
                                    onClick={() => openCategory(c.key)}
                                    className={`shrink-0 pl-1 pr-3 py-1 rounded-full text-sm font-medium border flex items-center gap-2 transition ${
                                        c.key === category
                                            ? "bg-slate-900 text-white border-slate-900"
                                            : "bg-white text-slate-700 border-stone-300 hover:border-slate-500"
                                    }`}
                                >
                                    <img src={c.cover.image_url} alt="" className="w-7 h-7 rounded-full object-cover bg-stone-100" />
                                    {c.name}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}

            <div className="max-w-7xl mx-auto px-4 py-6 pb-32">
                {loading && (
                    <div className="flex flex-col items-center justify-center py-24 text-slate-500">
                        <Loader2 className="animate-spin mb-3" size={32} />
                        Loading collection…
                    </div>
                )}

                {!loading && error && (
                    <div className="max-w-md mx-auto text-center py-16">
                        <p className="text-red-600 font-medium">{error}</p>
                        <button
                            type="button"
                            onClick={loadItems}
                            className="mt-4 px-5 py-2 rounded-lg bg-slate-900 text-white text-sm font-semibold"
                        >
                            Try again
                        </button>
                    </div>
                )}

                {/* CATEGORY TILES: one cover photo per category */}
                {!loading && !error && view === "categories" && categories.length > 0 && (
                    <>
                        <h2 className="text-xl md:text-2xl font-bold mb-4 m-0">Choose a category</h2>
                        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 md:gap-5">
                            {categories.map((c) => (
                                <button
                                    key={c.key}
                                    type="button"
                                    onClick={() => openCategory(c.key)}
                                    className="group relative block aspect-[4/5] rounded-2xl overflow-hidden bg-slate-800 shadow-sm hover:shadow-xl transition text-left"
                                >
                                    <img
                                        src={c.cover.image_url}
                                        alt={c.name}
                                        loading="lazy"
                                        className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition duration-500"
                                        onError={(e) => {
                                            e.currentTarget.onerror = null;
                                            e.currentTarget.src = "/imagenotfound.png";
                                        }}
                                    />
                                    <span className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
                                    <span className="absolute inset-x-0 bottom-0 p-3 md:p-5 text-white">
                                        <span className="block text-lg md:text-2xl font-bold leading-tight">{c.name}</span>
                                        <span className="mt-1 flex items-center justify-between gap-2 text-xs md:text-sm text-white/80">
                                            {c.count} design{c.count === 1 ? "" : "s"}
                                            <span className="w-8 h-8 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center group-hover:translate-x-1 transition">
                                                <ChevronRight size={18} />
                                            </span>
                                        </span>
                                    </span>
                                </button>
                            ))}
                        </div>
                    </>
                )}

                {/* EMPTY STATES */}
                {!loading && !error && (items.length === 0 || (view !== "categories" && visibleItems.length === 0)) && (
                    <div className="max-w-md mx-auto mt-10 text-center bg-white rounded-3xl border border-stone-200 shadow-sm px-6 py-12">
                        <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center">
                            <Lightbulb size={30} />
                        </div>
                        <p className="text-lg font-semibold text-slate-800">
                            {items.length === 0 ? "New designs are on the way" : "No lights match your search"}
                        </p>
                        <p className="mt-1 text-sm text-slate-500">
                            {items.length === 0
                                ? "Please check back soon, or ask our team at the showroom."
                                : "Try another word, or browse by category."}
                        </p>
                        {items.length > 0 && (
                            <button
                                type="button"
                                onClick={() => openCategory("")}
                                className="mt-5 px-5 h-10 rounded-xl bg-slate-900 text-white text-sm font-semibold"
                            >
                                Browse categories
                            </button>
                        )}
                    </div>
                )}

                {/* DESIGNS OF THE CHOSEN CATEGORY / SEARCH RESULTS */}
                {!loading && !error && view !== "categories" && visibleItems.length > 0 && (
                    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 md:gap-5">
                        {visibleItems.map((item) => (
                            <ItemCard
                                key={item.id}
                                item={item}
                                isSelected={selected.includes(item.id)}
                                showCategory={view === "search"}
                                onZoom={() => setZoomItem(item)}
                                onToggle={() => toggle(item.id)}
                            />
                        ))}
                    </div>
                )}
            </div>

            {/* SELECTION BAR */}
            {selected.length > 0 && !showConfirm && (
                <div className="fixed bottom-0 inset-x-0 z-30 p-3 md:p-4">
                    <div className="max-w-3xl mx-auto bg-slate-900 text-white rounded-2xl shadow-2xl p-3 pl-4 flex items-center gap-3">
                        <div className="flex -space-x-3 shrink-0">
                            {selectedItems.slice(0, 3).map((item) => (
                                <img
                                    key={item.id}
                                    src={item.image_url}
                                    alt=""
                                    className="w-10 h-10 rounded-full object-cover border-2 border-slate-900 bg-white"
                                />
                            ))}
                        </div>
                        <p className="flex-1 min-w-0 text-sm">
                            <b>{selected.length}</b> design{selected.length === 1 ? "" : "s"} selected
                        </p>
                        <button
                            type="button"
                            onClick={() => setShowConfirm(true)}
                            className="shrink-0 h-11 px-5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm flex items-center gap-2"
                        >
                            <ShoppingBag size={16} />
                            Confirm
                        </button>
                    </div>
                </div>
            )}

            {zoomItem && (
                <ImageZoomViewer src={zoomItem.image_url} alt={zoomItem.title} onClose={() => setZoomItem(null)} />
            )}

            {showConfirm && (
                <ConfirmModal
                    items={selectedItems}
                    onRemove={toggle}
                    onClose={() => setShowConfirm(false)}
                    onDone={handleConfirmed}
                />
            )}

            {done && <ThankYou onClose={() => setDone(false)} />}
        </div>
    );
}

/* One design: photo (tap to zoom), name, details and Add / Remove. */
function ItemCard({ item, isSelected, showCategory, onZoom, onToggle }) {
    return (
        <article
            className={`group bg-white rounded-2xl overflow-hidden border transition shadow-sm ${
                isSelected ? "border-amber-500 ring-2 ring-amber-400" : "border-stone-200 hover:shadow-md"
            }`}
        >
            <button
                type="button"
                onClick={onZoom}
                className="relative block w-full aspect-square bg-stone-100 overflow-hidden"
                aria-label={`View ${item.title}`}
            >
                <img
                    src={item.image_url}
                    alt={item.title}
                    loading="lazy"
                    className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                    onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src = "/imagenotfound.png";
                    }}
                />
                <span className="absolute top-2 right-2 w-8 h-8 rounded-full bg-black/50 text-white flex items-center justify-center opacity-80">
                    <ZoomIn size={16} />
                </span>
                {isSelected && (
                    <span className="absolute top-2 left-2 px-2 py-1 rounded-full bg-amber-500 text-white text-xs font-bold flex items-center gap-1">
                        <Check size={12} /> Selected
                    </span>
                )}
            </button>

            <div className="p-3 md:p-4">
                {showCategory && item.category && (
                    <p className="text-[11px] uppercase tracking-wider text-amber-700 font-semibold truncate">
                        {item.category}
                    </p>
                )}
                <h3 className="font-semibold leading-snug line-clamp-2 min-h-[2.5rem] m-0">{item.title}</h3>
                {item.description && <p className="mt-1 text-xs text-slate-500 line-clamp-2">{item.description}</p>}
                {item.price && <p className="mt-1 text-sm font-bold text-slate-800">{item.price}</p>}

                <button
                    type="button"
                    onClick={onToggle}
                    className={`mt-3 w-full h-10 rounded-xl text-sm font-semibold flex items-center justify-center gap-1.5 transition ${
                        isSelected ? "bg-amber-100 text-amber-800 hover:bg-amber-200" : "bg-slate-900 text-white hover:bg-slate-700"
                    }`}
                >
                    {isSelected ? (
                        <>
                            <X size={16} /> Remove
                        </>
                    ) : (
                        <>
                            <Plus size={16} /> Add
                        </>
                    )}
                </button>
            </div>
        </article>
    );
}

/* ---------------------------------------------------------
   CONFIRM: customer's name + mobile, sent with the selection
--------------------------------------------------------- */
function ConfirmModal({ items, onRemove, onClose, onDone }) {
    const [form, setForm] = useState({ customer_name: "", phone: "", place: "", message: "" });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        if (items.length === 0) onClose();
    }, [items.length, onClose]);

    const update = (key) => (e) => setForm((prev) => ({ ...prev, [key]: e.target.value }));

    const submit = async (e) => {
        e.preventDefault();
        setError("");

        const digits = form.phone.replace(/\D/g, "");
        if (!form.customer_name.trim()) {
            setError("Please enter your name");
            return;
        }
        if (digits.length < 10 || digits.length > 13) {
            setError("Please enter a valid mobile number");
            return;
        }

        setSaving(true);
        try {
            await gcApi("confirm", {
                form: { ...form, item_ids: items.map((item) => item.id) },
            });
            onDone();
        } catch (err) {
            setError(err.message || "Could not send your request. Please try again.");
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-[100000] bg-black/60 flex items-end sm:items-center justify-center sm:p-4">
            <div className="bg-white w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl shadow-2xl">
                <div className="sticky top-0 bg-white px-5 pt-5 pb-3 border-b border-stone-100 flex items-start justify-between gap-3">
                    <div>
                        <h2 className="text-xl font-bold">Confirm your selection</h2>
                        <p className="text-sm text-slate-500">We will call you with price and availability.</p>
                    </div>
                    <button type="button" onClick={onClose} className="p-2 -m-2 text-slate-400 hover:text-slate-700" aria-label="Close">
                        <X size={22} />
                    </button>
                </div>

                <form onSubmit={submit} className="p-5 space-y-4">
                    <ul className="space-y-2">
                        {items.map((item) => (
                            <li key={item.id} className="flex items-center gap-3 p-2 rounded-xl bg-stone-50">
                                <img src={item.image_url} alt="" className="w-12 h-12 rounded-lg object-cover bg-white" />
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-semibold truncate">{item.title}</p>
                                    {item.category && <p className="text-xs text-slate-500 truncate">{item.category}</p>}
                                </div>
                                <button
                                    type="button"
                                    onClick={() => onRemove(item.id)}
                                    className="p-2 text-slate-400 hover:text-red-600"
                                    aria-label={`Remove ${item.title}`}
                                >
                                    <X size={16} />
                                </button>
                            </li>
                        ))}
                    </ul>

                    <label className="block">
                        <span className="text-sm font-medium text-slate-700">Your name *</span>
                        <input
                            value={form.customer_name}
                            onChange={update("customer_name")}
                            autoComplete="name"
                            className="mt-1 w-full h-11 px-3 rounded-xl border border-stone-300 outline-none focus:ring-2 focus:ring-amber-400"
                        />
                    </label>

                    <label className="block">
                        <span className="text-sm font-medium text-slate-700">Mobile number *</span>
                        <input
                            value={form.phone}
                            onChange={update("phone")}
                            type="tel"
                            inputMode="tel"
                            autoComplete="tel"
                            placeholder="10 digit mobile number"
                            className="mt-1 w-full h-11 px-3 rounded-xl border border-stone-300 outline-none focus:ring-2 focus:ring-amber-400"
                        />
                    </label>

                    <label className="block">
                        <span className="text-sm font-medium text-slate-700">Place</span>
                        <input
                            value={form.place}
                            onChange={update("place")}
                            className="mt-1 w-full h-11 px-3 rounded-xl border border-stone-300 outline-none focus:ring-2 focus:ring-amber-400"
                        />
                    </label>

                    <label className="block">
                        <span className="text-sm font-medium text-slate-700">Note (quantity, size, colour…)</span>
                        <textarea
                            value={form.message}
                            onChange={update("message")}
                            rows={3}
                            className="mt-1 w-full px-3 py-2 rounded-xl border border-stone-300 outline-none focus:ring-2 focus:ring-amber-400"
                        />
                    </label>

                    {error && <p className="text-sm text-red-600">{error}</p>}

                    <div className="pt-1">
                    <button
                        type="submit"
                        disabled={saving}
                        className="!w-full !h-12 !m-0 !p-0 !rounded-xl !shadow-none !bg-amber-500 hover:!bg-amber-400 disabled:opacity-60 !text-slate-950 !text-base !font-bold flex items-center justify-center gap-2"
                    >
                        {saving ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18} />}
                        {saving ? "Sending…" : `Confirm ${items.length} design${items.length === 1 ? "" : "s"}`}
                    </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

function ThankYou({ onClose }) {
    return (
        <div className="fixed inset-0 z-[100000] bg-black/60 flex items-center justify-center p-4">
            <div className="bg-white max-w-sm w-full rounded-3xl p-8 text-center shadow-2xl">
                <div className="w-16 h-16 mx-auto rounded-full bg-green-100 text-green-600 flex items-center justify-center mb-4">
                    <CheckCircle2 size={34} />
                </div>
                <h2 className="text-xl font-bold">Thank you!</h2>
                <p className="mt-2 text-slate-600">
                    We have received your selection. Our team will contact you shortly.
                </p>
                <button
                    type="button"
                    onClick={onClose}
                    className="mt-6 w-full h-11 rounded-xl bg-slate-900 text-white font-semibold"
                >
                    Continue browsing
                </button>
            </div>
        </div>
    );
}

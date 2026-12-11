import React, { useEffect, useMemo, useState } from "react";
import { Search, MapPin, Phone, Copy, Check, RefreshCcw, X } from "lucide-react";
import Banner from "../../components/Banner/Banner.jsx";
import { apiFetch } from "../../api/apiClient";

const OFFICE_TYPES = {
    BO: "Booking Office",
    DO: "Delivery Office",
    TPT: "Transhipment",
    BDT: "Booking, Delivery & Transhipment",
    BTD: "Booking, Transhipment & Delivery",
    "MO & BDT": "Main Office & BDT",
    "Door Dly": "Door Delivery",
};

// A branch's "area": the city it is listed under, or its own name when it
// stands alone in the PDF (e.g. "Adoni").
const areaOf = (b) => b.city_area || b.location;

const titleCase = (s) =>
    (s || "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

const haystack = (b) =>
    [
        b.place,
        b.city_area,
        b.location,
        b.pin_code,
        b.branch_code,
        b.office_type,
        b.mobile_number,
        (b.mobile_number || "").replace(/\D/g, ""),
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

function CopyButton({ text, label }) {
    const [done, setDone] = useState(false);
    if (!text) return null;
    return (
        <button
            type="button"
            title={`Copy ${label}`}
            onClick={() => {
                navigator.clipboard?.writeText(text);
                setDone(true);
                setTimeout(() => setDone(false), 1200);
            }}
            className="inline-flex items-center text-gray-400 hover:text-gray-700"
        >
            {done ? <Check size={14} className="text-green-600" /> : <Copy size={14} />}
        </button>
    );
}

function PhoneLink({ number }) {
    if (!number) return <span className="text-gray-400">—</span>;
    return (
        <a
            href={`tel:${number.replace(/[^\d+]/g, "")}`}
            className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
        >
            <Phone size={14} />
            {number}
        </a>
    );
}

export default function VrlBranchSearch() {
    const [branches, setBranches] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const [place, setPlace] = useState("");
    const [area, setArea] = useState("");
    const [query, setQuery] = useState("");
    const [officeType, setOfficeType] = useState("");

    const load = async () => {
        setLoading(true);
        setError("");
        try {
            const res = await apiFetch("/serverphp/get_vrl_branches.php");
            const json = await res.json();
            if (!json.success) throw new Error(json.message || "Could not load branches.");
            setBranches(json.data || []);
        } catch (err) {
            setError(err.message || "Could not load branches.");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        load();
    }, []);

    // Place list with branch counts.
    const places = useMemo(() => {
        const m = new Map();
        branches.forEach((b) => m.set(b.place, (m.get(b.place) || 0) + 1));
        return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    }, [branches]);

    // Area list for the chosen place.
    const areas = useMemo(() => {
        if (!place) return [];
        const m = new Map();
        branches
            .filter((b) => b.place === place)
            .forEach((b) => m.set(areaOf(b), (m.get(areaOf(b)) || 0) + 1));
        return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    }, [branches, place]);

    const gstin = useMemo(
        () => (place ? branches.find((b) => b.place === place)?.gstin : ""),
        [branches, place]
    );

    const results = useMemo(() => {
        const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
        return branches.filter((b) => {
            if (place && b.place !== place) return false;
            if (area && areaOf(b) !== area) return false;
            if (officeType && b.office_type !== officeType) return false;
            if (words.length) {
                const h = haystack(b);
                return words.every((w) => h.includes(w));
            }
            return true;
        });
    }, [branches, place, area, officeType, query]);

    const anyFilter = place || area || query || officeType;
    const clearAll = () => {
        setPlace("");
        setArea("");
        setQuery("");
        setOfficeType("");
    };

    // Long lists are capped until the user narrows the search.
    const LIMIT = 200;
    const shown = results.slice(0, LIMIT);

    const selectCls =
        "w-full border border-gray-300 rounded-xl px-3 py-2.5 bg-white text-gray-800 focus:outline-none focus:ring-2 focus:ring-yellow-400 disabled:bg-gray-100 disabled:text-gray-400";

    return (
        <div className="min-h-screen bg-gray-100 p-3 sm:p-5 overflow-x-hidden">
            <Banner />

            <div className="max-w-6xl mx-auto">
                <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
                    <div>
                        <h1 className="text-2xl font-bold text-gray-800">VRL Branch Search</h1>
                        <p className="text-sm text-gray-500">
                            VRL Logistics branch list, as on October 2026
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={load}
                        className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-gray-300 text-gray-700 hover:bg-gray-50"
                    >
                        <RefreshCcw size={16} />
                        Refresh
                    </button>
                </div>

                {/* Filters */}
                <div className="bg-white rounded-2xl shadow p-4 mb-4">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                        <label className="block">
                            <span className="text-xs font-semibold text-gray-600 uppercase">
                                1. Place
                            </span>
                            <select
                                className={selectCls}
                                value={place}
                                onChange={(e) => {
                                    setPlace(e.target.value);
                                    setArea("");
                                }}
                            >
                                <option value="">All places</option>
                                {places.map(([p, n]) => (
                                    <option key={p} value={p}>
                                        {titleCase(p)} ({n})
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className="block">
                            <span className="text-xs font-semibold text-gray-600 uppercase">
                                2. Area
                            </span>
                            <select
                                className={selectCls}
                                value={area}
                                disabled={!place}
                                onChange={(e) => setArea(e.target.value)}
                            >
                                <option value="">
                                    {place ? "All areas" : "Choose a place first"}
                                </option>
                                {areas.map(([a, n]) => (
                                    <option key={a} value={a}>
                                        {titleCase(a)}
                                        {n > 1 ? ` (${n})` : ""}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className="block md:col-span-2">
                            <span className="text-xs font-semibold text-gray-600 uppercase">
                                3. Search
                            </span>
                            <div className="relative">
                                <Search
                                    size={18}
                                    className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                                />
                                <input
                                    type="text"
                                    value={query}
                                    onChange={(e) => setQuery(e.target.value)}
                                    placeholder="Location, PIN code, branch code or phone"
                                    className="w-full border border-gray-300 rounded-xl pl-10 pr-9 py-2.5 focus:outline-none focus:ring-2 focus:ring-yellow-400"
                                />
                                {query && (
                                    <button
                                        type="button"
                                        onClick={() => setQuery("")}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700"
                                        title="Clear search"
                                    >
                                        <X size={16} />
                                    </button>
                                )}
                            </div>
                        </label>
                    </div>

                    <div className="flex items-center gap-2 mt-3 flex-wrap">
                        <span className="text-xs font-semibold text-gray-600 uppercase mr-1">
                            Office type
                        </span>
                        {["", ...Object.keys(OFFICE_TYPES)].map((t) => (
                            <button
                                key={t || "all"}
                                type="button"
                                title={OFFICE_TYPES[t] || "All office types"}
                                onClick={() => setOfficeType(t)}
                                className={`px-3 py-1 rounded-full text-sm border ${
                                    officeType === t
                                        ? "bg-gray-900 text-white border-gray-900"
                                        : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
                                }`}
                            >
                                {t || "All"}
                            </button>
                        ))}
                        {anyFilter && (
                            <button
                                type="button"
                                onClick={clearAll}
                                className="ml-auto text-sm text-red-600 hover:underline"
                            >
                                Clear all
                            </button>
                        )}
                    </div>
                </div>

                {/* Place summary */}
                {place && (
                    <div className="bg-yellow-300 rounded-2xl px-4 py-3 mb-4 flex items-center gap-x-6 gap-y-1 flex-wrap">
                        <span className="font-bold text-gray-900">{place}</span>
                        <span className="text-gray-800 text-sm inline-flex items-center gap-2">
                            GSTIN: <span className="font-mono font-semibold">{gstin}</span>
                            <CopyButton text={gstin} label="GSTIN" />
                        </span>
                    </div>
                )}

                {loading && (
                    <div className="bg-white rounded-2xl shadow p-8 text-center text-gray-500">
                        Loading branches…
                    </div>
                )}

                {!loading && error && (
                    <div className="bg-red-50 border border-red-200 text-red-700 rounded-2xl p-4">
                        {error}
                    </div>
                )}

                {!loading && !error && (
                    <>
                        <p className="text-sm text-gray-600 mb-2">
                            {results.length === 0
                                ? "No branches match."
                                : `${results.length} branch${results.length === 1 ? "" : "es"} found` +
                                  (results.length > LIMIT ? ` — showing first ${LIMIT}, narrow your search to see more` : "")}
                        </p>

                        {/* Mobile: cards */}
                        <div className="grid gap-3 md:hidden">
                            {shown.map((b) => (
                                <div key={b.id} className="bg-white rounded-2xl shadow p-4">
                                    <div className="flex items-start justify-between gap-2">
                                        <div>
                                            <div className="font-semibold text-gray-900">
                                                {b.location}
                                            </div>
                                            <div className="text-xs text-gray-500 flex items-center gap-1">
                                                <MapPin size={12} />
                                                {[b.city_area && titleCase(b.city_area), titleCase(b.place)]
                                                    .filter(Boolean)
                                                    .join(", ")}
                                            </div>
                                        </div>
                                        {b.office_type && (
                                            <span
                                                title={OFFICE_TYPES[b.office_type]}
                                                className="text-xs px-2 py-0.5 rounded-full bg-yellow-100 text-yellow-800 whitespace-nowrap"
                                            >
                                                {b.office_type}
                                            </span>
                                        )}
                                    </div>
                                    <div className="grid grid-cols-2 gap-2 mt-3 text-sm">
                                        <div>
                                            <div className="text-xs text-gray-500">PIN code</div>
                                            <div className="font-medium">{b.pin_code || "—"}</div>
                                        </div>
                                        <div>
                                            <div className="text-xs text-gray-500">Branch code</div>
                                            <div className="font-medium inline-flex items-center gap-1">
                                                {b.branch_code || "—"}
                                                <CopyButton text={b.branch_code} label="branch code" />
                                            </div>
                                        </div>
                                    </div>
                                    <div className="mt-3">
                                        <PhoneLink number={b.mobile_number} />
                                    </div>
                                </div>
                            ))}
                        </div>

                        {/* Desktop: table */}
                        {shown.length > 0 && (
                            <div className="hidden md:block bg-white rounded-2xl shadow overflow-hidden">
                                <table className="w-full text-sm">
                                    <thead className="bg-gray-900 text-white text-left">
                                        <tr>
                                            {!place && <th className="px-3 py-2.5">Place</th>}
                                            <th className="px-3 py-2.5">Area</th>
                                            <th className="px-3 py-2.5">Location</th>
                                            <th className="px-3 py-2.5">PIN Code</th>
                                            <th className="px-3 py-2.5">Type</th>
                                            <th className="px-3 py-2.5">Branch Code</th>
                                            <th className="px-3 py-2.5">Mobile Number</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {shown.map((b, i) => (
                                            <tr
                                                key={b.id}
                                                className={`border-t border-gray-100 ${i % 2 ? "bg-gray-50" : ""} hover:bg-yellow-50`}
                                            >
                                                {!place && (
                                                    <td className="px-3 py-2 text-gray-600">
                                                        {titleCase(b.place)}
                                                    </td>
                                                )}
                                                <td className="px-3 py-2 text-gray-600">
                                                    {b.city_area ? titleCase(b.city_area) : "—"}
                                                </td>
                                                <td className="px-3 py-2 font-medium text-gray-900">
                                                    {b.location}
                                                </td>
                                                <td className="px-3 py-2">{b.pin_code || "—"}</td>
                                                <td className="px-3 py-2" title={OFFICE_TYPES[b.office_type] || ""}>
                                                    {b.office_type || "—"}
                                                </td>
                                                <td className="px-3 py-2">
                                                    <span className="inline-flex items-center gap-1">
                                                        {b.branch_code || "—"}
                                                        <CopyButton text={b.branch_code} label="branch code" />
                                                    </span>
                                                </td>
                                                <td className="px-3 py-2 whitespace-nowrap">
                                                    <PhoneLink number={b.mobile_number} />
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}

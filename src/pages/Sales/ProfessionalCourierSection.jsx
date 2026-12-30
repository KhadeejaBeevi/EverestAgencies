// Professional Courier bookings on the LR page.
//
// The courier sends a monthly Excel ("Credit booking statement", one sheet
// per day). Only special users (set on the Manage Users page; the server
// checks) see Import Excel; everyone sees the bookings, can open the
// courier's tracking page and set the delivery status.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { FileSpreadsheet, Loader2, Mail, Search, Trash2, Truck, X } from "lucide-react";

import { apiFetch } from "../../api/apiClient";
import { openTracking } from "./trackingLinks";
import { readProfessionalCourierFile } from "./professionalCourierExcel";
import CopyButton from "./CopyButton";

const COURIER = "Professional Courier";

const STATUSES = ["Booked", "In Transit", "Out for Delivery", "Delivered", "Returned", "Lost"];

const STATUS_STYLE = {
    Booked: "bg-gray-100 text-gray-700",
    "In Transit": "bg-blue-100 text-blue-700",
    "Out for Delivery": "bg-amber-100 text-amber-700",
    Delivered: "bg-green-100 text-green-700",
    Returned: "bg-orange-100 text-orange-700",
    Lost: "bg-red-100 text-red-700",
};

const money = (n) =>
    Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const showDate = (iso) => {
    if (!iso) return "";
    const [y, m, d] = String(iso).slice(0, 10).split("-");
    return `${d}/${m}/${y}`;
};

const monthLabel = (ym) => {
    const [y, m] = ym.split("-");
    return new Date(Number(y), Number(m) - 1, 1).toLocaleString("en-IN", {
        month: "long",
        year: "numeric",
    });
};

const ProfessionalCourierSection = () => {
    const [rows, setRows] = useState([]);
    const [months, setMonths] = useState([]);
    const [month, setMonth] = useState("");
    const [canImport, setCanImport] = useState(false);
    const [mailEnabled, setMailEnabled] = useState(false);
    const [mailLast, setMailLast] = useState(null); // { at, ok, message }
    const [checkingMail, setCheckingMail] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");

    const [search, setSearch] = useState("");
    const [statusFilter, setStatusFilter] = useState("All");
    // Booking date range (YYYY-MM-DD), either end may be empty.
    const [date, setDate] = useState("");

    const [preview, setPreview] = useState(null); // { fileName, rows, sheetsRead, warnings }
    const [saving, setSaving] = useState(false);
    const fileInput = useRef(null);

    const load = async (selectedMonth = month) => {
        setLoading(true);
        setError("");
        try {
            const query = selectedMonth ? `?month=${encodeURIComponent(selectedMonth)}` : "";
            const res = await apiFetch(`/serverphp/get_courier_bookings.php${query}`);
            const data = await res.json();

            if (!data.success) {
                setError(data.message || "Could not load courier bookings");
                return;
            }

            setRows(data.rows || []);
            setMonths(data.months || []);
            setCanImport(Boolean(data.can_import));
            setMailEnabled(Boolean(data.mail_enabled));
            setMailLast(data.mail_last_check || null);
        } catch (err) {
            console.log(err);
            setError("Could not load courier bookings");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        load("");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const changeMonth = (value) => {
        setMonth(value);
        load(value);
    };

    // One booking date. A date outside the chosen month switches the
    // month filter to "All months", so the date's bookings are loaded.
    const changeDate = (value) => {
        setDate(value);
        if (value && month && value.slice(0, 7) !== month) changeMonth("");
    };

    // ---------- Import ----------

    const pickFile = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;

        try {
            const result = await readProfessionalCourierFile(file);

            if (result.rows.length === 0) {
                alert(
                    "No bookings found. The file should have a header row with " +
                    "Booking Dt, C.Note No., Consignee Name ... Total Amount."
                );
                return;
            }

            setPreview({ fileName: file.name, ...result });
        } catch (err) {
            console.log(err);
            alert("Could not read this Excel file.");
        }
    };

    const saveImport = async () => {
        if (!preview) return;
        setSaving(true);

        try {
            const res = await apiFetch("/serverphp/import_courier_bookings.php", {
                method: "POST",
                body: JSON.stringify({
                    fileName: preview.fileName,
                    rows: preview.rows,
                }),
            });
            const data = await res.json();

            if (!data.success) {
                alert(data.message || "Import failed");
                return;
            }

            const skipped = data.skipped?.length ? `\nSkipped: ${data.skipped.length}` : "";
            alert(`Imported ${data.inserted} new, updated ${data.updated}.${skipped}`);

            setPreview(null);
            load(month);
        } catch (err) {
            console.log(err);
            alert("Import failed");
        } finally {
            setSaving(false);
        }
    };

    // Reads the mailbox now (the server also does this on a schedule).
    const checkMail = async () => {
        setCheckingMail(true);
        try {
            const res = await apiFetch("/serverphp/courier_mail_fetch.php", { method: "POST" });
            const data = await res.json();
            alert(data.message || (data.success ? "Done" : "Mail check failed"));
            load(month);
        } catch (err) {
            console.log(err);
            alert("Mail check failed");
        } finally {
            setCheckingMail(false);
        }
    };

    // ---------- Tracking ----------

    const track = async (row) => {
        const message = await openTracking(COURIER, row.cnote_no, "C.Note number");
        if (message) alert(`${message} Then type the captcha and search.`);
    };

    const changeStatus = async (row, status) => {
        let deliveredOn = "";
        if (status === "Delivered") {
            const today = new Date();
            const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
            const typed = window.prompt("Delivered on (YYYY-MM-DD)", iso);
            if (typed === null) return;
            deliveredOn = typed.trim() || iso;
        }

        const previous = rows;
        setRows((list) =>
            list.map((r) =>
                r.id === row.id
                    ? { ...r, status, delivered_on: status === "Delivered" ? deliveredOn : null }
                    : r
            )
        );

        try {
            const res = await apiFetch("/serverphp/update_courier_status.php", {
                method: "POST",
                body: JSON.stringify({
                    id: row.id,
                    status,
                    deliveredOn,
                    remarks: row.remarks || "",
                }),
            });
            const data = await res.json();
            if (!data.success) {
                setRows(previous);
                alert(data.message || "Status not saved");
            }
        } catch (err) {
            console.log(err);
            setRows(previous);
            alert("Status not saved");
        }
    };

    const deleteRow = async (row) => {
        if (!window.confirm(`Delete C.Note ${row.cnote_no}?`)) return;

        try {
            const res = await apiFetch("/serverphp/delete_courier_booking.php", {
                method: "POST",
                body: JSON.stringify({ id: row.id }),
            });
            const data = await res.json();
            if (data.success) {
                setRows((list) => list.filter((r) => r.id !== row.id));
            } else {
                alert(data.message || "Delete failed");
            }
        } catch (err) {
            console.log(err);
            alert("Delete failed");
        }
    };

    // ---------- Filters and totals ----------

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return rows.filter((r) => {
            const matchesSearch =
                !q ||
                [r.cnote_no, r.consignee_name, r.consignee_address, r.destination].some((v) =>
                    String(v || "").toLowerCase().includes(q)
                );
            const matchesStatus = statusFilter === "All" || r.status === statusFilter;
            const day = String(r.booking_date || "").slice(0, 10);
            const matchesDate = !date || day === date;
            return matchesSearch && matchesStatus && matchesDate;
        });
    }, [rows, search, statusFilter, date]);

    const totals = useMemo(
        () =>
            filtered.reduce(
                (t, r) => ({
                    pieces: t.pieces + Number(r.pieces || 0),
                    charge: t.charge + Number(r.courier_charge || 0),
                    gst: t.gst + Number(r.gst || 0),
                    total: t.total + Number(r.total_amount || 0),
                    pending: t.pending + (r.status === "Delivered" ? 0 : 1),
                }),
                { pieces: 0, charge: 0, gst: 0, total: 0, pending: 0 }
            ),
        [filtered]
    );

    const previewTotal = preview
        ? preview.rows.reduce((s, r) => s + Number(r.totalAmount || 0), 0)
        : 0;

    return (
        <div className="bg-white rounded-3xl shadow-md p-4">
            <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
                <div>
                    <h2 className="text-xl font-bold text-gray-800">Professional Courier</h2>
                    <p className="text-sm text-gray-500">
                        Bookings from the courier's monthly statement
                    </p>
                    {canImport && mailEnabled && mailLast && (
                        <p className={`text-xs mt-1 ${mailLast.ok ? "text-gray-500" : "text-red-600"}`}>
                            Mail checked {mailLast.at}: {mailLast.message}
                        </p>
                    )}
                </div>

                {canImport && (
                    <div className="flex items-center gap-2 flex-wrap justify-end">
                        {mailEnabled && (
                            <button
                                type="button"
                                onClick={checkMail}
                                disabled={checkingMail}
                                title={
                                    mailLast
                                        ? `Last check ${mailLast.at}: ${mailLast.message}`
                                        : "Read the courier's mails now"
                                }
                                className="inline-flex items-center gap-2 bg-white border border-green-600 text-green-700 hover:bg-green-50 px-4 py-2.5 rounded-xl font-semibold disabled:opacity-60"
                            >
                                {checkingMail ? <Loader2 size={18} className="animate-spin" /> : <Mail size={18} />}
                                Check mail now
                            </button>
                        )}
                        <input
                            ref={fileInput}
                            type="file"
                            accept=".xlsx,.xls"
                            className="hidden"
                            onChange={pickFile}
                        />
                        <button
                            type="button"
                            onClick={() => fileInput.current?.click()}
                            className="inline-flex items-center gap-2 bg-green-600 hover:bg-green-700 text-white px-4 py-2.5 rounded-xl font-semibold"
                        >
                            <FileSpreadsheet size={18} />
                            Import Excel
                        </button>
                    </div>
                )}
            </div>

            <div className="flex flex-col lg:flex-row lg:flex-wrap gap-3 lg:items-end mb-4">
                <div className="w-full lg:w-80">
                    <label className="text-sm font-semibold text-gray-700">Search</label>
                    <div className="relative mt-1">
                        <Search
                            size={18}
                            className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                        />
                        <input
                            type="text"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="C.Note No, Consignee, Destination"
                            className="w-full border rounded-xl p-3 pl-10 outline-none focus:ring-2 focus:ring-green-500"
                        />
                    </div>
                </div>

                <div>
                    <label className="text-sm font-semibold text-gray-700">Month</label>
                    <select
                        value={month}
                        onChange={(e) => changeMonth(e.target.value)}
                        className="block border rounded-xl p-3 mt-1"
                    >
                        <option value="">All months</option>
                        {months.map((m) => (
                            <option key={m} value={m}>
                                {monthLabel(m)}
                            </option>
                        ))}
                    </select>
                </div>

                <div>
                    <label className="text-sm font-semibold text-gray-700">Date</label>
                    <div className="flex items-center gap-2 mt-1">
                        <input
                            type="date"
                            value={date}
                            onChange={(e) => changeDate(e.target.value)}
                            className="block border rounded-xl p-3"
                        />
                        {date && (
                            <button
                                type="button"
                                onClick={() => setDate("")}
                                title="Clear date"
                                className="p-3 rounded-xl bg-red-500 hover:bg-red-600 text-white"
                            >
                                <X size={16} />
                            </button>
                        )}
                    </div>
                </div>

                <div>
                    <label className="text-sm font-semibold text-gray-700">Status</label>
                    <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        className="block border rounded-xl p-3 mt-1"
                    >
                        <option value="All">All</option>
                        {STATUSES.map((s) => (
                            <option key={s} value={s}>
                                {s}
                            </option>
                        ))}
                    </select>
                </div>

                <div className="flex gap-4 text-sm text-gray-700 lg:ml-auto flex-wrap">
                    <span>
                        <b>{filtered.length}</b> bookings
                    </span>
                    <span>
                        <b>{totals.pending}</b> not delivered
                    </span>
                    <span>
                        Total <b>₹{money(totals.total)}</b>
                    </span>
                </div>
            </div>

            {error && <div className="p-4 mb-3 rounded-xl bg-red-50 text-red-700">{error}</div>}

            <div className="overflow-x-auto">
                {loading ? (
                    <div className="p-10 flex justify-center text-gray-500">
                        <Loader2 className="animate-spin" />
                    </div>
                ) : rows.length === 0 ? (
                    <div className="p-10 text-center text-gray-500">
                        No Professional Courier bookings yet
                        {canImport ? ". Use Import Excel to add the monthly statement." : "."}
                    </div>
                ) : (
                    <table className="w-full min-w-[1100px] text-sm">
                        <thead className="bg-green-600 text-white">
                            <tr>
                                <th className="p-3 text-left">Booking Date</th>
                                <th className="p-3 text-left">C.Note No / Track</th>
                                <th className="p-3 text-left">Consignee</th>
                                <th className="p-3 text-left">Address</th>
                                <th className="p-3 text-left">Destination</th>
                                <th className="p-3 text-right">Pcs</th>
                                <th className="p-3 text-right">Weight (g)</th>
                                <th className="p-3 text-right">Charge</th>
                                <th className="p-3 text-right">GST</th>
                                <th className="p-3 text-right">Total</th>
                                <th className="p-3 text-left">Status</th>
                                {canImport && <th className="p-3"></th>}
                            </tr>
                        </thead>
                        <tbody>
                            {filtered.length === 0 && (
                                <tr>
                                    <td colSpan={12} className="p-10 text-center text-gray-500">
                                        No bookings match
                                    </td>
                                </tr>
                            )}

                            {filtered.map((r) => (
                                <tr key={r.id} className="border-b hover:bg-gray-50">
                                    <td className="p-3 whitespace-nowrap">{showDate(r.booking_date)}</td>
                                    <td className="p-3 whitespace-nowrap">
                                        <div className="flex items-center gap-2">
                                            <span className="font-mono font-semibold">{r.cnote_no}</span>
                                            <CopyButton text={r.cnote_no} title="Copy C.Note number" />
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => track(r)}
                                            title="Opens the TPC site and copies the C.Note number"
                                            className="mt-1.5 inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1 rounded-xl text-xs font-semibold"
                                        >
                                            <Truck size={14} />
                                            Track
                                        </button>
                                    </td>
                                    <td className="p-3">{r.consignee_name}</td>
                                    <td className="p-3">{r.consignee_address}</td>
                                    <td className="p-3">{r.destination}</td>
                                    <td className="p-3 text-right">{r.pieces}</td>
                                    <td className="p-3 text-right">{Number(r.weight_gms || 0)}</td>
                                    <td className="p-3 text-right">{money(r.courier_charge)}</td>
                                    <td className="p-3 text-right">{money(r.gst)}</td>
                                    <td className="p-3 text-right font-semibold">{money(r.total_amount)}</td>
                                    <td className="p-3 whitespace-nowrap">
                                        <select
                                            value={r.status || "Booked"}
                                            onChange={(e) => changeStatus(r, e.target.value)}
                                            className={`rounded-full px-3 py-1 font-semibold border-0 ${STATUS_STYLE[r.status] || STATUS_STYLE.Booked}`}
                                        >
                                            {STATUSES.map((s) => (
                                                <option key={s} value={s}>
                                                    {s}
                                                </option>
                                            ))}
                                        </select>
                                        {r.status === "Delivered" && r.delivered_on && (
                                            <div className="text-xs text-gray-500 mt-1">
                                                on {showDate(r.delivered_on)}
                                            </div>
                                        )}
                                    </td>
                                    {canImport && (
                                        <td className="p-3">
                                            <button
                                                type="button"
                                                onClick={() => deleteRow(r)}
                                                title="Delete booking"
                                                className="p-2 rounded-lg text-red-600 hover:bg-red-50"
                                            >
                                                <Trash2 size={16} />
                                            </button>
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                        {filtered.length > 0 && (
                            <tfoot className="bg-gray-50 font-semibold">
                                <tr>
                                    <td className="p-3" colSpan={5}>
                                        Total
                                    </td>
                                    <td className="p-3 text-right">{totals.pieces}</td>
                                    <td className="p-3"></td>
                                    <td className="p-3 text-right">{money(totals.charge)}</td>
                                    <td className="p-3 text-right">{money(totals.gst)}</td>
                                    <td className="p-3 text-right">{money(totals.total)}</td>
                                    <td className="p-3" colSpan={canImport ? 2 : 1}></td>
                                </tr>
                            </tfoot>
                        )}
                    </table>
                )}
            </div>

            {preview && (
                <div className="fixed inset-0 bg-black/40 z-[100000] flex items-center justify-center p-3">
                    <div className="bg-white rounded-3xl shadow-xl w-full max-w-4xl max-h-[90vh] flex flex-col">
                        <div className="flex items-center justify-between px-5 py-4 border-b">
                            <div>
                                <h3 className="text-lg font-bold text-gray-800">Import {preview.fileName}</h3>
                                <p className="text-sm text-gray-600">
                                    {preview.rows.length} bookings from {preview.sheetsRead} day sheets,
                                    total ₹{money(previewTotal)}. C.Note numbers already saved are updated.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setPreview(null)}
                                className="bg-red-100 hover:bg-red-200 text-red-600 p-2 rounded-full"
                            >
                                <X size={20} />
                            </button>
                        </div>

                        {preview.warnings.length > 0 && (
                            <div className="mx-5 mt-3 p-3 rounded-xl bg-amber-50 text-amber-800 text-sm max-h-28 overflow-y-auto">
                                {preview.warnings.map((w, i) => (
                                    <div key={i}>{w}</div>
                                ))}
                            </div>
                        )}

                        <div className="overflow-auto px-5 py-3 flex-1">
                            <table className="w-full text-sm">
                                <thead className="bg-gray-100 sticky top-0">
                                    <tr>
                                        <th className="p-2 text-left">Date</th>
                                        <th className="p-2 text-left">C.Note No</th>
                                        <th className="p-2 text-left">Consignee</th>
                                        <th className="p-2 text-left">Destination</th>
                                        <th className="p-2 text-right">Total</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {preview.rows.map((r) => (
                                        <tr key={r.cnoteNo} className="border-b">
                                            <td className="p-2">{showDate(r.bookingDate)}</td>
                                            <td className="p-2 font-mono">{r.cnoteNo}</td>
                                            <td className="p-2">{r.consigneeName}</td>
                                            <td className="p-2">{r.destination}</td>
                                            <td className="p-2 text-right">{money(r.totalAmount)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        <div className="flex justify-end gap-3 px-5 py-4 border-t">
                            <button
                                type="button"
                                onClick={() => setPreview(null)}
                                className="px-5 py-2.5 rounded-xl bg-gray-200 hover:bg-gray-300 font-semibold"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={saveImport}
                                disabled={saving}
                                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-green-600 hover:bg-green-700 text-white font-semibold disabled:opacity-60"
                            >
                                {saving && <Loader2 size={16} className="animate-spin" />}
                                Save {preview.rows.length} bookings
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ProfessionalCourierSection;

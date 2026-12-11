import React, { useCallback, useEffect, useMemo, useState } from "react";
import { collection, getDocs } from "firebase/firestore";
import {
    Plus,
    Settings,
    Download,
    RefreshCw,
    Pencil,
    Trash2,
    IndianRupee,
    Undo2,
} from "lucide-react";
import Banner from "../../components/Banner/Banner.jsx";
import { db } from "../../components/firebase";
import { apiFetch } from "../../api/apiClient";
import { loadAreas } from "./tenderEnquiry";
import "./KsebIncentive.css";

/*
|--------------------------------------------------------------------------
| KSEB INCENTIVE
|--------------------------------------------------------------------------
| Converted orders of each KSEB sales coordinator and the incentive on them.
| Incentive is given only after the payment is received:
|   KSEB PO     -> KSEB pays about 45 days after the invoice (credit days
|                  set in Settings). Incentive is on hold until then.
|   Imprest     -> office paid from imprest money, received at once.
|   Contractor  -> contractor order, received at once.
| Converted orders are fetched automatically from Call History each time the
| page loads (calls with status "PO Received" / "Impress Money"). Contractor
| orders are added by hand.
|
| Incentive is worked out on the PROFIT, not on the sales amount:
|   profit    = invoice amount - landing cost - security deposit
|   incentive = profit x rate %
| Landing cost and security deposit are entered per order (Edit order).
| Backend: serverphp/kseb_incentive.php
*/

const API = "/serverphp/kseb_incentive.php";

const ORDER_TYPES = {
    KSEB_PO: { label: "KSEB PO", short: "PO", hint: "Paid by KSEB after the credit period" },
    IMPREST: { label: "Imprest money", short: "Imprest", hint: "Office paid from imprest — received at once" },
    CONTRACTOR: { label: "Contractor order", short: "Contractor", hint: "Contractor paid — received at once" },
};

const STATUS = {
    WAITING: { label: "Waiting for payment", tone: "blue" },
    OVERDUE: { label: "Payment overdue", tone: "red" },
    DUE: { label: "Incentive to pay", tone: "amber" },
    PAID: { label: "Incentive paid", tone: "green" },
};

// ---------- helpers ----------
const pad = (n) => String(n).padStart(2, "0");
const localToday = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const toDate = (s) => {
    const [y, m, d] = String(s).slice(0, 10).split("-").map(Number);
    return new Date(y, m - 1, d);
};
const daysBetween = (from, to) => Math.round((toDate(to) - toDate(from)) / 86400000);
const addDays = (s, n) => {
    const d = toDate(s);
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const niceDate = (s) =>
    s
        ? toDate(s).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
        : "—";
const rupees = (n) => {
    const v = Math.round(Number(n || 0) * 100) / 100;
    const frac = Number.isInteger(v) ? 0 : 2;
    return "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: frac, maximumFractionDigits: frac });
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const norm = (s) => String(s || "").trim().toLowerCase();
const monthLabel = (ym) => {
    const [y, m] = ym.split("-").map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
};

// Profit the incentive is given on: sales - landing cost - security deposit.
const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
};
const profitOf = (amount, landing, deposit) => Math.max(0, num(amount) - num(landing) - num(deposit));
const incentiveOf = (profit, rate) => Math.round(num(profit) * num(rate)) / 100;

// Adds landing cost, security deposit and profit to a row from the server and
// works the incentive out on the profit. An incentive already paid keeps the
// amount that was actually paid.
const withProfit = (r) => {
    const order_amount = num(r.order_amount);
    const landing_cost = num(r.landing_cost);
    const security_deposit = num(r.security_deposit);
    const profit = profitOf(order_amount, landing_cost, security_deposit);
    return {
        ...r,
        order_amount,
        landing_cost,
        security_deposit,
        profit,
        incentive_amount: incentiveOf(profit, r.incentive_rate),
    };
};

// Billed but the landing cost is not entered yet: the incentive would be
// worked out on the full sales amount.
const needsCost = (r) => r.order_amount > 0 && !(r.landing_cost > 0) && !r.incentive_paid_date;

const statusOf = (r, today) => {
    if (r.incentive_paid_date) return "PAID";
    if (r.payment_received_date) return "DUE";
    return today > r.payment_due_date ? "OVERDUE" : "WAITING";
};

// Fetched from Call History and still missing the bill number or amount.
const needsDetails = (r) => !r.payment_received_date && (!!r.needs_details || !(r.order_amount > 0));

const partyOf = (r) =>
    r.order_type === "CONTRACTOR"
        ? r.contractor_name + (r.kseb_office ? ` (${r.kseb_office})` : "")
        : r.kseb_office;

async function callApi(body) {
    const res = await apiFetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!json.success) throw new Error(json.message || "Request failed");
    return json;
}

// =====================================================================
export default function KsebIncentive() {
    const [rows, setRows] = useState([]);
    const [settings, setSettings] = useState(null);
    const [me, setMe] = useState({ name: "", is_manager: false });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [today, setToday] = useState(localToday());

    const [areas, setAreas] = useState([]);
    const [kseBUsers, setKsebUsers] = useState([]);

    // filters
    const [tab, setTab] = useState("ALL");
    const [coordinator, setCoordinator] = useState("");
    const [orderType, setOrderType] = useState("");
    const [month, setMonth] = useState("");
    const [search, setSearch] = useState("");

    // modals
    const [editing, setEditing] = useState(null); // row or {} for new
    const [paying, setPaying] = useState(null); // row to enter payment for
    const [payIncentive, setPayIncentive] = useState(null); // array of rows
    const [showSettings, setShowSettings] = useState(false);
    const [selected, setSelected] = useState(new Set());
    const [needsOnly, setNeedsOnly] = useState(false);
    const [costOnly, setCostOnly] = useState(false);
    const [fetchedNote, setFetchedNote] = useState(0);
    const [callStats, setCallStats] = useState(null);
    const [tally, setTally] = useState(null); // { billed, paid, warnings, checked_at }

    // refresh = check Tally again now (otherwise at most every 10 minutes)
    const load = useCallback(async (refresh = false) => {
        setLoading(true);
        setError("");
        try {
            const json = await callApi({ action: "list", refresh: refresh === true });
            setRows((json.data || []).map(withProfit));
            setSettings(json.settings);
            setMe(json.user || {});
            if (json.today) setToday(json.today);
            if (json.fetched_from_calls > 0) setFetchedNote(json.fetched_from_calls);
            if (json.tally) setTally(json.tally);
            if (json.call_stats) setCallStats(json.call_stats);
            setSelected(new Set());
        } catch (e) {
            setError(e.message);
        }
        setLoading(false);
    }, []);

    useEffect(() => {
        load();
        loadAreas()
            .then(setAreas)
            .catch(() => setAreas([]));
    }, [load]);

    // Managers pick the coordinator from the KSEB users in Firebase.
    useEffect(() => {
        if (!me.is_manager) return;
        getDocs(collection(db, "Users"))
            .then((snap) => {
                const list = [];
                snap.forEach((d) => {
                    const u = d.data();
                    const name = `${u.firstName || ""} ${u.lastName || ""}`.trim();
                    if (name && norm(u.role) === "ksebuser") list.push({ uid: d.id, name });
                });
                setKsebUsers(list.sort((a, b) => a.name.localeCompare(b.name)));
            })
            .catch(() => setKsebUsers([]));
    }, [me.is_manager]);

    const coordinatorOptions = useMemo(() => {
        const map = new Map();
        kseBUsers.forEach((u) => map.set(norm(u.name), u));
        rows.forEach((r) => {
            if (!map.has(norm(r.coordinator_name)))
                map.set(norm(r.coordinator_name), { uid: r.coordinator_uid, name: r.coordinator_name });
        });
        return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
    }, [kseBUsers, rows]);

    const months = useMemo(
        () => [...new Set(rows.map((r) => r.invoice_date.slice(0, 7)))].sort().reverse(),
        [rows]
    );

    // Rows after every filter except the status tab (tabs show their counts).
    const baseRows = useMemo(() => {
        const q = norm(search);
        return rows.filter((r) => {
            if (coordinator && norm(r.coordinator_name) !== norm(coordinator)) return false;
            if (orderType && r.order_type !== orderType) return false;
            if (month && !r.invoice_date.startsWith(month)) return false;
            if (q) {
                const hay = [
                    r.coordinator_name, r.kseb_office, r.contractor_name, r.po_number,
                    r.invoice_number, r.payment_ref, r.remarks,
                ].join(" ").toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }, [rows, coordinator, orderType, month, search]);

    const withStatus = useMemo(
        () => baseRows.map((r) => ({ ...r, status: statusOf(r, today) })),
        [baseRows, today]
    );

    const visible = useMemo(() => {
        let list = tab === "ALL" ? withStatus : withStatus.filter((r) => r.status === tab);
        if (needsOnly) list = list.filter(needsDetails);
        if (costOnly) list = list.filter(needsCost);
        // Most urgent first: overdue, waiting by due date, to pay, paid.
        const rank = { OVERDUE: 0, WAITING: 1, DUE: 2, PAID: 3 };
        return [...list].sort(
            (a, b) =>
                rank[a.status] - rank[b.status] ||
                (a.status === "WAITING" || a.status === "OVERDUE"
                    ? a.payment_due_date.localeCompare(b.payment_due_date)
                    : b.invoice_date.localeCompare(a.invoice_date))
        );
    }, [withStatus, tab, needsOnly, costOnly]);

    const needsCount = useMemo(() => withStatus.filter(needsDetails).length, [withStatus]);
    const costMissing = useMemo(() => withStatus.filter(needsCost).length, [withStatus]);

    const totals = useMemo(() => {
        const t = {
            ALL: { count: 0, amount: 0, profit: 0, incentive: 0 },
            WAITING: { count: 0, amount: 0, profit: 0, incentive: 0 },
            OVERDUE: { count: 0, amount: 0, profit: 0, incentive: 0 },
            DUE: { count: 0, amount: 0, profit: 0, incentive: 0 },
            PAID: { count: 0, amount: 0, profit: 0, incentive: 0 },
        };
        withStatus.forEach((r) => {
            const inc = r.status === "PAID" ? r.incentive_paid_amount ?? r.incentive_amount : r.incentive_amount;
            for (const k of ["ALL", r.status]) {
                t[k].count++;
                t[k].amount += r.order_amount;
                t[k].profit += r.profit;
                t[k].incentive += inc;
            }
        });
        return t;
    }, [withStatus]);

    const byCoordinator = useMemo(() => {
        const map = new Map();
        withStatus.forEach((r) => {
            const key = norm(r.coordinator_name);
            if (!map.has(key))
                map.set(key, {
                    name: r.coordinator_name,
                    orders: 0, sales: 0, profit: 0, hold: 0, overdue: 0, due: 0, paid: 0, dueRows: [],
                    types: { KSEB_PO: 0, IMPREST: 0, CONTRACTOR: 0 },
                });
            const c = map.get(key);
            c.orders++;
            c.sales += r.order_amount;
            c.profit += r.profit;
            c.types[r.order_type]++;
            if (r.status === "WAITING") c.hold += r.incentive_amount;
            if (r.status === "OVERDUE") {
                c.hold += r.incentive_amount;
                c.overdue++;
            }
            if (r.status === "DUE") {
                c.due += r.incentive_amount;
                c.dueRows.push(r);
            }
            if (r.status === "PAID") c.paid += r.incentive_paid_amount ?? r.incentive_amount;
        });
        return [...map.values()].sort((a, b) => b.sales - a.sales);
    }, [withStatus]);

    // ---------- actions ----------
    const run = async (body, confirmText) => {
        if (confirmText && !window.confirm(confirmText)) return false;
        try {
            await callApi(body);
            await load();
            return true;
        } catch (e) {
            alert(e.message);
            return false;
        }
    };

    const toggle = (id) =>
        setSelected((prev) => {
            const next = new Set(prev);
            next.has(id) ? next.delete(id) : next.add(id);
            return next;
        });

    const selectedDue = visible.filter((r) => selected.has(r.id) && r.status === "DUE");

    const exportCsv = () => {
        const head = [
            "Coordinator", "Type", "KSEB Office", "Contractor", "PO No", "PO Date", "Invoice No",
            "Invoice Date", "Amount", "Landing Cost", "Security Deposit", "Profit", "Payment Due", "Payment Received", "Amount Received",
            "Payment Ref", "Rate %", "Incentive", "Status", "Incentive Paid On", "Incentive Paid Ref", "Remarks",
        ];
        const lines = visible.map((r) => [
            r.coordinator_name, ORDER_TYPES[r.order_type]?.label, r.kseb_office, r.contractor_name,
            r.po_number, r.po_date || "", r.invoice_number, r.invoice_date, r.order_amount,
            r.landing_cost, r.security_deposit, r.profit, r.payment_due_date, r.payment_received_date || "", r.payment_amount ?? "", r.payment_ref,
            r.incentive_rate, r.incentive_paid_amount ?? r.incentive_amount, STATUS[r.status].label,
            r.incentive_paid_date || "", r.incentive_paid_ref, r.remarks,
        ]);
        const csv = [head, ...lines]
            .map((l) => l.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","))
            .join("\n");
        const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `kseb-incentive-${month || "all"}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    // ---------- render ----------
    return (
        <>
            <Banner />
            <div className="kinc-page">
                <header className="kinc-header">
                    <div>
                        <h1>KSEB Incentive</h1>
                        <p className="kinc-sub">
                            Converted orders per coordinator, fetched automatically from Call History
                            (PO Received / Impress Money) and checked in Tally for billing and payment
                            {tally?.checked_at ? ` (last check ${tally.checked_at.slice(11, 16)})` : ""}. Incentive is on the profit (sales − landing cost − security deposit) and is released only after payment —
                            KSEB PO after {settings?.credit_days ?? 45} days, imprest and contractor orders at once.
                        </p>
                    </div>
                    <div className="kinc-header-actions">
                        <button className="kinc-btn kinc-btn--ghost" onClick={() => load(true)} title="Reload and check Tally for bills and payments">
                            <RefreshCw size={16} /> <span>Reload</span>
                        </button>
                        <button className="kinc-btn kinc-btn--ghost" onClick={exportCsv} disabled={!visible.length}>
                            <Download size={16} /> <span>Export</span>
                        </button>
                        {me.is_manager && (
                            <button className="kinc-btn kinc-btn--ghost" onClick={() => setShowSettings(true)}>
                                <Settings size={16} /> <span>Rates</span>
                            </button>
                        )}
                        <button className="kinc-btn kinc-btn--primary" onClick={() => setEditing({})}>
                            <Plus size={16} /> Add converted order
                        </button>
                    </div>
                </header>

                {error && <div className="kinc-error">{error}</div>}

                {fetchedNote > 0 && (
                    <div className="kinc-notice kinc-notice--green">
                        <span>
                            <b>{plural(fetchedNote, "new order")}</b> fetched from Call History.
                        </span>
                        <button className="kinc-icon" onClick={() => setFetchedNote(0)} aria-label="Dismiss">✕</button>
                    </div>
                )}

                {tally && (tally.billed > 0 || tally.paid > 0) && tally.checked && (
                    <div className="kinc-notice kinc-notice--green">
                        <span>
                            Tally check:{" "}
                            {tally.billed > 0 && <b>{plural(tally.billed, "PO")} billed</b>}
                            {tally.billed > 0 && tally.paid > 0 && " · "}
                            {tally.paid > 0 && <b>{plural(tally.paid, "PO")} paid — incentive now payable</b>}
                        </span>
                    </div>
                )}

                {callStats && (
                    <div className="kinc-callstats">
                        {!callStats.table ? (
                            <span className="kinc-red">Call History table (kseb_calls) not found in tally_db.</span>
                        ) : (
                            <span>
                                <b>Call History:</b> {plural(callStats.sale_calls_since, "PO Received / Impress Money call")} since{" "}
                                <b>{niceDate(callStats.sync_from)}</b>
                                {callStats.sale_calls_all > callStats.sale_calls_since &&
                                    ` (${callStats.sale_calls_all - callStats.sale_calls_since} older, from ${niceDate(callStats.first_sale_date)})`}
                                {" · "}
                                {callStats.added} added
                                {callStats.same_po > 0 && ` · ${callStats.same_po} same PO logged again`}
                            </span>
                        )}
                        {me.is_manager && callStats.table && (
                            <button className="kinc-link" onClick={() => setShowSettings(true)}>
                                Change date
                            </button>
                        )}
                    </div>
                )}
                {callStats?.errors?.length > 0 && <div className="kinc-error">{callStats.errors.join(" · ")}</div>}

                {tally?.warnings?.length > 0 && (
                    <div className="kinc-error">{tally.warnings.join(" · ")}</div>
                )}

                {needsCount > 0 && (
                    <div className="kinc-notice">
                        <span>
                            <b>{plural(needsCount, "PO")}</b> not billed in Tally yet (or missing the amount). They are
                            checked against Tally automatically; the 45-day payment date starts from the invoice date.
                        </span>
                        <button className="kinc-btn kinc-btn--small kinc-btn--ghost" onClick={() => setNeedsOnly((v) => !v)}>
                            {needsOnly ? "Show all" : "Show these"}
                        </button>
                    </div>
                )}

                {costMissing > 0 && (
                    <div className="kinc-notice">
                        <span>
                            <b>{plural(costMissing, "order")}</b> without a landing cost. Their incentive is shown on the
                            full sales amount until the landing cost is entered (Edit order).
                        </span>
                        <button className="kinc-btn kinc-btn--small kinc-btn--ghost" onClick={() => setCostOnly((v) => !v)}>
                            {costOnly ? "Show all" : "Show these"}
                        </button>
                    </div>
                )}

                {/* Status cards double as tabs */}
                <div className="kinc-cards">
                    {[
                        ["ALL", "All converted", "orders"],
                        ["WAITING", STATUS.WAITING.label, "incentive on hold"],
                        ["OVERDUE", STATUS.OVERDUE.label, `past ${settings?.credit_days ?? 45} days`],
                        ["DUE", STATUS.DUE.label, "payment received"],
                        ["PAID", STATUS.PAID.label, "settled"],
                    ].map(([key, label, hint]) => (
                        <button
                            key={key}
                            className={`kinc-card kinc-card--${STATUS[key]?.tone || "slate"} ${tab === key ? "is-active" : ""}`}
                            onClick={() => setTab(key)}
                        >
                            <span className="kinc-card-label">{label}</span>
                            <span className="kinc-card-value">
                                {key === "ALL" ? rupees(totals.ALL.amount) : rupees(totals[key].incentive)}
                            </span>
                            <span className="kinc-card-hint">
                                {plural(totals[key].count, "order")} ·{" "}
                                {key === "ALL" ? `${rupees(totals.ALL.profit)} profit · ${rupees(totals.ALL.incentive)} incentive` : hint}
                            </span>
                        </button>
                    ))}
                </div>

                {/* Filters */}
                <div className="kinc-filters">
                    <input
                        className="kinc-input kinc-search"
                        placeholder="Search office, contractor, PO, invoice…"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                    {me.is_manager && (
                        <select className="kinc-input" value={coordinator} onChange={(e) => setCoordinator(e.target.value)}>
                            <option value="">All coordinators</option>
                            {coordinatorOptions.map((c) => (
                                <option key={c.name} value={c.name}>{c.name}</option>
                            ))}
                        </select>
                    )}
                    <select className="kinc-input" value={orderType} onChange={(e) => setOrderType(e.target.value)}>
                        <option value="">All order types</option>
                        {Object.entries(ORDER_TYPES).map(([k, v]) => (
                            <option key={k} value={k}>{v.label}</option>
                        ))}
                    </select>
                    <select className="kinc-input" value={month} onChange={(e) => setMonth(e.target.value)}>
                        <option value="">All invoice months</option>
                        {months.map((m) => (
                            <option key={m} value={m}>{monthLabel(m)}</option>
                        ))}
                    </select>
                </div>

                {/* Per coordinator */}
                {byCoordinator.length > 0 && (
                    <div className="kinc-section">
                        <h2>By coordinator</h2>
                        <div className="kinc-table-wrap">
                            <table className="kinc-table kinc-table--summary">
                                <thead>
                                    <tr>
                                        <th>Coordinator</th>
                                        <th className="num">Converted</th>
                                        <th className="num">Sales value</th>
                                        <th className="num">Profit</th>
                                        <th className="num">On hold</th>
                                        <th className="num">To pay</th>
                                        <th className="num">Paid</th>
                                        {me.is_manager && <th />}
                                    </tr>
                                </thead>
                                <tbody>
                                    {byCoordinator.map((c) => (
                                        <tr key={c.name}>
                                            <td>
                                                <button
                                                    className="kinc-link"
                                                    onClick={() => setCoordinator(coordinator === c.name ? "" : c.name)}
                                                    disabled={!me.is_manager}
                                                >
                                                    {c.name}
                                                </button>
                                                <div className="kinc-muted">
                                                    {c.types.KSEB_PO} PO · {c.types.IMPREST} imprest · {c.types.CONTRACTOR} contractor
                                                </div>
                                            </td>
                                            <td className="num">{c.orders}</td>
                                            <td className="num">{rupees(c.sales)}</td>
                                            <td className="num">{rupees(c.profit)}</td>
                                            <td className="num">
                                                {rupees(c.hold)}
                                                {c.overdue > 0 && <div className="kinc-red">{c.overdue} overdue</div>}
                                            </td>
                                            <td className="num kinc-strong">{rupees(c.due)}</td>
                                            <td className="num">{rupees(c.paid)}</td>
                                            {me.is_manager && (
                                                <td className="num">
                                                    {c.dueRows.length > 0 && (
                                                        <button
                                                            className="kinc-btn kinc-btn--small kinc-btn--primary"
                                                            onClick={() => setPayIncentive(c.dueRows)}
                                                        >
                                                            Pay {rupees(c.due)}
                                                        </button>
                                                    )}
                                                </td>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {/* Orders */}
                <div className="kinc-section">
                    <div className="kinc-section-head">
                        <h2>
                            {tab === "ALL" ? "Converted orders" : STATUS[tab].label}{" "}
                            <span className="kinc-muted">({visible.length})</span>
                        </h2>
                        {me.is_manager && selectedDue.length > 0 && (
                            <button className="kinc-btn kinc-btn--primary" onClick={() => setPayIncentive(selectedDue)}>
                                <IndianRupee size={16} /> Mark incentive paid ({selectedDue.length})
                            </button>
                        )}
                    </div>

                    {loading ? (
                        <div className="kinc-empty">Loading…</div>
                    ) : visible.length === 0 ? (
                        <div className="kinc-empty">
                            No orders here. Orders marked <b>PO Received</b> or <b>Impress Money</b> in Call History
                            appear automatically (from {niceDate(settings?.sync_from)}). Use <b>Add converted order</b> for
                            contractor orders.
                        </div>
                    ) : (
                        <div className="kinc-table-wrap">
                            <table className="kinc-table">
                                <thead>
                                    <tr>
                                        {me.is_manager && <th />}
                                        {me.is_manager && <th>Coordinator</th>}
                                        <th>Order</th>
                                        <th>Invoice</th>
                                        <th className="num">Amount / profit</th>
                                        <th>Payment</th>
                                        <th className="num">Incentive</th>
                                        <th />
                                    </tr>
                                </thead>
                                <tbody>
                                    {visible.map((r) => (
                                        <OrderRow
                                            key={r.id}
                                            r={r}
                                            today={today}
                                            me={me}
                                            checked={selected.has(r.id)}
                                            onToggle={() => toggle(r.id)}
                                            onEdit={() => setEditing(r)}
                                            onPayment={() => setPaying(r)}
                                            onDelete={() =>
                                                run({ action: "delete", id: r.id }, `Delete order ${r.invoice_number || r.po_number || ""}?`)
                                            }
                                            onUndoPayment={() =>
                                                run({ action: "undo_payment", id: r.id }, "Remove the payment entered for this order?")
                                            }
                                            onUndoIncentive={() =>
                                                run({ action: "undo_incentive", id: r.id }, "Mark this incentive as NOT paid?")
                                            }
                                        />
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            </div>

            {editing && (
                <EntryModal
                    row={editing}
                    me={me}
                    settings={settings}
                    areas={areas}
                    coordinators={coordinatorOptions}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                        setEditing(null);
                        load();
                    }}
                />
            )}
            {paying && (
                <PaymentModal
                    row={paying}
                    onClose={() => setPaying(null)}
                    onSave={async (form) => {
                        if (await run({ action: "mark_payment", id: paying.id, ...form })) setPaying(null);
                    }}
                />
            )}
            {payIncentive && (
                <PayIncentiveModal
                    rows={payIncentive}
                    onClose={() => setPayIncentive(null)}
                    onSave={async (form) => {
                        if (await run({ action: "mark_incentive_paid", ids: payIncentive.map((r) => r.id), ...form }))
                            setPayIncentive(null);
                    }}
                />
            )}
            {showSettings && settings && (
                <SettingsModal
                    settings={settings}
                    onClose={() => setShowSettings(false)}
                    onSave={async (form) => {
                        if (await run({ action: "save_settings", ...form })) setShowSettings(false);
                    }}
                />
            )}
        </>
    );
}

// =====================================================================
function OrderRow({ r, today, me, checked, onToggle, onEdit, onPayment, onDelete, onUndoPayment, onUndoIncentive }) {
    const type = ORDER_TYPES[r.order_type];
    const canEdit = me.is_manager || !r.payment_received_date;
    const dueIn = daysBetween(today, r.payment_due_date);

    let payment;
    if (r.payment_received_date) {
        const late = daysBetween(r.invoice_date, r.payment_received_date);
        payment = (
            <>
                <span className="kinc-pill kinc-pill--green">Received {niceDate(r.payment_received_date)}</span>
                <div className="kinc-muted">
                    {rupees(r.payment_amount)}
                    {r.order_type === "KSEB_PO" && late >= 0 && ` · ${late} days after invoice`}
                    {r.payment_ref && ` · ${r.payment_ref}`}
                </div>
            </>
        );
    } else if (r.status === "OVERDUE") {
        payment = (
            <>
                <span className="kinc-pill kinc-pill--red">Overdue {-dueIn} days</span>
                <div className="kinc-muted">Due {niceDate(r.payment_due_date)}</div>
            </>
        );
    } else {
        payment = (
            <>
                <span className="kinc-pill kinc-pill--blue">{dueIn === 0 ? "Due today" : `Due in ${dueIn} days`}</span>
                <div className="kinc-muted">{niceDate(r.payment_due_date)}</div>
            </>
        );
    }

    return (
        <tr className={`kinc-row kinc-row--${r.status.toLowerCase()}`}>
            {me.is_manager && (
                <td>
                    {r.status === "DUE" && (
                        <input type="checkbox" checked={checked} onChange={onToggle} aria-label="Select for incentive payment" />
                    )}
                </td>
            )}
            {me.is_manager && <td className="kinc-strong">{r.coordinator_name}</td>}
            <td>
                <span className={`kinc-type kinc-type--${r.order_type.toLowerCase()}`}>{type?.short}</span>{" "}
                <span className="kinc-strong">{partyOf(r)}</span>
                {r.po_number && (
                    <div className="kinc-muted">
                        PO {r.po_number}
                        {r.po_date && ` · ${niceDate(r.po_date)}`}
                    </div>
                )}
                {r.remarks && <div className="kinc-muted kinc-remarks">{r.remarks}</div>}
                <div className="kinc-tags">
                    {r.source === "CALL" && <span className="kinc-pill kinc-pill--slate">From Call History</span>}
                    {!!r.billed_from_tally && <span className="kinc-pill kinc-pill--blue">Billed in Tally</span>}
                    {r.payment_entered_by === "Tally (auto)" && <span className="kinc-pill kinc-pill--green">Paid in Tally</span>}
                    {!r.payment_received_date && r.tally_received > 0 && (
                        <span className="kinc-pill kinc-pill--amber">Part paid {rupees(r.tally_received)}</span>
                    )}
                    {needsCost(r) && (
                        <button className="kinc-pill kinc-pill--amber kinc-pill-btn" onClick={onEdit} disabled={!canEdit}>
                            Add landing cost
                        </button>
                    )}
                    {needsDetails(r) && (
                        <button className="kinc-pill kinc-pill--amber kinc-pill-btn" onClick={onEdit} disabled={!canEdit}>
                            {r.order_amount > 0 ? "Not billed yet" : "Add amount"}
                        </button>
                    )}
                </div>
            </td>
            <td>
                {r.invoice_number || (r.source === "CALL" && r.order_type === "KSEB_PO" ? <span className="kinc-muted">Bill pending</span> : "—")}
                <div className="kinc-muted">{niceDate(r.invoice_date)}</div>
            </td>
            <td className="num">
                {rupees(r.order_amount)}
                {(r.landing_cost > 0 || r.security_deposit > 0) && (
                    <div className="kinc-muted">
                        − {rupees(r.landing_cost)} cost
                        {r.security_deposit > 0 && <> · − {rupees(r.security_deposit)} SD</>}
                    </div>
                )}
                <div className="kinc-strong">Profit {rupees(r.profit)}</div>
            </td>
            <td>{payment}</td>
            <td className="num">
                <span className="kinc-strong">{rupees(r.incentive_paid_amount ?? r.incentive_amount)}</span>
                <div className="kinc-muted">{r.incentive_rate}% of profit</div>
                {r.status === "PAID" ? (
                    <span className="kinc-pill kinc-pill--green" title={r.incentive_paid_ref}>
                        Paid {niceDate(r.incentive_paid_date)}
                    </span>
                ) : r.status === "DUE" ? (
                    <span className="kinc-pill kinc-pill--amber">To pay</span>
                ) : (
                    <span className="kinc-pill kinc-pill--slate">On hold</span>
                )}
            </td>
            <td className="kinc-actions">
                {me.is_manager && !r.payment_received_date && (
                    <button className="kinc-btn kinc-btn--small kinc-btn--primary" onClick={onPayment}>
                        Payment received
                    </button>
                )}
                {me.is_manager && r.status === "DUE" && (
                    <button className="kinc-icon" title="Remove payment" onClick={onUndoPayment}>
                        <Undo2 size={16} />
                    </button>
                )}
                {me.is_manager && r.status === "PAID" && (
                    <button className="kinc-icon" title="Undo incentive paid" onClick={onUndoIncentive}>
                        <Undo2 size={16} />
                    </button>
                )}
                {canEdit && r.status !== "PAID" && (
                    <>
                        <button className="kinc-icon" title="Edit" onClick={onEdit}>
                            <Pencil size={16} />
                        </button>
                        <button className="kinc-icon kinc-icon--danger" title="Delete" onClick={onDelete}>
                            <Trash2 size={16} />
                        </button>
                    </>
                )}
            </td>
        </tr>
    );
}

// =====================================================================
function Modal({ title, onClose, children, footer }) {
    useEffect(() => {
        const onKey = (e) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);
    return (
        <div className="kinc-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="kinc-modal" role="dialog" aria-modal="true" aria-label={title}>
                <div className="kinc-modal-head">
                    <h3>{title}</h3>
                    <button className="kinc-icon" onClick={onClose} aria-label="Close">✕</button>
                </div>
                <div className="kinc-modal-body">{children}</div>
                {footer && <div className="kinc-modal-foot">{footer}</div>}
            </div>
        </div>
    );
}

function Field({ label, children, hint, wide }) {
    return (
        <label className={`kinc-field ${wide ? "kinc-field--wide" : ""}`}>
            <span>{label}</span>
            {children}
            {hint && <small>{hint}</small>}
        </label>
    );
}

function EntryModal({ row, me, settings, areas, coordinators, onClose, onSaved }) {
    const isNew = !row.id;
    const [form, setForm] = useState(() => ({
        id: row.id || null,
        coordinator_name: row.coordinator_name || (me.is_manager ? "" : me.name),
        coordinator_uid: row.coordinator_uid || "",
        order_type: row.order_type || "KSEB_PO",
        kseb_office: row.kseb_office || "",
        contractor_name: row.contractor_name || "",
        po_number: row.po_number || "",
        po_date: row.po_date || "",
        invoice_number: row.invoice_number || "",
        invoice_date: row.invoice_date || localToday(),
        order_amount: row.order_amount ?? "",
        landing_cost: row.landing_cost || "",
        security_deposit: row.security_deposit || "",
        incentive_rate: row.incentive_rate ?? "",
        remarks: row.remarks || "",
        paid_now: isNew,
    }));
    const [saving, setSaving] = useState(false);
    const [err, setErr] = useState("");
    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));

    const isPO = form.order_type === "KSEB_PO";
    const creditDays = isPO ? (row.id && row.order_type === "KSEB_PO" ? row.credit_days : settings?.credit_days ?? 45) : 0;
    const rate =
        form.incentive_rate !== "" ? Number(form.incentive_rate) : Number(settings?.[`rate_${form.order_type}`] ?? 0);
    const profit = profitOf(form.order_amount, form.landing_cost, form.security_deposit);
    const incentive = incentiveOf(profit, rate);
    const alreadyPaid = !!row.payment_received_date;

    const save = async (e) => {
        e.preventDefault();
        setSaving(true);
        setErr("");
        try {
            const match = coordinators.find((c) => norm(c.name) === norm(form.coordinator_name));
            await callApi({
                action: "save",
                ...form,
                coordinator_uid: match?.uid || form.coordinator_uid,
                paid_now: !isPO && form.paid_now,
            });
            onSaved();
        } catch (e2) {
            setErr(e2.message);
            setSaving(false);
        }
    };

    return (
        <Modal
            title={isNew ? "Add converted order" : "Edit order"}
            onClose={onClose}
            footer={
                <>
                    <button type="button" className="kinc-btn kinc-btn--ghost" onClick={onClose}>Cancel</button>
                    <button type="submit" form="kinc-entry" className="kinc-btn kinc-btn--primary" disabled={saving}>
                        {saving ? "Saving…" : "Save"}
                    </button>
                </>
            }
        >
            <form id="kinc-entry" className="kinc-form" onSubmit={save}>
                {row.source === "CALL" && (
                    <div className="kinc-preview kinc-field--wide">
                        Fetched from Call History. Enter the <b>invoice number, invoice date and amount</b> once the bill is
                        made — the payment due date is counted from the invoice date.
                    </div>
                )}
                <div className="kinc-segment kinc-field--wide" role="radiogroup" aria-label="Order type">
                    {Object.entries(ORDER_TYPES).map(([k, v]) => (
                        <button
                            type="button"
                            key={k}
                            role="radio"
                            aria-checked={form.order_type === k}
                            className={form.order_type === k ? "is-active" : ""}
                            onClick={() => setForm((f) => ({ ...f, order_type: k }))}
                        >
                            <b>{v.label}</b>
                            <small>{k === "KSEB_PO" ? `Paid after ${creditDays || settings?.credit_days || 45} days` : "Received at once"}</small>
                        </button>
                    ))}
                </div>

                {me.is_manager ? (
                    <Field label="Sales coordinator *" wide>
                        <input
                            className="kinc-input"
                            list="kinc-coordinators"
                            value={form.coordinator_name}
                            onChange={set("coordinator_name")}
                            required
                        />
                        <datalist id="kinc-coordinators">
                            {coordinators.map((c) => <option key={c.name} value={c.name} />)}
                        </datalist>
                    </Field>
                ) : (
                    <Field label="Sales coordinator" wide>
                        <input className="kinc-input" value={form.coordinator_name} disabled />
                    </Field>
                )}

                {form.order_type === "CONTRACTOR" && (
                    <Field label="Contractor name *" wide>
                        <input className="kinc-input" value={form.contractor_name} onChange={set("contractor_name")} required />
                    </Field>
                )}
                <Field
                    label={form.order_type === "CONTRACTOR" ? "KSEB office (work site)" : "KSEB office *"}
                    wide
                >
                    <input
                        className="kinc-input"
                        list="kinc-offices"
                        value={form.kseb_office}
                        onChange={set("kseb_office")}
                        required={form.order_type !== "CONTRACTOR"}
                        placeholder="Start typing the section / division"
                    />
                    <datalist id="kinc-offices">
                        {areas.map((a) => (
                            <option key={a.id} value={a.type ? `${a.place} ${a.type}` : a.place} />
                        ))}
                    </datalist>
                </Field>

                <Field label={isPO ? "PO number" : "Order / bill ref"}>
                    <input className="kinc-input" value={form.po_number} onChange={set("po_number")} />
                </Field>
                <Field label="PO / order date">
                    <input className="kinc-input" type="date" value={form.po_date} onChange={set("po_date")} />
                </Field>
                <Field label="Invoice number">
                    <input className="kinc-input" value={form.invoice_number} onChange={set("invoice_number")} />
                </Field>
                <Field
                    label="Invoice date *"
                    hint={isPO && form.invoice_date ? `Payment expected ${niceDate(addDays(form.invoice_date, creditDays))}` : null}
                >
                    <input className="kinc-input" type="date" value={form.invoice_date} onChange={set("invoice_date")} required />
                </Field>
                <Field label="Invoice amount (₹) *">
                    <input
                        className="kinc-input"
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        value={form.order_amount}
                        onChange={set("order_amount")}
                        required
                    />
                </Field>
                <Field label="Landing cost (₹)" hint="Purchase cost of the material delivered to site">
                    <input
                        className="kinc-input"
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        value={form.landing_cost}
                        onChange={set("landing_cost")}
                    />
                </Field>
                <Field label="Security deposit (₹)" hint="Leave empty if there is none">
                    <input
                        className="kinc-input"
                        type="number"
                        min="0"
                        step="0.01"
                        inputMode="decimal"
                        value={form.security_deposit}
                        onChange={set("security_deposit")}
                    />
                </Field>
                {me.is_manager ? (
                    <Field label="Incentive rate (%)" hint={`Default ${settings?.[`rate_${form.order_type}`] ?? 0}%`}>
                        <input
                            className="kinc-input"
                            type="number"
                            min="0"
                            max="100"
                            step="0.01"
                            value={form.incentive_rate}
                            placeholder={String(settings?.[`rate_${form.order_type}`] ?? "")}
                            onChange={set("incentive_rate")}
                        />
                    </Field>
                ) : (
                    <Field label="Incentive rate">
                        <input className="kinc-input" value={`${rate}%`} disabled />
                    </Field>
                )}

                {!isPO && !alreadyPaid && (
                    <label className="kinc-check kinc-field--wide">
                        <input type="checkbox" checked={form.paid_now} onChange={set("paid_now")} />
                        Money already received (on the invoice date) — incentive becomes payable now
                    </label>
                )}

                <Field label="Remarks" wide>
                    <textarea className="kinc-input" rows={2} value={form.remarks} onChange={set("remarks")} />
                </Field>

                <div className="kinc-preview kinc-field--wide">
                    Profit: {rupees(form.order_amount)} − {rupees(form.landing_cost)} landing cost
                    {num(form.security_deposit) > 0 && <> − {rupees(form.security_deposit)} security deposit</>} ={" "}
                    <b>{rupees(profit)}</b>
                    <br />
                    Incentive: {rate}% of profit = <b>{rupees(incentive)}</b>{" "}
                    {isPO
                        ? "— released after KSEB pays."
                        : form.paid_now || alreadyPaid
                        ? "— payable now."
                        : "— released when the money is received."}
                </div>
                {err && <div className="kinc-error kinc-field--wide">{err}</div>}
            </form>
        </Modal>
    );
}

function PaymentModal({ row, onClose, onSave }) {
    const [form, setForm] = useState({
        payment_received_date: localToday(),
        payment_amount: row.order_amount,
        payment_ref: "",
        security_deposit: row.security_deposit || "",
    });
    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
    const days = form.payment_received_date ? daysBetween(row.invoice_date, form.payment_received_date) : null;
    const profit = profitOf(row.order_amount, row.landing_cost, form.security_deposit);
    const incentive = incentiveOf(profit, row.incentive_rate);
    return (
        <Modal
            title="Payment received"
            onClose={onClose}
            footer={
                <>
                    <button className="kinc-btn kinc-btn--ghost" onClick={onClose}>Cancel</button>
                    <button className="kinc-btn kinc-btn--primary" onClick={() => onSave(form)}>Save payment</button>
                </>
            }
        >
            <p className="kinc-modal-intro">
                <b>{partyOf(row)}</b> · Invoice {row.invoice_number || "—"} of {niceDate(row.invoice_date)} ·{" "}
                {rupees(row.order_amount)}
            </p>
            <div className="kinc-form">
                <Field label="Received on *" hint={days !== null ? `${days} days after invoice` : null}>
                    <input className="kinc-input" type="date" value={form.payment_received_date} onChange={set("payment_received_date")} />
                </Field>
                <Field label="Amount received (₹) *">
                    <input className="kinc-input" type="number" min="0" step="0.01" value={form.payment_amount} onChange={set("payment_amount")} />
                </Field>
                <Field label="Security deposit (₹)" hint="Held back by KSEB / customer — reduced from the profit">
                    <input className="kinc-input" type="number" min="0" step="0.01" value={form.security_deposit} onChange={set("security_deposit")} />
                </Field>
                <Field label="Reference (UTR / cheque / voucher)" wide>
                    <input className="kinc-input" value={form.payment_ref} onChange={set("payment_ref")} />
                </Field>
                <div className="kinc-preview kinc-field--wide">
                    Profit {rupees(row.order_amount)} − {rupees(row.landing_cost)} landing cost
                    {num(form.security_deposit) > 0 && <> − {rupees(form.security_deposit)} SD</>} = {rupees(profit)}
                    <br />
                    {row.coordinator_name}'s incentive becomes payable ({row.incentive_rate}% of profit): <b>{rupees(incentive)}</b>
                    {!(row.landing_cost > 0) && (
                        <div className="kinc-red">Landing cost is not entered — edit the order first.</div>
                    )}
                </div>
            </div>
        </Modal>
    );
}

function PayIncentiveModal({ rows, onClose, onSave }) {
    const [form, setForm] = useState({ incentive_paid_date: localToday(), incentive_paid_ref: "" });
    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
    const total = rows.reduce((s, r) => s + r.incentive_amount, 0);
    const names = [...new Set(rows.map((r) => r.coordinator_name))];
    return (
        <Modal
            title="Mark incentive paid"
            onClose={onClose}
            footer={
                <>
                    <button className="kinc-btn kinc-btn--ghost" onClick={onClose}>Cancel</button>
                    <button className="kinc-btn kinc-btn--primary" onClick={() => onSave(form)}>
                        Mark {rupees(total)} paid
                    </button>
                </>
            }
        >
            <p className="kinc-modal-intro">
                {plural(rows.length, "order")} for <b>{names.join(", ")}</b>
            </p>
            <ul className="kinc-paylist">
                {rows.map((r) => (
                    <li key={r.id}>
                        <span>
                            {partyOf(r)} <span className="kinc-muted">· {r.invoice_number || niceDate(r.invoice_date)}</span>
                        </span>
                        <b>{rupees(r.incentive_amount)}</b>
                    </li>
                ))}
                <li className="kinc-paylist-total">
                    <span>Total</span>
                    <b>{rupees(total)}</b>
                </li>
            </ul>
            <div className="kinc-form">
                <Field label="Paid on *">
                    <input className="kinc-input" type="date" value={form.incentive_paid_date} onChange={set("incentive_paid_date")} />
                </Field>
                <Field label="Reference (salary month / voucher)">
                    <input className="kinc-input" value={form.incentive_paid_ref} onChange={set("incentive_paid_ref")} />
                </Field>
            </div>
        </Modal>
    );
}

function SettingsModal({ settings, onClose, onSave }) {
    const [form, setForm] = useState({ ...settings });
    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
    return (
        <Modal
            title="Incentive rates"
            onClose={onClose}
            footer={
                <>
                    <button className="kinc-btn kinc-btn--ghost" onClick={onClose}>Cancel</button>
                    <button className="kinc-btn kinc-btn--primary" onClick={() => onSave(form)}>Save</button>
                </>
            }
        >
            <p className="kinc-modal-intro">
                New orders take these values. Orders already added keep the rate and credit days they were saved with.
            </p>
            <div className="kinc-form">
                <Field
                    label="Fetch Call History orders from"
                    wide
                    hint="PO Received / Impress Money calls on or after this date are added automatically"
                >
                    <input className="kinc-input" type="date" value={form.sync_from || ""} onChange={set("sync_from")} />
                </Field>
                <Field label="KSEB payment credit days" wide hint="Days after the invoice date KSEB normally pays">
                    <input className="kinc-input" type="number" min="0" max="365" value={form.credit_days} onChange={set("credit_days")} />
                </Field>
                {Object.entries(ORDER_TYPES).map(([k, v]) => (
                    <Field key={k} label={`${v.label} rate (%)`}>
                        <input
                            className="kinc-input"
                            type="number"
                            min="0"
                            max="100"
                            step="0.01"
                            value={form[`rate_${k}`]}
                            onChange={set(`rate_${k}`)}
                        />
                    </Field>
                ))}
            </div>
        </Modal>
    );
}

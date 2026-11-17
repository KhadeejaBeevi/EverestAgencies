import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import Banner from "../../Banner/Banner.jsx";
import { apiFetch } from "../../../api/apiClient";
import "../OrderDespatch/OrderDespatch.css";
import "./OrderToDelivery.css";
import {
    Attachments,
    RefLines,
    SalesmanSelect,
    odApi,
    splitRefs,
    formatAmount,
    formatDate,
    formatQty,
    loadSalesmen,
    todayKey,
    useCurrentUser
} from "../OrderDespatch/orderDespatchShared.jsx";

/* =========================================================
   ORDER TO DELIVERY  (step BEFORE billing)

   Ready to Pass : Customer POs (from the Customer PO page) that are
                   not invoiced yet — their items come from the linked
                   quotation(s) — and Tally quotations (Sales Orders)
                   that are not billed and not linked to a PO.
                   Passing assigns a salesman.
   Orders        : the salesman checks every item — is it in stock,
                   is it exactly what the customer asked for — and
                   marks the order Verified (or On Hold with the
                   problem). Only Verified orders can be billed.
                   After billing, the invoice goes on to
                   Order To Despatch as usual.

   Users with "Order To Delivery Assign" page access (and admins)
   see every order, can pass / reassign and enter the bill.
   Everyone else sees only the orders assigned to them.
========================================================= */

const API = "/serverphp/order_to_delivery.php";

const STATUS_LABEL = {
    "New": "Not Assigned",
    "Assigned": "With Salesman",
    "On Hold": "On Hold",
    "Verified": "Ready to Bill",
    "Billed": "Billed",
    "Cancelled": "Cancelled"
};

const STATUS_BADGE = {
    "New": "od-badge od-badge-grey",
    "Assigned": "od-badge od-badge-blue",
    "On Hold": "od-badge od-badge-red",
    "Verified": "od-badge od-badge-amber",
    "Billed": "od-badge od-badge-green",
    "Cancelled": "od-badge od-badge-grey"
};

const OPEN = ["New", "Assigned", "On Hold", "Verified"];

const STATUS_FILTERS = [
    { value: "open", label: "Open" },
    { value: "Assigned", label: "With Salesman" },
    { value: "On Hold", label: "On Hold" },
    { value: "Verified", label: "Ready to Bill" },
    { value: "Billed", label: "Billed" },
    { value: "Cancelled", label: "Cancelled" },
    { value: "all", label: "All" }
];

const SOURCE_LABEL = { CustomerPO: "PO", Tally: "Quotation" };

const qKey = (value) => String(value || "").trim().toLowerCase();

/* Tally quotation item -> item row stored for checking */
const toItem = (item) => ({
    item_name: item.item_name || "",
    description: item.description || item.temp_item_desc || "",
    qty: item.quantity ?? "",
    unit: item.unit || "",
    rate: item.rate ?? ""
});

async function ovGet(params) {
    const query = new URLSearchParams(params).toString();
    const response = await apiFetch(`${API}?${query}`);
    const result = await response.json();
    if (!result.success) throw new Error(result.message || "Request failed");
    return result;
}

async function ovPost(body) {
    const response = await apiFetch(API, { method: "POST", body: JSON.stringify(body) });
    const result = await response.json();
    if (!result.success) throw new Error(result.message || "Request failed");
    return result;
}

function VStatus({ status }) {
    return <span className={STATUS_BADGE[status] || "od-badge od-badge-grey"}>{STATUS_LABEL[status] || status}</span>;
}

function daysOld(value) {
    if (!value) return 0;
    const date = new Date(String(value).replace(" ", "T"));
    return Math.max(0, Math.floor((Date.now() - date.getTime()) / 86400000));
}

export default function OrderToDelivery() {
    const user = useCurrentUser();

    const [tab, setTab] = useState("orders");
    const [message, setMessage] = useState("");
    const [salesmen, setSalesmen] = useState([]);

    /* Ready to pass (Tally quotations + Customer POs) */
    const [quotations, setQuotations] = useState([]);
    const [customerPos, setCustomerPos] = useState([]);
    const [readyDays, setReadyDays] = useState("30");
    const [readyLoading, setReadyLoading] = useState(false);
    const [readyError, setReadyError] = useState("");
    const [readySearch, setReadySearch] = useState("");

    /* Orders */
    const [orders, setOrders] = useState([]);
    const [ordersLoading, setOrdersLoading] = useState(false);
    const [ordersError, setOrdersError] = useState("");
    const [statusFilter, setStatusFilter] = useState("open");
    const [salesmanFilter, setSalesmanFilter] = useState("");
    const [orderSearch, setOrderSearch] = useState("");
    const [openOrderId, setOpenOrderId] = useState(null);

    const [passGroup, setPassGroup] = useState(null);

    const loadOrders = async () => {
        if (!user.loaded) return;
        try {
            setOrdersLoading(true);
            setOrdersError("");
            const result = await ovGet(user.canAssign ? { action: "list" } : { action: "list", user: user.name });
            setOrders(Array.isArray(result.data) ? result.data : []);
        } catch (error) {
            setOrdersError(error.message);
        } finally {
            setOrdersLoading(false);
        }
    };

    const loadReady = async () => {
        if (!user.canAssign) return;
        try {
            setReadyLoading(true);
            setReadyError("");
            const [quotationResult, poResult] = await Promise.allSettled([
                apiFetch("/serverphp/quotation_wise.php", { method: "POST", body: JSON.stringify({}) }).then((response) => response.json()),
                odApi("po_list")
            ]);
            const errors = [];
            if (quotationResult.status === "fulfilled") {
                const result = quotationResult.value;
                setQuotations(Array.isArray(result) ? result : result.data || []);
            } else {
                errors.push(`Quotations: ${quotationResult.reason?.message}`);
            }
            if (poResult.status === "fulfilled") {
                setCustomerPos(Array.isArray(poResult.value.data) ? poResult.value.data : []);
            } else {
                errors.push(`Customer PO: ${poResult.reason?.message}`);
            }
            if (errors.length) setReadyError(errors.join(" · "));
        } catch (error) {
            setReadyError(error.message);
        } finally {
            setReadyLoading(false);
        }
    };

    useEffect(() => {
        loadOrders();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user.loaded, user.canAssign, user.name]);

    useEffect(() => {
        loadReady();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user.canAssign]);

    useEffect(() => {
        if (user.canAssign) loadSalesmen().then(setSalesmen).catch((error) => console.error(error));
    }, [user.canAssign]);

    /* What is waiting to be passed:
       - Customer POs not invoiced yet (items from linked quotations)
       - Tally quotations not billed and not linked to any PO
       Anything already passed (and not cancelled) is left out. */
    const ready = useMemo(() => {
        const passed = new Set(
            orders.filter((order) => order.status !== "Cancelled").map((order) => `${order.source_origin}:${order.source_id}`)
        );

        const quotationByNo = new Map();
        quotations.forEach((q) => {
            [q.quotation_no, q.order_no].forEach((no) => {
                if (qKey(no)) quotationByNo.set(qKey(no), q);
            });
        });

        const linkedToPo = new Set();

        const poGroups = customerPos.map((po) => {
            const refs = splitRefs(po.quotation_nos);
            refs.forEach((ref) => linkedToPo.add(qKey(ref)));
            const linked = refs.map((ref) => quotationByNo.get(qKey(ref))).filter(Boolean);
            return {
                origin: "CustomerPO",
                source_id: String(po.id),
                key: `CustomerPO:${po.id}`,
                invoiced: (po.invoices || []).length > 0,
                ref_no: po.po_number || "",
                date: po.po_date || "",
                party: po.party_name || "",
                phone: linked[0]?.mobile || "",
                address: linked[0]?.mailing_address || "",
                quotation_nos: refs,
                linked_count: linked.length,
                items: linked.flatMap((q) => (q.items || []).map(toItem)),
                amount: po.po_amount || linked.reduce((sum, q) => sum + Number(q.quotation_amount_with_gst || 0), 0),
                executive: [...new Set(linked.map((q) => q.executive).filter(Boolean))].join(", "),
                remarks: po.remarks || "",
                files: po.attachments || []
            };
        });

        const quotationGroups = quotations
            .filter((q) => !String(q.invoice_no || "").trim())
            .filter((q) => !linkedToPo.has(qKey(q.quotation_no)) && !linkedToPo.has(qKey(q.order_no)))
            .map((q) => {
                const no = String(q.quotation_no || q.order_no || "");
                return {
                    origin: "Tally",
                    source_id: no,
                    key: `Tally:${no}`,
                    invoiced: false,
                    ref_no: no,
                    date: q.date || "",
                    party: q.mailing_name || q.party_name || "",
                    phone: q.mobile || "",
                    address: q.mailing_address || "",
                    quotation_nos: [],
                    linked_count: 1,
                    items: (q.items || []).map(toItem),
                    amount: q.quotation_amount_with_gst || q.quotation_amount,
                    executive: q.executive || "",
                    remarks: "",
                    files: []
                };
            });

        const cutoff = Date.now() - Number(readyDays) * 86400000;
        const term = readySearch.trim().toLowerCase();

        return [...poGroups, ...quotationGroups]
            .filter((group) => !group.invoiced && group.source_id && !passed.has(group.key))
            .filter((group) => {
                const time = new Date(String(group.date).replace(" ", "T")).getTime();
                return isNaN(time) || time >= cutoff;
            })
            .filter((group) => {
                if (!term) return true;
                return [group.party, group.ref_no, group.phone, group.executive, ...group.quotation_nos]
                    .filter(Boolean)
                    .some((value) => String(value).toLowerCase().includes(term));
            })
            .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    }, [orders, quotations, customerPos, readyDays, readySearch]);

    const orderCounts = useMemo(() => {
        const counts = { open: 0, all: orders.length };
        orders.forEach((order) => {
            counts[order.status] = (counts[order.status] || 0) + 1;
            if (OPEN.includes(order.status)) counts.open++;
        });
        return counts;
    }, [orders]);

    const salesmanOptions = useMemo(
        () => [...new Set(orders.map((order) => order.assigned_to).filter(Boolean))].sort(),
        [orders]
    );

    const filteredOrders = useMemo(() => {
        const term = orderSearch.trim().toLowerCase();
        return orders.filter((order) => {
            if (statusFilter === "open" && !OPEN.includes(order.status)) return false;
            if (statusFilter === "Assigned" && !["Assigned", "New"].includes(order.status)) return false;
            if (!["open", "all", "Assigned"].includes(statusFilter) && order.status !== statusFilter) return false;
            if (salesmanFilter && order.assigned_to !== salesmanFilter) return false;
            if (!term) return true;
            return [order.order_no, order.customer_name, order.customer_phone, order.ref_no, order.invoice_no, order.assigned_to]
                .concat(order.items.map((item) => item.item_name))
                .filter(Boolean)
                .some((value) => String(value).toLowerCase().includes(term));
        });
    }, [orders, statusFilter, salesmanFilter, orderSearch]);

    return (
        <>
            <Banner />

            <div className="od-page">
                <div className="od-header">
                    <div>
                        <h1>Order To Delivery</h1>
                        <p>
                            {user.canAssign
                                ? "Every quotation and PO is passed to a salesman first. The salesman checks each item is in stock and is the item the customer asked for — only then it is billed."
                                : "Orders passed to you. Check every item is in stock and is exactly what the customer asked for, then mark it verified."}
                        </p>
                    </div>
                    <div className="od-actions">
                        <Link to="/customerpo" className="od-btn od-btn-grey">Customer PO</Link>
                        <Link to="/ordertodespatch" className="od-btn od-btn-blue">Order To Despatch</Link>
                    </div>
                </div>

                <div className="ov-flow">
                    <span className="active">1. Quotation / Customer PO</span>
                    <span>→</span>
                    <span className="active">2. Salesman checks items</span>
                    <span>→</span>
                    <span className="active">3. Bill</span>
                    <span>→</span>
                    <Link to="/ordertodespatch">4. Order To Despatch</Link>
                </div>

                {user.canAssign && (
                    <div className="od-tabs">
                        <button className={tab === "ready" ? "active" : ""} onClick={() => setTab("ready")}>
                            Ready to Pass ({ready.length})
                        </button>
                        <button className={tab === "orders" ? "active" : ""} onClick={() => setTab("orders")}>
                            Orders to Check ({orderCounts.open} open)
                        </button>
                    </div>
                )}

                {message && <div className="od-success" onClick={() => setMessage("")}>{message}</div>}

                {/* ================= READY TO PASS ================= */}

                {user.canAssign && tab === "ready" && (
                    <>
                        <div className="od-toolbar">
                            <input
                                className="od-search"
                                type="search"
                                placeholder="Search party, PO, quotation, phone..."
                                value={readySearch}
                                onChange={(event) => setReadySearch(event.target.value)}
                            />
                            <label className="od-inline">
                                From last
                                <select value={readyDays} onChange={(event) => setReadyDays(event.target.value)}>
                                    {["7", "15", "30", "60", "90", "180"].map((days) => (
                                        <option key={days} value={days}>{days} days</option>
                                    ))}
                                </select>
                            </label>
                            <button className="od-btn od-btn-grey" onClick={loadReady}>⟳ Refresh</button>
                        </div>

                        {readyError && <div className="od-error">{readyError}</div>}

                        <div className="od-table-wrap">
                            <table className="od-table">
                                <thead>
                                    <tr>
                                        <th>Source</th>
                                        <th>Party</th>
                                        <th>PO / Quotation</th>
                                        <th>Executive</th>
                                        <th className="od-num">Items</th>
                                        <th className="od-num">Value</th>
                                        <th></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {readyLoading && <tr><td colSpan="7" className="od-empty">Loading Customer POs and quotations...</td></tr>}
                                    {!readyLoading && ready.length === 0 && (
                                        <tr><td colSpan="7" className="od-empty">Nothing waiting. All POs and quotations in this period are passed or billed.</td></tr>
                                    )}
                                    {!readyLoading && ready.map((group) => (
                                        <tr key={group.key}>
                                            <td><span className={`od-source od-source-${group.origin === "CustomerPO" ? "po" : "quotation"}`}>{SOURCE_LABEL[group.origin]}</span></td>
                                            <td>
                                                <b>{group.party}</b>
                                                {group.phone && <div className="od-small od-muted">{group.phone}</div>}
                                                {group.remarks && <div className="od-small od-muted">{group.remarks}</div>}
                                            </td>
                                            <td className="od-small">
                                                <div className="od-nowrap"><b>{group.ref_no}</b> · {formatDate(group.date)}</div>
                                                <RefLines label="Qtn" value={group.quotation_nos} />
                                            </td>
                                            <td className="od-small">{group.executive || "-"}</td>
                                            <td className="od-num">{group.items.length}</td>
                                            <td className="od-num">{formatAmount(group.amount)}</td>
                                            <td>
                                                {group.items.length > 0 ? (
                                                    <button className="od-btn od-btn-green od-btn-sm" onClick={() => setPassGroup(group)}>
                                                        ✔ Pass for Checking
                                                    </button>
                                                ) : (
                                                    <Link to="/customerpo" className="od-small" title="No items found. Link the quotation number on the Customer PO page.">
                                                        {group.quotation_nos.length ? "Quotation not found in Tally" : "Link quotation in Customer PO"}
                                                    </Link>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}

                {/* ================= ORDERS ================= */}

                {(!user.canAssign || tab === "orders") && (
                    <>
                        <div className="od-toolbar">
                            <input
                                className="od-search"
                                type="search"
                                placeholder="Search OTD no, party, quotation / PO, item..."
                                value={orderSearch}
                                onChange={(event) => setOrderSearch(event.target.value)}
                            />
                            <div className="od-chips">
                                {STATUS_FILTERS.map((filter) => (
                                    <button
                                        key={filter.value}
                                        className={`od-chip ${statusFilter === filter.value ? "active" : ""}`}
                                        onClick={() => setStatusFilter(filter.value)}
                                    >
                                        {filter.label} ({filter.value === "Assigned"
                                            ? (orderCounts.Assigned || 0) + (orderCounts.New || 0)
                                            : orderCounts[filter.value] || 0})
                                    </button>
                                ))}
                            </div>
                            {user.canAssign && (
                                <select value={salesmanFilter} onChange={(event) => setSalesmanFilter(event.target.value)}>
                                    <option value="">All salesmen</option>
                                    {salesmanOptions.map((name) => <option key={name} value={name}>{name}</option>)}
                                </select>
                            )}
                            <button className="od-btn od-btn-grey" onClick={loadOrders}>⟳ Refresh</button>
                        </div>

                        {ordersError && <div className="od-error">{ordersError}</div>}

                        <div className="od-table-wrap">
                            <table className="od-table od-table-click">
                                <thead>
                                    <tr>
                                        <th>OTD No.</th>
                                        <th>Party</th>
                                        <th>Quotation / PO</th>
                                        <th>Salesman</th>
                                        <th>Checked</th>
                                        <th>Age</th>
                                        <th>Status</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {(ordersLoading || !user.loaded) && <tr><td colSpan="7" className="od-empty">Loading...</td></tr>}
                                    {!ordersLoading && user.loaded && filteredOrders.length === 0 && (
                                        <tr><td colSpan="7" className="od-empty">No orders.</td></tr>
                                    )}
                                    {!ordersLoading && filteredOrders.map((order) => {
                                        const checked = order.items.filter((item) => item.is_available && item.is_correct).length;
                                        const age = daysOld(order.created_at);
                                        const late = OPEN.includes(order.status) && age >= 2;
                                        return (
                                            <tr key={order.id} onClick={() => setOpenOrderId(order.id)} title="Open to check items">
                                                <td className="od-nowrap"><b>{order.order_no}</b><div className="od-small od-muted">{formatDate(order.created_at)}</div></td>
                                                <td>
                                                    <b>{order.customer_name}</b>
                                                    {order.customer_phone && <div className="od-small od-muted">{order.customer_phone}</div>}
                                                </td>
                                                <td className="od-small">
                                                    <span className={`od-source od-source-${order.source_type === "PO" ? "po" : "quotation"}`}>{order.source_type}</span>
                                                    <div><b>{order.ref_no || "-"}</b></div>
                                                    {order.ref_date && <div className="od-muted">{formatDate(order.ref_date)}</div>}
                                                </td>
                                                <td>{order.assigned_to || <span className="od-muted">Not assigned</span>}</td>
                                                <td style={{ minWidth: 110 }}>
                                                    <div className="od-progress"><div style={{ width: `${order.items.length ? (checked / order.items.length) * 100 : 0}%` }} /></div>
                                                    <div className="od-small od-muted">{checked} / {order.items.length} items</div>
                                                </td>
                                                <td className={`od-nowrap ${late ? "od-overdue" : ""}`}>{OPEN.includes(order.status) ? `${age} day${age === 1 ? "" : "s"}` : "-"}</td>
                                                <td>
                                                    <VStatus status={order.status} />
                                                    {order.status === "Billed" && order.invoice_no && <div className="od-small od-muted">Inv {order.invoice_no}</div>}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
            </div>

            {passGroup && (
                <PassModal
                    group={passGroup}
                    salesmen={salesmen}
                    userName={user.name}
                    onClose={() => setPassGroup(null)}
                    onSaved={(text) => {
                        setPassGroup(null);
                        setMessage(text);
                        setTab("orders");
                        loadOrders();
                    }}
                />
            )}

            {openOrderId && orders.find((o) => o.id === openOrderId) && (
                <VerifyModal
                    key={openOrderId}
                    order={orders.find((o) => o.id === openOrderId)}
                    user={user}
                    salesmen={salesmen}
                    onClose={() => setOpenOrderId(null)}
                    onChanged={async (text, closeModal) => {
                        if (text) setMessage(text);
                        if (closeModal) setOpenOrderId(null);
                        await loadOrders();
                    }}
                />
            )}
        </>
    );
}

/* =========================================================
   PASS FOR CHECKING: pick the salesman
========================================================= */

function PassModal({ group, salesmen, userName, onClose, onSaved }) {
    const [assignedTo, setAssignedTo] = useState("");
    const [note, setNote] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");

    const submit = async (event) => {
        event.preventDefault();
        if (!assignedTo) return setError("Select the salesman who will check this order.");

        const notes = [
            group.quotation_nos.length ? `Quotation: ${group.quotation_nos.join(", ")}` : "",
            group.executive ? `Executive: ${group.executive}` : "",
            group.remarks ? `PO remarks: ${group.remarks}` : "",
            note.trim()
        ].filter(Boolean).join("\n");

        try {
            setSaving(true);
            setError("");
            const result = await ovPost({
                action: "create",
                source_origin: group.origin,
                source_id: group.source_id,
                source_files: group.files,
                ref_no: group.ref_no,
                ref_date: String(group.date || "").slice(0, 10),
                customer_name: group.party,
                customer_phone: group.phone,
                customer_address: group.address,
                notes,
                assigned_to: assignedTo,
                items: group.items,
                user: userName
            });
            onSaved(result.message);
        } catch (err) {
            setError(err.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="od-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
            <form className="od-modal od-modal-wide" onSubmit={submit}>
                <div className="od-modal-header">
                    <div>
                        <h2>Pass for Checking</h2>
                        <p>{group.party}</p>
                    </div>
                    <button type="button" className="od-close" onClick={onClose} aria-label="Close">×</button>
                </div>

                <div className="od-modal-body">
                    <div className="od-info-grid">
                        <div><span>{group.origin === "CustomerPO" ? "PO No." : "Quotation No."}</span><b>{group.ref_no} · {formatDate(group.date)}</b></div>
                        {group.quotation_nos.length > 0 && <div><span>Quotation No.</span><b><RefLines value={group.quotation_nos} /></b></div>}
                        {group.phone && <div><span>Phone</span><b>{group.phone}</b></div>}
                        {group.executive && <div><span>Executive</span><b>{group.executive}</b></div>}
                        <div><span>Value</span><b>{formatAmount(group.amount)}</b></div>
                    </div>

                    {group.files.length > 0 && (
                        <div className="od-field">
                            <label className="od-label">Customer PO copy</label>
                            <Attachments files={group.files} />
                        </div>
                    )}

                    <label className="od-label">Items to check ({group.items.length})</label>
                    <table className="od-item-list">
                        <thead>
                            <tr><th className="od-item-no">#</th><th>Item</th><th className="od-item-qty">Qty</th><th className="od-item-unit">Unit</th></tr>
                        </thead>
                        <tbody>
                            {group.items.map((item, index) => (
                                <tr key={`${item.item_name}-${index}`}>
                                    <td className="od-item-no">{index + 1}</td>
                                    <td>{item.item_name}{item.description && <div className="od-small od-muted">{item.description}</div>}</td>
                                    <td className="od-item-qty">{formatQty(item.qty)}</td>
                                    <td className="od-item-unit">{item.unit || "-"}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>

                    <div className="od-form-row" style={{ marginTop: 12 }}>
                        <div className="od-field">
                            <label className="od-label">Salesman to check *</label>
                            <SalesmanSelect value={assignedTo} onChange={setAssignedTo} salesmen={salesmen} />
                        </div>
                    </div>

                    <div className="od-field">
                        <label className="od-label">Note for the salesman</label>
                        <textarea rows="2" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Brand asked, urgency, site contact..." />
                    </div>

                    {error && <div className="od-error">{error}</div>}
                </div>

                <div className="od-modal-footer">
                    <button type="button" className="od-btn od-btn-grey" onClick={onClose}>Cancel</button>
                    <button type="submit" className="od-btn od-btn-green" disabled={saving}>
                        {saving ? "Passing..." : "Pass for Checking"}
                    </button>
                </div>
            </form>
        </div>
    );
}

/* =========================================================
   ORDER DETAIL: check items, verify / hold, bill, history
========================================================= */

function Toggle({ value, options, onChange }) {
    return (
        <div className="ov-toggle">
            {options.map((option) => (
                <button
                    type="button"
                    key={option}
                    className={`${value === option ? "on" : ""} v-${option.toLowerCase()}`}
                    onClick={() => onChange(value === option ? "" : option)}
                >
                    {option}
                </button>
            ))}
        </div>
    );
}

function Answer({ value }) {
    if (!value) return <span className="od-muted">-</span>;
    return <span className={`ov-answer v-${value.toLowerCase()}`}>{value}</span>;
}

function VerifyModal({ order, user, salesmen, onClose, onChanged }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [stock, setStock] = useState({});
    const [stockLoading, setStockLoading] = useState(false);
    const [checks, setChecks] = useState(() =>
        Object.fromEntries(order.items.map((item) => [item.id, {
            is_available: item.is_available || "",
            is_correct: item.is_correct || "",
            remark: item.remark || ""
        }]))
    );
    const [holdRemark, setHoldRemark] = useState(order.status === "On Hold" ? order.verification_remark || "" : "");
    const [reassignTo, setReassignTo] = useState(order.assigned_to || "");
    const [bill, setBill] = useState({ invoice_no: "", invoice_date: todayKey() });
    const [cancelRemark, setCancelRemark] = useState("");
    const [cancelling, setCancelling] = useState(false);

    const isMine = String(order.assigned_to || "").trim().toLowerCase() === String(user.name || "").trim().toLowerCase();
    const canVerify = ["Assigned", "On Hold"].includes(order.status) && (isMine || user.canAssign);
    const canReassign = user.canAssign && ["New", "Assigned", "On Hold"].includes(order.status);
    const canBill = user.canAssign && order.status === "Verified";
    const canCancel = user.canAssign && OPEN.includes(order.status);

    const loadStock = async () => {
        try {
            setStockLoading(true);
            const result = await ovPost({ action: "stock", names: order.items.map((item) => item.item_name) });
            setStock(result.data || {});
        } catch (err) {
            setError(`Stock check failed: ${err.message}`);
        } finally {
            setStockLoading(false);
        }
    };

    useEffect(() => {
        loadStock();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [order.id]);

    const run = async (body, successClose = false) => {
        try {
            setBusy(true);
            setError("");
            const result = await ovPost({ ...body, id: order.id, user: user.name });
            await onChanged(result.message, successClose);
        } catch (err) {
            setError(err.message);
        } finally {
            setBusy(false);
        }
    };

    const setCheck = (id, key, value) => setChecks((previous) => ({ ...previous, [id]: { ...previous[id], [key]: value } }));

    const stockOf = (item) => stock[String(item.item_name || "").trim().toLowerCase()];

    const fillFromStock = () => {
        setChecks((previous) => {
            const next = { ...previous };
            order.items.forEach((item) => {
                const s = stockOf(item);
                const available = !s ? "No" : s.total >= Number(item.qty) ? "Yes" : s.total > 0 ? "Partial" : "No";
                next[item.id] = { ...next[item.id], is_available: available };
            });
            return next;
        });
    };

    const checkedCount = order.items.filter((item) => checks[item.id]?.is_available && checks[item.id]?.is_correct).length;
    const allOk = order.items.length > 0 && order.items.every((item) => checks[item.id]?.is_available === "Yes" && checks[item.id]?.is_correct === "Yes");
    const problemCount = order.items.filter((item) => checks[item.id]?.is_available === "No" || checks[item.id]?.is_available === "Partial" || checks[item.id]?.is_correct === "No").length;

    const verifyBody = (result) => ({
        action: "verify",
        result,
        remark: result === "On Hold" ? holdRemark : "",
        items: order.items.map((item) => ({ id: item.id, ...checks[item.id] }))
    });

    const value = order.items.reduce((sum, item) => sum + Number(item.qty) * Number(item.rate), 0);

    return (
        <div className="od-overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
            <div className="od-modal od-modal-wide">
                <div className="od-modal-header">
                    <div>
                        <h2>{order.order_no} · {order.customer_name}</h2>
                        <p><VStatus status={order.status} /> {order.source_type} {order.ref_no}</p>
                    </div>
                    <button type="button" className="od-close" onClick={onClose} aria-label="Close">×</button>
                </div>

                <div className="od-modal-body">
                    <div className="od-info-grid">
                        <div><span>{order.source_type === "PO" ? "PO No." : "Quotation No."}</span><b>{order.ref_no || "-"}{order.ref_date ? ` · ${formatDate(order.ref_date)}` : ""}</b></div>
                        <div><span>Salesman</span><b>{order.assigned_to || "-"}</b></div>
                        <div><span>Passed</span><b>{formatDate(order.assigned_at || order.created_at)}{order.assigned_by ? ` by ${order.assigned_by}` : ""}</b></div>
                        {order.customer_phone && <div><span>Phone</span><b>{order.customer_phone}</b></div>}
                        {order.customer_address && <div><span>Address</span><b>{order.customer_address}</b></div>}
                        {value > 0 && <div><span>Value (before tax)</span><b>{formatAmount(value)}</b></div>}
                        {order.invoice_no && <div><span>Invoice</span><b>{order.invoice_no} · {formatDate(order.invoice_date)}</b></div>}
                        {(order.source_files || []).length > 0 && (
                            <div><span>Customer PO copy</span><b><Attachments files={order.source_files} /></b></div>
                        )}
                    </div>

                    {order.notes && <div className="od-note" style={{ whiteSpace: "pre-line" }}>📝 {order.notes}</div>}
                    {order.status === "On Hold" && order.verification_remark && (
                        <div className="od-error">On hold: {order.verification_remark}{order.verified_by ? ` — ${order.verified_by}` : ""}</div>
                    )}
                    {order.status === "Cancelled" && <div className="od-error">Cancelled: {order.cancel_remark}</div>}

                    {/* ITEMS */}
                    <div className="ov-section-head">
                        <h3 className="od-section-title">{canVerify ? "Check every item" : "Items"}</h3>
                        <div className="od-actions">
                            {canVerify && <button className="od-btn od-btn-blue od-btn-sm" onClick={fillFromStock} disabled={stockLoading}>Fill availability from stock</button>}
                            <button className="od-btn od-btn-grey od-btn-sm" onClick={loadStock} disabled={stockLoading}>{stockLoading ? "Checking..." : "⟳ Stock"}</button>
                        </div>
                    </div>
                    {canVerify && (
                        <div className="od-note">
                            For each item confirm it is <b>available with us</b> and it is <b>exactly the item the customer asked for</b> (brand, model, size, rating, colour). Compare with the customer's copy.
                        </div>
                    )}

                    <div className="od-table-wrap">
                        <table className="od-table ov-items">
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>Item</th>
                                    <th className="od-num">Qty</th>
                                    <th className="od-num">In stock</th>
                                    <th>Available?</th>
                                    <th>Correct item?</th>
                                    <th>Remark</th>
                                </tr>
                            </thead>
                            <tbody>
                                {order.items.map((item, index) => {
                                    const s = stockOf(item);
                                    const c = checks[item.id] || {};
                                    const short = s && s.total < Number(item.qty);
                                    const rowClass = c.is_available === "No" || c.is_correct === "No" ? "ov-bad" : c.is_available === "Partial" ? "ov-partial" : "";
                                    return (
                                        <tr key={item.id} className={rowClass}>
                                            <td>{index + 1}</td>
                                            <td>
                                                <b>{item.item_name}</b>
                                                {item.description && <div className="od-small od-muted">{item.description}</div>}
                                            </td>
                                            <td className="od-num od-nowrap">{formatQty(item.qty)} {item.unit}</td>
                                            <td
                                                className={`od-num od-nowrap ${!s ? "od-muted" : short ? "od-overdue" : "ov-ok"}`}
                                                title={s ? Object.entries(s.godowns).map(([godown, qty]) => `${godown}: ${qty}`).join(", ") : "Not found in Tally stock list"}
                                            >
                                                {stockLoading ? "..." : s ? formatQty(s.total) : "Not found"}
                                            </td>
                                            <td>{canVerify ? <Toggle value={c.is_available} options={["Yes", "Partial", "No"]} onChange={(v) => setCheck(item.id, "is_available", v)} /> : <Answer value={item.is_available} />}</td>
                                            <td>{canVerify ? <Toggle value={c.is_correct} options={["Yes", "No"]} onChange={(v) => setCheck(item.id, "is_correct", v)} /> : <Answer value={item.is_correct} />}</td>
                                            <td>
                                                {canVerify ? (
                                                    <input
                                                        className="ov-remark"
                                                        value={c.remark}
                                                        placeholder={c.is_correct === "No" ? "What does the customer want?" : c.is_available && c.is_available !== "Yes" ? "Expected date / alternative" : ""}
                                                        onChange={(event) => setCheck(item.id, "remark", event.target.value)}
                                                    />
                                                ) : (item.remark || <span className="od-muted">-</span>)}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    {/* VERIFY */}
                    {canVerify && (
                        <div className="od-deliver-box">
                            <div className={`ov-verdict ${allOk ? "ok" : problemCount ? "bad" : ""}`}>
                                {allOk
                                    ? "✔ All items available and correct — ready for billing."
                                    : problemCount
                                        ? `${problemCount} item${problemCount === 1 ? "" : "s"} with a problem. Write the problem and put the order on hold.`
                                        : `${checkedCount} of ${order.items.length} items checked.`}
                            </div>
                            <div className="od-field">
                                <label className="od-label">Problem found (needed for On Hold)</label>
                                <textarea rows="2" value={holdRemark} onChange={(event) => setHoldRemark(event.target.value)} placeholder="e.g. 2 items out of stock, customer wants 32A MCB instead of 16A..." />
                            </div>
                            <div className="od-actions" style={{ justifyContent: "flex-end" }}>
                                <button className="od-btn od-btn-grey" disabled={busy} onClick={() => run(verifyBody("Save"))}>Save checks</button>
                                <button className="od-btn od-btn-red" disabled={busy || !holdRemark.trim()} onClick={() => run(verifyBody("On Hold"))}>Put On Hold</button>
                                <button className="od-btn od-btn-green" disabled={busy || !allOk} onClick={() => run(verifyBody("Verified"))}>✔ Verified — Send for Billing</button>
                            </div>
                        </div>
                    )}

                    {/* BILL */}
                    {canBill && (
                        <div className="od-deliver-box">
                            <div className="od-deliver-title">Enter bill</div>
                            <div className="od-small od-muted" style={{ marginBottom: 8 }}>
                                Verified by {order.verified_by || "-"} on {formatDate(order.verified_at)}. Make the invoice in Tally and enter it here.
                            </div>
                            <div className="od-form-row">
                                <div className="od-field">
                                    <label className="od-label">Invoice number</label>
                                    <input value={bill.invoice_no} onChange={(event) => setBill({ ...bill, invoice_no: event.target.value })} />
                                </div>
                                <div className="od-field">
                                    <label className="od-label">Invoice date</label>
                                    <input type="date" value={bill.invoice_date} onChange={(event) => setBill({ ...bill, invoice_date: event.target.value })} />
                                </div>
                            </div>
                            <div style={{ textAlign: "right" }}>
                                <button className="od-btn od-btn-green" disabled={busy || !bill.invoice_no.trim()} onClick={() => run({ action: "bill", ...bill })}>
                                    Mark as Billed
                                </button>
                            </div>
                        </div>
                    )}

                    {order.status === "Billed" && (
                        <div className="od-success">
                            Billed (invoice {order.invoice_no}). Next: pass it to a salesman in <Link to="/ordertodespatch">Order To Despatch</Link>.
                        </div>
                    )}

                    {error && <div className="od-error">{error}</div>}

                    {/* HISTORY */}
                    <h3 className="od-section-title">History</h3>
                    {(order.history || []).length === 0 && <div className="od-muted">No history.</div>}
                    {[...(order.history || [])].reverse().map((entry, index) => (
                        <div key={index} className="od-entry">
                            <div className="od-entry-head">
                                <b>{formatDate(entry.at)}</b>
                                <span className="od-muted"> · {String(entry.at || "").slice(11, 16)} · by {entry.by || "-"}</span>
                            </div>
                            <div className="od-small">{entry.text}</div>
                        </div>
                    ))}

                    {/* ASSIGNER TOOLS */}
                    {(canReassign || canCancel) && (
                        <div className="od-admin-box">
                            {canReassign && (
                                <>
                                    <h3 className="od-section-title">Assign</h3>
                                    <div className="od-form-row">
                                        <div className="od-field">
                                            <label className="od-label">Salesman</label>
                                            <SalesmanSelect value={reassignTo} onChange={setReassignTo} salesmen={salesmen} />
                                        </div>
                                    </div>
                                    <div className="od-actions">
                                        <button
                                            className="od-btn od-btn-blue od-btn-sm"
                                            disabled={busy || !reassignTo || reassignTo === order.assigned_to}
                                            onClick={() => run({ action: "assign", assigned_to: reassignTo })}
                                        >
                                            Save assignment
                                        </button>
                                    </div>
                                </>
                            )}
                            {canCancel && (
                                <div className="od-actions" style={{ marginTop: 10 }}>
                                    {!cancelling ? (
                                        <button className="od-btn od-btn-red od-btn-sm" onClick={() => setCancelling(true)}>Cancel order</button>
                                    ) : (
                                        <>
                                            <input className="ov-remark" placeholder="Reason for cancelling" value={cancelRemark} onChange={(event) => setCancelRemark(event.target.value)} />
                                            <button className="od-btn od-btn-red od-btn-sm" disabled={busy || !cancelRemark.trim()} onClick={() => run({ action: "cancel", remark: cancelRemark }, true)}>Confirm cancel</button>
                                            <button className="od-btn od-btn-grey od-btn-sm" onClick={() => setCancelling(false)}>Keep</button>
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <div className="od-modal-footer">
                    <button className="od-btn od-btn-grey" onClick={onClose}>Close</button>
                </div>
            </div>
        </div>
    );
}

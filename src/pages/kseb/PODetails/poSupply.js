/* =====================================================
   PO SUPPLY: shared helpers for the PO Details page and
   the supply reminder popup (components/PoSupplyAlert.jsx).
   Server side: serverphp/po_supply.php
===================================================== */

import { apiFetch } from "../../../api/apiClient";
import { auth } from "../../../components/firebase";
import { loadUserName } from "../tenderEnquiry";

export const SUPPLY_API = "/serverphp/po_supply.php";

const post = async (body) => {
    const res = await apiFetch(SUPPLY_API, { method: "POST", body: JSON.stringify(body) });
    const json = await res.json();
    if (!json.success) throw new Error(json.message || "Server error");
    return json;
};

export const fetchDueSupplies = async () => {
    const res = await apiFetch(`${SUPPLY_API}?action=due`);
    const json = await res.json();
    if (json.success === false) throw new Error(json.message || "Server error");
    return json.rows || [];
};

export const saveSupplyDate = (id, supply_date, supply_date_text = "", supply_date_source = "manual") =>
    post({ action: "set_date", id, supply_date, supply_date_text, supply_date_source });

export const markSupplyDone = async (id, done = true) =>
    post({ action: "mark_done", id, done, done_by: await currentUserName() });

/* status: "auto" (follows billing) | "partial" | "done" */
export const setSupplyStatus = async (id, status, note) =>
    post({ action: "set_status", id, status, note, by: await currentUserName() });

export const savePoAmount = (id, po_amount) => post({ action: "set_amount", id, po_amount });

/* Balance supplied later: entry_type "DC" | "Invoice" */
export const addSupplyEntry = async (id, entry) =>
    post({ action: "add_entry", id, ...entry, by: await currentUserName() });

export const deleteSupplyEntry = (entry_id) => post({ action: "delete_entry", entry_id });

export const rupees = (value) => {
    const n = Number(value);
    if (value === null || value === undefined || value === "" || isNaN(n)) return "";
    return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
};


/* ---------- current user ---------- */

let userNameCache = { uid: "", name: "" };

export const currentUserName = async () => {
    const user = auth.currentUser;
    if (!user) return "";
    if (userNameCache.uid !== user.uid) {
        userNameCache = { uid: user.uid, name: await loadUserName(user) };
    }
    return userNameCache.name;
};

/* ---------- dates ---------- */

const cleanIso = (value) => {
    const v = String(value || "").slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(v) && !v.startsWith("0000") ? v : "";
};

// "2027-01-15" -> "15-01-2027"
export const dmy = (value) => {
    const v = cleanIso(value);
    return v ? v.split("-").reverse().join("-") : "";
};

const todayIso = () => {
    const t = new Date();
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
};

const daysBetween = (fromIso, toIso) =>
    Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86400000);

/* Supply date written in the PO */
export const supplyDueDate = (po) => cleanIso(po.supply_date);

/* Due label from the supply date */
const dueInfo = (po) => {
    const due = supplyDueDate(po);
    if (!due) return { days: null, dueLabel: "", alertDue: false };
    const days = daysBetween(todayIso(), due);
    const dueLabel =
        days < 0 ? `Overdue ${-days} day${days !== -1 ? "s" : ""}`
            : days === 0 ? "Due today"
                : days === 1 ? "Due tomorrow"
                    : `${days} days left`;
    return { days, dueLabel, alertDue: days <= 1 };
};

/**
 * Supply state of a PO row (supply_state comes from get_po.php / po_supply.php:
 * billed for the whole PO amount = supplied, billed for less = partial,
 * or as set by hand).
 *   key: "done" | "partial" | "overdue" | "today" | "tomorrow" | "soon" | "pending" | "none"
 *   alert: true when the special user should be reminded (tomorrow / today / overdue)
 */
export const supplyState = (po) => {
    const state = po.supply_state || (po.supply_status === "done" ? "supplied" : po.supply_status === "partial" ? "partial" : "pending");
    const { days, dueLabel, alertDue } = dueInfo(po);

    if (state === "supplied") {
        const billed = po.supply_state_reason === "billed";
        return { key: "done", label: billed ? "Supplied (billed)" : "Supplied", color: "#166534", bg: "#dcfce7", alert: false, days, dueLabel: "" };
    }

    if (state === "partial") {
        return { key: "partial", label: "Partially supplied", color: "#7c2d12", bg: "#fed7aa", alert: alertDue, days, dueLabel };
    }

    if (days === null) return { key: "none", label: "", color: "#6b7280", bg: "transparent", alert: false, days: null, dueLabel: "" };
    if (days < 0) return { key: "overdue", label: dueLabel, color: "#991b1b", bg: "#fee2e2", alert: true, days, dueLabel };
    if (days === 0) return { key: "today", label: dueLabel, color: "#9a3412", bg: "#ffedd5", alert: true, days, dueLabel };
    if (days === 1) return { key: "tomorrow", label: dueLabel, color: "#92400e", bg: "#fef3c7", alert: true, days, dueLabel };
    if (days <= 7) return { key: "soon", label: dueLabel, color: "#1e40af", bg: "#dbeafe", alert: false, days, dueLabel };
    return { key: "pending", label: dueLabel, color: "#374151", bg: "#f3f4f6", alert: false, days, dueLabel };
};

import React, { useEffect, useState } from "react";
import {
    addSupplyEntry,
    deleteSupplyEntry,
    dmy,
    rupees,
    savePoAmount,
    setSupplyStatus,
    supplyState,
} from "./poSupply";

/*
 * Supply details of one PO (PO Details page and the supply reminder popup).
 *
 *  - Status: "Auto" follows billing (billed for the whole PO amount =
 *    supplied, billed for less = partially supplied). "Partially supplied"
 *    is for POs where every item is billed but only part was delivered.
 *    "Supplied" stops the reminder.
 *  - Note about the supply.
 *  - Balance supplied later: one entry per DC or invoice.
 *
 * po: the PO row as the page has it now (get_po.php / po_supply.php due)
 * onChanged: reload the rows after a change
 */

const today = () => {
    const t = new Date();
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
};

const emptyEntry = () => ({ entry_type: "DC", doc_number: "", entry_date: today(), amount: "", note: "" });

export default function SupplyDetailsModal({ po, onClose, onChanged, canEdit = true }) {
    const manual = po.supply_status === "done" ? "done" : po.supply_status === "partial" ? "partial" : "auto";

    const [status, setStatus] = useState(manual);
    const [note, setNote] = useState(po.supply_note || "");
    const [amount, setAmount] = useState(po.po_amount ? String(Number(po.po_amount)) : "");
    const [entry, setEntry] = useState(emptyEntry());
    const [busy, setBusy] = useState("");

    // New data after a reload (same PO)
    useEffect(() => {
        setAmount(po.po_amount ? String(Number(po.po_amount)) : "");
    }, [po.po_amount]);

    const st = supplyState(po);
    const entries = po.supply_entries || [];
    const billed = Number(po.supply_billed_amount || 0);
    const invoices = Array.isArray(po.invoices) && po.invoices.length
        ? po.invoices
        : po.invoice_number && billed
            ? [{ number: po.invoice_number, date: po.invoice_date, amount: billed }]
            : [];

    const run = async (tag, fn) => {
        setBusy(tag);
        try {
            await fn();
            await onChanged?.();
        } catch (err) {
            alert(err.message);
        } finally {
            setBusy("");
        }
    };

    const saveStatus = () =>
        run("status", async () => {
            if (status === "partial" && !note.trim() && !window.confirm("Save Partially supplied without a note?")) {
                throw new Error("Add a note: what is supplied and what is balance.");
            }
            await setSupplyStatus(po.id, status, note);
        });

    const saveAmount = () => run("amount", () => savePoAmount(po.id, amount));

    const addEntry = () =>
        run("entry", async () => {
            if (!entry.doc_number.trim() && !entry.note.trim()) {
                throw new Error(`Enter the ${entry.entry_type} number or a note.`);
            }
            await addSupplyEntry(po.id, entry);
            setEntry(emptyEntry());
        });

    const removeEntry = (e) => {
        if (!window.confirm(`Delete ${e.entry_type} ${e.doc_number || ""}?`)) return;
        run(`del${e.id}`, () => deleteSupplyEntry(e.id));
    };

    const input = "w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400";
    const label = "block text-xs font-bold text-gray-600 mb-1";
    const btn = "text-white px-4 py-2 rounded-lg text-sm font-bold disabled:opacity-60";

    const statusOptions = [
        ["auto", "Auto (from billing)", "Billed for the whole PO amount = supplied, billed for less = partially supplied"],
        ["partial", "Partially supplied", "e.g. every item billed but only part delivered - add a note"],
        ["done", "Supplied", "Everything delivered - the reminder stops"],
    ];

    return (
        <div className="fixed inset-0 z-[999999] bg-black/50 flex items-center justify-center p-3">
            <div className="bg-white w-full max-w-3xl rounded-2xl shadow-2xl max-h-[92vh] flex flex-col overflow-hidden">
                <div className="bg-blue-800 text-white px-5 py-4 flex justify-between items-start gap-3">
                    <div>
                        <h3 className="text-lg font-bold">Supply details · PO {po.po_number}</h3>
                        <p className="text-sm text-blue-100">
                            {po.area_name}
                            {po.supply_date ? ` · Last date of supply ${dmy(po.supply_date)}` : ""}
                        </p>
                    </div>
                    {st.label && (
                        <span className="text-xs font-bold rounded-full px-3 py-1 whitespace-nowrap" style={{ background: st.bg, color: st.color }}>
                            {st.label}
                        </span>
                    )}
                </div>

                <div className="p-5 overflow-y-auto space-y-5">
                    {/* ---------- amounts ---------- */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div className="bg-gray-50 rounded-xl p-3">
                            <div className="text-xs text-gray-500">PO amount</div>
                            <div className="font-bold">{rupees(po.po_amount) || "-"}</div>
                        </div>
                        <div className="bg-gray-50 rounded-xl p-3">
                            <div className="text-xs text-gray-500">Billed{po.invoice_source === "tally" ? " (Tally)" : ""}</div>
                            <div className="font-bold">{billed ? rupees(billed) : "Not billed"}</div>
                        </div>
                        <div className="bg-gray-50 rounded-xl p-3">
                            <div className="text-xs text-gray-500">Supplied (billed + entries)</div>
                            <div className="font-bold">{rupees(po.supply_supplied_amount) || "₹0"}</div>
                        </div>
                        <div className="bg-gray-50 rounded-xl p-3">
                            <div className="text-xs text-gray-500">Balance</div>
                            <div className="font-bold" style={{ color: Number(po.supply_balance_amount) > 0 ? "#b91c1c" : "#166534" }}>
                                {po.supply_balance_amount === null || po.supply_balance_amount === undefined
                                    ? "Enter PO amount"
                                    : rupees(po.supply_balance_amount)}
                            </div>
                        </div>
                    </div>

                    {canEdit && (
                        <div className="flex items-end gap-2 flex-wrap">
                            <div>
                                <label className={label}>PO amount (incl. tax)</label>
                                <input type="number" className={input} style={{ width: 200 }} value={amount} onChange={(e) => setAmount(e.target.value)} />
                            </div>
                            <button type="button" className={`${btn} bg-gray-700 hover:bg-gray-800`} disabled={!!busy} onClick={saveAmount}>
                                {busy === "amount" ? "Saving..." : "Save amount"}
                            </button>
                        </div>
                    )}

                    {invoices.length > 0 && (
                        <div>
                            <h4 className="font-bold text-gray-800 mb-1">Invoices billed against this PO</h4>
                            <ul className="text-sm text-gray-700 list-disc ml-5">
                                {invoices.map((i) => (
                                    <li key={i.number}>
                                        {i.number}
                                        {i.date ? ` · ${dmy(i.date)}` : ""}
                                        {i.amount ? ` · ${rupees(i.amount)}` : ""}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {/* ---------- status + note ---------- */}
                    <div>
                        <h4 className="font-bold text-gray-800 mb-2">Supply status</h4>
                        <div className="space-y-2">
                            {statusOptions.map(([value, title, help]) => (
                                <label
                                    key={value}
                                    className={`flex gap-2 items-start border rounded-xl p-3 cursor-pointer ${status === value ? "border-blue-500 bg-blue-50" : "border-gray-200"}`}
                                >
                                    <input type="radio" name="supply_status" value={value} checked={status === value} disabled={!canEdit} onChange={() => setStatus(value)} className="mt-1 shrink-0" style={{ width: 16, height: 16, margin: "4px 0 0" }} />
                                    <span>
                                        <span className="font-bold text-sm">{title}</span>
                                        <span className="block text-xs text-gray-500">{help}</span>
                                    </span>
                                </label>
                            ))}
                        </div>
                        <div className="mt-3">
                            <label className={label}>Note</label>
                            <textarea
                                className={input}
                                rows={3}
                                value={note}
                                disabled={!canEdit}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder="e.g. All items billed. 60 of 100 m cable delivered, balance 40 m pending."
                            />
                        </div>
                        {po.supply_done_by && manual !== "auto" && (
                            <p className="text-xs text-gray-500 mt-1">
                                Last set by {po.supply_done_by}
                                {po.supply_done_at ? ` on ${dmy(po.supply_done_at)}` : ""}
                            </p>
                        )}
                        {canEdit && (
                            <button type="button" className={`${btn} bg-blue-700 hover:bg-blue-800 mt-2`} disabled={!!busy} onClick={saveStatus}>
                                {busy === "status" ? "Saving..." : "Save status & note"}
                            </button>
                        )}
                    </div>

                    {/* ---------- balance supply entries ---------- */}
                    <div>
                        <h4 className="font-bold text-gray-800 mb-2">Balance supplied (DC / Invoice)</h4>
                        {entries.length === 0 ? (
                            <p className="text-sm text-gray-500">No balance supply entered yet.</p>
                        ) : (
                            <div className="space-y-2">
                                {entries.map((e) => (
                                    <div key={e.id} className="border border-gray-200 rounded-xl px-3 py-2 flex justify-between gap-3 items-start">
                                        <div className="text-sm min-w-0">
                                            <div>
                                                <span className={`text-xs font-bold text-white rounded px-2 py-0.5 mr-2 ${e.entry_type === "DC" ? "bg-purple-700" : "bg-teal-700"}`}>
                                                    {e.entry_type}
                                                </span>
                                                <b>{e.doc_number || "-"}</b>
                                                {e.entry_date ? ` · ${dmy(e.entry_date)}` : ""}
                                                {e.amount ? ` · ${rupees(e.amount)}` : ""}
                                            </div>
                                            {e.note && <div className="text-gray-700 mt-1 break-words">{e.note}</div>}
                                            {e.created_by && <div className="text-xs text-gray-400 mt-0.5">by {e.created_by}</div>}
                                        </div>
                                        {canEdit && (
                                            <button
                                                type="button"
                                                className="text-red-600 text-xs font-bold shrink-0"
                                                disabled={!!busy}
                                                onClick={() => removeEntry(e)}
                                            >
                                                Delete
                                            </button>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}

                        {canEdit && (
                            <div className="mt-3 border rounded-xl p-3 bg-gray-50">
                                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                                    <div>
                                        <label className={label}>Through</label>
                                        <select className={input} value={entry.entry_type} onChange={(e) => setEntry({ ...entry, entry_type: e.target.value })}>
                                            <option value="DC">DC (Delivery Challan)</option>
                                            <option value="Invoice">Invoice</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className={label}>{entry.entry_type} number</label>
                                        <input className={input} value={entry.doc_number} onChange={(e) => setEntry({ ...entry, doc_number: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className={label}>Date</label>
                                        <input type="date" className={input} value={entry.entry_date} onChange={(e) => setEntry({ ...entry, entry_date: e.target.value })} />
                                    </div>
                                    <div>
                                        <label className={label}>Amount (optional)</label>
                                        <input type="number" className={input} value={entry.amount} onChange={(e) => setEntry({ ...entry, amount: e.target.value })} />
                                    </div>
                                </div>
                                <div className="mt-2">
                                    <label className={label}>Items / note</label>
                                    <input
                                        className={input}
                                        value={entry.note}
                                        onChange={(e) => setEntry({ ...entry, note: e.target.value })}
                                        placeholder="e.g. balance 40 m cable"
                                    />
                                </div>
                                <button type="button" className={`${btn} bg-green-700 hover:bg-green-800 mt-2`} disabled={!!busy} onClick={addEntry}>
                                    {busy === "entry" ? "Adding..." : `Add ${entry.entry_type}`}
                                </button>
                                <p className="text-xs text-gray-500 mt-1">
                                    When everything is delivered, set the status to <b>Supplied</b>.
                                </p>
                            </div>
                        )}
                    </div>
                </div>

                <div className="px-5 py-3 border-t flex justify-end">
                    <button type="button" onClick={onClose} className="bg-gray-600 hover:bg-gray-700 text-white px-6 py-2 rounded-xl font-bold">
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}

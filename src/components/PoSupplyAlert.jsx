import React, { useEffect, useRef, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { useLocation, useNavigate } from "react-router-dom";
import { Truck, X, CheckCircle, FileText, ClipboardList } from "lucide-react";
import { auth } from "./firebase";
import { isSpecialUser, loadSpecialUsers } from "../config/specialUsers";
import { dmy, fetchDueSupplies, markSupplyDone, rupees, supplyState } from "../pages/kseb/PODetails/poSupply";
import SupplyDetailsModal from "../pages/kseb/PODetails/SupplyDetailsModal";

/*
 * PO supply reminder (mounted once in App.jsx, special users only).
 *
 * One day before the supply date read from a PO (and on the day, and every
 * day after while overdue) the PO shows here until it is fully supplied:
 * billed for the whole PO amount, or marked "Supplied". Partially supplied
 * POs (billed for less, or set by hand) keep showing with their balance.
 *
 * The popup opens by itself once a day (and when a new PO becomes due);
 * after closing it a truck button with the count stays in the corner.
 */

const CHECK_EVERY_MS = 10 * 60 * 1000;
const seenKey = (uid) => `poSupplyAlertSeen:${uid}`;
const todayIso = () => {
    const t = new Date();
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
};

export default function PoSupplyAlert() {
    const [uid, setUid] = useState("");
    const [rows, setRows] = useState([]);
    const [open, setOpen] = useState(false);
    const [saving, setSaving] = useState(null);
    const [detailsId, setDetailsId] = useState(null);

    const navigate = useNavigate();
    const { pathname } = useLocation();
    const shownFor = useRef("");

    useEffect(
        () =>
            onAuthStateChanged(auth, async (user) => {
                setRows([]);
                setOpen(false);
                if (user) await loadSpecialUsers();
                setUid(user && isSpecialUser(user.uid) ? user.uid : "");
            }),
        []
    );

    const load = async () => {
        if (!uid) return;
        try {
            const due = await fetchDueSupplies();
            setRows(due);

            // Open by itself when today's list has a PO not shown yet today
            const signature = `${todayIso()}|${due.map((r) => `${r.id}:${r.due_date}`).join(",")}`;
            let seen = {};
            try {
                seen = JSON.parse(localStorage.getItem(seenKey(uid)) || "{}");
            } catch {
                seen = {};
            }
            const fresh = due.some((r) => seen[`${todayIso()}|${r.id}:${r.due_date}`] !== true);
            if (due.length && fresh && shownFor.current !== signature) {
                shownFor.current = signature;
                setOpen(true);
                const next = {};
                due.forEach((r) => (next[`${todayIso()}|${r.id}:${r.due_date}`] = true));
                localStorage.setItem(seenKey(uid), JSON.stringify(next));
            }
        } catch (err) {
            console.error("PO supply reminder error:", err);
        }
    };

    useEffect(() => {
        if (!uid) return;
        load();
        const t = setInterval(load, CHECK_EVERY_MS);
        const onVisible = () => !document.hidden && load();
        document.addEventListener("visibilitychange", onVisible);
        // PO Details page saved a change (supply done / supply date)
        window.addEventListener("po-supply-changed", load);
        return () => {
            clearInterval(t);
            document.removeEventListener("visibilitychange", onVisible);
            window.removeEventListener("po-supply-changed", load);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [uid]);

    const done = async (r) => {
        if (!window.confirm(`Mark supply of PO ${r.po_number} (${r.area_name}) as done?`)) return;
        setSaving(r.id);
        try {
            await markSupplyDone(r.id, true);
            setRows((prev) => prev.filter((x) => x.id !== r.id));
            window.dispatchEvent(new Event("po-supply-changed-alert"));
        } catch (err) {
            alert("Could not save: " + err.message);
        } finally {
            setSaving(null);
        }
    };

    if (!uid || rows.length === 0) return null;

    // Supply Details box (row taken from the latest list; closes when fully supplied)
    const detailsRow = detailsId ? rows.find((r) => r.id === detailsId) : null;
    const detailsModal = detailsRow && (
        <SupplyDetailsModal
            po={detailsRow}
            onClose={() => setDetailsId(null)}
            onChanged={async () => {
                await load();
                window.dispatchEvent(new Event("po-supply-changed-alert"));
            }}
        />
    );

    if (!open) {
        return (
            <>
                <button
                    type="button"
                    onClick={() => setOpen(true)}
                    title={`${rows.length} PO supply reminder${rows.length !== 1 ? "s" : ""}`}
                    className="fixed bottom-24 right-5 z-[999996] bg-orange-600 hover:bg-orange-700 text-white rounded-full shadow-2xl w-14 h-14 flex items-center justify-center"
                >
                    <Truck size={26} />
                    <span className="absolute -top-1 -right-1 bg-red-600 text-white text-xs font-bold rounded-full min-w-[22px] h-[22px] px-1 flex items-center justify-center border-2 border-white">
                        {rows.length}
                    </span>
                </button>
                {detailsModal}
            </>
        );
    }

    const btn = "text-white px-3 py-1.5 rounded-xl text-sm font-bold transition disabled:opacity-60 flex items-center gap-1";

    return (
        <>
            <div className="fixed inset-0 z-[999997] bg-black/50 flex items-center justify-center p-4">
                <div className="bg-white w-full max-w-2xl rounded-3xl shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
                    <div className="bg-orange-600 text-white p-5 flex justify-between items-center">
                        <div className="flex items-center gap-3">
                            <Truck size={30} />
                            <div>
                                <h2 className="text-2xl font-bold">PO Supply Due</h2>
                                <p className="text-orange-100 text-sm">
                                    {rows.length} purchase order{rows.length !== 1 ? "s" : ""} to supply
                                </p>
                            </div>
                        </div>
                        <button onClick={() => setOpen(false)} className="p-2 hover:bg-orange-700 rounded-full" aria-label="Close">
                            <X size={26} />
                        </button>
                    </div>

                    <div className="p-5 overflow-y-auto">
                        {rows.map((r) => {
                            const st = supplyState(r);
                            return (
                                <div
                                    key={r.id}
                                    className="border-2 rounded-2xl p-4 mb-3"
                                    style={{ borderColor: st.color + "55", background: st.bg }}
                                >
                                    <div className="flex justify-between gap-3 flex-wrap">
                                        <div>
                                            <div className="text-lg font-bold text-gray-900">
                                                PO {r.po_number}
                                                <span className="ml-2 align-middle text-xs font-bold text-white rounded-full px-2 py-0.5" style={{ background: st.color }}>
                                                    {st.label}
                                                </span>
                                                {st.key === "partial" && st.dueLabel && (
                                                    <span className="ml-1 align-middle text-xs font-bold text-white bg-red-700 rounded-full px-2 py-0.5">
                                                        {st.dueLabel}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-sm text-gray-700">
                                                {r.area_name}
                                                {r.area_executive ? ` · ${r.area_executive}` : ""}
                                                {r.po_date ? ` · PO date ${dmy(r.po_date)}` : ""}
                                            </div>
                                            <div className="text-sm text-gray-800 mt-1">
                                                Supply by <b>{dmy(r.due_date)}</b>
                                                {r.po_amount ? ` · PO ${rupees(r.po_amount)}` : ""}
                                                {Number(r.supply_billed_amount) > 0 ? ` · Billed ${rupees(r.supply_billed_amount)}` : ""}
                                                {Number(r.supply_balance_amount) > 0 && st.key === "partial" ? (
                                                    <b className="text-red-700"> · Balance {rupees(r.supply_balance_amount)}</b>
                                                ) : null}
                                            </div>
                                            {r.supply_note && (
                                                <div className="text-sm text-gray-800 mt-1">📝 {r.supply_note}</div>
                                            )}
                                            {r.supply_date_text && (
                                                <div className="text-xs text-gray-500 mt-1 italic line-clamp-2">“{r.supply_date_text}”</div>
                                            )}
                                        </div>
                                    </div>
                                    <div className="mt-3 flex gap-2 flex-wrap">
                                        <button
                                            className={`${btn} bg-green-700 hover:bg-green-800`}
                                            disabled={saving === r.id}
                                            onClick={() => done(r)}
                                        >
                                            <CheckCircle size={16} />
                                            {saving === r.id ? "Saving..." : "Supply done"}
                                        </button>
                                        <button className={`${btn} bg-blue-700 hover:bg-blue-800`} onClick={() => setDetailsId(r.id)}>
                                            <ClipboardList size={16} />
                                            Partial / balance supply
                                        </button>
                                        {r.po_image_url && (
                                            <a
                                                className={`${btn} bg-gray-700 hover:bg-gray-800`}
                                                href={r.po_image_url}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                            >
                                                <FileText size={16} />
                                                View PO
                                            </a>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    <div className="p-4 border-t flex justify-end gap-3">
                        {pathname !== "/podetails" && (
                            <button
                                onClick={() => {
                                    setOpen(false);
                                    navigate("/podetails");
                                }}
                                className="bg-orange-600 hover:bg-orange-700 text-white px-5 py-2 rounded-xl font-bold"
                            >
                                Go to PO Details
                            </button>
                        )}
                        <button onClick={() => setOpen(false)} className="bg-gray-700 hover:bg-gray-800 text-white px-6 py-2 rounded-xl font-bold">
                            Remind me later
                        </button>
                    </div>
                </div>
            </div>
            {detailsModal}
        </>
    );
}

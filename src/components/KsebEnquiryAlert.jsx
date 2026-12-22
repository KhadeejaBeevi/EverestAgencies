import React, { useEffect, useRef, useState } from "react";
import { auth } from "./firebase";
import { onAuthStateChanged } from "firebase/auth";
import { X, Bell, CheckCircle, Download } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { apiFetch } from "../api/apiClient";
import { EditedText } from "../pages/kseb/editDiff.jsx";
import { downloadKsebFile } from "../utils/downloadFile";
import { isSpecialUser, loadSpecialUsers } from "../config/specialUsers";

const API = "/serverphp";

/*
 * KSEB Enquiry notifications (mounted once in App.jsx, shows on every page):
 *  - the special user is told when a new KSEB enquiry is added
 *  - the special user is told when an enquiry is EDITED after its quotation was attached
 *  - the person who added an enquiry is told when its quotation PDF is attached,
 *    or REPLACED after the enquiry was edited
 */

function formatDateTime(value) {
    if (!value) return "";
    const d = new Date(String(value).replace(" ", "T"));
    if (isNaN(d)) return value;
    return d.toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
    });
}

// A replaced quotation (any of the 3 slots) or a new edit gets a new key, so it alerts again.
const keyOf = (kind, r) => {
    if (kind === "quotation") {
        const paths = (r.quotations || [{ path: r.quotation_pdf }]).map((q) => q?.path || "").join(",");
        return `quotation|${r.id}|${paths}`;
    }
    if (kind === "edited") return `edited|${r.id}|${r.edited_at || ""}`;
    return `new|${r.id}|`;
};

export default function KsebEnquiryAlert() {
    const [uid, setUid] = useState("");
    const [newEnquiries, setNewEnquiries] = useState([]);
    const [editedEnquiries, setEditedEnquiries] = useState([]);
    const [quotations, setQuotations] = useState([]);
    const [open, setOpen] = useState(false);
    const [saving, setSaving] = useState(null);

    const navigate = useNavigate();
    const known = useRef(new Set());
    const audio = useRef(null);

    const soundPending = useRef(false);

    /* ---------- sound ----------
       Browsers block sound until the user has clicked / tapped / pressed
       a key on the page once. The first interaction "unlocks" the audio,
       and a sound that was blocked plays right then. The same click asks
       for permission to show Windows / phone notifications. */
    useEffect(() => {
        const a = new Audio("/notification.mp3");
        a.preload = "auto";
        audio.current = a;

        const unlock = () => {
            if (soundPending.current) {
                soundPending.current = false;
                a.currentTime = 0;
                a.play().catch(() => {});
            } else {
                a.muted = true;
                a.play()
                    .then(() => {
                        a.pause();
                        a.currentTime = 0;
                    })
                    .catch(() => {})
                    .finally(() => {
                        a.muted = false;
                    });
            }
            if ("Notification" in window && Notification.permission === "default") {
                Notification.requestPermission().catch(() => {});
            }
            window.removeEventListener("pointerdown", unlock);
            window.removeEventListener("keydown", unlock);
        };

        window.addEventListener("pointerdown", unlock);
        window.addEventListener("keydown", unlock);
        return () => {
            window.removeEventListener("pointerdown", unlock);
            window.removeEventListener("keydown", unlock);
            a.pause();
        };
    }, []);

    const playSound = () => {
        const a = audio.current;
        if (!a) return;
        a.currentTime = 0;
        a.play().catch(() => {
            soundPending.current = true; // blocked: play on the next click
        });
    };

    /* Windows / phone notification, for when this tab is not in front */
    const showSystemNotification = (ne, qr, ed = []) => {
        if (!("Notification" in window) || Notification.permission !== "granted") return;
        const lines = [
            ...ne.map((r) => `New enquiry: ${r.area_name}${r.added_by ? ` (by ${r.added_by})` : ""}`),
            ...ed.map((r) => `Edited: ${r.area_name}${r.edited_by ? ` (by ${r.edited_by})` : ""}`),
            ...qr.map((r) => `${Number(r.quotation_replaced) ? "Quotation replaced" : "Quotation ready"}: ${r.area_name}`),
        ];
        try {
            const n = new Notification("KSEB Enquiry", {
                body: lines.slice(0, 4).join("\n") + (lines.length > 4 ? `\n+${lines.length - 4} more` : ""),
                icon: "/everestlogo.png",
                tag: "kseb-enquiry",
                renotify: true,
            });
            n.onclick = () => {
                window.focus();
                n.close();
            };
        } catch (err) {
            console.error("System notification error:", err);
        }
    };

    useEffect(
        () =>
            onAuthStateChanged(auth, (user) => {
                known.current = new Set();
                setNewEnquiries([]);
                setEditedEnquiries([]);
                setQuotations([]);
                setOpen(false);
                setUid(user ? user.uid : "");
            }),
        []
    );

    const load = async () => {
        if (!uid) return;
        try {
            await loadSpecialUsers();
            const special = isSpecialUser(uid) ? "&special=1" : "";
            const res = await apiFetch(
                `${API}/kseb_enquiry.php?action=notifications&uid=${encodeURIComponent(uid)}${special}`
            );
            const json = await res.json();
            const ne = json.new_enquiries || [];
            const qr = json.quotations_ready || [];
            const ed = json.edited_enquiries || [];

            const freshNe = ne.filter((r) => !known.current.has(keyOf("new", r)));
            const freshQr = qr.filter((r) => !known.current.has(keyOf("quotation", r)));
            const freshEd = ed.filter((r) => !known.current.has(keyOf("edited", r)));
            ne.forEach((r) => known.current.add(keyOf("new", r)));
            qr.forEach((r) => known.current.add(keyOf("quotation", r)));
            ed.forEach((r) => known.current.add(keyOf("edited", r)));

            setNewEnquiries(ne);
            setQuotations(qr);
            setEditedEnquiries(ed);
            if (freshNe.length || freshQr.length || freshEd.length) {
                setOpen(true);
                playSound();
                if (document.hidden) showSystemNotification(freshNe, freshQr, freshEd);
            }
        } catch (err) {
            console.error("KSEB enquiry notification error:", err);
        }
    };

    useEffect(() => {
        if (!uid) return;
        load();
        // Every 20 s while the tab is open in front; every 60 s while it is
        // in the background, so the sound + notification still arrive.
        let ticks = 0;
        const t = setInterval(() => {
            ticks += 1;
            if (!document.hidden || ticks % 3 === 0) load();
        }, 20000);
        // Check straight away when the user comes back to the tab
        const onVisible = () => {
            if (!document.hidden) load();
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            clearInterval(t);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [uid]);

    // Reminder: while notifications are still unseen and the popup is
    // closed, open it again with the sound every few minutes.
    const REMIND_MINUTES = 5;
    const unseenCount = newEnquiries.length + quotations.length + editedEnquiries.length;
    useEffect(() => {
        if (open || unseenCount === 0) return;
        const t = setTimeout(() => {
            setOpen(true);
            playSound();
        }, REMIND_MINUTES * 60 * 1000);
        return () => clearTimeout(t);
    }, [open, unseenCount]);

    const markSeen = async (kind, rows) => {
        const tag = rows.length === 1 ? keyOf(kind, rows[0]) : `all-${kind}`;
        setSaving(tag);
        try {
            const res = await apiFetch(`${API}/kseb_enquiry.php`, {
                method: "POST",
                body: JSON.stringify({ action: "mark_seen", kind, ids: rows.map((r) => r.id) }),
            });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);

            const ids = new Set(rows.map((r) => r.id));
            const ne = kind === "new" ? newEnquiries.filter((r) => !ids.has(r.id)) : newEnquiries;
            const qr = kind === "quotation" ? quotations.filter((r) => !ids.has(r.id)) : quotations;
            const ed = kind === "edited" ? editedEnquiries.filter((r) => !ids.has(r.id)) : editedEnquiries;
            setNewEnquiries(ne);
            setQuotations(qr);
            setEditedEnquiries(ed);
            if (!ne.length && !qr.length && !ed.length) setOpen(false);
        } catch (err) {
            alert("Could not update notification: " + err.message);
        } finally {
            setSaving(null);
        }
    };

    const download = (r) => downloadKsebFile(r.id);

    const total = newEnquiries.length + quotations.length + editedEnquiries.length;
    if (total === 0) return null;

    // Popup closed but notifications not yet marked seen: a bell stays in the
    // corner of every page; click it to open the list again.
    if (!open) {
        return (
            <button
                type="button"
                onClick={() => setOpen(true)}
                title={`${total} KSEB Enquiry notification${total !== 1 ? "s" : ""}`}
                className="fixed bottom-5 right-5 z-[999996] bg-blue-700 hover:bg-blue-800 text-white rounded-full shadow-2xl w-14 h-14 flex items-center justify-center"
            >
                <Bell size={26} />
                <span className="absolute -top-1 -right-1 bg-red-600 text-white text-xs font-bold rounded-full min-w-[22px] h-[22px] px-1 flex items-center justify-center border-2 border-white animate-pulse">
                    {total}
                </span>
            </button>
        );
    }

    const btn =
        "text-white px-3 py-1.5 rounded-xl text-sm font-bold transition disabled:opacity-60";

    return (
        <div className="fixed inset-0 z-[999997] bg-black/50 flex items-center justify-center p-4">
            <div className="bg-white w-full max-w-2xl rounded-3xl shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
                <div className="bg-blue-700 text-white p-5 flex justify-between items-center">
                    <div className="flex items-center gap-3">
                        <Bell size={30} />
                        <div>
                            <h2 className="text-2xl font-bold">KSEB Enquiry</h2>
                            <p className="text-blue-100 text-sm">
                                {total} new notification{total !== 1 ? "s" : ""}
                            </p>
                        </div>
                    </div>
                    <button
                        onClick={() => setOpen(false)}
                        className="p-2 hover:bg-blue-800 rounded-full transition"
                        aria-label="Close"
                    >
                        <X size={26} />
                    </button>
                </div>

                <div className="p-5 overflow-y-auto">
                    {newEnquiries.length > 0 && (
                        <section className="mb-4">
                            <div className="flex justify-between items-center mb-2">
                                <h3 className="font-bold text-gray-800">
                                    New enquiries ({newEnquiries.length})
                                </h3>
                                {newEnquiries.length > 1 && (
                                    <button
                                        className={`${btn} bg-blue-700 hover:bg-blue-800`}
                                        disabled={!!saving}
                                        onClick={() => markSeen("new", newEnquiries)}
                                    >
                                        {saving === "all-new" ? "Saving..." : "Mark all seen"}
                                    </button>
                                )}
                            </div>
                            {newEnquiries.map((r) => (
                                <div key={r.id} className="border-2 border-blue-200 bg-blue-50 rounded-2xl p-4 mb-3">
                                    <div className="flex justify-between gap-3 flex-wrap">
                                        <div>
                                            <div className="text-lg font-bold text-gray-900">
                                                {r.area_name}
                                                {r.area_type && (
                                                    <span className="text-sm font-normal text-gray-500"> · {r.area_type}</span>
                                                )}
                                            </div>
                                            <div className="text-sm text-gray-600">
                                                Added by <b>{r.added_by || "-"}</b> · {formatDateTime(r.created_at)}
                                            </div>
                                        </div>
                                        <button
                                            className={`${btn} bg-blue-700 hover:bg-blue-800 self-start`}
                                            disabled={!!saving}
                                            onClick={() => markSeen("new", [r])}
                                        >
                                            {saving === keyOf("new", r) ? "Saving..." : "OK, seen"}
                                        </button>
                                    </div>
                                    {/* Everest quotation number (kseb_enquiries.quotation_no) */}
                                    {r.quotation_no && (
                                        <div className="mt-2 inline-block text-sm font-bold text-blue-900 bg-indigo-100 rounded-lg px-2 py-0.5">
                                            Quotation No: {r.quotation_no}
                                        </div>
                                    )}
                                    {r.enquiry_details && (
                                        <p className="mt-2 text-sm text-gray-800 whitespace-pre-line line-clamp-3">
                                            {r.enquiry_details}
                                        </p>
                                    )}
                                    {r.enquiry_files?.length > 0 && (
                                        <p className="mt-1 text-xs text-gray-500">
                                            📎 {r.enquiry_files.length} attachment{r.enquiry_files.length !== 1 ? "s" : ""}
                                        </p>
                                    )}
                                </div>
                            ))}
                        </section>
                    )}

                    {editedEnquiries.length > 0 && (
                        <section className="mb-4">
                            <div className="flex justify-between items-center mb-2">
                                <h3 className="font-bold text-gray-800">
                                    ✏️ Edited after quotation ({editedEnquiries.length})
                                </h3>
                                {editedEnquiries.length > 1 && (
                                    <button
                                        className={`${btn} bg-orange-600 hover:bg-orange-700`}
                                        disabled={!!saving}
                                        onClick={() => markSeen("edited", editedEnquiries)}
                                    >
                                        {saving === "all-edited" ? "Saving..." : "Mark all seen"}
                                    </button>
                                )}
                            </div>
                            {editedEnquiries.map((r) => (
                                <div
                                    key={keyOf("edited", r)}
                                    className="border-2 border-orange-200 bg-orange-50 rounded-2xl p-4 mb-3"
                                >
                                    <div className="flex justify-between gap-3 flex-wrap">
                                        <div>
                                            <div className="text-lg font-bold text-gray-900">
                                                {r.area_name}
                                                <span className="ml-2 align-middle text-xs font-bold bg-orange-600 text-white rounded-full px-2 py-0.5">
                                                    Edited
                                                </span>
                                            </div>
                                            <div className="text-sm text-gray-600">
                                                Edited by <b>{r.edited_by || "-"}</b> · {formatDateTime(r.edited_at)}
                                            </div>
                                            <div className="text-xs text-orange-800 mt-0.5">
                                                The quotation was already attached — it may need to be replaced.
                                            </div>
                                        </div>
                                        <button
                                            className={`${btn} bg-orange-600 hover:bg-orange-700 self-start`}
                                            disabled={!!saving}
                                            onClick={() => markSeen("edited", [r])}
                                        >
                                            {saving === keyOf("edited", r) ? "Saving..." : "OK, seen"}
                                        </button>
                                    </div>
                                    {/* Everest quotation number (kseb_enquiries.quotation_no) */}
                                    {r.quotation_no && (
                                        <div className="mt-2 inline-block text-sm font-bold text-blue-900 bg-indigo-100 rounded-lg px-2 py-0.5">
                                            Quotation No: {r.quotation_no}
                                        </div>
                                    )}
                                    {/* Words added in the edit are red (see pages/kseb/editDiff.jsx) */}
                                    {r.enquiry_details && (
                                        <p className="mt-2 text-sm text-gray-800 whitespace-pre-line line-clamp-3">
                                            <EditedText before={r.before_edit?.enquiry_details} text={r.enquiry_details} />
                                        </p>
                                    )}
                                </div>
                            ))}
                        </section>
                    )}

                    {quotations.length > 0 && (
                        <section>
                            <div className="flex justify-between items-center mb-2">
                                <h3 className="font-bold text-gray-800">
                                    Quotation ready for your enquiry ({quotations.length})
                                </h3>
                                {quotations.length > 1 && (
                                    <button
                                        className={`${btn} bg-green-700 hover:bg-green-800`}
                                        disabled={!!saving}
                                        onClick={() => markSeen("quotation", quotations)}
                                    >
                                        {saving === "all-quotation" ? "Saving..." : "Mark all seen"}
                                    </button>
                                )}
                            </div>
                            {quotations.map((r) => (
                                <div
                                    key={keyOf("quotation", r)}
                                    className="border-2 border-green-200 bg-green-50 rounded-2xl p-4 mb-3"
                                >
                                    <div className="flex items-center gap-2 text-lg font-bold text-gray-900">
                                        <CheckCircle size={20} className="text-green-700 shrink-0" />
                                        {r.area_name}
                                        {!!Number(r.quotation_replaced) && (
                                            <span className="text-xs font-bold bg-green-700 text-white rounded-full px-2 py-0.5">
                                                🔁 Replaced
                                            </span>
                                        )}
                                    </div>
                                    <div className="text-sm text-gray-600 mt-1">
                                        {Number(r.quotation_replaced) ? "Quotation replaced after your edit by" : "Quotation by"}{" "}
                                        <b>{r.quotation_uploaded_by || "-"}</b> ·{" "}
                                        {formatDateTime(r.quotation_uploaded_at)}
                                    </div>
                                    {r.quotation_no && (
                                        <div className="mt-1 text-sm font-bold text-blue-900">
                                            Quotation No: {r.quotation_no}
                                        </div>
                                    )}
                                    <div className="mt-3 flex justify-between items-center gap-2 flex-wrap">
                                        <button
                                            className={`${btn} bg-gray-700 hover:bg-gray-800 flex items-center gap-1 max-w-full`}
                                            onClick={() => download(r)}
                                            title={r.quotation_name}
                                        >
                                            <Download size={16} className="shrink-0" />
                                            <span className="truncate">{r.quotation_name}</span>
                                        </button>
                                        <button
                                            className={`${btn} bg-green-700 hover:bg-green-800`}
                                            disabled={!!saving}
                                            onClick={() => markSeen("quotation", [r])}
                                        >
                                            {saving === keyOf("quotation", r) ? "Saving..." : "OK, seen"}
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </section>
                    )}
                </div>

                <div className="p-4 border-t flex justify-end gap-3">
                    <button
                        onClick={() => {
                            setOpen(false);
                            navigate("/ksebenquiry");
                        }}
                        className="bg-blue-700 hover:bg-blue-800 text-white px-5 py-2 rounded-xl font-bold transition"
                    >
                        Go to KSEB Enquiry
                    </button>
                    <button
                        onClick={() => setOpen(false)}
                        className="bg-gray-700 hover:bg-gray-800 text-white px-6 py-2 rounded-xl font-bold transition"
                    >
                        Close
                    </button>
                </div>
            </div>
        </div>
    );
}

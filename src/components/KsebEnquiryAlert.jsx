import React, { useEffect, useRef, useState } from "react";
import { auth } from "./firebase";
import { onAuthStateChanged } from "firebase/auth";
import { X, Bell, CheckCircle, Download } from "lucide-react";
import { apiFetch } from "../api/apiClient";
import { downloadFile } from "../utils/downloadFile";

const API = "/serverphp";
const SPECIAL_UID = "Zj0y6xogiIQLiP0qnYWoHFSLGrf2";

/*
 * KSEB Enquiry notifications (mounted once in App.jsx, shows on every page):
 *  - the special user is told when a new KSEB enquiry is added
 *  - the person who added an enquiry is told when its quotation PDF is attached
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

// A replaced quotation gets a new key, so it alerts again.
const keyOf = (kind, r) => `${kind}|${r.id}|${kind === "quotation" ? r.quotation_pdf : ""}`;

export default function KsebEnquiryAlert() {
    const [uid, setUid] = useState("");
    const [newEnquiries, setNewEnquiries] = useState([]);
    const [quotations, setQuotations] = useState([]);
    const [open, setOpen] = useState(false);
    const [saving, setSaving] = useState(null);

    const known = useRef(new Set());
    const audio = useRef(null);

    useEffect(() => {
        audio.current = new Audio("/notification.mp3");
        return () => audio.current?.pause();
    }, []);

    useEffect(
        () =>
            onAuthStateChanged(auth, (user) => {
                known.current = new Set();
                setNewEnquiries([]);
                setQuotations([]);
                setOpen(false);
                setUid(user ? user.uid : "");
            }),
        []
    );

    const load = async () => {
        if (!uid) return;
        try {
            const special = uid === SPECIAL_UID ? "&special=1" : "";
            const res = await apiFetch(
                `${API}/kseb_enquiry.php?action=notifications&uid=${encodeURIComponent(uid)}${special}`
            );
            const json = await res.json();
            const ne = json.new_enquiries || [];
            const qr = json.quotations_ready || [];

            const keys = [...ne.map((r) => keyOf("new", r)), ...qr.map((r) => keyOf("quotation", r))];
            const fresh = keys.some((k) => !known.current.has(k));
            keys.forEach((k) => known.current.add(k));

            setNewEnquiries(ne);
            setQuotations(qr);
            if (fresh) {
                setOpen(true);
                audio.current?.play().catch(() => {});
            }
        } catch (err) {
            console.error("KSEB enquiry notification error:", err);
        }
    };

    useEffect(() => {
        if (!uid) return;
        load();
        const t = setInterval(() => {
            if (!document.hidden) load();
        }, 20000);
        return () => clearInterval(t);
    }, [uid]);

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
            setNewEnquiries(ne);
            setQuotations(qr);
            if (!ne.length && !qr.length) setOpen(false);
        } catch (err) {
            alert("Could not update notification: " + err.message);
        } finally {
            setSaving(null);
        }
    };

    const download = (r) =>
        downloadFile(r.quotation_pdf, r.quotation_name || String(r.quotation_pdf).split("/").pop());

    const total = newEnquiries.length + quotations.length;
    if (!open || total === 0) return null;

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
                                    </div>
                                    <div className="text-sm text-gray-600 mt-1">
                                        Quotation by <b>{r.quotation_uploaded_by || "-"}</b> ·{" "}
                                        {formatDateTime(r.quotation_uploaded_at)}
                                    </div>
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

                <div className="p-4 border-t flex justify-end">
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

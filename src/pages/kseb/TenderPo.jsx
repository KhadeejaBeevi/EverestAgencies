import React, { useCallback, useEffect, useState } from "react";
import { auth } from "../../components/firebase";
import { onAuthStateChanged } from "firebase/auth";
import { apiFetch } from "../../api/apiClient";
import { ENQUIRY_ENDPOINT, KSEB_ENQUIRY_PATH, loadUserName } from "./tenderEnquiry";

/* =====================================================
   TENDER -> PO, for the Tender Details and Tender Executive pages.

   const po = useTenderPo(authorized, onChanged);
     po.cell(tender)   PO number (opens the file) + "Add PO" / "Change"
     po.modal          the PO box (render once)
     po.byTender       { tenderId: {po_number, po_date, po_image, ...} }

   The PO is saved into PO Details (kseb_enquiry.php save_tender_po) with
   Account Status "Tender", so it also shows on the PO Details and Invoice
   pages. Tenders and KSEB Enquiry are separate: KSEB Enquiry is not changed.
   Saving marks the tender "Won", so onChanged() reloads the tenders.

   A tender sent to KSEB Enquiry (order already confirmed, 3 quotations) gets
   its PO on the KSEB Enquiry page: the cell shows that PO, or a link there.
===================================================== */

const PO_FILE_URL = "/serverphp/uploads/po/";
const MAX_FILE_MB = 15;

const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const formatDate = (value) => {
    if (!value) return "";
    const [y, m, d] = String(value).slice(0, 10).split("-");
    return d ? `${d}-${m}-${y}` : String(value);
};

const linkBtn = {
    display: "inline-block",
    marginTop: 4,
    padding: "1px 8px",
    borderRadius: 5,
    fontSize: 11,
    fontWeight: 600,
    lineHeight: "18px",
    whiteSpace: "nowrap",
    cursor: "pointer",
    border: "1px solid #1d4ed8",
    background: "#eff6ff",
    color: "#1d4ed8",
};

const field = { display: "block", marginBottom: 12, textAlign: "left" };
const input = {
    width: "100%",
    boxSizing: "border-box",
    padding: "8px 10px",
    border: "1px solid #cbd5e1",
    borderRadius: 8,
    marginTop: 4,
};

const overlayStyle = {
    position: "fixed",
    inset: 0,
    background: "rgba(15, 23, 42, 0.55)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
    zIndex: 3000,
};
const boxStyle = {
    background: "#fff",
    borderRadius: 12,
    width: "100%",
    maxWidth: 480,
    maxHeight: "90vh",
    overflowY: "auto",
    padding: "18px 20px",
    boxShadow: "0 20px 50px rgba(0,0,0,0.25)",
    fontSize: 14,
    color: "#0f172a",
};
const btn = (bg, color = "#fff") => ({
    padding: "8px 16px",
    border: "none",
    borderRadius: 8,
    background: bg,
    color,
    fontWeight: 600,
    cursor: "pointer",
});

function TenderPoModal({ tender, current, userName, onClose, onSaved }) {
    const editing = Boolean(current);
    const [poNumber, setPoNumber] = useState(current?.po_number || "");
    const [poDate, setPoDate] = useState(current?.po_date ? String(current.po_date).slice(0, 10) : todayStr());
    const [quotationNumber, setQuotationNumber] = useState(
        current?.quotation_number || tender.everest_quotation_no || ""
    );
    const [poFile, setPoFile] = useState(null);
    const [saving, setSaving] = useState(false);

    const pickFile = (e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        if (!f) return;
        const ok = /^(application\/pdf|image\/(jpeg|png|webp))$/.test(f.type) || /\.(pdf|jpe?g|png|webp)$/i.test(f.name);
        if (!ok) return alert("The PO must be a PDF or image file");
        if (f.size > MAX_FILE_MB * 1024 * 1024) return alert(`The PO file must be smaller than ${MAX_FILE_MB} MB`);
        setPoFile(f);
    };

    const save = async (e) => {
        e.preventDefault();
        if (!poNumber.trim()) return alert("Enter the PO number");
        if (!editing && !poFile) return alert("Attach the PO PDF / image");

        const fd = new FormData();
        fd.append("action", "save_tender_po");
        fd.append("tender_id", tender.id);
        fd.append("po_number", poNumber.trim());
        fd.append("po_date", poDate);
        fd.append("quotation_number", quotationNumber.trim());
        fd.append("po_added_by", userName || "");
        if (poFile) fd.append("po_file", poFile);

        setSaving(true);
        try {
            const res = await apiFetch(ENQUIRY_ENDPOINT, { method: "POST", body: fd });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            onSaved();
        } catch (err) {
            alert("Could not save the PO: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    const remove = async () => {
        if (!window.confirm("Remove this PO? It is also removed from the PO Details page.")) return;
        setSaving(true);
        try {
            const res = await apiFetch(ENQUIRY_ENDPOINT, {
                method: "POST",
                body: JSON.stringify({ action: "remove_tender_po", tender_id: tender.id }),
            });
            const json = await res.json();
            if (!json.success) throw new Error(json.message);
            onSaved();
        } catch (err) {
            alert("Could not remove the PO: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div style={overlayStyle} onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
            <div style={boxStyle}>
                <h3 style={{ margin: "0 0 10px", fontSize: 18 }}>
                    {editing ? "Change PO" : "Add PO"} · Tender #{tender.id}
                </h3>

                <form onSubmit={save}>
                    <p style={{ margin: "0 0 12px", color: "#475569", textAlign: "left" }}>
                        {tender.tender_invited_kseb_office}
                        {tender.quotation_notice_no ? ` · Notice ${tender.quotation_notice_no}` : ""}
                    </p>

                    <label style={field}>
                        PO Number *
                        <input
                            autoFocus
                            style={input}
                            value={poNumber}
                            maxLength={100}
                            placeholder="Purchase order number"
                            onChange={(e) => setPoNumber(e.target.value)}
                        />
                    </label>

                    <label style={field}>
                        PO Date
                        <input type="date" style={input} value={poDate} onChange={(e) => setPoDate(e.target.value)} />
                    </label>

                    <label style={field}>
                        Everest Quotation No
                        <input
                            style={input}
                            value={quotationNumber}
                            maxLength={100}
                            onChange={(e) => setQuotationNumber(e.target.value)}
                        />
                    </label>

                    <label style={field}>
                        PO file (PDF / image) {editing ? "" : "*"}
                        <input
                            type="file"
                            accept="application/pdf,.pdf,image/jpeg,image/png,image/webp"
                            style={input}
                            onChange={pickFile}
                        />
                        {poFile ? (
                            <small style={{ color: "#166534" }}>📎 {poFile.name}</small>
                        ) : (
                            editing &&
                            current?.po_image && (
                                <small>
                                    Saved:{" "}
                                    <a href={PO_FILE_URL + current.po_image} target="_blank" rel="noreferrer">
                                        open
                                    </a>{" "}
                                    (choose a file only to replace it)
                                </small>
                            )
                        )}
                    </label>

                    <p style={{ fontSize: 12, color: "#64748b", textAlign: "left", margin: "0 0 12px" }}>
                        Saved into PO Details (Account Status "Tender"). The tender is marked "Won".
                    </p>

                    <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
                        <button type="submit" style={btn("#1d4ed8")} disabled={saving}>
                            {saving ? "Saving..." : "Save"}
                        </button>
                        {editing && (
                            <button
                                type="button"
                                style={btn("#b91c1c")}
                                disabled={saving}
                                onClick={remove}
                            >
                                Remove PO
                            </button>
                        )}
                        <button type="button" style={btn("#e2e8f0", "#0f172a")} disabled={saving} onClick={onClose}>
                            Cancel
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

export default function useTenderPo(enabled, onChanged) {
    const [byTender, setByTender] = useState({});
    const [enquiryPo, setEnquiryPo] = useState({}); // tenders in KSEB Enquiry
    const [userName, setUserName] = useState("");
    const [box, setBox] = useState(null); // tender whose PO box is open

    useEffect(() => {
        const unsub = onAuthStateChanged(auth, (u) => {
            if (u) loadUserName(u).then(setUserName);
        });
        return () => unsub();
    }, []);

    const reload = useCallback(async () => {
        try {
            const res = await apiFetch(`${ENQUIRY_ENDPOINT}?action=tender_pos`);
            const json = await res.json();
            if (json.success) {
                setByTender(json.pos || {});
                setEnquiryPo(json.enquiry || {});
            }
        } catch (err) {
            console.error("Could not load tender POs:", err);
        }
    }, []);

    useEffect(() => {
        if (enabled) reload();
    }, [enabled, reload]);

    const of = (tenderId) => byTender[String(tenderId)];

    const cell = (tender) => {
        const p = of(tender.id);
        const e = enquiryPo[String(tender.id)];
        if (e && !p) {
            return (
                <div style={{ marginTop: 4, fontSize: 12 }}>
                    {e.po_number ? (
                        <>
                            PO:{" "}
                            {e.po_image ? (
                                <a href={PO_FILE_URL + e.po_image} target="_blank" rel="noreferrer" title="Open the PO">
                                    {e.po_number}
                                </a>
                            ) : (
                                e.po_number
                            )}
                            {e.po_date && <div style={{ color: "#64748b" }}>{formatDate(e.po_date)}</div>}
                            <div style={{ color: "#64748b" }}>(KSEB Enquiry)</div>
                        </>
                    ) : (
                        <a
                            href={KSEB_ENQUIRY_PATH}
                            style={{ ...linkBtn, textDecoration: "none" }}
                            title="This tender is in KSEB Enquiry: add its PO there"
                            onClick={(ev) => ev.stopPropagation()}
                        >
                            PO in KSEB Enquiry →
                        </a>
                    )}
                </div>
            );
        }
        return (
            <div style={{ marginTop: 4 }}>
                {p && (
                    <div style={{ fontSize: 12 }}>
                        PO:{" "}
                        {p.po_image ? (
                            <a href={PO_FILE_URL + p.po_image} target="_blank" rel="noreferrer" title="Open the PO">
                                {p.po_number}
                            </a>
                        ) : (
                            p.po_number
                        )}
                        {p.po_date && <div style={{ color: "#64748b" }}>{formatDate(p.po_date)}</div>}
                    </div>
                )}
                <button
                    type="button"
                    style={linkBtn}
                    onClick={(e) => {
                        e.stopPropagation();
                        setBox(tender);
                    }}
                >
                    {p ? "Change PO" : "+ Add PO"}
                </button>
            </div>
        );
    };

    const modal = box ? (
        <TenderPoModal
            tender={box}
            current={of(box.id)}
            userName={userName}
            onClose={() => setBox(null)}
            onSaved={() => {
                setBox(null);
                reload();
                if (onChanged) onChanged();
            }}
        />
    ) : null;

    return { byTender, enquiryPo, of, cell, modal, reload };
}

import React, { useState } from "react";
import "./KsebEnquiry.css";
import { AreaPicker, MultiInput } from "./KsebEnquiry.jsx";
import {
    buildTenderEnquiryBody,
    createEnquiryFromTender,
    fetchTenderPhoto,
    matchArea,
} from "./tenderEnquiry";

/* =====================================================
   ADD TENDER TO KSEB ENQUIRY
   Opened from Tender Details ("+ Add to Enquiry"), or by
   itself after a tender is marked "3 Quotation" when its
   KSEB office could not be matched to one directory area.
   Everything is filled in from the tender; only the area
   may need choosing.
===================================================== */
export default function TenderEnquiryModal({ tender, areas, user, photoFile = null, defaultThree = true, onClose, onSaved }) {
    const [area, setArea] = useState(() => matchArea(areas, tender.tender_invited_kseb_office)?.area || null);
    const [emails, setEmails] = useState(() => (area?.emails.length ? [...area.emails] : [""]));
    const [phones, setPhones] = useState(() => (area?.phones.length ? [...area.phones] : [""]));
    const [quotationNo, setQuotationNo] = useState(tender.everest_quotation_no || "");
    const [body, setBody] = useState(() => buildTenderEnquiryBody(tender));
    const [threeQuotation, setThreeQuotation] = useState(defaultThree);
    const hasPhoto = !!photoFile || !!tender.tender_photo;
    const [attachPhoto, setAttachPhoto] = useState(hasPhoto);
    const [saving, setSaving] = useState(false);

    const pickArea = (a) => {
        setArea(a);
        setEmails(a.emails.length ? [...a.emails] : [""]);
        setPhones(a.phones.length ? [...a.phones] : [""]);
    };

    const save = async (e) => {
        e.preventDefault();
        if (!area) return alert("Please select the KSEB area");
        if (!user?.uid) return alert("Login is still loading, try again in a moment");
        const bad = emails.map((x) => x.trim()).filter(Boolean).find((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
        if (bad) return alert(`"${bad}" is not a valid email`);

        setSaving(true);
        try {
            const photo = attachPhoto ? photoFile || (await fetchTenderPhoto(tender)) : null;
            const result = await createEnquiryFromTender({ tender, area, emails, phones, quotationNo, body, threeQuotation, files: [photo], user });
            if (result.duplicate) alert("This tender is already in KSEB Enquiry.");
            onSaved(result);
        } catch (err) {
            alert("Could not add to KSEB Enquiry: " + err.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="kenq-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <form className="kenq-modal" onSubmit={save}>
                <div className="kenq-modal-head">
                    <h3>Add Tender #{tender.id} to KSEB Enquiry</h3>
                    <button type="button" className="kenq-icon-btn" onClick={onClose}>
                        ×
                    </button>
                </div>

                <div className="kenq-modal-body">
                    <div className="kenq-box">
                        <h4>Area & Contact</h4>
                        <div className="kenq-muted" style={{ marginBottom: 8 }}>
                            Tender KSEB office: <strong>{tender.tender_invited_kseb_office || "—"}</strong>
                        </div>
                        <div className="kenq-field">
                            <label>Area *</label>
                            <AreaPicker areas={areas} value={area} onChange={pickArea} />
                            {!area && (
                                <div className="kenq-muted" style={{ marginTop: 4, color: "#b45309" }}>
                                    No matching area found in the KSEB Directory — please choose one.
                                </div>
                            )}
                        </div>
                        {area && (
                            <>
                                <MultiInput
                                    label="Mail ID"
                                    type="email"
                                    values={emails}
                                    placeholder="name@kseb.in"
                                    addLabel="Add another mail ID"
                                    onChange={setEmails}
                                />
                                <MultiInput
                                    label="Phone"
                                    type="tel"
                                    values={phones}
                                    placeholder="Phone number"
                                    addLabel="Add another phone"
                                    onChange={setPhones}
                                />
                            </>
                        )}
                    </div>

                    <div className="kenq-box">
                        <h4>Enquiry Details</h4>
                        <div className="kenq-field">
                            <label>Everest Quotation No</label>
                            <input
                                className="kenq-input"
                                value={quotationNo}
                                maxLength={150}
                                onChange={(e) => setQuotationNo(e.target.value)}
                            />
                        </div>
                        <textarea
                            className="kenq-input kenq-textarea"
                            value={body}
                            onChange={(e) => setBody(e.target.value)}
                        />
                        {hasPhoto && (
                            <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, cursor: "pointer" }}>
                                <input type="checkbox" checked={attachPhoto} onChange={(e) => setAttachPhoto(e.target.checked)} />
                                <span>Attach the tender photo / PDF</span>
                            </label>
                        )}
                    </div>

                    <div className="kenq-box">
                        <h4>Quotation</h4>
                        <label style={{ display: "flex", gap: 8, alignItems: "flex-start", cursor: "pointer" }}>
                            <input
                                type="checkbox"
                                style={{ marginTop: 3 }}
                                checked={threeQuotation}
                                onChange={(e) => setThreeQuotation(e.target.checked)}
                            />
                            <span>
                                <strong>3 Quotation</strong>
                                <div className="kenq-muted">The quotation team attaches 3 PDFs for this tender.</div>
                            </span>
                        </label>
                    </div>

                    <div className="kenq-box">
                        <h4>Added By</h4>
                        <input className="kenq-input" value={user?.name || "Loading…"} readOnly />
                    </div>
                </div>

                <div className="kenq-modal-foot">
                    <button type="button" className="kenq-secondary" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" className="kenq-primary" disabled={saving}>
                        {saving ? "Adding…" : "Add to KSEB Enquiry"}
                    </button>
                </div>
            </form>
        </div>
    );
}

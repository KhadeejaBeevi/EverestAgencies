import React, { useCallback, useEffect, useState } from "react";
import { auth } from "../../components/firebase";
import { onAuthStateChanged } from "firebase/auth";
import TenderEnquiryModal from "./TenderEnquiryModal.jsx";
import {
    KSEB_ENQUIRY_PATH,
    buildTenderEnquiryBody,
    createEnquiryFromTender,
    enquiriesByTender,
    enquiryQuoteProgress,
    listEnquiries,
    loadAreas,
    loadUserName,
    matchArea,
} from "./tenderEnquiry";

/* =====================================================
   TENDER -> KSEB ENQUIRY, for the tender pages
   (Tender Details and Tender Executive).

   const enquiry = useTenderEnquiry(authorized);
     enquiry.button(tender)      small button shown under the ID:
                                 "+ Enquiry" or "✓ Enquiry 1/3"
     enquiry.modal               the "Add to KSEB Enquiry" box (render once)
     enquiry.autoAdd(tender, f)  tender marked "3 Quotation": added straight
                                 away when its KSEB office matches one area,
                                 otherwise the box opens to choose the area
     enquiry.of(tenderId)        the enquiry made from a tender, or undefined
===================================================== */

const smallBtn = {
    display: "inline-block",
    marginTop: 4,
    padding: "1px 6px",
    borderRadius: 5,
    fontSize: 11,
    fontWeight: 600,
    lineHeight: "16px",
    whiteSpace: "nowrap",
    cursor: "pointer",
    textDecoration: "none",
};

export default function useTenderEnquiry(enabled) {
    const [areas, setAreas] = useState([]);
    const [byTender, setByTender] = useState({});
    const [user, setUser] = useState({ name: "", uid: "" });
    const [box, setBox] = useState(null); // { tender, photoFile }

    useEffect(() => {
        const unsub = onAuthStateChanged(auth, (u) => {
            if (u) loadUserName(u).then((name) => setUser({ name, uid: u.uid }));
        });
        return () => unsub();
    }, []);

    const reload = useCallback(async () => {
        try {
            setByTender(enquiriesByTender(await listEnquiries()));
        } catch (err) {
            console.error("Could not load KSEB enquiries:", err);
        }
    }, []);

    useEffect(() => {
        if (!enabled) return;
        reload();
        loadAreas()
            .then(setAreas)
            .catch((err) => console.error("Could not load areas:", err));
    }, [enabled, reload]);

    const of = (tenderId) => byTender[String(tenderId)];

    const autoAdd = async (tender, photoFile = null) => {
        if (of(tender.id)) return;

        const match = matchArea(areas, tender.tender_invited_kseb_office);
        if (!match?.sure || !user.uid) {
            setBox({ tender, photoFile });
            return;
        }

        try {
            const result = await createEnquiryFromTender({
                tender,
                area: match.area,
                emails: match.area.emails,
                phones: match.area.phones,
                quotationNo: tender.everest_quotation_no,
                body: buildTenderEnquiryBody(tender),
                threeQuotation: true,
                files: [photoFile],
                user,
            });
            alert(
                result.duplicate
                    ? "This tender is already in KSEB Enquiry."
                    : `Added to KSEB Enquiry as 3 Quotation (area: ${match.area.place}).`
            );
            reload();
        } catch (err) {
            console.error(err);
            alert(`Could not add to KSEB Enquiry: ${err.message}\n\nYou can add it with the "+ Enquiry" button.`);
        }
    };

    const button = (tender) => {
        const enquiry = of(tender.id);

        if (!enquiry) {
            return (
                <button
                    type="button"
                    style={{ ...smallBtn, border: "none", background: "#7c3aed", color: "#fff" }}
                    onClick={(e) => {
                        e.stopPropagation();
                        setBox({ tender, photoFile: null });
                    }}
                    title="Add this tender to KSEB Enquiry for quotation"
                >
                    + Enquiry
                </button>
            );
        }

        const { done, needed } = enquiryQuoteProgress(enquiry);
        const complete = done === needed;

        return (
            <a
                href={KSEB_ENQUIRY_PATH}
                onClick={(e) => e.stopPropagation()}
                style={{
                    ...smallBtn,
                    border: `1px solid ${complete ? "#86efac" : "#c4b5fd"}`,
                    background: complete ? "#f0fdf4" : "#f5f3ff",
                    color: complete ? "#166534" : "#5b21b6",
                }}
                title={`In KSEB Enquiry${Number(enquiry.three_quotation) ? " (3 Quotation)" : ""} · added by ${
                    enquiry.added_by || "-"
                } · ${done} of ${needed} quotation PDFs attached`}
            >
                ✓ Enquiry {done}/{needed}
            </a>
        );
    };

    const modal = box ? (
        <TenderEnquiryModal
            tender={box.tender}
            photoFile={box.photoFile}
            areas={areas}
            user={user}
            onClose={() => setBox(null)}
            onSaved={(result) => {
                setBox(null);
                if (!result?.duplicate) alert("Added to KSEB Enquiry");
                reload();
            }}
        />
    ) : null;

    return { button, modal, autoAdd, of, byTender };
}

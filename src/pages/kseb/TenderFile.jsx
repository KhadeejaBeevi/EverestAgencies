import React from "react";
import { fileLink } from "./KsebEnquiry.jsx";

/* =====================================================
   TENDER PHOTO / PDF
   The file added with a tender (tender_photo) can be an image
   or a PDF. Images show as before; a PDF shows a "View PDF"
   button that opens it in a new tab (in the Android app it
   opens in the phone's browser, like the KSEB Enquiry files).
===================================================== */

const isPdfFile = (url) => /\.pdf(?:[?#]|$)/i.test(String(url || ""));

// "https://site/serverphp/uploads/x.pdf" -> "/serverphp/uploads/x.pdf" so the app file host can serve it
const toAppLink = (url) => {
    const m = String(url || "").match(/^https?:\/\/[^/]+(\/serverphp\/.*)$/i);
    if (m) return fileLink(m[1]);
    return String(url || "").startsWith("/serverphp/") ? fileLink(url) : url;
};

export default function TenderFile({ url, imageSrc = url, onImageClick, imgProps = {}, compact = false }) {
    if (!url) return null;

    if (isPdfFile(url)) {
        return (
            <a
                href={toAppLink(url)}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                title="Open the tender PDF"
                style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: compact ? "3px 8px" : "6px 12px",
                    borderRadius: 6,
                    border: "1px solid #fca5a5",
                    background: "#fef2f2",
                    color: "#b91c1c",
                    fontSize: compact ? 12 : 14,
                    fontWeight: 600,
                    textDecoration: "none",
                    whiteSpace: "nowrap",
                }}
            >
                📄 View PDF
            </a>
        );
    }

    return <img src={imageSrc} alt="Tender" onClick={onImageClick} {...imgProps} />;
}

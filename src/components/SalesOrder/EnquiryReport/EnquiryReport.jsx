import Banner from "../../Banner/Banner.jsx";
import React, { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { auth, db } from "../../firebase";
import { doc, getDoc } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import "./EnquiryReport.css";
import { apiFetch } from "../../../api/apiClient";
import { peekCache, readCache, writeCache } from "../../../utils/dataCache";
import { prefetchQuotationWise } from "../QuotationWise/quotationWiseData";
import { loadAccess } from "../../../utils/pagePermissions";

// Last loaded enquiries, shown at once when the page opens again.
const ENQUIRY_CACHE_KEY = "enquiryreport:data";

const API_BASE = "/serverphp";

/* =========================================================
   QUOTATION NUMBER FORMAT
   Standard format: <company>/SO/<number>/<financial year>
   e.g. EV/SO/1234/2026-27 or TR/SO/1033/2026-27 (EV and TR are the
   two sister companies). The user picks the company and types only
   the number; "Other" mode keeps free text for anything else. One
   enquiry can have several quotation numbers, saved as one
   comma-separated value.
========================================================= */

const QUOTATION_COMPANIES = ["EV", "TR"];
const QUOTATION_PATTERN = /^(EV|TR)\/SO\/(\d+)\/(\d{4}-\d{2})$/i;

/* Financial year runs April to March: Oct 2026 -> "2026-27". */
function getFinancialYear(date = new Date()) {
    const startYear = date.getMonth() >= 3 ? date.getFullYear() : date.getFullYear() - 1;
    return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

function getFinancialYearOptions(selected) {
    const current = getFinancialYear();
    const startYear = Number(current.slice(0, 4));
    const options = [current, `${startYear - 1}-${String(startYear % 100).padStart(2, "0")}`];

    if (selected && !options.includes(selected)) options.push(selected);
    return options;
}

/* Splits one saved quotation number into the parts shown in the form. */
function parseQuotationNo(value) {
    const text = String(value || "").trim();
    const match = text.match(QUOTATION_PATTERN);

    if (!text) return { mode: "EV", number: "", year: getFinancialYear(), other: "" };
    if (match) return { mode: match[1].toUpperCase(), number: match[2], year: match[3], other: "" };
    return { mode: "Other", number: "", year: getFinancialYear(), other: text };
}

function buildQuotationNo({ mode, number, year, other }) {
    if (mode === "Other") return String(other || "").trim();
    const digits = String(number || "").trim();
    return digits ? `${mode}/SO/${digits}/${year}` : "";
}

/* "EV/SO/1/2026-27, TR/SO/2/2026-27" -> one form entry per number. */
function parseQuotationList(value) {
    const numbers = String(value || "").split(",").map(item => item.trim()).filter(Boolean);
    return numbers.length ? numbers.map(parseQuotationNo) : [parseQuotationNo("")];
}

function buildQuotationList(entries) {
    return entries.map(buildQuotationNo).filter(Boolean).join(", ");
}

/* =========================================================
   EMPTY FORM
========================================================= */

const emptyForm = {
    id: null,
    enquiry_no: "",
    enquiry_date: new Date().toISOString().split("T")[0],
    customer_name: "",
    address: "",
    phone_number: "",
    enquiry_source: "",
    description: "",
    added_by: "",
    assigned_to: "",
    brought_by: "",
    sales_order_no: "",
    remarks: "Pending Quotation",
    negotiation_details: ""
};

/* =========================================================
   REMARK OPTIONS
========================================================= */

const REMARK_OPTIONS = [
    "Pending Quotation",
    "Completed",
    "Item Not Available",
    "Negotiation",
    "Negotiation Rework Completed",
    "Customer Cancelled",
    "Customer Not Responding",
    "Price Issue",
    "Requirement Not Clear",
    "Technical Clarification",
    "Technical Clarification Solved",
    "Duplicate Enquiry",
    "Not Required"
];

/* Enquiries waiting for a technical clarification (from the customer
   or the technical team) before the quotation can be made. */
const TECHNICAL_CLARIFICATION_REMARK = "Technical Clarification";
const TECHNICAL_CLARIFICATION_SOLVED_REMARK = "Technical Clarification Solved";

/* Pending / solved badge for technical clarification, shown like the
   negotiation badge. */
function getTechnicalClarificationBadge(item) {
    const remarks = String(item?.remarks || "").trim();
    const by = item?.status_changed_by ? ` by ${item.status_changed_by}` : "";
    const at = item?.status_changed_at ? ` on ${formatDate(item.status_changed_at)}` : "";

    if (remarks === TECHNICAL_CLARIFICATION_REMARK) {
        return {
            label: "⏳ Clarification pending",
            title: `Waiting for the technical clarification${by}${at}`,
            style: { backgroundColor: "#fff3cd", border: "1px solid #ffb300", color: "#8a4b00" }
        };
    }

    if (remarks === TECHNICAL_CLARIFICATION_SOLVED_REMARK) {
        return {
            label: "✅ Clarification solved",
            title: `Technical clarification solved${by}${at}`,
            style: { backgroundColor: "#e8f5e9", border: "1px solid #81c784", color: "#1b5e20" }
        };
    }

    return null;
}

/* =========================================================
   PERIOD FILTER (day / week / month)
   Weeks run Monday to Sunday. Keys are built from the
   enquiry_date string ("YYYY-MM-DD") so time zones never
   shift an enquiry into the wrong day.
========================================================= */

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseDateKey(value) {
    const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return null;
    return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function toDateKey(date) {
    return date.toISOString().slice(0, 10);
}

/* Today's date in the user's own time zone, "YYYY-MM-DD". */
function getTodayKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function getMonthKey(value) {
    const date = parseDateKey(value);
    return date ? toDateKey(date).slice(0, 7) : "";
}

/* Week key = the Monday that starts the week, "YYYY-MM-DD". */
function getWeekKey(value) {
    const date = parseDateKey(value);
    if (!date) return "";
    const offset = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - offset);
    return toDateKey(date);
}

function formatMonthKey(key) {
    const [year, month] = key.split("-");
    return `${MONTH_NAMES[Number(month) - 1]} ${year}`;
}

function formatWeekKey(key) {
    const start = parseDateKey(key);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 6);
    const part = date => `${String(date.getUTCDate()).padStart(2, "0")} ${MONTH_NAMES[date.getUTCMonth()]}`;
    return `${part(start)} – ${part(end)} ${end.getUTCFullYear()}`;
}

/* =========================================================
   NEGOTIATION
   Choosing "Negotiation" alerts the quotation team (Sion and
   Rahida) through GlobalAlterationAlert. When they mark the
   rework completed, the remark becomes
   "Negotiation Rework Completed".
========================================================= */

const NEGOTIATION_REMARK = "Negotiation";

function getNegotiationBadge(item) {
    const status = String(item?.negotiation_status || "").trim();
    const remarks = String(item?.remarks || "").trim();

    if (status === "Pending" && remarks === NEGOTIATION_REMARK) {
        return {
            label: "⏳ Rework pending",
            title: "Waiting for the quotation team to rework the quotation",
            style: { backgroundColor: "#fff3cd", border: "1px solid #ffb300", color: "#8a4b00" }
        };
    }

    if (status === "Revised") {
        const by = item.negotiation_revised_by ? ` by ${item.negotiation_revised_by}` : "";
        const at = item.negotiation_revised_at ? ` on ${formatDate(item.negotiation_revised_at)}` : "";

        return {
            label: "✅ Rework done",
            title: `Quotation reworked${by}${at}`,
            style: { backgroundColor: "#e8f5e9", border: "1px solid #81c784", color: "#1b5e20" }
        };
    }

    return null;
}

/* =========================================================
   REMARKS HELPER
   Quotation number attached + remark still pending -> "Completed"
========================================================= */

function resolveRemarks(remarks, quotationNo) {
    const hasQuotation = String(quotationNo || "").trim().length > 0;
    const value = String(remarks || "").trim();

    if (hasQuotation && (!value || value === "Pending Quotation")) {
        return "Completed";
    }

    return value;
}

/* =========================================================
   CURRENT USER NAME
========================================================= */

/* Cached per user so saving doesn't wait on a Firestore read every time. */
const userNameCache = { uid: "", name: "" };

async function getCurrentUserName() {
    try {
        const user = auth.currentUser;

        if (!user) {
            console.log("No Firebase user logged in");
            return "";
        }

        if (userNameCache.uid === user.uid && userNameCache.name) return userNameCache.name;

        const userSnap = await getDoc(doc(db, "Users", user.uid));

        if (userSnap.exists()) {
            const userData = userSnap.data();
            const fullName =
                `${String(userData.firstName || "").trim()} ${String(userData.lastName || "").trim()}`.trim();

            if (fullName) {
                userNameCache.uid = user.uid;
                userNameCache.name = fullName;
                return fullName;
            }
        }

        /* LOCAL STORAGE FALLBACK */
        try {
            const authData = localStorage.getItem("User");

            if (authData) {
                const localUser = JSON.parse(authData);
                const fullName =
                    `${String(localUser.firstName || "").trim()} ${String(localUser.lastName || "").trim()}`.trim();

                if (fullName) return fullName;
            }
        } catch (error) {
            console.log("LocalStorage error:", error);
        }

        return "";
    } catch (error) {
        console.error("GET USER ERROR:", error);
        return "";
    }
}

/* =========================================================
   FORMAT HELPERS
========================================================= */

function formatDate(dateString) {
    if (!dateString) return "";

    const date = new Date(dateString);

    if (isNaN(date.getTime())) return dateString;

    return date.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "long",
        year: "numeric"
    });
}

function formatText(value) {
    if (value === null || value === undefined || value === "") return "";
    return value;
}

/* =========================================================
   ATTACHMENTS
========================================================= */

async function downloadAttachment(file) {
    try {
        const storedName =
            file?.stored_name ||
            (file?.file_url
                ? decodeURIComponent(String(file.file_url).split("/").pop().split("?")[0])
                : "");

        if (!storedName) {
            throw new Error("Attachment filename is missing");
        }

        const downloadUrl =
            `${API_BASE}/enquiry_report.php?download=1` +
            `&stored_name=${encodeURIComponent(storedName)}` +
            `&filename=${encodeURIComponent(file?.original_name || storedName)}`;

        // The PHP endpoint sends Content-Disposition: attachment
        // with the original filename.
        const link = document.createElement("a");
        link.href = downloadUrl;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    } catch (error) {
        console.error("ATTACHMENT DOWNLOAD ERROR:", error);
    }
}

function getAttachmentIcon(file) {
    const type = String(file?.file_type || "").toLowerCase();
    const name = String(file?.original_name || "").toLowerCase();

    if (type.startsWith("image/")) return "🖼️";

    if (type === "application/pdf" || name.endsWith(".pdf")) return "📕";

    if (type.includes("word") || name.endsWith(".doc") || name.endsWith(".docx")) return "📝";

    if (
        type.includes("excel") ||
        type.includes("spreadsheet") ||
        name.endsWith(".xls") ||
        name.endsWith(".xlsx")
    ) return "📊";

    if (type.includes("zip") || name.endsWith(".zip") || name.endsWith(".rar")) return "🗜️";

    return "📎";
}

function parseAttachmentList(value) {
    if (Array.isArray(value)) return value;

    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);
            if (Array.isArray(parsed)) return parsed;
        } catch (error) {
            console.warn("Invalid attachment JSON:", error);
        }
    }

    return [];
}

/* =========================================================
   CAME FROM (source page)
   Enquiries typed on this page are "Enquiry Capture". Calls saved
   with "Enquiry: Yes" on Solar New Leads, New Lead Gen and Sales
   CRM are added here by enquiry_report.php?call_enquiry=1.
   Older rows saved before this column existed show as Enquiry Capture.
========================================================= */

const DEFAULT_SOURCE_PAGE = "Enquiry Capture";

const SOURCE_PAGE_STYLES = {
    "Enquiry Capture": { icon: "✍️", backgroundColor: "#f1f3f5", border: "1px solid #ced4da", color: "#495057" },
    "Solar New Leads": { icon: "☀️", backgroundColor: "#fff8e1", border: "1px solid #ffca28", color: "#8a5a00" },
    "New Lead Gen": { icon: "🧲", backgroundColor: "#e3f2fd", border: "1px solid #64b5f6", color: "#0d47a1" },
    "Sales CRM": { icon: "📊", backgroundColor: "#f3e5f5", border: "1px solid #ba68c8", color: "#4a148c" }
};

const SOURCE_PAGE_OPTIONS = Object.keys(SOURCE_PAGE_STYLES);

function getSourcePage(item) {
    return String(item?.source_page || "").trim() || DEFAULT_SOURCE_PAGE;
}

function SourcePageBadge({ item }) {
    const page = getSourcePage(item);

    /* Typed here in Enquiry Capture: no badge, only call enquiries get one. */
    if (page === DEFAULT_SOURCE_PAGE) return null;

    const { icon, ...style } = SOURCE_PAGE_STYLES[page] || SOURCE_PAGE_STYLES[DEFAULT_SOURCE_PAGE];

    return (
        <span
            title={`Enquiry got on a call in ${page}`}
            style={{
                display: "inline-block",
                marginTop: "4px",
                padding: "2px 8px",
                borderRadius: "6px",
                fontSize: "11px",
                fontWeight: 700,
                whiteSpace: "nowrap",
                ...style
            }}
        >
            {icon} From {page}
        </span>
    );
}

/* =========================================================
   BILLED STATUS
   enquiry_report.php marks a quotation billed with the same rule
   as Quotation Wise: an invoice in Tally refers to it.
========================================================= */

function isBilled(item) {
    return String(item?.billed_status || "").trim() === "Billed";
}

function billedQuotationSet(item) {
    return new Set(
        (Array.isArray(item?.billed_quotation_nos) ? item.billed_quotation_nos : [])
            .map(number => String(number).trim().toLowerCase())
    );
}

function formatBilledTitle(item) {
    const invoices = Array.isArray(item?.billed_invoice_nos) ? item.billed_invoice_nos.filter(Boolean) : [];
    const amount = Number(item?.billed_amount || 0);
    const parts = ["Quotation billed"];
    if (invoices.length) parts.push(`Invoice: ${invoices.join(", ")}`);
    if (amount > 0) parts.push(`Amount: ₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 2 })} (before GST)`);
    return parts.join("\n");
}

/* =========================================================
   TIMER BADGE STYLES
========================================================= */

const timerBadgeBase = {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "82px",
    padding: "8px 12px",
    borderRadius: "8px",
    fontSize: "14px",
    fontWeight: 800,
    fontFamily: "monospace",
    letterSpacing: "0.5px",
    whiteSpace: "nowrap",
    boxSizing: "border-box"
};

function getTimerBadgeStyle(state, quotationMade) {
    switch (state) {
        case "green":
            return { ...timerBadgeBase, backgroundColor: "#e8f5e9", border: "1px solid #81c784", color: "#1b5e20" };

        case "orange":
            return { ...timerBadgeBase, backgroundColor: "#fff3cd", border: "1px solid #ffb300", color: "#8a4b00" };

        case "red":
            return { ...timerBadgeBase, backgroundColor: "#ffebee", border: "1px solid #ef5350", color: "#b71c1c" };

        case "timeout":
            return {
                ...timerBadgeBase,
                backgroundColor: quotationMade ? "#f8f9fa" : "#dc3545",
                border: quotationMade ? "1px solid #adb5bd" : "2px solid #b02a37",
                color: quotationMade ? "#495057" : "#ffffff",
                fontSize: "12px",
                fontWeight: 900,
                fontFamily: "Arial, sans-serif",
                letterSpacing: "normal"
            };

        case "waiting":
            return {
                ...timerBadgeBase,
                backgroundColor: "#f1f3f5",
                border: "1px solid #adb5bd",
                color: "#495057",
                fontSize: "12px",
                fontFamily: "Arial, sans-serif",
                letterSpacing: "normal"
            };

        default:
            return {
                ...timerBadgeBase,
                backgroundColor: "#f8f9fa",
                border: "1px solid #dee2e6",
                color: "#6c757d",
                fontWeight: 700,
                letterSpacing: "normal"
            };
    }
}

function getTimerTitle(state, quotationMade) {
    if (state === "waiting") return "Waiting for the previous enquiry timer to finish";

    if (state === "timeout") {
        return quotationMade
            ? "Quotation was made after the timer expired"
            : "Quotation time expired and no quotation has been made";
    }

    return "Time available for quotation preparation";
}

/* =========================================================
   MAIN COMPONENT
========================================================= */

/* =========================================================
   TABLE ROW
   Memoized so the timer tick and polling only re-render the
   rows whose data or timer label actually changed.
========================================================= */

const EnquiryRow = memo(function EnquiryRow({ item, slNo, timerState, timerLabel, onEdit, canQuote }) {
    const timer = { state: timerState, label: timerLabel };

    const quotationMade =
        String(item.sales_order_no || "").trim().length > 0;

    const timerExpiredWithoutQuotation =
        timer.state === "timeout" && !quotationMade;

    const rowCellStyle = timerExpiredWithoutQuotation
        ? {
            backgroundColor: "#fff1f2",
            color: "#7f1d1d",
            borderBottom: "1px solid #fecaca"
        }
        : isBilled(item)
            ? { backgroundColor: "#f0fdf4" }
            : undefined;

    const itemAttachments = parseAttachmentList(item.attachments);

    const displayRemarks = resolveRemarks(item.remarks, item.sales_order_no);

    const negotiationBadge = getTechnicalClarificationBadge(item) || getNegotiationBadge(item);

    const billed = isBilled(item);
    const billedNumbers = billedQuotationSet(item);

    return (
        <tr
            className="enquiry-row"
            onDoubleClick={() => onEdit(item)}
            title="Double-click to edit"
        >

            {/* SL NO */}
            <td style={rowCellStyle} className="slno-cell">
                {slNo}
            </td>

            {/* TIMER */}
            <td style={rowCellStyle} className="timer-cell">
                <span
                    style={getTimerBadgeStyle(timer.state, quotationMade)}
                    title={getTimerTitle(timer.state, quotationMade)}
                >
                    {timer.state === "waiting" ? "WAITING" : timer.label}
                </span>
            </td>

            {/* ENQUIRY NO */}
            <td style={rowCellStyle}>
                <span className="enquiry-number">{item.enquiry_no}</span>
            </td>

            {/* ADDED BY */}
            <td style={rowCellStyle}>{formatText(item.added_by)}</td>

            {/* SOURCE + the page it came from */}
            <td style={rowCellStyle}>
                <div>{formatText(item.enquiry_source)}</div>
                <SourcePageBadge item={item} />
            </td>

            {/* ENTERED BY */}
            <td style={rowCellStyle}>{formatText(item.entered_by)}</td>

            {/* ASSIGNED TO */}
            <td style={rowCellStyle}>{formatText(item.assigned_to)}</td>

            {/* BROUGHT BY */}
            <td style={rowCellStyle}>{formatText(item.brought_by)}</td>

            {/* DATE */}
            <td style={rowCellStyle} className="nowrap-cell">
                {formatDate(item.enquiry_date)}
            </td>

            {/* CUSTOMER (sticky left) - a long name wraps onto more lines */}
            <td style={rowCellStyle} className="sticky-customer">
                <div className="customer-name">
                    <strong>{formatText(item.customer_name)}</strong>
                </div>
            </td>

            {/* ADDRESS */}
            <td style={rowCellStyle} className="address-cell">
                <div className="clamp-2" title={item.address || ""}>
                    {formatText(item.address)}
                </div>
            </td>

            {/* PHONE */}
            <td style={rowCellStyle} className="nowrap-cell">
                {formatText(item.phone_number)}
            </td>

            {/* DESCRIPTION */}
            <td style={rowCellStyle} className="description-cell">
                <div className="clamp-2" title={item.description || ""}>
                    {formatText(item.description)}
                </div>
            </td>

            {/* REMARKS */}
            <td style={rowCellStyle} className="remarks-cell">
                {displayRemarks ? (
                    <div
                        className="clamp-2"
                        title={displayRemarks}
                        style={
                            displayRemarks === "Completed"
                                ? { color: "#1b5e20", fontWeight: 700 }
                                : undefined
                        }
                    >
                        {displayRemarks}
                    </div>
                ) : (
                    <span className="no-remarks">No Remarks</span>
                )}

                {negotiationBadge && (
                    <span
                        title={negotiationBadge.title}
                        style={{
                            display: "inline-block",
                            marginTop: "4px",
                            padding: "2px 8px",
                            borderRadius: "6px",
                            fontSize: "12px",
                            fontWeight: 700,
                            whiteSpace: "nowrap",
                            ...negotiationBadge.style
                        }}
                    >
                        {negotiationBadge.label}
                    </span>
                )}
            </td>

            {/* ATTACHMENTS */}
            <td style={rowCellStyle} className="attachments-cell">
                {itemAttachments.length > 0 ? (
                    <div className="attachment-list">
                        {itemAttachments.map((file, attachmentIndex) => (
                            <button
                                type="button"
                                key={file.id || `${file.file_url}-${attachmentIndex}`}
                                className="attachment-file attachment-link-btn"
                                title={`Download ${file.original_name || "Attachment"}`}
                                onClick={() => downloadAttachment(file)}
                            >
                                <span className="attachment-icon">
                                    {getAttachmentIcon(file)}
                                </span>
                                <span className="attachment-name">
                                    {file.original_name || "Attachment"}
                                </span>
                            </button>
                        ))}
                    </div>
                ) : (
                    <span className="no-attachment">No Files</span>
                )}
            </td>

            {/* QUOTATION NO (sticky right) */}
            <td style={rowCellStyle} className="sticky-quotation">
                {item.sales_order_no ? (
                    <div className="quotation-link-list">
                        {String(item.sales_order_no)
                            .split(",")
                            .map(number => number.trim())
                            .filter(Boolean)
                            .map(number => (
                                <Link
                                    key={number}
                                    to={`/quotationwise?quotation=${encodeURIComponent(number)}`}
                                    className="sales-order-badge quotation-link"
                                    title={`Open ${number} in Quotation Wise`}
                                    onDoubleClick={event => event.stopPropagation()}
                                    onMouseEnter={prefetchQuotationWise}
                                    onTouchStart={prefetchQuotationWise}
                                >
                                    {billedNumbers.has(number.toLowerCase()) ? `✅ ${number}` : number}
                                </Link>
                            ))}
                    </div>
                ) : (
                    <span className="not-attached">Not Attached</span>
                )}

                {billed && (
                    <span
                        className="billed-badge"
                        title={formatBilledTitle(item)}
                        style={{
                            display: "block",
                            marginTop: "4px",
                            fontSize: "12px",
                            fontWeight: 800,
                            whiteSpace: "nowrap",
                            color: "#198754"
                        }}
                    >
                        Billed
                        {Array.isArray(item.billed_invoice_nos) && item.billed_invoice_nos.length > 0 && (
                            <span style={{ fontWeight: 600, marginLeft: "4px" }}>
                                ({item.billed_invoice_nos.join(", ")})
                            </span>
                        )}
                    </span>
                )}
            </td>

            {/* ACTION (sticky right) */}
            <td style={rowCellStyle} className="sticky-action">
                <div className="enquiry-actions">
                    <button
                        type="button"
                        className="edit-btn"
                        onClick={() => onEdit(item)}
                    >
                        ✏️ Edit
                    </button>

                    {/* Opens Enquiry → Quotation with this enquiry. The Sales Order
                        goes to Tally and its number comes back to this enquiry.
                        Hidden once the enquiry has a quotation number. */}
                    {canQuote && !quotationMade && (
                        <Link
                            to={`/enquiryquotation?enquiry=${encodeURIComponent(item.id)}`}
                            className="quote-btn"
                            title="Make the quotation: create the Sales Order in Tally from this enquiry"
                            onDoubleClick={event => event.stopPropagation()}
                        >
                            🧾 Quotation
                        </Link>
                    )}
                </div>
            </td>

        </tr>
    );
});

export default function EnquiryReport() {

    /* DATA STATES */
    const [enquiries, setEnquiries] = useState(() => peekCache(ENQUIRY_CACHE_KEY)?.rows || []);
    const enquiriesById = useMemo(
        () => new Map(enquiries.map(row => [String(row.id), row])),
        [enquiries]
    );
    const [loading, setLoading] = useState(false);
    const [lastRefreshed, setLastRefreshed] = useState(null);
    const [saving, setSaving] = useState(false);

    /* MODAL */
    const [showModal, setShowModal] = useState(false);
    const [editing, setEditing] = useState(false);

    /* FORM */
    const [form, setForm] = useState(emptyForm);
    const [remarksMode, setRemarksMode] = useState("Pending Quotation");
    const [quotationEntries, setQuotationEntries] = useState(() => parseQuotationList(""));

    /* SEARCH + FILTER */
    const [searchTerm, setSearchTerm] = useState("");
    const [showPendingOnly, setShowPendingOnly] = useState(false);
    const [showNegotiationOnly, setShowNegotiationOnly] = useState(false);
    const [showTechnicalOnly, setShowTechnicalOnly] = useState(false);
    const [broughtByFilter, setBroughtByFilter] = useState("");
    const [sourcePageFilter, setSourcePageFilter] = useState("");
    const [billedFilter, setBilledFilter] = useState("");

    /* PERIOD FILTER: "" (all) | "day" | "week" | "month" */
    const [periodType, setPeriodType] = useState("");
    const [periodValue, setPeriodValue] = useState("");

    /* MESSAGES */
    const [errorMessage, setErrorMessage] = useState("");
    const [successMessage, setSuccessMessage] = useState("");

    /* USER ROLE */
    const [userRole, setUserRole] = useState("");

    /* NEXT ENQUIRY NUMBER */
    const [nextEnquiryNo, setNextEnquiryNo] = useState("");

    /* NEW FILES / EXISTING FILES */
    const [attachments, setAttachments] = useState([]);
    const [existingAttachments, setExistingAttachments] = useState([]);

    /* =====================================================
       SHARED 40-MINUTE QUOTATION TIMER
       Stored in MySQL through enquiry_report.php so every
       logged-in user sees exactly the same timer.
       Displayed in whole MINUTES only (no seconds).
    ===================================================== */

    const TIMER_DURATION_MINUTES = 40;
    const [timerQueue, setTimerQueue] = useState([]);
    const [timerNow, setTimerNow] = useState(Date.now());

    function formatTimerFromMinutes(remainingMinutes) {
        const safeMinutes = Math.max(0, Math.ceil(remainingMinutes));
        return `${safeMinutes} min`;
    }

    /* id -> timer entry, so each row is a lookup instead of a scan. */
    const timerById = useMemo(() => {
        const map = new Map();
        timerQueue.forEach(item => map.set(String(item.id), item));
        return map;
    }, [timerQueue]);

    function getTimerEntry(enquiryId) {
        return timerById.get(String(enquiryId));
    }

    /* Polling returns the same data most of the time; keep the old
       array then so React skips re-rendering the table. */
    function setTimerQueueIfChanged(next) {
        setTimerQueue(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    }

    function getTimerStatus(enquiryId, quotationNumber = "", remarks = "") {
        const quotationMade = String(quotationNumber || "").trim().length > 0;
        const remarkValue = String(remarks || "").trim();
        const quotationNotPending = remarkValue && remarkValue !== "Pending Quotation";

        if (quotationNotPending) {
            return { state: "completed", minutes: 0, label: "COMPLETED" };
        }

        /* A quotation number means the quotation is already made. */
        if (quotationMade) {
            return { state: "completed", minutes: 0, label: "COMPLETED" };
        }

        const entry = getTimerEntry(enquiryId);

        if (!entry) return { state: "none", minutes: null, label: "—" };

        if (entry.status === "timeout") return { state: "timeout", minutes: 0, label: "TIME OUT" };

        if (entry.status === "completed") return { state: "completed", minutes: 0, label: "COMPLETED" };

        if (!entry.startedAt) return { state: "waiting", minutes: null, label: "WAITING" };

        const elapsedMinutes = (timerNow - Number(entry.startedAt)) / 60000;
        const remainingMinutes = TIMER_DURATION_MINUTES - elapsedMinutes;

        /* Hard 40-minute limit. */
        if (remainingMinutes <= 0) return { state: "timeout", minutes: 0, label: "TIME OUT" };

        const label = formatTimerFromMinutes(remainingMinutes);

        if (remainingMinutes <= 12) return { state: "red", minutes: remainingMinutes, label };

        if (remainingMinutes <= 20) return { state: "orange", minutes: remainingMinutes, label };

        return { state: "green", minutes: remainingMinutes, label };
    }

    async function loadSharedTimerQueue() {
        try {
            const response = await apiFetch(`${API_BASE}/enquiry_report.php?timer=1`, { method: "GET" });
            const result = await response.json();

            if (!response.ok || !result.success) {
                throw new Error(result.message || "Failed to load shared timer");
            }

            setTimerQueueIfChanged(Array.isArray(result.data) ? result.data : []);
        } catch (error) {
            console.error("SHARED TIMER LOAD ERROR:", error);
        }
    }

    useEffect(() => {
        loadSharedTimerQueue();
        const timerSync = setInterval(loadSharedTimerQueue, 10000);
        return () => clearInterval(timerSync);
    }, []);

    useEffect(() => {
        /* The timer shows whole minutes, so a 5-second tick is plenty. */
        const interval = setInterval(() => setTimerNow(Date.now()), 5000);
        return () => clearInterval(interval);
    }, []);

    async function timerAction(action, enquiryId) {
        if (!enquiryId) return;

        try {
            const response = await apiFetch(`${API_BASE}/enquiry_report.php`, {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({ timer_action: action, enquiry_id: String(enquiryId) }).toString()
            });
            const result = await response.json();

            if (!response.ok || !result.success) {
                throw new Error(result.message || `Timer ${action} failed`);
            }

            setTimerQueueIfChanged(Array.isArray(result.data) ? result.data : []);
        } catch (error) {
            console.error(`TIMER ${action.toUpperCase()} ERROR:`, error);
        }
    }

    async function addEnquiryToTimerQueue(enquiryId) { await timerAction("add", enquiryId); }
    async function completeQuotationTimer(enquiryId) { await timerAction("complete", enquiryId); }

    useEffect(() => {
        const activeEntry = timerQueue.find(item => {
            if (item.status !== "active" || !item.startedAt) return false;

            const enquiry = enquiriesById.get(String(item.id));
            const quotationMade = String(enquiry?.sales_order_no || "").trim().length > 0;
            const remarks = String(enquiry?.remarks || "").trim();
            const quotationNotPending = remarks && remarks !== "Pending Quotation";

            return !quotationMade && !quotationNotPending;
        });

        if (!activeEntry) return;

        const elapsedMinutes = (Date.now() - Number(activeEntry.startedAt)) / 60000;
        const remainingMinutes = TIMER_DURATION_MINUTES - elapsedMinutes;

        if (remainingMinutes <= 0) {
            timerAction("timeout", activeEntry.id);
        }
    }, [timerNow, timerQueue, enquiriesById]);

    /* =====================================================
       QUOTATION BUTTON
       Only for people who can open Enquiry → Quotation.
    ===================================================== */

    const [canQuote, setCanQuote] = useState(false);

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, async user => {
            if (!user) {
                setCanQuote(false);
                return;
            }

            try {
                const access = await loadAccess(user.uid);
                setCanQuote(access?.permissions?.["Enquiry To Quotation"] === true);
            } catch (error) {
                console.error("PAGE ACCESS ERROR:", error);
                setCanQuote(false);
            }
        });

        return () => unsubscribe();
    }, []);

    /* =====================================================
       LOGGED-IN USER NAME + ROLE
    ===================================================== */

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, async user => {
            if (!user) {
                setForm(prev => ({ ...prev, added_by: "" }));
                return;
            }

            try {
                const userSnap = await getDoc(doc(db, "Users", user.uid));

                if (userSnap.exists()) {
                    const userData = userSnap.data();
                    const fullName =
                        `${String(userData.firstName || "").trim()} ${String(userData.lastName || "").trim()}`.trim();

                    setForm(prev => ({ ...prev, added_by: fullName }));
                }
            } catch (error) {
                console.error("USER LOAD ERROR:", error);
            }
        });

        return () => unsubscribe();
    }, []);

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, async user => {
            if (!user) {
                setUserRole("");
                return;
            }

            try {
                const roleSnap = await getDoc(doc(db, "roles", user.uid));

                if (roleSnap.exists()) {
                    const adminRole = roleSnap.data().role || "";

                    if (adminRole.toLowerCase().trim() === "admin") {
                        setUserRole("admin");
                        return;
                    }
                }

                const userSnap = await getDoc(doc(db, "Users", user.uid));

                if (userSnap.exists()) {
                    setUserRole(userSnap.data().role || "");
                }
            } catch (err) {
                console.log(err);
            }
        });

        return () => unsubscribe();
    }, []);

    /* =====================================================
       LOAD ENQUIRIES (auto refresh every 60 seconds)
    ===================================================== */

    useEffect(() => {
        // After a full refresh, show the copy saved in the browser while the
        // server answers (a few milliseconds instead of waiting).
        const hadCopy = !!peekCache(ENQUIRY_CACHE_KEY);
        if (hadCopy) {
            setNextEnquiryNo(peekCache(ENQUIRY_CACHE_KEY).nextEnquiryNo || "");
        } else {
            readCache(ENQUIRY_CACHE_KEY).then((saved) => {
                if (saved?.rows && !freshEnquiriesRef.current) {
                    setEnquiries(saved.rows);
                    setNextEnquiryNo(saved.nextEnquiryNo || "");
                    setLoading(false);
                }
            });
        }
        loadEnquiries(hadCopy);

        // Get Quotation Wise ready, so a click on a Quotation No. opens it at once.
        const warmUp = setTimeout(prefetchQuotationWise, 1500);

        const refreshInterval = setInterval(() => {
            loadEnquiries(true);
        }, 60 * 1000);

        return () => {
            clearInterval(refreshInterval);
            clearTimeout(warmUp);
        };
    }, []);

    const freshEnquiriesRef = useRef(false);

    async function loadEnquiries(silent = false) {
        try {
            if (!silent) setLoading(true);

            setErrorMessage("");

            const response = await apiFetch(`${API_BASE}/enquiry_report.php`, { method: "GET" });
            const result = await response.json();

            if (!response.ok || !result.success) {
                throw new Error(result.message || "Failed to load enquiries");
            }

            const enquiryData = result.data || [];

            /* Newest enquiry date first; same date -> highest ID first. */
            enquiryData.sort((a, b) => {
                const dateA = new Date(`${a.enquiry_date}T00:00:00`).getTime();
                const dateB = new Date(`${b.enquiry_date}T00:00:00`).getTime();

                if (dateB !== dateA) return dateB - dateA;

                return (Number(b.id) || 0) - (Number(a.id) || 0);
            });

            freshEnquiriesRef.current = true;
            setEnquiries(prev => (JSON.stringify(prev) === JSON.stringify(enquiryData) ? prev : enquiryData));
            setLastRefreshed(new Date());
            setNextEnquiryNo(result.next_enquiry_no || "");
            writeCache(ENQUIRY_CACHE_KEY, { rows: enquiryData, nextEnquiryNo: result.next_enquiry_no || "" });
        } catch (error) {
            console.error("LOAD ENQUIRIES ERROR:", error);
            setErrorMessage(error.message || "Failed to load enquiries");
        } finally {
            if (!silent) setLoading(false);
        }
    }

    /* =====================================================
       SEARCH + PENDING FILTER
    ===================================================== */

    /* Typing stays responsive; the table filters just behind it. */
    const deferredSearchTerm = useDeferredValue(searchTerm);

    const filteredEnquiries = useMemo(() => {
        const search = deferredSearchTerm.trim().toLowerCase();

        let list = enquiries;

        if (showPendingOnly) {
            list = list.filter(item => {
                const quotationPending = !String(item.sales_order_no || "").trim();
                const remarks = String(item.remarks || "").trim();
                return quotationPending && (remarks === "" || remarks === "Pending Quotation");
            });
        }

        if (showNegotiationOnly) {
            list = list.filter(item =>
                String(item.remarks || "").trim() === NEGOTIATION_REMARK &&
                String(item.negotiation_status || "").trim() !== "Revised"
            );
        }

        if (showTechnicalOnly) {
            list = list.filter(item =>
                String(item.remarks || "").trim() === TECHNICAL_CLARIFICATION_REMARK
            );
        }

        if (broughtByFilter) {
            const wanted = broughtByFilter.toLowerCase();
            list = list.filter(item =>
                String(item.brought_by || "").trim().toLowerCase() === wanted
            );
        }

        if (sourcePageFilter === "calls") {
            list = list.filter(item => getSourcePage(item) !== DEFAULT_SOURCE_PAGE);
        } else if (sourcePageFilter) {
            list = list.filter(item => getSourcePage(item) === sourcePageFilter);
        }

        if (billedFilter === "billed") {
            list = list.filter(isBilled);
        } else if (billedFilter === "not_billed") {
            list = list.filter(item => !isBilled(item));
        }

        if (periodType && periodValue) {
            list = list.filter(item => {
                if (periodType === "day") return String(item.enquiry_date || "").slice(0, 10) === periodValue;
                if (periodType === "week") return getWeekKey(item.enquiry_date) === periodValue;
                if (periodType === "month") return getMonthKey(item.enquiry_date) === periodValue;
                return true;
            });
        }

        if (!search) return list;

        return list.filter(item =>
            [
                item.enquiry_no,
                item.customer_name,
                item.address,
                item.phone_number,
                item.enquiry_source,
                item.entered_by,
                item.description,
                item.added_by,
                item.assigned_to,
                item.brought_by,
                item.sales_order_no,
                resolveRemarks(item.remarks, item.sales_order_no),
                item.linked_quotation_no,
                Array.isArray(item.linked_quotation_nos) ? item.linked_quotation_nos.join(" ") : "",
                getSourcePage(item),
                isBilled(item) ? "billed" : "",
                Array.isArray(item.billed_invoice_nos) ? item.billed_invoice_nos.join(" ") : ""
            ]
                .filter(Boolean)
                .some(value => String(value).toLowerCase().includes(search))
        );
    }, [
        enquiries,
        deferredSearchTerm,
        showPendingOnly,
        showNegotiationOnly,
        showTechnicalOnly,
        broughtByFilter,
        sourcePageFilter,
        billedFilter,
        periodType,
        periodValue
    ]);

    /* Dropdown options built from the loaded enquiries. */
    const broughtByOptions = useMemo(() => {
        const names = new Map();
        enquiries.forEach(item => {
            const name = String(item.brought_by || "").trim();
            if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
        });
        return [...names.values()].sort((a, b) => a.localeCompare(b));
    }, [enquiries]);

    const weekOptions = useMemo(() => {
        const keys = new Set([getWeekKey(getTodayKey())]);
        enquiries.forEach(item => {
            const key = getWeekKey(item.enquiry_date);
            if (key) keys.add(key);
        });
        return [...keys].sort().reverse();
    }, [enquiries]);

    const monthOptions = useMemo(() => {
        const keys = new Set([getTodayKey().slice(0, 7)]);
        enquiries.forEach(item => {
            const key = getMonthKey(item.enquiry_date);
            if (key) keys.add(key);
        });
        return [...keys].sort().reverse();
    }, [enquiries]);

    /* Switching day/week/month starts on the current period. */
    function handlePeriodTypeChange(type) {
        setPeriodType(type);
        const today = getTodayKey();
        if (type === "day") setPeriodValue(today);
        else if (type === "week") setPeriodValue(getWeekKey(today));
        else if (type === "month") setPeriodValue(today.slice(0, 7));
        else setPeriodValue("");
    }

    /* =====================================================
       ADD ENQUIRY
    ===================================================== */

    async function handleAddEnquiry() {
        setEditing(false);
        setRemarksMode("Pending Quotation");
        setQuotationEntries(parseQuotationList(""));
        setErrorMessage("");
        setSuccessMessage("");
        setAttachments([]);
        setExistingAttachments([]);

        const userName = await getCurrentUserName();

        setForm({
            ...emptyForm,
            enquiry_date: new Date().toISOString().split("T")[0],
            enquiry_no: nextEnquiryNo || "Loading...",
            added_by: userName
        });

        setShowModal(true);
    }

    /* =====================================================
       EDIT
    ===================================================== */

    function handleEdit(item) {
        setEditing(true);

        /* If a quotation number exists and the remark is still pending,
           treat it as Completed. */
        const existingRemarks = resolveRemarks(item.remarks, item.sales_order_no);

        setRemarksMode(
            !existingRemarks || REMARK_OPTIONS.includes(existingRemarks)
                ? (existingRemarks || "Pending Quotation")
                : "Other"
        );

        setQuotationEntries(parseQuotationList(item.sales_order_no));

        setErrorMessage("");
        setSuccessMessage("");
        setAttachments([]);
        setExistingAttachments(parseAttachmentList(item.attachments));

        setForm({
            id: item.id,
            enquiry_no: item.enquiry_no || "",
            enquiry_date: item.enquiry_date || "",
            customer_name: item.customer_name || "",
            address: item.address || "",
            phone_number: item.phone_number || "",
            enquiry_source: item.enquiry_source || "",
            description: item.description || "",
            added_by: item.added_by || "",
            assigned_to: item.assigned_to || "",
            brought_by: item.brought_by || "",
            sales_order_no: item.sales_order_no || "",
            remarks: existingRemarks || "Pending Quotation",
            negotiation_details: ""
        });

        setShowModal(true);
    }

    /* Stable reference so memoized rows don't re-render. */
    const handleEditRef = useRef(handleEdit);
    handleEditRef.current = handleEdit;
    const editEnquiry = useCallback(item => handleEditRef.current(item), []);

    /* =====================================================
       ATTACHMENT HANDLERS
    ===================================================== */

    function removeExistingAttachment(index) {
        setExistingAttachments(prev => prev.filter((_, i) => i !== index));
    }

    function handleAttachmentChange(event) {
        const files = Array.from(event.target.files || []);

        if (!files.length) return;

        setAttachments(prev => [...prev, ...files]);
        event.target.value = "";
    }

    function removeNewAttachment(index) {
        setAttachments(prev => prev.filter((_, i) => i !== index));
    }

    /* =====================================================
       CLOSE MODAL
    ===================================================== */

    function closeModal() {
        if (saving) return;

        setShowModal(false);
        setEditing(false);
        setErrorMessage("");
        setSuccessMessage("");
        setAttachments([]);
        setExistingAttachments([]);
    }

    /* =====================================================
       INPUT CHANGE
       Typing a quotation number switches "Pending Quotation"
       to "Completed"; clearing it switches back.
    ===================================================== */

    function handleChange(event) {
        const { name, value } = event.target;

        if (name === "sales_order_no") {
            applyQuotationNo(value);
            return;
        }

        setForm(prev => ({ ...prev, [name]: value }));
    }

    /* Updates one part (mode, number, financial year or free text)
       of one quotation entry and rebuilds the saved value. */
    function handleQuotationPartChange(index, part, value) {
        const nextValue = part === "number" ? value.replace(/\D/g, "") : value;
        updateQuotationEntries(quotationEntries.map((entry, i) =>
            i === index ? { ...entry, [part]: nextValue } : entry
        ));
    }

    function addQuotationEntry() {
        updateQuotationEntries([...quotationEntries, parseQuotationNo("")]);
    }

    function removeQuotationEntry(index) {
        const next = quotationEntries.filter((_, i) => i !== index);
        updateQuotationEntries(next.length ? next : [parseQuotationNo("")]);
    }

    function updateQuotationEntries(entries) {
        setQuotationEntries(entries);
        applyQuotationNo(buildQuotationList(entries));
    }

    function applyQuotationNo(value) {
        const hasQuotation = value.trim().length > 0;

        setForm(prev => {
            let remarks = prev.remarks;

            if (hasQuotation && (!remarks || remarks === "Pending Quotation")) {
                remarks = "Completed";
            } else if (!hasQuotation && remarks === "Completed") {
                remarks = "Pending Quotation";
            }

            return { ...prev, sales_order_no: value, remarks };
        });

        setRemarksMode(prevMode => {
            if (hasQuotation && prevMode === "Pending Quotation") return "Completed";
            if (!hasQuotation && prevMode === "Completed") return "Pending Quotation";
            return prevMode;
        });
    }

    /* =====================================================
       SAVE / UPDATE
    ===================================================== */

    async function handleSubmit(event) {
        event.preventDefault();

        setErrorMessage("");
        setSuccessMessage("");

        if (!form.enquiry_date) {
            setErrorMessage("Please select the enquiry date.");
            return;
        }

        if (!form.customer_name.trim()) {
            setErrorMessage("Please enter customer name.");
            return;
        }

        if (!form.added_by.trim()) {
            setErrorMessage("Unable to identify the logged-in user.");
            return;
        }

        if (!form.enquiry_source.trim()) {
            setErrorMessage("Please select the enquiry source.");
            return;
        }

        if (remarksMode === "Other" && !String(form.remarks || "").trim()) {
            setErrorMessage("Please enter a remark when Other is selected.");
            return;
        }

        if (form.remarks === NEGOTIATION_REMARK && !form.sales_order_no.trim()) {
            setErrorMessage("Enter the quotation number before choosing Negotiation.");
            return;
        }

        try {
            setSaving(true);

            const isEdit = editing && form.id;

            /* Quotation number attached -> remark becomes Completed. */
            const finalRemarks = resolveRemarks(form.remarks, form.sales_order_no);

            const formData = new FormData();

            formData.append("enquiry_date", form.enquiry_date);
            formData.append("customer_name", form.customer_name.trim());
            formData.append("address", form.address.trim());
            formData.append("phone_number", form.phone_number.trim());
            formData.append("enquiry_source", form.enquiry_source.trim());
            formData.append("description", form.description.trim());
            formData.append("added_by", form.added_by.trim());
            formData.append("assigned_to", form.assigned_to.trim());
            formData.append("brought_by", form.brought_by.trim());
            formData.append("sales_order_no", form.sales_order_no.trim());
            formData.append("remarks", finalRemarks);
            formData.append("negotiation_details", String(form.negotiation_details || "").trim());
            formData.append("requested_by", (await getCurrentUserName()) || form.added_by.trim());

            if (isEdit) {
                formData.append("id", form.id);
                formData.append("keep_attachments", JSON.stringify(existingAttachments));
            }

            attachments.forEach(file => {
                formData.append("attachments[]", file, file.name);
            });

            const response = await apiFetch(`${API_BASE}/enquiry_report.php`, {
                method: "POST",
                body: formData
            });

            const result = await response.json();

            if (!response.ok || !result.success) {
                throw new Error(result.message || "Failed to save enquiry");
            }

            /* FAST UPDATE: update UI immediately; refresh/timer run in background. */
            const savedId = result.data?.id || form.id;

            const quotationNumber = String(form.sales_order_no || "").trim();
            const remarkValue = finalRemarks;
            const shouldCompleteTimer =
                Boolean(quotationNumber) ||
                (Boolean(remarkValue) && remarkValue !== "Pending Quotation");

            /* The person who added the enquiry entered the quotation
               themselves -> no "Quotation Ready" notification needed. */
            const savedQuotationNo = String(result.data?.sales_order_no || quotationNumber).trim();
            if (savedId && savedQuotationNo) {
                getCurrentUserName().then(currentUser => {
                    const addedBy = String(result.data?.added_by || form.added_by || "").trim().toLowerCase();
                    if (!currentUser || currentUser.trim().toLowerCase() !== addedBy) return;

                    return apiFetch(`${API_BASE}/enquiry_report.php`, {
                        method: "POST",
                        headers: { "Content-Type": "application/x-www-form-urlencoded" },
                        body: new URLSearchParams({
                            quotation_ready_ack: "1",
                            enquiry_id: String(savedId),
                            quotation_no: savedQuotationNo
                        }).toString()
                    });
                }).catch(error => console.error("QUOTATION READY ACK ERROR:", error));
            }

            if (isEdit) {
                setEnquiries(prev =>
                    prev.map(item =>
                        String(item.id) === String(savedId)
                            ? {
                                ...item,
                                ...form,
                                remarks: finalRemarks,
                                id: savedId,
                                enquiry_no: result.data?.enquiry_no || form.enquiry_no,
                                attachments: result.data?.attachments ?? item.attachments
                            }
                            : item
                    )
                );

                loadEnquiries(true).catch(error =>
                    console.error("BACKGROUND ENQUIRY REFRESH ERROR:", error)
                );

                if (savedId && shouldCompleteTimer) {
                    completeQuotationTimer(savedId).catch(error =>
                        console.error("COMPLETE QUOTATION TIMER ERROR:", error)
                    );
                }
            } else {
                loadEnquiries(true).catch(error =>
                    console.error("BACKGROUND ENQUIRY REFRESH ERROR:", error)
                );

                if (savedId) {
                    addEnquiryToTimerQueue(savedId).catch(error =>
                        console.error("ADD TIMER ERROR:", error)
                    );

                    if (shouldCompleteTimer) {
                        completeQuotationTimer(savedId).catch(error =>
                            console.error("COMPLETE QUOTATION TIMER ERROR:", error)
                        );
                    }
                }
            }

            const baseMessage = isEdit
                ? "Enquiry updated successfully."
                : `Enquiry ${result.data?.enquiry_no || ""} added successfully.`;

            if (result.negotiation_error) {
                setErrorMessage(result.negotiation_error);
            }

            setSuccessMessage(
                result.negotiation_requested
                    ? `${baseMessage} Quotation team notified for negotiation rework.`
                    : baseMessage
            );

            setTimeout(() => {
                setShowModal(false);
                setSuccessMessage("");
                setEditing(false);
                setAttachments([]);
                setExistingAttachments([]);
            }, 700);
        } catch (error) {
            console.error("SAVE ERROR:", error);
            setErrorMessage(error.message || "Failed to save enquiry.");
        } finally {
            setSaving(false);
        }
    }

    /* =====================================================
       RENDER
    ===================================================== */

    return (
        <>
            <Banner />

            <div className="enquiry-page">

                {/* ================= HEADER ================= */}

                <div className="enquiry-top-section">

                    <div className="enquiry-header">
                        <div className="enquiry-header-title">
                            <h1>Enquiry Capture</h1>
                            <p>Manage customer enquiries and attachments.</p>
                        </div>

                        <button className="add-enquiry-btn" onClick={handleAddEnquiry}>
                            <span className="add-icon">+</span>
                            Add Enquiry
                        </button>
                    </div>

                    <div className="enquiry-refresh-info">
                        <span>
                            Last refreshed:{" "}
                            {lastRefreshed
                                ? lastRefreshed.toLocaleTimeString("en-IN", {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                    second: "2-digit"
                                })
                                : "Loading..."}
                        </span>
                    </div>

                    <div className="enquiry-toolbar">

                        <div className="enquiry-search-wrapper">
                            <span className="search-icon">🔍</span>

                            <input
                                type="text"
                                value={searchTerm}
                                onChange={e => setSearchTerm(e.target.value)}
                                placeholder="Search enquiry, customer, phone, assigned to..."
                                className="enquiry-search"
                            />

                            {searchTerm && (
                                <button
                                    type="button"
                                    className="clear-search"
                                    onClick={() => setSearchTerm("")}
                                >
                                    ×
                                </button>
                            )}
                        </div>

                        <label className="pending-filter">
                            <input
                                type="checkbox"
                                checked={showPendingOnly}
                                onChange={e => setShowPendingOnly(e.target.checked)}
                            />
                            Pending quotation only
                        </label>

                        <label className="pending-filter">
                            <input
                                type="checkbox"
                                checked={showNegotiationOnly}
                                onChange={e => setShowNegotiationOnly(e.target.checked)}
                            />
                            Negotiation rework pending
                        </label>

                        <label className="pending-filter">
                            <input
                                type="checkbox"
                                checked={showTechnicalOnly}
                                onChange={e => setShowTechnicalOnly(e.target.checked)}
                            />
                            Technical clarification pending
                        </label>

                        <div className="toolbar-filter">
                            <label>
                                Brought By
                                <select
                                    value={broughtByFilter}
                                    onChange={e => setBroughtByFilter(e.target.value)}
                                >
                                    <option value="">All</option>
                                    {broughtByOptions.map(name => (
                                        <option key={name} value={name}>{name}</option>
                                    ))}
                                </select>
                            </label>
                        </div>

                        <div className="toolbar-filter">
                            <label>
                                Came From
                                <select
                                    value={sourcePageFilter}
                                    onChange={e => setSourcePageFilter(e.target.value)}
                                >
                                    <option value="">All pages</option>
                                    <option value="calls">All calls (Solar / Lead Gen / CRM)</option>
                                    {SOURCE_PAGE_OPTIONS.map(page => (
                                        <option key={page} value={page}>{page}</option>
                                    ))}
                                </select>
                            </label>
                        </div>

                        <div className="toolbar-filter">
                            <label>
                                Billed
                                <select
                                    value={billedFilter}
                                    onChange={e => setBilledFilter(e.target.value)}
                                >
                                    <option value="">All</option>
                                    <option value="billed">Billed</option>
                                    <option value="not_billed">Not billed</option>
                                </select>
                            </label>
                        </div>

                        <div className="toolbar-filter">
                            <label>
                                Period
                                <select
                                    value={periodType}
                                    onChange={e => handlePeriodTypeChange(e.target.value)}
                                >
                                    <option value="">All dates</option>
                                    <option value="day">Day</option>
                                    <option value="week">Week</option>
                                    <option value="month">Month</option>
                                </select>
                            </label>

                            {periodType === "day" && (
                                <input
                                    type="date"
                                    value={periodValue}
                                    onChange={e => setPeriodValue(e.target.value)}
                                />
                            )}

                            {periodType === "week" && (
                                <select value={periodValue} onChange={e => setPeriodValue(e.target.value)}>
                                    {weekOptions.map(key => (
                                        <option key={key} value={key}>{formatWeekKey(key)}</option>
                                    ))}
                                </select>
                            )}

                            {periodType === "month" && (
                                <select value={periodValue} onChange={e => setPeriodValue(e.target.value)}>
                                    {monthOptions.map(key => (
                                        <option key={key} value={key}>{formatMonthKey(key)}</option>
                                    ))}
                                </select>
                            )}

                            {periodType && (
                                <button
                                    type="button"
                                    className="toolbar-filter-clear"
                                    onClick={() => handlePeriodTypeChange("")}
                                    title="Clear period filter"
                                >
                                    ×
                                </button>
                            )}
                        </div>

                        <div className="enquiry-count">
                            {loading
                                ? "Loading..."
                                : `${filteredEnquiries.length} Enquir${filteredEnquiries.length !== 1 ? "ies" : "y"}`}
                        </div>

                    </div>

                </div>

                {/* ================= TABLE ================= */}

                <div className="enquiry-table-container">

                    {loading ? (

                        <div className="enquiry-loading">Loading enquiries...</div>

                    ) : filteredEnquiries.length === 0 ? (

                        <div className="enquiry-empty">
                            <div className="empty-icon">📋</div>
                            <h3>No enquiries found</h3>
                            <p>Click "Add Enquiry" to create your first enquiry.</p>
                        </div>

                    ) : (

                        <table className="enquiry-table">

                            <thead>
                                <tr>
                                    <th className="slno-column">Sl No.</th>
                                    <th className="timer-column">Timer</th>
                                    <th>Enquiry No</th>
                                    <th>Added By</th>
                                    <th>Enquiry Source</th>
                                    <th>Entered By</th>
                                    <th>Assigned To</th>
                                    <th>Bought By</th>
                                    <th>Date</th>
                                    <th className="sticky-customer">Customer Name</th>
                                    <th className="address-column">Address</th>
                                    <th>Phone No</th>
                                    <th className="description-column">Description</th>
                                    <th className="remarks-column">Remarks</th>
                                    <th className="attachments-column">Attachments</th>
                                    <th className="sticky-quotation">Quotation No.</th>
                                    <th className="sticky-action">Action</th>
                                </tr>
                            </thead>

                            <tbody>
                                {filteredEnquiries.map((item, index) => {
                                    const timer = getTimerStatus(item.id, item.sales_order_no, item.remarks);

                                    return (
                                        <EnquiryRow
                                            key={item.id}
                                            item={item}
                                            slNo={filteredEnquiries.length - index}
                                            timerState={timer.state}
                                            timerLabel={timer.label}
                                            onEdit={editEnquiry}
                                            canQuote={canQuote}
                                        />
                                    );
                                })}
                            </tbody>

                        </table>

                    )}

                </div>

                {/* ================= MODAL ================= */}

                {showModal &&
                    typeof document !== "undefined" &&
                    createPortal(
                        <div
                            className="enquiry-modal-overlay"
                            style={{
                                position: "fixed",
                                inset: 0,
                                zIndex: 2147483647,
                                width: "100vw",
                                height: "100vh",
                                display: "flex",
                                alignItems: "flex-start",
                                justifyContent: "center",
                                padding: "20px",
                                boxSizing: "border-box",
                                overflowY: "auto"
                            }}
                            onMouseDown={e => {
                                if (e.target === e.currentTarget) closeModal();
                            }}
                        >
                            <div
                                className="enquiry-modal"
                                style={{
                                    position: "relative",
                                    zIndex: 2147483647,
                                    maxHeight: "calc(100vh - 40px)",
                                    overflowY: "auto"
                                }}
                            >

                                {/* HEADER */}
                                <div className="enquiry-modal-header">
                                    <div>
                                        <h2>{editing ? "Edit Enquiry" : "Add Enquiry"}</h2>
                                        <p>
                                            {editing
                                                ? "Update enquiry details and attachments."
                                                : "Enter the enquiry details and attach documents."}
                                        </p>
                                    </div>

                                    <button
                                        type="button"
                                        className="modal-close-btn"
                                        onClick={closeModal}
                                        disabled={saving}
                                    >
                                        ×
                                    </button>
                                </div>

                                {/* MESSAGES */}
                                {errorMessage && (
                                    <div className="enquiry-alert enquiry-alert-error modal-alert">
                                        {errorMessage}
                                    </div>
                                )}

                                {successMessage && (
                                    <div className="enquiry-alert enquiry-alert-success modal-alert">
                                        {successMessage}
                                    </div>
                                )}

                                {/* FORM */}
                                <form className="enquiry-form" onSubmit={handleSubmit}>

                                    {/* ENQUIRY NO + DATE */}
                                    <div className="form-row">
                                        <div className="form-group">
                                            <label>Enquiry No.</label>
                                            <input
                                                type="text"
                                                value={form.enquiry_no || "Loading..."}
                                                readOnly
                                                className="readonly-input"
                                            />
                                            <small>Automatically generated.</small>
                                        </div>

                                        <div className="form-group">
                                            <label>
                                                Date <span className="required">*</span>
                                            </label>
                                            <input
                                                type="date"
                                                name="enquiry_date"
                                                value={form.enquiry_date}
                                                onChange={handleChange}
                                                required
                                            />
                                        </div>
                                    </div>

                                    {/* CUSTOMER */}
                                    <div className="form-group">
                                        <label>
                                            Customer Name <span className="required">*</span>
                                        </label>
                                        <input
                                            type="text"
                                            name="customer_name"
                                            value={form.customer_name}
                                            onChange={handleChange}
                                            placeholder="Enter customer name"
                                            required
                                        />
                                    </div>

                                    {/* ADDRESS */}
                                    <div className="form-group">
                                        <label>Address</label>
                                        <textarea
                                            name="address"
                                            value={form.address}
                                            onChange={handleChange}
                                            placeholder="Enter customer address"
                                            rows="3"
                                        />
                                    </div>

                                    {/* PHONE + SOURCE */}
                                    <div className="form-row">
                                        <div className="form-group">
                                            <label>Phone Number</label>
                                            <input
                                                type="tel"
                                                name="phone_number"
                                                value={form.phone_number}
                                                onChange={handleChange}
                                                placeholder="Enter phone number"
                                            />
                                        </div>

                                        <div className="form-group">
                                            <label>
                                                Enquiry Source <span className="required">*</span>
                                            </label>
                                            <select
                                                name="enquiry_source"
                                                value={form.enquiry_source}
                                                onChange={handleChange}
                                                required
                                            >
                                                <option value="">Select Source</option>
                                                <option value="WhatsApp">WhatsApp</option>
                                                <option value="Phone">Phone</option>
                                                <option value="Email">Email</option>
                                                <option value="SMS">SMS</option>
                                                <option value="Walk In">Walk In</option>
                                            </select>
                                        </div>
                                    </div>

                                    {/* ADDED BY */}
                                    <div className="form-group">
                                        <label>Added By</label>
                                        <input
                                            type="text"
                                            value={form.added_by}
                                            readOnly
                                            className="readonly-input"
                                        />
                                        <small>Automatically taken from logged-in user.</small>
                                    </div>

                                    {/* ASSIGNED TO + BROUGHT BY */}
                                    <div className="form-row">
                                        <div className="form-group">
                                            <label>Assigned To</label>
                                            <input
                                                type="text"
                                                name="assigned_to"
                                                value={form.assigned_to}
                                                onChange={handleChange}
                                                placeholder="Enter assigned person"
                                            />
                                        </div>

                                        <div className="form-group">
                                            <label>Brought By</label>
                                            <input
                                                type="text"
                                                name="brought_by"
                                                value={form.brought_by}
                                                onChange={handleChange}
                                                placeholder="Enter person who brought this enquiry"
                                            />
                                        </div>
                                    </div>

                                    {/* DESCRIPTION */}
                                    <div className="form-group">
                                        <label>Description</label>
                                        <textarea
                                            name="description"
                                            value={form.description}
                                            onChange={handleChange}
                                            placeholder="Enter enquiry description / requirement"
                                            rows="5"
                                        />
                                    </div>

                                    {/* REMARKS */}
                                    <div className="form-group">
                                        <label>Remarks</label>

                                        <select
                                            value={remarksMode}
                                            onChange={event => {
                                                const value = event.target.value;
                                                setRemarksMode(value);
                                                setForm(prev => ({
                                                    ...prev,
                                                    remarks: value === "Other" ? "" : value
                                                }));
                                            }}
                                        >
                                            {REMARK_OPTIONS.map(option => (
                                                <option key={option} value={option}>{option}</option>
                                            ))}
                                            <option value="Other">Other</option>
                                        </select>

                                        {remarksMode === "Other" && (
                                            <>
                                                <textarea
                                                    name="remarks"
                                                    value={form.remarks}
                                                    onChange={handleChange}
                                                    placeholder="Enter your remarks..."
                                                    rows="4"
                                                    style={{ marginTop: "8px" }}
                                                />
                                                <small>Enter your custom remark when Other is selected.</small>
                                            </>
                                        )}

                                        {remarksMode === NEGOTIATION_REMARK && (
                                            <>
                                                <textarea
                                                    name="negotiation_details"
                                                    value={form.negotiation_details}
                                                    onChange={handleChange}
                                                    placeholder="Negotiation details for the quotation team (e.g. customer asks 5% discount)..."
                                                    rows="3"
                                                    style={{ marginTop: "8px" }}
                                                />
                                                <small>
                                                    Changing the remark to Negotiation and saving sends a rework alert to the quotation team (Sion and Rahida).
                                                    Quotation No. is required.
                                                </small>
                                            </>
                                        )}

                                        {(remarksMode === NEGOTIATION_REMARK || remarksMode === TECHNICAL_CLARIFICATION_REMARK) && (
                                            <small style={{ display: "block", marginTop: "4px" }}>
                                                The person who added this enquiry will be notified of this status.
                                            </small>
                                        )}

                                        {remarksMode === TECHNICAL_CLARIFICATION_REMARK && (
                                            <small style={{ display: "block", marginTop: "4px" }}>
                                                Shows as "Clarification pending" until the remark is changed to Technical Clarification Solved.
                                            </small>
                                        )}
                                    </div>

                                    {/* ATTACHMENTS */}
                                    <div className="form-group">
                                        <label>Attachments</label>

                                        <input type="file" multiple onChange={handleAttachmentChange} />

                                        <small>
                                            You can select multiple files such as PDF, JPG, PNG, Word, Excel and other documents.
                                        </small>

                                        {/* EXISTING ATTACHMENTS */}
                                        {existingAttachments.length > 0 && (
                                            <div className="selected-attachments">
                                                <div className="attachment-section-title">Existing Attachments</div>

                                                {existingAttachments.map((file, attachmentIndex) => (
                                                    <div
                                                        className="selected-attachment"
                                                        key={file.file_url || attachmentIndex}
                                                    >
                                                        <span className="attachment-icon">{getAttachmentIcon(file)}</span>

                                                        <button
                                                            type="button"
                                                            className="attachment-link-btn"
                                                            onClick={() => downloadAttachment(file)}
                                                            title={`Download ${file.original_name || "Attachment"}`}
                                                        >
                                                            {file.original_name}
                                                        </button>

                                                        <button
                                                            type="button"
                                                            className="remove-attachment-btn"
                                                            onClick={() => removeExistingAttachment(attachmentIndex)}
                                                        >
                                                            ×
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                        )}

                                        {/* NEW ATTACHMENTS */}
                                        {attachments.length > 0 && (
                                            <div className="selected-attachments">
                                                <div className="attachment-section-title">New Attachments</div>

                                                {attachments.map((file, attachmentIndex) => (
                                                    <div
                                                        className="selected-attachment"
                                                        key={`${file.name}-${attachmentIndex}`}
                                                    >
                                                        <span className="attachment-icon">
                                                            {getAttachmentIcon({ file_type: file.type, original_name: file.name })}
                                                        </span>

                                                        <span>{file.name}</span>

                                                        <button
                                                            type="button"
                                                            className="remove-attachment-btn"
                                                            onClick={() => removeNewAttachment(attachmentIndex)}
                                                        >
                                                            ×
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>

                                    {/* QUOTATION NO. - kept at the bottom */}
                                    <div className="form-group quotation-number-bottom">
                                        <label>Quotation No.</label>

                                        {quotationEntries.map((entry, index) => (
                                            <div className="quotation-entry" key={index}>
                                                <div className="quotation-format-toggle">
                                                    {[...QUOTATION_COMPANIES, "Other"].map(mode => (
                                                        <label key={mode}>
                                                            <input
                                                                type="radio"
                                                                name={`quotation_format_${index}`}
                                                                checked={entry.mode === mode}
                                                                onChange={() => handleQuotationPartChange(index, "mode", mode)}
                                                            />
                                                            {mode === "Other" ? "Other format" : `${mode}/SO`}
                                                        </label>
                                                    ))}
                                                    {quotationEntries.length > 1 && (
                                                        <button
                                                            type="button"
                                                            className="remove-attachment-btn quotation-remove-btn"
                                                            onClick={() => removeQuotationEntry(index)}
                                                            title="Remove this quotation number"
                                                        >
                                                            ×
                                                        </button>
                                                    )}
                                                </div>

                                                {entry.mode !== "Other" ? (
                                                    <div className="quotation-ev-input">
                                                        <span className="quotation-affix">{entry.mode}/SO/</span>
                                                        <input
                                                            type="text"
                                                            inputMode="numeric"
                                                            value={entry.number}
                                                            onChange={event => handleQuotationPartChange(index, "number", event.target.value)}
                                                            placeholder="Number e.g. 1234"
                                                        />
                                                        <span className="quotation-affix">/</span>
                                                        <select
                                                            value={entry.year}
                                                            onChange={event => handleQuotationPartChange(index, "year", event.target.value)}
                                                        >
                                                            {getFinancialYearOptions(entry.year).map(year => (
                                                                <option key={year} value={year}>{year}</option>
                                                            ))}
                                                        </select>
                                                    </div>
                                                ) : (
                                                    <input
                                                        type="text"
                                                        value={entry.other}
                                                        onChange={event => handleQuotationPartChange(index, "other", event.target.value.replace(/,/g, ""))}
                                                        placeholder="Enter the full quotation number"
                                                    />
                                                )}
                                            </div>
                                        ))}

                                        <button
                                            type="button"
                                            className="quotation-add-btn"
                                            onClick={addQuotationEntry}
                                        >
                                            + Add another quotation
                                        </button>

                                        {form.sales_order_no && (
                                            <small className="quotation-preview">
                                                Will be saved as: <strong>{form.sales_order_no}</strong>
                                            </small>
                                        )}
                                        <small>Entering a quotation number sets the remark to Completed.</small>
                                    </div>

                                    {/* BUTTONS */}
                                    <div className="form-actions">
                                        <button
                                            type="button"
                                            className="cancel-btn"
                                            onClick={closeModal}
                                            disabled={saving}
                                        >
                                            Cancel
                                        </button>

                                        <button type="submit" className="save-btn" disabled={saving}>
                                            {saving ? (
                                                <>
                                                    <span className="button-spinner" />
                                                    Uploading...
                                                </>
                                            ) : editing ? "Update Enquiry" : "Save Enquiry"}
                                        </button>
                                    </div>

                                </form>
                            </div>
                        </div>,
                        document.body
                    )}

            </div>
        </>
    );
}
import React, { useEffect, useMemo, useState } from "react";
import Banner from "../../components/Banner/Banner.jsx";
import { useSearchParams } from "react-router-dom";
import { apiFetch } from "../../api/apiClient.js";

import * as XLSX from "xlsx";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

import CheckboxFilter from "./CheckboxFilter.jsx";
import KsebInvoiceTrackingModal, {
    openKsebDocument
} from "./KsebInvoiceTrackingModal.jsx";
import KsebPaymentDetailsModal from "./KsebPaymentDetailsModal.jsx";
import { openImageViewer } from "../../components/ImageZoomViewer/GlobalImageViewer.jsx";

const API = "/serverphp";

// Invoice age is counted against the party's credit period
// ("30 Days" -> 30). Invoices without a credit period use this.
const DEFAULT_CREDIT_DAYS = 45;

// Invoice No / PO Number when that document is attached: shown as a
// rounded tag (same style as the status tag in the Tracking column).
// Green tag = attached; red tag = attached but the PO number is also on
// other invoices.
const AttachedTag = ({ label, warn = false, children }) => (
    <span
        title={`${label} document attached`}
        style={{
            display: "inline-block",
            maxWidth: "100%",
            padding: "2px 8px",
            borderRadius: "10px",
            background: warn ? "#fdecec" : "#e3f4ea",
            color: warn ? "#b42318" : "#05693a",
            fontWeight: "700",
            lineHeight: 1.35,
            whiteSpace: "normal",
            overflowWrap: "anywhere",
            wordBreak: "break-word"
        }}
    >
        {children}
    </span>
);

// The page opens on the current month ("1" = January ... "12" = December).
const getCurrentMonth = () => String(new Date().getMonth() + 1);

const KSEBInvoices = () => {
    // ?invoice=<no> (e.g. from Call History) opens this page on that
    // invoice: searched, all months, its items expanded.
    const [searchParams] = useSearchParams();
    const invoiceParam = (searchParams.get("invoice") || "").trim();

    const [data, setData] = useState([]);
    const [loading, setLoading] = useState(false);
    const [searchTerm, setSearchTerm] = useState(invoiceParam);
    const [selectedMonth, setSelectedMonth] = useState(() =>
        invoiceParam ? "all" : getCurrentMonth()
    );
    const [sortOrder, setSortOrder] = useState("newest");
    const [amountSort, setAmountSort] = useState("default");
    const [viewMode, setViewMode] = useState("party");
    // all | not_paid (not fully credited to the bank)
    //     | sanctioned (Payment Sanctioned, money not yet credited) | paid
    const [paymentFilter, setPaymentFilter] = useState("all");
    // all | missing_any | missing_po | missing_invoice | missing_both | attached
    // (Other Documents are not checked)
    const [documentFilter, setDocumentFilter] = useState("all");
    // Excel-style tick-box filter on the Tracking status (Bill Generated,
    // Payment Sanctioned, Paid …). null = every status; else the ticked labels.
    const [statusFilter, setStatusFilter] = useState(null);

    const [expandedInvoice, setExpandedInvoice] = useState(
        invoiceParam || null
    );

    // Follow a new ?invoice= link while the page is already open.
    useEffect(() => {
        if (!invoiceParam) return;
        setSearchTerm(invoiceParam);
        setSelectedMonth("all");
        setExpandedInvoice(invoiceParam);
    }, [invoiceParam]);
    const [expandedParty, setExpandedParty] = useState(null);

    const [exportOpen, setExportOpen] = useState(false);

    // Documents + KSEB tracking (kseb_invoice_tracking.php)
    const [trackingSummary, setTrackingSummary] = useState({});
    const [trackingSteps, setTrackingSteps] = useState([]);
    // Security Deposit is due for refund this many days after the
    // receipt date (the server sends its own value).
    const [sdRefundDays, setSdRefundDays] = useState(540);
    // Security Deposit paid by DD (Payment vouchers) and refunds,
    // per PO number (kseb_invoice_tracking.php -> po_deposits).
    const [poDeposits, setPoDeposits] = useState({});
    const [trackingInvoice, setTrackingInvoice] = useState(null);
    const [trackingDocType, setTrackingDocType] = useState("PO");
    const [openingDocId, setOpeningDocId] = useState(null);
    // PO Details page rows (get_po.php): the PO file uploaded there is
    // shown here for every invoice with the same PO number.
    const [poDetailsRows, setPoDetailsRows] = useState([]);
    // Invoice whose payment breakdown (bank, TDS, SD ...) is expanded.
    const [expandedPayment, setExpandedPayment] = useState(null);

    const togglePayment = (invoiceNo) =>
        setExpandedPayment((previous) =>
            previous === invoiceNo ? null : invoiceNo
        );

    const [screenWidth, setScreenWidth] = useState(
        typeof window !== "undefined" ? window.innerWidth : 1200
    );

    useEffect(() => {
        // The tracking summary is loaded after the invoices
        // (it needs the invoice amounts to check the receipts).
        fetchInvoices();
        fetchPoDetails();
    }, []);

    // Phones get a card list instead of the wide table
    const isMobile = screenWidth < 768;

    useEffect(() => {
        const handleResize = () => setScreenWidth(window.innerWidth);

        window.addEventListener("resize", handleResize);

        return () => window.removeEventListener("resize", handleResize);
    }, []);

    // Close export dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (event) => {
            if (!event.target.closest(".kseb-export-wrapper")) {
                setExportOpen(false);
            }
        };

        document.addEventListener("mousedown", handleClickOutside);

        return () => {
            document.removeEventListener("mousedown", handleClickOutside);
        };
    }, []);

    const fetchInvoices = async () => {
        setLoading(true);

        try {
            const response = await apiFetch(`${API}/kseb_payment.php`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({})
            });

            const result = await response.json();

            console.log("KSEB Invoice API Response:", result);

            if (Array.isArray(result)) {
                setData(result);
                fetchTrackingSummary(result);
            } else if (result && Array.isArray(result.data)) {
                setData(result.data);
                fetchTrackingSummary(result.data);
            } else {
                console.error("Invalid KSEB invoice API response:", result);
                setData([]);
            }
        } catch (error) {
            console.error("KSEB invoice fetch error:", error);
            setData([]);
        } finally {
            setLoading(false);
        }
    };

    // PO Details page (po_details table) - same list the PO Details page shows.
    const fetchPoDetails = async () => {
        try {
            const response = await apiFetch(`${API}/get_po.php`);
            const result = await response.json();
            const rows = Array.isArray(result)
                ? result
                : Array.isArray(result?.data)
                    ? result.data
                    : [];

            setPoDetailsRows(rows);

            return rows;
        } catch (error) {
            // The invoice list still works without PO Details.
            console.error("PO Details fetch error:", error);

            return null;
        }
    };

    // Sends every invoice number + amount, so the server can compare
    // them with the bank credits in kseb_receipts and mark fully paid
    // invoices as Payment Completed automatically.
    const fetchTrackingSummary = async (rows = data) => {
        const invoices = (Array.isArray(rows) ? rows : [])
            .map((row) => ({
                invoice_no: getInvoiceNo(row),
                amount: Number(row?.invoice_amount || 0)
            }))
            .filter((invoice) => invoice.invoice_no);

        try {
            const response = await apiFetch(
                `${API}/kseb_invoice_tracking.php`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "summary", invoices })
                }
            );

            const result = await response.json();

            if (result && result.success) {
                setTrackingSummary(
                    result.data && typeof result.data === "object"
                        ? result.data
                        : {}
                );
                setTrackingSteps(
                    Array.isArray(result.steps) ? result.steps : []
                );

                if (Number(result.sd_refund_days) > 0) {
                    setSdRefundDays(Number(result.sd_refund_days));
                }

                setPoDeposits(
                    result.po_deposits &&
                        typeof result.po_deposits === "object"
                        ? result.po_deposits
                        : {}
                );
            }
        } catch (error) {
            // The invoice list still works without tracking.
            console.error("KSEB tracking summary error:", error);
        }
    };

    const getTracking = (invoiceNo) =>
        trackingSummary[String(invoiceNo || "").trim().toLowerCase()] ||
        null;

    // Credit notes of one invoice (kseb_invoice_tracking.php reads the
    // Tally Credit Notes against it): { amount, notes: [...] } or null.
    const getCreditNote = (row) => {
        const tracking = getTracking(getInvoiceNo(row));
        const amount = Number(tracking?.credit_note_amount || 0);

        return amount > 0
            ? {
                amount,
                notes: Array.isArray(tracking?.credit_notes)
                    ? tracking.credit_notes
                    : []
            }
            : null;
    };

    // Part of the invoice settled by credit notes (never more than
    // the invoice amount).
    const getCreditNoteAmount = (row) =>
        Math.min(
            Number(getCreditNote(row)?.amount || 0),
            Number(row?.invoice_amount || 0)
        );

    // Payment status:
    //   paid         receipts credited to the bank (tracking summary)
    //   credit_note  cancelled / settled by credit note(s), or by
    //                credit note + receipts together
    //   not_paid     anything still to be received
    const getPaymentStatus = (row) => {
        const tracking = getTracking(getInvoiceNo(row));

        if (tracking?.current_step === "PAYMENT_COMPLETED") return "paid";

        if (tracking?.settled_by_credit_note) return "credit_note";

        return "not_paid";
    };

    // Nothing left to receive (paid, or cancelled by credit note).
    const isSettled = (row) => getPaymentStatus(row) !== "not_paid";

    // "Payment Sanctioned" step saved, but the money is not yet fully
    // credited to the bank (paid invoices are not counted here).
    const isPaymentSanctioned = (row) => {
        if (isSettled(row)) return false;

        const tracking = getTracking(getInvoiceNo(row));

        if (Array.isArray(tracking?.step_keys)) {
            return tracking.step_keys.includes("PAYMENT_SANCTIONED");
        }

        return tracking?.current_step === "PAYMENT_SANCTIONED";
    };

    const matchesPaymentFilter = (row) => {
        switch (paymentFilter) {
            case "paid":
                return getPaymentStatus(row) === "paid";
            case "credit_note":
                return getPaymentStatus(row) === "credit_note";
            case "not_paid":
                return !isSettled(row);
            case "sanctioned":
                return isPaymentSanctioned(row);
            case "sd_overdue":
                return getSdInfo(row).hasOverdue;
            default:
                return true;
        }
    };

    // Security Deposit of one invoice (see sdByInvoice below):
    // deducted by KSEB from the receipt + paid by us by DD, less refunds.
    // Overdue = still held more than sdRefundDays after it was kept.
    // A DD shared by several invoices of the same PO is counted once
    // in the totals (on the oldest invoice).
    const getSdInfo = (row) => {
        const rows = sdByInvoice[getInvoiceNo(row).toLowerCase()] || [];

        let total = 0;
        let overdueAmount = 0;
        let overdueDays = 0;
        let nextDueDate = "";
        let firstDate = "";
        let hasOverdue = false;

        rows.forEach((item) => {
            const held = Math.max(item.amount - item.refunded, 0);
            const overdue = held > 0.5 && item.daysKept > sdRefundDays;

            if (!firstDate || item.date < firstDate) firstDate = item.date;

            if (overdue) {
                hasOverdue = true;
                overdueDays = Math.max(
                    overdueDays,
                    item.daysKept - sdRefundDays
                );
            } else if (
                held > 0.5 &&
                (!nextDueDate || item.dueDate < nextDueDate)
            ) {
                nextDueDate = item.dueDate;
            }

            if (!item.shared) {
                total += item.amount;

                if (overdue) overdueAmount += held;
            }
        });

        return {
            total,
            overdueAmount,
            overdueDays,
            hasOverdue,
            nextDueDate,
            firstDate,
            rows,
            count: rows.length
        };
    };

    // Status shown in the Tracking column (and used by the Status filter).
    // Every invoice is a generated bill, so "Bill Generated" is the first
    // step even before anything else is marked.
    const getStatusLabel = (row) => {
        const tracking = getTracking(getInvoiceNo(row));
        const isPaid = tracking?.current_step === "PAYMENT_COMPLETED";

        if (!isPaid && getPaymentStatus(row) === "credit_note") {
            return tracking?.current_step_label || "Credit Note (Cancelled)";
        }

        return (
            tracking?.current_step_label ||
            trackingSteps[0]?.label ||
            "Bill Generated"
        );
    };

    const getPaymentStatusLabel = (row) =>
        getPaymentStatus(row) === "paid"
            ? "Paid"
            : getPaymentStatus(row) === "credit_note"
                ? "Credit Note (Cancelled)"
                : isPaymentSanctioned(row)
                ? "Payment Sanctioned"
                : "Not Paid";

    // PO / Invoice document uploaded? (Other Documents do not matter.)
    // A PO uploaded on another invoice with the same PO number counts.
    const hasPoDocument = (row) => getPoDocuments(row).length > 0;

    const hasInvoiceDocument = (row) => getInvoiceDocuments(row).length > 0;

    const matchesDocumentFilter = (row) => {
        const hasPo = hasPoDocument(row);
        const hasInvoice = hasInvoiceDocument(row);

        switch (documentFilter) {
            case "missing_any":
                return !hasPo || !hasInvoice;
            case "missing_po":
                return !hasPo;
            case "missing_invoice":
                return !hasInvoice;
            case "missing_both":
                return !hasPo && !hasInvoice;
            case "attached":
                return hasPo && hasInvoice;
            case "same_po":
                return getSamePoInvoices(row).length > 0;
            default:
                return true;
        }
    };

    // Amount still to be received for one invoice.
    const getBalanceAmount = (row) => {
        if (isSettled(row)) return 0;

        const tracking = getTracking(getInvoiceNo(row));

        return Math.max(
            Number(row?.invoice_amount || 0) -
                Number(tracking?.received_amount || 0) -
                getCreditNoteAmount(row),
            0
        );
    };

    // Invoice age: days since the invoice date, counted against the
    // party's credit period ("30 Days" -> 30, else DEFAULT_CREDIT_DAYS).
    const getInvoiceDaysInfo = (row) => {
        const date = normalizeDate(getInvoiceDate(row));

        if (!date) return null;

        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const invoiceDay = new Date(`${date}T00:00:00`);
        const days = Math.max(
            Math.floor((today - invoiceDay) / 86400000),
            0
        );

        const creditMatch = String(row?.credit_period || "").match(/\d+/);
        const limit =
            creditMatch && Number(creditMatch[0]) > 0
                ? Number(creditMatch[0])
                : DEFAULT_CREDIT_DAYS;

        const due = new Date(invoiceDay);
        due.setDate(due.getDate() + limit);

        return { days, limit, dueDate: normalizeDate(due) };
    };

    const normalizeDate = (value) => {
        if (!value) return "";

        const text = String(value).trim();

        const ymd = text.match(/^(\d{4})-(\d{2})-(\d{2})/);

        if (ymd) {
            return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
        }

        const dmy = text.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);

        if (dmy) {
            return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
        }

        const d = new Date(value);

        if (Number.isNaN(d.getTime())) return "";

        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
            2,
            "0"
        )}-${String(d.getDate()).padStart(2, "0")}`;
    };

    const formatDate = (value) => {
        const normalized = normalizeDate(value);

        if (!normalized) {
            return value || "";
        }

        const d = new Date(`${normalized}T00:00:00`);

        if (Number.isNaN(d.getTime())) {
            return value || "";
        }

        return d.toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric"
        });
    };

    const formatAmount = (value) => {
        const number = Number(value || 0);

        if (!Number.isFinite(number)) {
            return "0.00";
        }

        return number.toLocaleString("en-IN", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
    };

    const getPartyName = (row) =>
        String(
            row?.party_name || row?.PartyLedgerName || "Unknown Party"
        ).trim();

    const getInvoiceNo = (row) =>
        String(row?.invoice_no || row?.VoucherNumber || "").trim();

    const getInvoiceDate = (row) => row?.invoice_date || row?.Date || "";

    const getMonthNumber = (value) => {
        const normalized = normalizeDate(value);

        if (!normalized) return null;

        const parts = normalized.split("-").map(Number);

        if (parts.length !== 3) return null;

        return parts[1];
    };

    // =========================================================
    // SAME PO NUMBER
    // =========================================================
    //
    // "LPO/6112/2024-25/00001, dt 24-5-24" and
    // "LPO/6112/2024-25/00001 dt 24-5-2024" are the same PO:
    // the date part, spaces and case are ignored. Values without
    // any digit (e.g. "Teli Order") are not treated as PO numbers.

    const getPoKey = (row) => poKeyOf(row?.order_no);

    const poKeyOf = (value) => {
        let text = String(value || "").toLowerCase();

        text = text.split(/[\s,.(]*\b(?:dt|dtd|dated|date)\b/)[0];
        text = text.replace(/\s+/g, "").replace(/[.,;:/-]+$/, "");

        return /\d/.test(text) ? text : "";
    };

    // PO number without the "dt 24-5-24" part, as typed (for PO Details).
    const cleanPoNumber = (value) =>
        String(value || "")
            .split(/[\s,.(]*\b(?:dt|dtd|dated|date)\b/i)[0]
            .trim()
            .replace(/[.,;:/-]+$/, "");

    // "LPO/... dt 24-5-24" -> "2024-05-24" (empty when there is no date)
    const poDateOf = (value) => {
        const match = String(value || "").match(
            /\b(?:dt|dtd|dated|date)\b[\s.:-]*(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/i
        );

        if (!match) return "";

        const year = match[3].length === 2 ? `20${match[3]}` : match[3];
        const month = match[2].padStart(2, "0");
        const day = match[1].padStart(2, "0");

        return Number(month) >= 1 && Number(month) <= 12 &&
            Number(day) >= 1 && Number(day) <= 31
            ? `${year}-${month}-${day}`
            : "";
    };

    // PO key -> PO Details rows with that PO number
    const poDetailsByKey = useMemo(() => {
        const map = {};

        poDetailsRows.forEach((po) => {
            const key = poKeyOf(po?.po_number);

            if (key) (map[key] = map[key] || []).push(po);
        });

        return map;
    }, [poDetailsRows]);

    // PO file(s) uploaded on the PO Details page for this invoice's PO,
    // shaped like the tracking documents so the same list can show them.
    const getPoDetailsDocuments = (row) => {
        const key = getPoKey(row);

        if (!key) return [];

        return (poDetailsByKey[key] || [])
            .filter((po) => po.po_image_url || po.po_image)
            .map((po) => {
                const url =
                    po.po_image_url || `${API}/uploads/po/${po.po_image}`;
                const fileName = String(po.po_image || url).split("/").pop();

                return {
                    id: `po-details-${po.id}`,
                    doc_type: "PO",
                    doc_type_label: "PO (from PO Details)",
                    original_name: `PO ${po.po_number || ""}`.trim(),
                    mime_type: /\.pdf$/i.test(fileName)
                        ? "application/pdf"
                        : "image/*",
                    remarks: [
                        po.po_date ? `PO date ${formatDate(po.po_date)}` : "",
                        po.area_name || ""
                    ]
                        .filter(Boolean)
                        .join(" · "),
                    __poDetailsUrl: url
                };
            });
    };

    // Invoice numbers on a PO Details row: the typed one and the one(s)
    // get_po.php finds in Tally ("EV/1, EV/2"), lower case.
    const poDetailsInvoiceNos = (po) =>
        [po?.manual_invoice_number, po?.invoice_number]
            .flatMap((value) => String(value || "").split(/[,;\n]+/))
            .map((value) => value.trim().toLowerCase())
            .filter(Boolean);

    // Invoice file uploaded on the PO Details page for this invoice number.
    const getPoDetailsInvoiceDocuments = (row) => {
        const invoiceNo = getInvoiceNo(row).toLowerCase();

        if (!invoiceNo) return [];

        return poDetailsRows
            .filter(
                (po) =>
                    poDetailsInvoiceNos(po).includes(invoiceNo) &&
                    (po.invoice_image_url || po.invoice_image)
            )
            .map((po) => {
                const url =
                    po.invoice_image_url ||
                    `${API}/uploads/po/${po.invoice_image}`;
                const fileName = String(po.invoice_image || url)
                    .split("/")
                    .pop();

                return {
                    id: `po-details-inv-${po.id}`,
                    doc_type: "INVOICE",
                    doc_type_label: "Invoice (from PO Details)",
                    original_name: `Invoice ${getInvoiceNo(row)}`,
                    mime_type: /\.pdf$/i.test(fileName)
                        ? "application/pdf"
                        : "image/*",
                    remarks: po.po_number ? `PO ${po.po_number}` : "",
                    __poDetailsUrl: url
                };
            });
    };

    // Invoice documents: uploaded here, else the one from PO Details.
    const getInvoiceDocuments = (row) => {
        const own = Array.isArray(row?.invoice_documents)
            ? row.invoice_documents
            : [];

        return own.length > 0 ? own : getPoDetailsInvoiceDocuments(row);
    };

    // PO key -> every invoice row with that PO number
    const poGroups = useMemo(() => {
        const groups = {};

        data.forEach((row) => {
            const key = getPoKey(row);

            if (key) {
                (groups[key] = groups[key] || []).push(row);
            }
        });

        return groups;
    }, [data]);

    /*
    | Security Deposit rows per invoice (key = invoice no, lower case):
    |   Deducted  kept back by KSEB from a receipt of this invoice
    |   PAID      paid by us (Payment voucher: DD / bank) against the PO
    |   BG        bank guarantee given against the PO
    | Refunds of a PO are set against its deposits, oldest first.
    */
    const sdByInvoice = useMemo(() => {
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        const invoiceKey = (row) => getInvoiceNo(row).toLowerCase();

        const makeRow = (sd, source) => {
            const date = normalizeDate(sd.date);

            if (!date) return null;

            const kept = new Date(`${date}T00:00:00`);
            const due = new Date(kept);
            due.setDate(due.getDate() + sdRefundDays);

            return {
                source,
                ledger: sd.ledger || "",
                voucherNo: sd.voucher_no || "",
                amount: Number(sd.amount || 0),
                refunded: 0,
                date,
                dueDate: normalizeDate(due),
                daysKept: Math.max(Math.floor((today - kept) / 86400000), 0),
                shared: false
            };
        };

        const map = {};

        data.forEach((row) => {
            const tracking = trackingSummary[invoiceKey(row)];

            map[invoiceKey(row)] = (
                Array.isArray(tracking?.security_deposits)
                    ? tracking.security_deposits
                    : []
            )
                .map((sd) => makeRow(sd, "Deducted"))
                .filter(Boolean);
        });

        Object.entries(poGroups).forEach(([poKey, invoices]) => {
            const deposit = poDeposits[poKey];

            if (!deposit) return;

            const sorted = [...invoices].sort((a, b) =>
                normalizeDate(getInvoiceDate(a)).localeCompare(
                    normalizeDate(getInvoiceDate(b))
                )
            );

            const ddRows = (Array.isArray(deposit.paid) ? deposit.paid : [])
                .map((sd) => makeRow(sd, sd.kind === "BG" ? "BG" : "PAID"))
                .filter(Boolean);

            // Refunds: oldest deposit of this PO first.
            let pool = Number(deposit.refunded || 0);

            [
                ...ddRows,
                ...sorted.flatMap((row) => map[invoiceKey(row)] || [])
            ]
                .sort((a, b) => a.date.localeCompare(b.date))
                .forEach((item) => {
                    const take = Math.min(pool, item.amount);

                    item.refunded = take;
                    pool -= take;
                });

            sorted.forEach((row, index) => {
                const key = invoiceKey(row);

                map[key] = [
                    ...(map[key] || []),
                    ...ddRows.map((item) => ({ ...item, shared: index > 0 }))
                ].sort((a, b) => a.date.localeCompare(b.date));
            });
        });

        return map;
    }, [data, trackingSummary, poDeposits, poGroups, sdRefundDays]);

    // Other invoices with the same PO number.
    const getSamePoInvoices = (row) => {
        const key = getPoKey(row);
        const invoiceNo = getInvoiceNo(row).toLowerCase();

        if (!key) return [];

        return (poGroups[key] || []).filter(
            (other) => getInvoiceNo(other).toLowerCase() !== invoiceNo
        );
    };

    // PO documents of this invoice + those uploaded on other
    // invoices with the same PO number (marked __fromInvoice).
    const getPoDocuments = (row) => {
        const own = Array.isArray(row?.po_documents) ? row.po_documents : [];

        const seen = new Set(own.map((doc) => doc.id));
        const shared = [];

        getSamePoInvoices(row).forEach((other) => {
            (Array.isArray(other.po_documents)
                ? other.po_documents
                : []
            ).forEach((doc) => {
                if (!seen.has(doc.id)) {
                    seen.add(doc.id);
                    shared.push({
                        ...doc,
                        __fromInvoice: getInvoiceNo(other)
                    });
                }
            });
        });

        const uploaded = [...own, ...shared];

        // Nothing uploaded on this page: show the PO from PO Details.
        return uploaded.length > 0 ? uploaded : getPoDetailsDocuments(row);
    };

    const filteredResult = useMemo(() => {
        const search = String(searchTerm || "").trim().toLowerCase();

        let result = [...data];

        if (search) {
            const numericSearch = search.replace(/\D/g, "");

            result = result.filter((row) => {
                const fullText = JSON.stringify(row || {}).toLowerCase();

                if (fullText.includes(search)) {
                    return true;
                }

                if (numericSearch) {
                    const allDigits = JSON.stringify(row || {}).replace(
                        /\D/g,
                        ""
                    );

                    if (allDigits.includes(numericSearch)) {
                        return true;
                    }
                }

                return false;
            });
        }

        if (selectedMonth !== "all") {
            result = result.filter(
                (row) =>
                    getMonthNumber(getInvoiceDate(row)) ===
                    Number(selectedMonth)
            );
        }

        if (documentFilter !== "all") {
            result = result.filter(matchesDocumentFilter);
        }

        if (paymentFilter !== "all") {
            result = result.filter(matchesPaymentFilter);
        }

        // Status tick boxes: the list shows every status of the invoices
        // left by the other filters (like Excel), with how many have it.
        const statusCounts = {};
        result.forEach((row) => {
            const label = getStatusLabel(row);
            statusCounts[label] = (statusCounts[label] || 0) + 1;
        });

        if (statusFilter) {
            const ticked = new Set(statusFilter);
            result = result.filter((row) => ticked.has(getStatusLabel(row)));
        }

        if (amountSort === "highest" || amountSort === "lowest") {
            result.sort((a, b) => {
                const amountA = Number(a?.invoice_amount || 0);
                const amountB = Number(b?.invoice_amount || 0);

                return amountSort === "highest"
                    ? amountB - amountA
                    : amountA - amountB;
            });
        } else {
            result.sort((a, b) => {
                const dateA = new Date(getInvoiceDate(a)).getTime() || 0;
                const dateB = new Date(getInvoiceDate(b)).getTime() || 0;

                if (dateA !== dateB) {
                    return sortOrder === "newest"
                        ? dateB - dateA
                        : dateA - dateB;
                }

                const options = { numeric: true, sensitivity: "base" };

                return sortOrder === "newest"
                    ? getInvoiceNo(b).localeCompare(
                        getInvoiceNo(a),
                        undefined,
                        options
                    )
                    : getInvoiceNo(a).localeCompare(
                        getInvoiceNo(b),
                        undefined,
                        options
                    );
            });
        }

        return { rows: result, statusCounts };
    }, [
        data,
        statusFilter,
        trackingSteps,
        searchTerm,
        selectedMonth,
        sortOrder,
        amountSort,
        paymentFilter,
        documentFilter,
        trackingSummary,
        poGroups,
        sdRefundDays,
        sdByInvoice,
        poDetailsByKey,
        poDetailsRows
    ]);

    const filteredData = filteredResult.rows;

    // Status filter list: tracking steps in their own order, then any other
    // status (e.g. credit note). A ticked status with no invoice right now
    // stays in the list (count 0) so it can be unticked.
    const statusOptions = useMemo(() => {
        const counts = { ...filteredResult.statusCounts };
        (statusFilter || []).forEach((label) => {
            if (!(label in counts)) counts[label] = 0;
        });
        const order = trackingSteps.map((step) => step.label);
        return Object.keys(counts)
            .sort((a, b) => {
                const ia = order.indexOf(a);
                const ib = order.indexOf(b);
                if (ia !== -1 || ib !== -1) {
                    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
                }
                return a.localeCompare(b);
            })
            .map((value) => ({ value, count: counts[value] }));
    }, [filteredResult, statusFilter, trackingSteps]);

    const groupedDisplayData = useMemo(() => {
        const rows = [...filteredData];

        const getPartyKey = (row) =>
            getPartyName(row).toLowerCase().replace(/\s+/g, " ").trim();

        const getDateKey = (row) => normalizeDate(getInvoiceDate(row));

        rows.sort((a, b) => {
            if (amountSort === "highest" || amountSort === "lowest") {
                const amountA = Number(a?.invoice_amount || 0);
                const amountB = Number(b?.invoice_amount || 0);

                return amountSort === "highest"
                    ? amountB - amountA
                    : amountA - amountB;
            }

            if (viewMode === "party") {
                const partyCompare = getPartyKey(a).localeCompare(
                    getPartyKey(b),
                    undefined,
                    { sensitivity: "base" }
                );

                if (partyCompare !== 0) {
                    return partyCompare;
                }
            } else {
                const dateA = getDateKey(a);
                const dateB = getDateKey(b);

                if (dateA !== dateB) {
                    return sortOrder === "newest"
                        ? dateB.localeCompare(dateA)
                        : dateA.localeCompare(dateB);
                }
            }

            const dateA = new Date(getInvoiceDate(a)).getTime() || 0;
            const dateB = new Date(getInvoiceDate(b)).getTime() || 0;

            if (dateA !== dateB) {
                return sortOrder === "newest" ? dateB - dateA : dateA - dateB;
            }

            return getInvoiceNo(a).localeCompare(getInvoiceNo(b), undefined, {
                numeric: true,
                sensitivity: "base"
            });
        });

        let previousGroup = null;
        let groupIndex = 0;

        return rows.map((row) => {
            const group =
                viewMode === "party" ? getPartyKey(row) : getDateKey(row);

            if (group !== previousGroup) {
                groupIndex++;
                previousGroup = group;
            }

            return {
                ...row,
                __groupBg: groupIndex % 2 === 1 ? "#f7fbf8" : "#f4f7ff"
            };
        });
    }, [filteredData, viewMode, sortOrder, amountSort]);

    const totals = useMemo(() => {
        let invoiceAmount = 0;
        let balanceAmount = 0;
        let notPaidCount = 0;
        let missingDocsCount = 0;
        let sanctionedCount = 0;
        let sanctionedAmount = 0;
        let sdOverdueCount = 0;
        let sdOverdueAmount = 0;

        filteredData.forEach((row) => {
            invoiceAmount += Number(row?.invoice_amount || 0);

            if (!hasPoDocument(row) || !hasInvoiceDocument(row)) {
                missingDocsCount++;
            }

            if (!isSettled(row)) {
                notPaidCount++;
                balanceAmount += getBalanceAmount(row);
            }

            if (isPaymentSanctioned(row)) {
                sanctionedCount++;
                sanctionedAmount += getBalanceAmount(row);
            }

            const sd = getSdInfo(row);

            if (sd.overdueAmount > 0) {
                sdOverdueCount++;
                sdOverdueAmount += sd.overdueAmount;
            }
        });

        return {
            invoiceCount: filteredData.length,
            invoiceAmount,
            notPaidCount,
            balanceAmount,
            missingDocsCount,
            sanctionedCount,
            sanctionedAmount,
            sdOverdueCount,
            sdOverdueAmount
        };
    }, [filteredData, trackingSummary, sdRefundDays, sdByInvoice, poDetailsByKey, poDetailsRows]);

    const clearFilters = () => {
        setSearchTerm("");
        setSelectedMonth(getCurrentMonth());
        setSortOrder("newest");
        setAmountSort("default");
        setViewMode("party");
        setPaymentFilter("all");
        setDocumentFilter("all");
        setStatusFilter(null);
    };

    const toggleInvoice = (invoiceNo) => {
        setExpandedInvoice((previous) =>
            previous === invoiceNo ? null : invoiceNo
        );
    };

    const toggleParty = (invoiceNo) => {
        setExpandedParty((previous) =>
            previous === invoiceNo ? null : invoiceNo
        );
    };

    const getItemTotal = (items) => {
        if (!Array.isArray(items)) return 0;

        return items.reduce((sum, item) => sum + Number(item?.amount || 0), 0);
    };

    // GST of an invoice, one line per rate (items' gst_rate / gst_amount from
    // kseb_payment.php), plus the round off still needed to reach the
    // invoice amount.
    const getGstSummary = (row, items) => {
        const list = Array.isArray(items) ? items : [];
        const byRate = {};

        list.forEach((item) => {
            const amount = Number(item?.gst_amount || 0);
            if (!amount) return;
            const rate = Number(item?.gst_rate || 0);
            byRate[rate] = (byRate[rate] || 0) + amount;
        });

        const lines = Object.keys(byRate)
            .map(Number)
            .sort((a, b) => a - b)
            .map((rate) => ({ rate, amount: byRate[rate] }));

        const gstTotal = lines.reduce((sum, l) => sum + l.amount, 0);
        const invoiceAmount = Number(row?.invoice_amount || 0);
        let roundOff = invoiceAmount - getItemTotal(list) - gstTotal;
        if (Math.abs(roundOff) < 0.005 || Math.abs(roundOff) >= 5) roundOff = 0;

        return { lines, gstTotal, roundOff, invoiceAmount };
    };

    const formatRate = (rate) => `${Number(Number(rate || 0).toFixed(2))}%`;
    // =========================================================
    // EXPORT HELPERS
    // =========================================================

    const getExportMonthName = () => {
        const months = {
            "1": "January",
            "2": "February",
            "3": "March",
            "4": "April",
            "5": "May",
            "6": "June",
            "7": "July",
            "8": "August",
            "9": "September",
            "10": "October",
            "11": "November",
            "12": "December"
        };

        return selectedMonth === "all"
            ? "All_Months"
            : months[selectedMonth] || "Selected_Month";
    };

    const cleanExportValue = (value) => {
        if (value === null || value === undefined) {
            return "";
        }

        if (Array.isArray(value)) {
            return value
                .map((item) =>
                    typeof item === "object"
                        ? JSON.stringify(item)
                        : String(item)
                )
                .join(", ");
        }

        if (typeof value === "object") {
            return JSON.stringify(value);
        }

        return String(value);
    };

    // =========================================================
    // EXCEL EXPORT
    // =========================================================

    const exportToExcel = () => {
        if (!filteredData.length) {
            alert("No invoice data available to export.");
            return;
        }

        const invoiceRows = [];
        const itemRows = [];

        filteredData.forEach((row, index) => {
            const invoiceNo = getInvoiceNo(row);
            const tracking = getTracking(invoiceNo);
            const sd = getSdInfo(row);
            const age =
                isSettled(row)
                    ? null
                    : getInvoiceDaysInfo(row);

            invoiceRows.push({
                "S.No": index + 1,
                "Invoice Date": formatDate(getInvoiceDate(row)),
                "Invoice No": invoiceNo,
                "KSEB Party": getPartyName(row),
                "Mailing Name": cleanExportValue(row.mailing_name),
                "Address": cleanExportValue(row.mailing_address),
                "Mobile": cleanExportValue(row.mobile),
                "PO Number": cleanExportValue(row.order_no),
                "Reference": cleanExportValue(row.reference),
                "Invoice Amount": Number(row.invoice_amount || 0),
                "Voucher Type": cleanExportValue(row.voucher_type),
                "Sales Ledger": cleanExportValue(row.sales_ledger),
                "Godown": cleanExportValue(row.godown),
                "Enquiry No": cleanExportValue(row.enquiry_no),
                "Narration": cleanExportValue(row.narration),
                "Same PO Invoices": getSamePoInvoices(row)
                    .map((other) => getInvoiceNo(other))
                    .join(", "),
                "PO Document": hasPoDocument(row) ? "Attached" : "Not Attached",
                "Invoice Document": hasInvoiceDocument(row)
                    ? "Attached"
                    : "Not Attached",
                "Payment Status": getPaymentStatusLabel(row),
                "Balance to Receive": getBalanceAmount(row),
                "Credit Note Amount": getCreditNoteAmount(row),
                "Credit Note No": (getCreditNote(row)?.notes || [])
                    .map((note) => note.voucher_no)
                    .filter(Boolean)
                    .join(", "),
                "Invoice Days": age ? age.days : "",
                "Credit Days": age ? age.limit : "",
                "Payment Due": age ? formatDate(age.dueDate) : "",
                "Tracking Status": getStatusLabel(row),
                "Credited to Bank": Number(tracking?.bank_amount || 0),
                "Deductions (SD / TDS)": Number(
                    tracking?.deductions_amount || 0
                ),
                "Bank Account": cleanExportValue(tracking?.bank_accounts),
                "Security Deposit": sd.total,
                "SD Overdue Amount": sd.overdueAmount,
                "SD Overdue By (Days)": sd.overdueDays || "",
                "SD Refund Due": sd.nextDueDate
                    ? formatDate(sd.nextDueDate)
                    : ""
            });

            if (Array.isArray(row.items)) {
                row.items.forEach((item, itemIndex) => {
                    itemRows.push({
                        "Invoice No": invoiceNo,
                        "Invoice Date": formatDate(getInvoiceDate(row)),
                        "KSEB Party": getPartyName(row),
                        "#": itemIndex + 1,
                        "Item": cleanExportValue(item.item_name),
                        "Alias": cleanExportValue(item.item_alias),
                        "Quantity": Number(item.quantity || 0),
                        "Rate": Number(item.rate || 0),
                        "Discount": Number(item.discount || 0),
                        "Amount": Number(item.amount || 0),
                        "Note": cleanExportValue(item.temp_description),
                        "Description": cleanExportValue(item.description),
                        "Godown": cleanExportValue(item.godown)
                    });
                });
            }
        });

        const workbook = XLSX.utils.book_new();

        // Invoice sheet
        const invoiceSheet = XLSX.utils.json_to_sheet(invoiceRows);

        invoiceSheet["!cols"] = [
            7, 15, 22, 35, 30, 45, 16, 20, 20, 18, 18, 25, 20, 20, 40, 30,
            14, 16, 14, 18, 12, 12, 15, 24, 18, 20, 30, 16, 16, 16, 15
        ].map((wch) => ({ wch }));

        XLSX.utils.book_append_sheet(workbook, invoiceSheet, "Invoices");

        // Item sheet
        if (itemRows.length > 0) {
            const itemSheet = XLSX.utils.json_to_sheet(itemRows);

            itemSheet["!cols"] = [
                22, 15, 35, 7, 40, 25, 12, 15, 15, 18, 35, 50, 20
            ].map((wch) => ({ wch }));

            XLSX.utils.book_append_sheet(workbook, itemSheet, "Items");
        }

        // Summary sheet
        const summaryRows = [
            { "Report": "KSEB Invoices" },
            { "Filter Month": getExportMonthName() },
            { "Search": searchTerm || "None" },
            { "Total Invoices": totals.invoiceCount },
            { "Total Invoice Value": totals.invoiceAmount },
            {
                "Payment Filter": {
                    all: "All Payments",
                    not_paid: "Not Paid",
                    sanctioned: "Payment Sanctioned",
                    sd_overdue: "Security Deposit Overdue",
                    paid: "Paid",
                    credit_note: "Credit Note (Cancelled)"
                }[paymentFilter]
            },
            {
                "Document Filter": {
                    all: "All Documents",
                    missing_any: "PO or Invoice Not Attached",
                    missing_po: "PO Not Attached",
                    missing_invoice: "Invoice Not Attached",
                    missing_both: "Both Not Attached",
                    attached: "PO + Invoice Attached",
                    same_po: "Same PO Number"
                }[documentFilter]
            },
            { "Status Filter": statusFilter ? statusFilter.join(", ") : "All" },
            { "PO / Invoice Not Attached": totals.missingDocsCount },
            { "Not Paid Invoices": totals.notPaidCount },
            { "Payment Sanctioned Invoices": totals.sanctionedCount },
            { "Payment Sanctioned - Balance": totals.sanctionedAmount },
            { "SD Overdue Invoices": totals.sdOverdueCount },
            { "SD Overdue Amount": totals.sdOverdueAmount },
            { "Balance to Receive": totals.balanceAmount }
        ];

        const summarySheet = XLSX.utils.json_to_sheet(summaryRows);

        summarySheet["!cols"] = [{ wch: 25 }, { wch: 40 }];

        XLSX.utils.book_append_sheet(workbook, summarySheet, "Summary");

        XLSX.writeFile(workbook, `KSEB_Invoices_${getExportMonthName()}.xlsx`);

        setExportOpen(false);
    };

    // =========================================================
    // PDF EXPORT
    // =========================================================

    const exportToPDF = () => {
        if (!filteredData.length) {
            alert("No invoice data available to export.");
            return;
        }

        const doc = new jsPDF({
            orientation: "landscape",
            unit: "mm",
            format: "a4"
        });

        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();

        const reportTitle =
            selectedMonth === "all"
                ? "KSEB Invoices"
                : `KSEB Invoices - ${getExportMonthName()}`;

        // Header
        doc.setFontSize(16);
        doc.setFont("helvetica", "bold");
        doc.text(reportTitle, 14, 14);

        doc.setFontSize(9);
        doc.setFont("helvetica", "normal");

        doc.text(`Total Invoices: ${totals.invoiceCount}`, 14, 21);

        doc.text(
            `Invoice Value: Rs. ${formatAmount(totals.invoiceAmount)}`,
            70,
            21
        );

        if (searchTerm) {
            doc.text(`Search: ${searchTerm}`, 145, 21);
        }

        const invoiceTableRows = filteredData.map((row, index) => {
            const age =
                isSettled(row)
                    ? null
                    : getInvoiceDaysInfo(row);

            return [
                index + 1,
                formatDate(getInvoiceDate(row)),
                getInvoiceNo(row),
                getPartyName(row),
                cleanExportValue(row.order_no),
                cleanExportValue(row.reference),
                `Rs. ${formatAmount(row.invoice_amount)}`,
                age ? `${age.days} / ${age.limit}` : "",
                getPaymentStatusLabel(row)
            ];
        });

        autoTable(doc, {
            startY: 27,
            head: [
                [
                    "S.No",
                    "Invoice Date",
                    "Invoice No",
                    "KSEB Party",
                    "PO Number",
                    "Reference",
                    "Invoice Amount",
                    "Invoice Days",
                    "Payment"
                ]
            ],
            body: invoiceTableRows,
            theme: "grid",
            styles: {
                fontSize: 7,
                cellPadding: 2,
                overflow: "linebreak",
                valign: "middle"
            },
            headStyles: {
                fontSize: 7,
                fontStyle: "bold",
                halign: "center"
            },
            columnStyles: {
                0: { cellWidth: 10, halign: "center" },
                1: { cellWidth: 22, halign: "center" },
                2: { cellWidth: 33 },
                3: { cellWidth: 52 },
                4: { cellWidth: 32 },
                5: { cellWidth: 30 },
                6: { cellWidth: 30, halign: "right" },
                7: { cellWidth: 20, halign: "center" },
                8: { cellWidth: 28 }
            },
            margin: { left: 10, right: 10 }
        });

        // =====================================================
        // Detailed invoice/item section
        // =====================================================

        filteredData.forEach((row) => {
            const invoiceNo = getInvoiceNo(row);
            const items = Array.isArray(row.items) ? row.items : [];

            if (!items.length) {
                return;
            }

            doc.addPage();

            doc.setFontSize(13);
            doc.setFont("helvetica", "bold");

            doc.text(`Invoice Details - ${invoiceNo}`, 12, 14);

            doc.setFontSize(9);
            doc.setFont("helvetica", "normal");

            doc.text(`Date: ${formatDate(getInvoiceDate(row))}`, 12, 21);

            doc.text(`Party: ${getPartyName(row)}`, 12, 27);

            doc.text(
                `Invoice Amount: Rs. ${formatAmount(row.invoice_amount)}`,
                pageWidth - 80,
                21
            );

            const itemRows = items.map((item, itemIndex) => [
                itemIndex + 1,
                cleanExportValue(item.item_name),
                cleanExportValue(item.item_alias),
                formatAmount(item.quantity),
                formatAmount(item.rate),
                formatAmount(item.discount),
                Number(item.gst_rate) ? formatRate(item.gst_rate) : "",
                formatAmount(item.amount),
                cleanExportValue(item.temp_description),
                cleanExportValue(item.description),
                cleanExportValue(item.godown)
            ]);

            autoTable(doc, {
                startY: 33,
                head: [
                    [
                        "#",
                        "Item",
                        "Alias",
                        "Qty",
                        "Rate",
                        "Discount",
                        "GST %",
                        "Amount",
                        "Note",
                        "Description",
                        "Godown"
                    ]
                ],
                body: itemRows,
                theme: "grid",
                styles: {
                    fontSize: 6.5,
                    cellPadding: 1.8,
                    overflow: "linebreak",
                    valign: "top"
                },
                headStyles: {
                    fontSize: 6.5,
                    fontStyle: "bold",
                    halign: "center"
                },
                columnStyles: {
                    0: { cellWidth: 7, halign: "center" },
                    1: { cellWidth: 43 },
                    2: { cellWidth: 25 },
                    3: { cellWidth: 15, halign: "right" },
                    4: { cellWidth: 20, halign: "right" },
                    5: { cellWidth: 17, halign: "right" },
                    6: { cellWidth: 12, halign: "right" },
                    7: { cellWidth: 23, halign: "right" },
                    8: { cellWidth: 32 },
                    9: { cellWidth: 44 },
                    10: { cellWidth: 22 }
                },
                margin: { left: 8, right: 8 }
            });

            let detailsY = (doc.lastAutoTable?.finalY || 33) + 8;

            // Prevent details from being pushed outside page
            if (detailsY > pageHeight - 35) {
                doc.addPage();
                detailsY = 15;
            }

            doc.setFontSize(8);
            doc.setFont("helvetica", "bold");

            doc.text(
                `Item Total: Rs. ${formatAmount(getItemTotal(items))}`,
                pageWidth - 70,
                detailsY
            );

            const pdfGst = getGstSummary(row, items);

            doc.setFont("helvetica", "normal");

            pdfGst.lines.forEach((l) => {
                detailsY += 5;
                doc.text(`GST ${formatRate(l.rate)}: Rs. ${formatAmount(l.amount)}`, pageWidth - 70, detailsY);
            });

            if (pdfGst.roundOff) {
                detailsY += 5;
                doc.text(`Round Off: Rs. ${formatAmount(pdfGst.roundOff)}`, pageWidth - 70, detailsY);
            }

            detailsY += 5;
            doc.setFont("helvetica", "bold");
            doc.text(`Invoice Total: Rs. ${formatAmount(pdfGst.invoiceAmount)}`, pageWidth - 70, detailsY);

            detailsY += 7;

            doc.setFont("helvetica", "normal");

            const details = [];

            if (row.mailing_name) details.push(`Mailing Name: ${row.mailing_name}`);
            if (row.mailing_address) details.push(`Address: ${row.mailing_address}`);
            if (row.mobile) details.push(`Mobile: ${row.mobile}`);
            if (row.order_no) details.push(`PO Number: ${row.order_no}`);
            if (row.reference) details.push(`Reference: ${row.reference}`);
            if (row.sales_ledger) details.push(`Sales Ledger: ${row.sales_ledger}`);
            if (row.godown) details.push(`Godown: ${row.godown}`);
            if (row.enquiry_no) details.push(`Enquiry No: ${row.enquiry_no}`);
            if (row.narration) details.push(`Narration: ${row.narration}`);

            details.forEach((detail) => {
                if (detailsY > pageHeight - 10) {
                    doc.addPage();
                    detailsY = 15;
                }

                const wrapped = doc.splitTextToSize(detail, pageWidth - 25);

                doc.text(wrapped, 12, detailsY);

                detailsY += wrapped.length * 4 + 2;
            });
        });

        // Page numbers
        const totalPages = doc.internal.getNumberOfPages();

        for (let page = 1; page <= totalPages; page++) {
            doc.setPage(page);

            doc.setFontSize(7);
            doc.setFont("helvetica", "normal");

            doc.text(
                `KSEB Invoices | Page ${page} of ${totalPages}`,
                pageWidth / 2,
                pageHeight - 6,
                { align: "center" }
            );
        }

        doc.save(`KSEB_Invoices_${getExportMonthName()}.pdf`);

        setExportOpen(false);
    };

    const thStyle = {
        padding: "8px",
        border: "1px solid #d9d9d9",
        background: "#05693a",
        color: "#fff",
        textAlign: "center",
        fontWeight: "700",
        whiteSpace: "nowrap",
        position: "sticky",
        top: 0,
        zIndex: 10
    };

    const tdStyle = {
        padding:
            screenWidth < 700 ? "5px" : screenWidth < 1100 ? "6px" : "8px",
        border: "1px solid #ddd",
        verticalAlign: "middle",
        overflow: "hidden",
        overflowWrap: "anywhere"
    };

    const selectStyle = {
        height: "36px",
        padding: "0 10px",
        border: "1px solid #ccc",
        borderRadius: "6px",
        fontSize: "13px"
    };

    const activeSelectStyle = (active) => ({
        ...selectStyle,
        border: active ? "1px solid #b35c00" : "1px solid #ccc",
        fontWeight: active ? "700" : "400"
    });

    const chipStyle = (background, color) => ({
        padding: "5px 10px",
        border: "none",
        borderRadius: "5px",
        background,
        fontSize: "12px",
        fontWeight: "700",
        color
    });

    const expandButtonStyle = (enabled) => ({
        width: "18px",
        minWidth: "18px",
        height: "18px",
        padding: 0,
        border: "none",
        background: "transparent",
        color: enabled ? "#05693a" : "#aaa",
        cursor: enabled ? "pointer" : "default",
        fontSize: "11px",
        fontWeight: "700"
    });

    const viewButtonStyle = (active) => ({
        height: "30px",
        padding: "0 13px",
        border: "none",
        borderRadius: "6px",
        background: active ? "#05693a" : "transparent",
        color: active ? "#fff" : "#333",
        fontSize: "12px",
        fontWeight: "700",
        cursor: "pointer"
    });

    const renderBanner = () => <Banner />;

    const openTracking = (row, docType = "PO") => {
        setTrackingDocType(docType);
        setTrackingInvoice(row);
    };

    // After an upload / delete in the pop-up, put the new document
    // lists on that invoice row so the table updates without a reload.
    const updateRowDocuments = (invoiceNo, documents) => {
        if (!Array.isArray(documents)) return;

        const key = String(invoiceNo || "").trim().toLowerCase();
        const oldestFirst = [...documents].reverse();

        const lists = {
            po_documents: oldestFirst.filter((doc) => doc.doc_type === "PO"),
            invoice_documents: oldestFirst.filter(
                (doc) => doc.doc_type === "INVOICE"
            ),
            other_documents: oldestFirst.filter(
                (doc) => doc.doc_type !== "PO" && doc.doc_type !== "INVOICE"
            )
        };

        setData((previous) =>
            previous.map((row) =>
                getInvoiceNo(row).toLowerCase() === key
                    ? { ...row, ...lists }
                    : row
            )
        );

        setTrackingInvoice((previous) =>
            previous ? { ...previous, ...lists } : previous
        );
    };

    // Send a form to add_po.php / update_po.php; returns null when it
    // worked, else the error text.
    const postPoDetails = async (endpoint, form) => {
        try {
            const response = await apiFetch(`${API}/${endpoint}`, {
                method: "POST",
                body: form
            });
            const result = await response.json();

            return result?.success ? null : result?.message || "unknown error";
        } catch (error) {
            return error.message || String(error);
        }
    };

    /*
    | A PO or Invoice uploaded on this page is also saved on the PO Details
    | page (po_details), on the row with the same PO number:
    |   no row yet          -> a new row is added (add_po.php)
    |   row without file    -> the file is added to it (update_po.php;
    |                          empty fields keep their old value there)
    |   row already has it  -> nothing changes
    | An invoice file is not put on a row that already holds the file of
    | another invoice. Returns a short message for the pop-up.
    */
    const syncToPoDetails = async (row, file, docType) => {
        const isPo = docType === "PO";

        if (!isPo && docType !== "INVOICE") return "";

        const poKey = getPoKey(row);
        const poNumber = cleanPoNumber(row?.order_no);

        if (!poKey || !poNumber) {
            return "Not added to PO Details: this invoice has no PO number";
        }

        // Fresh list, so a row added meanwhile is not added twice
        const latest = (await fetchPoDetails()) || poDetailsRows;
        const matches = latest.filter((po) => poKeyOf(po?.po_number) === poKey);

        const invoiceNo = getInvoiceNo(row);
        const invoiceFields = (form) => {
            form.append("invoice_number", invoiceNo);
            form.append("invoice_date", normalizeDate(getInvoiceDate(row)));
            form.append("invoice_amount", String(row?.invoice_amount ?? ""));
        };

        if (matches.length === 0) {
            const form = new FormData();

            form.append("area_name", getPartyName(row));
            form.append("area_executive", "");
            form.append("account_status", "");
            form.append("quotation_number", "");
            form.append("quotation_date", "");
            form.append("po_number", poNumber);
            form.append("po_date", poDateOf(row?.order_no));
            form.append(isPo ? "po_image" : "invoice_image", file);
            invoiceFields(form);

            const error = await postPoDetails("add_po.php", form);

            if (error) return `Could not add to PO Details: ${error}`;

            fetchPoDetails();

            return "Also added to PO Details";
        }

        let target;

        if (isPo) {
            if (matches.some((po) => po.po_image)) {
                return "PO Details already has this PO file";
            }

            target = matches[0];
        } else {
            const sameInvoice = (po) =>
                poDetailsInvoiceNos(po).includes(invoiceNo.toLowerCase());

            if (matches.some((po) => sameInvoice(po) && po.invoice_image)) {
                return "PO Details already has this invoice file";
            }

            target =
                matches.find(sameInvoice) ||
                matches.find(
                    (po) =>
                        !po.invoice_image && poDetailsInvoiceNos(po).length === 0
                ) ||
                matches.find((po) => !po.invoice_image);

            if (!target) {
                return "Not added to PO Details: this PO already has another invoice's file there";
            }
        }

        const form = new FormData();

        form.append("id", target.id);
        form.append(isPo ? "po_image" : "invoice_image", file);

        if (!isPo) invoiceFields(form);

        const error = await postPoDetails("update_po.php", form);

        if (error) return `Could not update PO Details: ${error}`;

        fetchPoDetails();

        return isPo
            ? "PO file also added to PO Details"
            : "Invoice also added to PO Details";
    };

    const handleOpenDocument = async (doc) => {
        // PO Details files are plain links (/serverphp/uploads/po/...)
        if (doc.__poDetailsUrl) {
            if (/\.(jpe?g|png|webp|gif)(?:[?#]|$)/i.test(doc.__poDetailsUrl)) {
                // Photos open in the app's viewer (with a close button)
                openImageViewer(doc.__poDetailsUrl);
            } else {
                window.open(doc.__poDetailsUrl, "_blank", "noopener");
            }
            return;
        }

        setOpeningDocId(doc.id);

        try {
            await openKsebDocument(doc);
        } catch (error) {
            alert(error.message || "Could not open the document");
        } finally {
            setOpeningDocId(null);
        }
    };

    // All attachments of one invoice in a single column:
    // PO (own + same PO number), Invoice, then Other Documents.
    const renderAttachmentsCell = (row) => {
        const poDocs = getPoDocuments(row);
        const invoiceDocs = getInvoiceDocuments(row);
        const otherDocs = Array.isArray(row?.other_documents)
            ? row.other_documents
            : [];

        const list = [...poDocs, ...invoiceDocs, ...otherDocs];

        // Upload opens on the first missing type (PO, then Invoice).
        const uploadType =
            poDocs.length === 0
                ? "PO"
                : invoiceDocs.length === 0
                    ? "INVOICE"
                    : "DD";

        const typeTag = (doc) => {
            if (doc.doc_type === "PO") return "PO";
            if (doc.doc_type === "INVOICE") return "INV";

            return String(doc.doc_type || "DOC").replace(/_/g, " ").slice(0, 6);
        };

        return (
            <div
                style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px",
                    alignItems: "stretch"
                }}
            >
                {list.map((doc) => {
                    return (
                        <button
                            key={`${doc.id}-${doc.__fromInvoice || ""}`}
                            type="button"
                            title={`${doc.doc_type_label}: ${doc.original_name}${
                                doc.remarks ? `\n${doc.remarks}` : ""
                            }${
                                doc.__fromInvoice
                                    ? `\nSame PO - uploaded on ${doc.__fromInvoice}`
                                    : ""
                            }${
                                doc.__poDetailsUrl
                                    ? "\nUploaded on the PO Details page"
                                    : ""
                            }`}
                            disabled={openingDocId === doc.id}
                            onClick={() => handleOpenDocument(doc)}
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "5px",
                                width: "100%",
                                padding: "3px 5px",
                                border: doc.__fromInvoice
                                    ? "1px dashed #9db8a8"
                                    : "1px solid #d5e3db",
                                borderRadius: "4px",
                                background: "#f7fbf9",
                                color: "#05693a",
                                fontSize: "10px",
                                fontWeight: "700",
                                textAlign: "left",
                                cursor: "pointer",
                                minWidth: 0
                            }}
                        >
                            <span
                                style={{
                                    flexShrink: 0,
                                    minWidth: "26px",
                                    padding: "0 3px",
                                    borderRadius: "3px",
                                    fontSize: "8px",
                                    textAlign: "center",
                                    background: "#05693a",
                                    color: "#fff"
                                }}
                            >
                                {typeTag(doc)}
                            </span>
                            {doc.__fromInvoice && (
                                <span
                                    style={{
                                        flexShrink: 0,
                                        padding: "0 3px",
                                        borderRadius: "3px",
                                        fontSize: "8px",
                                        background: "#fff4d6",
                                        color: "#8a6100"
                                    }}
                                >
                                    SAME PO
                                </span>
                            )}
                            <span
                                style={{
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                    minWidth: 0
                                }}
                            >
                                {openingDocId === doc.id
                                    ? "Opening..."
                                    : doc.original_name}
                            </span>
                        </button>
                    );
                })}

                <button
                    type="button"
                    onClick={() => openTracking(row, uploadType)}
                    style={{
                        alignSelf: "center",
                        padding: "2px 8px",
                        border: "1px dashed #05693a",
                        borderRadius: "4px",
                        background: "#fff",
                        color: "#05693a",
                        fontSize: "10px",
                        fontWeight: "700",
                        cursor: "pointer"
                    }}
                >
                    + Upload
                </button>
            </div>
        );
    };

    // Security Deposit column: amount kept back by KSEB, the date it was
    // kept (receipt date), the refund due date and overdue / due-in days.
    const renderSdCell = (row) => {
        const sd = getSdInfo(row);

        // No Security Deposit: leave the cell empty.
        if (!sd.rows.length) {
            return null;
        }

        return (
            <div
                style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    alignItems: "stretch",
                    lineHeight: 1.35
                }}
            >
                {sd.rows.map((item, index) => {
                    const held = Math.max(item.amount - item.refunded, 0);
                    const refunded = held <= 0.5;
                    const overdue = !refunded && item.daysKept > sdRefundDays;
                    // Last 90 days before the due date: warn in amber.
                    const nearDue =
                        !overdue &&
                        !refunded &&
                        item.daysKept > sdRefundDays - 90;
                    const percent = Math.min(
                        (item.daysKept / sdRefundDays) * 100,
                        100
                    );
                    const barColor = refunded
                        ? "#9ca3af"
                        : overdue
                            ? "#d92d20"
                            : nearDue
                                ? "#e0a100"
                                : "#05693a";

                    return (
                        <div
                            key={index}
                            title={[
                                item.ledger,
                                item.source === "Deducted"
                                    ? `Deducted by KSEB from the receipt on ${formatDate(item.date)}`
                                    : `Paid by us on ${formatDate(item.date)}${item.voucherNo ? ` (voucher ${item.voucherNo})` : ""}`,
                                `Refund due ${formatDate(item.dueDate)} (${sdRefundDays} days)`,
                                item.refunded > 0
                                    ? `Refunded ₹ ${formatAmount(item.refunded)}`
                                    : "",
                                item.shared
                                    ? "Same PO - counted on the oldest invoice of this PO"
                                    : ""
                            ]
                                .filter(Boolean)
                                .join("\n")}
                            style={{
                                textAlign: "center",
                                opacity: item.shared ? 0.75 : 1
                            }}
                        >
                            {/* Deducted by KSEB from the receipt, or paid by
                                us (payment / bank guarantee - not told apart). */}
                            <span
                                style={{
                                    display: "inline-block",
                                    marginBottom: "2px",
                                    padding: "0 5px",
                                    borderRadius: "3px",
                                    fontSize: "8.5px",
                                    fontWeight: "700",
                                    letterSpacing: "0.3px",
                                    background:
                                        item.source === "Deducted"
                                            ? "#f3f4f6"
                                            : "#e8f1fb",
                                    color:
                                        item.source === "Deducted"
                                            ? "#4b5563"
                                            : "#1d5fa8"
                                }}
                            >
                                {item.source === "Deducted"
                                    ? "DEDUCTED BY KSEB"
                                    : "PAID BY US"}
                                {item.shared ? " · SAME PO" : ""}
                            </span>

                            <div
                                style={{
                                    fontWeight: "700",
                                    color: overdue ? "#b42318" : "#1f2937",
                                    textDecoration: refunded
                                        ? "line-through"
                                        : "none"
                                }}
                            >
                                ₹ {formatAmount(item.amount)}
                            </div>

                            <div
                                style={{
                                    fontSize: "10px",
                                    color: "#6b7280",
                                    marginTop: "1px"
                                }}
                            >
                                {formatDate(item.date)} →{" "}
                                {formatDate(item.dueDate)}
                            </div>

                            {/* Days kept out of 540 */}
                            <div
                                style={{
                                    height: "4px",
                                    margin: "5px 4px 3px",
                                    borderRadius: "2px",
                                    background: "#e5e7eb",
                                    overflow: "hidden"
                                }}
                            >
                                <div
                                    style={{
                                        width: `${percent}%`,
                                        height: "100%",
                                        background: barColor
                                    }}
                                />
                            </div>

                            {refunded ? (
                                <span
                                    style={{
                                        fontSize: "10px",
                                        fontWeight: "700",
                                        color: "#6b7280"
                                    }}
                                >
                                    Refunded
                                </span>
                            ) : overdue ? (
                                <span
                                    style={{
                                        display: "inline-block",
                                        padding: "1px 7px",
                                        borderRadius: "10px",
                                        fontSize: "9.5px",
                                        fontWeight: "700",
                                        background: "#fef3f2",
                                        color: "#b42318",
                                        border: "1px solid #fecdca"
                                    }}
                                >
                                    Overdue · {item.daysKept} days
                                </span>
                            ) : (
                                <span
                                    style={{
                                        fontSize: "10px",
                                        fontWeight: "700",
                                        color: nearDue ? "#a15c00" : "#05693a"
                                    }}
                                >
                                    {item.daysKept} / {sdRefundDays} days
                                </span>
                            )}

                            {!refunded && item.refunded > 0 && (
                                <div
                                    style={{
                                        fontSize: "9.5px",
                                        color: "#6b7280"
                                    }}
                                >
                                    Refunded ₹ {formatAmount(item.refunded)}
                                    {" "}· held ₹ {formatAmount(held)}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        );
    };

    const renderTrackingCell = (row, invoiceNo) => {
        const tracking = getTracking(invoiceNo);
        const totalSteps = tracking?.total_steps || trackingSteps.length || 0;
        const doneSteps = tracking?.done_steps || 1;
        const isPaid = tracking?.current_step === "PAYMENT_COMPLETED";
        // Cancelled / settled by credit note(s) (kseb_credit_notes.php)
        const creditNote = getCreditNote(row);
        const creditAmount = getCreditNoteAmount(row);
        const isCreditNote = !isPaid && getPaymentStatus(row) === "credit_note";
        const creditTitle = creditNote
            ? (creditNote.notes || [])
                .map(
                    (note) =>
                        `Credit Note ${note.voucher_no || ""} · ${formatDate(
                            note.date
                        )} · ₹ ${formatAmount(note.amount)}`
                )
                .join("\n")
            : "";
        // Every invoice is a generated bill, so "Bill Generated"
        // is the first step even before anything else is marked.
        const label = getStatusLabel(row);

        // From kseb_receipts: part of the invoice settled by receipts
        // that were credited to the bank, and the bank credit itself.
        const received = Number(tracking?.received_amount || 0);
        const bankAmount = Number(tracking?.bank_amount || 0);
        const deductions = Number(tracking?.deductions_amount || 0);
        const bankAccounts = Array.isArray(tracking?.bank_accounts)
            ? tracking.bank_accounts
            : [];
        const invoiceAmount = Number(
            tracking?.invoice_amount || row?.invoice_amount || 0
        );
        const isPartPaid = !isPaid && received > 0;
        const canExpand = isPaid || bankAmount > 0;
        const isExpanded = expandedPayment === invoiceNo;

        // Invoice days: days since the invoice date out of the credit
        // period ("12 / 45 days"). Not shown once the payment is done.
        const age = isPaid || isCreditNote ? null : getInvoiceDaysInfo(row);
        // Credit period reached / crossed: the day count turns red.
        const ageReached = Boolean(age && age.days >= age.limit);

        const bankTitle =
            bankAmount > 0
                ? [
                    `Invoice: ₹ ${formatAmount(invoiceAmount)}`,
                    `Credited to bank: ₹ ${formatAmount(bankAmount)}`,
                    bankAccounts.length
                        ? `Bank: ${bankAccounts.join(", ")}`
                        : "",
                    deductions > 0
                        ? `Deductions (SD / TDS): ₹ ${formatAmount(deductions)}`
                        : "",
                    isPartPaid
                        ? `Balance: ₹ ${formatAmount(
                            Math.max(invoiceAmount - received, 0)
                        )}`
                        : ""
                ]
                    .filter(Boolean)
                    .join("\n")
                : "";

        return (
            <div
                style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: "4px"
                }}
            >
                {/* Paid (or part paid) invoices: click the tag to
                    expand the payment details under the invoice. */}
                <span
                    title={
                        isCreditNote && !canExpand
                            ? creditTitle
                            : canExpand
                            ? `${bankTitle}${bankTitle ? "\n\n" : ""}Click to ${
                                isExpanded ? "hide" : "see"
                            } payment details`
                            : totalSteps
                                ? `${doneSteps} of ${totalSteps} steps done`
                                : ""
                    }
                    role={canExpand ? "button" : undefined}
                    onClick={
                        canExpand ? () => togglePayment(invoiceNo) : undefined
                    }
                    style={{
                        cursor: canExpand ? "pointer" : "default",
                        display: "inline-block",
                        maxWidth: "100%",
                        padding: "2px 7px",
                        borderRadius: "10px",
                        fontSize: "10px",
                        fontWeight: "700",
                        whiteSpace: "normal",
                        lineHeight: 1.3,
                        background: isPaid
                            ? "#05693a"
                            : isCreditNote
                                ? "#6b7280"
                                : tracking?.current_step
                                ? "#fff4d6"
                                : "#eef0ef",
                        color: isPaid || isCreditNote
                            ? "#fff"
                            : tracking?.current_step
                                ? "#8a6100"
                                : "#777"
                    }}
                >
                    {label}
                    {canExpand && (isExpanded ? " ▲" : " ▼")}
                </span>

                {/* Credit note(s) against this invoice */}
                {creditAmount > 0 && (
                    <div
                        title={creditTitle}
                        style={{
                            width: "100%",
                            textAlign: "center",
                            lineHeight: 1.35,
                            fontSize: "10px",
                            fontWeight: "700",
                            color: "#6b7280"
                        }}
                    >
                        CN ₹ {formatAmount(creditAmount)}
                        {(creditNote?.notes || [])[0]?.voucher_no && (
                            <div style={{ fontWeight: "600" }}>
                                {(creditNote.notes || [])
                                    .map((note) => note.voucher_no)
                                    .filter(Boolean)
                                    .join(", ")}
                            </div>
                        )}
                    </div>
                )}

                {/* INVOICE DAYS: "12 / 45 days" - the day count turns
                    red once the credit period is reached ("50 / 45"). */}
                {age && (
                    <div
                        title={[
                            `Invoice date ${formatDate(getInvoiceDate(row))}`,
                            `Payment due ${formatDate(age.dueDate)} (${age.limit} days credit)`,
                            ageReached
                                ? `Overdue by ${age.days - age.limit} days`
                                : `${age.limit - age.days} days left`
                        ].join("\n")}
                        style={{
                            width: "100%",
                            textAlign: "center",
                            lineHeight: 1.35,
                            fontSize: "10px",
                            fontWeight: "700",
                            color: "#05693a"
                        }}
                    >
                        <span style={{ color: ageReached ? "#d92d20" : "#05693a" }}>
                            {age.days}
                        </span>{" "}
                        / {age.limit} days
                    </div>
                )}

                <button
                    type="button"
                    onClick={() => openTracking(row, "PO")}
                    style={{
                        padding: "3px 10px",
                        border: "1px solid #05693a",
                        borderRadius: "4px",
                        background: "#fff",
                        color: "#05693a",
                        fontSize: "10px",
                        fontWeight: "700",
                        cursor: "pointer"
                    }}
                >
                    Tracking
                </button>
            </div>
        );
    };

    // Expanded item details under an invoice row.
    // PO number, "Same PO" warning and reference (used by the mobile cards)
    const renderPoInfo = (row, samePoInvoices, hasPoDoc) => (
        <>
            {row.order_no && (
                <div
                    style={{
                        color: samePoInvoices.length > 0 ? "#dc3545" : "inherit"
                    }}
                >
                    {hasPoDoc ? (
                        <AttachedTag label="PO" warn={samePoInvoices.length > 0}>
                            {row.order_no}
                        </AttachedTag>
                    ) : (
                        row.order_no
                    )}
                </div>
            )}

            {samePoInvoices.length > 0 && (
                <div
                    style={{
                        marginTop: "3px",
                        color: "#dc3545",
                        fontSize: "11px",
                        fontWeight: "700"
                    }}
                >
                    Same PO:{" "}
                    {samePoInvoices.map((other) => getInvoiceNo(other)).join(", ")}
                </div>
            )}

            {row.reference && (
                <div style={{ marginTop: row.order_no ? "4px" : "0", color: "#555" }}>
                    Ref: {row.reference}
                </div>
            )}

            {!row.order_no && !row.reference && (
                <span style={{ color: "#999" }}>—</span>
            )}
        </>
    );

    // =====================================================
    // MOBILE: one card per invoice instead of the wide table
    // =====================================================
    const cardLabelStyle = {
        fontSize: "11px",
        fontWeight: "700",
        color: "#6b7280",
        textTransform: "uppercase",
        letterSpacing: "0.03em",
        marginBottom: "4px"
    };

    const renderInvoiceCard = (row, index) => {
        const invoiceNo = getInvoiceNo(row);
        const partyName = getPartyName(row);
        const isExpanded = expandedInvoice === invoiceNo;
        const items = Array.isArray(row.items) ? row.items : [];
        const isPartyExpanded = expandedParty === invoiceNo;
        const hasAddress = Boolean(
            row.mailing_name || row.mailing_address || row.mobile
        );
        const samePoInvoices = getSamePoInvoices(row);
        const hasInvoiceDoc = hasInvoiceDocument(row);
        const hasPoDoc = hasPoDocument(row);

        return (
            <div
                key={`${invoiceNo}-${index}`}
                style={{
                    background: row.__groupBg || "#fff",
                    border: "1px solid #e5e7eb",
                    borderLeft: "4px solid #05693a",
                    borderRadius: "12px",
                    padding: "12px",
                    boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
                    fontSize: "13px",
                    color: "#1f2937"
                }}
            >
                {/* TOP: number, date, amount */}
                <div
                    style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "8px",
                        marginBottom: "8px"
                    }}
                >
                    <span style={{ color: "#6b7280", fontWeight: "600" }}>
                        #{index + 1} · {formatDate(getInvoiceDate(row))}
                    </span>
                    <span
                        style={{
                            color: "#198754",
                            fontWeight: "800",
                            fontSize: "15px",
                            whiteSpace: "nowrap"
                        }}
                    >
                        ₹ {formatAmount(row.invoice_amount)}
                    </span>
                </div>

                {/* INVOICE NO (tap to see items) */}
                <div
                    style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: "6px",
                        fontWeight: "700",
                        fontSize: "14px",
                        wordBreak: "break-word"
                    }}
                >
                    {hasInvoiceDoc ? (
                        <AttachedTag label="Invoice">{invoiceNo}</AttachedTag>
                    ) : (
                        <span>{invoiceNo}</span>
                    )}
                </div>

                {/* PARTY */}
                <div style={{ marginTop: "6px", fontWeight: "600", wordBreak: "break-word" }}>
                    {partyName}
                    {row.credit_period && (
                        <div style={{ marginTop: "2px", color: "#dc3545", fontSize: "11px" }}>
                            Credit Period: {row.credit_period}
                        </div>
                    )}
                </div>

                {hasAddress && (
                    <button
                        type="button"
                        onClick={() => toggleParty(invoiceNo)}
                        style={{
                            marginTop: "4px",
                            padding: 0,
                            border: "none",
                            background: "none",
                            color: "#05693a",
                            fontSize: "12px",
                            fontWeight: "700",
                            cursor: "pointer"
                        }}
                    >
                        {isPartyExpanded ? "▲ Hide address" : "▼ Show address"}
                    </button>
                )}

                {isPartyExpanded && hasAddress && (
                    <div
                        style={{
                            marginTop: "6px",
                            padding: "7px 9px",
                            background: "#f7f9f8",
                            borderLeft: "3px solid #05693a",
                            borderRadius: "4px",
                            fontSize: "12px",
                            lineHeight: "1.5",
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word"
                        }}
                    >
                        {row.mailing_name && (
                            <div style={{ fontWeight: "700" }}>{row.mailing_name}</div>
                        )}
                        {row.mailing_address && <div>{row.mailing_address}</div>}
                        {row.mobile && (
                            <div style={{ marginTop: "4px" }}>
                                <strong>Mobile:</strong>{" "}
                                <a href={`tel:${row.mobile}`}>{row.mobile}</a>
                            </div>
                        )}
                    </div>
                )}

                {/* PO NUMBER */}
                <div
                    style={{
                        marginTop: "10px",
                        paddingTop: "10px",
                        borderTop: "1px dashed #e5e7eb",
                        fontWeight: "600",
                        wordBreak: "break-word"
                    }}
                >
                    <div style={cardLabelStyle}>PO Number</div>
                    {renderPoInfo(row, samePoInvoices, hasPoDoc)}
                </div>

                {/* ATTACHMENTS */}
                <div style={{ marginTop: "10px" }}>
                    <div style={cardLabelStyle}>Attachments</div>
                    {renderAttachmentsCell(row)}
                </div>

                {/* SECURITY DEPOSIT + TRACKING */}
                <div
                    style={{
                        display: "grid",
                        gridTemplateColumns: "1fr 1fr",
                        gap: "10px",
                        marginTop: "10px"
                    }}
                >
                    <div style={{ minWidth: 0 }}>
                        <div style={cardLabelStyle}>Security Deposit</div>
                        {renderSdCell(row)}
                    </div>
                    <div style={{ minWidth: 0 }}>
                        <div style={cardLabelStyle}>Tracking</div>
                        {renderTrackingCell(row, invoiceNo)}
                    </div>
                </div>

                {/* ITEMS */}
                {items.length > 0 && (
                    <button
                        type="button"
                        onClick={() => toggleInvoice(invoiceNo)}
                        style={{
                            marginTop: "12px",
                            width: "100%",
                            padding: "9px",
                            borderRadius: "8px",
                            border: "1px solid #05693a",
                            background: isExpanded ? "#05693a" : "#fff",
                            color: isExpanded ? "#fff" : "#05693a",
                            fontWeight: "700",
                            fontSize: "13px",
                            cursor: "pointer"
                        }}
                    >
                        {isExpanded
                            ? "▲ Hide items"
                            : `▼ Show items (${items.length})`}
                    </button>
                )}

                {isExpanded && (
                    <div style={{ marginTop: "10px", overflowX: "auto" }}>
                        {renderInvoiceDetails(row, invoiceNo, items)}
                    </div>
                )}

                {expandedPayment === invoiceNo && (
                    <div style={{ marginTop: "10px", overflowX: "auto" }}>
                        <KsebPaymentDetailsModal
                            inline
                            invoice={row}
                            onClose={() => setExpandedPayment(null)}
                        />
                    </div>
                )}
            </div>
        );
    };

    const renderInvoiceDetails = (row, invoiceNo, items) => (
        <div
            style={{
                border: "1px solid #cbd8d0",
                borderRadius: "6px",
                overflow: "hidden"
            }}
        >
            <div
                style={{
                    padding: "10px 12px",
                    background: "#eef6f1",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "10px",
                    flexWrap: "wrap"
                }}
            >
                <div>
                    <strong style={{ color: "#05693a" }}>Invoice Details</strong>

                    <div
                        style={{
                            marginTop: "4px",
                            fontSize: "11px",
                            color: "#444"
                        }}
                    >
                        {invoiceNo} • {formatDate(getInvoiceDate(row))}
                    </div>
                </div>

                <div style={{ fontWeight: "800", color: "#198754" }}>
                    Total: ₹ {formatAmount(row.invoice_amount)}
                </div>
            </div>

            <div style={{ padding: "10px", overflowX: "auto" }}>
                <table className="kseb-item-table">
                    <thead>
                        <tr>
                            <th style={{ width: "45px" }}>#</th>
                            <th>Item</th>
                            <th style={{ width: "90px" }}>Qty</th>
                            <th style={{ width: "110px" }}>Rate</th>
                            <th style={{ width: "100px" }}>Discount</th>
                            <th style={{ width: "70px" }}>GST %</th>
                            <th style={{ width: "130px" }}>Amount</th>
                            <th>Description</th>
                        </tr>
                    </thead>

                    <tbody>
                        {items.map((item, itemIndex) => (
                            <tr key={`${invoiceNo}-item-${itemIndex}`}>
                                <td style={{ textAlign: "center" }}>
                                    {itemIndex + 1}
                                </td>

                                <td style={{ fontWeight: "700", minWidth: "200px" }}>
                                    {item.item_name}

                                    {item.item_alias && (
                                        <div
                                            style={{
                                                marginTop: "3px",
                                                fontSize: "10px",
                                                color: "#777"
                                            }}
                                        >
                                            Alias: {item.item_alias}
                                        </div>
                                    )}
                                </td>

                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                    {formatAmount(item.quantity)}
                                </td>

                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                    ₹ {formatAmount(item.rate)}
                                </td>

                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                    {formatAmount(item.discount)}
                                </td>

                                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                                    {Number(item.gst_rate) ? formatRate(item.gst_rate) : "—"}
                                </td>

                                <td
                                    style={{
                                        textAlign: "right",
                                        fontWeight: "700",
                                        whiteSpace: "nowrap"
                                    }}
                                >
                                    ₹ {formatAmount(item.amount)}
                                </td>

                                <td
                                    style={{
                                        minWidth: "220px",
                                        whiteSpace: "pre-wrap",
                                        wordBreak: "break-word"
                                    }}
                                >
                                    {item.temp_description && (
                                        <div style={{ marginBottom: "4px" }}>
                                            <strong>Note:</strong>{" "}
                                            {item.temp_description}
                                        </div>
                                    )}

                                    {item.description && (
                                        <div>{item.description}</div>
                                    )}

                                    {item.godown && (
                                        <div
                                            style={{
                                                marginTop: "4px",
                                                fontSize: "10px",
                                                color: "#666"
                                            }}
                                        >
                                            Godown: {item.godown}
                                        </div>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>

                    <tfoot>
                        {(() => {
                            const gst = getGstSummary(row, items);
                            const label = {
                                textAlign: "right",
                                fontWeight: "700",
                                background: "#f5f8f6"
                            };
                            const value = {
                                textAlign: "right",
                                fontWeight: "700",
                                background: "#f5f8f6",
                                whiteSpace: "nowrap"
                            };
                            const strongStyle = { fontWeight: "800", color: "#05693a" };
                            const line = (key, text, amount, strong = false) => (
                                <tr key={key}>
                                    <td colSpan={6} style={strong ? { ...label, ...strongStyle } : label}>
                                        {text}
                                    </td>
                                    <td style={strong ? { ...value, ...strongStyle } : value}>
                                        ₹ {formatAmount(amount)}
                                    </td>
                                    <td style={{ background: "#f5f8f6" }} />
                                </tr>
                            );

                            return [
                                line("items", "Item Total", getItemTotal(items), true),
                                ...gst.lines.map((l) =>
                                    line(`gst-${l.rate}`, `GST ${formatRate(l.rate)}`, l.amount)
                                ),
                                gst.lines.length > 1
                                    ? line("gst-total", "Total GST", gst.gstTotal)
                                    : null,
                                gst.roundOff ? line("round", "Round Off", gst.roundOff) : null,
                                line("invoice", "Invoice Total", gst.invoiceAmount, true),
                            ];
                        })()}
                    </tfoot>
                </table>
            </div>

            <div
                style={{
                    padding: "10px 12px",
                    borderTop: "1px solid #ddd",
                    background: "#fff",
                    display: "grid",
                    gridTemplateColumns: screenWidth < 800 ? "1fr" : "1fr 1fr",
                    gap: "8px 20px",
                    fontSize: "11px"
                }}
            >
                {row.mailing_name && (
                    <div>
                        <strong>Mailing Name:</strong> {row.mailing_name}
                    </div>
                )}

                {row.mailing_address && (
                    <div>
                        <strong>Address:</strong> {row.mailing_address}
                    </div>
                )}

                {row.order_no && (
                    <div>
                        <strong>PO Number:</strong> {row.order_no}
                    </div>
                )}

                {row.reference && (
                    <div>
                        <strong>Reference:</strong> {row.reference}
                    </div>
                )}

                {row.sales_ledger && (
                    <div>
                        <strong>Sales Ledger:</strong> {row.sales_ledger}
                    </div>
                )}

                {row.godown && (
                    <div>
                        <strong>Godown:</strong> {row.godown}
                    </div>
                )}

                {row.enquiry_no && (
                    <div>
                        <strong>Enquiry No:</strong> {row.enquiry_no}
                    </div>
                )}

                {row.narration && (
                    <div
                        style={{
                            gridColumn: screenWidth < 800 ? "auto" : "1 / -1"
                        }}
                    >
                        <strong>Narration:</strong> {row.narration}
                    </div>
                )}
            </div>
        </div>
    );

    return (
        <>
            <style>{`
                /* Only lock page scrolling on bigger screens, where the
                   table has its own scroll box. Phones scroll the page. */
                @media (min-width: 768px) {
                    html,
                    body,
                    #root {
                        overflow: hidden;
                    }
                }

                .kseb-invoice-table-container {
                    scrollbar-width: thin;
                }

                .kseb-invoice-table-container::-webkit-scrollbar {
                    width: 8px;
                    height: 8px;
                }

                .kseb-invoice-table-container::-webkit-scrollbar-thumb {
                    background: #aaa;
                    border-radius: 5px;
                }

                .kseb-item-table {
                    width: 100%;
                    border-collapse: collapse;
                    font-size: 12px;
                }

                .kseb-item-table th {
                    padding: 7px;
                    background: #eaf3ee;
                    border: 1px solid #d0ddd5;
                    text-align: center;
                    color: #05693a;
                    white-space: nowrap;
                }

                .kseb-item-table td {
                    padding: 7px;
                    border: 1px solid #ddd;
                    vertical-align: top;
                }

                .kseb-export-wrapper {
                    position: relative;
                    display: inline-block;
                }

                .kseb-export-button {
                    height: 36px;
                    padding: 0 14px;
                    border: 1px solid #05693a;
                    background: #05693a;
                    color: #fff;
                    border-radius: 6px;
                    cursor: pointer;
                    font-size: 13px;
                    font-weight: 700;
                    display: inline-flex;
                    align-items: center;
                    gap: 7px;
                }

                .kseb-export-button:hover {
                    background: #04572f;
                }

                .kseb-export-menu {
                    position: absolute;
                    top: calc(100% + 5px);
                    right: 0;
                    min-width: 180px;
                    background: #fff;
                    border: 1px solid #d0d0d0;
                    border-radius: 7px;
                    box-shadow: 0 5px 18px rgba(0,0,0,0.15);
                    padding: 5px;
                    z-index: 1000;
                }

                .kseb-export-menu button {
                    width: 100%;
                    border: none;
                    background: #fff;
                    padding: 10px 12px;
                    text-align: left;
                    border-radius: 5px;
                    cursor: pointer;
                    font-size: 13px;
                    font-weight: 600;
                    color: #333;
                }

                .kseb-export-menu button:hover {
                    background: #eef6f1;
                    color: #05693a;
                }

                @media (max-width: 700px) {
                    .kseb-item-table {
                        font-size: 10px;
                    }

                    .kseb-item-table th,
                    .kseb-item-table td {
                        padding: 5px;
                    }

                    .kseb-export-menu {
                        right: auto;
                        left: 0;
                    }
                }
            `}</style>

            {renderBanner()}

            <div
                style={{
                    padding: screenWidth < 700 ? "10px" : "20px",
                    boxSizing: "border-box",
                    width: "100%"
                }}
            >
                <div
                    style={{
                        position: "sticky",
                        top: "65px",
                        zIndex: 100,
                        background: "#fff",
                        padding: screenWidth < 700 ? "8px 0" : "10px 0",
                        borderBottom: "1px solid #ddd"
                    }}
                >
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "12px",
                            flexWrap: screenWidth < 900 ? "wrap" : "nowrap"
                        }}
                    >
                        <h2
                            style={{
                                margin: 0,
                                color: "#05693a",
                                fontSize: screenWidth < 700 ? "20px" : "25px",
                                fontWeight: "700",
                                flex: 1,
                                textAlign: screenWidth < 900 ? "left" : "center",
                                order: screenWidth < 900 ? 1 : 2
                            }}
                        >
                            KSEB Invoices
                        </h2>

                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "8px",
                                order: screenWidth < 900 ? 2 : 1,
                                marginLeft: screenWidth < 900 ? 0 : "auto"
                            }}
                        >
                            {/* PARTY / DATE SWITCH */}
                            <div
                                style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    padding: "3px",
                                    background: "#eef3f0",
                                    border: "1px solid #c8d8cf",
                                    borderRadius: "8px",
                                    gap: "3px"
                                }}
                            >
                                <button
                                    type="button"
                                    onClick={() => setViewMode("party")}
                                    style={viewButtonStyle(viewMode === "party")}
                                >
                                    Party Wise
                                </button>

                                <button
                                    type="button"
                                    onClick={() => setViewMode("date")}
                                    style={viewButtonStyle(viewMode === "date")}
                                >
                                    Date Wise
                                </button>
                            </div>

                            {/* EXPORT DROPDOWN */}
                            <div className="kseb-export-wrapper">
                                <button
                                    type="button"
                                    className="kseb-export-button"
                                    onClick={() =>
                                        setExportOpen((previous) => !previous)
                                    }
                                >
                                    <span>⇩</span>
                                    <span>Export</span>
                                    <span style={{ fontSize: "10px" }}>▼</span>
                                </button>

                                {exportOpen && (
                                    <div className="kseb-export-menu">
                                        <button type="button" onClick={exportToExcel}>
                                            📊 Export to Excel
                                        </button>

                                        <button type="button" onClick={exportToPDF}>
                                            📄 Export to PDF
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* FILTERS */}
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                            flexWrap: "wrap",
                            marginTop: "10px"
                        }}
                    >
                        <input
                            type="text"
                            placeholder="Search Invoice / Party / Item / Order / Mobile..."
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            style={{
                                width: screenWidth < 700 ? "100%" : "340px",
                                height: "36px",
                                padding: "7px 10px",
                                border: "1px solid #ccc",
                                borderRadius: "6px",
                                fontSize: "13px",
                                boxSizing: "border-box"
                            }}
                        />

                        <select
                            value={selectedMonth}
                            onChange={(e) => setSelectedMonth(e.target.value)}
                            style={selectStyle}
                        >
                            <option value="all">All Months</option>
                            <option value="4">April</option>
                            <option value="5">May</option>
                            <option value="6">June</option>
                            <option value="7">July</option>
                            <option value="8">August</option>
                            <option value="9">September</option>
                            <option value="10">October</option>
                            <option value="11">November</option>
                            <option value="12">December</option>
                            <option value="1">January</option>
                            <option value="2">February</option>
                            <option value="3">March</option>
                        </select>

                        <select
                            value={sortOrder}
                            onChange={(e) => setSortOrder(e.target.value)}
                            style={selectStyle}
                        >
                            <option value="newest">New → Old</option>
                            <option value="oldest">Old → New</option>
                        </select>

                        <select
                            value={amountSort}
                            onChange={(e) => setAmountSort(e.target.value)}
                            style={selectStyle}
                        >
                            <option value="default">Invoice Amount</option>
                            <option value="highest">Highest → Lowest</option>
                            <option value="lowest">Lowest → Highest</option>
                        </select>

                        <CheckboxFilter
                            label="Status"
                            options={statusOptions}
                            selected={statusFilter}
                            onChange={setStatusFilter}
                        />

                        <select
                            value={documentFilter}
                            onChange={(e) => setDocumentFilter(e.target.value)}
                            style={activeSelectStyle(documentFilter !== "all")}
                        >
                            <option value="all">All Documents</option>
                            <option value="missing_any">
                                PO or Invoice Not Attached
                            </option>
                            <option value="missing_po">PO Not Attached</option>
                            <option value="missing_invoice">
                                Invoice Not Attached
                            </option>
                            <option value="missing_both">Both Not Attached</option>
                            <option value="attached">PO + Invoice Attached</option>
                            <option value="same_po">Same PO Number</option>
                        </select>

                        <button
                            onClick={clearFilters}
                            style={{
                                height: "36px",
                                padding: "0 12px",
                                border: "1px solid #ccc",
                                background: "#f8f9fa",
                                borderRadius: "6px",
                                cursor: "pointer",
                                fontSize: "13px",
                                fontWeight: "600"
                            }}
                        >
                            Clear
                        </button>
                    </div>

                    {/* TOTALS (hidden on phones so the invoice cards get the space) */}
                    {!isMobile && (
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                            flexWrap: "wrap",
                            marginTop: "10px"
                        }}
                    >
                        <div style={chipStyle("#eef3f0", "#05693a")}>
                            Total Invoices: {totals.invoiceCount}
                        </div>

                        <div style={chipStyle("#edf8f1", "#198754")}>
                            Invoice Value: ₹ {formatAmount(totals.invoiceAmount)}
                        </div>

                        {totals.missingDocsCount > 0 && (
                            <button
                                type="button"
                                title="Show only invoices without a PO or Invoice document"
                                onClick={() => setDocumentFilter("missing_any")}
                                style={{
                                    ...chipStyle("#fff4e5", "#b35c00"),
                                    cursor: "pointer"
                                }}
                            >
                                PO / Invoice Not Attached:{" "}
                                {totals.missingDocsCount}
                            </button>
                        )}

                        {totals.notPaidCount > 0 && (
                            <button
                                type="button"
                                title="Show only invoices not fully paid"
                                onClick={() => setPaymentFilter("not_paid")}
                                style={{
                                    ...chipStyle("#fdecec", "#b42318"),
                                    cursor: "pointer"
                                }}
                            >
                                Not Paid: {totals.notPaidCount} · Balance: ₹{" "}
                                {formatAmount(totals.balanceAmount)}
                            </button>
                        )}

                        {totals.sdOverdueCount > 0 && (
                            <button
                                type="button"
                                title={`Security Deposit not refunded ${sdRefundDays} days after the receipt`}
                                onClick={() => setPaymentFilter("sd_overdue")}
                                style={{
                                    ...chipStyle("#b42318", "#fff"),
                                    cursor: "pointer"
                                }}
                            >
                                SD Overdue: {totals.sdOverdueCount} · ₹{" "}
                                {formatAmount(totals.sdOverdueAmount)}
                            </button>
                        )}

                        {totals.sanctionedCount > 0 && (
                            <button
                                type="button"
                                title="Show only invoices with payment sanctioned but not yet credited to the bank"
                                onClick={() => setPaymentFilter("sanctioned")}
                                style={{
                                    ...chipStyle("#e8f1fb", "#1d5fa8"),
                                    cursor: "pointer"
                                }}
                            >
                                Payment Sanctioned: {totals.sanctionedCount} · ₹{" "}
                                {formatAmount(totals.sanctionedAmount)}
                            </button>
                        )}

                        {paymentFilter !== "all" && (
                            <button
                                type="button"
                                title="Show all invoices again"
                                onClick={() => setPaymentFilter("all")}
                                style={{
                                    ...chipStyle("#1e293b", "#fff"),
                                    cursor: "pointer"
                                }}
                            >
                                Showing only:{" "}
                                {{
                                    not_paid: "Not Paid",
                                    sanctioned: "Payment Sanctioned",
                                    sd_overdue: "Security Deposit Overdue",
                                    paid: "Paid",
                                    credit_note: "Credit Note (Cancelled)"
                                }[paymentFilter] || paymentFilter}{" "}
                                ✕
                            </button>
                        )}

                        {selectedMonth !== "all" && (
                            <div style={chipStyle("#fff4e5", "#b35c00")}>
                                Export filter: {getExportMonthName()}
                            </div>
                        )}
                    </div>
                    )}
                </div>

                {loading && (
                    <div
                        style={{
                            padding: "20px",
                            textAlign: "center",
                            fontWeight: "600",
                            color: "#05693a"
                        }}
                    >
                        Loading KSEB Invoices...
                    </div>
                )}

                {!loading && filteredData.length === 0 && (
                    <div
                        style={{
                            padding: "40px 20px",
                            textAlign: "center",
                            color: "#777",
                            fontSize: "14px"
                        }}
                    >
                        No KSEB invoices found.
                    </div>
                )}

                {!loading && filteredData.length > 0 && isMobile && (
                    <div
                        style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: "12px",
                            marginTop: "10px",
                            paddingBottom: "20px"
                        }}
                    >
                        {groupedDisplayData.map((row, index) =>
                            renderInvoiceCard(row, index)
                        )}
                    </div>
                )}

                {!loading && filteredData.length > 0 && !isMobile && (
                    <div
                        className="kseb-invoice-table-container"
                        style={{
                            width: "100%",
                            overflowX: "auto",
                            overflowY: "auto",
                            marginTop: "10px",
                            height: "calc(100vh - 245px)",
                            minHeight: "300px",
                            boxSizing: "border-box",
                            position: "relative"
                        }}
                    >
                        <table
                            style={{
                                width: "100%",
                                minWidth: "1465px",
                                tableLayout: "fixed",
                                borderCollapse: "separate",
                                borderSpacing: 0,
                                fontSize:
                                    screenWidth < 700
                                        ? "9px"
                                        : screenWidth < 1100
                                            ? "10px"
                                            : "12px"
                            }}
                        >
                            <thead>
                                <tr>
                                    <th style={{ ...thStyle, width: "50px" }}>S.No</th>
                                    <th style={{ ...thStyle, width: "95px" }}>
                                        Invoice Date
                                    </th>
                                    <th style={{ ...thStyle, width: "180px" }}>
                                        Invoice No
                                    </th>
                                    <th style={{ ...thStyle, width: "250px" }}>
                                        KSEB Party
                                    </th>
                                    <th style={{ ...thStyle, width: "150px" }}>
                                        PO Number
                                    </th>
                                    <th style={{ ...thStyle, width: "150px" }}>
                                        Invoice Amount
                                    </th>
                                    <th style={{ ...thStyle, width: "260px" }}>
                                        Attachments
                                    </th>
                                    <th style={{ ...thStyle, width: "130px" }}>
                                        Security Deposit
                                    </th>
                                    <th style={{ ...thStyle, width: "150px" }}>
                                        Tracking
                                    </th>
                                </tr>
                            </thead>

                            <tbody>
                                {groupedDisplayData.map((row, index) => {
                                    const invoiceNo = getInvoiceNo(row);
                                    const partyName = getPartyName(row);
                                    const isExpanded = expandedInvoice === invoiceNo;
                                    const items = Array.isArray(row.items)
                                        ? row.items
                                        : [];
                                    const isPartyExpanded =
                                        expandedParty === invoiceNo;
                                    const hasAddress = Boolean(
                                        row.mailing_name ||
                                        row.mailing_address ||
                                        row.mobile
                                    );
                                    const samePoInvoices = getSamePoInvoices(row);
                                    const hasInvoiceDoc = hasInvoiceDocument(row);
                                    const hasPoDoc = hasPoDocument(row);

                                    return (
                                        <React.Fragment key={`${invoiceNo}-${index}`}>
                                            <tr
                                                style={{
                                                    background:
                                                        row.__groupBg || "#fff"
                                                }}
                                            >
                                                <td
                                                    style={{
                                                        ...tdStyle,
                                                        textAlign: "center",
                                                        fontWeight: "700"
                                                    }}
                                                >
                                                    {index + 1}
                                                </td>

                                                <td
                                                    style={{
                                                        ...tdStyle,
                                                        textAlign: "center",
                                                        whiteSpace: "nowrap",
                                                        fontWeight: "700"
                                                    }}
                                                >
                                                    {formatDate(getInvoiceDate(row))}
                                                </td>

                                                {/* INVOICE NO (green tag = invoice document attached) */}
                                                <td
                                                    style={{
                                                        ...tdStyle,
                                                        fontWeight: "700",
                                                        wordBreak: "break-word"
                                                    }}
                                                >
                                                    <div
                                                        style={{
                                                            display: "flex",
                                                            alignItems: "flex-start",
                                                            gap: "5px"
                                                        }}
                                                    >
                                                        <button
                                                            type="button"
                                                            disabled={items.length === 0}
                                                            onClick={() =>
                                                                toggleInvoice(invoiceNo)
                                                            }
                                                            style={expandButtonStyle(
                                                                items.length > 0
                                                            )}
                                                        >
                                                            {items.length > 0
                                                                ? isExpanded
                                                                    ? "▲"
                                                                    : "▼"
                                                                : ""}
                                                        </button>

                                                        {hasInvoiceDoc ? (
                                                            <AttachedTag label="Invoice">
                                                                {invoiceNo}
                                                            </AttachedTag>
                                                        ) : (
                                                            <span>{invoiceNo}</span>
                                                        )}
                                                    </div>
                                                </td>

                                                {/* KSEB PARTY */}
                                                <td
                                                    style={{
                                                        ...tdStyle,
                                                        fontWeight: "600",
                                                        wordBreak: "break-word"
                                                    }}
                                                >
                                                    <div
                                                        style={{
                                                            display: "flex",
                                                            alignItems: "flex-start",
                                                            gap: "5px"
                                                        }}
                                                    >
                                                        <button
                                                            type="button"
                                                            disabled={!hasAddress}
                                                            onClick={() =>
                                                                toggleParty(invoiceNo)
                                                            }
                                                            style={expandButtonStyle(
                                                                hasAddress
                                                            )}
                                                        >
                                                            {hasAddress
                                                                ? isPartyExpanded
                                                                    ? "▲"
                                                                    : "▼"
                                                                : ""}
                                                        </button>

                                                        <div style={{ flex: 1, minWidth: 0 }}>
                                                            {/* Long party names wrap inside the column
                                                                instead of running into PO Number. */}
                                                            <div
                                                                style={{
                                                                    whiteSpace: "normal",
                                                                    overflowWrap: "anywhere",
                                                                    wordBreak: "break-word"
                                                                }}
                                                            >
                                                                {partyName}
                                                            </div>

                                                            {row.credit_period && (
                                                                <div
                                                                    style={{
                                                                        marginTop: "4px",
                                                                        color: "#dc3545",
                                                                        fontSize: "10px"
                                                                    }}
                                                                >
                                                                    Credit Period:{" "}
                                                                    {row.credit_period}
                                                                </div>
                                                            )}
                                                        </div>
                                                    </div>

                                                    {isPartyExpanded && hasAddress && (
                                                        <div
                                                            style={{
                                                                marginTop: "7px",
                                                                marginLeft: "23px",
                                                                padding: "7px 9px",
                                                                background: "#f7f9f8",
                                                                borderLeft:
                                                                    "3px solid #05693a",
                                                                borderRadius: "4px",
                                                                fontSize: "11px",
                                                                lineHeight: "1.5",
                                                                whiteSpace: "pre-wrap",
                                                                wordBreak: "break-word"
                                                            }}
                                                        >
                                                            {row.mailing_name && (
                                                                <div
                                                                    style={{
                                                                        marginBottom: "4px",
                                                                        fontWeight: "700"
                                                                    }}
                                                                >
                                                                    <span style={{ color: "#05693a" }}>
                                                                        Mailing Name:
                                                                    </span>{" "}
                                                                    {row.mailing_name}
                                                                </div>
                                                            )}

                                                            {row.mailing_address && (
                                                                <div>
                                                                    <span
                                                                        style={{
                                                                            color: "#05693a",
                                                                            fontWeight: "700"
                                                                        }}
                                                                    >
                                                                        Address:
                                                                    </span>{" "}
                                                                    {row.mailing_address}
                                                                </div>
                                                            )}

                                                            {row.mobile && (
                                                                <div
                                                                    style={{
                                                                        marginTop: "4px",
                                                                        paddingTop: "4px",
                                                                        borderTop:
                                                                            "1px solid #ddd"
                                                                    }}
                                                                >
                                                                    <strong>Mobile:</strong>{" "}
                                                                    {row.mobile}
                                                                </div>
                                                            )}
                                                        </div>
                                                    )}
                                                </td>

                                                {/* PO NUMBER (tag = PO document attached;
                                                    red text = same PO number on other invoices) */}
                                                <td
                                                    style={{
                                                        ...tdStyle,
                                                        wordBreak: "break-word",
                                                        fontWeight: "600"
                                                    }}
                                                >
                                                    {row.order_no && (
                                                        <div
                                                            style={{
                                                                color:
                                                                    samePoInvoices.length > 0
                                                                        ? "#dc3545"
                                                                        : "inherit"
                                                            }}
                                                        >
                                                            {hasPoDoc ? (
                                                                <AttachedTag
                                                                    label="PO"
                                                                    warn={
                                                                        samePoInvoices.length > 0
                                                                    }
                                                                >
                                                                    {row.order_no}
                                                                </AttachedTag>
                                                            ) : (
                                                                row.order_no
                                                            )}
                                                        </div>
                                                    )}

                                                    {samePoInvoices.length > 0 && (
                                                        <div
                                                            title={samePoInvoices
                                                                .map(
                                                                    (other) =>
                                                                        `${getInvoiceNo(
                                                                            other
                                                                        )} (${formatDate(
                                                                            getInvoiceDate(other)
                                                                        )})`
                                                                )
                                                                .join("\n")}
                                                            style={{
                                                                marginTop: "3px",
                                                                color: "#dc3545",
                                                                fontSize: "10px",
                                                                fontWeight: "700",
                                                                cursor: "help"
                                                            }}
                                                        >
                                                            Same PO:{" "}
                                                            {samePoInvoices
                                                                .map((other) =>
                                                                    getInvoiceNo(other)
                                                                )
                                                                .join(", ")}
                                                        </div>
                                                    )}

                                                    {row.reference && (
                                                        <div
                                                            style={{
                                                                marginTop: row.order_no
                                                                    ? "5px"
                                                                    : "0",
                                                                color: "#555"
                                                            }}
                                                        >
                                                            Ref: {row.reference}
                                                        </div>
                                                    )}

                                                    {!row.order_no && !row.reference && (
                                                        <span style={{ color: "#999" }}>
                                                            —
                                                        </span>
                                                    )}
                                                </td>

                                                <td
                                                    style={{
                                                        ...tdStyle,
                                                        textAlign: "right",
                                                        fontWeight: "700",
                                                        color: "#198754"
                                                    }}
                                                >
                                                    ₹ {formatAmount(row.invoice_amount)}
                                                </td>

                                                <td style={tdStyle}>
                                                    {renderAttachmentsCell(row)}
                                                </td>

                                                <td style={{ ...tdStyle, textAlign: "center" }}>
                                                    {renderSdCell(row)}
                                                </td>

                                                <td style={{ ...tdStyle, textAlign: "center" }}>
                                                    {renderTrackingCell(row, invoiceNo)}
                                                </td>
                                            </tr>

                                            {isExpanded && (
                                                <tr>
                                                    <td
                                                        colSpan={9}
                                                        style={{
                                                            padding: "10px",
                                                            border: "1px solid #ddd",
                                                            background: "#fbfdfc"
                                                        }}
                                                    >
                                                        {renderInvoiceDetails(
                                                            row,
                                                            invoiceNo,
                                                            items
                                                        )}
                                                    </td>
                                                </tr>
                                            )}

                                            {expandedPayment === invoiceNo && (
                                                <tr>
                                                    <td
                                                        colSpan={9}
                                                        style={{
                                                            padding: "8px 10px",
                                                            border: "1px solid #ddd",
                                                            background: "#fbfdfc"
                                                        }}
                                                    >
                                                        <KsebPaymentDetailsModal
                                                            inline
                                                            invoice={row}
                                                            onClose={() =>
                                                                setExpandedPayment(null)
                                                            }
                                                        />
                                                    </td>
                                                </tr>
                                            )}
                                        </React.Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {trackingInvoice && (
                <KsebInvoiceTrackingModal
                    invoice={trackingInvoice}
                    initialDocType={trackingDocType}
                    onClose={() => setTrackingInvoice(null)}
                    onDocumentUploaded={(file, docType) =>
                        syncToPoDetails(trackingInvoice, file, docType)
                    }
                    onChanged={(documents) => {
                        fetchTrackingSummary();
                        updateRowDocuments(
                            getInvoiceNo(trackingInvoice),
                            documents
                        );
                    }}
                />
            )}
        </>
    );
};

export default KSEBInvoices;

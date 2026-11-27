// Picks the usual GST invoice fields out of PDF text.
// Every value is only a suggestion: the PDF Reader page shows them in an
// editable form before anything is saved or sent to Tally.

const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;

// OCR often reads the fixed "Z" (14th character) of a GSTIN as 7 or 2.
const OCR_GSTIN_RE = /\b(\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z])[Z72]([0-9A-Z])\b/g;

const MONTHS = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const pad = (n) => String(n).padStart(2, "0");

// "1,23,456.78" / "123456.78" / "1 23 456.00" -> 123456.78
export const parseAmount = (s) => {
    if (s === null || s === undefined) return null;
    const cleaned = String(s).replace(/[₹,\s]|Rs\.?|INR/gi, "");
    if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
};

// Amounts written with a decimal part or Indian grouping, e.g. 12,500.00 or 1,25,000
const AMOUNT_RE = /(?:₹|Rs\.?|INR)?\s*-?\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|-?\d+\.\d{2}\b/g;

const amountsIn = (line) =>
    (line.match(AMOUNT_RE) || [])
        .map(parseAmount)
        .filter((n) => n !== null);

// dd/mm/yyyy, dd-mm-yy, dd.mm.yyyy, 5-Nov-2026, 05 November 2026, 2026-11-05
export const toIsoDate = (raw) => {
    if (!raw) return "";
    const s = raw.trim();

    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (m) return valid(m[3], m[2], m[1]);

    m = s.match(/^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{2,4})$/);
    if (m) return valid(m[1], m[2], m[3]);

    m = s.match(/^(\d{1,2})[-/.\s]*([A-Za-z]{3,9})[-/.,\s]*(\d{2,4})$/);
    if (m) {
        const mon = MONTHS[m[2].toLowerCase().slice(0, 4)] || MONTHS[m[2].toLowerCase().slice(0, 3)];
        if (mon) return valid(m[1], mon, m[3]);
    }
    return "";
};

const valid = (d, mth, y) => {
    let year = Number(y);
    if (year < 100) year += 2000;
    const day = Number(d);
    const month = Number(mth);
    if (!(day >= 1 && day <= 31 && month >= 1 && month <= 12 && year >= 2000 && year <= 2100)) return "";
    return `${year}-${pad(month)}-${pad(day)}`;
};

const DATE_TOKEN =
    "(\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}|\\d{1,2}[-/.\\s]*[A-Za-z]{3,9}[-/.,\\s]*\\d{2,4})";

const firstMatch = (text, patterns) => {
    for (const re of patterns) {
        const m = text.match(re);
        if (m && m[1]) return m[1].trim();
    }
    return "";
};

// Last amount on the first line that matches one of the labels.
const amountAfterLabel = (lines, labels, { largest = false } = {}) => {
    for (const label of labels) {
        for (let i = 0; i < lines.length; i++) {
            if (!label.test(lines[i])) continue;
            // Value is on the same line, or right below the label (table layouts).
            let nums = amountsIn(lines[i].replace(label, " "));
            if (nums.length === 0 && lines[i + 1]) nums = amountsIn(lines[i + 1]);
            if (nums.length === 0) continue;
            return largest ? Math.max(...nums) : nums[nums.length - 1];
        }
    }
    return null;
};

// Sum of the tax amount on every line that mentions the tax (an invoice can
// list CGST once per rate). Rates such as "9%" are skipped.
const taxTotal = (lines, re) => {
    let total = 0;
    let found = false;
    for (const line of lines) {
        if (!re.test(line)) continue;
        if (/total|taxable|amount\s*in\s*words/i.test(line) && !/total\s*(c|s|i)gst/i.test(line)) continue;
        const nums = amountsIn(line.replace(/\d+(\.\d+)?\s*%/g, " "));
        if (nums.length === 0) continue;
        total += nums[nums.length - 1];
        found = true;
    }
    return found ? Math.round(total * 100) / 100 : null;
};

const JUNK_NAME =
    /tax\s*invoice|invoice|original|duplicate|triplicate|recipient|gstin|phone|mobile|email|e-mail|www\.|page\s*\d|state\s*code|bill\s*of\s*supply|^\W*$/i;

const looksLikeName = (s) => {
    const t = s.trim();
    const letters = (t.match(/[A-Za-z]/g) || []).length;
    return t.length >= 3 && t.length <= 80 && letters >= 3 && !JUNK_NAME.test(t);
};

// Text that follows a heading like "Buyer", "Bill To", "Supplier".
const nameAfter = (lines, heading) => {
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(heading);
        if (!m) continue;
        const rest = lines[i].slice(m.index + m[0].length).replace(/^[\s:.\-–]+/, "").split(/\s{2,}/)[0];
        if (looksLikeName(rest)) return rest.trim();
        for (let j = i + 1; j < Math.min(i + 4, lines.length); j++) {
            const candidate = lines[j].split(/\s{2,}/)[0];
            if (looksLikeName(candidate)) return candidate.trim();
        }
    }
    return "";
};

/**
 * @param {string} text            full PDF text
 * @param {object} opts
 * @param {string} [opts.ownGstin]  our own GSTIN, so the OTHER party's GSTIN is picked
 * @param {"purchase"|"sales"} [opts.nature="purchase"]
 */
export function detectInvoiceFields(text, { ownGstin = "", nature = "purchase" } = {}) {
    const flat = String(text || "").replace(/\r/g, "");
    const lines = flat.split("\n").map((l) => l.trim()).filter(Boolean);
    const upper = flat.toUpperCase();

    const own = ownGstin.trim().toUpperCase();
    const gstins = [...new Set(upper.replace(OCR_GSTIN_RE, "$1Z$2").match(GSTIN_RE) || [])];
    const partyGstins = gstins.filter((g) => g !== own);

    const invoiceNo = firstMatch(flat, [
        /(?:invoice|inv|bill)\s*(?:no|number|num|#)\.?\s*[:\-.]?\s*([A-Z0-9][A-Z0-9/\-_.]{0,29})/i,
        /(?:voucher|document|doc)\s*(?:no|number)\.?\s*[:-]?\s*([A-Z0-9][A-Z0-9/\-_.]{0,29})/i,
    ]).replace(/[.\-/]+$/, "");

    const rawDate = firstMatch(flat, [
        new RegExp(`(?:invoice|inv|bill)\\.?\\s*date\\s*[:\\-.]?\\s*${DATE_TOKEN}`, "i"),
        new RegExp(`\\bdated?\\s*[:\\-.]?\\s*${DATE_TOKEN}`, "i"),
        new RegExp(DATE_TOKEN),
    ]);

    const taxable = amountAfterLabel(lines, [
        /taxable\s*(?:value|amount|amt)/i,
        /sub\s*-?\s*total/i,
        /assessable\s*value/i,
    ]);

    const cgst = taxTotal(lines, /\bCGST\b|central\s*tax/i);
    const sgst = taxTotal(lines, /\b(?:SGST|UTGST)\b|state\s*tax/i);
    const igst = taxTotal(lines, /\bIGST\b|integrated\s*tax/i);

    let total = amountAfterLabel(
        lines,
        [
            /grand\s*total/i,
            /(?:net|total)\s*(?:invoice\s*)?(?:amount|amt|value)\s*(?:payable)?/i,
            /amount\s*payable/i,
            /invoice\s*(?:total|value)/i,
            /\btotal\b/i,
        ],
        { largest: true }
    );

    const roundOff = amountAfterLabel(lines, [/round(?:ed)?\s*-?\s*off|rounding/i]);

    // No usable total: rebuild it from the parts.
    if (total === null && taxable !== null) {
        total = Math.round((taxable + (cgst || 0) + (sgst || 0) + (igst || 0)) * 100) / 100;
    }

    // Party = the other side of the invoice.
    let partyName =
        nature === "sales"
            ? nameAfter(lines, /\b(?:buyer|bill(?:ed)?\s*to|consignee|customer|ship(?:ped)?\s*to)\b/i)
            : nameAfter(lines, /\b(?:seller|supplier|sold\s*by|vendor|from)\b/i);

    // Purchase bills usually start with the supplier's name.
    if (!partyName && nature !== "sales") {
        partyName = (lines.slice(0, 6).map((l) => l.split(/\s{2,}/)[0]).find(looksLikeName) || "").trim();
    }

    return {
        invoice_no: invoiceNo,
        invoice_date: toIsoDate(rawDate),
        party_name: partyName,
        party_gstin: partyGstins[0] || "",
        all_gstins: gstins,
        taxable_value: taxable,
        cgst,
        sgst,
        igst,
        round_off: roundOff !== null && Math.abs(roundOff) < 1 ? roundOff : null,
        total,
    };
}

/* =====================================================
   PO FILE -> SUPPLY / DELIVERY DATE

   Reads the Purchase Order PDF or photo in the browser (free: pdf.js
   for PDFs with text, Tesseract OCR for scans and photos, see
   EnquiryQuotation/docText.js) and looks for the supply date.

   KSEB orders write it in two ways:
     1. a date:      "Supply should be completed on or before 15.01.2027"
                     "Last date of delivery : 20/01/2027"
     2. a period:    "The materials shall be supplied within 15 (fifteen)
                     days from the date of this order"
                     "Delivery period : 30 days" / "within one month"
   A period is counted from the PO date.

   The result is only a suggestion: the PO form shows the sentence it
   came from and the date can always be changed by hand.
===================================================== */

const MONTHS = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
    may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
    dec: 12, december: 12,
};

const NUMBER_WORDS = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
    thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70,
    eighty: 80, ninety: 90, hundred: 100, a: 1, an: 1,
};

// Words that mark a sentence about supply / delivery
const SUPPLY_WORDS =
    /\b(suppl(?:y|ied|ies)|deliver(?:y|ed|ies)?|dispatch(?:ed)?|despatch(?:ed)?|completion|complete(?:d)?|execut(?:ed|ion)|lead\s*time)\b/i;

// Words that say the date is the deadline
const DEADLINE_WORDS =
    /\b(on\s+or\s+before|before|by|not\s+later\s+than|latest\s+by|last\s+date|due\s+date|date\s+of\s+(?:supply|delivery|completion))\b/i;

// Sentences that look like supply words but are about something else
const IGNORE_LINE =
    /\b(tender\s+(?:no|date)|quotation\s+(?:no|date)|letter\s+no|ref(?:erence)?\s*(?:no)?\s*[:.]|invoice\s+date|bill\s+date|guarantee|warranty|agreement|security\s+deposit|payment|e\.?m\.?d\.?)\b/i;

// Real supply words (a line with only "executed" / "completed" counts less)
const DELIVERY_WORDS = /\b(suppl(?:y|ied|ies)|deliver(?:y|ed|ies)?|dispatch(?:ed)?|despatch(?:ed)?)\b/i;

const pad = (n) => String(n).padStart(2, "0");
const toIso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

const validDate = (y, m, d) => {
    if (y < 100) y += 2000;
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1) return null; // 31-02 etc.
    return toIso(y, m, d);
};

const addDays = (iso, days) => {
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return toIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
};

const addMonths = (iso, months) => {
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + months, 1));
    const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
    return toIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, Math.min(d, last));
};

const todayIso = () => {
    const t = new Date();
    return toIso(t.getFullYear(), t.getMonth() + 1, t.getDate());
};

/* All dates written in a piece of text, with their position.
   Numeric dates are Indian style: day first (15.01.2027, 15/1/27). */
const findDates = (text) => {
    const found = [];
    const monthNames = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");

    // 15.01.2027  15/01/2027  15-01-27
    const numeric = /(?<!\d)(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{4}|\d{2})(?!\d)/g;
    // 15th January 2027  15-Jan-2027  15 Jan, 2027
    const dayMonth = new RegExp(
        `(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s./,-]*(?:of\\s+)?(${monthNames})\\.?[\\s./,-]*(\\d{4}|\\d{2})(?!\\d)`,
        "gi"
    );
    // January 15, 2027
    const monthDay = new RegExp(
        `\\b(${monthNames})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\d)`,
        "gi"
    );
    // 2027-01-15
    const isoRe = /(?<!\d)(20\d{2})-(\d{1,2})-(\d{1,2})(?!\d)/g;

    let m;
    while ((m = numeric.exec(text))) {
        const iso = validDate(+m[3], +m[2], +m[1]);
        if (iso) found.push({ iso, index: m.index, raw: m[0] });
    }
    while ((m = dayMonth.exec(text))) {
        const iso = validDate(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
        if (iso) found.push({ iso, index: m.index, raw: m[0] });
    }
    while ((m = monthDay.exec(text))) {
        const iso = validDate(+m[3], MONTHS[m[1].toLowerCase()], +m[2]);
        if (iso) found.push({ iso, index: m.index, raw: m[0] });
    }
    while ((m = isoRe.exec(text))) {
        const iso = validDate(+m[1], +m[2], +m[3]);
        if (iso) found.push({ iso, index: m.index, raw: m[0] });
    }
    return found;
};

/* "15", "fifteen", "forty five", "45 (forty five)" -> 15 / 45 */
const parseCount = (value) => {
    const v = String(value || "").toLowerCase().trim();
    if (/^\d+$/.test(v)) return Number(v);
    let total = 0;
    for (const w of v.split(/[\s-]+/)) {
        if (!(w in NUMBER_WORDS)) return null;
        total += NUMBER_WORDS[w];
    }
    return total || null;
};

const COUNT = "(\\d{1,3}|(?:(?:twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety)[\\s-]*)?(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety|hundred|a|an))";
const UNIT = "(days?|weeks?|months?)";
const PERIOD_RE = new RegExp(
    // "within 15 (fifteen) days", "15 days from", "period: 30 days", "within one month"
    `(?:within|in|period[^a-z0-9]{0,6}(?:of\\s+)?|time[^a-z0-9]{0,6}|schedule[^a-z0-9]{0,6}|:)?\\s*` +
        `(?:a\\s+period\\s+of\\s+)?\\b${COUNT}\\s*(?:\\(\\s*[a-z\\s-]+\\s*\\)\\s*)?(?:working\\s+|calendar\\s+)?${UNIT}\\b`,
    "gi"
);

const findPeriods = (text) => {
    const found = [];
    let m;
    PERIOD_RE.lastIndex = 0;
    while ((m = PERIOD_RE.exec(text))) {
        const count = parseCount(m[1]);
        if (!count) continue;
        const unit = m[2].toLowerCase().replace(/s$/, "");
        const days = unit === "day" ? count : unit === "week" ? count * 7 : null;
        const months = unit === "month" ? count : null;
        // A period that is not "within / from / period" is accepted only in
        // a supply sentence (checked by the caller); keep it reasonable.
        if ((days && days > 730) || (months && months > 24)) continue;
        found.push({ index: m.index, raw: m[0].trim(), days, months, count, unit });
    }
    return found;
};

/* The PO date written in the order ("Order No. ... dated 10.12.2026"),
   used when the PO date has not been typed in the form yet. */
export const findPoDateInText = (text) => {
    const lines = String(text || "").split(/\n/).slice(0, 40);
    for (const line of lines) {
        if (!/\b(order|p\.?\s*o\.?|purchase)\b/i.test(line)) continue;
        if (!/\b(date|dated|dt)\b/i.test(line)) continue;
        const d = findDates(line);
        if (d.length) return d[d.length - 1].iso;
    }
    // KSEB letter style: "No. LPO/6024/2026-27/00041   Date: 24-11-2026",
    // or a "Date | 24-11-2026" row of the PO box (not a quotation / ref date)
    for (const line of lines) {
        if (/\b(quotation|qtn|tender|ref|reference|letter|invoice|dtd)\b/i.test(line)) continue;
        const m = line.match(/(?:^|\s)(?:date|dated|dt)\b\.?\s*[:|-]?\s*(.*)$/i);
        if (!m) continue;
        const d = findDates(m[1]);
        if (d.length) return d[0].iso;
    }
    return "";
};

/* The PO / order number written in the order:
   "Purchase Order No. EE/ED/PO/123/2026-27 dated ...", "P.O No : 45/2026",
   "Order No.DB/AEE/12/2026-27 Dt. 10.12.2026" */
export const findPoNumberInText = (text) => {
    const lines = String(text || "").split(/\n/).slice(0, 60);
    const re =
        /\b(?:purchase\s+order|p\.?\s*o\.?|supply\s+order|work\s+order|order)\s*(?:no|number|nos?)\b\.?\s*[:.-]?\s*([A-Za-z0-9][A-Za-z0-9/.()&-]*(?:\s?[/-]\s?[A-Za-z0-9().&-]+)*)/i;
    for (const line of lines) {
        if (/\b(tender|quotation|letter|invoice|ref)\b\s*(?:no|number)/i.test(line)) continue;
        // "No. AE/ES/KLM/PO/45/2026-27 Dated 01.12.2026" (KSEB letter style, no word "order")
        const m =
            line.match(re) ||
            line.match(/^\s*no\.?\s*[:.]?\s*([A-Za-z0-9]+(?:[/-][A-Za-z0-9().&-]+){2,})\s+(?:dated|dt\.?|date)\b/i);
        if (!m) continue;
        const value = m[1].replace(/[.,;:-]+$/, "").trim();
        // A real order number has a digit and is not just a date
        if (!/\d/.test(value) || value.length < 2) continue;
        if (/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(value)) continue;
        return value;
    }
    return "";
};

/* PO value written in the order, e.g.
   "The contract value comes to Rs. 73750.00/-", "Total order value: Rs.1,25,000",
   "Grand Total (incl. GST) 73,750.00". Labels earlier in the list win. */
const AMOUNT_LABELS = [
    /\b(?:contract|order|po|purchase(?:\s+order)?|work\s+order|supply\s+order)\s+(?:value|amount)\b/i,
    /\btotal\s+(?:contract|order|po)\s+(?:value|amount)\b/i,
    /\bvalue\s+of\s+(?:the\s+)?(?:contract|order|purchase\s+order)\b/i,
    /\bgrand\s+total\b/i,
    /\btotal\s*\(?\s*(?:incl(?:uding|usive)?\.?|with)\s*(?:of\s+)?(?:gst|tax(?:es)?|all\s+taxes)\s*\)?/i,
    /\btotal\s+(?:amount|value|cost)\b/i,
    /\bnet\s+(?:amount|total|value)\b/i,
    // last: a "Total" row of the item table
    /^\s*total\b/i,
];
const AMOUNT_RE = /(?:rs\.?|inr|₹)?\s*:?\s*((?:\d{1,3}(?:,\d{2,3})+|\d+)(?:\.\d{1,2})?)(?:\s*\/-)?/gi;

export const findPoAmountInText = (text) => {
    const lines = String(text || "").split(/\n/).map((l) => l.replace(/\s+/g, " ").trim());
    for (const label of AMOUNT_LABELS) {
        for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(label);
            if (!m) continue;
            // amounts after the label on the same line, else on the next line
            const amountsIn = (str) => {
                const out = [];
                AMOUNT_RE.lastIndex = 0;
                let a;
                while ((a = AMOUNT_RE.exec(str))) {
                    const raw = a[1].replace(/,/g, "");
                    const value = Number(raw);
                    // skip GST % / years / small numbers
                    if (!value || value < 100 || /^(19|20)\d{2}$/.test(raw)) continue;
                    out.push(Math.round(value * 100) / 100);
                }
                return out;
            };
            const values = amountsIn(lines[i].slice(m.index + m[0].length));
            const found = values.length ? values : amountsIn(lines[i + 1] || "");
            if (!found.length) continue;
            // "Total" row of the item table: the last column is the amount;
            // other labels: the first amount after the label
            return label.source.startsWith("^") ? found[found.length - 1] : found[0];
        }
    }
    return null;
};

const shorten = (s) => {
    const clean = s.replace(/\s+/g, " ").trim();
    return clean.length > 240 ? `${clean.slice(0, 237)}...` : clean;
};

/* Labels that name the supply deadline. "Last date" ones also work when the
   date is further away (table: heading in one row, date in the row below;
   heading split over two lines "Last date" / "of supply"). */
const STRONG_LABEL =
    /\b(?:last|due|final|scheduled|stipulated|target)\s+date\s+(?:of|for)\s+(?:the\s+)?(?:supply|delivery|completion|despatch|dispatch)\b/gi;
const LABEL =
    /\b(?:date\s+of\s+(?:supply|delivery|completion)|(?:supply|delivery)\s+(?:due\s+)?date|(?:supply|deliver(?:y|ed)?)\s+(?:to\s+be\s+(?:completed|made)\s+)?(?:on\s+or\s+before|not\s+later\s+than|latest\s+by))\b/gi;

const findLabelledSupplyDate = (lines, base) => {
    const strong = new RegExp(STRONG_LABEL.source, "i");
    const flat = lines.filter((l) => !IGNORE_LINE.test(l) || strong.test(l)).join("\n");
    const ok = (iso) => (!base || (iso > base && iso <= addMonths(base, 24)));

    const tryLabel = (re, reach) => {
        re.lastIndex = 0;
        let m;
        // newlines inside the label are allowed ("Last date\nof supply")
        const text = flat.replace(/\n(?=\s*(?:of|for|date|supply|delivery)\b)/gi, " ");
        while ((m = re.exec(text))) {
            const after = text.slice(m.index + m[0].length, m.index + m[0].length + reach);
            const date = findDates(after)
                .sort((a, b) => a.index - b.index)
                .find((d) => ok(d.iso));
            if (date) {
                const start = text.lastIndexOf("\n", m.index) + 1;
                const lineEnd = text.indexOf("\n", m.index + m[0].length + date.index + date.raw.length);
                const phrase = text.slice(start, lineEnd === -1 ? undefined : lineEnd).replace(/\s+/g, " ");
                return { date: date.iso, phrase: shorten(phrase), kind: "date" };
            }
        }
        return null;
    };

    return tryLabel(STRONG_LABEL, 400) || tryLabel(LABEL, 60);
};

/**
 * Find the supply date in the text of a Purchase Order.
 *
 * @param {string} text    text of the PO (all pages)
 * @param {string} poDate  PO date "YYYY-MM-DD" (periods are counted from it)
 * @returns {null | {
 *   date: string,          // "YYYY-MM-DD"
 *   phrase: string,        // the sentence it was found in
 *   kind: "date"|"period",
 *   days?: number, months?: number,  // for kind "period"
 *   baseDate?: string      // date the period was counted from
 * }}
 */
export function findSupplyDate(text, poDate = "") {
    const lines = String(text || "")
        .replace(/\r/g, "")
        .split("\n")
        .map((l) => l.replace(/[ \t]+/g, " ").trim())
        .filter(Boolean);

    const base = poDate || findPoDateInText(text) || "";

    // 1. "Last date of supply" (or delivery / completion) written in the PO wins
    const labelled = findLabelledSupplyDate(lines, base);
    if (labelled) return labelled;

    const dateCandidates = [];
    const periodCandidates = [];

    lines.forEach((line, i) => {
        if (!SUPPLY_WORDS.test(line) || IGNORE_LINE.test(line)) return;

        // The date / period is often on the next line ("Delivery period :" \n "30 days")
        const next = lines[i + 1] && !SUPPLY_WORDS.test(lines[i + 1]) ? lines[i + 1] : "";
        const windowText = next ? `${line} ${next}` : line;
        const keyword = windowText.search(SUPPLY_WORDS);

        for (const d of findDates(windowText)) {
            if (base && d.iso <= base) continue; // before the order itself: not a supply date
            if (base && d.iso > addMonths(base, 24)) continue;
            let score = 1;
            if (d.index >= keyword) score += 1; // date after "supply"
            const before = windowText.slice(Math.max(0, d.index - 40), d.index);
            if (DEADLINE_WORDS.test(before)) score += 3;
            if (/\bdate\s+of\s+(?:supply|delivery|completion)|last\s+date/i.test(windowText)) score += 1;
            if (d.index >= line.length) score -= 0.5; // only on the next line
            dateCandidates.push({ iso: d.iso, score, phrase: windowText, line: i });
        }

        for (const p of findPeriods(windowText)) {
            let score = 1;
            if (/within|period|from|schedule|lead\s*time/i.test(windowText)) score += 2;
            if (DELIVERY_WORDS.test(line)) score += 1;
            if (/from\s+the\s+date|from\s+(?:the\s+)?(?:date\s+of\s+)?(?:receipt|issue)|of\s+this\s+order/i.test(windowText))
                score += 1;
            if (p.index < keyword - 60) score -= 1;
            periodCandidates.push({ ...p, score, phrase: windowText, line: i });
        }
    });

    const best = (list) => list.slice().sort((a, b) => b.score - a.score || a.line - b.line)[0];

    const date = best(dateCandidates);
    if (date && date.score >= 2) {
        return { date: date.iso, phrase: shorten(date.phrase), kind: "date" };
    }

    const period = best(periodCandidates);
    if (period && period.score >= 2) {
        const from = base || todayIso();
        return {
            date: period.days ? addDays(from, period.days) : addMonths(from, period.months),
            phrase: shorten(period.phrase),
            kind: "period",
            days: period.days || undefined,
            months: period.months || undefined,
            baseDate: from,
            baseGuessed: !base,
        };
    }

    if (date) return { date: date.iso, phrase: shorten(date.phrase), kind: "date" };
    return null;
}

/* Re-count a period result from a (new) PO date */
export function recountFromPoDate(result, poDate) {
    if (!result || result.kind !== "period" || !poDate) return result;
    return {
        ...result,
        baseDate: poDate,
        baseGuessed: false,
        date: result.days ? addDays(poDate, result.days) : addMonths(poDate, result.months),
    };
}

/* A saved supply date that was read as a period ("within 30 days from the
   date of this order") must be PO date + period. Returns the corrected
   date, or "" when the saved one is right / was not a period. */
export function correctedPeriodDate(phrase, poDate, savedDate) {
    if (!phrase || !poDate) return "";
    // a date written in the clause itself: not a period
    if (findDates(phrase).some((d) => d.iso === savedDate)) return "";
    const periods = findPeriods(phrase);
    if (!periods.length) return "";
    const p = periods.find((x) => /within|period|from/i.test(phrase.slice(Math.max(0, x.index - 20), x.index + x.raw.length + 30))) || periods[0];
    const date = p.days ? addDays(poDate, p.days) : addMonths(poDate, p.months);
    return date && date !== savedDate ? date : "";
}

/* Short description of a period result: "30 days from PO date" */
export function describeSupplyResult(result) {
    if (!result) return "";
    if (result.kind === "date") return "Date written in the PO";
    const amount = result.days
        ? `${result.days} day${result.days !== 1 ? "s" : ""}`
        : `${result.months} month${result.months !== 1 ? "s" : ""}`;
    return result.baseGuessed
        ? `${amount} from today (enter the PO date to count from it)`
        : `${amount} from PO date`;
}

/* File (PDF / photo) -> PO number, PO date and supply date.
   Loads the PDF / OCR code only when used.
   poDate: PO date already typed in the form (else the one read from the PO is used) */
export async function readSupplyDateFromFile(file, poDate = "", onProgress) {
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
    const isImage = /^image\//.test(file.type) || /\.(jpe?g|png|webp|bmp|gif)$/i.test(file.name || "");
    if (!isPdf && !isImage) {
        return { result: null, text: "", unsupported: true, poNumber: "", poDate: "", poAmount: null };
    }
    const { extractDocumentText } = await import("../../EnquiryQuotation/docText.js");
    const { text } = await extractDocumentText(file, { onProgress });
    const foundPoDate = findPoDateInText(text);
    return {
        result: findSupplyDate(text, poDate || foundPoDate),
        text,
        unsupported: false,
        poNumber: findPoNumberInText(text),
        poDate: foundPoDate,
        poAmount: findPoAmountInText(text),
    };
}

/* PO file already on the server (URL from get_po.php) -> supply date */
export async function readSupplyDateFromUrl(url, poDate = "", onProgress) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not open the PO file (${res.status}).`);
    const blob = await res.blob();
    const name = decodeURIComponent(url.split("?")[0].split("/").pop() || "po");
    const file = new File([blob], name, { type: blob.type });
    return readSupplyDateFromFile(file, poDate, onProgress);
}

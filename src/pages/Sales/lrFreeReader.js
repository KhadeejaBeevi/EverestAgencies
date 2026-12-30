// Free LR reader: runs text recognition (Tesseract.js) in the browser, so it
// needs no API key and costs nothing. Used by the Lorry Receipt page when the
// server-side reader (read_lr.php) is unavailable, e.g. no Anthropic credit.
//
// It is less accurate than the server reader: clear printed LRs (JEYEM) read
// well, faint dot-matrix slips (Alleppey Parcel) only partly.

// Keep in sync with transporterOptions in LorryReceipt.jsx.
const TRANSPORTERS = [
    { name: "Jayem Courier", pattern: /JEYE|JAYEM|JEYOM|EXPRESS\s*CARRIERS|JEYEMEXPRESS|BOOKING\s*BR\b/ },
    // Name, or its customer-care / WhatsApp number (the name is often unreadable).
    { name: "Alleppey Parcel Service", pattern: /ALLEPPEY|PARCEL\s*SERVICE|0477\s*2240900|9496006126/ },
    { name: "VRL", pattern: /\bVRL\b|VRL\s*LOGISTICS/ },
    { name: "DTDC", pattern: /\bDTDC\b/ },
    { name: "Blue Dart", pattern: /BLUE\s*DART/ },
    { name: "Professional Courier", pattern: /PROFESSIONAL\s*COURIER/ },
    { name: "TTC Cargo", pattern: /\bTTC\b/ },
    { name: "Bullet Cargo", pattern: /BULLET\s*CARGO/ },
    { name: "Shree Tirupati Courier", pattern: /TIRUPATI/ },
    { name: "APS", pattern: /\bAPS\s*(CARGO|LOGISTICS|PARCEL)/ },
];

const MONTHS = {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};

// Words that appear on LRs. Used to tell which way up the photo is.
const LR_WORDS = [
    "CONSIGNOR", "CONSIGNEE", "FROM", "BOOKING", "PAYMENT", "FREIGHT",
    "EVEREST", "PARCEL", "CNOR", "CNEE", "ARTICLES", "INVOICE", "TOTAL",
    "DELIVERY", "GOODS", "CUSTOMER",
];

const EVEREST = /EVEREST\s*AG\w*\s*(?:[{([]\s*NEW\s*G\w*\s*[)}\]]?)?/;

const titleCase = (s) =>
    s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

const pad = (n) => String(n).padStart(2, "0");

const toIsoDate = (day, month, year) => {
    let y = Number(year);
    if (y < 100) y += 2000;
    const d = Number(day);
    const m = Number(month);
    if (!(d >= 1 && d <= 31 && m >= 1 && m <= 12 && y >= 2000 && y <= 2100)) return "";
    return `${y}-${pad(m)}-${pad(d)}`;
};

// Mostly real letters, not OCR noise.
const looksLikeName = (s) => {
    const letters = (s.match(/[A-Z]/g) || []).length;
    return s.length >= 3 && letters >= 3 && letters / s.replace(/\s/g, "").length >= 0.75;
};

const cleanName = (s) =>
    s
        .replace(/\([^)]*$/, "")          // unclosed "(PATHIRAPPALLY -"
        .replace(/[|[\]{}=_~"'`]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[^A-Z0-9]+|[^A-Z0-9).]+$/g, "");

// Is `code` (like KTRA) an abbreviation of `word` (like KOTTARAKKARA)?
const isAbbreviation = (code, word) => {
    if (!code || code[0] !== word[0]) return false;
    let i = 0;
    for (const c of word) if (c === code[i]) i += 1;
    return i === code.length;
};

// "KOTTARAKKARATKTRA" (the "(" of "(KTRA)" read as "T") -> "KOTTARAKKARA"
const stripBranchCode = (word, nextWord = "") => {
    if (nextWord && isAbbreviation(nextWord, word.slice(0, -1)) && /[T(LIJ1]$/.test(word)) {
        return word.slice(0, -1);
    }
    for (const len of [4, 3]) {
        const code = word.slice(-len);
        const rest = word.slice(0, -len);
        if (rest.length < 4) continue;
        if (/[T(LIJ1C]$/.test(rest) && isAbbreviation(code, rest.slice(0, -1))) {
            return rest.slice(0, -1);
        }
        if (isAbbreviation(code, rest) && rest.length >= 6) return rest;
    }
    return word;
};

// Same rules as findLrNumber in read_lr.php: a number printed next to an
// "LR NO" / "CN NO" / "DOCKET" label, else letters + digits like APS
// "P5AH00804938", else 8-14 digits that are not a phone number.
const looksLikeLrNumber = (value) => {
    const digits = (value.match(/\d/g) || []).length;
    return value.length >= 5
        && value.length <= 20
        && digits >= 4
        && !/[A-Z]{5}/.test(value)
        && !/^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(value);
};

// The value printed right after an "LR No" / "AWB Number" / "Docket No" /
// "CN No" label. OCR often splits it ("LR no: VON IGG 747369"), so up to
// three pieces after the label are joined. This is preferred over any
// other number on the slip (phone numbers, GSTIN, barcodes).
const LABEL = "(?:L\\s?\\.?\\s?[RE]|AWB|DOCKET|C\\s?\\.?\\s?N(?:OTE)?|CONSIGNMENT|WAY\\s?BILL|BILTY|G\\s?\\.?\\s?C)";
const STOP = /^(FROM|DATE|DT|TO|PH|PHONE|MOB|GST|GSTIN|CNOR|CNEE|INVOICE|BOOKING)/;

export function labelValue(rawText) {
    const text = rawText.toUpperCase().replace(/\s+/g, " ");
    const re = new RegExp(
        "\\b" + LABEL + "\\s*\\.?\\s*(?:N[O0]|NUMBER|NUM|#)[^A-Z0-9]{0,3}(?:[ZS:;.]\\s)?\\s*((?:[A-Z0-9][A-Z0-9/-]{0,15}\\s?){1,3})",
        "g"
    );

    for (const m of text.matchAll(re)) {
        let value = "";

        for (const part of m[1].trim().split(" ")) {
            if (STOP.test(part) && value) break;
            if ((value + part).replace(/[^A-Z0-9]/g, "").length > 20) break;
            value += part;
            // A complete-looking number: stop before the next word.
            if (value.length >= 8 && (value.match(/\d/g) || []).length >= 6) break;
        }

        value = value.replace(/[^A-Z0-9]/g, "");

        if (value.length >= 5 && value.length <= 20 && (value.match(/\d/g) || []).length >= 3) {
            return value;
        }
    }

    return "";
}

// Known LR number shapes where OCR mixes up look-alike characters.
// Alleppey Parcel: a letter, "5", two letters, 8 digits ("T5AI00747069",
// "P5AH00804938"). Their dot-matrix printer slashes zeros (Ø), which OCR
// reads as O / D / E / G; the 5 comes out as S. Only when every one of the
// last 8 characters can be mapped to a digit is the number corrected.
const DIGIT_LOOKALIKE = { O: "0", Q: "0", D: "0", E: "0", G: "0", U: "0", I: "1", L: "1", Z: "2", A: "4", S: "5", B: "8" };

export function fixKnownFormats(value, transporter = "") {
    const v = String(value || "").toUpperCase();
    const isAlleppey = /ALLEPPEY/i.test(transporter);
    const m = v.match(/^([A-Z])([S5])([A-Z]{2})([0-9A-Z]{8})$/);

    if (m && (isAlleppey || m[2] === "5" || /^T[S5]AI/.test(v))) {
        const tail = m[4].split("").map((c) => (/\d/.test(c) ? c : DIGIT_LOOKALIKE[c] || "?")).join("");
        if (!tail.includes("?")) return m[1] + "5" + m[3] + tail;
    }
    return v;
}

export function findLrNumber(rawText, transporterHint = "") {
    const text = rawText.toUpperCase().replace(/\s+/g, " ");
    const hint = transporterHint.toUpperCase();

    const label = "(?:L\\s?\\.?\\s?R|C\\s?\\.?\\s?N|G\\s?\\.?\\s?C|DOCKET|CONSIGNMENT|CONSIGN\\.?|AWB|WAY\\s?BILL|WAYBILL|BILTY|TRACKING|BOOKING)";
    const labelled = new RegExp(
        "\\b" + label + "\\s*\\.?\\s*(?:NO|NUMBER|NUM|#)?\\s*\\.?\\s*[:\\-=]?\\s*([A-Z0-9][A-Z0-9\\-/]{3,24})",
        "g"
    );
    for (const m of text.matchAll(labelled)) {
        const value = m[1].replace(/^[-/]+|[-/]+$/g, "");
        if (looksLikeLrNumber(value)) return value;
    }

    for (const m of text.matchAll(/\b(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]{8,16}\b/g)) {
        if (looksLikeLrNumber(m[0]) && (m[0].match(/\d/g) || []).length >= 6) return m[0];
    }

    let mobileLike = "";
    for (const m of text.matchAll(/(PH|MOB|MOBILE|TEL|CELL|CONTACT|PHONE)?\W{0,3}\b(\d{8,14})\b/g)) {
        if (m[1]) continue;
        const value = m[2];
        if (value.length === 10 && /^[6-9]/.test(value)) {
            if (!mobileLike) mobileLike = value;
            continue;
        }
        return value;
    }

    return mobileLike && hint.includes("VRL") ? mobileLike : "";
}

export function scoreLRText(text, confidence = 0) {
    const upper = text.toUpperCase();
    const hits = LR_WORDS.filter((w) => upper.includes(w)).length;
    return hits * 10 + confidence;
}

/**
 * Pull LR details out of recognised text. Returns the same field names as
 * read_lr.php; anything not found is "".
 */
export function parseLRText(rawText) {
    const text = rawText.toUpperCase().replace(/[‘’`]/g, "'");
    const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean);

    const data = {
        transporter_name: "",
        lr_number: "",
        lr_date: "",
        lr_type: "",
        party_name: "",
        destination: "",
        origin: "",
        delivery_terms: "",
        payment_status: "",
        freight_amount: "",
        number_of_articles: "",
        goods_value: "",
        invoice_number: "",
    };

    // ---------- transporter ----------
    const transporter = TRANSPORTERS.find((t) => t.pattern.test(text));
    if (transporter) data.transporter_name = transporter.name;

    // ---------- LR number ----------
    const lrNo =
        text.match(/\b(JEC\s?\d{6,8})/) ||
        text.match(/INVOICE\s*[:;.]?\s*(JE[CT]\d{6,})/);
    if (lrNo) data.lr_number = lrNo[1].replace(/\s/g, "");

    // Next to its "LR No" / "AWB Number" label.
    if (!data.lr_number) data.lr_number = labelValue(text);

    if (!data.lr_number) {
        const invoice = text.match(/INVOICE\s*[:;.]?\s*([A-Z]{2,4}\d{6,})/);
        if (invoice) data.lr_number = invoice[1];
    }

    // JEYEM barcode "JET3945586EKMN" = invoice JET3945586 + branch code.
    if (!data.lr_number) {
        const jeyem = text.match(/\b(JE[CT]\d{6,8})[A-Z]{2,5}\b/);
        if (jeyem) data.lr_number = jeyem[1];
    }

    // ---------- date (Indian LRs are day-first) ----------
    const dateText = (text.match(/(?:BOOKING\s*)?DATE\s*[:;.]?\s*([0-9A-Z/-]{8,11})/) || [])[1] || "";
    for (const candidate of [dateText, text]) {
        let m = candidate.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/);
        if (m) {
            data.lr_date = toIsoDate(m[1], m[2], m[3]);
        } else {
            m = candidate.match(/\b(\d{1,2})[-/ ]?(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*[-/ ]?(\d{4}|\d{2})\b/);
            if (m) data.lr_date = toIsoDate(m[1], MONTHS[m[2]], m[3]);
        }
        if (data.lr_date) break;
    }

    // ---------- from / to ----------
    const place = (s) => titleCase(s.replace(/[_]/g, " ").replace(/\s+/g, " ").trim());

    const toPin = text.match(/\bTO\s*[:;.]?\s*([A-Z][A-Z .]{2,30}?)\s*-\s*\d{6}/);
    const fromPin = text.match(/\bFROM\s*[:;.]?\s*([A-Z][A-Z .]{2,30}?)\s*-\s*\d{6}/);

    if (toPin) {
        data.destination = place(toPin[1]);
    } else {
        // JEYEM layout: "PLACE - 682035", the destination is the one not after FROM.
        const all = [...text.matchAll(/([A-Z][A-Z]{3,}(?: [A-Z]{3,})?)\s*-\s*\d{6}/g)];
        const dest = all.find((m) => !/FROM\s*[:;.]?\s*$/.test(text.slice(Math.max(0, m.index - 8), m.index)));
        if (dest && (!fromPin || place(dest[1]) !== place(fromPin[1]))) {
            data.destination = place(dest[1]);
        }
        if (!data.destination) {
            // Alleppey layout: "To:KOTTARAKKARA(KTRA)"
            // The ":" is often misread as a letter stuck to "TO" ("TorKOTTA...", "TosKOTTA...").
            const m = text.match(/\bT[O0](?:\s*[:;.]\s*|[RS](?=[A-Z]))([A-Z]{4,})(?:\s*\(|\s+([A-Z]{2,5})\b)?/);
            if (m) data.destination = place(stripBranchCode(m[1], m[2]));
        }
    }

    if (fromPin) {
        data.origin = place(fromPin[1]);
    } else {
        const m = text.match(/\bFROM\s*[:;.]?\s*([A-Z][A-Z_ ]{3,25}?)(?=\s{2,}|\s*T[O0]\s*[:;R]|\s*\(|$)/m);
        if (m) data.origin = place(m[1]);
    }

    // ---------- consignor / consignee ----------
    const headerIdx = lines.findIndex((l) => /SIGN[O0]R/.test(l) && /SIGNEE/.test(l));
    if (headerIdx >= 0 && lines[headerIdx + 1]) {
        // Two columns on one line: "EVEREST AGENCIES { NEW GST } OTHER PARTY  PAYMENT MODE: PAID"
        const row = lines[headerIdx + 1].replace(/PAYMENT.*$/, "").replace(/^[^A-Z]*/, "");
        const ev = row.match(EVEREST);
        if (ev) {
            const before = cleanName(row.slice(0, ev.index));
            const after = cleanName(row.slice(ev.index + ev[0].length));
            if (looksLikeName(after) && !looksLikeName(before)) {
                data.lr_type = "OutGoing LR";
                data.party_name = titleCase(after);
            } else if (looksLikeName(before)) {
                data.lr_type = "InComing LR";
                data.party_name = titleCase(before);
            } else {
                data.lr_type = ev.index < 3 ? "OutGoing LR" : "InComing LR";
            }
        }
    } else {
        // Alleppey layout: "CNOR:EVEREST AGENCI/... CNEE:NAME/94..."
        const cnor = text.match(/CN[O0]R\s*[:;]\s*([^\n]*?)(?=CNEE|$)/m);
        const cnee = text.match(/CNEE\s*[:;]\s*([A-Z][A-Z .&]{2,40})/);
        if (cnor && /EVEREST|EVRREST|AGENCI/.test(cnor[1])) {
            data.lr_type = "OutGoing LR";
            if (cnee && looksLikeName(cleanName(cnee[1]))) data.party_name = titleCase(cleanName(cnee[1]));
        } else if (cnee && /EVEREST|AGENCI/.test(cnee[1])) {
            data.lr_type = "InComing LR";
            const name = cnor ? cleanName(cnor[1].split("/")[0]) : "";
            if (looksLikeName(name)) data.party_name = titleCase(name);
        }
    }

    // ---------- delivery terms ----------
    if (/[GS][O0C]?D[O0C]WN\s*DEL/.test(text)) data.delivery_terms = "Godown Delivery";
    else if (/D[O0]{2}R\s*DELIVERY(?!\s*CHARG)/.test(text)) data.delivery_terms = "Door Delivery";

    // ---------- payment ----------
    const mode = text.match(/PAYMENT\s*M[O0]DE\s*[:;.]?\s*(PAID|T[O0]\s*-?\s*PAY)/);
    if (mode) {
        data.payment_status = mode[1].startsWith("PAID") ? "Paid" : "Not Paid";
    } else if (/\(\s*T[O0]\s*-?\s*PAY\s*\)|\bTOPAY\b|\bTO\s*PAY\b/.test(text)) {
        data.payment_status = "Not Paid";
    } else if (/\(\s*PAID\s*\)|\bPAID\b/.test(text)) {
        data.payment_status = "Paid";
    }

    // ---------- amounts ----------
    const amount =
        text.match(/NET\s*T[O0]TAL\D{0,8}(\d{2,6}(?:\.\d{2})?)(?![.\d])/) ||
        text.match(/BILL\s*AM[O0]UNT\D{0,12}(\d{2,6}(?:\.\d{2})?)(?![.\d])/) ||
        text.match(/[GB]RAND\s*T[O0]TAL\D{0,8}(\d{2,6}(?:\.\d{2})?)(?![.\d])/);
    if (amount) data.freight_amount = amount[1];

    const articles = text.match(/N[O0]\s*[O0]F\s*ARTICLES\s*[:;.]?\s*(\d{1,4})/);
    if (articles) data.number_of_articles = articles[1];

    const goods = text.match(/VALUE\s*[O0]F\s*G[O0]{2}DS\s*[:;.]?\s*(\d{3,9})/);
    if (goods) data.goods_value = goods[1];

    return data;
}

// ================= browser OCR =================

let workerPromise = null;

const getWorker = () => {
    if (!workerPromise) {
        workerPromise = import("tesseract.js")
            .then(({ createWorker }) => createWorker("eng"))
            .catch((err) => {
                workerPromise = null;
                throw err;
            });
    }
    return workerPromise;
};

const loadImage = (file) =>
    new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            resolve(img);
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error("Could not open the image"));
        };
        img.src = url;
    });

// Rotated, greyscale, contrast-stretched copy sized for text recognition.
// Small phone photos are enlarged (up to 2x): that helps dot-matrix print.
const prepareCanvas = (img, angle) => {
    const longSide = Math.max(img.width, img.height);
    const scale = Math.min(2, 2400 / longSide);
    const w = Math.round(img.width * scale);
    const h = Math.round(img.height * scale);
    const sideways = angle === 90 || angle === 270;

    const canvas = document.createElement("canvas");
    canvas.width = sideways ? h : w;
    canvas.height = sideways ? w : h;

    const ctx = canvas.getContext("2d");
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((angle * Math.PI) / 180);
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const px = image.data;
    const grey = new Uint8ClampedArray(px.length / 4);
    const histogram = new Array(256).fill(0);

    for (let i = 0, j = 0; i < px.length; i += 4, j += 1) {
        const g = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
        grey[j] = g;
        histogram[grey[j]] += 1;
    }

    // Stretch so the darkest 2% is black and the lightest 2% is white.
    const cut = grey.length * 0.02;
    let lo = 0;
    let hi = 255;
    for (let sum = 0; lo < 255 && (sum += histogram[lo]) < cut; lo += 1);
    for (let sum = 0; hi > 0 && (sum += histogram[hi]) < cut; hi -= 1);
    const range = Math.max(1, hi - lo);

    for (let i = 0, j = 0; i < px.length; i += 4, j += 1) {
        const v = ((grey[j] - lo) * 255) / range;
        px[i] = px[i + 1] = px[i + 2] = v;
    }

    ctx.putImageData(image, 0, 0);
    return canvas;
};

/**
 * Read an LR photo in the browser. Tries the photo upright first and, if it
 * doesn't look like an LR, turned sideways both ways; keeps the best read.
 * `onProgress(message)` gets short status updates.
 */
// Words of a recognised page with their boxes.
const pageWords = (data) => {
    const words = [];
    for (const block of data.blocks || []) {
        for (const para of block.paragraphs || []) {
            for (const line of para.lines || []) {
                for (const word of line.words || []) words.push(word);
            }
        }
    }
    return words;
};

const isLabelWord = (t) => /^(L\.?[RE]|AWB|DOCKET|C\.?N|CN\.?)\W*$/.test(t);
const isNoWord = (t) => /^(N[O0]|NUMBER|NUM)\W*\w?$/.test(t);

// Boxes of what is printed right of each "LR No" label, on the same line.
const valueBoxes = (words) => {
    const boxes = [];
    for (let i = 0; i < words.length - 1; i += 1) {
        const t = words[i].text.toUpperCase();
        let end = -1;

        if (/^L\.?[RE]\.?N[O0]\W*$/.test(t)) end = i;
        else if (isLabelWord(t) && isNoWord(words[i + 1].text.toUpperCase())) end = i + 1;
        if (end < 0) continue;

        const label = words[end].bbox;
        const height = Math.max(10, label.y1 - label.y0);
        const box = { x0: label.x1 + 2, y0: label.y0, x1: label.x1 + 2, y1: label.y1 };
        let prevX = label.x1;

        for (let j = end + 1; j < Math.min(words.length, end + 5); j += 1) {
            const b = words[j].bbox;
            const sameLine = b.y0 < label.y1 && b.y1 > label.y0;
            if (!sameLine || b.x0 - prevX > height * 2.5) break;
            if (STOP.test(words[j].text.toUpperCase()) && j > end + 1) break;
            box.x1 = b.x1;
            box.y0 = Math.min(box.y0, b.y0);
            box.y1 = Math.max(box.y1, b.y1);
            prevX = b.x1;
        }

        if (box.x1 - box.x0 > height) boxes.push(box);
    }
    return boxes;
};

// Read only that spot again, enlarged, as one word of letters and digits.
const readValueBox = async (worker, canvas, box) => {
    const pad = Math.round((box.y1 - box.y0) * 0.4);
    const x = Math.max(0, box.x0 - pad);
    const y = Math.max(0, box.y0 - pad);
    const w = Math.min(canvas.width - x, box.x1 - box.x0 + pad * 2);
    const h = Math.min(canvas.height - y, box.y1 - box.y0 + pad * 2);
    const scale = 3;

    const crop = document.createElement("canvas");
    crop.width = w * scale;
    crop.height = h * scale;
    const ctx = crop.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(canvas, x, y, w, h, 0, 0, crop.width, crop.height);

    await worker.setParameters({
        tessedit_pageseg_mode: "8",
        tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    });

    try {
        const { data } = await worker.recognize(crop);
        const value = data.text.toUpperCase().replace(/[^A-Z0-9]/g, "");
        return value.length >= 5 && value.length <= 20 && (value.match(/\d/g) || []).length >= 3 ? value : "";
    } finally {
        // Back to the reader's own default (single block), for the next photo.
        await worker.setParameters({ tessedit_pageseg_mode: "6", tessedit_char_whitelist: "" });
    }
};

export async function readLRFree(file, onProgress = () => {}, transporterHint = "") {
    onProgress("Loading free reader…");
    const worker = await getWorker();
    const img = await loadImage(file);

    let best = null;
    const angles = [0, 90, 270];

    for (let i = 0; i < angles.length; i += 1) {
        onProgress(i === 0 ? "Reading LR (free reader)…" : "Photo looks sideways, turning it…");
        const canvas = prepareCanvas(img, angles[i]);
        const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
        const score = scoreLRText(data.text, data.confidence);

        if (!best || score > best.score) best = { score, text: data.text, canvas, words: pageWords(data) };

        // Clearly upright: no need to try other rotations.
        if (i === 0 && score >= 90) break;
    }

    console.log("LR free reader text:\n" + best.text);

    const data = parseLRText(best.text);
    // Where the number came from: "spot" (re-read next to its label),
    // "label" (label / known layout in the page text), "other".
    data.lr_source = data.lr_number ? "label" : "";

    // The number next to the "LR No" label, read again on its own.
    const boxes = valueBoxes(best.words);

    for (const box of boxes.slice(0, 4)) {
        try {
            onProgress("Reading the number next to \"LR No\"…");
            const value = await readValueBox(worker, best.canvas, box);
            if (value) {
                data.lr_number = value;
                data.lr_source = "spot";
                break;
            }
        } catch (err) {
            console.log("LR number re-read:", err);
        }
    }

    // The slip has an "LR No" label but its number could not be read: leave
    // it empty for the user to type, never another number from the slip.
    data.lr_unclear = boxes.length > 0 && !data.lr_number;

    if (!data.lr_number && !data.lr_unclear) {
        data.lr_number = findLrNumber(best.text, transporterHint || data.transporter_name);
        data.lr_source = data.lr_number ? "other" : "";
    }

    data.lr_number = fixKnownFormats(data.lr_number, data.transporter_name || transporterHint);

    // Still letters where an Alleppey number has digits: not readable.
    if (/^[A-Z][S5][A-Z]{2}[0-9A-Z]{8}$/.test(data.lr_number) && /[A-Z]/.test(data.lr_number.slice(4))) {
        data.lr_number = "";
        data.lr_source = "";
        data.lr_unclear = true;
    }

    return data;
}

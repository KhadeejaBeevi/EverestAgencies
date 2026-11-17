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
        text.match(/INVOICE\s*[:;.]?\s*([A-Z]{2,4}\d{6,})/) ||
        text.match(/\bLR\s*N[O0]\s*[:;.]?\s*([A-Z0-9]{6,14})/);
    if (lrNo) data.lr_number = lrNo[1].replace(/\s/g, "");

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
export async function readLRFree(file, onProgress = () => {}) {
    onProgress("Loading free reader…");
    const worker = await getWorker();
    const img = await loadImage(file);

    let best = null;
    const angles = [0, 90, 270];

    for (let i = 0; i < angles.length; i += 1) {
        onProgress(i === 0 ? "Reading LR (free reader)…" : "Photo looks sideways, turning it…");
        const { data } = await worker.recognize(prepareCanvas(img, angles[i]));
        const score = scoreLRText(data.text, data.confidence);

        if (!best || score > best.score) best = { score, text: data.text };

        // Clearly upright: no need to try other rotations.
        if (i === 0 && score >= 90) break;
    }

    console.log("LR free reader text:\n" + best.text);

    return parseLRText(best.text);
}

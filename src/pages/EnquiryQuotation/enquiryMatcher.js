// Free enquiry reader: no paid AI.
//
// 1. parseEnquiryLines(text)  splits the enquiry text into item lines with
//    quantity and unit ("4 sq mm FR cable - 3 coil", "MCB 32A DP   20 nos").
// 2. buildMatcher(items, aliases) finds the Tally stock item for each line:
//      - learned matches first (staff corrections saved on the server),
//      - otherwise a scored word match that understands electrical shorthand
//        (4 sq.mm = 4sqmm, 32 amp = 32a, 3 core = 3c, copper = cu, ...),
//        where sizes/ratings must agree (4 sqmm never matches 6 sqmm).

// ---------------- normalising ----------------

const WORD_SYNONYMS = {
    copper: "cu", aluminium: "al", aluminum: "al", alu: "al",
    flexible: "flex", flexi: "flex",
    double: "dp", single: "sp", triple: "tp",
    meter: "m", metre: "m", meters: "m", metres: "m", mtr: "m", mtrs: "m", mts: "m", rmt: "m", mtrs_: "m",
    nos: "nos", no: "nos", pcs: "nos", pc: "nos", piece: "nos", pieces: "nos", numbers: "nos", number: "nos", ea: "nos", each: "nos", unit: "nos", units: "nos",
    coils: "coil", rolls: "roll", sets: "set", boxes: "box", pkts: "pkt", packet: "pkt", packets: "pkt",
    kgs: "kg", bundles: "bundle", pairs: "pair", lengths: "length", bags: "bag", drums: "drum",
    ltr: "l", ltrs: "l", litre: "l", litres: "l", liter: "l",
    ampere: "a", amperes: "a", amp: "a", amps: "a",
    watt: "w", watts: "w", volt: "v", volts: "v",
    cores: "core",
    ways: "way",
    wire: "cable", wires: "cable",
    lights: "light", fans: "fan", switches: "switch", sockets: "socket", cables: "cable",
    pipes: "pipe", bends: "bend", boxs: "box", clamps: "clamp", lugs: "lug", glands: "gland",
};

// Unit words that make a number a spec (size / rating), not a quantity.
const SPEC_UNITS = new Set(["sqmm", "a", "core", "mm", "w", "v", "kw", "kva", "hp", "way", "inch", "kv", "mah", "ah", "lm", "k", "awg", "pole"]);

// Unit words that make a number a quantity.
const QTY_UNITS = new Set(["nos", "m", "coil", "roll", "set", "box", "pkt", "kg", "bundle", "pair", "length", "bag", "drum", "l"]);

const STOP = new Set([
    "of", "the", "and", "for", "with", "to", "in", "a_", "an", "make", "type", "brand", "size", "item", "items",
    "qty", "quantity", "please", "pls", "plz", "quote", "rate", "rates", "required", "req", "reqd", "need",
    "nos", "m", "coil", "roll", "set", "box", "pkt", "kg", "bundle", "pair", "length", "bag", "drum", "l",
    "or", "equivalent", "equi", "approved", "good", "quality", "best", "model", "no_", "&", "as", "per", "sample",
]);

const tidyNumber = (n) => {
    const v = Number(n);
    return Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : n;
};

/** Lower-case text with shorthand unified, numbers joined to their unit ("4 sq mm" -> "4sqmm"). */
export function normalizeText(s) {
    let t = ` ${String(s || "").toLowerCase()} `;
    t = t
        .replace(/[×✕✖]/g, " x ")
        .replace(/²/g, "2")
        .replace(/(\d),(\d{3})\b/g, "$1$2") // 1,000 -> 1000
        .replace(/\bsq\.?\s*(?:m\.?\s*m\.?|mm)\b|\bmm\s*(?:2|sq)\b|\bsq\.?\s*mm\b|\bsqmm\b|\bsqm\b|\bsq\b/g, " sqmm ")
        .replace(/\b(\d+(?:\.\d+)?)\s*(?:-|\s)?\s*core\b/g, "$1 core")
        .replace(/\b(\d+(?:\.\d+)?)\s*c\b/g, "$1 core")
        .replace(/\bd\.?\s*p\b|\bdouble\s*pole\b/g, " dp ")
        .replace(/\bs\.?\s*p\b(?!\w)|\bsingle\s*pole\b/g, " sp ")
        .replace(/\bt\.?\s*p\.?\s*n\b/g, " tpn ")
        .replace(/\bt\.?\s*p\b(?!\w)|\btriple\s*pole\b/g, " tp ")
        .replace(/\bf\.?\s*p\b(?!\w)|\bfour\s*pole\b/g, " fp ")
        .replace(/\bf\.?\s*r\.?\s*l\.?\s*s\b/g, " frls ")
        .replace(/\bh\.?\s*r\.?\s*f\.?\s*r\b/g, " hrfr ")
        .replace(/\bf\.?\s*r\b(?!\w)/g, " fr ")
        .replace(/["”]/g, " inch ")
        // split letters and digits: 4sqmm -> 4 sqmm, 32a -> 32 a, mcb32a -> mcb 32 a
        .replace(/(\d)([a-z])/g, "$1 $2")
        .replace(/([a-z])(\d)/g, "$1 $2")
        .replace(/[^a-z0-9.\s/x-]/g, " ")
        .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
        .replace(/\s+/g, " ")
        .trim();

    const raw = t.split(" ").filter(Boolean);
    const words = raw.map((w) => WORD_SYNONYMS[w] || w);

    // join "number unit" into one spec token: 4 sqmm -> 4sqmm, 32 a -> 32a
    const out = [];
    for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (/^\d+(\.\d+)?$/.test(w)) {
            const next = words[i + 1];
            if (next && SPEC_UNITS.has(next)) {
                out.push(tidyNumber(w) + next);
                i++;
                continue;
            }
            // 2.5x1.5 / 3 x 2.5 (core x size)
            if (next === "x" && /^\d+(\.\d+)?$/.test(words[i + 2] || "")) {
                out.push(`${tidyNumber(w)}core`);
                out.push(`${tidyNumber(words[i + 2])}sqmm`);
                i += 2;
                continue;
            }
            out.push(tidyNumber(w));
            continue;
        }
        if (w === "x" || w === "-" || w === "/") continue;
        out.push(w);
    }
    // "2.5mm wire" means 2.5 sqmm when it is a cable size
    if (out.includes("cable") || out.includes("flex")) {
        for (let i = 0; i < out.length; i++) {
            const m = out[i].match(/^([\d.]+)mm$/);
            if (m && CABLE_SIZES.has(m[1])) out[i] = `${m[1]}sqmm`;
        }
    }
    return out.join(" ");
}

const CABLE_SIZES = new Set(["0.5", "0.75", "1", "1.5", "2.5", "4", "6", "10", "16", "25", "35", "50", "70", "95", "120", "150", "185", "240", "300"]);

const tokensOf = (normalized) => normalized.split(" ").filter((t) => t && !STOP.has(t) && t.length > 0);

const isSpec = (t) => /\d/.test(t);
const specKind = (t) => t.replace(/^[\d.]+/, ""); // "4sqmm" -> "sqmm", "32a" -> "a", "4" -> ""

/** Key used for learned matches: normalised words, sorted, no quantity words. */
export function phraseKey(description) {
    return [...new Set(tokensOf(normalizeText(description)))].sort().join(" ");
}

// ---------------- enquiry text -> lines ----------------

const UNIT_WORD = "nos?|pcs?|pieces?|numbers?|mtrs?|meters?|metres?|mts|rmt|m|coils?|rolls?|sets?|boxe?s?|pkts?|packets?|kgs?|bundles?|pairs?|ea|each|lengths?|bags?|drums?|ltrs?|litres?|units?";
const QTY_RE = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT_WORD})\\b\\.?`, "gi");
const QTY_LABEL_RE = new RegExp(`\\b(?:qty|quantity|qnty|req(?:uired)?)\\s*[:.\\-=]?\\s*(\\d+(?:\\.\\d+)?)\\s*(${UNIT_WORD})?\\b`, "i");
const TRAIL_SEP_RE = new RegExp(`(?:\\s*[-–:=*@]|\\s[x×])\\s*(\\d+(?:\\.\\d+)?)\\s*(${UNIT_WORD})?\\s*$`, "i");

const SKIP_LINE = /^(?:tin\b|pin\b|fax\b|website|contact|indent|po\s*amendment|amendment|delivery\s*(?:on|address|date)|billing|project|place\s*of|prepared|authori[sz]ed|s\.?\s*no\b|sl\.?\s*no\b|sr\.?\s*no\b|description|particulars|item\s*(?:name|description)?$|qty$|quantity$|unit$|rate$|amount$|(?:sub\s*|grand\s*)?total\b|gst|gstin|date\b|ref(?:erence)?\b|to\b|from\b|dear\b|sir\b|madam\b|regards|thank|kindly|subject\b|sub\s*:|phone|ph\b|mob|mobile|e-?mail|address|enquiry\s*(?:no|date)?|quotation|page\s*\d|www\.|https?:)/i;

const unitOf = (u) => {
    if (!u) return "";
    const w = WORD_SYNONYMS[u.toLowerCase().replace(/\.$/, "")] || u.toLowerCase();
    return { nos: "Nos", m: "Mtr", coil: "Coil", roll: "Roll", set: "Set", box: "Box", pkt: "Pkt", kg: "Kg", bundle: "Bundle", pair: "Pair", length: "Length", bag: "Bag", drum: "Drum", l: "Ltr" }[w] || u;
};

// Letters free OCR commonly confuses in electrical enquiries.
const fixOcr = (text) =>
    text
        .replace(/(\d)\s*s[gq9]\s*(?:mm|rnm|nm|rn|m)\b/gi, "$1 sqmm")
        .replace(/\bs[gq9](?:rn|n)?m\b/gi, "sqmm")
        .replace(/\bco[il1|]{2}(s?)\b/gi, "coil$1")
        .replace(/\b(?:n0s|nds|n0|nqs)\b/gi, "nos")
        .replace(/\bpc5\b/gi, "pcs")
        .replace(/(\d)[Oo](?=\d|\b)/g, "$10")
        .replace(/\b[lI](?=\d)/g, "1");

// Free-form enquiry (WhatsApp list, email): one item per line.
function parseFreeLines(text) {
    const lines = fixOcr(String(text || "")).replace(/\r/g, "").split("\n");
    const out = [];

    for (const rawLine of lines) {
        let line = rawLine.replace(/\t/g, "    ").replace(/\s+$/, "");
        if (!line.trim()) continue;
        if (/^-{3,}\s*page/i.test(line.trim())) continue;

        const letters = (line.match(/[A-Za-z]/g) || []).length;
        if (letters < 3) continue;

        // serial number at the start: "1.", "2)", "3 -", "(4)", or a number followed by a column gap
        line = line
            .replace(/^\s*\(?\d{1,3}\s*[.)\]:-](?!\d)\s*(?=\S)/, "")
            .replace(/^\s*\d{1,3}\s{2,}/, "")
            .replace(/^\s*[•*·▪►-]\s*/, "");

        let qty = null;
        let unit = "";
        let desc = line;

        const label = desc.match(QTY_LABEL_RE);
        const trail = desc.match(TRAIL_SEP_RE);
        if (label) {
            qty = Number(label[1]);
            unit = unitOf(label[2]);
            desc = desc.replace(label[0], " ");
        } else if (trail && !/\d\s*$/.test(desc.slice(0, trail.index))) {
            qty = Number(trail[1]);
            unit = unitOf(trail[2]);
            desc = desc.slice(0, trail.index);
        } else {
            // "... 20 nos" (last number + unit word); skip ones that are a size (90m coil)
            const hits = [...desc.matchAll(QTY_RE)];
            const hit = hits.reverse().find((m) => !/^\s*(?:coil|roll|length|drum)/i.test(desc.slice(m.index + m[0].length)));
            if (hit) {
                qty = Number(hit[1]);
                unit = unitOf(hit[2]);
                desc = desc.slice(0, hit.index) + " " + desc.slice(hit.index + hit[0].length);
            } else {
                // table row: description   qty   [unit]   (columns split by 2+ spaces)
                const cols = desc.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
                if (cols.length >= 2) {
                    const descCols = [];
                    for (const c of cols) {
                        if (qty === null && /^\d+(\.\d+)?$/.test(c) && descCols.length && !/^\d{4,8}$/.test(c)) {
                            qty = Number(c);
                        } else if (qty !== null && !unit && new RegExp(`^(${UNIT_WORD})\\.?$`, "i").test(c)) {
                            unit = unitOf(c);
                        } else if (qty === null) {
                            descCols.push(c);
                        }
                    }
                    if (qty !== null) desc = descCols.join(" ");
                }
            }
        }

        desc = desc
            .replace(/\s+/g, " ")
            .replace(/^[\s\-–:,.;]+|[\s\-–:,.;=]+$/g, "")
            .trim();

        if ((desc.match(/[A-Za-z]/g) || []).length < 3) continue;
        // headings, addresses, greetings: only kept when they carry a quantity
        if (qty === null && (SKIP_LINE.test(desc) || desc.length > 120)) continue;
        if (qty !== null && SKIP_LINE.test(desc) && /total|gst|amount/i.test(desc)) continue;

        // pin codes, phone numbers, TIN read as a quantity
        if (qty !== null && (qty >= 100000 || /\b(?:no|pin|tin|ph|phone|mob|contact)\b\s*[:.]?\s*$/i.test(desc))) continue;
        out.push({ raw: rawLine.trim(), description: desc, qty: Number.isFinite(qty) ? qty : null, unit });
    }
    return out;
}

// ---------------- matcher ----------------

const editDistance1 = (a, b) => {
    if (Math.abs(a.length - b.length) > 1) return false;
    // two neighbouring letters swapped: swtich / switch
    if (a.length === b.length) {
        const diff = [];
        for (let k = 0; k < a.length && diff.length < 3; k++) if (a[k] !== b[k]) diff.push(k);
        if (diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]) return true;
    }
    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            i++;
            j++;
            continue;
        }
        if (++edits > 1) return false;
        if (a.length > b.length) i++;
        else if (b.length > a.length) j++;
        else {
            i++;
            j++;
        }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
};

/**
 * @param {{name:string, group?:string, category?:string, brand?:string}[]} items
 * @param {{phrase:string, item:string}[]} aliases
 */
export function buildMatcher(items, aliases = []) {
    const docs = items.map((it, idx) => {
        const main = tokensOf(normalizeText(it.name));
        const extra = tokensOf(normalizeText(`${it.group || ""} ${it.category || ""} ${it.brand || ""}`));
        return { idx, item: it, tokens: new Set(main), extra: new Set(extra) };
    });

    // document frequency -> word weights (rare words count more)
    const df = new Map();
    const index = new Map(); // token -> doc idx list
    const prefixIndex = new Map(); // first 2 letters -> words (for typo-tolerant lookups)
    docs.forEach((d) => {
        new Set([...d.tokens, ...d.extra]).forEach((t) => {
            df.set(t, (df.get(t) || 0) + 1);
            if (!index.has(t)) index.set(t, []);
            index.get(t).push(d.idx);
            if (!isSpec(t) && t.length >= 4) {
                const p = t.slice(0, 2);
                if (!prefixIndex.has(p)) prefixIndex.set(p, new Set());
                prefixIndex.get(p).add(t);
            }
        });
    });
    const N = Math.max(1, docs.length);
    const weight = (t) => {
        const base = Math.log(1 + N / (df.get(t) || 0.5));
        return isSpec(t) ? base * 1.8 : base;
    };

    const byName = new Map(items.map((it) => [it.name.toLowerCase(), it]));
    const learned = new Map();
    aliases.forEach((a) => {
        const it = byName.get(String(a.item || "").toLowerCase());
        if (it && a.phrase) learned.set(a.phrase, it);
    });

    // similar known words for a query word that is not in the stock list (OCR typo, plural)
    const similarWords = (t) => {
        if (isSpec(t) || t.length < 4 || index.has(t)) return [];
        const pool = prefixIndex.get(t.slice(0, 2)) || new Set();
        const res = [];
        pool.forEach((w) => {
            if (w.startsWith(t) || t.startsWith(w) || editDistance1(w, t)) res.push(w);
        });
        return res.slice(0, 5);
    };

    const scoreDoc = (d, qTokens, expanded) => {
        let got = 0;
        let total = 0;
        let conflict = 0;
        const qKinds = new Map();
        qTokens.forEach((t) => {
            const w = weight(t);
            total += w;
            if (isSpec(t)) {
                const k = specKind(t);
                if (k) qKinds.set(k, t);
            }
            if (d.tokens.has(t)) got += w;
            else if (d.extra.has(t)) got += w * 0.6;
            else if (/^\d+(\.\d+)?$/.test(t) && [...d.tokens].some((x) => x !== t && x.startsWith(t) && /^[a-z]+$/.test(x.slice(t.length)))) {
                got += w * 0.8; // "fan 1200" ~ "1200mm"
            } else if (isSpec(t) && specKind(t) && d.tokens.has(t.slice(0, t.length - specKind(t).length))) {
                got += w * 0.8; // "16a" ~ item written "16"
            } else {
                const alt = expanded.get(t) || [];
                if (alt.some((a) => d.tokens.has(a))) got += w * 0.75;
                else if (alt.some((a) => d.extra.has(a))) got += w * 0.4;
            }
        });
        // a size / rating of the same kind with a different number = wrong item
        d.tokens.forEach((t) => {
            if (!isSpec(t)) return;
            const k = specKind(t);
            const q = k && qKinds.get(k);
            if (q && q !== t) conflict++;
        });
        if (total === 0) return 0;
        const recall = got / total;
        // small penalty for long item names with many words the enquiry didn't mention
        const precision = got / Math.max(total, [...d.tokens].reduce((s, t) => s + weight(t), 0) * 0.6);
        let score = recall * 0.75 + Math.min(1, precision) * 0.25;
        score -= conflict * 0.35;
        return Math.max(0, Math.min(1, score));
    };

    /**
     * @returns {{item:object, score:number, learned?:boolean}[]} best first
     */
    const match = (description, limit = 6) => {
        const key = phraseKey(description);
        const results = [];
        const seen = new Set();
        if (learned.has(key)) {
            const it = learned.get(key);
            results.push({ item: it, score: 1, learned: true });
            seen.add(it.name);
        }

        const qTokens = [...new Set(tokensOf(normalizeText(description)))];
        if (qTokens.length === 0) return results;

        const expanded = new Map();
        qTokens.forEach((t) => expanded.set(t, similarWords(t)));

        // candidates: docs sharing at least one (rare-ish) word
        const cand = new Set();
        [...qTokens]
            .flatMap((t) => [t, ...(expanded.get(t) || [])])
            .sort((a, b) => (df.get(a) || 1e9) - (df.get(b) || 1e9))
            .forEach((t) => {
                const list = index.get(t);
                if (!list || cand.size > 4000) return;
                if (list.length > N * 0.5 && cand.size > 0) return; // very common word: only if nothing else
                list.forEach((i) => cand.add(i));
            });

        const scored = [];
        cand.forEach((i) => {
            const d = docs[i];
            const s = scoreDoc(d, qTokens, expanded);
            if (s > 0.15) scored.push({ item: d.item, score: s });
        });
        scored.sort((a, b) => b.score - a.score || a.item.name.length - b.item.name.length);
        for (const r of scored) {
            if (results.length >= limit) break;
            if (seen.has(r.item.name)) continue;
            seen.add(r.item.name);
            results.push(r);
        }
        return results;
    };

    /** Free-text search for the item picker. */
    const search = (q, limit = 30) => {
        const text = String(q || "").trim();
        if (!text) return [];
        const lower = text.toLowerCase();
        const direct = items.filter((it) => it.name.toLowerCase().includes(lower)).slice(0, limit);
        if (direct.length >= limit) return direct;
        const fuzzy = match(text, limit).map((r) => r.item).filter((it) => !direct.includes(it));
        return [...direct, ...fuzzy].slice(0, limit);
    };

    return { match, search, size: items.length };
}

// Confidence label for a score
export const confidenceOf = (score, learned) =>
    learned ? "learned" : score >= 0.75 ? "high" : score >= 0.5 ? "check" : "low";

export { QTY_UNITS };

// ---------------- purchase order / quotation tables ----------------
//
// Customer POs and BOQs have a header row (Sl No | Description | HSN | UOM |
// Qty | Rate | GST% | Amount) and numbered rows up to a "Total" line. The text
// reader keeps columns apart with 2+ spaces, so cells can be split on that.

const HEADER_CELL = [
    ["sl", /^(?:s\.?\s*no\.?|sl\.?\s*no\.?|sr\.?\s*no\.?|sl|sr|no\.?|#|item\s*no\.?)$/i],
    ["desc", /^(?:description(?:\s*of\s*(?:goods|items?|materials?))?|material(?:\s*description)?|particulars|item(?:\s*(?:name|description|details))?|product(?:\s*name)?|goods|specification|name\s*of\s*(?:item|material))$/i],
    ["make", /^(?:make|brand|manufacturer|remarks?)$/i],
    ["hsn", /^(?:hsn(?:\s*\/?\s*sac)?(?:\s*code)?|sac)$/i],
    ["unit", /^(?:uom|unit|units|u\.o\.m\.?)$/i],
    ["qty", /^(?:qty\.?|quantity|qnty|req(?:uired)?\s*qty|order\s*qty)$/i],
    ["rate", /^(?:(?:basic|unit)?\s*rate|price|unit\s*price|rate\s*\/?\s*unit)$/i],
    ["disc", /^(?:disc(?:ount)?\.?\s*%?|dis\s*%)$/i],
    ["gst", /^(?:(?:total\s*)?(?:gst|tax|igst)\s*%?|gst\s*rate)$/i],
    ["amount", /^(?:amount|total|value|net\s*amount|total\s*amount|amount\s*\(rs\.?\))$/i],
];

const headerKind = (cell) => {
    const c = cell.trim().replace(/[:.]$/, "");
    for (const [kind, re] of HEADER_CELL) if (re.test(c)) return kind;
    return null;
};

const TABLE_END = /^\s*(?:(?:sub\s*|grand\s*|net\s*)?total\b|amount\s*in\s*words|tax\s*details|freight|terms|note\b|for\s+[A-Z]|in\s*words|rupees|billing|delivery|shipping|consignee|gstin|gst\s*no|contact|e-?mail|mobile|phone|prepared|authori[sz]ed|signature|\(?purchase\s*man|regards|thank)/i;
const UNIT_CELL = new RegExp(`^(?:${UNIT_WORD})\\.?$`, "i");
const NUM_CELL = /^-?[\d,]+(?:\.\d+)?%?$/;
const toNum = (c) => Number(String(c).replace(/[,%]/g, ""));

function findHeader(lines, from) {
    for (let i = from; i < lines.length; i++) {
        const cells = lines[i].trim().split(/\s{2,}/);
        if (cells.length < 2) continue;
        const kinds = cells.map(headerKind);
        if (kinds.includes("desc") && kinds.includes("qty") && kinds.filter(Boolean).length >= cells.length - 1) {
            return { index: i, kinds };
        }
    }
    return null;
}

function parseTableRows(lines, header) {
    const kinds = header.kinds.filter(Boolean);
    const hasSl = kinds[0] === "sl";
    const textCols = kinds.filter((k) => k === "make").length;
    const numCols = kinds.filter((k) => ["hsn", "qty", "rate", "disc", "gst", "amount"].includes(k));
    const rows = [];
    let end = lines.length;
    let wrapped = 0;
    let misses = 0;

    for (let i = header.index + 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) continue;
        if (TABLE_END.test(line) || /^-{3,}\s*page/i.test(line.trim())) {
            end = i;
            break;
        }
        const cells = line.trim().split(/\s{2,}/);
        // "10. 6A 3pin socket": serial number and text in one cell
        const glued = hasSl && cells[0].match(/^(\d{1,3}[.)])\s+(\S.*)$/);
        if (glued) cells.splice(0, 1, glued[1], glued[2]);
        const startsRow = hasSl ? /^\d{1,3}[.)]?$/.test(cells[0]) && cells.length >= 2 : cells.some((c) => NUM_CELL.test(c));

        if (!startsRow) {
            // wrapped description: "Saddle - Spacer - GI(32" + "mm)"
            const prev = rows[rows.length - 1];
            const t = line.trim();
            if (prev && wrapped < 2 && t.length <= 40 && !t.includes(":") && cells.every((c) => !NUM_CELL.test(c))) {
                prev.description += " " + t;
                wrapped++;
            } else if (++misses >= 3) {
                end = i;
                break;
            }
            continue;
        }
        wrapped = 0;
        misses = 0;

        let k = hasSl ? 1 : 0;
        const descParts = [];
        while (k < cells.length && !NUM_CELL.test(cells[k]) && !(descParts.length && UNIT_CELL.test(cells[k]))) {
            descParts.push(cells[k]);
            k++;
        }
        // "Make" column: keep it in the description (brand helps matching)
        let unit = "";
        const nums = [];
        for (; k < cells.length; k++) {
            const c = cells[k];
            if (UNIT_CELL.test(c) && !unit) unit = unitOf(c);
            else if (NUM_CELL.test(c)) nums.push(toNum(c));
            else if (!unit && /^[A-Za-z.]{1,6}$/.test(c)) unit = c; // other unit words (RMT, LOT, JOB)
            else descParts.push(c);
        }
        if (textCols === 0 && descParts.length > 1 && unit === "" && UNIT_CELL.test(descParts[descParts.length - 1])) {
            unit = unitOf(descParts.pop());
        }

        // numbers -> numeric columns; empty optional columns (HSN, discount) are dropped first
        let cols = [...numCols];
        for (const optional of ["hsn", "disc", "gst", "rate", "amount"]) {
            if (nums.length >= cols.length) break;
            if (optional === "hsn" && cols.includes("hsn") && nums.length && /^\d{4,8}$/.test(String(nums[0])) && nums[0] > 999) continue;
            cols = cols.filter((c) => c !== optional);
        }
        const v = {};
        cols.forEach((c, j) => {
            if (j < nums.length) v[c] = nums[j];
        });
        if (!v.qty && nums.length && !numCols.includes("qty")) v.qty = nums[0];

        // sanity: qty x rate should be the amount (before GST)
        if (v.qty && v.rate && v.amount && Math.abs(v.qty * v.rate - v.amount) > Math.max(1, v.amount * 0.02)) {
            const taxed = v.qty * v.rate * (1 + (v.gst || 0) / 100);
            if (Math.abs(taxed - v.amount) > Math.max(1, v.amount * 0.02)) v.check = true;
        }

        // quantity not in its own column ("3 core 2.5 sqmm cable = 100 mtr"): read the line freely
        if (v.qty === undefined || v.qty === null) {
            const free = parseFreeLines(cells.slice(hasSl ? 1 : 0).join("   "))[0];
            if (free) {
                rows.push({ ...free, raw: line.trim(), rate: v.rate ?? null, gst: v.gst ?? null, discount: v.disc ?? null, hsn: "", amount: v.amount ?? null, check: false });
                continue;
            }
        }

        rows.push({
            raw: line.trim(),
            description: descParts.join(" ").replace(/\s+/g, " ").trim(),
            qty: v.qty ?? null,
            unit,
            rate: v.rate ?? null,
            gst: v.gst ?? null,
            discount: v.disc ?? null,
            hsn: v.hsn ? String(v.hsn) : "",
            amount: v.amount ?? null,
            check: !!v.check,
        });
    }
    return { rows, end };
}

const PO_NO_RE = /(?:purchase\s*order\s*(?:no|number)|p\.?\s*o\.?\s*(?:no|number|ref)|order\s*(?:no|number)|work\s*order\s*no|our\s*ref|ref(?:erence)?(?:\s*no)?)\.?\s*[:-]?\s*([A-Z0-9][A-Z0-9/\-_.]{2,40})/i;
const DATE_RE = /\b(?:date|dated|dt)\.?\s*[:-]?\s*(\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4})/i;

/** PO number, date and project / delivery place from the document. */
export function parseOrderInfo(text) {
    const t = String(text || "");
    const no = (t.match(PO_NO_RE) || [])[1] || "";
    const dm = t.match(DATE_RE);
    let date = "";
    if (dm) {
        const [d, m, y] = dm[1].split(/[/\-.]/).map(Number);
        const yy = y < 100 ? 2000 + y : y;
        if (d >= 1 && d <= 31 && m >= 1 && m <= 12) date = `${yy}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    }
    const project = ((t.match(/project\s*(?:name)?\s*[:-]\s*([^\n]{3,60})/i) || [])[1] || "").trim();
    const place = ((t.match(/place\s*of\s*delivery\s*:?\s*\n?\s*(?:[^\n]*?\s{2,})?([A-Z][A-Z0-9 .,&-]{3,40})/) || [])[1] || "").trim();
    return { number: no.replace(/[.\-/]+$/, ""), date, project: project.split(/\s{2,}/)[0], place };
}

/**
 * Enquiry / PO text -> item lines. Uses the table reader when the document has
 * an item table, otherwise reads it line by line.
 * @returns {{raw:string, description:string, qty:number|null, unit:string, rate?:number|null, gst?:number|null, discount?:number|null}[]}
 */
export function parseEnquiryLines(text) {
    const lines = fixOcr(String(text || "")).replace(/\r/g, "").split("\n");
    const rows = [];
    let from = 0;
    for (;;) {
        const header = findHeader(lines, from);
        if (!header) break;
        const { rows: r, end } = parseTableRows(lines, header);
        rows.push(...r.filter((x) => (x.description.match(/[A-Za-z]/g) || []).length >= 2));
        from = Math.max(end, header.index + 1);
    }
    return rows.length ? rows : parseFreeLines(text);
}

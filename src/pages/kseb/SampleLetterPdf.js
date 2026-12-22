import jsPDF from "jspdf";
import { itemsSentence, splitItems } from "./sampleItems";

// =====================================================
// SAMPLE LETTER PDF (A4) - Everest Agencies letterhead
// =====================================================
// Images are read from the same folder as the quotation letterhead:
//   src/components/SalesOrder/QuotationWise/
//     quotation_header.jpg   - letterhead (already there)
//     seal.png               - seal + signature (png/jpg/jpeg)
//     letter_footer.png      - optional brand-logo strip for the bottom
// A missing image never breaks the build; the letter is made without it.
const IMAGE_DIR = "../../components/SalesOrder/QuotationWise/";

const headerFiles = import.meta.glob(
    "../../components/SalesOrder/QuotationWise/quotation_header.{jpg,jpeg,png}",
    { eager: true, query: "?url", import: "default" }
);
const sealFiles = import.meta.glob(
    "../../components/SalesOrder/QuotationWise/seal.{png,jpg,jpeg}",
    { eager: true, query: "?url", import: "default" }
);
const footerFiles = import.meta.glob(
    "../../components/SalesOrder/QuotationWise/letter_footer.{png,jpg,jpeg}",
    { eager: true, query: "?url", import: "default" }
);

const firstUrl = (files) => Object.values(files)[0] || "";

const imageCache = {};

const loadImage = async (url) => {
    if (!url) return null;
    if (url in imageCache) return imageCache[url];
    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (!blob.type.startsWith("image/")) throw new Error(`Not an image (${blob.type})`);
        const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
        const size = await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve({ width: img.width, height: img.height });
            img.onerror = () => resolve({ width: 1, height: 1 });
            img.src = dataUrl;
        });
        imageCache[url] = { dataUrl, ...size, format: blob.type.includes("png") ? "PNG" : "JPEG" };
    } catch (error) {
        console.error(`Sample letter image not loaded (${IMAGE_DIR}): ${url}`, error);
        imageCache[url] = null;
    }
    return imageCache[url];
};

const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
];

const ordinalSuffix = (day) => {
    if (day % 100 >= 11 && day % 100 <= 13) return "th";
    return { 1: "st", 2: "nd", 3: "rd" }[day % 10] || "th";
};

// "2026-12-01" -> { day: "1", suffix: "st", rest: "December 2026" }
export const letterDateParts = (iso) => {
    const [y, m, d] = String(iso || "").split("T")[0].split("-").map(Number);
    if (!y || !m || !d) return null;
    return { day: String(d), suffix: ordinalSuffix(d), rest: `${MONTHS[m - 1]} ${y}` };
};

// Default text built from a sample record. Everything stays editable.
export const defaultLetter = (sample, today) => {
    const designation = (sample.caller_designation || "").trim();
    const toLines = [
        designation
            ? /^the\s/i.test(designation) ? designation : `The ${designation}`
            : "",
        (sample.caller_office || "").trim(),
        "KSEB LTD,",
        (sample.area_name || "").trim(),
        sample.caller_phone ? `Cont: ${sample.caller_phone}` : "",
    ].filter(Boolean);

    return {
        letter_date: today,
        to: toLines.join("\n"),
        salutation: "Sir,",
        body:
            `We are forwarding ${itemsSentence(sample.item_name)} for Sample piece. NOT FOR SALE.\n` +
            "This is for your information.",
        signatory: "Managing Partner",
    };
};

const fileSafe = (text) =>
    String(text || "").replace(/[^a-z0-9]+/gi, "_").replace(/^_+|_+$/g, "").slice(0, 40);

export const sampleLetterFileName = (sample, letter) =>
    `Sample_Letter_${fileSafe(splitItems(sample.item_name)[0]) || "item"}${
        splitItems(sample.item_name).length > 1 ? `_and_${splitItems(sample.item_name).length - 1}_more` : ""
    }_${letter.letter_date || ""}.pdf`;

/**
 * Builds the sample letter and returns the jsPDF document.
 * letter: { letter_date, to, salutation, body, signatory }
 */
export const buildSampleLetterPdf = async (letter) => {
    const [header, seal, footer] = await Promise.all([
        loadImage(firstUrl(headerFiles)),
        loadImage(firstUrl(sealFiles)),
        loadImage(firstUrl(footerFiles)),
    ]);

    const doc = new jsPDF({ unit: "mm", format: "a4" });
    const PAGE_H = 297;
    const LEFT = 25;
    const RIGHT = 185;
    const LINE = 6.5;

    // ---- Letterhead ----
    let y = 10;
    if (header) {
        const w = 190;
        const h = (header.height / header.width) * w;
        doc.addImage(header.dataUrl, header.format, 10, y, w, h);
        y += h;
    } else {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(20);
        doc.setTextColor(190, 30, 45);
        doc.text("EVEREST AGENCIES", LEFT, y + 12);
        doc.setTextColor(0, 0, 0);
        y += 22;
    }

    doc.setFont("times", "normal");
    doc.setFontSize(12);

    // ---- Date (right side, "1st" with raised suffix) ----
    y += 12;
    const parts = letterDateParts(letter.letter_date);
    if (parts) {
        const restText = ` ${parts.rest}`;
        const lead = `Dated ${parts.day}`;
        doc.setFontSize(12);
        const leadW = doc.getTextWidth(lead);
        const restW = doc.getTextWidth(restText);
        doc.setFontSize(8);
        const supW = doc.getTextWidth(parts.suffix);
        const startX = RIGHT - (leadW + supW + restW);
        doc.setFontSize(12);
        doc.text(lead, startX, y);
        doc.setFontSize(8);
        doc.text(parts.suffix, startX + leadW, y - 2);
        doc.setFontSize(12);
        doc.text(restText, startX + leadW + supW, y);
    }

    // ---- To address ----
    y += 18;
    doc.setFont("times", "bold");
    doc.text("To,", LEFT, y);
    doc.setFont("times", "normal");
    y += LINE;
    String(letter.to || "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .forEach((line) => {
            doc.splitTextToSize(line, RIGHT - LEFT - 12).forEach((part) => {
                doc.text(part, LEFT + 12, y);
                y += LINE;
            });
        });

    // ---- Salutation ----
    y += LINE * 2;
    if (letter.salutation) {
        doc.text(letter.salutation, LEFT, y);
        y += LINE * 2.5;
    }

    // ---- Body (first line of each paragraph indented) ----
    const INDENT = 12;
    String(letter.body || "")
        .split(/\n\s*\n/)
        .forEach((para) => {
            const text = para.replace(/\s*\n\s*/g, " ").trim();
            if (!text) return;
            // First line is shorter because of the indent.
            const firstLine = doc.splitTextToSize(text, RIGHT - LEFT - INDENT)[0];
            doc.text(firstLine, LEFT + INDENT, y);
            y += LINE;
            const rest = text.slice(firstLine.length).trim();
            if (rest) {
                doc.splitTextToSize(rest, RIGHT - LEFT).forEach((line) => {
                    doc.text(line, LEFT, y);
                    y += LINE;
                });
            }
            y += LINE * 0.5;
        });

    // ---- Closing ----
    y += LINE * 4;
    doc.text("Thanking You,", LEFT, y);
    y += LINE * 1.5;
    doc.text("Yours faithfully,", LEFT, y);
    y += LINE * 2.5;
    doc.text("For Everest Agencies", LEFT, y);

    // ---- Seal / signature ----
    // Seal size on the letter in mm. Change SEAL_WIDTH to make it bigger/smaller.
    const SEAL_WIDTH = 65;
    const SEAL_MAX_HEIGHT = 55;
    let sealH = 22;
    if (seal) {
        sealH = Math.min((seal.height / seal.width) * SEAL_WIDTH, SEAL_MAX_HEIGHT);
        const sealW = (seal.width / seal.height) * sealH;
        doc.addImage(seal.dataUrl, seal.format, LEFT - 4, y + 1, sealW, sealH);
    }
    y += sealH + 5;

    doc.setFont("times", "bold");
    doc.text(letter.signatory || "Managing Partner", LEFT, y);

    // ---- Footer (optional brand strip) ----
    if (footer) {
        const w = 190;
        const h = (footer.height / footer.width) * w;
        doc.addImage(footer.dataUrl, footer.format, 10, PAGE_H - h - 8, w, h);
    }

    return doc;
};

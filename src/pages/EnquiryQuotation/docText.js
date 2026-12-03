// Enquiry PDF / photo -> text, in the browser (web and the Android app). Free:
// no paid service. Used by the Enquiry → Quotation page.
//
// 1. pdf.js reads the text layer of each page. Text items are grouped into
//    lines by their position, so tables (invoice items) keep their columns.
// 2. A page with (almost) no text is a scan / photo: it is drawn to a canvas
//    and read with Tesseract.js OCR (same library as the LR reader).
//
// The "legacy" pdf.js build is used so older Android WebViews work too.

import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

// A page with fewer real characters than this is treated as a scan.
const MIN_TEXT_CHARS = 25;

// ---------------- text layer -> lines ----------------

const pageItemsToText = (items) => {
    const parts = items
        .filter((it) => typeof it.str === "string" && it.str.trim() !== "")
        .map((it) => {
            const [, , , d, x, y] = it.transform;
            const height = Math.abs(d) || it.height || 10;
            return { str: it.str, x, y, width: it.width || 0, height };
        });

    if (parts.length === 0) return "";

    // Top of the page first (PDF y grows upwards), then left to right.
    parts.sort((a, b) => b.y - a.y || a.x - b.x);

    const lines = [];
    for (const p of parts) {
        const line = lines[lines.length - 1];
        // Same line when the baselines are within half a text height.
        if (line && Math.abs(line.y - p.y) <= Math.max(2, Math.min(line.height, p.height) * 0.5)) {
            line.items.push(p);
        } else {
            lines.push({ y: p.y, height: p.height, items: [p] });
        }
    }

    return lines
        .map((line) => {
            line.items.sort((a, b) => a.x - b.x);
            let out = "";
            let end = null;
            for (const it of line.items) {
                if (end !== null) {
                    const gap = it.x - end;
                    const charW = it.str.length ? it.width / it.str.length : it.height * 0.5;
                    if (gap > charW * 2) {
                        // Wide gap = next column: keep it visible.
                        out += " ".repeat(Math.min(12, Math.max(2, Math.round(gap / Math.max(charW, 1)))));
                    } else if (gap > charW * 0.2 && !out.endsWith(" ") && !it.str.startsWith(" ")) {
                        out += " ";
                    }
                }
                out += it.str;
                end = it.x + it.width;
            }
            return out.replace(/\s+$/, "");
        })
        .join("\n");
};

// ---------------- OCR ----------------

let ocrWorkerPromise = null;

const getOcrWorker = () => {
    if (!ocrWorkerPromise) {
        // The OCR engine and English data (~10 MB, cached after the first time)
        // are downloaded on first use; without internet that never finishes.
        const timeout = new Promise((_, reject) =>
            setTimeout(() => reject(new Error("OCR could not start. Check the internet connection and try again.")), 90000)
        );
        ocrWorkerPromise = Promise.race([
            import("tesseract.js").then(({ createWorker }) =>
                createWorker("eng", 1, {
                    errorHandler: (err) => console.error("OCR worker error", err),
                })
            ),
            timeout,
        ])
            .catch((err) => {
                ocrWorkerPromise = null;
                throw err;
            });
    }
    return ocrWorkerPromise;
};

const ocrPage = async (page) => {
    // ~200 dpi is a good balance between accuracy and memory on phones.
    const viewport = page.getViewport({ scale: 2.5 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;

    const worker = await getOcrWorker();
    const { data } = await worker.recognize(canvas);

    canvas.width = 0;
    canvas.height = 0;

    return (data.text || "").replace(/[ \t]+\n/g, "\n").trim();
};

// ---------------- public ----------------

/**
 * Read all text from a PDF file.
 *
 * @param {File|Blob} file
 * @param {object}   opts
 * @param {"auto"|"always"|"never"} [opts.ocr="auto"]  OCR scanned pages / every page / never
 * @param {(p:{page:number,total:number,stage:string})=>void} [opts.onProgress]
 * @param {()=>Promise<string|null>|string|null} [opts.askPassword]  for protected PDFs
 * @returns {Promise<{pageCount:number, pages:{num:number,text:string,ocr:boolean}[], text:string, usedOcr:boolean}>}
 */
export async function extractPdfText(file, { ocr = "auto", onProgress, askPassword } = {}) {
    const data = new Uint8Array(await file.arrayBuffer());

    const loadingTask = pdfjsLib.getDocument({
        data,
        // Fonts are not needed to read text; this keeps it light on phones.
        disableFontFace: true,
        isEvalSupported: false,
    });

    loadingTask.onPassword = async (updatePassword, reason) => {
        const wrong = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD;
        const pw = askPassword ? await askPassword(wrong) : null;
        if (pw === null || pw === undefined) {
            loadingTask.destroy();
            return;
        }
        updatePassword(pw);
    };

    let pdf;
    try {
        pdf = await loadingTask.promise;
    } catch (err) {
        if (err?.name === "PasswordException") throw new Error("This PDF is password protected.");
        if (err?.name === "InvalidPDFException") throw new Error("This file is not a valid PDF.");
        throw err;
    }

    const pages = [];
    try {
        for (let num = 1; num <= pdf.numPages; num++) {
            onProgress?.({ page: num, total: pdf.numPages, stage: "text" });
            const page = await pdf.getPage(num);

            let text = "";
            if (ocr !== "always") {
                const content = await page.getTextContent();
                text = pageItemsToText(content.items);
            }

            let usedOcr = false;
            const realChars = text.replace(/\s/g, "").length;
            if (ocr === "always" || (ocr === "auto" && realChars < MIN_TEXT_CHARS)) {
                onProgress?.({ page: num, total: pdf.numPages, stage: "ocr" });
                const ocrText = await ocrPage(page);
                if (ocrText.replace(/\s/g, "").length > realChars) {
                    text = ocrText;
                    usedOcr = true;
                }
            }

            pages.push({ num, text, ocr: usedOcr });
            page.cleanup();
        }
    } finally {
        pdf.destroy();
    }

    return {
        pageCount: pages.length,
        pages,
        usedOcr: pages.some((p) => p.ocr),
        text: pages
            .map((p) => (pages.length > 1 ? `----- Page ${p.num} -----\n${p.text}` : p.text))
            .join("\n\n"),
    };
}

// ---------------- photos (JPG / PNG / WEBP, phone camera) ----------------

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
            reject(new Error("Could not open this image."));
        };
        img.src = url;
    });

/**
 * Read text from a photo with OCR. Big phone photos are scaled down and made
 * grayscale with stretched contrast, which is faster and reads better.
 */
export async function extractImageText(file, { onProgress } = {}) {
    onProgress?.({ page: 1, total: 1, stage: "ocr" });
    const img = await loadImage(file);

    const MAX = 2400;
    const MIN = 1400; // small screenshots are scaled up so letters are big enough
    const longest = Math.max(img.naturalWidth, img.naturalHeight);
    const scale = longest > MAX ? MAX / longest : longest < MIN ? MIN / longest : 1;

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const px = data.data;
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < px.length; i += 4) {
        const g = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        px[i] = g;
        if (g < lo) lo = g;
        if (g > hi) hi = g;
    }
    const range = Math.max(1, hi - lo);
    for (let i = 0; i < px.length; i += 4) {
        const g = ((px[i] - lo) * 255) / range;
        px[i] = px[i + 1] = px[i + 2] = g;
    }
    ctx.putImageData(data, 0, 0);

    const worker = await getOcrWorker();
    const { data: result } = await worker.recognize(canvas);
    canvas.width = 0;
    canvas.height = 0;

    const text = (result.text || "").replace(/[ \t]+\n/g, "\n").trim();
    return { pageCount: 1, pages: [{ num: 1, text, ocr: true }], usedOcr: true, text };
}

/** PDF or image -> text. */
export async function extractDocumentText(file, opts = {}) {
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name || "");
    if (isPdf) return extractPdfText(file, opts);
    if (/^image\//.test(file.type) || /\.(jpe?g|png|webp|bmp|gif)$/i.test(file.name || "")) {
        return extractImageText(file, opts);
    }
    throw new Error("Choose a PDF or a photo (JPG / PNG).");
}

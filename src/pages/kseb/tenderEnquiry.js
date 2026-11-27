/* =====================================================
   TENDER  ->  KSEB ENQUIRY
   Shared by TenderDetails.jsx and TenderEnquiryModal.jsx.

   A tender is sent to the KSEB Enquiry page with kseb_enquiry.php
   (action=add) and these extra fields:
     tender_id    -> kseb_enquiries.tender_id (one enquiry per tender,
                     the server refuses a second one with duplicate = true)
     quotation_no -> kseb_enquiries.quotation_no, the Everest quotation
                     number (tender's everest_quotation_no) shown with
                     the enquiry details
===================================================== */

import { apiFetch } from "../../api/apiClient";
import { db } from "../../components/firebase";
import { doc, getDoc } from "firebase/firestore";

const API = "/serverphp";
export const ENQUIRY_ENDPOINT = `${API}/kseb_enquiry.php`;
export const KSEB_ENQUIRY_PATH = "/ksebenquiry";

/* ---------- directory (areas) ---------- */

// MAIL_ID / phone cells in the directory sometimes hold several values
export const splitValues = (value) =>
    String(value || "")
        .split(/[,;/\n]+/)
        .map((v) => v.trim())
        .filter((v) => v && v.toLowerCase() !== "n/a" && v !== "-");

const unique = (list) => [...new Set(list)];

// ksebdirectory.php rows -> areas used by the enquiry form
export const mapDirectoryRows = (json) => {
    const rows = Array.isArray(json) ? json : json?.data || [];
    return rows
        .filter((r) => (r.PLACE || "").trim())
        .map((r) => ({
            id: r.id,
            place: r.PLACE.trim(),
            type: (r.AREA || "").trim(),
            // Tally ledger name linked to this area on the KSEB Directory page
            tally: (r.tally_name || r.TALLY_NAME || "").trim(),
            emails: unique(splitValues(r.MAIL_ID)),
            phones: unique([...splitValues(r.RECEIPTION_CUG), ...splitValues(r.RECEIPTION_LAND)]),
        }))
        .sort((a, b) => a.place.localeCompare(b.place));
};

export const loadAreas = async () => {
    const res = await apiFetch(`${API}/ksebdirectory.php`);
    return mapDirectoryRows(await res.json());
};

/* Finds the KSEB Directory area for the tender's "KSEB Office" text.
   Returns { area, sure } or null.
   sure = only one area fits, so the enquiry can be added without asking. */
const norm = (s) =>
    String(s || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();

const NOISE = new Set([
    "kseb", "ksebl", "kerala", "state", "electricity", "board", "ltd", "limited",
    "electrical", "section", "sub", "division", "circle", "office", "the", "of",
    "aee", "ae", "ee", "se",
]);
const core = (s) =>
    norm(s)
        .split(" ")
        .filter((w) => w && !NOISE.has(w))
        .join(" ");

export const matchArea = (areas, office) => {
    const o = norm(office);
    if (!o || !areas?.length) return null;

    const exact = areas.filter(
        (a) => norm(a.place) === o || norm(`${a.place} ${a.type}`) === o || norm(`${a.type} ${a.place}`) === o
    );
    if (exact.length === 1) return { area: exact[0], sure: true };

    const oc = ` ${core(office)} `;
    const scored = (exact.length ? exact : areas)
        .map((a) => {
            const pc = core(a.place);
            if (!pc || !oc.includes(` ${pc} `)) return null;
            const typeWords = norm(a.type).split(" ").filter(Boolean);
            const typeFits = typeWords.length > 0 && typeWords.every((w) => ` ${o} `.includes(` ${w} `));
            return { area: a, score: pc.length * 10 + (typeFits ? 5 : 0) };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);

    if (!scored.length) return null;
    const sure = scored.length === 1 || scored[0].score > scored[1].score + 4;
    return { area: scored[0].area, sure };
};

/* ---------- link between tender and enquiry ---------- */

// Tender id an enquiry was created from (null when it was added by hand).
// kseb_enquiry.php keeps it in kseb_enquiries.tender_id.
export const tenderIdOfEnquiry = (r) => (r?.tender_id ? String(r.tender_id) : "");

const fmtDate = (value) => {
    const v = String(value || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v.startsWith("0000")) return "";
    return new Date(`${v}T00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};

const fmtTime = (value) => {
    const [h, m] = String(value || "").split(":");
    if (!h || !m) return "";
    const hour = parseInt(h, 10);
    return `${hour % 12 || 12}:${m} ${hour >= 12 ? "PM" : "AM"}`;
};

// Enquiry details text for a tender (the quotation number is its own field)
export const buildTenderEnquiryBody = (tender, executiveName = tender.executive_name) => {
    const opening = [fmtDate(tender.opening_date), fmtTime(tender.opening_time)].filter(Boolean).join(", ");
    const lastDate = fmtDate(tender.quotation_submission_last_date);
    const items = String(tender.tender_item_data || "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);

    return [
        `Tender #${tender.id} – ${String(tender.tender_invited_kseb_office || "").trim()}`,
        [opening && `Opening: ${opening}`, lastDate && `Last date: ${lastDate}`].filter(Boolean).join(" · "),
        executiveName ? `Executive: ${executiveName}` : "",
        "",
        ...(items.length ? ["Items:", ...items.map((l, i) => `${i + 1}. ${l}`)] : []),
    ]
        .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
        .join("\n")
        .trim();
};

/* ---------- tender photo as an enquiry attachment ---------- */

// The tender photo as a File (null when there is none or it cannot be loaded, e.g. a Drive link)
export const fetchTenderPhoto = async (tender) => {
    const name = String(tender.tender_photo || "").trim();
    if (!name || /drive\.google\.com/i.test(name)) return null;
    const url = /^https?:\/\//i.test(name) ? name : `${API}/uploads/tenders/${name.replace(/^.*\//, "")}`;
    try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const blob = await res.blob();
        if (!/^(image\/|application\/pdf)/.test(blob.type)) return null;
        const ext = (name.split(".").pop() || "jpg").toLowerCase();
        return new File([blob], `Tender ${tender.id} ${ext === "pdf" ? "document" : "photo"}.${ext}`, { type: blob.type });
    } catch {
        return null;
    }
};

/* ---------- current user (shown as "Added By") ---------- */

export const loadUserName = async (user) => {
    let name = user.displayName || user.email || "";
    try {
        const snap = await getDoc(doc(db, "Users", user.uid));
        if (snap.exists()) {
            const d = snap.data();
            const full = `${d.firstName || ""} ${d.lastName || ""}`.trim();
            if (full) name = full;
        }
    } catch (err) {
        console.error("User lookup failed:", err);
    }
    return name;
};

/* ---------- KSEB Enquiry API ---------- */

export const listEnquiries = async () => {
    const res = await apiFetch(`${ENQUIRY_ENDPOINT}?action=list`);
    const json = await res.json();
    if (json.success === false) throw new Error(json.message || "Server error");
    return json.data || [];
};

// tender id -> enquiry made from it
export const enquiriesByTender = (enquiries) => {
    const map = {};
    enquiries.forEach((r) => {
        const id = tenderIdOfEnquiry(r);
        if (id && !map[id]) map[id] = r;
    });
    return map;
};

export const createEnquiryFromTender = async ({
    tender,
    area,
    emails,
    phones,
    quotationNo,
    body,
    threeQuotation,
    files = [],
    user,
}) => {
    const fd = new FormData();
    fd.append("action", "add");
    fd.append("added_by", user.name);
    fd.append("added_by_uid", user.uid);
    fd.append("area_id", area.id ?? "");
    fd.append("area_name", area.place);
    fd.append("area_type", area.type || "");
    fd.append("emails", JSON.stringify((emails || []).map((x) => x.trim()).filter(Boolean)));
    fd.append("phones", JSON.stringify((phones || []).map((x) => x.trim()).filter(Boolean)));
    fd.append("enquiry_details", String(body || "").trim());
    fd.append("tender_id", tender.id);
    fd.append("quotation_no", String(quotationNo || "").trim());
    fd.append("three_quotation", threeQuotation ? "1" : "0");
    files.filter(Boolean).forEach((f) => fd.append("enquiry_files[]", f));

    const res = await apiFetch(ENQUIRY_ENDPOINT, { method: "POST", body: fd });
    const json = await res.json();
    if (json.duplicate) return json; // already in KSEB Enquiry
    if (!json.success) throw new Error(json.message || "Could not add the enquiry");
    return json;
};

// How many quotation PDFs an enquiry has, out of how many needed
export const enquiryQuoteProgress = (r) => {
    const list = r.quotations || [r.quotation_pdf || null];
    const needed = Number(r.three_quotation) ? 3 : 1;
    return { done: list.slice(0, needed).filter(Boolean).length, needed };
};

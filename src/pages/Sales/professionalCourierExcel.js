// Reads the Professional Courier "Credit booking statement" Excel.
//
// The courier sends one workbook a month with a sheet per day (1, 2, 3 ...)
// and a "total" sheet. Each day sheet has a few address lines, then this
// header row, then one row per consignment:
//   Sl# | Booking Dt | C.Note No. | Consignee Name | Consignee Address 1 |
//   Destination | Pieces | Weight(gms) | Courier Charge | GST | Total Amount
// Sheets without that header (like "total") are skipped.

import * as XLSX from "xlsx";

const COLUMNS = {
    bookingDate: ["booking dt", "booking date", "date"],
    cnoteNo: ["c.note no.", "c.note no", "cnote no", "c note no", "consignment no", "awb no"],
    consigneeName: ["consignee name", "consignee"],
    consigneeAddress: ["consignee address 1", "consignee address", "address"],
    destination: ["destination"],
    pieces: ["pieces", "pcs"],
    weightGms: ["weight(gms)", "weight (gms)", "weight"],
    courierCharge: ["courier charge", "charge"],
    gst: ["gst"],
    totalAmount: ["total amount", "total"],
};

const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const pad = (n) => String(n).padStart(2, "0");

// Excel date (serial number, Date, or "dd/mm/yy[yy]" text) -> "YYYY-MM-DD".
function toIsoDate(value) {
    if (value === null || value === undefined || value === "") return "";

    if (typeof value === "number") {
        // Excel serial day number (1900 date system): days since 1899-12-30.
        const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
        return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    }

    if (value instanceof Date && !isNaN(value)) {
        return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    }

    const m = String(value).trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    if (m) {
        const year = m[3].length === 2 ? `20${m[3]}` : m[3];
        return `${year}-${pad(m[2])}-${pad(m[1])}`;
    }

    const iso = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    return iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : "";
}

const toNumber = (v) => {
    if (typeof v === "number") return v;
    const n = parseFloat(String(v ?? "").replace(/,/g, ""));
    return isNaN(n) ? 0 : n;
};

// Finds the header row and which column holds each field.
function findHeader(rows) {
    for (let r = 0; r < Math.min(rows.length, 40); r++) {
        const cells = (rows[r] || []).map(norm);

        const cnoteCol = cells.findIndex((c) => COLUMNS.cnoteNo.includes(c));
        if (cnoteCol === -1) continue;

        const map = {};
        Object.entries(COLUMNS).forEach(([field, names]) => {
            const idx = cells.findIndex((c) => names.includes(c));
            if (idx !== -1) map[field] = idx;
        });
        return { headerRow: r, map };
    }
    return null;
}

// Returns { rows, sheetsRead, warnings }.
export function parseProfessionalCourierWorkbook(workbook) {
    const rows = [];
    const warnings = [];
    const seen = new Map();
    let sheetsRead = 0;

    workbook.SheetNames.forEach((sheetName) => {
        const sheet = workbook.Sheets[sheetName];
        const data = XLSX.utils.sheet_to_json(sheet, {
            header: 1,
            raw: true,
            defval: null,
            blankrows: false,
        });

        const header = findHeader(data);
        if (!header) return;

        sheetsRead++;
        const { headerRow, map } = header;

        for (let r = headerRow + 1; r < data.length; r++) {
            const line = data[r] || [];
            const get = (field) => (map[field] === undefined ? null : line[map[field]]);

            const cnoteNo = String(get("cnoteNo") ?? "").trim().toUpperCase();

            // Totals or notes under the table have no C.Note number.
            if (!cnoteNo) continue;

            const row = {
                bookingDate: toIsoDate(get("bookingDate")),
                cnoteNo,
                consigneeName: String(get("consigneeName") ?? "").trim().replace(/\s+/g, " "),
                consigneeAddress: String(get("consigneeAddress") ?? "").trim().replace(/\s+/g, " "),
                destination: String(get("destination") ?? "").trim().replace(/\s+/g, " "),
                pieces: toNumber(get("pieces")),
                weightGms: toNumber(get("weightGms")),
                courierCharge: toNumber(get("courierCharge")),
                gst: toNumber(get("gst")),
                totalAmount: toNumber(get("totalAmount")),
                sheet: sheetName,
            };

            if (!row.bookingDate) {
                warnings.push(`Sheet ${sheetName}: ${cnoteNo} has no booking date`);
            }

            if (seen.has(cnoteNo)) {
                warnings.push(`${cnoteNo} appears twice (sheets ${seen.get(cnoteNo)} and ${sheetName}); the last one is kept`);
                const i = rows.findIndex((x) => x.cnoteNo === cnoteNo);
                rows.splice(i, 1);
            }
            seen.set(cnoteNo, sheetName);
            rows.push(row);
        }
    });

    return { rows, sheetsRead, warnings };
}

export async function readProfessionalCourierFile(file) {
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: "array" });
    return parseProfessionalCourierWorkbook(workbook);
}

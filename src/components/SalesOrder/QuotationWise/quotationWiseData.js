import { apiFetch } from "../../../api/apiClient";
import { peekCache, readCache, writeCache } from "../../../utils/dataCache";

// Quotation list for Quotation Wise, shared with pages that link to it
// (Enquiry Capture), so the list can be fetched before the link is clicked
// and Quotation Wise opens with it already on screen.

export const QUOTATION_WISE_DATA_KEY = "quotationwise:data";

let inFlight = null;

// One request at a time: if a request is already running (e.g. started by
// prefetchQuotationWise), the same answer is shared.
export function loadQuotationWiseRows() {
    if (inFlight) return inFlight;
    inFlight = apiFetch("/serverphp/quotation_wise.php", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
    })
        .then((response) => response.json())
        .then((result) => {
            const rows = Array.isArray(result)
                ? result
                : result && Array.isArray(result.data)
                    ? result.data
                    : null;
            if (!rows) {
                console.error("Invalid API response:", result);
                return null;
            }
            writeCache(QUOTATION_WISE_DATA_KEY, rows);
            return rows;
        })
        .finally(() => {
            inFlight = null;
        });
    return inFlight;
}

let prefetched = false;

// Download the Quotation Wise page and, if no copy is remembered yet, its
// quotation list, while the user is still on another page.
export function prefetchQuotationWise() {
    import("./QuotationWise.jsx").catch(() => {});
    if (prefetched) return;
    prefetched = true;
    if (peekCache(QUOTATION_WISE_DATA_KEY)) return;
    readCache(QUOTATION_WISE_DATA_KEY).then((saved) => {
        if (!saved) loadQuotationWiseRows().catch(() => {});
    });
}

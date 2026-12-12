// WhatsApp Sales Desk (src/pages/WhatsAppDesk).
// Messages still come from WhatsApp Center (waCenterApi.js). These two
// endpoints only keep what the team adds on top: owner, stage, notes,
// quick replies and brand protection.
import { apiFetch } from "./apiClient";

const readResult = async (response) => {
    let result = null;
    try {
        result = await response.json();
    } catch {
        // Not JSON.
    }
    if (!result?.success) {
        throw new Error(result?.message || `Sales Desk request failed (${response.status}).`);
    }
    return result;
};

const post = async (url, body) => {
    const response = await apiFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    return readResult(response);
};

// Logged-in staff: serverphp/wa_desk.php.
export const waDesk = (action, body = {}) => post("/serverphp/wa_desk.php", { action, ...body });

// Public verify page (no login): serverphp/wa_verify.php.
export const waVerify = (action, body = {}) => post("/serverphp/wa_verify.php", { action, ...body });

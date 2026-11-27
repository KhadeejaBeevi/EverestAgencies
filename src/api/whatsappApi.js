// WhatsApp Business API (Meta Cloud API) through serverphp/whatsapp_send.php.
// Messages go out automatically from the business mobile number; no
// WhatsApp app is opened.
import { auth } from "../components/firebase";
import { apiFetch } from "./apiClient";

const ENDPOINT = "/serverphp/whatsapp_send.php";

const authHeader = async () => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error("Please log in again.");
    return { Authorization: `Bearer ${token}` };
};

const readResult = async (response) => {
    let result = null;
    try {
        result = await response.json();
    } catch {
        // Not JSON.
    }
    if (!result?.success) {
        throw new Error(result?.message || `WhatsApp API request failed (${response.status}).`);
    }
    return result;
};

const postJson = async (body) => {
    const response = await apiFetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify(body),
    });
    return readResult(response);
};

// {configured, templates, alert_numbers}. Cached for the page session;
// returns {configured: false} on any error so pages simply hide API buttons.
let statusPromise = null;
export const getWhatsappApiStatus = () => {
    if (!statusPromise) {
        statusPromise = postJson({ action: "status" }).catch((error) => {
            console.error("WhatsApp API status error:", error);
            statusPromise = null;
            return { configured: false };
        });
    }
    return statusPromise;
};

// Uploads the quotation PDF and sends it to the customer.
export const sendQuotationWhatsapp = async ({ pdfBlob, fileName, mobile, ...details }) => {
    const form = new FormData();
    form.append("action", "quotation");
    form.append("mobile", mobile);
    form.append("file_name", fileName || "Quotation.pdf");
    form.append("pdf", pdfBlob, fileName || "Quotation.pdf");
    Object.entries(details).forEach(([key, value]) => {
        if (value !== undefined && value !== null) form.append(key, String(value));
    });

    const response = await apiFetch(ENDPOINT, {
        method: "POST",
        headers: await authHeader(),
        body: form,
    });
    return readResult(response);
};

export const sendPasswordLinkWhatsapp = ({ mobile, name, link, loginId }) =>
    postJson({ action: "password_link", mobile, name, link, login_id: loginId });

// Internal alert to the admin/owner number(s) set on the server.
export const sendWhatsappAlert = (message) => postJson({ action: "alert", message });

// WhatsApp Center page (serverphp/whatsapp_center.php).
export const whatsappCenter = async (action, body = {}) => {
    const response = await apiFetch("/serverphp/whatsapp_center.php", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader()) },
        body: JSON.stringify({ action, ...body }),
    });
    return readResult(response);
};

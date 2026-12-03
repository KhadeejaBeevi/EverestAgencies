// WhatsApp Center add-on (Meta Cloud API): serverphp/wa_center_send.php and wa_center.php.
// Messages go out automatically from the business mobile number; no
// WhatsApp app is opened.
import { auth } from "../components/firebase";
import { apiFetch } from "./apiClient";

const ENDPOINT = "/serverphp/wa_center_send.php";

const getToken = async () => {
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error("Please log in again.");
    return token;
};

// Token goes in the header AND the body ("idToken"): some servers drop the
// Authorization header.
const authHeader = async (token) => ({ Authorization: `Bearer ${token || await getToken()}` });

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
    const token = await getToken();
    const response = await apiFetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader(token)) },
        body: JSON.stringify({ ...body, idToken: token }),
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

export const sendPasswordLinkWhatsapp = ({ mobile, name, link, loginId }) =>
    postJson({ action: "password_link", mobile, name, link, login_id: loginId });

// Internal alert to the admin/owner number(s) set on the server.
export const sendWhatsappAlert = (message) => postJson({ action: "alert", message });

// WhatsApp Center page (serverphp/wa_center.php).
export const whatsappCenter = async (action, body = {}) => {
    const token = await getToken();
    const response = await apiFetch("/serverphp/wa_center.php", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader(token)) },
        body: JSON.stringify({ action, ...body, idToken: token }),
    });
    return readResult(response);
};

// Copies messages sent through the WhatsApp API from Quotation Wise
// (serverphp/whatsapp_api.php) into WhatsApp Center, so every API send is
// listed here. Never throws: returns {added, updated} or {error}.
export const syncApiMessages = async () => {
    try {
        const token = await getToken();
        const response = await apiFetch("/serverphp/whatsapp_api.php", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(await authHeader(token)) },
            body: JSON.stringify({ action: "center_sync", idToken: token }),
        });
        const result = await response.json().catch(() => null);
        if (!result?.success) return { error: result?.message || `Sync failed (${response.status}).` };
        return result;
    } catch (error) {
        return { error: error.message };
    }
};

// Sample image/document/video for a new template's header → {handle}.
export const uploadTemplateSample = async (file, format) => {
    const token = await getToken();
    const form = new FormData();
    form.append("action", "template_sample");
    form.append("format", format);
    form.append("idToken", token);
    form.append("file", file, file.name);
    const response = await apiFetch("/serverphp/wa_center.php", {
        method: "POST",
        headers: await authHeader(token),
        body: form,
    });
    return readResult(response);
};

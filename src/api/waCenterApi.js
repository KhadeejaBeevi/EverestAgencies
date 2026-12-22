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

// ---------------------------------------------------------------------
// Business numbers. Admin chooses which number WhatsApp Center and the
// Sales Desk show ("all" = every number, lists only); the choice is kept in
// this browser. For everyone else the server always uses the number Admin
// assigned to them, whatever is sent here.
// ---------------------------------------------------------------------
const NUMBER_KEY = "everest_wa_number_id";
const numberListeners = new Set();

const readStoredNumber = () => {
    try {
        return localStorage.getItem(NUMBER_KEY) || "all";
    } catch {
        return "all";
    }
};
let activeNumberId = readStoredNumber();

export const getActiveNumber = () => activeNumberId;

export const setActiveNumber = (id) => {
    activeNumberId = String(id || "all");
    try {
        localStorage.setItem(NUMBER_KEY, activeNumberId);
    } catch {
        // Private window: the choice is just not remembered.
    }
    numberListeners.forEach((listener) => listener(activeNumberId));
};

export const onActiveNumberChange = (listener) => {
    numberListeners.add(listener);
    return () => numberListeners.delete(listener);
};

// WhatsApp Center page (serverphp/wa_center.php). Every call carries the
// chosen number unless the body names one (e.g. a chat on another number).
export const whatsappCenter = async (action, body = {}) => {
    const token = await getToken();
    const response = await apiFetch("/serverphp/wa_center.php", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeader(token)) },
        body: JSON.stringify({ action, number_id: activeNumberId, ...body, idToken: token }),
    });
    return readResult(response);
};

// Numbers this user can see: {data, my_number_id, default_number_id,
// is_admin, can_send, assigned, assignments (Admin)}.
export const getWaNumbers = () => whatsappCenter("numbers");

// One approved template to one customer, from the user's own number
// (Admin: the chosen number, or the default one). Returns {message_id, number}.
export const sendTemplateMessage = ({
    to, templateName, language, category, paramNames = [], params = [],
    headerFormat = "", headerValue = "", headerFileName = "",
    customerName = "", reference = "", purpose = "template",
}) => {
    const chosen = getActiveNumber();
    return whatsappCenter("send_template", {
        number_id: chosen === "all" ? "" : chosen,
        to,
        template_name: templateName,
        language,
        category,
        param_names: paramNames,
        params,
        header_format: headerFormat,
        header_value: headerValue,
        header_filename: headerFileName,
        customer_name: customerName,
        reference,
        purpose,
    });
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

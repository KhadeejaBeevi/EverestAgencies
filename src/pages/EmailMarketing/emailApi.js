import { apiFetch } from "../../api/apiClient";
import { authHeaders } from "../../components/SalesOrder/QuotationWise/quotationUtils";

const URL = "/serverphp/email_marketing.php";

const send = async (body) => {
  const response = await apiFetch(URL, { method: "POST", headers: await authHeaders(), body });
  const data = await response.json();
  if (!data.success) throw new Error(data.message || "Request failed.");
  return data;
};

export const emailApi = (action, data = {}) => send(JSON.stringify({ ...data, action }));

export const uploadAttachment = (file) => {
  const form = new FormData();
  form.append("action", "attachment_upload");
  form.append("file", file);
  return send(form);
};

// Same rules as em_slug / em_variables in email_marketing_common.php.
export const slug = (name) =>
  String(name).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

export const findVariables = (text) => [
  ...new Set([...String(text).matchAll(/\{\{\s*([A-Za-z0-9_ ]+?)\s*\}\}/g)].map((m) => slug(m[1]))),
];

export const percent = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "–");

// MySQL "YYYY-MM-DD HH:MM:SS" (India time) to readable text.
export const showDate = (value) =>
  value
    ? new Date(value.replace(" ", "T")).toLocaleString("en-IN", {
        day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
      })
    : "";

export const STATUS_LABEL = {
  draft: "Draft", scheduled: "Scheduled", sending: "Sending", paused: "Paused",
  completed: "Completed", cancelled: "Cancelled",
};

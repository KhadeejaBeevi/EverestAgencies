import { apiFetch } from "../api/apiClient";

/* Pages whose calls can add an enquiry to Enquiry Capture.
   Must match CALL_ENQUIRY_PAGES in serverphp/enquiry_report.php. */
export const CALL_ENQUIRY_PAGES = {
  SOLAR_NEW_LEADS: "Solar New Leads",
  NEW_LEAD_GEN: "New Lead Gen",
  SALES_CRM: "Sales CRM",
};

/*
 * Adds the enquiry from a call to Enquiry Capture (enquiry_report.php).
 * Called after a call note is saved with "Enquiry: Yes". The server adds
 * one enquiry per lead per day, so saving a second call the same day does
 * not make a duplicate. Phone / address are looked up on the server for
 * New Lead Gen and Sales CRM parties when not sent.
 *
 * Returns { ok, duplicate, enquiryNo, message }. Never throws: the call
 * note is already saved, so a failure here is only reported.
 */
export async function captureCallEnquiry({
  sourcePage,
  sourceRef,
  customerName,
  phoneNumber = "",
  address = "",
  description = "",
  addedBy,
  enquiryDate,
}) {
  try {
    const response = await apiFetch("/serverphp/enquiry_report.php?call_enquiry=1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_page: sourcePage,
        source_ref: String(sourceRef ?? customerName ?? ""),
        customer_name: String(customerName || "").trim(),
        phone_number: String(phoneNumber || "").trim(),
        address: String(address || "").trim(),
        description: String(description || "").trim(),
        added_by: String(addedBy || "").trim(),
        enquiry_date: enquiryDate || "",
      }),
    });

    const result = await response.json().catch(() => ({}));

    if (!response.ok || !result.success) {
      return { ok: false, duplicate: false, enquiryNo: "", message: result.message || "Could not add the enquiry to Enquiry Capture." };
    }

    return {
      ok: true,
      duplicate: Boolean(result.duplicate),
      enquiryNo: result.data?.enquiry_no || result.enquiry_no || "",
      message: result.message || "",
    };
  } catch (error) {
    console.error("CAPTURE CALL ENQUIRY ERROR:", error);
    return { ok: false, duplicate: false, enquiryNo: "", message: "Could not add the enquiry to Enquiry Capture." };
  }
}

/* One-line message for the person who saved the call. */
export function callEnquiryMessage(result) {
  if (!result) return "";
  if (!result.ok) return `Call saved, but ${result.message}`;
  if (result.duplicate) return `Enquiry for this lead is already in Enquiry Capture today${result.enquiryNo ? ` (${result.enquiryNo})` : ""}.`;
  return `Enquiry added to Enquiry Capture${result.enquiryNo ? ` (${result.enquiryNo})` : ""}.`;
}

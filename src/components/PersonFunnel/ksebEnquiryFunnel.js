import { apiFetch } from "../../api/apiClient";
import { EMPTY_FUNNEL, nameKey } from "./personFunnel";
import { hasValue, invoiceKeyOf, poKeyOf } from "./ksebFunnel";

// KSEB Enquiry page (kseb_enquiry.php?action=list): enquiries a person
// added there. Field executives add enquiries here without saving a call
// in KSEB Call History, so this is their part of the funnel.
//   Calls     = 0 (no calls are saved on this page)
//   Enquiry   = enquiries the person added in the period (created_at)
//   Quotation = of those, enquiries with a quotation PDF attached
//   Converted = of those, enquiries whose PO is billed on the KSEB Invoices
//               page (billed value = invoice amount), same rule as the
//               KSEB Call History funnel. An Imprest order is converted
//               when its invoice number is saved (imprest_invoice_no; value
//               and date from Tally). A PO not billed yet, or an Imprest
//               order without an invoice number, is listed in poPending.
// A PO (or an Imprest invoice, as "inv:<number>") that the same person's KSEB
// Call History already counts (skipPoKeys) is left out here, so one order is
// never converted / billed twice.
// Matched to a user by added_by_uid (Firebase uid = Users doc id),
// or by the saved "First Last" name for rows without a uid.

const dayKey = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((v ?? "").toString().trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
};

export async function fetchKsebEnquiries() {
  const res = await apiFetch("/serverphp/kseb_enquiry.php?action=list");
  if (!res) throw new Error("KSEB Enquiry list: not logged in");
  let json;
  try {
    json = await res.json();
  } catch {
    throw new Error(`KSEB Enquiry list: invalid response (HTTP ${res.status})`);
  }
  if (!json.success) throw new Error(json.message || "Could not load KSEB enquiries");
  return Array.isArray(json.data) ? json.data : [];
}

const hasQuotation = (r) =>
  hasValue(r.quotation_pdf) ||
  (Array.isArray(r.quotations) && r.quotations.some((q) => q && q.path));

// true when the enquiry belongs to this person: same login (uid) or the
// same "First Last" name saved as Added By.
const isMine = (r, uid, name) => {
  const rowUid = (r.added_by_uid || "").toString().trim();
  if (uid && rowUid === uid) return true;
  return !!name && nameKey(r.added_by) === name;
};

// Enquiries added in the period (for the "loaded" note on the page).
export const enquiriesInPeriod = (enquiries, from, to) =>
  enquiries.filter((r) => {
    const d = dayKey(r.created_at);
    return d && d >= from && d <= to;
  });

// One person's enquiry funnel. uid may be "" (people without a user record).
export function ksebEnquiryFunnelFor(enquiries, uid, name, from, to, poInvoices = {}, skipPoKeys = new Set()) {
  const me = nameKey(name);
  if (!uid && !me) return { ...EMPTY_FUNNEL, conversions: [], poPending: [] };

  const mine = enquiries.filter((r) => {
    const d = dayKey(r.created_at);
    return d && d >= from && d <= to && isMine(r, uid, me);
  });

  let quoted = 0;
  let lastAdded = "";
  const orders = [];

  mine.forEach((r) => {
    const d = dayKey(r.created_at);
    if (d > lastAdded) lastAdded = d;
    const poNo = hasValue(r.po_number) ? r.po_number.toString().trim() : "";
    const imprest = !poNo && Number(r.is_imprest) === 1;
    if (hasQuotation(r) || poNo || imprest) quoted += 1;
    if (!poNo && !imprest) return;
    if (poNo && skipPoKeys.has(poKeyOf(poNo))) return; // already counted in KSEB Call History
    if (
      imprest &&
      hasValue(r.imprest_invoice_no) &&
      r.imprest_invoice_no
        .toString()
        .split(/[,;\n]+/)
        .some((x) => invoiceKeyOf(x) && skipPoKeys.has(`inv:${invoiceKeyOf(x)}`))
    ) {
      return; // same Imprest invoice already counted in KSEB Call History
    }

    const po = poNo ? poInvoices[poKeyOf(poNo)] : null;
    const typedInvoice = imprest
      ? (hasValue(r.imprest_invoice_no) ? r.imprest_invoice_no.toString().trim() : "")
      : hasValue(r.po_invoice_number)
      ? r.po_invoice_number.toString().trim()
      : "";
    const invoices = po?.invoices?.length
      ? po.invoices.map((x) => x.invoice_no)
      : typedInvoice
      ? [typedInvoice]
      : [];
    orders.push({
      id: `enq-${r.id}`,
      date: d,
      name: r.area_name || "-",
      place: r.area_type || "-",
      type: imprest ? "Imprest" : "PO Received",
      po_no: poNo,
      po_date: dayKey(r.po_date),
      quotation_no: hasValue(r.quotation_no) ? r.quotation_no : "",
      quotation_amount: 0,
      invoices,
      invoice_date:
        (po?.invoices || []).map((x) => x.invoice_date).filter(Boolean).sort()[0] ||
        dayKey(imprest ? r.imprest_invoice_date || r.imprest_date : r.po_invoice_date),
      is_billed: invoices.length > 0,
      billed_value: imprest
        ? Number(r.imprest_invoice_amount) || 0
        : po?.billed || Number(r.po_invoice_amount) || 0,
    });
  });

  orders.sort((a, b) => b.date.localeCompare(a.date));
  const conversions = orders.filter((o) => o.is_billed);
  const poPending = orders.filter((o) => !o.is_billed);

  return {
    calls: 0,
    leads_called: 0,
    enquiries: mine.length,
    quoted,
    billed: conversions.length,
    // No calls on the KSEB Enquiry page: not part of converted ÷ unique calls
    converted_leads: 0,
    billed_value: conversions.reduce((t, c) => t + c.billed_value, 0),
    last_call: "",
    last_enquiry: lastAdded,
    conversions,
    poPending,
  };
}

// Names saved on enquiries that no user matched (old or renamed staff).
export function unmatchedEnquiryNames(enquiries, users, from, to) {
  const uids = new Set(users.map((u) => u.id));
  const names = new Set(
    users.map((u) => nameKey(`${u.firstName || ""} ${u.lastName || ""}`)).filter(Boolean)
  );
  const out = {};
  enquiries.forEach((r) => {
    const d = dayKey(r.created_at);
    if (!d || d < from || d > to) return;
    const uid = (r.added_by_uid || "").toString().trim();
    if (uid && uids.has(uid)) return;
    const k = nameKey(r.added_by);
    if (!k || names.has(k)) return;
    out[k] = out[k] || r.added_by.toString().trim();
  });
  return out;
}

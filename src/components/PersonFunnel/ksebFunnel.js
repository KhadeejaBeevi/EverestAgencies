import { apiFetch } from "../../api/apiClient";
import { EMPTY_FUNNEL, nameKey } from "./personFunnel";

// KSEB users: Calls -> Enquiry -> Quotation -> Converted from the KSEB call
// history (get_all_calls.php), with the same stage rules as Call History.
//   Calls     = calls the person saved in the period
//   Enquiry   = leads they called with an enquiry stage, or later stage
//   Quotation = leads with a quotation stage or quotation number
//   Converted = leads with PO Received / Impress Money whose PO is billed
//               on the KSEB Invoices page (billed value = invoice amount).
//               Impress Money has no PO: its invoice number is read from the
//               call's remarks ("invoice no : EV/26-27/BB11149").
//               A PO not billed yet is listed in poPending, not converted.
// Each sale uses the quotation / PO of its own order: the quotation saved
// on or before the sale, the PO from then on (not an older order's PO).
// Calls are matched by "First Last" name, as saved by Call Entry.

const norm = (v) => (v ?? "").toString().trim().toLowerCase();

// The server sends "-" for empty fields.
export const hasValue = (v) => {
  const t = (v ?? "").toString().trim();
  return t !== "" && t !== "-";
};

const ENQUIRY = new Set(["new enquiry", "rate enquiry", "interested", "negotiation"]);
const QUOTATION = new Set(["quotation", "quotation sent", "quotation requested", "quotation notice"]);
const PO = new Set(["po", "po received"]);
const IMPRESS = new Set(["impress money"]);

const isSale = (s) => PO.has(norm(s)) || IMPRESS.has(norm(s));
const isQuotation = (c) => QUOTATION.has(norm(c.status)) || hasValue(c.quotation_no);
const isEnquiry = (c) => ENQUIRY.has(norm(c.status)) || isQuotation(c) || isSale(c.status);

const dayKey = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((v ?? "").toString().trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
};

export async function fetchKsebCalls() {
  const res = await apiFetch("/serverphp/get_all_calls.php");
  const json = await res.json();
  if (json.status !== "success") throw new Error(json.message || "Could not load KSEB calls");
  return Array.isArray(json.data) ? json.data : [];
}

// PO number as the KSEB Invoices page matches it: without the
// "dt 24-5-24" part and spaces, and only when it has a digit.
export const poKeyOf = (value) => {
  let text = String(value || "").toLowerCase();
  text = text.split(/[\s,.(]*\b(?:dt|dtd|dated|date)\b/)[0];
  text = text.replace(/\s+/g, "").replace(/[.,;:/-]+$/, "");
  return /\d/.test(text) ? text : "";
};

// Invoice number compared on letters and digits only:
// "EV/26-27/BB11149" = "ev 26-27 bb11149" = "EV/26-27BB11149"
export const invoiceKeyOf = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Invoice numbers typed in a call's remarks, e.g. "invoice no : EV/26-27BB11149"
const INVOICE_IN_TEXT = /\bEV\s*[/-]?\s*\d{2}\s*-\s*\d{2}\s*[/-]?\s*[A-Z]{1,3}\s*\d{3,}/gi;
const invoicesInText = (text) => (String(text || "").match(INVOICE_IN_TEXT) || []).map(invoiceKeyOf);

// PO key -> { invoices: [{ invoice_no, invoice_date, amount }], billed }
// from the KSEB Invoices page's list (kseb_payment.php): a PO is billed
// when it has invoices there, and the billed value is their amount.
// The funnel still works without it.
export async function fetchPoInvoices() {
  try {
    const res = await apiFetch("/serverphp/kseb_payment.php", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const json = await res.json();
    const list = Array.isArray(json) ? json : json?.data;
    const map = {};
    // Every invoice by its number (also invoices without a PO, e.g. Impress Money)
    const byInvoice = {};
    Object.defineProperty(map, "byInvoice", { value: byInvoice, enumerable: false });
    (Array.isArray(list) ? list : []).forEach((row) => {
      if (hasValue(row?.invoice_no)) {
        const ik = invoiceKeyOf(row.invoice_no);
        if (ik && !byInvoice[ik]) {
          byInvoice[ik] = {
            invoice_no: row.invoice_no.toString().trim(),
            invoice_date: dayKey(row.invoice_date),
            amount: Number(row.invoice_amount) || 0,
          };
        }
      }
      const k = poKeyOf(row?.order_no);
      if (!k || !hasValue(row?.invoice_no)) return;
      if (!map[k]) map[k] = { invoices: [], billed: 0 };
      const inv = row.invoice_no.toString().trim();
      if (map[k].invoices.some((x) => x.invoice_no === inv)) return;
      const amount = Number(row.invoice_amount) || 0;
      map[k].invoices.push({ invoice_no: inv, invoice_date: dayKey(row.invoice_date), amount });
      map[k].billed += amount;
    });
    return map;
  } catch (err) {
    console.error("KSEB INVOICES FETCH ERROR:", err);
    return {};
  }
}

// PO key -> PO amount from the PO Details page (get_po.php), for the expected
// value of a PO not billed yet. The funnel still works without it.
export async function fetchPoAmounts() {
  try {
    const res = await apiFetch("/serverphp/get_po.php");
    const list = await res.json();
    const map = {};
    (Array.isArray(list) ? list : []).forEach((row) => {
      const k = poKeyOf(row?.po_number);
      const amount = Number(row?.po_amount) || 0;
      if (k && amount && !map[k]) map[k] = amount;
    });
    return map;
  } catch (err) {
    console.error("PO AMOUNTS FETCH ERROR:", err);
    return {};
  }
}

// Expected value of an order not billed yet, only once its PO has arrived:
// PO amount (PO Details), else the quotation amount. No PO yet = nothing expected.
export const expectedValueOf = (row, poAmounts = {}) =>
  row.po_no ? poAmounts[poKeyOf(row.po_no)] || Number(row.quotation_amount) || 0 : 0;

// One person's funnel + conversion list from all KSEB calls.
export function ksebFunnelFor(allCalls, name, from, to, poInvoices = {}) {
  const me = nameKey(name);
  if (!me) return { ...EMPTY_FUNNEL, conversions: [], poPending: [], uniqueCalls: [] };

  // Every call of a lead (anyone's), to find its quotation details.
  const byLead = {};
  allCalls.forEach((c) => {
    (byLead[c.kseb_id] ||= []).push(c);
  });

  const mine = allCalls.filter((c) => {
    const d = dayKey(c.call_date);
    return nameKey(c.telecaller_name) === me && d && d >= from && d <= to;
  });

  const leads = new Set();
  const enquiries = new Set();
  const quoted = new Set();
  const sales = {};
  const touch = {}; // lead -> unique calls list row
  let lastCall = "";

  mine.forEach((c) => {
    const d = dayKey(c.call_date);
    if (d > lastCall) lastCall = d;
    leads.add(c.kseb_id);
    const t = (touch[c.kseb_id] ||= {
      kseb_id: c.kseb_id,
      party: hasValue(c.NAME) ? c.NAME : [c.PLACE, c.AREA].filter(hasValue).join(", ") || `Lead #${c.kseb_id}`,
      calls: 0,
      first_call: d,
      last_call: d,
      last_status: "",
    });
    t.calls += 1;
    if (d < t.first_call) t.first_call = d;
    if (d >= t.last_call) {
      t.last_call = d;
      if (hasValue(c.status)) t.last_status = c.status;
    }
    if (isEnquiry(c)) enquiries.add(c.kseb_id);
    if (isQuotation(c)) quoted.add(c.kseb_id);
    if (isSale(c.status)) {
      const prev = sales[c.kseb_id];
      if (!prev || d < dayKey(prev.call_date)) sales[c.kseb_id] = c;
    }
  });

  const sales_rows = Object.values(sales)
    .map((c) => {
      const saleDay = dayKey(c.call_date);
      const history = (byLead[c.kseb_id] || [])
        .slice()
        .sort((a, b) => dayKey(b.call_date).localeCompare(dayKey(a.call_date)));
      // Quotation of this order: the latest one saved on or before the sale
      const quote =
        history.find((h) => hasValue(h.quotation_no) && dayKey(h.call_date) <= saleDay) ||
        history.find((h) => hasValue(h.quotation_no)) ||
        {};
      // PO of this order: on the sale call, or saved from this order's quotation on
      // (an older order's PO on the same lead is not used)
      const orderStart = dayKey(quote.call_date) && dayKey(quote.call_date) <= saleDay ? dayKey(quote.call_date) : saleDay;
      const poCall = hasValue(c.po_no)
        ? c
        : history.find((h) => hasValue(h.po_no) && dayKey(h.call_date) >= orderStart) || {};
      const poNo = hasValue(poCall.po_no) ? poCall.po_no.toString().trim() : "";
      const po = poNo ? poInvoices[poKeyOf(poNo)] : null;
      const quotationAmount = hasValue(quote.quotation_amount) ? Number(quote.quotation_amount) || 0 : 0;

      // No PO (Impress Money): invoice number typed in the remarks of this order's calls
      const typedInvoices = [];
      const typedKeys = new Set(); // every invoice number written, found on KSEB Invoices or not
      if (!poNo) {
        history
          .filter((h) => dayKey(h.call_date) >= orderStart)
          .forEach((h) => invoicesInText(h.remarks).forEach((k) => typedKeys.add(k)));
      }
      if (!po?.invoices?.length) {
        const byInvoice = poInvoices.byInvoice || {};
        history
          .filter((h) => dayKey(h.call_date) >= orderStart)
          .forEach((h) =>
            invoicesInText(h.remarks).forEach((k) => {
              if (byInvoice[k] && !typedInvoices.some((x) => x.invoice_no === byInvoice[k].invoice_no)) {
                typedInvoices.push(byInvoice[k]);
              }
            })
          );
      }
      const invoiceList = po?.invoices?.length ? po.invoices : typedInvoices;
      return {
        id: c.id,
        kseb_id: c.kseb_id,
        date: dayKey(c.call_date),
        name: hasValue(c.NAME) ? c.NAME : "-",
        place: [c.PLACE, c.AREA].filter(hasValue).join(", ") || "-",
        // A PO number on the lead means it is a PO order, even when a call was
        // saved as "Impress Money"; Impress Money only without a PO.
        type: !poNo && IMPRESS.has(norm(c.status)) ? "Impress Money" : "PO Received",
        po_no: poNo,
        // Invoice numbers written in the remarks (to match the same order on KSEB Enquiry)
        typed_invoice_keys: [...typedKeys],
        po_date: hasValue(poCall.po_date) ? dayKey(poCall.po_date) : "",
        quotation_no: hasValue(quote.quotation_no) ? quote.quotation_no : "",
        quotation_amount: quotationAmount,
        invoices: invoiceList.map((x) => x.invoice_no),
        invoice_date: invoiceList.map((x) => x.invoice_date).filter(Boolean).sort()[0] || "",
        is_billed: invoiceList.length > 0,
        // Billed value = invoice amount on the KSEB Invoices page.
        billed_value: po?.invoices?.length ? po.billed || 0 : typedInvoices.reduce((t, x) => t + x.amount, 0),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  // Converted only once the PO is billed on the KSEB Invoices page.
  const conversions = sales_rows.filter((r) => r.is_billed);
  const poPending = sales_rows.filter((r) => !r.is_billed);

  const convertedLeads = new Set(conversions.map((r) => r.kseb_id));
  const uniqueCalls = Object.values(touch).map((t) => ({
    ...t,
    module: "KSEB Call History",
    converted: convertedLeads.has(t.kseb_id),
  }));

  return {
    calls: mine.length,
    leads_called: leads.size,
    converted_leads: convertedLeads.size,
    uniqueCalls,
    enquiries: enquiries.size,
    quoted: quoted.size,
    billed: conversions.length,
    billed_value: conversions.reduce((t, c) => t + c.billed_value, 0),
    poPending,
    last_call: lastCall,
    conversions,
  };
}

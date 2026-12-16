import React, { useEffect, useState } from "react";
import { apiFetch } from "../../api/apiClient";
import {
  getQuotationPdfBlob,
  getQuotationPdfFileName,
} from "../../components/SalesOrder/QuotationWise/QuotationPdf.jsx";
import {
  authHeaders,
  formatAmount,
  formatDate,
  getQuotationNo,
  getQuotationTotalWithGst,
  getWhatsappCustomerName,
  getWhatsappMobile,
  openWhatsappChat,
  saveBlob,
} from "../../components/SalesOrder/QuotationWise/quotationUtils";
import WhatsappApiSender from "../../components/SalesOrder/QuotationWise/WhatsappApiSender.jsx";

const API = "/serverphp";

// Party phone numbers, best WhatsApp candidate first.
export const getPartyPhones = (party) =>
  [
    party?.mobile,
    party?.owner_phone,
    party?.purchase_contact_phone,
    party?.payment_contact_phone,
    party?.ledger_phone,
  ]
    .map((value) => String(value || "").trim())
    .filter((value) => getWhatsappMobile(value).length >= 12);

const DEFAULT_TEMPLATE = {
  id: "",
  name: "Default message",
  message:
    "Dear {{customer_name}},\n\nThank you for your enquiry. Please find attached our quotation {{quotation_no}} dated {{quotation_date}} for Rs. {{quotation_amount}}.\n\nRegards,\nEverest Agencies",
};

// Shows the quotation (from salesdata, via quotation_wise.php) for a Lead Gen
// party, saves its number on the party and sends the PDF on WhatsApp.
// Records a quotation sent to a Lead Gen party (party_quotations.php),
// so the party popup can show how many quotations were sent.
const logPartyQuotationSend = async (partyId, row, mobile, sendMode, pdfAttached) => {
  const headers = await authHeaders();
  const res = await apiFetch(`${API}/party_quotations.php`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({
      action: "log",
      party_id: partyId,
      quotation_no: getQuotationNo(row),
      quotation_amount: getQuotationTotalWithGst(row),
      mobile,
      send_mode: sendMode,
      pdf_attached: pdfAttached ? 1 : 0,
    }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || "Log failed");
};

export default function PartyQuotationModal({ party, onClose, onSaved, onSent }) {
  const [quotationNo, setQuotationNo] = useState(
    String(party?.quotation_no || "").trim()
  );
  const [quotation, setQuotation] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedNo, setSavedNo] = useState(
    String(party?.quotation_no || "").trim()
  );

  const [pdfBlob, setPdfBlob] = useState(null);
  const [pdfError, setPdfError] = useState("");

  const [templates, setTemplates] = useState([DEFAULT_TEMPLATE]);
  const [templateId, setTemplateId] = useState("");
  const [message, setMessage] = useState("");

  const partyPhones = getPartyPhones(party);
  const [phone, setPhone] = useState(partyPhones[0] || "");
  const [notice, setNotice] = useState("");
  // "app": WhatsApp app/desktop (attach PDF by hand)
  // "api": WhatsApp Cloud API (sends the PDF automatically)
  const [sendMode, setSendMode] = useState("app");

  // ------------------------------------------------------------
  // Load shared WhatsApp templates (same as Quotation Wise page)
  // ------------------------------------------------------------
  useEffect(() => {
    apiFetch(`${API}/whatsapp_templates.php`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "list" }),
    })
      .then((res) => res.json())
      .then((result) => {
        const list = Array.isArray(result?.data) ? result.data : [];
        if (list.length) setTemplates([DEFAULT_TEMPLATE, ...list]);
      })
      .catch((err) => console.error("WhatsApp template fetch error:", err));
  }, []);

  // ------------------------------------------------------------
  // Fetch the quotation from salesdata
  // ------------------------------------------------------------
  const fetchQuotation = async (number) => {
    const no = String(number || "").trim();
    setQuotation(null);
    setPdfBlob(null);
    setPdfError("");
    setError("");
    if (!no) return;

    setLoading(true);
    try {
      const res = await apiFetch(`${API}/quotation_wise.php`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quotation_no: no }),
      });
      const result = await res.json();
      const rows = Array.isArray(result?.data) ? result.data : [];
      const row =
        rows.find(
          (r) => getQuotationNo(r).toLowerCase() === no.toLowerCase()
        ) || rows[0];

      if (!row) {
        setError(`Quotation "${no}" was not found in sales data.`);
        return;
      }

      setQuotation(row);
      // The quotation's own number is a fallback when the party has none.
      if (!partyPhones.length && getWhatsappMobile(row.walkin_cust_no)) {
        setPhone(String(row.walkin_cust_no).trim());
      }

      // Build the PDF now, so the Send click can download it straight away.
      getQuotationPdfBlob(row)
        .then(setPdfBlob)
        .catch((err) => {
          console.error("Quotation PDF error:", err);
          setPdfError(err?.message || "Unable to create the quotation PDF.");
        });
    } catch (err) {
      console.error("Quotation fetch error:", err);
      setError(err.message || "Unable to load the quotation.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (savedNo) fetchQuotation(savedNo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------------
  // Message from the selected template
  // ------------------------------------------------------------
  const getFields = (row) => ({
    customer_name: quotation
      ? getWhatsappCustomerName(row)
      : party?.party_ledger_name || "Customer",
    quotation_no: getQuotationNo(row),
    quotation_amount: formatAmount(getQuotationTotalWithGst(row)),
    quotation_date: formatDate(row?.date || ""),
    sales_order_no: String(row?.order_no || "").trim(),
    mobile: phone,
    sales_person: String(row?.assigned_to || row?.entered_by || "").trim(),
    invoice_no: String(row?.invoice_no || "").trim(),
    enquiry_no: String(row?.enquiry_no || "").trim(),
  });

  const getLogFields = (row) => ({
    quotation_no: getQuotationNo(row || {}),
    order_no: String(row?.order_no || "").trim(),
    party_name:
      String(row?.party_name || "").trim() || party?.party_ledger_name || "",
    customer_name: party?.party_ledger_name || "",
    quotation_amount: row ? getQuotationTotalWithGst(row) : null,
  });

  useEffect(() => {
    const template =
      templates.find((t) => t.id === templateId) || DEFAULT_TEMPLATE;
    const replacements = getFields(quotation || {});
    setMessage(
      String(template.message || "").replace(
        /{{\s*([a-zA-Z0-9_]+)\s*}}/g,
        (match, key) =>
          Object.prototype.hasOwnProperty.call(replacements, key)
            ? replacements[key]
            : match
      )
    );
  }, [templateId, templates, quotation, phone, party]);

  // ------------------------------------------------------------
  // Save the quotation number on the party
  // ------------------------------------------------------------
  const saveQuotationNo = async () => {
    const no = quotationNo.trim();
    setSaving(true);
    try {
      const res = await apiFetch(`${API}/save_party_quotation.php`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: party.id, quotation_no: no }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.message || "Save failed");
      setSavedNo(no);
      onSaved?.(party.id, no);
      setNotice(no ? "Quotation number saved." : "Quotation number removed.");
      if (no && getQuotationNo(quotation || {}) !== no) fetchQuotation(no);
    } catch (err) {
      alert("Could not save quotation number: " + err.message);
    } finally {
      setSaving(false);
    }
  };

  // ------------------------------------------------------------
  // Send on WhatsApp: download PDF, open chat with message, log it
  // ------------------------------------------------------------
  const sendOnWhatsapp = (withPdf = true) => {
    const number = getWhatsappMobile(phone);
    if (!number) {
      alert("Please enter a valid mobile number.");
      return;
    }

    if (withPdf && pdfBlob) {
      saveBlob(pdfBlob, getQuotationPdfFileName(quotation));
    }
    openWhatsappChat(number, message);

    // Only a quotation that was attached counts as a quotation sent.
    if (withPdf && pdfBlob && quotation) {
      logPartyQuotationSend(party.id, quotation, number, "app", true)
        .then(() => onSent?.())
        .catch((err) => console.error("Party quotation log error:", err));
    }
    setNotice(
      withPdf && pdfBlob
        ? "PDF downloaded. In WhatsApp, attach it (📎 → Document) and press Send."
        : "WhatsApp opened."
    );

    const template = templates.find((t) => t.id === templateId);
    authHeaders()
      .then((headers) =>
        apiFetch(`${API}/whatsapp_send_log.php`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({
            action: "log",
            ...getLogFields(quotation),
            mobile: number,
            send_type: "lead",
            template_id: template?.id || "",
            template_name: template?.name || DEFAULT_TEMPLATE.name,
            message,
            pdf_attached: withPdf && pdfBlob ? 1 : 0,
          }),
        })
      )
      .catch((err) => console.error("WhatsApp log save error:", err));
  };

  const items = Array.isArray(quotation?.items) ? quotation.items : [];
  const dirty = quotationNo.trim() !== savedNo;

  return (
    <div className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/40 p-2">
      <div className="bg-white rounded-lg shadow-xl w-full max-w-3xl max-h-[92vh] overflow-y-auto">
        {/* HEADER */}
        <div className="flex items-center justify-between px-4 py-3 border-b bg-green-50 sticky top-0">
          <div>
            <h2 className="font-bold text-base sm:text-lg text-gray-800">
              📄 Quotation
            </h2>
            <div className="text-xs sm:text-sm text-gray-600">
              {party?.party_ledger_name}
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-black text-xl px-2"
            title="Close"
          >
            ✕
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* QUOTATION NUMBER */}
          <div>
            <label className="text-sm font-medium text-gray-700 block mb-1">
              Quotation Number
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={quotationNo}
                onChange={(e) => setQuotationNo(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") fetchQuotation(quotationNo);
                }}
                placeholder="Enter quotation number"
                className="flex-1 border border-gray-300 rounded px-3 py-2 text-sm"
              />
              <button
                onClick={() => fetchQuotation(quotationNo)}
                disabled={!quotationNo.trim() || loading}
                className="px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white rounded"
              >
                {loading ? "Loading..." : "🔍 Fetch"}
              </button>
              <button
                onClick={saveQuotationNo}
                disabled={!dirty || saving}
                className="px-4 py-2 text-sm font-medium bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white rounded"
              >
                {saving ? "Saving..." : "💾 Save to Party"}
              </button>
            </div>
            {error && (
              <div className="mt-2 text-sm text-red-600">{error}</div>
            )}
          </div>

          {/* QUOTATION DETAILS */}
          {quotation && (
            <div className="border rounded">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 p-3 text-xs sm:text-sm bg-gray-50">
                <div>
                  <b>Quotation No:</b> {getQuotationNo(quotation)}
                </div>
                <div>
                  <b>Date:</b> {formatDate(quotation.date)}
                </div>
                <div>
                  <b>Party:</b> {quotation.party_name}
                </div>
                {quotation.mailing_name && (
                  <div>
                    <b>Mailing Name:</b> {quotation.mailing_name}
                  </div>
                )}
                {quotation.walkin_cust_no && (
                  <div>
                    <b>Mobile:</b> {quotation.walkin_cust_no}
                  </div>
                )}
                {(quotation.assigned_to || quotation.entered_by) && (
                  <div>
                    <b>Sales Person:</b>{" "}
                    {quotation.assigned_to || quotation.entered_by}
                  </div>
                )}
                {quotation.invoice_no && (
                  <div>
                    <b>Invoice:</b> {quotation.invoice_no}
                  </div>
                )}
                <div className="font-semibold text-green-700">
                  <b>Total (with GST):</b> ₹
                  {formatAmount(getQuotationTotalWithGst(quotation))}
                </div>
              </div>

              {items.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse min-w-[520px]">
                    <thead className="bg-blue-50">
                      <tr>
                        <th className="border p-1">#</th>
                        <th className="border p-1 text-left">Item</th>
                        <th className="border p-1 text-right">Qty</th>
                        <th className="border p-1 text-right">Rate</th>
                        <th className="border p-1 text-center">GST %</th>
                        <th className="border p-1 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, idx) => (
                        <tr key={idx}>
                          <td className="border p-1 text-center">{idx + 1}</td>
                          <td className="border p-1">
                            {item.item_name || item.description || ""}
                          </td>
                          <td className="border p-1 text-right">
                            {item.quantity_text || item.quantity || ""}
                          </td>
                          <td className="border p-1 text-right">
                            {formatAmount(item.rate)}
                          </td>
                          <td className="border p-1 text-center">
                            {item.gst_rate ?? ""}
                          </td>
                          <td className="border p-1 text-right">
                            {formatAmount(item.value)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="px-3 py-2 text-xs">
                {pdfError ? (
                  <span className="text-red-600">
                    ❌ PDF failed: {pdfError}
                  </span>
                ) : pdfBlob ? (
                  <span className="text-green-700 font-semibold">
                    📄 Quotation PDF ready
                  </span>
                ) : (
                  <span className="text-amber-700">
                    ⏳ Preparing quotation PDF...
                  </span>
                )}
                {pdfBlob && (
                  <button
                    onClick={() =>
                      saveBlob(pdfBlob, getQuotationPdfFileName(quotation))
                    }
                    className="ml-3 text-blue-600 hover:underline"
                  >
                    Download only
                  </button>
                )}
              </div>
            </div>
          )}

          {/* WHATSAPP */}
          <div className="border rounded p-3 space-y-2">
            <div className="font-semibold text-sm text-gray-800">
              🟢 Send on WhatsApp
            </div>

            <div className="flex border border-[#25D366] rounded overflow-hidden">
              {[
                ["app", "WhatsApp App (manual)"],
                ["api", "WhatsApp API (automatic)"],
              ].map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setSendMode(mode)}
                  className={`flex-1 py-2 text-xs sm:text-sm font-bold ${
                    sendMode === mode
                      ? "bg-[#25D366] text-white"
                      : "bg-white text-[#075e54]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <div className="flex-1">
                <label className="text-xs font-medium text-gray-700 block mb-1">
                  Mobile
                </label>
                <input
                  type="text"
                  list="party-quotation-phones"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Mobile number"
                  className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
                />
                <datalist id="party-quotation-phones">
                  {[...new Set([...partyPhones, quotation?.walkin_cust_no])]
                    .filter(Boolean)
                    .map((p) => (
                      <option key={p} value={p} />
                    ))}
                </datalist>
              </div>
              {sendMode === "app" && (
              <div className="flex-1">
                <label className="text-xs font-medium text-gray-700 block mb-1">
                  Template
                </label>
                <select
                  value={templateId}
                  onChange={(e) => setTemplateId(e.target.value)}
                  className="w-full border border-gray-300 rounded px-2 py-2 text-sm"
                >
                  {templates.map((t) => (
                    <option key={t.id || "default"} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              )}
            </div>

            {sendMode === "api" ? (
              quotation ? (
                getWhatsappMobile(phone) ? (
                  <WhatsappApiSender
                    key={`${getQuotationNo(quotation)}|${phone}`}
                    rows={[quotation]}
                    getFields={getFields}
                    getMobile={() => getWhatsappMobile(phone)}
                    getCustomerName={() =>
                      getWhatsappCustomerName(quotation)
                    }
                    getLogFields={getLogFields}
                    getPdfBlob={getQuotationPdfBlob}
                    getPdfFileName={getQuotationPdfFileName}
                    onClose={onClose}
                    onFinished={(sent) => {
                      const list = Array.isArray(sent) ? sent : [];
                      Promise.all(
                        list.map(({ row, pdfAttached }) =>
                          logPartyQuotationSend(
                            party.id,
                            row,
                            getWhatsappMobile(phone),
                            "api",
                            pdfAttached
                          )
                        )
                      )
                        .then(() => list.length && onSent?.())
                        .catch((err) =>
                          console.error("Party quotation log error:", err)
                        );
                    }}
                  />
                ) : (
                  <div className="text-sm text-red-600">
                    Enter a valid mobile number above.
                  </div>
                )
              ) : (
                <div className="text-sm text-gray-600">
                  Fetch a quotation first to send it through the WhatsApp API.
                </div>
              )
            ) : (
            <>

            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={5}
              className="w-full border border-gray-300 rounded px-3 py-2 text-sm"
            />

            {notice && (
              <div className="text-xs text-green-700">{notice}</div>
            )}

            <div className="flex flex-col sm:flex-row gap-2 justify-end">
              <button
                onClick={() => sendOnWhatsapp(false)}
                className="px-4 py-2 text-sm font-medium bg-gray-200 hover:bg-gray-300 text-gray-800 rounded"
              >
                Open WhatsApp (message only)
              </button>
              <button
                onClick={() => sendOnWhatsapp(true)}
                disabled={!pdfBlob}
                className="px-4 py-2 text-sm font-bold bg-[#25D366] hover:brightness-95 disabled:bg-gray-400 text-white rounded"
                title={
                  pdfBlob
                    ? "Downloads the PDF and opens the chat"
                    : "Fetch a quotation first"
                }
              >
                📄 Download PDF &amp; Open WhatsApp
              </button>
            </div>
            </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

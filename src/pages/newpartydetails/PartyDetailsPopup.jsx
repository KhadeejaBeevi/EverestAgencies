// Quotation details are commented out for now — uncomment the blocks marked
// "QUOTATION" (and restore the imports below) to bring them back.
import React, { useState } from "react";
// import React, { useCallback, useEffect, useState } from "react";
// import { createPortal } from "react-dom";
import EditPartyModal from "./EditNewPartyModal";
import NewNotesPanel from "./NewNotesPanel";
// import PartyQuotationModal from "./PartyQuotationModal";
// import { apiFetch } from "../../api/apiClient";
import {
  // formatAmount,
  // formatDateTime,
  getWhatsappMobile,
  openWhatsappChat,
} from "../../components/SalesOrder/QuotationWise/quotationUtils";

const WhatsappIcon = ({ size = 14 }) => (
  <svg viewBox="0 0 32 32" width={size} height={size} fill="currentColor" aria-hidden="true">
    <path d="M16.04 3C8.86 3 3.03 8.82 3.03 16c0 2.3.6 4.54 1.74 6.52L3 29l6.65-1.74A12.95 12.95 0 0 0 16.04 29C23.2 29 29.04 23.18 29.04 16S23.2 3 16.04 3zm0 23.62c-2 0-3.95-.54-5.66-1.55l-.4-.24-3.95 1.03 1.05-3.85-.26-.4a10.6 10.6 0 0 1-1.63-5.62c0-5.86 4.78-10.62 10.66-10.62 5.87 0 10.64 4.76 10.64 10.62 0 5.87-4.77 10.63-10.45 10.63zm5.84-7.95c-.32-.16-1.9-.94-2.2-1.04-.3-.11-.51-.16-.73.16-.21.32-.83 1.04-1.02 1.26-.19.21-.38.24-.7.08-.32-.16-1.35-.5-2.57-1.59-.95-.85-1.6-1.9-1.78-2.22-.19-.32-.02-.49.14-.65.14-.14.32-.38.48-.56.16-.19.21-.32.32-.54.1-.21.05-.4-.03-.56-.08-.16-.73-1.75-1-2.4-.26-.63-.53-.54-.73-.55h-.62c-.21 0-.56.08-.86.4-.3.32-1.13 1.1-1.13 2.69s1.16 3.12 1.32 3.33c.16.21 2.28 3.48 5.53 4.88.77.33 1.37.53 1.84.68.77.25 1.48.21 2.03.13.62-.09 1.9-.78 2.17-1.53.27-.75.27-1.4.19-1.53-.08-.13-.29-.21-.61-.37z" />
  </svg>
);

// Opens the WhatsApp chat (app on phones, WhatsApp Desktop on computers).
const openWhatsapp = (phone) => {
  const number = getWhatsappMobile(phone);
  if (number) openWhatsappChat(number);
};

// Phone number with a WhatsApp button beside it when it is a valid number.
const PhoneLine = ({ label, phone }) => (
  <p className="flex items-center gap-2 flex-wrap">
    <span>
      <strong>{label}:</strong> {phone}
    </span>
    {getWhatsappMobile(phone).length >= 12 && (
      <button
        type="button"
        onClick={() => openWhatsapp(phone)}
        className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#25D366] hover:brightness-95 text-white"
        title={`WhatsApp ${phone}`}
      >
        <WhatsappIcon />
      </button>
    )}
  </p>
);

export default function PartyDetailsPopup({ partyDetails, onClose, onShowNotes, refreshPartyList, onEditSave, onNoteSaved, onQuotationSaved }) {
  const [editingParty, setEditingParty] = useState(null);
  const [showNotesPopup, setShowNotesPopup] = useState(false);

  // QUOTATION: quotation of this party + every quotation sent to it on WhatsApp.
  // const [quotationNo, setQuotationNo] = useState(
  //   String(partyDetails?.quotation_no || "").trim()
  // );
  // const [quotationSends, setQuotationSends] = useState([]);
  // const [showQuotationModal, setShowQuotationModal] = useState(false);
  // const partyId = partyDetails?.id;
  //
  // useEffect(() => {
  //   setQuotationNo(String(partyDetails?.quotation_no || "").trim());
  // }, [partyId, partyDetails?.quotation_no]);
  //
  // const fetchQuotationSends = useCallback(async () => {
  //   if (!partyId) return;
  //   try {
  //     const res = await apiFetch("/serverphp/party_quotations.php", {
  //       method: "POST",
  //       headers: { "Content-Type": "application/json" },
  //       body: JSON.stringify({ action: "list", party_id: partyId }),
  //     });
  //     const data = await res.json();
  //     setQuotationSends(Array.isArray(data?.data) ? data.data : []);
  //   } catch (err) {
  //     console.error("Party quotation list error:", err);
  //   }
  // }, [partyId]);
  //
  // useEffect(() => {
  //   setQuotationSends([]);
  //   fetchQuotationSends();
  // }, [fetchQuotationSends]);

  if (!partyDetails) return null;

  const handleEditClick = () => {
    setEditingParty(partyDetails);
  };

  const handleModalClose = () => {
    setEditingParty(null);
  };

  const handleModalSave = (updatedParty) => {
    setEditingParty(null);

    if (onEditSave) {
      onEditSave(updatedParty); // ✅ Notify parent to mark it green & update state
    }

    refreshPartyList(); // Refresh latest data
    onClose(); // Close popup
  };


  const handleShowNotes = () => {
    setShowNotesPopup(true);
  };


  return (
    <div className="fixed top-20 right-4 w-80 p-4 bg-white shadow-lg border border-gray-300 rounded-lg z-50 max-h-[85vh] overflow-y-auto">
      <h3 className="text-lg font-bold mb-3 text-blue-800">
        {partyDetails.party_ledger_name}
      </h3>

      <div className="space-y-2 text-sm">
        <PhoneLine label="Mobile" phone={partyDetails.mobile} />
        <p><strong>Address:</strong> {partyDetails.address}</p>
        <p><strong>Email:</strong> {partyDetails.email}</p>
        <p><strong>Designation:</strong> {partyDetails.designation}</p>
        <p><strong>Designator Name:</strong> {partyDetails.designator_name}</p>
        <PhoneLine label="Ledger Phone" phone={partyDetails.ledger_phone} />

        <p><strong>Owner Name:</strong> {partyDetails.owner_name}</p>
        <PhoneLine label="Owner Phone" phone={partyDetails.owner_phone} />
        <p><strong>Payment Contact Person:</strong> {partyDetails.payment_contact_person}</p>
        <PhoneLine label="Payment Contact Phone" phone={partyDetails.payment_contact_phone} />
        <p><strong>Purchase Contact Person:</strong> {partyDetails.purchase_contact_person}</p>
        <PhoneLine label="Purchase Contact Phone" phone={partyDetails.purchase_contact_phone} />

        {/* ✅ New Fields */}
        <p><strong>Field Executive:</strong> {partyDetails.field_executive}</p>
        <p><strong>Requirement Type:</strong> {partyDetails.requirement_type}</p>
        <p><strong>Decision Maker:</strong> {partyDetails.decision_maker}</p>
        <p><strong>Source:</strong> {partyDetails.referred_by}</p>
      </div>

      {/* QUOTATION */}
      {/*
      <div className="mt-4 pt-3 border-t border-gray-200 text-sm space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span>
            <strong>Quotation No:</strong>{" "}
            {quotationNo || <span className="text-gray-400">Not added</span>}
          </span>
          <span
            className={`shrink-0 px-2 py-0.5 rounded-full text-xs font-semibold ${
              quotationSends.length
                ? "bg-green-100 text-green-800"
                : "bg-gray-100 text-gray-600"
            }`}
            title="Quotations sent on WhatsApp"
          >
            📤 Sent: {quotationSends.length}
          </span>
        </div>

        {quotationSends.length > 0 && (
          <ul className="max-h-36 overflow-y-auto border border-gray-200 rounded divide-y text-xs">
            {quotationSends.map((send) => (
              <li key={send.id} className="px-2 py-1">
                <div className="flex justify-between gap-2">
                  <span className="font-semibold text-gray-800 break-all">
                    {send.quotation_no}
                  </span>
                  {send.quotation_amount !== null && send.quotation_amount !== "" && (
                    <span className="shrink-0">₹{formatAmount(send.quotation_amount)}</span>
                  )}
                </div>
                <div className="text-gray-500">
                  {formatDateTime(send.created_at)}
                  {send.sent_by ? ` · ${send.sent_by}` : ""}
                  {" · "}
                  {send.send_mode === "api" ? "WhatsApp API" : "WhatsApp App"}
                </div>
              </li>
            ))}
          </ul>
        )}

        <button
          type="button"
          onClick={() => setShowQuotationModal(true)}
          className="w-full bg-green-600 hover:bg-green-700 text-white px-3 py-1.5 rounded font-medium"
        >
          📄 {quotationNo ? "Send Quotation PDF" : "Add Quotation & Send PDF"}
        </button>
      </div>
      */}

      <div className="flex flex-wrap gap-2 mt-4">

        <button className="bg-red-500 text-white px-3 py-1 rounded" onClick={onClose}>
          Close
        </button>
        <button
          className="bg-blue-600 text-white px-3 py-1 rounded"
          onClick={handleShowNotes}
        >
          Open Notes
        </button>
        <button
          className="bg-yellow-500 text-white px-3 py-1 rounded"
          onClick={handleEditClick}
        >
          Edit
        </button>
      </div>

      {/* Show modal if editing */}
      {editingParty && (
        <EditPartyModal
          party={editingParty}
          onClose={handleModalClose}
          onSave={handleModalSave}
        />
      )}

      {/* QUOTATION */}
      {/*
      {showQuotationModal &&
        createPortal(
          <PartyQuotationModal
            party={{ ...partyDetails, quotation_no: quotationNo }}
            onClose={() => setShowQuotationModal(false)}
            onSaved={(id, no) => {
              setQuotationNo(no);
              onQuotationSaved?.(id, no);
            }}
            onSent={fetchQuotationSends}
          />,
          document.body
        )}
      */}

      <NewNotesPanel
        partyId={partyDetails.id}
        partyLedger={partyDetails.party_ledger_name}
        showPopup={showNotesPopup}
        setShowPopup={setShowNotesPopup}
        onNoteSaved={onNoteSaved}
      />
    </div>
  );
}

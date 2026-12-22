import { useState, useEffect } from "react";
import { auth, db } from "../../components/firebase";
import { doc, getDoc } from "firebase/firestore";
import { apiFetch } from "../../api/apiClient";
import { captureCallEnquiry, callEnquiryMessage, CALL_ENQUIRY_PAGES } from "../../utils/captureCallEnquiry";

// yyyy-mm-dd in the user's local time (toISOString is UTC and can be a day off).
const localISO = (d) => {
  const pad = (v) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// Today + 1 month (31 Jan -> 28/29 Feb, not 2/3 Mar).
const oneMonthFromToday = () => {
  const d = new Date();
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + 1);
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, lastDay));
  return localISO(d);
};

// Ready-made notes for the "Quick note" dropdown.
const PRESET_NOTES = [
  "The call was not connected. Have shared the details via WhatsApp and also tried reaching out through WhatsApp.",
  "Not yet. Will update if anything comes up.",
  "Not interested, don't call any more.",
  "Compared to other options, rates are quite high, so not interested.",
  "Asked to share details in WhatsApp.",
];

// Notes a user saved to their own Quick note list. Kept in this browser
// (localStorage), one list per user name.
const savedNotesKey = (user) => `quickNotes:${user || "default"}`;

const loadSavedNotes = (user) => {
  try {
    const list = JSON.parse(localStorage.getItem(savedNotesKey(user)) || "[]");
    return Array.isArray(list) ? list.filter((t) => typeof t === "string") : [];
  } catch {
    return [];
  }
};

const storeSavedNotes = (user, list) => {
  try {
    localStorage.setItem(savedNotesKey(user), JSON.stringify(list));
  } catch (err) {
    console.error("Could not save quick notes:", err);
  }
};

const shortText = (text) =>
  text.length > 60 ? `${text.slice(0, 57)}...` : text;

// Statuses that ask for a reference number. The number is saved in the
// note text ("Quotation No: Q-123"), so no database change is needed.
const REF_FIELDS = {
  "Quotation Sent": { label: "Quotation No", required: false },
  "PO Received": { label: "PO No", required: true },
  Billed: { label: "Invoice No", required: true },
};

// Status badge / dropdown colours.
const STATUS_COLORS = {
  Closed: "bg-red-600",
  "Do Not Call": "bg-gray-600",
  "Call Later": "bg-orange-500",
  "Quotation Sent": "bg-teal-600",
  Neutral: "bg-yellow-600",
  "PO Received": "bg-indigo-600",
  Billed: "bg-emerald-700",
  "Sorry Call": "bg-purple-600",
  "Hidden Party": "bg-blue-800",
};

// Statuses that need a Next Follow Up date before saving.
const NEEDS_FOLLOW_UP = ["Open", "Quotation Sent", "Neutral"];

export default function NewNotesPanel({
  partyLedger,
  partyId,
  showPopup,
  setShowPopup,
  readOnly = false,
  onNoteSaved,
}) {
  const [notes, setNotes] = useState([]);
  const [username, setUsername] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(() =>
    new Date().toISOString().substring(0, 10)
  );
  const [followUpDate, setFollowUpDate] = useState("");
  const [followUpStatus, setFollowUpStatus] = useState("Open");
  const [enquired, setEnquired] = useState("No");
  const [refNo, setRefNo] = useState("");
  const [savedNotes, setSavedNotes] = useState([]);
  const [manageSaved, setManageSaved] = useState(false);

  // Load this user's saved quick notes once the name is known.
  useEffect(() => {
    setSavedNotes(loadSavedNotes(username));
  }, [username]);

  const updateSavedNotes = (list) => {
    setSavedNotes(list);
    storeSavedNotes(username, list);
  };

  const saveCurrentNote = () => {
    const text = note.trim();
    if (!text) {
      alert("Type a note first, then save it to Quick notes.");
      return;
    }
    const all = [...PRESET_NOTES, ...savedNotes].map((t) => t.toLowerCase());
    if (all.includes(text.toLowerCase())) {
      alert("This note is already in Quick notes.");
      return;
    }
    updateSavedNotes([...savedNotes, text]);
  };

  const removeSavedNote = (index) => {
    if (!window.confirm("Remove this note from Quick notes?")) return;
    updateSavedNotes(savedNotes.filter((_, i) => i !== index));
  };
  const refField = REF_FIELDS[followUpStatus];

  // 🎨 Dropdown color logic
  const statusClass = STATUS_COLORS[followUpStatus] || "bg-green-600";

  // ✅ Fetch username from Firestore
  useEffect(() => {
    if (!readOnly) {
      auth.onAuthStateChanged(async (user) => {
        if (user) {
          const docRef = doc(db, "Users", user.uid);
          const snap = await getDoc(docRef);
          if (snap.exists()) {
            setUsername(snap.data().firstName || "User");
          }
        }
      });
    }
  }, [readOnly]);

  // ✅ Fetch notes for selected party (latest first)
  const fetchNotes = () => {
    apiFetch("/serverphp/get_notes.php")
      .then((res) => res.json())
      .then((allNotes) => {
        const filtered = allNotes
          .filter((n) => n.partyLedger === partyLedger)
          .sort((a, b) => {
            const dateA = new Date(a.date || 0).getTime();
            const dateB = new Date(b.date || 0).getTime();
            return dateB - dateA;
          });

        setNotes(filtered);
      })
      .catch((err) => console.error("Error fetching notes:", err));
  };

  useEffect(() => {
    if (showPopup && partyLedger) {
      fetchNotes();
    }
  }, [showPopup, partyLedger]);

  // Statuses that skip the note form and go to their own list
  const SPECIAL_STATUSES = ["Do Not Call", "Call Later", "Sorry Call", "Hidden Party"];

  // What still has to be filled in before a normal note can be saved.
  // Next Follow Up is needed for Open, Quotation Sent and Neutral.
  const missingFields = SPECIAL_STATUSES.includes(followUpStatus)
    ? []
    : [
        !note.trim() && "a note",
        NEEDS_FOLLOW_UP.includes(followUpStatus) && !followUpDate.trim() && "the Next Follow Up date",
        refField?.required && !refNo.trim() && `the ${refField.label}`,
      ].filter(Boolean);

  // ✅ Save note handler
  const handleSave = () => {
    if (!partyLedger) return;

    console.log("📝 Saving note for:", partyLedger, "Status:", followUpStatus);

    // Handle special categories
    if (
      ["Do Not Call", "Call Later", "Sorry Call", "Hidden Party"].includes(
        followUpStatus
      )
    ) {
      const endpoint =
        followUpStatus === "Do Not Call"
          ? "/serverphp/add_donotcall.php"
          : followUpStatus === "Call Later"
            ? "/serverphp/add_calllater.php"
            : followUpStatus === "Sorry Call"
              ? "/serverphp/add_sorrycall.php"
              : "/serverphp/hide_partyNL.php";

      apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ partyLedger, note }),
      })
        .then((res) => res.json())
        .then(async (data) => {
          if (data.success) {
            await updateNoteStatusInDB(partyLedger);

            console.log("🎯 Calling onNoteSaved with:", partyLedger, followUpStatus);

            if (onNoteSaved) {
              onNoteSaved(partyId ?? partyLedger, followUpStatus);
            } else {
              console.log("❌ onNoteSaved callback is undefined!");
            }

            fetchNotes();

            setNote("");
            setFollowUpDate("");
            setFollowUpStatus("Open");
            setShowPopup(false);
          } else {
            alert("Failed: " + (data.error || data.message || "Unknown error"));
          }
        })
        .catch((err) => console.error("Error saving:", err));
      return;
    }

    // ✅ Normal save (non-special statuses)
    if (missingFields.length) {
      alert("Please enter " + missingFields.join(" and ") + " before saving.");
      return;
    }

    // Reference number goes on the first line of the note.
    const savedNoteText =
      refField && refNo.trim()
        ? `${refField.label}: ${refNo.trim()}\n${note}`
        : note;

    apiFetch("/serverphp/add_note.php", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username,
        note: savedNoteText,
        date,
        partyLedger,
        followUpDate,
        followUpStatus,
        enquired,
      }),
    })
      .then((res) => res.json())
      .then(async (data) => {
        if (data.success) {
          // Enquiry got on this call -> straight into Enquiry Capture.
          if (enquired === "Yes") {
            captureCallEnquiry({
              sourcePage: CALL_ENQUIRY_PAGES.NEW_LEAD_GEN,
              sourceRef: partyId ?? partyLedger,
              customerName: partyLedger,
              description: savedNoteText,
              addedBy: username,
              enquiryDate: date,
            }).then((result) => alert(callEnquiryMessage(result)));
          }

          await updateNoteStatusInDB(partyLedger);

          console.log("✅ Normal note saved, calling onNoteSaved with:", partyLedger, followUpStatus);

          if (onNoteSaved) {
            onNoteSaved(partyId ?? partyLedger, followUpStatus);
          } else {
            console.log("❌ onNoteSaved callback is undefined!");
          }

          fetchNotes();

          setNote("");
          setRefNo("");
          setFollowUpDate("");
          setFollowUpStatus("Open");
          setEnquired("No");
          setShowPopup(false);
        } else {
          alert("Failed to save note.");
        }
      })
      .catch((err) => console.error("Error saving note:", err));
  };

  // ✅ Update SQL column `note_updated = 1`
  const updateNoteStatusInDB = async (partyLedger) => {
    try {
      const response = await apiFetch(
        "/serverphp/update_note_status.php",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ partyLedger }),
        }
      );
      const result = await response.json();
      if (!result.success) {
        console.error("Failed to update note flag:", result.error);
      }
    } catch (err) {
      console.error("Error updating note flag:", err);
    }
  };

  if (!partyLedger) return null;

  return (
    <>
      {showPopup && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[100000] p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-4xl flex flex-col max-h-[90vh] relative">
            {/* Header - Fixed */}
            <div className="flex-shrink-0 p-4 sm:p-6 border-b">


              <h2 className="text-lg sm:text-xl font-semibold text-gray-700 text-center pr-6">
                {readOnly ? "View Notes for" : "Notes for"}{" "}
                <span className="text-blue-600 underline break-all">{partyLedger}</span>
              </h2>
            </div>

            {/* Scrollable Notes Table */}
            <div className="flex-1 overflow-auto p-4 sm:p-6">
              <div className="overflow-x-auto">
                <table className="w-full border border-gray-300 text-xs sm:text-sm">
                  <thead className="bg-gray-100 sticky top-0 z-10">
                    <tr>
                      <th className="border p-2 text-left whitespace-nowrap">SL</th>
                      <th className="border p-2 text-left whitespace-nowrap">Date</th>
                      <th className="border p-2 text-left whitespace-nowrap">Name</th>
                      <th className="border p-2 text-left">Note</th>
                      {readOnly && (
                        <>
                          <th className="border p-2 text-left whitespace-nowrap">
                            Follow-Up
                          </th>
                          <th className="border p-2 text-left whitespace-nowrap">Status</th>
                          <th className="border p-2 text-left whitespace-nowrap">Enquired</th>
                        </>
                      )}
                    </tr>
                  </thead>

                  <tbody>
                    {notes.map((n, index) => (
                      <tr key={n.id} className="hover:bg-gray-50">
                        <td className="border p-2 text-center">{index + 1}</td>
                        <td className="border p-2 whitespace-nowrap">{n.date}</td>
                        <td className="border p-2 whitespace-nowrap">{n.username}</td>
                        <td className="border p-2 whitespace-pre-wrap break-words min-w-[200px]">
                          {n.note}
                        </td>
                        {readOnly && (
                          <>
                            <td className="border p-2 whitespace-nowrap">
                              {n.followUpDate || "-"}
                            </td>
                            <td className="border p-2 font-semibold">
                              <span
                                className={`px-2 py-1 rounded text-white text-xs whitespace-nowrap inline-block ${STATUS_COLORS[n.followUpStatus] || "bg-green-600"}`}
                              >
                                {n.followUpStatus || "Open"}
                              </span>
                            </td>
                            <td className="border p-2">{n.enquired || "No"}</td>
                          </>
                        )}
                      </tr>
                    ))}

                    {!readOnly && (
                      <tr className="bg-yellow-50">
                        <td className="border p-2 text-center text-gray-400">—</td>
                        <td className="border p-2">
                          <input
                            type="date"
                            value={date}
                            onChange={(e) => setDate(e.target.value)}
                            className="w-full border px-2 py-1 rounded text-xs sm:text-sm"
                          />
                        </td>
                        <td className="border p-2">
                          <input
                            type="text"
                            value={username}
                            readOnly
                            className="w-full border px-2 py-1 bg-gray-100 rounded text-xs sm:text-sm"
                          />
                        </td>
                        <td colSpan={3} className="border p-2">
                          {/* Quick note: fills the box (adds a new line if there is text already).
                              Stacked in one column; the select is w-0 + min-w-full so its
                              long option text cannot widen the table. */}
                          <div className="flex flex-col gap-1 min-w-[240px]">
                          <select
                            value=""
                            onChange={(e) => {
                              const preset = e.target.value;
                              if (!preset) return;
                              if (preset === "__manage__") {
                                setManageSaved(true);
                                return;
                              }
                              setNote((prev) =>
                                prev.trim() ? `${prev.trimEnd()}\n${preset}` : preset
                              );
                            }}
                            className="block w-0 min-w-full border px-2 py-1 rounded text-xs sm:text-sm bg-blue-50 text-gray-700"
                          >
                            <option value="">⚡ Quick note - choose a ready-made note...</option>
                            <optgroup label="Ready-made notes">
                              {PRESET_NOTES.map((text, i) => (
                                <option key={`p-${i}`} value={text}>
                                  {i + 1}. {shortText(text)}
                                </option>
                              ))}
                            </optgroup>
                            {savedNotes.length > 0 && (
                              <optgroup label="My saved notes">
                                {savedNotes.map((text, i) => (
                                  <option key={`s-${i}`} value={text}>
                                    ⭐ {shortText(text)}
                                  </option>
                                ))}
                                <option value="__manage__">🗑 Remove saved notes...</option>
                              </optgroup>
                            )}
                          </select>
                          <textarea
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            rows={2}
                            placeholder="Enter your note here..."
                            className="block w-full border px-2 py-1 rounded text-xs sm:text-sm"
                          />
                          <button
                            type="button"
                            onClick={saveCurrentNote}
                            disabled={!note.trim()}
                            className="self-start text-xs text-blue-700 hover:underline disabled:text-gray-400 disabled:no-underline"
                            title="Add this note to your Quick note list to use it again"
                          >
                            ⭐ Save this note to Quick notes
                          </button>

                          {manageSaved && (
                            <div className="border rounded bg-white p-2 text-xs">
                              <div className="flex justify-between items-center mb-1">
                                <span className="font-semibold text-gray-700">My saved notes</span>
                                <button
                                  type="button"
                                  onClick={() => setManageSaved(false)}
                                  className="text-gray-500 hover:text-gray-800 px-1"
                                >
                                  Done
                                </button>
                              </div>
                              {savedNotes.length === 0 ? (
                                <p className="text-gray-500">No saved notes.</p>
                              ) : (
                                <ul className="space-y-1">
                                  {savedNotes.map((text, i) => (
                                    <li key={i} className="flex items-start gap-2">
                                      <span className="flex-1 break-words">{text}</span>
                                      <button
                                        type="button"
                                        onClick={() => removeSavedNote(i)}
                                        className="text-red-600 hover:underline whitespace-nowrap"
                                      >
                                        Remove
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Footer Controls - Fixed */}
            {!readOnly && (
              <div className="flex-shrink-0 p-4 sm:p-6 border-t bg-gray-50">
                <div className="flex flex-col gap-3">
                  {/* All controls in one row on desktop, stacked on mobile */}
                  <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3 sm:items-center">
                    {/* Follow-up Date */}
                    <div className="flex gap-2 items-center">
                      <label className="font-medium text-sm whitespace-nowrap">Next Follow Up:</label>
                      <input
                        type="date"
                        value={followUpDate}
                        onChange={(e) => setFollowUpDate(e.target.value)}
                        className="border px-3 py-1 rounded flex-1 sm:w-40 text-sm"
                      />
                    </div>

                    {/* Status */}
                    <div className="flex gap-2 items-center">
                      <label className="font-medium text-sm whitespace-nowrap">Status:</label>
                      <select
                        value={followUpStatus}
                        onChange={(e) => {
                          const selected = e.target.value;
                          setFollowUpStatus(selected);
                          if (["Do Not Call", "Hidden Party"].includes(selected)) {
                            const today = new Date().toISOString().substring(0, 10);
                            setFollowUpDate(today);
                          }
                          // Neutral: call again after one month.
                          if (selected === "Neutral") {
                            setFollowUpDate(oneMonthFromToday());
                          }
                        }}
                        className={`border px-3 py-1 rounded text-white font-medium text-sm flex-1 sm:w-auto ${statusClass}`}
                      >
                        <option value="Open" className="text-black">
                          Open
                        </option>
                        <option value="Closed" className="text-black">
                          Closed
                        </option>
                        <option value="Quotation Sent" className="text-black">
                          Quotation Sent
                        </option>
                        <option value="Neutral" className="text-black">
                          Neutral (follow up in 1 month)
                        </option>
                        <option value="PO Received" className="text-black">
                          PO Received
                        </option>
                        <option value="Billed" className="text-black">
                          Billed
                        </option>
                        {/* Removed: Update Details
                        <option value="Update Details" className="text-black">
                          Update Details
                        </option>
                        */}
                        <option value="Sorry Call" className="text-black">
                          Sorry Call
                        </option>
                        <option value="Hidden Party" className="text-black">
                          Do Not Call
                        </option>
                      </select>
                    </div>

                    {/* Enquiry */}
                    <div className="flex gap-2 items-center">
                      <label className="font-medium text-sm whitespace-nowrap">Enquiry:</label>
                      <select
                        value={enquired}
                        onChange={(e) => setEnquired(e.target.value)}
                        className="border px-3 py-1 rounded text-sm flex-1 sm:w-auto"
                      >
                        <option value="No">No</option>
                        <option value="Yes">Yes</option>
                      </select>
                    </div>
                    {/* Quotation No / PO No / Invoice No - after Enquiry so Enquiry does not move */}
                    {refField && (
                      <div className="flex gap-2 items-center">
                        <label className="font-medium text-sm whitespace-nowrap">
                          {refField.label}
                          {refField.required ? " *" : ""}:
                        </label>
                        <input
                          type="text"
                          value={refNo}
                          onChange={(e) => setRefNo(e.target.value)}
                          placeholder={refField.required ? "Required" : "Optional"}
                          maxLength={60}
                          className="border px-3 py-1 rounded flex-1 sm:w-36 text-sm"
                        />
                      </div>
                    )}
                  </div>

                  {/* Action Buttons */}
                  <div className="flex gap-3">
                    <button
                      onClick={handleSave}
                      className={`flex-1 px-6 py-2 rounded text-white font-medium text-sm ${missingFields.length
                          ? "bg-blue-400 hover:bg-blue-500"
                          : "bg-blue-600 hover:bg-blue-700"
                        }`}
                    >
                      Save Note
                    </button>

                    <button
                      onClick={() => setShowPopup(false)}
                      className="flex-1 px-6 py-2 rounded bg-red-600 hover:bg-red-700 text-white font-medium text-sm"
                    >
                      Close
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
import React, { useEffect, useState, useCallback, useRef } from "react";
import CreatePartyModal from "./CreatePartyModal";
import PartyDetailsPopup from "./PartyDetailsPopup";
import EditPartyModal from "./EditNewPartyModal";
import NewNotesPanel from "./NewNotesPanel";
import NotesByDatePopup from "./NotesByDatePopup";
import DoNotCallPopup from "../CRM/DoNotCallPopup";
import EnquiryReport from "../CRM/EnquiryReport";
import CallLaterPopup from "../CRM/CallLaterPopup";
import SorryCallPopup from "../CRM/SorryCallPopup";
import HiddenPartyPopup from "./DoNotCallPopupNL";
import { apiFetch } from "../../api/apiClient";
import ShopFinderPanel from "../../components/ShopFinder/ShopFinderPanel";
import {
  firstMobile,
  firstLandline,
  firstEmail,
  samePhone,
  getLoggedInUserName,
} from "../../components/ShopFinder/shopFinderUtils";
import useIsAdmin from "./useIsAdmin";

export default function PartyTable() {
  const { isAdmin } = useIsAdmin();
  const [partyList, setPartyList] = useState([]);
  const [showModal, setShowModal] = useState(false);
  const [showShopFinder, setShowShopFinder] = useState(false);
  const [shopPrefill, setShopPrefill] = useState(null);
  const [selectedParty, setSelectedParty] = useState(null);
  const [editingParty, setEditingParty] = useState(null);
  const [notesParty, setNotesParty] = useState({
    id: null,
    partyLedger: "",
    readOnly: true
  });

  const [searchTerm, setSearchTerm] = useState("");
  const [searchSuggestions, setSearchSuggestions] = useState([]);
  const [selectedGroup, setSelectedGroup] = useState("All");
  // GST filter hidden for now
  // const [selectedGstType, setSelectedGstType] = useState("All");
  const [selectedAlphabet, setSelectedAlphabet] = useState("");
  const [showDoNotCall, setShowDoNotCall] = useState(false);
  const [showEnquiryReport, setShowEnquiryReport] = useState(false);
  const [showCallLater, setShowCallLater] = useState(false);
  const [showSorryCall, setShowSorryCall] = useState(false);
  const [partiesWithNotes, setPartiesWithNotes] = useState([]);
  const [highlightedFieldsPerParty, setHighlightedFieldsPerParty] =
    useState({});
  const [selectedExecutive, setSelectedExecutive] = useState("All");

  // Contact status
  const [contactStatus, setContactStatus] =
    useState("non_contacted");

  // Called-date filter (based on saved notes)
  const [calledFrom, setCalledFrom] = useState("");
  const [calledTo, setCalledTo] = useState("");
  const [calledBy, setCalledBy] = useState("All");
  const [callsByParty, setCallsByParty] = useState({});
  const [callsLoaded, setCallsLoaded] = useState(false);

  // Follow-up filter / reminder (based on the latest note of each party)
  const [followUpFilter, setFollowUpFilter] = useState("All");
  const [followUpOn, setFollowUpOn] = useState("");
  const [lastStatusFilter, setLastStatusFilter] = useState("All");
  const [showFollowUpPopup, setShowFollowUpPopup] = useState(false);
  const followUpPopupShownRef = useRef(false);

  const [doNotCallList, setDoNotCallList] = useState([]);
  const [callLaterList, setCallLaterList] = useState([]);
  const [sorryCallList, setSorryCallList] = useState([]);
  const [partyRatings, setPartyRatings] = useState({});
  const [highlightedParties, setHighlightedParties] = useState({});
  const [showHiddenPartyPopup, setShowHiddenPartyPopup] =
    useState(false);

  const [greenParties, setGreenParties] = useState(() => {
    const saved = localStorage.getItem("greenParties");
    return saved ? JSON.parse(saved) : [];
  });

  // =========================================================
  // SAVE EDIT
  // =========================================================

  const handleSaveEdit = (updatedParty) => {
    setPartyList((prev) =>
      prev.map((p) =>
        p.id === updatedParty.id ? updatedParty : p
      )
    );

    setGreenParties((prev) => {
      const updated = [
        ...new Set([...prev, updatedParty.id])
      ];

      localStorage.setItem(
        "greenParties",
        JSON.stringify(updated)
      );

      return updated;
    });

    setEditingParty(null);
  };

  // =========================================================
  // RATING
  // =========================================================

  const handleRating = async (id, rating) => {
    const currentRating = partyRatings[id] || 0;

    const newRating =
      currentRating === rating ? 0 : rating;

    setPartyRatings((prev) => ({
      ...prev,
      [id]: newRating
    }));

    try {
      const res = await apiFetch(
        "/serverphp/save_rating.php",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            id: id,
            rating: newRating
          })
        }
      );

      const data = await res.json();

      if (!data.success) {
        console.error(
          "Failed to save rating:",
          data.message
        );
      }
    } catch (err) {
      console.error(
        "Error saving rating:",
        err
      );
    }
  };

  // Load every saved note (call) grouped by party, latest first.
  const fetchCalls = useCallback(async () => {
    try {
      const res = await apiFetch("/serverphp/get_notes.php");
      const notes = await res.json();
      const grouped = {};

      (Array.isArray(notes) ? notes : []).forEach((n) => {
        // get_notes.php returns dd-mm-yyyy
        const m = String(n.date || "").match(/^(\d{2})-(\d{2})-(\d{4})/);
        if (!n.partyLedger || !m) return;

        const f = String(n.followUpDate || "").match(/^(\d{2})-(\d{2})-(\d{4})/);

        (grouped[n.partyLedger] ||= []).push({
          id: Number(n.id) || 0,
          date: `${m[3]}-${m[2]}-${m[1]}`,
          username: n.username || "",
          status: n.followUpStatus || "",
          followUpDate: f ? `${f[3]}-${f[2]}-${f[1]}` : "",
          note: n.note || "",
        });
      });

      // Latest first; notes on the same day by newest id.
      Object.values(grouped).forEach((list) =>
        list.sort(
          (a, b) => b.date.localeCompare(a.date) || b.id - a.id
        )
      );

      setCallsByParty(grouped);
    } catch (err) {
      console.error("Error fetching calls:", err);
    } finally {
      setCallsLoaded(true);
    }
  }, []);

  // =========================================================
  // NOTE SAVED
  // =========================================================

  const handleNoteSaved = useCallback(
    (id, status) => {
      fetchCalls();

      console.log(
        "🔄 handleNoteSaved CALLED!",
        id,
        status
      );

      if (status === "Hidden Party") {
        setPartyList((prev) =>
          prev.filter(
            (p) =>
              Number(p.id) !== Number(id)
          )
        );

        setGreenParties((prev) => {
          const updated = prev.filter(
            (partyId) =>
              Number(partyId) !== Number(id)
          );

          localStorage.setItem(
            "greenParties",
            JSON.stringify(updated)
          );

          return updated;
        });

        return;
      }

      // Adding any note makes this company Contacted.
      setPartyList((prev) =>
        prev.map((p) =>
          Number(p.id) === Number(id)
            ? {
                ...p,
                note_updated: 1
              }
            : p
        )
      );

      setGreenParties((prev) => {
        const updated = [
          ...new Set([...prev, id])
        ];

        localStorage.setItem(
          "greenParties",
          JSON.stringify(updated)
        );

        return updated;
      });
    },
    [fetchCalls]
  );

  // =========================================================
  // PARTY HIDDEN
  // =========================================================

  const handlePartyHidden = async (id) => {
    const hiddenParty = partyList.find(
      (p) => p.id === id
    );

    if (hiddenParty) {
      setDoNotCallList((prev) => [
        ...prev,
        hiddenParty
      ]);

      setPartyList((prev) =>
        prev.filter((p) => p.id !== id)
      );

      setShowDoNotCall(true);
    }
  };

  // =========================================================
  // SAVE NOTE
  // =========================================================

  const handleSaveNote = (id, status) => {
    const party = partyList.find(
      (p) => p.id === id
    );

    if (!party) return;

    if (status === "Do Not Call") {
      setDoNotCallList((prev) => [
        ...prev,
        party
      ]);

      setPartyList((prev) =>
        prev.filter((p) => p.id !== id)
      );

      setShowDoNotCall(true);
    }

    else if (status === "Call Later") {
      setCallLaterList((prev) => [
        ...prev,
        party
      ]);

      setPartyList((prev) =>
        prev.filter((p) => p.id !== id)
      );

      setShowCallLater(true);
    }

    else if (status === "Sorry Call") {
      setSorryCallList((prev) => [
        ...prev,
        party
      ]);

      setPartyList((prev) =>
        prev.filter((p) => p.id !== id)
      );

      setShowSorryCall(true);
    }
  };

  // =========================================================
  // UNIQUE EXECUTIVES
  // =========================================================

  const uniqueExecutives = Array.from(
    new Set(
      partyList.map(
        (p) => p.field_executive
      )
    )
  ).filter(Boolean);

  // =========================================================
  // DELETE
  // =========================================================

  const handleDelete = async (id) => {
    if (
      window.confirm(
        "Are you sure you want to delete this party?"
      )
    ) {
      try {
        const res = await apiFetch(
          `/serverphp/delete_party.php?id=${id}`,
          {
            method: "DELETE"
          }
        );

        const data = await res.json();

        if (data.success) {
          alert("Deleted successfully!");

          fetchParties();
        } else {
          alert(
            "Delete failed: " +
              data.message
          );
        }
      } catch (err) {
        alert(
          "Error: " +
            err.message
        );
      }
    }
  };

  // =========================================================
  // HIDE PARTY
  // =========================================================

  const hideParty = async (id) => {
    try {
      const res = await apiFetch(
        "/serverphp/hide_partyNL.php",
        {
          method: "POST",

          headers: {
            "Content-Type":
              "application/json"
          },

          body: JSON.stringify({
            id: id
          })
        }
      );

      const data = await res.json();

      if (data.success) {
        setPartyList((prev) =>
          prev.filter(
            (p) => p.id !== id
          )
        );

        setGreenParties((prev) =>
          prev.filter(
            (partyId) =>
              partyId !== id
          )
        );
      } else {
        console.error(
          "Failed to hide:",
          data.message
        );
      }
    } catch (err) {
      console.error(
        "Error hiding party:",
        err
      );
    }
  };

  // =========================================================
  // LOCAL STORAGE
  // =========================================================

  useEffect(() => {
    const saved = JSON.parse(
      localStorage.getItem(
        "greenParties"
      ) || "[]"
    );

    setGreenParties(saved);
  }, []);

  useEffect(() => {
    const saved =
      localStorage.getItem(
        "highlightedParties"
      );

    if (saved) {
      setHighlightedParties(
        JSON.parse(saved)
      );
    }
  }, []);

  useEffect(() => {
    localStorage.setItem(
      "highlightedParties",
      JSON.stringify(
        highlightedParties
      )
    );
  }, [highlightedParties]);

  // =========================================================
  // SHOP FINDER - is this shop already a party?
  // (same name, or same mobile / landline number)
  // =========================================================

  const isShopInPartyList = (shop, list) => {
    const name = String(shop.name || "").trim().toLowerCase();
    const numbers = [firstMobile(shop), firstLandline(shop)];

    if (!Array.isArray(list)) return false;

    return list.some((party) => {
      const partyName = String(party.party_ledger_name || "")
        .trim()
        .toLowerCase();
      if (name && partyName === name) return true;

      return [
        party.mobile,
        party.ledger_phone,
        party.owner_phone,
        party.payment_contact_phone,
        party.purchase_contact_phone,
      ].some((value) => numbers.some((n) => samePhone(value, n)));
    });
  };

  const isShopAlreadyParty = (shop) => isShopInPartyList(shop, partyList);

  const shopToParty = (shop, addedBy = "") => ({
    party_ledger_name: shop.name || "",
    group_name:
      shop.category === "Electrical" ? "LOCAL ELECTRICAL SHOP" : "",
    gst_registration_type: "",
    gstin: "",
    mobile: firstMobile(shop),
    address: shop.address || "",
    email: firstEmail(shop),
    ledger_phone: firstLandline(shop),
    owner_name: "",
    owner_phone: "",
    payment_contact_person: "",
    payment_contact_phone: "",
    purchase_contact_person: "",
    purchase_contact_phone: "",
    field_executive: "",
    requirement_type: "",
    decision_maker: "",
    referred_by: "Google",
    added_by: addedBy,
  });

  // Shop Finder "Add all as leads": saves the shops one after another.
  const addShopsAsParties = async (shops, onProgress) => {
    const addedBy = await getLoggedInUserName();

    // Fresh list so leads added by someone else meanwhile are not duplicated.
    let taken = Array.isArray(partyList) ? [...partyList] : [];
    try {
      const res = await apiFetch("/serverphp/fetch_newparty.php");
      const data = await res.json();
      if (Array.isArray(data)) taken = data;
    } catch (error) {
      console.error("Could not refresh party list, using the loaded one:", error);
    }

    const added = [];
    const skipped = [];
    const failed = [];

    for (let i = 0; i < shops.length; i++) {
      const shop = shops[i];

      if (isShopInPartyList(shop, taken)) {
        skipped.push(shop);
      } else {
        const payload = shopToParty(shop, addedBy);
        try {
          const res = await apiFetch("/serverphp/save_newparty.php", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));
          if (data.success === false) {
            failed.push({ shop, message: data.message || "Save failed" });
          } else {
            added.push(shop);
            taken.push(payload); // also stops duplicates inside this batch
          }
        } catch (error) {
          failed.push({ shop, message: error.message || "Save failed" });
        }
      }

      onProgress(i + 1, shops.length);
    }

    if (added.length) fetchParties();

    return { added, skipped, failed };
  };

  // =========================================================
  // FETCH PARTIES
  // =========================================================

  const fetchParties = async () => {
    const res = await apiFetch(
      "/serverphp/fetch_newparty.php"
    );

    const data = await res.json();

    setPartyList(data);

    const ratings = {};

    data.forEach((p) => {
      if (p.rating !== undefined) {
        ratings[p.id] = p.rating;
      }
    });

    setPartyRatings(ratings);
  };

  useEffect(() => {
    fetchParties();
  }, []);

  // =========================================================
  // CALLS (NOTES) PER PARTY - for the called-date filter
  // =========================================================


  useEffect(() => {
    fetchCalls();
  }, [fetchCalls]);

  const calledFilterActive =
    Boolean(calledFrom || calledTo) || calledBy !== "All";

  // =========================================================
  // FOLLOW-UPS - next follow-up = follow-up date of the latest note
  // =========================================================

  const todayISO = (() => {
    const d = new Date();
    const pad = (v) => String(v).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  })();

  const addDaysISO = (iso, days) => {
    const d = new Date(`${iso}T00:00:00`);
    d.setDate(d.getDate() + days);
    const pad = (v) => String(v).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  // No reminder once the lead is closed or moved to Do Not Call.
  const NO_FOLLOW_UP = ["Closed", "Do Not Call", "Hidden Party"];

  const latestCall = (partyName) =>
    (callsByParty[partyName] || [])[0] || null;

  const nextFollowUp = (partyName) => {
    const last = latestCall(partyName);
    if (!last || !last.followUpDate || NO_FOLLOW_UP.includes(last.status)) {
      return "";
    }
    return last.followUpDate;
  };

  const statusLabel = (status) =>
    status === "Hidden Party" ? "Do Not Call" : status || "Open";

  const followUpFilterActive =
    followUpFilter !== "All" || lastStatusFilter !== "All";

  const followUpMatches = (partyName) => {
    if (followUpFilter === "All") return true;
    const fu = nextFollowUp(partyName);
    if (!fu) return followUpFilter === "none";
    switch (followUpFilter) {
      case "today":
        return fu === todayISO;
      case "overdue":
        return fu < todayISO;
      case "today_overdue":
        return fu <= todayISO;
      case "tomorrow":
        return fu === addDaysISO(todayISO, 1);
      case "week":
        return fu >= todayISO && fu <= addDaysISO(todayISO, 7);
      case "on":
        return !followUpOn || fu === followUpOn;
      default:
        return false;
    }
  };

  const lastStatusMatches = (partyName) => {
    if (lastStatusFilter === "All") return true;
    const last = latestCall(partyName);
    return Boolean(last) && statusLabel(last.status) === lastStatusFilter;
  };

  // Choosing a follow-up filter only makes sense for contacted parties
  const updateFollowUpFilter = (setter) => (e) => {
    setter(e.target.value);
    setContactStatus("contacted");
  };

  const clearFollowUpFilter = () => {
    setFollowUpFilter("All");
    setFollowUpOn("");
    setLastStatusFilter("All");
  };

  // Reminder lists (parties still in the list, i.e. not hidden).
  const followUpsToday = partyList.filter(
    (p) => nextFollowUp(p.party_ledger_name) === todayISO
  );

  const followUpsOverdue = partyList
    .filter((p) => {
      const fu = nextFollowUp(p.party_ledger_name);
      return fu && fu < todayISO;
    })
    .sort((a, b) =>
      nextFollowUp(a.party_ledger_name).localeCompare(
        nextFollowUp(b.party_ledger_name)
      )
    );

  // Open the reminder by itself once, when the page opens and
  // there are follow-ups for today.
  useEffect(() => {
    if (followUpPopupShownRef.current) return;
    if (!callsLoaded || partyList.length === 0) return;
    followUpPopupShownRef.current = true;
    if (followUpsToday.length > 0) setShowFollowUpPopup(true);
  }, [callsLoaded, partyList.length, followUpsToday.length]);

  const callerNames = [
    ...new Set(
      Object.values(callsByParty)
        .flat()
        .map((c) => c.username)
        .filter(Boolean)
    ),
  ].sort((a, b) => a.localeCompare(b));

  // Calls on a party that match the selected dates / caller
  const matchingCalls = (partyName) =>
    (callsByParty[partyName] || []).filter(
      (c) =>
        (!calledFrom || c.date >= calledFrom) &&
        (!calledTo || c.date <= calledTo) &&
        (calledBy === "All" || c.username === calledBy)
    );

  const formatDMY = (iso) => {
    const [y, m, d] = String(iso).split("-");
    return y && m && d ? `${d}-${m}-${y}` : iso;
  };

  const clearCalledFilter = () => {
    setCalledFrom("");
    setCalledTo("");
    setCalledBy("All");
  };

  // Choosing a called date only makes sense for contacted parties
  const updateCalledFilter = (setter) => (e) => {
    setter(e.target.value);
    setContactStatus("contacted");
  };

  // =========================================================
  // PARTY CLICK
  // =========================================================

  const handlePartyClick = (party) => {
    setSelectedParty(party);
  };

  // =========================================================
  // PARTY DETAILS FROM NOTES
  // =========================================================

  const handlePartyDetailsFromNotes =
    async (id) => {
      const party = partyList.find(
        (p) => p.id === id
      );

      if (party) {
        setSelectedParty(party);
      } else {
        try {
          const res = await apiFetch(
            "/serverphp/fetch_newparty.php"
          );

          const allParties =
            await res.json();

          const foundParty =
            allParties.find(
              (p) => p.id === id
            );

          if (foundParty) {
            setSelectedParty(
              foundParty
            );
          } else {
            alert(
              "Party not found!"
            );
          }
        } catch (err) {
          console.error(
            "Error fetching party details:",
            err
          );

          alert(
            "Error loading party details"
          );
        }
      }
    };

  // =========================================================
  // UNIQUE GROUPS
  // =========================================================

  const uniqueGroups = Array.from(
    new Set(
      partyList
        .map(
          (p) =>
            p.group_name
              ?.trim()
              .toLowerCase()
        )
        .filter(Boolean)
    )
  ).map(
    (name) =>
      name.charAt(0).toUpperCase() +
      name.slice(1)
  );

  // =========================================================
  // UNIQUE GST TYPES
  // =========================================================

  // GST filter hidden for now
  /*
  const uniqueGstTypes =
    Array.from(
      new Set(
        partyList.map(
          (p) =>
            p.gst_registration_type
        )
      )
    ).filter(Boolean);
  */

  // =========================================================
  // SEARCH - name, mobile / phone numbers, address, email,
  // GSTIN, place and every other saved field of a party.
  // Digits-only matching lets "9876543210" find "+91 98765 43210".
  // =========================================================

  const partyMatchesSearch = (row, term) => {
    const q = (term || "").trim().toLowerCase();
    if (!q) return true;

    const values = Object.entries(row || {})
      .filter(
        ([key, v]) =>
          key !== "id" &&
          (typeof v === "string" ||
            typeof v === "number")
      )
      .map(([, v]) => String(v).toLowerCase());

    if (values.some((v) => v.includes(q))) {
      return true;
    }

    const qDigits = q.replace(/\D/g, "");
    if (
      qDigits.length >= 4 &&
      qDigits.length === q.replace(/[\s+\-()]/g, "").length
    ) {
      return values.some((v) =>
        v.replace(/\D/g, "").includes(qDigits)
      );
    }

    return false;
  };

  // =========================================================
  // FILTER PARTIES
  // =========================================================

  const filteredParties =
    partyList.filter((row) => {
      const name =
        row.party_ledger_name
          ?.toLowerCase() || "";

      const searchMatch =
        partyMatchesSearch(
          row,
          searchTerm
        );

      const groupMatch =
        selectedGroup === "All" ||
        (row.group_name &&
          row.group_name
            .trim()
            .toLowerCase() ===
            selectedGroup
              .trim()
              .toLowerCase());

      // GST filter hidden for now
      /*
      const gstMatch =
        selectedGstType === "All" ||
        (row.gst_registration_type &&
          row.gst_registration_type
            .trim()
            .toLowerCase() ===
            selectedGstType
              .trim()
              .toLowerCase());
      */

      const executiveMatch =
        selectedExecutive === "All" ||
        (row.field_executive &&
          row.field_executive
            .trim()
            .toLowerCase() ===
            selectedExecutive
              .trim()
              .toLowerCase());

      const alphaMatch =
        selectedAlphabet === "" ||
        name.startsWith(
          selectedAlphabet.toLowerCase()
        );

      const isContacted =
        Number(row.note_updated) === 1;

      const contactMatch =
        contactStatus === "all" ||
        (contactStatus ===
          "contacted" &&
          isContacted) ||
        (contactStatus ===
          "non_contacted" &&
          !isContacted);

      const calledMatch =
        !calledFilterActive ||
        matchingCalls(row.party_ledger_name).length > 0;

      return (
        searchMatch &&
        groupMatch &&
        // gstMatch &&
        executiveMatch &&
        alphaMatch &&
        contactMatch &&
        calledMatch &&
        followUpMatches(row.party_ledger_name) &&
        lastStatusMatches(row.party_ledger_name)
      );
    });

  // =========================================================
  // SORT NEWEST FIRST
  // =========================================================

  const sortedParties = [
    ...filteredParties
  ].sort((a, b) => {
    const idA = Number(a.id);
    const idB = Number(b.id);

    if (
      !Number.isNaN(idA) &&
      !Number.isNaN(idB)
    ) {
      return idB - idA;
    }

    if (!Number.isNaN(idA))
      return -1;

    if (!Number.isNaN(idB))
      return 1;

    return 0;
  });

  const finalParties =
    sortedParties;

  // =========================================================
  // OPEN LEAD CONTRIBUTION REPORT
  // =========================================================

  const openLeadContributionReport =
    () => {
      window.location.href =
        "/leadcontributionreport";
    };

  const openLeadCallReport =
    () => {
      window.location.href =
        "/leadcallreport";
    };

  // =========================================================
  // RETURN
  // =========================================================

  return (
    <div className="p-2 sm:p-4">

      {/* =====================================================
          TOP BUTTONS
      ====================================================== */}

      <div className="flex flex-col sm:flex-row flex-wrap gap-2 mb-4">

        {/* NEW LEAD */}

        <button
          onClick={() => {
            setShopPrefill(null);
            setShowModal(true);
          }}
          className="bg-green-600 text-white px-3 py-2 sm:px-4 rounded text-sm sm:text-base w-full sm:w-auto hover:bg-green-700 transition-colors"
        >
          ➕ New Lead GEN
        </button>

        {/* SHOP FINDER (web scraper) */}

        <button
          onClick={() =>
            setShowShopFinder((v) => !v)
          }
          className="bg-indigo-600 text-white px-3 py-2 sm:px-4 rounded text-sm sm:text-base w-full sm:w-auto hover:bg-indigo-700 transition-colors shadow-sm font-semibold"
        >
          🔎 Find Shops
        </button>

      </div>

      {showShopFinder && (
        <ShopFinderPanel
          defaultQuery="electric shops in Kochi"
          onClose={() => setShowShopFinder(false)}
          isExisting={isShopAlreadyParty}
          onAddAll={addShopsAsParties}
          onAddLead={(shop) => {
            const { added_by: _ignored, ...prefill } = shopToParty(shop);
            setShopPrefill(prefill);
            setShowModal(true);
          }}
        />
      )}

      {/* =====================================================
          CREATE PARTY MODAL
      ====================================================== */}

      {showModal && (
        <CreatePartyModal
          initialData={shopPrefill}
          onClose={() => {
            setShowModal(false);
            setShopPrefill(null);
          }}
          onPartyCreated={
            fetchParties
          }
        />
      )}

      {/* =====================================================
          PARTY DETAILS
      ====================================================== */}

      {selectedParty && (
        <PartyDetailsPopup
          partyDetails={
            selectedParty
          }
          onClose={() =>
            setSelectedParty(null)
          }
          refreshPartyList={
            fetchParties
          }
          onEditSave={
            handleSaveEdit
          }
          onNoteSaved={
            handleNoteSaved
          }
          onQuotationSaved={(id, quotationNo) =>
            setPartyList((prev) =>
              prev.map((p) =>
                Number(p.id) === Number(id)
                  ? { ...p, quotation_no: quotationNo }
                  : p
              )
            )
          }
        />
      )}

      {/* =====================================================
          EDIT PARTY
      ====================================================== */}

      {editingParty && (
        <EditPartyModal
          party={editingParty}
          onClose={() =>
            setEditingParty(null)
          }
          onSave={
            handleSaveEdit
          }
        />
      )}

      {/* =====================================================
          FILTERS
      ====================================================== */}

      <div className="mb-4 w-full px-1 sm:px-2">

        {/* SEARCH BARS ROW */}

        <div className="flex flex-col sm:flex-row flex-wrap justify-center items-start sm:items-center gap-3 sm:gap-4 mb-4">

          {/* SEARCH PARTY */}

          <div className="w-full sm:w-[220px] relative">

            <label className="text-sm font-medium text-gray-700">
              Search (Name / Mobile / Address):
            </label>

            <input
              type="text"
              value={searchTerm}
              onChange={(e) => {
                const value =
                  e.target.value;

                setSearchTerm(value);

                if (value) {
                  const matches =
                    partyList
                      .filter((p) =>
                        partyMatchesSearch(
                          p,
                          value
                        )
                      )
                      .map(
                        (p) =>
                          p.party_ledger_name
                      );

                  setSearchSuggestions(
                    [
                      ...new Set(
                        matches
                      )
                    ].slice(0, 10)
                  );
                } else {
                  setSearchSuggestions(
                    []
                  );
                }
              }}
              placeholder="Name, mobile, address, GSTIN..."
              className="w-full border border-gray-300 rounded px-3 py-1 text-sm pr-8"
            />

            {searchTerm && (
              <button
                className="absolute right-2 top-[calc(50%+10px)] transform -translate-y-1/2 text-gray-500 hover:text-black text-sm"
                onClick={() => {
                  setSearchTerm("");
                  setSearchSuggestions(
                    []
                  );
                }}
              >
                ✕
              </button>
            )}

            {searchSuggestions.length >
              0 && (
              <ul className="absolute z-10 bg-white border border-gray-300 rounded mt-1 w-full max-h-40 overflow-y-auto shadow-lg">

                {searchSuggestions.map(
                  (
                    suggestion,
                    idx
                  ) => (
                    <li
                      key={`suggestion-${idx}`}
                      onClick={() => {
                        setSearchTerm(
                          suggestion
                        );

                        setSearchSuggestions(
                          []
                        );
                      }}
                      className="px-3 py-1 hover:bg-blue-100 cursor-pointer text-sm"
                    >
                      {suggestion}
                    </li>
                  )
                )}

              </ul>
            )}

          </div>

          {/* GROUP */}

          <div className="w-full sm:w-[220px]">

            <label className="text-xs sm:text-sm font-medium text-gray-700 block mb-1">
              Group:
            </label>

            <select
              value={selectedGroup}
              onChange={(e) =>
                setSelectedGroup(
                  e.target.value
                )
              }
              className="w-full border border-gray-300 rounded px-2 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >

              <option value="All">
                All
              </option>

              {uniqueGroups.map(
                (
                  group,
                  idx
                ) => (
                  <option
                    key={`group-${idx}-${group}`}
                    value={group}
                  >
                    {group}
                  </option>
                )
              )}

            </select>

          </div>

          {/* GST TYPE - hidden for now
          <div className="w-full sm:w-[220px]">

            <label className="text-xs sm:text-sm font-medium text-gray-700 block mb-1">
              GST Type:
            </label>

            <select
              value={
                selectedGstType
              }
              onChange={(e) =>
                setSelectedGstType(
                  e.target.value
                )
              }
              className="w-full border border-gray-300 rounded px-2 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >

              <option value="All">
                All
              </option>

              {uniqueGstTypes.map(
                (
                  type,
                  idx
                ) => (
                  <option
                    key={`gst-${idx}-${type}`}
                    value={type}
                  >
                    {type}
                  </option>
                )
              )}

            </select>

          </div>
          */}

          {/* FIELD EXECUTIVE */}

          <div className="w-full sm:w-[220px]">

            <label className="text-xs sm:text-sm font-medium text-gray-700 block mb-1">
              Field Executive:
            </label>

            <select
              value={
                selectedExecutive
              }
              onChange={(e) =>
                setSelectedExecutive(
                  e.target.value
                )
              }
              className="w-full border border-gray-300 rounded px-2 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >

              <option value="All">
                All
              </option>

              {uniqueExecutives.map(
                (
                  exec,
                  idx
                ) => (
                  <option
                    key={`exec-${idx}-${exec}`}
                    value={exec}
                  >
                    {exec}
                  </option>
                )
              )}

            </select>

          </div>

        </div>

        {/* =====================================================
            CALLED DATE FILTER
        ====================================================== */}

        <div className="flex flex-wrap justify-center items-end gap-2 sm:gap-3 mb-4">

          <div className="w-[calc(50%-4px)] sm:w-[160px]">
            <label className="text-xs sm:text-sm font-medium text-gray-700 block mb-1">
              Called From:
            </label>
            <input
              type="date"
              value={calledFrom}
              max={calledTo || undefined}
              onChange={updateCalledFilter(setCalledFrom)}
              className="w-full border border-gray-300 rounded px-2 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="w-[calc(50%-4px)] sm:w-[160px]">
            <label className="text-xs sm:text-sm font-medium text-gray-700 block mb-1">
              Called To:
            </label>
            <input
              type="date"
              value={calledTo}
              min={calledFrom || undefined}
              onChange={updateCalledFilter(setCalledTo)}
              className="w-full border border-gray-300 rounded px-2 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="w-full sm:w-[180px]">
            <label className="text-xs sm:text-sm font-medium text-gray-700 block mb-1">
              Called By:
            </label>
            <select
              value={calledBy}
              onChange={updateCalledFilter(setCalledBy)}
              className="w-full border border-gray-300 rounded px-2 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="All">All</option>
              {callerNames.map((name) => (
                <option key={`caller-${name}`} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>

          {/* FOLLOW UP */}

          <div className="w-full sm:w-[180px]">
            <label className="text-xs sm:text-sm font-medium text-gray-700 block mb-1">
              Follow Up:
            </label>
            <select
              value={followUpFilter}
              onChange={updateFollowUpFilter(setFollowUpFilter)}
              className="w-full border border-gray-300 rounded px-2 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="All">All</option>
              <option value="today">Today</option>
              <option value="overdue">Overdue (missed)</option>
              <option value="today_overdue">Today + Overdue</option>
              <option value="tomorrow">Tomorrow</option>
              <option value="week">Next 7 days</option>
              <option value="on">On a date...</option>
              <option value="none">No follow-up</option>
            </select>
          </div>

          {followUpFilter === "on" && (
            <div className="w-full sm:w-[160px]">
              <label className="text-xs sm:text-sm font-medium text-gray-700 block mb-1">
                Follow Up Date:
              </label>
              <input
                type="date"
                value={followUpOn}
                onChange={(e) => setFollowUpOn(e.target.value)}
                className="w-full border border-gray-300 rounded px-2 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          )}

          {/* LAST STATUS */}

          <div className="w-full sm:w-[180px]">
            <label className="text-xs sm:text-sm font-medium text-gray-700 block mb-1">
              Last Status:
            </label>
            <select
              value={lastStatusFilter}
              onChange={updateFollowUpFilter(setLastStatusFilter)}
              className="w-full border border-gray-300 rounded px-2 py-2 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="All">All</option>
              <option value="Open">Open</option>
              <option value="Quotation Sent">Quotation Sent</option>
              <option value="Neutral">Neutral</option>
              <option value="PO Received">PO Received</option>
              <option value="Billed">Billed</option>
              <option value="Closed">Closed</option>
              <option value="Sorry Call">Sorry Call</option>
              <option value="Update Details">Update Details (old)</option>
            </select>
          </div>

          {followUpFilterActive && (
            <button
              onClick={clearFollowUpFilter}
              className="w-full sm:w-auto px-3 py-2 text-xs sm:text-sm font-medium bg-gray-200 hover:bg-gray-300 text-gray-800 rounded-lg"
            >
              ✕ Clear Follow Up
            </button>
          )}

          {calledFilterActive && (
            <button
              onClick={clearCalledFilter}
              className="w-full sm:w-auto px-3 py-2 text-xs sm:text-sm font-medium bg-gray-200 hover:bg-gray-300 text-gray-800 rounded-lg"
            >
              ✕ Clear Dates
            </button>
          )}

        </div>

        {/* =====================================================
            CONTACT STATUS
        ====================================================== */}

        <div className="flex flex-wrap justify-center items-center gap-2 mb-4">

          <button
            onClick={() =>
              setContactStatus(
                "non_contacted"
              )
            }
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${
              contactStatus ===
              "non_contacted"
                ? "bg-blue-600 text-white"
                : "bg-gray-100 text-gray-700 hover:bg-gray-200"
            }`}
          >
            📋 Non Contacted
          </button>

          <button
            onClick={() =>
              setContactStatus(
                "contacted"
              )
            }
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${
              contactStatus ===
              "contacted"
                ? "bg-green-600 text-white"
                : "bg-gray-100 text-gray-700 hover:bg-gray-200"
            }`}
          >
            ✅ Contacted
          </button>

          <button
            onClick={() =>
              setContactStatus("all")
            }
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${
              contactStatus === "all"
                ? "bg-purple-600 text-white"
                : "bg-gray-100 text-gray-700 hover:bg-gray-200"
            }`}
          >
            📊 All
          </button>

        </div>

        {/* =====================================================
            ACTION BUTTONS
        ====================================================== */}

        <div className="flex flex-col sm:flex-row flex-wrap justify-center items-center gap-2">

          {/* TOTAL PARTIES */}

          <div className="w-full sm:w-auto px-3 py-2 sm:px-4 bg-gradient-to-r from-blue-500 to-blue-600 rounded-md shadow-sm flex items-center justify-between gap-2 min-w-[100px]">

            <span className="text-[10px] sm:text-xs font-semibold text-white whitespace-nowrap">
              Total Parties
            </span>

            <span className="text-sm sm:text-base font-bold text-white">
              {filteredParties.length}
            </span>

          </div>

          {/* RESET */}

          <button
            onClick={() => {
              setSearchTerm("");
              setSelectedGroup(
                "All"
              );
              // setSelectedGstType(
              //   "All"
              // );
              setSelectedAlphabet(
                ""
              );
              setSearchSuggestions(
                []
              );
              setSelectedExecutive(
                "All"
              );
              setContactStatus(
                "non_contacted"
              );
              clearCalledFilter();
              clearFollowUpFilter();
            }}
            className="w-full sm:w-auto px-3 py-2 sm:px-4 text-xs sm:text-sm font-medium bg-red-500 hover:bg-red-600 text-white rounded-lg shadow-sm whitespace-nowrap transition-colors"
          >
            Reset
          </button>

          {/* NOTES BY DATE */}

          <NotesByDatePopup
            onPartyDetailsClick={
              handlePartyDetailsFromNotes
            }
            triggerClass="w-full sm:w-auto px-3 py-2 sm:px-4 text-xs sm:text-sm font-medium bg-blue-500 hover:bg-blue-600 text-white rounded-lg shadow-sm whitespace-nowrap transition-colors"
          />

          {/* SORRY CALL */}

          <button
            onClick={() =>
              setShowSorryCall(true)
            }
            className="w-full sm:w-auto px-3 py-2 sm:px-4 text-xs sm:text-sm font-medium bg-orange-600 hover:bg-orange-700 text-white rounded-lg shadow-sm whitespace-nowrap transition-colors"
          >
            📞 Sorry Call
          </button>

          {/* UPDATE DETAILS - removed
          <button
            onClick={() =>
              setShowCallLater(true)
            }
            className="w-full sm:w-auto px-3 py-2 sm:px-4 text-xs sm:text-sm font-medium bg-red-700 hover:bg-red-800 text-white rounded-lg shadow-sm whitespace-nowrap transition-colors"
          >
            📞 Update Details
          </button>
          */}

          {/* FOLLOW-UP REMINDER */}

          <button
            onClick={() => setShowFollowUpPopup(true)}
            className="w-full sm:w-auto px-3 py-2 sm:px-4 text-xs sm:text-sm font-medium bg-teal-600 hover:bg-teal-700 text-white rounded-lg shadow-sm whitespace-nowrap transition-colors"
          >
            ⏰ Today's Follow-ups ({followUpsToday.length})
            {followUpsOverdue.length > 0 && (
              <span className="ml-1 bg-red-600 text-white rounded-full px-1.5 text-[10px]">
                {followUpsOverdue.length} missed
              </span>
            )}
          </button>

          {/* DO NOT CALL */}

          <button
            onClick={() =>
              setShowHiddenPartyPopup(
                true
              )
            }
            className="w-full sm:w-auto px-3 py-2 sm:px-4 text-xs sm:text-sm font-medium bg-orange-600 hover:bg-orange-700 text-white rounded-lg shadow-sm whitespace-nowrap transition-colors"
          >
            🚫 Do Not Call
          </button>

          {/* ENQUIRY REPORT */}

          <button
            onClick={() =>
              setShowEnquiryReport(
                true
              )
            }
            className="w-full sm:w-auto px-3 py-2 sm:px-4 text-xs sm:text-sm font-medium bg-purple-600 hover:bg-purple-700 text-white rounded-lg shadow-sm whitespace-nowrap transition-colors"
          >
            📑 Enquiry Report
          </button>

          {/* CALL & CONVERSION REPORT (ALL USERS) */}

          <button
            onClick={
              openLeadCallReport
            }
            className="w-full sm:w-auto px-3 py-2 sm:px-4 text-xs sm:text-sm font-medium bg-indigo-700 hover:bg-indigo-800 text-white rounded-lg shadow-sm whitespace-nowrap transition-colors font-semibold"
          >
            📞 Call &amp; Conversion Report
          </button>

          {/* REPORTS (ADMIN ONLY) */}

          {isAdmin && (
            <>
              <button
                onClick={
                  openLeadContributionReport
                }
                className="w-full sm:w-auto px-3 py-2 sm:px-4 text-xs sm:text-sm font-medium bg-blue-800 hover:bg-blue-900 text-white rounded-lg shadow-sm whitespace-nowrap transition-colors font-semibold"
              >
                📊 Lead Contribution
              </button>
            </>
          )}

        </div>

      </div>

      {/* =====================================================
          ALPHABET FILTER
      ====================================================== */}

      <div className="mb-4 px-1">

        <div className="flex flex-wrap justify-center gap-1 p-2 bg-red-100 border border-red-100 rounded-md">

          {"ABCDEFGHIJKLMNOPQRSTUVWXYZ"
            .split("")
            .map(
              (
                letter,
                letterIdx
              ) => (
                <button
                  key={`letter-${letter}-${letterIdx}`}
                  className={`px-2 py-1 text-xs sm:text-sm rounded border font-semibold transition-colors ${
                    selectedAlphabet ===
                    letter
                      ? "bg-green-600 text-white"
                      : "bg-white text-blue-700 border-blue-600 hover:bg-blue-200"
                  }`}
                  onClick={() =>
                    setSelectedAlphabet(
                      letter
                    )
                  }
                >
                  {letter}
                </button>
              )
            )}

          <button
            className={`px-2 py-1 text-xs sm:text-sm rounded border font-semibold transition-colors ${
              selectedAlphabet ===
              ""
                ? "bg-gray-700 text-white"
                : "bg-white text-gray-700 border-gray-700 hover:bg-gray-200"
            }`}
            onClick={() =>
              setSelectedAlphabet(
                ""
              )
            }
          >
            All
          </button>

        </div>

      </div>

      {/* =====================================================
          TABLE
      ====================================================== */}

      <div className="w-full overflow-auto max-h-[calc(100vh-140px)] rounded-lg shadow border border-gray-300 bg-white">

        <table className="w-full table-auto border-separate border-spacing-0 text-xs sm:text-sm min-w-[800px]">

          <thead className="sticky top-0 z-30">

            <tr>

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-left font-semibold">
                S.No.
              </th>

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-left font-semibold w-[200px] sm:w-[240px]">
                Company Name
              </th>

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-center font-semibold">
                Rating
              </th>

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-left font-semibold">
                Group
              </th>

              {/* GST columns hidden for now
              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-left font-semibold">
                GST Type
              </th>

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-left font-semibold">
                GSTIN
              </th>
              */}

              {/* Next Follow Up column hidden
              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-left font-semibold">
                Next Follow Up
              </th>
              */}

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-left font-semibold">
                Field Executive
              </th>

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-left font-semibold">
                Added By
              </th>

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-center font-semibold">
                Notes
              </th>

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-center font-semibold">
                Edit
              </th>

              <th className="sticky top-0 z-30 bg-blue-900 text-white border border-gray-400 p-2 sm:p-3 text-center font-semibold">
                Delete
              </th>

            </tr>

          </thead>

          <tbody>

            {finalParties.map(
              (row, idx) => {

                return (
                  <React.Fragment
                    key={row.id}
                  >

                    <tr
                      className={`border-b ${
                        greenParties.includes(
                          row.id
                        ) ||
                        row.note_updated ==
                          1
                          ? "bg-green-100"
                          : "bg-white"
                      }`}
                    >

                      {/* S.NO */}

                      <td className="border border-gray-300 p-2 text-center">
                        {idx + 1}
                      </td>

                      {/* COMPANY - long names continue on the next line */}

                      <td
                        className="border border-gray-300 p-2 w-[200px] min-w-[200px] sm:w-[240px] sm:min-w-[240px] max-w-[240px] text-blue-600 hover:underline cursor-pointer break-words whitespace-normal"
                        onClick={() => handlePartyClick(row)}
                      >
                        {row.party_ledger_name}
                        {calledFilterActive &&
                          (() => {
                            const calls =
                              matchingCalls(
                                row.party_ledger_name
                              );
                            if (!calls.length) return null;
                            return (
                              <div className="inline-block w-full text-[11px] text-gray-600 no-underline mt-0.5">
                                📞 {calls.length} call
                                {calls.length > 1 ? "s" : ""} · last{" "}
                                {formatDMY(calls[0].date)}
                                {calls[0].username
                                  ? ` by ${calls[0].username}`
                                  : ""}
                                {calls[0].status
                                  ? ` · ${calls[0].status === "Hidden Party" ? "Do Not Call" : calls[0].status}`
                                  : ""}
                              </div>
                            );
                          })()}
                      </td>

                      {/* RATING */}

                      <td className="border border-gray-300 p-2 text-center">

                        <div className="flex items-center justify-center gap-1">

                          {[1, 2, 3, 4, 5].map(
                            (star) => (
                              <span
                                key={star}
                                onClick={() =>
                                  handleRating(
                                    row.id,
                                    star
                                  )
                                }
                                className={`cursor-pointer text-base sm:text-lg ${
                                  (partyRatings[
                                    row.id
                                  ] ||
                                    0) >=
                                  star
                                    ? "text-yellow-500"
                                    : "text-gray-300"
                                }`}
                                title={
                                  (partyRatings[
                                    row.id
                                  ] ||
                                    0) ===
                                  star
                                    ? "Click to remove rating"
                                    : `Rate ${star} star${
                                        star >
                                        1
                                          ? "s"
                                          : ""
                                      }`
                                }
                              >
                                ★
                              </span>
                            )
                          )}

                        </div>

                      </td>

                      {/* GROUP */}

                      <td className="border border-gray-300 p-2">
                        {
                          row.group_name
                        }
                      </td>

                      {/* GST TYPE / GSTIN - hidden for now
                      <td className="border border-gray-300 p-2">
                        {
                          row.gst_registration_type
                        }
                      </td>

                      <td className="border border-gray-300 p-2 break-all">
                        {row.gstin}
                      </td>
                      */}

                      {/* NEXT FOLLOW UP - hidden
                      <td className="border border-gray-300 p-2 whitespace-nowrap">
                        {(() => {
                          const last = latestCall(row.party_ledger_name);
                          const fu = nextFollowUp(row.party_ledger_name);
                          if (!last) return <span className="text-gray-400">-</span>;
                          return (
                            <div className="flex flex-col gap-0.5">
                              {fu ? (
                                <span
                                  className={`font-semibold ${
                                    fu < todayISO
                                      ? "text-red-600"
                                      : fu === todayISO
                                      ? "text-teal-700"
                                      : "text-gray-800"
                                  }`}
                                >
                                  {formatDMY(fu)}
                                  {fu === todayISO
                                    ? " · Today"
                                    : fu < todayISO
                                    ? " · Missed"
                                    : ""}
                                </span>
                              ) : (
                                <span className="text-gray-400">-</span>
                              )}
                              <span className="text-[11px] text-gray-500">
                                {statusLabel(last.status)}
                              </span>
                            </div>
                          );
                        })()}
                      </td>
                      */}

                      {/* FIELD EXECUTIVE */}

                      <td className="border border-gray-300 p-2">
                        {
                          row.field_executive
                        }
                      </td>

                      {/* ADDED BY */}

                      <td className="border border-gray-300 p-2">
                        {
                          row.added_by ||
                          row.addedBy
                        }
                      </td>

                      {/* NOTES */}

                      <td className="border border-gray-300 p-2 text-center">

                        {/* Show "View Notes" only when this party has at least one note */}
                        {(callsByParty[row.party_ledger_name] || []).length > 0 && (
                        <button
                          className="text-blue-600 hover:underline text-xs sm:text-sm whitespace-nowrap"
                          onClick={() =>
                            setNotesParty(
                              {
                                id: row.id,
                                partyLedger:
                                  row.party_ledger_name,
                                readOnly:
                                  false
                              }
                            )
                          }
                        >
                          📝 View Notes
                        </button>
                        )}

                      </td>

                      {/* EDIT */}

                      <td className="border border-gray-300 p-2 text-center">
                        <button
                          onClick={() =>
                            setEditingParty(row)
                          }
                          className="bg-yellow-100 text-yellow-700 px-2 py-1 rounded hover:bg-yellow-500 hover:text-white text-sm transition-colors whitespace-nowrap"
                          title="Edit category and details"
                        >
                          ✏️ Edit
                        </button>
                      </td>

                      {/* DELETE */}

                      <td className="border border-gray-300 p-2 text-center">

                        <button
                          onClick={() =>
                            handleDelete(
                              row.id
                            )
                          }
                          className="bg-red-100 text-red-600 px-2 py-1 rounded hover:bg-red-600 hover:text-white text-sm transition-colors"
                          title="Delete"
                        >
                          🗑️
                        </button>

                      </td>

                    </tr>

                  </React.Fragment>
                );
              }
            )}

          </tbody>

        </table>

      </div>

      {/* =====================================================
          HIDDEN PARTY POPUP
      ====================================================== */}

      <HiddenPartyPopup
        show={
          showHiddenPartyPopup
        }
        setShow={
          setShowHiddenPartyPopup
        }
      />

      {/* =====================================================
          SORRY CALL POPUP
      ====================================================== */}

      <SorryCallPopup
        show={showSorryCall}
        setShow={
          setShowSorryCall
        }
        handlePartyClick={
          handlePartyClick
        }
        partiesWithNotes={
          partiesWithNotes
        }
        highlightedFieldsPerParty={
          highlightedFieldsPerParty
        }
      />

      {/* =====================================================
          ENQUIRY REPORT
      ====================================================== */}

      <EnquiryReport
        show={
          showEnquiryReport
        }
        setShow={
          setShowEnquiryReport
        }
      />

      {/* =====================================================
          CALL LATER POPUP
      ====================================================== */}

      <CallLaterPopup
        show={showCallLater}
        setShow={
          setShowCallLater
        }
        handlePartyClick={
          handlePartyClick
        }
        highlightedFieldsPerParty={
          highlightedFieldsPerParty
        }
        partiesWithNotes={
          partiesWithNotes
        }
      />

      {/* =====================================================
          HIDDEN PARTY POPUP - REFRESH
      ====================================================== */}

      <HiddenPartyPopup
        show={
          showHiddenPartyPopup
        }
        setShow={
          setShowHiddenPartyPopup
        }
        onUnhide={
          fetchParties
        }
      />

      {/* =====================================================
          TODAY'S FOLLOW-UP REMINDER
      ====================================================== */}

      {/* Same z-50 as the notes popup, which is rendered after this one,
          so "Add Note" opens on top of the reminder. */}
      {showFollowUpPopup && (
        <div className="fixed inset-0 bg-black/50 z-[100000] flex items-center justify-center p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-4xl flex flex-col max-h-[90vh]">
            <div className="flex-shrink-0 p-4 border-b flex justify-between items-center gap-2">
              <h2 className="text-lg sm:text-xl font-semibold text-teal-700">
                ⏰ Follow-ups for Today · {formatDMY(todayISO)}
              </h2>
              <button
                onClick={() => setShowFollowUpPopup(false)}
                className="text-red-500 text-3xl font-bold leading-none px-2"
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <div className="flex-1 overflow-auto p-4 space-y-5">
              {[
                { title: "Today", list: followUpsToday, tone: "bg-teal-600" },
                { title: "Missed (follow-up date passed)", list: followUpsOverdue, tone: "bg-red-600" },
              ].map((section) => (
                <div key={section.title}>
                  <h3 className="font-semibold text-gray-800 mb-2">
                    {section.title}{" "}
                    <span className={`${section.tone} text-white text-xs rounded-full px-2 py-0.5`}>
                      {section.list.length}
                    </span>
                  </h3>

                  {section.list.length === 0 ? (
                    <p className="text-sm text-gray-500">Nothing here.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border border-gray-300 text-xs sm:text-sm min-w-[640px]">
                        <thead className="bg-gray-100">
                          <tr>
                            <th className="border p-2 text-left">#</th>
                            <th className="border p-2 text-left">Company</th>
                            <th className="border p-2 text-left">Follow Up</th>
                            <th className="border p-2 text-left">Last Status</th>
                            <th className="border p-2 text-left">Last Note</th>
                            <th className="border p-2 text-left">By</th>
                            <th className="border p-2 text-center">Notes</th>
                          </tr>
                        </thead>
                        <tbody>
                          {section.list.map((p, i) => {
                            const last = latestCall(p.party_ledger_name);
                            return (
                              <tr key={p.id} className="hover:bg-gray-50 align-top">
                                <td className="border p-2">{i + 1}</td>
                                <td
                                  className="border p-2 text-blue-600 hover:underline cursor-pointer"
                                  onClick={() => {
                                    setShowFollowUpPopup(false);
                                    handlePartyClick(p);
                                  }}
                                >
                                  {p.party_ledger_name}
                                </td>
                                <td className="border p-2 whitespace-nowrap">
                                  {formatDMY(nextFollowUp(p.party_ledger_name))}
                                </td>
                                <td className="border p-2">{statusLabel(last?.status)}</td>
                                <td className="border p-2 whitespace-pre-wrap break-words max-w-[260px]">
                                  {last?.note || "-"}
                                </td>
                                <td className="border p-2">{last?.username || "-"}</td>
                                <td className="border p-2 text-center">
                                  <button
                                    className="text-blue-600 hover:underline whitespace-nowrap"
                                    onClick={() =>
                                      setNotesParty({
                                        id: p.id,
                                        partyLedger: p.party_ledger_name,
                                        readOnly: false,
                                      })
                                    }
                                  >
                                    📝 Add Note
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="flex-shrink-0 p-4 border-t bg-gray-50 flex flex-wrap gap-2 justify-end">
              <button
                onClick={() => {
                  setFollowUpFilter("today_overdue");
                  setLastStatusFilter("All");
                  setContactStatus("contacted");
                  setShowFollowUpPopup(false);
                }}
                className="px-4 py-2 rounded bg-teal-600 hover:bg-teal-700 text-white text-sm font-medium"
              >
                Show in table
              </button>
              <button
                onClick={() => setShowFollowUpPopup(false)}
                className="px-4 py-2 rounded bg-red-600 hover:bg-red-700 text-white text-sm font-medium"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================
          NOTES PANEL
      ====================================================== */}

      {notesParty.id && (
        <NewNotesPanel
          partyId={
            notesParty.id
          }
          partyLedger={
            notesParty.partyLedger
          }
          showPopup={true}
          setShowPopup={() =>
            setNotesParty({
              id: null,
              partyLedger: "",
              readOnly: true
            })
          }
          readOnly={
            notesParty.readOnly
          }
          onNoteSaved={
            handleNoteSaved
          }
        />
      )}

    </div>
  );
}

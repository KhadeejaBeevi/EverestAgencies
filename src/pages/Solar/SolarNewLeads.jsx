import Banner from "../../components/Banner/Banner.jsx";

import React, { useEffect, useState } from "react";

import { auth, db } from "../../components/firebase";

import { doc, getDoc } from "firebase/firestore";

import { onAuthStateChanged } from "firebase/auth";

import { apiFetch } from "../../api/apiClient";

import { captureCallEnquiry, callEnquiryMessage, CALL_ENQUIRY_PAGES } from "../../utils/captureCallEnquiry";

import ShopFinderPanel from "../../components/ShopFinder/ShopFinderPanel";

import {
  bestPhone,
  samePhone,
} from "../../components/ShopFinder/shopFinderUtils";

import SolarAssignLeads from "./SolarAssignLeads";

import { FaWhatsapp } from "react-icons/fa";

import WhatsappLogModal from "../../components/SalesOrder/QuotationWise/WhatsappLogModal.jsx";
import ApiTemplateSender from "../../components/WhatsApp/ApiTemplateSender.jsx";
import { useSenderProfile } from "../../components/WhatsApp/senderProfile.js";

import {
  authHeaders,
  getWhatsappMobile,
  openWhatsappChat,
  saveBlob,
} from "../../components/SalesOrder/QuotationWise/quotationUtils";

const API_BASE = "/serverphp/";

// Popups sit above the sticky top menu (z-index 99999 in Banner.css) and
// never grow taller than the window, so the title and × stay visible.
const MODAL_OVERLAY =
  "fixed inset-0 bg-black/50 z-[100000] flex justify-center items-center p-4";

// Lead groups. "Expo" = visitors from an expo. Expo leads are added with
// the SQL file (serverphp/sql/kreepa_expo_2026_leads.sql), which also fills
// expo_name, expo_category, alt_contact_no, product_interest and remarks.
const LEAD_GROUPS = ["Solar Distributors", "Solar Customers", "Expo"];

const EXPO_GROUP = "Expo";

// Customer categories of the expo leads (Expo Category filter).
const EXPO_CATEGORIES = [
  "Solar Vendor / Dealer",
  "Solar Installer / Sub-worker",
  "Distributor / Wholesaler",
  "Electrical Shop / Contractor",
  "Company / Firm",
  "Domestic / Personal Use",
  "Builder / Construction",
  "General Enquiry",
];

// Empty Add Lead form.
const EMPTY_LEAD = {
  lead_type: "New Lead",
  company_name: "",
  address: "",
  decision_maker: "",
  contact_no: "",
  group_name: "",
  sales_coordinator: "",
  field_executive: "",
};

// Call status choices. The note popup and the Status filter both use this
// list, so a status added here appears in both.
const CALL_STATUSES = [
  "Not Contacted",
  "No Response",
  "Call Back",
  "Interested",
  "Not Interested",
  "Do Not Call",
  "Busy",
  "Switched Off",
  "Wrong Number",
  "Meeting Scheduled",
  "Quotation Sent",
  "Converted",
  "Lost Client",
  "Existing Customer",
];

// Statuses with no next call: Follow Up Date / Time are disabled and not saved.
const NO_FOLLOWUP_STATUSES = ["Lost Client"];

// "YYYY-MM-DD" one month later. A day the next month does not have moves to
// its last day (31 Jan -> 28/29 Feb). Empty date = from today.
const addOneMonth = (dateStr) => {
  const base = dateStr ? new Date(`${dateStr}T00:00:00`) : new Date();
  const day = base.getDate();
  const next = new Date(base.getFullYear(), base.getMonth() + 1, 1);
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  next.setDate(Math.min(day, lastDay));

  const pad = (v) => String(v).padStart(2, "0");
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
};

const statusBadgeClass = (status) =>
  status === "Interested"
    ? "bg-green-100 text-green-700"
    : status === "Converted"
    ? "bg-emerald-200 text-emerald-800"
    : status === "Meeting Scheduled" || status === "Quotation Sent"
    ? "bg-indigo-100 text-indigo-700"
    : status === "Existing Customer"
    ? "bg-blue-100 text-blue-700"
    : status === "Lost Client"
    ? "bg-orange-100 text-orange-700"
    : status === "Do Not Call"
    ? "bg-red-100 text-red-700"
    : status === "Call Back"
    ? "bg-yellow-100 text-yellow-700"
    : status === "No Response"
    ? "bg-amber-100 text-amber-800"
    : "bg-gray-100 text-gray-700";

// Ready-made notes for the "Quick note" dropdown in the notes popup
// (same idea as New Lead GEN).
const SOLAR_PRESET_NOTES = [
  "Called, no response.",
  "The call was not connected. Have shared the details via WhatsApp and also tried reaching out through WhatsApp.",
  "Asked to share details in WhatsApp.",
  "Solar catalog shared on WhatsApp.",
  "Asked to call back later.",
  "Requested a quotation.",
  "Will discuss and revert.",
  "Site visit to be scheduled.",
  "Not yet. Will update if anything comes up.",
  "Compared to other options, rates are quite high, so not interested.",
  "Already has a solar supplier.",
  "Not interested, don't call any more.",
];

// Notes a user saved to their own Quick note list. Kept in this browser
// (localStorage), one list per user name. Separate from New Lead GEN's list.
const solarSavedNotesKey = (user) => `solarQuickNotes:${user || "default"}`;

const loadSolarSavedNotes = (user) => {
  try {
    const list = JSON.parse(localStorage.getItem(solarSavedNotesKey(user)) || "[]");
    return Array.isArray(list) ? list.filter((t) => typeof t === "string") : [];
  } catch {
    return [];
  }
};

const storeSolarSavedNotes = (user, list) => {
  try {
    localStorage.setItem(solarSavedNotesKey(user), JSON.stringify(list));
  } catch (err) {
    console.error("Could not save quick notes:", err);
  }
};

const shortNoteText = (text) =>
  text.length > 70 ? `${text.slice(0, 67)}...` : text;

const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

const isMobileDevice = () =>
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");

const getCatalogFileName = (catalog) =>
  `${
    String(catalog?.name || "")
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "Solar Catalog"
  }.pdf`;

// Fetches a catalog PDF as a Blob. The saved link may point at another
// address (www / http / XAMPP's localhost), which the browser blocks, so
// the file is first loaded through this site's own /serverphp/ path
// (on `npm run dev` Vite forwards that to XAMPP's /everest/serverphp).
const loadCatalogPdf = async (url) => {
  const candidates = [];

  try {
    const parsed = new URL(url, window.location.href);
    const path = `${parsed.pathname}${parsed.search}`;
    const serverphpAt = path.indexOf(API_BASE);

    if (serverphpAt >= 0) candidates.push(path.slice(serverphpAt));
    if (parsed.origin !== window.location.origin) candidates.push(path);
    candidates.push(parsed.href);
  } catch {
    candidates.push(url);
  }

  const errors = [];

  for (const candidate of new Set(candidates)) {
    try {
      const response = await fetch(candidate, { credentials: "same-origin" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const blob = await response.blob();
      const head = await blob.slice(0, 5).text();
      if (head !== "%PDF-") throw new Error("not a PDF file");

      return blob.type === "application/pdf"
        ? blob
        : new Blob([blob], { type: "application/pdf" });
    } catch (error) {
      errors.push(`${candidate}: ${error.message || error}`);
    }
  }

  throw new Error(errors.join(" | "));
};

const DEFAULT_SOLAR_TEMPLATES = [
  {
    id: "solar-intro",
    name: "Solar Introduction",
    message:
      "Dear {decision_maker},\n\nGreetings from *Everest Agencies*, Cochin!\n\nWe are a trusted, authorised electrical dealer at Chidambaram Chambers, Doraiswamy Iyer Road, Cochin. We supply industrial and domestic electrical goods, U.G. cables, switches, starters, motors, control panel accessories and complete *solar systems*.\n\nFor {company_name}, we can offer:\n☀️ Complete solar systems from one supplier\n✅ Genuine products from leading brands\n💰 Competitive dealer pricing\n🤝 Prompt support from our Cochin team\n\nOur solar catalog:\n{catalog_link}\n\nReply to this message or call us on 9249181466 for details and a quotation.\n\nRegards,\n{sender_name}\nEverest Agencies\nChidambaram Chambers, Doraiswamy Iyer Road, Cochin - 682 035\nwww.everestagencies.com",
  },
  {
    id: "solar-catalog",
    name: "Catalog Share",
    message:
      "Dear {decision_maker},\n\nAs discussed, here is our {catalog_name}:\n{catalog_link}\n\nRegards,\n{sender_name}\nEverest Agencies",
  },
  {
    id: "solar-followup",
    name: "Follow Up",
    message:
      "Dear {decision_maker},\n\nThis is {sender_name} from Everest Agencies, following up on our solar products for {company_name}. Please let us know a convenient time to discuss.\n\nRegards,\n{sender_name}\nEverest Agencies",
  },
];

const SolarNewLeads = () => {
  const [leads, setLeads] = useState([]);

  const [showShopFinder, setShowShopFinder] = useState(false);

  const [permissions, setPermissions] = useState([]);

  const [loading, setLoading] = useState(true);

  const [editLeadId, setEditLeadId] = useState(null);

  const [search, setSearch] = useState("");

  const [userRole, setUserRole] = useState("");

  const [followupDate, setFollowupDate] = useState("");

  const [callStatus, setCallStatus] = useState("Not Contacted");

  // "Yes" = the customer gave an enquiry on this call. Saving the call then
  // adds the enquiry to Enquiry Capture.
  const [callEnquired, setCallEnquired] = useState("No");

  const [districtFilter, setDistrictFilter] = useState("All");

  const [groupFilter, setGroupFilter] = useState("All");

  // Shown when Group = Expo: "All" or a Customer Category.
  const [expoCategoryFilter, setExpoCategoryFilter] = useState("All");

  const [leadTypeFilter, setLeadTypeFilter] = useState("All");

  const [coordinatorFilter, setCoordinatorFilter] = useState("All");

  const [executiveFilter, setExecutiveFilter] = useState("All");

  const [statusFilter, setStatusFilter] = useState("All");

  // Lead assignment (Admin). "All", "unassigned" or a member's uid.
  const [assignedFilter, setAssignedFilter] = useState("All");
  const [showAssignModal, setShowAssignModal] = useState(false);

  // Lost Client report popup
  const [showLostReport, setShowLostReport] = useState(false);
  const [lostSearch, setLostSearch] = useState("");
  const [lostCoordinator, setLostCoordinator] = useState("All");
  const [lostExecutive, setLostExecutive] = useState("All");

  const [selectedLetter, setSelectedLetter] = useState("All");

  const [showAddModal, setShowAddModal] = useState(false);

  const [showNotesModal, setShowNotesModal] = useState(false);

  const [noteDate, setNoteDate] = useState("");

  const [selectedLead, setSelectedLead] = useState(null);

  const [notes, setNotes] = useState([]);

  const [newNote, setNewNote] = useState("");

  // Asked for when the call status is "Quotation Sent" / "Converted".
  const [quotationNo, setQuotationNo] = useState("");
  const [invoiceNo, setInvoiceNo] = useState("");

  // Calls by Date popup
  const todayStr = () => {
    const d = new Date();
    const pad = (v) => String(v).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  const [showCallsModal, setShowCallsModal] = useState(false);
  const [callsDate, setCallsDate] = useState(todayStr());
  const [callsTab, setCallsTab] = useState("done");
  const [callsDone, setCallsDone] = useState([]);
  const [callsLoading, setCallsLoading] = useState(false);
  const [callsError, setCallsError] = useState("");

  // Logged-in user's name (WhatsApp {sender_name} and send log).
  const [loggedInUser, setLoggedInUser] = useState("");
  // Logged-in user's mobile from their profile (WhatsApp {sender_mobile}).
  const senderProfile = useSenderProfile();

  // Quick notes the user saved (notes popup).
  const [savedNotes, setSavedNotes] = useState([]);
  const [manageSavedNotes, setManageSavedNotes] = useState(false);

  // WhatsApp
  const [showWhatsappModal, setShowWhatsappModal] = useState(false);
  const [whatsappLead, setWhatsappLead] = useState(null);
  const [whatsappTemplates, setWhatsappTemplates] = useState(
    DEFAULT_SOLAR_TEMPLATES
  );
  const [catalogs, setCatalogs] = useState([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState(
    DEFAULT_SOLAR_TEMPLATES[0].id
  );
  const [selectedCatalogId, setSelectedCatalogId] = useState("");
  const [whatsappMessage, setWhatsappMessage] = useState("");
  // "api": sent at once from the user's business WhatsApp number (approved
  // Meta template). "app": opens WhatsApp on this device (free text).
  const [whatsappSendMode, setWhatsappSendMode] = useState("app");
  // Bulk WhatsApp (business number): leads ticked in the list.
  const [selectedLeadIds, setSelectedLeadIds] = useState([]);
  const [showBulkWhatsapp, setShowBulkWhatsapp] = useState(false);
  const [showWhatsappManager, setShowWhatsappManager] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [catalogName, setCatalogName] = useState("");
  const [catalogFile, setCatalogFile] = useState(null);
  const [whatsappSaving, setWhatsappSaving] = useState(false);

  // Send the catalog as a PDF file instead of a link. The PDF is fetched
  // BEFORE the button is clicked: browsers only allow sharing/downloading
  // a file straight from a click.
  const [attachPdf, setAttachPdf] = useState(true);
  const [catalogBlobs, setCatalogBlobs] = useState({});
  const [catalogBlobStatus, setCatalogBlobStatus] = useState({
    id: "",
    loading: false,
    error: "",
  });
  const [catalogBlobRetry, setCatalogBlobRetry] = useState(0);

  // WhatsApp send log: the shared whatsapp_send_log.php, solar entries only.
  const [whatsappLog, setWhatsappLog] = useState([]);
  const [whatsappLogLoading, setWhatsappLogLoading] = useState(false);
  const [showWhatsappLog, setShowWhatsappLog] = useState(false);
  const [whatsappLogInitialSearch, setWhatsappLogInitialSearch] = useState("");

  const [newLead, setNewLead] = useState(EMPTY_LEAD);

  // Only Admin sees Assign Leads, the Assigned To filter and Delete.
  const isAdmin = userRole?.toLowerCase()?.trim() === "admin";

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!user) {
        setUserRole("");
        setLoggedInUser("");
        return;
      }

      try {
        // Logged-in user's name for WhatsApp messages and the send log.
        const nameSnap = await getDoc(doc(db, "Users", user.uid));
        const nameData = nameSnap.exists() ? nameSnap.data() : {};

        setLoggedInUser(
          [nameData.firstName, nameData.lastName].filter(Boolean).join(" ").trim() ||
            nameData.name ||
            user.displayName ||
            user.email ||
            "User"
        );

        const roleRef = doc(db, "roles", user.uid);

        const roleSnap = await getDoc(roleRef);

        if (roleSnap.exists()) {
          const adminRole = roleSnap.data().role || "";

          if (adminRole.toLowerCase().trim() === "admin") {
            setUserRole("admin");

            return;
          }
        }

        const userRef = doc(db, "Users", user.uid);

        const userSnap = await getDoc(userRef);

        if (userSnap.exists()) {
          const userData = userSnap.data();

          console.log("USER DATA:", userData);

          setUserRole(userData.role || "");

          setPermissions(userData.permissions || []);
        }
      } catch (err) {
        console.log(err);
      }
    });

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    apiFetch(`${API_BASE}get_solar_leads.php`)
      .then((res) => res.json())
      .then((data) => {
        console.log("SOLAR LEADS:", data);

        setLeads(Array.isArray(data) ? data : []);
        setLoading(false);
      })
      .catch((err) => {
        console.log("FETCH ERROR:", err);

        setLeads([]);
        setLoading(false);
      });
  }, []);

  const deleteNote = async (noteId) => {
    if (!window.confirm("Delete this note?")) return;

    try {
      const response = await apiFetch(`${API_BASE}delete_solar_note.php`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          note_id: noteId,
        }),
      });

      const result = await response.json();

      if (result.success) {
        openNotes(selectedLead);
      }
    } catch (error) {
      console.error(error);
    }
  };

  const getDistrict = (address) => {
    if (!address) return "";

    const districts = [
      "Thiruvananthapuram",
      "Kollam",
      "Pathanamthitta",
      "Alappuzha",
      "Kottayam",
      "Idukki",
      "Ernakulam",
      "Thrissur",
      "Palakkad",
      "Malappuram",
      "Kozhikode",
      "Wayanad",
      "Kannur",
      "Kasaragod",
    ];

    const found = districts.find((district) =>
      address.toLowerCase().includes(district.toLowerCase())
    );

    return found || "Others";
  };

  const districts = [
    ...new Set(leads.map((item) => getDistrict(item.address))),
  ].sort();

  // ---------- Expo ----------


  // Categories on the Expo Category filter: the standard list first, then
  // any other category found on the leads.
  const expoCategories = [
    ...new Set([
      ...EXPO_CATEGORIES,
      ...leads
        .filter((item) => item.group_name === EXPO_GROUP && item.expo_category)
        .map((item) => item.expo_category),
    ]),
  ];

  // ---------- Lead assignment ----------

  // Members on the Assigned To filter: [uid, name], A–Z.
  const assignedMembers = [
    ...new Map(
      leads
        .filter((item) => item.assigned_uid)
        .map((item) => [item.assigned_uid, item.assigned_name || item.assigned_uid])
    ),
  ].sort((a, b) => String(a[1]).localeCompare(String(b[1])));

  // Saved in the Assign Leads popup: update the rows on screen too.
  const applyAssignments = (assignments) => {
    const byId = new Map(assignments.map((a) => [String(a.id), a]));

    setLeads((prev) =>
      prev.map((lead) => {
        const a = byId.get(String(lead.id));

        return a
          ? {
              ...lead,
              assigned_uid: a.uid || null,
              assigned_name: a.uid ? a.name : null,
            }
          : lead;
      })
    );
  };

  const filteredLeads = Array.isArray(leads)
    ? leads
        .filter((item) => {
          // Search box matches name, phone, address, people, group, source
          // and status. Phone numbers also match ignoring spaces/dashes/+91.
          const term = search.trim().toLowerCase();
          const termDigits = term.replace(/\D/g, "");
          const matchesSearch =
            !term ||
            [
              item.company_name,
              item.contact_no,
              item.alt_contact_no,
              item.address,
              item.decision_maker,
              item.group_name,
              item.sales_coordinator,
              item.field_executive,
              item.source,
              item.call_status,
              item.lead_type,
              item.assigned_name,
              item.quotation_no,
              item.invoice_no,
              item.expo_name,
              item.expo_category,
              item.product_interest,
              item.remarks,
            ].some((value) =>
              String(value || "").toLowerCase().includes(term)
            ) ||
            (termDigits.length >= 3 &&
              [item.contact_no, item.alt_contact_no].some((phone) =>
                String(phone || "")
                  .replace(/\D/g, "")
                  .includes(termDigits)
              ));

          const matchesGroup =
            groupFilter === "All" || item.group_name === groupFilter;

          // Expo Category filter (only shown when Group = Expo).
          const matchesExpoCategory =
            groupFilter !== EXPO_GROUP ||
            expoCategoryFilter === "All" ||
            (item.expo_category || "") === expoCategoryFilter;

          const matchesCoordinator =
            coordinatorFilter === "All" ||
            item.sales_coordinator === coordinatorFilter;

          const matchesExecutive =
            executiveFilter === "All" ||
            item.field_executive === executiveFilter;

          // Lead Type filter. Adding a note turns "New Lead" into
          // "Contacted Lead" and "Old Lead" into "Contacted Lead (Old)"
          // (add_solar_note.php), so the "all_*" choices group them.
          const leadType = item.lead_type || "";
          const matchesLeadType =
            leadTypeFilter === "All" ||
            (leadTypeFilter === "all_new" &&
              (leadType === "New Lead" || leadType === "Contacted Lead")) ||
            (leadTypeFilter === "all_old" &&
              (leadType === "Old Lead" ||
                leadType === "Contacted Lead (Old)")) ||
            (leadTypeFilter === "all_contacted" &&
              (leadType === "Contacted Lead" ||
                leadType === "Contacted Lead (Old)")) ||
            leadType === leadTypeFilter;

          const matchesStatus =
            statusFilter === "All" ||
            (item.call_status || "Not Contacted") === statusFilter;

          // Assigned To filter (Admin).
          const matchesAssigned =
            assignedFilter === "All" ||
            (assignedFilter === "unassigned"
              ? !item.assigned_uid
              : item.assigned_uid === assignedFilter);

          const matchesLetter =
            selectedLetter === "All" ||
            item.company_name?.charAt(0)?.toUpperCase() === selectedLetter;

          const matchesDistrict =
            districtFilter === "All" ||
            getDistrict(item.address) === districtFilter;

          return (
            matchesSearch &&
            matchesGroup &&
            matchesExpoCategory &&
            matchesCoordinator &&
            matchesExecutive &&
            matchesLetter &&
            matchesLeadType &&
            matchesStatus &&
            matchesAssigned &&
            matchesDistrict
          );
        })
        .sort((a, b) =>
          (a.company_name || "").localeCompare(b.company_name || "")
        )
    : [];

  const alphabets = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

  // ---------- Lost Client report ----------
  const lostClients = Array.isArray(leads)
    ? leads.filter((item) => item.call_status === "Lost Client")
    : [];

  const lostCount = lostClients.length;

  const lostRows = lostClients.filter((item) => {
    const term = lostSearch.trim().toLowerCase();
    const matchesSearch =
      !term ||
      [
        item.company_name,
        item.contact_no,
        item.address,
        item.decision_maker,
      ].some((v) => String(v || "").toLowerCase().includes(term));

    return (
      matchesSearch &&
      (lostCoordinator === "All" || item.sales_coordinator === lostCoordinator) &&
      (lostExecutive === "All" || item.field_executive === lostExecutive)
    );
  });

  const downloadLostReport = () => {
    const header = [
      "No",
      "Company",
      "Decision Maker",
      "Contact",
      "Address",
      "District",
      "Group",
      "Sales Coordinator",
      "Field Executive",
      "Lead Type",
      "Last Follow-up",
    ];

    const lines = lostRows.map((item, i) =>
      [
        i + 1,
        item.company_name,
        item.decision_maker,
        item.contact_no,
        item.address,
        getDistrict(item.address),
        item.group_name,
        item.sales_coordinator,
        item.field_executive,
        item.lead_type,
        String(item.followup_date || "").slice(0, 10),
      ]
        .map(csvCell)
        .join(",")
    );

    const csv = "﻿" + [header.map(csvCell).join(","), ...lines].join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `Solar_Lost_Clients_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const resetFilters = () => {
    setSearch("");

    setGroupFilter("All");

    setExpoCategoryFilter("All");

    setCoordinatorFilter("All");

    setExecutiveFilter("All");

    setSelectedLetter("All");

    setLeadTypeFilter("All");

    setDistrictFilter("All");

    setStatusFilter("All");

    setAssignedFilter("All");
  };

  const deleteLead = async (id) => {
    const confirmDelete = window.confirm("Delete this lead?");

    if (!confirmDelete) return;

    try {
      const response = await apiFetch(`${API_BASE}delete_solar_lead.php`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          id,
        }),
      });

      const result = await response.json();

      console.log(result);

      if (result.success !== false) {
        setLeads((prev) => prev.filter((item) => item.id !== id));
      }
    } catch (error) {
      console.log("DELETE ERROR:", error);

      alert(error.message || "Delete failed");
    }
  };

  const handleChange = (e) => {
    setNewLead({
      ...newLead,

      [e.target.name]: e.target.value,
    });
  };

  const openNotes = async (lead) => {
    setSelectedLead(lead);

    setCallEnquired("No");

    setShowNotesModal(true);

    try {
      const response = await apiFetch(
        `${API_BASE}get_solar_notes.php?lead_id=${lead.id}`
      );

      const data = await response.json();

      setNotes(Array.isArray(data) ? data : []);
    } catch (error) {
      console.log(error);

      setNotes([]);
    }
  };

  // ---------- Quick notes ----------

  // Load this user's saved quick notes once the name is known.
  useEffect(() => {
    setSavedNotes(loadSolarSavedNotes(loggedInUser));
  }, [loggedInUser]);

  const updateSavedNotes = (list) => {
    setSavedNotes(list);
    storeSolarSavedNotes(loggedInUser, list);
  };

  // Ready-made / saved note goes into the box (new line if text is there).
  const addQuickNote = (text) => {
    setNewNote((prev) => (prev.trim() ? `${prev.trimEnd()}\n${text}` : text));
  };

  const saveCurrentNote = () => {
    const text = newNote.trim();
    if (!text) {
      alert("Type a note first, then save it to Quick notes.");
      return;
    }
    const all = [...SOLAR_PRESET_NOTES, ...savedNotes].map((t) => t.toLowerCase());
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

  // e.g. Lost Client: no follow-up.
  const followupDisabled = NO_FOLLOWUP_STATUSES.includes(callStatus);

  // Choosing such a status clears the follow-up fields.
  const changeCallStatus = (status) => {
    setCallStatus(status);

    if (NO_FOLLOWUP_STATUSES.includes(status)) {
      setFollowupDate("");
    }

    // Converted: next follow-up one month after the note date (or today).
    if (status === "Converted") {
      setFollowupDate(addOneMonth(noteDate));
    }

    // No Response: fill the note if nothing is typed yet.
    if (status === "No Response" && !newNote.trim()) {
      setNewNote("Called, no response.");
    }
  };

  // Note Date changed while Converted is chosen: move the follow-up with it.
  const changeNoteDate = (date) => {
    setNoteDate(date);

    if (callStatus === "Converted" && date) {
      setFollowupDate(addOneMonth(date));
    }
  };

  const addNote = async () => {
    if (!newNote.trim() || !noteDate || (!followupDisabled && !followupDate)) {
      alert("Enter note, note date and follow up date");

      return;
    }

    if (callStatus === "Quotation Sent" && !quotationNo.trim()) {
      alert("Enter the quotation number");
      return;
    }

    if (callStatus === "Converted" && !invoiceNo.trim()) {
      alert("Enter the invoice number");
      return;
    }

    // Lost Client etc.: saved with no follow-up date / time.
    const noteFollowupDate = followupDisabled ? null : followupDate;

    const noteQuotationNo =
      callStatus === "Quotation Sent" ? quotationNo.trim() : "";
    const noteInvoiceNo = callStatus === "Converted" ? invoiceNo.trim() : "";

    try {
      const response = await apiFetch(`${API_BASE}add_solar_note.php`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          lead_id: selectedLead.id,

          note: newNote,

          added_by: loggedInUser,

          note_date: noteDate,

          followup_date: noteFollowupDate,

          call_status: callStatus,

          quotation_no: noteQuotationNo,

          invoice_no: noteInvoiceNo,
        }),
      });

      const result = await response.json();

      if (result.success) {
        // Enquiry got on this call -> straight into Enquiry Capture.
        if (callEnquired === "Yes") {
          captureCallEnquiry({
            sourcePage: CALL_ENQUIRY_PAGES.SOLAR_NEW_LEADS,
            sourceRef: `solar_lead:${selectedLead.id}`,
            customerName: selectedLead.company_name || selectedLead.decision_maker,
            phoneNumber: selectedLead.contact_no,
            address: selectedLead.address,
            description:
              selectedLead.decision_maker && selectedLead.company_name
                ? `Contact: ${selectedLead.decision_maker}\n${newNote}`
                : newNote,
            addedBy: loggedInUser,
            enquiryDate: noteDate,
          }).then((captured) => alert(callEnquiryMessage(captured)));
        }

        const newNoteObj = {
          id: result.id,

          note: newNote,

          added_by: loggedInUser,

          note_date: noteDate,

          followup_date: noteFollowupDate,

          call_status: callStatus,

          quotation_no: noteQuotationNo,

          invoice_no: noteInvoiceNo,

          created_at: new Date().toLocaleString(),
        };

        setNotes([newNoteObj, ...notes]);

        // Same changes add_solar_note.php makes to the lead row.
        setLeads((prev) =>
          prev.map((lead) =>
            String(lead.id) === String(selectedLead.id)
              ? {
                  ...lead,
                  followup_date: noteFollowupDate,
                  // Latest call date shown in the table.
                  last_call_date:
                    String(lead.last_call_date || "") > noteDate
                      ? lead.last_call_date
                      : noteDate,
                  call_status: callStatus,
                  quotation_no: noteQuotationNo || lead.quotation_no,
                  invoice_no: noteInvoiceNo || lead.invoice_no,
                  lead_type:
                    lead.lead_type === "New Lead"
                      ? "Contacted Lead"
                      : lead.lead_type === "Old Lead"
                      ? "Contacted Lead (Old)"
                      : lead.lead_type,
                }
              : lead
          )
        );

        if (showCallsModal) loadCalls(callsDate);

        setNewNote("");

        setNoteDate("");

        setFollowupDate("");

        setCallStatus("Not Contacted");

        setCallEnquired("No");

        setQuotationNo("");

        setInvoiceNo("");
      }
    } catch (error) {
      console.log(error);

      alert(error.message || "Could not add note");
    }
  };

  // ---------- Calls by Date ----------

  const loadCalls = async (date) => {
    setCallsLoading(true);
    setCallsError("");

    try {
      const response = await apiFetch(
        `${API_BASE}get_solar_calls.php?date=${encodeURIComponent(date)}`
      );
      const result = await response.json();

      if (!result?.success) throw new Error(result?.message || "Load failed");

      setCallsDone(Array.isArray(result.data) ? result.data : []);
    } catch (error) {
      console.log("CALLS LOAD ERROR:", error);
      setCallsDone([]);
      setCallsError(`Could not load calls (${error.message}).`);
    } finally {
      setCallsLoading(false);
    }
  };

  const openCallsModal = (date = todayStr()) => {
    setCallsDate(date);
    setCallsTab("done");
    setShowCallsModal(true);
    loadCalls(date);
  };

  const changeCallsDate = (date) => {
    if (!date) return;
    setCallsDate(date);
    loadCalls(date);
  };

  const shiftCallsDate = (days) => {
    const d = new Date(`${callsDate}T00:00:00`);
    d.setDate(d.getDate() + days);
    const pad = (v) => String(v).padStart(2, "0");
    changeCallsDate(
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    );
  };

  // Follow-ups due on the chosen date come from the lead rows.
  const callsDue = leads
    .filter((lead) => String(lead.followup_date || "").slice(0, 10) === callsDate)
    .sort((a, b) =>
      String(a.company_name || "").localeCompare(String(b.company_name || ""))
    );

  // ---------- Bulk WhatsApp selection ----------
  const selectedLeadSet = new Set(selectedLeadIds.map(String));
  const selectedLeads = (Array.isArray(leads) ? leads : []).filter((lead) =>
    selectedLeadSet.has(String(lead.id))
  );
  const allVisibleLeadsSelected =
    filteredLeads.length > 0 &&
    filteredLeads.every((lead) => selectedLeadSet.has(String(lead.id)));

  const toggleLeadSelection = (lead) => {
    const id = String(lead.id);
    setSelectedLeadIds((prev) =>
      prev.map(String).includes(id) ? prev.filter((item) => String(item) !== id) : [...prev, id]
    );
  };

  const toggleSelectAllLeads = () => {
    const visibleIds = filteredLeads.map((lead) => String(lead.id));
    const visibleSet = new Set(visibleIds);
    setSelectedLeadIds((prev) =>
      allVisibleLeadsSelected
        ? prev.filter((id) => !visibleSet.has(String(id)))
        : [...new Set([...prev.map(String), ...visibleIds])]
    );
  };

  const openBulkWhatsapp = async () => {
    if (!selectedLeads.length) return;
    setShowBulkWhatsapp(true);
    const data = await fetchWhatsappData();
    const catalog =
      data.catalogs.find((item) => String(item.id) === String(selectedCatalogId)) ||
      data.catalogs[0];
    setSelectedCatalogId(catalog ? String(catalog.id) : "");
  };

  // Template fields for one lead (same as the single-lead popup).
  const solarLeadFields = (lead, catalog) => ({
    decision_maker: { label: "Contact person", value: lead?.decision_maker || "Sir/Madam" },
    company_name: { label: "Company name", value: lead?.company_name || "" },
    contact_no: { label: "Contact number", value: lead?.contact_no || "" },
    sender_name: { label: "Your name", value: loggedInUser || "" },
    catalog_name: { label: "Catalog name", value: catalog?.name || "" },
    catalog_link: { label: "Catalog link", value: catalog?.url || "" },
  });

  const openNotesFromCalls = (leadId) => {
    const lead = leads.find((item) => String(item.id) === String(leadId));
    if (lead) openNotes(lead);
  };

  // ---------- WhatsApp templates / catalog PDFs (solar_whatsapp.php) ----------

  const postWhatsapp = async (body) => {
    const isForm = body instanceof FormData;

    const response = await apiFetch(`${API_BASE}solar_whatsapp.php`, {
      method: "POST",
      headers: {
        ...(isForm ? {} : { "Content-Type": "application/json" }),
        ...(await authHeaders()),
      },
      body: isForm ? body : JSON.stringify(body),
    });

    // PHP warnings (e.g. a PDF over post_max_size) are printed as HTML in
    // front of the JSON. Read the JSON after them, or show the warning.
    const text = await response.text();
    let result;

    try {
      result = JSON.parse(text);
    } catch {
      const jsonStart = text.indexOf('{"');

      try {
        result = JSON.parse(text.slice(jsonStart));
      } catch {
        result = null;
      }

      const warning = text
        .slice(0, jsonStart >= 0 ? jsonStart : undefined)
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();

      if (!result || (!result.success && warning)) {
        throw new Error(warning.slice(0, 400) || "Invalid server response");
      }
    }

    if (!result.success) {
      throw new Error(result.message || "Request failed");
    }

    return result;
  };

  const fetchWhatsappData = async () => {
    try {
      const result = await postWhatsapp({ action: "list" });

      const templates =
        Array.isArray(result.templates) && result.templates.length
          ? result.templates
          : DEFAULT_SOLAR_TEMPLATES;

      setWhatsappTemplates(templates);
      setCatalogs(Array.isArray(result.catalogs) ? result.catalogs : []);

      return { templates, catalogs: result.catalogs || [] };
    } catch (error) {
      console.log("WHATSAPP LOAD ERROR:", error);
      return { templates: whatsappTemplates, catalogs };
    }
  };

  const buildWhatsappMessage = (
    template,
    catalog,
    lead,
    asAttachment = attachPdf
  ) => {
    if (!template || !lead) return "";

    const values = {
      company_name: lead.company_name || "",
      decision_maker: lead.decision_maker || "Sir/Madam",
      contact_no: lead.contact_no || "",
      catalog_name: catalog?.name || "solar catalog",
      // When the PDF itself is sent, the message carries no link.
      catalog_link: !catalog
        ? ""
        : asAttachment
        ? `📎 ${catalog.name || "Catalog"} (PDF attached)`
        : catalog.url || "",
      sender_name: loggedInUser || "",
      sender_mobile: senderProfile.mobile || "",
    };

    return String(template.message || "")
      .replace(/\{(\w+)\}/g, (match, key) =>
        key in values ? values[key] : match
      )
      // Drop lines left empty when there is no catalog link.
      .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, "\n\n")
      .trim();
  };

  const openWhatsappModal = async (lead) => {
    setWhatsappLead(lead);
    setShowWhatsappModal(true);
    setShowWhatsappManager(false);
    setEditingTemplate(null);

    const data = await fetchWhatsappData();

    const template =
      data.templates.find((item) => item.id === selectedTemplateId) ||
      data.templates[0];
    const catalog =
      data.catalogs.find(
        (item) => String(item.id) === String(selectedCatalogId)
      ) || data.catalogs[0];

    setSelectedTemplateId(template?.id || "");
    setSelectedCatalogId(catalog ? String(catalog.id) : "");
    setWhatsappMessage(buildWhatsappMessage(template, catalog, lead));
  };

  const selectedTemplate = whatsappTemplates.find(
    (item) => item.id === selectedTemplateId
  );
  const selectedCatalog = catalogs.find(
    (item) => String(item.id) === String(selectedCatalogId)
  );

  const changeWhatsappTemplate = (templateId) => {
    setSelectedTemplateId(templateId);
    setWhatsappMessage(
      buildWhatsappMessage(
        whatsappTemplates.find((item) => item.id === templateId),
        selectedCatalog,
        whatsappLead
      )
    );
  };

  const changeWhatsappCatalog = (catalogId) => {
    setSelectedCatalogId(catalogId);
    setWhatsappMessage(
      buildWhatsappMessage(
        selectedTemplate,
        catalogs.find((item) => String(item.id) === String(catalogId)),
        whatsappLead
      )
    );
  };

  const changeAttachPdf = (checked) => {
    setAttachPdf(checked);
    setWhatsappMessage(
      buildWhatsappMessage(
        selectedTemplate,
        selectedCatalog,
        whatsappLead,
        checked
      )
    );
  };

  // Load the selected catalog PDF so "Open WhatsApp" can attach it.
  useEffect(() => {
    if (!showWhatsappModal || !attachPdf || !selectedCatalog?.url) return;

    const id = String(selectedCatalog.id);
    if (catalogBlobs[id]) return;

    let cancelled = false;
    setCatalogBlobStatus({ id, loading: true, error: "" });

    loadCatalogPdf(selectedCatalog.url)
      .then((blob) => {
        if (cancelled) return;
        setCatalogBlobs((prev) => ({ ...prev, [id]: blob }));
        setCatalogBlobStatus({ id, loading: false, error: "" });
      })
      .catch((error) => {
        if (cancelled) return;
        console.log("CATALOG PDF LOAD ERROR:", error);
        setCatalogBlobStatus({
          id,
          loading: false,
          error: `Could not load the catalog PDF (${error.message}).`,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    showWhatsappModal,
    attachPdf,
    selectedCatalog?.id,
    selectedCatalog?.url,
    catalogBlobs,
    catalogBlobRetry,
  ]);

  const selectedCatalogBlob = selectedCatalog
    ? catalogBlobs[String(selectedCatalog.id)]
    : null;
  const willAttachPdf = attachPdf && !!selectedCatalog;
  const catalogBlobPending =
    willAttachPdf &&
    !selectedCatalogBlob &&
    catalogBlobStatus.id === String(selectedCatalog?.id);
  const catalogPdfLoading = catalogBlobPending && catalogBlobStatus.loading;
  const catalogPdfError = catalogBlobPending ? catalogBlobStatus.error : "";

  const fetchWhatsappLog = async () => {
    setWhatsappLogLoading(true);

    try {
      const response = await apiFetch(`${API_BASE}whatsapp_send_log.php`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "list", module: "solar" }),
      });

      const result = await response.json();

      if (result?.success && Array.isArray(result.data)) {
        setWhatsappLog(result.data);
      }
    } catch (error) {
      console.log("WHATSAPP LOG ERROR:", error);
    } finally {
      setWhatsappLogLoading(false);
    }
  };

  useEffect(() => {
    fetchWhatsappLog();
  }, []);

  const openWhatsappLog = (search = "") => {
    setWhatsappLogInitialSearch(search);
    setShowWhatsappLog(true);
    fetchWhatsappLog();
  };

  // Fire-and-forget, like Quotation Wise: never blocks opening WhatsApp.
  // WhatsApp does not report whether Send was pressed, so an entry means
  // the chat was opened with this message.
  const logWhatsappSend = (number, pdfAttached, overrides = {}) => {
    const entry = {
      module: "solar",
      lead_id: String(whatsappLead?.id || ""),
      party_name: whatsappLead?.company_name || "",
      customer_name: whatsappLead?.decision_maker || "",
      mobile: number,
      send_type: "template",
      template_id: selectedTemplate?.id || "",
      template_name: selectedTemplate?.name || "",
      message: whatsappMessage,
      pdf_attached: pdfAttached ? 1 : 0,
      ...overrides,
    };

    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    const localNow = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
      now.getDate()
    )} ${now.toTimeString().slice(0, 8)}`;
    const tempId = `pending-${Date.now()}`;

    setWhatsappLog((prev) => [
      {
        ...entry,
        id: tempId,
        sent_by: loggedInUser || "Unknown",
        sent_by_email: auth.currentUser?.email || "",
        created_at: localNow,
        pending: true,
      },
      ...prev,
    ]);

    authHeaders()
      .then((headers) =>
        apiFetch(`${API_BASE}whatsapp_send_log.php`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ action: "log", ...entry }),
          // On phones wa.me leaves this page; keep the request alive.
          keepalive: true,
        })
      )
      .then((response) => response.json())
      .then((result) => {
        if (!result?.success) throw new Error(result?.message || "Save failed");

        setWhatsappLog((prev) =>
          prev.map((item) =>
            item.id === tempId
              ? {
                  ...item,
                  id: result.id,
                  sent_by: result.sent_by || item.sent_by,
                  pending: false,
                }
              : item
          )
        );
      })
      .catch((error) => {
        console.log("WHATSAPP LOG SAVE ERROR:", error);

        setWhatsappLog((prev) =>
          prev.map((item) =>
            item.id === tempId ? { ...item, pending: false, failed: true } : item
          )
        );
      });
  };

  const sendWhatsapp = () => {
    const number = getWhatsappMobile(whatsappLead?.contact_no);

    if (number.length < 10) {
      alert("This lead has no valid contact number.");
      return;
    }

    if (!willAttachPdf) {
      logWhatsappSend(
        number,
        !!selectedCatalog && whatsappMessage.includes(selectedCatalog.url)
      );
      openWhatsappChat(number, whatsappMessage);
      return;
    }

    if (!selectedCatalogBlob) {
      alert(
        catalogPdfError ||
          "The catalog PDF is still loading. Please try again in a moment."
      );
      return;
    }

    const fileName = getCatalogFileName(selectedCatalog);
    const file = new File([selectedCatalogBlob], fileName, {
      type: "application/pdf",
    });

    // Phones: the share sheet sends the PDF file itself, with the message
    // as its caption. WhatsApp then asks which chat to send it to.
    if (isMobileDevice() && navigator.canShare?.({ files: [file] })) {
      // Some phones drop the text when sharing a file; keep it on the
      // clipboard so it can be pasted.
      navigator.clipboard?.writeText(whatsappMessage).catch(() => {});

      navigator
        .share({ files: [file], text: whatsappMessage, title: fileName })
        .then(() => logWhatsappSend(number, true))
        .catch((error) => {
          if (error?.name !== "AbortError") {
            console.log("WHATSAPP SHARE ERROR:", error);
            alert(`Could not share the PDF. ${error?.message || ""}`);
          }
        });
      return;
    }

    // Computers: a web page cannot hand a file to WhatsApp Desktop.
    // Download the PDF and open the lead's chat to attach it there.
    saveBlob(selectedCatalogBlob, fileName);
    logWhatsappSend(number, true);
    openWhatsappChat(number, whatsappMessage);
  };

  const whatsappLeadLog = whatsappLead
    ? whatsappLog.filter((item) => String(item.lead_id) === String(whatsappLead.id))
    : [];

  const saveTemplate = async () => {
    if (!editingTemplate?.name?.trim() || !editingTemplate?.message?.trim()) {
      alert("Enter template name and message");
      return;
    }

    setWhatsappSaving(true);

    try {
      const id = editingTemplate.id || `solar-${Date.now()}`;
      const index = whatsappTemplates.findIndex((item) => item.id === id);

      await postWhatsapp({
        action: "save_template",
        id,
        name: editingTemplate.name.trim(),
        message: editingTemplate.message,
        sort_order: index >= 0 ? index : whatsappTemplates.length,
      });

      // The defaults only exist in the browser; save them too so they are
      // not lost once the server has its first template.
      const serverHasTemplates = whatsappTemplates !== DEFAULT_SOLAR_TEMPLATES;
      if (!serverHasTemplates) {
        await Promise.all(
          DEFAULT_SOLAR_TEMPLATES.filter((item) => item.id !== id).map(
            (item, order) =>
              postWhatsapp({
                action: "save_template",
                ...item,
                sort_order: order,
              })
          )
        );
      }

      setEditingTemplate(null);

      const data = await fetchWhatsappData();
      const saved = data.templates.find((item) => item.id === id);

      setSelectedTemplateId(id);
      setWhatsappMessage(
        buildWhatsappMessage(saved, selectedCatalog, whatsappLead)
      );
    } catch (error) {
      alert(error.message);
    } finally {
      setWhatsappSaving(false);
    }
  };

  const deleteTemplate = async (template) => {
    if (!window.confirm(`Delete template "${template.name}"?`)) return;

    try {
      await postWhatsapp({ action: "delete_template", id: template.id });
      await fetchWhatsappData();
    } catch (error) {
      alert(error.message);
    }
  };

  const uploadCatalog = async () => {
    if (!catalogFile) {
      alert("Choose a catalog PDF");
      return;
    }

    if (catalogFile.size > 20 * 1024 * 1024) {
      alert("Catalog PDF must be smaller than 20 MB.");
      return;
    }

    setWhatsappSaving(true);

    try {
      const form = new FormData();
      form.append("action", "upload_catalog");
      form.append("name", catalogName.trim());
      form.append("pdf", catalogFile);

      const result = await postWhatsapp(form);

      setCatalogName("");
      setCatalogFile(null);

      const data = await fetchWhatsappData();
      const uploaded = data.catalogs.find(
        (item) => String(item.id) === String(result.id)
      );

      setSelectedCatalogId(String(result.id));
      setWhatsappMessage(
        buildWhatsappMessage(selectedTemplate, uploaded, whatsappLead)
      );
    } catch (error) {
      alert(error.message);
    } finally {
      setWhatsappSaving(false);
    }
  };

  const deleteCatalog = async (catalog) => {
    if (!window.confirm(`Delete catalog "${catalog.name}"?`)) return;

    try {
      await postWhatsapp({ action: "delete_catalog", id: catalog.id });
      if (String(catalog.id) === String(selectedCatalogId)) {
        setSelectedCatalogId("");
      }
      await fetchWhatsappData();
    } catch (error) {
      alert(error.message);
    }
  };

  const openEditModal = (item) => {
    setEditLeadId(item.id);

    setNewLead({
      ...EMPTY_LEAD,
      ...Object.fromEntries(
        Object.keys(EMPTY_LEAD).map((key) => [key, item[key] || ""])
      ),
      lead_type: item.lead_type || "New Lead",
    });

    setShowAddModal(true);
  };

  // ---------- Shop Finder ----------

  // Shop Finder result -> Solar lead form values.
  const shopToLead = (shop) => ({
    lead_type: "New Lead",
    company_name: shop.name || "",
    address: shop.address || "",
    decision_maker: "",
    contact_no: bestPhone(shop),
    group_name: "",
    sales_coordinator: "",
    field_executive: "",
  });

  // Already a lead when the name or any phone number matches.
  const isShopInLeadList = (shop, list) => {
    if (!Array.isArray(list)) return false;

    const name = String(shop.name || "").trim().toLowerCase();
    const numbers = String(
      [shop.mobile, shop.landline, shop.phone, shop.other_numbers]
        .filter(Boolean)
        .join(";")
    )
      .split(";")
      .map((n) => n.trim())
      .filter(Boolean);

    return list.some((lead) => {
      const leadName = String(lead.company_name || "").trim().toLowerCase();
      if (name && leadName === name) return true;

      return numbers.some((n) => samePhone(lead.contact_no, n));
    });
  };

  const isShopAlreadyLead = (shop) => isShopInLeadList(shop, leads);

  // "Add as Lead": open the Add Solar Lead form filled with the shop.
  const addShopAsLead = (shop) => {
    setEditLeadId(null);
    setNewLead({ ...EMPTY_LEAD, ...shopToLead(shop) });
    setShowAddModal(true);
  };

  // "Add all as leads": saves the shops one after another.
  const addShopsAsLeads = async (shops, onProgress) => {
    // Fresh list so leads added by someone else meanwhile are not duplicated.
    let taken = Array.isArray(leads) ? [...leads] : [];

    try {
      const res = await apiFetch(`${API_BASE}get_solar_leads.php`);
      const data = await res.json();
      if (Array.isArray(data)) taken = data;
    } catch (error) {
      console.error("Could not refresh solar leads, using the loaded list:", error);
    }

    const added = [];
    const skipped = [];
    const failed = [];
    const newRows = [];

    for (let i = 0; i < shops.length; i++) {
      const shop = shops[i];

      if (isShopInLeadList(shop, taken)) {
        skipped.push(shop);
      } else {
        const payload = shopToLead(shop);

        try {
          const res = await apiFetch(`${API_BASE}add_solar_lead.php`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = await res.json().catch(() => ({}));

          if (data.success) {
            added.push(shop);
            const row = {
              ...payload,
              id: data.id,
              assigned_uid: data.assigned_uid || null,
              assigned_name: data.assigned_name || null,
            };
            newRows.push(row);
            taken.push(row); // also stops duplicates inside this batch
          } else {
            failed.push({ shop, message: data.message || "Save failed" });
          }
        } catch (error) {
          failed.push({ shop, message: error.message || "Save failed" });
        }
      }

      onProgress(i + 1, shops.length);
    }

    if (newRows.length) setLeads((prev) => [...prev, ...newRows]);

    return { added, skipped, failed };
  };

  const resetLeadForm = () => {
    setEditLeadId(null);

    setNewLead(EMPTY_LEAD);
  };

  // Add / Edit lead "Save" button.
  const saveLead = async () => {
    try {
      const url = editLeadId
        ? `${API_BASE}update_solar_lead.php`
        : `${API_BASE}add_solar_lead.php`;

      const payload = editLeadId
        ? {
            id: editLeadId,

            ...newLead,
          }
        : newLead;

      const response = await apiFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      const result = await response.json();

      console.log(result);

      if (!result.success) {
        alert(editLeadId ? "Failed to update lead" : "Failed to add lead");
        return;
      }

      if (editLeadId) {
        setLeads((prev) =>
          prev.map((lead) =>
            String(lead.id) === String(editLeadId)
              ? {
                  ...lead,

                  ...newLead,
                }
              : lead
          )
        );

        alert("Lead Updated Successfully");
      } else {
        setLeads((prev) => [
          ...prev,

          {
            ...newLead,

            id: result.id,

            // A member's new lead is assigned to them (add_solar_lead.php).
            assigned_uid: result.assigned_uid || null,

            assigned_name: result.assigned_name || null,
          },
        ]);

        alert("Lead Added Successfully");
      }

      resetLeadForm();

      setShowAddModal(false);
    } catch (error) {
      console.log(error);

      alert(error.message || "Server Error");
    }
  };

  // Filter grid: one column per filter on wide screens.
  const filterColumnCount =
    6 + (isAdmin ? 1 : 0) + (groupFilter === EXPO_GROUP ? 1 : 0);
  const filterGridClass =
    filterColumnCount === 8
      ? "xl:grid-cols-[2fr_repeat(8,minmax(0,1fr))]"
      : filterColumnCount === 7
      ? "xl:grid-cols-[2fr_repeat(7,minmax(0,1fr))]"
      : "xl:grid-cols-[2fr_repeat(6,minmax(0,1fr))]";

  if (
    userRole?.toLowerCase()?.trim() === "sales" &&
    permissions.includes("lr")
  ) {
    return (
      <div className="dashboard-wrapper">
        <Banner />

        <div className="min-h-screen flex items-center justify-center">
          <h1 className="text-3xl font-bold text-red-600">Access Denied</h1>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#dfe7f3]">
      <div className="print:hidden">
        <Banner />
      </div>

      <div className="bg-gradient-to-r from-blue-700 to-blue-400 py-5 shadow-lg print:hidden">
        <h1 className="text-center text-2xl sm:text-3xl md:text-4xl font-bold text-white px-2">
          {showLostReport ? "Solar Lost Client Report" : "Solar New Leads"}
        </h1>
      </div>

      {showLostReport ? (
        /* ---------- LOST CLIENT REPORT (shown in place of the lead list) ---------- */
        <div className="p-2 sm:p-4 md:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3 print:hidden">
            <button
              onClick={() => setShowLostReport(false)}
              className="bg-white hover:bg-gray-50 border border-gray-300 px-4 py-2 rounded-xl font-semibold text-sm shadow"
            >
              ← Back to Leads
            </button>

            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => window.print()}
                disabled={lostRows.length === 0}
                className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 text-white px-4 py-2 rounded-xl font-semibold text-sm shadow"
              >
                🖨 Print / PDF
              </button>

              <button
                onClick={downloadLostReport}
                disabled={lostRows.length === 0}
                className="bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white px-4 py-2 rounded-xl font-semibold text-sm shadow"
              >
                ⬇ Download Excel (CSV)
              </button>
            </div>
          </div>

          {/* Filters */}
          <div className="bg-white rounded-2xl shadow p-3 sm:p-4 mb-3 print:hidden">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Search
                </label>
                <input
                  type="text"
                  placeholder="Name, phone, address..."
                  value={lostSearch}
                  onChange={(e) => setLostSearch(e.target.value)}
                  className="w-full h-9 border border-gray-300 rounded-lg px-3 text-sm outline-none focus:border-orange-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Sales Coordinator
                </label>
                <select
                  value={lostCoordinator}
                  onChange={(e) => setLostCoordinator(e.target.value)}
                  className="w-full h-9 border border-gray-300 rounded-lg px-2 text-sm"
                >
                  <option>All</option>
                  {[...new Set(lostClients.map((item) => item.sales_coordinator))]
                    .filter(Boolean)
                    .map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Field Executive
                </label>
                <select
                  value={lostExecutive}
                  onChange={(e) => setLostExecutive(e.target.value)}
                  className="w-full h-9 border border-gray-300 rounded-lg px-2 text-sm"
                >
                  <option>All</option>
                  {[...new Set(lostClients.map((item) => item.field_executive))]
                    .filter(Boolean)
                    .map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                </select>
              </div>

              <button
                onClick={() => {
                  setLostSearch("");
                  setLostCoordinator("All");
                  setLostExecutive("All");
                }}
                className="h-9 bg-red-500 hover:bg-red-600 text-white rounded-lg font-semibold text-sm"
              >
                Reset
              </button>
            </div>
          </div>

          {/* Report sheet */}
          <div className="bg-white rounded-2xl shadow p-4 sm:p-6 print:shadow-none print:p-0">
            <div className="text-center border-b-2 border-gray-800 pb-3 mb-4">
              <h2 className="text-xl sm:text-2xl font-bold uppercase tracking-wide">
                Everest Agencies
              </h2>
              <p className="text-base sm:text-lg font-semibold text-orange-600">
                Solar – Lost Client Report
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-sm mb-4">
              <p>
                <strong>Report Date:</strong>{" "}
                {new Date().toLocaleDateString("en-GB")}
              </p>
              <p className="sm:text-right">
                <strong>Total Lost Clients:</strong> {lostRows.length}
                {lostRows.length !== lostCount && ` (of ${lostCount})`}
              </p>
              <p>
                <strong>Sales Coordinator:</strong> {lostCoordinator}
              </p>
              <p className="sm:text-right">
                <strong>Field Executive:</strong> {lostExecutive}
              </p>
            </div>

            {lostRows.length === 0 ? (
              <div className="text-center text-gray-500 py-10 border rounded-xl">
                No lost clients found
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[900px] text-sm border border-gray-300 border-collapse">
                  <thead className="bg-[#173b96] text-white print:bg-gray-200 print:text-black">
                    <tr>
                      <th className="p-2 border border-gray-300 text-left">#</th>
                      <th className="p-2 border border-gray-300 text-left">Company</th>
                      <th className="p-2 border border-gray-300 text-left">Decision Maker</th>
                      <th className="p-2 border border-gray-300 text-left">Contact</th>
                      <th className="p-2 border border-gray-300 text-left">District</th>
                      <th className="p-2 border border-gray-300 text-left">Sales Coordinator</th>
                      <th className="p-2 border border-gray-300 text-left">Field Executive</th>
                      <th className="p-2 border border-gray-300 text-left">Lead Type</th>
                      <th className="p-2 border border-gray-300 text-left">Last Follow-up</th>
                    </tr>
                  </thead>

                  <tbody>
                    {lostRows.map((lead, index) => (
                      <tr key={lead.id} className="align-top even:bg-gray-50">
                        <td className="p-2 border border-gray-300">{index + 1}</td>
                        <td className="p-2 border border-gray-300">
                          <button
                            onClick={() => openNotes(lead)}
                            className="text-blue-700 font-semibold hover:underline text-left print:text-black"
                            title="Open notes"
                          >
                            {lead.company_name || "-"}
                          </button>
                        </td>
                        <td className="p-2 border border-gray-300">{lead.decision_maker || "-"}</td>
                        <td className="p-2 border border-gray-300 whitespace-nowrap">{lead.contact_no || "-"}</td>
                        <td className="p-2 border border-gray-300">{getDistrict(lead.address) || "-"}</td>
                        <td className="p-2 border border-gray-300">{lead.sales_coordinator || "-"}</td>
                        <td className="p-2 border border-gray-300">{lead.field_executive || "-"}</td>
                        <td className="p-2 border border-gray-300">{lead.lead_type || "-"}</td>
                        <td className="p-2 border border-gray-300 whitespace-nowrap">
                          {String(lead.followup_date || "").slice(0, 10) || "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <p className="text-xs text-gray-400 mt-4 print:hidden">
              Leads whose latest call status is &quot;Lost Client&quot;. Click a
              company name to open its notes and see why it was lost.
            </p>
          </div>
        </div>
      ) : (
        <div className="p-2 sm:p-4 md:p-6">
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:items-center gap-2 mb-3">
            <button
              onClick={() => {
                resetLeadForm();

                setShowAddModal(true);
              }}
              className="bg-green-600 hover:bg-green-700 transition text-white h-9 px-4 rounded-lg font-semibold shadow text-sm inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              + Add Solar Lead
            </button>

            <button
              onClick={() => setShowShopFinder((v) => !v)}
              className="bg-indigo-600 hover:bg-indigo-700 transition text-white h-9 px-4 rounded-lg font-semibold shadow text-sm inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              🔎 Find Shops
            </button>

            <button
              onClick={() => openWhatsappLog()}
              className="bg-[#075e54] hover:bg-[#054c44] transition text-white h-9 px-4 rounded-lg font-semibold shadow text-sm inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <FaWhatsapp className="text-base" /> WhatsApp Log ({whatsappLog.length})
            </button>
          </div>

          {/* SHOP FINDER (web scraper) */}
          {showShopFinder && (
            <ShopFinderPanel
              defaultQuery="solar shops in Kochi"
              onClose={() => setShowShopFinder(false)}
              isExisting={isShopAlreadyLead}
              onAddAll={addShopsAsLeads}
              onAddLead={addShopAsLead}
            />
          )}

          {/* FILTERS: all on one line on wide screens, buttons below */}
          <div className="bg-white rounded-2xl shadow p-3 sm:p-4">
            <div className={`grid grid-cols-2 md:grid-cols-3 gap-3 ${filterGridClass}`}>
              <div className="col-span-2 md:col-span-3 xl:col-span-1">
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Search Lead
                </label>

                <input
                  type="text"
                  placeholder="Name, phone, address..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full h-9 border border-gray-300 rounded-lg px-3 text-sm outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Group
                </label>

                <select
                  value={groupFilter}
                  onChange={(e) => {
                    setGroupFilter(e.target.value);
                    setExpoCategoryFilter("All");
                  }}
                  className="w-full h-9 border border-gray-300 rounded-lg px-2 text-sm"
                >
                  <option>All</option>
                  {LEAD_GROUPS.map((group) => (
                    <option key={group}>{group}</option>
                  ))}
                </select>
              </div>

              {groupFilter === EXPO_GROUP && (
                <div>
                  <label className="block text-xs font-semibold text-purple-700 mb-1">
                    Expo Category
                  </label>

                  <select
                    value={expoCategoryFilter}
                    onChange={(e) => setExpoCategoryFilter(e.target.value)}
                    className="w-full h-9 border border-purple-300 bg-purple-50 rounded-lg px-2 text-sm"
                  >
                    <option value="All">All</option>
                    {expoCategories.map((category) => (
                      <option key={category} value={category}>
                        {category} (
                        {
                          leads.filter(
                            (item) =>
                              item.group_name === EXPO_GROUP &&
                              item.expo_category === category
                          ).length
                        }
                        )
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Sales Coordinator
                </label>

                <select
                  value={coordinatorFilter}
                  onChange={(e) => setCoordinatorFilter(e.target.value)}
                  className="w-full h-9 border border-gray-300 rounded-lg px-2 text-sm"
                >
                  <option>All</option>

                  {[...new Set(leads.map((item) => item.sales_coordinator))]
                    .filter(Boolean)
                    .map((coordinator, index) => (
                      <option key={index}>{coordinator}</option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Field Executive
                </label>

                <select
                  value={executiveFilter}
                  onChange={(e) => setExecutiveFilter(e.target.value)}
                  className="w-full h-9 border border-gray-300 rounded-lg px-2 text-sm"
                >
                  <option>All</option>

                  {[...new Set(leads.map((item) => item.field_executive))]
                    .filter(Boolean)
                    .map((executive, index) => (
                      <option key={index}>{executive}</option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Lead Type
                </label>

                <select
                  value={leadTypeFilter}
                  onChange={(e) => setLeadTypeFilter(e.target.value)}
                  className="w-full h-9 border border-gray-300 rounded-lg px-2 text-sm"
                >
                  <option value="All">All</option>
                  <option value="all_new">New Leads (all)</option>
                  <option value="New Lead">New - Not Contacted</option>
                  <option value="Contacted Lead">New - Contacted</option>
                  <option value="all_old">Old Leads (all)</option>
                  <option value="Old Lead">Old - Not Contacted</option>
                  <option value="Contacted Lead (Old)">Old - Contacted</option>
                  <option value="all_contacted">All Contacted</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  District
                </label>

                <select
                  value={districtFilter}
                  onChange={(e) => setDistrictFilter(e.target.value)}
                  className="w-full h-9 border border-gray-300 rounded-lg px-2 text-sm"
                >
                  <option>All</option>

                  {districts.map((district, index) => (
                    <option key={index}>{district}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Status
                </label>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="w-full h-9 border border-gray-300 rounded-lg px-2 text-sm"
                >
                  <option>All</option>

                  {CALL_STATUSES.map((status) => (
                    <option key={status}>{status}</option>
                  ))}
                </select>
              </div>

              {isAdmin && (
                <div>
                  <label className="block text-xs font-semibold text-gray-600 mb-1">
                    Assigned To
                  </label>

                  <select
                    value={assignedFilter}
                    onChange={(e) => setAssignedFilter(e.target.value)}
                    className="w-full h-9 border border-gray-300 rounded-lg px-2 text-sm"
                  >
                    <option value="All">All</option>
                    <option value="unassigned">Not assigned</option>

                    {assignedMembers.map(([uid, name]) => (
                      <option key={uid} value={uid}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 mt-3">
              <span className="bg-blue-600 text-white px-3 py-1.5 rounded-lg font-semibold text-xs">
                Total Leads : {filteredLeads.length}
              </span>

              <button
                onClick={toggleSelectAllLeads}
                disabled={!filteredLeads.length}
                className="bg-gray-100 hover:bg-gray-200 disabled:opacity-50 transition text-gray-800 px-3 py-1.5 rounded-lg font-semibold text-xs"
              >
                {allVisibleLeadsSelected ? "☐ Unselect shown" : `☑ Select shown (${filteredLeads.length})`}
              </button>

              {selectedLeads.length > 0 && (
                <>
                  <button
                    onClick={openBulkWhatsapp}
                    className="bg-green-600 hover:bg-green-700 transition text-white px-3 py-1.5 rounded-lg font-semibold text-xs inline-flex items-center gap-1"
                  >
                    <FaWhatsapp /> Send WhatsApp to {selectedLeads.length} selected
                  </button>
                  <button
                    onClick={() => setSelectedLeadIds([])}
                    className="bg-gray-200 hover:bg-gray-300 transition text-gray-700 px-3 py-1.5 rounded-lg font-semibold text-xs"
                  >
                    ✕ Clear selection
                  </button>
                </>
              )}

              <button
                onClick={resetFilters}
                className="bg-red-500 hover:bg-red-600 transition text-white px-3 py-1.5 rounded-lg font-semibold text-xs"
              >
                Reset
              </button>

              <button
                onClick={() => openCallsModal()}
                className="bg-indigo-600 hover:bg-indigo-700 transition text-white px-3 py-1.5 rounded-lg font-semibold text-xs"
              >
                📞 Calls by Date
              </button>

              <button
                onClick={() => {
                  setShowLostReport(true);
                  window.scrollTo(0, 0);
                }}
                className="bg-orange-500 hover:bg-orange-600 transition text-white px-3 py-1.5 rounded-lg font-semibold text-xs"
              >
                📉 Lost Clients ({lostCount})
              </button>

              {isAdmin && (
                <button
                  onClick={() => setShowAssignModal(true)}
                  className="bg-teal-600 hover:bg-teal-700 transition text-white px-3 py-1.5 rounded-lg font-semibold text-xs"
                >
                  👥 Assign Leads
                </button>
              )}
            </div>
          </div>

          {/* A-Z: small buttons on one strip */}
          <div className="bg-white rounded-xl shadow px-2 py-2 mt-3">
            <div className="flex flex-wrap gap-1 justify-center">
              {alphabets.map((letter) => (
                <button
                  key={letter}
                  onClick={() => setSelectedLetter(letter)}
                  className={`w-7 h-7 rounded-md border text-xs font-semibold transition ${
                    selectedLetter === letter
                      ? "bg-blue-700 text-white border-blue-700"
                      : "bg-white text-blue-700 border-blue-300 hover:bg-blue-50"
                  }`}
                >
                  {letter}
                </button>
              ))}

              <button
                onClick={() => setSelectedLetter("All")}
                className={`px-2 h-7 rounded-md border text-xs font-semibold transition ${
                  selectedLetter === "All"
                    ? "bg-black text-white border-black"
                    : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
                }`}
              >
                All
              </button>
            </div>
          </div>

          {/* MOBILE CARD VIEW */}

          <div className="block lg:hidden space-y-4 mt-3">
            {filteredLeads.map((item, index) => (
              <div key={item.id} className="bg-white rounded-2xl shadow p-4">
                <div className="flex justify-between items-start gap-3">
                  <div>
                    <h2 className="font-bold text-blue-700 text-lg">
                      {item.company_name}
                    </h2>

                    <p className="text-sm text-gray-500 mt-1">{item.address}</p>
                  </div>

                  <label className="text-xs bg-blue-100 text-blue-700 px-2 py-1 rounded-full inline-flex items-center gap-1 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={selectedLeadSet.has(String(item.id))}
                      onChange={() => toggleLeadSelection(item)}
                      className="w-4 h-4"
                    />
                    #{index + 1}
                  </label>
                </div>

                <div className="mt-4 space-y-2 text-sm">
                  <p>
                    <strong>Decision Maker:</strong> {item.decision_maker || "-"}
                  </p>

                  <p>
                    <strong>Contact:</strong> {item.contact_no || "-"}
                    {item.alt_contact_no && ` / ${item.alt_contact_no}`}
                  </p>

                  {item.group_name === EXPO_GROUP && (
                    <>
                      <p>
                        <strong>Expo:</strong>{" "}
                        <span className="inline-block px-2 py-0.5 rounded-full text-xs font-semibold bg-purple-100 text-purple-800">
                          {item.expo_category || "Expo"}
                        </span>{" "}
                        <span className="text-xs text-gray-500">{item.expo_name}</span>
                      </p>

                      {item.product_interest && (
                        <p>
                          <strong>Interest:</strong> {item.product_interest}
                        </p>
                      )}

                      {item.remarks && (
                        <p className="text-orange-700">
                          <strong>Remarks:</strong> {item.remarks}
                        </p>
                      )}
                    </>
                  )}

                  <p>
                    <strong>Coordinator:</strong> {item.sales_coordinator || "-"}
                  </p>

                  <p>
                    <strong>Executive:</strong> {item.field_executive || "-"}
                  </p>

                  {isAdmin && (
                    <p>
                      <strong>Assigned To:</strong>{" "}
                      {item.assigned_name || "Not assigned"}
                    </p>
                  )}

                  <p>
                    <strong>Status:</strong>{" "}
                    <span
                      className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${statusBadgeClass(
                        item.call_status
                      )}`}
                    >
                      {item.call_status || "Not Contacted"}
                    </span>
                  </p>

                  <p>
                    <strong>Call Date:</strong>{" "}
                    {item.last_call_date ? String(item.last_call_date).slice(0, 10) : "-"}
                  </p>

                  <p>
                    <strong>Follow Up:</strong> {item.followup_date || "-"}
                  </p>

                  {item.quotation_no && (
                    <p>
                      <strong>Quotation No:</strong> {item.quotation_no}
                    </p>
                  )}

                  {item.invoice_no && (
                    <p>
                      <strong>Invoice No:</strong> {item.invoice_no}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap gap-2 mt-4">
                  <button
                    onClick={() => openNotes(item)}
                    className="bg-blue-100 text-blue-700 px-3 py-2 rounded-lg text-sm"
                  >
                    Notes
                  </button>

                  <button
                    onClick={() => openWhatsappModal(item)}
                    className="bg-green-100 text-green-700 px-3 py-2 rounded-lg text-sm inline-flex items-center gap-1"
                  >
                    <FaWhatsapp className="text-base" /> WhatsApp
                  </button>

                  <button
                    onClick={() => openEditModal(item)}
                    className="bg-yellow-100 px-3 py-2 rounded-lg text-sm"
                  >
                    Edit
                  </button>

                  {isAdmin && (
                    <button
                      onClick={() => deleteLead(item.id)}
                      className="bg-red-100 px-3 py-2 rounded-lg text-sm"
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* DESKTOP TABLE */}

          <div className="bg-white rounded-2xl shadow-xl overflow-x-auto mt-3">
            {loading ? (
              <div className="p-10 text-center text-xl font-semibold text-gray-500">
                Loading...
              </div>
            ) : (
              <table className="hidden lg:table w-full min-w-[1560px] text-xs sm:text-sm table-fixed">
                <colgroup>
                  <col className="w-[60px]" />

                  <col className="w-[180px]" />

                  <col className="w-[220px]" />

                  <col className="w-[150px]" />

                  <col className="w-[130px]" />

                  <col className="w-[170px]" />

                  {/* Hidden for now: Sales Coordinator / Field Executive
                  <col className="w-[150px]" />

                  <col className="w-[150px]" />
                  */}

                  <col className="w-[120px]" />

                  <col className="w-[110px]" />

                  <col className="w-[140px]" />

                  <col className="w-[100px]" />

                  <col className="w-[130px]" />

                  <col className="w-[160px]" />
                </colgroup>

                <thead className="bg-[#173b96] text-white">
                  <tr>
                    <th className="p-3 text-left align-top break-words whitespace-normal">
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allVisibleLeadsSelected}
                          onChange={toggleSelectAllLeads}
                          title="Select all shown leads for WhatsApp"
                          className="w-4 h-4 cursor-pointer"
                        />
                        S.No
                      </label>
                    </th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">Company Name</th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">Address</th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">Decision Maker</th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">Contact No</th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">Group</th>

                    {/* Hidden for now: Sales Coordinator / Field Executive
                    <th className="p-3 text-left align-top break-words whitespace-normal">
                      Sales Coordinator
                    </th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">
                      Field Executive
                    </th>
                    */}

                    <th className="p-3 text-left align-top break-words whitespace-normal">
                      Call Date
                    </th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">
                      Follow Up Date
                    </th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">Call Status</th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">Notes</th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">Lead Type</th>

                    <th className="p-3 text-left align-top break-words whitespace-normal">Action</th>
                  </tr>
                </thead>

                <tbody>
                  {filteredLeads.length > 0 ? (
                    filteredLeads.map((item, index) => (
                      <tr
                        key={item.id}
                        className={`border-b hover:bg-[#cceacc] ${
                          selectedLeadSet.has(String(item.id)) ? "bg-[#bfe6c3]" : "bg-[#dff3df]"
                        }`}
                      >
                        <td className="p-3 align-top break-words whitespace-normal">
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={selectedLeadSet.has(String(item.id))}
                              onChange={() => toggleLeadSelection(item)}
                              title="Select for WhatsApp"
                              className="w-4 h-4 cursor-pointer"
                            />
                            {index + 1}
                          </label>
                        </td>

                        <td className="p-3 text-blue-700 font-medium align-top break-words whitespace-normal">
                          {item.company_name || "-"}

                          {/* Assigned member (Admin only) */}
                          {isAdmin && (
                            <div
                              className={`mt-1 inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                item.assigned_name
                                  ? "bg-teal-100 text-teal-800"
                                  : "bg-gray-100 text-gray-500"
                              }`}
                            >
                              👤 {item.assigned_name || "Not assigned"}
                            </div>
                          )}
                        </td>

                        <td className="p-3 text-blue-700 font-medium align-top break-words whitespace-normal">
                          <div className="break-words whitespace-normal">
                            {item.address || "-"}
                          </div>
                        </td>

                        <td className="p-3 text-blue-700 font-medium align-top break-words whitespace-normal">
                          {item.decision_maker || "-"}
                        </td>

                        <td className="p-3 text-blue-700 font-medium align-top break-words whitespace-normal">
                          {item.contact_no || "-"}

                          {item.alt_contact_no && (
                            <div className="text-[11px] text-gray-600">
                              Alt: {item.alt_contact_no}
                            </div>
                          )}
                        </td>

                        <td className="p-3 align-top break-words whitespace-normal">
                          {item.group_name || "-"}

                          {/* Expo lead: category, expo, interest, remarks */}
                          {item.group_name === EXPO_GROUP && (
                            <>
                              <div className="mt-1 inline-block max-w-full px-2 py-0.5 rounded-full text-[11px] font-semibold bg-purple-100 text-purple-800 break-words whitespace-normal">
                                {item.expo_category || "No category"}
                              </div>

                              {item.expo_name && (
                                <div className="mt-1 text-[11px] text-gray-500">
                                  🎪 {item.expo_name}
                                </div>
                              )}

                              {item.product_interest && (
                                <div className="mt-1 text-[11px] text-gray-700">
                                  🛒 {item.product_interest}
                                </div>
                              )}

                              {item.remarks && (
                                <div className="mt-1 text-[11px] text-orange-700">
                                  ⚠ {item.remarks}
                                </div>
                              )}
                            </>
                          )}
                        </td>

                        {/* Hidden for now: Sales Coordinator / Field Executive
                        <td className="p-3 text-blue-700 font-medium align-top break-words whitespace-normal">
                          {item.sales_coordinator || "-"}
                        </td>

                        <td className="p-3 align-top break-words whitespace-normal">
                          {item.field_executive || "-"}
                        </td>
                        */}

                        {/* Date of the latest call note */}
                        <td className="p-3 align-top whitespace-normal">
                          {item.last_call_date ? String(item.last_call_date).slice(0, 10) : "-"}
                        </td>

                        <td className="p-3 align-top whitespace-normal">
                          {item.followup_date || "-"}
                        </td>

                        <td className="p-3 align-top break-words whitespace-normal">
                          <span
                            className={`inline-block max-w-full px-3 py-1 rounded-full text-xs font-semibold break-words whitespace-normal ${statusBadgeClass(
                              item.call_status
                            )}`}
                          >
                            {item.call_status || "Not Contacted"}
                          </span>

                          {item.quotation_no && (
                            <div className="mt-1 text-[11px] text-indigo-700">
                              🧾 Qtn: {item.quotation_no}
                            </div>
                          )}

                          {item.invoice_no && (
                            <div className="mt-1 text-[11px] text-emerald-700">
                              💰 Inv: {item.invoice_no}
                            </div>
                          )}
                        </td>

                        <td className="p-3 align-top">
                          <button
                            onClick={() => openNotes(item)}
                            className="text-blue-600 font-semibold hover:underline whitespace-nowrap"
                          >
                            📝 Notes
                          </button>
                        </td>

                        <td className="p-3 align-top break-words whitespace-normal">
                          <span
                            className={`inline-block max-w-full px-3 py-1 rounded-full text-xs font-semibold break-words whitespace-normal ${
                              item.lead_type === "New Lead"
                                ? "bg-green-100 text-green-700"
                                : item.lead_type === "Old Lead"
                                ? "bg-orange-100 text-orange-700"
                                : item.lead_type === "Contacted Lead"
                                ? "bg-blue-100 text-blue-700"
                                : item.lead_type === "Contacted Lead (Old)"
                                ? "bg-purple-100 text-purple-700"
                                : "bg-gray-100 text-gray-700"
                            }`}
                          >
                            {item.lead_type || "-"}
                          </span>
                        </td>

                        <td className="p-3 align-top">
                          <div className="flex flex-wrap gap-2">
                            <button
                              onClick={() => openWhatsappModal(item)}
                              className="bg-green-100 hover:bg-green-200 transition px-3 py-2 rounded-lg"
                              title="WhatsApp"
                            >
                              <FaWhatsapp className="text-green-600 text-lg" />
                            </button>

                            <button
                              onClick={() => openEditModal(item)}
                              className="bg-yellow-100 hover:bg-yellow-200 transition px-3 py-2 rounded-lg"
                              title="Edit"
                            >
                              ✏️
                            </button>

                            {isAdmin && (
                              <button
                                onClick={() => deleteLead(item.id)}
                                className="bg-red-100 hover:bg-red-200 transition px-3 py-2 rounded-lg"
                                title="Delete"
                              >
                                🗑️
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan="12" className="text-center p-10 text-gray-500 text-lg">
                        No Leads Found
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* ADD / EDIT MODAL */}

      {showAddModal && (
        <div className={MODAL_OVERLAY}>
          <div className="bg-white w-full h-full sm:h-auto sm:max-h-[calc(100vh-2rem)] sm:max-w-3xl rounded-none sm:rounded-3xl p-4 sm:p-8 shadow-2xl overflow-y-auto">
            <div className="sticky -top-4 sm:-top-8 z-10 bg-white -mt-4 sm:-mt-8 pt-4 sm:pt-8 pb-3 mb-4 flex justify-between items-center">
              <h2 className="text-3xl font-bold text-blue-700">
                {editLeadId ? "Edit Solar Lead" : "Add Solar Lead"}
              </h2>

              <button
                onClick={() => {
                  setShowAddModal(false);

                  resetLeadForm();
                }}
                className="text-2xl font-bold text-red-500"
              >
                ✕
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="font-semibold text-gray-700">Lead Type</label>

                <select
                  name="lead_type"
                  value={newLead.lead_type}
                  onChange={handleChange}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                >
                  <option value="New Lead">New Lead</option>

                  <option value="Old Lead">Old Lead</option>

                  {/* Keep a contacted lead's type when editing it */}
                  {newLead.lead_type &&
                    !["New Lead", "Old Lead"].includes(newLead.lead_type) && (
                      <option value={newLead.lead_type}>{newLead.lead_type}</option>
                    )}
                </select>
              </div>

              <div>
                <label className="font-semibold text-gray-700">Company Name</label>

                <input
                  type="text"
                  name="company_name"
                  value={newLead.company_name}
                  onChange={handleChange}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                  placeholder="Enter company name"
                />
              </div>

              <div>
                <label className="font-semibold text-gray-700">Address</label>

                <input
                  type="text"
                  name="address"
                  value={newLead.address}
                  onChange={handleChange}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                  placeholder="Enter address"
                />
              </div>

              <div>
                <label className="font-semibold text-gray-700">Decision Maker</label>

                <input
                  type="text"
                  name="decision_maker"
                  value={newLead.decision_maker}
                  onChange={handleChange}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                  placeholder="Decision maker name"
                />
              </div>

              <div>
                <label className="font-semibold text-gray-700">Contact Number</label>

                <input
                  type="text"
                  name="contact_no"
                  value={newLead.contact_no}
                  onChange={handleChange}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                  placeholder="Enter contact number"
                />
              </div>

              <div>
                <label className="font-semibold text-gray-700">Group</label>

                <select
                  name="group_name"
                  value={newLead.group_name}
                  onChange={handleChange}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                >
                  <option value="">Select Group</option>

                  {LEAD_GROUPS.map((group) => (
                    <option key={group} value={group}>
                      {group}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-gray-700">Sales Coordinator</label>

                <input
                  type="text"
                  name="sales_coordinator"
                  value={newLead.sales_coordinator}
                  onChange={handleChange}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                  placeholder="Sales coordinator"
                />
              </div>

              <div>
                <label className="font-semibold text-gray-700">Field Executive</label>

                <input
                  type="text"
                  name="field_executive"
                  value={newLead.field_executive}
                  onChange={handleChange}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                  placeholder="Field executive"
                />
              </div>
            </div>

            <div className="flex justify-end gap-4 mt-8">
              <button
                onClick={() => {
                  setShowAddModal(false);

                  resetLeadForm();
                }}
                className="bg-gray-300 hover:bg-gray-400 px-6 py-3 rounded-xl font-semibold"
              >
                Cancel
              </button>

              <button
                onClick={saveLead}
                className="bg-green-600 hover:bg-green-700 text-white px-6 py-3 rounded-xl font-semibold"
              >
                {editLeadId ? "Update Lead" : "Save Lead"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ASSIGN LEADS (Admin) */}
      {showAssignModal && isAdmin && (
        <SolarAssignLeads
          leads={leads}
          shownLeads={filteredLeads}
          getDistrict={getDistrict}
          onClose={() => setShowAssignModal(false)}
          onSaved={applyAssignments}
        />
      )}

      {/* CALLS BY DATE MODAL */}
      {showCallsModal && (
        <div className={MODAL_OVERLAY}>
          <div className="bg-white w-full h-full sm:h-auto sm:max-h-[calc(100vh-2rem)] sm:max-w-5xl rounded-none sm:rounded-3xl shadow-2xl p-4 sm:p-6 overflow-y-auto">
            <div className="sticky -top-4 sm:-top-6 z-10 bg-white -mt-4 sm:-mt-6 pt-4 sm:pt-6 pb-3 mb-2 flex justify-between items-center">
              <h2 className="text-2xl font-bold text-indigo-700">📞 Calls by Date</h2>

              <button
                onClick={() => setShowCallsModal(false)}
                className="text-red-500 text-3xl font-bold"
              >
                ×
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 mb-4">
              <button
                onClick={() => shiftCallsDate(-1)}
                className="h-9 px-3 rounded-lg border border-gray-300 text-sm font-semibold hover:bg-gray-50"
                title="Previous day"
              >
                ‹
              </button>

              <input
                type="date"
                value={callsDate}
                onChange={(e) => changeCallsDate(e.target.value)}
                className="h-9 border border-gray-300 rounded-lg px-3 text-sm"
              />

              <button
                onClick={() => shiftCallsDate(1)}
                className="h-9 px-3 rounded-lg border border-gray-300 text-sm font-semibold hover:bg-gray-50"
                title="Next day"
              >
                ›
              </button>

              <button
                onClick={() => changeCallsDate(todayStr())}
                className={`h-9 px-3 rounded-lg text-sm font-semibold ${
                  callsDate === todayStr()
                    ? "bg-indigo-600 text-white"
                    : "bg-indigo-100 text-indigo-700 hover:bg-indigo-200"
                }`}
              >
                Today
              </button>

              <button
                onClick={() => loadCalls(callsDate)}
                className="h-9 px-3 rounded-lg bg-gray-100 hover:bg-gray-200 text-sm font-semibold"
              >
                ⟳ Reload
              </button>
            </div>

            <div className="flex gap-2 mb-4 border-b">
              <button
                onClick={() => setCallsTab("done")}
                className={`px-4 py-2 text-sm font-semibold -mb-px border-b-2 ${
                  callsTab === "done"
                    ? "border-indigo-600 text-indigo-700"
                    : "border-transparent text-gray-500"
                }`}
              >
                Calls Done ({callsDone.length})
              </button>

              <button
                onClick={() => setCallsTab("due")}
                className={`px-4 py-2 text-sm font-semibold -mb-px border-b-2 ${
                  callsTab === "due"
                    ? "border-indigo-600 text-indigo-700"
                    : "border-transparent text-gray-500"
                }`}
              >
                Follow-ups Due ({callsDue.length})
              </button>
            </div>

            {callsTab === "done" ? (
              callsLoading ? (
                <div className="text-center text-gray-500 py-10">Loading...</div>
              ) : callsError ? (
                <div className="text-center text-red-600 py-10">{callsError}</div>
              ) : callsDone.length === 0 ? (
                <div className="text-center text-gray-500 py-10">
                  No calls recorded on this date
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[800px] text-sm">
                    <thead className="bg-[#173b96] text-white">
                      <tr>
                        <th className="p-2 text-left">#</th>
                        <th className="p-2 text-left">Company</th>
                        <th className="p-2 text-left">Contact</th>
                        <th className="p-2 text-left">Call Status</th>
                        <th className="p-2 text-left">Note</th>
                        <th className="p-2 text-left">Next Follow Up</th>
                        <th className="p-2 text-left">By</th>
                      </tr>
                    </thead>

                    <tbody>
                      {callsDone.map((call, index) => (
                        <tr key={call.id} className="border-b align-top hover:bg-gray-50">
                          <td className="p-2">{index + 1}</td>
                          <td className="p-2">
                            <button
                              onClick={() => openNotesFromCalls(call.lead_id)}
                              className="text-blue-700 font-semibold hover:underline text-left"
                            >
                              {call.company_name || `Lead #${call.lead_id}`}
                            </button>
                          </td>
                          <td className="p-2 whitespace-nowrap">{call.contact_no || "-"}</td>
                          <td className="p-2">
                            <span className="inline-block px-2 py-0.5 rounded-full text-xs font-semibold bg-gray-100 text-gray-700">
                              {call.call_status || "-"}
                            </span>
                          </td>
                          <td className="p-2 whitespace-pre-wrap max-w-[280px]">{call.note}</td>
                          <td className="p-2 whitespace-nowrap">
                            {call.followup_date || "-"}
                          </td>
                          <td className="p-2">{call.added_by || "-"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : callsDue.length === 0 ? (
              <div className="text-center text-gray-500 py-10">
                No follow-ups due on this date
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[800px] text-sm">
                  <thead className="bg-[#173b96] text-white">
                    <tr>
                      <th className="p-2 text-left">#</th>
                      <th className="p-2 text-left">Company</th>
                      <th className="p-2 text-left">Decision Maker</th>
                      <th className="p-2 text-left">Contact</th>
                      <th className="p-2 text-left">Last Status</th>
                      <th className="p-2 text-left">Lead Type</th>
                    </tr>
                  </thead>

                  <tbody>
                    {callsDue.map((lead, index) => (
                      <tr key={lead.id} className="border-b align-top hover:bg-gray-50">
                        <td className="p-2">{index + 1}</td>
                        <td className="p-2">
                          <button
                            onClick={() => openNotes(lead)}
                            className="text-blue-700 font-semibold hover:underline text-left"
                          >
                            {lead.company_name || "-"}
                          </button>
                        </td>
                        <td className="p-2">{lead.decision_maker || "-"}</td>
                        <td className="p-2 whitespace-nowrap">{lead.contact_no || "-"}</td>
                        <td className="p-2">{lead.call_status || "Not Contacted"}</td>
                        <td className="p-2">{lead.lead_type || "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <p className="text-xs text-gray-400 mt-4">
              Calls Done = notes with this Note Date. Follow-ups Due = leads whose
              next follow-up is this date. Click a company to open its notes.
            </p>
          </div>
        </div>
      )}

      {/* NOTES MODAL */}

      {showNotesModal && (
        <div className={MODAL_OVERLAY}>
          <div className="bg-white w-full h-full sm:h-auto sm:max-h-[calc(100vh-2rem)] sm:max-w-3xl rounded-none sm:rounded-3xl shadow-2xl p-4 sm:p-6 overflow-y-auto">
            <div className="sticky -top-4 sm:-top-6 z-10 bg-white -mt-4 sm:-mt-6 pt-4 sm:pt-6 pb-3 mb-4 flex justify-between items-center">
              <div>
                <h2 className="text-3xl font-bold text-blue-700">Lead Notes</h2>

                <p className="text-gray-500 mt-1">{selectedLead?.company_name}</p>

                {/* Expo lead: what they asked for at the expo */}
                {selectedLead?.group_name === EXPO_GROUP && (
                  <p className="text-sm text-purple-700 mt-1">
                    🎪 {selectedLead.expo_category || "Expo"}
                    {selectedLead.product_interest && ` · ${selectedLead.product_interest}`}
                  </p>
                )}
              </div>

              <button
                onClick={() => setShowNotesModal(false)}
                className="text-red-500 text-3xl font-bold"
              >
                ×
              </button>
            </div>

            <div className="bg-gray-100 rounded-2xl p-4 mb-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div>
                  <label className="font-semibold text-gray-700">Note Date</label>

                  <input
                    type="date"
                    value={noteDate}
                    onChange={(e) => changeNoteDate(e.target.value)}
                    className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                  />
                </div>

                <div>
                  <label className="font-semibold text-gray-700">Follow Up Date</label>

                  <input
                    type="date"
                    value={followupDate}
                    onChange={(e) => setFollowupDate(e.target.value)}
                    disabled={followupDisabled}
                    className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3 disabled:bg-gray-200 disabled:text-gray-400 disabled:cursor-not-allowed"
                  />

                  {followupDisabled && (
                    <p className="text-xs text-gray-500 mt-1">
                      No follow-up for {callStatus}.
                    </p>
                  )}

                  {callStatus === "Converted" && (
                    <p className="text-xs text-emerald-700 mt-1">
                      Set to 1 month after the note date. You can change it.
                    </p>
                  )}
                </div>

                <div>
                  <label className="font-semibold text-gray-700">Added By</label>

                  {/* Logged-in user's name (Firebase). Not editable. */}
                  <input
                    type="text"
                    value={loggedInUser}
                    readOnly
                    className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3 bg-gray-200 text-gray-700 cursor-not-allowed"
                  />
                </div>

                <div>
                  <label className="font-semibold text-gray-700">Call Status</label>

                  <select
                    value={callStatus}
                    onChange={(e) => changeCallStatus(e.target.value)}
                    className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                  >
                    {CALL_STATUSES.map((status) => (
                      <option key={status}>{status}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="font-semibold text-gray-700">Enquiry</label>

                  {/* Yes: the enquiry is added to Enquiry Capture when the call is saved. */}
                  <select
                    value={callEnquired}
                    onChange={(e) => setCallEnquired(e.target.value)}
                    className={`w-full mt-2 border rounded-xl px-4 py-3 ${
                      callEnquired === "Yes"
                        ? "border-amber-400 bg-amber-50 font-semibold text-amber-800"
                        : "border-gray-300"
                    }`}
                    title="Yes = add this enquiry to Enquiry Capture"
                  >
                    <option value="No">No</option>
                    <option value="Yes">Yes - add to Enquiry Capture</option>
                  </select>
                </div>

                {callStatus === "Quotation Sent" && (
                  <div>
                    <label className="font-semibold text-gray-700">
                      Quotation Number <span className="text-red-500">*</span>
                    </label>

                    <input
                      type="text"
                      value={quotationNo}
                      onChange={(e) => setQuotationNo(e.target.value)}
                      placeholder="Enter quotation number"
                      className="w-full mt-2 border border-indigo-300 rounded-xl px-4 py-3"
                    />
                  </div>
                )}

                {callStatus === "Converted" && (
                  <div>
                    <label className="font-semibold text-gray-700">
                      Invoice Number <span className="text-red-500">*</span>
                    </label>

                    <input
                      type="text"
                      value={invoiceNo}
                      onChange={(e) => setInvoiceNo(e.target.value)}
                      placeholder="Enter invoice number"
                      className="w-full mt-2 border border-emerald-300 rounded-xl px-4 py-3"
                    />
                  </div>
                )}
              </div>

              {/* Quick note: fills the box (adds a new line if there is text already) */}
              <select
                value=""
                onChange={(e) => {
                  const preset = e.target.value;
                  if (!preset) return;
                  if (preset === "__manage__") {
                    setManageSavedNotes(true);
                    return;
                  }
                  addQuickNote(preset);
                }}
                className="block w-0 min-w-full mb-2 border border-blue-300 rounded-xl px-4 py-3 bg-blue-50 text-gray-700"
              >
                <option value="">⚡ Quick note - choose a ready-made note...</option>
                <optgroup label="Ready-made notes">
                  {SOLAR_PRESET_NOTES.map((text, i) => (
                    <option key={`p-${i}`} value={text}>
                      {i + 1}. {shortNoteText(text)}
                    </option>
                  ))}
                </optgroup>
                {savedNotes.length > 0 && (
                  <optgroup label="My saved notes">
                    {savedNotes.map((text, i) => (
                      <option key={`s-${i}`} value={text}>
                        ⭐ {shortNoteText(text)}
                      </option>
                    ))}
                    <option value="__manage__">🗑 Remove saved notes...</option>
                  </optgroup>
                )}
              </select>

              <textarea
                rows="4"
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                placeholder="Enter note..."
                className="w-full border border-gray-300 rounded-xl p-4 outline-none"
              />

              <button
                type="button"
                onClick={saveCurrentNote}
                disabled={!newNote.trim()}
                className="block text-sm text-blue-700 hover:underline disabled:text-gray-400 disabled:no-underline"
                title="Add this note to your Quick note list to use it again"
              >
                ⭐ Save this note to Quick notes
              </button>

              {manageSavedNotes && (
                <div className="border rounded-xl bg-white p-3 mt-2 text-sm">
                  <div className="flex justify-between items-center mb-2">
                    <span className="font-semibold text-gray-700">My saved notes</span>
                    <button
                      type="button"
                      onClick={() => setManageSavedNotes(false)}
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
                          <span className="flex-1 break-words whitespace-pre-wrap">{text}</span>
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

              <button
                onClick={addNote}
                className="mt-4 bg-blue-700 hover:bg-blue-800 text-white px-6 py-3 rounded-xl font-semibold"
              >
                Add Note
              </button>
            </div>

            <div className="space-y-4">
              {notes.length > 0 ? (
                notes.map((item) => (
                  <div
                    key={item.id}
                    className="bg-[#eef4ff] border border-blue-100 rounded-2xl p-5"
                  >
                    <div className="flex flex-wrap justify-between items-center mb-3 gap-3">
                      <div className="flex flex-wrap gap-2">
                        <span className="text-sm bg-blue-100 text-blue-700 px-3 py-1 rounded-full">
                          📝 Note Date: {item.note_date}
                        </span>

                        <span className="text-sm bg-yellow-100 text-yellow-700 px-3 py-1 rounded-full">
                          📅 Follow Up: {item.followup_date || "-"}
                        </span>

                        <span className="text-sm bg-red-100 text-red-700 px-3 py-1 rounded-full">
                          📞 {item.call_status || "Not Updated"}
                        </span>

                        {item.quotation_no && (
                          <span className="text-sm bg-indigo-100 text-indigo-700 px-3 py-1 rounded-full">
                            🧾 Quotation No: {item.quotation_no}
                          </span>
                        )}

                        {item.invoice_no && (
                          <span className="text-sm bg-emerald-100 text-emerald-800 px-3 py-1 rounded-full">
                            💰 Invoice No: {item.invoice_no}
                          </span>
                        )}

                        <span className="text-sm bg-green-100 text-green-700 px-3 py-1 rounded-full">
                          👤 {item.added_by}
                        </span>
                      </div>
                    </div>

                    <div className="flex justify-between items-start gap-4">
                      <p className="text-gray-800 whitespace-pre-wrap flex-1">
                        {item.note}
                      </p>

                      <button
                        onClick={() => deleteNote(item.id)}
                        className="bg-red-500 hover:bg-red-600 text-white px-3 py-1 rounded-lg text-sm"
                      >
                        🗑 Delete
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="text-center text-gray-500 py-10">No Notes Added</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* WHATSAPP MODAL */}
      {showBulkWhatsapp && (
        <div className={MODAL_OVERLAY}>
          <div className="bg-white w-full h-full sm:h-auto sm:max-h-[calc(100vh-2rem)] sm:max-w-3xl rounded-none sm:rounded-3xl shadow-2xl p-4 sm:p-6 overflow-y-auto">
            <div className="sticky -top-4 sm:-top-6 z-10 bg-white -mt-4 sm:-mt-6 pt-4 sm:pt-6 pb-3 mb-4 flex justify-between items-center">
              <div>
                <h2 className="text-2xl sm:text-3xl font-bold text-green-700">Bulk WhatsApp</h2>
                <p className="text-gray-500 mt-1">
                  {selectedLeads.length} lead(s) selected · sent one by one from the business number
                </p>
              </div>
              <button
                onClick={() => setShowBulkWhatsapp(false)}
                className="text-red-500 text-3xl font-bold"
              >
                ×
              </button>
            </div>

            <div className="mb-4">
              <label className="font-semibold text-gray-700">Catalog PDF</label>
              <select
                value={selectedCatalogId}
                onChange={(e) => setSelectedCatalogId(e.target.value)}
                className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
              >
                <option value="">No catalog</option>
                {catalogs.map((catalog) => (
                  <option key={catalog.id} value={String(catalog.id)}>
                    {catalog.name}
                  </option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">
                Sent to everyone with templates that have a PDF (document) header.
              </p>
            </div>

            <ApiTemplateSender
              key={selectedLeads.map((lead) => lead.id).join(",")}
              recipients={selectedLeads.map((lead) => ({
                key: String(lead.id),
                mobile: getWhatsappMobile(lead.contact_no),
                customerName: lead.decision_maker || lead.company_name || "",
                reference: lead.company_name || "",
                title: lead.company_name || lead.decision_maker || "",
                fields: solarLeadFields(lead, selectedCatalog),
              }))}
              purpose="solar"
              storageKey="everest_solar_api_template_fields"
              documentUrl={selectedCatalog?.url || ""}
              documentName={selectedCatalog ? getCatalogFileName(selectedCatalog) : ""}
              defaultOrder={["decision_maker", "company_name", "sender_name", "catalog_link"]}
              onSent={(recipient, { templateName, text, pdfAttached, number }) => {
                const lead = selectedLeads.find((item) => String(item.id) === recipient.key);
                logWhatsappSend(recipient.mobile, pdfAttached, {
                  lead_id: recipient.key,
                  party_name: lead?.company_name || "",
                  customer_name: lead?.decision_maker || "",
                  template_id: `api:${templateName}`,
                  template_name: `API: ${templateName}${number?.label ? ` (from ${number.label})` : ""}`,
                  message: text,
                });
              }}
            />
          </div>
        </div>
      )}

      {showWhatsappModal && (
        <div className={MODAL_OVERLAY}>
          <div className="bg-white w-full h-full sm:h-auto sm:max-h-[calc(100vh-2rem)] sm:max-w-3xl rounded-none sm:rounded-3xl shadow-2xl p-4 sm:p-6 overflow-y-auto">
            {/* Title + close stay at the top while the popup scrolls */}
            <div className="sticky -top-4 sm:-top-6 z-10 bg-white -mt-4 sm:-mt-6 pt-4 sm:pt-6 pb-3 mb-4 flex justify-between items-center">
              <div>
                <h2 className="text-3xl font-bold text-green-700">Send WhatsApp</h2>

                <p className="text-gray-500 mt-1">
                  {whatsappLead?.company_name} · {whatsappLead?.contact_no || "No number"}
                </p>

                {whatsappLeadLog.length > 0 ? (
                  <button
                    onClick={() => openWhatsappLog(whatsappLead?.company_name || "")}
                    className="text-sm text-green-700 font-semibold hover:underline mt-1"
                  >
                    Sent {whatsappLeadLog.length} time
                    {whatsappLeadLog.length > 1 ? "s" : ""} before · last by{" "}
                    {whatsappLeadLog[0].sent_by} on {whatsappLeadLog[0].created_at} ›
                  </button>
                ) : (
                  <p className="text-sm text-gray-400 mt-1">
                    No WhatsApp sent to this lead yet
                  </p>
                )}
              </div>

              <button
                onClick={() => setShowWhatsappModal(false)}
                className="text-red-500 text-3xl font-bold"
              >
                ×
              </button>
            </div>

            <div className="flex flex-wrap gap-2 mb-4">
              <button
                onClick={() => setWhatsappSendMode("app")}
                className={`px-4 py-2 rounded-xl font-semibold text-sm ${
                  whatsappSendMode === "app"
                    ? "bg-green-700 text-white"
                    : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                }`}
              >
                📱 Open WhatsApp on this device
              </button>
              <button
                onClick={() => setWhatsappSendMode("api")}
                className={`px-4 py-2 rounded-xl font-semibold text-sm ${
                  whatsappSendMode === "api"
                    ? "bg-green-700 text-white"
                    : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                }`}
              >
                ⚡ Send from business number
              </button>
            </div>

            {whatsappSendMode === "api" && (
              <div className="space-y-4">
                <div>
                  <label className="font-semibold text-gray-700">Catalog PDF</label>
                  <select
                    value={selectedCatalogId}
                    onChange={(e) => changeWhatsappCatalog(e.target.value)}
                    className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                  >
                    <option value="">No catalog</option>
                    {catalogs.map((catalog) => (
                      <option key={catalog.id} value={String(catalog.id)}>
                        {catalog.name}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-gray-500 mt-1">
                    Used by templates with a PDF (document) header, and for {"{catalog_link}"}.
                  </p>
                </div>

                <ApiTemplateSender
                  mobile={getWhatsappMobile(whatsappLead?.contact_no)}
                  customerName={whatsappLead?.decision_maker || whatsappLead?.company_name || ""}
                  purpose="solar"
                  reference={whatsappLead?.company_name || ""}
                  storageKey="everest_solar_api_template_fields"
                  documentUrl={selectedCatalog?.url || ""}
                  documentName={selectedCatalog ? getCatalogFileName(selectedCatalog) : ""}
                  defaultOrder={["decision_maker", "company_name", "sender_name", "catalog_link"]}
                  fields={{
                    decision_maker: { label: "Contact person", value: whatsappLead?.decision_maker || "Sir/Madam" },
                    company_name: { label: "Company name", value: whatsappLead?.company_name || "" },
                    contact_no: { label: "Contact number", value: whatsappLead?.contact_no || "" },
                    sender_name: { label: "Your name", value: loggedInUser || "" },
                    catalog_name: { label: "Catalog name", value: selectedCatalog?.name || "" },
                    catalog_link: { label: "Catalog link", value: selectedCatalog?.url || "" },
                  }}
                  onSent={(recipient, { templateName, text, pdfAttached, number }) =>
                    logWhatsappSend(getWhatsappMobile(whatsappLead?.contact_no), pdfAttached, {
                      template_id: `api:${templateName}`,
                      template_name: `API: ${templateName}${number?.label ? ` (from ${number.label})` : ""}`,
                      message: text,
                    })
                  }
                />
              </div>
            )}

            {whatsappSendMode === "app" && (
            <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
              <div>
                <label className="font-semibold text-gray-700">Template</label>

                <select
                  value={selectedTemplateId}
                  onChange={(e) => changeWhatsappTemplate(e.target.value)}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                >
                  {whatsappTemplates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-gray-700">Catalog PDF</label>

                <select
                  value={selectedCatalogId}
                  onChange={(e) => changeWhatsappCatalog(e.target.value)}
                  className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                >
                  <option value="">No catalog</option>

                  {catalogs.map((catalog) => (
                    <option key={catalog.id} value={String(catalog.id)}>
                      {catalog.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {selectedCatalog && (
              <div className="mb-4">
                <label className="inline-flex items-center gap-2 font-semibold text-gray-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attachPdf}
                    onChange={(e) => changeAttachPdf(e.target.checked)}
                    className="w-4 h-4"
                  />
                  Send catalog as PDF file (not a link)
                </label>

                {catalogPdfError && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    <button
                      onClick={() => setCatalogBlobRetry((prev) => prev + 1)}
                      className="bg-blue-100 hover:bg-blue-200 text-blue-700 px-3 py-1 rounded-lg text-sm font-semibold"
                    >
                      Retry
                    </button>

                    <button
                      onClick={() => changeAttachPdf(false)}
                      className="bg-gray-200 hover:bg-gray-300 text-gray-700 px-3 py-1 rounded-lg text-sm font-semibold"
                    >
                      Send link instead
                    </button>
                  </div>
                )}

                {willAttachPdf && (
                  <p
                    className={`text-sm mt-1 break-all ${
                      catalogPdfError ? "text-red-600" : "text-gray-500"
                    }`}
                  >
                    {catalogPdfError
                      ? catalogPdfError
                      : catalogPdfLoading
                      ? "Loading catalog PDF..."
                      : isMobileDevice()
                      ? "Tap the button, choose WhatsApp, then this lead's chat. The PDF goes with the message."
                      : "The PDF downloads and WhatsApp opens this lead's chat. Attach the downloaded PDF (📎 › Document) and press Send."}
                  </p>
                )}
              </div>
            )}

            <label className="font-semibold text-gray-700">Message</label>

            <textarea
              rows="10"
              value={whatsappMessage}
              onChange={(e) => setWhatsappMessage(e.target.value)}
              className="w-full mt-2 border border-gray-300 rounded-xl p-4 outline-none"
            />

            <div className="flex flex-wrap justify-end gap-3 mt-4">
              {selectedCatalog && (
                <a
                  href={selectedCatalog.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bg-blue-100 hover:bg-blue-200 text-blue-700 px-5 py-3 rounded-xl font-semibold"
                >
                  📄 View Catalog
                </a>
              )}

              <button
                onClick={sendWhatsapp}
                disabled={catalogPdfLoading}
                className="bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white px-6 py-3 rounded-xl font-semibold inline-flex items-center gap-2"
              >
                <FaWhatsapp className="text-xl" />{" "}
                {catalogPdfLoading
                  ? "Loading PDF..."
                  : willAttachPdf
                  ? "Open WhatsApp with PDF"
                  : "Open WhatsApp"}
              </button>
            </div>
            </>
            )}

            {isAdmin && (
              <div className="mt-6 border-t pt-4">
                <button
                  onClick={() => setShowWhatsappManager((prev) => !prev)}
                  className="text-blue-700 font-semibold hover:underline"
                >
                  {showWhatsappManager ? "▲" : "▼"} Manage templates & catalogs
                </button>

                {showWhatsappManager && (
                  <div className="space-y-6 mt-4">
                    <div className="bg-gray-100 rounded-2xl p-4">
                      <div className="flex justify-between items-center mb-3">
                        <h3 className="font-bold text-gray-800">Templates</h3>

                        <button
                          onClick={() =>
                            setEditingTemplate({ id: "", name: "", message: "" })
                          }
                          className="bg-blue-700 hover:bg-blue-800 text-white px-4 py-2 rounded-lg text-sm font-semibold"
                        >
                          + New Template
                        </button>
                      </div>

                      <div className="space-y-2">
                        {whatsappTemplates.map((template) => (
                          <div
                            key={template.id}
                            className="flex justify-between items-center bg-white rounded-xl px-4 py-2"
                          >
                            <span className="font-medium">{template.name}</span>

                            <div className="flex gap-2">
                              <button
                                onClick={() => setEditingTemplate({ ...template })}
                                className="bg-yellow-100 hover:bg-yellow-200 px-3 py-1 rounded-lg text-sm"
                              >
                                ✏️
                              </button>

                              <button
                                onClick={() => deleteTemplate(template)}
                                className="bg-red-100 hover:bg-red-200 px-3 py-1 rounded-lg text-sm"
                              >
                                🗑️
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>

                      {editingTemplate && (
                        <div className="mt-4 bg-white rounded-xl p-4">
                          <input
                            type="text"
                            value={editingTemplate.name}
                            onChange={(e) =>
                              setEditingTemplate({
                                ...editingTemplate,
                                name: e.target.value,
                              })
                            }
                            placeholder="Template name"
                            className="w-full border border-gray-300 rounded-xl px-4 py-3"
                          />

                          <textarea
                            rows="8"
                            value={editingTemplate.message}
                            onChange={(e) =>
                              setEditingTemplate({
                                ...editingTemplate,
                                message: e.target.value,
                              })
                            }
                            placeholder="Message"
                            className="w-full mt-3 border border-gray-300 rounded-xl p-4 outline-none"
                          />

                          <p className="text-xs text-gray-500 mt-2">
                            Placeholders: {"{company_name}"} {"{decision_maker}"}{" "}
                            {"{contact_no}"} {"{catalog_name}"} {"{catalog_link}"}{" "}
                            {"{sender_name}"} {"{sender_mobile}"}
                          </p>

                          <div className="flex justify-end gap-3 mt-3">
                            <button
                              onClick={() => setEditingTemplate(null)}
                              className="bg-gray-300 hover:bg-gray-400 px-5 py-2 rounded-xl font-semibold"
                            >
                              Cancel
                            </button>

                            <button
                              onClick={saveTemplate}
                              disabled={whatsappSaving}
                              className="bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white px-5 py-2 rounded-xl font-semibold"
                            >
                              {whatsappSaving ? "Saving..." : "Save Template"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="bg-gray-100 rounded-2xl p-4">
                      <h3 className="font-bold text-gray-800 mb-3">Catalog PDFs</h3>

                      <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-3 items-center">
                        <input
                          type="text"
                          value={catalogName}
                          onChange={(e) => setCatalogName(e.target.value)}
                          placeholder="Catalog name"
                          className="w-full border border-gray-300 rounded-xl px-4 py-3"
                        />

                        <input
                          key={catalogFile ? "file" : "empty"}
                          type="file"
                          accept="application/pdf"
                          onChange={(e) => setCatalogFile(e.target.files?.[0] || null)}
                          className="w-full text-sm"
                        />

                        <button
                          onClick={uploadCatalog}
                          disabled={whatsappSaving}
                          className="bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white px-5 py-3 rounded-xl font-semibold"
                        >
                          {whatsappSaving ? "Uploading..." : "Upload"}
                        </button>
                      </div>

                      <div className="space-y-2 mt-4">
                        {catalogs.length > 0 ? (
                          catalogs.map((catalog) => (
                            <div
                              key={catalog.id}
                              className="flex justify-between items-center bg-white rounded-xl px-4 py-2 gap-3"
                            >
                              <a
                                href={catalog.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-blue-700 hover:underline break-all"
                              >
                                📄 {catalog.name}
                              </a>

                              <button
                                onClick={() => deleteCatalog(catalog)}
                                className="bg-red-100 hover:bg-red-200 px-3 py-1 rounded-lg text-sm"
                              >
                                🗑️
                              </button>
                            </div>
                          ))
                        ) : (
                          <p className="text-gray-500 text-sm">No catalog uploaded yet.</p>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* WHATSAPP LOG (solar only) */}
      {showWhatsappLog && (
        <WhatsappLogModal
          variant="solar"
          log={whatsappLog}
          loading={whatsappLogLoading}
          initialSearch={whatsappLogInitialSearch}
          screenWidth={window.innerWidth}
          onReload={fetchWhatsappLog}
          onClose={() => setShowWhatsappLog(false)}
        />
      )}
    </div>
  );
};

export default SolarNewLeads;

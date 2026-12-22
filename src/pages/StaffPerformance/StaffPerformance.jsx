import React, { useEffect, useMemo, useState } from "react";
import { collection, getDocs } from "firebase/firestore";
import * as XLSX from "xlsx";
import { ChevronDown, ChevronUp, Search } from "lucide-react";
import Banner from "../../components/Banner/Banner.jsx";
import { db } from "../../components/firebase";
import FunnelSteps from "../../components/PersonFunnel/FunnelSteps";
import ConversionList from "../../components/PersonFunnel/ConversionList";
import ModuleBreakdown from "../../components/PersonFunnel/ModuleBreakdown";
import SalesConversionList from "../../components/PersonFunnel/SalesConversionList";
import {
  expectedValueOf,
  fetchKsebCalls,
  fetchPoAmounts,
  fetchPoInvoices,
  invoiceKeyOf,
  ksebFunnelFor,
  poKeyOf,
} from "../../components/PersonFunnel/ksebFunnel";
import {
  enquiriesInPeriod,
  fetchKsebEnquiries,
  ksebEnquiryFunnelFor,
  unmatchedEnquiryNames,
} from "../../components/PersonFunnel/ksebEnquiryFunnel";
import {
  EMPTY_FUNNEL,
  MODULES,
  QUICK_RANGES,
  fetchModuleReport,
  matchKey,
  money,
  nameKey,
  percent,
  personView,
  showDate,
  sumFunnels,
  toInputDate,
} from "../../components/PersonFunnel/personFunnel";

// Admin page: every person's details with their
// Calls -> Enquiry -> Quotation -> Converted numbers.
// People come from Firestore "Users". Numbers, per module:
//   Sales CRM, New Lead GEN, Solar New Leads, Quotation Wise Followup
//     -> person_funnel_report.php
//   KSEB Call History -> get_all_calls.php (worked out in the browser)
//   KSEB Enquiry      -> kseb_enquiry.php?action=list: enquiries added on the
//                        KSEB Enquiry page (field executives who save no calls)
// matched by the name each page saves on a call (first or full name);
// KSEB Enquiry rows by the uid of the person who added them.

const KSEB_MODULE = { key: "kseb", label: "KSEB Call History", match: "full_name" };
const KSEB_ENQUIRY_MODULE = { key: "kseb_enquiry", label: "KSEB Enquiry Page", match: "full_name" };
const MODULE_OPTIONS = [...MODULES, KSEB_MODULE, KSEB_ENQUIRY_MODULE];

const ROLE_LABEL = {
  admin: "Admin",
  user: "User",
  sales: "Sales",
  KsebUser: "KSEB User",
};

const COLUMNS = [
  { key: "name", label: "Person" },
  { key: "role", label: "Role" },
  { key: "calls", label: "Calls", num: true },
  { key: "leads_called", label: "Unique Calls", num: true },
  { key: "enquiries", label: "Enquiry", num: true },
  { key: "quoted", label: "Quotation", num: true },
  { key: "billed", label: "Converted", num: true },
  { key: "billed_value", label: "Billed Value", num: true },
  { key: "conversion", label: "Conversion Rate", num: true },
  { key: "last_call", label: "Last Call" },
];

export default function StaffPerformance() {
  const ranges = useMemo(() => QUICK_RANGES(), []);
  const today = new Date();

  const [fromDate, setFromDate] = useState(
    toInputDate(new Date(today.getFullYear(), today.getMonth(), 1))
  );
  const [toDate, setToDate] = useState(toInputDate(today));

  const [users, setUsers] = useState([]);
  const [report, setReport] = useState({ modules: {}, conversions: [], warnings: [] });
  const [kseb, setKseb] = useState({ calls: [], invoices: {}, poAmounts: {}, enquiries: [], enquiryError: "" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [onlyActive, setOnlyActive] = useState(false);
  const [sort, setSort] = useState({ key: "calls", dir: "desc" });
  const [openId, setOpenId] = useState(null);

  // ---------- load ----------
  useEffect(() => {
    getDocs(collection(db, "Users"))
      .then((snap) => setUsers(snap.docs.map((d) => ({ id: d.id, ...d.data() }))))
      .catch((err) => {
        console.error(err);
        setError("Could not load users: " + (err.message || err));
      });
  }, []);

  const loadReport = async (from = fromDate, to = toDate) => {
    setLoading(true);
    setError("");
    try {
      let enquiryError = "";
      const [rep, calls, invoices, enquiries, poAmounts] = await Promise.all([
        fetchModuleReport({ from, to }),
        fetchKsebCalls().catch((err) => {
          console.error(err);
          return [];
        }),
        fetchPoInvoices(),
        fetchKsebEnquiries().catch((err) => {
          console.error(err);
          enquiryError = err.message || String(err);
          return [];
        }),
        fetchPoAmounts(),
      ]);
      setReport(rep);
      setKseb({ calls, invoices, poAmounts, enquiries, enquiryError });
    } catch (err) {
      setError(err.message || "Failed to load report");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyRange = (r) => {
    const from = toInputDate(r.from);
    const to = toInputDate(r.to);
    setFromDate(from);
    setToDate(to);
    loadReport(from, to);
  };

  // ---------- people + numbers ----------
  // fromDate/toDate are read only when a report is loaded (report/kseb change).
  const people = useMemo(() => {
    const wantKseb = moduleFilter === "all" || moduleFilter === "kseb";
    const wantEnquiry = moduleFilter === "all" || moduleFilter === "kseb_enquiry";
    const salesModule =
      moduleFilter === "kseb" || moduleFilter === "kseb_enquiry" ? null : moduleFilter;
    const enquiryExtra = wantEnquiry
      ? unmatchedEnquiryNames(kseb.enquiries, users, fromDate, toDate)
      : {};

    const nameCount = {};
    users.forEach((u) => {
      const k = nameKey(u.firstName);
      if (k) nameCount[k] = (nameCount[k] || 0) + 1;
    });

    // Module rows already given to a user, so the rest can be listed.
    const used = {};
    MODULES.forEach((m) => {
      used[m.key] = new Set();
    });

    const build = (base, first, last, uid = "") => {
      const view = salesModule
        ? personView(report, first, last, salesModule)
        : { byModule: [], conversions: [] };
      view.byModule.forEach((m) => {
        if (m.calls) used[m.key].add(matchKey(m, first, last));
      });
      const ksebStats = wantKseb
        ? ksebFunnelFor(kseb.calls, `${first} ${last}`.trim(), fromDate, toDate, kseb.invoices)
        : null;
      const fullName = `${first} ${last}`.trim();
      // POs this person's KSEB Call History already lists: not counted again from KSEB Enquiry
      // One order counted once when it is in both KSEB Call History and KSEB Enquiry:
      //  - same PO number -> the Call History row is kept
      //  - same Impress Money / Imprest invoice -> the billed row is kept
      //    (Call History when its invoice is on KSEB Invoices, else KSEB Enquiry)
      const callOrders = [...(ksebStats?.conversions || []), ...(ksebStats?.poPending || [])];
      const billedImpressKeys = (ksebStats?.conversions || [])
        .filter((o) => !o.po_no)
        .flatMap((o) => [...(o.invoices || []).map(invoiceKeyOf), ...(o.typed_invoice_keys || [])]);
      const callPoKeys = new Set([
        ...callOrders.map((o) => (o.po_no ? poKeyOf(o.po_no) : "")).filter(Boolean),
        ...billedImpressKeys.filter(Boolean).map((k) => `inv:${k}`),
      ]);
      const enquiryStats =
        wantEnquiry && (uid || enquiryExtra[nameKey(fullName)])
          ? ksebEnquiryFunnelFor(kseb.enquiries, uid, fullName, fromDate, toDate, kseb.invoices, callPoKeys)
          : null;
      // Impress Money call not billed yet, but the same invoice is on a KSEB Enquiry
      // Imprest: listed there (billed), not again under "Not Billed Yet"
      if (ksebStats && enquiryStats) {
        const enquiryInvoiceKeys = new Set(
          [...enquiryStats.conversions, ...enquiryStats.poPending]
            .filter((o) => o.type === "Imprest")
            .flatMap((o) => (o.invoices || []).flatMap((inv) => String(inv).split(/[,;\n]+/)))
            .map(invoiceKeyOf)
            .filter(Boolean)
        );
        ksebStats.poPending = ksebStats.poPending.filter(
          (o) => o.po_no || !(o.typed_invoice_keys || []).some((k) => enquiryInvoiceKeys.has(k))
        );
      }
      // Expected value = orders not billed yet (PO amount, else quotation amount)
      [ksebStats, enquiryStats].forEach((st) => {
        if (!st) return;
        st.poPending = st.poPending.map((o) => ({ ...o, expected_value: expectedValueOf(o, kseb.poAmounts) }));
        st.expected_value = st.poPending.reduce((t, o) => t + o.expected_value, 0);
      });
      const byModule = [...view.byModule];
      if (ksebStats && (ksebStats.calls || base.isKseb)) {
        byModule.push({ ...KSEB_MODULE, ...ksebStats });
      }
      if (enquiryStats && (enquiryStats.enquiries || moduleFilter === "kseb_enquiry")) {
        byModule.push({ ...KSEB_ENQUIRY_MODULE, ...enquiryStats });
      }
      const tag = (rows, module) => rows.map((r) => ({ ...r, module }));
      const total = sumFunnels(byModule);
      return {
        ...base,
        ...total,
        billed_value: total.billed_value,
        expected_value: byModule.reduce((t, m) => t + (Number(m.expected_value) || 0), 0),
        byModule,
        salesConversions: view.conversions,
        last_enquiry: enquiryStats?.last_enquiry || "",
        ksebConversions: [
          ...tag(ksebStats?.conversions || [], KSEB_MODULE.label),
          ...tag(enquiryStats?.enquiries ? enquiryStats.conversions : [], KSEB_ENQUIRY_MODULE.label),
        ],
        ksebPending: [
          ...tag(ksebStats?.poPending || [], KSEB_MODULE.label),
          ...tag(enquiryStats?.enquiries ? enquiryStats.poPending : [], KSEB_ENQUIRY_MODULE.label),
        ],
        // Conversion rate = converted ÷ quotation
        conversion: percent(total.billed, total.quoted),
      };
    };

    const list = users.map((u) => {
      const k = nameKey(u.firstName);
      const isKseb = u.role === "KsebUser";
      return build(
        {
          id: u.id,
          name: `${u.firstName || ""} ${u.lastName || ""}`.trim() || u.email || "(no name)",
          firstName: u.firstName || "",
          email: u.email || "",
          phone: u.phone || "",
          role: u.role || "",
          designation: u.designation || "",
          photo: u.photo || "",
          sharedName: k && nameCount[k] > 1,
          registered: true,
          isKseb,
        },
        u.firstName || "",
        u.lastName || "",
        u.id
      );
    });

    // Calls / enquiries saved under a name that no user has (old or renamed staff).
    {
      const extra = { ...enquiryExtra };
      MODULES.forEach((m) => {
        if (!salesModule) return;
        if (salesModule !== "all" && m.key !== salesModule) return;
        (report.modules?.[m.key]?.people || []).forEach((r) => {
          const k = nameKey(r.name);
          if (k && !used[m.key].has(k)) extra[k] = extra[k] || r.name;
        });
      });
      Object.entries(extra).forEach(([k, name]) => {
        const p = build(
          {
            id: `caller-${k}`,
            name,
            firstName: name,
            email: "",
            phone: "",
            role: "",
            designation: "",
            photo: "",
            sharedName: false,
            registered: false,
            isKseb: false,
          },
          name,
          ""
        );
        // Keep only what nobody else was given.
        p.byModule = p.byModule.filter((m) => m.key !== "kseb");
        Object.assign(p, sumFunnels(p.byModule), {
          ksebConversions: p.ksebConversions.filter((c) => c.module !== KSEB_MODULE.label),
          ksebPending: p.ksebPending.filter((c) => c.module !== KSEB_MODULE.label),
        });
        p.expected_value = p.byModule.reduce((t, m) => t + (Number(m.expected_value) || 0), 0);
        p.conversion = percent(p.billed, p.quoted);
        list.push(p);
      });
    }

    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [users, report, kseb, moduleFilter]);

  const roles = useMemo(
    () => Array.from(new Set(people.map((p) => p.role).filter(Boolean))).sort(),
    [people]
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = people.filter((p) => {
      if (roleFilter !== "all" && p.role !== roleFilter) return false;
      if (onlyActive && !p.calls && !p.enquiries && !p.quoted && !p.billed) return false;
      if (!q) return true;
      return [p.name, p.email, p.phone, p.designation, ROLE_LABEL[p.role] || p.role]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });

    const col = COLUMNS.find((c) => c.key === sort.key);
    const dir = sort.dir === "asc" ? 1 : -1;
    // Persons with any activity (calls, enquiries, quotations or conversions)
    // always come before persons with none, whatever the sort column.
    const active = (p) => (p.calls || p.enquiries || p.quoted || p.billed ? 1 : 0);
    const num = (v) => Number(v) || 0;
    return list.sort((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
      const diff = col?.num
        ? num(x) - num(y)
        : String(x || "").localeCompare(String(y || ""));
      return (
        active(b) - active(a) ||
        diff * dir ||
        // Same value (e.g. 0 calls): more enquiries, quotations, conversions first
        num(b.enquiries) - num(a.enquiries) ||
        num(b.quoted) - num(a.quoted) ||
        num(b.billed) - num(a.billed) ||
        a.name.localeCompare(b.name)
      );
    });
  }, [people, search, roleFilter, onlyActive, sort]);

  const totals = useMemo(
    () =>
      visible.reduce(
        (t, p) => ({
          calls: t.calls + p.calls,
          leads_called: t.leads_called + p.leads_called,
          enquiries: p.enquiries == null ? t.enquiries : (t.enquiries || 0) + p.enquiries,
          quoted: t.quoted + p.quoted,
          billed: t.billed + p.billed,
          converted_leads: t.converted_leads + (p.converted_leads || 0),
          billed_value: t.billed_value + (Number(p.billed_value) || 0),
          expected_value: t.expected_value + (Number(p.expected_value) || 0),
          last_call: (p.last_call || "") > t.last_call ? p.last_call : t.last_call,
        }),
        { ...EMPTY_FUNNEL, enquiries: null, expected_value: 0 }
      ),
    [visible]
  );

  const toggleSort = (key) =>
    setSort((s) =>
      s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "desc" }
    );

  // ---------- export ----------
  const downloadExcel = () => {
    const head = [
      "Person", "Role", "Designation", "Phone", "Email",
      "Calls", "Unique Calls", "Enquiry", "Quotation", "Converted",
      "Billed Value", "Call→Enquiry %", "Enquiry→Quotation %", "Quotation→Converted %",
      "Conversion Rate % (Converted ÷ Quotation)", "Last Call / Enquiry",
    ];
    const rows = visible.map((p) => [
      p.name, ROLE_LABEL[p.role] || p.role, p.designation, p.phone, p.email,
      p.calls, p.leads_called, p.enquiries ?? "-", p.quoted, p.billed,
      p.billed_value,
      percent(p.enquiries, p.leads_called), percent(p.quoted, p.enquiries),
      percent(p.billed, p.quoted), p.conversion, showDate(p.last_call || p.last_enquiry),
    ]);
    const ws = XLSX.utils.aoa_to_sheet([
      [`Staff Performance ${showDate(fromDate)} to ${showDate(toDate)}`],
      [],
      head,
      ...rows,
      [],
      ["Total", "", "", "", "", totals.calls, totals.leads_called, totals.enquiries,
        totals.quoted, totals.billed, totals.billed_value, "", "", "",
        percent(totals.billed, totals.quoted)],
    ]);
    ws["!cols"] = head.map((h, i) => ({ wch: i < 5 ? 22 : 12 }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Staff Performance");

    const mHead = ["Person", "Module", "Calls", "Unique Calls", "Enquiry", "Quotation",
      "Converted", "Billed Value", "Last Call"];
    const mRows = visible.flatMap((p) =>
      p.byModule
        .filter((m) => m.calls || m.billed)
        .map((m) => [p.name, m.label, m.calls, m.leads_called, m.enquiries ?? "-", m.quoted,
          m.billed, m.billed_value ?? "-", showDate(m.last_call)])
    );
    const ms = XLSX.utils.aoa_to_sheet([mHead, ...mRows]);
    ms["!cols"] = mHead.map((h, i) => ({ wch: i < 2 ? 24 : 12 }));
    XLSX.utils.book_append_sheet(wb, ms, "Module-wise");

    const cHead = ["Person", "Module", "Party / Lead", "First Call", "Quotation No",
      "Quotation Date", "PO No", "Invoice No", "Invoice Date", "Value"];
    const cRows = visible.flatMap((p) => [
      ...p.salesConversions.map((c) => [p.name, c.module, c.party, showDate(c.first_call),
        c.quotation_no, showDate(c.quotation_date), "", c.invoice_no, showDate(c.invoice_date),
        c.billed_value || ""]),
      ...p.ksebConversions.map((c) => [p.name, c.module || "KSEB Call History", c.name, showDate(c.date),
        c.quotation_no, "", c.po_no, c.invoices.join(", "), "", c.billed_value || ""]),
    ]);
    const cs = XLSX.utils.aoa_to_sheet([cHead, ...cRows]);
    cs["!cols"] = cHead.map((h, i) => ({ wch: i === 2 ? 30 : 14 }));
    XLSX.utils.book_append_sheet(wb, cs, "Conversions");
    XLSX.writeFile(wb, `Staff-Performance_${fromDate}_to_${toDate}.xlsx`);
  };

  // ---------- render ----------
  return (
    <div className="min-h-screen bg-[#f4f6fb] flex flex-col">
      <Banner />

      <div className="bg-gradient-to-r from-[#0f4c81] to-blue-500 py-4 px-4 sm:px-6 shadow-md">
        <h1 className="text-white text-xl sm:text-2xl lg:text-3xl font-bold text-center tracking-wide">
          Staff Performance
        </h1>
        <p className="text-blue-100 text-center text-sm mt-1">
          Every person's details with Calls → Enquiry → Quotation → Converted
        </p>
      </div>

      <div className="flex-1 p-2 sm:p-3">
        <div className="w-full space-y-4">
          {/* Filters */}
          <div className="bg-white rounded-2xl shadow p-4 space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-end gap-3">
              <label className="text-sm font-medium text-gray-700">
                From
                <input
                  type="date"
                  value={fromDate}
                  max={toDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="mt-1 w-full border rounded px-3 py-2 text-sm"
                />
              </label>
              <label className="text-sm font-medium text-gray-700">
                To
                <input
                  type="date"
                  value={toDate}
                  min={fromDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="mt-1 w-full border rounded px-3 py-2 text-sm"
                />
              </label>
              <button
                type="button"
                onClick={() => loadReport()}
                disabled={loading}
                className="bg-blue-700 hover:bg-blue-800 disabled:bg-gray-400 text-white px-5 py-2 rounded text-sm font-semibold"
              >
                {loading ? "Loading..." : "Show Report"}
              </button>
              <button
                type="button"
                onClick={downloadExcel}
                disabled={!visible.length}
                className="bg-green-600 hover:bg-green-700 disabled:bg-gray-400 text-white px-5 py-2 rounded text-sm font-semibold"
              >
                ⬇ Excel
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {ranges.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => applyRange(r)}
                  className="px-3 py-1.5 rounded-full text-xs font-semibold border bg-white text-gray-700 border-gray-200 hover:bg-blue-50"
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          {error && <div className="bg-red-50 text-red-700 text-sm rounded-xl p-3">{error}</div>}
          {kseb.enquiryError && (
            <div className="bg-red-50 text-red-700 text-sm rounded-xl p-3">
              KSEB Enquiry page enquiries could not be loaded: {kseb.enquiryError}
            </div>
          )}
          {!loading && !kseb.enquiryError && (
            <div className="text-xs text-gray-500">
              KSEB Enquiry page: {enquiriesInPeriod(kseb.enquiries, fromDate, toDate).length} enquiries
              added in this period ({kseb.enquiries.length} in all), counted under the person who added them.
            </div>
          )}
          {report.warnings.length > 0 && (
            <div className="bg-amber-50 text-amber-800 text-xs rounded-xl p-3">
              {report.warnings.join(" · ")}
            </div>
          )}

          {/* Team total */}
          <div className={loading ? "opacity-50" : ""}>
            <h2 className="text-lg font-bold text-gray-800 mb-2">
              Team Total <span className="text-sm font-normal text-gray-500">({visible.length} persons shown)</span>
            </h2>
            <FunnelSteps funnel={totals} />
          </div>

          {/* Person list */}
          <div className="bg-white rounded-2xl shadow p-2 sm:p-3">
            <div className="flex flex-col md:flex-row md:items-center gap-3 mb-3">
              <div className="relative flex-1">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search name, phone, email, designation"
                  className="w-full border rounded pl-9 pr-3 py-2 text-sm"
                />
              </div>
              <select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className="border rounded px-3 py-2 text-sm"
              >
                <option value="all">All Roles</option>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r] || r}
                  </option>
                ))}
              </select>
              <select
                value={moduleFilter}
                onChange={(e) => setModuleFilter(e.target.value)}
                className="border rounded px-3 py-2 text-sm"
              >
                <option value="all">All Modules</option>
                {MODULE_OPTIONS.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-sm text-gray-700 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={onlyActive}
                  onChange={(e) => setOnlyActive(e.target.checked)}
                />
                Only persons with activity
              </label>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs sm:text-sm border-collapse">
                <thead>
                  <tr className="bg-blue-700 text-white">
                    {COLUMNS.map((c) => (
                      <th
                        key={c.key}
                        onClick={() => toggleSort(c.key)}
                        className={`px-2 py-1.5 border border-blue-600 cursor-pointer select-none whitespace-nowrap ${
                          c.num ? "text-right" : "text-left"
                        }`}
                      >
                        {c.label}
                        {sort.key === c.key && (sort.dir === "asc" ? " ▲" : " ▼")}
                      </th>
                    ))}
                    <th className="p-2 border border-blue-600 w-8" />
                  </tr>
                </thead>
                <tbody>
                  {visible.length === 0 ? (
                    <tr>
                      <td colSpan={COLUMNS.length + 1} className="p-6 text-center text-gray-500">
                        {loading ? "Loading..." : "No persons found"}
                      </td>
                    </tr>
                  ) : (
                    visible.map((p) => {
                      const open = openId === p.id;
                      return (
                        <React.Fragment key={p.id}>
                          <tr
                            onClick={() => setOpenId(open ? null : p.id)}
                            className={`cursor-pointer hover:bg-blue-50 ${open ? "bg-blue-50" : ""}`}
                          >
                            <td className="border px-2 py-1.5">
                              <div className="flex items-center gap-2">
                                {p.photo ? (
                                  <img src={p.photo} alt="" className="w-8 h-8 rounded-full object-cover" />
                                ) : (
                                  <span className="w-8 h-8 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0">
                                    {(p.name || "?").charAt(0).toUpperCase()}
                                  </span>
                                )}
                                <div>
                                  <div className="font-semibold text-gray-800">{p.name}</div>
                                  <div className="text-xs text-gray-500">
                                    {p.designation || (!p.registered ? "Not a registered user" : "")}
                                    {p.sharedName && (
                                      <span className="ml-1 text-orange-600" title="Another user has the same first name, so calls cannot be told apart">
                                        · same first name as another user
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="border px-2 py-1.5 whitespace-nowrap">{ROLE_LABEL[p.role] || p.role || "-"}</td>
                            <td className="border px-2 py-1.5 text-right">
                              {p.calls}
                              {p.calls > p.leads_called && p.leads_called > 0 && (
                  <div className="text-xs font-semibold text-purple-600" title="Repeated calls: calls to a lead already called (calls − unique calls)">
                    {p.calls - p.leads_called} repeated
                  </div>
                )}
                            </td>
                            <td className="border px-2 py-1.5 text-right">{p.leads_called}</td>
                            <td className="border px-2 py-1.5 text-right">{p.enquiries ?? "—"}</td>
                            <td className="border px-2 py-1.5 text-right">{p.quoted}</td>
                            <td className="border px-2 py-1.5 text-right font-semibold text-green-700">{p.billed}</td>
                            <td className="border px-2 py-1.5 text-right whitespace-nowrap">
                              {money(p.billed_value)}
                              {p.expected_value > 0 && (
                                <div className="text-xs font-semibold text-amber-600" title="Expected: PO received, not billed yet">
                                  +{money(p.expected_value)} due to bill
                                </div>
                              )}
                            </td>
                            <td className="border px-2 py-1.5 text-right">{p.conversion}%</td>
                            <td className="border px-2 py-1.5 whitespace-nowrap">
                              {p.last_call || !p.last_enquiry ? (
                                showDate(p.last_call)
                              ) : (
                                <span title="No calls saved: date of the last enquiry added on the KSEB Enquiry page">
                                  {showDate(p.last_enquiry)}{" "}
                                  <span className="text-xs text-amber-700">(enquiry)</span>
                                </span>
                              )}
                            </td>
                            <td className="border px-2 py-1.5 text-gray-500">
                              {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                            </td>
                          </tr>
                          {open && (
                            <tr>
                              <td colSpan={COLUMNS.length + 1} className="border p-1.5 sm:p-2 bg-slate-50">
                                {/* Details on one line at the top, so the tables below get the full width */}
                                <div className="w-0 min-w-full space-y-4">
                                  <div className="text-sm flex flex-wrap gap-x-6 gap-y-1 bg-white rounded-xl border px-3 py-2">
                                    <div><span className="text-gray-500">Name:</span> {p.name}</div>
                                    <div><span className="text-gray-500">Role:</span> {ROLE_LABEL[p.role] || p.role || "-"}</div>
                                    <div><span className="text-gray-500">Designation:</span> {p.designation || "-"}</div>
                                    <div><span className="text-gray-500">Phone:</span> {p.phone || "-"}</div>
                                    <div className="break-all"><span className="text-gray-500">Email:</span> {p.email || "-"}</div>
                                    <div>
                                      <span className="text-gray-500">Calls saved as:</span>{" "}
                                      {p.firstName || "-"} (CRM / Lead GEN), {p.name} (others)
                                    </div>
                                  </div>
                                  <div>
                                    <FunnelSteps funnel={p} compact />
                                    <ModuleBreakdown rows={p.byModule} total={p} />
                                    {(p.salesConversions.length > 0 || !p.ksebConversions.length) && (
                                      <SalesConversionList rows={p.salesConversions} />
                                    )}
                                    {p.ksebConversions.length > 0 && (
                                      <ConversionList rows={p.ksebConversions} title="KSEB Conversion List (billed)" />
                                    )}
                                    {p.ksebPending.length > 0 && (
                                      <ConversionList
                                        rows={p.ksebPending}
                                        title="KSEB PO Received – Not Billed Yet"
                                        tone="amber"
                                      />
                                    )}
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Every conversion of the persons shown */}
          <SalesConversionList
            showPerson
            title="All Conversions (Sales CRM, Lead GEN, Solar, Quotation Followup)"
            rows={visible.flatMap((p) => p.salesConversions.map((c) => ({ ...c, person: p.name })))}
          />
          {visible.some((p) => p.ksebConversions.length) && (
            <ConversionList
              title="All KSEB Conversions (billed)"
              rows={visible.flatMap((p) => p.ksebConversions.map((c) => ({ ...c, place: `${c.place} · ${p.name}` })))}
            />
          )}
        </div>
      </div>
    </div>
  );
}

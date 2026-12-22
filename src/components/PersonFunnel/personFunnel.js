import { apiFetch } from "../../api/apiClient";

// Calls -> Enquiry -> Quotation -> Converted, per person.
// Numbers come from person_funnel_report.php (see the rules at its top).

const API = "/serverphp";

export const toInputDate = (date) => {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
};

export const showDate = (value) => {
  if (!value) return "-";
  const [y, m, d] = String(value).substring(0, 10).split("-");
  return y && m && d ? `${d}-${m}-${y}` : value;
};

export const money = (value) =>
  `₹${Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

export const percent = (part, whole) => {
  const p = Number(part) || 0;
  const w = Number(whole) || 0;
  return w > 0 ? Math.round((p / w) * 1000) / 10 : 0;
};

export const nameKey = (name) =>
  String(name || "").trim().replace(/\s+/g, " ").toLowerCase();

export const QUICK_RANGES = () => {
  const today = new Date();
  const monday = new Date(today);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));

  return [
    { key: "today", label: "Today", from: today, to: today },
    { key: "week", label: "This Week", from: monday, to: today },
    {
      key: "month",
      label: "This Month",
      from: new Date(today.getFullYear(), today.getMonth(), 1),
      to: today,
    },
    {
      key: "lastmonth",
      label: "Last Month",
      from: new Date(today.getFullYear(), today.getMonth() - 1, 1),
      to: new Date(today.getFullYear(), today.getMonth(), 0),
    },
    {
      key: "year",
      label: "This Year",
      from: new Date(today.getFullYear(), 0, 1),
      to: today,
    },
  ];
};

export const EMPTY_FUNNEL = {
  calls: 0,
  leads_called: 0,
  enquiries: 0,
  quoted: 0,
  billed: 0,
  // Leads converted, each once (for the conversion rate: converted ÷ unique calls)
  converted_leads: 0,
  billed_value: 0,
  last_call: "",
};

// One caller row (or the summary) -> the four funnel numbers.
export const toFunnel = (row = {}) => ({
  calls: Number(row.calls ?? row.total_calls ?? 0) || 0,
  leads_called: Number(row.leads_called ?? 0) || 0,
  enquiries: Number(row.enquiries ?? 0) || 0,
  quoted: Number(row.quoted ?? 0) || 0,
  billed: Number(row.billed ?? 0) || 0,
  converted_leads: Number(row.converted_leads ?? row.billed ?? 0) || 0,
  billed_value: Number(row.billed_value ?? 0) || 0,
  last_call: row.last_call || "",
});

// =========================================================
// ALL MODULES (person_funnel_report.php)
// Sales CRM, New Lead GEN, Solar New Leads, Quotation Wise Followup.
// =========================================================

export const MODULES = [
  { key: "sales_crm", label: "Sales CRM", match: "first_name" },
  { key: "lead_gen", label: "New Lead GEN", match: "first_name" },
  { key: "solar", label: "Solar New Leads", match: "full_name" },
  { key: "quotation_followup", label: "Quotation Wise Followup", match: "full_name" },
];

export async function fetchModuleReport({ from, to, names }) {
  const response = await apiFetch(`${API}/person_funnel_report.php`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from_date: from, to_date: to, ...(names ? { names } : {}) }),
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Invalid response from person_funnel_report.php (is it uploaded to the server?)");
  }
  if (!response.ok || result.success === false) {
    throw new Error(result.message || "Failed to load report");
  }
  return {
    modules: result.modules || {},
    conversions: Array.isArray(result.conversions) ? result.conversions : [],
    uniqueCalls: Array.isArray(result.unique_calls) ? result.unique_calls : [],
    warnings: Array.isArray(result.warnings) ? result.warnings : [],
  };
}

// Adds funnels. Enquiry stays null only when no part has it.
export const sumFunnels = (list) =>
  list.reduce(
    (t, f) => ({
      calls: t.calls + (Number(f.calls) || 0),
      leads_called: t.leads_called + (Number(f.leads_called) || 0),
      enquiries:
        f.enquiries == null ? t.enquiries : (Number(t.enquiries) || 0) + (Number(f.enquiries) || 0),
      quoted: t.quoted + (Number(f.quoted) || 0),
      billed: t.billed + (Number(f.billed) || 0),
      converted_leads: t.converted_leads + (Number(f.converted_leads ?? f.billed) || 0),
      billed_value: t.billed_value + (Number(f.billed_value) || 0),
      last_call: (f.last_call || "") > t.last_call ? f.last_call : t.last_call,
    }),
    { ...EMPTY_FUNNEL, enquiries: null }
  );

// The name each module saved on a call: first name (notes) or full name.
export const matchKey = (module, firstName, lastName) =>
  module.match === "first_name"
    ? nameKey(firstName)
    : nameKey(`${firstName || ""} ${lastName || ""}`);

// One person's numbers from the report: total, per module, conversions.
// moduleKey "all" or one MODULES key.
export function personView(report, firstName, lastName, moduleKey = "all") {
  const byModule = MODULES.filter((m) => moduleKey === "all" || m.key === moduleKey).map((m) => {
    const key = matchKey(m, firstName, lastName);
    const rows = report.modules?.[m.key]?.people || [];
    const row = key ? rows.find((r) => nameKey(r.name) === key) : null;
    return {
      ...m,
      ...EMPTY_FUNNEL,
      ...(m.key === "quotation_followup" ? { enquiries: null } : {}),
      ...(row || {}),
    };
  });

  const labels = {};
  byModule.forEach((m) => {
    labels[m.label] = matchKey(m, firstName, lastName);
  });
  const conversions = (report.conversions || []).filter(
    (c) => labels[c.module] !== undefined && labels[c.module] && nameKey(c.person) === labels[c.module]
  );

  const uniqueCalls = (report.uniqueCalls || []).filter(
    (c) => labels[c.module] !== undefined && labels[c.module] && nameKey(c.person) === labels[c.module]
  );

  return { total: sumFunnels(byModule), byModule, conversions, uniqueCalls };
}

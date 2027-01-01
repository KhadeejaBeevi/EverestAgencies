// Which Page Access permission each address needs.
// Must match <ProtectedRoute page="..."> in App.jsx and ALL_PAGES in
// components/PageAccess/PageAccess.jsx. When you add, rename or delete a
// page, update all three.
//
// Used by the top menu (Banner.jsx) to hide links the user can't open.
// Addresses not listed here (e.g. /kseb, /chat, /leadcallreport) are open
// to every logged-in user.
export const PAGE_FOR_PATH = {
  "/admin-dashboard": "Admin Dashboard",
  "/user-dashboard": "User Dashboard",
  "/salesdashboard": "Sales Dashboard",
  "/ksebuserdashboard": "KSEB User Dashboard",
  "/dashboard": "Dashboard",

  "/createuser": "Create User",
  "/createksebuser": "Create Kseb User",
  "/createsalesuser": "Create Sales User",
  "/manageusers": "Manage Users",
  "/useractivityreport": "User Activity Report",
  "/pageaccess": "Page Access",
  "/staffperformance": "Admin Dashboard",

  "/postdatedcheques": "Post Dated Cheques",

  // Quotation tracking
  "/enquiryreport": "Enquiry Report",
  "/quotationfollowup": "Quotation Followup",
  "/quotationwise": "Quotation Wise Followup",
  "/telecallerreport": "Telecaller Report",
  "/customerpo": "Customer PO",
  "/ordertodelivery": "Order To Delivery",
  "/ordertodespatch": "Order To Despatch",

  // CRM
  "/salescrm": "Sales CRM",
  "/emailmarketing": "Email Marketing",
  "/newpartyledgerdetails": "New Party",
  "/ledgerchanges": "Ledger Changes",
  "/leadcontributionreport": "Lead Contribution Report",

  // Sales
  "/salesorders": "Sales Orders",
  "/aisalesorder": "AI Sales Order",
  "/lrdetails": "Lorry Receipt",
  "/vrlbranches": "VRL Branch Search",
  "/salessitevisit": "Sales Site Visit",
  "/crmstockitem": "Stock Items",
  "/stock-check": "Stock Check",
  "/enquiryquotation": "Enquiry To Quotation",
  "/guestcatalog": "Guest Catalog",

  // KSEB
  "/ksebdirectory": "KSEB Directory",
  "/ksebdirectorytable": "Kseb Directory Table",
  "/callhistory": "Call History",
  "/sitevisitdetails": "Site Visit",
  "/attendance": "Attendance",
  "/viewattendance": "View Attendance",
  "/new-kseb-lead": "New Kseb Lead",
  "/tenderdetails": "Tender Details",
  "/tenderexecutive": "Tender Executive",
  "/samplemonitoring": "Sample Monitoring",
  "/podetails": "PO Details",
  "/ksebenquiry": "KSEB Enquiry",
  "/kseboverallsales": "KSEB Overall Sales",
  "/ksebinvoices": "KSEB Invoices",
  "/kseboutstanding": "KSEB Outstanding",
  "/kseblocationreport": "KSEB Location Report",
  "/ksebdetailreport": "KSEB Detail Report",
  "/ksebincentive": "KSEB Incentive",

  // Solar
  "/solarnewleads": "Solar New Leads",
  "/solarcustomers": "Solar Customers",

  "/whatsappcenter": "WhatsApp Center",
  "/whatsappdesk": "WhatsApp Sales Desk",
};

// "/whatsappcenter?tab=send" -> "WhatsApp Center". Case-insensitive, like
// the router. Returns null for pages that need no permission.
export function pageForPath(to) {
  if (!to) return null;
  const path = to.split(/[?#]/)[0].toLowerCase().replace(/\/+$/, "") || "/";
  return PAGE_FOR_PATH[path] || null;
}

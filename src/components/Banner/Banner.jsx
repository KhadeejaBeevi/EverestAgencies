import React, { useState, useEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import everestlogo from "/everestlogo.png";
import { auth, db } from "../firebase";
import { doc, getDoc } from "firebase/firestore";
import "./Banner.css";
import { isSpecialUser, loadSpecialUsers } from "../../config/specialUsers";
import { useChatUnreadTotal } from "../../pages/Chat/ChatMessageAlert";
import { pageForPath } from "../../config/pageRoutes";
import { loadAccess, clearAccessCache } from "../../utils/pagePermissions";

// Last Page Access ticks seen, so the menu doesn't flicker empty while
// they reload on every page change. Keyed by uid.
let lastAccess = null;

import {
  ChevronDown,
  Bell,
  LayoutDashboard,
  MapPin,
  FileBarChart,
  UsersRound,
  UserPlus,
  UserCog,
  ContactRound,
  ShoppingBag,
  FileSearch,
  FileQuestion,
  Files,
  ListChecks,
  Building2,
  BookUser,
  PhoneCall,
  MapPinned,
  CalendarCheck,
  FileText,
  FlaskConical,
  ClipboardCheck,
  ClipboardList,
  PackageSearch,
  Truck,
  Boxes,
  Sun,
  Sunrise,
  CreditCard,
  Wallet,
  ShieldCheck,
  Activity,
  UserRoundCheck,
  BarChart3,
  UserRound,
  MessageCircle,
  Send,
  Mail,
  Inbox,
  Megaphone,
  Lightbulb,
  Award,
  Search,
  Sparkles,
  Smartphone,
} from "lucide-react";

function Banner() {
  const [dashboardPath, setDashboardPath] = useState("/");
  const [tenderPath, setTenderPath] = useState("/tenderexecutive");
  // Admin-only menu items (e.g. KSEB Incentive)
  const [isAdmin, setIsAdmin] = useState(false);
  // Page Access ticks; null until loaded. Links the user can't open are
  // hidden from the menu instead of leading to "Access Denied".
  const [permissions, setPermissions] = useState(() =>
    lastAccess && lastAccess.uid === auth.currentUser?.uid
      ? lastAccess.permissions
      : null
  );
  const [profile, setProfile] = useState({ photo: "", initials: "" });
  const chatUnread = useChatUnreadTotal();

  // =====================================================
  // PROFILE AVATAR
  // Re-read when MyProfile saves changes
  // =====================================================

  useEffect(() => {
    const loadProfile = async () => {
      const user = auth.currentUser;
      if (!user) return;

      try {
        const snap = await getDoc(doc(db, "Users", user.uid));
        const data = snap.exists() ? snap.data() : {};

        setProfile({
          photo: data.photo || "",
          initials: `${(data.firstName || "").charAt(0)}${(data.lastName || "").charAt(0)}`.toUpperCase(),
        });
      } catch (error) {
        console.error("Banner profile lookup failed:", error);
      }
    };

    window.addEventListener("profile-updated", loadProfile);
    return () => window.removeEventListener("profile-updated", loadProfile);
  }, []);

  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged(async (user) => {
      if (!user) {
        setDashboardPath("/");
        setTenderPath("/tenderexecutive");
        setIsAdmin(false);
        setPermissions(null);
        return;
      }

      loadAccess(user.uid)
        .then((access) => {
          lastAccess = { uid: user.uid, permissions: access.permissions };
          setPermissions(access.permissions);
        })
        .catch((error) => {
          console.error("Banner permission lookup failed:", error);
          setPermissions({});
        });

      try {
        // SPECIAL USERS (set on Manage Users) have access to
        // full Tender Details
        await loadSpecialUsers();

        // =====================================================
        // GET ROLE
        // Users/{uid} is the primary source
        // =====================================================
        const userSnap = await getDoc(doc(db, "Users", user.uid));

        let role = userSnap.exists()
          ? userSnap.data().role || ""
          : "";

        const userData = userSnap.exists() ? userSnap.data() : {};
        setProfile({
          photo: userData.photo || "",
          initials: `${(userData.firstName || "").charAt(0)}${(userData.lastName || "").charAt(0)}`.toUpperCase(),
        });

        // =====================================================
        // FALLBACK TO ROLES COLLECTION
        // =====================================================
        if (!role) {
          const roleSnap = await getDoc(doc(db, "roles", user.uid));

          role = roleSnap.exists()
            ? roleSnap.data().role || ""
            : "";
        }

        const normalizedRole = String(role)
          .trim()
          .toLowerCase();

        // =====================================================
        // DASHBOARD BASED ON ROLE
        // =====================================================
        const dashboardByRole = {
          admin: "/admin-dashboard",
          user: "/user-dashboard",
          ksebuser: "/ksebuserdashboard",
          sales: "/salesdashboard",
        };

        setDashboardPath(
          dashboardByRole[normalizedRole] || "/"
        );

        setIsAdmin(normalizedRole === "admin");

        // =====================================================
        // TENDER PAGE BASED ON USER
        //
        // ADMIN
        //      -> /tenderdetails
        //
        // SPECIAL USER
        //      -> /tenderdetails
        //
        // ALL OTHER USERS
        //      -> /tenderexecutive
        // =====================================================

        if (
          normalizedRole === "admin" ||
          isSpecialUser(user.uid)
        ) {
          setTenderPath("/tenderdetails");
        } else {
          setTenderPath("/tenderexecutive");
        }
      } catch (error) {
        console.error(
          "Banner role lookup failed:",
          error
        );

        setDashboardPath("/");
        setTenderPath("/tenderexecutive");
        setIsAdmin(false);
      }
    });

    return () => unsubscribe();
  }, []);

  const [openMenu, setOpenMenu] = useState(null);
  const [openSubMenu, setOpenSubMenu] = useState(null);

  const location = useLocation();

  const [mobileDropdown, setMobileDropdown] = useState(null);
  const [mobileSubDropdown, setMobileSubDropdown] = useState(null);

  // =====================================================
  // DESKTOP DROPDOWN
  // =====================================================

  const toggleDropdown = (menu) => {
    setOpenMenu(openMenu === menu ? null : menu);
  };

  const toggleSubMenu = (menu) => {
    setOpenSubMenu(
      openSubMenu === menu ? null : menu
    );
  };

  // =====================================================
  // MOBILE DROPDOWN
  // =====================================================

  const toggleMobileDropdown = (menu) => {
    setMobileDropdown(
      mobileDropdown === menu ? null : menu
    );
  };

  const toggleMobileSubDropdown = (menu) => {
    setMobileSubDropdown(
      mobileSubDropdown === menu ? null : menu
    );
  };

  // =====================================================
  // CLOSE DESKTOP MENU
  // =====================================================

  const closeDesktopMenu = () => {
    setOpenMenu(null);
    setOpenSubMenu(null);
  };

  // =====================================================
  // CLOSE DESKTOP MENU ON OUTSIDE CLICK / ROUTE CHANGE
  // =====================================================

  const navRef = useRef(null);
  const mobileNavRef = useRef(null);

  useEffect(() => {
    const handleClick = (e) => {
      if (navRef.current && !navRef.current.contains(e.target)) {
        setOpenMenu(null);
        setOpenSubMenu(null);
      }
      if (
        mobileNavRef.current &&
        !mobileNavRef.current.contains(e.target)
      ) {
        setMobileDropdown(null);
        setMobileSubDropdown(null);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  useEffect(() => {
    setOpenMenu(null);
    setOpenSubMenu(null);
    setMobileDropdown(null);
    setMobileSubDropdown(null);
  }, [location.pathname]);

  // =====================================================
  // DESKTOP MENU CONFIG
  // =====================================================

  // A menu link is current when its path (and ?tab=, if it has one) matches.
  const isCurrent = (to) =>
    !!to && (to.includes("?")
      ? to === location.pathname + location.search
      : to === location.pathname && !((to === "/whatsappcenter" || to === "/whatsappdesk" || to === "/emailmarketing") && location.search.includes("tab=")));

  const desktopMenu = [
    { key: "dashboard", label: "Dashboard", icon: LayoutDashboard, to: dashboardPath },
    { key: "pdc", label: "PDC", icon: CreditCard, to: "/postdatedcheques" },
    {
      key: "quotation",
      label: "Quotation Tracking",
      icon: FileSearch,
      children: [
        { label: "Enquiry Capture", icon: FileQuestion, to: "/enquiryreport" },
        { label: "Quotation List", icon: Files, to: "/quotationfollowup" },
        { label: "Quotation Wise Followup", icon: ListChecks, to: "/quotationwise" },
        { label: "SalesCoordinator Report", icon: PhoneCall, to: "/telecallerreport" },
        { label: "Customer PO", icon: ClipboardList, to: "/customerpo" },
        { label: "Order To Delivery", icon: ClipboardCheck, to: "/ordertodelivery" },
        { label: "Order To Despatch", icon: Truck, to: "/ordertodespatch" },
      ],
    },
    {
      key: "crm",
      label: "CRM",
      icon: ContactRound,
      children: [
        { label: "Sales CRM", icon: ContactRound, to: "/salescrm" },
        { label: "New Lead GEN", icon: UserPlus, to: "/newpartyledgerdetails" },
        { label: "Ledger Changes", icon: FileText, to: "/ledgerchanges" },
        { label: "Lead Contribution Report", icon: BarChart3, to: "/leadcontributionreport" },
        { label: "Lead Call Report", icon: PhoneCall, to: "/leadcallreport" },
      ],
    },
    {
      key: "sales",
      label: "Sales",
      icon: ShoppingBag,
      children: [
        { label: "Pending Orders", icon: PackageSearch, to: "/salesorders" },
        { label: "AI Sales Order", icon: Sparkles, to: "/aisalesorder" },
        { label: "LR Details", icon: Truck, to: "/lrdetails" },
        { label: "VRL Branches", icon: Search, to: "/vrlbranches" },
        { label: "Site Visits", icon: MapPinned, to: "/salessitevisit" },
        { label: "Stock Items", icon: Boxes, to: "/CRMstockitem" },
        { label: "Stock Check", icon: ClipboardCheck, to: "/stock-check" },
        { label: "Enquiry → Quotation", icon: FileText, to: "/enquiryquotation" },
        { label: "Guest Catalog", icon: Lightbulb, to: "/guestcatalog" },
      ],
    },
    {
      key: "kseb",
      label: "KSEB",
      icon: Building2,
      // Clicking "KSEB" opens the KSEB Dashboard (/kseb), the hub for all
      // KSEB pages. Hovering on desktop still shows the quick-links list.
      to: "/kseb",
      children: [
        { label: "KSEB Dashboard", icon: LayoutDashboard, to: "/kseb" },
        {
          key: "ksebDirectory",
          label: "KSEB Directory",
          icon: BookUser,
          children: [
            { label: "Card View", icon: BookUser, to: "/ksebdirectory" },
            { label: "Table View", icon: Files, to: "/ksebdirectorytable" },
          ],
        },
        { label: "Call History", icon: PhoneCall, to: "/callhistory" },
        { label: "Site Visit Details", icon: MapPinned, to: "/sitevisitdetails" },
        {
          key: "attendance",
          label: "Attendance",
          icon: CalendarCheck,
          children: [
            { label: "Mark Attendance", icon: CalendarCheck, to: "/attendance" },
            { label: "View Attendance", icon: CalendarCheck, to: "/viewattendance" },
          ],
        },
        { label: "New Lead KSEB", icon: UserPlus, to: "/new-kseb-lead" },
        // ADMIN + SPECIAL USER -> /tenderdetails, others -> /tenderexecutive
        { label: "Tender Details", icon: FileText, to: tenderPath },
        { label: "Sample Monitoring", icon: FlaskConical, to: "/samplemonitoring" },
        { label: "PO Details", icon: ClipboardCheck, to: "/podetails" },
        { label: "KSEB Enquiry", icon: FileQuestion, to: "/ksebenquiry" },
        { label: "KSEB Overall Sales", icon: BarChart3, to: "/kseboverallsales" },
        { label: "KSEB Invoices", icon: CreditCard, to: "/ksebinvoices" },
        { label: "KSEB Outstanding", icon: Wallet, to: "/kseboutstanding" },
        { label: "KSEB Location Report", icon: MapPin, to: "/kseblocationreport" },
        { label: "KSEB Detail Report", icon: FileBarChart, to: "/ksebdetailreport" },
        // Only admins see KSEB Incentive
        { label: "KSEB Incentive", icon: Award, to: "/ksebincentive", adminOnly: true },
      ],
    },
    {
      key: "solar",
      label: "Solar",
      icon: Sun,
      children: [
        { label: "New Lead Solar", icon: Sunrise, to: "/solarnewleads" },
        { label: "Solar Customers", icon: Sunrise, to: "/solarcustomers" },
      ],
    },
    {
      key: "marketing",
      label: "Marketing",
      icon: Megaphone,
      children: [
        {
          key: "marketingWhatsapp",
          label: "WhatsApp",
          icon: MessageCircle,
          children: [
            { label: "Sales Desk", icon: Inbox, to: "/whatsappdesk" },
            { label: "Leads Board", icon: ClipboardList, to: "/whatsappdesk?tab=leads" },
            { label: "Brand Protection", icon: ShieldCheck, to: "/whatsappdesk?tab=protection" },
            { label: "Messages & Status", icon: BarChart3, to: "/whatsappcenter" },
            { label: "Send Campaign", icon: Send, to: "/whatsappcenter?tab=send" },
            { label: "Campaigns", icon: Megaphone, to: "/whatsappcenter?tab=campaigns" },
            { label: "Inbox", icon: Inbox, to: "/whatsappcenter?tab=inbox" },
            { label: "Templates", icon: FileText, to: "/whatsappcenter?tab=templates" },
            // Only admins add numbers and choose which user sends from which number
            { label: "WhatsApp Numbers", icon: Smartphone, to: "/whatsappcenter?tab=numbers", adminOnly: true },
          ],
        },
        {
          key: "marketingEmail",
          label: "Email",
          icon: Mail,
          children: [
            { label: "Overview", icon: BarChart3, to: "/emailmarketing" },
            { label: "Send Email", icon: Send, to: "/emailmarketing?tab=send" },
            { label: "Campaigns", icon: Megaphone, to: "/emailmarketing?tab=campaigns" },
            { label: "Contacts", icon: UsersRound, to: "/emailmarketing?tab=contacts" },
            { label: "Verify", icon: ListChecks, to: "/emailmarketing?tab=verify" },
            { label: "Templates", icon: FileText, to: "/emailmarketing?tab=templates" },
            { label: "Sender Accounts", icon: Mail, to: "/emailmarketing?tab=senders" },
          ],
        },
      ],
    },
    {
      key: "users",
      label: "Users",
      icon: UsersRound,
      alignRight: true,
      children: [
        { label: "Create User", icon: UserPlus, to: "/Createuser" },
        { label: "Create KSEB User", icon: UserRoundCheck, to: "/Createksebuser" },
        { label: "Create Sales User", icon: UserPlus, to: "/createsalesuser" },
        { label: "Manage Users", icon: UserCog, to: "/manageusers" },
        { label: "User Activity Report", icon: Activity, to: "/useractivityreport" },
        { label: "Staff Performance", icon: BarChart3, to: "/staffperformance", adminOnly: true },
        { label: "Page Access Permissions", icon: ShieldCheck, to: "/pageaccess" },
      ],
    },
  ];

  // Hide links the user can't open: no Page Access tick for that page,
  // or admin-only and not an admin. Dropdowns left empty are hidden too.
  // The Dashboard link always stays, as the way home.
  const canSee = (item) => {
    if (item.adminOnly && !isAdmin) return false;
    const page = pageForPath(item.to);
    if (!page) return true;
    return permissions ? permissions[page] === true : false;
  };

  const filterMenu = (items) =>
    items
      .map((item) => {
        if (item.key === "dashboard") return item;
        if (!item.children) return canSee(item) ? item : null;
        const children = filterMenu(item.children);
        return children.length ? { ...item, children } : null;
      })
      .filter(Boolean);

  const visibleMenu = filterMenu(desktopMenu);

  const openMobileItem = visibleMenu.find(
    (item) => item.key === mobileDropdown && item.children
  );

  // =====================================================
  // CLOSE MOBILE MENU
  // =====================================================

  const closeMobileMenu = () => {
    setMobileDropdown(null);
    setMobileSubDropdown(null);
  };

  // =====================================================
  // LOGOUT
  // =====================================================

  const handleLogout = async () => {
    try {
      clearAccessCache();
      lastAccess = null;
      await auth.signOut();
      window.location.href = "/";
    } catch (error) {
      console.error(
        "Error logging out:",
        error.message
      );
    }
  };

  return (
    <>
      {/* =========================================================
          HEADER
      ========================================================= */}

      <header
        className="
          banner-header
          sticky top-0
          bg-slate-900/95
          backdrop-blur-xl
          border-b border-slate-800
          shadow-lg
        "
      >
        <div className="relative flex items-center justify-between gap-3 px-3 md:px-6 py-3">

          {/* =====================================================
              LOGO (left)
          ===================================================== */}

          <Link to={dashboardPath} className="shrink-0">
            <img
              src={everestlogo}
              alt="Everest Logo"
              className="banner-logo h-7 md:h-12 max-w-[100px] md:max-w-[140px]"
            />
          </Link>

          {/* =====================================================
              DESKTOP NAV BAR (horizontal, Amazon-style)
              Sits between the logo and the right-side buttons, always
              visible on large screens.
          ===================================================== */}

          <nav
            ref={navRef}
            className="desktop-navbar hidden lg:flex"
            onMouseLeave={closeDesktopMenu}
          >
            {visibleMenu.map((item) => {
              const Icon = item.icon;

              if (!item.children) {
                return (
                  <Link
                    key={item.key}
                    to={item.to}
                    onClick={closeDesktopMenu}
                    onMouseEnter={() => setOpenMenu(null)}
                    className={`navbar-item ${
                      location.pathname === item.to
                        ? "navbar-item-active"
                        : ""
                    }`}
                  >
                    <Icon size={16} />
                    <span>{item.label}</span>
                  </Link>
                );
              }

              const isOpen = openMenu === item.key;
              const isActive = location.pathname === item.to || item.children.some((c) =>
                c.children
                  ? c.children.some(
                      (g) => (g.to || "").split("?")[0] === location.pathname
                    )
                  : isCurrent(c.to) || (c.to || "").split("?")[0] === location.pathname
              );

              return (
                <div
                  key={item.key}
                  className="navbar-parent"
                  onMouseEnter={() => {
                    if (openMenu !== item.key) {
                      setOpenMenu(item.key);
                      setOpenSubMenu(null);
                    }
                  }}
                >
                  {item.to ? (
                    // Menu with its own page (KSEB): click opens the page,
                    // hover shows the dropdown.
                    <Link
                      to={item.to}
                      onClick={closeDesktopMenu}
                      className={`navbar-item ${
                        isOpen || isActive
                          ? "navbar-item-active"
                          : ""
                      }`}
                    >
                      <Icon size={16} />
                      <span>{item.label}</span>
                      <ChevronDown
                        size={14}
                        className={`transition-transform ${
                          isOpen ? "rotate-180" : ""
                        }`}
                      />
                    </Link>
                  ) : (
                  <button
                    type="button"
                    onClick={() => toggleDropdown(item.key)}
                    className={`navbar-item ${
                      isOpen || isActive
                        ? "navbar-item-active"
                        : ""
                    }`}
                    aria-expanded={isOpen}
                  >
                    <Icon size={16} />
                    <span>{item.label}</span>
                    <ChevronDown
                      size={14}
                      className={`transition-transform ${
                        isOpen ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  )}

                  {isOpen && (
                    <div
                      className={`navbar-dropdown ${
                        item.alignRight
                          ? "navbar-dropdown-right"
                          : ""
                      }`}
                    >
                      {item.children.map((child) => {
                        const ChildIcon = child.icon;

                        if (child.children) {
                          const subOpen =
                            openSubMenu === child.key;

                          return (
                            <div key={child.key}>
                              <button
                                type="button"
                                onClick={() =>
                                  toggleSubMenu(child.key)
                                }
                                className="navbar-dropdown-link navbar-dropdown-toggle"
                              >
                                <ChildIcon size={16} />
                                <span>{child.label}</span>
                                <ChevronDown
                                  size={14}
                                  className={`ml-auto transition-transform ${
                                    subOpen ? "rotate-180" : ""
                                  }`}
                                />
                              </button>

                              {subOpen && (
                                <div className="navbar-dropdown-nested">
                                  {child.children.map((g) => {
                                    const GIcon = g.icon;
                                    return (
                                      <Link
                                        key={g.to}
                                        to={g.to}
                                        onClick={closeDesktopMenu}
                                        className={`navbar-dropdown-link ${
                                          isCurrent(g.to)
                                            ? "active-submenu"
                                            : ""
                                        }`}
                                      >
                                        <GIcon size={15} />
                                        <span>{g.label}</span>
                                      </Link>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        }

                        return (
                          <Link
                            key={child.label}
                            to={child.to}
                            onClick={closeDesktopMenu}
                            className={`navbar-dropdown-link ${
                              isCurrent(child.to)
                                ? "active-submenu"
                                : ""
                            }`}
                          >
                            <ChildIcon size={16} />
                            <span>{child.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>

          {/* =====================================================
              RIGHT SIDE
          ===================================================== */}

          <div className="flex items-center gap-1 md:gap-4 shrink-0">

            {/* INTERNAL CHAT */}

            <Link
              to="/chat"
              className="
                relative
                flex
                p-2
                rounded-xl
                text-slate-300
                hover:text-white
                hover:bg-slate-800
                transition
              "
              title="Chat"
              aria-label={chatUnread ? `Chat, ${chatUnread} unread` : "Chat"}
            >
              <MessageCircle size={18} />
              {chatUnread > 0 && (
                <span
                  className="
                    absolute -top-0.5 -right-0.5
                    min-w-[18px] h-[18px] px-1
                    rounded-full
                    bg-green-500 text-white
                    text-[10px] font-bold
                    flex items-center justify-center
                    ring-2 ring-slate-900
                  "
                >
                  {chatUnread > 99 ? "99+" : chatUnread}
                </span>
              )}
            </Link>

            {/* NOTIFICATION */}

            <button
              className="
                hidden md:flex
                p-2
                rounded-xl
                text-slate-300
                hover:text-white
                hover:bg-slate-800
                transition
              "
              aria-label="Notifications"
            >
              <Bell size={18} />
            </button>

            {/* PROFILE */}

            <Link
              to="/myprofile"
              className="
                w-8 h-8 md:w-9 md:h-9
                rounded-full
                overflow-hidden
                bg-red-600
                text-white
                text-xs md:text-sm
                font-semibold
                flex items-center justify-center
                ring-2 ring-slate-700
                hover:ring-slate-400
                transition
              "
              title="My Profile"
              aria-label="My Profile"
            >
              {profile.photo ? (
                <img
                  src={profile.photo}
                  alt="Profile"
                  className="w-full h-full object-cover"
                />
              ) : profile.initials ? (
                profile.initials
              ) : (
                <UserRound size={18} />
              )}
            </Link>

            {/* LOGOUT */}

            <button
              onClick={handleLogout}
              className="
                bg-red-600/95
                hover:bg-red-700
                text-white
                px-2 md:px-5
                py-1.5 md:py-2
                rounded-2xl
                text-xs md:text-base
                font-medium
                transition
              "
            >
              Logout
            </button>

          </div>

        </div>


        {/* =====================================================
            MOBILE / TABLET NAV BAR
            Horizontally scrollable row (Amazon mobile style).
            Tapping a section opens its items in a panel below.
        ===================================================== */}

        <div ref={mobileNavRef} className="lg:hidden">
          <nav className="mobile-navbar">
            {visibleMenu.map((item) => {
              const Icon = item.icon;

              if (!item.children) {
                return (
                  <Link
                    key={item.key}
                    to={item.to}
                    onClick={closeMobileMenu}
                    className={`mobile-navbar-item ${
                      location.pathname === item.to
                        ? "mobile-navbar-item-active"
                        : ""
                    }`}
                  >
                    <Icon size={15} />
                    <span>{item.label}</span>
                  </Link>
                );
              }

              const isOpen = mobileDropdown === item.key;

              // Menu with its own page (KSEB): tap opens that page, which
              // already lists every KSEB page the user can open.
              if (item.to) {
                const isActive =
                  location.pathname === item.to ||
                  item.children.some((c) =>
                    c.children
                      ? c.children.some((g) => (g.to || "").split("?")[0] === location.pathname)
                      : c.to === location.pathname
                  );
                return (
                  <Link
                    key={item.key}
                    to={item.to}
                    onClick={closeMobileMenu}
                    className={`mobile-navbar-item ${
                      isActive ? "mobile-navbar-item-active" : ""
                    }`}
                  >
                    <Icon size={15} />
                    <span>{item.label}</span>
                  </Link>
                );
              }

              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    toggleMobileDropdown(item.key);
                    setMobileSubDropdown(null);
                  }}
                  className={`mobile-navbar-item ${
                    isOpen ? "mobile-navbar-item-active" : ""
                  }`}
                  aria-expanded={isOpen}
                >
                  <Icon size={15} />
                  <span>{item.label}</span>
                  <ChevronDown
                    size={13}
                    className={`transition-transform ${
                      isOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>
              );
            })}
          </nav>

          {openMobileItem && (
            <div className="mobile-nav-panel">
              <div className="mobile-nav-panel-title">
                {openMobileItem.label}
              </div>

              {openMobileItem.children.map((child) => {
                const ChildIcon = child.icon;

                if (child.children) {
                  const subOpen = mobileSubDropdown === child.key;

                  return (
                    <div key={child.key}>
                      <button
                        type="button"
                        onClick={() => toggleMobileSubDropdown(child.key)}
                        className="navbar-dropdown-link"
                      >
                        <ChildIcon size={16} />
                        <span>{child.label}</span>
                        <ChevronDown
                          size={14}
                          className={`ml-auto transition-transform ${
                            subOpen ? "rotate-180" : ""
                          }`}
                        />
                      </button>

                      {subOpen && (
                        <div className="navbar-dropdown-nested">
                          {child.children.map((g) => {
                            const GIcon = g.icon;
                            return (
                              <Link
                                key={g.to}
                                to={g.to}
                                onClick={closeMobileMenu}
                                className={`navbar-dropdown-link ${
                                  isCurrent(g.to)
                                    ? "active-submenu"
                                    : ""
                                }`}
                              >
                                <GIcon size={15} />
                                <span>{g.label}</span>
                              </Link>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                  <Link
                    key={child.label}
                    to={child.to}
                    onClick={closeMobileMenu}
                    className={`navbar-dropdown-link ${
                      isCurrent(child.to)
                        ? "active-submenu"
                        : ""
                    }`}
                  >
                    <ChildIcon size={16} />
                    <span>{child.label}</span>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </header>
    </>
  );
}

export default Banner;

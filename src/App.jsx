import React, { Suspense, useEffect } from "react";
import { lazyPage, prefetchAllPages } from "./utils/lazyPage";
import './index.css';
import { ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
const UserDashboard = lazyPage(() => import("./components/UserDashboard/UserDashboard"));
import Home from './components/Home/Home';
import UserLogin from './components/UserLogin/UserLogin';
const DashboardLayout = lazyPage(() => import("./pages/components/DashboardLayout"));
const Datapage = lazyPage(() => import("./pages/components/Datapage"));
const Sales = lazyPage(() => import("./pages/components/Salesimage"));
const AdminDashboard = lazyPage(() => import("./components/AdminDashboard/AdminDashboard"));
const CreateUser = lazyPage(() => import("./components/CreateUser/CreateUser"));
const Sidebarbanner = lazyPage(() => import("./pages/Checkstockcomp/Sidebar"));
const ProductList = lazyPage(() => import("./pages/Checkstockcomp/ProductListGodown"));
const Salescrm = lazyPage(() => import("./pages/CRM/Salescrm"));
const EmailMarketing = lazyPage(() => import("./pages/EmailMarketing/EmailMarketing"));
const NewParty = lazyPage(() => import("./pages/newpartydetails/partydetailpage"));
const CRMstock = lazyPage(() => import("./pages/CRMstockitem/maincrmpg"));
const KsebUserDashboard = lazyPage(() => import("./components/KsebUserDashboard/KsebUserDashboard"));
const PostDatedCheques = lazyPage(() => import("./components/postdatedCheques/postdatedCheques"));
const CreateKsebUser = lazyPage(() => import("./components/CreateKsebUser/CreateKsebUser"));
const KsebDirectory = lazyPage(() => import("./pages/kseb/KsebDirectory"));
const CallHistory = lazyPage(() => import("./pages/kseb/CallHistory"));
const CallEntry = lazyPage(() => import("./pages/kseb/CallEntry"));
const Attendance = lazyPage(() => import("./pages/kseb/Attendance"));
const ViewAttendance = lazyPage(() => import("./components/ViewAttendance/ViewAttendance"));
const NewKsebLead = lazyPage(() => import("./pages/kseb/NewKsebLead"));
const ExcelSplit = lazyPage(() => import("./pages/kseb/SplitExcel"));
const CreateSalesUser = lazyPage(() => import("./components/CreateSalesUser/CreateSalesUser"));
const SalesUserDashboard = lazyPage(() => import("./components/SalesUserDashboard/SalesUserDashboard"));
const SalesOrders = lazyPage(() => import("./pages/Sales/SalesOrders"));
const AISalesOrder = lazyPage(() => import("./pages/Sales/AISalesOrder"));
const SiteVisit = lazyPage(() => import("./pages/kseb/SiteVisit"));
const LRPage = lazyPage(() => import("./pages/Sales/LorryReceipt"));
const KsebDirectoryTable = lazyPage(() => import("./pages/kseb/KsebDirectoryTable"));
const TravelPlanWidget = lazyPage(() => import("./pages/kseb/TravelPlanWidget"));
const SolarNewLeads = lazyPage(() => import("./pages/Solar/SolarNewLeads"));
const AIChatbot = lazyPage(() => import("./AIChatbot"));
const TenderDetails = lazyPage(() => import("./pages/kseb/TenderDetails"));
import Unauthorized from "./Unauthorized";
const QuotationEntry = lazyPage(() => import("./pages/Quotation/QuotationEntry"));
const TenderExecutive = lazyPage(() => import("./pages/kseb/TenderExecutive"));
const SampleMonitoring = lazyPage(() => import("./pages/kseb/SampleMonitoring"));
const ManageUsers = lazyPage(() => import("./components/ManageUsers/ManageUsers"));
const MyProfile = lazyPage(() => import("./components/MyProfile/MyProfile"));
const TableCompare = lazyPage(() => import("./components/TableCompare/TableCompare"));
import UserSessionManager from "./components/UserSessionManager";
const UserActivityReport = lazyPage(() => import("./components/UserActivityReport/UserActivityReport"));
const PageAccess = lazyPage(() => import("./components/PageAccess/PageAccess"));
import ProtectedRoute from "./components/ProtectedRoute";
const PrivacyPolicy = lazyPage(() => import("./pages/PrivacyPolicy"));
const DeleteAccount = lazyPage(() => import("./DeleteAccount"));
const POEntry = lazyPage(() => import("./pages/kseb/PODetails/POEntry"));
const KsebEnquiry = lazyPage(() => import("./pages/kseb/KsebEnquiry"));
// Lazy: pdf.js + OCR only load when this page is opened
const EnquiryQuotation = lazyPage(() => import("./pages/EnquiryQuotation/EnquiryQuotation"));
// WhatsApp Sales Desk and its public "Is this really us?" page
const WhatsAppDesk = lazyPage(() => import("./pages/WhatsAppDesk/WhatsAppDesk"));
const VerifyNumber = lazyPage(() => import("./pages/WhatsAppDesk/VerifyNumber"));
const JobApplication = lazyPage(() => import("./components/JobApplication/JobApplication"));
const JobApplicationResponse = lazyPage(() => import("./components/JobApplication/JobApplicationResponse"));
const QuotationFollowup = lazyPage(() => import("./pages/QuotationFollowup/QuotationFollowup"));
const EnquiryReport = lazyPage(() => import("./components/SalesOrder/EnquiryReport/EnquiryReport"));
const QuotationWise = lazyPage(() => import("./components/SalesOrder/QuotationWise/QuotationWise"));
import GlobalAlterationAlert from "./components/GlobalAlterationAlert";
import QuotationReadyAlert from "./components/QuotationReadyAlert";
import PoSupplyAlert from "./components/PoSupplyAlert";
import KsebEnquiryAlert from "./components/KsebEnquiryAlert";
const TelecallerReport = lazyPage(() => import("./components/SalesOrder/TelecallerReport/TelecallerReport"));
const WhatsAppCenter = lazyPage(() => import("./pages/WhatsAppCenter/WhatsAppCenter"));
const CustomerPO = lazyPage(() => import("./components/SalesOrder/OrderDespatch/CustomerPO"));
const OrderToDespatch = lazyPage(() => import("./components/SalesOrder/OrderDespatch/OrderToDespatch"));
const OrderToDelivery = lazyPage(() => import("./components/SalesOrder/OrderToDelivery/OrderToDelivery"));
const KSEBInvoices = lazyPage(() => import("./pages/kseb/KSEBInvoices"));
const KSEBOutstanding = lazyPage(() => import("./pages/kseb/KSEBOutstanding"));
const KsebOverallSales = lazyPage(() => import("./pages/kseb/KSEBOverallSales"));
const KsebLocationReport = lazyPage(() => import("./pages/kseb/KsebLocationReport"));
const KsebDetailReport = lazyPage(() => import("./pages/kseb/KsebDetailReport"));
const KsebDashboard = lazyPage(() => import("./pages/kseb/KsebDashboard"));
const KsebIncentive = lazyPage(() => import("./pages/kseb/KsebIncentive"));
const SolarCustomers = lazyPage(() => import("./pages/Solar/SolarCustomers"));
const LeadContributionReport = lazyPage(() => import("./pages/newpartydetails/LeadContributionReport"));
const LeadCallReport = lazyPage(() => import("./pages/newpartydetails/LeadCallReport"));
const StaffPerformance = lazyPage(() => import("./pages/StaffPerformance/StaffPerformance"));
import { SignedInOnly } from "./pages/newpartydetails/LeadGenReportGuard";
const LedgerChanges = lazyPage(() => import("./pages/LedgerChanges/LedgerChanges"));
const SalesSiteVisit = lazyPage(() => import("./pages/Sales/SalesSiteVisit"));
const VrlBranchSearch = lazyPage(() => import("./pages/Sales/VrlBranchSearch"));
import NotFound from "./NotFound";
const GuestCatalog = lazyPage(() => import("./pages/GuestCatalog/GuestCatalog"));
const GuestCatalogManage = lazyPage(() => import("./pages/GuestCatalog/GuestCatalogManage"));
const Chat = lazyPage(() => import("./pages/Chat/Chat"));
import ChatMessageAlert from "./pages/Chat/ChatMessageAlert";

// Staff pop-up alerts. Hidden on the public guest page, so they never
// appear while a customer is browsing on a staff member's phone.
function StaffAlerts() {
  const { pathname } = useLocation();
  if (pathname === "/guest" || pathname.startsWith("/guest/")) return null;
  return (
    <>
      <GlobalAlterationAlert/>
      <QuotationReadyAlert/>
      <KsebEnquiryAlert/>
      <PoSupplyAlert/>
      <ChatMessageAlert/>
    </>
  );
}


// Shown only for the very first moment a page file is still downloading.
const PageFallback = () => (
  <div className="min-h-screen flex items-center justify-center bg-gray-100">
    <div className="h-10 w-10 rounded-full border-4 border-blue-200 border-t-blue-600 animate-spin" />
  </div>
);

function App() {
  // Once the first page is showing, fetch the other pages in the background
  // so later page changes open instantly.
  useEffect(() => { prefetchAllPages(); }, []);

  return (
    <Router>
      <UserSessionManager />
   
      

      <StaffAlerts />
      <Suspense fallback={<PageFallback />}>
      <Routes>
         <Route path="/" element={<Home />} /> {/* ✅ Home is now the first page */}

        <Route path="/admin-dashboard" element={
          <ProtectedRoute page="Admin Dashboard">
            <AdminDashboard />
          </ProtectedRoute>} />

        <Route path="/Createuser" element={
          <ProtectedRoute page="Create User">
            <CreateUser />
          </ProtectedRoute>} />

        <Route path="/Createksebuser" element={
          <ProtectedRoute page="Create Kseb User">
            <CreateKsebUser />
          </ProtectedRoute>} />

        <Route path="/postdatedcheques" element={
          <ProtectedRoute page="Post Dated Cheques">
            <PostDatedCheques />
          </ProtectedRoute>} />

        <Route path="/login" element={<UserLogin />} />

        {/* Guest login: public light fittings catalog, no credentials needed */}
        <Route path="/guest" element={<GuestCatalog />} />

        {/* Public: customers check whether a WhatsApp number is really ours */}
        <Route path="/verify" element={
          <Suspense fallback={<div className="p-6 text-center text-gray-500">Loading…</div>}>
            <VerifyNumber />
          </Suspense>
        } />

        <Route path="/guestcatalog" element={
          <ProtectedRoute page="Guest Catalog">
            <GuestCatalogManage />
          </ProtectedRoute>} />

        {/* Every logged-in user can open their own profile; the page
            itself sends logged-out visitors back to the home page. */}
        <Route path="/myprofile" element={<MyProfile />} />

        <Route path="/user-dashboard" element={
          <ProtectedRoute page="User Dashboard">
            <UserDashboard />
          </ProtectedRoute>} />


        <Route path="/useractivityreport" element={
          <ProtectedRoute page="User Activity Report">
            <UserActivityReport />
          </ProtectedRoute>} />

        <Route path="/pageaccess" element={
          <ProtectedRoute page="Page Access">
            <PageAccess />
          </ProtectedRoute>} />


        {/* KSEB Dashboard: cards for the KSEB pages the user can open */}
        <Route path="/kseb" element={<KsebDashboard />} />

        <Route path="/ksebuserdashboard" element={
          <ProtectedRoute page="KSEB User Dashboard">
            <KsebUserDashboard />
          </ProtectedRoute>} />

        <Route path="/Ksebdirectory" element={
          <ProtectedRoute page="KSEB Directory">
            <KsebDirectory />
          </ProtectedRoute>
        } />
        <Route path="/callhistory" element={
          <ProtectedRoute page="Call History">
            <CallHistory />
          </ProtectedRoute>
        } />
        <Route path="/call-entry/:id" element={
          <ProtectedRoute page="Call Entry">
            <CallEntry />
          </ProtectedRoute>} />

        <Route path="/attendance" element={
          <ProtectedRoute page="Attendance">
            <Attendance />
          </ProtectedRoute>} />

        <Route path="/viewattendance" element={
          <ProtectedRoute page="View Attendance">
            <ViewAttendance />
          </ProtectedRoute>} />

        <Route path="/new-kseb-lead" element={
          <ProtectedRoute page="New Kseb Lead">
            <NewKsebLead />
          </ProtectedRoute>
        } />

        <Route path="/splitexcel" element={
          <ProtectedRoute page="Split Excel">
            <ExcelSplit />
          </ProtectedRoute>
        } />

        <Route path="/sitevisitdetails" element={
          <ProtectedRoute page="Site Visit">
            <SiteVisit />
          </ProtectedRoute>} />

        <Route path="/travelplan" element={
          <ProtectedRoute page="Travel Plan">
            <TravelPlanWidget />
          </ProtectedRoute>} />

        <Route path="/tenderdetails" element={
          <ProtectedRoute page="Tender Details">
            <TenderDetails />
          </ProtectedRoute>} />

        <Route path="/tenderexecutive" element={
          <ProtectedRoute page="Tender Executive">
            <TenderExecutive />
          </ProtectedRoute>} />

        <Route path="/samplemonitoring" element={
          <ProtectedRoute page="Sample Monitoring">
            <SampleMonitoring />
          </ProtectedRoute>} />

        <Route
          path="/dashboard"
          element={
            <ProtectedRoute page="Dashboard">
              <DashboardLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="dashsales" replace />} />
          <Route path="dashsales" element={<Sales />} />
          <Route path="dashdata" element={<Datapage />} />
        </Route>

        <Route
          path="/stock-check"
          element={
            <ProtectedRoute page="Stock Check">
              <Sidebarbanner />
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="stockgodown" replace />} />
          <Route path="stockgodown" element={<ProductList />} />
        </Route>

        <Route path="/salescrm" element={
          <ProtectedRoute page="Sales CRM">
            <Salescrm />
          </ProtectedRoute>} />

        <Route path="/emailmarketing" element={
          <ProtectedRoute page="Email Marketing">
            <EmailMarketing />
          </ProtectedRoute>} />

        <Route path="/ledgerchanges" element={
          <ProtectedRoute page="Ledger Changes">
            <LedgerChanges />
          </ProtectedRoute>} />

        <Route path="/newpartyledgerdetails" element={
          <ProtectedRoute page="New Party">
            <NewParty />
          </ProtectedRoute>} />

        <Route path="/CRMstockitem" element={
          <ProtectedRoute page="Stock Items" >
            <CRMstock />
          </ProtectedRoute>} />

        <Route path="/ksebdirectorytable" element={
          <ProtectedRoute page="Kseb Directory Table">
            <KsebDirectoryTable />
          </ProtectedRoute>} />


        <Route path="/createsalesuser" element={
          <ProtectedRoute page="Create Sales User">
            <CreateSalesUser />
          </ProtectedRoute>} />

        <Route path="/manageusers" element={
          <ProtectedRoute page="Manage Users">
            <ManageUsers />
          </ProtectedRoute>} />

        <Route path="/salesdashboard" element={
          <ProtectedRoute page="Sales Dashboard">
            <SalesUserDashboard />
          </ProtectedRoute>} />

        <Route path="/salesorders" element={
          <ProtectedRoute page="Sales Orders">
            <SalesOrders />
          </ProtectedRoute>} />

        <Route path="/aisalesorder" element={
          <ProtectedRoute page="AI Sales Order">
            <AISalesOrder />
          </ProtectedRoute>} />

        <Route path="/lrdetails" element={
          <ProtectedRoute page="Lorry Receipt">
            <LRPage />
          </ProtectedRoute>} />

        <Route path="/vrlbranches" element={
          <ProtectedRoute page="VRL Branch Search">
            <VrlBranchSearch />
          </ProtectedRoute>} />

        <Route path="/salessitevisit" element={
          <ProtectedRoute page="Sales Site Visit">
            <SalesSiteVisit />
          </ProtectedRoute>} />

        <Route path="/solarnewleads" element={
          <ProtectedRoute page="Solar New Leads">
            <SolarNewLeads />
          </ProtectedRoute>
        } />

  <Route path="/podetails" element={
          <ProtectedRoute page="PO Details">
            <POEntry/>
            </ProtectedRoute>
          } />

        {/* KSEB Enquiry: sales add enquiries, quotation team attaches PDF */}
        <Route path="/ksebenquiry" element={
          <ProtectedRoute page="KSEB Enquiry">
            <KsebEnquiry />
          </ProtectedRoute>
        } />

        {/* Enquiry → Quotation: read the enquiry PDF / photo, match stock items, create the Sales Order in Tally */}
        <Route path="/enquiryquotation" element={
          <ProtectedRoute page="Enquiry To Quotation">
            <Suspense fallback={<div className="p-6 text-center text-gray-500">Loading…</div>}>
              <EnquiryQuotation />
            </Suspense>
          </ProtectedRoute>
        } />

            <Route path="/quotationfollowup" element={
          <ProtectedRoute page="Quotation Followup">
            <QuotationFollowup/>
            </ProtectedRoute>
          } />


              <Route path="/enquiryreport" element={
          <ProtectedRoute page="Enquiry Report">
            <EnquiryReport/>
            </ProtectedRoute>
          } />


               <Route path="/quotationwise" element={
        <ProtectedRoute page="Quotation Wise Followup">
            <QuotationWise/>
           </ProtectedRoute>
          } />

          <Route path="/telecallerreport" element={
            <ProtectedRoute page="Telecaller Report">
              <TelecallerReport />
            </ProtectedRoute>
          }/>

          <Route path="/whatsappcenter" element={
            <ProtectedRoute page="WhatsApp Center">
              <WhatsAppCenter />
            </ProtectedRoute>
          }/>

          <Route path="/whatsappdesk" element={
            <ProtectedRoute page="WhatsApp Sales Desk">
              <Suspense fallback={<div className="p-6 text-center text-gray-500">Loading…</div>}>
                <WhatsAppDesk />
              </Suspense>
            </ProtectedRoute>
          }/>

          <Route path="/customerpo" element={
            <ProtectedRoute page="Customer PO">
              <CustomerPO />
            </ProtectedRoute>
          }/>

          <Route path="/ordertodelivery" element={
            <ProtectedRoute page="Order To Delivery">
              <OrderToDelivery />
            </ProtectedRoute>
          }/>

          <Route path="/ordertodespatch" element={
            <ProtectedRoute page="Order To Despatch">
              <OrderToDespatch />
            </ProtectedRoute>
          }/>

          <Route path="/leadcontributionreport" element={
            <ProtectedRoute page="Lead Contribution Report">
              <LeadContributionReport />
            </ProtectedRoute>
          }/>

          {/* Internal staff chat: open to every logged-in user */}
          <Route path="/chat" element={
            <SignedInOnly>
              <Chat />
            </SignedInOnly>
          }/>

          {/* Call & Conversion report is open to every logged-in user */}
          <Route path="/leadcallreport" element={
            <SignedInOnly>
              <LeadCallReport />
            </SignedInOnly>
          }/>

          {/* Admin: every person's Calls -> Enquiry -> Quotation -> Converted */}
          <Route path="/staffperformance" element={
            <ProtectedRoute page="Admin Dashboard" adminOnly>
              <StaffPerformance />
            </ProtectedRoute>
          }/>

          <Route path="/ksebinvoices" element={
            <ProtectedRoute page="KSEB Invoices">
              <KSEBInvoices />
            </ProtectedRoute>
          }/>

          <Route path="/kseboutstanding" element={
            <ProtectedRoute page="KSEB Outstanding">
              <KSEBOutstanding />
            </ProtectedRoute>
          }/>


          <Route path="/kseboverallsales" element={
            <ProtectedRoute page="KSEB Overall Sales">
              <KsebOverallSales />
            </ProtectedRoute>
          }/>

          <Route path="/kseblocationreport" element={
            <ProtectedRoute page="KSEB Location Report">
              <KsebLocationReport />
            </ProtectedRoute>
          }/>

          <Route path="/ksebdetailreport" element={
            <ProtectedRoute page="KSEB Detail Report">
              <KsebDetailReport />
            </ProtectedRoute>
          }/>

          <Route path="/ksebincentive" element={
            <ProtectedRoute page="KSEB Incentive" adminOnly>
              <KsebIncentive />
            </ProtectedRoute>
          }/>

          <Route path="/solarcustomers" element={
            <ProtectedRoute page="Solar Customers">
              <SolarCustomers />
            </ProtectedRoute>
          }/>


          <Route path="/jobapplication" element={
          <ProtectedRoute page="Job Application">
            <JobApplication />
          </ProtectedRoute>
        }/>
          <Route path="/jobapplicationresponse" element={
          <ProtectedRoute page="Job Application Response">
            <JobApplicationResponse />
          </ProtectedRoute>
        }/>

        <Route path="/chatbot" element={
          <ProtectedRoute page="AI Chatbot">
            <AIChatbot />
          </ProtectedRoute>
        } />
        <Route path="/unauthorized" element={<Unauthorized />} />
        <Route path="/quotationentry" element={
          <ProtectedRoute page="Quotation Entry">
            <QuotationEntry />
          </ProtectedRoute>
        } />

        <Route path="/tablecompare" element={
          <ProtectedRoute page="Table Compare">
            <TableCompare />
          </ProtectedRoute>
        } />


        <Route path="/privacy-policy" element={<PrivacyPolicy/>} />

        <Route path="/delete-account" element={<DeleteAccount/>} />

        {/* Any other address: "Page not found" instead of a blank screen */}
        <Route path="*" element={<NotFound />} />


      </Routes>
      </Suspense>

      <ToastContainer />

    </Router>
  );
}

export default App;

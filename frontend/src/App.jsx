import React, {
  useState,
  useContext,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  Suspense,
  lazy as reactLazy,
} from "react";
import { flushSync } from "react-dom";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  Outlet,
  useParams,
  useLocation,
  useNavigate,
} from "react-router-dom";
import Login from "./pages/Login";
import Signup from "./pages/Signup";
import ResetPassword from "./pages/ResetPassword";
import Layout from "./components/Layout";
import SubscriptionGate from "./components/SubscriptionGate";
import RouteErrorBoundary from "./components/RouteErrorBoundary";
import RoleGuard from "./components/RoleGuard";
import PackageCatalogRoute from "./components/wellness/PackageCatalogRoute";
import GenericAccessGuard from "./components/GenericAccessGuard";
import { NotifyProvider } from "./utils/notify";
import { ActiveSubBrandProvider } from "./utils/subBrand";
import { lazyWithRetry as lazy } from "./utils/lazyWithRetry";
import { SearchQueryProvider } from "./components/search/SearchQueryContext";
import { applyDomainBranding } from "./utils/domainBranding";
import {
  setAuthToken,
  getAuthToken,
  clearAuthToken,
  markAuthReady,
  fetchApi,
} from "./utils/api";
import { invalidatePermissionCache } from "./hooks/usePermissions";

import {
  VALID_THEME_VALUES,
  resolveThemePreference,
} from "./utils/themePreference";
// Layout owns the route-content Suspense boundary, so page chunks can load
// independently without unmounting the navigation shell.
const PickupPlotInventory = lazy(() => import("./pages/PickupPlotInventory"));
const PickupInventory = lazy(() => import("./pages/PickupInventory"));
const TransportPersons = lazy(() => import("./pages/TransportPersons"));
const PlotBrokers = lazy(() => import("./pages/PlotBrokers"));
const BillingPersons = lazy(() => import("./pages/BillingPersons"));
const PickupCustomers = lazy(() => import("./pages/PickupCustomers"));
const PlotPayouts = lazy(() => import("./pages/PlotPayouts"));
const PayoutConfirmation = lazy(() => import("./pages/PayoutConfirmation"));
const PickupPlotWorkAssignments = lazy(() => import("./pages/PickupPlotWorkAssignments"));
const TransportDriverWorkspace = lazy(() => import("./components/TransportDriverWorkspace"));
const BrokerCustomerWorkspace = lazy(() => import("./components/BrokerCustomerWorkspace"));
import "./theme/wellness.css"; // wellness vertical theme overrides (scoped)

const Landing = lazy(() => import("./pages/Landing"));
// Keep the tour engine out of the already-tight application entry chunk. Use
// React.lazy directly rather than the route-oriented lazyWithRetry wrapper:
// this is an application provider, not a navigable page chunk.
const ProductTourProvider = reactLazy(() => import("./tours/TourContext"));

const THEME_STORAGE_KEY = "theme";
const PUBLIC_LIGHT_THEME_ROUTES = new Set([
  "/login",
  "/signup",
  "/reset-password",
  "/customer/register",
  "/tmc/register",
  "/get-started",
  "/super-admin/login",
]);

function shouldDefaultPublicThemeToLight(pathname) {
  if (!pathname) return false;
  for (const route of PUBLIC_LIGHT_THEME_ROUTES) {
    if (pathname === route || pathname.startsWith(`${route}/`)) return true;
  }
  return false;
}

function readPersistedTheme() {
  if (typeof window === "undefined") return null;
  try {
    const localTheme = localStorage.getItem(THEME_STORAGE_KEY);
    if (VALID_THEME_VALUES.has(localTheme)) return localTheme;
    const sessionTheme = sessionStorage.getItem(THEME_STORAGE_KEY);
    if (VALID_THEME_VALUES.has(sessionTheme)) return sessionTheme;
  } catch {
    /* ignore storage access issues and fall back below */
  }
  return null;
}

const Dashboard = lazy(() => import("./pages/Dashboard"));
const Home = lazy(() => import("./pages/Home"));
const Contacts = lazy(() => import("./pages/Contacts"));
const ContactDetailRoute = lazy(() => import("./pages/ContactDetailRoute"));
const Pipeline = lazy(() => import("./pages/Pipeline"));
const DealDetails = lazy(() => import("./pages/DealDetails"));
const Workflows = lazy(() => import("./pages/Workflows"));
const Inbox = lazy(() => import("./pages/Inbox"));
const EmailCompose = lazy(() => import("./pages/EmailCompose"));
const Marketing = lazy(() => import("./pages/Marketing"));
const Reports = lazy(() => import("./pages/Reports"));
const AgentReports = lazy(() => import("./pages/AgentReports"));
const Settings = lazy(() => import("./pages/Settings"));
// G009 (PRD_TRAVEL_MULTICHANNEL_LEADS FR-3.7)  admin page for per-channel
// enable/disable toggles + cooldowns + Meta form-ID routing mappings.
// ADMIN-only via RoleGuard at the route declaration below.
const LeadCapture = lazy(() => import("./pages/settings/LeadCapture"));
const LeadFields = lazy(() => import("./pages/settings/LeadFields"));
const FieldConfig = lazy(() => import("./pages/settings/FieldConfig"));
const UserSettings = lazy(() => import("./pages/UserSettings"));
const NotificationsCenter = lazy(() => import("./pages/NotificationsCenter"));
const Developer = lazy(() => import("./pages/Developer"));
const Portal = lazy(() => import("./pages/Portal"));
// Super Admin Portal  fully separate auth system (env-based credentials,
// no User/tenant table). See middleware/superAdminAuth.js on the backend
// for the full contract. SuperAdminLayout manages its own auth redirect
// (checks localStorage superAdminToken) rather than the app's AuthContext.
const SuperAdminLogin = lazy(
  () => import("./pages/superadmin/SuperAdminLogin"),
);
const SuperAdminLayout = lazy(
  () => import("./pages/superadmin/SuperAdminLayout"),
);
const SuperAdminCronMaintenance = lazy(
  () => import("./pages/superadmin/SuperAdminCronMaintenance"),
);
const SuperAdminCronAnalytics = lazy(
  () => import("./pages/superadmin/SuperAdminCronAnalytics"),
);
const SuperAdminApiAnalytics = lazy(
  () => import("./pages/superadmin/SuperAdminApiAnalytics"),
);
const SuperAdminAiManagement = lazy(
  () => import("./pages/superadmin/SuperAdminAiManagement"),
);
const SuperAdminAiPlans = lazy(
  () => import("./pages/superadmin/SuperAdminAiPlans"),
);
const SuperAdminApiKeyManagement = lazy(
  () => import("./pages/superadmin/SuperAdminApiKeyManagement"),
);
const SuperAdminTenantManagement = lazy(
  () => import("./pages/superadmin/SuperAdminTenantManagement"),
);
const SuperAdminOrganizationDeletion = lazy(
  () => import("./pages/superadmin/SuperAdminOrganizationDeletion"),
);
const SuperAdminOrganizationAuditLog = lazy(
  () => import("./pages/superadmin/SuperAdminOrganizationAuditLog"),
);
const SuperAdminRoleManagement = lazy(
  () => import("./pages/superadmin/SuperAdminRoleManagement"),
);
const SuperAdminPageVisibility = lazy(
  () => import("./pages/superadmin/SuperAdminPageVisibility"),
);
const SuperAdminLandingForm = lazy(() => import("./pages/superadmin/SuperAdminLandingForm"));
const SuperAdminGenericChatKnowledge = lazy(() => import("./pages/superadmin/SuperAdminGenericChatKnowledge"));
const SuperAdminTelegram = lazy(() => import("./pages/superadmin/SuperAdminTelegram"));
const SuperAdminRevenue = lazy(
  () => import("./pages/superadmin/SuperAdminRevenue"),
);
const TravelCustomerPortal = lazy(
  () => import("./pages/travel/TravelCustomerPortal"),
);
const TmcRegistrationEntry = lazy(
  () => import("./pages/travel/TmcRegistrationEntry"),
);
const TmcTeacherPortal = lazy(
  () => import("./pages/travel/TmcTeacherPortal"),
);
const TmcParentPortal = lazy(
  () => import("./pages/travel/TmcParentPortal"),
);
const TravelPaymentPortal = lazy(() => import("./pages/travel/TravelPaymentPortal"));
// Public itinerary share page (no auth)  the advisor's "Share link" opens
// /p/itinerary/:shareToken here. Backed by GET /api/travel/itineraries/public/:shareToken.
const TripBooking = lazy(() => import("./pages/public/TripBooking"));
const LandingSiteResolver = lazy(
  () => import("./pages/public/LandingSiteResolver"),
);
const TravelKycCallback = lazy(
  () => import("./pages/travel/TravelKycCallback"),
);
// PRD 3.1 / slice T9  public no-auth TMC readiness diagnostic.
const TmcReadiness = lazy(() => import("./pages/public/TmcReadiness"));
// PRD 3.5 / slice T10  public 10-section readiness report page.
const TmcReadinessReport = lazy(
  () => import("./pages/public/TmcReadinessReport"),
);
// Public branded diagnostic form + report (Travel CRM v3.9.4).
const TravelDiagnosticPublicForm = lazy(
  () => import("./pages/public/TravelDiagnosticPublicForm"),
);
const PublicExpenseForm = lazy(() => import("./pages/public/PublicExpenseForm"));
const TmcCataloguePublicForm = lazy(
  () => import("./pages/public/TmcCataloguePublicForm"),
);
const TravelDiagnosticPublicReport = lazy(
  () => import("./pages/public/TravelDiagnosticPublicReport"),
);
// PRD_TRAVEL_QUOTE_BUILDER 3.7 / slice C9  public quote-accept landing.
const QuoteAcceptLanding = lazy(
  () => import("./pages/public/QuoteAcceptLanding"),
);
const TravelReview = lazy(() => import("./pages/public/TravelReview"));
const InvoicePaymentSuccess = lazy(
  () => import("./pages/public/InvoicePaymentSuccess"),
);
const ItineraryPaymentSuccess = lazy(
  () => import("./pages/public/ItineraryPaymentSuccess"),
);
// Public flyer share/embed viewer  /p/flyer/:slug?t=<jwt>[&embed=1].
const FlyerView = lazy(() => import("./pages/public/FlyerView"));
const GenericPickupPlotSelection = lazy(() => import("./pages/public/GenericPickupPlotSelection"));
// Public marketing landing page entry point  /trips. Resolves the
// admin-selected featured LandingPage via /api/landing-pages/public/
// featured-full and renders it in place. When no page is featured yet,
// falls back to the hardcoded TripsLanding (Japan). No auth, renders
// outside the AuthContext shell.
const TripsResolver = lazy(() => import("./pages/public/TripsResolver"));
// Explore is intentionally disabled. Keep the implementation files in place
// so the feature can be restored later without exposing routes in production.
// const ExplorePage = lazy(() => import("./pages/public/ExplorePage"));
// const ExplorePageBuilder = lazy(() => import("./pages/ExplorePageBuilder"));
// Public travel share page  /trips/:id-or-slug. SPA route so direct
// share links render the public landing page without bouncing through /p.
const TripsShareResolver = lazy(() => import("./pages/public/TripsShareResolver"));
// Cross-vertical staff attendance dashboard  visible to wellness + travel
// tenants. Backend (/api/attendance/list + /summary) is role-gated to
// ADMIN/MANAGER; per-row edit/delete is ADMIN-only.
const AttendanceDashboard = lazy(() => import("./pages/AttendanceDashboard"));
const WellnessAttendanceCalendar = lazy(
  () => import("./pages/wellness/AttendanceCalendar"),
);
const Marketplace = lazy(() => import("./pages/Marketplace"));
const MarketplaceLeads = lazy(() => import("./pages/MarketplaceLeads"));
const CustomObjects = lazy(() => import("./pages/CustomObjects"));
const CustomObjectView = lazy(() => import("./pages/CustomObjectView"));
const Sequences = lazy(() => import("./pages/Sequences"));
const SequenceBuilder = lazy(() => import("./pages/SequenceBuilder"));
const Tasks = lazy(() => import("./pages/Tasks"));
const CallifiedData = lazy(() => import("./pages/CallifiedData"));
const Tickets = lazy(() => import("./pages/Tickets"));
const Staff = lazy(() => import("./pages/Staff"));
const SalesTeams = lazy(() => import("./pages/SalesTeams"));
const Users = lazy(() => import("./pages/Users"));
const Invoices = lazy(() => import("./pages/Invoices"));
const LeadScoring = lazy(() => import("./pages/LeadScoring"));
const Leads = lazy(() => import("./pages/Leads"));
const LeadTrash = lazy(() => import("./pages/LeadTrash"));
const ConvertedLeads = lazy(() => import("./pages/ConvertedLeads"));
const Clients = lazy(() => import("./pages/Clients"));
const Expenses = lazy(() => import("./pages/Expenses"));
const Contracts = lazy(() => import("./pages/Contracts"));
const Estimates = lazy(() => import("./pages/Estimates"));
const Quotes = lazy(() => import("./pages/Quotes"));
const Projects = lazy(() => import("./pages/Projects"));
const Profile = lazy(() => import("./pages/Profile"));
const Pricing = lazy(() => import("./pages/Pricing"));
const ManagePlans = lazy(() => import("./pages/ManagePlans"));
const AiSubscription = lazy(() => import("./pages/AiSubscription"));
const AiUsageDashboard = lazy(() => import("./pages/AiUsageDashboard"));
const Channels = lazy(() => import("./pages/Channels"));
const LandingPages = lazy(() => import("./pages/LandingPages"));
const LandingSites = lazy(() => import("./pages/LandingSites"));
const LandingPageBuilder = lazy(() => import("./pages/LandingPageBuilder"));
const LegalPage = lazy(() => import("./pages/LegalPage"));
const AuditLog = lazy(() => import("./pages/AuditLog"));
const Privacy = lazy(() => import("./pages/Privacy"));
const CalendarSync = lazy(() => import("./pages/CalendarSync"));
const GmailInbox = lazy(() => import("./pages/GmailInbox"));
const Profile2FA = lazy(() => import("./pages/Profile2FA"));
const Pipelines = lazy(() => import("./pages/Pipelines"));
const Forecasting = lazy(() => import("./pages/Forecasting"));
const Dashboards = lazy(() => import("./pages/Dashboards"));
const CustomReports = lazy(() => import("./pages/CustomReports"));
const BookingPages = lazy(() => import("./pages/BookingPages"));
const WebForms = lazy(() => import("./pages/WebForms"));
const TelegramAlerts = lazy(() => import("./pages/TelegramAlerts"));
const Signatures = lazy(() => import("./pages/Signatures"));
const KnowledgeBase = lazy(() => import("./pages/KnowledgeBase"));
const Currencies = lazy(() => import("./pages/Currencies"));
const FieldPermissions = lazy(() => import("./pages/FieldPermissions"));
// Per-sub-brand BrandKit admin UI  consumes /api/brand-kits CRUD
// (backend route commit e4783e0). Operator manages logo / colors / font /
// tagline per (subBrand, version) with one-active-per-sub-brand semantics.
const BrandKits = lazy(() => import("./pages/admin/BrandKits"));
// RateHawk hotel-search admin UI  consumes /api/ratehawk (backend route
// commit be67789, tick #103). Operator searches RateHawk hotel inventory
// + sees cap utilisation; stub-mode banner surfaces while Q19 cred-blocked.
const RateHawkSearch = lazy(() => import("./pages/admin/RateHawkSearch"));
// Booking.com / Expedia hotel-search admin UI  consumes /api/booking-expedia
// (backend route commit bb33cbe, tick #105). 4th and FINAL cap-consumer UI.
// Phase 2 deferred-by-design: Expedia returns 503 EXPEDIA_NOT_YET_ENABLED
// until DC-4 flips; Booking.com (Phase 1) is stub-mode until Q-cluster B6/C
// cred swap lands. Page mounts in a Phase-2-pending state by default.
const BookingExpediaSearch = lazy(
  () => import("./pages/admin/BookingExpediaSearch"),
);
// CSP violations operator-inspect  slice 4 of #917, consumes slice-3 GET /api/csp/violations.
const CSPViolations = lazy(() => import("./pages/admin/CSPViolations"));
// Voyagr (OJR) per-site API key admin  slice C1 of TRAVEL_CODEABLE_BACKLOG.
// ADMIN-only; provisions per-sub-brand API keys consumed by /api/v1/voyagr.
const VoyagrApiKeys = lazy(() => import("./pages/admin/VoyagrApiKeys"));
// Public status page  /status (PRD_STATUS_PAGE.md).
const StatusPage = lazy(() => import("./pages/StatusPage"));
// Admin incident-management surface for the status page.
const StatusAdmin = lazy(() => import("./pages/admin/StatusAdmin"));
// Embed allowlist admin  S128 of TRAVEL_BIG_SCOPE_BACKLOG. ADMIN-only;
// sets Tenant.embedAllowlistJson which controls per-tenant iframe
// frame-ancestors enforcement (S38/S39/S66/S129 chain).
const EmbedAllowlist = lazy(() => import("./pages/admin/EmbedAllowlist"));
// PRD Gap 1.5 / 1.6  admin pages for commission profiles + per-staff
// revenue goals.
const CommissionProfiles = lazy(() => import("./pages/CommissionProfiles"));
const CommissionData = lazy(() => import("./pages/CommissionData"));
const RevenueGoals = lazy(() => import("./pages/RevenueGoals"));
const LeadRouting = lazy(() => import("./pages/LeadRouting"));
const Territories = lazy(() => import("./pages/Territories"));
const Quotas = lazy(() => import("./pages/Quotas"));
const WinLoss = lazy(() => import("./pages/WinLoss"));
const AbTests = lazy(() => import("./pages/AbTests"));
const WebVisitors = lazy(() => import("./pages/WebVisitors"));
const Chatbots = lazy(() => import("./pages/Chatbots"));
const Approvals = lazy(() => import("./pages/Approvals"));
const DocumentTemplates = lazy(() => import("./pages/DocumentTemplates"));
const Surveys = lazy(() => import("./pages/Surveys"));
const Payments = lazy(() => import("./pages/Payments"));
const DealInsights = lazy(() => import("./pages/DealInsights"));
const SharedInbox = lazy(() => import("./pages/SharedInbox"));
const SLA = lazy(() => import("./pages/SLA"));
const LiveChat = lazy(() => import("./pages/LiveChat"));
const Playbooks = lazy(() => import("./pages/Playbooks"));
const IndustryTemplates = lazy(() => import("./pages/IndustryTemplates"));
const Social = lazy(() => import("./pages/Social"));
const Sandbox = lazy(() => import("./pages/Sandbox"));
const Funnel = lazy(() => import("./pages/Funnel"));
// Lead Reports cluster (generic vertical): productivity, lead quality,
// follow-up tracking, source analysis, lead-stage funnel builder, meetings &
// site visits, and visited-but-not-booked nurturing.
const LeadReports = lazy(() => import("./pages/LeadReports"));
const Zapier = lazy(() => import("./pages/Zapier"));
// RBAC: admin role/permission management + per-user effective-permission view.
// Both are protected behind auth (Layout wrapper) but use page-internal
// permission checks (usePermissions) rather than RoleGuard wrap so non-ADMIN
// users granted `roles.read` through RBAC can also reach the page.
const RolesAdmin = lazy(() => import("./pages/RolesAdmin"));
const TmcTeacherManagement = lazy(() => import("./pages/travel/TmcTeacherManagement"));
const MyPermissions = lazy(() => import("./pages/MyPermissions"));
// Per-target user permission view at /staff/:userId/permissions. Reuses the
// MyPermissions visual layout but is driven by a URL param and the
// /api/users/:userId/permissions endpoint. Page-level gated on roles.read.
const StaffPermissions = lazy(() => import("./pages/StaffPermissions"));
// Public pages
const SsoReturn = lazy(() => import("./pages/SsoReturn"));
const PaymentSuccess = lazy(() => import("./pages/PaymentSuccess"));
const PaymentFailed = lazy(() => import("./pages/PaymentFailed"));
// React landing page renderer test page (for QA validation during migration)
const TestReactLandingPage = lazy(() => import("./pages/TestReactLandingPage"));
// Parity verification tool  automated regression detection
const ParityVerificationTool = lazy(
  () => import("./pages/ParityVerificationTool"),
);
// Phase 2 validation suite  builder round-trip, schema compatibility, routes
const Phase2ValidationSuite = lazy(
  () => import("./pages/Phase2ValidationSuite"),
);
// Landing-page marketing funnel: email check ?? ? register ?? ? plan selection ?? ? Razorpay ?? ? success.
const GetStarted = lazy(() => import("./pages/GetStarted"));
const RegisterSuccess = lazy(() => import("./pages/RegisterSuccess"));
// Self-service customer registration. Creates a User with userType='CUSTOMER'
//  distinct from the wellness patient portal (OTP-based, /wellness/portal).
const CustomerRegister = lazy(() => import("./pages/CustomerRegister"));
// Travel vertical (Day 1 scaffolding  Phase 1 pages land per docs/TRAVEL_CRM_PRD.md 7)
const TravelDashboard = lazy(() => import("./pages/travel/Dashboard"));
const TravelMeetingForms = lazy(() => import("./pages/travel/MeetingForms"));
const TravelLinks = lazy(() => import("./pages/travel/Links"));
const TravelDiagnostics = lazy(() => import("./pages/travel/Diagnostics"));
const TravelDiagnosticWizard = lazy(
  () => import("./pages/travel/DiagnosticWizard"),
);
const TravelDiagnosticBuilder = lazy(
  () => import("./pages/travel/DiagnosticBuilder"),
);
const TravelDiagnosticDetail = lazy(
  () => import("./pages/travel/DiagnosticDetail"),
);
const TravelKnowledgeBaseAdmin = lazy(
  () => import("./pages/travel/KnowledgeBaseAdmin"),
);
// T16 — dedicated TMC catalogue admin (extracts the Promote-to-active sub-panel
// from DiagnosticBuilder's EngineWeights tab into a first-class page).
const TravelTmcCatalogueAdmin = lazy(
  () => import("./pages/travel/TmcCatalogueLibrary"),
);
const TravelItineraries = lazy(() => import("./pages/travel/Itineraries"));
const TravelTrips = lazy(() => import("./pages/travel/Trips"));
const TravelTripDetail = lazy(() => import("./pages/travel/TripDetail"));
const TravelWebCheckinQueue = lazy(
  () => import("./pages/travel/WebCheckinQueue"),
);
const TravelAutomationHealth = lazy(
  () => import("./pages/travel/AutomationHealth"),
);
const TravelEmailAutomation = lazy(
  () => import("./pages/travel/EmailAutomation"),
);
// Slice C2  Passport OCR verification queue (ADMIN+MANAGER). PRD_PASSPORT_OCR 5.4.
const TravelPassportVerificationQueue = lazy(
  () => import("./pages/travel/PassportVerificationQueue"),
);
const TravelCostMaster = lazy(() => import("./pages/travel/CostMaster"));
// Arc 2 Travel Gap #907 slice 5/N  SightseeingMaster wire-in. SUT page
// shipped slice 3 (ca052d20); this lazy import + Route below register the
// admin-facing CRUD surface. Framed as "the 6th category in Cost Master"
// per #907, so placed adjacent to TravelCostMaster.
const TravelSightseeingMaster = lazy(
  () => import("./pages/travel/SightseeingMaster"),
);
// Arc 2 Travel Gap #907 slice 8/N  ItineraryTemplates wire-in. SUT page
// shipped slice 7 (f8768836); this lazy import + Route below register the
// admin-facing CRUD surface for reusable itinerary templates.
const TravelItineraryTemplates = lazy(
  () => import("./pages/travel/ItineraryTemplates"),
);
// S99 (TRAVEL_BIG_SCOPE_BACKLOG)  POI rep-suggested pending-approval queue
// wire-in. SUT page shipped S12 (PoiPendingApprovalQueue.jsx). ADMIN-only
// surface  backend RBAC enforces; frontend RoleGuard mirrors so non-ADMIN
// roles hit a friendly access-denied surface rather than a 403 from the
// queue fetch. Backend route mounted S98 (commit 37d9ce40).
//
// HIDDEN 2026-08-28 — POI approval queue is temporarily removed from the UI
// but the page component and backend route are preserved so it can be
// re-enabled without rebuilding anything.
// const TravelPoiPendingApprovalQueue = lazy(
//   () => import("./pages/travel/PoiPendingApprovalQueue"),
// );
// S49 (TRAVEL_BIG_SCOPE_BACKLOG)  App.jsx route registration for the S31
// QuoteTemplates admin page (frontend/src/pages/travel/QuoteTemplates.jsx,
// commit 8fb23237). Sibling to ItineraryTemplates above. Without this lazy
// import + Route below, the page is unreachable from the running app.
const TravelQuoteTemplates = lazy(() => import("./pages/travel/QuoteTemplates"));
// S55 (TRAVEL_BIG_SCOPE_BACKLOG)  App.jsx route registration for the S54
// CancellationPolicies admin page (frontend/src/pages/travel/CancellationPolicies.jsx,
// commit 4823b160). Sibling to QuoteTemplates above; both are travel admin
// CRUD surfaces that mirror the QuotesAdmin / InvoicesAdmin pattern.
const TravelCancellationPolicies = lazy(() => import("./pages/travel/CancellationPolicies"));
const TravelPipeline = lazy(() => import("./pages/travel/TravelPipeline"));
const TravelPricingRules = lazy(() => import("./pages/travel/PricingRules"));
const TravelReports = lazy(() => import("./pages/travel/Reports"));
const TravelPnlReport = lazy(() => import("./pages/travel/PnlReport"));
const TravelReviews = lazy(() => import("./pages/travel/Reviews"));
const TravelRfuCustomerProfile = lazy(
  () => import("./pages/travel/RfuCustomerProfile"),
);
const TravelSuppliers = lazy(() => import("./pages/travel/Suppliers"));
const TravelSuppliersAdmin = lazy(
  () => import("./pages/travel/SuppliersAdmin"),
);
// PRD_TRAVEL_SUPPLIER_MASTER G035/G036 - Supplier PO ledger UI.
const TravelPurchaseOrders = lazy(
  () => import("./pages/travel/PurchaseOrders"),
);
// PRD_TRAVEL_SUPPLIER_MASTER G045 (FR-3.1.e, FR-3.5.a, FR-3.5.b)
// per-supplier commission ledger landing at /travel/suppliers/:id/commissions.
const TravelSupplierCommissions = lazy(
  () => import("./pages/travel/SupplierCommissions"),
);
// PRD_TRAVEL_SUPPLIER_MASTER G044 + G046 (FR-3.3.c, FR-3.4.a-c)
// per-supplier statement reconciliation + invoice-PDF uploads, lands at
// /travel/suppliers/:id/reconcile.
const TravelSupplierReconciliation = lazy(
  () => import("./pages/travel/SupplierReconciliation"),
);
const TravelQuotesAdmin = lazy(() => import("./pages/travel/QuotesAdmin"));
// Arc 2 #900 slice 2  operator-facing single-quote builder (line items +
// totals panel + Save/Send/Duplicate/Download-PDF action cluster). Distinct
// from TravelQuotesAdmin which is the CRUD list. PRD:
// docs/PRD_TRAVEL_QUOTE_BUILDER.md 3. RoleGuard allow=[ADMIN,MANAGER]
// mirrors backend write RBAC.
const TravelQuoteBuilder = lazy(() => import("./pages/travel/QuoteBuilder"));
// G019  operator-facing counter-offer review surface.
const TravelQuoteCounterReview = lazy(
  () => import("./pages/travel/QuoteCounterReview"),
);
// PRD 7 page plan  Flight offer image studio (new feature alongside the existing quick-quote
// Chrome flight plugin). Advisor manually enters up to 4 flight options;
// markup applies server-side (POST /api/v1/flight-plugin/agent-quotes) and
// the result panel surfaces the branded PDF + WhatsApp share. No RoleGuard
// backend gates on travel tenant + sub-brand access; any travel operator may
// raise a quick quote (view-by-default convention like QuotesAdmin).
const TravelFlightQuoteAgent = lazy(
  () => import("./pages/travel/FlightQuoteAgent"),
);
const TravelFlightOfferImageGenerator = lazy(
  () => import("./pages/travel/FlightOfferImageGenerator"),
);
const TravelInvoicesAdmin = lazy(() => import("./pages/travel/InvoicesAdmin"));
const TravelTally = lazy(() => import("./pages/travel/Tally"));
const TallyHomePage = lazy(() => import("./pages/travel/tally/TallyHomePage"));
const TallyExportPreviewPage = lazy(() => import("./pages/travel/tally/TallyExportPreviewPage"));
const TallyCompanySetupPage = lazy(
  () => import("./pages/travel/tally/TallyCompanySetupPage"),
);
const TravelTallyLedgerViewPage = lazy(
  () => import("./pages/travel/tally/TravelTallyLedgerViewPage"),
);
const TallyLedgerPage = lazy(
  () => import("./pages/travel/tally/TallyLedgerPage"),
);
const VoucherMasterSetupPage = lazy(
  () => import("./pages/travel/tally/VoucherMasterSetupPage"),
);
const TallySyncQueuePage = lazy(() => import("./pages/travel/tally/TallySyncQueuePage"));
const TallySyncHistoryPage = lazy(() => import("./pages/travel/tally/TallySyncHistoryPage"));
const TallySyncErrorsPage = lazy(() => import("./pages/travel/tally/TallySyncErrorsPage"));
const TallyVoucherTypesPage = lazy(() => import("./pages/travel/tally/TallyVoucherTypesPage"));
const TallyLedgerGroupsPage = lazy(() => import("./pages/travel/tally/TallyLedgerGroupsPage"));
const TallyCostCentresPage = lazy(() => import("./pages/travel/tally/TallyCostCentresPage"));
const TallyMastersPage = lazy(() => import("./pages/travel/tally/TallyMastersPage"));
const TallyPaymentAccountsPage = lazy(() => import("./pages/travel/tally/TallyPaymentAccountsPage"));
const TallyTaxMastersPage = lazy(() => import("./pages/travel/tally/TallyTaxMastersPage"));
const TallyExpenseMappingPage = lazy(() => import("./pages/travel/tally/TallyExpenseMappingPage"));
const TallyPaymentMappingPage = lazy(() => import("./pages/travel/tally/TallyPaymentMappingPage"));
const TallyTaxMappingPage = lazy(() => import("./pages/travel/tally/TallyTaxMappingPage"));
const TallyVoucherMappingPage = lazy(() => import("./pages/travel/tally/TallyVoucherMappingPage"));
const TallyPartyMappingPage = lazy(() => import("./pages/travel/tally/TallyPartyMappingPage"));
const TallyServiceMappingPage = lazy(() => import("./pages/travel/tally/TallyServiceMappingPage"));
// Arc 2 #901 slice 7 frontend consumer  cross-invoice payment-milestone
// dashboard. Consumes /api/travel/payment-schedules/upcoming (backend commit
// e4832fee). Operator surface for upcoming/overdue milestones across all
// travel invoices; complements the per-invoice schedule view on InvoicesAdmin.
const TravelMilestoneTracker = lazy(
  () => import("./pages/travel/MilestoneTracker"),
);
// Arc 2 #903 frontend consumer  cross-supplier Payables (A/P) review page.
// Aggregates every TravelSupplierPayable across every supplier into one
// operator-facing month-end review surface; complements the per-supplier
// expand panel on SuppliersAdmin (slice 4). Placeholder fan-out fetch today;
// will swap to GET /api/travel/payables once slice 6 ships the consolidating
// endpoint (shipped page commit 2a0b00ab).
const TravelPayables = lazy(() => import("./pages/travel/Payables"));
// PRD_TRAVEL_BILLING G022 (FR-3.5.e)  supplier-payable batch ops surface.
// CRUD + state-machine ops for bundling N payables into one bank-transfer
// run with a CSV export. Consumes /api/travel/payable-batches (backend route
// travel_payable_batches.js).
const TravelPayableBatches = lazy(
  () => import("./pages/travel/PayableBatches"),
);
// PRD_TRAVEL_BILLING G024 (FR-3.6.c)  settlement-timeline Gantt view.
// Inflow (payment schedules) + outflow (supplier payables) on a single
// horizontal axis. Consumes /api/travel/settlements/timeline.
const TravelSettlementGantt = lazy(
  () => import("./pages/travel/SettlementGantt"),
);
// Q9  travel WhatsApp dispatch log (Wati transport). Read-only list of the
// WhatsAppMessage rows backend/services/watiClient.js persists (OTPs,
// reminders, itinerary shares, boarding-pass deliveries). Consumes the
// existing tenant-scoped GET /api/whatsapp/messages  no new backend
// surface. Travel-only; the wellness/generic WhatsApp surfaces are separate.
const TravelWhatsAppLog = lazy(() => import("./pages/travel/WhatsAppLog"));
// Q9  travel 2-way WhatsApp chat (Wati). Clone of the wellness agent inbox
// with sends routed via POST /api/travel/whatsapp/send (watiClient) and
// inbound delivered by the Wati webhook through the same socket events.
// The wellness page + its Meta Cloud transport are untouched.
const TravelWhatsAppChat = lazy(() => import("./pages/travel/WhatsAppChat"));
// Q9  read-only Wati template library (templates are authored/approved in
// the Wati dashboard). Target of the chat sub-components' templatesPath.
const TravelWhatsAppTemplates = lazy(
  () => import("./pages/travel/WhatsAppTemplates"),
);
// #905 slice 3 frontend consumer  TravelCommissionProfile CRUD admin.
// Consumes /api/travel/commission-profiles (backend slice 2 b5042743). GET
// is verifyToken-only (any role can view); POST/PUT gated to ADMIN+MANAGER
// and DELETE gated to ADMIN  mirrored client-side via canWrite + Delete
// button gates inside the page. Shipped page commit 6c2805f9.
const TravelCommissionProfilesAdmin = lazy(
  () => import("./pages/travel/CommissionProfilesAdmin"),
);
const TravelReligiousPackets = lazy(
  () => import("./pages/travel/ReligiousPackets"),
);
// Unified itinerary workspace — replaces the old ItineraryDetail (money /
// status) + ItineraryEditor (days / map) two-page split, which forced an
// operator to switch routes to give one item both a day and a price.
const TravelItineraryWorkspace = lazy(
  () => import("./pages/travel/ItineraryWorkspace"),
);

// /travel/itineraries/:id/edit used to be the standalone day planner. That
// surface is now the workspace's Plan tab, so the old path just forwards.
function ItineraryEditRedirect() {
  const { id } = useParams();
  return <Navigate to={`/travel/itineraries/${id}`} replace />;
}
const TravelLeadDetail = lazy(() => import("./pages/travel/LeadDetail"));
// Arc 2 #904 slice  InboundLeads admin page (STUB consumer). Operator-facing
// list of inbound leads ingested via POST /api/travel/inbound/leads/:channel
// (slice 1 webhook scaffold 8b562b0b + slice 4 HMAC/spam verification
// 5bd46b2e). The dedicated GET listing endpoint is deferred to a future
// slice  page currently fetches /api/contacts?limit=100 and filters
// client-side for `source.startsWith('inbound:')`. Convert-to-Lead button
// hands off to /leads/:contactId. Shipped page commit 56f549f7.
const TravelInboundLeads = lazy(() => import("./pages/travel/InboundLeads"));
// Phase 3 Visa Sure scaffolding (cluster B3)  placeholder shells only.
// Real implementation gated on product calls in docs/PRD_VISA_SURE_PHASE_3.md 5 + 9.
const TravelVisaDashboard = lazy(() => import("./pages/travel/visa/Dashboard"));
const TravelVisaApplications = lazy(
  () => import("./pages/travel/visa/Applications"),
);
const TravelVisaChecklists = lazy(
  () => import("./pages/travel/visa/Checklists"),
);
const TravelVisaAdvisorDashboard = lazy(
  () => import("./pages/travel/visa/AdvisorDashboard"),
);
const TravelVisaReports = lazy(() => import("./pages/travel/visa/Reports"));
// Phase 3 Visa Sure embassy-rules admin (tick #178, consumes /api/embassy-rules
// from backend commit 05587ac7). ADMIN-only mutation gate; route wrapped in
// RoleGuard allow=["ADMIN"] mirroring backend POST/PUT/DELETE RBAC.
const TravelVisaEmbassyRulesAdmin = lazy(
  () => import("./pages/travel/visa/EmbassyRulesAdmin"),
);
// G107  Visa Sure rejection-recovery program admin (PRD_VISA_SURE_PHASE_3 FR-7).
const TravelVisaRecoveryProgram = lazy(
  () => import("./pages/travel/visa/RecoveryProgram"),
);
// Phase 1 TMC curriculum-mappings admin (tick #181, consumes /api/travel-curriculum
// from backend commit 6d5919a8  tick #180). ADMIN-only mutation gate;
// route wrapped in RoleGuard allow=["ADMIN"] mirroring backend
// POST/PUT/DELETE RBAC. School-trip pitch-deck mappings (curriculum
// grade  subject ?? ? destination) consumed by the diagnostic engine.
const TravelCurriculumAdmin = lazy(
  () => import("./pages/travel/CurriculumAdmin"),
);
// TMC school term calendar admin  term/holiday/exam windows for trip scheduling.
const TravelSchoolTermCalendar = lazy(
  () => import("./pages/travel/SchoolTermCalendar"),
);
// Brochure Engine  wraps the vendored agentic-orchcrm engine. Page
// consumes /api/travel/brochures/* (POST runs, GET runs/:id, SSE stream,
// list / archive). Gated by marketing.read in the sidebar + per-route.
const TravelBrochureEngine = lazy(
  () => import("./pages/travel/BrochureEngine"),
);
// Phase 2 Travel Stall operator landing (TS21)  scaffold shell.
const TravelStallDashboard = lazy(
  () => import("./pages/travel/TravelStallDashboard"),
);
// Wellness vertical
const WellnessOwnerDashboard = lazy(
  () => import("./pages/wellness/OwnerDashboard"),
);
const WellnessRecommendations = lazy(
  () => import("./pages/wellness/Recommendations"),
);
const WellnessPatients = lazy(() => import("./pages/wellness/Patients"));
const WellnessPatientDetail = lazy(
  () => import("./pages/wellness/PatientDetail"),
);
const WellnessServices = lazy(() => import("./pages/wellness/Services"));
const WellnessPackages = lazy(() => import("./pages/wellness/Packages"));
const WellnessLocations = lazy(() => import("./pages/wellness/Locations"));
const WellnessMemberships = lazy(() => import("./pages/wellness/Memberships"));
// Unified CSV import / export hub  single dropdown picks the entity then
// delegates to the existing CsvImportExportToolbar component.
const DataImportExport = lazy(() => import("./pages/DataImportExport"));
// Wave 7 Agent A  ServiceCategory + Drug catalogue (PRD Gap 10 #1 + #2)
const WellnessServiceCategories = lazy(
  () => import("./pages/wellness/ServiceCategories"),
);
const WellnessDrugs = lazy(() => import("./pages/wellness/Drugs"));
// Wave 11 Agent FF  Wallet + Gift Cards + Coupons + Cashback rules
// (4 admin/manager-gated pages under /wellness/*  see RoleGuard wrap below).
const WellnessWallet = lazy(() => import("./pages/wellness/Wallet"));
const WellnessGiftCards = lazy(() => import("./pages/wellness/GiftCards"));
const WellnessBuyGiftCards = lazy(
  () => import("./pages/wellness/BuyGiftCards"),
);
// Customer-facing transaction history  surfaced in the sidebar only for
// customer-tier roles (USER / CUSTOMER) via the `customerOnly` catalog flag.
const WellnessMyTransactions = lazy(
  () => import("./pages/wellness/MyTransactions"),
);
const WellnessCoupons = lazy(() => import("./pages/wellness/Coupons"));
const WellnessCashbackRules = lazy(
  () => import("./pages/wellness/CashbackRules"),
);
// Marketing QR Generator  create downloadable QR codes for clinic public pages/offers.
const WellnessQRGenerator = lazy(() => import("./pages/wellness/QRGenerator"));
const WellnessEventsHistory = lazy(
  () => import("./pages/wellness/EventsHistory"),
);
const WellnessCalendar = lazy(() => import("./pages/wellness/Calendar"));
const WellnessBookAppointment = lazy(
  () => import("./pages/wellness/BookAppointment"),
);
const WellnessAppointments = lazy(
  () => import("./pages/wellness/Appointments"),
);
const WellnessCallHistory = lazy(
  () => import("./pages/wellness/CallHistory"),
);
const WellnessMyAppointments = lazy(
  () => import("./pages/wellness/MyAppointments"),
);
const WellnessMyBookings = lazy(() => import("./pages/wellness/MyBookings"));
const WellnessMyPackages = lazy(() => import("./pages/wellness/MyPackages"));
const WellnessReports = lazy(() => import("./pages/wellness/Reports"));
const WellnessVisits = lazy(() => import("./pages/wellness/Visits"));
const WellnessPrescriptions = lazy(
  () => import("./pages/wellness/Prescriptions"),
);
// Staff-authed self-view of own Rx  granted via `my_prescriptions.read`.
// Companion to the patient portal's prescriptions tab for staff users who
// are ALSO patients at this clinic.
const WellnessMyPrescriptions = lazy(
  () => import("./pages/wellness/MyPrescriptions"),
);
// Prescription renewal / medicine requests raised by patients from the
// Android app — the clinic-side queue (gated on prescription_requests.read).
const WellnessPrescriptionRequests = lazy(
  () => import("./pages/wellness/PrescriptionRequests"),
);
// Patient-side counterpart — the surface a CUSTOMER role's
// `my_prescription_requests.read` grant unlocks. Without it that grant has no
// page behind it and the customer's sidebar stays empty.
const WellnessMyPrescriptionRequests = lazy(
  () => import("./pages/wellness/MyPrescriptionRequests"),
);
const WellnessPublicBooking = lazy(
  () => import("./pages/wellness/PublicBooking"),
);
const WellnessTelecallerQueue = lazy(
  () => import("./pages/wellness/TelecallerQueue"),
);
const WellnessPatientPortal = lazy(
  () => import("./pages/wellness/PatientPortal"),
);
const WellnessPerLocation = lazy(
  () => import("./pages/wellness/PerLocationDashboard"),
);
const WellnessLoyalty = lazy(() => import("./pages/wellness/Loyalty"));
const WellnessWaitlist = lazy(() => import("./pages/wellness/Waitlist"));
// #305: /wellness/inventory used to render a blank page (no route element).
// Inventory is implemented as a tab inside PatientDetail; this stub explains
// that and links to the patient list.
const WellnessInventory = lazy(() => import("./pages/wellness/Inventory"));
// Wave 11 Agent HH  Inventory backbone admin pages (categories, products, vendors,
// receipts, adjustments, auto-consumption rules). All ADMIN/MANAGER-only.
const WellnessProductCategories = lazy(
  () => import("./pages/wellness/ProductCategories"),
);
const WellnessProducts = lazy(() => import("./pages/wellness/Products"));
const WellnessVendors = lazy(() => import("./pages/wellness/Vendors"));
const WellnessInventoryReceipts = lazy(
  () => import("./pages/wellness/InventoryReceipts"),
);
const WellnessInventoryAdjustments = lazy(
  () => import("./pages/wellness/InventoryAdjustments"),
);
const WellnessAutoConsumptionRules = lazy(
  () => import("./pages/wellness/AutoConsumptionRules"),
);
// Wave 11 Agent GG  Resource availability admin pages (rooms / machines /
// holidays / per-doctor working hours). All ADMIN/MANAGER-only.
const WellnessResources = lazy(() => import("./pages/wellness/Resources"));
const WellnessHolidays = lazy(() => import("./pages/wellness/Holidays"));
const WellnessWorkingHours = lazy(
  () => import("./pages/wellness/WorkingHoursEditor"),
);
// Wave 2 Agent KK - WhatsApp 2-way threads (agent inbox).
const WellnessWhatsAppThreads = lazy(
  () => import("./pages/wellness/WhatsAppThreads"),
);
const WellnessWhatsAppCampaigns = lazy(
  () => import("./pages/wellness/WellnessWhatsAppCampaigns"),
);
const WellnessWhatsAppTemplates = lazy(
  () => import("./pages/wellness/WhatsAppTemplates"),
);
const WellnessWhatsAppAutomation = lazy(
  () => import("./pages/wellness/WhatsAppAutomation"),
);
// Wave 2 Agent JJ  Staff Attendance + Leave Management. Open to all roles
// (everyone needs to clock in/out + manage their own leave); manager+
// surfaces appear inline based on AuthContext.role.
const WellnessAttendance = lazy(() => import("./pages/wellness/Attendance"));
const WellnessLeave = lazy(() => import("./pages/wellness/Leave"));
// Wave 2 Agent II  POS / Cash Register / Shift / Sale MVP UI.
const WellnessPointOfSale = lazy(() => import("./pages/wellness/PointOfSale"));
// Public customer-facing survey page (no admin chrome  see /survey/:id route below)
const SurveyPublic = lazy(() => import("./pages/SurveyPublic"));
// v3.7.17  token-based respondent landing page (the email link target).
// Renders the survey form (legacy NPS/CSAT or new multi-question types)
// and posts answers back to the matching /respond endpoint.
const SurveyRespond = lazy(() => import("./pages/SurveyRespond"));
// Public signer-facing e-signature landing page (the email link target).
// Token-protected, no admin chrome  renders a PDF preview + signature pad.
const SignDocument = lazy(() => import("./pages/SignDocument"));
// Public customer-facing knowledge-base article view (no auth, no admin chrome).
// Replaces the raw-JSON backend response that the KB "View" button used to open.
const KbArticleView = lazy(() => import("./pages/KbArticleView"));
// #341: global catch-all 404. Previously unmapped or wrong-prefix URLs
// (e.g. /loyalty without /wellness/) rendered a blank <main> with HTTP 200
// because the SPA layout served but nothing inside it matched.
const NotFound = lazy(() => import("./pages/NotFound"));

// The contexts live in ./appContexts so that editing this file cannot hand
// mounted children a fresh context object — see the note there. Re-exported
// here because ~230 modules import them from '../App'.
export { AuthContext, ThemeContext } from "./appContexts";
import { AuthContext, ThemeContext } from "./appContexts";

// Issue #207/#214/#216: wellness staff carry RBAC role=USER + an orthogonal
// `wellnessRole` (doctor/professional/telecaller/helper/stylist). The Owner
// Dashboard at /wellness exposes org-wide P&L (?12L) and is for ADMIN/MANAGER
// only  clinical and operational staff need their own landing page so they
// don't see financial KPIs they shouldn't see. Login.jsx routes correctly on
// fresh login; this helper covers refresh / `/` / GenericOnly bounces where
// the URL would otherwise resolve to /wellness Owner Dashboard for everyone.
function wellnessLandingFor(user) {
  if (!user) return "/home";
  if (user.role === "ADMIN" || user.role === "MANAGER") return "/wellness";
  switch (user.wellnessRole) {
    case "owner":
    case "manager":
    case "admin":
      return "/wellness";
    default:
      // Everyone else (doctor / professional / telecaller / helper /
      // plain users) lands on the role-aware /home widget dashboard.
      // /home renders only the widgets and quick-actions the user has
      // permission for, so it's always the right starting surface even
      // when the user has zero wellness clinical permissions.
      return "/home";
  }
}

// Per-role landingPath (configured by admin via Roles & Permissions) wins
// over the vertical-default heuristic. Lets a new role become a config
// change rather than a code edit in this file. Exported helper so the
// GenericOnly / WellnessOwnerOnly guards use a single source of truth.
//
// EXCEPTION: a configured value of "/dashboard" is the system-wide ADMIN
// default (and the implicit fallback for any role missing an explicit
// landingPath). For non-generic verticals (wellness, travel) that's wrong
//  those verticals have their own home surfaces, not the Enterprise
// Overview. We override the generic default; any explicitly-customised
// non-default path (e.g. /home, /wellness/calendar, /travel/leads) still
// wins.
function landingFor(user, tenant) {
  const configured =
    user?.landingPath || user?.primaryRole?.landingPath || null;
  const isGenericDefault = !configured || configured === "/dashboard";
  if (isGenericDefault) {
    if (tenant?.vertical === "wellness") return wellnessLandingFor(user);
    if (tenant?.vertical === "travel") return "/travel";
    return "/dashboard";
  }
  return configured;
}

// Honour the marketing-site `?next=` handoff when an already-authenticated
// user hits /login or /customer/register (the route guards normally bounce
// them to their landing page, which loses the handoff context). Only
// accepts in-app paths so a hostile `?next=https://evil.com/phish` falls
// back to the supplied default.
function landingWithHandoff(fallback) {
  try {
    const next = new URLSearchParams(window.location.search).get("next");
    if (next && next.startsWith("/") && !next.startsWith("//")) {
      return decodeURIComponent(next);
    }
  } catch (_e) {
    /* fall through */
  }
  return fallback;
}

// Detect whether the URL carries marketing-site handoff params. When yes,
// /customer/register should ALWAYS render its form  even if there's an
// existing session  because the user explicitly came in to create a new
// customer account (often distinct from whatever stale admin/staff session
// happens to be lingering in their browser).
function hasMarketingHandoff() {
  try {
    const p = new URLSearchParams(window.location.search);
    return !!(p.get("tenantSlug") && p.get("next")) || p.get("tmcRole") === "TEACHER";
  } catch (_e) {
    return false;
  }
}

// The Modern Classroom is a login-only entry point. Keep this host check in
// sync with the branded host list in frontend/index.html.
function isTmcHost() {
  return ["app.themodernclassroom.in", "tmc.localhost"].includes(
    window.location.hostname.toLowerCase(),
  );
}

// Route guard: bounces wellness tenants away from generic-CRM-only pages.
// The generic Enterprise Overview, deal pipeline, forecasting, etc. don't apply
// to a clinic  wellness has its own /wellness Owner Dashboard. Without this
// guard, typing /dashboard in the URL bar (or following a stale bookmark) would
// surface "Pipeline Analytics" + "Recent Deals" panels that confuse the user.
// #207/#214: route to a role-aware wellness landing rather than the org-wide
// Owner Dashboard so doctors / telecallers / helpers don't see ?12L P&L.
function GenericOnly({ children }) {
  const { tenant, user } = useContext(AuthContext);
  if (tenant?.vertical === "wellness") {
    return <Navigate to={landingFor(user, tenant)} replace />;
  }
  if (tenant?.vertical === "travel") {
    return <Navigate to="/travel/pipeline" replace />;
  }
  return children;
}

function GenericPermissionOrLegacyRole({ path, allow, message, children }) {
  const { tenant } = useContext(AuthContext);
  if (!tenant?.vertical || tenant.vertical === "generic") {
    return (
      <GenericAccessGuard path={path} message={message}>
        {children}
      </GenericAccessGuard>
    );
  }
  return <RoleGuard allow={allow} message={message}>{children}</RoleGuard>;
}

function GenericOrWellnessOnly({ children }) {
  const { tenant, user } = useContext(AuthContext);
  if (tenant?.vertical === "travel") {
    return <Navigate to={landingFor(user, tenant)} replace />;
  }
  return children;
}

// Converted Leads is a legacy cross-contact status queue. Wellness tenants
// manage lead progression through the clinic-specific stages on lead detail.
// Keep this route available to Generic and Travel tenants without exposing it
// to Wellness users by direct URL.
function NonWellnessOnly({ children }) {
  const { tenant, user } = useContext(AuthContext);
  if (tenant?.vertical === "wellness") {
    const target = landingFor(user, tenant);
    const targetIsRemovedPage =
      target === "/converted-leads" || target.startsWith("/converted-leads?");
    return (
      <Navigate
        to={targetIsRemovedPage ? wellnessLandingFor(user) : target}
        replace
      />
    );
  }
  return children;
}

// Lead Routing is intentionally disabled for Generic CRM only. The component,
// backend routes, and non-generic behavior remain intact so this does not alter
// Callified's independent "Assigning Staff" configuration.
function NonGenericLeadRoutingOnly({ children }) {
  const { tenant, user } = useContext(AuthContext);
  if (!tenant?.vertical || tenant.vertical === "generic") {
    return <Navigate to={landingFor(user, tenant)} replace />;
  }
  return children;
}

// Estimates is intentionally disabled for Generic CRM only. Keep the page and
// its non-generic behavior intact so it can be re-enabled without restoring
// deleted implementation.
function NonGenericEstimatesOnly({ children }) {
  const { tenant, user } = useContext(AuthContext);
  if (!tenant?.vertical || tenant.vertical === "generic") {
    return <Navigate to={landingFor(user, tenant)} replace />;
  }
  return children;
}

// #325: mirror of GenericOnly for the wellness vertical. Generic CRM tenants
// (e.g. admin@globussoft.com on the Default Org) were able to navigate to
// /wellness URLs even though wellness is a separate tenant  the pages would
// load but show empty/cross-tenant data. Bounce them to the generic dashboard.
// A stricter RBAC check at the API level still applies; this guard is just to
// stop the URL bar from rendering a misleading wellness UI on non-wellness
// tenants.
function WellnessOnly({ children }) {
  const { user, tenant } = useContext(AuthContext);
  if (tenant && tenant.vertical !== "wellness") {
    return <Navigate to={landingFor(user, tenant)} replace />;
  }
  return children;
}

// Guard for pages that belong to the travel vertical only. Generic CRM and
// wellness tenants should be bounced away so landing pages never appear in
// non-travel search, sidebar, or direct-URL access.
function TravelOnly({ children }) {
  const { user, tenant } = useContext(AuthContext);
  if (tenant && tenant.vertical !== "travel") {
    return <Navigate to={landingFor(user, tenant)} replace />;
  }
  return children;
}

// Tally is a travel-only accounting surface and must also honor the
// tenant's dedicated RBAC grant on bookmarked/direct URLs.
function TravelTallyOnly({ children }) {
  return (
    <TravelOnly>
      <RoleGuard
        requiredPermission={{ module: "tally", action: "read" }}
        feature="Tally accounting"
      >
        <TallyCompanySetupGate>{children}</TallyCompanySetupGate>
      </RoleGuard>
    </TravelOnly>
  );
}

function TallyCompanySetupGate({ children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true, configured: false });
  const isHome = location.pathname === "/travel/tally";
  const isSetup = location.pathname === "/travel/tally/company-setup";

  useEffect(() => {
    if (isHome || isSetup) {
      setState({ loading: false, configured: true });
      return undefined;
    }
    let cancelled = false;
    setState((current) => ({ ...current, loading: true }));
    fetchApi("/api/travel/tally/master-details", { silent: true })
      .then((data) => {
        if (cancelled) return;
        const details = data?.masterDetails || {};
        setState({ loading: false, configured: Boolean(details.companyName && details.state && details.financialYear && details.financialYearTo && details.booksBeginningFrom) });
      })
      .catch(() => { if (!cancelled) setState({ loading: false, configured: false }); });
    return () => { cancelled = true; };
  }, [isHome, isSetup, location.pathname]);

  if (isHome || isSetup) return children;
  if (state.loading) return <main style={{ padding: 24 }}><p>Checking Company Setup…</p></main>;
  if (!state.configured) return (
    <main className="tally-setup-gate">
      <section className="tally-setup-card" aria-labelledby="tally-setup-title">
        <div className="tally-setup-icon" aria-hidden="true">₹</div>
        <div className="tally-setup-content">
          <span className="tally-setup-eyebrow">Tally workspace</span>
          <h1 id="tally-setup-title">Company Setup Required</h1>
          <p>Please save your Tally company details before opening this page.</p>
          <button className="btn-primary tally-setup-action" type="button" onClick={() => navigate("/travel/tally/company-setup")}>
            Open Company Setup
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </section>
    </main>
  );
  return children;
}

// Back-compat redirect: older notifications linked to /travel/quotes/:id (which
// never had a route ?? ? 404). Send those to the Quote Builder for that quote so
// already-sent notifications resolve correctly without a DB backfill.
function QuoteIdRedirect() {
  const { id } = useParams();
  return <Navigate to={`/travel/quotes/builder/${id}`} replace />;
}

// /home remains the role-aware widget landing for non-generic verticals.
// Generic CRM uses one /dashboard route for every role, so stale /home links
// are redirected there. Vertical admins still use their primary dashboard.
function HomeForNonAdmin({ children }) {
  const { user, tenant } = useContext(AuthContext);
  if (tenant?.vertical === "generic") {
    return <Navigate to="/dashboard" replace />;
  }
  if (user?.role === "ADMIN") {
    const target = tenant?.vertical === "wellness" ? "/wellness" : "/dashboard";
    return <Navigate to={target} replace />;
  }
  return children;
}

// #303: bare /calendar used to render a blank <main> because the route table
// had no entry for it. Wellness tenants are bounced to their themed calendar
// (/wellness/calendar); generic tenants land on /calendar-sync which is the
// closest analog (Google/Outlook calendar binding management).
//
// Patient-experience separation (Path B): a CUSTOMER user (the patient
// cohort) lands on /wellness/my-bookings instead of the operational
// Calendar, which is reserved for Admin / Reception / Practitioners.
function CalendarRedirect() {
  const { tenant, user } = useContext(AuthContext);
  if (tenant?.vertical === "wellness") {
    if (user?.role === "CUSTOMER") {
      return <Navigate to="/wellness/my-bookings" replace />;
    }
    return <Navigate to="/wellness/calendar" replace />;
  }
  return <Navigate to="/calendar-sync" replace />;
}

function LeadsRouteLayout() {
  const location = useLocation();
  const isLeadDetailRoute = location.pathname.startsWith("/leads/");
  // Keep one Leads instance mounted across drawer/full-page profile
  // transitions. Recreating the list on the way back makes its initial page
  // (page one) win over the page that opened the profile. The list is hidden
  // while a standalone profile is active, but its pagination, filters, and
  // loaded rows remain alive and are revealed when the profile closes.
  const hideListBehindProfile = isLeadDetailRoute && (
    Boolean(location.state?.openFullPage)
    || !location.state?.leadsListState
  );

  return (
    <RoleGuard
      requiredPermission={{ module: "leads", action: "read" }}
      feature="Leads"
    >
      <div hidden={hideListBehindProfile}>
        <Leads />
      </div>
      <Outlet />
    </RoleGuard>
  );
}

export default function App() {
  useEffect(() => {
    applyDomainBranding();
  }, []);
  // #116: persist user across reloads. Pre-fix, user started as null on every
  // page load (token + tenant were restored, but not user), so the header showed
  // "User" / "?" even though login had succeeded.
  const [user, setUser] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("user") || "null");
    } catch {
      return null;
    }
  });
  const [tenant, setTenant] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("tenant") || "null");
    } catch {
      return null;
    }
  });
  // #343 [SECURITY]: token no longer lives in localStorage. It's held in
  // memory inside utils/api.js with sessionStorage as the rehydrate source on
  // hard refresh, so it doesn't survive a browser restart and isn't readable
  // from a stolen disk image. We do a one-time migration of any legacy
  // localStorage token from a pre-fix build so users don't get punted to
  // /login on first deploy. The XSS-can-still-read-it caveat is documented
  // in utils/api.js  the real fix is httpOnly cookies (TODOS.md wishlist).
  const [token, setTokenState] = useState(() => {
    let initial = getAuthToken();
    if (!initial) {
      try {
        const legacy = localStorage.getItem("token");
        if (legacy) {
          initial = legacy;
          setAuthToken(legacy);
          localStorage.removeItem("token");
        }
      } catch {
        /* ignore */
      }
    }
    return initial || null;
  });
  // setToken accepts an optional `opts` object  currently only `remember`,
  // which the Login form passes from its "Keep me signed in" checkbox. When
  // set, the token is mirrored to localStorage so deep links opened in new
  // tabs can rehydrate without forcing a re-login. See utils/api.js for the
  // security trade-off.
  const setToken = (next, opts) => {
    // Permissions are cached by bearer token. Clear them at every auth
    // boundary so a new session always fetches its own sidebar grants.
    invalidatePermissionCache();
    setAuthToken(next, opts);
    setTokenState(next || null);
  };
  // #347: gate initial mount until we've finished rehydrating the token
  // from sessionStorage. Without this, child pages fire fetches in their
  // own useEffect before AuthContext finishes mounting, racing the token
  // and getting 403s. We render a splash until `loading` flips false on
  // first effect tick (synchronous-after-mount).
  const [loading, setLoading] = useState(true);
  const [theme, setThemeState] = useState(() => {
    const stored = readPersistedTheme();
    if (stored) return stored;
    if (
      typeof window !== "undefined" &&
      !token &&
      shouldDefaultPublicThemeToLight(window.location.pathname)
    ) {
      return "light";
    }
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  });
  const themeRef = useRef(theme);
  const [subscription, setSubscription] = useState(null);
  const [daysRemaining, setDaysRemaining] = useState(null);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    // Token storage is owned by setAuthToken/clearAuthToken in utils/api.js
    // (in-memory + sessionStorage). Nothing to mirror to localStorage anymore.
    if (!token) {
      // Defensive: if some legacy code path nulled `token` directly via
      // setTokenState, make sure the api-side state is in sync.
      clearAuthToken();
    }
  }, [token]);

  const saveThemePreference = useCallback(
    async (nextTheme) => {
      const authToken = getAuthToken();
      if (!authToken) return;
      try {
        await fetch("/api/user/theme", {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ theme: nextTheme }),
        });
      } catch {
        /* best-effort background sync */
      }
    },
    [],
  );

  const setTheme = useCallback(
    (nextTheme) => {
      if (!VALID_THEME_VALUES.has(nextTheme)) return;
      setThemeState(nextTheme);
      void saveThemePreference(nextTheme);
    },
    [saveThemePreference],
  );

  // #347 + #1284: gate initial mount until we've finished rehydrating the
  // token from sessionStorage AND validated it against the server. Without
  // this gate, child pages fire fetches in their own useEffect before AuthContext
  // finishes mounting, racing the token and getting 403s. A stale localStorage
  // user/tenant (e.g. from a previous account) can also diverge from the token
  // in memory/sessionStorage; validating /api/auth/me on mount syncs the
  // AuthContext to the actual authenticated identity before any vertical route
  // guards render.
  useEffect(() => {
    let cancelled = false;

    async function validateSession() {
      if (!token) {
        if (!cancelled) {
          // No token means no authenticated session  clear any stale identity
          // from localStorage so the UI can't show a user from a previous
          // account while the route table routes an unauthenticated visitor.
          setUser(null);
          setTenant(null);
          setLoading(false);
          markAuthReady();
        }
        return;
      }

      try {
        const res = await fetch("/api/auth/me", {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (res.ok) {
          const profile = await res.json();
          if (!cancelled) {
            setUser(profile);
            if (profile.tenant) {
              localStorage.setItem("tenant", JSON.stringify(profile.tenant));
              setTenant(profile.tenant);
            }
            setTheme(resolveThemePreference(themeRef.current, profile?.themePreference));
          }
        } else if (res.status === 401 || res.status === 403) {
          // The token is expired, revoked, or for the wrong tenant/vertical.
          // Wipe the session so the user is not trapped with a UI that shows
          // one identity while the API rejects requests as another. The route
          // table will naturally redirect to /login.
          throw new Error("Session invalid");
        }
        // For other server errors (5xx, network blips), keep the existing
        // localStorage user/tenant so a transient backend issue does not log
        // the user out. The next successful /api call will surface the error.
      } catch (err) {
        if (!cancelled) {
          invalidatePermissionCache();
          clearAuthToken();
          setUser(null);
          setTenant(null);
          setTokenState(null);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          markAuthReady();
        }
      }
    }

    validateSession();
    return () => {
      cancelled = true;
    };
  }, [token, setTheme]);

  useEffect(() => {
    if (user) {
      localStorage.setItem("user", JSON.stringify(user));
    } else {
      localStorage.removeItem("user");
    }
  }, [user]);

  useEffect(() => {
    if (tenant) {
      localStorage.setItem("tenant", JSON.stringify(tenant));
    } else {
      localStorage.removeItem("tenant");
    }
  }, [tenant]);

  useEffect(() => {
    const onTenantStorage = (event) => {
      if (event.key !== "tenant" || !event.newValue) return;
      let updated;
      try { updated = JSON.parse(event.newValue); } catch { return; }
      setTenant((current) => current?.vertical === "generic" && updated?.id === current.id &&
        updated.timezone && current.timezone !== updated.timezone
        ? { ...current, timezone: updated.timezone }
        : current);
    };
    window.addEventListener("storage", onTenantStorage);
    return () => window.removeEventListener("storage", onTenantStorage);
  }, []);

  // Admins receive billing details; other staff need only workspace access.
  useEffect(() => {
    if (token && user) {
      const fetchSubscriptionStatus = async () => {
        try {
          const endpoint = user.role === 'ADMIN' ? '/api/subscriptions/status' : '/api/subscriptions/access';
          const data = await fetch(endpoint, {
            headers: { Authorization: `Bearer ${token}` },
          }).then((res) => res.json());
          setSubscription(data);
          setDaysRemaining(data.daysRemaining || 0);
        } catch (err) {
          console.error("[Subscription] Fetch status error:", err);
        }
      };
      fetchSubscriptionStatus();
    }
  }, [token, user?.role]);

  useEffect(() => {
    let effectiveTheme = theme;
    if (theme === "system") {
      effectiveTheme = window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
    }
    document.documentElement.setAttribute("data-theme", effectiveTheme);
    try {
      sessionStorage.setItem(THEME_STORAGE_KEY, theme);
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      /* ignore storage write failures */
    }
  }, [theme]);

  useEffect(() => {
    if (theme !== "system") return;
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = (e) => {
      const effectiveTheme = e.matches ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", effectiveTheme);
    };
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, [theme]);

  // Apply vertical-specific theme overrides (e.g. wellness gets Dr. Haror palette)
  useEffect(() => {
    const v = tenant?.vertical || "generic";
    document.documentElement.setAttribute("data-vertical", v);
    document.body.setAttribute("data-vertical", v);
  }, [tenant]);

  // Inject the tenant theme color into shared accent consumers. Generic CRM
  // also mirrors it to --primary-color so selected states and focus treatments
  // follow branding; Wellness and Travel keep their vertical primary palettes.
  // tenant.brandColor remains untouched  it drives sidebar section labels only.
  // When cleared, removes the inline custom properties so the vertical CSS
  // defaults take back over with no residual stale values.
  useEffect(() => {
    const raw = tenant?.themeColor || "";
    const vertical = tenant?.vertical || "generic";
    const valid = /^#[0-9a-fA-F]{6}$/.test(raw);
    // Inject onto document.body  body carries data-vertical="wellness", so
    // inline styles here beat the [data-vertical="wellness"] CSS class rules
    // (same element: inline > class in the cascade, no specificity fight).
    const el = document.body;
    if (valid) {
      const r = parseInt(raw.slice(1, 3), 16);
      const g = parseInt(raw.slice(3, 5), 16);
      const b = parseInt(raw.slice(5, 7), 16);
      const darken = (c) =>
        Math.round(c * 0.88)
          .toString(16)
          .padStart(2, "0");
      const hoverHex = `#${darken(r)}${darken(g)}${darken(b)}`;
      const glowRgba = `rgba(${r},${g},${b},0.35)`;
      const subtleBg = `rgba(${r},${g},${b},0.06)`;
      const subtleBg3 = `rgba(${r},${g},${b},0.12)`;

      // --accent-color drives buttons, active highlights, links, focus rings.
      // --sidebar-bg / --sidebar-bg-deep / --accent-bg follow the theme color
      // so the sidebar and tenant chip update together with buttons.
      el.style.setProperty("--accent-color", raw);
      // Generic pages also use --primary-color for selected states and focus
      // treatments. Keep that token tied to the tenant brand instead of its
      // static stylesheet default. Wellness and Travel retain their own
      // vertical-specific primary palettes.
      if (vertical === "generic") {
        el.style.setProperty("--primary-color", raw);
        el.style.setProperty("--primary-hover", hoverHex);
      } else {
        el.style.removeProperty("--primary-color");
        el.style.removeProperty("--primary-hover");
      }
      el.style.setProperty("--accent-hover", hoverHex);
      el.style.setProperty("--accent-glow", glowRgba);
      el.style.setProperty("--subtle-bg", subtleBg);
      el.style.setProperty("--subtle-bg-3", subtleBg3);

      // Sidebar / chip background: use the theme color directly.
      // --sidebar-bg-deep is a 15%-darkened variant for the gradient.
      const deepR = Math.round(r * 0.85);
      const deepG = Math.round(g * 0.85);
      const deepB = Math.round(b * 0.85);
      const toHex = (c) => c.toString(16).padStart(2, "0");
      const sidebarDeep = `#${toHex(deepR)}${toHex(deepG)}${toHex(deepB)}`;
      el.style.setProperty("--sidebar-bg", raw);
      el.style.setProperty("--sidebar-bg-deep", sidebarDeep);
      el.style.setProperty("--accent-bg", raw);

      // Ensure text on the colored sidebar is always readable:
      // use white for dark backgrounds, dark charcoal for light ones.
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const accentText = luminance < 160 ? "#F5F1E8" : "#1F2220";
      el.style.setProperty("--accent-text", accentText);

      // Derive a warm peach tint for the button gradient start: blend the
      // chosen color 40% toward white so it reads as a lighter warm variant.
      const peachR = Math.round(r + (255 - r) * 0.4);
      const peachG = Math.round(g + (255 - g) * 0.4);
      const peachB = Math.round(b + (255 - b) * 0.4);
      el.style.setProperty(
        "--accent-peach",
        `#${toHex(peachR)}${toHex(peachG)}${toHex(peachB)}`,
      );
      el.style.setProperty(
        "--accent-peach-hover",
        `#${darken(peachR)}${darken(peachG)}${darken(peachB)}`,
      );
    } else {
      el.style.removeProperty("--accent-color");
      el.style.removeProperty("--primary-color");
      el.style.removeProperty("--primary-hover");
      el.style.removeProperty("--accent-hover");
      el.style.removeProperty("--accent-glow");
      el.style.removeProperty("--subtle-bg");
      el.style.removeProperty("--subtle-bg-3");
      el.style.removeProperty("--sidebar-bg");
      el.style.removeProperty("--sidebar-bg-deep");
      el.style.removeProperty("--accent-bg");
      el.style.removeProperty("--accent-text");
      el.style.removeProperty("--accent-peach");
      el.style.removeProperty("--accent-peach-hover");
    }
  }, [tenant?.themeColor, tenant?.vertical]);

  // Theme toggle. Uses the View Transitions API in browsers that support it
  // (Chrome/Edge 111+, Safari 18+) so the swap is a GPU-composited crossfade
  // instead of a sharp snap. The browser captures the page as a screenshot,
  // applies the new theme synchronously inside the callback, then fades the
  // old screenshot out over the new state  entirely on the compositor, no
  // main-thread work. flushSync forces React to commit the setState before
  // the callback returns, otherwise the API would crossfade the OLD state
  // with itself (the React update would land after the screenshot was
  // taken). Browsers without the API fall through to a plain setState,
  // which is now an instant snap (no desync since body's stranded
  // transition was removed in index.css).
  const toggleTheme = () => {
    const advance = () =>
      setTheme(
        theme === "light" ? "dark" : theme === "dark" ? "system" : "light",
      );
    if (typeof document.startViewTransition === "function") {
      document.startViewTransition(() => {
        flushSync(advance);
      });
    } else {
      advance();
    }
  };

  // #529 / #530: stable callback reference. Prior shape created a new fn
  // on every App render, which (combined with the inline AuthContext
  // value object below) made every consumer's useEffect re-run on every
  // App render  Sidebar's count-fetcher fired a flurry of duplicate HTTP
  // calls + a fresh socket on each cycle. Hoisted ABOVE the `loading`
  // early-return so the hook count stays consistent across renders
  // (rules-of-hooks).
  const loginWithToken = useCallback(async (tokenArg, tenantArg) => {
    // #343 [SECURITY] follow-up: setToken routes the token through
    // setAuthToken (utils/api.js) which puts it in the in-memory holder +
    // sessionStorage. A previous explicit localStorage write of the token key
    // sat here from before the #343 migration and silently re-introduced the
    // XSS-readable credential the migration removed. Deleted; the
    // sessionStorage write inside setToken is the only canonical storage now.
    // Regression-guarded by frontend/src/__tests__/security-token-storage.test.js.
    setToken(tokenArg);
    if (tenantArg) {
      setTenant(tenantArg);
      localStorage.setItem("tenant", JSON.stringify(tenantArg));
      // Set data-vertical synchronously here (not just in the useEffect that
      // fires after re-render) so navigation immediately following login sees
      // the correct attribute  the React state update + useEffect cycle is
      // async and tests / route guards landing on /wellness can otherwise read
      // body[data-vertical="generic"] for one frame.
      const v = tenantArg.vertical || "generic";
      document.documentElement.setAttribute("data-vertical", v);
      document.body.setAttribute("data-vertical", v);
    }
    const res = await fetch("/api/auth/me", {
      headers: { Authorization: `Bearer ${tokenArg}` },
    });
    if (!res.ok) {
      setToken(null);
      localStorage.removeItem("token");
      throw new Error("SSO token rejected");
    }
    const profile = await res.json();
    if (profile.tenant) {
      localStorage.setItem("tenant", JSON.stringify(profile.tenant));
      setTenant(profile.tenant);
    }
    setUser(profile);
    localStorage.setItem("user", JSON.stringify(profile));
    setTheme(resolveThemePreference(themeRef.current, profile?.themePreference));
    return profile;
  }, [setTheme]);

  // #529 / #530: memoise the AuthContext value so consumers don't re-render
  // (and re-fire mount effects) on every App render. State setters from
  // useState are stable by React contract; loginWithToken is now a stable
  // useCallback. The remaining inputs (user/token/tenant/loading) are real
  // state  when one genuinely changes, all consumers SHOULD update.
  const authValue = useMemo(
    () => ({
      user,
      setUser,
      token,
      setToken,
      tenant,
      setTenant,
      loading,
      loginWithToken,
      subscription,
    }),
    [user, token, tenant, loading, loginWithToken, subscription],
  );

  // #347: while AuthContext is still rehydrating the token from sessionStorage
  // we render a single splash. Pages mount their own fetches in useEffect, and
  // before this gate they raced the token and 403'd. Since `loading` flips
  // false on the first effect tick (synchronous after mount), this is a one-
  // frame splash on cold-start, invisible in normal nav. Lives BELOW the
  // hooks so the hook count is consistent across renders (rules-of-hooks).
  if (loading) {
    return (
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          height: "100vh",
          color: "var(--text-primary, #888)",
        }}
      >
        Loading...
      </div>
    );
  }

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      <AuthContext.Provider value={authValue}>
        <SearchQueryProvider
          resetKey={`${user?.userId ?? "anonymous"}:${tenant?.id ?? "none"}`}
        >
          <NotifyProvider>
            <ActiveSubBrandProvider>
              <BrowserRouter>
                <ProductTourProvider>
                  <RouteErrorBoundary>
                  <Suspense
                    fallback={
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "center",
                          alignItems: "center",
                          height: "100vh",
                          color: "var(--text-primary)",
                        }}
                      >
                        Loading...
                      </div>
                    }
                  >
                    <Routes>
                    <Route
                      path="/login"
                      element={
                        // Same handoff treatment as /customer/register  when
                        // the marketing-site link is present, let the user
                        // sign in as whoever they actually came in to be (the
                        // pre-filled customer email is rarely the same as the
                        // stale admin/staff session their browser holds).
                        isTmcHost() || !token || hasMarketingHandoff() ? (
                          <Login />
                        ) : (
                          <Navigate
                            to={landingWithHandoff(landingFor(user, tenant))}
                            replace
                          />
                        )
                      }
                    />
                    <Route
                      path="/signup"
                      element={
                        !token ? (
                          <Signup />
                        ) : (
                          <Navigate to={landingFor(user, tenant)} replace />
                        )
                      }
                    />
                    <Route
                      path="/customer/register"
                      element={
                        // Always show the form when the URL carries a marketing
                        // handoff  even if there's an existing session  so
                        // users coming from Dr. Haror's checkout can register a
                        // new customer account regardless of whatever stale
                        // staff/admin session their browser is holding.
                        !token || hasMarketingHandoff() ? (
                          <CustomerRegister />
                        ) : (
                          <Navigate to={landingWithHandoff("/home")} replace />
                        )
                      }
                    />
                    {/* TMC-only registration entry points. These validate the
                      signed teacher/parent context and then hand off to the
                      unchanged shared customer registration form. */}
                    <Route
                      path="/tmc/register/teacher"
                      element={<TmcRegistrationEntry />}
                    />
                    <Route
                      path="/tmc/register/parent"
                      element={<TmcRegistrationEntry />}
                    />
                    <Route
                      path="/tmc/teacher-portal/*"
                      element={<TmcTeacherPortal />}
                    />
                    <Route
                      path="/tmc/parent-portal/*"
                      element={<TmcParentPortal />}
                    />
                    <Route path="/sso/return" element={<SsoReturn />} />
                    <Route path="/reset-password" element={<ResetPassword />} />
                    <Route path="/pricing" element={<Pricing />} />
                    {/* Public status page  no auth (PRD_STATUS_PAGE.md). */}
                    <Route path="/status" element={<StatusPage />} />
                    <Route path="/pickup-plot-selection/:token" element={<GenericPickupPlotSelection />} />
                    <Route
                      path="/payment-success"
                      element={<PaymentSuccess />}
                    />
                    <Route path="/payment-failed" element={<PaymentFailed />} />
                    <Route path="/payout-confirmation" element={<PayoutConfirmation />} />
                    <Route
                      path="/get-started"
                      element={
                        !token ? (
                          <GetStarted />
                        ) : (
                          <Navigate to={landingFor(user, tenant)} replace />
                        )
                      }
                    />
                    <Route
                      path="/register-success"
                      element={<RegisterSuccess />}
                    />
                    <Route
                      path="/terms-and-conditions"
                      element={<LegalPage page="terms-and-conditions" />}
                    />
                    <Route
                      path="/privacy-policy"
                      element={<LegalPage page="privacy-policy" />}
                    />
                    <Route
                      path="/deleted-account-policy"
                      element={<LegalPage page="deleted-account-policy" />}
                    />
                    <Route path="/portal" element={<Portal />} />
                    {/* Super Admin Portal  deliberately outside the regular
                      token/user/tenant auth gating above; it manages its own
                      session via localStorage superAdminToken. */}
                  <Route path="/super-admin/login" element={<SuperAdminLogin />} />
                  <Route path="/super-admin" element={<SuperAdminLayout />}>
                    <Route index element={<Navigate to="/super-admin/cron" replace />} />
                    <Route path="cron" element={<SuperAdminCronMaintenance />} />
                    <Route path="cron-analytics" element={<SuperAdminCronAnalytics />} />
                    <Route path="api-analytics" element={<SuperAdminApiAnalytics />} />
                    {/* AI Subscription & Credit Management  plans catalog must
                      be mounted BEFORE the /:tenantId detail route so Express/
                      React Router doesn't treat "plans" as a tenantId param. */}
                    <Route path="ai-management/plans" element={<SuperAdminAiPlans />} />
                    <Route path="ai-management/api-keys" element={<SuperAdminApiKeyManagement />} />
                    <Route path="ai-management" element={<SuperAdminAiManagement />} />
                    <Route path="ai-management/:tenantId" element={<SuperAdminAiManagement />} />
                    <Route path="tenant-management" element={<SuperAdminTenantManagement />} />
                    <Route path="tenant-management/:tenantId" element={<SuperAdminTenantManagement />} />
                    <Route path="organization-deletion" element={<SuperAdminOrganizationDeletion />} />
                    <Route path="organization-audit-log" element={<SuperAdminOrganizationAuditLog />} />
                    <Route path="role-management" element={<SuperAdminRoleManagement />} />
                    <Route path="page-visibility" element={<SuperAdminPageVisibility />} />
                    <Route path="landing-form" element={<SuperAdminLandingForm />} />
                    <Route path="generic-chat-knowledge" element={<SuperAdminGenericChatKnowledge />} />
                    <Route path="telegram" element={<SuperAdminTelegram />} />
                    <Route path="revenue" element={<SuperAdminRevenue />} />
                  </Route>
                  {/* Travel customer portal — end-user (Contact) login + dashboard
                      + DigiLocker / Aadhaar verification (PRD §4.5 extended).
                      Distinct from /portal (Knowledge Base) + /wellness/portal
                      (wellness patient OTP). Travel-tenant scoped on the
                      backend via requireTravelPortalTenant. */}
                    {/* Wildcard: TravelCustomerPortal handles its own sub-paths
                    {/* Wildcard: TravelCustomerPortal handles its own sub-paths
                      backend via requireTravelPortalTenant. */}
                    {/* Wildcard: TravelCustomerPortal handles its own sub-paths
                      (/login, /bookings, etc.) internally  must stay /* or
                      those sub-routes 404. The more-specific kyc/callback route
                      below still wins via React Router's specificity ranking. */}
                    <Route
                      path="/travel/portal/*"
                      element={<TravelCustomerPortal />}
                    />
                    <Route path="/pay/:token" element={<TravelPaymentPortal />} />
                    <Route path="/pay/trip/:tripId/installment/:installmentId" element={<TravelPaymentPortal />} />
                    {/* Public itinerary share link (no auth). The advisor's
                      "Share link" generates /p/itinerary/:shareToken; the lead
                      reviews the itinerary + pays the 50% advance here without
                      logging in. Backend openPath: /travel/itineraries/public. */}
                    <Route
                      path="/p/itinerary/:shareToken"
                      element={<TripBooking />}
                    />
                    {/* Razorpay standard-checkout callback for itinerary
                      redirect-based payment methods (Netbanking, UPI intent,
                      3DS cards). The modal handler covers non-redirect cards. */}
                    <Route
                      path="/p/itinerary/:shareToken/payment-success"
                      element={<ItineraryPaymentSuccess />}
                    />
                    {/* PRD 3.1 / slice T9  public 12-Q readiness diagnostic. */}
                    <Route path="/p/tmc/readiness" element={<TmcReadiness />} />
                    {/* PRD 3.5 / slice T10  public 10-section readiness report. */}
                    <Route
                      path="/p/tmc/report/:slug"
                      element={<TmcReadinessReport />}
                    />
                    <Route
                      path="/tmc/report/:slug"
                      element={<TmcReadinessReport />}
                    />
                    {/* Public branded diagnostic form + report (Travel CRM v3.9.4). */}
                    <Route
                      path="/diagnostic-form/:tenantSlug/:subBrand"
                      element={<TravelDiagnosticPublicForm />}
                    />
                    {/* Canonical TMC share links use `/tmc/catalogue-form/tmc?tenant=<slug>`;
                        the dynamic route also preserves existing `/:tenantSlug` links. */}
                    <Route
                      path="/tmc/catalogue-form/:tenantSlug"
                      element={<TmcCataloguePublicForm />}
                    />
                    <Route
                      path="/diagnostic-form/:tenantSlug/:subBrand/report/:slug"
                      element={<TravelDiagnosticPublicReport />}
                    />
                    {/* PRD_TRAVEL_QUOTE_BUILDER 3.7 / slice C9  customer-accept landing. */}
                    <Route
                      path="/p/quote/:shareToken"
                      element={<QuoteAcceptLanding />}
                    />
                    {/* Public post-trip review (no auth; token in path). */}
                    <Route path="/p/review/:token" element={<TravelReview />} />
                    {/* Razorpay payment-link callback  shown after customer pays. */}
                    <Route
                      path="/p/payment/success"
                      element={<InvoicePaymentSuccess />}
                    />
                    {/* Public flyer share + iframe-embed viewer (no auth; JWT in ?t=). */}
                    <Route path="/p/flyer/:slug" element={<FlyerView />} />
                    {/* Dynamic /trips entry point. Direct browser loads are
                      served by the backend/Nginx proxy so the public page
                      matches production HTML. The SPA resolver is only a
                      fallback for client-side navigation or local tests. */}
                    {/* Explore public page intentionally disabled. */}
                    {/* <Route path="/explore" element={<ExplorePage />} /> */}
                    <Route path="/trips" element={<TripsResolver />} />
                    <Route path="/trips/:tripRef" element={<TripsShareResolver />} />
                    <Route
                      path="/landing-sites/:tenantId/:slug"
                      element={<LandingSiteResolver vertical="generic" />}
                    />
                    <Route
                      path="/wellness/landing-sites/:tenantId/:slug"
                      element={<LandingSiteResolver vertical="wellness" />}
                    />
                    <Route
                      path="/landing-sites/:slug"
                      element={<LandingSiteResolver />}
                    />
                    {/* React landing page renderer test  accessible during migration
                      for QA to validate React output against HTML renderer.
                      Usage: /test/react-landing-page?id=123 or ?slug=my-slug
                      This route will be removed after migration is complete. */}
                    <Route
                      path="/test/react-landing-page"
                      element={<TestReactLandingPage />}
                    />
                    {/* Parity verification tool  automated regression detection.
                      Usage: /test/parity?id=123 or ?slug=my-slug
                      Compares DOM structure, text, images, links, buttons, forms.
                      This route will be removed after Phase 1 validation. */}
                    <Route
                      path="/test/parity"
                      element={<ParityVerificationTool />}
                    />
                    {/* Phase 2 validation suite  builder round-trip, schema, routes.
                      Usage: /test/phase2
                      Tests: builder workflows, all JSON schemas, route behavior.
                      This route will be removed after Phase 2 validation. */}
                    <Route
                      path="/test/phase2"
                      element={<Phase2ValidationSuite />}
                    />
                    <Route
                      path="/travel/portal/kyc/callback"
                      element={<TravelKycCallback />}
                    />
                    <Route
                      path="/book/:slug"
                      element={<WellnessPublicBooking />}
                    />
                    {/* #208: wellness patient portal lives under /wellness/portal so it
                inherits the wellness theme + namespace. The generic /portal route
                above stays as the Knowledge Base / customer portal for non-wellness
                tenants. /patient-portal kept as a back-compat alias. */}
                    <Route
                      path="/wellness/portal"
                      element={<WellnessPatientPortal />}
                    />
                    <Route
                      path="/wellness/portal/login"
                      element={<WellnessPatientPortal />}
                    />
                    <Route
                      path="/patient-portal"
                      element={<WellnessPatientPortal />}
                    />
                    {/* #184: customer-facing survey landing page from SMS  no auth, no admin chrome */}
                    <Route path="/survey/:id" element={<SurveyPublic />} />
                    <Route path="/expense/:token" element={<PublicExpenseForm />} />
                    {/* v3.7.17  token-based respondent landing page. The
                      Send-Survey email link points here. */}
                    <Route
                      path="/surveys/respond/:token"
                      element={<SurveyRespond />}
                    />
                    <Route path="/sign/:token" element={<SignDocument />} />
                    {/* Public knowledge-base article view (no auth). Replaces the raw
                      backend JSON URL that the KB "View" button used to open. */}
                    <Route
                      path="/kb/:tenantSlug/:slug"
                      element={<KbArticleView />}
                    />
                    {/* Landing page for unauthenticated visitors; authenticated users
                route to their per-role landingPath. The marketing Landing page
                links to /login and /signup in its navbar, hero, and footer. */}
                    <Route
                      path="/"
                      element={
                        isTmcHost() ? (
                          <Navigate to="/login" replace />
                        ) : !token ? (
                          <Landing />
                        ) : (
                          <Navigate to={landingFor(user, tenant)} replace />
                        )
                      }
                    />
                    <Route
                      path="/*"
                      element={token ? <SubscriptionGate><GenericAccessGuard><Layout /></GenericAccessGuard></SubscriptionGate> : <Navigate to="/login" />}
                    >
                      <Route
                        path="dashboard"
                        element={
                          <GenericOnly>
                            <Dashboard />
                          </GenericOnly>
                        }
                      />
                      {/* /home is retained for non-generic role-aware widget
                        landings. Generic CRM redirects it to /dashboard. */}
                      <Route
                        path="home"
                        element={
                          <HomeForNonAdmin>
                            <Home />
                          </HomeForNonAdmin>
                        }
                      />
                      {/* Wellness vertical — gated by WellnessOnly so generic-CRM
                        tenants can't surface wellness pages by URL (#325). */}
                      <Route
                        path="wellness"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "wellness_owner_dashboard",
                                action: "read",
                              }}
                              feature="Owner Dashboard"
                              lockedInPlace
                            >
                              <WellnessOwnerDashboard />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/recommendations"
                        element={
                          <WellnessOnly>
                            <WellnessRecommendations />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/patients"
                        element={
                          <WellnessOnly>
                            <WellnessPatients />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/patients/:id"
                        element={
                          <WellnessOnly>
                            <WellnessPatientDetail />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/services"
                        element={
                          <WellnessOnly>
                            <WellnessServices />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/packages"
                        element={
                          <WellnessOnly>
                            <PackageCatalogRoute>
                              <WellnessPackages />
                            </PackageCatalogRoute>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/my-packages"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "wellness_my_packages",
                                action: "read",
                              }}
                              feature="My Packages"
                              lockedInPlace
                            >
                              <WellnessMyPackages />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Wave 7 Agent A — ServiceCategory + Drug admin pages (admin/manager) */}
                      {/* Wave 7 Agent A — ServiceCategory + Drug admin pages. Gated
                        by permissions that mirror the page catalog's entries — any
                        role granted `services.write` / `prescriptions.write` passes
                        (no hardcoded ADMIN/MANAGER allowlist). */}
                      <Route
                        path="wellness/service-categories"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "services",
                                action: "read",
                              }}
                              feature="Service Categories"
                              lockedInPlace
                            >
                              <WellnessServiceCategories />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/drugs"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "prescriptions",
                                action: "read",
                              }}
                              feature="Drug catalogue"
                              lockedInPlace
                            >
                              <WellnessDrugs />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/visits"
                        element={
                          <WellnessOnly>
                            <WellnessVisits />
                          </WellnessOnly>
                        }
                      />
                      {/* Prescriptions list — tenant-wide, with patient filter +
                        per-row PDF download. Gated on prescriptions.read via
                        the page catalog (Sidebar) AND the page-level RoleGuard
                        here (route protection). Backend PDF endpoint inherits
                        the same RBAC + tenant scope. */}
                      <Route
                        path="wellness/prescriptions"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "prescriptions",
                                action: "read",
                              }}
                              feature="Prescriptions"
                              lockedInPlace
                            >
                              <WellnessPrescriptions />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Prescription renewal / medicine requests raised by
                        patients from the Android app. Notifications to the
                        admin + prescribing doctor deep-link here with
                        ?request=<id>, which opens the review panel directly.
                        Gated on prescription_requests.read via the page
                        catalog (Sidebar) AND this RoleGuard; the backend
                        routes carry the same permission plus tenant scope. */}
                      <Route
                        path="wellness/prescription-requests"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "prescription_requests",
                                action: "read",
                              }}
                              feature="Prescription Requests"
                              lockedInPlace
                            >
                              <WellnessPrescriptionRequests />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Staff-authed self-view of own Rx. Sidebar surfacing comes
                        from the page catalog entry (gated on my_prescriptions.read).
                        Backend `/api/wellness/my-prescriptions[/:id/pdf]` is gated
                        on the same permission + scoped to req.user.userId's linked
                        Patient row. */}
                      <Route
                        path="wellness/my-prescriptions"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "my_prescriptions",
                                action: "read",
                              }}
                              feature="My Prescriptions"
                              lockedInPlace
                            >
                              <WellnessMyPrescriptions />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Patient-facing renewal surface. Same /portal/*
                        endpoints the Android app calls — verifyPatientToken
                        accepts a CUSTOMER session token and resolves it to the
                        caller's own linked Patient row, so the web and the app
                        see the same requests. */}
                      <Route
                        path="wellness/my-prescription-requests"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "my_prescription_requests",
                                action: "read",
                              }}
                              feature="My Prescription Requests"
                              lockedInPlace
                            >
                              <WellnessMyPrescriptionRequests />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/locations"
                        element={
                          <WellnessOnly>
                            <WellnessLocations />
                          </WellnessOnly>
                        }
                      />
                      {/* Wave 11 Agent EE: Memberships catalog */}
                      <Route
                        path="wellness/memberships"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "services",
                                action: "read",
                              }}
                              feature="Memberships"
                              lockedInPlace
                            >
                              <WellnessMemberships />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Wave 11 Agent FF: Wallet + Gift Cards + Coupons + Cashback */}
                      <Route
                        path="wellness/wallet"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "patient_wallets",
                                action: "read",
                              }}
                              feature="Wallet ledger"
                              lockedInPlace
                            >
                              <WellnessWallet />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/giftcards"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "gift_cards",
                                action: "read",
                              }}
                              feature="Gift Cards"
                              lockedInPlace
                            >
                              <WellnessGiftCards />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Customer-facing storefront — any authenticated user
                        can browse + buy. Gift card value lands on the chosen
                        patient's wallet on Razorpay payment success. */}
                      <Route
                        path="wellness/buy-giftcards"
                        element={
                          <WellnessOnly>
                            <WellnessBuyGiftCards />
                          </WellnessOnly>
                        }
                      />
                      {/* Customer-facing transaction history. Like Buy Gift Cards,
                        any authenticated wellness user can open it; the data is
                        scoped server-side to the caller's own Patient. The sidebar
                        entry is gated to customer-tier roles via the customerOnly
                        page-catalog flag. */}
                      <Route
                        path="wellness/my-transactions"
                        element={
                          <WellnessOnly>
                            <WellnessMyTransactions />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/coupons"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "marketing",
                                action: "read",
                              }}
                              feature="Coupons"
                              lockedInPlace
                            >
                              <WellnessCoupons />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/cashback-rules"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "marketing",
                                action: "read",
                              }}
                              feature="Cashback rules"
                              lockedInPlace
                            >
                              <WellnessCashbackRules />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* QR Generator — marketing tool for downloadable QR codes. */}
                      <Route
                        path="wellness/qr-generator"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "marketing",
                                action: "read",
                              }}
                              feature="QR Generator"
                              lockedInPlace
                            >
                              <WellnessQRGenerator />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Events History — read-only list of QR codes grouped by event. */}
                      <Route
                        path="wellness/events-history"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "marketing",
                                action: "read",
                              }}
                              feature="Events History"
                              lockedInPlace
                            >
                              <WellnessEventsHistory />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/calendar"
                        element={
                          <WellnessOnly>
                            <WellnessCalendar />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/appointments"
                        element={
                          <WellnessOnly>
                            <WellnessAppointments />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/call-history"
                        element={
                          <WellnessOnly>
                            <WellnessCallHistory />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/my-appointments"
                        element={
                          <WellnessOnly>
                            <WellnessMyAppointments />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/my-bookings"
                        element={
                          <WellnessOnly>
                            <WellnessMyBookings />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/book-appointment"
                        element={
                          <WellnessOnly>
                            <WellnessBookAppointment />
                          </WellnessOnly>
                        }
                      />
                      {/* Wellness Meta Cloud inbox, using credentials configured
                          in Settings and the two-pane chat list. */}
                      <Route
                        path="wellness/whatsapp"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{ module: "wellness_whatsapp_chatbox", action: "read" }}
                              feature="WhatsApp Chatbox"
                              redirectTo="/wellness"
                            >
                              <WellnessWhatsAppThreads
                                transport="meta"
                                showThreadList
                                isGeneric={false}
                              />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/whatsapp/templates"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{ module: "wellness_whatsapp_templates", action: "read" }}
                              feature="WhatsApp Templates"
                              redirectTo="/wellness"
                            >
                              <WellnessWhatsAppTemplates />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/whatsapp/campaigns/*"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{ module: "wellness_whatsapp_campaigns", action: "read" }}
                              feature="WhatsApp Campaigns"
                              redirectTo="/wellness"
                            >
                              <WellnessWhatsAppCampaigns />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/whatsapp/campaigns/legacy"
                        element={<Navigate to="/wellness/whatsapp/campaigns" replace />}
                      />
                      <Route
                        path="wellness/whatsapp/automation"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredAnyPermissions={[
                                { module: "wellness_whatsapp_automations", action: "read" },
                                { module: "wellness_whatsapp_automations", action: "write" },
                              ]}
                              feature="WhatsApp Automation"
                              redirectTo="/wellness"
                            >
                              <WellnessWhatsAppAutomation />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/whatsapp/automation/:id/builder"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredAnyPermissions={[
                                { module: "wellness_whatsapp_automations", action: "read" },
                                { module: "wellness_whatsapp_automations", action: "write" },
                              ]}
                              feature="WhatsApp Automation"
                              redirectTo="/wellness"
                            >
                              <Navigate to="/wellness/whatsapp/automation" replace />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Generic-vertical WhatsApp (Meta Cloud API) — same agent
                        inbox + template manager as the wellness routes above,
                        mounted WITHOUT <WellnessOnly> so plain-CRM tenants can
                        actually read and reply to the messages they configured
                        in Settings → WhatsApp / Meta Configuration. The backend
                        /api/whatsapp/* surface was always vertical-agnostic;
                        only these UI mount points were prefix-scoped. Sidebar
                        visibility comes from the `/whatsapp` catalog row
                        (vertical: 'generic') in backend/lib/pageCatalog.js.
                        Travel keeps its own Wati surface at /travel/whatsapp. */}
                      {/* Generic CRM uses the Meta Cloud API and the same two-pane
                        conversation rail as Wellness. */}
                      <Route path="whatsapp" element={<WellnessWhatsAppThreads transport="meta" showThreadList />} />
                      <Route
                        path="whatsapp/templates"
                        element={(
                          <GenericOnly>
                            <Navigate to="/marketing?tab=templates&templateChannel=WHATSAPP" replace />
                          </GenericOnly>
                        )}
                      />
                      <Route
                        path="wellness/reports"
                        element={
                          <WellnessOnly>
                            <WellnessReports />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/telecaller"
                        element={
                          <WellnessOnly>
                            <WellnessTelecallerQueue />
                          </WellnessOnly>
                        }
                      />
                      {/* #183: alias for users who land on /telecaller (no /wellness prefix). */}
                      <Route
                        path="telecaller"
                        element={<Navigate to="/wellness/telecaller" replace />}
                      />
                      {/* #406: stale-URL aliases. Older docs / QA prompts reference
                        /wellness/service-catalog + /wellness/telecaller-queue;
                        canonical routes are /wellness/services + /wellness/telecaller.
                        Mirrors the #183 alias pattern above so deep links from old
                        docs / bookmarks still land on the right page. */}
                      <Route
                        path="wellness/service-catalog"
                        element={<Navigate to="/wellness/services" replace />}
                      />
                      <Route
                        path="wellness/telecaller-queue"
                        element={<Navigate to="/wellness/telecaller" replace />}
                      />
                      <Route
                        path="wellness/per-location"
                        element={
                          <WellnessOnly>
                            <WellnessPerLocation />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/loyalty"
                        element={
                          <WellnessOnly>
                            <WellnessLoyalty />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/waitlist"
                        element={
                          <WellnessOnly>
                            <WellnessWaitlist />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/inventory"
                        element={
                          <WellnessOnly>
                            <WellnessInventory />
                          </WellnessOnly>
                        }
                      />
                      {/* Wave 11 Agent HH — Inventory backbone admin pages. All
                        6 pages gated on `inventory.read` for sidebar + page-mount
                        visibility (matches the page catalog). The create / edit
                        / delete actions inside each page are gated separately at
                        the backend route level (.write / .update / .delete /
                        .manage in routes/inventory.js) — a read-only role sees
                        the page in read-only mode; the action buttons should
                        hide themselves based on per-action permission checks
                        via usePermissions(). */}
                      <Route
                        path="wellness/product-categories"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "products",
                                action: "read",
                              }}
                              feature="Product categories"
                              lockedInPlace
                            >
                              <WellnessProductCategories />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/products"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "products",
                                action: "read",
                              }}
                              feature="Products"
                              lockedInPlace
                            >
                              <WellnessProducts />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/vendors"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "inventory",
                                action: "read",
                              }}
                              feature="Vendors"
                              lockedInPlace
                            >
                              <WellnessVendors />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/inventory-receipts"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "inventory",
                                action: "read",
                              }}
                              feature="Inventory receipts"
                              lockedInPlace
                            >
                              <WellnessInventoryReceipts />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/inventory-adjustments"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "inventory",
                                action: "read",
                              }}
                              feature="Inventory adjustments"
                              lockedInPlace
                            >
                              <WellnessInventoryAdjustments />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/auto-consumption-rules"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "products",
                                action: "manage",
                              }}
                              feature="Auto-consumption rules"
                              lockedInPlace
                            >
                              <WellnessAutoConsumptionRules />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Wave 11 Agent GG — Resource availability admin pages.
                        Gated on settings.read (matches page catalog). The
                        booking-conflict gate runs on every POST/PUT visit. */}
                      <Route
                        path="wellness/resources"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "settings",
                                action: "read",
                              }}
                              feature="Resources"
                              lockedInPlace
                            >
                              <WellnessResources />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/holidays"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "settings",
                                action: "read",
                              }}
                              feature="Holidays"
                              lockedInPlace
                            >
                              <WellnessHolidays />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/working-hours"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "settings",
                                action: "read",
                              }}
                              feature="Working hours"
                              lockedInPlace
                            >
                              <WellnessWorkingHours />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Wave 2 Agent JJ — Staff Attendance + Leave Management. */}
                      <Route
                        path="wellness/attendance"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredAnyPermissions={[
                                { module: "wellness_attendance", action: "read" },
                                { module: "wellness_attendance_dashboard", action: "read" },
                                { module: "wellness_attendance_regularization", action: "read" },
                                { module: "attendance", action: "read" },
                                { module: "attendance", action: "manage" },
                              ]}
                              feature="Attendance"
                            >
                              <WellnessAttendance />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* Admin/Manager attendance dashboard — KPI tiles + all-staff
                        list + admin-only edit/delete. Mounted under both wellness
                        and travel since both verticals have staff that punch in/out.
                        Page itself reads tenant from AuthContext and uses the same
                        /api/attendance/* routes; no per-vertical branching needed. */}
                      <Route
                        path="wellness/attendance-dashboard"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredAnyPermissions={[
                                { module: "attendance", action: "read" },
                                { module: "attendance", action: "manage" },
                                { module: "reports", action: "read" },
                              ]}
                              feature="Attendance dashboard"
                            >
                              <AttendanceDashboard />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="wellness/attendance/calendar"
                        element={
                          <WellnessOnly>
                            <WellnessAttendanceCalendar />
                          </WellnessOnly>
                        }
                      />
                      <Route
                        path="travel/attendance"
                        element={<AttendanceDashboard />}
                      />
                      <Route
                        path="wellness/leave"
                        element={
                          <WellnessOnly>
                            <WellnessLeave />
                          </WellnessOnly>
                        }
                      />
                      {/* Wave 2 Agent II — POS / Cash Register / Shift / Sale.
                        Backend is wellness-vertical-gated + role
                        ADMIN/MANAGER/doctor/professional/telecaller/helper.
                        Frontend allows the wider operational bucket (everyone
                        except plain USER) so a cashier user can ring sales. */}
                      <Route
                        path="wellness/pos"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "pos",
                                action: "read",
                              }}
                              feature="Point of Sale"
                              lockedInPlace
                            >
                              <WellnessPointOfSale />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      {/* #309: /wellness/invoices used to render a blank page (no
                        route binding). Wellness shares the generic CRM Invoices
                        UI — alias the prefixed URL to the canonical /invoices
                        route so the sidebar link, deep links from emails, and
                        bookmarks all resolve. Mirrors the /wellness/inventory
                        fix from #305. */}
                      <Route
                        path="wellness/invoices"
                        element={<Navigate to="/invoices" replace />}
                      />
                      <Route path="contacts" element={<Contacts />} />
                      {/* Travel contact names use the preview drawer; this shared
                          route remains active for Generic and Wellness deep links. */}
                      <Route path="contacts/:id" element={<ContactDetailRoute />} />
                      <Route
                        path="pipeline"
                        element={
                          <GenericOnly>
                            <Pipeline />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="deals/:dealId"
                        element={
                          <GenericOnly>
                            <DealDetails />
                          </GenericOnly>
                        }
                      />
                      <Route path="inbox" element={<Inbox />} />
                      <Route path="email/compose" element={<EmailCompose />} />
                      <Route
                        path="marketing"
                        element={
                          <RoleGuard
                            requiredPermission={{ module: "marketing", action: "read" }}
                            feature="Marketing"
                          >
                            <Marketing />
                          </RoleGuard>
                        }
                      />
                      <Route
                        path="marketing-campaign"
                        element={
                          <GenericOnly>
                            <RoleGuard
                              requiredPermission={{ module: "marketing", action: "read" }}
                              feature="Marketing Campaign"
                            >
                              <Marketing />
                            </RoleGuard>
                          </GenericOnly>
                        }
                      />
                      {/* Generic CRM reports  vertical-gated so travel/wellness
                        tenants use their own /travel/reports | /wellness/reports
                        (the generic deal-stage chart + "Globussoft CRM" PDF don't
                        fit those verticals). */}
                      <Route
                        path="reports"
                        element={
                          <GenericOnly>
                            <Reports />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="agent-reports"
                        element={
                          <GenericOnly>
                            <AgentReports />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="workflows"
                        element={
                          <GenericOnly>
                            <RoleGuard
                              requiredPermission={{ module: "workflows", action: "read" }}
                              feature="Workflows"
                            >
                              <Workflows />
                            </RoleGuard>
                          </GenericOnly>
                        }
                      />
                      <Route path="developer" element={<Developer />} />
                      <Route
                        path="billing"
                        element={<Navigate to="/invoices" />}
                      />
                      <Route path="cpq" element={<Navigate to="/quotes" replace />} />
                      <Route path="marketplace" element={<Marketplace />} />
                      <Route
                        path="marketplace-leads"
                        element={
                          <GenericOnly>
                            <MarketplaceLeads />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="channels"
                        element={
                          <GenericOnly>
                            <RoleGuard
                              requiredPermission={{ module: "integrations", action: "manage" }}
                              feature="Channels"
                            >
                              <Channels />
                            </RoleGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="landing-pages"
                        element={
                          <TravelOnly>
                            <LandingPages />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="landing-sites"
                        element={
                          <GenericOrWellnessOnly>
                            <LandingSites />
                          </GenericOrWellnessOnly>
                        }
                      />
                      <Route
                        path="landing-sites/builder/:id"
                        element={
                          <GenericOrWellnessOnly>
                            <LandingPageBuilder />
                          </GenericOrWellnessOnly>
                        }
                      />
                      <Route
                        path="landing-pages/builder/:id"
                        element={
                          <TravelOnly>
                            <LandingPageBuilder />
                          </TravelOnly>
                        }
                      />
                      {/* Explore page editor intentionally disabled. */}
                      {/*
                      <Route
                        path="landing-pages/explore-builder/:id"
                        element={<TravelOnly><ExplorePageBuilder /></TravelOnly>}
                      />
                      */}
                      <Route path="objects" element={<CustomObjects />} />
                      <Route
                        path="objects/:entityName"
                        element={<CustomObjectView />}
                      />
                      <Route
                        path="sequences"
                        element={
                          <GenericOnly>
                            <Sequences />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="sequences/:id/builder"
                        element={
                          <GenericOnly>
                            <SequenceBuilder />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="settings"
                        element={
                          <RoleGuard
                            requiredAnyPermissions={[
                              { module: "settings", action: "read" },
                              { module: "settings", action: "manage" },
                              { module: "notification_settings", action: "read" },
                              { module: "notifications", action: "read" },
                            ]}
                            feature="Settings"
                          >
                            <Settings />
                          </RoleGuard>
                        }
                      />
                      {/* Manage Subscription Plans  Owner-only catalog editor.
                        The page itself gates render on usePermissions().isOwner,
                        so no RoleGuard wrap (RoleGuard reads user.role which is
                        ADMIN/MANAGER/USER; OWNER lives on the isOwner flag). */}
                      <Route path="manage-plans" element={<ManagePlans />} />
                      {/* AI Subscription & Credit Management  tenant purchase
                        page + usage dashboard for CRM-managed AI. ADMIN-only,
                        mirroring settings/manage-plans (billing is an admin
                        concern). Backend routes are ADMIN-gated independently. */}
                      <Route
                        path="ai-subscription"
                        element={
                          <RoleGuard
                            allow={["ADMIN"]}
                            message="AI subscription management requires admin access."
                          >
                            <AiSubscription />
                          </RoleGuard>
                        }
                      />
                      <Route
                        path="settings/ai-usage"
                        element={
                          <RoleGuard
                            allow={["ADMIN"]}
                            message="AI usage dashboard requires admin access."
                          >
                            <AiUsageDashboard />
                          </RoleGuard>
                        }
                      />
                      <Route
                        path="data-import-export"
                        element={
                          <GenericAccessGuard path="/data-import-export" message="Import / Export requires admin or manager access.">
                            <DataImportExport />
                          </GenericAccessGuard>
                        }
                      />
                      <Route
                        path="wellness/data-import-export"
                        element={
                          <WellnessOnly>
                            <RoleGuard
                              requiredPermission={{ module: "wellness_data_import_export", action: "manage" }}
                              feature="Import / Export"
                              lockedInPlace
                            >
                              <DataImportExport />
                            </RoleGuard>
                          </WellnessOnly>
                        }
                      />
                      <Route path="expenses" element={<Expenses />} />
                      <Route
                        path="contracts"
                        element={
                          <GenericOnly>
                            <Contracts />
                          </GenericOnly>
                        }
                      />
                      {/* Generic CRM Estimates page intentionally disabled;
                          retain its route and implementation for other verticals. */}
                      <Route
                        path="estimates"
                        element={<NonGenericEstimatesOnly><Estimates /></NonGenericEstimatesOnly>}
                      />
                      <Route
                        path="quotes"
                        element={
                          <GenericOnly>
                            <Quotes />
                          </GenericOnly>
                        }
                      />
                      <Route path="invoices" element={<Invoices />} />
                      <Route path="tickets" element={<Tickets />} />
                      <Route path="tasks" element={<Tasks />} />
                      <Route path="lead-scoring" element={<LeadScoring />} />
                      <Route path="projects" element={<Projects />} />
                      <Route path="clients" element={<Clients />} />
                      <Route
                        path="leads"
                        element={<LeadsRouteLayout />}
                      >
                        <Route
                          path=":id"
                          element={<ContactDetailRoute renderBackdrop={false} />}
                        />
                      </Route>
                      <Route path="lead-trash" element={<GenericOnly><RoleGuard requiredPermission={{ module: "lead_trash", action: "read" }} feature="Lead Trash"><LeadTrash /></RoleGuard></GenericOnly>} />
                      <Route
                        path="sales-teams"
                        element={
                          <GenericPermissionOrLegacyRole
                            path="/sales-teams"
                            allow={["ADMIN", "MANAGER"]}
                            message="Teams permission is required."
                          >
                            <SalesTeams />
                          </GenericPermissionOrLegacyRole>
                        }
                      />
                      <Route
                        path="converted-leads"
                        element={<NonWellnessOnly><ConvertedLeads /></NonWellnessOnly>}
                      />
                      <Route
                        path="callified-data"
                        element={<CallifiedData />}
                      />
                      <Route
                        path="staff"
                        element={
                          <RoleGuard
                            requiredPermission={{ module: "staff", action: "manage" }}
                            feature="Staff"
                          >
                            <Staff />
                          </RoleGuard>
                        }
                      />
                      <Route
                        path="users"
                        element={
                          <RoleGuard allow={["ADMIN"]} message="Users requires admin access.">
                            <Users />
                          </RoleGuard>
                        }
                      />
                      {/* Per-target user permission view. Route is auth-only;
                        the page rechecks roles.read so non-admin admins
                        with the RBAC grant can also reach it, and so a
                        cross-tenant userId hits the backend's tenant guard
                        rather than a frontend allow-list. */}
                      <Route
                        path="staff/:userId/permissions"
                        element={<StaffPermissions />}
                      />
                      <Route path="profile" element={<Profile />} />
                      <Route path="profile/2fa" element={<Profile2FA />} />
                      {/* RBAC: every authed user can view their own effective
                        permissions. Page is read-only and not gated. */}
                      <Route
                        path="profile/permissions"
                        element={<MyPermissions />}
                      />
                      {/* RBAC: role + permission admin. Route is auth-only; the
                        page renders <AccessDenied /> for users without
                        roles.read so non-ADMIN admins with the RBAC grant can
                        still reach it. */}
                      <Route path="settings/roles" element={<RolesAdmin />} />
                      <Route
                        path="travel/tmc/teachers"
                        element={<TravelOnly><TmcTeacherManagement /></TravelOnly>}
                      />
                      <Route
                        path="travel/tmc/teachers/:teacherId"
                        element={<TravelOnly><TmcTeacherManagement /></TravelOnly>}
                      />
                      {/* G009  Multi-channel Lead Capture admin (FR-3.7). */}
                      <Route
                        path="settings/lead-capture"
                        element={
                          <RoleGuard
                            allow={["ADMIN"]}
                            message="Lead Capture settings require admin access."
                          >
                            <LeadCapture />
                          </RoleGuard>
                        }
                      />
                      {/* Lead custom fields are tenant-scoped for Generic + Travel;
                        LeadFields itself redirects Wellness tenants away. */}
                      <Route
                        path="settings/lead-fields"
                        element={
                          <RoleGuard
                            allow={["ADMIN"]}
                            message="Lead Fields settings require admin access."
                          >
                            <LeadFields />
                          </RoleGuard>
                        }
                      />
                      <Route
                        path="field-config"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/field-config" message="Field Config permission is required.">
                              <FieldConfig />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="notification-settings"
                        element={
                          <RoleGuard requiredPermission={{ module: "notification_settings", action: "read" }} feature="Notification Settings">
                            <UserSettings />
                          </RoleGuard>
                        }
                      />
                      <Route
                        path="notifications"
                        element={
                          <RoleGuard requiredPermission={{ module: "notifications", action: "read" }} feature="Notifications">
                            <NotificationsCenter />
                          </RoleGuard>
                        }
                      />
                      {/* #589: Audit Log is ADMIN-only (mirrors Sidebar's
                        adminOnly visibility + the "System Admin Required"
                        toast text). Pre-fix, USER + MANAGER navigation to
                        /audit-log rendered the full Audit Log shell (KPI
                        cards, entity/action/user/date filters) before a
                        toast surfaced  leaking the existence of the audit
                        pipeline, tracked entities, and the role-name. The
                        backend route at /api/audit-viewer allows MANAGER too,
                        but the more-restrictive frontend gate prevents the
                        info-disclosure render. */}
                      <Route
                        path="audit-log"
                        element={
                          <RoleGuard
                            requiredPermission={{ module: "audit", action: "read" }}
                            feature="Audit Log"
                          >
                            <AuditLog />
                          </RoleGuard>
                        }
                      />
                      <Route path="privacy" element={<Privacy />} />
                      <Route path="calendar-sync" element={<CalendarSync />} />
                      <Route path="gmail" element={<GmailInbox />} />
                      <Route
                        path="pipelines"
                        element={
                          <GenericOnly>
                            <RoleGuard
                              requiredPermission={{ module: "pipeline", action: "write" }}
                              feature="Pipelines"
                            >
                              <Pipelines />
                            </RoleGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="forecasting"
                        element={
                          <GenericOnly>
                            <Forecasting />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="dashboards"
                        element={
                          <GenericOnly>
                            <Dashboards />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="custom-reports"
                        element={
                          <GenericOnly>
                            <CustomReports />
                          </GenericOnly>
                        }
                      />
                                            <Route path="widgets" element={<Navigate to="/forms" replace />} />
                      <Route path="forms" element={<GenericOnly><WebForms /></GenericOnly>} />
                      <Route path="telegram-alerts" element={<GenericOnly><TelegramAlerts /></GenericOnly>} />
                      <Route path="travel/forms" element={<TravelOnly><WebForms scope="travel" /></TravelOnly>} />
                      <Route
                        path="travel/meeting-forms"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{ module: "marketing", action: "read" }}
                              feature="Meeting Forms"
                              message="Meeting Forms requires the 'marketing.read' permission."
                            >
                              <TravelMeetingForms />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      <Route path="booking-pages" element={<BookingPages />} />
                      <Route path="signatures" element={<Signatures />} />
                      <Route
                        path="knowledge-base"
                        element={<KnowledgeBase />}
                      />
                      <Route path="currencies" element={<Currencies />} />
                      <Route
                        path="field-permissions"
                        element={
                          <RoleGuard
                            requiredPermission={{ module: "field_permissions", action: "read" }}
                            feature="Field Permissions"
                          >
                            <FieldPermissions />
                          </RoleGuard>
                        }
                      />
                      {/* Per-sub-brand BrandKit admin UI. ADMIN-only mirrors the
                        backend gate (verifyRole(['ADMIN']) on POST/PUT/DELETE in
                        backend/routes/brand_kits.js commit e4783e0). */}
                      <Route
                        path="admin/brand-kits"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{ module: "settings", action: "manage" }}
                              feature="Brand Kits"
                            >
                              <BrandKits />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      {/* RateHawk hotel-search admin UI. ADMIN + MANAGER (operator
                        search, not tenant-config). Consumes /api/ratehawk
                        (backend route commit be67789). Cap-status endpoint is
                        ADMIN-only on the backend; MANAGER gets a 403 there which
                        is swallowed silently (no pill renders). Search works
                        for both roles. Stub-mode banner surfaces until Q19
                        (RateHawk partner onboarding) cred swap lands. */}
                      <Route
                        path="admin/ratehawk-search"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "suppliers",
                                action: "read",
                              }}
                              feature="RateHawk Search"
                              message="RateHawk Search requires the 'suppliers.read' permission."
                            >
                              <RateHawkSearch />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      {/* Booking.com / Expedia hotel-search admin UI. ADMIN +
                        MANAGER (operator search, not tenant-config). Consumes
                        /api/booking-expedia (backend route commit bb33cbe,
                        tick #105). Cap-status endpoint is ADMIN-only on the
                        backend; MANAGER gets a 403 there which is swallowed
                        silently (no pill renders). Phase 2 deferred-by-design:
                        Expedia provider returns 503 EXPEDIA_NOT_YET_ENABLED
                        until DC-4 flips the demand threshold + Q11 vendor
                        handover lands. Booking.com (Phase 1) is itself
                        stub-mode pending Q-cluster B6/C cred swap. The page
                        renders a Phase-2-pending banner by default with a
                        "Show form anyway" toggle for QA. */}
                      <Route
                        path="admin/booking-expedia-search"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "suppliers",
                                action: "read",
                              }}
                              feature="Booking / Expedia Search"
                              message="Booking / Expedia Search requires the 'suppliers.read' permission."
                            >
                              <BookingExpediaSearch />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="admin/csp-violations"
                        element={<CSPViolations />}
                      />
                      {/* Slice C1  Voyagr per-site API key admin. ADMIN-only. */}
                      <Route
                        path="admin/voyagr-api-keys"
                        element={
                          <RoleGuard
                            requiredPermission={{
                              module: "integrations",
                              action: "manage",
                            }}
                            feature="Voyagr API Keys"
                            message="Voyagr API Keys requires the 'integrations.manage' permission."
                          >
                            <VoyagrApiKeys />
                          </RoleGuard>
                        }
                      />
                      {/* S128  Embed allowlist admin (sets Tenant.embedAllowlistJson). ADMIN-only. */}
                      <Route
                        path="admin/embed-allowlist"
                        element={
                          <RoleGuard
                            requiredPermission={{ module: "settings", action: "manage" }}
                            feature="Embed Allowlist"
                          >
                            <EmbedAllowlist />
                          </RoleGuard>
                        }
                      />
                      {/* PRD_STATUS_PAGE.md  incident management for the public status page. */}
                      <Route
                        path="admin/status"
                        element={
                          <RoleGuard
                            allow={["ADMIN"]}
                            message="Status management requires admin access."
                          >
                            <StatusAdmin />
                          </RoleGuard>
                        }
                      />
                      {/* PRD Gap 1.5 / 1.6 */}
                      <Route
                        path="commission-profiles"
                        element={
                          <RoleGuard
                            requiredPermission={{ module: "staff", action: "manage" }}
                            feature="Commission Profiles"
                          >
                            <CommissionProfiles />
                          </RoleGuard>
                        }
                      />
                      <Route
                        path="commission-data"
                        element={
                          <GenericOnly>
                            <RoleGuard
                              requiredPermission={{ module: "payments", action: "read" }}
                              feature="Commission Data"
                            >
                              <CommissionData />
                            </RoleGuard>
                          </GenericOnly>
                        }
                      />
                      {/* The outer GenericAccessGuard handles Generic CRM permissions;
                          Layout's PageAccessGuard applies the vertical-specific grant. */}
                      <Route path="revenue-goals" element={<RevenueGoals />} />
                      {/* Generic CRM Lead Routing page intentionally disabled;
                          retain its route for other verticals. */}
                      <Route
                        path="lead-routing"
                        element={<NonGenericLeadRoutingOnly><LeadRouting /></NonGenericLeadRoutingOnly>}
                      />
                      <Route path="territories" element={<Territories />} />
                      <Route
                        path="pickup-plot-inventory"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/pickup-plot-inventory">
                              <PickupPlotInventory />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="pickup-inventory"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/pickup-inventory">
                              <PickupInventory />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="transport-persons"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/transport-persons">
                              <TransportPersons />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="plot-brokers"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/plot-brokers">
                              <PlotBrokers />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="billing-persons"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/billing-persons">
                              <BillingPersons />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="pickup-customers"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/pickup-customers">
                              <PickupCustomers />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="commissions"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/commissions" message="Commissions permission is required.">
                              <PlotPayouts />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      {/* Backward-compatible deep link for the former payout page. */}
                      <Route
                        path="plot-payouts"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/commissions" message="Commissions permission is required.">
                              <PlotPayouts />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="pickup-work-assignments"
                        element={<GenericOnly><GenericAccessGuard path="/pickup-work-assignments"><PickupPlotWorkAssignments /></GenericAccessGuard></GenericOnly>}
                      />
                      <Route
                        path="transport-workspace"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/transport-workspace">
                              <TransportDriverWorkspace />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="sales-workspace"
                        element={
                          <GenericOnly>
                            <GenericAccessGuard path="/sales-workspace">
                              <BrokerCustomerWorkspace />
                            </GenericAccessGuard>
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="quotas"
                        element={
                          <GenericOnly>
                            <Quotas />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="win-loss"
                        element={
                          <GenericOnly>
                            <WinLoss />
                          </GenericOnly>
                        }
                      />
                      <Route path="ab-tests" element={<AbTests />} />
                      <Route
                        path="web-visitors"
                        element={
                          <GenericOnly>
                            <WebVisitors />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="chatbots"
                        element={
                          <RoleGuard
                            requiredPermission={{ module: "chatbots", action: "read" }}
                            feature="Chatbots"
                          >
                            <Chatbots />
                          </RoleGuard>
                        }
                      />
                      <Route path="approvals" element={<Approvals />} />
                      <Route
                        path="document-templates"
                        element={<DocumentTemplates />}
                      />
                      <Route path="surveys" element={<Surveys />} />
                      <Route path="payments" element={<Payments />} />
                      <Route
                        path="deal-insights"
                        element={
                          <GenericOnly>
                            <DealInsights />
                          </GenericOnly>
                        }
                      />
                      <Route path="shared-inbox" element={<SharedInbox />} />
                      <Route path="sla" element={<SLA />} />
                      <Route path="live-chat" element={<LiveChat />} />
                      <Route path="playbooks" element={<Playbooks />} />
                      <Route path="document-tracking" element={<Navigate to="/quotes" replace />} />
                      <Route
                        path="industry-templates"
                        element={
                          <GenericOnly>
                            <IndustryTemplates />
                          </GenericOnly>
                        }
                      />
                      <Route path="social" element={<Social />} />
                      <Route path="sandbox" element={<Sandbox />} />
                      <Route
                        path="funnel"
                        element={
                          <GenericOnly>
                            <Funnel />
                          </GenericOnly>
                        }
                      />
                      <Route
                        path="lead-reports"
                        element={
                          <GenericOnly>
                            <LeadReports />
                          </GenericOnly>
                        }
                      />
                      <Route path="zapier" element={<Zapier />} />
                      {/* #522: Live Call Monitor removed  live-call surfaces are owned
                        by sister product Callified.ai (CRM ingests calls via
                        /api/v1/external/calls but does not render live-monitoring UI). */}
                      {/* #303: bare /calendar previously rendered a blank <main>. Wellness
                  tenants get bounced to their themed calendar; everyone else sees
                  the calendar-sync page (which is the closest generic equivalent). */}
                      <Route path="calendar" element={<CalendarRedirect />} />

                      {/* Travel vertical — Day 1 scaffolding. Gated by TravelOnly
                  so generic + wellness tenants get bounced to /dashboard
                  rather than rendering empty travel UI. Phase 1 sub-pages
                  (diagnostics, itineraries, trips, visa, suppliers) mount
                  under /travel/* per docs/TRAVEL_CRM_PRD.md §7. */}
                      <Route
                        path="travel"
                        element={
                          <TravelOnly>
                            <TravelDashboard />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/diagnostics"
                        element={
                          <TravelOnly>
                            <TravelDiagnostics />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/links"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{ module: "public_links", action: "read" }}
                              feature="Links"
                              message="Links requires the 'public_links.read' permission."
                            >
                              <TravelLinks />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/diagnostics/new"
                        element={
                          <TravelOnly>
                            <TravelDiagnosticWizard />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/diagnostics/banks/new"
                        element={
                          <TravelOnly>
                            <TravelDiagnosticBuilder />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/diagnostics/:id"
                        element={
                          <TravelOnly>
                            <TravelDiagnosticDetail />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/trip-knowledge"
                        element={
                          <TravelOnly>
                            <TravelKnowledgeBaseAdmin />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/itineraries"
                        element={
                          <TravelOnly>
                            <TravelItineraries />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/pipeline"
                        element={
                          <TravelOnly>
                            <TravelPipeline />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/trips"
                        element={
                          <TravelOnly>
                            <TravelTrips />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/trips/:id"
                        element={
                          <TravelOnly>
                            <TravelTripDetail />
                          </TravelOnly>
                        }
                      />
                      {/* #912 — canonical kebab-case path matches sibling travel routes
                  (cost-master, pricing-rules, religious-packets). The unhyphenated
                  alias stays registered so existing bookmarks / sidebar links keep working. */}
                      <Route
                        path="travel/web-checkins"
                        element={
                          <TravelOnly>
                            <TravelWebCheckinQueue />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/webcheckins"
                        element={
                          <TravelOnly>
                            <TravelWebCheckinQueue />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/automation-health"
                        element={
                          <TravelOnly>
                            <TravelAutomationHealth />
                          </TravelOnly>
                        }
                      />
                      <Route path="travel/email-automation" element={<TravelOnly><TravelEmailAutomation /></TravelOnly>} />
                      {/* Backward-compatible alias for the original page-style URL. */}
                      <Route path="travel/EmailAutomation" element={<TravelOnly><TravelEmailAutomation /></TravelOnly>} />
                      {/* Slice C2  Passport OCR verification queue. Backend route gates
                  ADMIN+MANAGER; frontend RoleGuard mirrors so non-privileged
                  users hit a friendly access-denied surface rather than the
                  503 / 403 on the queue fetch. */}
                      <Route
                        path="travel/passport-verification"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "passport",
                                action: "manage",
                              }}
                              feature="Passport"
                              message="Passport requires the 'passport.manage' permission."
                            >
                              <TravelPassportVerificationQueue />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/cost-master"
                        element={
                          <TravelOnly>
                            <TravelCostMaster />
                          </TravelOnly>
                        }
                      />
                      {/* Arc 2 Travel Gap #907 slice 5/N  SightseeingMaster admin
                  CRUD surface. Adjacent to cost-master per #907's "6th
                  category in Cost Master" framing. SUT page commit ca052d20. */}
                      <Route
                        path="travel/sightseeing"
                        element={
                          <TravelOnly>
                            <TravelSightseeingMaster />
                          </TravelOnly>
                        }
                      />
                      {/* Arc 2 Travel Gap #907 slice 8/N  ItineraryTemplates admin
                  CRUD surface. Adjacent to sightseeing because both are #907
                  admin pages. SUT page commit f8768836. */}
                      <Route
                        path="travel/itinerary-templates"
                        element={
                          <TravelOnly>
                            <TravelItineraryTemplates />
                          </TravelOnly>
                        }
                      />
                      {/* S99 (TRAVEL_BIG_SCOPE_BACKLOG)  POI rep-suggested
                  pending-approval queue. ADMIN-only  backend RBAC enforces
                  on /api/travel/pois/pending + approve + reject, frontend
                  RoleGuard mirrors to surface an access-denied panel for
                  non-ADMIN roles rather than the route's 403. SUT page
                  shipped S12; backend mount S98 (commit 37d9ce40).

                  HIDDEN 2026-08-28 — temporarily removed from the running UI
                  while the page component + backend route stay intact for
                  future re-enable. */}
                      {/*
                      <Route
                        path="travel/pois/pending"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "pois",
                                action: "manage",
                              }}
                              feature="POI Approvals"
                              message="POI approval queue requires the 'pois.manage' permission."
                            >
                              <TravelPoiPendingApprovalQueue />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      */}
                      {/* S49 (TRAVEL_BIG_SCOPE_BACKLOG)  QuoteTemplates admin
                  route registration. SUT page commit 8fb23237 (S31). Sits
                  adjacent to ItineraryTemplates because both are reusable-
                  template admin surfaces. Backend route mounted as
                  /api/travel/quote-templates (S48, commit 32630ec1).
                  No RoleGuard wrap  page is view-by-default for any
                  logged-in travel-tenant user; write gates (canWrite for
                  POST/PATCH; Delete for ADMIN-only) live inside the page,
                  mirroring the QuotesAdmin / InvoicesAdmin convention. */}
                      <Route path="travel/quote-templates" element={<TravelOnly><TravelQuoteTemplates /></TravelOnly>} />
                      {/* S55 (TRAVEL_BIG_SCOPE_BACKLOG)  CancellationPolicies
                  admin route registration. SUT page commit 4823b160 (S54).
                  Sits adjacent to QuoteTemplates because both are tenant-
                  policy admin CRUD surfaces. Backend route mounted as
                  /api/travel/cancellation-policies (S53, commit 7e6a98b1).
                  No RoleGuard wrap  page is view-by-default for any
                  logged-in travel-tenant user; write gates (canWrite for
                  POST/PATCH; Delete for ADMIN-only) live inside the page,
                  mirroring the QuotesAdmin / InvoicesAdmin convention. */}
                      <Route path="travel/cancellation-policies" element={<TravelOnly><TravelCancellationPolicies /></TravelOnly>} />
                      <Route
                        path="travel/rfu/customers/:contactId"
                        element={
                          <TravelOnly>
                            <TravelRfuCustomerProfile />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/pricing-rules"
                        element={
                          <TravelOnly>
                            <TravelPricingRules />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/reports"
                        element={
                          <TravelOnly>
                            <TravelReports />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/reports/pnl"
                        element={
                          <TravelOnly>
                            <TravelPnlReport />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/reviews"
                        element={
                          <TravelOnly>
                            <TravelReviews />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/suppliers"
                        element={
                          <TravelOnly>
                            <TravelSuppliers />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/suppliers-admin"
                        element={
                          <TravelOnly>
                            <TravelSuppliersAdmin />
                          </TravelOnly>
                        }
                      />
                      {/* PRD_TRAVEL_SUPPLIER_MASTER G035/G036 - Supplier PO ledger */}
                      <Route
                        path="travel/purchase-orders"
                        element={
                          <TravelOnly>
                            <TravelPurchaseOrders />
                          </TravelOnly>
                        }
                      />
                      {/* PRD_TRAVEL_SUPPLIER_MASTER G045 - per-supplier commission ledger */}
                      <Route
                        path="travel/suppliers/:id/commissions"
                        element={
                          <TravelOnly>
                            <TravelSupplierCommissions />
                          </TravelOnly>
                        }
                      />
                      {/* PRD_TRAVEL_SUPPLIER_MASTER G044 + G046 - per-supplier statement
                  reconciliation + invoice-PDF uploads. */}
                      <Route
                        path="travel/suppliers/:id/reconcile"
                        element={
                          <TravelOnly>
                            <TravelSupplierReconciliation />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/quotes-admin"
                        element={
                          <TravelOnly>
                            <TravelQuotesAdmin />
                          </TravelOnly>
                        }
                      />
                      {/* Arc 2 #900 slice 2  Quote Builder (line-items composition).
                  Optional :id param (`/builder` = new; `/builder/:id` = edit).
                  RoleGuard allow=[ADMIN,MANAGER] mirrors backend write RBAC. */}
                      <Route
                        path="travel/quotes/builder"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "quotes",
                                action: "write",
                              }}
                              feature="Quote Builder"
                              message="Quote Builder requires the 'quotes.write' permission."
                            >
                              <TravelQuoteBuilder />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/quotes/builder/:id"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "quotes",
                                action: "write",
                              }}
                              feature="Quote Builder"
                              message="Quote Builder requires the 'quotes.write' permission."
                            >
                              <TravelQuoteBuilder />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      {/* G019  operator-facing counter-offer review (side-by-side
                  ours vs customer counter). Accept / Reject / Counter back. */}
                      <Route
                        path="travel/quotes/:id/counter-review"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "quotes",
                                action: "write",
                              }}
                              feature="Counter Review"
                              message="Counter Review requires the 'quotes.write' permission."
                            >
                              <TravelQuoteCounterReview />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      {/* Back-compat: old notifications linked /travel/quotes/:id (no route
                  ?? ? 404). Redirect to the Quote Builder. More-specific routes above
                  (/builder, /:id/counter-review) still win via route ranking. */}
                      <Route
                        path="travel/quotes/:id"
                        element={
                          <TravelOnly>
                            <QuoteIdRedirect />
                          </TravelOnly>
                        }
                      />
                      {/* PRD 7  Flight quick-quote fallback for the Chrome flight plugin.
                  Manual quote flow stays on /travel/flights/quote. */}
                      <Route
                        path="travel/flights/quote"
                        element={
                          <TravelOnly>
                            <TravelFlightQuoteAgent />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/flight-offer-image"
                        element={
                          <TravelOnly>
                            <TravelFlightOfferImageGenerator />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/invoices-admin"
                        element={
                          <TravelOnly>
                            <TravelInvoicesAdmin />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/tally/view/custom/:customLedgerId"
                        element={
                          <TravelTallyOnly>
                            <TravelTallyLedgerViewPage />
                          </TravelTallyOnly>
                        }
                      />
                      <Route
                        path="travel/tally/view/:ledgerView"
                        element={
                          <TravelTallyOnly>
                            <TravelTallyLedgerViewPage />
                          </TravelTallyOnly>
                        }
                      />
                      <Route
                        path="travel/tally/ledger"
                        element={
                          <TravelTallyOnly>
                            <TallyLedgerPage />
                          </TravelTallyOnly>
                        }
                      />
                      <Route path="travel/tally/mappings" element={<TravelTallyOnly><TallyLedgerPage showMappingsOnly /></TravelTallyOnly>} />
                      <Route
                        path="travel/tally/settings"
                        element={
                          <TravelTallyOnly>
                            <VoucherMasterSetupPage />
                          </TravelTallyOnly>
                        }
                      />
                      <Route
                        path="travel/tally/company-setup"
                        element={
                          <TravelTallyOnly>
                            <TallyCompanySetupPage />
                          </TravelTallyOnly>
                        }
                      />
                      <Route path="travel/tally/sync-queue" element={<TravelTallyOnly><TallySyncQueuePage /></TravelTallyOnly>} />
                      <Route path="travel/tally/sync-history" element={<TravelTallyOnly><TallySyncHistoryPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/sync-errors" element={<TravelTallyOnly><TallySyncErrorsPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/masters/vouchers" element={<TravelTallyOnly><TallyVoucherTypesPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/masters/groups" element={<TravelTallyOnly><TallyLedgerGroupsPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/masters/cost-centres" element={<TravelTallyOnly><TallyCostCentresPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/masters" element={<TravelTallyOnly><TallyMastersPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/masters/payment-accounts" element={<TravelTallyOnly><TallyPaymentAccountsPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/masters/tax" element={<TravelTallyOnly><TallyTaxMastersPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/mapping/expense" element={<TravelTallyOnly><TallyExpenseMappingPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/mapping/party" element={<TravelTallyOnly><TallyPartyMappingPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/mapping/service" element={<TravelTallyOnly><TallyServiceMappingPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/mapping/payment" element={<TravelTallyOnly><TallyPaymentMappingPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/mapping/tax" element={<TravelTallyOnly><TallyTaxMappingPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/mapping/voucher" element={<TravelTallyOnly><TallyVoucherMappingPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/export" element={<TravelTallyOnly><TallyExportPreviewPage /></TravelTallyOnly>} />
                      <Route path="travel/tally/export/:tripId" element={<TravelTallyOnly><TallyExportPreviewPage /></TravelTallyOnly>} />
                      <Route
                        path="travel/tally"
                        element={
                          <TravelTallyOnly>
                            <TallyHomePage />
                          </TravelTallyOnly>
                        }
                      />
                      {/* PRD_TRAVEL_BILLING G022 (FR-3.5.e)  supplier-payable batch
                  ops surface. Lists / approves / sends / settles batches +
                  bank-friendly CSV export. */}
                      <Route
                        path="travel/payable-batches"
                        element={
                          <TravelOnly>
                            <TravelPayableBatches />
                          </TravelOnly>
                        }
                      />
                      {/* PRD_TRAVEL_BILLING G024 (FR-3.6.c)  settlement-timeline
                  Gantt view (inflow + outflow on one date axis). */}
                      <Route
                        path="travel/settlements/gantt"
                        element={
                          <TravelOnly>
                            <TravelSettlementGantt />
                          </TravelOnly>
                        }
                      />
                      {/* Arc 2 #901 slice 7  cross-invoice milestone dashboard.
                  Operator-facing aggregate of upcoming/overdue payment
                  milestones across all travel invoices. */}
                      <Route
                        path="travel/milestones"
                        element={
                          <TravelOnly>
                            <TravelMilestoneTracker />
                          </TravelOnly>
                        }
                      />
                      {/* Q9  travel 2-way WhatsApp chat (Wati transport). The sidebar
                  WhatsApp item lands here; the read-only dispatch log moved to
                  the /log sub-path (linked from the chat's status strip).
                  TravelOnly bounces wellness/generic tenants on both. */}
                      <Route
                        path="travel/whatsapp"
                        element={
                          <TravelOnly>
                            <TravelWhatsAppChat />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/whatsapp/log"
                        element={
                          <TravelOnly>
                            <TravelWhatsAppLog />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/whatsapp/templates"
                        element={
                          <TravelOnly>
                            <TravelWhatsAppTemplates />
                          </TravelOnly>
                        }
                      />
                      {/* Arc 2 #903  cross-supplier A/P review (all payables across
                  all suppliers in one table, distinct from per-supplier expand
                  on SuppliersAdmin). Placeholder client-side fan-out fetch
                  until slice 6 consolidating endpoint ships. */}
                      <Route
                        path="travel/payables"
                        element={
                          <TravelOnly>
                            <TravelPayables />
                          </TravelOnly>
                        }
                      />
                      {/* #905 slice 3  TravelCommissionProfile CRUD admin. Backend
                  GET is verifyToken-only (any role can view); write gates are
                  enforced client-side via canWrite (ADMIN/MANAGER) and the
                  Delete button (ADMIN-only) inside the page. No RoleGuard
                  wrap mirrors the MilestoneTracker / Payables pattern. */}
                      <Route
                        path="travel/commission-profiles"
                        element={
                          <TravelOnly>
                            <TravelCommissionProfilesAdmin />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/religious-packets"
                        element={
                          <TravelOnly>
                            <TravelReligiousPackets />
                          </TravelOnly>
                        }
                      />
                      {/* T16  dedicated TMC catalogue admin page; the
                  Promote-to-active surface is also retained as a sub-panel
                  inside DiagnosticBuilder's EngineWeights tab for now. */}
                      <Route
                        path="travel/tmc/catalogue"
                        element={
                          <TravelOnly>
                            <TravelTmcCatalogueAdmin />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/itineraries/:id"
                        element={
                          <TravelOnly>
                            <TravelItineraryWorkspace />
                          </TravelOnly>
                        }
                      />
                      {/* The day planner is no longer a separate page — it is
                          the workspace's Plan tab. Kept as a redirect so
                          bookmarks and the older "Day planner" links still
                          land somewhere sensible. */}
                      <Route
                        path="travel/itineraries/:id/edit"
                        element={<ItineraryEditRedirect />}
                      />
                      <Route
                        path="travel/leads/:contactId"
                        element={
                          <TravelOnly>
                            <TravelLeadDetail />
                          </TravelOnly>
                        }
                      />
                      {/* Arc 2 #904 slice  InboundLeads admin (STUB client-side
                  filter pending dedicated GET endpoint). Operator surface
                  for inbound webhook-ingested leads (Voyagr / web form /
                  WhatsApp / ads / adsgpt / metaads / manual). No RoleGuard
                  wrap  page is view-by-default and Convert-to-Lead routes
                  to /leads/:contactId which carries its own gates. */}
                      <Route
                        path="travel/inbound-leads"
                        element={
                          <TravelOnly>
                            <TravelInboundLeads />
                          </TravelOnly>
                        }
                      />
                      {/* Phase 3 Visa Sure scaffolding (cluster B3)  placeholder shells.
                  Real implementation gated on product calls in
                  docs/PRD_VISA_SURE_PHASE_3.md 5 + 9. */}
                      <Route
                        path="travel/visa"
                        element={
                          <TravelOnly>
                            <TravelVisaDashboard />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/visa/applications"
                        element={
                          <TravelOnly>
                            <TravelVisaApplications />
                          </TravelOnly>
                        }
                      />
                      {/* Phase 3 FR-4 advisor dashboard  per-application drilldown
                  from the Applications list. SHELL only; backend GET
                  /api/travel/visa/applications/:id (PRD 3 FR-5) pending. */}
                      <Route
                        path="travel/visa/applications/:applicationId"
                        element={
                          <TravelOnly>
                            <TravelVisaAdvisorDashboard />
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel/visa/checklists"
                        element={
                          <TravelOnly>
                            <TravelVisaChecklists />
                          </TravelOnly>
                        }
                      />
                      {/* Phase 3 FR-7 analytics SHELL (V16-V18)  backend
                  /api/travel/reports/visa wiring pending (cluster B3). */}
                      <Route
                        path="travel/visa/reports"
                        element={
                          <TravelOnly>
                            <TravelVisaReports />
                          </TravelOnly>
                        }
                      />
                      {/* Phase 3 Visa Sure embassy-rules admin (tick #178)  consumes
                  /api/embassy-rules CRUD shipped tick #175 (commit 05587ac7).
                  ADMIN-only per backend POST/PUT/DELETE gates. */}
                      <Route
                        path="travel/visa/embassy-rules"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "visa",
                                action: "manage",
                              }}
                              feature="Embassy Rules"
                              message="Embassy Rules admin requires the 'visa.manage' permission."
                            >
                              <TravelVisaEmbassyRulesAdmin />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      {/* G107  Visa Sure rejection-recovery program admin (PRD FR-7).
                  ADMIN+MANAGER CRUD backend; non-write roles see read-only cards. */}
                      <Route
                        path="travel/visa/recovery-programs"
                        element={
                          <TravelOnly>
                            <TravelVisaRecoveryProgram />
                          </TravelOnly>
                        }
                      />
                      {/* Phase 1 TMC curriculum-mappings admin (tick #181)  consumes
                  /api/travel-curriculum CRUD shipped tick #180 (commit 6d5919a8).
                  ADMIN-only per backend POST/PUT/DELETE gates. TMC vertical
                  (school-trip pitch deck), NOT under Visa Sure. */}
                      <Route
                        path="travel/curriculum-mappings"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "curriculum",
                                action: "delete",
                              }}
                              feature="Curriculum Mappings"
                              message="Curriculum Mappings admin requires the 'curriculum.delete' permission."
                            >
                              <TravelCurriculumAdmin />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      {/* TMC school term calendar admin  ADMIN-only per backend gates. */}
                      <Route
                        path="travel/school-terms"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "school_terms",
                                action: "delete",
                              }}
                              feature="School Term Calendar"
                              message="School Term Calendar requires the 'school_terms.delete' permission."
                            >
                              <TravelSchoolTermCalendar />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      {/* Brochure Engine ? agentic-orchcrm integration. AI orchestration
                  engine that turns a brief into a multi-page A4 travel brochure
                  PDF. Marketing-read gated for parity with the sidebar entry. */}
                      <Route
                        path="travel/brochures"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "marketing",
                                action: "read",
                              }}
                              feature="Brochure Engine"
                              message="Brochure Engine requires the 'marketing.read' permission."
                            >
                              <TravelBrochureEngine />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      <Route
                        path="travel-stall"
                        element={
                          <TravelOnly>
                            <RoleGuard
                              requiredPermission={{
                                module: "reports",
                                action: "read",
                              }}
                              feature="Travel Stall Dashboard"
                              message="Travel Stall Dashboard requires the 'reports.read' permission."
                            >
                              <TravelStallDashboard />
                            </RoleGuard>
                          </TravelOnly>
                        }
                      />
                      {/* #341: catch-all for unmapped or wrong-prefix URLs. Renders
                  inside the layout chrome so the user keeps the sidebar +
                  header. Pre-fix the SPA returned a blank <main>; now we
                  show a real 404 with a path suggestion when applicable. */}
                      <Route path="*" element={<NotFound />} />
                    </Route>
                    </Routes>
                  </Suspense>
                  </RouteErrorBoundary>
                </ProductTourProvider>
              </BrowserRouter>
            </ActiveSubBrandProvider>
          </NotifyProvider>
        </SearchQueryProvider>
      </AuthContext.Provider>
    </ThemeContext.Provider>
  );
}

import {
  Children,
  Fragment,
  isValidElement,
  useContext,
  useState,
  useRef,
  useLayoutEffect,
  useEffect,
  useCallback,
  useMemo,
} from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { createPortal } from "react-dom";
import { clearDashboardNavigation } from "../utils/dashboardNavigation";
import { io } from "socket.io-client";
import {
  Users,
  LayoutDashboard,
  Briefcase,
  Settings,
  Send,
  Inbox as InboxIcon,
  Mail,
  BarChart3,
  Code,
  FileDigit,
  Database,
  Network,
  GitBranch,
  Target,
  CheckSquare,
  UserPlus,
  UserCheck,
  Trash2,
  Building2,
  Receipt,
  Ticket,
  UsersRound,
  FileText,
  FileSpreadsheet,
  IndianRupee,
  Trophy,
  ShoppingBag,
  Radio,
  PanelTop,
  Calendar,
  Shield,
  ShieldCheck,
  ScrollText,
  TrendingUp,
  BookOpen,
  PenTool,
  Pill,
  ClipboardList,
  MessageSquare,
  Eye,
  BadgePercent,
  FileSignature,
  Award,
  CreditCard,
  Sparkles,
  ExternalLink,
  Link2,
  PhoneCall,
  Stethoscope,
  HeartPulse,
  Bell,
  Clock,
  History,
  Crown,
  Wallet as WalletIcon,
  Gift,
  TicketPercent,
  Coins,
  QrCode,
  Loader2,
  // Wave 11 Agent HH  Inventory backbone admin entries
  Layers,
  Truck,
  Handshake,
  ArrowDownToLine,
  Recycle,
  Package,
  // Wave 2 Agent II  POS / Cash Register / Shift / Sale
  Calculator,
  // Used by the dynamic page-catalog ?? ? sidebar icon lookup for /portal
  UserCircle,
  // #898  Campaigns sidebar surfacing (Email / SMS / Push)
  Megaphone,
  // Travel CRM vertical (Day 1 scaffolding  Phase 1 per docs/TRAVEL_CRM_PRD.md 7)
  Compass,
  ClipboardCheck,
  Map as MapIcon,
  MapPin,
  Luggage,
  Plane,
  Key,
  // Phase 3 Visa Sure scaffolding (cluster B3)  admin-only sidebar group
  Stamp,
  BadgeCheck,
  // Phase 1 TMC curriculum-mappings admin (tick #181)  consumes
  // /api/travel-curriculum CRUD shipped tick #180 (commit 6d5919a8).
  GraduationCap,
  // Per-sub-brand BrandKit admin entry  consumes /api/brand-kits CRUD
  // (backend commit e4783e0).
  Palette,
  // RateHawk hotel-search admin entry  consumes /api/ratehawk (backend
  // commit be67789, tick #103).
  Hotel,
  // Booking.com / Expedia hotel-search admin entry  consumes
  // /api/booking-expedia (backend commit bb33cbe, tick #105). 4th and
  // FINAL cap-consumer UI in the wrapper-route series.
  BedDouble,
  // Arc 2 Travel Gap #907 slice 5/N  SightseeingMaster nav entry icon.
  // Sightseeing is framed as "the 6th category in Cost Master" per #907,
  // so the entry sits adjacent to Cost Master in renderTravelNav.
  Camera,
  // Arc 2 Travel Gap #907 slice 8/N  ItineraryTemplates nav entry icon.
  // Reusable itinerary template scaffolds  placed adjacent to Sightseeing
  // Master because both are #907 admin pages.
  LayoutTemplate,
  // S49 (TRAVEL_BIG_SCOPE_BACKLOG)  QuoteTemplates nav entry icon. Stack
  // of templates motif; sibling to FileText (Quotes). ADMIN+MANAGER gated.
  FileStack,
  // S55 (TRAVEL_BIG_SCOPE_BACKLOG)  CancellationPolicies nav entry icon.
  // Ban-circle motif matches cancellation / refund semantics. ADMIN+MANAGER
  // gated to mirror the backend POST/PATCH RBAC posture.
  Ban,
  // TravelSubBrandSwitcher  caret on the custom (non-native) sub-brand
  // dropdown trigger, replacing the native <select> so switching brands
  // can't race against an OS-rendered popup.
  ChevronDown,
  // RAG Knowledge Base for travel brochures — admin connects Google Drive
  // and syncs PDFs so TMC diagnostics can recommend trips with AI.
  Brain,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { AuthContext } from "../App";
import { fetchApi } from "../utils/api";
import { launchAdsGptAs, ADSGPT_DASHBOARD } from "../utils/adsgpt";
import { launchCallifiedSSO } from "../utils/callified";
import { useNotify } from "../utils/notify";
import { useActiveSubBrand } from "../utils/subBrand";
import { usePermissions } from "../hooks/usePermissions";
import { getWellnessBookingMode, withWellnessBookingMode } from "../utils/wellnessBookingMode";
import {
  getGenericAccessByPath,
  isTenantPageHidden,
  TRAVEL_SIDEBAR_PERMISSION_BY_PATH,
} from "../utils/sidebarSearch";
// Branding refactor (2026-07-08): the sidebar shows exactly ONE logo, driven
// by the fallback-resolved effective brand for the active sub-brand  never
// a separate, always-on tenant-wide logo stacked alongside a sub-brand logo.
import { useEffectiveBrand } from "../hooks/useEffectiveBrand";
import { getDomainBranding } from "../utils/domainBranding";
import { pathWithDateRange, readDateRange } from "../utils/dateRangeNavigation";

// T2.1: focus trap selector. Limited to actually-focusable elements inside the
// drawer (anchors, buttons, [tabindex]). Used by the focus-trap effect below
// when the drawer is open below 1100px so Tab cycles within the drawer instead of
// escaping to the (visually hidden) main content.
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';
const ITINERARIES_LAST_LIST_URL_KEY = "travel.itineraries.lastListUrl";
const DIAGNOSTICS_LAST_LIST_URL_KEY = "travel.diagnostics.lastListUrl";
const TRIPS_LAST_LIST_URL_KEY = "travel.trips.lastListUrl";
const WEBCHECKINS_LAST_LIST_URL_KEY = "travel.webcheckins.lastListUrl";
const COST_MASTER_LAST_LIST_URL_KEY = "travel.costMaster.lastListUrl";
const SIGHTSEEING_LAST_LIST_URL_KEY = "travel.sightseeing.lastListUrl";
const ITINERARY_TEMPLATES_LAST_LIST_URL_KEY = "travel.itineraryTemplates.lastListUrl";
const MARKUP_RULES_LAST_LIST_URL_KEY = "travel.markupRules.lastListUrl";
const TRAVEL_LAST_LIST_URL_KEYS = {
  "/travel/commission-profiles": "travel.commissionProfiles.lastListUrl",
  "/travel/quotes-admin": "travel.quotes.lastListUrl",
  "/travel/quote-templates": "travel.quoteTemplates.lastListUrl",
  "/travel/cancellation-policies": "travel.cancellationPolicies.lastListUrl",
  "/travel/curriculum-mappings": "travel.curriculumMappings.lastListUrl",
  "/travel/pipeline": "travel.pipeline.lastListUrl",
  "/travel/invoices-admin": "travel.invoices.lastListUrl",
  "/travel/payables": "travel.payables.lastListUrl",
};

const Sidebar = ({
  mobileOpen = false,
  onMobileClose = () => { },
  isMobileViewport = false,
}) => {
  const { user, tenant } = useContext(AuthContext);
  const notify = useNotify();
  const navigate = useNavigate();
  const { activeSubBrand, setActiveSubBrand } = useActiveSubBrand();
  // Branding refactor (2026-07-08): fallback-resolved effective brand for
  // the active sub-brand (subBrand kit ?? ? tenant default-brand ?? ?
  // Tenant.logoUrl/brandColor ?? ? system default). This is the SINGLE source
  // the sidebar's one logo reads from  non-travel tenants pass subBrand=null
  // and get the tenant-wide kit / Tenant.logoUrl, unchanged from before.
  const { effective: effectiveBrand } = useEffectiveBrand(
    tenant?.vertical === "travel" ? activeSubBrand : null,
    tenant?.id,
  );
  const role = user?.role || "USER";
  const isAdmin = role === "ADMIN";
  const isManager = role === "ADMIN" || role === "MANAGER";
  // Customer-tier = actual end customers. Drives the `customerOnly`
  // page-catalog flag (Buy Gift Cards, My Transactions) so staff don't see
  // customer-facing storefront entries in their nav.
  //
  // Read from userType, not role: staff are role USER / userType STAFF, so
  // testing `role === "USER"` classed every doctor, nurse and telecaller as a
  // customer. Role is still consulted for CUSTOMER because one legacy
  // customer carries role USER with the customer userType.
  const isCustomerTier =
    String(user?.userType || "").toUpperCase() === "CUSTOMER" || role === "CUSTOMER";
  const wellnessRole = user?.wellnessRole || null;
  const subBrandAccess = (() => {
    if (isAdmin) return null;
    const raw = user?.subBrandAccess;
    if (raw === null || raw === undefined || raw === "") return null;
    try {
      // /auth/login, /auth/me and /auth/2fa/verify expose the effective
      // Travel scope as an array. Keep accepting the historical JSON-string
      // shape so existing persisted sessions continue to work after deploy.
      const arr = Array.isArray(raw) ? raw : JSON.parse(raw);
      if (!Array.isArray(arr)) return null;
      // An explicit empty scope is deny-all, not full access. This mirrors
      // travelGuards.getSubBrandAccessSet() on the backend.
      if (arr.length === 0) return [];
      return arr;
    } catch {
      // Match the backend's malformed-JSON behavior and fail closed.
      return [];
    }
  })();
  // RBAC: fine-grained permission gate for new sidebar entries. Legacy
  // adminOnly / managerOnly / wellnessRoles continue to work as before;
  // requiredPermission stacks on top  only hides an entry once permissions
  // have RESOLVED (permissionsReady) so admin users don't see a flash of an
  // empty sidebar during the first 100ms of /auth/me/permissions resolving.
  const {
    hasPermission,
    hasAnyPermission,
    isReady: permissionsReady,
    error: permissionsError,
    permissions,
    roles,
    isOwner: isOwnerSession,
    userType: permissionUserType,
    refresh: refreshPermissions,
  } = usePermissions();
  const canOpenSettings = permissionsReady && [
    ['settings', 'read'],
    ['settings', 'manage'],
    ['notification_settings', 'read'],
    ['notifications', 'read'],
  ].some(([module, action]) => hasPermission(module, action));
  const isWellness = tenant?.vertical === "wellness";
  const isTravel = tenant?.vertical === "travel";
  const isGeneric = !isWellness && !isTravel;
  const [openWellnessGroup, setOpenWellnessGroup] = useState(null);
  const [openGenericGroup, setOpenGenericGroup] = useState(null);
  // Travel groups stay expanded by default to keep the full navigation
  // discoverable, while allowing each product area to be collapsed in place.
  const [openTravelSections, setOpenTravelSections] = useState({});
  const [isTravelCollapsed, setIsTravelCollapsed] = useState(false);
  // The compact rail is a desktop preference. A drawer needs full labels and
  // nested links even if the operator collapsed the sidebar before resizing.
  const isTravelRailCollapsed = isTravelCollapsed && !isMobileViewport;
  const location = useLocation();

  // Generic navigation uses the same one-level flyout pattern as Wellness.
  // Always close the active flyout after navigation, including redirects and
  // browser history changes that do not originate from a submenu click.
  useEffect(() => {
    setOpenGenericGroup(null);
    setOpenWellnessGroup(null);
  }, [location.pathname]);

  useEffect(() => {
    if (isMobileViewport && !mobileOpen) {
      setOpenGenericGroup(null);
      setOpenWellnessGroup(null);
    }
  }, [isMobileViewport, mobileOpen]);

  // T2.1: ref to the <aside> so the focus-trap effect below can locate
  // focusable descendants. Also used to read the drawer's bounding rect for
  // the click-outside check on the backdrop.
  const asideRef = useRef(null);

  // T2.1 (extends #228): ESC closes the mobile drawer (a11y). Also auto-close
  // on route change so navigating from the drawer doesn't leave it stuck open
  // over the destination page.
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e) => {
      if (e.key === "Escape") onMobileClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen, onMobileClose]);

  useEffect(() => {
    if (mobileOpen) onMobileClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  // T2.1: focus trap + initial-focus. When the drawer opens below 1100px, move
  // focus to the first focusable element inside it (skipping the brand
  // header which has no interactive elements) and intercept Tab/Shift-Tab so
  // focus cycles within the drawer. Closing the drawer returns focus to the
  // hamburger  that side is handled in Layout.jsx via toggleRef.
  useEffect(() => {
    if (!mobileOpen || !isMobileViewport) return undefined;
    const aside = asideRef.current;
    if (!aside) return undefined;

    // Initial focus  defer one frame so the slide-in transition has started
    // and the element is actually visible / scrollable into view.
    const focusables = () =>
      Array.from(aside.querySelectorAll(FOCUSABLE_SELECTOR));
    const initialFocusFrame = requestAnimationFrame(() => {
      const first = focusables()[0];
      first?.focus();
    });

    const onTabKey = (e) => {
      if (e.key !== "Tab") return;
      const list = focusables();
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      // Shift-Tab on first ?? ? wrap to last
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
        return;
      }
      // Tab on last ?? ? wrap to first
      if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onTabKey);
    return () => {
      cancelAnimationFrame(initialFocusFrame);
      document.removeEventListener("keydown", onTabKey);
    };
  }, [mobileOpen, isMobileViewport]);

  // #392: Live sidebar counters. Previously counters were stale until
  // a manual page reload (initial-fetch-on-mount only). Strategy:
  //   1. One initial fetch on mount populates the badges.
  //   2. Subscribe to the same socket events the rest of the app uses
  //      (deal_updated, marketplace_lead_imported, marketplace_lead_new,
  //      booking_created) and bump the relevant counters locally.
  //   3. Re-fetch every 60s as a fallback in case a socket event is
  //      missed (nginx not proxying socket.io, brief disconnects).
  const [counts, setCounts] = useState({
    leads: 0,
    tasks: 0,
    tickets: 0,
    inbox: 0,
  });
  // #529 / #530 (BUG-001): pen-test observed 390+ requests in 2 minutes
  // against the four sidebar count endpoints when the dashboard was idle 
  // ~3/sec instead of the 4/min the 60s polling interval implies. Root
  // cause: the previous shape took `user` (an object reference from
  // AuthContext) as a useCallback + useEffect dep. Because AuthContext's
  // provider re-creates its value object on every App render (no useMemo),
  // every consumer sees `user` as a "new reference" each time, even
  // though the underlying user.id never changed. That cascaded into:
  //   1. refreshCounts useCallback re-creates (new fn ref)
  //   2. useEffect cleanup runs (clearInterval + socket.disconnect)
  //   3. useEffect body runs again  fires refreshCounts() AND opens a
  //      fresh socket AND sets a new 60s interval
  // Anything in the parent tree that re-rendered (notifications, route
  // change, theme toggle, in-flight fetches) thus fired four extra HTTP
  // requests + a socket reconnect. On a busy page that adds up fast.
  //
  // Two-part fix:
  //    refreshCounts moves into a ref so the function identity stays
  //     stable across renders (the body still closes over the latest
  //     in-memory state).
  //    useEffect depends only on `user?.id`  a primitive that's stable
  //     across re-renders unless the actual user changes. Cleanup +
  //     re-mount fires once per real session change, not per render.
  //
  // The pen-test's secondary observation about retry-on-400 was wrong
  // about cause: fetchApi has no retry logic (utils/api.js), and the
  // three filter values (status=Lead / PENDING / OPEN) are all accepted
  // by the backend (Lead matches contacts enum, tasks normalises
  // PENDING?? ?Pending per #436, tickets ignores ?status entirely). The
  // storm was 100% the dep-cycle re-mount loop above.
  const refreshCountsRef = useRef(null);
  refreshCountsRef.current = async () => {
    if (!user) return;
    const safeLen = (p) =>
      p
        .then((r) => (Array.isArray(r) ? r.length : (r?.total ?? 0)))
        .catch(() => null);
    // #509: pass {silent:true} so transient 503s on these background polls
    // don't pile up "Server error" toasts. safeLen's .catch(()=>null) already
    // keeps previous count on failure; the toast was redundant noise. The
    // fetchApi docstring at utils/api.js:107-109 explicitly recommends
    // {silent} for background-poll callsites.
    const [leads, tasks, tickets, inbox] = await Promise.all([
      // Keep the All Leads badge aligned with the Generic Leads page, which
      // intentionally includes every CRM contact/status in its workspace.
      // Non-generic verticals continue to apply their normal status filter;
      // the backend only honors includeCrmStatuses for Generic CRM.
      safeLen(fetchApi("/api/contacts?status=Lead&includeCrmStatuses=true&count=1", { silent: true })),
      safeLen(fetchApi("/api/tasks?status=PENDING&count=1", { silent: true })),
      safeLen(fetchApi("/api/tickets?status=OPEN&count=1", { silent: true })),
      safeLen(fetchApi("/api/email?unread=1", { silent: true })),
    ]);
    setCounts((prev) => ({
      leads: leads ?? prev.leads,
      tasks: tasks ?? prev.tasks,
      tickets: tickets ?? prev.tickets,
      inbox: inbox ?? prev.inbox,
    }));
  };
  // Stable wrapper for socket / interval handlers  they call through the
  // ref so the latest closure runs but the function identity itself never
  // changes. Lint-disable: the dep array intentionally omits the ref
  // (refs are stable by React contract).
  const refreshCounts = useCallback(() => {
    if (refreshCountsRef.current) refreshCountsRef.current();
  }, []);

  // Simple debounce helper for socket events (v3.7.16 perf fix)
  // Prevents rapid socket events (e.g. bulk import) from triggering
  // 50+ NavLink re-evaluations. Debounce horizon is 300ms  batches
  // events closer than 300ms apart into one re-render.
  const createDebouncedSetter = (delay = 300) => {
    let timeoutId = null;
    let pendingUpdates = null;
    return (updateFn) => {
      pendingUpdates = updateFn;
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        if (pendingUpdates) pendingUpdates();
        pendingUpdates = null;
      }, delay);
    };
  };
  const debouncedSetCounts = useRef(createDebouncedSetter(300)).current;

  useEffect(() => {
    if (!user) return;
    refreshCounts();
    const handleInboxUnreadChange = (event) => {
      const delta = Number(event.detail?.delta);
      if (!Number.isFinite(delta) || delta === 0) return;
      setCounts((current) => ({ ...current, inbox: Math.max(0, current.inbox - delta) }));
    };
    window.addEventListener("crm:inbox-unread-changed", handleInboxUnreadChange);
    // 60s safety-net polling  covers cases where the socket can't connect
    // (nginx without /socket.io proxy) or events are missed during reconnects.
    const intervalId = setInterval(refreshCounts, 60000);

    // Live socket bumps  using the same single-namespace io('/') pattern as
    // NotificationBell. Failures are silent so the polling fallback owns
    // correctness. (v3.7.16: socket events are now debounced to reduce
    // re-renders from rapid bulk imports).
    const socket = io("/", { reconnection: false, timeout: 5000 });
    socket.on("connect_error", () => { });
    socket.on("error", () => { });
    socket.on("marketplace_lead_imported", () =>
      debouncedSetCounts(() =>
        setCounts((c) => ({ ...c, leads: c.leads + 1 })),
      ),
    );
    socket.on("marketplace_lead_new", (p) =>
      debouncedSetCounts(() =>
        setCounts((c) => ({ ...c, leads: c.leads + (p?.count || 1) })),
      ),
    );
    socket.on("email_received", () =>
      debouncedSetCounts(() =>
        setCounts((c) => ({ ...c, inbox: c.inbox + 1 })),
      ),
    );
    socket.on("lead_created", () =>
      debouncedSetCounts(() =>
        setCounts((c) => ({ ...c, leads: c.leads + 1 })),
      ),
    );
    socket.on("task_created", () =>
      debouncedSetCounts(() =>
        setCounts((c) => ({ ...c, tasks: c.tasks + 1 })),
      ),
    );
    socket.on("ticket_created", () =>
      debouncedSetCounts(() =>
        setCounts((c) => ({ ...c, tickets: c.tickets + 1 })),
      ),
    );
    // Generic invalidation event  any module can emit and we re-fetch.
    socket.on("sidebar_counts_changed", () => refreshCounts());

    // #625: cross-component invalidation via DOM CustomEvent. Pages that
    // mutate tasks/tickets/etc. dispatch `sidebar:counts-changed` on window
    // to force the badge to re-fetch  the existing socket event above only
    // covers `*_created` (no server emit on `*_completed` today). Listening
    // here means a Tasks-page completion ripples into the Sidebar without a
    // page reload (the audit-trail bug in #625).
    const onLocalInvalidate = () => refreshCounts();
    window.addEventListener("sidebar:counts-changed", onLocalInvalidate);

    return () => {
      window.removeEventListener("crm:inbox-unread-changed", handleInboxUnreadChange);
      clearInterval(intervalId);
      socket.disconnect();
      window.removeEventListener("sidebar:counts-changed", onLocalInvalidate);
    };
    // Depend only on user?.id  a primitive that ONLY changes on real
    // login/logout. refreshCounts is now a stable useCallback (deps: []).
    // exhaustive-deps WANTS the full `user` object here; depending on it
    // is exactly the bug the storm-fix above unwound.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, refreshCounts]);

  // #625 (FIXED v3.7.16): re-fetch sidebar counters when the route changes.
  // Previous logic: (original mount fetch + 60s polling) + route-change fetch.
  // Issue: 4 unnecessary API calls on every navigation, causing sidebar lag.
  // New logic: 60s polling + socket events cover normal use cases. Cross-page
  // mutations (mark task complete, navigate away) can wait for the next 60s
  // tick or socket event. Clients who need immediate visibility use the
  // window.dispatchEvent('sidebar:counts-changed') invalidation mechanism
  // (line 298) which is already wired in forms/modals. Removing this effect
  // eliminates ~4 requests per navigation.
  // Disabled to improve sidebar performance  60s safety interval covers stale reads.
  // If stale reads resurface, re-enable with higher debounce (5s instead of immediate).

  // #151: persist sidebar scroll across re-renders. The browser usually does this
  // for free, but route-driven re-renders sometimes cause the nav to reset to top
  // (reproducible via items in the lower part of the sidebar). useLayoutEffect
  // restores the saved scrollTop synchronously after every render, so users keep
  // the position they last scrolled to.
  const navRef = useRef(null);
  const scrollRef = useRef(0);
  useLayoutEffect(() => {
    if (navRef.current && scrollRef.current > 0) {
      navRef.current.scrollTop = scrollRef.current;
    }
  }, []);
  // Self-heal a stale/invalid active sub-brand. The selection persists in
  // sessionStorage, which SURVIVES a logout?? ?login in the SAME tab  so an
  // admin who picked "RFU", logged out, and logged back in as a TMC-only
  // manager would inherit activeSubBrand="rfu". Since that manager can't
  // access RFU, the brand-scoped nav would then hide ALL their own items
  // (including "TMC Trips") and the dashboard would scope to a brand they
  // don't own. When the persisted brand isn't in the current user's access
  // set, reset it to "All". Travel-only; generic/wellness never set a brand.
  useEffect(() => {
    if (
      isTravel &&
      activeSubBrand &&
      subBrandAccess !== null &&
      !subBrandAccess.includes(activeSubBrand)
    ) {
      setActiveSubBrand(null);
      return;
    }
    // Single-brand-scoped user (e.g. an "RFU Advisor" with
    // subBrandAccess=["rfu"]): there's no switcher to pick a brand from (see
    // soleBrand below), so without this, activeSubBrand stays null forever
    // and branding/data silently falls through to the tenant-wide default
    // even though the read-only "RFU" chip visually claims they're on RFU.
    // Auto-select their one accessible brand so branding + scoping actually
    // match what the chip shows. Multi-brand users are untouched  they
    // pick explicitly via the switcher.
    if (
      isTravel &&
      !activeSubBrand &&
      subBrandAccess !== null &&
      subBrandAccess.length === 1
    ) {
      setActiveSubBrand(subBrandAccess[0]);
    }
  }, [isTravel, activeSubBrand, subBrandAccess, setActiveSubBrand]);
  // Stable identity for the sub-brand switcher's onChange  without this,
  // Sidebar's frequent unrelated re-renders (60s count poll, socket events)
  // hand the switcher a brand-new handler each time. Debounced (250ms) so a
  // rapid run of clicks collapses into one actual switch (the last one)
  // instead of firing a network request per click.
  //
  // The switcher itself is a custom (non-native) dropdown  see
  // TravelSubBrandSwitcher below  specifically so this async round-trip
  // (network validation + the destination page's own re-render) can happen
  // without any native OS popup around to visually race against it, the
  // way a native <select> did.
  const subBrandDebounceRef = useRef(null);
  useEffect(() => () => clearTimeout(subBrandDebounceRef.current), []);
  const handleSubBrandChange = useCallback(
    (next) => {
      clearTimeout(subBrandDebounceRef.current);
      subBrandDebounceRef.current = setTimeout(async () => {
        if (!next) {
          setActiveSubBrand(null);
          navigate("/travel");
          return;
        }
        try {
          await fetchApi("/api/travel/session/switch-brand", {
            method: "POST",
            body: JSON.stringify({ subBrand: next }),
          });
          setActiveSubBrand(next);
          navigate("/travel");
        } catch {
          // Rejected (403 SUB_BRAND_FORBIDDEN) or invalid (400): the error
          // toast was already shown by fetchApi. Leave the selection
          // unchanged  the controlled switcher snaps back to the prior
          // activeSubBrand.
        }
      }, 250);
    },
    [setActiveSubBrand, navigate],
  );
  const defaultBranding = getDomainBranding();
  const isTmcDomain = defaultBranding.logoUrl === "/tmc.png";
  const sidebarDefaultLogoUrl = defaultBranding.faviconUrl || defaultBranding.logoUrl;
  const brand = tenant?.name || defaultBranding.name;
  // Single logo source (2026-07-08): the active sub-brand's fallback-resolved
  // logo when one exists, else the tenant-wide default  never both shown
  // at once. Non-travel tenants (effectiveBrand always resolved with
  // subBrand=null) get exactly the old tenant.logoUrl behaviour.
  const logoUrl = effectiveBrand?.logoUrl || tenant?.logoUrl || null;
  const brandColor =
    tenant?.vertical === "travel"
      ? effectiveBrand?.primaryColor || null
      : tenant?.brandColor || null;
  // Inline style applied to section labels  for travel, uses the
  // effective sub-brand color so changing brand color in Settings
  // colors the sidebar section headings (FINANCIAL, ADMIN, etc.).
  // For wellness, uses tenant.brandColor as before.
  const sectionLabelStyle = brandColor
    ? { ...sectionLabel, color: brandColor }
    : sectionLabel;

  // #631: defensive active-state. Some users reported /deal-insights,
  // /reports rendering without the active highlight
  // even though NavLink's isActive should catch them. We OR the NavLink
  // signal with an explicit segment-boundary startsWith check on the
  // current pathname so any future NavLink behavior shift (e.g. someone
  // adding `end` for a sibling) can't silently regress these top-level
  // entries. The segment boundary (next char is `/` or end-of-string)
  // prevents `/reports` from incorrectly matching `/reports-foo`.
  const segmentMatches = (current, target) => {
    if (current === target) return true;
    if (!current.startsWith(target)) return false;
    const tail = current[target.length];
    return tail === "/" || tail === undefined;
  };
  // PERF: keep these inner components' identities STABLE across re-renders.
  // Defining `const Link = (...) => {...}` inside the function body creates a
  // fresh function reference every render. React treats fresh identities as
  // a DIFFERENT component type and unmounts + remounts the entire subtree 
  // ~50-60 NavLinks for a wellness admin, each with its own internal
  // useLocation subscription + className evaluation. With Sidebar
  // re-rendering on every route change, socket counter tick, permissions
  // resolve, AdsGPT config fetch, and mobileOpen toggle, that's the
  // dominant source of sidebar lag. Fix: ref-backed impls + useMemo([], )
  // so the component identity React sees is stable, while the closure-
  // captured state (isAdmin, location, hasPermission, ) stays live.
  const linkImplRef = useRef(null);
  linkImplRef.current = ({
    to,
    icon: Icon,
    label,
    adminOnly: requestedAdminOnly,
    managerOnly: requestedManagerOnly,
    wellnessRoles,
    requiredPermission: requestedPermission,
    requiredAnyPermissions: requestedAnyPermissions,
    count,
    matchPaths = [],
    end = false,
  }) => {
    if (isTenantPageHidden(to, hiddenPagePaths)) return null;
    const canonicalAccess = !isTravel && !isWellness
      ? getGenericAccessByPath(to)
      : null;
    if (canonicalAccess?.sidebarHidden) return null;
    const adminOnly = canonicalAccess ? Boolean(canonicalAccess.adminOnly) : requestedAdminOnly;
    const managerOnly = canonicalAccess ? Boolean(canonicalAccess.managerOnly) : requestedManagerOnly;
    const requiredPermission = canonicalAccess?.requiredPermission
      || (isTravel ? TRAVEL_SIDEBAR_PERMISSION_BY_PATH[to] : null)
      || requestedPermission;
    if (canonicalAccess?.hideForAdmin && isAdmin) return null;
    if (canonicalAccess?.userOnly && isManager) return null;
    // Explicit permission grants are authoritative. The role flags are kept
    // only for legacy links that do not yet have a catalog permission.
    const requiredAnyPermissions = Array.isArray(requestedAnyPermissions)
      ? requestedAnyPermissions
      : [];
    const hasConfiguredPermission = Boolean(requiredPermission) || requiredAnyPermissions.length > 0;
    if (!hasConfiguredPermission && adminOnly && !isAdmin) return null;
    if (!hasConfiguredPermission && managerOnly && !isManager) return null;
    // wellnessRoles gates a link to specific wellnessRole values. Managers
    // and admins always pass through (mirrors the server's verifyWellnessRole
    // gate which whitelists admin/manager alongside the named clinical roles).
    if (wellnessRoles && !isManager && !wellnessRoles.includes(wellnessRole))
      return null;
    // RBAC permission gate. Hide if:
    //   - requiredPermission is set AND
    //   - EITHER permissions haven't loaded yet OR user lacks that permission
    // This is more conservative (hide-by-default) to prevent data leakage if
    // permissions fail to load or are delayed. Once permissions load, show only
    // if the user has explicit permission.
    const requiredPermissionAllowed = !requiredPermission || (to === "/settings"
      ? canOpenSettings
      : hasPermission(requiredPermission.module, requiredPermission.action));
    if (
      (requiredPermission || requiredAnyPermissions.length > 0)
      && (!permissionsReady || !requiredPermissionAllowed
        || (requiredAnyPermissions.length > 0 && !hasAnyPermission(requiredAnyPermissions)))
    ) {
      return null;
    }
    const resolvedTo =
      to === "/travel/itineraries"
        ? (() => {
          try {
            return window.sessionStorage.getItem(ITINERARIES_LAST_LIST_URL_KEY) || to;
          } catch {
            return to;
          }
        })()
        : to === "/travel/diagnostics"
          ? (() => {
            try {
              return window.sessionStorage.getItem(DIAGNOSTICS_LAST_LIST_URL_KEY) || to;
            } catch {
              return to;
            }
          })()
          : to === "/travel/trips"
            ? (() => {
              try {
                return window.sessionStorage.getItem(TRIPS_LAST_LIST_URL_KEY) || to;
              } catch {
                return to;
              }
            })()
            : to === "/travel/web-checkins"
              ? (() => {
                try {
                  return window.sessionStorage.getItem(WEBCHECKINS_LAST_LIST_URL_KEY) || to;
                } catch {
                  return to;
                }
              })()
              : to === "/travel/cost-master"
                ? (() => {
                  try {
                    return window.sessionStorage.getItem(COST_MASTER_LAST_LIST_URL_KEY) || to;
                  } catch {
                    return to;
                  }
                })()
                : to === "/travel/sightseeing"
                  ? (() => {
                    try { return window.sessionStorage.getItem(SIGHTSEEING_LAST_LIST_URL_KEY) || to; } catch { return to; }
                  })()
                  : to === "/travel/itinerary-templates"
                    ? (() => {
                      try { return window.sessionStorage.getItem(ITINERARY_TEMPLATES_LAST_LIST_URL_KEY) || to; } catch { return to; }
                    })()
                    : to === "/travel/pricing-rules"
                      ? (() => {
                        try { return window.sessionStorage.getItem(MARKUP_RULES_LAST_LIST_URL_KEY) || to; } catch { return to; }
                      })()
                      : TRAVEL_LAST_LIST_URL_KEYS[to]
                        ? (() => {
                          try { return window.sessionStorage.getItem(TRAVEL_LAST_LIST_URL_KEYS[to]) || to; } catch { return to; }
                        })()
                        : to;
    const activeTarget = to;
    const sharedDatePages = ["/dashboard", "/pipeline", "/reports"];
    // Re-selecting Dashboard must keep its current range. Other pages do not
    // replace Dashboard's saved range when navigating back to it.
    const keepDashboardRange = to === "/dashboard" && location.pathname === "/dashboard";
    const datedTo = (keepDashboardRange || (to !== "/dashboard" && sharedDatePages.includes(to) && sharedDatePages.includes(location.pathname)))
      ? pathWithDateRange(resolvedTo, readDateRange(new URLSearchParams(location.search)))
      : resolvedTo;
    const isTravelDirectLink = isTravel && (activeTarget === "/travel" || activeTarget === "/settings");
    return (
      <NavLink
        to={datedTo}
        onClick={clearDashboardNavigation}
        data-tour-nav={activeTarget}
        end={end}
        className={({ isActive }) => {
          const isPathMatch = matchPaths.some(
            (path) => location.pathname === path,
          );
          const isSegmentMatch = end ? false : segmentMatches(location.pathname, activeTarget);
          const active = isActive || isPathMatch || isSegmentMatch;
           const travelDashboardClass = isTravel && activeTarget === "/travel" ? " travel-dashboard-link" : "";
           const travelSettingsClass = isTravel && activeTarget === "/settings" ? " travel-settings-link" : "";
           return `nav-link${travelDashboardClass}${travelSettingsClass} ${active ? "active" : ""}`;
        }}
        style={navStyle}
      >
        {isTravelDirectLink ? (
          <span className="travel-nav-section-icon travel-nav-direct-icon"><Icon size={18} /></span>
        ) : <Icon size={20} />}
        <span className={isTravel ? "travel-nav-label" : undefined} style={{ flex: 1 }}>{label}</span>
        {Number.isFinite(count) && count > 0 && (
          <span style={badgeStyle} aria-label={`${count} items`}>
            {count > 99 ? "99+" : count}
          </span>
        )}
      </NavLink>
    );
  };
  const Link = useMemo(
    () =>
      function Link(props) {
        return linkImplRef.current(props);
      },
    [],
  );

  // Section  wraps a group label + its child Links so the label only renders
  // when at least one child would render. Mirrors the gating logic in
  // linkImplRef so the predicate stays in sync. Without this, custom roles
  // with all module reads revoked under "Admin" or "Platform" would still see
  // the orphan section heading sitting above an empty list. Same useRef +
  // useMemo identity-stability dance as Link so React doesn't unmount /
  // remount the subtree on every re-render.
  const wouldLinkRender = ({
    to,
    adminOnly,
    managerOnly,
    wellnessRoles: linkWellnessRoles,
    requiredPermission: requestedPermission,
    requiredAnyPermissions: requestedAnyPermissions,
  }) => {
    if (isTenantPageHidden(to, hiddenPagePaths)) return false;
    const canonicalAccess = !isTravel && !isWellness
      ? getGenericAccessByPath(to)
      : null;
    const requiredPermission = canonicalAccess?.requiredPermission
      || (isTravel ? TRAVEL_SIDEBAR_PERMISSION_BY_PATH[to] : null)
      || requestedPermission;
    const requiredAnyPermissions = Array.isArray(requestedAnyPermissions)
      ? requestedAnyPermissions
      : [];
    const hasConfiguredPermission = Boolean(requiredPermission) || requiredAnyPermissions.length > 0;
    if (!hasConfiguredPermission && adminOnly && !isAdmin) return false;
    if (!hasConfiguredPermission && managerOnly && !isManager) return false;
    if (
      linkWellnessRoles &&
      !isManager &&
      !linkWellnessRoles.includes(wellnessRole)
    )
      return false;
    // Match linkImplRef logic: hide if requiredPermission set AND
    // (permissions not ready OR user lacks permission)
    const requiredPermissionAllowed = !requiredPermission || (to === "/settings"
      ? canOpenSettings
      : hasPermission(requiredPermission.module, requiredPermission.action));
    if (
      (requiredPermission || requiredAnyPermissions.length > 0)
      && (!permissionsReady || !requiredPermissionAllowed
        || (requiredAnyPermissions.length > 0 && !hasAnyPermission(requiredAnyPermissions)))
    ) {
      return false;
    }
    return true;
  };
  const sectionImplRef = useRef(null);
  sectionImplRef.current = ({ label, children, paths = [], collapsible = false }) => {
    const labelStyle = sectionLabelStyle || sectionLabel;
    const hasVisibleChild = (nodes) => Children.toArray(nodes).some((child) => {
      if (child === null || child === undefined || child === false) return false;
      if (!isValidElement(child)) return Boolean(child);
      if (child.type === Fragment) return hasVisibleChild(child.props.children);
      // Link is the memoized identity created above; child.type === Link
      // matches when the JSX site wrote `<Link ... />`. Anything else
      // (raw <div>, nested fragments, custom components) is assumed
      // visible  Section is a label gate, not a child filter.
      if (child.type === Link) return wouldLinkRender(child.props);
      return true;
    });
    if (!hasVisibleChild(children)) return null;
    if (!collapsible) {
      return (
        <>
          <div style={labelStyle}>{label}</div>
          {children}
        </>
      );
    }
    const isActive = paths.some(
      (path) => location.pathname === path || location.pathname.startsWith(`${path}/`),
    );
    // Keep the menu compact by default. The group containing the current
    // route opens automatically so the active page remains discoverable.
    const isOpen = openTravelSections[label] ?? isActive;
    const SectionIcon = TRAVEL_SECTION_ICONS[label] || LayoutDashboard;
    const sectionId = `travel-nav-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const handleSectionToggle = () => {
      // In the compact rail the section items are intentionally hidden to
      // preserve the icon-only layout. Re-open the rail before toggling so a
      // click on a section icon still exposes the destinations it represents.
      if (isTravelRailCollapsed) {
        setIsTravelCollapsed(false);
        setOpenTravelSections((current) => ({
          ...current,
          [label]: true,
        }));
        return;
      }
      setOpenTravelSections((current) => ({
        ...current,
        [label]: !(current[label] ?? isActive),
      }));
    };
    return (
      <div className={`travel-nav-section travel-nav-section--${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}>
        <button
          type="button"
          className={`travel-nav-section-trigger${isActive ? ' is-active' : ''}`}
          aria-label={label}
          aria-expanded={isOpen}
          aria-controls={sectionId}
          title={isTravelRailCollapsed ? label : undefined}
          onClick={handleSectionToggle}
        >
          <span className="travel-nav-section-icon"><SectionIcon size={20} aria-hidden="true" /></span>
          <span className="travel-nav-section-label">{label}</span>
          <ChevronDown size={14} aria-hidden="true" className={isOpen ? '' : 'is-collapsed'} />
        </button>
        {isOpen && <div id={sectionId} className="travel-nav-section-items">{children}</div>}
      </div>
    );
  };
  const Section = useMemo(
    () =>
      function Section(props) {
        return sectionImplRef.current(props);
      },
    [],
  );

  const extLinkImplRef = useRef(null);
  extLinkImplRef.current = ({ href, icon: Icon, label }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="nav-link"
      style={navStyle}
    >
      <Icon size={20} /> <span style={{ flex: 1 }}>{label}</span>
      <ExternalLink size={14} style={{ opacity: 0.6 }} />
    </a>
  );
  const ExtLink = useMemo(
    () =>
      function ExtLink(props) {
        return extLinkImplRef.current(props);
      },
    [],
  );

  // Accessible pages  fetched from /api/pages/me (the server's
  // intersection of the page catalog with the signed-in user's effective
  // permissions). The wellness sidebar renders EVERY visible item from
  // this list, so when admin grants/revokes a permission via the Roles
  // & Permissions matrix the sidebar updates without a JSX change and
  // without any role-string check anywhere.
  //
  // Re-fetch triggers:
  //    on mount (initial state)
  //    when the user's permission list changes (handles same-user perm
  //     edits  usePermissions' module-level cache is invalidated by
  //     RolesAdmin after every PUT, which propagates a new `permissions`
  //     array here and re-fires this effect)
  //    on the `sidebar:pages-changed` window event  cross-component
  //     invalidation channel for any code that mutates permissions
  //     (RolesAdmin, the assign-roles flow on Staff, etc.) and wants
  //     the sidebar to pick up the change immediately
  const [accessiblePages, setAccessiblePages] = useState([]);
  const [hiddenPagePaths, setHiddenPagePaths] = useState([]);
  const pageFetchRequest = useRef(0);
  // Permissions from the shared usePermissions hook. Stable key avoids
  // re-fetching on every render  only when the actual permission set
  // changes (different membership, not same content).
  const permissionsKey = (permissions || []).slice().sort().join("|");
  const visibleAccessiblePages = useMemo(() => {
    const hiddenPaths = Array.isArray(hiddenPagePaths) ? hiddenPagePaths : [];
    return accessiblePages.filter((page) => !hiddenPaths.some((hiddenPath) => (
      page?.path === hiddenPath || page?.path?.startsWith(`${hiddenPath}/`)
    )));
  }, [accessiblePages, hiddenPagePaths]);
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      const requestId = ++pageFetchRequest.current;
      fetchApi("/api/pages/me", { silent: true })
        .then((res) => {
          if (cancelled || requestId !== pageFetchRequest.current) return;
          setAccessiblePages(Array.isArray(res?.pages) ? res.pages : []);
          setHiddenPagePaths(Array.isArray(res?.hiddenPaths) ? res.hiddenPaths : []);
        })
        .catch(() => {
          if (cancelled || requestId !== pageFetchRequest.current) return;
          setAccessiblePages([]);
          setHiddenPagePaths([]);
        });
    };
    refresh();
    const onInvalidate = () => refresh();
    const onVisibilityStorage = (event) => {
      if (event.key === "globuscrm:tenant-page-visibility-updated") refresh();
    };
    window.addEventListener("sidebar:pages-changed", onInvalidate);
    window.addEventListener("tenant:page-visibility-changed", onInvalidate);
    window.addEventListener("storage", onVisibilityStorage);
    window.addEventListener("focus", onInvalidate);
    return () => {
      cancelled = true;
      window.removeEventListener("sidebar:pages-changed", onInvalidate);
      window.removeEventListener("tenant:page-visibility-changed", onInvalidate);
      window.removeEventListener("storage", onVisibilityStorage);
      window.removeEventListener("focus", onInvalidate);
    };
  }, [permissionsKey]);

  // Generic RBAC edits invalidate the shared permission cache. Refresh the
  // active generic user's effective permissions immediately so sidebar and
  // global-search gates do not keep showing a removed page until reload.
  useEffect(() => {
    if (tenant?.vertical !== "generic") return undefined;
    const onPermissionChange = () => { refreshPermissions().catch(() => {}); };
    window.addEventListener("sidebar:pages-changed", onPermissionChange);
    return () => window.removeEventListener("sidebar:pages-changed", onPermissionChange);
  }, [refreshPermissions, tenant?.vertical]);

  // SSO-authenticated AdsGPT launcher  does the same token + Redis-key
  // handoff as the wellness OwnerDashboard card. If the SSO flow fails
  // (network / provider down), degrade to opening the plain dashboard URL
  // so the link is never dead.
  const [adsLoading, setAdsLoading] = useState(false);
  const [adsgptLogin, setAdsgptLogin] = useState("");

  useEffect(() => {
    fetchApi("/api/integrations/adsgpt/config")
      .then((res) => setAdsgptLogin(res.adsgptLogin || ""))
      .catch(() => setAdsgptLogin(""));

    // Listen for config updates from Settings page
    const handleConfigUpdate = (event) => {
      setAdsgptLogin(event.detail?.adsgptLogin || "");
    };
    window.addEventListener("adsgpt:config-updated", handleConfigUpdate);
    return () =>
      window.removeEventListener("adsgpt:config-updated", handleConfigUpdate);
  }, []);

  // Ref-backed impl + stable useMemo identity  same perf rationale as Link.
  const adsGptImplRef = useRef(null);
  adsGptImplRef.current = ({ icon: Icon = Sparkles, label = "AdsGPT" }) => {
    if (!isTravel && isTenantPageHidden("/integrations/adsgpt", hiddenPagePaths)) return null;
    const module = isWellness ? "wellness_adsgpt" : "adsgpt";
    if (!isTravel && (!permissionsReady || !hasPermission(module, "read"))) return null;
    const handleClick = async (e) => {
      e.preventDefault();
      if (adsLoading) return;
      setAdsLoading(true);
      try {
        await launchAdsGptAs(adsgptLogin);
      } catch (err) {
        console.error("[Sidebar] AdsGPT SSO error:", err.message);
        notify.error(err.message || "Failed to open AdsGPT");
      } finally {
        setAdsLoading(false);
      }
    };
    return (
      <button
        type="button"
        data-tour-feature="adsgpt"
        onClick={handleClick}
        disabled={adsLoading}
        className="nav-link"
        aria-label="Open AdsGPT"
        title="Open AdsGPT in a new tab"
        style={{
          ...navStyle,
          background: "transparent",
          border: "none",
          width: "100%",
          textAlign: "left",
          cursor: adsLoading ? "wait" : "pointer",
          fontFamily: "inherit",
        }}
      >
        {adsLoading ? (
          <Loader2 size={20} className="spin" />
        ) : (
          <Icon size={20} />
        )}
        <span style={{ flex: 1 }}>{label}</span>
        <ExternalLink size={14} style={{ opacity: 0.6 }} />
      </button>
    );
  };
  const AdsGptLink = useMemo(
    () =>
      function AdsGptLink(props) {
        return adsGptImplRef.current(props);
      },
    [],
  );

  // SSO-authenticated Callified launcher  generates a signed JWT and opens
  // the Callified dashboard. If SSO fails, shows an error notification.
  const [callifiedLoading, setCallifiedLoading] = useState(false);
  const callifiedImplRef = useRef(null);
  callifiedImplRef.current = ({
    icon: Icon = PhoneCall,
    label = "Callified",
  }) => {
    if (!isTravel && isTenantPageHidden("/integrations/callified", hiddenPagePaths)) return null;
    const module = isWellness ? "wellness_callified" : "callified";
    if (!isTravel && (!permissionsReady || !hasPermission(module, "read"))) return null;
    const handleClick = async (e) => {
      e.preventDefault();
      if (callifiedLoading) return;
      setCallifiedLoading(true);
      try {
        await launchCallifiedSSO();
      } catch (err) {
        console.error("[Sidebar] Callified SSO error:", err.message);
        const message = err.message?.includes("not yet available")
          ? "Callified integration will be available soon. Please check back later."
          : "Unable to open Callified. Please try again.";
        notify.error(message);
      } finally {
        setCallifiedLoading(false);
      }
    };
    return (
      <button
        type="button"
        data-tour-feature="callified"
        onClick={handleClick}
        disabled={callifiedLoading}
        className="nav-link"
        aria-label="Open Callified dashboard"
        title="Open Callified dashboard in a new tab"
        style={{
          ...navStyle,
          background: "transparent",
          border: "none",
          width: "100%",
          textAlign: "left",
          cursor: callifiedLoading ? "wait" : "pointer",
          fontFamily: "inherit",
        }}
      >
        {callifiedLoading ? (
          <Loader2 size={20} className="spin" />
        ) : (
          <Icon size={20} />
        )}
        <span style={{ flex: 1 }}>{label}</span>
        <ExternalLink size={14} style={{ opacity: 0.6 }} />
      </button>
    );
  };
  const CallifiedLink = useMemo(
    () =>
      function CallifiedLink(props) {
        return callifiedImplRef.current(props);
      },
    [],
  );

  // T2.1: when the drawer is open below 1100px, the sidebar IS a modal dialog 
  // it's the focused, foregrounded layer over a backdrop and the rest of the
  // app is inert. Switch role from "navigation" to "dialog" + add aria-modal
  // so screen readers announce it correctly. On desktop (or when closed),
  // it's plain navigation.
  const isDrawerOpen = mobileOpen && isMobileViewport;
  const asideRole = isDrawerOpen ? "dialog" : "navigation";
  const asideAriaModal = isDrawerOpen ? true : undefined;

  return (
    <>
      {/* T2.1 (extends #228): backdrop is only visible below 1100px (responsive.css)
          and only when the drawer is open. Tap dismisses. */}
      <div
        className={`sidebar-backdrop ${mobileOpen ? "is-open" : ""}`}
        onClick={onMobileClose}
        aria-hidden="true"
      />
      <aside
        ref={asideRef}
        id="app-sidebar"
        role={asideRole}
        aria-modal={asideAriaModal}
        aria-label="Main navigation"
        data-tour="welcome-sidebar"
        data-search-highlight-scope="global-search"
        className={`glass app-sidebar ${mobileOpen ? "is-open" : ""}${isTravel && isTravelRailCollapsed ? " travel-sidebar-collapsed" : ""}${isTravel && isTmcDomain ? " travel-sidebar-tmc" : ""}`}
        style={{
          width: isTravel ? (isTravelRailCollapsed ? "64px" : "240px") : "250px",
          height: "100vh",
          padding: "1rem 1.25rem",
          display: "flex",
          flexDirection: "column",
          borderRadius: "0",
          borderLeft: "none",
          borderTop: "none",
          borderBottom: "none",
        }}
      >
          <div
            className="travel-sidebar-header"
            style={{
            marginBottom: "1rem",
            display: "flex",
            alignItems: "center",
            gap: "1rem",
            flexShrink: 0,
          }}
        >
          <img
            className={`travel-sidebar-logo${isTmcDomain ? " travel-sidebar-logo--tmc" : ""}`}
            src={logoUrl || sidebarDefaultLogoUrl}
            alt={brand}
            onError={(e) => {
              const failedUrl = e.currentTarget.getAttribute("src");
              if (failedUrl !== sidebarDefaultLogoUrl) {
                e.currentTarget.src = sidebarDefaultLogoUrl;
              } else if (failedUrl !== "/globussoft-logo.png") {
                e.currentTarget.src = "/globussoft-logo.png";
              }
            }}
            style={{
              width: 38,
              height: 38,
              borderRadius: 6,
              // object-fit:cover + object-position:left anchors a wide
              // "icon + wordmark" source by its left edge so only the
              // icon portion sits in the slot; icon-only square sources
              // pass through unchanged.
              objectFit: "cover",
              objectPosition: "left center",
              flexShrink: 0,
              background: "#fff",
            }}
          />
          <h1
            className="travel-sidebar-brand-name"
            style={{
              fontSize: "0.97rem",
              fontWeight: "bold",
              fontFamily: "var(--font-family)",
              lineHeight: 1.15,
              margin: 0,
              minWidth: 0,
              flex: 1,
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {brand}
          </h1>
          {isTravel && (
            <button
              type="button"
              className="travel-sidebar-collapse"
              aria-label={isMobileViewport ? "Close navigation menu" : isTravelRailCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              data-icon-tip={isMobileViewport ? "Close navigation menu" : isTravelRailCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              data-tip-position="below"
              onClick={isMobileViewport ? onMobileClose : () => setIsTravelCollapsed((value) => !value)}
            >
              {isMobileViewport ? <X size={20} /> : isTravelRailCollapsed ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
            </button>
          )}
        </div>

        {isTravel &&
          renderTravelSubBrandHeader({
            sectionLabelStyle,
            subBrandAccess,
            activeSubBrand,
            onSubBrandChange: handleSubBrandChange,
          })}

        <nav
          ref={navRef}
          className={isGeneric && isMobileViewport ? "generic-sidebar-nav--small-screen" : undefined}
          onScroll={(e) => {
            scrollRef.current = e.currentTarget.scrollTop;
          }}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "0.25rem",
            flex: 1,
            overflowY: isGeneric && isMobileViewport ? "scroll" : "auto",
            scrollbarGutter: "stable",
            scrollbarWidth: isGeneric && isMobileViewport ? "auto" : undefined,
            minHeight: 0,
          }}
        >
          {isTravel && !permissionsReady && !permissionsError && (
            <div role="status" style={{ padding: "10px 8px", fontSize: 12, color: "var(--text-secondary)" }}>
              Loading navigation…
            </div>
          )}
          {isTravel && permissionsError && (
            <div role="alert" style={{ padding: "10px 8px", fontSize: 12, color: "var(--text-secondary)" }}>
              Travel navigation is unavailable.{" "}
              <button type="button" onClick={() => refreshPermissions().catch(() => {})} style={{ border: 0, background: "none", color: "var(--primary-color)", cursor: "pointer", padding: 0, font: "inherit", textDecoration: "underline" }}>
                Retry
              </button>
            </div>
          )}
          {isWellness
            ? renderWellnessNav({
              Link,
              AdsGptLink,
              CallifiedLink,
              isAdmin,
              isManager,
              isOwner: isOwnerSession,
              isCustomerTier,
              userRole: role,
              user,
              roles,
              permissionUserType,
              hasPermission,
              permissionsReady,
              canOpenSettings,
              sectionLabelStyle,
              isMobileViewport,
              openWellnessGroup,
              onOpenWellnessGroup: setOpenWellnessGroup,
              counts,
              accessiblePages: visibleAccessiblePages,
            })
            : isTravel
              ? renderTravelNav({
                Link,
                Section,
                isAdmin,
                isManager,
                counts,
                subBrandAccess,
                activeSubBrand,
              })
              : renderGenericNav({
                Link,
                ExtLink,
                AdsGptLink,
                CallifiedLink,
                isAdmin,
                isManager,
                hasPermission,
                permissionsReady,
                roles,
                counts,
                user,
                isMobileViewport,
                openGenericGroup,
                onOpenGenericGroup: setOpenGenericGroup,
                hiddenPagePaths,
              })}
        </nav>
      </aside>
    </>
  );
};

// -- Wellness sidebar  slim, clinic-focused -----------------------

// Icon lookup keyed by page path. Each page-catalog entry doesn't carry
// its own icon (the catalog lives on the backend; importing lucide icons
// there would be wrong). Instead we look up the icon here by path, with
// a sensible defaultIcon fallback so a brand-new catalog entry still
// renders (just with a generic icon until someone adds a row here).
const PAGE_ICON_BY_PATH = {
  // Core
  "/home": LayoutDashboard,
  // Manager
  "/wellness": LayoutDashboard,
  "/wellness/recommendations": Sparkles,
  // Clinical
  "/wellness/calendar": Calendar,
  "/wellness/appointments": Calendar,
  "/wellness/my-appointments": Calendar,
  "/wellness/call-history": PhoneCall,
  "/wellness/patients": HeartPulse,
  "/wellness/waitlist": Clock,
  "/wellness/prescriptions": PenTool,
  "/wellness/prescription-requests": ClipboardList,
  "/wellness/my-prescriptions": Pill,
  "/wellness/my-prescription-requests": Pill,
  "/wellness/visits": HeartPulse,
  "/signatures": FileSignature,
  "/wellness/inventory": Package,
  // Catalog
  "/wellness/services": Stethoscope,
  "/wellness/packages": Package,
  "/wellness/my-packages": Package,
  "/wellness/service-categories": Layers,
  "/wellness/drugs": Stethoscope,
  "/wellness/memberships": Crown,
  "/wellness/data-import-export": Database,
  // Scheduling
  "/wellness/resources": Building2,
  "/wellness/holidays": Calendar,
  "/wellness/working-hours": Clock,
  // Staff self-service
  "/wellness/attendance": Clock,
  "/wellness/attendance-dashboard": ClipboardList,
  "/wellness/leave": Calendar,
  // Leads & Revenue
  "/inbox": InboxIcon,
  "/wellness/whatsapp": MessageSquare,
  "/wellness/whatsapp/campaigns": Megaphone,
  "/wellness/whatsapp/templates": FileText,
  "/wellness/whatsapp/automation": Network,
  // Generic-vertical WhatsApp inbox. Separate row from /wellness/whatsapp
  // because PAGE_ICON_BY_PATH is keyed on the exact catalog path, and the
  // generic entry is scoped to generic tenants via `vertical: 'generic'`.
  "/whatsapp": MessageSquare,
  "/wellness/telecaller": PhoneCall,
  "/leads": UserPlus,
  "/converted-leads": UserPlus,
  "/callified-data": PhoneCall,
  "/tasks": CheckSquare,
  "/lead-routing": Send,
  // Sales (generic only, not in wellness sidebar)
  "/dashboard": LayoutDashboard,
  "/contacts": Users,
  "/pipeline": Briefcase,
  "/transport-workspace": Truck,
  "/sales-workspace": Handshake,
  // Finance
  "/quotes": FileText,
  "/wellness/pos": Calculator,
  "/invoices": Receipt,
  "/wellness/invoices": Receipt,
  "/travel/tally": Calculator,
  "/estimates": FileSpreadsheet,
  "/expenses": IndianRupee,
  "/payments": CreditCard,
  "/wellness/wallet": WalletIcon,
  "/wellness/giftcards": Gift,
  "/wellness/buy-giftcards": ShoppingBag,
  "/wellness/my-transactions": Receipt,
  "/wellness/coupons": TicketPercent,
  "/wellness/cashback-rules": Coins,
  // Events Management
  "/wellness/qr-generator": QrCode,
  "/wellness/events-history": History,
  // Marketing
  "/marketing": Send,
  "/sequences": Network,
  "/landing-pages": PanelTop,
  // Reports
  "/wellness/reports": BarChart3,
  "/wellness/per-location": Building2,
  "/wellness/loyalty": Award,
  "/surveys": ClipboardList,
  "/knowledge-base": BookOpen,
  "/reports": BarChart3,
  "/dashboards": LayoutDashboard,
  // Appointments
  "/wellness/book-appointment": Calendar,
  // Patient portal
  "/portal": UserCircle,
  "/wellness/my-bookings": Calendar,
  // Admin
  "/wellness/locations": Building2,
  "/staff": UsersRound,
  "/settings/roles": ShieldCheck,
  "/commission-profiles": Award,
  "/revenue-goals": Target,
  "/channels": Radio,
  "/approvals": CheckSquare,
  "/audit-log": ScrollText,
  "/privacy": Shield,
  "/settings": Settings,
  // Inventory Admin
  "/wellness/product-categories": Layers,
  "/wellness/products": Package,
  "/wellness/vendors": Truck,
  "/wellness/inventory-receipts": ArrowDownToLine,
  "/wellness/inventory-adjustments": Receipt,
  "/wellness/auto-consumption-rules": Recycle,
  // User self-service
  "/notification-settings": Bell,
};

// Wellness sidebar  which catalog categories render here and in what
// order. Categories not in this list (e.g. 'Sales' which holds generic-
// CRM-only pages, or 'Patient' which is the customer-facing portal entry
// surfaced elsewhere) are intentionally skipped so the wellness sidebar
// stays clinic-focused even for users whose role happens to grant a
// generic-CRM permission like contacts.read.
const WELLNESS_CATEGORY_ORDER = [
  "Core",
  "Manager",
  "Clinical",
  "Catalog",
  "Scheduling",
  "Staff",
  "Leads & Revenue",
  "Finance",
  "Events Management",
  "Marketing",
  "Reports",
  "Appointments",
  // Products is the master catalog config (categories, products, auto-
  // consumption rules); Inventory Admin is the operational ledger
  // (vendors, receipts, adjustments). Same underlying permission module
  // (`inventory`)  split into two sections only for sidebar grouping.
  "Products",
  "Inventory Admin",
  // User holds personal-user surfaces (Notification Settings)  only
  // rendered for non-admin-tier users. Admin sits last so admin sees
  // management surfaces (Locations / Staff / Roles / Settings / etc.) at
  // the very bottom of the nav; non-admin users see User there instead.
  "User",
  "Admin",
];

// Categories rendered without a section header  they appear at the top of
// the sidebar as the landing items (Home + manager dashboards) so a label
// above them would be redundant. Every other category gets its name as the
// section header.
const WELLNESS_HEADERLESS_CATEGORIES = new Set(["Core", "Manager"]);

const WELLNESS_CATEGORY_ICON = {
  Clinical: HeartPulse,
  Catalog: Layers,
  WhatsApp: MessageSquare,
  Scheduling: Calendar,
  Staff: UsersRound,
  "Leads & Revenue": Target,
  // Used by the generic nav's collapsible "Leads" group (WellnessNavGroup
  // derives its icon from this map by label).
  Leads: UserPlus,
  Finance: IndianRupee,
  "Events Management": Ticket,
  Marketing: Megaphone,
  Reports: BarChart3,
  Appointments: Calendar,
  Products: Package,
  "Inventory Admin": ClipboardList,
  User: UserCircle,
  Admin: Shield,
  // Generic CRM flyout categories. WellnessNavGroup is shared so both
  // verticals retain identical mouse, keyboard and mobile behavior.
  Sales: Briefcase,
  Communication: MessageSquare,
  "Work Management": CheckSquare,
  "Customer Support": Ticket,
  "Marketing & Automation": Megaphone,
  "Documents & Delivery": FileText,
  "Analytics & Reports": BarChart3,
  "Team & Access": UsersRound,
  "Pickup & Plot": MapIcon,
  Administration: Shield,
  Platform: Database,
};

function WellnessNavGroup({
  label,
  dataTour,
  paths = [],
  children,
  moduleColor,
  isMobileViewport = false,
  activeGroup = null,
  onActivate = () => { },
}) {
  const isOpen = activeGroup === label;
  const [isPinned, setIsPinned] = useState(false);
  const [panelPosition, setPanelPosition] = useState({ top: 12 });
  const groupLocation = useLocation();
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const closeTimerRef = useRef(null);
  const triggerHoverRef = useRef(false);
  const panelHoverRef = useRef(false);
  const pinnedRef = useRef(false);
  const Icon = WELLNESS_CATEGORY_ICON[label] || LayoutDashboard;
  const panelId = `wellness-nav-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const isActive = paths.some(
    (path) =>
      groupLocation.pathname === path ||
      groupLocation.pathname.startsWith(`${path}/`),
  );

  const updatePanelPosition = useCallback(() => {
    if (isMobileViewport) {
      setPanelPosition({ top: 72 });
      return;
    }
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    setPanelPosition({
      top: Math.max(12, Math.min(rect.top, window.innerHeight - 232)),
    });
  }, [isMobileViewport]);

  const deactivatePanel = useCallback(() => {
    onActivate((current) => (current === label ? null : current));
  }, [label, onActivate]);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const openPanel = useCallback(() => {
    clearCloseTimer();
    updatePanelPosition();
    onActivate(label);
  }, [clearCloseTimer, label, onActivate, updatePanelPosition]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      if (!triggerHoverRef.current && !panelHoverRef.current && !pinnedRef.current) {
        deactivatePanel();
      }
    }, 120);
  }, [clearCloseTimer, deactivatePanel]);

  useEffect(() => {
    if (!isOpen) return undefined;
    updatePanelPosition();
    const nav = document.querySelector("#app-sidebar > nav");
    nav?.addEventListener("scroll", updatePanelPosition);
    window.addEventListener("resize", updatePanelPosition);
    return () => {
      nav?.removeEventListener("scroll", updatePanelPosition);
      window.removeEventListener("resize", updatePanelPosition);
    };
  }, [isOpen, updatePanelPosition]);

  useEffect(() => {
    if (activeGroup !== label) {
      pinnedRef.current = false;
      setIsPinned(false);
    }
  }, [activeGroup, label]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  const setPinned = (next) => {
    pinnedRef.current = next;
    setIsPinned(next);
  };

  const panel = (
    <div
      ref={panelRef}
      id={panelId}
      role="menu"
      className="wellness-sidebar-submenu"
      aria-label={`${label} submodules`}
      data-search-highlight-scope="global-search"
      onMouseEnter={() => {
        panelHoverRef.current = true;
        openPanel();
      }}
      onMouseLeave={() => {
        panelHoverRef.current = false;
        scheduleClose();
      }}
      onFocusCapture={openPanel}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) scheduleClose();
      }}
      onClick={() => {
        setPinned(false);
        deactivatePanel();
      }}
      style={{
        position: isMobileViewport ? "static" : "fixed",
        top: isMobileViewport ? "auto" : panelPosition.top,
        left: isMobileViewport ? "auto" : 254,
        width: isMobileViewport ? "100%" : 252,
        maxWidth: isMobileViewport ? "100%" : "calc(100vw - 24px)",
        maxHeight: isMobileViewport ? "none" : 220,
        overflowY: isMobileViewport ? "visible" : "auto",
        display: isOpen ? "flex" : "none",
        flexDirection: "column",
        gap: "0.25rem",
        padding: "0.625rem",
        boxSizing: "border-box",
        borderRadius: 12,
        border: "1px solid var(--border-color)",
        background: "var(--popover-bg, var(--modal-bg, #16181d))",
        color: "var(--text-primary)",
        boxShadow: isMobileViewport ? "none" : "0 14px 34px rgba(0, 0, 0, 0.28)",
        marginTop: isMobileViewport ? 4 : 0,
        zIndex: 1200,
      }}
    >
      {children}
    </div>
  );

  const trigger = (
      <div
        ref={triggerRef}
        onMouseEnter={() => {
          if (isMobileViewport) return;
          triggerHoverRef.current = true;
          openPanel();
        }}
        onMouseLeave={() => {
          if (isMobileViewport) return;
          triggerHoverRef.current = false;
          scheduleClose();
        }}
        onFocusCapture={isMobileViewport ? undefined : openPanel}
        onBlurCapture={(event) => {
          if (
            !event.currentTarget.contains(event.relatedTarget) &&
            !panelRef.current?.contains(event.relatedTarget)
          ) {
            scheduleClose();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setPinned(false);
            deactivatePanel();
            event.currentTarget.querySelector("button")?.focus();
          }
        }}
        style={{ display: "flex" }}
      >
        <button
          type="button"
          className={`nav-link ${isActive ? "active" : ""}`}
          aria-expanded={isOpen}
          aria-controls={panelId}
          data-tour={dataTour}
          onClick={() => {
            if (isPinned) {
              setPinned(false);
              deactivatePanel();
            } else {
              setPinned(true);
              openPanel();
            }
          }}
          style={{
            ...navStyle,
            width: "100%",
            border: "none",
            background: "transparent",
            cursor: "pointer",
            fontFamily: "inherit",
            textAlign: "left",
            color: moduleColor || navStyle.color,
          }}
        >
          <Icon size={20} />
          <span style={{ flex: 1 }}>{label}</span>
          {isMobileViewport && (
            <ChevronDown
              size={16}
              aria-hidden="true"
              style={{
                flexShrink: 0,
                transform: isOpen ? "rotate(180deg)" : "none",
                transition: "transform 0.18s ease",
              }}
            />
          )}
        </button>
      </div>
  );

  if (isMobileViewport) {
    return (
      <div style={{ width: "100%", minWidth: 0 }}>
        {trigger}
        {isOpen ? panel : null}
      </div>
    );
  }

  return (
    <>
      {trigger}
      {typeof document !== "undefined" ? createPortal(panel, document.body) : null}
    </>
  );
}

function GenericNavGroup({ label, dataTour, paths = [], children }) {
  const location = useLocation();
  const isActive = paths.some((path) =>
    location.pathname === path || location.pathname.startsWith(`${path}/`),
  );
  const [isOpen, setIsOpen] = useState(isActive);
  const Icon = WELLNESS_CATEGORY_ICON[label] || LayoutDashboard;
  const sectionId = `generic-nav-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

  useEffect(() => {
    if (isActive) setIsOpen(true);
  }, [isActive, location.pathname]);

  return (
    <div className="generic-nav-section">
      <button
        type="button"
        className={`generic-nav-section-trigger${isOpen ? " is-open" : ""}${isActive ? " is-active" : ""}`}
        aria-expanded={isOpen}
        aria-controls={sectionId}
        data-tour={dataTour}
        onClick={() => setIsOpen((open) => !open)}
      >
        <span className="generic-nav-section-icon"><Icon size={20} aria-hidden="true" /></span>
        <span className="generic-nav-section-label">{label}</span>
        <ChevronDown size={14} aria-hidden="true" className={isOpen ? "" : "is-collapsed"} />
      </button>
      {isOpen && (
        <div id={sectionId} className="generic-nav-section-items" data-search-highlight-scope="global-search">
          {children}
        </div>
      )}
    </div>
  );
}

// Count-badge mapping. Path ?? ? key on the `counts` state object. Live counters
// come from /api/{contacts|tasks|tickets|email} polling + socket events and
// are rendered as a pill on the right side of the matching nav entry.
const PATH_COUNT_KEY = {
  "/inbox": "inbox",
  "/leads": "leads",
  "/tasks": "tasks",
  "/tickets": "tickets",
};

// Some links want to highlight as active even when on a different path.
// Path ?? ? list of additional pathnames to treat as matches.
const PATH_MATCH_ALIASES = {
  "/wellness/invoices": ["/invoices"],
};

function renderWellnessNav({
  Link,
  AdsGptLink,
  CallifiedLink,
  isAdmin,
  isManager,
  isOwner = false,
  isCustomerTier = false,
  userRole,
  user,
  roles = [],
  permissionUserType,
  hasPermission = () => false,
  permissionsReady = false,
  canOpenSettings = false,
  sectionLabelStyle,
  isMobileViewport = false,
  openWellnessGroup = null,
  onOpenWellnessGroup = () => { },
  counts = {},
  accessiblePages = [],
}) {
  // Sidebar is rendered ENTIRELY from `accessiblePages`  the per-user
  // intersection of the server's page catalog and their effective RBAC
  // permissions returned by /api/pages/me. Editing a role's permissions in
  // RolesAdmin invalidates the cache + dispatches `sidebar:pages-changed`,
  // so the sidebar updates without a page reload and with zero JSX edits.
  //
  // No hardcoded adminOnly / managerOnly / wellnessRoles gating here  the
  // backend has already filtered the list by permission. The only role-
  // sensitive UI bits left are:
  //    hideForAdminTier  catalog-level UX flag to hide clinical-day-to-
  //     day surfaces from users who already see the Admin category.
  //    AdsGPT / Callified  external integrations, kept visible only for
  //     admin/manager so doctors / nurses / telecallers don't see them in
  //     their nav.
  void hasPermission;
  void permissionsReady;
  const labelStyle = sectionLabelStyle || sectionLabel;

  // Group accessible pages by category for ordered rendering.
  const byCategory = {};
  // Sidebar-only UX hide list — routes stay mounted (deep-linkable), only
  // the nav entry is suppressed. Marketing keeps just SMS / Email Blasts
  // + Landing Sites; Social Media, A/B Tests and Booking Pages are hidden
  // by request.
  const hiddenSidebarPaths = new Set([
    // /home remains the widget-based landing route, but it is not a
    // Wellness navigation destination. Users can land there without a
    // duplicate Home item appearing above Owner Dashboard.
    "/home",
    "/notification-settings",
    "/notifications",
    "/wellness/whatsapp",
    "/social",
    "/ab-tests",
    "/booking-pages",
    // Wellness already renders working external-launcher buttons for these
    // integrations below. Suppress only the duplicate catalog links, whose
    // internal SPA paths are not Wellness destinations and currently 404.
    "/integrations/adsgpt",
    "/integrations/callified",
  ]);
  for (const page of accessiblePages) {
    if (!page || !page.category || !page.path) continue;
    if (hiddenSidebarPaths.has(page.path)) continue;
    if (isCustomerTier && page.path === "/wellness/invoices") continue;
    if (page.hideForAdminTier && isAdmin) continue;
    // customerOnly pages (e.g. Buy Gift Cards storefront) only surface to
    // customer-tier roles (USER / CUSTOMER). Admin / manager / staff don't
    // see them in their nav. Sidebar-only UX rule; direct-URL access and
    // the backend route's own auth are unchanged.
    if (page.customerOnly && !isCustomerTier) continue;
    if (!byCategory[page.category]) byCategory[page.category] = [];
    byCategory[page.category].push(page);
  }

  const renderPage = (page) => {
    const Icon = PAGE_ICON_BY_PATH[page.path] || LayoutDashboard;
    const countKey = PATH_COUNT_KEY[page.path];
    const matchPaths = PATH_MATCH_ALIASES[page.path] || [];
    const to = page.path === "/wellness/book-appointment"
      ? withWellnessBookingMode(page.path, getWellnessBookingMode({
        user: { ...user, role: userRole || user?.role },
        roles,
        isOwner,
        permissionUserType,
      }))
      : page.path;
    return (
      <Link
        key={page.path}
        to={to}
        icon={Icon}
        label={page.label}
        count={countKey ? counts[countKey] : undefined}
        matchPaths={matchPaths}
        requiredAnyPermissions={page.requiredAnyPermissions}
      />
    );
  };

  const renderCategory = (category, { showHeader } = { showHeader: true }) => {
    const items = byCategory[category];
    if (!items || items.length === 0) return null;
    if (!showHeader) {
      return <Fragment key={category}>{items.map(renderPage)}</Fragment>;
    }
    return (
      <WellnessNavGroup
        key={category}
        label={category}
        paths={items.map((page) => page.path)}
        moduleColor={labelStyle.color}
        isMobileViewport={isMobileViewport}
        activeGroup={openWellnessGroup}
        onActivate={onOpenWellnessGroup}
      >
        {items.map(renderPage)}
      </WellnessNavGroup>
    );
  };

  // Render a category whose final list is (catalog items) ?? ? (non-catalog
  // hardcoded `extras`). Used for sections that have one or two pages
  // that aren't (yet) in the page catalog  Leads & Revenue (Blocked
  // Numbers), Finance (Cash Registers), Marketing (Campaigns), Admin
  // (Tenant Settings / AdsGPT Reports / Callified Calls / Wallet Bonus
  // Rules). Without this helper, the hardcoded copies overlapped the
  // catalog-driven copies and the user saw every item twice. Headers
  // collapse if BOTH the catalog list AND extras are empty (e.g. a
  // non-manager whose Marketing extras gate to null).
  const renderMergedCategory = (category, extras) => {
    const items = byCategory[category] || [];
    const hasItems = items.length > 0;
    const hasExtras =
      extras !== null && extras !== undefined && extras !== false;
    if (!hasItems && !hasExtras) return null;
    return (
      <WellnessNavGroup
        key={category}
        label={category}
        paths={items.map((page) => page.path)}
        moduleColor={labelStyle.color}
        isMobileViewport={isMobileViewport}
        activeGroup={openWellnessGroup}
        onActivate={onOpenWellnessGroup}
      >
        {items.map(renderPage)}
        {extras}
      </WellnessNavGroup>
    );
  };

  // Non-catalog admin/manager pages that aren't (yet) in the page
  // catalog. Each lives under the relevant catalog section header via
  // renderMergedCategory above so the section reads as one unified
  // block. As routes get catalogued (with proper requiredPermissions),
  // entries here can drop out. `isManager` here is shorthand: literal-
  // ADMIN passes isManager too.
  const categoryExtras = {
    // Cash Registers used to live here as its own sidebar entry, but
    // `/wellness/cash-registers` has no route mounted in App.jsx and the
    // dedicated page 404'd on every click. The CashRegisters component
    // is now embedded inside Point of Sale as an admin/manager
    // "Manage registers" panel, so this slot intentionally has no
    // Finance extras.
    //
    // Campaigns used to render here as a hardcoded managerOnly link;
    // removed by request. Route stays mounted in App.jsx so /campaigns
    // remains reachable via deep-link.
  };

  const whatsappPages = [
    ["/wellness/whatsapp", "Chatbox", MessageSquare],
    ["/wellness/whatsapp/campaigns", "Campaigns", Megaphone],
    ["/wellness/whatsapp/templates", "Templates", FileText],
    ["/wellness/whatsapp/automation", "Automation", Network],
  ].flatMap(([path, label, icon]) => {
    const page = accessiblePages.find((item) => item.path === path);
    return page ? [{ ...page, label, icon }] : [];
  });
  const whatsappChildPaths = whatsappPages.map((page) => page.path);
  const whatsappGroup = whatsappPages.length > 0 ? (
    <WellnessNavGroup
      key="whatsapp"
      label="WhatsApp"
      paths={whatsappChildPaths}
      moduleColor={labelStyle.color}
      isMobileViewport={isMobileViewport}
      activeGroup={openWellnessGroup}
      onActivate={onOpenWellnessGroup}
    >
      {whatsappPages.map((page) => (
        <Link
          key={page.path}
          to={page.path}
          icon={page.icon}
          label={page.label}
          requiredPermission={page.requiredPermissions?.[0]}
          end={page.path === "/wellness/whatsapp"}
        />
      ))}
    </WellnessNavGroup>
  ) : null;

  const adminCatalogItems = byCategory["Admin"] || [];
  const settingsPage = adminCatalogItems.find((page) => page.path === "/settings");
  const otherAdminItems = adminCatalogItems.filter((page) => page.path !== "/settings");

  return (
    <>
      {/* Core + Manager render at the top with no section header  they're
          the landing-area items. Manager-tier dashboards (Owner Dashboard,
          Recommendations) only appear when the user has reports.read, so
          regular users (doctors, nurses, telecallers) won't see them even
          though they're grouped near the top. */}
      {renderCategory("Core", { showHeader: false })}
      {renderCategory("Manager", { showHeader: false })}

      {/* External integrations: admin/manager only. Doctors, nurses,
          telecallers, etc. don't need AdsGPT (marketing tool) or Callified
          (call-centre console) in their day-to-day nav  they land on the
          role-aware /home dashboard instead. */}
      <AdsGptLink icon={Sparkles} label="AdsGPT" />
      <CallifiedLink icon={PhoneCall} label="Callified" />

      {/* Remaining categories  order driven by WELLNESS_CATEGORY_ORDER so
          a new catalog entry slots into the right section automatically.
          WELLNESS_HEADERLESS_CATEGORIES is the set already rendered above
          (Core / Manager); everything else gets its category name as the
          section header. Empty categories (user has no accessible pages
          in them) collapse silently. The "User" category holds personal-
          user surfaces (Notification Settings) and is hidden from admin/
          manager  they manage their own notification preferences via the
          Settings surface, not via a dedicated sidebar entry. Mirrors the
          guard on the generic-sidebar fallback below. */}
      {/* Iterate WELLNESS_CATEGORY_ORDER once. Categories with non-catalog
          stragglers (Leads & Revenue, Finance, Marketing) route through
          renderMergedCategory so the catalog items + the hardcoded
          straggler render under ONE shared header. Everything else uses
          plain renderCategory. Admin is rendered explicitly below (last
          section in the sidebar) so management surfaces sit at the bottom. */}
      {WELLNESS_CATEGORY_ORDER.filter(
        (cat) => !WELLNESS_HEADERLESS_CATEGORIES.has(cat),
      )
        .filter((cat) => cat !== "Admin")
        .filter((cat) => !(cat === "User" && isManager))
        .map((cat) => {
          if (cat === "Leads & Revenue") {
            return (
              <Fragment key={cat}>
                {renderMergedCategory(cat, categoryExtras[cat])}
                {whatsappGroup}
              </Fragment>
            );
          }
          if (Object.prototype.hasOwnProperty.call(categoryExtras, cat)) {
            return renderMergedCategory(cat, categoryExtras[cat]);
          }
          return renderCategory(cat, { showHeader: true });
        })}

      {/* Admin  rendered LAST so management surfaces sit at the bottom of
          the sidebar, below day-to-day operational entries (Leads & Revenue,
          Finance, etc.). Catalog-driven entries pulled from /api/pages/me 
          Locations, Staff, Roles, Commission Profiles, Revenue Goals,
          Channels, Approvals, Audit Log, Privacy. These are
          gated by the user's RolePermission grants, so a non-literal-ADMIN
          custom role with `roles.read` (etc.) still sees the subset of
          admin pages it can access.

          The Tenant Settings / AdsGPT Reports / Callified Calls / Wallet
          Bonus Rules sidebar shortcuts were removed by request  the
          underlying routes stay mounted in App.jsx and remain reachable
          via deep-link (e.g. CapBanners' "Tenant Settings ?? ?" anchor). */}
      {otherAdminItems.length > 0 && (
        <WellnessNavGroup
          label="Admin"
          paths={otherAdminItems.map((page) => page.path)}
          moduleColor={labelStyle.color}
          isMobileViewport={isMobileViewport}
          activeGroup={openWellnessGroup}
          onActivate={onOpenWellnessGroup}
        >
          {otherAdminItems.map(renderPage)}
        </WellnessNavGroup>
      )}

      {/* Keep Settings after Admin as a direct link. The catalog controls
          visibility for admins; the existing manager fallback is retained. */}
      {settingsPage
        ? renderPage(settingsPage)
        : (canOpenSettings && <Link to="/settings" icon={Settings} label="Settings" />)}

      {/* Notification Settings is rendered via the page-catalog "User"
          category iteration above (WELLNESS_CATEGORY_ORDER loop). The
          previous hardcoded fallback block here caused a duplicate entry
          for non-admin/non-manager users  the catalog version uses the
          Bell icon, this one used Settings (gear). Removed to deduplicate. */}
    </>
  );
}

// Custom (non-native) dropdown for the sub-brand switcher. A real component
// (not a plain render-helper function like the others in this file) because
// it needs its own open/close + keyboard-nav state  hooks require an
// actual component, not a function called mid-render.
//
// Why not the native <select>: switching brands makes downstream pages
// (e.g. the travel Dashboard) re-fetch + re-render against the new brand,
// which is a legitimate, unavoidable reflow. Reopening a NATIVE <select>'s
// OS-rendered popup while that reflow is in flight is a well-known
// Chromium quirk that can blank the popup for a frame. A div-based popup
// rendered entirely by React has no OS-level paint to race against, so the
// same reflow can't cause it to blank  closing the popup on selection is
// already the intended UX (same as a native select), so no disabled/
// loading state is needed to keep it safe.
function TravelSubBrandSwitcher({ activeSubBrand, visibleSubBrands, onChange }) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const containerRef = useRef(null);
  const listRef = useRef(null);

  const options = useMemo(
    () => [{ value: "", label: `All (${visibleSubBrands.length})` }, ...visibleSubBrands],
    [visibleSubBrands],
  );
  const currentIndex = Math.max(
    0,
    options.findIndex((o) => o.value === (activeSubBrand || "")),
  );
  const currentLabel = options[currentIndex]?.label || "All";

  // Click-outside + Escape close the popup. Only attached while open so
  // idle renders don't pay for a document-level listener.
  useEffect(() => {
    if (!open) return undefined;
    setHighlighted(currentIndex);
    const onDocMouseDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onDocKeyDown = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onDocKeyDown);
    // Focus the listbox so arrow keys work immediately without a stray
    // Tab press  matches native <select> "opens focused" behavior.
    listRef.current?.focus();
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onDocKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const commit = (value) => {
    setOpen(false);
    onChange(value || null);
  };

  const onTriggerKeyDown = (e) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
    }
  };

  const onListKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlighted((h) => Math.min(h + 1, options.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      commit(options[highlighted]?.value);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={containerRef} style={{ position: "relative", flex: 1 }}>
      <button
        type="button"
        id="travel-sub-brand-switcher"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Switch active sub-brand"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onTriggerKeyDown}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 6,
          fontSize: 12,
          padding: "4px 6px",
          borderRadius: 4,
          border: "1px solid var(--border-color)",
          background: "var(--surface-color)",
          color: "var(--text-primary)",
          cursor: "pointer",
          fontFamily: "inherit",
        }}
      >
        <span>{currentLabel}</span>
        <ChevronDown size={12} aria-hidden style={{ flexShrink: 0, opacity: 0.7 }} />
      </button>
      {open && (
        <ul
          ref={listRef}
          role="listbox"
          tabIndex={-1}
          aria-label="Switch active sub-brand"
          aria-activedescendant={`travel-sub-brand-option-${highlighted}`}
          onKeyDown={onListKeyDown}
          // travel-subbrand-popup forces an opaque background via explicit
          // index.css rules (light/dark)  var(--surface-color) is
          // intentionally translucent in the base glassmorphism scope
          // (rgba, for cards), which bled the sidebar nav through this
          // floating popup. Same fix pattern as .travel-itin-suggest-modal.
          className="travel-subbrand-popup"
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            right: 0,
            zIndex: 50,
            margin: 0,
            padding: 4,
            listStyle: "none",
            borderRadius: 6,
            border: "1px solid var(--border-color)",
            boxShadow: "var(--shadow-md, 0 4px 12px rgba(0,0,0,0.25))",
            maxHeight: 200,
            overflowY: "auto",
          }}
        >
          {options.map((opt, idx) => (
            <li
              key={opt.value || "__all__"}
              id={`travel-sub-brand-option-${idx}`}
              role="option"
              aria-selected={idx === currentIndex}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => commit(opt.value)}
              onMouseEnter={() => setHighlighted(idx)}
              style={{
                padding: "6px 8px",
                borderRadius: 4,
                fontSize: 12,
                cursor: "pointer",
                color: "var(--text-primary)",
                background:
                  idx === highlighted ? "var(--subtle-bg, rgba(255,255,255,0.08))" : "transparent",
              }}
            >
              {opt.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// -- Travel sidebar  Day 1 scaffolding ----------------------------
//
// Slim placeholder nav for the travel vertical. Phase 1 (docs/TRAVEL_CRM_PRD.md
// 7) will fill out the full surface: Diagnostics, Itineraries, Trips (per
// sub-brand: TMC trips / RFU pilgrims), Visa Applications, Suppliers.
// For Day 1, only Dashboard is wired  everything else is
// "Coming in Phase 1" so the user can see the planned navigation map
// without dead links.
// Travel "Travel" section label + Q25 sub-brand switcher. Rendered in the
// sidebar's FIXED header zone (outside the scrollable <nav>) so the switcher
// stays reachable without scrolling back to the top. Only render the dropdown
// when the user has full access (subBrandAccess === null, includes admins) or
// access to =2 sub-brands  a single-sub-brand user has no choice to make.
// Travel-only; generic/wellness sidebars never call this.
function renderTravelSubBrandHeader({
  sectionLabelStyle,
  subBrandAccess = null,
  activeSubBrand = null,
  onSubBrandChange = () => { },
}) {
  const labelStyle = sectionLabelStyle || sectionLabel;
  const ALL_SUB_BRANDS = [
    { value: "tmc", label: "TMC" },
    { value: "rfu", label: "RFU" },
    { value: "travelstall", label: "Travel Stall" },
    { value: "visasure", label: "Visa Sure" },
  ];
  const visibleSubBrands =
    subBrandAccess === null
      ? ALL_SUB_BRANDS
      : ALL_SUB_BRANDS.filter((s) => subBrandAccess.includes(s.value));
  const showSwitcher = visibleSubBrands.length >= 2;
  // Single-brand scoped user (e.g. a TMC-only manager): there's nothing to
  // switch between, so we don't render the dropdown  but we DO surface a
  // static read-only chip so they can see which sub-brand they're scoped to
  // ("TMC"). Full-access users (subBrandAccess === null) always get the
  // switcher, never this chip.
  const soleBrand =
    !showSwitcher && subBrandAccess !== null && visibleSubBrands.length === 1
      ? visibleSubBrands[0]
      : null;
  return (
    <div className="travel-sidebar-subbrand-header" style={{ flexShrink: 0 }}>
      <div className="travel-sidebar-vertical-label" style={labelStyle}>Travel</div>
      {soleBrand && (
        <div
          className="travel-sidebar-subbrand-row"
          style={{
            padding: "4px 12px 8px",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <span
            style={{
              fontSize: 10,
              color: "var(--text-secondary)",
              textTransform: "uppercase",
              letterSpacing: 0.5,
            }}
          >
            Sub-brand
          </span>
          <span
            style={{
              flex: 1,
              fontSize: 12,
              fontWeight: 600,
              padding: "4px 8px",
              borderRadius: 4,
              border: "1px solid var(--border-color)",
              background: "var(--surface-color)",
              color: "var(--text-primary)",
            }}
            data-testid="travel-sub-brand-sole"
            aria-label={`Sub-brand: ${soleBrand.label}`}
          >
            {soleBrand.label}
          </span>
        </div>
      )}
      {showSwitcher && (
        <div
          className="travel-sidebar-subbrand-row"
          style={{
            padding: "4px 12px 8px",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <label
            htmlFor="travel-sub-brand-switcher"
            style={{
              fontSize: 10,
              color: "var(--text-secondary)",
              textTransform: "uppercase",
              letterSpacing: 0.5,
            }}
          >
            Sub-brand
          </label>
          <TravelSubBrandSwitcher
            activeSubBrand={activeSubBrand}
            visibleSubBrands={visibleSubBrands}
            onChange={onSubBrandChange}
          />
        </div>
      )}
    </div>
  );
}

const TRAVEL_SECTION_ICONS = {
  "Travel Management": Luggage,
  Sales: TrendingUp,
  Operations: Settings,
  "Visa Sure": Stamp,
  Marketing: Megaphone,
  Communication: MessageSquare,
  Finance: Coins,
  Administration: UsersRound,
  Platform: Database,
};

function renderTravelNav({
  Link,
  Section,
  counts = {},
  subBrandAccess = null,
  activeSubBrand = null,
}) {
  const canAccessBrand = (brand) => subBrandAccess === null || subBrandAccess.includes(brand);
  const inBrand = (brand) => canAccessBrand(brand) && (activeSubBrand === null || activeSubBrand === brand);
  const canManageTmcTeachers = activeSubBrand === "tmc" && canAccessBrand("tmc");
  const group = (label, paths, children) => <Section label={label} paths={paths} collapsible>{children}</Section>;

  return (
    <>
      <Link to="/travel" end icon={Compass} label="Dashboard" requiredPermission={{ module: "reports", action: "read" }} />

      {group("Travel Management", ["/travel/diagnostics", "/travel/trip-knowledge", "/travel/curriculum-mappings", "/travel/tmc/catalogue", "/travel/itinerary-templates", "/travel/itineraries", "/travel/trips", "/travel/sightseeing", "/travel/religious-packets"], <>
        <Link to="/travel/diagnostics" icon={ClipboardCheck} label="Diagnostics" requiredPermission={{ module: "diagnostics", action: "read" }} />
        <Link to="/travel/trip-knowledge" icon={Brain} label="Travel Knowledge" requiredPermission={{ module: "diagnostics", action: "write" }} />
        {inBrand("tmc") && <Link to="/travel/curriculum-mappings" icon={GraduationCap} label="Curriculum Mappings" requiredPermission={{ module: "curriculum", action: "read" }} />}
        {inBrand("tmc") && <Link to="/travel/tmc/catalogue" icon={Package} label="TMC Catalogue" requiredPermission={{ module: "tmc_catalogue", action: "read" }} />}
        <Link to="/travel/itinerary-templates" icon={LayoutTemplate} label="Itinerary Templates" requiredPermission={{ module: "itinerary_templates", action: "read" }} />
        <Link to="/travel/itineraries" icon={MapIcon} label="Itineraries" requiredPermission={{ module: "itineraries", action: "read" }} />
        {inBrand("tmc") && <Link to="/travel/trips" icon={Luggage} label="TMC Trips" requiredPermission={{ module: "trips", action: "read" }} />}
        {activeSubBrand !== "tmc" && <Link to="/travel/sightseeing" icon={Camera} label="Sightseeing Master" requiredPermission={{ module: "sightseeing", action: "read" }} />}
        {inBrand("rfu") && <Link to="/travel/religious-packets" icon={BookOpen} label="Religious Packets" requiredPermission={{ module: "religious_packets", action: "read" }} />}
      </>)}

      {group("Sales", ["/leads", "/travel/pipeline", "/contacts", "/travel/quotes-admin", "/travel/flights/quote", "/travel/quotes/builder", "/travel/quote-templates"], <>
        <Link to="/leads" icon={UserPlus} label="Leads" requiredPermission={{ module: "leads", action: "read" }} />
        {/* <Link to="/travel/pipeline" icon={Plane} label="Pipeline" requiredPermission={{ module: "pipeline", action: "read" }} /> */}
        <Link to="/contacts" icon={Users} label="Contacts" requiredPermission={{ module: "contacts", action: "read" }} />
        {activeSubBrand !== "tmc" && <Link to="/travel/quotes-admin" icon={FileText} label="Quotes" requiredPermission={{ module: "quotes", action: "read" }} />}
        {activeSubBrand !== "tmc" && <Link to="/travel/flights/quote" icon={Plane} label="Flight Quick-quote" requiredPermission={{ module: "flight_quotes", action: "read" }} />}
        {activeSubBrand !== "tmc" && <Link to="/travel/quotes/builder" icon={Calculator} label="Quote Builder" requiredPermission={{ module: "quotes", action: "write" }} />}
        {activeSubBrand !== "tmc" && <Link to="/travel/quote-templates" icon={FileStack} label="Quote Templates" requiredPermission={{ module: "quote_templates", action: "read" }} />}
      </>)}

      {group("Operations", ["/travel/passport-verification", "/travel/suppliers-admin", "/travel/suppliers", "/travel/commission-profiles", "/travel/cancellation-policies", "/travel/web-checkins"], <>
        <Link to="/travel/passport-verification" icon={BadgeCheck} label="Passport" requiredPermission={{ module: "passport", action: "manage" }} />
        <Link to="/travel/suppliers-admin" icon={Building2} label="Suppliers" requiredPermission={{ module: "suppliers", action: "read" }} />
        {activeSubBrand !== "tmc" && <Link to="/travel/suppliers" icon={Key} label="Supplier Credentials" requiredPermission={{ module: "suppliers", action: "manage" }} />}
        <Link to="/travel/commission-profiles" icon={Award} label="Commission Profiles" requiredPermission={{ module: "commission_profiles", action: "read" }} />
        <Link to="/travel/cancellation-policies" icon={Ban} label="Cancellation Policies" requiredPermission={{ module: "cancellation_policies", action: "read" }} />
        {activeSubBrand !== "tmc" && <Link to="/travel/web-checkins" icon={Ticket} label="Web Check-ins" requiredPermission={{ module: "web_checkins", action: "read" }} />}
      </>)}

      {inBrand("visasure") && group("Visa Sure", ["/travel/visa/applications", "/travel/visa/checklists", "/travel/visa/embassy-rules"], <>
        <Link to="/travel/visa/applications" icon={BadgeCheck} label="Applications" requiredPermission={{ module: "visa", action: "read" }} />
        <Link to="/travel/visa/checklists" icon={ClipboardList} label="Checklists" requiredPermission={{ module: "visa", action: "read" }} />
        <Link to="/travel/visa/embassy-rules" icon={Shield} label="Embassy Rules" requiredPermission={{ module: "visa", action: "manage" }} />
      </>)}

      {group("Marketing", ["/travel/email-automation", "/travel/EmailAutomation", "/travel/brochures", "/travel/forms", "/travel/meeting-forms", "/landing-pages", "/admin/brand-kits"], <>
        <Link to="/travel/email-automation" icon={Mail} label="Email Automation" requiredPermission={{ module: "marketing", action: "read" }} />
        <Link to="/travel/brochures" icon={Sparkles} label="Brochure Engine" requiredPermission={{ module: "marketing", action: "read" }} />
        <Link to="/travel/forms" icon={Code} label="Web Forms" requiredPermission={{ module: "marketing", action: "read" }} />
        <Link to="/travel/meeting-forms" icon={Clock} label="Meeting Forms" requiredPermission={{ module: "marketing", action: "read" }} />
        <Link to="/landing-pages" icon={PanelTop} label="Landing Pages" requiredPermission={{ module: "marketing", action: "read" }} />
        <Link to="/admin/brand-kits" icon={Palette} label="Brand Kits" requiredPermission={{ module: "settings", action: "manage" }} />
      </>)}

      {group("Communication", ["/inbox", "/tasks", "/calendar-sync", "/gmail", "/travel/reviews", "/travel/school-terms"], <>
        <Link to="/inbox" icon={InboxIcon} label="Inbox" count={counts.inbox} requiredPermission={{ module: "communications", action: "read" }} />
        <Link to="/tasks" icon={CheckSquare} label="Tasks" count={counts.tasks} requiredPermission={{ module: "tasks", action: "read" }} />
        <Link to="/calendar-sync" icon={Calendar} label="Calendar" requiredPermission={{ module: "integrations", action: "read" }} />
        {activeSubBrand !== "tmc" && <Link to="/gmail" icon={Mail} label="Gmail" />}
        <Link to="/travel/reviews" icon={MessageSquare} label="Reviews" requiredPermission={{ module: "reports", action: "read" }} />
        {inBrand("tmc") && <Link to="/travel/school-terms" icon={Calendar} label="School Term Calendar" requiredPermission={{ module: "school_terms", action: "read" }} />}
      </>)}

      {group("Finance", ["/travel/invoices-admin", "/travel/tally", "/travel/milestones", "/travel/payables", "/payments", "/expenses", "/travel/cost-master", "/travel/pricing-rules"], <>
        <Link to="/travel/invoices-admin" icon={Receipt} label="Invoices" requiredPermission={{ module: "invoices", action: "read" }} />
        <Link to="/travel/tally" icon={Calculator} label="Tally" requiredPermission={{ module: "invoices", action: "export" }} />
        {/* <Link to="/travel/milestones" icon={Clock} label="Milestones" requiredPermission={{ module: "invoices", action: "read" }} /> */}
        <Link to="/travel/payables" icon={CreditCard} label="Payables" requiredPermission={{ module: "payables", action: "read" }} />
        <Link to="/payments" icon={IndianRupee} label="Payments Received" requiredPermission={{ module: "payments", action: "read" }} />
        <Link to="/expenses" icon={WalletIcon} label="Expense Management" requiredPermission={{ module: "expenses", action: "read" }} />
        <Link to="/travel/cost-master" icon={IndianRupee} label="Cost Master" requiredPermission={{ module: "cost_master", action: "read" }} />
        <Link to="/travel/pricing-rules" icon={BadgePercent} label="Pricing Rules" requiredPermission={{ module: "pricing", action: "manage" }} />
      </>)}

      {group("Administration", ["/staff", "/settings/roles", ...(canManageTmcTeachers ? ["/travel/tmc/teachers"] : []), "/travel/links", "/audit-log", "/travel/reports"], <>
        <Link to="/staff" icon={UsersRound} label="Staff" requiredPermission={{ module: "staff", action: "read" }} />
        <Link to="/settings/roles" icon={ShieldCheck} label="Roles" requiredPermission={{ module: "roles", action: "read" }} />
        {canManageTmcTeachers && <Link to="/travel/tmc/teachers" icon={GraduationCap} label="Teacher OnBoarding" requiredPermission={{ module: "teacher_onboarding", action: "read" }} />}
        <Link to="/travel/links" icon={Link2} label="Links" requiredPermission={{ module: "public_links", action: "read" }} />
        <Link to="/audit-log" icon={ScrollText} label="Audit Log" requiredPermission={{ module: "audit", action: "read" }} />
        <Link to="/travel/reports" icon={BarChart3} label="Reports" requiredPermission={{ module: "reports", action: "read" }} />
      </>)}

      {group("Platform", ["/developer", "/privacy"], <>
        <Link to="/developer" icon={Code} label="Developer" requiredPermission={{ module: "developer", action: "read" }} />
        <Link to="/privacy" icon={Shield} label="Privacy" requiredPermission={{ module: "settings", action: "manage" }} />
      </>)}
      <Link to="/settings" icon={Settings} label="Settings" requiredPermission={{ module: "settings", action: "read" }} />
    </>
  );
}

function renderTravelNavLegacy({
  Link,
  Section,
  isAdmin = false,
  isManager = false,
  counts = {},
  subBrandAccess = null,
  activeSubBrand = null,
}) {
  // isAdmin / isManager drive ONE display-only decision below: the
  // personal "You ?? ? Notification Settings" entry, which is a
  // self-service surface for end users and is intentionally hidden
  // from admin / manager / owner tenants (OWNER carries role==='ADMIN'
  // so isAdmin already covers it). This mirrors the generic sidebar's
  // `!isAdmin && !isManager` gate around the same Link. Every other
  // entry in this function stays permission-driven via
  // requiredPermission  role-string gates would defeat the
  // "permissions are source of truth" contract for nav visibility.
  // Brand-scoped nav (travel-only). Two layers gate a brand-tagged entry:
  //   1. ACCESS  the user must be entitled to that sub-brand. Full-access
  //      users (subBrandAccess === null, includes admins) see every brand; a
  //      scoped user (e.g. a TMC-only manager with subBrandAccess=["tmc"])
  //      only ever sees their granted brands' entries, regardless of the
  //      switcher. This is why a TMC manager must NOT see the Travel Stall /
  //      RFU / Visa Sure brand sections.
  //   2. SWITCHER  when a specific sub-brand is active, narrow further to
  //      just that brand; "All" (activeSubBrand === null) shows every brand
  //      the user can access.
  // Items with no brand tag are shared cross-brand surfaces (Diagnostics,
  // Itineraries, Cost Master, Reports, ) and always render  their pages
  // filter by the caller's access server-side. Does NOT touch the generic
  // or wellness navs.
  //
  // The "Travel" section label + sub-brand switcher render OUTSIDE this
  // scrollable nav (renderTravelSubBrandHeader, in the sidebar's fixed
  // header zone) so the switcher stays reachable without scrolling up.
  const canAccessBrand = (brand) =>
    subBrandAccess === null || subBrandAccess.includes(brand);
  const inBrand = (brand) =>
    canAccessBrand(brand) &&
    (activeSubBrand === null || activeSubBrand === brand);
  // Travel sidebar  fully permission-driven. Every link below carries a
  // `requiredPermission={{module, action}}` prop; the Link component hides
  // the entry when the signed-in user lacks that grant. There are NO
  // role-name (isAdmin / isManager) gates inside this function anymore.
  //
  // Why the rewrite (2026-06-15): per the "permissions are source of
  // truth, roles are containers" contract, sidebar visibility must
  // dynamically reflect the grants admin assigns to each role. The
  // previous `{isAdmin && <Link ...>}` wraps blocked custom roles from
  // ever seeing an entry even when admin had explicitly granted them
  // the underlying perm. After this refactor, granting `pois.manage`
  // to ANY role makes the POI Approvals link appear for that role 
  // no JSX edit required.
  //
  // Sub-brand `inBrand()` checks are preserved: they're tenant feature
  // toggles (does this tenant subscribe to the RFU / TMC / Visa Sure
  // sub-brand?), not access-control gates. A user with `religious_packets.read`
  // still won't see the Religious Packets link on a tenant whose
  // `subBrandAccess` doesn't include "rfu".
  //
  // Section dividers are wrapped in <Section label="...">  the
  // component mirrors the Link gating logic against its children and
  // collapses the entire group (label + children) when every child
  // would be filtered out. A custom role with all module reads under
  // "Admin" / "Platform" revoked no longer sees orphan headings.
  return (
    <>
      <Link to="/travel" end icon={Compass} label="Dashboard" requiredPermission={{ module: "reports", action: "read" }} />
      {/* "Leads" lives in the Sales-pipeline section below (next to Contacts +
          Pipeline). The duplicate top-level Leads link was removed  it pointed
          to the same /travel/leads page. */}
      {/* COMMENTED OUT - Inbound Leads hidden from sidebar */}
      {/* <Link to="/travel/inbound-leads" icon={InboxIcon} label="Inbound Leads" requiredPermission={{ module: "inbound_leads", action: "read" }} /> */}
      <Link to="/travel/diagnostics" icon={ClipboardCheck} label="Diagnostics" requiredPermission={{ module: "diagnostics", action: "read" }} />
      <Link to="/travel/trip-knowledge" icon={Brain} label="Travel Knowledge" requiredPermission={{ module: "diagnostics", action: "write" }} />
      <Link to="/travel/itineraries" icon={MapIcon} label="Itineraries" requiredPermission={{ module: "itineraries", action: "read" }} />
      {/* POI Approvals hidden from sidebar — feature preserved in code for future re-enable. */}
      {/* <Link to="/travel/pois/pending" icon={CheckSquare} label="POI Approvals" requiredPermission={{ module: "pois", action: "manage" }} /> */}
      {inBrand("tmc") && (
        <Link to="/travel/trips" icon={Luggage} label="TMC Trips" requiredPermission={{ module: "trips", action: "read" }} />
      )}
      {inBrand("tmc") && (
        <Link to="/travel/tmc/catalogue" icon={Package} label="TMC Catalogue" requiredPermission={{ module: "tmc_catalogue", action: "read" }} />
      )}
      {/* TMC does not use Web Check-in. Keep it visible for other brands and All (4). */}
      {activeSubBrand !== "tmc" && (
        <Link to="/travel/web-checkins" icon={Ticket} label="Web Check-ins" requiredPermission={{ module: "web_checkins", action: "read" }} />
      )}
      {/* Check-in Automation Health hidden per product call (manual web check-in only). */}
      {/* <Link to="/travel/automation-health" icon={Activity} label="Check-in Automation Health" requiredPermission={{ module: "web_checkins", action: "read" }} /> */}
      <Link to="/travel/passport-verification" icon={BadgeCheck} label="Passport" requiredPermission={{ module: "passport", action: "manage" }} />
      <Link to="/travel/cost-master" icon={IndianRupee} label="Cost Master" requiredPermission={{ module: "cost_master", action: "read" }} />
      {/* TMC does not use Sightseeing Master. Keep it visible for other brands and All (4). */}
      {activeSubBrand !== "tmc" && (
        <Link to="/travel/sightseeing" icon={Camera} label="Sightseeing Master" requiredPermission={{ module: "sightseeing", action: "read" }} />
      )}
      <Link to="/travel/itinerary-templates" icon={LayoutTemplate} label="Itinerary Templates" requiredPermission={{ module: "itinerary_templates", action: "read" }} />
      <Link to="/travel/pricing-rules" icon={BadgePercent} label="Pricing Rules" requiredPermission={{ module: "pricing", action: "manage" }} />
      <Link to="/travel/reports" icon={BarChart3} label="Reports" requiredPermission={{ module: "reports", action: "read" }} />
      <Link to="/travel/reviews" icon={MessageSquare} label="Reviews" requiredPermission={{ module: "reports", action: "read" }} />
      <Link to="/travel/suppliers-admin" icon={Building2} label="Suppliers" requiredPermission={{ module: "suppliers", action: "read" }} />
      {/* COMMENTED OUT - RateHawk Search and Booking/Expedia hidden from sidebar */}
      {/* <Link to="/admin/ratehawk-search" icon={Hotel} label="RateHawk Search" requiredPermission={{ module: "suppliers", action: "read" }} /> */}
      {/* <Link to="/admin/booking-expedia-search" icon={BedDouble} label="Booking / Expedia" requiredPermission={{ module: "suppliers", action: "read" }} /> */}
      <Link to="/travel/commission-profiles" icon={Award} label="Commission Profiles" requiredPermission={{ module: "commission_profiles", action: "read" }} />
      {activeSubBrand !== "tmc" && <Link to="/travel/quotes-admin" icon={FileText} label="Quotes" requiredPermission={{ module: "quotes", action: "read" }} />}
      {activeSubBrand !== "tmc" && <Link to="/travel/flights/quote" icon={Plane} label="Flight quick-quote" requiredPermission={{ module: "flight_quotes", action: "read" }} />}
      {/* Flight Offer Image page is intentionally hidden from the sidebar.
          The route stays active and is reused by Flight quick-quote. */}
      {activeSubBrand !== "tmc" && <Link to="/travel/quotes/builder" icon={Calculator} label="Quote Builder" requiredPermission={{ module: "quotes", action: "write" }} />}
      {activeSubBrand !== "tmc" && <Link to="/travel/quote-templates" icon={FileStack} label="Quote Templates" requiredPermission={{ module: "quote_templates", action: "read" }} />}
      <Link to="/travel/cancellation-policies" icon={Ban} label="Cancellation Policies" requiredPermission={{ module: "cancellation_policies", action: "read" }} />
      {/* TMC does not use Supplier credentials. Keep it visible for other brands and All (4). */}
      {activeSubBrand !== "tmc" && (
        <Link to="/travel/suppliers" icon={Key} label="Supplier credentials" requiredPermission={{ module: "suppliers", action: "manage" }} />
      )}
      {inBrand("rfu") && (
        <Link to="/travel/religious-packets" icon={BookOpen} label="Religious Packets" requiredPermission={{ module: "religious_packets", action: "read" }} />
      )}
      {inBrand("tmc") && (
        <Link to="/travel/curriculum-mappings" icon={GraduationCap} label="Curriculum Mappings" requiredPermission={{ module: "curriculum", action: "read" }} />
      )}
      {inBrand("tmc") && (
        <Link to="/travel/school-terms" icon={Calendar} label="School Term Calendar" requiredPermission={{ module: "school_terms", action: "read" }} />
      )}
      {/* Brochure Engine  agentic-orchcrm integration. AI orchestration
          engine that turns a brief into an A4 travel brochure PDF
          (cover, day-by-day itinerary, route map, inclusions, pricing).
          Gated by marketing.read so it's visible alongside the other
          marketing-output surfaces (Landing Pages). */}
      <Link to="/travel/email-automation" icon={Mail} label="Email Automation" requiredPermission={{ module: "marketing", action: "read" }} />
      <Link to="/travel/brochures" icon={Sparkles} label="Brochure Engine" requiredPermission={{ module: "marketing", action: "read" }} />
      {/* Destination Landing Pages  travel-only surface backed by the
          existing LandingPage platform (/api/landing-pages). The shared
          catalog now marks /landing-pages as travel-vertical, and the
          dedicated travel nav below is the only place the shortcut appears. */}
      <Link to="/landing-pages" icon={PanelTop} label="Landing Pages" requiredPermission={{ module: "marketing", action: "read" }} />

      {/* Visa Sure sub-brand cluster  inBrand() is a tenant feature
          toggle, not an access gate. Per-link requiredPermission still
          decides whether the user inside a Visa Sure tenant can see
          each entry. */}
      {inBrand("visasure") && (
        <Section label="Visa Sure">
          <Link to="/travel/visa" end icon={Stamp} label="Dashboard" requiredPermission={{ module: "visa", action: "read" }} />
          <Link to="/travel/visa/applications" icon={BadgeCheck} label="Applications" requiredPermission={{ module: "visa", action: "read" }} />
          <Link to="/travel/visa/checklists" icon={ClipboardList} label="Checklists" requiredPermission={{ module: "visa", action: "read" }} />
          <Link to="/travel/visa/embassy-rules" icon={Shield} label="Embassy Rules" requiredPermission={{ module: "visa", action: "manage" }} />
        </Section>
      )}

      {inBrand("travelstall") && (
        <Section label="Travel Stall">
          <Link to="/travel-stall" end icon={Sparkles} label="Dashboard" requiredPermission={{ module: "reports", action: "read" }} />
        </Section>
      )}

      <Section label="Sales pipeline">
        <Link to="/leads" icon={UserPlus} label="Leads" requiredPermission={{ module: "leads", action: "read" }} />
        <Link to="/travel/pipeline" icon={Plane} label="Pipeline" requiredPermission={{ module: "pipeline", action: "read" }} />
        <Link to="/contacts" icon={Users} label="Contacts" requiredPermission={{ module: "contacts", action: "read" }} />
      </Section>

      <Section label="Customer comms">
        <Link to="/inbox" icon={InboxIcon} label="Inbox" count={counts.inbox} requiredPermission={{ module: "communications", action: "read" }} />
        <Link to="/tasks" icon={CheckSquare} label="Tasks" count={counts.tasks} requiredPermission={{ module: "tasks", action: "read" }} />
        <Link to="/calendar-sync" icon={Calendar} label="Calendar" requiredPermission={{ module: "integrations", action: "read" }} />
      </Section>
      {/* Gmail  personal per-user mailbox connection (each staff member links
          their OWN Google account). Intentionally NO requiredPermission: it's a
          personal integration, not a permission-gated module, so every travel
          staff user sees it regardless of role  except TMC, which hides the
          page entirely. Placed OUTSIDE the Customer comms <Section> so the
          section can still collapse when the user has no comms grants. */}
      {activeSubBrand !== "tmc" && <Link to="/gmail" icon={Mail} label="Gmail" />}

      <Section label="Financial">
        <Link to="/travel/invoices-admin" icon={Receipt} label="Invoices" requiredPermission={{ module: "invoices", action: "read" }} />
         <Link to="/travel/tally" icon={Calculator} label="Tally" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/milestones" icon={Clock} label="Milestones" requiredPermission={{ module: "invoices", action: "read" }} />
        <Link to="/travel/payables" icon={CreditCard} label="Payables" requiredPermission={{ module: "payables", action: "read" }} />
        <Link to="/payments" icon={IndianRupee} label="Payments received" requiredPermission={{ module: "payments", action: "read" }} />
        <Link to="/expenses" icon={WalletIcon} label="Expense Management" requiredPermission={{ module: "expenses", action: "read" }} />
      </Section>

      {/* <Section label="TALLY">
        <Link to="/travel/tally" icon={Calculator} label="Dashboard" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/company-setup" icon={Settings} label="Company Setup" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/masters" icon={Layers} label="Masters" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/sales" icon={Receipt} label="Sales Ledger" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/purchase" icon={Receipt} label="Purchase Ledger" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/common" icon={IndianRupee} label="Common / Expenses" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/trip-expenses" icon={IndianRupee} label="Trip Expenses" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/office-expenses" icon={IndianRupee} label="Office Expenses" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/customers" icon={UserCheck} label="Customers" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/suppliers" icon={Building2} label="Suppliers" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/bank" icon={CreditCard} label="Bank" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/cash" icon={WalletIcon} label="Cash" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/taxes" icon={Receipt} label="GST / TCS" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/gst" icon={Receipt} label="GST" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/tcs" icon={Receipt} label="TCS" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/salary" icon={WalletIcon} label="Salary" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/view/tripwise" icon={MapIcon} label="Tripwise" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/mapping/party" icon={UserCheck} label="Party Mapping" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/mapping/service" icon={Briefcase} label="Service Mapping" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/mapping/expense" icon={IndianRupee} label="Expense Mapping" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/mapping/payment" icon={CreditCard} label="Payment Mapping" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/mapping/tax" icon={Receipt} label="Tax Mapping" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/mapping/voucher" icon={FileSpreadsheet} label="Voucher Mapping" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/sync-queue" icon={Clock} label="Pending Sync" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/sync-history" icon={History} label="Sync History" requiredPermission={{ module: "tally", action: "read" }} />
        <Link to="/travel/tally/sync-errors" icon={ShieldAlert} label="Failed / Retry" requiredPermission={{ module: "tally", action: "read" }} />
      </Section> */}

      {/* The generic /reports link was removed here  travel uses its own
          /travel/reports (linked above). The generic deal-stage chart +
          "Globussoft CRM" PDF don't fit the travel verticals, and /reports is
          now GenericOnly-gated anyway. */}

      {/* Admin + Platform  both blocks unwrapped from the legacy
          `{isManager && ...}` / `{isAdmin && ...}` outer guards. Each
          link now gates on its own permission. <Section> hides the
          group label when every child link is filtered out, so a
          custom role with no admin / platform grants no longer sees
          orphan section headings. */}
      <Section label="Admin">
        <Link to="/staff" icon={UsersRound} label="Staff" requiredPermission={{ module: "staff", action: "read" }} />
        <Link to="/settings" icon={Settings} label="Settings" requiredPermission={{ module: "settings", action: "read" }} />
        <Link to="/settings/roles" icon={ShieldCheck} label="Roles" requiredPermission={{ module: "roles", action: "read" }} />
        <Link to="/travel/links" icon={Link2} label="Links" requiredPermission={{ module: "public_links", action: "read" }} />
        <Link to="/audit-log" icon={ScrollText} label="Audit Log" requiredPermission={{ module: "audit", action: "read" }} />
      </Section>

      <Section label="Platform">
        <Link to="/developer" icon={Code} label="Developer" requiredPermission={{ module: "developer", action: "read" }} />
        <Link to="/privacy" icon={Shield} label="Privacy" requiredPermission={{ module: "settings", action: "manage" }} />
        <Link to="/admin/brand-kits" icon={Palette} label="Brand Kits" requiredPermission={{ module: "settings", action: "manage" }} />
      </Section>

      {/* Notification Settings is a personal end-user surface  hidden
          from ADMIN / MANAGER (and therefore OWNER, which carries
          role==='ADMIN'). End users manage their own preferences here;
          admins / managers manage tenant-wide notification policy via
          Settings, not via a personal-account sidebar entry. Mirrors
          the generic sidebar's `!isAdmin && !isManager` gate around
          the same Link. */}
      {!isAdmin && !isManager && (
        <Section label="User">
          <Link to="/notification-settings" icon={Settings} label="Notification Settings" />
        </Section>
      )}

    </>
  );
}

// -- Generic sidebar (preserved unchanged) -------------------------

function renderGenericNav({
  Link,
  AdsGptLink,
  CallifiedLink,
  isAdmin,
  isManager,
  hasPermission = () => false,
  permissionsReady = false,
  counts = {},
  isMobileViewport = false,
  openGenericGroup = null,
  onOpenGenericGroup = () => { },
  hiddenPagePaths = [],
}) {
  const canRenderLink = (props) => {
    if (isTenantPageHidden(props.to, hiddenPagePaths)) return false;
    const canonical = getGenericAccessByPath(props.to);
    if (canonical?.sidebarHidden) return false;
    const adminOnly = canonical ? Boolean(canonical.adminOnly) : props.adminOnly;
    const managerOnly = canonical ? Boolean(canonical.managerOnly) : props.managerOnly;
    const requiredPermission = canonical?.requiredPermission || props.requiredPermission;
    if (canonical?.hideForAdmin && isAdmin) return false;
    if (canonical?.userOnly && isManager) return false;
    const hasConfiguredPermission = Boolean(requiredPermission);
    if (!hasConfiguredPermission && adminOnly && !isAdmin) return false;
    if (!hasConfiguredPermission && managerOnly && !isManager) return false;
    if (
      requiredPermission &&
      (!permissionsReady || !hasPermission(requiredPermission.module, requiredPermission.action))
    ) {
      return false;
    }
    return true;
  };

  const visitChildren = (nodes, visitor) => Children.toArray(nodes).some((child) => {
    if (child === null || child === undefined || child === false) return false;
    if (!isValidElement(child)) return false;
    if (child.type === Fragment) return visitChildren(child.props.children, visitor);
    return visitor(child);
  });

  const renderGroup = (label, children, dataTour) => {
    const hasVisibleChild = visitChildren(
      children,
      (child) => child.type !== Link || canRenderLink(child.props),
    );
    if (!hasVisibleChild) return null;
    const paths = [];
    visitChildren(children, (child) => {
      if (child.props?.to) paths.push(child.props.to);
      return false;
    });
    if (isMobileViewport) {
      return (
        <WellnessNavGroup
          label={label}
          dataTour={dataTour}
          paths={paths}
          isMobileViewport
          activeGroup={openGenericGroup}
          onActivate={onOpenGenericGroup}
        >
          {children}
        </WellnessNavGroup>
      );
    }
    return <GenericNavGroup label={label} dataTour={dataTour} paths={paths}>{children}</GenericNavGroup>;
  };

  return (
    <>
      {/* Generic CRM has one dashboard route for every role. The role widget
          layout determines which cards appear, so /home is intentionally not
          exposed here. */}
      <Link to="/dashboard" end icon={LayoutDashboard} label="Dashboard" />
      {/* AdsGPT + Callified are marketing / call-centre integrations
          controlled by their own Generic CRM permissions. */}
      <AdsGptLink icon={Sparkles} label="AdsGPT" />
      <CallifiedLink icon={PhoneCall} label="Callified" />
      {renderGroup("Leads", <>
        <Link to="/leads" icon={UserPlus} label="All Leads" count={counts.leads} requiredPermission={{ module: "leads", action: "read" }} />
        <Link to="/lead-trash" icon={Trash2} label="Lead Trash" requiredPermission={{ module: "lead_trash", action: "read" }} />
        <Link to="/converted-leads" icon={UserCheck} label="Converted Leads" requiredPermission={{ module: "leads", action: "read" }} />
        <Link to="/lead-scoring" icon={Target} label="Lead Scoring" managerOnly requiredPermission={{ module: "lead_scoring", action: "read" }} />
        {/* Generic CRM: Lead Routing is intentionally hidden. Keep the page
            implementation and API intact so this can be re-enabled without
            affecting Callified's separate assigning-staff controls. */}
        {/* <Link to="/lead-routing" icon={Send} label="Lead Routing" managerOnly requiredPermission={{ module: "leads", action: "read" }} /> */}
        <Link to="/lead-reports" icon={BarChart3} label="Lead Reports" managerOnly requiredPermission={{ module: "reports", action: "read" }} />
        <Link to="/field-config" icon={SlidersHorizontal} label="Field Config" adminOnly />
      </>, "leads-group")}

      {renderGroup("Marketing & Automation", <>
        <Link to="/forms" icon={Code} label="Web Forms" requiredPermission={{ module: "web_forms", action: "read" }} />
        <Link to="/landing-sites" icon={PanelTop} label="Landing Sites" requiredPermission={{ module: "marketing", action: "read" }} />
        <Link to="/marketing" icon={Send} label="Marketing Campaign" managerOnly requiredPermission={{ module: "marketing", action: "read" }} />
        {isAdmin && <Link to="/telegram-alerts" icon={Send} label="Telegram Alerts" adminOnly />}
        {/* Generic CRM: the legacy Sequences page is hidden from navigation.
            The route remains available so existing direct links keep working. */}
        {/* <Link to="/sequences" icon={Network} label="Sequences" managerOnly requiredPermission={{ module: "marketing", action: "read" }} /> */}
        {/* Generic CRM: these pages are hidden from navigation only. Their
            routes and permissions remain active for existing direct links. */}
        {/* <Link to="/ab-tests" icon={PenTool} label="A/B Tests" managerOnly requiredPermission={{ module: "ab_tests", action: "read" }} /> */}
        {/* Generic CRM: Web Visitors is hidden from navigation only. The route
            and feature remain available for direct-link use. */}
        {/* <Link to="/web-visitors" icon={Eye} label="Web Visitors" managerOnly requiredPermission={{ module: "analytics", action: "read" }} /> */}
        {/* <Link to="/chatbots" icon={Bot} label="Chatbots" managerOnly requiredPermission={{ module: "chatbots", action: "read" }} /> */}
        {/* <Link to="/social" icon={Send} label="Social Media" managerOnly requiredPermission={{ module: "social", action: "read" }} /> */}
        <Link to="/surveys" icon={ClipboardList} label="Surveys" managerOnly requiredPermission={{ module: "surveys", action: "read" }} />
      </>)}

      {renderGroup("Communication", <>
        <Link to="/inbox" icon={InboxIcon} label="Inbox" count={counts.inbox} requiredPermission={{ module: "communications", action: "read" }} />
        <Link to="/whatsapp" icon={MessageSquare} label="WhatsApp" requiredPermission={{ module: "whatsapp", action: "read" }} />
        <Link to="/calendar-sync" icon={Calendar} label="Calendar Sync" requiredPermission={{ module: "calendar", action: "read" }} />
      </>)}

      {renderGroup("Sales", <>
        {/* Generic CRM: Contacts is intentionally hidden from navigation.
            The route and feature remain available for direct-link use. */}
        {/* <Link to="/contacts" icon={Users} label="Contacts" requiredPermission={{ module: "contacts", action: "read" }} /> */}
        <Link to="/clients" icon={Building2} label="Clients" requiredPermission={{ module: "contacts", action: "read" }} />
        <Link to="/pipeline" icon={Briefcase} label="Deals" requiredPermission={{ module: "deals", action: "read" }} />
        <Link to="/deal-insights" icon={Eye} label="Deal Insights" requiredPermission={{ module: "deal_insights", action: "read" }} />
        {/* <Link to="/playbooks" icon={FileText} label="Playbooks" requiredPermission={{ module: "playbooks", action: "read" }} /> */}
        <Link to="/booking-pages" icon={Calendar} label="Booking Pages" requiredPermission={{ module: "booking_pages", action: "read" }} />
        <Link to="/pipelines" icon={GitBranch} label="Pipelines" managerOnly requiredPermission={{ module: "pipeline", action: "write" }} />
        <Link to="/forecasting" icon={TrendingUp} label="Forecasting" managerOnly />
        <Link to="/quotas" icon={Award} label="Quotas" managerOnly requiredPermission={{ module: "quotas", action: "read" }} />
      </>)}

      {renderGroup("Work Management", <>
        <Link to="/tasks" icon={CheckSquare} label="Task Queue" count={counts.tasks} requiredPermission={{ module: "tasks", action: "read" }} />
        <Link to="/approvals" icon={CheckSquare} label="Approvals" managerOnly requiredPermission={{ module: "staff", action: "manage" }} />
        {/* Generic CRM: Workflows is intentionally hidden from navigation.
            The route and feature remain available for direct-link use. */}
        {/* <Link to="/workflows" icon={GitBranch} label="Workflows" requiredPermission={{ module: "workflows", action: "read" }} /> */}
      </>)}

      {renderGroup("Customer Support", <>
        <Link to="/tickets" icon={Ticket} label="Tickets" count={counts.tickets} requiredPermission={{ module: "tickets", action: "read" }} />
        <Link to="/live-chat" icon={MessageSquare} label="Live Chat" requiredPermission={{ module: "live_chat", action: "read" }} />
        <Link to="/knowledge-base" icon={BookOpen} label="Knowledge Base" managerOnly />
        {/* <Link to="/sla" icon={Target} label="SLA Policies" managerOnly requiredPermission={{ module: "sla", action: "read" }} /> */}
      </>)}

      {renderGroup("Documents & Delivery", <>
        {/* <Link to="/signatures" icon={FileSignature} label="E-Signatures" requiredPermission={{ module: "signatures", action: "read" }} /> */}
        {/* <Link to="/document-templates" icon={FileText} label="Doc Templates" requiredPermission={{ module: "document_templates", action: "read" }} /> */}
        {/* <Link to="/contracts" icon={FileText} label="Contracts" requiredPermission={{ module: "contracts", action: "read" }} /> */}
        {/* <Link to="/projects" icon={FolderKanban} label="Projects" requiredPermission={{ module: "projects", action: "read" }} /> */}
      </>)}

      {renderGroup("Finance", <>
        <Link to="/quotes" icon={FileText} label="Quotes" requiredPermission={{ module: "quotes", action: "read" }} />
        <Link to="/invoices" icon={Receipt} label="Invoices" requiredPermission={{ module: "invoices", action: "read" }} />
        {/* Generic CRM: Estimates is intentionally hidden. Keep the page
            implementation intact so it can be re-enabled later. */}
        {/* <Link to="/estimates" icon={FileSpreadsheet} label="Estimates" requiredPermission={{ module: "estimates", action: "read" }} /> */}
        <Link to="/expenses" icon={IndianRupee} label="Expenses" requiredPermission={{ module: "expenses", action: "read" }} />
        <Link to="/payments" icon={CreditCard} label="Payments" managerOnly requiredPermission={{ module: "payments", action: "read" }} />
        <Link to="/commissions" icon={Coins} label="Commissions" managerOnly />
      </>)}

      {renderGroup("Analytics & Reports", <>
        {/* Generic CRM: Win/Loss and Funnel are temporarily hidden. */}
        <Link to="/reports" icon={BarChart3} label="Reports" managerOnly requiredPermission={{ module: "reports", action: "read" }} />
        <Link to="/agent-reports" icon={Trophy} label="Agent Reports" managerOnly />
        <Link to="/dashboards" icon={LayoutDashboard} label="Dashboards" managerOnly />
        <Link to="/custom-reports" icon={BarChart3} label="Custom Reports" managerOnly />
        <Link to="/revenue-goals" icon={Target} label="Revenue Goals" managerOnly />
      </>)}

      {renderGroup("Team & Access", <>
        <Link to="/sales-teams" icon={Users} label="Teams" managerOnly />
        <Link to="/staff" icon={UsersRound} label="Staff" adminOnly />
        <Link to="/settings/roles" icon={ShieldCheck} label="Roles" requiredPermission={{ module: "roles", action: "read" }} />
        <Link to="/territories" icon={Network} label="Territories" managerOnly />
        <Link to="/field-permissions" icon={Shield} label="Field Permissions" adminOnly />
      </>)}

      {renderGroup("Pickup & Plot", <>
        <Link to="/pickup-plot-inventory" icon={MapIcon} label="Plot Inventory" adminOnly />
        <Link to="/pickup-inventory" icon={MapPin} label="Pickup Inventory" adminOnly />
        <Link to="/pickup-customers" icon={MapPin} label="Customer Workflows" requiredPermission={{ module: "billing_workspace", action: "read" }} />
        <Link to="/transport-persons" icon={Truck} label="Transport Persons" adminOnly />
        <Link to="/plot-brokers" icon={Handshake} label="Sales Executives" adminOnly />
        <Link to="/billing-persons" icon={Receipt} label="Billing Persons" adminOnly />
        <Link to="/pickup-work-assignments" icon={ClipboardCheck} label="Assign Staff Work" adminOnly />
        <Link to="/transport-workspace" icon={Truck} label="Transport Work" requiredPermission={{ module: "transport_workspace", action: "read" }} />
        <Link to="/sales-workspace" icon={Handshake} label="Site Visits" requiredPermission={{ module: "broker_workspace", action: "read" }} />
      </>)}

      {renderGroup("Administration", <>
        <Link to="/audit-log" icon={ScrollText} label="Audit Log" adminOnly />
        <Link to="/privacy" icon={Shield} label="Privacy" adminOnly />
        {/* <Link to="/admin/csp-violations" icon={ShieldAlert} label="CSP Violations" adminOnly /> */}
        <Link to="/admin/embed-allowlist" icon={Shield} label="Embed Allowlist" adminOnly />
        {/* <Link to="/admin/status" icon={Activity} label="Status" adminOnly /> */}
        {/* <Link to="/commission-profiles" icon={Award} label="Commission Profiles" adminOnly /> */}
        {/* <Link to="/commission-data" icon={Award} label="Commission Data" adminOnly /> */}
        {/* <Link to="/channels" icon={Radio} label="Channels" adminOnly /> */}
        {/* <Link to="/industry-templates" icon={Building2} label="Industry Templates" adminOnly /> */}
        <Link to="/currencies" icon={IndianRupee} label="Currencies" adminOnly />
        <Link to="/data-import-export" icon={Database} label="Import / Export" managerOnly requiredPermission={{ module: "settings", action: "manage" }} />
      </>)}

      {renderGroup("Platform", <>
        <Link to="/sandbox" icon={Database} label="Sandbox" adminOnly />
        <Link to="/objects" icon={Database} label="App Builder" adminOnly />
        <Link to="/zapier" icon={Code} label="Zapier" adminOnly />
        <Link to="/developer" icon={Code} label="Developers" adminOnly />
      </>)}

      <Link to="/settings" icon={Settings} label="Settings" requiredPermission={{ module: "settings", action: "read" }} />

    </>
  );
}

// #707: sidebar group labels (STAFF, LEADS & REVENUE, etc.) were rendering
// in muted small caps at 0.65rem / 600 weight / var(--text-secondary). At
// that combination, the text failed AA contrast on both the dark generic
// surface (#4b5563 on #161821  3.4:1) and the wellness cream surface
// (#5C5046 on #FFFFFF  6.5:1  passes AA but reads as muted-grey-on-cream
// which users described as "fading into the background"). Fix: bump
// contrast to var(--text-primary) + 700 weight + slight size increase
// so the labels read as section anchors, not optional metadata.
const sectionLabel = {
  fontSize: "0.7rem",
  fontWeight: 700,
  color: "var(--text-primary)",
  textTransform: "uppercase",
  letterSpacing: "0.08em",
  padding: "0.75rem 0.5rem 0.25rem",
  opacity: 0.85,
};

const navStyle = {
  display: "flex",
  alignItems: "center",
  padding: "0.5rem 0.875rem",
  gap: "0.625rem",
  borderRadius: "8px",
  color: "var(--text-primary)",
  // PERF: was `transition: "all 0.2s ease"`. `all` transitions every property
  // change  including layout-affecting ones  and fires on every hover state
  // change. Restrict to the properties the :hover/.active rules actually
  // animate: background-color and color. (Earlier this list included
  // `transform 0.2s ease` to cover a hover `translateX(4px)` effect, but
  // that effect was removed because the visual wave during scroll read as
  // lag. Listing transform here with no rule animating it kept the
  // compositor in "live layer" mode for nav-links  drop it.)
  transition: "background-color 0.2s ease, color 0.2s ease",
  textDecoration: "none",
  fontSize: "var(--sidebar-nav-font-size, 0.85rem)",
  flexShrink: 0,
};

// #392: live counter badge  shown on /leads, /tasks, /tickets, /inbox.
const badgeStyle = {
  fontSize: "0.7rem",
  fontWeight: 700,
  padding: "0.05rem 0.45rem",
  borderRadius: "999px",
  background: "var(--accent-color, #6366f1)",
  color: "var(--accent-text, #fff)",
  minWidth: "20px",
  textAlign: "center",
  lineHeight: 1.4,
};

export default Sidebar;

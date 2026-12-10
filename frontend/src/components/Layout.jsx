import { Suspense, useContext, useEffect, useRef, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
// #475: removed ChevronDown import — the chevron next to the user name
// implied a dropdown affordance that didn't exist; clicking it just navigated
// to /profile. Logout is already a separate sibling button, so the simplest
// honest fix is to drop the chevron rather than add a dropdown that
// duplicates the logout button.
import {
  LogOut,
  Menu,
  Building2,
  Sun,
  Moon,
  Monitor,
  Info,
  CircleHelp,
} from "lucide-react";
import Sidebar from "./Sidebar";
import Omnibar from "./Omnibar";
// import Softphone from "./Softphone";
import TravelKeyboardShortcuts, {
  CRM_KEYBOARD_SHORTCUTS_EVENT,
} from "./travel/TravelKeyboardShortcuts";
// Wellness Admin Support Chatbot — wellness-vertical counterpart to the
// Softphone FAB (wellness hides the softphone; it gets the help widget).
import SupportChatWidget from "./SupportChatWidget";
import PageAccessGuard from "./PageAccessGuard";
import NotificationBell from "./NotificationBell";
import IconTooltipScope from "./ui/IconTooltipScope";
import Avatar from "./Avatar";
import TenantPageGuard from "./TenantPageGuard";
import { AuthContext, ThemeContext } from "../App";
import { getDomainBranding } from "../utils/domainBranding";
import { useSearchQuery } from "./search/SearchQueryContext";
import { useNotify } from "../utils/notify";
import { fetchApi } from "../utils/api";
import { setupPush } from "../utils/pushSetup";
import { confirmActiveFormExit } from "../utils/formNavigationGuard";
import { useProductTour } from "../tours/useProductTour";

// #555 (HI-06) — Option C: lock to single tenant per session. The chip is
// read-only; clicking it does NOT dispatch a tenant switch. To switch
// tenants, users log out and log back in. The pre-#555 in-session
// TenantSwitcher widget is gone (and stays gone — Layout.test.jsx
// pins `queryByTestId('tenant-switcher')` to NOT be in document).
//
// The chip surfaces:
//   - tenant.name (always)
//   - lock icon (always, indicates the lock-per-session policy)
//   - "wellness" label when tenant.vertical === 'wellness' (so the
//     Layout test's `chip.toHaveTextContent(/wellness/i)` assertion
//     resolves against the chip itself, not a sibling element)
function TenantChip({ tenant }) {
  // Don't render at all when tenant context is missing (pre-login / splash /
  // logged-out). Layout.test.jsx pins this contract.
  if (!tenant) return null;
  const isWellness = tenant.vertical === "wellness";
  return (
    <div
      data-testid="tenant-chip"
      className="app-tenant-chip"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 10,
        // #725 — keep the var(--accent-bg) reference (Layout.test.jsx pins
        // a regex match on the inline style + the absence of the legacy
        // `#f0f4ff` hex fallback). The chain is theme-aware: wellness +
        // travel set --accent-bg to their dark brand surface so the chip
        // reads as a branded tile; generic falls through to --subtle-bg-3
        // (translucent surface) so dark text reads cleanly.
        background:
          "var(--accent-bg, var(--subtle-bg-3, rgba(255,255,255,0.08)))",
        // Subtle inner-shadow + outer-border combo gives the chip a
        // tactile "card" feel rather than the previous flat pill. Border
        // stays --border-color (not --accent-color) so the chip doesn't
        // shout — the brand colour comes through the fill.
        border: "1px solid var(--border-color)",
        boxShadow:
          "inset 0 1px 0 rgba(255,255,255,0.08), var(--shadow-sm, 0 1px 2px rgba(0,0,0,0.08))",
        color: "var(--accent-text, var(--text-primary))",
        borderRadius: 10,
        padding: "4px 6px 4px 4px",
        fontSize: "0.85rem",
        fontWeight: 500,
        lineHeight: 1,
        maxWidth: 280,
      }}
      data-icon-tip={`Locked to ${tenant?.name || "this tenant"} for session — log out to switch`}
      data-tip-position="below"
    >
      {/* Branded mark — small inset tile holds the tenant icon. Using a
          translucent overlay on top of --accent-bg keeps the tile readable
          on both light-translucent (generic) and dark-saturated (wellness /
          travel) chip backgrounds without an extra theme variable. */}
      <span
        aria-hidden="true"
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 26,
          height: 26,
          borderRadius: 7,
          background: "rgba(255,255,255,0.14)",
          flexShrink: 0,
        }}
      >
        <Building2
          size={14}
          strokeWidth={2.25}
          style={{ color: "var(--accent-text, var(--accent-color))" }}
        />
      </span>

      <span
        className="app-tenant-name"
        style={{
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          minWidth: 0,
          paddingRight: 2,
        }}
      >
        {tenant?.name || "Organization"}
      </span>

      {isWellness && (
        <span
          style={{
            fontSize: "0.6rem",
            padding: "3px 8px",
            borderRadius: 999,
            background: "rgba(255,255,255,0.16)",
            color: "inherit",
            textTransform: "uppercase",
            letterSpacing: "0.1em",
            fontWeight: 700,
            flexShrink: 0,
          }}
        >
          Wellness
        </span>
      )}
    </div>
  );
}

// Keep this aligned with the drawer media queries in responsive.css. Tablets
// and small laptops need the full content width; a permanent 250px sidebar
// leaves too little room for the Leads workspace around 1024px.
const DRAWER_BREAKPOINT_PX = 1100;

const Layout = () => {
  const { user, setUser, setToken, token, tenant } = useContext(AuthContext);
  // #862 — top-bar theme toggle. Cycles light → dark → system (matches the
  // /settings Appearance card's 3-option group). Discoverable from anywhere
  // in the app, addressing the QA observation that the only theme control
  // was buried in /settings.
  const { theme, toggleTheme } = useContext(ThemeContext) || {};
  const { clearQuery: clearSearchQuery } = useSearchQuery();
  const notify = useNotify();
  const navigate = useNavigate();
  const location = useLocation();
  const {
    isAvailable: toursAvailable,
    effectiveEnabled: toursEnabled,
    currentFeature,
    startCurrentTour,
  } = useProductTour();
  // Wellness tenants use Callified.ai for voice — hide the built-in softphone
  const isWellness = tenant?.vertical === "wellness";
  const isTravel = tenant?.vertical === "travel";
  const isPickupPlotModule = !isWellness && !isTravel && (
    location.pathname === "/pickup-customers"
    || location.pathname === "/plot-payouts"
    || location.pathname.startsWith("/pickup-")
    || location.pathname === "/transport-persons"
    || location.pathname === "/plot-brokers"
    || location.pathname === "/billing-persons"
    || location.pathname === "/transport-workspace"
    || location.pathname === "/sales-workspace"
    || location.pathname === "/invoices"
    || location.pathname === "/billing"
  );
  const isGenericLeadsPage =
    !isWellness && !isTravel && location.pathname === "/leads";
  const isGenericExpensesPage =
    !isWellness && !isTravel && location.pathname === "/expenses";
  // The built-in Softphone FAB is intentionally disabled for Generic CRM.
  // Keep its import and mount code commented so it can be restored later
  // without affecting the separate GenericLeadsAssistant chat on /leads.
  // Travel navigation also opens shared top-level routes (for example
  // /leads, /invoices, and /tasks). Use the active tenant rather than the
  // URL prefix so travel shortcuts remain available on every travel page.
  const shortcutsEnabled = ["generic", "wellness", "travel"].includes(tenant?.vertical);
  const shortcutWorkspaceLabel = isTravel ? "Travel" : isWellness ? "Wellness" : "Generic CRM";
  // T2.1 (extends #228): drawer state for the mobile/tablet sidebar (<1100px).
  // Larger desktop widths keep the sidebar statically positioned.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [popupScrollLocked, setPopupScrollLocked] = useState(false);
  // Track viewport so we can apply role="dialog" + aria-modal only when the
  // sidebar is actually rendering as a drawer. SSR-safe initial value: assume
  // desktop, then sync on mount via the resize listener below.
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  // Keep a ref to the hamburger so we can return focus to it when the drawer
  // closes — required for keyboard / screen-reader users (WAI-ARIA APG dialog
  // pattern: focus must return to the trigger).
  const toggleRef = useRef(null);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    // Touch tablets use the same drawer shell as phones so equivalent tablet
    // devices do not switch between a sidebar layout and a hamburger layout
    // solely because their CSS viewport widths differ.
    const mql = window.matchMedia(`(max-width: ${DRAWER_BREAKPOINT_PX - 1}px)`);
    const touchMql = window.matchMedia('(hover: none) and (pointer: coarse) and (max-width: 1100px)');
    const update = () => setIsMobileViewport(mql.matches || touchMql.matches);
    update();
    // matchMedia change events: addEventListener is the modern API; some
    // older Safari builds only have addListener. Try modern first.
    if (mql.addEventListener) {
      mql.addEventListener("change", update);
      touchMql.addEventListener("change", update);
      return () => {
        mql.removeEventListener("change", update);
        touchMql.removeEventListener("change", update);
      };
    }
    mql.addListener(update);
    touchMql.addListener(update);
    return () => {
      mql.removeListener(update);
      touchMql.removeListener(update);
    };
  }, []);

  useEffect(() => {
    if (
      typeof document === "undefined" ||
      typeof MutationObserver === "undefined"
    ) {
      return undefined;
    }

    let frame = null;
    const hasVisibleModal = () =>
      Array.from(
        document.querySelectorAll(
          '[role="dialog"][aria-modal="true"], [data-scroll-lock="true"]',
        ),
      ).some((el) => {
        if (!el.isConnected) return false;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden")
          return false;
        return el.getClientRects().length > 0;
      });

    const sync = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = null;
        setPopupScrollLocked(hasVisibleModal());
      });
    };

    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-modal", "role", "style", "class", "hidden"],
    });
    window.addEventListener("resize", sync);

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, []);

  useEffect(() => {
    if (!popupScrollLocked) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [popupScrollLocked]);

  // When the drawer closes (either via backdrop, ESC, route change, or the
  // user resizing back to desktop), return focus to the hamburger so keyboard
  // users don't lose their place. Only fires when transitioning from
  // open → closed; the open path (focus into the drawer) is handled in
  // Sidebar.jsx where the first focusable link lives.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (wasOpenRef.current && !sidebarOpen) {
      toggleRef.current?.focus();
    }
    wasOpenRef.current = sidebarOpen;
  }, [sidebarOpen]);

  // If the user resizes from mobile back to desktop while the drawer is open,
  // close it — otherwise the drawer state lingers and the next mobile-resize
  // re-opens it unexpectedly. Cheap and idempotent.
  useEffect(() => {
    if (!isMobileViewport && sidebarOpen) setSidebarOpen(false);
  }, [isMobileViewport, sidebarOpen]);
  // trialEndsAt state was consumed by the old SubscriptionExpiryModal —
  // removed alongside the move to the hard SubscriptionGate paywall.

  // Auto-register push notifications after login (silent failures OK)
  useEffect(() => {
    if (token) setupPush(token).catch(() => {});
  }, [token]);

  // #704: document.title reflects tenant.name so operators with many open
  // tabs can pick out the CRM tab fast. Falls back to the app-wide brand.
  useEffect(() => {
    const branding = getDomainBranding();
    document.title =
      branding.title !== "Globussoft CRM"
        ? branding.title
        : tenant?.name
          ? `${tenant.name} — CRM`
          : branding.title;
  }, [tenant?.name]);

  const handleLogout = async () => {
    const formExit = await confirmActiveFormExit();
    if (formExit === false) return;
    if (formExit === null) {
      const confirmed = await notify.confirm({
        title: "Sign out?",
        message: "Are you sure you want to sign out of your account?",
        confirmText: "Sign out",
        cancelText: "Cancel",
        destructive: true,
      });
      if (!confirmed) return;
    }

    // #528 (CRIT-03 fix): revoke the JWT SERVER-SIDE before clearing local
    // state. POST /api/auth/logout reads req.user.jti and adds it to the
    // RevokedToken denylist (verifyToken middleware checks it on every
    // subsequent request). Without this call, the JWT remained valid until
    // its 7-day natural expiry — anyone who captured the bearer pre-logout
    // (XSS, shared device, leaked log line) could replay it indefinitely.
    //
    // We `await` so the server-side revocation is committed before we
    // navigate away, but wrap in try/catch so a network blip doesn't stall
    // the UI — local cleanup runs unconditionally either way. silent:true
    // so a transient 5xx doesn't fire an error toast on a path the user
    // is already leaving.
    try {
      await fetchApi("/api/auth/logout", { method: "POST", silent: true });
    } catch {
      /* server-side revoke failed — local cleanup still runs */
    }

    // #343: setToken(null) flows through setAuthToken → clears the in-memory
    // holder + sessionStorage. The legacy localStorage.removeItem('token')
    // call is now a defensive no-op against any stale pre-#343 token, kept
    // so users mid-migration don't end up with a ghost bearer hanging around.
    setUser(null);
    setToken(null);
    clearSearchQuery();
    try {
      localStorage.removeItem("token");
    } catch {
      /* ignore */
    }
    try {
      sessionStorage.clear();
    } catch {
      /* ignore */
    }
    navigate("/login");
  };

  return (
    <div
      className={`app-shell${isTravel ? " travel-app-shell" : ""}`}
      style={{
        // Anchor the application to all four viewport edges instead of
        // relying on viewport units. Some desktop Chrome/display-scaling
        // combinations can report a reduced vh while still painting a taller
        // document, which leaves body background visible below the footer.
        position: "fixed",
        inset: 0,
        display: "flex",
        overflow: "hidden",
        background: "var(--bg-color)",
      }}
    >
      <IconTooltipScope style={{ display: "contents" }}>
        <Sidebar
          mobileOpen={sidebarOpen}
          onMobileClose={() => setSidebarOpen(false)}
          isMobileViewport={isMobileViewport}
        />
      </IconTooltipScope>
      <div
        className="app-main"
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <header
          className="app-topbar"
          style={{
            display: "flex",
            justifyContent: "flex-end",
            alignItems: "center",
            padding: "8px 24px",
            gap: "12px",
            borderBottom: "1px solid var(--border-color)",
            background: "var(--surface-color)",
            minHeight: 48,
            flexShrink: 0,
          }}
        >
          <IconTooltipScope style={{ display: "contents" }}>
          {/* T2.1: hamburger toggle. Visibility is controlled entirely by the
              .sidebar-toggle class in responsive.css (hidden on desktop,
              inline-flex below 1100px with 44x44 touch target). The inline
              display:none was removed because React's inline style wins over
              stylesheets, which made the desktop @media flip impossible. */}
          <button
            ref={toggleRef}
            type="button"
            className="sidebar-toggle"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label={
              sidebarOpen ? "Close navigation menu" : "Open navigation menu"
            }
            data-icon-tip={
              sidebarOpen ? "Close navigation menu" : "Open navigation menu"
            }
            data-tip-position="below"
            aria-expanded={sidebarOpen}
            aria-controls="app-sidebar"
            style={{
              background: "none",
              border: "1px solid var(--border-color)",
              color: "var(--text-primary)",
              borderRadius: 8,
              width: 36,
              height: 36,
              cursor: "pointer",
            }}
          >
            <Menu size={18} />
          </button>
          {/* Inline global search bar — pages + every searchable entity.
              Sits between the hamburger and the tenant chip, fluidly
              consuming the available header width. Ctrl/Cmd+K focuses it
              and a dropdown panel surfaces beneath as the user types. */}
          <div
            className="app-header-search"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              marginRight: "auto",
              minWidth: 0,
            }}
          >
            <Omnibar />
            {shortcutsEnabled && (
              <button
                className={`crm-shortcuts-button${isTravel ? " travel-shortcuts-button" : ""}`}
                type="button"
                onClick={() => {
                  window.dispatchEvent(
                    new Event(CRM_KEYBOARD_SHORTCUTS_EVENT),
                  );
                }}
                data-icon-tip="Show keyboard shortcuts. You can also press Ctrl+/."
                data-tip-position="below"
                aria-label={`Show ${shortcutWorkspaceLabel} keyboard shortcuts`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: "none",
                  border: "none",
                  flexShrink: 0,
                  cursor: "pointer",
                  color: "var(--text-secondary)",
                  padding: "6px 8px",
                  borderRadius: "6px",
                  transition: "all 0.15s",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "rgba(255,255,255,0.06)";
                  e.currentTarget.style.color = "var(--text-primary)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "none";
                  e.currentTarget.style.color = "var(--text-secondary)";
                }}
              >
                <Info size={16} aria-hidden />
              </button>
            )}
          </div>
          <TenantChip tenant={tenant} />
          <NotificationBell />
          {toursAvailable && toursEnabled && currentFeature && (
            <button
              className="app-tour-launcher"
              type="button"
              onClick={startCurrentTour}
              data-icon-tip={`Tour ${currentFeature.label}`}
              data-tip-position="below"
              aria-label={`Tour this page: ${currentFeature.label}`}
              data-tour="tour-launcher"
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                background: "none",
                border: "1px solid var(--border-color)",
                cursor: "pointer",
                color: "var(--text-primary)",
                padding: "8px 12px",
                borderRadius: 8,
                fontSize: 13,
                fontWeight: 600,
                whiteSpace: "nowrap",
              }}
            >
              <CircleHelp size={17} />
              <span className="app-tour-label">Tour this page</span>
            </button>
          )}
          <button
            className="app-profile-button"
            onClick={() => navigate("/profile")}
            aria-label="Open profile"
            data-icon-tip="Open profile"
            data-tip-position="below"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              background: "none",
              border: "none",
              cursor: "pointer",
              color: "var(--text-primary)",
              fontSize: "0.85rem",
              fontWeight: 500,
              padding: "6px 10px",
              borderRadius: "6px",
              transition: "background 0.15s",
            }}
            onMouseEnter={(e) =>
              (e.currentTarget.style.background = "rgba(255,255,255,0.06)")
            }
            onMouseLeave={(e) => (e.currentTarget.style.background = "none")}
          >
            {/* #642: shared Avatar primitive renders a deterministic-coloured
                circle + role pip so signed-in operators can tell at a glance
                whether they're Owner / Admin / Manager / User. */}
            <Avatar
              name={user?.name || user?.email || "User"}
              size={28}
              roleBadge={user?.role || undefined}
              imageUrl={user?.profilePicture || undefined}
              disableTitle
            />
            <span className="app-profile-name">
              {user?.name || user?.email || "User"}
            </span>
          </button>
          {/* #862 — discoverable theme toggle button. Cycles
              light → dark → system and surfaces the active mode via icon
              + tooltip (Sun = light, Moon = dark, Monitor = system).
              Pre-fix the only control was buried under /settings →
              Appearance. */}
          {toggleTheme && (
            <button
              type="button"
              className="app-theme-toggle"
              onClick={toggleTheme}
              data-icon-tip={`Theme: ${theme === "light" ? "Light" : theme === "dark" ? "Dark" : "System"} — click to cycle`}
              data-tip-position="below"
              aria-label={`Switch theme (currently ${theme || "system"})`}
              style={{
                display: "flex",
                alignItems: "center",
                background: "none",
                border: "none",
                cursor: "pointer",
                color: "var(--text-secondary)",
                padding: "6px 8px",
                borderRadius: "6px",
                transition: "all 0.15s",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "rgba(255,255,255,0.06)";
                e.currentTarget.style.color = "var(--text-primary)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = "none";
                e.currentTarget.style.color = "var(--text-secondary)";
              }}
            >
              {theme === "light" ? (
                <Sun size={16} />
              ) : theme === "dark" ? (
                <Moon size={16} />
              ) : (
                <Monitor size={16} />
              )}
            </button>
          )}
          <button
            className="app-logout-button"
            onClick={handleLogout}
            data-icon-tip="Logout"
            data-tip-position="below"
            aria-label="Log out of your account"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "5px",
              background: "none",
              border: "none",
              cursor: "pointer",
              color: "var(--text-secondary)",
              fontSize: "0.8rem",
              padding: "6px 10px",
              borderRadius: "6px",
              transition: "all 0.15s",
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = "rgba(239,68,68,0.1)";
              e.currentTarget.style.color = "#ef4444";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = "none";
              e.currentTarget.style.color = "var(--text-secondary)";
            }}
          >
            <LogOut size={16} />
          </button>
          </IconTooltipScope>
        </header>
        <main
          data-tour="page-content"
          className={`${isPickupPlotModule ? "" : "page-fade-in"}${isWellness || isTravel ? "" : " generic-page-content"}${isGenericExpensesPage ? " generic-expenses-page-content" : ""}`}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            overflowX: "hidden",
            overflowY:
              popupScrollLocked || isGenericLeadsPage ? "hidden" : "auto",
            backgroundColor: "transparent",
          }}
        >
          <TravelKeyboardShortcuts enabled={shortcutsEnabled} vertical={tenant?.vertical} />
          {isTravel ? (
            <div className="travel-content-frame">
              <TenantPageGuard>
                <PageAccessGuard>
                  <Suspense fallback={<div role="status" style={{ padding: '1rem' }}>Loading page…</div>}><Outlet /></Suspense>
                </PageAccessGuard>
              </TenantPageGuard>
            </div>
          ) : (
            <TenantPageGuard>
              <PageAccessGuard>
                <Suspense fallback={<div role="status" style={{ padding: '1rem' }}>Loading page…</div>}><Outlet /></Suspense>
              </PageAccessGuard>
            </TenantPageGuard>
          )}
        </main>
        {/* #634: build identifier — small, low-contrast, app-shell footer.
            Version is sourced from backend/package.json at build time (see
            vite.config.js define block) so it stays aligned with /api/health.
            Git SHA is git rev-parse --short HEAD at build time, omitted in
            environments where git isn't available.
            #656: SHA is a recon leak for non-admin viewers (lets an attacker
            fingerprint the deployed commit and cross-reference vulnerable
            ranges). Version stays visible to everyone (it's already in the
            unauthenticated /api/health response). SHA is gated to ADMINs. */}
        <footer
          data-testid="app-build-footer"
          style={{
            flexShrink: 0,
            padding: "4px 16px",
            textAlign: "right",
            borderTop: "1px solid var(--border-color)",
            background: "var(--surface-color)",
            color: "var(--text-secondary)",
            fontSize: "0.7rem",
            lineHeight: 1.4,
            paddingBottom: "max(4px, env(safe-area-inset-bottom))",
          }}
        >
          <small style={{ fontSize: "inherit" }}>
            v
            {typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.0.0"}
            {user?.role === "ADMIN" &&
            typeof __APP_GIT_SHA__ !== "undefined" &&
            __APP_GIT_SHA__
              ? ` · ${__APP_GIT_SHA__}`
              : ""}
          </small>
        </footer>
      </div>
      {/* Generic CRM phone-call FAB intentionally disabled.
          {!isWellness && !isTravel && !isWhatsAppChat && !isGenericLeadsPage && <Softphone />}
      */}
      {/* Wellness Admin Support Chatbot — the component itself also guards
          on tenant.vertical === 'wellness' + authenticated user; the layout
          check avoids mounting it at all for other verticals. */}
      {isWellness && <SupportChatWidget />}
    </div>
  );
};

export default Layout;

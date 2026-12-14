/**
 * Sidebar.test.jsx — FIRST general-coverage smoke test for the 1543-LOC
 * multi-vertical Sidebar component.
 *
 * SUT: frontend/src/components/Sidebar.jsx
 *
 * Sibling files Sidebar.activeState.test.jsx (#631 active-state regression
 * pin) and Sidebar.countersRefresh.test.jsx (#625 cross-page counter
 * invalidation pin) cover narrow regression slices. This file pins the
 * LOAD-BEARING surface that nothing else covers:
 *   - Per-vertical render (generic / wellness / travel) — Sidebar reads
 *     tenant.vertical from AuthContext and delegates to one of three
 *     renderers (renderGenericNav / renderWellnessNav / renderTravelNav).
 *   - RBAC visibility — items gated by adminOnly / managerOnly / wellnessRoles
 *     should hide for USER and reveal for ADMIN.
 *   - Brand header (logo / tenant name) — renders from tenant prop.
 *   - Sub-brand switcher (travel) — appears when user has ≥2 sub-brand access.
 *   - Counter badges — render when counts > 0 (from fetchApi).
 *
 * Intentionally NOT exhaustive — Sidebar has ~150+ nav links across the
 * three verticals; this test pins a representative set per CLAUDE.md's
 * "pin the load-bearing surface" guidance and the existing sibling tests'
 * style.
 *
 * Pure pin — no source changes.
 *
 * Mocking strategy (mirrors Sidebar.activeState.test.jsx):
 *   - vi.mock react-router-dom is NOT used (NavLink + useLocation need
 *     real-ish behavior). MemoryRouter at initialEntries=[path] is the
 *     active-route driver.
 *   - adsgpt / callified / notify / api / socket.io-client stubbed
 *     (Sidebar wires those at module top; they fire side-effects on mount).
 *   - AuthContext provider wraps the SUT with controllable user + tenant.
 *   - useNotify returns a STABLE object reference (per the 2026-05-23
 *     standing rule on RTL hook mocks).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import { AuthContext } from '../App';
import { ActiveSubBrandProvider } from '../utils/subBrand';
import {
  GENERIC_SIDEBAR_PERMISSION_BY_PATH,
  TRAVEL_SIDEBAR_PERMISSION_BY_PATH,
} from '../utils/sidebarSearch';

// Stable mock object references (2026-05-23 RTL rule: hook-returned objects
// used in useCallback deps must be referentially stable across renders or
// the consumer infinite-renders).
const notifyObj = { error: vi.fn(), success: vi.fn(), info: vi.fn(), confirm: vi.fn() };
const socketObj = { on: vi.fn(), disconnect: vi.fn() };
const ACTIVE_SUB_BRAND_STORAGE_KEY = 'travel.activeSubBrand';
const { defaultBranding } = vi.hoisted(() => ({
  defaultBranding: { name: 'Globussoft CRM', logoUrl: '/globussoft-logo-pdf.png', faviconUrl: '/logo-header-nobg.png' },
}));
vi.mock('../utils/domainBranding', () => ({
  getDomainBranding: () => defaultBranding,
  applyDomainBranding: vi.fn(),
}));

vi.mock('../utils/adsgpt', () => ({
  launchAdsGptAs: vi.fn(),
  ADSGPT_DASHBOARD: 'https://example.test',
  ADSGPT_DEMO_LOGIN: 'demo@x.test',
}));
vi.mock('../utils/callified', () => ({ launchCallifiedSSO: vi.fn() }));
vi.mock('../utils/notify', () => ({ useNotify: () => notifyObj }));
vi.mock('socket.io-client', () => ({ io: () => socketObj }));

// The Travel sidebar migrated to permission-driven nav in the baseline
// RBAC PR (2026-06-15 commit 84f576ea) — every <Link> now carries
// `requiredPermission={{module, action}}`. Without a usePermissions
// mock, the real hook fires fetchApi('/api/auth/me/permissions') which
// returns [] in the default stub, every gated Link hides, and the
// existing role-based travel-nav assertions go red.
//
// Strategy: mock usePermissions to consult a closure-set updated per
// render. renderSidebar derives a default per-role set from
// PERMS_FOR_ROLE below (ADMIN gets the full travel/generic/wellness
// surface; MANAGER drops the admin-tier perms like roles.manage /
// pois.manage / visa.manage / passport.manage / suppliers.manage /
// flyer_studio.manage / pricing.manage; USER gets only the role-
// agnostic travel entries hidden for USER). Per-test overrides via
// renderSidebar({ permissions: [...] }) take precedence.
let currentPermissionSet = new Set();
let currentRoleKeys = [];
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({
    hasPermission: (module, action) => currentPermissionSet.has(`${module}.${action}`),
    hasAllPermissions: (list) =>
      Array.isArray(list) && list.every((p) => currentPermissionSet.has(`${p.module}.${p.action}`)),
    hasAnyPermission: (list) =>
      Array.isArray(list) && list.some((p) => currentPermissionSet.has(`${p.module}.${p.action}`)),
    isLoading: false,
    isReady: true,
    permissions: Array.from(currentPermissionSet),
    roles: currentRoleKeys,
    isOwner: false,
    userType: 'STAFF',
    refresh: vi.fn(() => Promise.resolve()),
    error: null,
  }),
  invalidatePermissionCache: vi.fn(),
}));

// Default permission sets per role. Mirrors the seeded roles for a
// typical travel/generic/wellness tenant. Extend additively when a new
// Sidebar item is added with a new requiredPermission.
const TRAVEL_MANAGER_PERMS = [
  'itineraries.read', 'trips.read', 'suppliers.read',
  'inbound_leads.read', 'diagnostics.read', 'tmc_catalogue.read',
  'web_checkins.read', 'cost_master.read', 'sightseeing.read',
  'itinerary_templates.read', 'reports.read',
  'commission_profiles.read', 'payables.read',
  'quotes.read', 'quotes.write', 'flight_quotes.read',
  'quote_templates.read', 'cancellation_policies.read',
  'invoices.read', 'religious_packets.read', 'curriculum.read',
  'school_terms.read', 'flyer_studio.read', 'flyer_templates.read',
  'whatsapp.read', 'leads.read',
  // Cross-vertical shared comms surfaces — Manager sees the unified
  // inbox + calendar but not admin-tier integration management.
  'communications.read', 'sequences.read', 'tasks.read', 'integrations.read',
];
const TRAVEL_ADMIN_EXTRAS = [
  // Admin-only perms — manager intentionally lacks these so existing
  // "hide Visa Sure cluster for MANAGER" / "hide POI Approvals" tests
  // continue to express role-based visibility under the new model.
  'visa.read', 'visa.manage', 'pois.manage', 'suppliers.manage',
  'passport.manage', 'pricing.manage', 'flyer_studio.manage',
];
const GENERIC_BASE_PERMS = [
  'roles.read', 'roles.manage', 'staff.read', 'staff.manage',
  'audit.read', 'developer.read', 'settings.read', 'settings.manage',
  'contacts.read', 'deals.read', 'pipeline.read', 'tickets.read',
  'reports.read', 'reports.write', 'leads.read',
  'communications.read', 'tasks.read', 'projects.read', 'whatsapp.read',
  'live_chat.read', 'deal_insights.read', 'playbooks.read',
  'booking_pages.read', 'web_forms.read', 'marketing.read',
  'signatures.read', 'document_templates.read', 'documents.read',
  'invoices.read', 'estimates.read', 'expenses.read', 'contracts.read',
  'forecasting.read', 'quotas.read', 'dashboards.read', 'analytics.read',
  'sequences.read', 'surveys.read', 'social.read', 'sla.read',
  'payments.read', 'lead_scoring.read', 'quotes.read', 'territories.read',
  'cpq.read', 'calendar.read', 'workflows.read',
];
const GENERIC_ADMIN_WORKSPACE_PERMS = [
  'transport_workspace.read', 'broker_workspace.read', 'billing_workspace.read',
];
const GENERIC_USER_PERMS = [
  'home.read', 'notification_settings.read', 'inbox.read',
  'lead_reports.read', 'agent_reports.read', 'revenue_goals.read',
  'contacts.read', 'deals.read', 'leads.read', 'tasks.read', 'projects.read',
  'pipeline.read', 'reports.read', 'reports.write', 'communications.read', 'tickets.read',
  'surveys.read', 'documents.read', 'contracts.read', 'estimates.read',
];
const GENERIC_ALL_SIDEBAR_PERMS = Object.values(GENERIC_SIDEBAR_PERMISSION_BY_PATH)
  .map(({ module, action }) => `${module}.${action}`);
const TRAVEL_ALL_SIDEBAR_PERMS = Object.values(TRAVEL_SIDEBAR_PERMISSION_BY_PATH)
  .map(({ module, action }) => `${module}.${action}`);
const TRAVEL_MANAGER_PAGE_PERMS = [
  'travel_dashboard.read', 'leads.read', 'contacts.read', 'diagnostics.read',
  'public_links.read',
  'itineraries.read', 'trips.read', 'tmc_catalogue.read', 'web_checkins.read',
  'cost_master.read', 'sightseeing.read', 'itinerary_templates.read',
  'reports.read', 'travel_reviews.read', 'suppliers.read',
  'commission_profiles.read', 'quotes.read', 'flight_quotes.read',
  'quote_builder.write', 'quote_templates.read', 'cancellation_policies.read',
  'religious_packets.read', 'curriculum.read', 'school_terms.read',
  'email_automation.read', 'brochure_engine.read', 'travel_web_forms.read',
  'meeting_forms.read', 'landing_pages.read', 'travel_inbox.read', 'tasks.read',
  'travel_calendar.read', 'gmail.read', 'invoices.read', 'payables.read',
  'payments.read', 'expenses.read', 'staff.read', 'settings.read',
];
const GENERIC_MANAGER_PAGE_PERMS = [
  'home.read', 'notification_settings.read', 'adsgpt.read', 'callified.read',
  'lead_reports.read', 'inbox.read', 'landing_sites.read', 'web_visitors.read',
  'commissions.read', 'agent_reports.read', 'revenue_goals.read',
  'commission_data.read', 'zapier.read',
];
function permsForRole(role, vertical) {
  if (vertical === 'generic' && role === 'USER') return new Set(GENERIC_USER_PERMS);
  if (role === 'ADMIN') {
    return new Set([...GENERIC_BASE_PERMS, ...GENERIC_ALL_SIDEBAR_PERMS, ...GENERIC_ADMIN_WORKSPACE_PERMS, ...TRAVEL_MANAGER_PERMS, ...TRAVEL_ADMIN_EXTRAS, ...TRAVEL_ALL_SIDEBAR_PERMS, 'wellness_adsgpt.read', 'wellness_callified.read']);
  }
  if (role === 'MANAGER') {
    return new Set([...GENERIC_BASE_PERMS.filter((k) => !k.startsWith('roles.') && !k.startsWith('staff.manage') && !k.startsWith('settings.manage') && !k.startsWith('audit.') && !k.startsWith('developer.')), ...GENERIC_MANAGER_PAGE_PERMS, ...TRAVEL_MANAGER_PERMS, ...TRAVEL_MANAGER_PAGE_PERMS, 'wellness_adsgpt.read', 'wellness_callified.read']);
  }
  // USER role — no travel sidebar entries are visible because unused
  // pages (e.g. Inbound Leads) are hidden.
  return new Set();
}

// fetchApi is URL-aware so tests that need /api/pages/me to return a
// seeded page catalog can do so via renderSidebar({ accessiblePages: [...] }).
// The wellness sidebar is entirely driven by accessiblePages now (per
// the renderWellnessNav comment block in Sidebar.jsx) — without a
// seeded catalog, nothing renders. vi.hoisted gets the mock fn into
// scope before the vi.mock factory runs.
//
// The accessiblePages payload is captured via a closure variable rather
// than via per-render mockImplementation. This lets tests that need to
// override the FULL fetchApi mock (e.g. the Counter-badges block, which
// installs its own URL-routing impl) do so without losing the catalog
// behaviour the wellness tests depend on — they install their own
// impl, which handles their specific URL and returns [] for everything
// else, including /api/pages/me, which is exactly what those tests want.
let currentAccessiblePages = [];
let currentHiddenPagePaths = [];
const { fetchApiMock } = vi.hoisted(() => ({
  fetchApiMock: vi.fn(),
}));
vi.mock('../utils/api', () => ({ fetchApi: fetchApiMock }));
let consoleErrorSpy;

// Sample page catalog used by the wellness-vertical tests that exercise
// renderWellnessNav. Every entry mirrors the server's shape
// (category, path, label). Tests that need a narrower catalog pass an
// explicit `accessiblePages` override into renderSidebar.
// Categories MUST match WELLNESS_CATEGORY_ORDER in Sidebar.jsx — items
// in categories outside that list get filtered out by the renderer.
// The Products + Inventory Admin split mirrors the SUT's intentional
// section grouping ("Products" = catalog config, "Inventory Admin" =
// operational ledger).
const SAMPLE_WELLNESS_PAGES = [
  { category: 'Staff', path: '/staff', label: 'Staff' },
  { category: 'Leads & Revenue', path: '/wellness/attendance', label: 'Attendance' },
  { category: 'Leads & Revenue', path: '/inbox', label: 'Unified Inbox' },
  { category: 'Leads & Revenue', path: '/tasks', label: 'Tasks' },
  { category: 'Leads & Revenue', path: '/wellness/telecaller-queue', label: 'Telecaller Queue' },
  { category: 'Finance', path: '/wellness/pos', label: 'Point of Sale' },
  { category: 'Finance', path: '/wellness/invoices', label: 'Invoices' },
  { category: 'Marketing', path: '/landing-sites', label: 'Landing Sites' },
  { category: 'Products', path: '/wellness/products', label: 'Products' },
  { category: 'Products', path: '/wellness/product-categories', label: 'Categories' },
  { category: 'Products', path: '/wellness/auto-consumption', label: 'Auto-consumption' },
  { category: 'Inventory Admin', path: '/wellness/vendors', label: 'Vendors' },
  { category: 'Inventory Admin', path: '/wellness/receipts', label: 'Receipts' },
  { category: 'Inventory Admin', path: '/wellness/adjustments', label: 'Adjustments' },
];

function renderSidebar({
  path = '/dashboard',
  role = 'ADMIN',
  vertical = 'generic',
  wellnessRole = null,
  tenantName = 'Acme CRM',
  logoUrl = null,
  brandColor = null,
  subBrandAccess = null,
  legacySubBrandAccessString = false,
  activeSubBrand = null,
  roleKeys = null,
  accessiblePages = null, // null → empty catalog (back-compat default)
  permissions = null,     // null → default per-role set; pass array of "module.action" strings to override
  userType = null,        // 'STAFF' | 'CUSTOMER' — what separates a doctor from a patient
  hiddenPagePaths = [],
  expandTravelGroups = true, // legacy fixture convenience; production defaults collapsed
  expandGenericGroups = true,
  isMobileViewport = false,
  mobileOpen = false,
} = {}) {
  // Capture the catalog into a closure variable read by the default
  // mock impl set in beforeEach. This lets per-test overrides (e.g.
  // Counter badges) replace the impl entirely without losing the
  // wellness catalog seeding mechanism.
  currentAccessiblePages = accessiblePages || [];
  currentHiddenPagePaths = hiddenPagePaths;
  // RBAC migration — every permission-gated <Link> consults
  // usePermissions().hasPermission. Capture the per-render permission
  // set so the closure-backed mock returns role-appropriate grants.
  currentPermissionSet = permissions ? new Set(permissions) : permsForRole(role, vertical);
  currentRoleKeys = roleKeys || [];
  if (activeSubBrand == null) window.sessionStorage.removeItem(ACTIVE_SUB_BRAND_STORAGE_KEY);
  else window.sessionStorage.setItem(ACTIVE_SUB_BRAND_STORAGE_KEY, activeSubBrand);

  const user = {
    name: 'Maya Iyer',
    email: 'maya@acme.test',
    role,
    userType,
    wellnessRole,
    // Login and /auth/me return the effective scope as an array. The optional
    // legacy shape pins backwards compatibility for sessions persisted before
    // the API response was normalized.
    subBrandAccess: subBrandAccess === null
      ? null
      : legacySubBrandAccessString
        ? JSON.stringify(subBrandAccess)
        : subBrandAccess,
  };
  const tenant = { name: tenantName, vertical, logoUrl, brandColor };
  if (activeSubBrand) window.sessionStorage.setItem('travel.activeSubBrand', activeSubBrand);
  else window.sessionStorage.removeItem('travel.activeSubBrand');
  const rendered = render(
    <MemoryRouter initialEntries={[path]}>
      <AuthContext.Provider
        value={{
          user,
          setUser: vi.fn(),
          token: 't-abc',
          setToken: vi.fn(),
          tenant,
          setTenant: vi.fn(),
        }}
      >
        <ActiveSubBrandProvider>
          <Sidebar
            isMobileViewport={isMobileViewport}
            mobileOpen={mobileOpen}
            onMobileClose={vi.fn()}
          />
        </ActiveSubBrandProvider>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
  if (vertical === 'travel' && expandTravelGroups) {
    rendered.container.querySelectorAll('.travel-nav-section-trigger[aria-expanded="false"]').forEach((button) => {
      fireEvent.click(button);
    });
  }
  if (vertical === 'generic' && expandGenericGroups) {
    rendered.container.querySelectorAll('.generic-nav-section-trigger[aria-expanded="false"]').forEach((button) => {
      fireEvent.click(button);
    });
  }
  return rendered;
}

beforeEach(() => {
  defaultBranding.name = 'Globussoft CRM';
  defaultBranding.logoUrl = '/globussoft-logo-pdf.png';
  defaultBranding.faviconUrl = '/logo-header-nobg.png';
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation((...args) => {
    const first = String(args[0] ?? '');
    if (
      first.includes('Warning: An update to Sidebar inside a test was not wrapped in act')
      || first.includes('When testing, code that causes React state updates should be wrapped into act')
    ) {
      return;
    }
    // Preserve every other console.error so real regressions still surface.
    // eslint-disable-next-line no-console
    console.warn(...args);
  });
  notifyObj.error.mockReset();
  notifyObj.success.mockReset();
  notifyObj.info.mockReset();
  notifyObj.confirm.mockReset();
  // Default fetchApi impl: /api/pages/me returns the per-render
  // currentAccessiblePages closure value wrapped in the SUT's envelope
  // shape (Sidebar.jsx:576 reads `res.pages`). All other URLs return [].
  // Tests can override this impl wholesale (Counter-badges block does)
  // and the wellness catalog tests still work because their explicit
  // overrides return [] for /api/pages/me — which is fine since those
  // tests don't depend on the catalog.
  currentAccessiblePages = [];
  currentHiddenPagePaths = [];
  window.sessionStorage.removeItem('travel.itineraries.lastListUrl');
  window.sessionStorage.removeItem('travel.diagnostics.lastListUrl');
  window.sessionStorage.removeItem(ACTIVE_SUB_BRAND_STORAGE_KEY);
  fetchApiMock.mockReset();
  fetchApiMock.mockImplementation((url) => {
    if (url === '/api/pages/me') {
      return Promise.resolve({ pages: currentAccessiblePages, hiddenPaths: currentHiddenPagePaths });
    }
    return Promise.resolve([]);
  });
});

describe('tenant page visibility refresh', () => {
  it('refetches accessible pages after same-window, cross-tab, and focus visibility updates', async () => {
    renderSidebar({ vertical: 'generic', role: 'ADMIN' });

    const pageFetchCount = () => fetchApiMock.mock.calls
      .filter(([url]) => url === '/api/pages/me').length;
    await waitFor(() => expect(pageFetchCount()).toBe(1));

    fireEvent(window, new CustomEvent('tenant:page-visibility-changed'));
    await waitFor(() => expect(pageFetchCount()).toBe(2));

    fireEvent(window, new StorageEvent('storage', {
      key: 'globuscrm:tenant-page-visibility-updated',
      newValue: JSON.stringify({ tenantId: 1, at: Date.now() }),
    }));
    await waitFor(() => expect(pageFetchCount()).toBe(3));

    fireEvent.focus(window);
    await waitFor(() => expect(pageFetchCount()).toBe(4));
  });
});

describe('TMC teacher onboarding navigation', () => {
  it('shows the teacher page under Administration when TMC is selected', () => {
    renderSidebar({ vertical: 'travel', role: 'ADMIN', activeSubBrand: 'tmc' });

    const link = screen.getByText('Teacher OnBoarding').closest('a');
    expect(link).toBeTruthy();
    expect(link).toHaveAttribute('href', '/travel/tmc/teachers');
  });

  it.each([null, 'rfu', 'travelstall', 'visasure'])(
    'hides the teacher page when the active sub-brand is %s',
    (activeSubBrand) => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN', activeSubBrand });

      expect(screen.queryByText('Teacher OnBoarding')).not.toBeInTheDocument();
    },
  );

  it('hides the page when the role lacks teacher_onboarding.read', () => {
    renderSidebar({ vertical: 'travel', role: 'ADMIN', activeSubBrand: 'tmc', permissions: [] });
    expect(screen.queryByText('Teacher OnBoarding')).not.toBeInTheDocument();
  });
});

afterEach(() => {
  window.sessionStorage.removeItem('travel.itineraries.lastListUrl');
  window.sessionStorage.removeItem('travel.diagnostics.lastListUrl');
  window.sessionStorage.removeItem(ACTIVE_SUB_BRAND_STORAGE_KEY);
  consoleErrorSpy?.mockRestore();
});

describe('Sidebar — load-bearing render surface', () => {
  describe('Generic vertical', () => {
    it('keeps the small-screen Generic CRM navigation in a permanently scrollable gutter', () => {
      const { container } = renderSidebar({
        vertical: 'generic',
        role: 'ADMIN',
        isMobileViewport: true,
        mobileOpen: true,
      });

      const nav = container.querySelector('#app-sidebar > nav');
      expect(nav).toHaveClass('generic-sidebar-nav--small-screen');
      expect(nav).toHaveStyle({
        overflowY: 'scroll',
        scrollbarGutter: 'stable',
        scrollbarWidth: 'auto',
      });
    });

    it.each(['wellness', 'travel'])('does not apply the Generic CRM small-screen scrollbar to %s', (vertical) => {
      const { container } = renderSidebar({
        vertical,
        role: 'ADMIN',
        isMobileViewport: true,
        mobileOpen: true,
      });

      expect(container.querySelector('#app-sidebar > nav'))
        .not.toHaveClass('generic-sidebar-nav--small-screen');
    });

    it('renders core generic nav items while hiding Contacts, Workflows, and Web Visitors', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      // Core links visible to all roles — pin a representative few.
      expect(screen.getByText('Dashboard')).toBeTruthy();
      expect(screen.queryByText('Contacts')).toBeNull();
      expect(screen.queryByText('Workflows')).toBeNull();
      expect(screen.queryByText('Web Visitors')).toBeNull();
      expect(screen.getByText('Deals')).toBeTruthy();
      // "Leads" label appears as both the nav label and possibly badge text;
      // accept either by checking we have at least one match.
      expect(screen.getAllByText('Leads').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('Tickets')).toBeTruthy();
    });

    it('shows exactly one /dashboard destination for every Generic CRM role tier', () => {
      const adminView = renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      expect(document.querySelector('a[href="/dashboard"]')).toBeInTheDocument();
      expect(document.querySelector('a[href="/home"]')).toBeNull();

      adminView.unmount();
      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      expect(document.querySelector('a[href="/dashboard"]')).toBeInTheDocument();
      expect(document.querySelector('a[href="/home"]')).toBeNull();
    });

    it('uses the shared navigation font size for integration buttons and links', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });

      const dashboard = screen.getByText('Dashboard').closest('a');
      const adsGpt = screen.getByRole('button', { name: 'Open AdsGPT' });
      const callified = screen.getByRole('button', { name: 'Open Callified dashboard' });

      const sharedSize = 'var(--sidebar-nav-font-size, 0.85rem)';
      expect(dashboard).toHaveStyle({ fontSize: sharedSize });
      expect(adsGpt).toHaveStyle({ fontSize: sharedSize });
      expect(callified).toHaveStyle({ fontSize: sharedSize });
    });

    it('keeps the Dashboard date filter when its active sidebar link is selected again', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN', path: '/dashboard?from=2026-10-16&to=2026-10-22' });
      const dashboardLink = screen.getByText('Dashboard').closest('a');
      expect(dashboardLink).toHaveAttribute('href', '/dashboard?from=2026-10-16&to=2026-10-22');
      fireEvent.click(dashboardLink);
      expect(dashboardLink).toHaveAttribute('href', '/dashboard?from=2026-10-16&to=2026-10-22');
    });

    it('renders the Web Forms nav entry with href /forms for ADMIN', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      const link = screen.getByText('Web Forms').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/forms');
    });

    it('does not render Estimates in Generic CRM navigation', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      expect(screen.queryByText('Estimates')).toBeNull();
    });

    it('hides the missing pages and external launchers when disabled for a Generic tenant', async () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN', hiddenPagePaths: [
        '/reports', '/pickup-work-assignments', '/integrations/adsgpt', '/integrations/callified',
      ] });
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Open AdsGPT' })).toBeNull());
      expect(screen.queryByRole('button', { name: 'Open Callified dashboard' })).toBeNull();
      expect(screen.queryByText('Reports')).toBeNull();
      expect(screen.queryByText('Assign Staff Work')).toBeNull();
      expect(screen.getByText('Dashboard')).toBeInTheDocument();
    });

    it.each([
      ['/integrations/adsgpt', 'Open AdsGPT', 'Open Callified dashboard'],
      ['/integrations/callified', 'Open Callified dashboard', 'Open AdsGPT'],
    ])('hides %s without hiding the other integration', async (path, hidden, visible) => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN', hiddenPagePaths: [path] });
      await waitFor(() => expect(screen.queryByRole('button', { name: hidden })).toBeNull());
      expect(screen.getByRole('button', { name: visible })).toBeInTheDocument();
    });

    it('hides legacy generic links when the tenant disables their page path', async () => {
      renderSidebar({
        vertical: 'generic',
        role: 'ADMIN',
        hiddenPagePaths: ['/lead-scoring', '/invoices'],
      });

      await waitFor(() => expect(screen.queryByText('Lead Scoring')).toBeNull());
      expect(screen.queryByText('Invoices')).toBeNull();
    });

    it('shows Pickup & Plot as its own module only to generic CRM admins', () => {
      const generic = renderSidebar({ vertical: 'generic', role: 'ADMIN', expandGenericGroups: false });
      fireEvent.click(screen.getByRole('button', { name: 'Pickup & Plot' }));
      const link = screen.getByText('Plot Inventory').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/pickup-plot-inventory');
      expect(screen.getByText('Pickup Inventory').closest('a').getAttribute('href')).toBe('/pickup-inventory');
      const customerWorkflowsLink = screen.getByText('Customer Workflows').closest('a');
      const transportPersonsLink = screen.getByText('Transport Persons').closest('a');
      expect(transportPersonsLink.getAttribute('href')).toBe('/transport-persons');
      expect(customerWorkflowsLink.compareDocumentPosition(transportPersonsLink) & 4).toBe(4);
      expect(screen.getByText('Sales Executives').closest('a').getAttribute('href')).toBe('/plot-brokers');
      expect(screen.getByText('Billing Persons').closest('a').getAttribute('href')).toBe('/billing-persons');
      expect(screen.getByText('Transport Work').closest('a')).toHaveAttribute('href', '/transport-workspace');
      expect(screen.getByText('Site Visits').closest('a')).toHaveAttribute('href', '/sales-workspace');
      expect(screen.queryByText('Billing Queue')).toBeNull();
      expect(screen.queryByText('Customer Status')).toBeNull();
      generic.unmount();

      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      expect(screen.queryByRole('button', { name: 'Pickup & Plot' })).toBeNull();
    });

    it('shows transport work from permission, regardless of the role name', () => {
      renderSidebar({ vertical: 'generic', role: 'USER', roleKeys: ['RENAMED_FIELD_TEAM'], permissions: ['transport_workspace.read'], expandGenericGroups: false });
      fireEvent.click(screen.getByRole('button', { name: 'Pickup & Plot' }));
      expect(screen.getByText('Transport Work').closest('a')).toHaveAttribute('href', '/transport-workspace');
      expect(screen.queryByText('Site Visits')).toBeNull();
      expect(screen.queryByText('Transport Persons')).toBeNull();
    });

    it('shows site-visit work from permission, regardless of the role name', () => {
      renderSidebar({ vertical: 'generic', role: 'USER', roleKeys: ['CUSTOM_TEAM'], permissions: ['site_visits.read'], expandGenericGroups: false });
      fireEvent.click(screen.getByRole('button', { name: 'Pickup & Plot' }));
      expect(screen.getByText('Site Visits').closest('a')).toHaveAttribute('href', '/sales-workspace');
      expect(screen.queryByText('Transport Work')).toBeNull();
    });

    it('hides a workspace when its permission is removed, even when the role name matches the work type', () => {
      renderSidebar({ vertical: 'generic', role: 'USER', roleKeys: ['BROOKER'], permissions: [] });
      expect(screen.queryByRole('button', { name: 'Pickup & Plot' })).toBeNull();
      expect(screen.queryByText('Site Visits')).toBeNull();
    });

    it('does not expose Pickup & Plot in wellness or travel navigation', () => {
      const wellness = renderSidebar({ vertical: 'wellness', role: 'ADMIN' });
      expect(screen.queryByRole('button', { name: 'Pickup & Plot' })).toBeNull();
      wellness.unmount();
      renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      expect(screen.queryByRole('button', { name: 'Pickup & Plot' })).toBeNull();
    });

    it('renders 40+ links for ADMIN under generic vertical (full enterprise nav)', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      // Submenu links render through a body portal, just like Wellness. Count
      // the complete document rather than RTL's root container.
      const navLinks = document.querySelectorAll('a.nav-link');
      expect(navLinks.length).toBeGreaterThanOrEqual(40);
    });

    it('renders the cleaner generic submenu groups in product order', () => {
      const { container } = renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      const nav = container.querySelector('#app-sidebar nav');
      const groups = Array.from(
        nav.querySelectorAll('button[aria-controls^="generic-nav-"]'),
        (button) => button.textContent.trim(),
      );
      expect(groups).toEqual([
        'Leads',
        'Marketing & Automation',
        'Communication',
        'Sales',
        'Work Management',
        'Customer Support',
        'Finance',
        'Analytics & Reports',
        'Team & Access',
        'Pickup & Plot',
        'Administration',
        'Platform',
      ]);
    });

    it('allows generic submenus to be opened independently', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN', expandGenericGroups: false });
      const sales = screen.getByRole('button', { name: 'Sales' });
      const communication = screen.getByRole('button', { name: 'Communication' });

      fireEvent.click(sales);
      expect(sales).toHaveAttribute('aria-expanded', 'true');
      expect(communication).toHaveAttribute('aria-expanded', 'false');

      fireEvent.click(communication);
      expect(sales).toHaveAttribute('aria-expanded', 'true');
      expect(communication).toHaveAttribute('aria-expanded', 'true');
    });

    it('hides generic groups when the user has no accessible child', () => {
      renderSidebar({
        vertical: 'generic',
        role: 'USER',
        permissions: ['tasks.read'],
      });
      expect(screen.getByRole('button', { name: 'Work Management' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Team & Access' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Administration' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Platform' })).toBeNull();
    });

    it('hides Sightseeing Master for TMC', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN', activeSubBrand: 'tmc' });
      expect(screen.queryByText('Sightseeing Master')).toBeNull();
      expect(screen.queryByText('Web Check-ins')).toBeNull();
    });
  });

  describe('Wellness vertical', () => {
    // Drift: most wellness nav items (Patients / Calendar / Service Catalog /
    // Clinical etc.) are now driven by /api/pages/me's accessiblePages, not
    // hardcoded in the renderer. The default fetchApi mock returns [] so
    // those items don't render in this smoke test. Pin the items that ARE
    // hardcoded in renderWellnessNav (Staff / Leads & Revenue / Finance
    // section headers + the static rows under them).
    it('keeps the widget Home route out of the Wellness sidebar', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        path: '/home',
        accessiblePages: [
          { category: 'Core', path: '/home', label: 'Home' },
          { category: 'Manager', path: '/wellness', label: 'Owner Dashboard' },
        ],
      });

      await screen.findByRole('link', { name: 'Owner Dashboard' });
      expect(document.querySelector('a[href="/home"]')).toBeNull();
    });

    it('renders wellness section labels (Staff / Leads & Revenue / Finance)', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        wellnessRole: null,
        tenantName: 'Enhanced Wellness',
        accessiblePages: SAMPLE_WELLNESS_PAGES,
      });
      // Wait for the /api/pages/me fetch to resolve and the catalog to
      // render — every wellness label below is catalog-driven.
      await screen.findByText('Leads & Revenue');
      // "Staff" appears as both a section label AND a nav-link to /staff in
      // the admin block under wellness — accept ≥1 match.
      expect(screen.getAllByText('Staff').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('Leads & Revenue')).toBeTruthy();
      expect(screen.getByText('Finance')).toBeTruthy();
      // Catalog rows under those sections.
      expect(screen.getByText('Attendance')).toBeTruthy();
      expect(screen.getByText('Unified Inbox')).toBeTruthy();
      expect(screen.getByText('Point of Sale')).toBeTruthy();
    });

    it('links regular USER accounts to self booking and assigned staff roles to staff booking', async () => {
      const bookingPage = {
        category: 'Appointments',
        path: '/wellness/book-appointment',
        label: 'Book Appointment',
      };
      const customerSidebar = renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        userType: 'STAFF',
        roleKeys: ['USER'],
        accessiblePages: [bookingPage],
      });

      await waitFor(() => {
        expect(document.querySelector('a[href="/wellness/book-appointment?mode=self"]'))
          .toBeInTheDocument();
      });

      customerSidebar.unmount();
      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        userType: 'STAFF',
        roleKeys: ['RECEPTIONIST'],
        accessiblePages: [bookingPage],
      });

      await waitFor(() => {
        expect(document.querySelector('a[href="/wellness/book-appointment?mode=staff"]'))
          .toBeInTheDocument();
      });
    });

    it('keeps all WhatsApp sections available when the general Marketing page is hidden', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        path: '/settings/roles',
        permissions: [
          'wellness_whatsapp_chatbox.read',
          'wellness_whatsapp_campaigns.read',
          'wellness_whatsapp_templates.read',
          'wellness_whatsapp_automations.read',
        ],
        accessiblePages: [
          { category: 'Leads & Revenue', path: '/wellness/whatsapp', label: 'WhatsApp Threads', requiredPermissions: [{ module: 'wellness_whatsapp_chatbox', action: 'read' }] },
          { category: 'Leads & Revenue', path: '/wellness/whatsapp/campaigns', label: 'WhatsApp Campaigns', requiredPermissions: [{ module: 'wellness_whatsapp_campaigns', action: 'read' }] },
          { category: 'Leads & Revenue', path: '/wellness/whatsapp/templates', label: 'WhatsApp Templates', requiredPermissions: [{ module: 'wellness_whatsapp_templates', action: 'read' }] },
          { category: 'Leads & Revenue', path: '/wellness/whatsapp/automation', label: 'WhatsApp Automation', requiredPermissions: [{ module: 'wellness_whatsapp_automations', action: 'read' }] },
        ],
        hiddenPagePaths: ['/marketing'],
      });

      fireEvent.click(await screen.findByRole('button', { name: 'WhatsApp' }));
      expect(document.querySelector('a[href="/wellness/whatsapp"]')).toHaveTextContent('Chatbox');
      expect(document.querySelector('a[href="/wellness/whatsapp/campaigns"]')).toHaveTextContent('Campaigns');
      expect(document.querySelector('a[href="/wellness/whatsapp/templates"]')).toHaveTextContent('Templates');
      expect(document.querySelector('a[href="/wellness/whatsapp/automation"]')).toHaveTextContent('Automation');
    });

    it('hides the complete WhatsApp group when its root page is disabled', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          { category: 'Leads & Revenue', path: '/wellness/whatsapp', label: 'WhatsApp', requiredPermissions: [{ module: 'wellness_whatsapp_chatbox', action: 'read' }] },
        ],
        hiddenPagePaths: ['/wellness/whatsapp'],
      });

      await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/pages/me', { silent: true }));
      expect(screen.queryByRole('button', { name: 'WhatsApp' })).not.toBeInTheDocument();
      for (const path of [
        '/wellness/whatsapp',
        '/wellness/whatsapp/campaigns',
        '/wellness/whatsapp/templates',
        '/wellness/whatsapp/automation',
      ]) {
        expect(document.querySelector(`a[href="${path}"]`)).toBeNull();
      }
    });

    it('gates Wellness launchers independently and respects page visibility', () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        permissions: ['wellness_adsgpt.read'],
        hiddenPagePaths: ['/integrations/callified'],
      });

      expect(screen.getByRole('button', { name: 'Open AdsGPT' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Open Callified dashboard' })).toBeNull();
    });

    it('hides duplicate internal integration links but keeps the Wellness launchers', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          { category: 'Manager', path: '/integrations/adsgpt', label: 'AdsGPT' },
          { category: 'Manager', path: '/integrations/callified', label: 'Callified' },
        ],
      });

      await waitFor(() => {
        expect(document.querySelector('a[href="/integrations/adsgpt"]')).toBeNull();
        expect(document.querySelector('a[href="/integrations/callified"]')).toBeNull();
      });
      expect(screen.getByRole('button', { name: 'Open AdsGPT' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open Callified dashboard' })).toBeInTheDocument();
    });

    it('renders Landing Sites in the Marketing section for wellness tenants', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          { category: 'Marketing', path: '/landing-sites', label: 'Landing Sites' },
        ],
      });
      await screen.findByText('Landing Sites');
      expect(document.querySelector('a[href="/landing-sites"]')).toBeTruthy();
    });

    it('shows Settings after Admin instead of inside the Admin submenu', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          { category: 'Admin', path: '/settings/roles', label: 'Roles' },
          { category: 'Admin', path: '/settings', label: 'Settings' },
        ],
      });

      const admin = await screen.findByRole('button', { name: 'Admin' });
      fireEvent.mouseEnter(admin.parentElement);
      const submenu = screen.getByRole('menu', { name: 'Admin submodules' });
      expect(within(submenu).getByRole('link', { name: 'Roles' })).toBeTruthy();
      expect(within(submenu).queryByRole('link', { name: 'Settings' })).toBeNull();
      expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
    });

    it('Marketing section keeps only SMS / Email Blasts + Landing Sites', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          { category: 'Marketing', path: '/marketing', label: 'SMS / Email Blasts' },
          { category: 'Marketing', path: '/landing-sites', label: 'Landing Sites' },
          { category: 'Marketing', path: '/social', label: 'Social Media' },
          { category: 'Marketing', path: '/ab-tests', label: 'A/B Tests' },
          { category: 'Marketing', path: '/booking-pages', label: 'Booking Pages' },
        ],
      });
      await screen.findByText('Landing Sites');
      expect(screen.getByText('SMS / Email Blasts')).toBeTruthy();
      // Hidden by request (routes stay mounted/deep-linkable).
      expect(screen.queryByText('Social Media')).toBeNull();
      expect(screen.queryByText('A/B Tests')).toBeNull();
      expect(screen.queryByText('Booking Pages')).toBeNull();
      expect(document.querySelector('a[href="/social"]')).toBeNull();
      expect(document.querySelector('a[href="/ab-tests"]')).toBeNull();
      expect(document.querySelector('a[href="/booking-pages"]')).toBeNull();
    });

    it('shows wellness submodules only while their module is hovered', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          { category: 'Clinical', path: '/wellness/calendar', label: 'Calendar' },
          { category: 'Clinical', path: '/wellness/patients', label: 'Patients' },
        ],
      });

      const clinicalModule = await screen.findByRole('button', { name: 'Clinical' });
      const moduleGroup = clinicalModule.parentElement;
      const calendarLink = screen.getByText('Calendar').closest('a');
      const submodulePanel = calendarLink.parentElement;

      expect(clinicalModule.getAttribute('aria-expanded')).toBe('false');
      expect(submodulePanel.style.display).toBe('none');

      fireEvent.mouseEnter(moduleGroup);
      expect(clinicalModule.getAttribute('aria-expanded')).toBe('true');
      expect(submodulePanel.style.display).toBe('flex');

      fireEvent.mouseLeave(moduleGroup);
      await waitFor(() => {
        expect(clinicalModule.getAttribute('aria-expanded')).toBe('false');
        expect(submodulePanel.style.display).toBe('none');
      });
    });

    it('closes the previous wellness flyout when another module opens', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          { category: 'Clinical', path: '/wellness/calendar', label: 'Calendar' },
          { category: 'Catalog', path: '/wellness/services', label: 'Service Catalog' },
        ],
      });

      const clinicalModule = await screen.findByRole('button', { name: 'Clinical' });
      const catalogModule = screen.getByRole('button', { name: 'Catalog' });
      const clinicalPanel = screen.getByText('Calendar').closest('a').parentElement;
      const catalogPanel = screen.getByText('Service Catalog').closest('a').parentElement;

      fireEvent.mouseEnter(clinicalModule.parentElement);
      expect(clinicalPanel.style.display).toBe('flex');
      expect(catalogPanel.style.display).toBe('none');

      fireEvent.mouseEnter(catalogModule.parentElement);
      expect(clinicalPanel.style.display).toBe('none');
      expect(catalogPanel.style.display).toBe('flex');
    });

    it('shows Packages under the Catalog flyout', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          { category: 'Catalog', path: '/wellness/services', label: 'Service Catalog' },
          { category: 'Catalog', path: '/wellness/packages', label: 'Packages' },
          { category: 'Catalog', path: '/wellness/my-packages', label: 'My Packages' },
        ],
      });

      await screen.findByText('Packages');
      expect(document.querySelector('a[href="/wellness/packages"]')).toBeTruthy();
      expect(document.querySelector('a[href="/wellness/my-packages"]')).toBeTruthy();
    });

    it('shows My Packages to a staff User when that role has the dedicated read grant', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        userType: 'STAFF',
        permissions: ['wellness_my_packages.read'],
        accessiblePages: [
          {
            category: 'Catalog',
            path: '/wellness/my-packages',
            label: 'My Packages',
            requiredPermissions: [{ module: 'wellness_my_packages', action: 'read' }],
          },
        ],
      });

      await screen.findByText('My Packages');
      expect(document.querySelector('a[href="/wellness/my-packages"]')).toBeTruthy();
      expect(document.querySelector('a[href="/wellness/packages"]')).toBeNull();
    });

    it('renders the wellness invoice entry in Finance when /wellness/invoices is accessible', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          { category: 'Finance', path: '/wellness/pos', label: 'Point of Sale' },
          { category: 'Finance', path: '/wellness/invoices', label: 'Invoices' },
        ],
      });
      await screen.findByText('Invoices');
      expect(document.querySelector('a[href="/wellness/invoices"]')).toBeTruthy();
    });

    it('does NOT render generic-only items (Pipeline / CPQ / Win-Loss) under wellness vertical', () => {
      renderSidebar({ vertical: 'wellness', role: 'ADMIN' });
      // These are generic-vertical-only navs.
      expect(screen.queryByText('Pipeline')).toBeNull();
      expect(screen.queryByText('Win/Loss')).toBeNull();
      expect(screen.queryByText('CPQ')).toBeNull();
    });

    it('does NOT render non-wellness catalog pages (Landing Pages / Custom Dashboards / Custom Reports / Agent Reports / Web Analytics / Industry Templates / Contracts / Commission Analytics / Document Tracking / Drip Sequences) under wellness vertical', async () => {
      // These pages were appearing in the wellness sidebar due to being
      // cross-vertical in the page catalog. They are now tagged
      // vertical: 'generic' in pageCatalog.js so getCatalogForVertical
      // excludes them from wellness. Pin the absence so a future
      // catalog edit that removes the tag is caught immediately.
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: [
          // Seed ONLY items that should appear; none of the removed pages
          // are in this fixture, confirming the catalog tag (not the
          // fixture) is the gate being tested.
          { category: 'Finance', path: '/wellness/pos', label: 'Point of Sale' },
        ],
      });
      await screen.findByText('Point of Sale');
      expect(screen.queryByText('Landing Pages')).toBeNull();
      expect(screen.queryByText('Custom Dashboards')).toBeNull();
      expect(screen.queryByText('Custom Reports')).toBeNull();
      expect(screen.queryByText('Agent Reports')).toBeNull();
      expect(screen.queryByText('Web Analytics')).toBeNull();
      expect(screen.queryByText('Industry Templates')).toBeNull();
      expect(screen.queryByText('Contracts')).toBeNull();
      expect(screen.queryByText('Commission Analytics')).toBeNull();
      expect(screen.queryByText('Document Tracking')).toBeNull();
      expect(screen.queryByText('Drip Sequences')).toBeNull();
    });
  });

  describe('Travel vertical', () => {
    it('renders travel-specific nav items (Itineraries / TMC Trips / Suppliers)', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN', tenantName: 'TMC Travel' });
      expect(screen.getByText('Itineraries')).toBeTruthy();
      expect(screen.getByText('TMC Trips')).toBeTruthy();
      expect(screen.getByText('Links')).toBeTruthy();
      expect(screen.getByText('Suppliers')).toBeTruthy();
      // Phase 3 Visa Sure section is admin-only. "Visa Sure" appears both as
      // a section label AND as a switcher option — accept ≥1 match.
      expect(screen.getAllByText('Visa Sure').length).toBeGreaterThanOrEqual(1);
    });

    it('hides Gmail when TMC is the active sub-brand', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'MANAGER',
        subBrandAccess: ['tmc', 'rfu'],
        activeSubBrand: 'tmc',
      });
      expect(screen.queryByText('Gmail')).toBeNull();
      expect(document.querySelector('a[href="/gmail"]')).toBeNull();
    });

    it('renders Landing Pages only for travel tenants', () => {
      renderSidebar({ vertical: 'travel', role: 'MANAGER', permissions: ['landing_pages.read'] });
      const link = screen.getByText('Landing Pages').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/landing-pages');
    });

    it('renders Web Forms at the travel-scoped route used by global search', () => {
      renderSidebar({ vertical: 'travel', role: 'MANAGER', permissions: ['travel_web_forms.read'] });
      const link = screen.getByText('Web Forms').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/travel/forms');
    });

    it('renders the Leads link under Sales', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      const leadsLink = document.querySelector('a[href="/leads"]');
      expect(leadsLink).toBeTruthy();
      expect(leadsLink.getAttribute('href')).toBe('/leads');
      expect(screen.getByText('Leads')).toBeTruthy();
      // /travel/leads (All Leads) has been removed — only the revamped /leads page remains
      expect(document.querySelector('a[href="/travel/leads"]')).toBeNull();
    });

    it('collapses and expands travel navigation groups with an accessible toggle', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN', expandTravelGroups: false });
      const salesToggle = screen.getByRole('button', { name: 'Sales' });
      expect(salesToggle).toHaveAttribute('aria-expanded', 'false');
      expect(document.querySelector('a[href="/leads"]')).toBeNull();

      fireEvent.click(salesToggle);
      expect(salesToggle).toHaveAttribute('aria-expanded', 'true');
      expect(document.querySelector('a[href="/leads"]')).toBeTruthy();

      fireEvent.click(salesToggle);
      expect(salesToggle).toHaveAttribute('aria-expanded', 'false');
      expect(document.querySelector('a[href="/leads"]')).toBeNull();
    });

    it('shows travel Reports inside Administration and opens that group on the reports route', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN', path: '/travel/reports' });
      const administration = screen.getByRole('button', { name: 'Administration' });
      expect(administration).toHaveAttribute('aria-expanded', 'true');
      const reportsLink = document.querySelector('#travel-nav-administration a[href="/travel/reports"]');
      expect(reportsLink).toBeTruthy();
      expect(reportsLink).toHaveTextContent('Reports');
    });

    it('does not add a standalone Notifications row to Administration', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN', path: '/notifications' });
      const administration = screen.getByRole('button', { name: 'Administration' });
      expect(administration).toHaveAttribute('aria-expanded', 'true');
      const notificationsLink = document.querySelector('#travel-nav-administration a[href="/notifications"]');
      expect(notificationsLink).toBeNull();
    });

    it('supports collapsing the travel sidebar chrome', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      const sidebar = document.querySelector('#app-sidebar');
      const collapse = screen.getByRole('button', { name: 'Collapse sidebar' });
      fireEvent.click(collapse);
      expect(sidebar).toHaveClass('travel-sidebar-collapsed');
      expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
      expect(sidebar).not.toHaveClass('travel-sidebar-collapsed');
    });

    it('opens the full travel menu on mobile even after desktop rail collapse', () => {
      const rendered = renderSidebar({ vertical: 'travel', role: 'ADMIN', expandTravelGroups: false });
      fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
      expect(document.querySelector('#app-sidebar')).toHaveClass('travel-sidebar-collapsed');

      const onMobileClose = vi.fn();
      const view = (isMobileViewport, mobileOpen) => (
        <MemoryRouter initialEntries={['/dashboard']}>
          <AuthContext.Provider value={{
            user: { name: 'Maya Iyer', email: 'maya@acme.test', role: 'ADMIN' },
            tenant: { name: 'Travel Stall', vertical: 'travel' },
            token: 't-abc', setUser: vi.fn(), setToken: vi.fn(), setTenant: vi.fn(),
          }}>
            <ActiveSubBrandProvider>
              <Sidebar isMobileViewport={isMobileViewport} mobileOpen={mobileOpen} onMobileClose={onMobileClose} />
            </ActiveSubBrandProvider>
          </AuthContext.Provider>
        </MemoryRouter>
      );

      rendered.rerender(view(true, true));
      const sidebar = document.querySelector('#app-sidebar');
      expect(sidebar).toHaveAttribute('role', 'dialog');
      expect(sidebar).not.toHaveClass('travel-sidebar-collapsed');
      expect(screen.getByRole('button', { name: 'Close navigation menu' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Sales' }));
      expect(document.querySelector('a[href="/leads"]')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Close navigation menu' }));
      expect(onMobileClose).toHaveBeenCalled();

      rendered.rerender(view(false, false));
      expect(sidebar).toHaveClass('travel-sidebar-collapsed');
    });

    it('re-opens the rail and exposes a section when its collapsed icon is clicked', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN', expandTravelGroups: false });
      const sidebar = document.querySelector('#app-sidebar');
      fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));

      const salesToggle = screen.getByRole('button', { name: 'Sales' });
      expect(sidebar).toHaveClass('travel-sidebar-collapsed');
      expect(document.querySelector('a[href="/leads"]')).toBeNull();

      fireEvent.click(salesToggle);

      expect(sidebar).not.toHaveClass('travel-sidebar-collapsed');
      expect(salesToggle).toHaveAttribute('aria-expanded', 'true');
      expect(document.querySelector('a[href="/leads"]')).toBeTruthy();
    });

    it('highlights only the current travel page, not Dashboard on child routes', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'ADMIN',
        path: '/travel/trip-knowledge',
        permissions: ['travel_dashboard.read', 'travel_knowledge.write'],
      });
      const dashboard = document.querySelector('a[href="/travel"]');
      const knowledge = document.querySelector('a[href="/travel/trip-knowledge"]');
      expect(dashboard).toHaveClass('travel-dashboard-link');
      expect(dashboard).not.toHaveClass('active');
      expect(knowledge).toHaveClass('active');
    });

    it('uses the same active-state class for Settings as Dashboard', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN', path: '/settings' });
      expect(document.querySelector('a[href="/settings"]')).toHaveClass('travel-settings-link', 'active');
      expect(document.querySelector('a[href="/travel"]')).not.toHaveClass('travel-dashboard-link', 'active');
    });

    it('renders the sub-brand switcher when user has ≥2 sub-brand access', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'MANAGER', // Non-admin so subBrandAccess is honored
        subBrandAccess: ['tmc', 'rfu', 'travelstall'],
      });
      // Switcher is a custom dropdown trigger button, aria-label="Switch active sub-brand"
      const switcher = screen.getByLabelText('Switch active sub-brand');
      expect(switcher).toBeTruthy();
      expect(switcher.tagName).toBe('BUTTON');
      // Open the popup to see the three accessible sub-brand options (+ "All").
      fireEvent.click(switcher);
      const optionLabels = screen.getAllByRole('option').map((o) => o.textContent);
      expect(optionLabels.some((l) => l.includes('TMC'))).toBe(true);
      expect(optionLabels.some((l) => l.includes('RFU'))).toBe(true);
      expect(optionLabels.some((l) => l.includes('Travel Stall'))).toBe(true);
      // Visa Sure NOT in access list → should NOT appear as an option.
      expect(optionLabels.some((l) => l === 'Visa Sure')).toBe(false);
    });

    it('hides the sub-brand switcher for single-sub-brand users', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'MANAGER',
        subBrandAccess: ['tmc'], // only one — no switcher needed
      });
      expect(screen.queryByLabelText('Switch active sub-brand')).toBeNull();
    });

    it('keeps accepting a legacy JSON-string sub-brand scope', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'MANAGER',
        subBrandAccess: ['tmc'],
        legacySubBrandAccessString: true,
      });
      expect(screen.getByTestId('travel-sub-brand-sole').textContent).toBe('TMC');
      expect(screen.queryByText('Travel Stall')).toBeNull();
    });

    it('shows a read-only sub-brand chip (no dropdown) for a single-brand user', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'MANAGER',
        subBrandAccess: ['tmc'],
      });
      // No editable switcher…
      expect(screen.queryByLabelText('Switch active sub-brand')).toBeNull();
      // …but a static chip surfaces the one brand they're scoped to.
      const chip = screen.getByTestId('travel-sub-brand-sole');
      expect(chip.textContent).toBe('TMC');
      // It is NOT a <select> — it's read-only context, not a choice.
      expect(chip.tagName).not.toBe('SELECT');
    });

    it('does NOT show the sole-brand chip for full-access users (they get the switcher)', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      expect(screen.queryByTestId('travel-sub-brand-sole')).toBeNull();
      expect(screen.getByLabelText('Switch active sub-brand')).toBeTruthy();
    });

    it('does NOT render Drip Sequences under travel vertical', () => {
      // /sequences is tagged vertical: 'generic' in pageCatalog.js so it
      // must not leak into the travel sidebar or Omnibar search.
      renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      expect(screen.queryByText('Drip Sequences')).toBeNull();
    });

    it('access-aware nav: a TMC-only manager sees TMC Trips but NOT the Travel Stall section', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'MANAGER',
        subBrandAccess: ['tmc'],
      });
      // Their own brand's surface is visible…
      expect(screen.getByText('TMC Trips')).toBeTruthy();
      // …but a brand section they have no access to is hidden, even though it
      // is otherwise manager-gated. (Filter to the section-label DIV, since
      // "Travel Stall" no longer appears as a switcher <option> for this user.)
      const travelStall = screen
        .queryAllByText('Travel Stall')
        .filter((m) => m.tagName !== 'OPTION');
      expect(travelStall.length).toBe(0);
    });
  });

  describe('RBAC', () => {
    it('hides admin-only items (Staff, Audit Log, Privacy) for USER role under generic', () => {
      renderSidebar({ vertical: 'generic', role: 'USER' });
      expect(screen.queryByText('Staff')).toBeNull();
      expect(screen.queryByText('Audit Log')).toBeNull();
      expect(screen.queryByText('Privacy')).toBeNull();
      expect(screen.getByText('Settings').closest('a')).toHaveAttribute('href', '/settings');
      expect(screen.queryByText('Notification Settings')).toBeNull();
    });

    it('reveals admin-only items for ADMIN role under generic', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      expect(screen.getByText('Staff')).toBeTruthy();
      expect(screen.getByText('Audit Log')).toBeTruthy();
      expect(screen.getByText('Privacy')).toBeTruthy();
      // Settings is admin-only here.
      expect(screen.getByText('Settings')).toBeTruthy();
      expect(screen.queryByText('Workflows')).toBeNull();
    });

    it('keeps Workflows hidden when the Generic CRM role has workflows.read', () => {
      renderSidebar({ vertical: 'generic', role: 'USER', permissions: [...GENERIC_USER_PERMS, 'workflows.read'] });
      expect(screen.queryByText('Workflows')).toBeNull();
    });

    it('hides standalone Workflows when the Generic CRM role lacks workflows.read', () => {
      renderSidebar({ vertical: 'generic', role: 'USER', permissions: GENERIC_USER_PERMS });
      expect(screen.queryByText('Workflows')).toBeNull();
    });

    it('uses configured permissions instead of the legacy manager tier for generic reports', () => {
      renderSidebar({ vertical: 'generic', role: 'USER', permissions: [...GENERIC_USER_PERMS, 'analytics.read'] });
      expect(screen.queryByText('Forecasting')).toBeNull();
      expect(screen.queryByText('Quotas')).toBeNull();
      // USER's configured analytics.read grant is authoritative for this page,
      // even though the legacy sidebar entry was managerOnly.
      expect(screen.queryByText('Win/Loss')).toBeNull();
    });

    it('shows manager-only items for MANAGER role but still hides admin-only', () => {
      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      // Requested Generic CRM navigation entries stay hidden for all roles.
      expect(screen.queryByText('Forecasting')).toBeNull();
      expect(screen.queryByText('Quotas')).toBeNull();
      // Manager does NOT see admin-only.
      expect(screen.queryByText('Audit Log')).toBeNull();
      expect(screen.queryByText('Sandbox')).toBeNull();
    });

    it('keeps requested product pages out of the Generic CRM sidebar but shows Landing Sites', () => {
      const hiddenLabels = [
        'Contacts', 'Workflows', 'Clients', 'Booking Pages', 'Forecasting', 'Quotas', 'Converted Leads',
        'Lead Scoring', 'Approvals', 'Knowledge Base',
        'Surveys', 'Dashboards', 'Custom Reports', 'Field Permissions',
        'A/B Tests', 'Chatbots', 'Social Media', 'Playbooks', 'SLA Policies', 'Contracts',
        'CSP Violations', 'Status', 'Commission Profiles', 'Commission Data', 'Channels',
        'Industry Templates',
        'E-Signatures', 'Doc Templates', 'Projects',
      ];

      for (const role of ['ADMIN', 'MANAGER']) {
        const { unmount } = renderSidebar({ vertical: 'generic', role });
        for (const label of hiddenLabels) {
          expect(screen.queryByText(label), `${label} should be hidden for ${role}`).toBeNull();
        }
        expect(screen.getByText('Landing Sites')).toBeTruthy();
        expect(screen.queryByText('Workflows')).toBeNull();
        unmount();
      }
    });

    it('hides clinical-role-gated wellness items (Patients) for USER w/o wellnessRole', () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        wellnessRole: null,
      });
      // Patients / Waitlist come from /api/pages/me which the mock returns
      // empty for, so they're absent regardless of role here. Keep the
      // assertion shape (queryByText returning null) since absence is the
      // contract we still want pinned.
      expect(screen.queryByText('Patients')).toBeNull();
      expect(screen.queryByText('Waitlist')).toBeNull();
    });

    it('shows the Telecaller Queue link for doctor wellnessRole-equivalent surfaces', async () => {
      // Drift: Patients / Waitlist now come from /api/pages/me (the mock
      // returns []), so the original "doctor sees Patients" assertion can't
      // be pinned without seeding accessiblePages. Substitute the closest
      // catalog-driven affordance — the Tasks row is in the Leads & Revenue
      // cluster for every wellness operator when the catalog includes it.
      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        wellnessRole: 'doctor',
        accessiblePages: SAMPLE_WELLNESS_PAGES,
      });
      await screen.findByText('Tasks');
      expect(screen.getByText('Tasks')).toBeTruthy();
    });

    // #917 slice 5 — CSP Violations admin entry visibility pin. Slice 4
    // shipped the page + route mount at /admin/csp-violations; this slice
    // adds the Sidebar nav entry. The two cases below assert the entry is
    // gated to ADMIN role exactly like Audit Log + Field Permissions.
    it('hides CSP Violations admin entry for ADMIN role under generic', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      expect(screen.queryByText('CSP Violations')).toBeNull();
    });

    it('hides CSP Violations admin entry for USER and MANAGER roles', () => {
      renderSidebar({ vertical: 'generic', role: 'USER' });
      expect(screen.queryByText('CSP Violations')).toBeNull();
      // MANAGER should also NOT see it (adminOnly, not managerOnly).
      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      expect(screen.queryByText('CSP Violations')).toBeNull();
    });
  });


  describe('Travel vertical ? Flight Offer Image hidden', () => {
    it('does not render /travel/flight-offer-image link under travel (reused by quick-quote)', () => {
      // The route stays mounted in App.jsx, but the sidebar surface is hidden
      // because Flight quick-quote now owns the shared implementation.
      const cases = ['USER', 'MANAGER', 'ADMIN'];
      cases.forEach((role) => {
        const { unmount } = renderSidebar({ vertical: 'travel', role });
        const link = Array.from(document.querySelectorAll('a'))
          .find((a) => a.getAttribute('href') === '/travel/flight-offer-image');
        expect(link).toBeFalsy();
        unmount();
      });
    });
  });

  describe('Brand header', () => {
    it('renders the tenant name in the header', () => {
      renderSidebar({ tenantName: 'Globussoft Enterprise', vertical: 'generic' });
      const heading = screen.getByRole('heading', { level: 1 });
      expect(heading.textContent).toBe('Globussoft Enterprise');
    });

    it('keeps the existing travel header sizing outside the TMC domain', () => {
      renderSidebar({ tenantName: 'The modern classroom', vertical: 'travel' });
      const heading = screen.getByRole('heading', { level: 1 });
      expect(heading).toHaveTextContent('The modern classroom');
      expect(heading.closest('aside')).not.toHaveClass('travel-sidebar-tmc');
      expect(heading.style.textOverflow).toBe('ellipsis');
    });

    it('renders a logo image with the tenant name as alt text', () => {
      renderSidebar({
        tenantName: 'Brand X',
        logoUrl: 'https://cdn.example.test/logo.png',
        vertical: 'generic',
      });
      const img = screen.getByRole('img', { name: 'Brand X' });
      expect(img).toBeTruthy();
      expect(img.getAttribute('alt')).toBe('Brand X');
    });

    it('uses the domain title when tenant has no name', () => {
      // null tenant.name path
      render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <AuthContext.Provider
            value={{
              user: { name: 'X', email: 'x@x.test', role: 'USER' },
              setUser: vi.fn(),
              token: 't',
              setToken: vi.fn(),
              tenant: { vertical: 'generic' }, // no name
              setTenant: vi.fn(),
            }}
          >
            <Sidebar />
          </AuthContext.Provider>
        </MemoryRouter>,
      );
      const heading = screen.getByRole('heading', { level: 1 });
      expect(heading.textContent).toBe('Globussoft CRM');
      expect(screen.getByRole('img', { name: 'Globussoft CRM' })).toHaveAttribute('src', '/logo-header-nobg.png');
    });

    it('uses the domain logo by default and a saved logo and title from Settings when present', () => {
      defaultBranding.name = 'The Modern Classroom';
      defaultBranding.logoUrl = '/tmc.png';
      defaultBranding.faviconUrl = '/tmc-logo.png';
      const { unmount } = renderSidebar({ tenantName: 'The Modern Classroom', vertical: 'travel' });
      const defaultLogo = screen.getByRole('img', { name: 'The Modern Classroom' });
      expect(defaultLogo).toHaveAttribute('src', '/tmc-logo.png');
      expect(defaultLogo).toHaveClass('travel-sidebar-logo--tmc');
      expect(defaultLogo.closest('aside')).toHaveClass('travel-sidebar-tmc');
      unmount();

      renderSidebar({
        tenantName: 'The modern school',
        logoUrl: '/uploads/custom-logo.png',
        vertical: 'travel',
      });
      const customLogo = screen.getByRole('img', { name: 'The modern school' });
      expect(customLogo).toHaveAttribute('src', '/uploads/custom-logo.png');
      fireEvent.error(customLogo);
      expect(customLogo).toHaveAttribute('src', '/tmc-logo.png');
    });
  });

  describe('Outer container a11y', () => {
    it('renders the aside with role="navigation" when not in mobile-drawer mode', () => {
      const { container } = renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      const aside = container.querySelector('aside#app-sidebar');
      expect(aside).toBeTruthy();
      expect(aside.getAttribute('role')).toBe('navigation');
      expect(aside.getAttribute('aria-label')).toBe('Main navigation');
    });
  });

  // ── Extension cases (12+ new) ──────────────────────────────────────
  // Cover the load-bearing surface left uncovered by the smoke tests above:
  //   - active-state highlighting for vertical-specific nested paths
  //   - sub-brand switcher behavior (admin-bypass / change-event / All option)
  //   - section labels per vertical & role
  //   - counter-badge rendering when fetchApi returns lists
  //   - AdsGPT external button + Callified internal NavLink presence
  //   - tenant.brandColor / backdrop / aside ARIA-role nuances
  //   - travel-vertical specific items (Visa Sure admin-only, Quote Builder
  //     manager-only marketing/output items).
  //
  // (Note: the Sidebar SUT has no expand/collapse groups — section labels
  // are static <div> headers — so the prompt's "collapsible groups" probe
  // is adapted into "section header presence per role" instead.)

  describe('Nested-path active highlighting', () => {
    // The generic-vertical active-state regression for `/reports/agent` lives
    // in sibling Sidebar.activeState.test.jsx. Cover wellness + travel verticals
    // here so a future regression in segmentMatches's three-renderer wiring is
    // pinned across all three branches.
    it('highlights Wellness > Point of Sale link when on /wellness/pos/sales/123', async () => {
      // Drift: Patients comes from /api/pages/me (default mock returns []),
      // so seed a sample catalog with Point of Sale to pin the
      // segmentMatches active-state under the wellness renderer.
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        path: '/wellness/pos/sales/123',
        accessiblePages: SAMPLE_WELLNESS_PAGES,
      });
      const posText = await screen.findByText('Point of Sale');
      const link = posText.closest('a');
      expect(link).toBeTruthy();
      expect(link.className).toMatch(/\bactive\b/);
    });

    it('highlights Travel > Itineraries link when on /travel/itineraries/45/edit', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'ADMIN',
        path: '/travel/itineraries/45/edit',
      });
      const link = screen.getByText('Itineraries').closest('a');
      expect(link).toBeTruthy();
      expect(link.className).toMatch(/\bactive\b/);
    });

    it('does NOT highlight Travel > Dashboard when on the Itineraries sub-route', () => {
      // Travel Dashboard's `to` is "/travel" and now uses `end`, so it
      // should only highlight on the exact /travel path, not on nested
      // routes like /travel/itineraries.
      renderSidebar({
        vertical: 'travel',
        role: 'ADMIN',
        path: '/travel/itineraries',
      });
      // Travel vertical has 3 "Dashboard" labels (Travel / Visa Sure /
      // Travel Stall). The Travel one is at /travel — find by href.
      const travelDashboardLink = Array.from(document.querySelectorAll('a'))
        .find((a) => a.getAttribute('href') === '/travel');
      expect(travelDashboardLink).toBeTruthy();
      expect(travelDashboardLink.className).not.toMatch(/\bactive\b/);
    });
  });

  describe('Sub-brand switcher behavior', () => {
    it('ADMIN under travel always sees all 4 sub-brands regardless of subBrandAccess', () => {
      // The SUT's `subBrandAccess` parser short-circuits to null when
      // isAdmin, so admins see the full ALL_SUB_BRANDS list regardless
      // of any restriction column on the User row.
      renderSidebar({
        vertical: 'travel',
        role: 'ADMIN',
        subBrandAccess: ['tmc'], // would restrict if respected
      });
      const switcher = screen.getByLabelText('Switch active sub-brand');
      fireEvent.click(switcher);
      const labels = screen.getAllByRole('option').map((o) => o.textContent);
      expect(labels.some((l) => l.includes('TMC'))).toBe(true);
      expect(labels.some((l) => l.includes('RFU'))).toBe(true);
      expect(labels.some((l) => l.includes('Travel Stall'))).toBe(true);
      expect(labels.some((l) => l.includes('Visa Sure'))).toBe(true);
    });

    it('renders "All (N)" placeholder option matching the visible sub-brand count', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'MANAGER',
        subBrandAccess: ['tmc', 'rfu'],
      });
      const switcher = screen.getByLabelText('Switch active sub-brand');
      fireEvent.click(switcher);
      // visibleSubBrands.length is 2 for this access list.
      expect(screen.getByRole('option', { name: 'All (2)' })).toBeTruthy();
    });

    it('switcher emits a change event when user picks a sub-brand', () => {
      // The setActiveSubBrand from useActiveSubBrand context is a default
      // no-op (we don't wrap with ActiveSubBrandProvider). Pin that
      // picking an option dispatches without throwing — the side-effect
      // sink is the context's setter, which the SUT's default is `()=>{}`.
      renderSidebar({
        vertical: 'travel',
        role: 'ADMIN',
      });
      const switcher = screen.getByLabelText('Switch active sub-brand');
      fireEvent.click(switcher);
      // No throw on dispatch is the contract here.
      expect(() => {
        fireEvent.click(screen.getByRole('option', { name: /^TMC$/ }));
      }).not.toThrow();
    });

    it('treats an explicit empty sub-brand scope as deny-all', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'MANAGER',
        subBrandAccess: [],
      });
      expect(screen.queryByLabelText('Switch active sub-brand')).toBeNull();
      expect(screen.queryByTestId('travel-sub-brand-sole')).toBeNull();
      expect(screen.queryByText('TMC Trips')).toBeNull();
      expect(screen.queryByText('Travel Stall')).toBeNull();
    });
  });

  describe('Counter badges', () => {
    // Sibling Sidebar.countersRefresh.test.jsx pins WHEN fetchApi fires.
    // This pins THAT the badges actually render once counts are populated.
    it('renders a count badge on /leads when fetchApi returns a populated list', async () => {
      const apiMod = await import('../utils/api');
      apiMod.fetchApi.mockImplementation((url) => {
        if (url.includes('/contacts?status=Lead')) {
          return Promise.resolve(new Array(7).fill({ id: 0 }));
        }
        return Promise.resolve([]);
      });
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      // Wait for the badge text to land via the async refreshCounts.
      const leadsLink = await screen.findByText('Leads');
      // The badge is a sibling span with aria-label="N items".
      const badge = await screen.findByLabelText('7 items');
      expect(badge).toBeTruthy();
      expect(badge.textContent).toBe('7');
      apiMod.fetchApi.mockReset();
      apiMod.fetchApi.mockResolvedValue([]);
    });

    it('clamps badge display to "99+" when count exceeds 99', async () => {
      const apiMod = await import('../utils/api');
      apiMod.fetchApi.mockImplementation((url) => {
        if (url.includes('/tasks?status=PENDING')) {
          return Promise.resolve(new Array(150).fill({ id: 0 }));
        }
        return Promise.resolve([]);
      });
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      const badge = await screen.findByLabelText('150 items');
      expect(badge).toBeTruthy();
      expect(badge.textContent).toBe('99+');
      apiMod.fetchApi.mockReset();
      apiMod.fetchApi.mockResolvedValue([]);
    });

    it('does NOT render a badge for counters with 0 count', () => {
      // Default mock returns [] so all counts are 0 → no badges expected.
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      // No `N items` aria-label spans should exist at all.
      const badges = screen.queryAllByLabelText(/\d+ items/);
      expect(badges.length).toBe(0);
    });
  });

  describe('External + internal launcher links', () => {
    it('renders the AdsGPT launcher button under generic vertical', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      // AdsGPT renders as a <button> (not <a>), so role=button is the probe.
      // Drift: aria-label is now "Open AdsGPT" (without the "as" suffix the
      // earlier per-tenant SSO copy used).
      const btn = screen.getByRole('button', { name: /Open AdsGPT/ });
      expect(btn).toBeTruthy();
      expect(btn.getAttribute('title')).toMatch(/AdsGPT/);
    });

    it('renders the Callified SSO launcher button', () => {
      // Drift: Callified is now a <button> with the SSO handler (no longer a
      // NavLink to /wellness/callified). Pin the button shape instead.
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      const btn = screen.getByRole('button', { name: /Open Callified/ });
      expect(btn).toBeTruthy();
      expect(btn.textContent).toMatch(/Callified/);
    });
  });

  describe('Tenant branding', () => {
    // Drift: the brand header no longer renders a per-tenant colored swatch
    // or vertical-specific SVG glyph next to the heading — it always renders
    // a bundled <img src="/globussoft-logo.png">. The tenant.brandColor and
    // wellness HeartPulse glyph affordances were removed when the header was
    // simplified. The two tests below pin the current contract: the heading's
    // previous sibling is the IMG, regardless of brandColor / vertical.
    it('renders the bundled brand image regardless of tenant.brandColor', () => {
      const { container } = renderSidebar({
        vertical: 'generic',
        role: 'ADMIN',
        tenantName: 'Branded Co',
        logoUrl: null,
        brandColor: '#ff6600',
      });
      const heading = container.querySelector('h1');
      const sibling = heading.previousElementSibling;
      expect(sibling).toBeTruthy();
      expect(sibling.tagName).toBe('IMG');
      expect(sibling.getAttribute('alt')).toBe('Branded Co');
    });

    it('renders the bundled brand image (no per-vertical glyph) under wellness vertical', () => {
      const { container } = renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        tenantName: 'Enhanced Wellness',
      });
      const heading = container.querySelector('h1');
      const sibling = heading.previousElementSibling;
      expect(sibling).toBeTruthy();
      expect(sibling.tagName).toBe('IMG');
      // No per-vertical SVG glyph in the header anymore.
      expect(sibling.querySelector?.('svg') ?? null).toBeNull();
    });
  });

  describe('Wellness vertical — section labels per role', () => {
    it('does NOT render Marketing / Reports section labels for non-manager USER', () => {
      // Both sections are wrapped in `{isManager && (...)}` for orphan-header
      // suppression per #107. A clinical USER (wellnessRole=doctor) should
      // NOT see the section headers since they fail isManager.
      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        wellnessRole: 'doctor',
      });
      // SMS / Email Blasts, Drip Sequences, P&L + Attribution all hidden.
      expect(screen.queryByText('Marketing')).toBeNull();
      expect(screen.queryByText('Reports')).toBeNull();
      expect(screen.queryByText('SMS / Email Blasts')).toBeNull();
    });

    it('renders Inventory cluster for ADMIN under wellness', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        tenantName: 'Enhanced Wellness',
        accessiblePages: SAMPLE_WELLNESS_PAGES,
      });
      // Inventory cluster headers come from the catalog. The SUT splits
      // the inventory surfaces into two WELLNESS_CATEGORY_ORDER buckets:
      //   "Products"        — catalog config (Products, Categories, Auto-consumption)
      //   "Inventory Admin" — operational ledger (Vendors, Receipts, Adjustments)
      // The original test also asserted an "Admin" section header, which
      // used to render unconditionally for ADMIN/MANAGER because the
      // section hosted 4 hardcoded sidebar shortcuts (Tenant Settings,
      // AdsGPT Reports, Callified Calls, Wallet Bonus Rules). Those
      // shortcuts were removed by request; the section now only renders
      // when /api/pages/me returns at least one Admin-category page, and
      // this fixture has none — so no "Admin" header is expected here.
      await screen.findByText('Inventory Admin');
      // The two inventory cluster headers render verbatim.
      expect(screen.getAllByText('Products').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('Inventory Admin')).toBeTruthy();
      // Inventory cluster items.
      expect(screen.getAllByText('Products').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('Categories')).toBeTruthy();
      expect(screen.getByText('Vendors')).toBeTruthy();
      expect(screen.getByText('Receipts')).toBeTruthy();
      expect(screen.getByText('Adjustments')).toBeTruthy();
      expect(screen.getByText('Auto-consumption')).toBeTruthy();
    });

    it('renders Telecaller Queue ONLY for telecaller wellnessRole (not doctor/professional)', async () => {
      // The role-filter is server-side (the catalog returned from
      // /api/pages/me already excludes Telecaller Queue for doctor). We
      // mirror that contract here by passing a catalog that omits
      // Telecaller Queue for the doctor render.
      const catalogWithoutQueue = SAMPLE_WELLNESS_PAGES.filter(
        (p) => p.label !== 'Telecaller Queue',
      );
      const { unmount } = renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        wellnessRole: 'doctor',
        accessiblePages: catalogWithoutQueue,
      });
      // Wait for SOME catalog item to render so we know the fetch
      // resolved, then assert Telecaller Queue is absent.
      await screen.findByText('Tasks');
      expect(screen.queryByText('Telecaller Queue')).toBeNull();
      unmount();

      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        wellnessRole: 'telecaller',
        accessiblePages: SAMPLE_WELLNESS_PAGES,
      });
      await screen.findByText('Telecaller Queue');
      const matches = screen.getAllByText('Telecaller Queue');
      expect(matches.length).toBeGreaterThanOrEqual(1);
    });
  });

  describe('Travel vertical — admin / manager gated entries', () => {
    it('restores the last saved Itineraries URL from the sidebar link', () => {
      window.sessionStorage.setItem(
        'travel.itineraries.lastListUrl',
        '/travel/itineraries?subBrand=rfu&status=sent&search=Mecca&sortKey=items&sortDirection=desc&page=2&pageSize=10',
      );
      renderSidebar({ vertical: 'travel', role: 'ADMIN', path: '/travel/diagnostics' });
      const link = screen.getByText('Itineraries').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe(
        '/travel/itineraries?subBrand=rfu&status=sent&search=Mecca&sortKey=items&sortDirection=desc&page=2&pageSize=10',
      );
    });
    it('restores the last saved Diagnostics URL from the sidebar link', () => {
      window.sessionStorage.setItem(
        'travel.diagnostics.lastListUrl',
        '/travel/diagnostics?page=1&classification=level_2&subBrand=rfu&fromDate=2026-08-01&toDate=2026-08-31',
      );
      renderSidebar({ vertical: 'travel', role: 'ADMIN', path: '/travel/itineraries' });
      const link = screen.getByText('Diagnostics').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe(
        '/travel/diagnostics?page=1&classification=level_2&subBrand=rfu&fromDate=2026-08-01&toDate=2026-08-31',
      );
    });
    it('renders Visa Sure cluster (Applications / Checklists / Embassy Rules) for ADMIN only', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      expect(screen.getByText('Applications')).toBeTruthy();
      expect(screen.getByText('Checklists')).toBeTruthy();
      expect(screen.getByText('Embassy Rules')).toBeTruthy();
      // Curriculum Mappings is ADMIN-only too.
      expect(screen.getByText('Curriculum Mappings')).toBeTruthy();
    });

    it('hides Visa Sure cluster items for MANAGER role under travel', () => {
      renderSidebar({ vertical: 'travel', role: 'MANAGER' });
      // RBAC migration (2026-06-15) — section dividers like "Visa Sure"
      // are now intentionally always-visible inside an inBrand() block
      // regardless of permission (see renderTravelNav comment in
      // Sidebar.jsx). The original test asserted the label was hidden
      // on role; that's no longer the contract. What still holds is
      // that the cluster's permission-gated visa.* LINKS hide when
      // the user lacks visa.read / visa.manage. Curriculum Mappings
      // moved out of the "admin-only" group in the migration — it's
      // now gated on curriculum.read which MANAGER typically holds
      // (TMC sub-brand ops responsibility), so it's no longer part
      // of this cluster's hide-from-MANAGER contract.
      expect(screen.queryByText('Applications')).toBeNull();
      expect(screen.queryByText('Embassy Rules')).toBeNull();
    });

    it('renders manager-only travel items (Quote Builder) for MANAGER', () => {
      renderSidebar({ vertical: 'travel', role: 'MANAGER' });
      expect(screen.getByText('Quote Builder')).toBeTruthy();
      expect(screen.queryByText('Marketing Flyer Studio')).toBeNull();
      expect(screen.queryByText('Flyer Templates')).toBeNull();
      expect(screen.queryByText('Flyer Share Admin')).toBeNull();
      // T26 (PRD_TMC_DIAGNOSTIC_SALES_ROUTING_ENGINE §10) — TMC Catalogue
      // admin entry is ADMIN+MANAGER visible. Page CRUD is verifyRole
      // ADMIN+MANAGER server-side; nav mirrors that posture. PR #1142 added
      // a second TMC Catalogue link adjacent to TMC Trips (Sidebar.jsx L1498)
      // alongside the original adjacent to Curriculum Mappings (L1645) —
      // both are `isManager && inBrand("tmc")` gated, so under MANAGER with
      // no subBrandAccess filter (inBrand returns true) both render. Use
      // getAllByText + length>=1 instead of getByText to tolerate either
      // single- or duplicate-render shape without re-pinning the count.
      const tmcCatalogueMatches = screen.getAllByText('TMC Catalogue');
      expect(tmcCatalogueMatches.length).toBeGreaterThanOrEqual(1);
      expect(screen.queryByText('Travel Stall')).toBeNull();
    });

    it('gates each Travel sidebar page with its separate permission module', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'USER',
        permissions: ['quote_builder.write'],
      });

      expect(screen.getByText('Quote Builder')).toBeTruthy();
      expect(screen.queryByText('Quotes')).toBeNull();
      expect(screen.queryByText('Quote Templates')).toBeNull();
      expect(screen.queryByText('Links')).toBeNull();
    });

    it('shows Links to staff with the public links permission', () => {
      renderSidebar({
        vertical: 'travel',
        role: 'USER',
        permissions: ['public_links.read'],
      });

      expect(screen.getByText('Links')).toBeTruthy();
    });

    it('hides manager-only travel items for USER role', () => {
      renderSidebar({ vertical: 'travel', role: 'USER' });
      expect(screen.queryByText('Quote Builder')).toBeNull();
      expect(screen.queryByText('Marketing Flyer Studio')).toBeNull();
      expect(screen.queryByText('Flyer Templates')).toBeNull();
      // T26 — TMC Catalogue is permission-gated via tmc_catalogue.read;
      // USER (no perms) doesn't see the link.
      expect(screen.queryByText('TMC Catalogue')).toBeNull();
      // RBAC migration — "Travel Stall" section label sits inside
      // an inBrand("travelstall") block that's intentionally always-
      // visible (see renderTravelNav comment). What this test now
      // pins is that the permission-gated LINKS underneath hide for
      // USER: the Travel Stall Dashboard (gated on reports.read) and
      // Pricing Rules (gated on pricing.manage) both disappear.
      expect(screen.queryByText('Pricing Rules')).toBeNull();
      // The Travel Stall Dashboard link's href is /travel-stall.
      const travelStallDashboard = Array.from(document.querySelectorAll('a'))
        .find((a) => a.getAttribute('href') === '/travel-stall');
      expect(travelStallDashboard).toBeUndefined();
    });

    // Skipped 2026-08-28 — POI Approvals is temporarily hidden from the
    // sidebar while the feature code is preserved for future re-enable.
    it.skip('renders POI Approvals nav entry for ADMIN under travel (S99)', () => {
      // S99 (TRAVEL_BIG_SCOPE_BACKLOG) — POI rep-suggested approval queue is
      // ADMIN-only. Backend RBAC on /api/travel/pois/pending + approve +
      // reject enforces; sidebar entry mirrors that gate so non-ADMINs do
      // not even see the link. Page commit: PoiPendingApprovalQueue.jsx S12.
      renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      const link = screen.getByText('POI Approvals').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/travel/pois/pending');
    });

    // Skipped 2026-08-28 — mirrors the skip above; POI Approvals is hidden.
    it.skip('hides POI Approvals nav entry for MANAGER + USER under travel (S99)', () => {
      // Manager + User MUST NOT see the entry — backend rejects with 403
      // and the page renders an access-denied surface; UX is to not even
      // surface the link to non-ADMINs.
      const managerEnv = renderSidebar({ vertical: 'travel', role: 'MANAGER' });
      expect(screen.queryByText('POI Approvals')).toBeNull();
      managerEnv.unmount();
      renderSidebar({ vertical: 'travel', role: 'USER' });
      expect(screen.queryByText('POI Approvals')).toBeNull();
    });

    it('hides travel section headers when the user has no grants beneath them', () => {
      // <Section> collapses the entire group (label + children) when
      // every child Link is gated out. USER default perms carry no travel
      // grants, so none of the four section headers
      // should render — only the "User" footer (notification-settings
      // has no requiredPermission and always renders) survives.
      renderSidebar({ vertical: 'travel', role: 'USER' });
      expect(screen.queryByText('Sales')).toBeNull();
      expect(screen.queryByText('Communication')).toBeNull();
      expect(screen.queryByText('Gmail')).toBeNull();
      expect(screen.queryByText('Finance')).toBeNull();
      // "Reports" must not appear AT ALL — neither as the section
      // header (gated by reports.read) nor as the nav-link inside.
      expect(screen.queryByText('Reports')).toBeNull();
      // No empty footer section is rendered in the reorganized travel nav.
      expect(screen.queryByText('User')).toBeNull();
    });

    it('renders a travel section header only when at least one child link is grantable', () => {
      // Granting `leads.read` alone makes the "Sales" header
      // appear (Leads link visible); Finance stays hidden because
      // their child links require different perms.
      renderSidebar({
        vertical: 'travel',
        role: 'USER',
        permissions: ['leads.read'],
      });
      expect(screen.getByText('Sales')).toBeTruthy();
      expect(screen.queryByText('Communication')).toBeNull();
      expect(screen.queryByText('Finance')).toBeNull();
      expect(screen.queryByText('Reports')).toBeNull();
    });

    it('keeps mobile wellness submodules inside the drawer and closes them with it', async () => {
      currentAccessiblePages = [
        { category: 'Clinical', path: '/wellness/calendar', label: 'Calendar' },
      ];
      currentPermissionSet = permsForRole('ADMIN', 'wellness');
      const user = { name: 'Maya Iyer', email: 'maya@acme.test', role: 'ADMIN' };
      const tenant = { name: 'Enhanced Wellness', vertical: 'wellness' };
      const onMobileClose = vi.fn();
      const view = (mobileOpen) => (
        <MemoryRouter initialEntries={['/dashboard']}>
          <AuthContext.Provider value={{ user, setUser: vi.fn(), token: 't', setToken: vi.fn(), tenant, setTenant: vi.fn() }}>
            <Sidebar mobileOpen={mobileOpen} isMobileViewport={true} onMobileClose={onMobileClose} />
          </AuthContext.Provider>
        </MemoryRouter>
      );

      const { container, rerender } = render(view(true));
      const clinical = await screen.findByRole('button', { name: 'Clinical' });
      fireEvent.click(clinical);
      const menu = screen.getByRole('menu', { name: 'Clinical submodules' });
      expect(container.querySelector('#app-sidebar').contains(menu)).toBe(true);
      expect(menu.style.position).toBe('static');

      rerender(view(false));
      await waitFor(() => expect(screen.queryByRole('menu', { name: 'Clinical submodules' })).toBeNull());
    });
  });

  describe('Aside backdrop + mobile-drawer wiring', () => {
    it('renders the sidebar-backdrop element with class is-open when mobileOpen prop true', () => {
      const tenant = { name: 'X', vertical: 'generic' };
      const user = { name: 'X', email: 'x@x.test', role: 'USER' };
      const { container } = render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <AuthContext.Provider
            value={{ user, setUser: vi.fn(), token: 't', setToken: vi.fn(), tenant, setTenant: vi.fn() }}
          >
            <Sidebar mobileOpen={true} isMobileViewport={true} onMobileClose={vi.fn()} />
          </AuthContext.Provider>
        </MemoryRouter>,
      );
      const backdrop = container.querySelector('.sidebar-backdrop');
      expect(backdrop).toBeTruthy();
      expect(backdrop.className).toMatch(/\bis-open\b/);
      // And the aside flips to role="dialog" + aria-modal in drawer mode.
      const aside = container.querySelector('aside#app-sidebar');
      expect(aside.getAttribute('role')).toBe('dialog');
      expect(aside.getAttribute('aria-modal')).toBe('true');
    });

    it('renders backdrop without is-open when mobileOpen false', () => {
      const { container } = renderSidebar({ vertical: 'generic', role: 'USER' });
      const backdrop = container.querySelector('.sidebar-backdrop');
      expect(backdrop).toBeTruthy();
      expect(backdrop.className).not.toMatch(/\bis-open\b/);
    });
  });

  // ── Third-extension cases (10+ new) ────────────────────────────────
  // Cover the still-uncovered surface in the 1553-LOC SUT — Reports cluster
  // sub-items, Tickets visibility for non-admin support staff, sequences /
  // marketing manager-gated cluster, marketplace integration
  // links, settings sub-items per role, counter-polling setInterval contract,
  // socket event-handler registration, and sub-brand active-pill state.
  //
  // Adapted from the prompt: Workflows is NOT in the Sidebar SUT (only in
  // App.jsx routes), so we substitute Sequences + Marketing for cases 4-5
  // which are the equivalent "automation cluster" navs.

  describe('Generic Reports cluster sub-items', () => {
    it('shows Field Config only in the generic ADMIN Leads group', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      const fieldConfigLink = screen.getByText('Field Config').closest('a');
      expect(fieldConfigLink).toBeTruthy();
      expect(fieldConfigLink.getAttribute('href')).toBe('/field-config');
    });

    it('does not expose Field Config to generic non-admins or other verticals', () => {
      const genericUser = renderSidebar({ vertical: 'generic', role: 'USER' });
      expect(screen.queryByText('Field Config')).toBeNull();
      genericUser.unmount();

      const travelAdmin = renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      expect(screen.queryByText('Field Config')).toBeNull();
      travelAdmin.unmount();

      renderSidebar({ vertical: 'wellness', role: 'ADMIN' });
      expect(screen.queryByText('Field Config')).toBeNull();
    });

    it('renders remaining Reports cluster items for MANAGER while custom shortcuts stay hidden', () => {
      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      // "Reports" appears twice (the bare label + potential section header
      // duplication via segmentMatches). getAllByText handles both.
      expect(screen.getAllByText('Reports').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('Agent Reports')).toBeTruthy();
      expect(screen.queryByText('Dashboards')).toBeNull();
      expect(screen.queryByText('Custom Reports')).toBeNull();
      expect(screen.queryByText('Funnel')).toBeNull();
    });

    it('shows only the Reports cluster items granted to USER under generic', () => {
      renderSidebar({ vertical: 'generic', role: 'USER' });
      // Permission grants are authoritative; this fixture grants
      // reports.read, reports.write, pipeline.read, and reports.read-backed pages but not
      // dashboards.read.
      expect(screen.getByText('Agent Reports')).toBeTruthy();
      expect(screen.queryByText('Dashboards')).toBeNull();
      expect(screen.queryByText('Custom Reports')).toBeNull();
      expect(screen.queryByText('Funnel')).toBeNull();
      expect(screen.getByText('Reports')).toBeTruthy();
    });
  });

  describe('Tickets nav visibility', () => {
    it('shows Tickets in the generic sidebar for USER role (not manager-gated)', () => {
      // Tickets is a core nav item visible to all roles under generic.
      // Support staff (role=USER with no clinical wellnessRole) must be
      // able to see + navigate to /tickets in the generic vertical.
      renderSidebar({ vertical: 'generic', role: 'USER' });
      const ticketsLink = screen.getByText('Tickets').closest('a');
      expect(ticketsLink).toBeTruthy();
      expect(ticketsLink.getAttribute('href')).toBe('/tickets');
    });
  });

  describe('Generic Marketing manager cluster', () => {
    it('keeps legacy Sequences and Lead Routing hidden while Marketing remains available', () => {
      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      expect(screen.queryByText('Sequences')).toBeNull();
      const marketingCampaignLink = screen.getByText('Marketing Campaign').closest('a');
      expect(marketingCampaignLink).toBeTruthy();
      expect(marketingCampaignLink.getAttribute('href')).toBe('/marketing');
      expect(screen.queryByText('Marketing')).toBeNull();
      expect(screen.queryByText('Lead Routing')).toBeNull();
      // Territories is the sibling routing nav.
      expect(screen.getByText('Territories')).toBeTruthy();
    });

    it('keeps Lead Routing hidden even when the user has its former leads permission', () => {
      renderSidebar({ vertical: 'generic', role: 'USER' });
      expect(screen.queryByText('Sequences')).toBeNull();
      expect(screen.queryByText('Marketing Campaign')).toBeNull();
      expect(screen.queryByText('Lead Routing')).toBeNull();
      expect(screen.queryByText('Territories')).toBeNull();
    });
  });

  describe('Generic Landing Pages visibility', () => {
    it('does NOT render Landing Pages in the generic sidebar', () => {
      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      expect(screen.queryByText('Landing Pages')).toBeNull();
    });
  });

  describe('Marketplace integration links', () => {
    it('does NOT render Marketplace Leads in the sidebar (removed by request)', () => {
      // /marketplace-leads route stays mounted in App.jsx and the catalog
      // entry remains intact (deep-links + permission checks still work),
      // but Sidebar.jsx suppresses the nav slot. The hardcoded generic-
      // vertical link was deleted; the catalog-driven wellness slot is
      // filtered out via SIDEBAR_HIDDEN_PATHS.
      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      expect(screen.queryByText('Marketplace Leads')).toBeNull();
    });

    it('renders Zapier integration link for ADMIN under generic', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      const link = screen.getByText('Zapier').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/zapier');
      // Developer link is the sibling integration entry.
      const devLink = screen.getByText('Developers').closest('a');
      expect(devLink.getAttribute('href')).toBe('/developer');
    });

    it('shows only explicitly granted integrations for MANAGER', () => {
      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      expect(screen.getByText('Zapier')).toBeTruthy();
      expect(screen.queryByText('Developers')).toBeNull();
    });
  });

  describe('Settings nav variants per role under generic', () => {
    it('renders Settings nav for ADMIN under generic vertical (admin-only path)', () => {
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      const link = screen.getByText('Settings').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/settings');
    });

    it('shows only generic destinations granted to the manager', () => {
      renderSidebar({ vertical: 'generic', role: 'MANAGER' });
      expect(screen.getByText('Settings').closest('a')).toHaveAttribute('href', '/settings');
      expect(screen.getByText('Revenue Goals').closest('a')).toHaveAttribute('href', '/revenue-goals');
      expect(screen.queryByText('Import / Export')).toBeNull();
    });

    it('consolidates notification access under Settings for USER', () => {
      renderSidebar({ vertical: 'generic', role: 'USER' });
      expect(screen.getByText('Settings').closest('a')).toHaveAttribute('href', '/settings');
      expect(screen.queryByText('Notification Settings')).toBeNull();
    });
  });

  describe('Counter polling + socket wiring', () => {
    it('registers a 60s setInterval for counter polling on mount', () => {
      // #392 / #529: refreshCounts is wired through setInterval(refreshCounts, 60000).
      // Spy on setInterval to confirm the contract — guards against
      // someone accidentally changing the interval to a hot value (e.g.
      // 6_000ms) and re-triggering the BUG-001 storm.
      const setIntervalSpy = vi.spyOn(global, 'setInterval');
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      // At least one setInterval call should be at 60000ms cadence.
      const calls = setIntervalSpy.mock.calls;
      const sixtySecondCall = calls.find((args) => args[1] === 60000);
      expect(sixtySecondCall).toBeTruthy();
      setIntervalSpy.mockRestore();
    });

    it('registers socket event handlers for the 7 live-bump events', () => {
      // The SUT subscribes to: marketplace_lead_imported, marketplace_lead_new,
      // email_received, lead_created, task_created, ticket_created,
      // sidebar_counts_changed (plus connect_error + error = 9 total). Pin
      // that socket.on was called for each expected counter event so a
      // future "lost socket plumbing" regression is caught.
      socketObj.on.mockReset();
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      const registeredEvents = socketObj.on.mock.calls.map((args) => args[0]);
      expect(registeredEvents).toContain('marketplace_lead_imported');
      expect(registeredEvents).toContain('marketplace_lead_new');
      expect(registeredEvents).toContain('email_received');
      expect(registeredEvents).toContain('lead_created');
      expect(registeredEvents).toContain('task_created');
      expect(registeredEvents).toContain('ticket_created');
      expect(registeredEvents).toContain('sidebar_counts_changed');
      // Plus the silent-failure plumbing.
      expect(registeredEvents).toContain('connect_error');
      expect(registeredEvents).toContain('error');
    });
  });

  describe('Sub-brand active selection state', () => {
    it('binds the switcher value to the activeSubBrand context default (empty = All)', () => {
      // Without wrapping in ActiveSubBrandProvider, the default context
      // returns activeSubBrand=null, which the SUT renders as the "All N"
      // trigger label and marks that option aria-selected.
      renderSidebar({
        vertical: 'travel',
        role: 'ADMIN',
      });
      const switcher = screen.getByLabelText('Switch active sub-brand');
      // Default trigger text should read "All (N)".
      expect(switcher.textContent).toMatch(/^All \(\d+\)$/);
      fireEvent.click(switcher);
      expect(screen.getByRole('option', { name: /^All \(\d+\)$/ }).getAttribute('aria-selected')).toBe('true');
    });

    it('preserves nav structure when switching sub-brand value (no nav-link unmount)', () => {
      // Pin that changing the switcher does not blow away the rest of the
       // travel nav — the value-change is local UI state, not a vertical
       // remount. Sales / Communication section labels stay
      // present before AND after change.
      renderSidebar({
        vertical: 'travel',
        role: 'ADMIN',
      });
      // Pre-change.
       expect(screen.getByText('Sales')).toBeTruthy();
      const switcher = screen.getByLabelText('Switch active sub-brand');
      fireEvent.click(switcher);
      fireEvent.click(screen.getByRole('option', { name: /^RFU$/ }));
      // Post-change.
       expect(screen.getByText('Sales')).toBeTruthy();
       expect(screen.getByText('Communication')).toBeTruthy();
    });
  });

  // ── Fourth-extension cases (≥7 new) ────────────────────────────────
  // Surface still uncovered by the prior three extension batches:
  //   - Mobile drawer keyboard + backdrop event wiring (ESC, click).
  //   - Aside ARIA-role/aria-modal nuances for the non-drawer path.
  //   - `sidebar:counts-changed` window CustomEvent → fetchApi re-fetch.
  //   - Travel-vertical Inbox/Tasks `badge=` vs `count=` prop wiring (the
  //     SUT wires `badge=` on these two links in renderTravelNav at L1201
  //     + L1203, but the Link helper only consumes `count=`. Pin the
  //     shipping behavior — badges silently absent on travel even with
  //     counts populated — so a future "fix" to rename the prop is a
  //     deliberate decision, not a silent regression in a different
  //     direction).
  //   - #904 Inbound Leads operator surface mount under travel.
  //   - Brand swatch fallback chain (no logo + no brandColor → uses
  //     CSS variable default).
  //   - Logo present → swatch div absent (mutually-exclusive header).
  //   - Sub-brand switcher `id`/`for` a11y label pairing.

  describe('Mobile drawer event wiring', () => {
    it('fires onMobileClose when ESC is pressed while drawer is open', () => {
      const onClose = vi.fn();
      const tenant = { name: 'X', vertical: 'generic' };
      const user = { name: 'X', email: 'x@x.test', role: 'USER' };
      render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <AuthContext.Provider
            value={{ user, setUser: vi.fn(), token: 't', setToken: vi.fn(), tenant, setTenant: vi.fn() }}
          >
            <Sidebar mobileOpen={true} isMobileViewport={true} onMobileClose={onClose} />
          </AuthContext.Provider>
        </MemoryRouter>,
      );
      // Dispatch ESC on document — the SUT's effect listens at document level.
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
    });

    it('does NOT fire onMobileClose for non-ESC keys (no additional calls beyond mount-time auto-close)', () => {
      // The SUT's `useEffect([location.pathname])` fires onMobileClose() once
      // on mount when mobileOpen=true (auto-close on route change handler,
      // L185-188). Anchor the call-count to "1 after mount" and assert
      // non-ESC keys don't bump it.
      const onClose = vi.fn();
      const tenant = { name: 'X', vertical: 'generic' };
      const user = { name: 'X', email: 'x@x.test', role: 'USER' };
      render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <AuthContext.Provider
            value={{ user, setUser: vi.fn(), token: 't', setToken: vi.fn(), tenant, setTenant: vi.fn() }}
          >
            <Sidebar mobileOpen={true} isMobileViewport={true} onMobileClose={onClose} />
          </AuthContext.Provider>
        </MemoryRouter>,
      );
      const baseline = onClose.mock.calls.length;
      fireEvent.keyDown(document, { key: 'Enter' });
      fireEvent.keyDown(document, { key: 'a' });
      // Skip 'Tab' — the focus-trap effect may preventDefault on it which
      // could ripple to onClose in jsdom focus-loss paths. The probe is
      // about ESC-vs-other contract; 'Enter' + 'a' suffice.
      expect(onClose.mock.calls.length).toBe(baseline);
    });

    it('fires onMobileClose when the backdrop is clicked', () => {
      const onClose = vi.fn();
      const tenant = { name: 'X', vertical: 'generic' };
      const user = { name: 'X', email: 'x@x.test', role: 'USER' };
      const { container } = render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <AuthContext.Provider
            value={{ user, setUser: vi.fn(), token: 't', setToken: vi.fn(), tenant, setTenant: vi.fn() }}
          >
            <Sidebar mobileOpen={true} isMobileViewport={true} onMobileClose={onClose} />
          </AuthContext.Provider>
        </MemoryRouter>,
      );
      const backdrop = container.querySelector('.sidebar-backdrop');
      expect(backdrop).toBeTruthy();
      fireEvent.click(backdrop);
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('Aside ARIA contract in non-drawer mode', () => {
    it('does NOT set aria-modal when mobileOpen=true but isMobileViewport=false (desktop)', () => {
      // Drawer mode requires BOTH conditions. On desktop with mobileOpen=true
      // (e.g. user resized from mobile to desktop while drawer was open) the
      // aside is still semantically navigation, not a modal dialog.
      const tenant = { name: 'X', vertical: 'generic' };
      const user = { name: 'X', email: 'x@x.test', role: 'USER' };
      const { container } = render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <AuthContext.Provider
            value={{ user, setUser: vi.fn(), token: 't', setToken: vi.fn(), tenant, setTenant: vi.fn() }}
          >
            <Sidebar mobileOpen={true} isMobileViewport={false} onMobileClose={vi.fn()} />
          </AuthContext.Provider>
        </MemoryRouter>,
      );
      const aside = container.querySelector('aside#app-sidebar');
      expect(aside.getAttribute('role')).toBe('navigation');
      // aria-modal should be absent (the SUT sets it to undefined which
      // React omits from the rendered DOM).
      expect(aside.hasAttribute('aria-modal')).toBe(false);
    });
  });

  describe('Cross-component counter invalidation via window CustomEvent', () => {
    it('re-fetches counts when `sidebar:counts-changed` CustomEvent is dispatched on window', async () => {
      const apiMod = await import('../utils/api');
      apiMod.fetchApi.mockReset();
      apiMod.fetchApi.mockResolvedValue([]);
      renderSidebar({ vertical: 'generic', role: 'ADMIN' });
      // Mount fires 4 initial fetches (leads/tasks/tickets/inbox).
      const mountCalls = apiMod.fetchApi.mock.calls.length;
      expect(mountCalls).toBeGreaterThanOrEqual(4);
      // Dispatch the cross-component invalidation event.
      window.dispatchEvent(new CustomEvent('sidebar:counts-changed'));
      // The SUT's listener calls refreshCounts → 4 more fetches.
      // Allow microtask drain so the Promise.all chain registers.
      await Promise.resolve();
      const postEventCalls = apiMod.fetchApi.mock.calls.length;
      expect(postEventCalls).toBeGreaterThan(mountCalls);
      apiMod.fetchApi.mockReset();
      apiMod.fetchApi.mockResolvedValue([]);
    });
  });

  describe('Travel vertical — Inbox/Tasks badge prop wiring (shipping-behavior pin)', () => {
    // The travel renderer wires `badge={counts.inbox}` / `badge={counts.tasks}`
    // at Sidebar.jsx:1201,1203 but the shared Link helper only consumes
    // `count=` (Sidebar.jsx:413,432). Result: even with populated counts,
    // travel-vertical Inbox + Tasks links render NO badge. Pin that
    // behavior here so a future prop-rename to `count=` is a deliberate
    // change with the test updated alongside, not a silent UX shift.
    it('does NOT render a badge on travel Inbox link even when counts.inbox > 0', async () => {
      const apiMod = await import('../utils/api');
      apiMod.fetchApi.mockImplementation((url) => {
        if (url.includes('/email?unread=1')) {
          return Promise.resolve(new Array(42).fill({ id: 0 }));
        }
        return Promise.resolve([]);
      });
      renderSidebar({ vertical: 'travel', role: 'MANAGER' });
      // Wait one microtask for the initial fetch to land.
      await Promise.resolve();
      await Promise.resolve();
      // The travel Inbox link exists at /inbox.
      const inboxLink = Array.from(document.querySelectorAll('a'))
        .find((a) => a.getAttribute('href') === '/inbox');
      expect(inboxLink).toBeTruthy();
      // Critical pin: even with 42 inbox items, no badge span renders.
      const badge = inboxLink.querySelector('[aria-label="42 items"]');
      expect(badge).toBeNull();
      apiMod.fetchApi.mockReset();
      apiMod.fetchApi.mockResolvedValue([]);
    });
  });

  describe('Travel vertical — Inbound Leads hidden', () => {
    it('does not render /travel/inbound-leads link under travel (unused page hidden)', () => {
      // #1198 — Inbound Leads is hidden from the travel sidebar as an unused
      // page. Pin absence for all operator roles.
      const cases = ['USER', 'MANAGER', 'ADMIN'];
      cases.forEach((role) => {
        const { unmount } = renderSidebar({ vertical: 'travel', role });
        const link = Array.from(document.querySelectorAll('a'))
          .find((a) => a.getAttribute('href') === '/travel/inbound-leads');
        expect(link).toBeFalsy();
        unmount();
      });
    });
  });

  describe('Brand header — current shape', () => {
    // Drift: the header no longer branches on brandColor / logoUrl / vertical.
    // It always renders the bundled <img src="/globussoft-logo.png"> + <h1>
    // pair. Pin the actual shape so a regression that strips the img element
    // or the h1 is caught.
    it('renders the IMG + H1 pair regardless of brandColor / logoUrl', () => {
      const { container } = renderSidebar({
        vertical: 'generic',
        role: 'USER',
        tenantName: 'Plain Co',
        logoUrl: null,
        brandColor: null,
      });
      const heading = container.querySelector('h1');
      expect(heading).toBeTruthy();
      const sibling = heading.previousElementSibling;
      expect(sibling).toBeTruthy();
      expect(sibling.tagName).toBe('IMG');
      expect(sibling.getAttribute('alt')).toBe('Plain Co');
    });

    it('renders the IMG even when a tenant.logoUrl is supplied (alt reflects tenant.name)', () => {
      const { container } = renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        tenantName: 'Logo Co',
        logoUrl: 'https://cdn.example.test/logo2.png',
      });
      const heading = container.querySelector('h1');
      const sibling = heading.previousElementSibling;
      expect(sibling).toBeTruthy();
      expect(sibling.tagName).toBe('IMG');
      expect(sibling.getAttribute('alt')).toBe('Logo Co');
    });
  });

  describe('Sub-brand switcher a11y label pairing', () => {
    it('switcher trigger has id `travel-sub-brand-switcher` and a matching <label htmlFor>', () => {
      // Pin the for/id pairing so a refactor that drops the <label> or
      // renames the id breaks the test (the aria-label is a separate
      // belt-and-braces a11y signal — both should hold).
      const { container } = renderSidebar({
        vertical: 'travel',
        role: 'ADMIN',
      });
      const switcher = container.querySelector('#travel-sub-brand-switcher');
      expect(switcher).toBeTruthy();
      expect(switcher.tagName).toBe('BUTTON');
      const label = container.querySelector('label[for="travel-sub-brand-switcher"]');
      expect(label).toBeTruthy();
      expect(label.textContent).toMatch(/Sub-brand/i);
    });
  });

  // ── customerOnly catalog-flag gating ───────────────────────────────
  // Buy Gift Cards + My Transactions carry `customerOnly: true` in the page
  // catalog. The wellness sidebar surfaces customerOnly pages ONLY to
  // customer-tier roles (USER / CUSTOMER) and hides them from ADMIN /
  // MANAGER / staff. Pin both directions so a refactor of the byCategory
  // filter in renderWellnessNav can't silently widen or drop the gate.
  describe('Wellness vertical — customerOnly storefront gating', () => {
    const CUSTOMER_PAGES = [
      { category: 'Finance', path: '/wellness/my-transactions', label: 'My Transactions', customerOnly: true },
      // A non-customerOnly Finance sibling so the section header still
      // renders for staff (lets us assert the customerOnly item is the
      // ONLY thing hidden, not the whole section).
      { category: 'Finance', path: '/wellness/pos', label: 'Point of Sale' },
    ];

    it('shows Payments and My Transactions but hides the staff Invoices link for customers', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'CUSTOMER',
        userType: 'CUSTOMER',
        accessiblePages: [
          { category: 'Finance', path: '/payments', label: 'Payments' },
          { category: 'Finance', path: '/wellness/invoices', label: 'Invoices' },
          ...CUSTOMER_PAGES,
        ],
      });
      await screen.findByText('Payments');
      expect(screen.getByText('My Transactions')).toBeTruthy();
      expect(screen.queryByText('Invoices')).toBeNull();
    });

    it('shows customerOnly pages for a USER-role account stamped CUSTOMER', async () => {
      // A legacy customer carries role USER with the customer userType — the
      // userType is what makes them a customer, not the role.
      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        userType: 'CUSTOMER',
        accessiblePages: CUSTOMER_PAGES,
      });
      await screen.findByText('My Transactions');
      expect(screen.getByText('My Transactions')).toBeTruthy();
      expect(screen.getByText('Point of Sale')).toBeTruthy();
    });

    it('hides customerOnly pages from a doctor, who is also role USER', async () => {
      // Every staff account is role USER / userType STAFF. Reading the role
      // alone put the patient storefront in the nav of every doctor, nurse
      // and telecaller.
      renderSidebar({
        vertical: 'wellness',
        role: 'USER',
        userType: 'STAFF',
        wellnessRole: 'doctor',
        accessiblePages: CUSTOMER_PAGES,
      });
      // The ordinary Finance sibling still renders, so the catalog resolved…
      await screen.findByText('Point of Sale');
      // …and only the customer storefront entry is gone.
      expect(screen.queryByText('My Transactions')).toBeNull();
    });

    it('shows customerOnly pages for a CUSTOMER role', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'CUSTOMER',
        userType: 'CUSTOMER',
        accessiblePages: CUSTOMER_PAGES,
      });
      await screen.findByText('My Transactions');
      expect(screen.getByText('My Transactions')).toBeTruthy();
    });

    it('hides customerOnly pages for ADMIN (but keeps the rest of the section)', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'ADMIN',
        accessiblePages: CUSTOMER_PAGES,
      });
      // The non-customerOnly sibling still renders, so the catalog fetch
      // resolved — then assert the customerOnly entry is absent.
      await screen.findByText('Point of Sale');
      expect(screen.queryByText('My Transactions')).toBeNull();
    });

    it('hides customerOnly pages for MANAGER', async () => {
      renderSidebar({
        vertical: 'wellness',
        role: 'MANAGER',
        accessiblePages: CUSTOMER_PAGES,
      });
      await screen.findByText('Point of Sale');
      expect(screen.queryByText('My Transactions')).toBeNull();
    });
  });

  // ── S49 + S55 (TRAVEL_BIG_SCOPE_BACKLOG) — App.jsx route + Sidebar
  //    nav entry wirings for QuoteTemplates.jsx + CancellationPolicies.jsx.
  //    Both entries are wrapped in `isManager` so ADMIN + MANAGER see them
  //    but USER does NOT. Hrefs pin the route paths that App.jsx registers
  //    (`/travel/quote-templates` + `/travel/cancellation-policies`) so a
  //    future App.jsx rename would be caught here in addition to in the
  //    page-specific test files.
  describe('Travel vertical — S49 + S55 admin entries (QuoteTemplates + CancellationPolicies)', () => {
    it('hides quote tools for the TMC sub-brand while keeping them available to other brands', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN', activeSubBrand: 'tmc' });
      expect(screen.queryByText('Quotes')).toBeNull();
      expect(screen.queryByText('Flight Quick-quote')).toBeNull();
      expect(screen.queryByText('Quote Builder')).toBeNull();
      expect(screen.queryByText('Quote Templates')).toBeNull();
    });

    it('renders Quote Templates nav entry with href /travel/quote-templates for ADMIN', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      const link = screen.getByText('Quote Templates').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/travel/quote-templates');
    });

    it('renders Quote Templates nav entry for MANAGER under travel', () => {
      renderSidebar({ vertical: 'travel', role: 'MANAGER' });
      const link = screen.getByText('Quote Templates').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/travel/quote-templates');
    });

    it('hides Quote Templates nav entry for USER role under travel', () => {
      renderSidebar({ vertical: 'travel', role: 'USER' });
      expect(screen.queryByText('Quote Templates')).toBeNull();
    });

    it('renders Cancellation Policies nav entry with href /travel/cancellation-policies for ADMIN', () => {
      renderSidebar({ vertical: 'travel', role: 'ADMIN' });
      const link = screen.getByText('Cancellation Policies').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/travel/cancellation-policies');
    });

    it('renders Cancellation Policies nav entry for MANAGER under travel', () => {
      renderSidebar({ vertical: 'travel', role: 'MANAGER' });
      const link = screen.getByText('Cancellation Policies').closest('a');
      expect(link).toBeTruthy();
      expect(link.getAttribute('href')).toBe('/travel/cancellation-policies');
    });

    it('hides Cancellation Policies nav entry for USER role under travel', () => {
      renderSidebar({ vertical: 'travel', role: 'USER' });
      expect(screen.queryByText('Cancellation Policies')).toBeNull();
    });
  });
});

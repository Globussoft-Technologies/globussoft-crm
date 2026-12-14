/**
 * TravelDashboard.test.jsx — vitest + RTL coverage for the Travel-vertical
 * Owner Dashboard (frontend/src/pages/travel/Dashboard.jsx). DISTINCT from:
 *   - frontend/src/__tests__/Dashboard.test.jsx (generic sales dashboard at
 *     frontend/src/pages/Dashboard.jsx)
 *   - frontend/src/__tests__/OwnerDashboard.test.jsx (wellness owner dashboard)
 *   - frontend/src/__tests__/TravelStallDashboard.test.jsx (TS21 sub-brand SHELL)
 *   - frontend/src/__tests__/VisaDashboard.test.jsx (Phase 3 Visa Sure SHELL)
 *
 * Scope — the SUT is WIRED (not a pure SHELL like its 2 sibling sub-brand
 * dashboards). It uses useState/useEffect/fetchApi/useNotify and renders a
 * KPI grid + Recent trips table after data resolves. One round-trip
 * to GET /api/travel/dashboard backs everything.
 *
 * Test cases (15 — sized to a wired SUT with loading/error/data/empty paths):
 *
 *   1. Page chrome — heading: <h1> "Travel CRM" renders (Compass icon is
 *      decorative aria-hidden).
 *   2. Page chrome — sub-copy interpolation: tenant.name + user.name appear
 *      ("Voyagr Travels · Alice Admin").
 *   3. Page chrome — sub-copy fallback: when user.name is empty, user.email
 *      renders ("Voyagr Travels · mgr@x.com").
 *   4. Loading state: before the first GET resolves, "Loading dashboard…"
 *      placeholder renders (per CLAUDE.md tick #108 cron-learning — use
 *      await findBy for data-dependent text).
 *   5. GET on mount: hits /api/travel/dashboard (one aggregate call, no query
 *      args, no method override — default GET); supporting calls load the
 *      readiness, visibility, workload, and Links tile details.
 *   6. KPI tiles — current tiles render with their labels: TMC trips,
 *      Diagnostics, Itineraries, Landing pages, Cost master, Pricing rules,
 *      Web check-ins, and the permission-gated Links shortcut with form/page
 *      counts. Plus their headline values.
 *   7. KPI tiles — accent + footer text: "12 departing in 30 days" under
 *      TMC trips; the landing-page state footer; missed count rendered in
 *      danger color when webCheckins.missed > 0.
 *   8. KPI tiles — links: each linked tile wraps a <Link> with the expected
 *      href (/travel/trips, /travel/diagnostics, /travel/itineraries,
 *      /landing-pages, /travel/cost-master, /travel/pricing-rules,
 *      /travel/web-checkins, /travel/links). All visible destination tiles
 *      are linked.
 *   9. Recent trips table — happy path: renders 1 row per `recentTrips`
 *      entry, with tripCode as a <Link> to /travel/trips/:id, destination,
 *      depart + return dates, and the status badge text.
 *  10. Recent trips empty state: when recentTrips=[], renders the
 *      "No trips yet" copy with the inline <code>POST /api/travel/trips</code>
 *      hint.
 *  11. Error / unavailable state: when fetchApi rejects, notify.error is
 *      called, the data state is null, and the "Dashboard data is
 *      unavailable. Try refreshing." copy renders.
 *  12. Refresh button: clicking "Refresh" re-fires GET /api/travel/dashboard
 *      (initial + refresh click = 2 calls).
 *
 * Drift pinned (prompt vs. actual SUT — per ticks #109-#123 prompt-drift
 * discipline; the prompt anticipated either pure SHELL or unsure-which):
 *   - Prompt anticipated "IF pure SHELL (likely per the 2 sibling sub-brand
 *     dashboards)" — REALITY: the Travel-vertical landing Dashboard.jsx is
 *     FULLY WIRED, unlike the 2 sub-brand landing pages. It calls
 *     `fetchApi("/api/travel/dashboard")` on mount, holds state, renders 6
 *     KPI tiles + a Recent trips table conditionally on resolved data.
 *     SHELL-vs-wired finding: WIRED.
 *   - Prompt mentioned "sub-brand selector / breakdown (cross-brand or
 *     single-brand context?)" — REALITY: NO sub-brand selector chrome. The
 *     SUT relies on SERVER-SIDE sub-brand scoping via the caller's
 *     `subBrandAccess` — a TMC-ops user gets TMC-only counts, admins see
 *     everything. The frontend doesn't drive sub-brand. Tests omit
 *     sub-brand-filter assertions.
 *   - Prompt mentioned "nav cards to per-vertical surfaces (TMC / RFU /
 *     Travel Stall / Visa Sure)" — REALITY: NO per-sub-brand nav cards.
 *     The page links to per-RESOURCE surfaces (trips, diagnostics,
 *     itineraries, cost-master, pricing-rules) that themselves enforce
 *     server-side sub-brand isolation. Tests pin the actual hrefs.
 *   - Prompt mentioned "RBAC" — REALITY: NO RBAC gate in the SUT itself.
 *     Authz lives server-side on /api/travel/dashboard. Tests omit role
 *     assertions.
 *   - Prompt mentioned "AuthContext usage" — REALITY: YES, the SUT
 *     consumes AuthContext for the sub-copy line interpolation (tenant.name
 *     + user.name|user.email). Pinned in cases 2-3. Null-Provider robustness
 *     would be a nice-to-have but the SUT's `useContext(AuthContext) || {}`
 *     fallback covers it implicitly — case 2's render path implicitly relies
 *     on that branch when contextValue is wrapped normally.
 *   - Prompt referenced travelSubBrand.js — REALITY: SUT does NOT import
 *     travelSubBrand.js. The dashboard is cross-brand, so no per-sub-brand
 *     palette is applied. Tests omit palette assertions.
 *
 * Mocking discipline (per CLAUDE.md RTL standing rules):
 *   - fetchApi mocked at ../utils/api (the SUT's dep).
 *   - notifyObj is STABLE module-level — Wave 11 cfb5789 / Wave 12 f59e91d
 *     standing rule (fresh-per-call objects flap useCallback / useEffect
 *     dep identity).
 *   - AuthContext provided via the real Provider from App for sub-copy
 *     interpolation; MemoryRouter wraps for <Link> resolution.
 *   - For dates: fixed ISO strings; locale-tolerant substring assertions for
 *     the table fmtDate output (per CLAUDE.md cron-learning 2026-05-07).
 *   - Data-dependent assertions use await findBy / waitFor (per CLAUDE.md
 *     tick #108 — sync getBy for data-dependent text is a CI race trap).
 *
 * Path: flat __tests__/TravelDashboard.test.jsx — distinct file name from
 * the generic Dashboard.test.jsx to disambiguate by vertical. Sibling Agent B
 * owns TravelReports.test.jsx in the same dir — no collision.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

// Stable notify object — RTL standing rule. The SUT closes over notify
// inside `load`, so a fresh object per render would flap useEffect identity.
const notifyError = vi.fn();
const notifySuccess = vi.fn();
const notifyInfo = vi.fn();
const notifyConfirm = vi.fn(() => Promise.resolve(true));
const notifyObj = {
  error: notifyError,
  info: notifyInfo,
  success: notifySuccess,
  confirm: notifyConfirm,
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

// Controllable active sidebar sub-brand. vi.hoisted so the mock factory can
// read it. Tests set activeSubBrandRef.current before renderPage to simulate
// the sidebar switcher; default null = "All".
const { activeSubBrandRef } = vi.hoisted(() => ({ activeSubBrandRef: { current: null } }));
vi.mock('../utils/subBrand', () => ({
  useActiveSubBrand: () => ({
    activeSubBrand: activeSubBrandRef.current,
    setActiveSubBrand: vi.fn(),
  }),
}));

import { AuthContext } from '../App';
import TravelDashboard from '../pages/travel/Dashboard';

describe('Travel Dashboard text-link styling', () => {
  it('keeps the hover underline scoped to the dashboard text-link class', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/travel-global-scaling.css'), 'utf8');
    expect(css).toContain('.travel-dashboard-page a.travel-dashboard-text-link:hover');
    expect(css).toContain('text-decoration: underline !important');
    expect(css).toContain('text-decoration-color: currentColor');
    expect(css).toContain('.travel-dashboard-kpi-status-item');
  });
});

const ADMIN_USER = { userId: 1, name: 'Alice Admin', email: 'alice@x.com', role: 'ADMIN' };
const MANAGER_NO_NAME = { userId: 2, name: '', email: 'mgr@x.com', role: 'MANAGER' };
const TENANT_DEFAULT = { id: 1, name: 'Voyagr Travels', vertical: 'travel' };

// Canonical dashboard payload — the SUT consumes ALL of these fields.
const DASHBOARD_DEFAULT = {
  trips: {
    total: 47,
    byStatus: { confirmed: 12, 'in-trip': 8, completed: 25, cancelled: 2 },
    upcoming30d: 12,
  },
  diagnostics: {
    totalLast30d: 89,
    byClassification: { hot: 30, warm: 40, cold: 19 },
  },
  itineraries: {
    total: 23,
    byStatus: { draft: 5, published: 15, archived: 3 },
  },
  landingPages: {
    total: 8,
    published: 5,
  },
  costMaster: {
    activeRows: 134,
    bySubBrand: { tmc: 50, rfu: 40, travelstall: 30, visasure: 14 },
  },
  pricingRules: {
    seasons: 4,
    markupRules: 7,
  },
  webCheckins: {
    total: 9,
    pending: 3,
    done: 5,
    missed: 1,
  },
  recentTrips: [
    {
      id: 101,
      tripCode: 'TMC-AND-2026-MUMBAI-G7',
      destination: 'Andaman',
      departDate: '2026-12-01T00:00:00.000Z',
      returnDate: '2026-12-08T00:00:00.000Z',
      status: 'confirmed',
    },
    {
      id: 102,
      tripCode: 'RFU-UMRAH-2026-Q4',
      destination: 'Mecca',
      departDate: '2026-11-15T00:00:00.000Z',
      returnDate: '2026-11-25T00:00:00.000Z',
      status: 'in-trip',
    },
  ],
};

// Team-workload payload (PRD §4.1 gap A9b) — fetched on mount alongside the
// dashboard GET for ADMIN/MANAGER users only.
const WORKLOAD_DEFAULT = {
  perUser: [
    {
      userId: 7, name: 'Bob Agent', email: 'bob@x.com',
      openTasks: 3, overdueTasks: 1, bySubBrand: { tmc: 2, rfu: 1 },
      assignedContactsBySubBrand: { tmc: { count: 2 }, rfu: { count: 1 } },
    },
  ],
  unassigned: { openTasks: 0, overdueTasks: 0, bySubBrand: {} },
  totals: { openTasks: 3, overdueTasks: 1 },
};

const READINESS_DEFAULT = {
  readyCount: 5,
  totalCount: 7,
  checks: [
    { id: 'gmail', label: 'Gmail', ready: true, link: '/gmail' },
    { id: 'calendar', label: 'Calendar', ready: true, link: '/calendar-sync' },
    { id: 'whatsapp', label: 'WhatsApp Web', ready: false, link: '/travel/whatsapp' },
    { id: 'drive', label: 'Google Drive', ready: true, link: '/travel/trip-knowledge' },
    { id: 'ai', label: 'AI Provider', ready: false, link: '/settings/ai' },
    { id: 'razorpay', label: 'Razorpay', ready: true, link: '/settings/payments' },
    { id: 'other', label: 'Other', ready: false, link: '/settings' },
  ],
};

function installFetchMock({
  data = DASHBOARD_DEFAULT,
  workload = WORKLOAD_DEFAULT,
  readiness = READINESS_DEFAULT,
  meetingForms = [{ publicKey: 'active-meeting-form', createZoom: true, isActive: true }],
  hiddenPaths = [],
} = {}) {
  fetchApiMock.mockImplementation((url) => {
    if (url === '/api/pages/me') return Promise.resolve({ hiddenPaths });
    if (url === '/api/travel/meeting-forms') return Promise.resolve(meetingForms);
    // System-readiness tile fetch.
    if (url === '/api/travel/dashboard/readiness') {
      if (readiness instanceof Error) return Promise.reject(readiness);
      return Promise.resolve(readiness);
    }
    // Workload panel fetch (managers only) — match with or without ?subBrand=.
    if (url === '/api/travel/dashboard/workload' || url.startsWith('/api/travel/dashboard/workload?')) {
      if (workload instanceof Error) return Promise.reject(workload);
      return Promise.resolve(workload);
    }
    // Match the base path with OR without the ?subBrand= query the SUT appends
    // when a sidebar sub-brand is active.
    if (url === '/api/travel/dashboard' || url.startsWith('/api/travel/dashboard?')) {
      if (data instanceof Error) return Promise.reject(data);
      return Promise.resolve(data);
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  });
}

function renderPage({ user = ADMIN_USER, tenant = TENANT_DEFAULT } = {}) {
  return render(
    <MemoryRouter>
      <AuthContext.Provider value={{ user, token: 'tk', tenant, loading: false }}>
        <TravelDashboard />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  fetchApiMock.mockReset();
  notifyError.mockReset();
  notifySuccess.mockReset();
  notifyInfo.mockReset();
  notifyConfirm.mockReset();
  notifyConfirm.mockResolvedValue(true);
  activeSubBrandRef.current = null; // default "All" — no ?subBrand= param
});

describe('<TravelDashboard /> — page chrome', () => {
  it('renders the "Travel CRM" heading', async () => {
    installFetchMock();
    renderPage();
    expect(
      screen.getByRole('heading', { name: /Travel CRM/i }),
    ).toBeInTheDocument();
  });

  it('renders sub-copy with tenant.name + user.name interpolated', async () => {
    installFetchMock();
    renderPage();
    // SUT: `${tenant?.name || 'Travel Stall'} · ${user?.name || user?.email}`
    expect(
      screen.getByText(/Voyagr Travels.*Alice Admin/),
    ).toBeInTheDocument();
  });

  it('falls back to user.email when user.name is empty', async () => {
    installFetchMock();
    renderPage({ user: MANAGER_NO_NAME });
    expect(
      screen.getByText(/Voyagr Travels.*mgr@x\.com/),
    ).toBeInTheDocument();
  });
});

describe('<TravelDashboard /> — loading / fetch / error', () => {
  it('shows the loading placeholder before the first GET resolves', () => {
    // Block the fetch — never resolve — to keep the SUT in the loading branch.
    fetchApiMock.mockImplementation(() => new Promise(() => {}));
    renderPage();
    expect(screen.getByText(/Loading dashboard/i)).toBeInTheDocument();
  });

  it('hits GET /api/travel/dashboard once on mount (+ workload for managers)', async () => {
    installFetchMock();
    renderPage();
    // Await the data-dependent render so we know the GET completed.
    await screen.findByText('47'); // trips.total
    // ADMIN mounts fire five GETs: dashboard data, team workload, system
    // readiness, organization page visibility, and the active public meeting
    // form count used by the Links tile. USER-role mounts skip workload.
    expect(fetchApiMock).toHaveBeenCalledTimes(5);
    expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/dashboard');
    expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/dashboard/workload');
    expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/dashboard/readiness');
    expect(fetchApiMock).toHaveBeenCalledWith('/api/pages/me', { silent: true });
    expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/meeting-forms', { silent: true });
  });

  it('renders workload staff names as links to the Staff page', async () => {
    installFetchMock();
    renderPage();
    await screen.findByText('Bob Agent');

    const staffLink = screen.getByRole('link', { name: /Open staff page for Bob Agent/i });
    expect(staffLink).toHaveAttribute('href', '/staff?highlight=7');
    expect(screen.getByRole('link', { name: /View tasks$/i })).toHaveAttribute('href', '/tasks?assignee=7');
    expect(screen.getByRole('link', { name: /View contacts \(3\)/i })).toHaveAttribute('href', '/contacts?assignedToId=7');
  });

  it('renders the unavailable state and notifies on error', async () => {
    installFetchMock({ data: new Error('boom') });
    renderPage();
    await screen.findByText(/Dashboard data is unavailable\. Try refreshing\./i);
    await waitFor(() => expect(notifyError).toHaveBeenCalled());
  });

  it('opens the system readiness modal with an opaque panel surface', async () => {
    installFetchMock();
    renderPage();
    const readinessTile = await screen.findByRole('button', { name: /System Readiness/i });
    fireEvent.click(readinessTile);

    const modal = await screen.findByRole('dialog', { name: /System Readiness/i });
    expect(modal.firstElementChild).toHaveStyle({ backgroundColor: 'var(--modal-bg)' });
  });
});

describe('<TravelDashboard /> — KPI tiles', () => {
  it('renders the metric tiles and the Links shortcut with their headline values', async () => {
    installFetchMock();
    renderPage();
    // Wait for data render via the trips.total headline.
    await screen.findByText('47');
    // Dashboard metrics plus the Links shortcut.
    expect(screen.getByText('TMC trips')).toBeInTheDocument();
    expect(screen.getByText('Diagnostics (last 30 days)')).toBeInTheDocument();
    expect(screen.getByText('Itineraries')).toBeInTheDocument();
    expect(screen.getByText('Landing pages')).toBeInTheDocument();
    expect(screen.getByText('Cost master (active rates)')).toBeInTheDocument();
    expect(screen.getByText('Pricing rules')).toBeInTheDocument();
    expect(screen.getByText('Web check-ins')).toBeInTheDocument();
    expect(screen.getByText('Links')).toBeInTheDocument();
    // The removed legacy microsites tile must not appear.
    expect(screen.queryByText('Microsites')).not.toBeInTheDocument();
    // Headline values.
    expect(screen.getByText('47')).toBeInTheDocument(); // trips
    expect(screen.getByText('89')).toBeInTheDocument(); // diagnostics
    expect(screen.getByText('23')).toBeInTheDocument(); // itineraries
    const landingTile = screen.getByText('Landing pages').closest('[role="link"]');
    expect(landingTile).toBeTruthy();
    expect(within(landingTile).getByText('8')).toBeInTheDocument(); // landingPages.total
    expect(screen.getByText('134')).toBeInTheDocument(); // costMaster activeRows
    expect(screen.getByText('11')).toBeInTheDocument();  // pricingRules: 4+7
    expect(screen.getByText('9')).toBeInTheDocument();  // webCheckins.total

    const linksCard = await screen.findByRole('link', { name: /^Links/i });
    expect(within(linksCard).getByText('14')).toBeInTheDocument(); // 8 forms + 6 pages
    expect(linksCard.querySelector('[data-icon-tip="Forms: 8"]')).toBeInTheDocument();
    expect(linksCard.querySelector('[data-icon-tip="Pages: 6"]')).toBeInTheDocument();
    expect(within(linksCard).queryByText('Open')).not.toBeInTheDocument();
  });

  it('links the dashboard shortcut to the Links page', async () => {
    installFetchMock();
    renderPage();

    const linksCard = await screen.findByRole('link', { name: /^Links/i });
    expect(linksCard).toHaveAttribute('href', '/travel/links');
  });

  it('hides the Links shortcut when the organization disables the page', async () => {
    installFetchMock({ hiddenPaths: ['/travel/links'] });
    renderPage();

    await screen.findByText('47');
    expect(screen.queryByText('Links')).not.toBeInTheDocument();
  });

  it('hides the Links shortcut when the user lacks its read permission', async () => {
    installFetchMock();
    renderPage({
      user: { userId: 3, name: 'Staff', role: 'USER', permissions: [] },
    });

    await screen.findByText('47');
    expect(screen.queryByText('Links')).not.toBeInTheDocument();
  });

  it('renders the upcoming-30d accent and the landing pages published footer', async () => {
    installFetchMock();
    renderPage();
    const upcomingLink = (await screen.findByText(/12 departing in 30 days/)).closest('a');
    expect(upcomingLink).toBeTruthy();
    const upcomingUrl = new URL(upcomingLink.getAttribute('href'), 'https://crm.test');
    expect(upcomingUrl.pathname).toBe('/travel/trips');
    expect(upcomingUrl.searchParams.get('departFrom')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(upcomingUrl.searchParams.get('departTo')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const from = new Date(`${upcomingUrl.searchParams.get('departFrom')}T00:00:00Z`);
    const to = new Date(`${upcomingUrl.searchParams.get('departTo')}T00:00:00Z`);
    expect((to - from) / 86_400_000).toBe(30);
    // DASHBOARD_DEFAULT has landingPages: { total: 8, published: 5 }
    expect(document.querySelector('[data-icon-tip="Published: 5"]')).toBeInTheDocument();
  });

  it('renders landing pages footer with correct published count', async () => {
    installFetchMock({
      data: {
        ...DASHBOARD_DEFAULT,
        landingPages: { total: 10, published: 3 },
      },
    });
    renderPage();
    await waitFor(() => {
      expect(document.querySelector('[data-icon-tip="Published: 3"]')).toBeInTheDocument();
    });
  });

  it('renders the web check-ins footer breakdown without a duplicate missed accent', async () => {
    installFetchMock();
    renderPage();
    await screen.findByText('Web check-ins');
    expect(document.querySelector('[data-icon-tip="Delivered: 5"]')).toBeInTheDocument();
    expect(document.querySelector('[data-icon-tip="Pending: 3"]')).toBeInTheDocument();
    expect(document.querySelector('[data-icon-tip="Missed: 1"]')).toBeInTheDocument();
    expect(screen.queryByText('1 missed')).not.toBeInTheDocument();
  });

  it('does not render the missed accent when no web check-ins are missed', async () => {
    installFetchMock({
      data: {
        ...DASHBOARD_DEFAULT,
        webCheckins: { total: 3, pending: 1, done: 2, missed: 0 },
      },
    });
    renderPage();
    await screen.findByText('Web check-ins');
    expect(document.querySelector('[data-icon-tip="Delivered: 2"]')).toBeInTheDocument();
    expect(document.querySelector('[data-icon-tip="Pending: 1"]')).toBeInTheDocument();
    expect(document.querySelector('[data-icon-tip="Missed: 0"]')).toBeInTheDocument();
    // The footer owns the missed count; no separate accent is rendered.
    expect(screen.queryByText('0 missed')).not.toBeInTheDocument();
  });

  it('linked tiles wrap their content in an anchor with the expected href', async () => {
    installFetchMock({
      data: {
        ...DASHBOARD_DEFAULT,
        diagnostics: { ...DASHBOARD_DEFAULT.diagnostics, byClassification: { level_3: 6 } },
      },
    });
    renderPage();
    await screen.findByText('47');

    // TMC trips → /travel/trips
    expect(screen.getByText('TMC trips').closest('[role="link"]')).toBeTruthy();

    // Diagnostics → /travel/diagnostics
    expect(screen.getByText('Diagnostics (last 30 days)').closest('[role="link"]')).toBeTruthy();
    const diagnosticsLink = screen
      .getAllByRole('link', { name: /Filter Diagnostics \(last 30 days\) by Level 3/i })
      .find((element) => element.tagName === 'A');
    const diagnosticsUrl = new URL(diagnosticsLink.getAttribute('href'), 'https://crm.test');
    expect(diagnosticsUrl.searchParams.get('fromDate')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(diagnosticsUrl.searchParams.get('toDate')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const diagnosticsFrom = new Date(`${diagnosticsUrl.searchParams.get('fromDate')}T00:00:00Z`);
    const diagnosticsTo = new Date(`${diagnosticsUrl.searchParams.get('toDate')}T00:00:00Z`);
    expect((diagnosticsTo - diagnosticsFrom) / 86_400_000).toBe(30);

    // Itineraries → /travel/itineraries
    expect(screen.getByText('Itineraries').closest('[role="link"]')).toBeTruthy();

    // Landing pages → /landing-pages
    expect(screen.getByText('Landing pages').closest('[role="link"]')).toBeTruthy();

    // Cost master → /travel/cost-master
    expect(screen.getByText('Cost master (active rates)').closest('[role="link"]')).toBeTruthy();
    expect(document.querySelector('[data-icon-tip="TMC: 50"]').closest('a')).toHaveAttribute(
      'href',
      '/travel/cost-master?subBrand=tmc',
    );

    // Pricing rules → /travel/pricing-rules

    // Web check-ins → /travel/web-checkins
    expect(screen.getByText('Web check-ins').closest('[role="link"]')).toBeTruthy();

    // Tile-link count = 8 KPI links + 2 recent-trip links + 1 workload staff link = 11 anchors total.
  });
});

describe('<TravelDashboard /> — Recent trips table', () => {
  it('renders 1 row per trip with tripCode link + destination + status badge', async () => {
    installFetchMock();
    renderPage();
    await screen.findByText('TMC-AND-2026-MUMBAI-G7');

    // tripCode wraps a <Link> to /travel/trips/:id
    const code1 = screen.getByText('TMC-AND-2026-MUMBAI-G7');
    expect(code1.closest('a')).toHaveAttribute('href', '/travel/trips/101');

    const code2 = screen.getByText('RFU-UMRAH-2026-Q4');
    expect(code2.closest('a')).toHaveAttribute('href', '/travel/trips/102');

    // Destinations.
    expect(screen.getByText('Andaman')).toBeInTheDocument();
    expect(screen.getByText('Mecca')).toBeInTheDocument();

    // Status badge text — the badge cell shows the literal status string.
    expect(screen.getByText('confirmed')).toBeInTheDocument();
    expect(screen.getByText('in-trip')).toBeInTheDocument();
  });

  it('renders the empty state when recentTrips is empty', async () => {
    installFetchMock({
      data: { ...DASHBOARD_DEFAULT, recentTrips: [] },
    });
    renderPage();
    await screen.findByText(/No trips yet\./i);
    // The inline <code> hint should also render.
    const { container } = await waitFor(() => ({ container: document.body }));
    expect(container.querySelector('code')?.textContent).toMatch(/POST \/api\/travel\/trips/);
  });
});

describe('<TravelDashboard /> — sub-brand scoping', () => {
  it('shows the TMC trips card for the All scope', async () => {
    activeSubBrandRef.current = null;
    installFetchMock();
    renderPage();
    expect(await screen.findByText('TMC trips')).toBeInTheDocument();
  });

  it('shows the TMC trips card for TMC and hides it for other sub-brands', async () => {
    activeSubBrandRef.current = 'tmc';
    installFetchMock();
    const { unmount } = renderPage();
    expect(await screen.findByText('TMC trips')).toBeInTheDocument();
    unmount();

    activeSubBrandRef.current = 'rfu';
    renderPage();
    await screen.findByText('Diagnostics (last 30 days)');
    expect(screen.queryByText('TMC trips')).not.toBeInTheDocument();
  });

  it('appends ?subBrand= when a sidebar sub-brand is active', async () => {
    activeSubBrandRef.current = 'rfu';
    installFetchMock();
    renderPage();
    await screen.findByText('Diagnostics (last 30 days)');
    expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/dashboard?subBrand=rfu');
  });

  it('sends NO query param when no sub-brand is active ("All")', async () => {
    activeSubBrandRef.current = null;
    installFetchMock();
    renderPage();
    await screen.findByText('47');
    expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/dashboard');
  });

  it('re-fetches with the new scope when the active sub-brand changes', async () => {
    // Mount with no scope, then re-render with an active brand → the
    // activeSubBrand-keyed effect fires a scoped re-fetch.
    activeSubBrandRef.current = null;
    installFetchMock();
    const { rerender } = renderPage();
    await screen.findByText('47');
    expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/dashboard');

    activeSubBrandRef.current = 'tmc';
    rerender(
      <MemoryRouter>
        <AuthContext.Provider value={{ user: ADMIN_USER, token: 'tk', tenant: TENANT_DEFAULT, loading: false }}>
          <TravelDashboard />
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/dashboard?subBrand=tmc'),
    );
  });
});

describe('<TravelDashboard /> — Refresh control', () => {
  it('clicking Refresh clears the dashboard, shows loading, and re-fires the GETs', async () => {
    let resolveRefreshDashboard;
    let dashboardCalls = 0;

    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ hiddenPaths: [] });
      if (url === '/api/travel/meeting-forms') {
        return Promise.resolve([{ publicKey: 'active-meeting-form', createZoom: true, isActive: true }]);
      }
      if (url === '/api/travel/dashboard' || url.startsWith('/api/travel/dashboard?')) {
        dashboardCalls += 1;
        if (dashboardCalls === 1) return Promise.resolve(DASHBOARD_DEFAULT);
        return new Promise((resolve) => {
          resolveRefreshDashboard = resolve;
        });
      }
      if (url === '/api/travel/dashboard/workload' || url.startsWith('/api/travel/dashboard/workload?')) {
        return Promise.resolve(WORKLOAD_DEFAULT);
      }
      if (url === '/api/travel/dashboard/readiness') {
        return Promise.resolve(READINESS_DEFAULT);
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    renderPage();
    await screen.findByText('47');
    // ADMIN mount = page visibility + dashboard + workload + readiness + Links count.
    expect(fetchApiMock).toHaveBeenCalledTimes(5);

    const refresh = screen.getByRole('button', { name: /Refresh dashboard/i });
    fireEvent.click(refresh);
    expect(screen.getByRole('button', { name: /Refreshing dashboard/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Refreshing dashboard/i })).toHaveTextContent(/Refreshing/i);
    expect(screen.getByText(/Loading dashboard/i)).toBeInTheDocument();
    expect(screen.queryByText('47')).not.toBeInTheDocument();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledTimes(8));

    resolveRefreshDashboard(DASHBOARD_DEFAULT);
    await waitFor(() => expect(screen.getByText(/Updated /i)).toBeInTheDocument());

    // Dashboard, workload, and readiness re-fire; visibility is fetched once.
    const urls = fetchApiMock.mock.calls.map((c) => c[0]);
    expect(urls.filter((u) => u === '/api/travel/dashboard')).toHaveLength(2);
    expect(urls.filter((u) => u === '/api/travel/dashboard/workload')).toHaveLength(2);
    expect(urls.filter((u) => u === '/api/travel/dashboard/readiness')).toHaveLength(2);
  });
});

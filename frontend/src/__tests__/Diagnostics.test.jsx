/**
 * Diagnostics.test.jsx — vitest + RTL coverage for the Travel-vertical
 * Diagnostics LIST page (frontend/src/pages/travel/Diagnostics.jsx).
 *
 * Scope — pins the list-page surface invariants for the diagnostics
 * submissions browser (lands at /travel/diagnostics). This is distinct
 * from its three sibling SUTs already pinned:
 *   - DiagnosticBuilder.test.jsx (c305cf6) → /banks/new authoring form
 *   - DiagnosticDetail.test.jsx           → /:id detail surface
 *   - DiagnosticWizard.test.jsx (51afa31) → /new wizard
 *
 *   1. Page chrome: heading "Diagnostics" + sub-brand filter + classification
 *      filter + Refresh button + "Add diagnostic entry" CTA always present;
 *      "New bank" CTA only renders for ADMIN role (SUT lines 74-82).
 *   2. Loading state: shows "Loading…" before first GET resolves
 *      (await findByText per CLAUDE.md tick #108 cron-learning).
 *   3. GET on mount: hits /api/travel/diagnostics?limit=20&offset=0 with
 *      NO subBrand/classification query params when filters are blank
 *      (SUT lines 60-80: builds URLSearchParams; pagination is server-side).
 *   4. Empty-state: zero diagnostics → renders the "No diagnostics submitted
 *      yet." copy + the "Add diagnostic entry" hint.
 *   5. Sub-brand filter: selecting "rfu" re-fetches with ?subBrand=rfu
 *      (camelCase per SUT line 49 — pinned).
 *   6. Classification filter: selecting "level_2" re-fetches with
 *      ?classification=level_2 (snake_case enum per SUT lines 120-123).
 *   7. Score formatting per row: numeric score renders via
 *      Number(d.score).toFixed(2) (SUT line 172) — `1.5` → `1.50`.
 *      Null score → em-dash.
 *   8. Classification label per row: uses classificationLabel first,
 *      falls back to classification, then em-dash (SUT line 174).
 *   9. Tier badge per row: renders via className `tier-badge tier-badge--<tier>`
 *      for entry/primary/premium; bare `tier-badge` for null/unknown
 *      (SUT lines 155-158). Tests assert className pattern, NOT inline color
 *      (mirrors the className-vs-inline pattern from Itineraries 8169ce8).
 *  10. Sub-brand identifier renders in the brand badge cell per row
 *      (SUT line 170: <span style={brandBadge}>{d.subBrand}</span>).
 *      SUT does NOT import travelSubBrand — brandBadge uses CSS vars
 *      (--subtle-bg-3 / --primary-color); we assert the uppercase text only.
 *  11. Navigation: clicking the row's created-at link navigates to
 *      /travel/diagnostics/:id via <Link to=`...`> (SUT lines 162-168).
 *  12. "Add diagnostic entry" CTA targets /travel/diagnostics/new.
 *  13. "New bank" CTA targets /travel/diagnostics/banks/new and is hidden
 *      for non-ADMIN roles.
 *  14. Error handling: GET rejection surfaces e.body.error via notify.error
 *      and clears the diagnostics list (SUT lines 56-60).
 *
 * Backend contract pinned (per backend/routes/travel_diagnostics.js):
 *   GET /api/travel/diagnostics[?subBrand=&classification=&limit=&offset=]
 *       → 200 { diagnostics: [...] }
 *       | 500 on error
 *
 * Drift pinned (prompt vs. actual code):
 *   - PROMPT mentioned "sub-brand badge per row: uses real travelSubBrand
 *     OR uniform CSS-vars". DRIFT — SUT does NOT import travelSubBrand
 *     (no import line). brandBadge constant (SUT lines 238-242) uses
 *     `var(--subtle-bg-3)` + `var(--primary-color)` CSS vars — uniform
 *     palette across all sub-brands. Tests assert the uppercase identifier
 *     text only, no palette/rgba assertion.
 *   - PROMPT mentioned "tier filter (if present)". DRIFT — SUT has NO tier
 *     filter chip. Filters are sub-brand + classification only (SUT lines
 *     103-124). Tier is a DERIVED display column from the diagnostic row's
 *     recommendedTier field (SUT line 178), not a filter input.
 *   - PROMPT mentioned "date filter". DRIFT — SUT has NO date filter.
 *   - PROMPT mentioned "RBAC: USER role hides mutation CTAs". CONFIRMED —
 *     "New bank" CTA is ADMIN-only (SUT lines 74-82). "Take diagnostic" CTA
 *     is NOT gated (everyone sees it — SUT lines 83-89). Pinned both.
 *   - PROMPT mentioned "navigation: clicking a row links to /travel/
 *     diagnostics/:id". CONFIRMED — the clickable surface is the created-at
 *     cell wrapping a react-router <Link to=`/travel/diagnostics/{id}`>
 *     (SUT lines 162-168). Other cells are NOT click handlers (this
 *     differs from Itineraries where the entire <tr> is clickable).
 *   - PROMPT mentioned "400/403/500 error responses". The SUT itself only
 *     reads e.body.error (SUT line 57); back-end status codes are
 *     opaque to it. We pin the error-handling code path (notify.error +
 *     setDiagnostics([])); status-code → error-message mapping is server-
 *     side and outside this SUT's responsibility.
 *
 * Mocking discipline (per CLAUDE.md RTL standing rules):
 *   - fetchApi mocked at ../utils/api (SUT's dep).
 *   - notifyObj is a STABLE module-level reference so useNotify identity
 *     stays stable across renders (RTL standing rule: Wave 11 cfb5789 /
 *     Wave 12 f59e91d — fresh per-call objects flap useCallback identity).
 *   - AuthContext provided with role=ADMIN by default; one test renders
 *     role=USER to pin the "New bank" RBAC hide.
 *   - travelSubBrand NOT imported by SUT, so no real-import / mock needed.
 *   - All data-dependent assertions use await findBy / waitFor (per
 *     CLAUDE.md tick #108 cron-learning).
 *
 * Path: flat __tests__/Diagnostics.test.jsx — no collision with the
 * three sibling diagnostic-related test files (DiagnosticBuilder,
 * DiagnosticDetail, DiagnosticWizard each cover a different page).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

// Stable notify object — RTL standing rule.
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
  NotifyProvider: ({ children }) => children,
}));

import { AuthContext } from '../App';
import Diagnostics from '../pages/travel/Diagnostics';

const ADMIN_USER = { userId: 1, name: 'Admin', email: 'a@x.com', role: 'ADMIN' };
const REGULAR_USER = { userId: 2, name: 'Operator', email: 'op@x.com', role: 'USER' };

// Canonical diagnostic rows — multiple sub-brands + classifications + tier
// values to exercise the badge className paths + the em-dash fallbacks.
function makeDiagnostic(overrides = {}) {
  return {
    id: 701,
    tenantId: 1,
    subBrand: 'tmc',
    contactId: 5001,
    score: 4.25,
    classification: 'level_2',
    classificationLabel: 'School-Trip Premium',
    recommendedTier: 'primary',
    createdAt: '2026-05-20T10:00:00.000Z',
    ...overrides,
  };
}

function makeDiagnosticPage(count, overrides = {}) {
  return Array.from({ length: count }, (_, i) =>
    makeDiagnostic({
      id: 900 + i,
      subBrand: i % 3 === 0 ? 'tmc' : i % 3 === 1 ? 'rfu' : 'visasure',
      classification: i % 4 === 0 ? 'level_1' : i % 4 === 1 ? 'level_2' : i % 4 === 2 ? 'level_3' : 'level_4',
      classificationLabel: `Row ${i + 1}`,
      score: i + 0.25,
      recommendedTier: i % 3 === 0 ? 'entry' : i % 3 === 1 ? 'primary' : 'premium',
      contactId: 6000 + i,
      createdAt: `2026-05-${String((i % 28) + 1).padStart(2, '0')}T10:00:00.000Z`,
      ...overrides,
    }),
  );
}

const DIAGNOSTICS_DEFAULT = [
  makeDiagnostic({
    id: 701,
    subBrand: 'tmc',
    classification: 'level_1',
    classificationLabel: 'School-Trip Standard',
    score: 1.5,
    recommendedTier: 'entry',
    contactId: 5001,
  }),
  makeDiagnostic({
    id: 702,
    subBrand: 'rfu',
    classification: 'level_3',
    classificationLabel: 'Umrah Premium',
    score: 7.0,
    recommendedTier: 'premium',
    contactId: 5002,
  }),
  makeDiagnostic({
    id: 703,
    subBrand: 'visasure',
    // Null tier → em-dash fallback + bare tier-badge className.
    classification: 'level_2',
    classificationLabel: null,
    score: null,
    recommendedTier: null,
    contactId: null,
  }),
];

// Install a fetchApi mock that routes by URL. Tests override only the
// surface they care about.
function installFetchMock({
  list = { diagnostics: DIAGNOSTICS_DEFAULT },
  bulkDelete = { deletedCount: 0, deletedIds: [] },
  catalogueResponses = { responses: [], total: 0 },
} = {}) {
  fetchApiMock.mockImplementation((url, options = {}) => {
    if (typeof url === 'string' && url.startsWith('/api/travel/tmc-catalogue-responses')) {
      return Promise.resolve(catalogueResponses);
    }
    if (
      typeof url === 'string' &&
      url === '/api/travel/diagnostics/bulk' &&
      options.method === 'DELETE'
    ) {
      if (bulkDelete instanceof Error) return Promise.reject(bulkDelete);
      return Promise.resolve(bulkDelete);
    }
    if (typeof url === 'string' && url.startsWith('/api/travel/diagnostics')) {
      if (list instanceof Error) return Promise.reject(list);
      return Promise.resolve({
        diagnostics: list.diagnostics || [],
        total: typeof list.total === 'number' ? list.total : (list.diagnostics || []).length,
        limit: list.limit ?? 20,
        offset: list.offset ?? 0,
      });
    }
    return Promise.resolve(null);
  });
}

function renderPage(user = ADMIN_USER, initialEntries = ['/travel/diagnostics']) {
  const value = { user, token: 'tk', tenant: { id: 1, slug: 'travel-stall', defaultCurrency: 'INR' }, loading: false };
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AuthContext.Provider value={value}>
        <Diagnostics />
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
  installFetchMock();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('<Diagnostics /> — page chrome + filter bar', () => {
  it('renders heading + sub-brand filter + classification filter + Refresh + playground CTA', async () => {
    renderPage(REGULAR_USER);
    expect(screen.getByRole('heading', { name: /Diagnostics/i })).toBeInTheDocument();
    // Anchored to end-of-string: a second unrelated title ("...AI-powered
    // diagnostics can recommend trips from your catalog", the Google Drive
    // connect button) also contains "diagnostics" but doesn't END with it —
    // only the count badge's "<N> diagnostics" title does.
    expect(screen.getByRole('status', { name: 'Loading diagnostics count' })).toBeInTheDocument();
    expect(screen.queryByTitle(/diagnostics$/i)).not.toBeInTheDocument();
    expect(await screen.findByTitle(/diagnostics$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Filter by sub-brand/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Filter by classification/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /All time/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reset filters/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Try out diagnostic/i })).toBeInTheDocument();
    // Wait for the mount-time GET to settle.
    await waitFor(() => {
      const calls = fetchApiMock.mock.calls.filter(
        ([u]) => typeof u === 'string' && u.startsWith('/api/travel/diagnostics'),
      );
      expect(calls.length).toBeGreaterThan(0);
    });
  });

  it('playground CTA targets /travel/diagnostics/new?playground=1', async () => {
    renderPage(REGULAR_USER);
    const cta = screen.getByRole('link', { name: /Try out diagnostic/i });
    expect(cta.getAttribute('href')).toBe('/travel/diagnostics/new?playground=1');
    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalled();
    });
  });

  it('links to Travel Knowledge for brochure management', async () => {
    renderPage(REGULAR_USER);
    const link = await screen.findByRole('link', { name: /Manage brochure knowledge base/i });
    expect(link.getAttribute('href')).toBe('/travel/trip-knowledge');
  });
});

describe('<Diagnostics /> — RBAC on "New bank" CTA (SUT lines 74-82)', () => {
  it('ADMIN role: "New bank" CTA renders and targets /travel/diagnostics/banks/new', async () => {
    renderPage(ADMIN_USER);
    const newBank = screen.getByRole('link', { name: /Create new diagnostic bank/i });
    expect(newBank).toBeInTheDocument();
    expect(newBank.getAttribute('href')).toBe('/travel/diagnostics/banks/new');
  });

  it('ADMIN role also gets the playground CTA', async () => {
    renderPage(ADMIN_USER);
    expect(screen.getByRole('link', { name: /Try out diagnostic/i })).toBeInTheDocument();
  });

  it('USER role: "New bank" CTA is hidden (admin-only mutation surface)', async () => {
    renderPage(REGULAR_USER);
    expect(screen.queryByRole('link', { name: /Create new diagnostic bank/i })).toBeNull();
    expect(screen.getByRole('link', { name: /Try out diagnostic/i })).toBeInTheDocument();
  });

  it('ADMIN can inspect teacher catalogue submissions from the TMC response tab', async () => {
    installFetchMock({
      catalogueResponses: {
        total: 1,
        responses: [{
          id: 61,
          submittedAt: '2026-11-10T10:00:00.000Z',
          teacher: { id: 55, name: 'Asha Teacher', email: 'asha@example.test' },
          selectedCatalogues: [{
            driveFileId: 'tmc-pdf-1',
            fileName: 'Nepal School Trip.pdf',
            folderPath: 'TMC/CRM Itineraries',
            driveViewLink: 'https://drive.google.com/file/d/tmc-pdf-1/view',
          }],
        }],
      },
    });
    renderPage(ADMIN_USER);

    fireEvent.click(screen.getByRole('tab', { name: 'TMC Catalogue Responses' }));

    expect(await screen.findByText('Asha Teacher')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Public TMC catalogue form URL' })).toHaveValue(
      `${window.location.origin}/tmc/catalogue-form/tmc?tenant=travel-stall`,
    );
    expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute('href', '/tmc/catalogue-form/tmc?tenant=travel-stall');
    expect(screen.getByText('1 catalogue')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Source' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Teacher portal' })).toBeInTheDocument();
    const expandButton = screen.getByRole('button', { name: 'View catalogues selected by Asha Teacher' });
    expect(expandButton.parentElement).toHaveStyle({ textAlign: 'center', verticalAlign: 'middle' });
    expect(expandButton).toHaveStyle({ display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0px auto' });
    fireEvent.click(expandButton);
    expect(await screen.findByRole('link', { name: /Nepal School Trip\.pdf/i })).toHaveAttribute(
      'href',
      'https://drive.google.com/file/d/tmc-pdf-1/view',
    );
    expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/tmc-catalogue-responses?limit=20&offset=0');
  });

  it('shows public-form submissions in the response list without linking them to a CRM contact', async () => {
    installFetchMock({
      catalogueResponses: {
        total: 1,
        responses: [{
          id: 62,
          submittedAt: '2026-11-12T10:00:00.000Z',
          teacher: { id: null, name: 'Asha Public Teacher', email: 'asha@example.test', phone: '+91 99999 12345' },
          source: 'public_form',
          selectedCatalogues: [{ driveFileId: 'tmc-pdf-2', fileName: 'Rajasthan Schools.pdf' }],
        }],
      },
    });
    renderPage(ADMIN_USER, ['/travel/diagnostics?tab=catalogues']);

    expect(await screen.findByText('Asha Public Teacher')).toBeInTheDocument();
    expect(screen.getByText('asha@example.test')).toBeInTheDocument();
    expect(screen.getByText('+91 99999 12345')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Public form' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View catalogues selected by Asha Public Teacher' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open travel lead #null' })).not.toBeInTheDocument();
  });

  it('opens the catalogue response tab and expands the teacher targeted by a notification link', async () => {
    installFetchMock({
      catalogueResponses: {
        total: 1,
        responses: [{
          id: 61,
          submittedAt: '2026-11-10T10:00:00.000Z',
          teacher: { id: 55, name: 'Asha Teacher', email: 'asha@example.test' },
          selectedCatalogues: [{
            driveFileId: 'tmc-pdf-1',
            fileName: 'Nepal School Trip.pdf',
            folderPath: 'TMC/CRM Itineraries',
            driveViewLink: 'https://drive.google.com/file/d/tmc-pdf-1/view',
          }],
        }],
      },
    });

    renderPage(ADMIN_USER, ['/travel/diagnostics?tab=catalogues&teacherId=55']);

    expect(screen.getByRole('tab', { name: 'TMC Catalogue Responses' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('Asha Teacher')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Nepal School Trip\.pdf/i })).toHaveAttribute(
      'href',
      'https://drive.google.com/file/d/tmc-pdf-1/view',
    );
    expect(fetchApiMock).toHaveBeenCalledWith('/api/travel/tmc-catalogue-responses?limit=20&offset=0&teacherId=55');
  });

  it('USER role cannot access the teacher catalogue response tab', async () => {
    renderPage(REGULAR_USER);
    expect(screen.queryByRole('tab', { name: 'TMC Catalogue Responses' })).not.toBeInTheDocument();
    await screen.findByText('tmc');
    expect(fetchApiMock.mock.calls.some(([url]) => String(url).startsWith('/api/travel/tmc-catalogue-responses'))).toBe(false);
  });
});

describe('<Diagnostics /> — load + render lifecycle', () => {
  it('shows "Loading…" before first GET resolves', async () => {
    let resolveList;
    fetchApiMock.mockImplementation((url) => {
      if (typeof url === 'string' && url.startsWith('/api/travel/diagnostics')) {
        return new Promise((res) => { resolveList = res; });
      }
      return Promise.resolve(null);
    });
    renderPage();
    expect(await screen.findByText('Loading…')).toBeInTheDocument();
    resolveList({ diagnostics: DIAGNOSTICS_DEFAULT });
    await screen.findByText('tmc');
    expect(screen.queryByText('Loading…')).toBeNull();
  });

  it('GETs /api/travel/diagnostics?limit=20&offset=0 on mount with NO subBrand/classification query string', async () => {
    renderPage();
    await waitFor(() => {
      const listCall = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' && u.startsWith('/api/travel/diagnostics'),
      );
      expect(listCall).toBeTruthy();
      expect(listCall[0]).toContain('limit=20');
      expect(listCall[0]).toContain('offset=0');
      expect(listCall[0]).not.toContain('subBrand=');
      expect(listCall[0]).not.toContain('classification=');
    });
    expect(await screen.findByText('tmc')).toBeInTheDocument();
    expect(screen.getByText('rfu')).toBeInTheDocument();
    expect(screen.getByText('visasure')).toBeInTheDocument();
  });



  it('keeps the diagnostics table full-width without a horizontal scroll wrapper', async () => {
    const firstPage = Array.from({ length: 10 }, (_, i) =>
      makeDiagnostic({
        id: 801 + i,
        subBrand: i === 0 ? 'tmc' : 'rfu',
        classification: i === 0 ? 'level_1' : 'level_2',
        classificationLabel: i === 0 ? 'School-Trip Standard' : 'Umrah Premium',
        score: 1 + i,
        recommendedTier: i === 0 ? 'entry' : 'primary',
        contactId: 6000 + i,
        createdAt: `2026-05-${String(20 + i).padStart(2, '0')}T10:00:00.000Z`,
      }),
    );

    fetchApiMock.mockImplementation((url) => {
      if (typeof url === 'string' && url.startsWith('/api/travel/diagnostics')) {
        return Promise.resolve({ diagnostics: firstPage, total: 10, limit: 200, offset: 0 });
      }
      return Promise.resolve(null);
    });

    renderPage();
    await screen.findByText('tmc');

    const table = screen.getByRole('table', { name: /Diagnostics results/i });

    expect(table.style.width).toBe('100%');
    expect(table.style.tableLayout).toBe('fixed');
    // 7 data columns (including Level) + 1 trailing actions column.
    expect(table.querySelectorAll('col').length).toBe(8);
    expect(screen.queryByTestId('diagnostics-table-scroll')).toBeNull();
    expect(screen.queryByText('travelstall')).toBeNull();
  });

  it('cycles submitted sort through ascending, descending, then default on the third click', async () => {
    renderPage();
    await screen.findByText('tmc');

    const submittedSort = screen.getByRole('button', { name: /Sort Submitted default/i });
    fireEvent.click(submittedSort);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Sort Submitted ascending/i })).toBeInTheDocument();
      expect(fetchApiMock.mock.calls.some(([u]) => typeof u === 'string' && u.includes('sortBy=submitted') && u.includes('sortOrder=asc'))).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: /Sort Submitted ascending/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Sort Submitted descending/i })).toBeInTheDocument();
      expect(fetchApiMock.mock.calls.some(([u]) => typeof u === 'string' && u.includes('sortBy=submitted') && u.includes('sortOrder=desc'))).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: /Sort Submitted descending/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Sort Submitted default/i })).toBeInTheDocument();
      expect(fetchApiMock.mock.calls.some(([u]) => typeof u === 'string' && u.includes('/api/travel/diagnostics?') && !u.includes('sortBy='))).toBe(true);
    });
  });

  it('sorts tier by business order instead of alphabetically', async () => {
    installFetchMock({
      list: {
        diagnostics: [
          makeDiagnostic({
            id: 801,
            subBrand: 'tmc',
            classification: 'level_1',
            classificationLabel: 'Entry Row',
            recommendedTier: 'premium',
            contact: { name: 'Premium Lead' },
            createdAt: '2026-05-20T10:00:00.000Z',
          }),
          makeDiagnostic({
            id: 802,
            subBrand: 'rfu',
            classification: 'level_2',
            classificationLabel: 'Entry Row',
            recommendedTier: 'entry',
            contact: { name: 'Entry Lead' },
            createdAt: '2026-05-21T10:00:00.000Z',
          }),
          makeDiagnostic({
            id: 803,
            subBrand: 'visasure',
            classification: 'level_3',
            classificationLabel: 'Primary Row',
            recommendedTier: 'primary',
            contact: { name: 'Primary Lead' },
            createdAt: '2026-05-22T10:00:00.000Z',
          }),
        ],
      },
    });

    renderPage();
    await screen.findByText('Premium Lead');

    fireEvent.click(screen.getByRole('button', { name: /Sort Tier default/i }));

    await waitFor(() => {
      const rows = screen.getByRole('table', { name: /Diagnostics results/i }).querySelectorAll('tbody tr');
      expect(rows[0]).toHaveTextContent('Entry Lead');
      expect(rows[1]).toHaveTextContent('Primary Lead');
      expect(rows[2]).toHaveTextContent('Premium Lead');
    });
  });

  it('renders empty-state copy when diagnostics=[] (SUT lines 138-140)', async () => {
    installFetchMock({ list: { diagnostics: [] } });
    renderPage(REGULAR_USER);
    expect(await screen.findByText(/No diagnostics submitted yet./i)).toBeInTheDocument();
    expect(screen.getByText(/Click/i)).toBeInTheDocument();
  });

  it('surfaces notify.error when GET rejects (with e.body.error message)', async () => {
    const err = new Error('boom');
    err.body = { error: 'Failed to load diagnostics' };
    installFetchMock({ list: err });
    renderPage();
    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith('Failed to load diagnostics');
    });
  });

  it('falls back to default error message when e.body.error is absent', async () => {
    const err = new Error('boom');
    installFetchMock({ list: err });
    renderPage();
    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith('Failed to load diagnostics');
    });
  });

  it('renders table columns in the order Submitted → Contact → Sub-brand → Level → Classification → Tier → Score → Actions', async () => {
    renderPage();
    await screen.findByText('tmc');

    const headerCells = screen.getAllByRole('columnheader');
    // Skip the optional checkbox column (first when admin).
    const labels = headerCells.map((th) => th.textContent.trim());
    const dataLabels = labels.filter((label) => label !== '');
    expect(dataLabels).toEqual([
      'Submitted',
      'Contact',
      'Sub-brand',
      'Level',
      'Classification',
      'Tier',
      'Score',
      // Visually-hidden text on the trailing "view diagnostic" icon column —
      // present for screen readers, invisible on screen.
      'Actions',
    ]);
  });

  it('each row has a "View diagnostic" link that opens the detail page', async () => {
    renderPage();
    await screen.findByText('tmc');

    const viewLinks = screen.getAllByRole('link', { name: /View diagnostic #/i });
    expect(viewLinks.length).toBeGreaterThan(0);
    expect(viewLinks[0]).toHaveAttribute('href', expect.stringMatching(/^\/travel\/diagnostics\/\d+$/));
  });

  it('notifies when new diagnostic submissions appear after a refresh', async () => {
    installFetchMock({ list: { diagnostics: [DIAGNOSTICS_DEFAULT[0]], total: 1 } });
    renderPage();
    await screen.findByText('tmc');

    fetchApiMock.mockClear();
    installFetchMock({
      list: {
        diagnostics: [DIAGNOSTICS_DEFAULT[0], makeDiagnostic({ id: 999, subBrand: 'rfu' })],
        total: 2,
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Reload list/i }));

    await waitFor(() => {
      expect(notifyInfo).toHaveBeenCalledWith('1 new diagnostic submission');
    });
  });
});
describe('<Diagnostics /> — filter behaviour (camelCase + snake_case enum)', () => {
  it('selecting sub-brand "rfu" re-fetches with ?subBrand=rfu in the URL', async () => {
    renderPage();
    await screen.findByText('tmc');
    fetchApiMock.mockClear();
    installFetchMock({ list: { diagnostics: [DIAGNOSTICS_DEFAULT[1]] } });
    fireEvent.change(screen.getByLabelText(/Filter by sub-brand/i), {
      target: { value: 'rfu' },
    });
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' && u.includes('subBrand=rfu'),
      );
      expect(call).toBeTruthy();
    });
  });

  it('selecting classification "level_2" re-fetches with ?classification=level_2', async () => {
    renderPage();
    await screen.findByText('tmc');
    fetchApiMock.mockClear();
    installFetchMock({ list: { diagnostics: [DIAGNOSTICS_DEFAULT[2]] } });
    fireEvent.change(screen.getByLabelText(/Filter by classification/i), {
      target: { value: 'level_2' },
    });
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' && u.includes('classification=level_2'),
      );
      expect(call).toBeTruthy();
    });
  });

  it('clicking Reset filters re-fetches with the current filter values', async () => {
    renderPage();
    await screen.findByText('tmc');
    fetchApiMock.mockClear();
    installFetchMock();
    fireEvent.click(screen.getByRole('button', { name: /Reload list/i }));
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' && u.startsWith('/api/travel/diagnostics'),
      );
      expect(call).toBeTruthy();
    });
  });

  it('clicking Reset filters clears the applied filters and re-fetches', async () => {
    renderPage();
    await screen.findByText('tmc');

    fetchApiMock.mockClear();
    installFetchMock({ list: { diagnostics: [DIAGNOSTICS_DEFAULT[0]] } });

    fireEvent.change(screen.getByLabelText(/Filter by sub-brand/i), {
      target: { value: 'rfu' },
    });
    fireEvent.change(screen.getByLabelText(/Filter by classification/i), {
      target: { value: 'level_2' },
    });

    await waitFor(() => {
      const filteredCall = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' && u.includes('subBrand=rfu') && u.includes('classification=level_2'),
      );
      expect(filteredCall).toBeTruthy();
    });

    fetchApiMock.mockClear();
    installFetchMock();
    fireEvent.click(screen.getByRole('button', { name: /Reset filters/i }));

    await waitFor(() => {
      const resetCall = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' &&
        u.startsWith('/api/travel/diagnostics?') &&
        !u.includes('classification=level_2') &&
        !u.includes('subBrand=rfu'),
      );
      expect(resetCall).toBeTruthy();
    });
  });

  it('clicking Reset filters resets the active sort back to default', async () => {
    renderPage();
    await screen.findByText('tmc');
    const pager = await screen.findByTestId('diagnostics-pager');
    const pageSizeTrigger = within(pager).getByRole('button', { name: /Per page:/i });
    fireEvent.click(pageSizeTrigger);
    fireEvent.click(within(pager).getByRole('menuitem', { name: '10' }));
    fireEvent.click(screen.getByRole('button', { name: /Reset filters/i }));
    await waitFor(() => {
      expect(within(screen.getByTestId('diagnostics-pager')).getByRole('button', { name: /Per page:/i })).toHaveTextContent('20');
    });
  });

  it('setting a date range through the calendar re-fetches with date query params', async () => {
    renderPage();
    await screen.findByText('tmc');
    fetchApiMock.mockClear();
    installFetchMock();

    fireEvent.click(screen.getByRole('button', { name: /All time/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: /Select date range/i })).toBeInTheDocument();
    });

    const dayButtons = screen.getAllByRole('button', { name: /^\d+$/ });
    expect(dayButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(dayButtons[10]);
    fireEvent.click(dayButtons[15]);

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' && u.includes('fromDate=') && u.includes('toDate='),
      );
      expect(call).toBeTruthy();
    });
  });

  it('reads a date range from the URL and re-fetches with fromDate and toDate query params', async () => {
    renderPage(
      ADMIN_USER,
      ['/travel/diagnostics?fromDate=2026-06-17&toDate=2026-06-23'],
    );

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' &&
        u.includes('fromDate=2026-06-17') &&
        u.includes('toDate=2026-06-23'),
      );
      expect(call).toBeTruthy();
    });
  });
});

describe('<Diagnostics /> — admin bulk delete', () => {
  it('keeps selections from earlier pages when selecting all on another page', async () => {
    const firstPage = makeDiagnosticPage(20);
    const secondPage = makeDiagnosticPage(3).map((row, index) => ({ ...row, id: 1001 + index }));
    fetchApiMock.mockImplementation((url) => {
      if (typeof url === 'string' && url.startsWith('/api/travel/diagnostics?')) {
        const offset = Number(new URL(url, 'http://localhost').searchParams.get('offset'));
        return Promise.resolve({ diagnostics: offset === 20 ? secondPage : firstPage, total: 23 });
      }
      return Promise.resolve(null);
    });
    renderPage();

    await screen.findByLabelText('Open diagnostic #900');
    fireEvent.click(screen.getByRole('button', { name: /Select diagnostics/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all visible diagnostics' }));
    expect(screen.getByRole('button', { name: 'Delete selected diagnostics' })).toHaveTextContent('Delete selected (20)');

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByLabelText('Select diagnostic #1001');
    expect(screen.getByRole('button', { name: 'Delete selected diagnostics' })).toHaveTextContent('Delete selected (20)');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all visible diagnostics' }));
    expect(screen.getByRole('button', { name: 'Delete selected diagnostics' })).toHaveTextContent('Delete selected (23)');

    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    await screen.findByLabelText('Select diagnostic #900');
    expect(screen.getByRole('checkbox', { name: 'Select all visible diagnostics' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select diagnostic #900' })).toBeChecked();
  });

  it('renders selection controls for ADMIN users', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Select diagnostics/i }));
    expect(await screen.findByRole('button', { name: /Select all visible/i })).toBeInTheDocument();
  });

  it('hides selection controls for non-admin users', async () => {
    renderPage(REGULAR_USER);
    await screen.findByText('tmc');
    expect(screen.queryByLabelText(/Select all visible diagnostics/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete selected diagnostics/i })).toBeNull();
  });

  it('deletes selected diagnostics through the bulk endpoint and reloads the list', async () => {
    installFetchMock({
      bulkDelete: { deletedCount: 2, deletedIds: [701, 702] },
    });
    renderPage();
    await screen.findByText('tmc');

    fireEvent.click(screen.getByRole('button', { name: /Select diagnostics/i }));
    fireEvent.click(screen.getByLabelText(/Select diagnostic #701/i));
    fireEvent.click(screen.getByLabelText(/Select diagnostic #702/i));
    fireEvent.click(screen.getByRole('button', { name: /Delete selected diagnostics/i }));

    await waitFor(() => expect(notifyConfirm).toHaveBeenCalled());
    await waitFor(() => {
      const deleteCall = fetchApiMock.mock.calls.find(
        ([u, options]) =>
          u === '/api/travel/diagnostics/bulk' && options?.method === 'DELETE',
      );
      expect(deleteCall).toBeTruthy();
      expect(JSON.parse(deleteCall[1].body)).toEqual({ ids: [701, 702] });
    });
    await waitFor(() => {
      expect(notifySuccess).toHaveBeenCalledWith('Deleted 2 diagnostics.');
    });
  });
});

describe('<Diagnostics /> — pagination footer', () => {
  it('renders the wellness-style pager when total exceeds one page and requests the matching offset', async () => {
    installFetchMock({ list: { diagnostics: makeDiagnosticPage(51), total: 51, limit: 20, offset: 0 } });
    renderPage();

    const pager = await screen.findByTestId('diagnostics-pager');
    expect(pager.textContent).toContain('Showing');
    expect(pager.textContent).toContain('20');
    expect(pager.textContent).toContain('51');
    expect(pager.textContent).toContain('diagnostics');
    expect(screen.getByRole('button', { name: /Next page/i })).toBeInTheDocument();

    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^2$/ }));

    await waitFor(() => {
      const pageTwoCall = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' && u.includes('limit=20') && u.includes('offset=20'),
      );
      expect(pageTwoCall).toBeTruthy();
    });
  });

  it('changing page size via the pager resets back to page 1 and updates limit', async () => {
    installFetchMock({ list: { diagnostics: makeDiagnosticPage(51), total: 51, limit: 20, offset: 0 } });
    renderPage();

    const pager = await screen.findByTestId('diagnostics-pager');
    const pageSizeLabel = within(pager).getAllByText('20', { selector: 'span' })[0];
    fireEvent.click(pageSizeLabel.closest('button'));
    fireEvent.click(within(pager).getByRole('menuitem', { name: /Custom/i }));

    const input = screen.getByRole('spinbutton');
    fireEvent.change(input, { target: { value: '10' } });

    await waitFor(() => {
      const pageSizeCall = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' && u.includes('limit=10') && u.includes('offset=0'),
      );
      expect(pageSizeCall).toBeTruthy();
    });
  });
});

describe('<Diagnostics /> — row rendering (badges + scores + classification fallback)', () => {
  it('score column formats numeric scores via toFixed(2) and shows em-dash for null', async () => {
    renderPage();
    // tmc row score=1.5 → "1.50"
    const tmcRow = (await screen.findByText('tmc')).closest('tr');
    expect(within(tmcRow).getByText('1.50')).toBeInTheDocument();
    // rfu row score=7.0 → "7.00"
    const rfuRow = screen.getByText('rfu').closest('tr');
    expect(within(rfuRow).getByText('7.00')).toBeInTheDocument();
    // visasure row score=null → "—" (one of multiple em-dashes in that row).
    const visaRow = screen.getByText('visasure').closest('tr');
    expect(within(visaRow).getAllByText('—').length).toBeGreaterThanOrEqual(1);
  });

  it('classification column prefers classificationLabel, falls back to classification, then em-dash', async () => {
    renderPage();
    const tmcRow = (await screen.findByText('tmc')).closest('tr');
    expect(within(tmcRow).getByText('School-Trip Standard')).toBeInTheDocument();
    const rfuRow = screen.getByText('rfu').closest('tr');
    expect(within(rfuRow).getByText('Umrah Premium')).toBeInTheDocument();
    // visasure row has classificationLabel=null but classification='level_2' →
    // falls back to the raw classification identifier per SUT line 174.
    const visaRow = screen.getByText('visasure').closest('tr');
    expect(within(visaRow).getByText('level_2')).toBeInTheDocument();
  });

  it('shows the stored diagnostic level separately from its classification label', async () => {
    renderPage();
    const tmcRow = (await screen.findByText('tmc')).closest('tr');
    expect(within(tmcRow).getByText('Level 1')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Level' })).toBeInTheDocument();
  });

  it('tier badge renders via className tier-badge--<tier> for entry/primary/premium; bare tier-badge for null', async () => {
    renderPage();
    const tmcRow = (await screen.findByText('tmc')).closest('tr');
    const entryBadge = within(tmcRow).getByText('entry');
    expect(entryBadge.className).toContain('tier-badge');
    expect(entryBadge.className).toContain('tier-badge--entry');

    const rfuRow = screen.getByText('rfu').closest('tr');
    const premiumBadge = within(rfuRow).getByText('premium');
    expect(premiumBadge.className).toContain('tier-badge');
    expect(premiumBadge.className).toContain('tier-badge--premium');

    // visasure row: recommendedTier=null → tierClass falls through to bare
    // "tier-badge" (SUT line 158); text content is "—".
    const visaRow = screen.getByText('visasure').closest('tr');
    const tierSpans = visaRow.querySelectorAll('span.tier-badge');
    expect(tierSpans.length).toBe(1);
    expect(tierSpans[0].className).toBe('tier-badge');
    expect(tierSpans[0].textContent).toBe('—');
  });

  it('contact column shows #<id> when contactId present but no contact object, em-dash when absent', async () => {
    renderPage();
    const tmcRow = (await screen.findByText('tmc')).closest('tr');
    expect(within(tmcRow).getByText('#5001')).toBeInTheDocument();
    const rfuRow = screen.getByText('rfu').closest('tr');
    expect(within(rfuRow).getByText('#5002')).toBeInTheDocument();
    // visasure contactId=null → em-dash in the contact cell (one of several).
    const visaRow = screen.getByText('visasure').closest('tr');
    expect(within(visaRow).getAllByText('—').length).toBeGreaterThanOrEqual(1);
  });

  it('contact column shows the customer NAME when the row carries an enriched contact object', async () => {
    installFetchMock({
      list: {
        diagnostics: [
          makeDiagnostic({
            id: 711,
            subBrand: 'tmc',
            contactId: 5001,
            contact: { id: 5001, name: 'Asha Verma', email: 'asha@x.com', phone: '999' },
          }),
        ],
      },
    });
    renderPage();
    const row = (await screen.findByText('tmc')).closest('tr');
    expect(within(row).getByText('Asha Verma')).toBeInTheDocument();
    // The email renders as the secondary sub-line, not the bare #id.
    expect(within(row).getByText('asha@x.com')).toBeInTheDocument();
    expect(within(row).queryByText('#5001')).toBeNull();
  });

  it('contact column falls back to email when contact has email but no name', async () => {
    installFetchMock({
      list: {
        diagnostics: [
          makeDiagnostic({
            id: 712,
            subBrand: 'rfu',
            contactId: 5002,
            contact: { id: 5002, name: null, email: 'noname@x.com', phone: null },
          }),
        ],
      },
    });
    renderPage();
    const row = (await screen.findByText('rfu')).closest('tr');
    expect(within(row).getByText('noname@x.com')).toBeInTheDocument();
  });

  it('contact column links to the travel lead detail page when contactId is present', async () => {
    installFetchMock({
      list: {
        diagnostics: [
          makeDiagnostic({
            id: 713,
            subBrand: 'tmc',
            contactId: 5003,
            contact: { id: 5003, name: 'Ravi Kumar', email: 'ravi@x.com', phone: null },
          }),
        ],
      },
    });
    renderPage();
    const link = await screen.findByRole('link', { name: /Open travel lead #5003/i });
    expect(link.getAttribute('href')).toBe('/travel/leads/5003');
    expect(within(link).getByText('Ravi Kumar')).toBeInTheDocument();
    expect(within(link).getByText('ravi@x.com')).toBeInTheDocument();
  });
});

describe('<Diagnostics /> — navigation (created-at cell → /travel/diagnostics/:id)', () => {
  it('each row\'s created-at link targets /travel/diagnostics/<id>', async () => {
    renderPage();
    await screen.findByText('tmc');
    const link701 = screen.getByRole('link', { name: /Open diagnostic #701/i });
    const link702 = screen.getByRole('link', { name: /Open diagnostic #702/i });
    const link703 = screen.getByRole('link', { name: /Open diagnostic #703/i });
    expect(link701.getAttribute('href')).toBe('/travel/diagnostics/701');
    expect(link702.getAttribute('href')).toBe('/travel/diagnostics/702');
    expect(link703.getAttribute('href')).toBe('/travel/diagnostics/703');
  });
});



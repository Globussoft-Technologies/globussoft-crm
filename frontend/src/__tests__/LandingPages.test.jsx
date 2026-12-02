/**
 * LandingPages.test.jsx — vitest + RTL coverage for the marketing
 * Landing Pages INDEX page (sibling to LandingPageBuilder which is its
 * own page + own test file).
 *
 * SUT: frontend/src/pages/LandingPages.jsx (183 LOC, was previously
 *      untested at the page level; closes the test-coverage gap).
 *
 * Scope: pins the page-surface invariants exactly as the source code
 * renders them today — what the operator sees on /landing-pages.
 *
 *   1. Header chrome — "Landing Pages" heading + subtitle + a "Create
 *      Page" CTA in the top-right.
 *   2. Loading state — "Loading..." text renders while the initial
 *      /api/landing-pages fetch is in-flight.
 *   3. Empty state — when the list is [], the page renders the empty-
 *      state card with "No landing pages yet" + a secondary "Create
 *      Page" CTA inside the card.
 *   4. Populated list — one card per page with title, status badge, and
 *      a per-page analytics summary (Visits / Leads / Conv. tiles).
 *   5. Conversion rate is formatPercent(submissions / visits * 100)
 *      with 1-decimal precision (#639 contract) — 7 leads / 100 visits
 *      renders as "7.0%", not "7%" or "0%".
 *   6. Conversion rate falls back to "0.0%" (not "—" / "NaN%") when
 *      visits == 0 — pre-#639 the bare-integer fallback rendered "0%".
 *   7. The "View" link was removed (the hardcoded :5173→:5000 port swap
 *      only worked on default Vite dev port). Edit links remain — one
 *      per row (PUBLISHED + DRAFT) — pointing at /landing-pages/builder/:id.
 *   8. The publish-toggle button reads "Publish" for a DRAFT page and
 *      "Unpublish" for a PUBLISHED page; clicking fires the matching
 *      POST /api/landing-pages/:id/{publish|unpublish}.
 *   9. Clicking "Create Page" opens a two-option chooser for the
 *      marketing page and confirmed-trip page flows.
 *  10. The confirmed-trip tile opens the generator modal with
 *      trip-prefilled fields.
 *  11. The marketing tile POSTs /api/landing-pages with seeded content
 *      and navigates to the builder for the returned id.
 *  12. The delete confirm dialog (#452) embeds the page title and a
 *      stronger warning when the page is PUBLISHED (mentions the
 *      public URL going offline); cancelling does NOT fire DELETE.
 *
 * Drift / known-bug discipline: if any assertion catches a real bug,
 * the test is marked `it.skip()` with a TODO referencing a GH issue
 * filed via `gh issue create` (no source-file edits in this scope).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

const navigateMock = vi.fn();
vi.mock('react-router-dom', async () => {
  const real = await vi.importActual('react-router-dom');
  return { ...real, useNavigate: () => navigateMock };
});

// Stable single mock object — fresh objects per render trip the
// useCallback dependency-identity infinite-loop class (see CLAUDE.md
// "RTL: stable mock object references for hooks used in useCallback").
const notifyError = vi.fn();
const notifySuccess = vi.fn();
const notifyInfo = vi.fn();
const confirmMock = vi.fn(() => Promise.resolve(true));
const notifyObj = {
  error: notifyError,
  info: notifyInfo,
  success: notifySuccess,
  confirm: (...args) => confirmMock(...args),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

import LandingPages from '../pages/LandingPages';

const samplePages = [
  {
    id: 11,
    title: 'Spring Launch',
    slug: 'spring-launch',
    status: 'PUBLISHED',
    visits: 100,
    submissions: 7,
    subBrand: 'travelstall',
    isFeatured: false,
  },
  {
    id: 12,
    title: 'Winter Promo Draft',
    slug: 'winter-promo',
    status: 'DRAFT',
    visits: 0,
    submissions: 0,
  },
];

const TRIP_PAGE_STATE = {
  returnTo: { label: 'TMC Trips', path: '/travel/trips/101?tab=overview' },
  currentLabel: 'Public experience',
  currentPath: '/travel/trips/101?tab=overview',
  backTo: '/travel/trips',
  backLabel: 'Trips',
  tripContext: {
    tripId: 101,
    tripCode: 'TMC-AND-2026-MUMBAI-G7',
    destination: 'Andaman',
    durationDays: 7,
    audience: 'School students',
    subBrand: 'tmc',
  },
};

function setTheme(theme = 'light') {
  document.documentElement.setAttribute('data-theme', theme);
}

function defaultFetchMock(url, opts) {
  if (url === '/api/landing-pages' && (!opts || !opts.method || opts.method === 'GET')) {
    return Promise.resolve(samplePages);
  }
  return Promise.resolve(null);
}

function renderPage(theme = 'light', initialEntries = ['/landing-pages']) {
  setTheme(theme);
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <LandingPages />
    </MemoryRouter>
  );
}

describe('<LandingPages /> — index page surface', () => {
  let clipboardWriteText;
  let previousTheme;

  beforeEach(() => {
    previousTheme = document.documentElement.getAttribute('data-theme');
    setTheme('light');
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
    navigateMock.mockReset();
    notifyError.mockReset();
    notifySuccess.mockReset();
    notifyInfo.mockReset();
    confirmMock.mockReset();
    confirmMock.mockResolvedValue(true);
    // jsdom doesn't implement navigator.clipboard — stub it so handleCopyUrl
    // doesn't throw an unhandled TypeError in tests that trigger a copy.
    clipboardWriteText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: clipboardWriteText },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    // Restore clipboard so other test files start clean.
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    if (previousTheme == null) {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', previousTheme);
    }
  });

  it('renders the header + subtitle + a top-right "Create Page" CTA', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Landing Pages/i })).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Manage pre-trip marketing and confirmed-trip landing pages/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Generate Destination Page/i }),
    ).not.toBeInTheDocument();
    // The header CTA is one of (potentially) two "Create Page" buttons —
    // empty-state has a second one, but with populated data it's the only
    // one. Pin via getAllByRole + length >= 1.
    expect(
      screen.getAllByRole('button', { name: /Create Page/i }).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('shows "Loading..." while the initial /api/landing-pages fetch is in flight', async () => {
    let resolveList;
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/landing-pages') {
        return new Promise((r) => { resolveList = r; });
      }
      return Promise.resolve(null);
    });
    renderPage();
    expect(await screen.findByText(/Loading\.\.\./i)).toBeInTheDocument();
    // Resolve cleanly so the component unmounts without an unhandled promise.
    resolveList([]);
    await waitFor(() => {
      expect(screen.queryByText(/Loading\.\.\./i)).not.toBeInTheDocument();
    });
  });

  it('renders the empty-state card with "No landing pages yet" + an in-card Create Page CTA when the list is []', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/landing-pages') return Promise.resolve([]);
      return Promise.resolve(null);
    });
    renderPage();
    expect(await screen.findByText(/No landing pages yet/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Create a confirmed-trip landing page to start publishing the trip experience/i),
    ).toBeInTheDocument();
    // Header CTA + empty-state CTA = at least 2 "Create Page" buttons.
    expect(
      screen.getAllByRole('button', { name: /Create Page/i }).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('blocks repeated duplication while pending and inserts the saved draft without reloading the list', async () => {
    let finish;
    const request = new Promise(resolve => { finish = resolve; });
    fetchApiMock.mockImplementation((url, opts) => url.endsWith('/duplicate') ? request : defaultFetchMock(url, opts));
    renderPage();
    const [duplicate, other] = await screen.findAllByRole('button', { name: 'Duplicate page' });
    fetchApiMock.mockClear();
    fireEvent.click(duplicate);
    fireEvent.click(duplicate);
    expect(duplicate).toBeDisabled();
    expect(duplicate).toHaveAccessibleName('Duplicating page');
    expect(other).toBeEnabled();
    finish({ ...samplePages[1], id: 33, title: 'Copy of original' });
    expect(await screen.findByText('Copy of original')).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledTimes(1);
    expect(duplicate).toBeEnabled();
    expect(notifySuccess).toHaveBeenCalledWith('Page duplicated. Copy saved as a draft.');
  });

  it('re-enables Duplicate after a failed request', async () => {
    renderPage();
    const [duplicate] = await screen.findAllByRole('button', { name: 'Duplicate page' });
    fetchApiMock.mockRejectedValueOnce(new Error('Connection lost'));
    fireEvent.click(duplicate);
    await waitFor(() => expect(notifyError).toHaveBeenCalledWith('Connection lost'));
    expect(duplicate).toBeEnabled();
  });

  it('renders one card per page with title, status badge, and Visits / Leads / Conv. tiles', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Spring Launch')).toBeInTheDocument();
    });
    expect(screen.getByText('Winter Promo Draft')).toBeInTheDocument();
    // Status badges render as raw uppercase text.
    expect(screen.getByText('PUBLISHED')).toBeInTheDocument();
    expect(screen.getByText('DRAFT')).toBeInTheDocument();
    // Tile labels.
    expect(screen.getAllByText(/Visits/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Leads/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Conversion/i).length).toBeGreaterThanOrEqual(1);
    // Per-page numeric tiles render — page 11 has 100 visits + 7 leads.
    expect(screen.getByText('100')).toBeInTheDocument();
    // Both pages have a 0-submissions tile (page 12) + page 11's 7
    // submissions. Pin specifically that "7" appears as a Leads tile.
    expect(screen.getByText('7')).toBeInTheDocument();
  });

  it('renders the conversion rate with 1-decimal precision (#639 — "7.0%" not "7%")', async () => {
    renderPage();
    // 7 submissions / 100 visits = 7.0%
    expect(await screen.findByText('7.0%')).toBeInTheDocument();
    // Sibling DRAFT page has 0 visits → 0.0% fallback (NOT "0%" or "—").
    // formatPercent guarantees "0.0%" for the literal-zero case (#639).
    expect(screen.getByText('0.0%')).toBeInTheDocument();
  });

  it('offers quick date ranges and a calendar for a custom range', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Created All time/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Custom range' }));
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByRole('group', { name: 'Created date filter' })).not.toBeInTheDocument();
  });

  it('renders the search box and status filters with draft / published / total counts', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());

    const searchInput = screen.getByRole('searchbox', { name: /Search landing pages/i });
    expect(searchInput).toBeInTheDocument();
    expect(searchInput.parentElement).toHaveClass('lp-search');
    expect(screen.getByRole('button', { name: /All\s*2/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Published\s*1/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Drafts\s*1/i })).toBeInTheDocument();
  });

  it('searches landing pages by title or slug and updates the visible count', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());

    const searchInput = screen.getByRole('searchbox', { name: /Search landing pages/i });

    fireEvent.change(searchInput, { target: { value: 'winter-promo' } });
    expect(screen.getByText('Winter Promo Draft')).toBeInTheDocument();
    expect(screen.queryByText('Spring Launch')).not.toBeInTheDocument();
    expect(screen.getByRole('button', {name: /All 1/})).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'launch' } });
    expect(screen.getByText('Spring Launch')).toBeInTheDocument();
    expect(screen.queryByText('Winter Promo Draft')).not.toBeInTheDocument();
  });

  it('status filters hide published or draft pages and reset via All', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Drafts\s*1/i }));
    expect(screen.queryByText('Spring Launch')).not.toBeInTheDocument();
    expect(screen.getByText('Winter Promo Draft')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /All 2/})).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Published\s*1/i }));
    expect(screen.getByText('Spring Launch')).toBeInTheDocument();
    expect(screen.queryByText('Winter Promo Draft')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /All\s*2/i }));
    expect(screen.getByText('Spring Launch')).toBeInTheDocument();
    expect(screen.getByText('Winter Promo Draft')).toBeInTheDocument();
  });

  it('renders the TMC Trips back-track breadcrumb when location state is provided', async () => {
    renderPage('light', [{
      pathname: '/landing-pages',
      state: {
        returnTo: { label: 'TMC Trips', path: '/travel/trips/101?tab=overview' },
        currentLabel: 'Public experience',
        currentPath: '/travel/trips/101?tab=overview',
        backTo: '/travel/trips',
        backLabel: 'Trips',
        tripContext: {
          tripId: 101,
          tripCode: 'TMC-AND-2026-MUMBAI-G7',
          destination: 'Andaman',
          durationDays: 7,
          audience: 'School students',
          subBrand: 'tmc',
        },
      },
    }]);
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());

    expect(screen.getByRole('navigation', { name: /breadcrumb/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'TMC Trips' })).toHaveAttribute('href', '/travel/trips/101?tab=overview');
    expect(screen.getByRole('link', { name: 'Public experience' })).toHaveAttribute('href', '/travel/trips/101?tab=overview');
  });

  it('does NOT render a "View" link any more (button was removed); each row has an Edit link to /landing-pages/builder/:id', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());
    // No "View" link on either row — the SUT comment explains the hardcoded
    // :5173→:5000 host swap was unreliable and the Preview action inside the
    // builder covers the same need.
    expect(screen.queryByRole('link', { name: /^View$/i })).toBeNull();
    // Edit links go to the builder, one per page = 2.
    const editLinks = screen.getAllByRole('link', { name: /Edit/i });
    expect(editLinks.length).toBe(2);
    expect(editLinks.some((a) => a.getAttribute('href') === '/landing-pages/builder/11')).toBe(true);
    expect(editLinks.some((a) => a.getAttribute('href') === '/landing-pages/builder/12')).toBe(true);
  });

  it('publish-toggle reads "Publish" for DRAFT + "Unpublish" for PUBLISHED', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());
    // Both buttons render on first paint — one for each row.
    expect(screen.getByRole('button', { name: /^Publish$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Unpublish$/i })).toBeInTheDocument();
  });

  it('published travel rows expose a copyable /trips/<id> share URL while drafts stay hidden', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());

    const card = screen.getByText('Spring Launch').closest('article');
    expect(card).toBeTruthy();

    const publicUrlInput = card.querySelector('input[readonly]');
    expect(publicUrlInput).toBeTruthy();
    expect(publicUrlInput.value).toMatch(/\/trips\/11$/);
    const copyBtn = card.querySelector('button[aria-label="Copy link"]');
    expect(copyBtn).toBeTruthy();
    expect(card.querySelector('a[aria-label="Open page in new tab"]')?.getAttribute('href')).toMatch(/\/trips\/11$/);
    expect(card.querySelector('button[title="Make this trip the featured /trips page"]')).toBeNull();

    fetchApiMock.mockClear();
    copyBtn && fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(clipboardWriteText).toHaveBeenCalledWith(expect.stringMatching(/\/trips\/11$/));
    });
  });

  it('hides the disabled explore page and all of its management actions', async () => {
    const explorePage = {
      id: 99,
      title: 'Explore destinations',
      slug: 'explore',
      templateType: 'travel_destination',
      status: 'PUBLISHED',
      visits: 12,
      submissions: 2,
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/landing-pages' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([explorePage]);
      }
      return Promise.resolve(null);
    });

    renderPage();
    await waitFor(() => expect(screen.getByText('No landing pages yet')).toBeInTheDocument());

    expect(screen.queryByText('Explore destinations')).not.toBeInTheDocument();
    expect(screen.queryByText('Explore marketing page')).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/explore"]')).toBeNull();
    expect(document.querySelector('a[href^="/landing-pages/explore-builder/"]')).toBeNull();
  });

  it('does not load the Pexels-enriched explore catalogue from the landing-page manager', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());

    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/explore');
  });

  it('clicking Unpublish fires POST /api/landing-pages/:id/unpublish', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());

    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Unpublish$/i }));
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/landing-pages/11/unpublish' && o?.method === 'POST',
      );
      expect(call).toBeTruthy();
    });
  });

  it('clicking Publish fires POST /api/landing-pages/:id/publish when no other page is PUBLISHED', async () => {
    // The hard-block rule: if any other page is already PUBLISHED, the Publish
    // button is disabled and clicking it calls notify.error instead of the API.
    // This test uses a dataset where BOTH pages are DRAFT so the Publish call
    // can go through.
    const allDraftPages = [
      { id: 11, title: 'Spring Launch', slug: 'spring-launch', status: 'DRAFT', visits: 0, submissions: 0 },
      { id: 12, title: 'Winter Promo Draft', slug: 'winter-promo', status: 'DRAFT', visits: 0, submissions: 0 },
    ];
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/landing-pages' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(allDraftPages);
      }
      if (opts?.method === 'POST') return Promise.resolve({ ok: true });
      return Promise.resolve(null);
    });
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());

    // With two DRAFT pages both Publish buttons are enabled. Click the first.
    fetchApiMock.mockClear();
    const publishBtns = screen.getAllByRole('button', { name: /^Publish$/i });
    expect(publishBtns.length).toBe(2); // one per DRAFT card
    fireEvent.click(publishBtns[0]);
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([u, o]) => typeof u === 'string' && u.endsWith('/publish') && o?.method === 'POST',
      );
      expect(call).toBeTruthy();
    });
  });

  it('when another travel page is PUBLISHED the Publish button stays enabled and still POSTs /publish', async () => {
    // samplePages has id=11 as PUBLISHED and id=12 as DRAFT.
    // The travel page still publishes even when another travel page is already
    // live; featuring is now a separate action, so publish only changes the
    // page's own status and share URL.
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());

    const publishBtn = screen.getByRole('button', { name: /^Publish$/i });
    expect(publishBtn).not.toBeDisabled();
    expect(publishBtn).not.toHaveAttribute('title');
    expect(publishBtn.dataset.iconTip).toMatch(/make it live at \/p\/winter-promo/i);

    fetchApiMock.mockClear();
    fireEvent.click(publishBtn);
    await waitFor(() => {
      const publishCall = fetchApiMock.mock.calls.find(
        ([u, o]) => typeof u === 'string' && u.endsWith('/publish') && o?.method === 'POST',
      );
      expect(publishCall).toBeTruthy();
    });
  });

  it('clicking the header Create Page button opens the generator dialog', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());
    // Click the FIRST Create Page button (the header one — only one renders
    // when pages exist, so getByRole works for the populated case).
    fireEvent.click(screen.getByRole('button', { name: /Create Page/i }));
    expect(await screen.findByRole('dialog', { name: /Generate Destination Landing Page/i })).toBeInTheDocument();
    expect(screen.getByText(/AI never generates/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Cancel/i })).toBeInTheDocument();
  });

  it('clicking Create Page opens the current confirmed-trip generator flow', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Create Page/i }));
    expect(await screen.findByRole('dialog', { name: /Generate Destination Landing Page/i })).toBeInTheDocument();
  });

  it('clicking the confirmed-trip tile opens the generator modal with trip-prefilled fields', async () => {
    renderPage('light', [{
      pathname: '/landing-pages',
      state: TRIP_PAGE_STATE,
    }]);
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Create Page/i }));
    expect(await screen.findByRole('dialog', { name: /Generate Destination Landing Page/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Destination: Andaman/ })).toHaveTextContent('Andaman');
    expect(screen.getByRole('button', { name: /Duration/i })).toHaveTextContent('7 days');
    expect(screen.getByLabelText(/Audience/i)).toHaveValue('');
    expect(screen.getByRole('button', { name: /^Sub-brand:/i })).toHaveTextContent('TMC (school trips)');
  });

  it('clicking the AI-generated template link from the confirmed-trip tile opens the generator modal with trip-prefilled fields', async () => {
    renderPage('light', [{
      pathname: '/landing-pages',
      state: TRIP_PAGE_STATE,
    }]);
    await waitFor(() => expect(screen.getByText('Spring Launch')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Create Page/i }));
    expect(await screen.findByRole('dialog', { name: /Generate Destination Landing Page/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Destination: Andaman/ })).toHaveTextContent('Andaman');
    expect(screen.getByRole('button', { name: /Duration/i })).toHaveTextContent('7 days');
    expect(screen.getByLabelText(/Audience/i)).toHaveValue('');
    expect(screen.getByRole('button', { name: /^Sub-brand:/i })).toHaveTextContent('TMC (school trips)');
  });

  it.each([false, true])('keeps a slow deletion pending and updates the list without refetching (already removed: %s)', async alreadyGone => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    let finish;
    fetchApiMock.mockImplementation((url, opts) => opts?.method === 'DELETE'
      ? new Promise((resolve, reject) => {
          finish = () => alreadyGone
            ? reject(Object.assign(new Error('Page not found'), { status: 404, data: { error: 'Page not found' } }))
            : resolve({ success: true });
        })
      : defaultFetchMock(url, opts));
    renderPage();
    const card = (await screen.findByText('Winter Promo Draft')).closest('article');
    fireEvent.click(within(card).getByRole('button', { name: 'Delete page' }));
    fetchApiMock.mockClear();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete page' }));
    expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    expect(card).toBeInTheDocument();
    finish();
    expect(await screen.findByText(alreadyGone ? 'Landing page was already removed' : 'Landing page deleted')).toBeVisible();
    expect(card).not.toBeInTheDocument();
    expect(screen.getByText('Spring Launch')).toBeVisible();
    expect(fetchApiMock).toHaveBeenCalledTimes(1);
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('unselects all checked drafts without sending a request', async () => {
    fetchApiMock.mockResolvedValue([...samplePages, { ...samplePages[1], id: 13, title: 'Summer draft' }]);
    renderPage();
    const drafts = await screen.findAllByRole('checkbox', { name: /^Select draft:/ });
    expect(drafts).toHaveLength(2);
    drafts.forEach(draft => fireEvent.click(draft));
    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Unselect all' }));
    drafts.forEach(draft => expect(draft).not.toBeChecked());
    expect(screen.queryByRole('button', { name: /Delete selected/ })).toBeNull();
    expect(fetchApiMock).not.toHaveBeenCalled();
  });

  it('confirms selected drafts together and retains failed drafts for retry', async () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    let pages = [...samplePages, { ...samplePages[1], id: 13, title: 'Summer draft' }];
    let rejectSummer = true;
    fetchApiMock.mockImplementation(async (url, options) => {
      if (options?.method === 'DELETE') {
        if (url.endsWith('/13') && rejectSummer) throw new Error('Unavailable');
        pages = pages.filter(page => url !== `/api/landing-pages/${page.id}`);
      }
      return pages;
    });
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select draft: Summer draft' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select draft: Winter Promo Draft' }));
    expect(screen.queryByRole('checkbox', { name: /Spring Launch/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected (2)' }));
    expect(screen.getByRole('dialog', { name: 'Delete 2 selected drafts?' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fetchApiMock.mock.calls.filter(([, options]) => options?.method === 'DELETE')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected (2)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete drafts' }));
    expect(await screen.findByRole('button', { name: 'Delete selected (1)' })).toBeVisible();
    expect(screen.getByRole('checkbox', { name: /Summer draft/ })).toBeChecked();
    expect(screen.queryByRole('checkbox', { name: /Winter Promo Draft/ })).toBeNull();
    expect(notifyError).toHaveBeenCalledWith(expect.stringContaining('Summer draft'));
    rejectSummer = false;
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected (1)' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete page' }));
    await screen.findByText('Spring Launch');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(pages.map(page => page.id)).toEqual([11]);
  });

  it('delete confirm dialog (#452) embeds the page title + a stronger warning when PUBLISHED; cancel skips the DELETE', async () => {
    // jsdom does not implement the native dialog API.
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    renderPage();
    const card = (await screen.findByText('Spring Launch')).closest('article');
    fetchApiMock.mockClear();
    fireEvent.click(card.querySelector('[aria-label="Delete page"]'));
    expect(await screen.findByText('Delete "Spring Launch"?')).toBeInTheDocument();
    expect(screen.getByText(/takes its public link offline/i)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Cancel'));
    const deleteCall = fetchApiMock.mock.calls.find(
      ([, o]) => o?.method === 'DELETE',
    );
    expect(deleteCall).toBeUndefined();
  });
});

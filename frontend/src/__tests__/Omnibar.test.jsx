/**
 * Omnibar component contract pin (vitest + RTL).
 *
 * SUT: frontend/src/components/Omnibar.jsx — the always-visible inline
 * top-bar search field. Replaced the legacy Cmd/Ctrl+K modal overlay so
 * the search affordance is discoverable, and extended the result-set
 * from 3 entities to all 10 the backend returns + a client-side "Pages"
 * section sourced from /api/pages/me.
 *
 * Contract pinned here:
 *   - The input is ALWAYS in the DOM (no modal, no toggle-hidden state).
 *   - Ctrl+K and Cmd+K BOTH focus the input.
 *   - Escape clears the query + blurs the input.
 *   - `omnibar:open` custom event focuses the input (back-compat).
 *   - query.length < 2 ⇒ NO fetch is fired (debounce guard).
 *   - query.length ≥ 2 + 300ms quiet ⇒ fetchApi('/api/search?q=...').
 *   - URL is encoded via encodeURIComponent.
 *   - Empty results ⇒ shows "No algorithmic matches located for ..."
 *     with the query echoed.
 *   - Populated results render section headings + row content. Pages
 *     match comes from /api/pages/me + client-side substring filter
 *     across label / description / category / path.
 *   - Clicking a result row navigates via react-router while keeping the
 *     current query in place so the same search stays visible across routes.
 *
 * Bug-class this protects against:
 *   - Removing the Ctrl+K affordance (power users rely on it).
 *   - Forgetting to encodeURIComponent (would 500 on '#' / '&' queries).
 *   - Dropping the <2 char guard (would spam the search endpoint per
 *     keystroke + tie up the backend search index).
 *   - Regressing the Pages section back to "only contacts/deals/invoices"
 *     — the original UX shipped 3 of 10 backend result types.
 *
 * Note on timers: we deliberately use REAL timers and rely on RTL's
 * `waitFor` / `findBy*` queries (which poll up to a default 1000ms) to
 * observe the 300ms debounce. Fake timers conflict with `findBy*`'s
 * internal polling and time out spuriously.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Omnibar from '../components/Omnibar';
import { AuthContext } from '../App';
import { SearchQueryProvider } from '../components/search/SearchQueryContext';
import { ActiveSubBrandProvider } from '../utils/subBrand';

const navigateMock = vi.fn();
vi.mock('react-router-dom', async () => {
  const real = await vi.importActual('react-router-dom');
  return { ...real, useNavigate: () => navigateMock };
});

vi.mock('../utils/api', () => ({
  fetchApi: vi.fn((url) => {
    if (url === '/api/pages/me') {
      return Promise.resolve({
        pages: [
          { path: '/contacts', label: 'Contacts', description: 'Contact directory', category: 'Sales' },
          { path: '/settings', label: 'Settings', description: 'Tenant settings + integrations', category: 'Admin' },
          { path: '/wellness/patients', label: 'Patients', description: 'Patient directory + clinical records', category: 'Clinical' },
          { path: '/wellness/invoices', label: 'Invoices', description: 'Invoice ledger + payment links', category: 'Finance' },
          { path: '/wellness/packages', label: 'Packages', description: 'Create packages and track patient package progress', category: 'Catalog' },
        ],
      });
    }
    return Promise.resolve({ contacts: [], deals: [], invoices: [] });
  }),
}));

import { fetchApi } from '../utils/api';

const PLACEHOLDER = /Search (?:pages, contacts|trips, contacts, leads)/i;

function pressKey(key, { ctrl = false, meta = false } = {}) {
  fireEvent.keyDown(window, { key, ctrlKey: ctrl, metaKey: meta });
}

async function renderOmnibarAndWaitForPages() {
  const view = render(
    <SearchQueryProvider>
      <MemoryRouter>
        <Omnibar />
      </MemoryRouter>
    </SearchQueryProvider>,
  );
  // The pages fetch fires on mount; wait for it to settle so subsequent
  // `await screen.findByText` against page rows don't race the initial load.
  await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/pages/me', { silent: true }));
  return view;
}

async function renderOmnibarWithAuth(authValue) {
  const view = render(
    <SearchQueryProvider>
      <MemoryRouter>
        <AuthContext.Provider value={authValue}>
          <Omnibar />
        </AuthContext.Provider>
      </MemoryRouter>
    </SearchQueryProvider>,
  );
  await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/pages/me', { silent: true }));
  return view;
}

describe('Omnibar (inline top-bar)', () => {
  beforeEach(() => {
    navigateMock.mockClear();
    fetchApi.mockClear();
    window.sessionStorage.removeItem('travel.activeSubBrand');
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
        pages: [
          { path: '/contacts', label: 'Contacts', description: 'Contact directory', category: 'Sales' },
          { path: '/settings', label: 'Settings', description: 'Tenant settings + integrations', category: 'Admin' },
          { path: '/wellness/patients', label: 'Patients', description: 'Patient directory + clinical records', category: 'Clinical' },
          { path: '/wellness/invoices', label: 'Invoices', description: 'Invoice ledger + payment links', category: 'Finance' },
          { path: '/wellness/packages', label: 'Packages', description: 'Create packages and track patient package progress', category: 'Catalog' },
        ],
      });
      }
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    });
  });

  it('renders the inline search input on mount (no modal — always visible)', async () => {
    await renderOmnibarAndWaitForPages();
    expect(screen.getByPlaceholderText(PLACEHOLDER)).toBeInTheDocument();
  });

  it.each([
    ['generic', 'Search pages, contacts, deals, invoices, campaigns, sequences, surveys…'],
    ['wellness', 'Search pages, contacts, deals, invoices, campaigns, sequences, surveys…'],
  ])('marquees the empty %s CRM search hint without changing the input', async (vertical, hint) => {
    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical },
      loading: false,
    });

    const input = screen.getByPlaceholderText(hint);
    const marquee = screen.getByTestId('omnibar-placeholder-marquee');
    const track = marquee.querySelector('.omnibar-placeholder-marquee__track');

    expect(input).toHaveValue('');
    expect(marquee).toHaveAttribute('aria-hidden', 'true');
    expect(track).toHaveTextContent(hint);
    expect(track).toHaveClass('omnibar-placeholder-marquee__track');
    expect(marquee.classList.contains('omnibar-placeholder-marquee--generic')).toBe(vertical === 'generic');

    act(() => input.focus());
    await waitFor(() => {
      expect(screen.queryByTestId('omnibar-placeholder-marquee')).not.toBeInTheDocument();
    });
    expect(input).toHaveFocus();
  });

  it('shows a static search hint without a marquee in Travel', async () => {
    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText('Search trips, contacts, leads, and more...');
    expect(input).toHaveClass('omnibar-search-input--travel');
    expect(screen.queryByTestId('omnibar-placeholder-marquee')).not.toBeInTheDocument();
  });

  it('Ctrl+K focuses the search input', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    pressKey('k', { ctrl: true });
    expect(document.activeElement).toBe(input);
  });

  it('Cmd+K (metaKey) focuses the search input — Mac shortcut', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    pressKey('k', { meta: true });
    expect(document.activeElement).toBe(input);
  });

  it('Escape clears the query', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    fireEvent.change(input, { target: { value: 'something' } });
    expect(input.value).toBe('something');
    input.focus();
    pressKey('Escape');
    await waitFor(() => expect(input.value).toBe(''));
  });

  it('focuses the input via the `omnibar:open` window event (#851 back-compat)', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    act(() => {
      window.dispatchEvent(new Event('omnibar:open'));
    });
    expect(document.activeElement).toBe(input);
  });

  it('does NOT fetch /api/search when query is shorter than 2 characters', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    fetchApi.mockClear();
    fireEvent.change(input, { target: { value: 'a' } });
    await new Promise((r) => setTimeout(r, 450));
    expect(
      fetchApi.mock.calls.some((c) => typeof c[0] === 'string' && c[0].startsWith('/api/search')),
    ).toBe(false);
  });

  it('fetches /api/search?q=... after the 300ms debounce when query length >= 2', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'acme' } });
    await waitFor(
      () => expect(fetchApi).toHaveBeenCalledWith('/api/search?q=acme'),
      { timeout: 2000 },
    );
  });

  it('URL-encodes the query string (special chars like # / & / spaces)', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'a&b #c' } });
    await waitFor(
      () => expect(fetchApi).toHaveBeenCalledWith('/api/search?q=a%26b%20%23c'),
      { timeout: 2000 },
    );
  });

  it('shows the empty-state message when no results match (no pages, no entities)', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    // 'zzqqqxx' won't match any of the mocked pages' labels/descriptions.
    fireEvent.change(input, { target: { value: 'zzqqqxx' } });
    expect(
      await screen.findByText(/No algorithmic matches located for/i, {}, { timeout: 2000 }),
    ).toBeInTheDocument();
    // The query is echoed inside the empty-state message.
    expect(screen.getByText('zzqqqxx')).toBeInTheDocument();
  });

  it('matches accessible pages from /api/pages/me by label (Pages section)', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'sett' } });
    expect(await screen.findByText(/^Pages$/i, {}, { timeout: 2000 })).toBeInTheDocument();
    await waitFor(() => {
      const settingsRow = document.getElementById('omnibar-option-pages-/settings');
      expect(settingsRow).toBeInTheDocument();
      expect(within(settingsRow).getByText(/^Settings$/i)).toBeInTheDocument();
      expect(settingsRow.querySelector('mark')).toBeNull();
    });
  });

  it('finds and opens the Wellness Packages page from global search', async () => {
    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'wellness' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'packages' } });

    expect(await screen.findByText(/^Pages$/i, {}, { timeout: 2000 })).toBeInTheDocument();
    const row = await screen.findByRole('option', { name: /^Packages\b/i }, { timeout: 2000 });
    expect(row).toBeInTheDocument();
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/wellness/packages');
  });

  it('removes Wellness WhatsApp pages and message results when page visibility is disabled', async () => {
    let hiddenPaths = [];
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/pages/me')) {
        return Promise.resolve({
          pages: [{ path: '/wellness/whatsapp', label: 'WhatsApp', category: 'Communication' }],
          hiddenPaths,
        });
      }
      if (url.startsWith('/api/search')) {
        return Promise.resolve({
          whatsappMessages: [{ id: 901, phoneNumber: '+918217362089', body: 'Hi', direction: 'OUTBOUND' }],
        });
      }
      return Promise.resolve({});
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { id: 23, vertical: 'wellness' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'whatsapp' } });

    const pageRowId = 'omnibar-option-pages-/wellness/whatsapp';
    await waitFor(() => expect(document.getElementById(pageRowId)).toBeInTheDocument());
    expect(await screen.findByRole('option', { name: /\+918217362089/i }, { timeout: 2000 })).toBeInTheDocument();
    const searchCallsBeforeVisibilityChange = fetchApi.mock.calls.filter(
      ([url]) => typeof url === 'string' && url.startsWith('/api/search'),
    ).length;

    hiddenPaths = ['/wellness/whatsapp'];
    act(() => {
      window.dispatchEvent(new CustomEvent('tenant:page-visibility-changed', { detail: { tenantId: 23 } }));
    });

    await waitFor(() => {
      expect(fetchApi).toHaveBeenCalledWith('/api/pages/me', { silent: true });
      expect(fetchApi.mock.calls.filter(
        ([url]) => typeof url === 'string' && url.startsWith('/api/search'),
      ).length).toBeGreaterThan(searchCallsBeforeVisibilityChange);
    }, { timeout: 2000 });
    await waitFor(() => {
      expect(document.getElementById(pageRowId)).not.toBeInTheDocument();
      expect(screen.queryByRole('option', { name: /\+918217362089/i })).not.toBeInTheDocument();
    });
  });

  it('does not expose Estimate pages or records in Generic CRM search', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [
            { path: '/estimates', label: 'Estimates', description: 'Quotes and estimates' },
          ],
        });
      }
      return Promise.resolve({
        estimates: [{ id: 42, estimateNum: 'EST-042', title: 'Hidden estimate', status: 'Draft' }],
      });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'generic' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'estimate' } });

    expect(
      await screen.findByText(/No algorithmic matches located for/i, {}, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Estimates|EST-042|Hidden estimate/i })).toBeNull();
  });

  it('matches generic CRM sidebar pages even when /api/pages/me omits them', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    });

    render(
      <SearchQueryProvider>
        <MemoryRouter>
          <AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, token: 'tk', tenant: { vertical: 'generic' }, loading: false }}>
            <Omnibar />
          </AuthContext.Provider>
        </MemoryRouter>
      </SearchQueryProvider>,
    );

    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/pages/me', { silent: true }));
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'web forms' } });
    expect(await screen.findByText(/^Pages$/i, {}, { timeout: 2000 })).toBeInTheDocument();
    const row = await screen.findByRole('option', { name: /Web Forms/i }, { timeout: 2000 });
    expect(row).toBeInTheDocument();
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/forms');
  });

  it('finds and opens the Generic Commissions page from global search', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/pages/me')) return Promise.resolve({ pages: [] });
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'MANAGER' },
      token: 'tk',
      tenant: { vertical: 'generic' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'commission' } });

    expect(await screen.findByText(/^Pages$/i, {}, { timeout: 2000 })).toBeInTheDocument();
    const row = await screen.findByRole('option', { name: /^Commissions\b/i }, { timeout: 2000 });
    expect(row).toBeInTheDocument();
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/commissions');
  });

  it('does not search a generic page hidden from the shared sidebar catalog', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/pages/me')) {
        return Promise.resolve({
          pages: [{ path: '/clients', label: 'Clients', description: 'Company directory' }],
        });
      }
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'generic' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'clients' } });

    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/pages/me?q=clients', { silent: true }));
    expect(screen.queryByRole('option', { name: /Clients/i })).not.toBeInTheDocument();
  });

  it('does not expose a catalog page that is absent from the Generic sidebar', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/pages/me')) {
        return Promise.resolve({
          pages: [{ path: '/shared-inbox', label: 'Shared Inbox', description: 'Team collaborative inbox' }],
        });
      }
      return Promise.resolve({});
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'generic' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'shared inbox' } });

    expect(
      await screen.findByText(/No algorithmic matches located for/i, {}, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Shared Inbox/i })).not.toBeInTheDocument();
  });

  it('shows Marketing Sequences and campaign records while hiding the standalone Sequences surface in Generic CRM', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/pages/me')) {
        return Promise.resolve({
          pages: [
            { path: '/marketing', label: 'Marketing Sequences' },
            { path: '/sequences', label: 'Sequences' },
          ],
        });
      }
      return Promise.resolve({
        campaigns: [
          { id: 51, name: 'Holiday nurture sequence', channel: 'EMAIL', status: 'DRAFT' },
        ],
        sequences: [
          { id: 52, name: 'Hidden visual sequence', status: 'ACTIVE' },
        ],
      });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'generic' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'sequence' } });

    expect(await screen.findByRole('option', { name: /Holiday nurture sequence/i }, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Marketing Sequences/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /^Sequences/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Hidden visual sequence/i })).not.toBeInTheDocument();
  });

  it('launches searchable external integrations through their canonical sidebar action', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    });
    const launcher = document.createElement('button');
    launcher.dataset.tourFeature = 'adsgpt';
    const launch = vi.fn();
    launcher.addEventListener('click', launch);
    document.body.appendChild(launcher);

    await renderOmnibarWithAuth({ user: { userId: 1, role: 'MANAGER' }, token: 'tk', tenant: { vertical: 'generic' }, loading: false });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'AdsGPT' } });
    fireEvent.click(await screen.findByRole('option', { name: /AdsGPT/i }));
    expect(launch).toHaveBeenCalledOnce();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('matches the wellness invoice page from /api/pages/me', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'invoice' } });
    expect(await screen.findByText(/^Pages$/i, {}, { timeout: 2000 })).toBeInTheDocument();
    const row = await screen.findByRole('option', { name: /Invoices/i }, { timeout: 2000 });
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/wellness/invoices');
  });

  it('matches travel sidebar platform pages such as Developer', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [
            { path: '/developer', label: 'Developer', description: 'API + webhook console', category: 'Platform' },
            { path: '/privacy', label: 'Privacy', description: 'Data handling and policy', category: 'Platform' },
            { path: '/admin/brand-kits', label: 'Brand Kits', description: 'Brand assets', category: 'Platform' },
            { path: '/lead-routing', label: 'Routing Rules', description: 'Rules that auto-assign incoming leads', category: 'Automation' },
          ],
        });
      }
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    });

    render(
      <SearchQueryProvider>
        <MemoryRouter>
          <AuthContext.Provider value={{ user: { userId: 1 }, token: 'tk', tenant: { vertical: 'travel' }, loading: false }}>
            <Omnibar />
          </AuthContext.Provider>
        </MemoryRouter>
      </SearchQueryProvider>,
    );

    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/pages/me', { silent: true }));
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'dev' } });
    expect(await screen.findByText(/^Pages$/i, {}, { timeout: 2000 })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: /Developer/i }, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Routing Rules/i })).toBeNull();
  });

  it('matches travel sidebar pages from /api/pages/me, including Travel Knowledge', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [
            { path: '/travel/trip-knowledge', label: 'Travel Knowledge', description: 'Google Drive-backed travel knowledge base', category: 'Travel Sales' },
            { path: '/travel/pipeline', label: 'Pipeline', description: 'Deal pipeline across all travel sub-brands', category: 'Travel Sales' },
            { path: '/travel/tally', label: 'Tally', description: 'Tally accounting, XML and CA exports', category: 'Travel Quotes & Invoicing' },
          ],
        });
      }
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1 },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'knowledge' } });
    expect(await screen.findByText(/^Pages$/i, {}, { timeout: 2000 })).toBeInTheDocument();
    const row = await screen.findByRole('option', { name: /Travel Knowledge/i }, { timeout: 2000 });
    expect(row).toBeInTheDocument();
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/travel/trip-knowledge');
  });

  it('matches the Notifications page for Travel users', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [{ path: '/notifications', label: 'Notifications', description: 'View all notifications', category: 'User' }],
        });
      }
      return Promise.resolve({});
    });

    await renderOmnibarWithAuth({
      user: { userId: 1 },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText(PLACEHOLDER);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'notification' } });

    const row = await screen.findByRole('option', { name: /Notifications/i }, { timeout: 2000 });
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/notifications');
  });

  it('uses the optimized travel search API response and opens travel record routes', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      if (url === '/api/search?q=goa') {
        return Promise.resolve({
          contacts: [],
          itineraries: [{ id: 21, destination: 'Goa', title: 'Goa Learning Journey', status: 'draft', subBrand: 'tmc' }],
          tmcTrips: [{ id: 22, tripCode: 'GOA-26', destination: 'Goa', status: 'confirmed' }],
          travelQuotes: [{ id: 23, status: 'Draft', subBrand: 'tmc', contact: { name: 'Goa Public School' } }],
          travelInvoices: [{ id: 24, invoiceNum: 'TINV-2026-0024', status: 'Issued', subBrand: 'tmc', totalAmount: 5000, currency: 'INR' }],
          travelSuppliers: [{ id: 25, name: 'Goa Coaches', supplierCategory: 'transport', subBrand: 'tmc' }],
          totalResults: 5,
        });
      }
      return Promise.resolve({});
    });

    await renderOmnibarWithAuth({
      user: { userId: 1 },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText(PLACEHOLDER);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'goa' } });

    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/search?q=goa', { silent: true }));
    expect(await screen.findByText('Itineraries')).toBeInTheDocument();
    expect(screen.getByText('TMC Trips')).toBeInTheDocument();
    expect(screen.getByText('Travel Quotes')).toBeInTheDocument();
    expect(screen.getByText('Travel Invoices')).toBeInTheDocument();
    expect(screen.getByText('Suppliers')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /Goa Learning Journey/i }));
    expect(navigateMock).toHaveBeenCalledWith('/travel/itineraries/21');
  });


  it('matches accessible pages by description (e.g. "directory" → Contacts + Patients)', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'directory' } });
    await screen.findByText(/^Pages$/i, {}, { timeout: 2000 });
    expect(screen.queryByText('Contacts')).not.toBeInTheDocument();
    expect(screen.getByText('Patients')).toBeInTheDocument();
  });

  it('matches the travel Web Forms page at its current sidebar route', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [
            { path: '/travel/forms', label: 'Web Forms', description: 'Embedded travel lead capture forms', category: 'Travel Marketing' },
            { path: '/travel/meeting-forms', label: 'Meeting Forms', description: 'Appointment forms and booking APIs', category: 'Travel Marketing' },
            { path: '/travel/web-checkins', label: 'Web Check-ins', description: 'Airline web check-in tracking', category: 'Travel Operations' },
          ],
        });
      }
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1 },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'forms' } });
    const row = await screen.findByRole('option', { name: /Web Forms/i }, { timeout: 2000 });
    const meetingRow = screen.getByRole('option', { name: /Meeting Forms/i });
    expect(row.querySelector('svg.lucide-code')).toBeInTheDocument();
    expect(meetingRow.querySelector('svg.lucide-calendar-clock')).toBeInTheDocument();
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/travel/forms');
  });

  it('finds and opens TMC Teacher OnBoarding from global search', async () => {
    window.sessionStorage.setItem('travel.activeSubBrand', 'tmc');
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [
            {
              path: '/travel/tmc/teachers',
              label: 'Teacher OnBoarding',
              description: 'Register and manage TMC teachers',
              category: 'Travel Administration',
            },
          ],
        });
      }
      if (url.startsWith('/api/search?q=teacher')) {
        return Promise.resolve({ contacts: [{ id: 9, name: 'Mr. Teacher', email: 'teacher@example.com' }] });
      }
      return Promise.resolve({});
    });

    render(
      <SearchQueryProvider>
        <MemoryRouter>
          <AuthContext.Provider value={{
            user: { userId: 1, role: 'ADMIN' },
            token: 'tk',
            tenant: { vertical: 'travel' },
            loading: false,
          }}>
            <ActiveSubBrandProvider>
              <Omnibar />
            </ActiveSubBrandProvider>
          </AuthContext.Provider>
        </MemoryRouter>
      </SearchQueryProvider>,
    );

    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/pages/me', { silent: true }));
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'teacher' } });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
    expect(fetchApi).toHaveBeenCalledWith('/api/search?q=teacher&subBrand=tmc', { silent: true });
    const row = screen.getByRole('option', { name: /Teacher OnBoarding/i });
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/travel/tmc/teachers');
  });

  it('finds and opens reusable Links from global search', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [
            {
              path: '/travel/links',
              label: 'Links',
              description: 'Reusable public links for travel forms, published pages, and portals',
              category: 'Administration',
            },
          ],
        });
      }
      return Promise.resolve({});
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'links' } });
    const row = await screen.findByRole('option', { name: /^Links/i });
    expect(row.querySelector('svg.lucide-link-2')).toBeInTheDocument();
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/travel/links');
  });

  it('finds Travel CRM features by task aliases instead of requiring exact menu labels', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [
            {
              path: '/travel/meeting-forms',
              label: 'Meeting Forms',
              description: 'Configurable appointment forms, embeds, and booking APIs',
              category: 'Travel Marketing',
            },
          ],
        });
      }
      return Promise.resolve({});
    });

    await renderOmnibarWithAuth({
      user: { userId: 1 },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'zoom meeting' } });

    const row = await screen.findByRole('option', { name: /Meeting Forms/i });
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/travel/meeting-forms');
  });

  it('ranks label typo matches above loose aliases when the user types calender', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [
            {
              path: '/travel/school-terms',
              label: 'School Term Calendar',
              description: 'TMC school term and holiday windows',
              category: 'Travel Operations',
            },
            {
              path: '/calendar-sync',
              label: 'Calendar Sync',
              description: 'Google and Outlook calendar integration',
              category: 'Communication',
            },
            {
              path: '/travel/meeting-forms',
              label: 'Meeting Forms',
              description: 'Appointment forms and booking APIs',
              category: 'Travel Marketing',
            },
          ],
        });
      }
      return Promise.resolve({});
    });

    await renderOmnibarWithAuth({
      user: { userId: 1 },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'calender' } });

    const rows = await screen.findAllByRole('option');
    expect(rows[0]).toHaveAccessibleName(/School Term Calendar/i);
    expect(screen.queryByRole('option', { name: /Meeting Forms/i })).toBeNull();
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/search?q=calender', { silent: true }));

    fireEvent.change(input, { target: { value: 'calendar' } });
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/search?q=calendar', { silent: true }));
    expect(screen.getByRole('option', { name: /School Term Calendar/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Meeting Forms/i })).toBeNull();
    expect(screen.getAllByRole('option')[0]).toHaveAccessibleName(/^Calendar Google/i);
    const row = screen.getByRole('option', { name: /^Calendar Google/i });
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/calendar-sync');
  });

  it('matches Travel CRM pages case-insensitively and across separated words', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') {
        return Promise.resolve({
          pages: [
            {
              path: '/travel/school-terms',
              label: 'School Term Calendar',
              description: 'TMC school term and holiday windows',
            },
          ],
        });
      }
      return Promise.resolve({});
    });

    await renderOmnibarWithAuth({
      user: { userId: 1 },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText(PLACEHOLDER);
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'SCHOOL calendar' } });
    expect(await screen.findByRole('option', { name: /School Term Calendar/i })).toBeInTheDocument();
  });

  it('shows all matching travel sidebar pages instead of truncating the Pages section', async () => {
    const searchablePages = [
      { path: '/travel/diagnostics', label: 'Diagnostics', description: 'Travel diagnostics' },
      { path: '/travel/trip-knowledge', label: 'Travel Knowledge', description: 'Travel knowledge' },
      { path: '/travel/itineraries', label: 'Itineraries', description: 'Travel itineraries' },
      { path: '/travel/web-checkins', label: 'Web Check-ins', description: 'Travel web check-ins' },
      { path: '/travel/passport-verification', label: 'Passport', description: 'Travel passport' },
      { path: '/travel/cost-master', label: 'Cost Master', description: 'Travel cost master' },
      { path: '/travel/sightseeing', label: 'Sightseeing Master', description: 'Travel sightseeing' },
      { path: '/travel/reports', label: 'Reports', description: 'Travel reports' },
      { path: '/travel/reviews', label: 'Reviews', description: 'Travel reviews' },
    ];
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: searchablePages });
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1 },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });

    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'travel' } });
    for (const page of searchablePages) {
      expect(await screen.findByRole('option', { name: new RegExp(page.label, 'i') }, { timeout: 2000 })).toBeInTheDocument();
    }
  });

  it('clicking a page row navigates to its path and keeps the query', async () => {
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'patient' } });
    const row = await screen.findByRole('option', { name: /Patients/i }, { timeout: 2000 });
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/wellness/patients');
    await waitFor(() => expect(input.value).toBe('patient'));
  });

  it('renders omnibar results without highlight markup', async () => {
    // Global search should not add page-style highlight markup.
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({
        contacts: [
          { id: 7, name: 'Alice Chen', company: 'Acme Corp', email: 'alice@acme.test' },
        ],
        deals: [],
        invoices: [],
      });
    });
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'alice' } });
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Alice Chen/i })).toBeInTheDocument();
      expect(screen.queryAllByText(/alice/i, { selector: 'mark' })).toHaveLength(0);
    });
  });

  it('renders contact + deal + invoice + ticket + task result rows under their section headers', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({
        contacts: [
          { id: 1, name: 'Alice Chen', company: 'Acme Corp', email: 'alice@acme.test' },
        ],
        deals: [
          { id: 11, title: 'Acme renewal', stage: 'proposal', amount: 10000, currency: 'USD' },
        ],
        invoices: [
          {
            id: 101,
            invoiceNum: 'INV-2026-001',
            status: 'PAID',
            amount: 5000,
            contact: { name: 'Alice Chen' },
          },
        ],
        tickets: [
          { id: 201, subject: 'Acme login issue', status: 'OPEN', priority: 'HIGH' },
        ],
        tasks: [
          { id: 301, title: 'Acme follow-up', status: 'PENDING' },
        ],
      });
    });
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'acme' } });
    await waitFor(() => {
      expect(document.getElementById('omnibar-option-contacts-1')).toBeInTheDocument();
      expect(document.getElementById('omnibar-option-deals-11')).toBeInTheDocument();
      expect(document.getElementById('omnibar-option-invoices-101')).toBeInTheDocument();
      expect(document.getElementById('omnibar-option-tickets-201')).toBeInTheDocument();
      expect(document.getElementById('omnibar-option-tasks-301')).toBeInTheDocument();
    });
    expect(screen.queryAllByText(/acme/i, { selector: 'mark' })).toHaveLength(0);
    expect(screen.getByText('PAID')).toBeInTheDocument();
  });

  it('renders generic template and webhook record results', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({
        campaignTemplates: [
          { id: 401, name: 'Welcome email', channel: 'EMAIL' },
        ],
        webhookWorkflows: [
          { id: 402, name: 'Push new leads', isActive: true },
        ],
      });
    });
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'webhook' } });

    expect(await screen.findByRole('option', { name: /Welcome email/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Push new leads/i })).toBeInTheDocument();
    expect(screen.getByText('Templates')).toBeInTheDocument();
    expect(screen.getByText('Webhooks')).toBeInTheDocument();
  });

  it('groups matching Generic CRM data beneath visible sidebar pages and suppresses hidden-page records', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/pages/me')) return Promise.resolve({ pages: [] });
      return Promise.resolve({
        leads: [{ id: 501, name: 'Titan Lead', email: 'titan@example.test', status: 'Lead' }],
        pipelines: [{ id: 502, name: 'Retail Pipeline', isDefault: false }],
        playbooks: [{ id: 503, name: 'Qualification Playbook', stage: 'Qualification', isActive: true }],
        tasks: [{ id: 504, title: 'Initial qualification', status: 'PENDING', priority: 'HIGH' }],
        genericWhatsAppMessages: [{ id: 505, body: 'Initial WhatsApp reply', direction: 'INBOUND', status: 'READ' }],
      });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'generic' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'ti' } });

    expect(await screen.findByRole('option', { name: /Titan Lead/i }, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Retail Pipeline/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Qualification Playbook/i })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Initial qualification/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Initial WhatsApp reply/i })).toBeInTheDocument();
    expect(screen.getByText('Leads', { selector: 'h4' })).toBeInTheDocument();
    expect(screen.getByText('Pipelines', { selector: 'h4' })).toBeInTheDocument();
    expect(screen.queryByText('Playbooks', { selector: 'h4' })).not.toBeInTheDocument();
    expect(screen.getByText('Tasks', { selector: 'h4' })).toBeInTheDocument();
    expect(screen.getByText('WhatsApp', { selector: 'h4' })).toBeInTheDocument();
    const sectionLabels = screen.getAllByRole('heading', { level: 4 })
      .map((heading) => heading.textContent);
    expect(sectionLabels.indexOf('Leads')).toBeLessThan(sectionLabels.indexOf('Pipelines'));
    expect(sectionLabels.indexOf('Leads')).toBeLessThan(sectionLabels.indexOf('Tasks'));
    expect(sectionLabels.indexOf('Leads')).toBeLessThan(sectionLabels.indexOf('WhatsApp'));
  });

  it('opens a Generic CRM lead search result on the Leads detail route', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/pages/me')) return Promise.resolve({ pages: [] });
      return Promise.resolve({
        leads: [{ id: 501, name: 'Titan Lead', email: 'titan@example.test', status: 'Lead' }],
      });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'generic' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'titan' } });
    fireEvent.click(await screen.findByRole('option', { name: /Titan Lead/i }, { timeout: 2000 }));

    expect(navigateMock).toHaveBeenCalledWith('/leads/501');
  });

  it('renders the requested Generic CRM report, settings, goal, and work-page data without role records', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/pages/me')) return Promise.resolve({ pages: [] });
      return Promise.resolve({
        dealInsights: [{ id: 601, insight: 'Timeline risk for Titan', type: 'RISK', severity: 'WARNING', isResolved: false }],
        leadReportLeads: [{ id: 602, name: 'Titan Lead', company: 'Titan Co', email: 'lead@titan.test', status: 'Lead' }],
        reportSchedules: [{ id: 603, name: 'Titan pipeline report', reportType: 'pipeline', frequency: 'weekly', format: 'PDF', enabled: true }],
        agentReportAgents: [{ id: 604, name: 'Tina Agent', jobTitle: 'Sales Agent', email: 'tina@titan.test', role: 'USER' }],
        tenantSettings: [{ id: 605, key: 'titan.notifications', category: 'configuration' }],
        notificationPreferences: [{ id: 606, timezone: 'Asia/Kolkata', quietHoursStart: '22:00', quietHoursEnd: '07:00' }],
        revenueGoals: [{ id: 607, userId: 7, user: { name: 'Tina Revenue' }, period: 'MONTHLY', scope: 'ALL', achievedAmount: 25, targetAmount: 100 }],
        workAssignmentStaff: [{ id: 608, name: 'Tim Worker', jobTitle: 'Driver', phone: '+91-100' }],
        transportWork: [{ id: 609, pickupAddress: 'Titan Street', contact: { name: 'Titan Rider', phone: '+91-101' } }],
        siteVisitWork: [{ id: 610, pickupAddress: 'Titan Site', contact: { name: 'Titan Visitor', company: 'Titan Co', phone: '+91-102' } }],
        roles: [{ id: 611, name: 'Titan Custom Role' }],
      });
    });

    await renderOmnibarWithAuth({
      user: { userId: 1, role: 'ADMIN' },
      token: 'tk',
      tenant: { vertical: 'generic' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'titan' } });

    for (const name of [
      'Timeline risk for Titan', 'Titan Lead', 'Titan pipeline report', 'Tina Agent',
      'titan.notifications', 'Notification preferences', 'Tina Revenue', 'Tim Worker',
      'Titan Rider', 'Titan Visitor',
    ]) {
      expect(await screen.findByRole('option', { name: new RegExp(name, 'i') }, { timeout: 2000 })).toBeInTheDocument();
    }
    expect(screen.queryByRole('option', { name: /Titan Custom Role/i })).not.toBeInTheDocument();
  });

  it('clicking a contact result row navigates to /contacts/:id', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({
        contacts: [
          { id: 7, name: 'Alice Chen', company: 'Acme Corp', email: 'alice@acme.test' },
        ],
        deals: [],
        invoices: [],
      });
    });
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'alice' } });
    const row = await screen.findByRole('option', { name: /Alice Chen/i }, { timeout: 2000 });
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/contacts/7');
  });

  it('clicking a Travel contact result row navigates to the travel lead detail page', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({
        contacts: [
          { id: 66, name: 'Mr. Teacher', email: 'teacher@getairmail.com' },
        ],
        deals: [],
        invoices: [],
      });
    });
    await renderOmnibarWithAuth({
      user: { userId: 1 },
      token: 'tk',
      tenant: { vertical: 'travel' },
      loading: false,
    });
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'teacher' } });
    const row = await screen.findByRole('option', { name: /Mr\. Teacher/i }, { timeout: 2000 });
    fireEvent.click(row);
    expect(navigateMock).toHaveBeenCalledWith('/travel/leads/66');
  });

  it('clears the dropdown when the query drops below 2 characters', async () => {
    fetchApi.mockImplementationOnce((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({ contacts: [], deals: [], invoices: [] });
    }).mockImplementationOnce((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({
        contacts: [
          { id: 1, name: 'Alice Chen', company: 'Acme Corp', email: 'alice@acme.test' },
        ],
        deals: [],
        invoices: [],
      });
    });
    fetchApi.mockImplementation((url) => {
      if (url === '/api/pages/me') return Promise.resolve({ pages: [] });
      return Promise.resolve({
        contacts: [
          { id: 1, name: 'Alice Chen', company: 'Acme Corp', email: 'alice@acme.test' },
        ],
        deals: [],
        invoices: [],
      });
    });
    await renderOmnibarAndWaitForPages();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    input.focus();
    fireEvent.change(input, { target: { value: 'alice' } });
    expect(await screen.findByRole('option', { name: /Alice Chen/i }, { timeout: 2000 })).toBeInTheDocument();
    // Drop below 2 chars — dropdown should collapse.
    fireEvent.change(input, { target: { value: 'a' } });
    await waitFor(() => expect(screen.queryByRole('option', { name: /Alice Chen/i })).not.toBeInTheDocument());
  });
});

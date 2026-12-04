/**
 * Services.test.jsx — wellness service catalog and package workflow pins.
 *
 * Augments the original service catalog smoke tests with coverage of:
 *
 *   - Service catalog navigation and its separation from package management
 *   - Create-service modal: open / form fields visible / POST to
 *     /api/wellness/services
 *   - Validation: blank name + zero price guards the submit button
 *   - Edit-service: pre-filled input value matches the row
 *   - Delete-service confirm flow (cancel branch + accept branch)
 *   - Initial tab driven by ?tab= search param
 *   - Package-builder behavior on the dedicated Packages page
 *   - CSV controls and service catalog navigation
 *
 * Mocks are mounted with stable-object refs per the 2026-05-23 cron-learnings
 * standing rule (useNotify object recreated per call → useCallback dep churn
 * → infinite re-renders → vitest timeout).
 */

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../utils/api', () => ({
  fetchApi: vi.fn(),
  getAuthToken: vi.fn(() => 'test-token'),
}));

const notify = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn((input) => Promise.resolve(window.confirm(typeof input === 'string' ? input : input?.message || ''))),
  prompt: vi.fn(),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notify,
}));

// Default to a fully-permissioned viewer so existing assertions on New
// service / per-card Edit / Deactivate keep passing. The SUT now hides
// these when the viewer lacks services.write.
const FULL_PERMS = {
  isReady: true,
  hasPermission: () => true,
  permissions: ['services.read', 'services.write'],
  roles: [],
  isOwner: false,
  userType: null,
  isLoading: false,
  error: null,
  refresh: () => Promise.resolve(),
  hasAllPermissions: () => true,
  hasAnyPermission: () => true,
};
const usePermissionsMock = vi.fn(() => FULL_PERMS);
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: (...args) => usePermissionsMock(...args),
}));

import { fetchApi } from '../utils/api';
import { AuthContext } from '../App';
import Services from '../pages/wellness/Services';
import Packages from '../pages/wellness/Packages';

const services = [
  { id: 10, name: 'GFC Hair', category: 'hair-restoration', ticketTier: 'high', basePrice: 8500, durationMin: 90, targetRadiusKm: 25, isActive: true },
  { id: 11, name: 'Botox 50u', category: 'aesthetics', ticketTier: 'medium', basePrice: 15000, durationMin: 45, targetRadiusKm: 30, isActive: true },
];

// Default fetchApi router for the multi-endpoint tests below — returns the
// services list on /api/wellness/services and an empty treatments envelope on
// /api/wellness/activetreatment. POSTs / PUTs resolve to {} so the submit
// handlers don't throw.
function defaultFetchRouter(url, opts) {
  if (typeof url !== 'string') return Promise.resolve([]);
  if (url.startsWith('/api/wellness/services') && (!opts || !opts.method || opts.method === 'GET')) {
    return Promise.resolve(services);
  }
  if (url === '/api/wellness/activetreatment') {
    return Promise.resolve({ data: [] });
  }
  return Promise.resolve({});
}

async function chooseFirstPackageService() {
  const picker = await screen.findByTestId('package-service-select');
  fireEvent.click(within(picker).getByRole('button'));
  const choices = await screen.findAllByRole('checkbox');
  fireEvent.click(choices[0]);
  fireEvent.mouseDown(document.body);
}

describe('<Services /> — Catalog tab', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockResolvedValue(services);
  });

  it('loads category options only when the new-service picker opens, 20 at a time', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/wellness/service-categories?')) {
        return Promise.resolve(url.includes('page=2')
          ? { data: [{ id: 21, name: 'Skin' }], total: 21 }
          : { data: Array.from({ length: 20 }, (_, index) => ({ id: index + 1, name: index === 0 ? 'Hair' : `Category ${index + 1}` })), total: 21 });
      }
      if (url.startsWith('/api/wellness/services?')) {
        return Promise.resolve({ data: services, total: services.length });
      }
      return Promise.resolve({});
    });

    render(<MemoryRouter><Services /></MemoryRouter>);
    await screen.findByText('GFC Hair');
    expect(fetchApi.mock.calls.some(([url]) => url.startsWith('/api/wellness/service-categories?'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /new service/i }));
    expect(fetchApi.mock.calls.some(([url]) => url.startsWith('/api/wellness/service-categories?'))).toBe(false);
    expect(screen.queryByRole('searchbox', { name: 'Search categories' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /select categories/i }));
    const categorySearch = screen.getByRole('searchbox', { name: 'Search categories' });
    expect(categorySearch).toHaveFocus();
    expect(parseInt(categorySearch.parentElement.style.height, 10)).toBeGreaterThanOrEqual(200);
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/wellness/service-categories?fields=summary&page=1&pageSize=20'));
    expect(await screen.findByText('Hair')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /load more categories/i })).not.toBeInTheDocument();
    const options = screen.getByTestId('category-options-scroll');
    Object.defineProperty(options, 'clientHeight', { value: 200, configurable: true });
    Object.defineProperty(options, 'scrollHeight', { value: 800, configurable: true });
    options.scrollTop = 590;
    fireEvent.scroll(options);
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/wellness/service-categories?fields=summary&page=2&pageSize=20'));
    expect(await screen.findByText('Skin')).toBeInTheDocument();
  });

  it('renders catalog cards with price, duration, and radius', async () => {
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    expect(screen.getByText('Botox 50u')).toBeInTheDocument();
    // Indian-grouped prices
    expect(screen.getByText(/8,500/)).toBeInTheDocument();
    expect(screen.getByText(/15,000/)).toBeInTheDocument();
    // Durations
    expect(screen.getByText(/90 min/)).toBeInTheDocument();
    expect(screen.getByText(/45 min/)).toBeInTheDocument();
    // Radius
    expect(screen.getByText(/25 km/)).toBeInTheDocument();
    expect(screen.getByText(/30 km/)).toBeInTheDocument();
  });

  it('loads additional cards when the catalog scroll container reaches the bottom', async () => {
    const manyServices = Array.from({ length: 18 }, (_, index) => ({
      id: 100 + index,
      name: `Scrollable Service ${index + 1}`,
      category: 'hair-restoration',
      ticketTier: index % 2 === 0 ? 'medium' : 'high',
      basePrice: 5000 + index * 100,
      durationMin: 30,
      targetRadiusKm: 30,
      isActive: true,
    }));

    fetchApi.mockImplementation((url, opts) => {
      if (typeof url !== 'string') return Promise.resolve([]);
      if (url.includes('/api/wellness/services?page=1')) {
        return Promise.resolve({ data: manyServices.slice(0, 12), total: manyServices.length, page: 1, pageSize: 12 });
      }
      if (url.includes('/api/wellness/services?page=2')) {
        return Promise.resolve({ data: manyServices.slice(12), total: manyServices.length, page: 2, pageSize: 12 });
      }
      if (url === '/api/wellness/service-categories?limit=1000') {
        return Promise.resolve([]);
      }
      return Promise.resolve({});
    });

    render(<MemoryRouter><Services /></MemoryRouter>);

    await waitFor(() => {
      expect(screen.getByText('Scrollable Service 1')).toBeInTheDocument();
    });

    expect(screen.queryByText('Scrollable Service 13')).not.toBeInTheDocument();

    const scrollContainer = screen.getByTestId('services-catalog-scroll');
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 800, configurable: true });
    scrollContainer.scrollTop = 728;
    fireEvent.scroll(scrollContainer);

    expect(
      await screen.findByText('Scrollable Service 13'),
    ).toBeInTheDocument();
  });

  it('does not request the same next page twice while it is still loading', async () => {
    const firstPage = Array.from({ length: 24 }, (_, index) => ({
      ...services[0], id: 200 + index, name: `Paged Service ${index + 1}`,
    }));
    const pendingPage = new Promise(() => {});
    fetchApi.mockImplementation((url) => {
      if (url.includes('/api/wellness/services?page=1')) {
        return Promise.resolve({ data: firstPage, total: 48, page: 1, pageSize: 24 });
      }
      if (url.includes('/api/wellness/services?page=2')) return pendingPage;
      return Promise.resolve([]);
    });

    render(<MemoryRouter><Services /></MemoryRouter>);
    await screen.findByText('Paged Service 1');
    const scrollContainer = screen.getByTestId('services-catalog-scroll');
    Object.defineProperty(scrollContainer, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollContainer, 'scrollHeight', { value: 800, configurable: true });
    scrollContainer.scrollTop = 728;
    fireEvent.scroll(scrollContainer);
    fireEvent.scroll(scrollContainer);

    expect(fetchApi.mock.calls.filter(([url]) => url.includes('/api/wellness/services?page=2'))).toHaveLength(1);
  });

  it('ignores an older response after the service sort changes', async () => {
    let resolveInitial;
    const initialRequest = new Promise((resolve) => { resolveInitial = resolve; });
    fetchApi.mockImplementation((url) => {
      if (url.includes('sortBy=default')) return initialRequest;
      if (url.includes('sortBy=newest')) {
        return Promise.resolve({ data: [{ ...services[0], id: 300, name: 'Newest Service' }], total: 1, page: 1, pageSize: 24 });
      }
      return Promise.resolve([]);
    });

    render(<MemoryRouter><Services /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Sort services'), { target: { value: 'newest' } });
    await screen.findByText('Newest Service');
    resolveInitial({ data: [{ ...services[0], id: 301, name: 'Stale Service' }], total: 1, page: 1, pageSize: 24 });
    await Promise.resolve();

    expect(screen.getByText('Newest Service')).toBeInTheDocument();
    expect(screen.queryByText('Stale Service')).not.toBeInTheDocument();
  });

  it('clicking the pencil (Edit) button flips the card to edit mode', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    // The catalog's card order is not pinned (sort criterion may change), so
    // target the specific service via its per-card aria-label rather than
    // a positional selector.
    const editBtns = screen.getAllByLabelText(/^Edit service /i);
    expect(editBtns.length).toBe(2);
    await user.click(screen.getByLabelText('Edit service GFC Hair'));

    // Edit mode shows a Save button + the name as an input value
    expect(screen.getByRole('button', { name: /^Save$/i })).toBeInTheDocument();
    expect(screen.getByDisplayValue('GFC Hair')).toBeInTheDocument();
  });

  it('Save in edit mode calls PUT to /api/wellness/services/:id', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit service GFC Hair'));
    await user.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => {
      const putCall = fetchApi.mock.calls.find(
        ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
      );
      expect(putCall).toBeTruthy();
    });
  });

  it('clicking the trash icon triggers confirm()', async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Deactivate service GFC Hair'));

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy.mock.calls[0][0]).toMatch(/GFC Hair/);
  });
});

// =====================================================================
// Extension coverage beyond the service catalog smoke tests
// =====================================================================

describe('<Services /> — service-only catalog navigation', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('renders the service catalog header and description', async () => {
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    expect(screen.getByRole('heading', { name: /Service catalog/i, level: 1 })).toBeInTheDocument();
    expect(screen.getByText(/Each service has a price, duration, and target marketing radius/i)).toBeInTheDocument();
  });

  it('keeps package management out of the staff service catalog', async () => {
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    expect(screen.queryByRole('button', { name: 'Catalog' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Packages' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Active Packages/i })).not.toBeInTheDocument();
  });
});
describe('<Services /> — legacy package links', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('redirects old staff package links to the dedicated Packages page', async () => {
    render(
      <MemoryRouter initialEntries={['/wellness/services?tab=packages']}>
        <Routes>
          <Route path="/wellness/services" element={<Services />} />
          <Route path="/wellness/packages" element={<Packages />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Build a package/i)).toBeInTheDocument();
  });

  it('redirects old active-treatment links to patient package progress', async () => {
    render(
      <MemoryRouter initialEntries={['/wellness/services?tab=activetreatments']}>
        <Routes>
          <Route path="/wellness/services" element={<Services />} />
          <Route path="/wellness/packages" element={<Packages />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/No patient packages yet/i)).toBeInTheDocument();
    expect(fetchApi).toHaveBeenCalledWith('/api/wellness/activetreatment');
  });
});
describe('<Services /> — Create-service modal', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('clicking "New service" opens the form with all expected fields', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /New service/i }));

    // Visible labels for every field. "Marketing radius" appears once as a
    // label and once via the page's <p> subtitle copy on some layouts —
    // tolerate ≥1 with getAllByText.
    expect(screen.getByText(/Service name/i)).toBeInTheDocument();
    expect(screen.getByText(/^Category$/i)).toBeInTheDocument();
    expect(screen.getByText(/Ticket tier/i)).toBeInTheDocument();
    expect(screen.getByText(/Base price/i)).toBeInTheDocument();
    expect(screen.getByText(/Duration \(min\)/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Marketing radius/i).length).toBeGreaterThanOrEqual(1);

    // Placeholders confirm the inputs themselves are rendered
    expect(screen.getByPlaceholderText(/e\.g\. Hair Transplant/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/e\.g\. 5000/)).toBeInTheDocument();
  });

  it('clicking "New service" a second time toggles the form closed (button label flips to Cancel)', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /New service/i }));
    // The toggle now says "Cancel"
    const cancelBtn = screen.getByRole('button', { name: /^Cancel$/i });
    expect(cancelBtn).toBeInTheDocument();

    await user.click(cancelBtn);

    // Form gone, primary CTA restored
    expect(screen.queryByPlaceholderText(/e\.g\. Hair Transplant/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /New service/i })).toBeInTheDocument();
  });

  it('submit button starts disabled (name + valid price required) and clicking it does NOT POST', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /New service/i }));

    // The Save button is rendered as <button type="submit" disabled> when form invalid.
    const saveBtn = screen.getByRole('button', { name: /^Save$/i });
    expect(saveBtn).toBeDisabled();

    const beforeCount = fetchApi.mock.calls.filter(
      ([url, opts]) => url === '/api/wellness/services' && opts?.method === 'POST'
    ).length;
    await user.click(saveBtn);
    const afterCount = fetchApi.mock.calls.filter(
      ([url, opts]) => url === '/api/wellness/services' && opts?.method === 'POST'
    ).length;
    expect(afterCount).toBe(beforeCount);
  });

  it('filling required fields enables Save and submits POST /api/wellness/services with the form body', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /New service/i }));

    const nameInput = screen.getByPlaceholderText(/e\.g\. Hair Transplant/i);
    const priceInput = screen.getByPlaceholderText(/e\.g\. 5000/);
    await user.type(nameInput, 'Microneedling RF');
    await user.clear(priceInput);
    await user.type(priceInput, '7500');

    const saveBtn = screen.getByRole('button', { name: /^Save$/i });
    await waitFor(() => expect(saveBtn).not.toBeDisabled());
    await user.click(saveBtn);

    await waitFor(() => {
      const postCall = fetchApi.mock.calls.find(
        ([url, opts]) => url === '/api/wellness/services' && opts?.method === 'POST'
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(postCall[1].body);
      expect(body.name).toBe('Microneedling RF');
      expect(body.basePrice).toBe(7500);
      // SUT moved from single `category` to multi-select `categoryIds` +
      // primary `categoryId` (first picked). Defaults: empty selection.
      expect(body.categoryIds).toEqual([]);
      expect(body.categoryId).toBeNull();
      expect(body.ticketTier).toBe('medium');
    });
  });
});

describe('<Services /> — Edit-card mode', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('edit-mode form is pre-filled with the row values', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Botox 50u')).toBeInTheDocument());

    // Catalog card order is NOT pinned (sort may change); target by aria-label.
    await user.click(screen.getByLabelText('Edit service Botox 50u'));

    expect(screen.getByDisplayValue('Botox 50u')).toBeInTheDocument();
    expect(screen.getByDisplayValue('15000')).toBeInTheDocument();
    expect(screen.getByDisplayValue('45')).toBeInTheDocument();
    expect(screen.getByDisplayValue('30')).toBeInTheDocument();
  });

  it('clicking the × cancel button exits edit mode without saving', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit service GFC Hair'));
    expect(screen.getByDisplayValue('GFC Hair')).toBeInTheDocument();

    // The × button inside the edit card — find by lucide X icon's parent
    // structure: only sibling of Save inside the edit form. We use the
    // tagName + neighbour of the "Save" button to disambiguate.
    const saveBtn = screen.getByRole('button', { name: /^Save$/i });
    const cancelBtn = saveBtn.parentElement.querySelectorAll('button')[1];
    await user.click(cancelBtn);

    // Edit mode collapsed — display value gone, card heading text back
    expect(screen.queryByDisplayValue('GFC Hair')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /GFC Hair/i, level: 3 })).toBeInTheDocument();
  });

  it('PUT body includes the full payload shape (name, category, tier, price, duration, radius)', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit service GFC Hair'));
    await user.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => {
      const putCall = fetchApi.mock.calls.find(
        ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
      );
      expect(putCall).toBeTruthy();
      const body = JSON.parse(putCall[1].body);
      expect(body.name).toBe('GFC Hair');
      expect(body.category).toBe('hair-restoration');
      expect(body.ticketTier).toBe('high');
      expect(body.basePrice).toBe(8500);
      expect(body.durationMin).toBe(90);
      expect(body.targetRadiusKm).toBe(25);
      expect(body.isActive).toBe(true);
    });
  });
});

describe('<Services /> — Deactivate (soft delete)', () => {
  let confirmSpy;
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });
  afterEach(() => {
    if (confirmSpy) confirmSpy.mockRestore();
  });

  it('declining the confirm() does NOT fire any PUT', async () => {
    const user = userEvent.setup();
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<MemoryRouter><Services /></MemoryRouter>);
    await screen.findByText('GFC Hair');

    const before = fetchApi.mock.calls.length;
    await user.click(screen.getByLabelText('Deactivate service GFC Hair'));
    // Confirm fired but no PUT followed
    expect(confirmSpy).toHaveBeenCalled();
    // Allow microtasks to flush
    await new Promise((r) => setTimeout(r, 0));
    const putAfterDecline = fetchApi.mock.calls
      .slice(before)
      .find(([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT');
    expect(putAfterDecline).toBeFalsy();
  });

  it('accepting the confirm() fires PUT with { isActive: false }', async () => {
    const user = userEvent.setup();
    confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<MemoryRouter><Services /></MemoryRouter>);
    await screen.findByText('GFC Hair');

    await user.click(screen.getByLabelText('Deactivate service GFC Hair'));

    await waitFor(() => {
      const putCall = fetchApi.mock.calls.find(
        ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
      );
      expect(putCall).toBeTruthy();
      const body = JSON.parse(putCall[1].body);
      expect(body.isActive).toBe(false);
    });
  });
});

describe('<Packages /> — package creation', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('shows the builder with a service selector and package pricing controls', async () => {
    render(<MemoryRouter initialEntries={['/wellness/packages?tab=create']}><Packages /></MemoryRouter>);
    await screen.findByText(/Build a package/i);
    await chooseFirstPackageService();

    expect(screen.getByTestId('package-service-select')).toBeInTheDocument();
    expect(screen.getByText(/^Services/i)).toBeInTheDocument();
    expect(screen.getByText(/Sessions:/i)).toBeInTheDocument();
    expect(screen.getByText(/Discount:/i)).toBeInTheDocument();
    expect(document.querySelectorAll('input[type="range"]')).toHaveLength(2);
  });
});
describe('<Packages /> — CSV toolbar surface', () => {
  beforeEach(() => {
    fetchApi.mockReset();
  });

  it('Export CSV button is rendered and not in an exporting state on mount', async () => {
    fetchApi.mockImplementation(defaultFetchRouter);
    render(<MemoryRouter initialEntries={['/wellness/packages?tab=offered']}><Packages /></MemoryRouter>);
    await screen.findByRole('button', { name: 'Packages you offer' });

    // The toolbar button reads "Export CSV" idle / "Exporting…" busy. The
    // SUT only disables it while an export is in flight (not on empty
    // catalog), so we pin presence + idle label only.
    // The package toolbar is available on the offered-packages tab.
    const exportBtn = screen.getByRole('button', { name: /^Export Packages$/i });
    expect(exportBtn).not.toBeDisabled();
  });

  it('Import CSV control is rendered as a button (file input lives in the modal)', async () => {
    fetchApi.mockImplementation(defaultFetchRouter);
    render(<MemoryRouter initialEntries={['/wellness/packages?tab=offered']}><Packages /></MemoryRouter>);
    await screen.findByRole('button', { name: 'Packages you offer' });

    // Import CSV button visible on the toolbar — SUT moved the file picker
    // into a modal that opens on click, so no <input type="file"> exists
    // on initial render.
    expect(screen.getByRole('button', { name: /^Import Packages$/i })).toBeInTheDocument();
    expect(document.querySelectorAll('input[type="file"]').length).toBe(0);
  });
});

// =====================================================================
// Extension coverage: service card validation and package builder behavior.
// =====================================================================

describe('<Services /> — Catalog card render details', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('renders category in uppercase and tier badge for each card', async () => {
    render(<MemoryRouter><Services /></MemoryRouter>);
    await screen.findByText('GFC Hair');

    // category text is uppercased via CSS text-transform; the DOM still
    // contains the raw value. Confirm both rows surface their category.
    expect(screen.getByText('hair-restoration')).toBeInTheDocument();
    expect(screen.getByText('aesthetics')).toBeInTheDocument();
    // Tier badges
    expect(screen.getByText(/^high$/)).toBeInTheDocument();
    expect(screen.getByText(/^medium$/)).toBeInTheDocument();
  });

  it('renders "Unlimited" radius when targetRadiusKm is null/0/missing', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/wellness/services')) {
        return Promise.resolve([
          { id: 99, name: 'Unbounded Service', category: 'aesthetics', ticketTier: 'low', basePrice: 1000, durationMin: 30, targetRadiusKm: null, isActive: true },
        ]);
      }
      if (url === '/api/wellness/activetreatment') return Promise.resolve({ data: [] });
      return Promise.resolve({});
    });

    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Unbounded Service')).toBeInTheDocument());
    expect(screen.getByText(/Unlimited/i)).toBeInTheDocument();
  });
});

describe('<Services /> — ServiceCard inline-edit validation', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('Save with zero price short-circuits before firing PUT', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit service GFC Hair'));
    // Clear price + set to 0
    const priceInput = screen.getByDisplayValue('8500');
    await user.clear(priceInput);
    await user.type(priceInput, '0');

    const before = fetchApi.mock.calls.filter(
      ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
    ).length;
    await user.click(screen.getByRole('button', { name: /^Save$/i }));
    // Allow microtasks to flush
    await new Promise((r) => setTimeout(r, 0));
    const after = fetchApi.mock.calls.filter(
      ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
    ).length;
    expect(after).toBe(before); // no PUT fired
  });

  it('Save with zero duration short-circuits before firing PUT', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit service GFC Hair'));
    const durationInput = screen.getByDisplayValue('90');
    await user.clear(durationInput);
    await user.type(durationInput, '0');

    const before = fetchApi.mock.calls.filter(
      ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
    ).length;
    await user.click(screen.getByRole('button', { name: /^Save$/i }));
    await new Promise((r) => setTimeout(r, 0));
    const after = fetchApi.mock.calls.filter(
      ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
    ).length;
    expect(after).toBe(before);
  });

  it('Save with negative radius short-circuits before firing PUT', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit service GFC Hair'));
    const radiusInput = screen.getByDisplayValue('25');
    await user.clear(radiusInput);
    await user.type(radiusInput, '-5');

    const before = fetchApi.mock.calls.filter(
      ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
    ).length;
    await user.click(screen.getByRole('button', { name: /^Save$/i }));
    await new Promise((r) => setTimeout(r, 0));
    const after = fetchApi.mock.calls.filter(
      ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
    ).length;
    expect(after).toBe(before);
  });

  it('editing description field round-trips into the PUT body', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    await user.click(screen.getByLabelText('Edit service GFC Hair'));
    // Description textarea is the only textarea inside the edit form.
    const textarea = document.querySelector('textarea');
    expect(textarea).toBeTruthy();
    await user.type(textarea, 'Premium graft service for hair restoration.');

    await user.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => {
      const putCall = fetchApi.mock.calls.find(
        ([url, opts]) => url === '/api/wellness/services/10' && opts?.method === 'PUT'
      );
      expect(putCall).toBeTruthy();
      const body = JSON.parse(putCall[1].body);
      expect(body.description).toMatch(/Premium graft service/);
    });
  });
});

describe('<Packages /> — PackageBuilder dynamic recompute', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('changing the sessions slider recomputes gross / savings / net', async () => {
    render(<MemoryRouter initialEntries={['/wellness/packages?tab=create']}><Packages /></MemoryRouter>);
    await screen.findByText(/Build a package/i);
    await chooseFirstPackageService();
    await waitFor(() => expect(screen.getByText(/51,000/)).toBeInTheDocument());

    // Sessions slider is the first range input
    const sliders = document.querySelectorAll('input[type="range"]');
    expect(sliders.length).toBe(2);
    // jsdom: fireEvent change instead of user.type (range input is non-typable)
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.change(sliders[0], { target: { value: '10' } });

    // 8500 * 10 = 85,000 ; discount 15% = 12,750 ; net = 72,250
    await waitFor(() => expect(screen.getByText(/85,000/)).toBeInTheDocument());
    expect(screen.getByText(/12,750/)).toBeInTheDocument();
  });

  it('changing discount to 0 yields gross === net (no savings)', async () => {
    render(<MemoryRouter initialEntries={['/wellness/packages?tab=create']}><Packages /></MemoryRouter>);
    await screen.findByText(/Build a package/i);
    await chooseFirstPackageService();
    await waitFor(() => expect(screen.getByText(/51,000/)).toBeInTheDocument());

    // Discount slider is the second range input
    const sliders = document.querySelectorAll('input[type="range"]');
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.change(sliders[1], { target: { value: '0' } });

    // gross = 51,000, savings = 0, net = 51,000 — gross + net both show 51,000
    await waitFor(() => {
      const matches = screen.getAllByText(/51,000/);
      // At least gross row + net row both render 51,000 → ≥ 2 matches.
      expect(matches.length).toBeGreaterThanOrEqual(2);
    });
    // Discount label updated to 0% — the value is rendered inside <strong>,
    // separate text node from the "Discount:" prefix, so query the <strong>.
    const strongs = Array.from(document.querySelectorAll('strong'));
    const discountStrong = strongs.find((s) => s.textContent === '0%');
    expect(discountStrong).toBeTruthy();
  });

  it('package builder shows "No services available" when services list is empty', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/wellness/services')) return Promise.resolve([]);
      if (url === '/api/wellness/activetreatment') return Promise.resolve({ data: [] });
      return Promise.resolve({});
    });
    render(
      <MemoryRouter initialEntries={['/wellness/packages?tab=create']}>
        <Packages />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText(/Build a package/i)).toBeInTheDocument());

    // The picker is replaced by a "No services available" notice AND the
    // summary shows its empty-selection placeholder.
    expect(screen.getByText(/No services available/i)).toBeInTheDocument();
    expect(screen.getByText(/Pick one or more services to see pricing/i)).toBeInTheDocument();
  });
});

/**
 * Multi-service packages.
 *
 * `sessions` repeats the WHOLE bundle, so the gross is the summed per-session
 * price × sessions. A one-service package must still price exactly as it did
 * before multi-select landed — that back-compat is what the first test pins.
 */
describe('<Packages /> — PackageBuilder multi-service selection', () => {
  const TWO_HIGH_TIER = [
    { id: 21, name: 'Alpha Peel', category: 'aesthetics', ticketTier: 'high', basePrice: 1000, durationMin: 30, targetRadiusKm: 10, isActive: true },
    { id: 22, name: 'Beta Laser', category: 'aesthetics', ticketTier: 'high', basePrice: 2000, durationMin: 45, targetRadiusKm: 10, isActive: true },
  ];

  beforeEach(() => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/wellness/services')) return Promise.resolve(TWO_HIGH_TIER);
      if (url.startsWith('/api/wellness/patients?')) {
        return Promise.resolve({ patients: [{ id: 77, name: 'Asha Iyer' }], total: 1 });
      }
      if (url === '/api/wellness/activetreatment') return Promise.resolve({ data: [] });
      return Promise.resolve({});
    });
  });

  const openPackages = async () => {
    render(
      <MemoryRouter initialEntries={['/wellness/packages?tab=create']}>
        <Packages />
      </MemoryRouter>
    );
    // "Build a package" renders before the services fetch resolves, so waiting
    // on it alone races the default selection. "Package price" only appears
    // once a service is selected and priced.
    await screen.findByText(/Build a package/i);
    await chooseFirstPackageService();
    await screen.findByText(/Package price/i);
  };

  it('prices the explicitly selected first service', async () => {
    await openPackages();

    // 1000 × 6 sessions = 6,000 gross; 15% = 900; net 5,100.
    expect(screen.getByText(/Per session$/i)).toBeInTheDocument();
    expect(screen.getByText(/6,000/)).toBeInTheDocument();
    expect(screen.getByText(/900/)).toBeInTheDocument();
    expect(screen.getAllByText(/5,100/).length).toBeGreaterThanOrEqual(1);
  });

  it('sums the per-session price across every selected service', async () => {
    const user = userEvent.setup();
    await openPackages();

    // Open the multi-select and add the second service.
    // Scope to the dropdown: the selection chip also renders a
    // 'Remove Alpha Peel' button, so an unscoped name match is ambiguous.
    await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
    const checkboxes = document.querySelectorAll('input[type="checkbox"]');
    expect(checkboxes.length).toBe(2);
    await user.click(checkboxes[1]);

    await waitFor(() =>
      expect(screen.getByText(/Per session \(2 services\)/i)).toBeInTheDocument(),
    );
    // (1000 + 2000) × 6 = 18,000 gross; 15% = 2,700; net 15,300.
    expect(screen.getByText(/3,000/)).toBeInTheDocument();
    expect(screen.getByText(/18,000/)).toBeInTheDocument();
    expect(screen.getByText(/2,700/)).toBeInTheDocument();
    expect(screen.getAllByText(/15,300/).length).toBeGreaterThanOrEqual(1);
  });

  it('itemises each bundled service and names them all in the pitch', async () => {
    const user = userEvent.setup();
    await openPackages();

    // Scope to the dropdown: the selection chip also renders a
    // 'Remove Alpha Peel' button, so an unscoped name match is ambiguous.
    await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
    const checkboxes = document.querySelectorAll('input[type="checkbox"]');
    await user.click(checkboxes[1]);

    await waitFor(() =>
      // The pitch now names each service with its own run, because a package
      // can be 3 of one and 2 of another rather than a flat multiple.
      expect(screen.getByText(/Alpha Peel × 6 \+ Beta Laser × 6 \(12 sessions\)/i)).toBeInTheDocument(),
    );
  });

  it('prices each service on its own run — 3 of one, 2 of the other', async () => {
    // The point of the split: 5 sessions that are 3 of one treatment and 2 of
    // another cost 3xA + 2xB, not a flat multiple of the bundle.
    const user = userEvent.setup();
    await openPackages();

    await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
    const checkboxes = document.querySelectorAll('input[type="checkbox"]');
    await user.click(checkboxes[1]);
    await waitFor(() => expect(screen.getByTestId('package-service-sessions-22')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('package-service-sessions-21'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('package-service-sessions-22'), { target: { value: '2' } });

    // 1000x3 + 2000x2 = 7,000 gross; 15% = 1,050; net 5,950.
    await waitFor(() => expect(screen.getByText(/7,000/)).toBeInTheDocument());
    expect(screen.getByText(/1,050/)).toBeInTheDocument();
    expect(screen.getAllByText(/5,950/).length).toBeGreaterThanOrEqual(1);
    // Five sittings in total, and no single "per session" price to quote.
    expect(screen.getByText(/Total sessions/i)).toBeInTheDocument();
    expect(screen.queryByText(/Per session/i)).not.toBeInTheDocument();
  });

  it('itemises the split with each service run', async () => {
    const user = userEvent.setup();
    await openPackages();
    await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
    await user.click(document.querySelectorAll('input[type="checkbox"]')[1]);
    await waitFor(() => expect(screen.getByTestId('package-service-sessions-22')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('package-service-sessions-21'), { target: { value: '3' } });

    // Exact strings: the pitch line below also contains "Alpha Peel × 3".
    await waitFor(() => expect(screen.getByText('Alpha Peel × 3')).toBeInTheDocument());
    expect(screen.getByText('Beta Laser × 6')).toBeInTheDocument();
    // 1000x3 = 3,000 and 2000x6 = 12,000, priced per service.
    expect(screen.getByText(/^₹3,000$/)).toBeInTheDocument();
    expect(screen.getByText(/^₹12,000$/)).toBeInTheDocument();
  });

  it('the slider still sets every service at once', async () => {
    // It is the common case, and it is what the single number always meant.
    const user = userEvent.setup();
    await openPackages();
    await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
    await user.click(document.querySelectorAll('input[type="checkbox"]')[1]);
    await waitFor(() => expect(screen.getByTestId('package-service-sessions-22')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('package-service-sessions-21'), { target: { value: '2' } });
    await waitFor(() => expect(screen.getByTestId('package-service-sessions-21')).toHaveValue(2));

    const sliders = document.querySelectorAll('input[type="range"]');
    fireEvent.change(sliders[0], { target: { value: '4' } });

    await waitFor(() => expect(screen.getByTestId('package-service-sessions-21')).toHaveValue(4));
    expect(screen.getByTestId('package-service-sessions-22')).toHaveValue(4);
  });

  it('labels the slider with the slider value, not the total', async () => {
    // The bug this pins: the label read "Sessions: 16" directly above a thumb
    // sitting on 8. The label belongs to the slider; the totals get their own
    // line underneath, where they cannot be misread as the slider's value.
    const user = userEvent.setup();
    await openPackages();
    await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
    await user.click(document.querySelectorAll('input[type="checkbox"]')[1]);
    await waitFor(() => expect(screen.getByTestId('package-service-sessions-22')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('package-service-sessions-21'), { target: { value: '1' } });
    fireEvent.change(screen.getByTestId('package-service-sessions-22'), { target: { value: '7' } });

    await waitFor(() =>
      expect(screen.getByTestId('package-total-sessions')).toHaveTextContent('8'),
    );
    // The slider still reads its own value, and says what it does to a split.
    expect(screen.getByTestId('package-sessions-each')).toHaveTextContent('6');
    expect(screen.getByText(/Set every service to/i)).toBeInTheDocument();
    // Both counts, spelled out together.
    expect(screen.getByTestId('package-sessions-summary')).toHaveTextContent(
      /1 \+ 7 = 8 sessions across 2 services, booked as 7 visits/,
    );
  });

  it('says it plainly when a single service is selected', async () => {
    await openPackages();
    // One service: slider, sessions and visits are all 6, so no arithmetic is
    // spelled out and the label stays "Sessions".
    expect(screen.getByTestId('package-sessions-each')).toHaveTextContent('6');
    expect(screen.getByTestId('package-total-sessions')).toHaveTextContent('6');
    expect(screen.getByTestId('package-visit-count')).toHaveTextContent('6');
    expect(screen.queryByText(/across .* services/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Set every service to/i)).not.toBeInTheDocument();
  });

  describe('the hints on the counts', () => {
    it('explains what dragging the slider does to a split', async () => {
      const user = userEvent.setup();
      await openPackages();
      await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
      await user.click(document.querySelectorAll('input[type="checkbox"]')[1]);
      await waitFor(() => expect(screen.getByTestId('package-service-sessions-22')).toBeInTheDocument());

      // Hidden until asked for — it is an explanation, not a warning.
      expect(screen.queryByTestId('package-sessions-hint-bubble')).not.toBeInTheDocument();

      await user.hover(screen.getByTestId('package-sessions-hint'));

      const bubble = await screen.findByTestId('package-sessions-hint-bubble');
      expect(bubble).toHaveTextContent(/overwrites a split/i);
      expect(bubble).toHaveTextContent(/type into the box on its chip/i);
    });

    it('explains sessions against visits when they differ', async () => {
      const user = userEvent.setup();
      await openPackages();
      await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
      await user.click(document.querySelectorAll('input[type="checkbox"]')[1]);
      await waitFor(() => expect(screen.getByTestId('package-service-sessions-22')).toBeInTheDocument());
      fireEvent.change(screen.getByTestId('package-service-sessions-21'), { target: { value: '3' } });
      fireEvent.change(screen.getByTestId('package-service-sessions-22'), { target: { value: '4' } });
      await waitFor(() => expect(screen.getByTestId('package-visit-count')).toHaveTextContent('4'));

      await user.hover(screen.getByTestId('package-totals-hint'));

      const bubble = await screen.findByTestId('package-totals-hint-bubble');
      expect(bubble).toHaveTextContent(/7 treatment runs is what the price is built from/i);
      expect(bubble).toHaveTextContent(/4 appointments/i);
    });

    it('the hint opens on a tap as well as a hover', async () => {
      // Hover does not exist on a tablet, which is what the front desk uses.
      // A tap fires mouseover first, so the click must OPEN rather than
      // toggle — a toggle would open and close in the same gesture and the
      // tablet would show nothing at all.
      const user = userEvent.setup();
      await openPackages();

      await user.click(screen.getByTestId('package-sessions-hint'));
      expect(await screen.findByTestId('package-sessions-hint-bubble')).toBeInTheDocument();

      await user.click(screen.getByTestId('package-sessions-hint'));
      expect(screen.getByTestId('package-sessions-hint-bubble')).toBeInTheDocument();
    });

    it('the hint closes on Escape and on leaving it', async () => {
      const user = userEvent.setup();
      await openPackages();

      await user.hover(screen.getByTestId('package-sessions-hint'));
      expect(await screen.findByTestId('package-sessions-hint-bubble')).toBeInTheDocument();

      await user.unhover(screen.getByTestId('package-sessions-hint'));
      await waitFor(() =>
        expect(screen.queryByTestId('package-sessions-hint-bubble')).not.toBeInTheDocument(),
      );

      screen.getByTestId('package-sessions-hint').focus();
      expect(await screen.findByTestId('package-sessions-hint-bubble')).toBeInTheDocument();

      await user.keyboard('{Escape}');
      await waitFor(() =>
        expect(screen.queryByTestId('package-sessions-hint-bubble')).not.toBeInTheDocument(),
      );
    });

    it('the hint button never submits the form', async () => {
      const user = userEvent.setup();
      await openPackages();

      await user.click(screen.getByTestId('package-sessions-hint'));

      const posts = fetchApi.mock.calls.filter(([, opts]) => opts?.method === 'POST');
      expect(posts).toHaveLength(0);
    });
  });

  /**
   * 3 runs of one service and 4 of the other is 7 runs however they are
   * delivered — but the patient attends either 4 appointments (three with both
   * services, one with the leftover) or 7 (one service each). The clinic
   * chooses, and the choice is what the session counter counts down.
   */
  describe('delivering the runs — together or one per visit', () => {
    const pickBoth = async (user) => {
      await openPackages();
      await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
      await user.click(document.querySelectorAll('input[type="checkbox"]')[1]);
      await waitFor(() => expect(screen.getByTestId('package-service-sessions-22')).toBeInTheDocument());
      fireEvent.change(screen.getByTestId('package-service-sessions-21'), { target: { value: '3' } });
      fireEvent.change(screen.getByTestId('package-service-sessions-22'), { target: { value: '4' } });
      await waitFor(() => expect(screen.getByTestId('package-total-sessions')).toHaveTextContent('7'));
    };

    it('defaults to sharing a visit — 3 + 4 is four appointments', async () => {
      const user = userEvent.setup();
      await pickBoth(user);

      expect(screen.getByTestId('package-session-mode-combined')).toBeChecked();
      expect(screen.getByTestId('package-visits')).toHaveTextContent('4');
      // The runs are still seven; only the packing changed.
      expect(screen.getByTestId('package-total-sessions')).toHaveTextContent('7');
    });

    it('one service per visit makes the same runs seven appointments', async () => {
      const user = userEvent.setup();
      await pickBoth(user);

      await user.click(screen.getByTestId('package-session-mode-separate'));

      await waitFor(() => expect(screen.getByTestId('package-total-sessions')).toHaveTextContent('7'));
      // Runs and visits agree, so the extra row drops away rather than
      // printing 7 twice.
      expect(screen.queryByTestId('package-visits')).not.toBeInTheDocument();
    });

    it('the price does not move with the packing — only the visit count', async () => {
      const user = userEvent.setup();
      await pickBoth(user);

      // 1000x3 + 2000x4 = 11,000 gross; 15% off = 9,350.
      expect(screen.getByText(/11,000/)).toBeInTheDocument();
      const before = screen.getAllByText(/9,350/).length;

      await user.click(screen.getByTestId('package-session-mode-separate'));

      await waitFor(() => expect(screen.getByTestId('package-session-mode-separate')).toBeChecked());
      expect(screen.getByText(/11,000/)).toBeInTheDocument();
      expect(screen.getAllByText(/9,350/).length).toBe(before);
    });

    it('sends the chosen packing with the package', async () => {
      const user = userEvent.setup();
      await pickBoth(user);
      await user.click(screen.getByTestId('package-session-mode-separate'));
      await user.type(screen.getByTestId('package-name-input'), 'Split Bundle');
      await user.click(screen.getByTestId('package-save'));

      await waitFor(() => {
        const post = fetchApi.mock.calls.find(
          ([url, opts]) => url === '/api/wellness/packages' && opts?.method === 'POST',
        );
        expect(post).toBeTruthy();
        const body = JSON.parse(post[1].body);
        expect(body.sessionMode).toBe('separate');
        expect(body.serviceSessions).toEqual({ 21: 3, 22: 4 });
      });
    });

    it('assigns a saved package to the selected patient', async () => {
      const user = userEvent.setup();
      fetchApi.mockImplementation((url, options) => {
        if (url.startsWith('/api/wellness/services')) return Promise.resolve(TWO_HIGH_TIER);
        if (url.startsWith('/api/wellness/patients?')) {
          return Promise.resolve({ patients: [{ id: 77, name: 'Asha Iyer' }], total: 1 });
        }
        if (url === '/api/wellness/packages' && options?.method === 'POST') {
          return Promise.resolve({ id: 88, assignedTreatmentPlan: { id: 99, patientId: 77 } });
        }
        if (url === '/api/wellness/activetreatment') {
          return Promise.resolve({
            data: [{
              id: 99,
              name: 'Asha Hair Plan',
              status: 'active',
              totalSessions: 6,
              completedSessions: 0,
              totalPrice: 5100,
              patient: { name: 'Asha Iyer' },
            }],
          });
        }
        return Promise.resolve({});
      });
      await openPackages();
      expect(screen.queryByRole('searchbox', { name: 'Search patients to assign' })).not.toBeInTheDocument();
      await user.click(screen.getByTestId('package-patient-select'));
      const patientMenu = await screen.findByTestId('package-patient-select-menu');
      expect(within(patientMenu).getByRole('searchbox', { name: 'Search patients to assign' })).toBeInTheDocument();
      expect(patientMenu).toHaveStyle({ position: 'fixed', overflow: 'hidden' });
      expect(Number.parseFloat(patientMenu.style.maxHeight)).toBeGreaterThan(0);
      expect(Number.parseFloat(patientMenu.style.maxHeight)).toBeLessThanOrEqual(window.innerHeight);
      expect(within(patientMenu).getByRole('listbox')).toHaveStyle({ overflowY: 'auto' });
      await user.click(screen.getByRole('option', { name: /Asha Iyer/ }));
      await user.type(screen.getByTestId('package-name-input'), 'Asha Hair Plan');
      await user.click(screen.getByTestId('package-save'));

      await waitFor(() => {
        const post = fetchApi.mock.calls.find(
          ([url, opts]) => url === '/api/wellness/packages' && opts?.method === 'POST',
        );
        expect(post).toBeTruthy();
        expect(JSON.parse(post[1].body).patientId).toBe(77);
      });
      expect(await screen.findByText('Asha Hair Plan')).toBeInTheDocument();
    });

    it('offers no packing choice for a single service — there is nothing to combine', async () => {
      await openPackages();
      expect(screen.queryByTestId('package-session-mode')).not.toBeInTheDocument();
    });
  });

  /**
   * The count box has to be typeable. Clamping on every keystroke meant
   * clearing it to type "5" read as 0, clamped back to 1, and you ended up
   * with 15 — there was no way to reach 5 at all.
   */
  describe('typing a session count', () => {
    const openWithBox = async () => {
      await openPackages();
      return screen.getByTestId('package-service-sessions-21');
    };

    it('clearing the box does not snap it back to 1', async () => {
      const box = await openWithBox();
      fireEvent.change(box, { target: { value: '' } });
      expect(box).toHaveValue(null);
    });

    it('clear then type 5 gives 5, not 15', async () => {
      const box = await openWithBox();
      fireEvent.change(box, { target: { value: '' } });
      fireEvent.change(box, { target: { value: '5' } });

      expect(box).toHaveValue(5);
      await waitFor(() =>
        expect(screen.getByTestId('package-total-sessions')).toHaveTextContent('5'),
      );
    });

    it('prices live while a valid number is being typed', async () => {
      const box = await openWithBox();
      fireEvent.change(box, { target: { value: '' } });
      fireEvent.change(box, { target: { value: '3' } });

      // 1000 x 3 = 3,000 gross.
      await waitFor(() => expect(screen.getByText(/3,000/)).toBeInTheDocument());
    });

    it('an emptied box falls back to its last real value on blur', async () => {
      const box = await openWithBox();
      fireEvent.change(box, { target: { value: '4' } });
      fireEvent.change(box, { target: { value: '' } });
      fireEvent.blur(box);

      expect(box).toHaveValue(4);
    });

    it('clamps an out-of-range number on blur rather than mid-keystroke', async () => {
      const box = await openWithBox();
      fireEvent.change(box, { target: { value: '0' } });
      // Still shown as typed — clamping here is what broke the field.
      expect(box).toHaveValue(0);

      fireEvent.blur(box);
      expect(box).toHaveValue(1);
    });

    it('caps at 60 on blur', async () => {
      const box = await openWithBox();
      fireEvent.change(box, { target: { value: '999' } });
      fireEvent.blur(box);

      expect(box).toHaveValue(60);
    });

    it('the slider follows the number that was typed', async () => {
      // The bug this pins: the header read "SESSIONS: 3" while the only
      // service on the package said 1.
      const box = await openWithBox();
      fireEvent.change(box, { target: { value: '' } });
      fireEvent.change(box, { target: { value: '5' } });

      await waitFor(() => expect(screen.getByTestId('package-sessions-each')).toHaveTextContent('5'));
      expect(document.querySelectorAll('input[type="range"]')[0]).toHaveValue('5');
    });

    it('dragging the slider clears a half-typed box', async () => {
      const box = await openWithBox();
      fireEvent.change(box, { target: { value: '' } });

      fireEvent.change(document.querySelectorAll('input[type="range"]')[0], { target: { value: '9' } });

      await waitFor(() => expect(screen.getByTestId('package-service-sessions-21')).toHaveValue(9));
    });
  });

  it('sends the split with the saved package', async () => {
    const user = userEvent.setup();
    await openPackages();
    await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
    await user.click(document.querySelectorAll('input[type="checkbox"]')[1]);
    await waitFor(() => expect(screen.getByTestId('package-service-sessions-22')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('package-service-sessions-21'), { target: { value: '3' } });
    fireEvent.change(screen.getByTestId('package-service-sessions-22'), { target: { value: '2' } });
    await user.type(screen.getByTestId('package-name-input'), 'Split Bundle');
    await user.click(screen.getByTestId('package-save'));

    await waitFor(() => {
      const post = fetchApi.mock.calls.find(
        ([url, opts]) => url === '/api/wellness/packages' && opts?.method === 'POST',
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(post[1].body).serviceSessions).toEqual({ 21: 3, 22: 2 });
    });
  });

  it('a bundled service can be removed from its chip', async () => {
    const user = userEvent.setup();
    await openPackages();

    // Scope to the dropdown: the selection chip also renders a
    // 'Remove Alpha Peel' button, so an unscoped name match is ambiguous.
    await user.click(within(screen.getByTestId('package-service-select')).getByRole('button'));
    const checkboxes = document.querySelectorAll('input[type="checkbox"]');
    await user.click(checkboxes[1]);
    await waitFor(() =>
      expect(screen.getByText(/Per session \(2 services\)/i)).toBeInTheDocument(),
    );

    // Close the portal menu, then drop one service via its chip.
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: /Remove Beta Laser/i }));

    await waitFor(() =>
      expect(screen.queryByText(/Per session \(2 services\)/i)).not.toBeInTheDocument(),
    );
    expect(screen.getByText(/Per session$/i)).toBeInTheDocument();
  });
});

describe('<Packages /> — PackageBuilder tax, validity and sell-by', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-27T12:00:00'));
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
    notify.success.mockReset();
    notify.error.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const openBuilder = async (user) => {
    render(<MemoryRouter><Packages /></MemoryRouter>);
    await screen.findByText(/Build a package/i);
    await chooseFirstPackageService();
    await waitFor(() => expect(screen.getByText(/51,000/)).toBeInTheDocument());
  };

  const pickFrom = async (user, testId, optionLabel) => {
    const trigger = within(screen.getByTestId(testId)).getByRole('button');
    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: optionLabel }));
  };

  it('adds the selected tax on top of the package price rather than inside it', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await openBuilder(user);

    // Default bundle: 8500 × 6 = 51,000 gross, 15% off → 43,350 net.
    expect(screen.getByText(/Package price$/i)).toBeInTheDocument();
    await pickFrom(user, 'package-tax-select', 'GST 18%');

    // The stored price stays pre-tax; the customer-facing total is derived.
    await waitFor(() => expect(screen.getByText(/Package price \(pre-tax\)/i)).toBeInTheDocument());
    expect(screen.getByText(/Tax \(18%\)/)).toBeInTheDocument();
    expect(screen.getByText(/7,803/)).toBeInTheDocument(); // 43,350 × 18%
    // 43,350 + 7,803 shows twice: the "Customer pays" row and the sales pitch,
    // which has to quote the tax-inclusive figure a customer would hear.
    expect(screen.getAllByText(/51,153/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/incl\. tax/i)).toBeInTheDocument();
  });

  it('sends tax, validity and sell-by with the saved package', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await openBuilder(user);

    await user.type(screen.getByTestId('package-name-input'), 'Glow Season Bundle');
    await pickFrom(user, 'package-tax-select', 'GST 18%');
    await pickFrom(user, 'package-validity-select', '6 Months');
    fireEvent.change(screen.getByTestId('package-sell-by-input'), { target: { value: '2026-12-31' } });

    await user.click(screen.getByTestId('package-save'));

    await waitFor(() => {
      const post = fetchApi.mock.calls.find(
        ([url, opts]) => url === '/api/wellness/packages' && opts?.method === 'POST',
      );
      expect(post).toBeTruthy();
      const body = JSON.parse(post[1].body);
      expect(body).toMatchObject({
        name: 'Glow Season Bundle',
        taxPercent: 18,
        validityDays: 180,      // "6 Months" is stored as a day count
        sellByDate: '2026-12-31',
      });
    });
  });

  it('omits validity and sell-by when they are left alone', async () => {
    // No expiry and no sell-by is the default, and has to reach the API as an
    // explicit null rather than an empty string the validator would reject.
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await openBuilder(user);

    await user.type(screen.getByTestId('package-name-input'), 'Plain Bundle');
    await user.click(screen.getByTestId('package-save'));

    await waitFor(() => {
      const post = fetchApi.mock.calls.find(
        ([url, opts]) => url === '/api/wellness/packages' && opts?.method === 'POST',
      );
      expect(post).toBeTruthy();
      const body = JSON.parse(post[1].body);
      expect(body.taxPercent).toBe(0);
      expect(body.validityDays).toBeNull();
      expect(body.sellByDate).toBeNull();
    });
  });

  it('blocks saving a package with a past sell-by date', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await openBuilder(user);

    await user.type(screen.getByTestId('package-name-input'), 'Expired Bundle');
    fireEvent.change(screen.getByTestId('package-sell-by-input'), { target: { value: '2026-08-26' } });

    await user.click(screen.getByTestId('package-save'));

    expect(notify.error).toHaveBeenCalledWith('Sell-by date cannot be in the past');
    const packagePosts = fetchApi.mock.calls.filter(
      ([url, opts]) => url === '/api/wellness/packages' && opts?.method === 'POST',
    );
    expect(packagePosts).toHaveLength(0);
  });

  it('does not offer past dates in the builder sell-by input', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await openBuilder(user);

    expect(screen.getByTestId('package-sell-by-input')).toHaveAttribute('min', '2026-08-27');
  });
});

describe('<Services /> and <Packages /> — package audience', () => {
  const LIVE_PACKAGE = {
    id: 3,
    name: 'Strict removal',
    serviceIds: [10],
    services: [{ id: 10, name: 'GFC Hair', basePrice: 8500 }],
    missingServiceIds: [],
    sessions: 4,
    discountPercent: 15,
    grossPrice: 59992,
    price: 50993,
    isActive: true,
    isPublic: true,
    ownedPlan: {
      id: 80,
      status: 'active',
      paymentStatus: 'unpaid',
      totalSessions: 4,
      completedSessions: 1,
      totalPrice: 50993,
      startedAt: '2026-11-01T00:00:00.000Z',
      nextDueAt: '2099-12-31T00:00:00.000Z',
    },
  };
  const UNASSIGNED_PACKAGE = {
    ...LIVE_PACKAGE,
    id: 4,
    name: 'Public catalog package',
    ownedPlan: null,
  };

  const renderAs = async ({ userType, role, canWrite }) => {
    usePermissionsMock.mockReturnValue({
      ...FULL_PERMS,
      userType,
      hasPermission: (module, action) => canWrite || (
        userType === 'CUSTOMER' && module === 'wellness_my_packages' && action === 'read'
      ),
    });
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/wellness/services')) return Promise.resolve(services);
      if (url === '/api/wellness/packages?mine=true') return Promise.resolve({ packages: [LIVE_PACKAGE, UNASSIGNED_PACKAGE] });
      if (url === '/api/wellness/packages') return Promise.resolve({ packages: [LIVE_PACKAGE, UNASSIGNED_PACKAGE] });
      if (url === '/api/wellness/activetreatment') return Promise.resolve({ data: [] });
      if (url === '/api/wellness/packages/session-requests') return Promise.resolve({ requests: [] });
      return Promise.resolve({});
    });
    const user = userEvent.setup();
    if (userType === 'CUSTOMER') {
      render(
        <AuthContext.Provider value={{ user: { role }, tenant: { name: 'Clinic' } }}>
          <MemoryRouter><Services /></MemoryRouter>
        </AuthContext.Provider>,
      );
      await screen.findByText('GFC Hair');
      expect(screen.getByRole('button', { name: 'Catalog' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /^My Packages$/i }));
      return user;
    }

    render(
      <AuthContext.Provider value={{ user: { role }, tenant: { name: 'Clinic' } }}>
        <MemoryRouter initialEntries={[`/wellness/packages?tab=${canWrite ? 'create' : 'offered'}`]}>
          <Packages />
        </MemoryRouter>
      </AuthContext.Provider>,
    );
    return user;
  };

  afterEach(() => {
    usePermissionsMock.mockReturnValue(FULL_PERMS);
  });

  it('shows customers only their assigned packages under My Packages', async () => {
    await renderAs({ userType: 'CUSTOMER', role: 'CUSTOMER', canWrite: false });

    expect(await screen.findByTestId('package-card-3')).toBeInTheDocument();
    expect(screen.getByText('Payment due')).toBeInTheDocument();
    expect(screen.queryByTestId('package-card-4')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay ₹50,993' })).toBeInTheDocument();
    expect(screen.queryByText(/request a session/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'My Packages' })).toBeInTheDocument();
    expect(screen.queryByText(/Build a package/i)).not.toBeInTheDocument();
  });

  it('lets staff view offers without customer purchase controls', async () => {
    await renderAs({ userType: 'STAFF', role: 'USER', canWrite: false });

    expect(await screen.findByText('Strict removal')).toBeInTheDocument();
    expect(screen.queryByTestId('package-buy-3')).not.toBeInTheDocument();
    expect(screen.queryByText(/Build a package/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('package-publish-3')).not.toBeInTheDocument();
  });

  it('shows the package builder to staff with services.write', async () => {
    await renderAs({ userType: 'STAFF', role: 'ADMIN', canWrite: true });

    expect(await screen.findByText(/Build a package/i)).toBeInTheDocument();
    expect(screen.queryByTestId('package-buy-3')).not.toBeInTheDocument();
  });
});
describe('<Services /> — CSV import modal flow', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('clicking Import CSV opens a dialog containing the file input', async () => {
    const user = userEvent.setup();
    render(<MemoryRouter><Services /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('GFC Hair')).toBeInTheDocument());

    // No file input until the modal opens.
    expect(document.querySelectorAll('input[type="file"]').length).toBe(0);

    await user.click(screen.getByRole('button', { name: /Import Services|^Import CSV$/i }));

    // Dialog now mounted with a file input inside it.
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
    const fileInputs = document.querySelectorAll('input[type="file"]');
    expect(fileInputs.length).toBeGreaterThanOrEqual(1);
    expect(fileInputs[0].accept).toMatch(/csv/);
  });
});

describe('<Packages /> — create tab', () => {
  beforeEach(() => {
    fetchApi.mockReset();
    fetchApi.mockImplementation(defaultFetchRouter);
  });

  it('offers package creation from the dedicated Packages page', async () => {
    render(<MemoryRouter initialEntries={['/wellness/packages?tab=create']}><Packages /></MemoryRouter>);
    expect(await screen.findByText(/Build a package/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Packages' })).toBeInTheDocument();
  });
});

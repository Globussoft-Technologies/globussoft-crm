import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AuthContext } from '../App';

// Use the shared contexts without importing the application's route tree.
vi.mock('../App', () => import('../appContexts'));

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

const navigateMock = vi.fn();
vi.mock('react-router-dom', async () => {
  const real = await vi.importActual('react-router-dom');
  return { ...real, useNavigate: () => navigateMock };
});

const notifyError = vi.fn();
const notifySuccess = vi.fn();
const notifyInfo = vi.fn();
const notifyObj = {
  error: notifyError,
  info: notifyInfo,
  success: notifySuccess,
  confirm: vi.fn(() => Promise.resolve(true)),
};
vi.mock('../utils/notify', () => ({ useNotify: () => notifyObj }));

import LandingSites from '../pages/LandingSites';

let intersectionCallback = null;
beforeEach(() => {
  intersectionCallback = null;
  global.IntersectionObserver = class IntersectionObserver {
    constructor(cb) {
      intersectionCallback = cb;
    }
    observe() {}
    disconnect() {}
    unobserve() {}
    takeRecords() { return []; }
  };
});

function isoAtLocalMonthOffset(monthOffset, day = 1) {
  const now = new Date();
  return new Date(
    now.getFullYear(),
    now.getMonth() + monthOffset,
    day,
    10,
    0,
    0,
    0,
  ).toISOString();
}

function defaultFetchMock(url, opts) {
  const method = (opts && opts.method) || 'GET';
  if (String(url).startsWith('/api/landing-sites') && method === 'GET') {
    return Promise.resolve({ pages: [], pinnedPage: null, hasMore: false, total: 0 });
  }
  if (url === '/api/landing-sites/generate' && method === 'POST') {
    return Promise.resolve({ page: { id: 99 }, generation: { stub: false, verdict: 'passed' } });
  }
  return Promise.resolve([]);
}

const LANDING_SITE_FIXTURE = [
  {
    id: 10,
    title: 'Hair Treatment Launch',
    slug: 'hair-treatment-launch',
    status: 'PUBLISHED',
    visits: 142,
    submissions: 18,
    templateType: 'generic-site-wellness-v1',
    description: 'Live wellness landing site',
    createdAt: isoAtLocalMonthOffset(0, 1),
    updatedAt: isoAtLocalMonthOffset(0, 2),
    publishedAt: isoAtLocalMonthOffset(0, 3),
  },
  {
    id: 11,
    title: 'Hair Consultation Draft',
    slug: 'hair-consultation-draft',
    status: 'DRAFT',
    visits: 12,
    submissions: 2,
    templateType: 'generic-site-wellness-v1',
    description: 'Draft wellness landing site',
    createdAt: isoAtLocalMonthOffset(-1, 4),
    updatedAt: isoAtLocalMonthOffset(-1, 5),
    publishedAt: null,
  },
];

const LANDING_SITE_PAGE_2 = {
  id: 12,
  title: 'Weekend Wellness Reset',
  slug: 'weekend-wellness-reset',
  status: 'DRAFT',
  visits: 4,
  submissions: 1,
  templateType: 'generic-site-wellness-v1',
  description: 'Second page loaded via infinite scroll',
  createdAt: isoAtLocalMonthOffset(-2, 6),
  updatedAt: isoAtLocalMonthOffset(-2, 7),
  publishedAt: null,
};

function makeLandingSitesResponse(pages, pinnedPage = null, hasMore = false) {
  return { pages, pinnedPage, hasMore, total: pages.length + (pinnedPage ? 1 : 0) };
}

function renderPage(vertical = 'generic') {
  return render(
    <AuthContext.Provider value={{ tenant: { vertical }, user: { tenant: { vertical } } }}>
      <MemoryRouter>
        <LandingSites />
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('<LandingSites /> wellness generate modal', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
    navigateMock.mockReset();
    notifyError.mockReset();
    notifySuccess.mockReset();
    notifyInfo.mockReset();
    notifyObj.confirm.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('scopes stationary cards to the Generic CRM landing-sites page', async () => {
    const { container, unmount } = renderPage('generic');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Landing Sites' })).toBeInTheDocument());
    expect(container.querySelector('.landing-sites-page')).toHaveClass('landing-sites-page--generic');

    unmount();
    const wellness = renderPage('wellness');
    await waitFor(() => expect(screen.getByText('Landing Site Library')).toBeInTheDocument());
    expect(wellness.container.querySelector('.landing-sites-page')).not.toHaveClass('landing-sites-page--generic');
  });

  it('moves all Generic Landing Sites description copy into the title tooltip while preserving wellness copy', async () => {
    const generic = renderPage('generic');
    await screen.findByText('Landing Sites');
    expect(screen.queryByText('Build no-code landing sites for any sector')).not.toBeInTheDocument();
    expect(screen.queryByText('Landing Site Library')).not.toBeInTheDocument();
    expect(screen.queryByText('Browse, publish, and manage your generic landing sites.')).not.toBeInTheDocument();

    const pageInfo = screen.getByRole('button', { name: 'Landing Sites help' });
    fireEvent.mouseEnter(pageInfo);
    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Build no-code landing sites for any sector. Browse, publish, and manage your generic landing sites.',
    );

    generic.unmount();
    renderPage('wellness');
    expect(await screen.findByText('Build no-code landing sites for any sector')).toBeInTheDocument();
    expect(await screen.findByText('Browse, publish, and manage your wellness landing sites.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Landing Sites help' })).not.toBeInTheDocument();
  });

  it('places the Generic CRM created-date filter beside content-sized header actions', async () => {
    renderPage('generic');

    const createBlank = await screen.findByRole('button', { name: /Create Blank/i });
    const generate = screen.getAllByRole('button', { name: /Generate Landing Site/i })[0];
    const header = screen.getByRole('heading', { name: 'Landing Sites' }).closest('header');
    const dateFilter = screen.getByRole('combobox');

    expect(header).toContainElement(dateFilter);
    expect(header).toContainElement(createBlank);
    expect(createBlank).toHaveStyle({ width: 'max-content', height: '28px', padding: '0 0.7rem', boxShadow: 'none' });
    expect(generate).toHaveStyle({ width: 'max-content', height: '28px', padding: '0 0.7rem', boxShadow: 'none' });
    expect(dateFilter).toHaveStyle({ height: '28px', padding: '0 0.6rem' });
    expect(screen.getByRole('heading', { name: 'Landing Sites' })).toHaveStyle({ fontSize: '1.625rem', lineHeight: '28px' });
    expect(header).toHaveStyle({ marginBottom: '0.75rem' });
    expect(screen.queryByText('Filter by created date')).not.toBeInTheDocument();
  });

  it('hides Create Blank for Generic CRM after a blank site exists, even when the filtered list is empty', async () => {
    fetchApiMock.mockImplementation((url, opts) => String(url).startsWith('/api/landing-sites') && (!opts || !opts.method)
      ? Promise.resolve({ pages: [], pinnedPage: null, hasMore: false, total: 0, hasBlankSite: true })
      : defaultFetchMock(url, opts));
    renderPage('generic');

    await screen.findByText('No pages in the selected range.');
    expect(screen.queryByRole('button', { name: /Create Blank/i })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Generate Landing Site/i })[0]).toBeInTheDocument();
  });

  it('keeps Create Blank available for Wellness when its list reports a blank site', async () => {
    fetchApiMock.mockImplementation((url, opts) => String(url).startsWith('/api/landing-sites') && (!opts || !opts.method)
      ? Promise.resolve({ pages: [], pinnedPage: null, hasMore: false, total: 0, hasBlankSite: true })
      : defaultFetchMock(url, opts));
    renderPage('wellness');

    expect(await screen.findByRole('button', { name: /Create Blank/i })).toBeInTheDocument();
  });

  it('renders a fixed wellness text field instead of the sector dropdown', async () => {
    const user = userEvent.setup();
    renderPage('wellness');

    await waitFor(() => expect(screen.getByRole('button', { name: /Generate Landing Site/i })).toBeInTheDocument());
    await user.click(screen.getAllByRole('button', { name: /Generate Landing Site/i })[0]);

    const sectorField = screen.getByRole('textbox', { name: /Sector/i });
    expect(sectorField).toHaveValue('wellness');
    expect(sectorField).toHaveAttribute('readOnly');
    expect(screen.queryByRole('combobox', { name: /Sector/i })).not.toBeInTheDocument();
  });

  it.each(['generic', 'wellness'])('closes the %s generation modal from its header without submitting', async (vertical) => {
    const user = userEvent.setup();
    renderPage(vertical);
    await user.click((await screen.findAllByRole('button', { name: /Generate Landing Site/i }))[0]);
    const dialog = screen.getByRole('dialog', { name: 'Generate Landing Site' });
    const close = within(dialog).getByRole('button', { name: 'Close', exact: true });
    expect(close.closest('.landing-site-generate-modal__header')).toBeInTheDocument();
    await user.click(close);
    expect(screen.queryByRole('dialog', { name: 'Generate Landing Site' })).not.toBeInTheDocument();
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/landing-sites/generate', expect.anything());
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('disables the header close button until generation finishes', async () => {
    let finishGeneration;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/landing-sites/generate' && opts?.method === 'POST') {
        return new Promise((resolve) => { finishGeneration = resolve; });
      }
      return defaultFetchMock(url, opts);
    });
    const user = userEvent.setup();
    renderPage('wellness');
    await user.click((await screen.findAllByRole('button', { name: /Generate Landing Site/i }))[0]);
    await user.type(screen.getByLabelText(/Campaign name/i), 'Rooted Wellness Camp');
    await user.type(screen.getByLabelText(/Campaign goal/i), 'collect registrations');
    await user.type(screen.getByLabelText(/Audience/i), 'members');
    await user.click(screen.getByRole('button', { name: /^Generate$/i }));
    const close = within(screen.getByRole('dialog', { name: 'Generate Landing Site' })).getByRole('button', { name: 'Close', exact: true });
    expect(close).toBeDisabled();
    await user.click(close);
    expect(screen.getByRole('dialog', { name: 'Generate Landing Site' })).toBeInTheDocument();
    await act(async () => finishGeneration({ page: { id: 99 }, generation: { stub: false, verdict: 'passed' } }));
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/landing-sites/builder/99?ai=1'));
  });

  it('posts sectorKey=wellness when generating from the wellness modal', async () => {
    const user = userEvent.setup();
    renderPage('wellness');

    await waitFor(() => expect(screen.getByRole('button', { name: /Generate Landing Site/i })).toBeInTheDocument());
    await user.click(screen.getAllByRole('button', { name: /Generate Landing Site/i })[0]);

    await user.type(screen.getByLabelText(/Campaign name/i), 'Rooted Wellness Camp');
    await user.type(screen.getByLabelText(/Campaign goal/i), 'collect registrations');
    await user.type(screen.getByLabelText(/Audience/i), 'members');

    await user.click(screen.getByRole('button', { name: /^Generate$/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/landing-sites/generate' && opts?.method === 'POST');
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.sectorKey).toBe('wellness');
      expect(body.campaignName).toBe('Rooted Wellness Camp');
      expect(navigateMock).toHaveBeenCalledWith('/landing-sites/builder/99?ai=1');
      expect(notifySuccess).toHaveBeenCalledWith('Landing site generated successfully. Opening the builder.');
    });
  });

  it('pins event date/time to now and rejects past slots before submit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 7, 11, 13, 35, 0));

    const user = userEvent.setup();
    renderPage('wellness');

    await waitFor(() => expect(screen.getByRole('button', { name: /Generate Landing Site/i })).toBeInTheDocument());
    await user.click(screen.getAllByRole('button', { name: /Generate Landing Site/i })[0]);

    const dateInput = screen.getByLabelText(/Event date/i);
    const timeInput = screen.getByLabelText(/Event time/i);
    expect(dateInput).toHaveAttribute('min', '2026-08-11');

    await user.type(screen.getByLabelText(/Campaign name/i), 'Rooted Wellness Camp');
    await user.type(screen.getByLabelText(/Campaign goal/i), 'collect registrations');
    await user.type(screen.getByLabelText(/Audience/i), 'members');

    fireEvent.change(dateInput, { target: { value: '2026-08-11' } });
    expect(timeInput).toHaveAttribute('min', '13:35');

    fireEvent.change(timeInput, { target: { value: '13:34' } });
    await user.click(screen.getByRole('button', { name: /^Generate$/i }));

    await waitFor(() => expect(screen.getAllByText(/event time cannot be earlier than the current time/i).length).toBeGreaterThan(0));
    expect(fetchApiMock.mock.calls.some(([url, opts]) => url === '/api/landing-sites/generate' && opts?.method === 'POST')).toBe(false);
  });
  it('realModeError for Gemini quota exhaustion shows the friendly toast', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      const method = (opts && opts.method) || 'GET';
      if (url === '/api/landing-sites/generate' && method === 'POST') {
        return Promise.resolve({
          page: { id: 777 },
          generation: { stub: false, verdict: 'passed', realModeError: 'Gemini limit has been exhausted. Please try again later.' },
        });
      }
      return defaultFetchMock(url, opts);
    });

    const user = userEvent.setup();
    renderPage('wellness');

    await waitFor(() => expect(screen.getByRole('button', { name: /Generate Landing Site/i })).toBeInTheDocument());
    await user.click(screen.getAllByRole('button', { name: /Generate Landing Site/i })[0]);
    await user.type(screen.getByLabelText(/Campaign name/i), 'Rooted Wellness Camp');
    await user.type(screen.getByLabelText(/Campaign goal/i), 'collect registrations');
    await user.type(screen.getByLabelText(/Audience/i), 'members');
    await user.click(screen.getByRole('button', { name: /^Generate$/i }));

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/landing-sites/builder/777?ai=1'));
    expect(notifyError).toHaveBeenCalledWith('Gemini limit has been exhausted. Please try again later.');
  });

  it('AI_NOT_CONFIGURED failure keeps the modal open with a proper message', async () => {
    const blockedErr = new Error('Your organization has not configured an AI provider yet.');
    blockedErr.status = 503;
    blockedErr.code = 'AI_NOT_CONFIGURED';
    fetchApiMock.mockImplementation((url, opts) => {
      const method = (opts && opts.method) || 'GET';
      if (url === '/api/landing-sites/generate' && method === 'POST') {
        return Promise.reject(blockedErr);
      }
      return defaultFetchMock(url, opts);
    });

    const user = userEvent.setup();
    renderPage('wellness');

    await waitFor(() => expect(screen.getByRole('button', { name: /Generate Landing Site/i })).toBeInTheDocument());
    await user.click(screen.getAllByRole('button', { name: /Generate Landing Site/i })[0]);
    await user.type(screen.getByLabelText(/Campaign name/i), 'Rooted Wellness Camp');
    await user.type(screen.getByLabelText(/Campaign goal/i), 'collect registrations');
    await user.type(screen.getByLabelText(/Audience/i), 'members');
    await user.click(screen.getByRole('button', { name: /^Generate$/i }));

    // Proper in-modal message — not a toast, not a silent stub draft.
    await waitFor(() => expect(screen.getByText(/AI is not configured for this workspace/i)).toBeInTheDocument());
    expect(navigateMock).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledWith(expect.stringMatching(/AI is not configured for this workspace/i));
    // Modal stays open: the Generate button is still rendered.
    expect(screen.getByRole('button', { name: /^Generate$/i })).toBeInTheDocument();
  });

  it('still shows the dropdown for non-wellness tenants', async () => {
    const user = userEvent.setup();
    renderPage('generic');

    await waitFor(() => expect(screen.getByRole('button', { name: /Generate Landing Site/i })).toBeInTheDocument());
    await user.click(screen.getAllByRole('button', { name: /Generate Landing Site/i })[0]);

    const sectorSelect = screen.getByRole('combobox', { name: /Sector/i });
    expect(sectorSelect).toHaveValue('general');
    expect(screen.queryByRole('textbox', { name: /Sector/i })).not.toBeInTheDocument();
  });

  it('uses generic campaign names and copy instead of wellness toolkits', async () => {
    const user = userEvent.setup();
    renderPage('generic');

    await waitFor(() => expect(screen.getByRole('button', { name: /Generate Landing Site/i })).toBeInTheDocument());
    await user.click(screen.getAllByRole('button', { name: /Generate Landing Site/i })[0]);

    expect(screen.getByText('Generic campaign palette')).toBeInTheDocument();
    expect(screen.getByText('Blueprint clarity')).toBeInTheDocument();
    expect(screen.getByText('Conversion flow')).toBeInTheDocument();
    expect(screen.queryByText('Botanical calm')).not.toBeInTheDocument();
    expect(screen.queryByText('Clinical trust')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText('Q4 Product Launch')).toBeInTheDocument();
    expect(screen.getByLabelText(/Business or organization/i)).toHaveAttribute('placeholder', 'Northstar Digital');
    expect(screen.getByLabelText(/Campaign objective/i)).toHaveAttribute('placeholder', 'capture qualified leads');
    expect(screen.getByLabelText(/Target audience/i)).toHaveAttribute('placeholder', 'decision-makers comparing solutions');
    expect(screen.getByLabelText(/Launch date/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Campaign location/i)).toHaveAttribute('placeholder', 'Office, venue, or online');

    await user.click(screen.getByLabelText('Use custom colors'));
    expect(screen.getByText('Custom campaign colors')).toBeInTheDocument();
    expect(screen.queryByText('Custom wellness colors')).not.toBeInTheDocument();
  });

  it('uses the visible field name in the generic campaign objective error', async () => {
    const user = userEvent.setup();
    renderPage('generic');
    await user.click((await screen.findAllByRole('button', { name: /Generate Landing Site/i }))[0]);
    await user.type(screen.getByLabelText(/Campaign name/i), 'Product launch');
    await user.type(screen.getByLabelText(/Business or organization/i), 'Northstar Digital');
    await user.click(screen.getByRole('button', { name: 'Generate', exact: true }));

    expect(notifyError).toHaveBeenCalledWith('Campaign objective is required.');
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/landing-sites/generate', expect.anything());
  });

  it('uses the visible field name in the generic target audience error', async () => {
    const user = userEvent.setup();
    renderPage('generic');
    await user.click((await screen.findAllByRole('button', { name: /Generate Landing Site/i }))[0]);
    await user.type(screen.getByLabelText(/Campaign name/i), 'Product launch');
    await user.type(screen.getByLabelText(/Business or organization/i), 'Northstar Digital');
    await user.type(screen.getByLabelText(/Campaign objective/i), 'Capture leads');
    await user.click(screen.getByRole('button', { name: 'Generate', exact: true }));

    expect(notifyError).toHaveBeenCalledWith('Target audience is required.');
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/landing-sites/generate', expect.anything());
  });

  it('requires the generic business or organization before sending a generation request', async () => {
    const user = userEvent.setup();
    renderPage('generic');
    await user.click((await screen.findAllByRole('button', { name: /Generate Landing Site/i }))[0]);
    await user.type(screen.getByLabelText(/Campaign name/i), 'Product launch');
    await user.type(screen.getByLabelText(/Campaign objective/i), 'Capture leads');
    await user.type(screen.getByLabelText(/Target audience/i), 'Business buyers');
    await user.click(screen.getByRole('button', { name: 'Generate', exact: true }));

    expect(notifyError).toHaveBeenCalledWith('Business or organization is required.');
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/landing-sites/generate', expect.anything());
  });

  it('uses fixed chrome around the scrolling Generic generate form only', async () => {
    const user = userEvent.setup();
    const generic = renderPage('generic');
    await user.click((await screen.findAllByRole('button', { name: /Generate Landing Site/i }))[0]);

    const genericDialog = screen.getByRole('dialog', { name: 'Generate Landing Site' });
    const genericSurface = genericDialog.querySelector('.landing-site-generate-modal');
    expect(genericSurface).toHaveClass('landing-site-generate-modal--generic');
    expect(genericSurface.querySelector('.landing-site-generate-modal__header')).toBeInTheDocument();
    expect(genericSurface.querySelector('.landing-site-generate-modal__body')).toBeInTheDocument();
    expect(genericSurface.querySelector('.landing-site-generate-modal__footer')).toBeInTheDocument();

    generic.unmount();
    renderPage('wellness');
    await user.click((await screen.findAllByRole('button', { name: /Generate Landing Site/i }))[0]);
    expect(
      screen.getByRole('dialog', { name: 'Generate Landing Site' })
        .querySelector('.landing-site-generate-modal'),
    ).not.toHaveClass('landing-site-generate-modal--generic');
  });

  it('filters wellness landing sites by created date and keeps the live page pinned first', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      const method = (opts && opts.method) || 'GET';
      if (String(url).startsWith('/api/landing-sites') && method === 'GET') return Promise.resolve(makeLandingSitesResponse([LANDING_SITE_FIXTURE[1]], LANDING_SITE_FIXTURE[0], false));
      if (url === '/api/landing-sites/templates/list' && method === 'GET') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });
    renderPage('wellness');

    await waitFor(() => expect(screen.getByText('Hair Treatment Launch')).toBeInTheDocument());
    expect(screen.getByText('Pinned - Active Site')).toBeInTheDocument();

    const filterSelect = screen.getByRole('combobox');
    fireEvent.change(filterSelect, { target: { value: 'thisMonth' } });

    await waitFor(() => expect(screen.queryByText('Hair Consultation Draft')).not.toBeInTheDocument());
    expect(screen.getByText('Hair Treatment Launch')).toBeInTheDocument();
    expect(screen.queryByText('Hair Consultation Draft')).toBeNull();
  });
  it('pins the published landing site first while allowing another page to be published', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      const method = (opts && opts.method) || 'GET';
      if (String(url).startsWith('/api/landing-sites') && method === 'GET') return Promise.resolve(makeLandingSitesResponse([LANDING_SITE_FIXTURE[1]], LANDING_SITE_FIXTURE[0], false));
      if (url === '/api/landing-sites/templates/list' && method === 'GET') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });
    renderPage('wellness');

    await waitFor(() => expect(screen.getByText('Hair Treatment Launch')).toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 3, name: 'Hair Treatment Launch' })).toBeInTheDocument();

    const publishButton = screen.getByRole('button', { name: /^Publish$/i });
    expect(publishButton).toBeEnabled();
  });

  it('loads the next page when the infinite-scroll sentinel enters view', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      const method = (opts && opts.method) || 'GET';
      if (String(url).startsWith('/api/landing-sites') && method === 'GET') {
        const isPageTwo = String(url).includes('page=2');
        if (isPageTwo) {
          return Promise.resolve(makeLandingSitesResponse([LANDING_SITE_PAGE_2], LANDING_SITE_FIXTURE[0], false));
        }
        return Promise.resolve(makeLandingSitesResponse([LANDING_SITE_FIXTURE[1]], LANDING_SITE_FIXTURE[0], true));
      }
      if (url === '/api/landing-sites/templates/list' && method === 'GET') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });

    renderPage('wellness');

    await waitFor(() => expect(screen.getByText('Hair Treatment Launch')).toBeInTheDocument());
    expect(screen.queryByText('Weekend Wellness Reset')).not.toBeInTheDocument();

    await act(async () => {
      intersectionCallback?.([{ isIntersecting: true }]);
    });

    await waitFor(() => expect(screen.getByText('Weekend Wellness Reset')).toBeInTheDocument());
  });

  it('removes a deleted landing site without requiring a page refresh', async () => {
    let deleted = false;
    fetchApiMock.mockImplementation((url, opts) => {
      const method = (opts && opts.method) || 'GET';
      if (String(url).startsWith('/api/landing-sites') && method === 'GET') {
        return Promise.resolve(makeLandingSitesResponse(deleted ? [] : [LANDING_SITE_FIXTURE[1]], null, false));
      }
      if (url === `/api/landing-pages/${LANDING_SITE_FIXTURE[1].id}` && method === 'DELETE') {
        deleted = true;
        return Promise.resolve({});
      }
      if (url === '/api/landing-sites/templates/list' && method === 'GET') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });

    const user = userEvent.setup();
    renderPage('wellness');

    await waitFor(() => expect(screen.getByText('Hair Consultation Draft')).toBeInTheDocument());
    await user.click(screen.getByTitle('Delete'));

    await waitFor(() => expect(screen.queryByText('Hair Consultation Draft')).not.toBeInTheDocument());
    expect(fetchApiMock).toHaveBeenCalledWith('/api/landing-pages/11', { method: 'DELETE' });
  });
});


// Use the shared contexts without importing the application's route tree.
vi.mock('../App', () => import('../appContexts'));

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { readFileSync } from 'fs';
import path from 'path';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

const notifyObj = {
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(() => Promise.resolve(true)),
};
vi.mock('../utils/notify', () => ({ useNotify: () => notifyObj }));

import ContactDetail from '../pages/ContactDetail';
import ContactDetailsDrawer from '../components/contact/ContactDetailsDrawer';
import { AuthContext } from '../appContexts';
import { formatDateTime, formatGenericCrmDateTime } from '../utils/date';

const BASE_CONTACT = {
  id: 42,
  name: 'Priya Sharma',
  email: 'priya.sharma@example.com',
  phone: '+91-9000000001',
  title: 'VP Marketing',
  company: 'Acme Retail',
  status: 'Customer',
  aiScore: 85,
  source: 'Website',
  website: 'https://company.example.com',
  webFormSubmissions: [{
    id: 91,
    submittedAt: '2026-10-14T04:30:00.000Z',
    payloadJson: JSON.stringify({
      _meta: {
        tracking: {
          pageUrl: 'https://example.com/pricing',
          location: 'Koramangala, Bengaluru, Karnataka, 560034, India',
        },
      },
    }),
  }],
  deals: [
    { id: 11, title: 'Q3 Renewal', amount: 145000, currency: 'INR', stage: 'won' },
    { id: 12, title: 'Add-on package', amount: 60000, currency: 'INR', stage: 'negotiation' },
  ],
  activities: [
    { id: 1, type: 'Email', description: 'Sent renewal quote', createdAt: '2026-05-20T10:00:00.000Z' },
    { id: 2, type: 'Call', description: 'Followed up on quote', createdAt: '2026-05-22T11:30:00.000Z' },
  ],
};

function makeFetchImpl(overrides = {}) {
  const options = {
    contact: { kind: 'ok', data: BASE_CONTACT },
    activities: { kind: 'ok', data: { data: BASE_CONTACT.activities, total: 2, page: 1, limit: 10, totalPages: 1 } },
    sms: { kind: 'ok', data: [{ id: 601, contactId: 42, body: 'Hello from SMS', direction: 'INBOUND', fromNumber: '+919000000002', contactName: 'Priya Sharma', createdAt: '2026-05-23T10:00:00.000Z' }] },
    emailThreads: { kind: 'ok', data: [{ subject: 'Renewal', messages: [{ id: 701, contactId: 42, body: 'Sent renewal quote', direction: 'OUTBOUND', to: BASE_CONTACT.email, contactName: 'Priya Sharma', createdAt: '2026-05-22T10:00:00.000Z' }] }] },
    staff: { kind: 'ok', data: [] },
    workflow: { kind: 'ok', data: {
      customers: [{
        contactId: 42,
        pickupAddress: 'Kursakanta, Bihar, India',
        assignedPlots: [{ id: 301, name: 'Green Meadows', plotNumber: 'A-17' }],
        currentStage: 'transport',
        currentStatus: 'awaiting_transport',
      }],
    } },
    ...overrides,
  };
  const resolve = (slot) => {
    if (slot.kind === 'throw') return Promise.reject(slot.error || new Error('boom'));
    return Promise.resolve(slot.data);
  };
  return (url, opts) => {
    const method = opts?.method || 'GET';
    if (url === '/api/staff?fields=summary') return resolve(options.staff);
    if (/^\/api\/contacts\/\d+\/activities\?/.test(url)) return resolve(options.activities);
    if (/^\/api\/sms\/messages\?/.test(url)) return resolve(options.sms);
    if (url === '/api/email/threads') return resolve(options.emailThreads);
    if (url === '/api/pickup-plot-inventory/lead-status?contactIds=42') return resolve(options.workflow);
    if (/^\/api\/contacts\/\d+$/.test(url) && method === 'GET') return resolve(options.contact);
    return Promise.resolve([]);
  };
}

function LeadsListStub() {
  const location = useLocation();
  return (
    <div
      data-testid="leads-list-stub"
      data-search={location.search}
      data-state={JSON.stringify(location.state || null)}
    >
      Leads list stub
    </div>
  );
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="current-location">{`${location.pathname}${location.search}`}</div>;
}

beforeEach(() => {
  fetchApiMock.mockReset();
  notifyObj.error.mockReset();
  notifyObj.success.mockReset();
  notifyObj.info.mockReset();
  notifyObj.confirm.mockReset();
  notifyObj.confirm.mockImplementation(() => Promise.resolve(true));
});

function renderPage({ contactId = 42, state, vertical, user, listType = 'contacts', search = '', renderBackdrop = true } = {}) {
  const detailPath = `/${listType}/${contactId}`;
  const page = (
    <MemoryRouter initialEntries={[state ? { pathname: detailPath, search, state } : `${detailPath}${search}`]}>
      <Routes>
        <Route path="/contacts/:id" element={<ContactDetail />} />
        <Route path="/leads/:id" element={<ContactDetail renderBackdrop={renderBackdrop} />} />
        <Route path="/contacts" element={<div data-testid="contacts-list-stub">Contacts list stub</div>} />
        <Route path="/leads" element={<LeadsListStub />} />
        <Route path="/travel/diagnostics" element={<div data-testid="diagnostics-list-stub">Diagnostics list stub</div>} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>
  );
  return render(vertical || user
    ? <AuthContext.Provider value={{ tenant: { vertical }, user }}>{page}</AuthContext.Provider>
    : page);
}

async function getProfile() {
  return within(await screen.findByLabelText('Contact profile'));
}

describe('ContactDetail — current profile contract', () => {
  it('shows a newly saved note in the lead field without refreshing', async () => {
    const noteUpdates = [];
    const onNoteUpdate = (event) => noteUpdates.push(event.detail);
    window.addEventListener('crm:contact-note-updated', onNoteUpdate);
    const previousPrefs = window.localStorage.getItem('cp-overview-prefs');
    window.localStorage.setItem('cp-overview-prefs', JSON.stringify({ visibleFields: { note: true }, fieldOrder: ['note'] }));
    const initialFetch = makeFetchImpl();
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/contacts/42/activities' && options?.method === 'POST') {
        return Promise.resolve({ id: 999, type: 'Note', description: 'Fresh lead note', createdAt: new Date().toISOString() });
      }
      return initialFetch(url, options);
    });
    try {
      renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });
      const profile = await getProfile();
      fireEvent.click(profile.getByRole('button', { name: 'Note' }));
      const dialog = screen.getByRole('dialog', { name: 'Add note' });
      fireEvent.input(within(dialog).getByRole('textbox', { name: 'Note content' }), { target: { innerHTML: 'Fresh lead note' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
      await waitFor(() => expect(profile.getByText('Fresh lead note')).toBeInTheDocument());
      expect(noteUpdates).toEqual([expect.objectContaining({ contactId: '42', activity: expect.objectContaining({ description: 'Fresh lead note' }) })]);
      expect(fetchApiMock.mock.calls.filter(([url]) => /^\/api\/contacts\/42\/activities\?/.test(url))).toHaveLength(1);
    } finally {
      window.removeEventListener('crm:contact-note-updated', onNoteUpdate);
      if (previousPrefs === null) window.localStorage.removeItem('cp-overview-prefs');
      else window.localStorage.setItem('cp-overview-prefs', previousPrefs);
    }
  });
  it('uses side arrows to navigate overflowing lead statuses by the available width', async () => {
    const width = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function () { return this.classList.contains('cp-pipeline') ? 320 : 0; });
    const scrollWidth = vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function () { return this.classList.contains('cp-pipeline') ? 1800 : 0; });
    const originalScrollBy = Element.prototype.scrollBy;
    const scrollBy = vi.fn(function ({ left }) { this.scrollLeft += left; fireEvent.scroll(this); });
    Element.prototype.scrollBy = scrollBy;
    try {
      fetchApiMock.mockImplementation(makeFetchImpl());
      renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });
      const next = await screen.findByRole('button', { name: 'Show next stages' });
      const previous = screen.getByRole('button', { name: 'Show previous stages' });
      expect(previous).toBeDisabled();
      fireEvent.click(next);
      expect(scrollBy).toHaveBeenLastCalledWith({ left: 240, behavior: 'smooth' });
      expect(previous).toBeEnabled();
      fireEvent.click(previous);
      expect(scrollBy).toHaveBeenLastCalledWith({ left: -240, behavior: 'smooth' });
      expect(previous).toBeDisabled();
    } finally {
      width.mockRestore();
      scrollWidth.mockRestore();
      if (originalScrollBy) Element.prototype.scrollBy = originalScrollBy;
      else delete Element.prototype.scrollBy;
    }
  });

  it('opens Customize statuses on generic leads and applies added, deleted, and reordered statuses', async () => {
    const baseFetch = makeFetchImpl({ contact: { kind: 'ok', data: { ...BASE_CONTACT, status: 'Lead' } } });
    fetchApiMock.mockImplementation(baseFetch);
    renderPage({ listType: 'leads', vertical: 'generic', user: { role: 'ADMIN' }, renderBackdrop: false });
    const customize = await screen.findByRole('button', { name: 'Customize statuses' });
    await waitFor(() => expect(customize).toBeEnabled());
    fireEvent.click(customize);
    const manager = within(screen.getByRole('dialog', { name: 'Customize lead statuses' }));
    fireEvent.click(manager.getByRole('button', { name: 'Delete stage Contacted' }));
    await waitFor(() => expect(manager.queryByDisplayValue('Contacted')).not.toBeInTheDocument());
    fireEvent.click(manager.getByRole('button', { name: 'Add stage', exact: true }));
    fireEvent.change(manager.getByLabelText('Stage 6 status 1 name'), { target: { value: 'Follow up' } });
    fireEvent.click(manager.getByRole('button', { name: 'Move Follow up up' }));
    fireEvent.click(manager.getByRole('button', { name: 'Save statuses' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Customize lead statuses' })).toBeNull());
    const pipeline = within(screen.getByRole('group', { name: 'Lead status stages' }));
    expect(pipeline.queryByRole('button', { name: 'Contacted' })).toBeNull();
    expect(pipeline.getAllByRole('button').map((button) => button.textContent)).toEqual(['New', 'Interested', 'Qualified / Unqualified ', 'Lost', 'Follow up', 'Won / Churned ']);
    expect(fetchApiMock).toHaveBeenCalledWith('/api/tenant-settings/generic.leadStatusStages', expect.objectContaining({ method: 'PUT' }));
  });

  it('recognizes a configured generic status despite different capitalization in the saved lead', async () => {
    const baseFetch = makeFetchImpl({ contact: { kind: 'ok', data: { ...BASE_CONTACT, status: 'not required' } } });
    fetchApiMock.mockImplementation((url, options) => url === '/api/tenant-settings/generic.leadStatusStages'
      ? Promise.resolve({ value: JSON.stringify([{ id: 'not-required', title: 'Not required', options: [
        { id: 'not-required', label: 'Not required', status: 'Not required', negative: false },
      ] }]) }) : baseFetch(url, options));
    renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });
    const pipeline = within(await screen.findByRole('group', { name: 'Lead status stages' }));
    expect(await pipeline.findByRole('button', { name: 'Not required' })).toHaveClass('current');
    expect(screen.queryByText(/^Current:/)).not.toBeInTheDocument();
  });

  it('loads saved generic lead statuses and keeps an existing deleted status visible', async () => {
    const baseFetch = makeFetchImpl({ contact: { kind: 'ok', data: { ...BASE_CONTACT, status: 'Contacted' } } });
    fetchApiMock.mockImplementation((url, options) => url === '/api/tenant-settings/generic.leadStatusStages'
      ? Promise.resolve({ value: JSON.stringify([{ id: 'follow-up', title: 'Follow up', options: [{ id: 'follow-up', label: 'Follow up', status: 'Follow up', negative: false }] }]) })
      : baseFetch(url, options));
    renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });
    const pipeline = within(await screen.findByRole('group', { name: 'Lead status stages' }));
    expect(await pipeline.findByRole('button', { name: 'Follow up' })).toBeInTheDocument();
    expect(screen.getByText('Current: Contacted')).toBeInTheDocument();
    expect(pipeline.queryByRole('button', { name: 'New' })).toBeNull();
  });

  it.each(['wellness', 'travel'])('does not expose generic status customization in %s', async (vertical) => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ listType: 'leads', vertical, user: { role: 'ADMIN' }, renderBackdrop: false });
    await getProfile();
    expect(screen.queryByRole('button', { name: 'Customize statuses' })).toBeNull();
    expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/tenant-settings/generic.leadStatusStages')).toBe(false);
  });

  it('downloads a specific Generic CRM profile as a lead export', async () => {
    const baseFetch = makeFetchImpl();
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === '/api/gdpr/export/contact/42' && options.method === 'POST') {
        return Promise.resolve({ contact: BASE_CONTACT });
      }
      return baseFetch(url, options);
    });
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const originalAnchorClick = HTMLAnchorElement.prototype.click;
    let downloadedName = '';
    URL.createObjectURL = vi.fn(() => 'blob:lead-export');
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn(function captureDownload() {
      downloadedName = this.download;
    });

    try {
      renderPage({ vertical: 'generic', listType: 'leads', renderBackdrop: false });
      const profile = await getProfile();
      fireEvent.click(profile.getByRole('button', { name: 'More actions' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Export' }));

      await waitFor(() => expect(downloadedName).toBe('lead-42-export.json'));
      expect(notifyObj.success).toHaveBeenCalledWith('Lead data exported.');
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
      HTMLAnchorElement.prototype.click = originalAnchorClick;
    }
  });

  it('reveals and highlights the Generic tag row when opened from the leads More control', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl({
      contact: { kind: 'ok', data: { ...BASE_CONTACT, tags: ['Warm', 'VIP'] } },
    }));
    renderPage({
      vertical: 'generic',
      listType: 'leads',
      state: { focusTags: true },
      renderBackdrop: false,
    });

    const profile = await getProfile();
    const tagChip = await profile.findByText('VIP');
    expect(tagChip.closest('.cp-tags-row')).toHaveClass('cp-tags-row-focused');
  });

  it('shows and applies the delete icon in the Generic Overview tag picker', async () => {
    const baseFetch = makeFetchImpl({
      contact: { kind: 'ok', data: { ...BASE_CONTACT, status: 'Interested', tags: ['VIP'] } },
    });
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === '/api/contacts/tags' && options.method === 'DELETE') {
        return Promise.resolve({ deletedTag: 'VIP', updatedContacts: 3 });
      }
      if (url === '/api/contacts/tags') {
        return Promise.resolve({ tags: [{ name: 'VIP', color: '#2563eb' }] });
      }
      return baseFetch(url, options);
    });
    renderPage({ vertical: 'generic', listType: 'leads', renderBackdrop: false });

    const profile = await getProfile();
    fireEvent.click(await profile.findByRole('button', { name: '+ Add tag' }));
    const picker = await screen.findByRole('dialog', { name: 'Tag selector' });
    const deleteButton = within(picker).getByRole('button', { name: 'Delete saved tag VIP' });
    expect(deleteButton).toBeVisible();
    expect(deleteButton.querySelector('svg')).not.toBeNull();
    fireEvent.click(deleteButton);

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/tags', {
      method: 'DELETE',
      body: JSON.stringify({ tag: 'VIP', status: 'Lead' }),
    }));
    await waitFor(() => expect(within(picker).queryByText('VIP', { exact: true })).toBeNull());
    expect(profile.queryByText('VIP', { exact: true })).toBeNull();
  });

  it('broadcasts a saved Generic lead tag to the leads table', async () => {
    const tagUpdates = [];
    const onTagUpdate = (event) => tagUpdates.push(event.detail);
    window.addEventListener('crm:contact-tags-updated', onTagUpdate);
    const baseFetch = makeFetchImpl({ contact: { kind: 'ok', data: { ...BASE_CONTACT, tags: ['VIP'] } } });
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [{ name: 'VIP', color: '#2563eb' }, { name: 'Prospect', color: '#059669' }] });
      if (url === '/api/contacts/42' && options.method === 'PATCH') return Promise.resolve({ ...BASE_CONTACT, tags: ['VIP', 'Prospect'] });
      return baseFetch(url, options);
    });
    try {
      renderPage({ vertical: 'generic', listType: 'leads', renderBackdrop: false });
      const profile = await getProfile();
      fireEvent.click(await profile.findByRole('button', { name: '+ Add tag' }));
      const picker = await screen.findByRole('dialog', { name: 'Tag selector' });
      fireEvent.click(within(picker).getByText('Prospect', { exact: true }));
      fireEvent.click(within(picker).getByRole('button', { name: 'Apply tags' }));
      await waitFor(() => expect(tagUpdates).toEqual([{ contactId: '42', tags: ['VIP', 'Prospect'] }]));
    } finally {
      window.removeEventListener('crm:contact-tags-updated', onTagUpdate);
    }
  });

  it('shows the owner without a reassignment control for a read-only travel role', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl({
      contact: { kind: 'ok', data: { ...BASE_CONTACT, assignedToId: 7, assignedTo: { id: 7, name: 'TMC Operator' } } },
    }));
    renderPage({ vertical: 'travel', user: { role: 'USER', permissions: ['contacts.read', 'leads.read'] } });

    await getProfile();
    expect(screen.getAllByText('TMC Operator').length).toBeGreaterThan(0);
    expect(screen.queryByRole('combobox', { name: 'Sales owner' })).not.toBeInTheDocument();
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/contacts/assignees', expect.anything());
  });

  it('renders the loading placeholder before the contact GET resolves', () => {
    fetchApiMock.mockImplementation((url) => (
      /^\/api\/contacts\/\d+$/.test(url) ? new Promise(() => {}) : Promise.resolve([])
    ));
    renderPage();
    expect(screen.getByText('Loading contact…')).toBeInTheDocument();
  });

  it('renders the contact header, contact links, score, and current profile tabs', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage();
    const profile = await getProfile();
    expect(profile.getByText('Priya Sharma', { exact: true })).toBeInTheDocument();
    expect(profile.getAllByRole('link', { name: BASE_CONTACT.email }).length).toBeGreaterThan(0);
    expect(profile.getAllByRole('link', { name: BASE_CONTACT.phone }).length).toBeGreaterThan(0);
    expect(profile.getByText('85', { exact: true })).toBeInTheDocument();
    expect(profile.getByText(/VP Marketing.*Acme Retail/)).toBeInTheDocument();
    for (const tab of ['Overview', 'Contact details', 'Conversation', 'Activities']) {
      expect(profile.getByRole('button', { name: tab })).toBeInTheDocument();
    }
  });

  it('renders the live computed score in the profile header when it differs from the stored score', async () => {
    const baseFetch = makeFetchImpl();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/ai_scoring/contact/42') return Promise.resolve({ liveComputedScore: 47 });
      return baseFetch(url, opts);
    });

    renderPage();
    const profile = await getProfile();
    expect(profile.getByText('47', { exact: true })).toBeInTheDocument();
    expect(profile.queryByText('85', { exact: true })).not.toBeInTheDocument();
  });

  it('uses the originating diagnostics URL when closing the profile', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ state: { backTo: '/travel/diagnostics?page=2' } });
    expect(await screen.findByLabelText('Contact profile')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close profile' }));
    expect(await screen.findByTestId('diagnostics-list-stub')).toBeInTheDocument();
  });

  it('returns to Contacts when the profile has no originating route', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage();
    expect(await screen.findByLabelText('Contact profile')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close profile' }));
    expect(await screen.findByTestId('contacts-list-stub')).toBeInTheDocument();
  });

  it('keeps the Generic Leads page behind a profile opened from /leads', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ listType: 'leads', vertical: 'generic' });

    expect(await screen.findByLabelText('Contact profile')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Leads' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Contacts' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close profile' }));
    expect(await screen.findByTestId('leads-list-stub')).toBeInTheDocument();
  });

  it('renders a direct Generic Leads URL as a full-page responsive profile', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      search: '?page=1&limit=10',
    });

    const profile = await screen.findByRole('region', { name: 'Contact profile' });
    expect(profile).toHaveClass('cp-full-page', 'cp-profile-fixed--generic', 'cp-profile-fixed--standalone');
    expect(profile.querySelector('.cp-slide-panel')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close profile' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to Leads' })).toBeInTheDocument();
  });

  it('returns a direct page-3 lead URL to page 3 of Leads', async () => {
    window.sessionStorage.clear();
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      search: '?page=3&limit=10',
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Back to Leads' }));

    expect(await screen.findByTestId('leads-list-stub')).toHaveAttribute(
      'data-search',
      '?page=3&limit=10',
    );
  });

  it('returns to the router list page instead of a stale detail URL page', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      search: '?page=1&limit=10',
      state: {
        returnTo: '/leads?page=2&limit=10',
        leadsListState: { pageIndex: 1, pageSize: 10 },
        openFullPage: true,
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Back to Leads' }));

    const leadsList = await screen.findByTestId('leads-list-stub');
    expect(leadsList).toHaveAttribute(
      'data-search',
      '?page=2&limit=10',
    );
    expect(JSON.parse(leadsList.getAttribute('data-state'))).not.toHaveProperty('openFullPage');
  });

  it('preserves the saved Leads return query when opening a direct detail URL', async () => {
    const storageKey = 'globuscrm.leads.pagination.v1.tenant.user';
    window.sessionStorage.setItem(storageKey, JSON.stringify({
      pageIndex: 1,
      pageSize: 10,
      returnTo: '/leads?assignedToId=unassigned&page=2&limit=10',
    }));
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      search: '?page=2&limit=10',
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Back to Leads' }));

    expect(await screen.findByTestId('leads-list-stub')).toHaveAttribute(
      'data-search',
      '?assignedToId=unassigned&page=2&limit=10',
    );
    window.sessionStorage.removeItem(storageKey);
  });

  it('keeps the wide profile drawer for in-app lead navigation state', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      state: { leadsListState: { pageIndex: 0, pageSize: 10 } },
    });

    expect(await screen.findByLabelText('Contact profile')).toBeInTheDocument();
    expect(document.querySelector('.cp-slide-panel')).toHaveClass('cp-profile-fixed--generic');
    expect(screen.getByRole('button', { name: 'Close profile' })).toBeInTheDocument();
    expect(document.querySelector('.cp-full-page')).toBeNull();
  });

  it('keeps Generic lead overview blocks visible when an older saved preference hid them', async () => {
    window.localStorage.setItem('cp-overview-prefs', JSON.stringify({ blocks: false }));
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      state: { leadsListState: { pageIndex: 0, pageSize: 10 } },
    });

    const profile = within(await screen.findByLabelText('Contact profile'));
    expect(profile.getByText(/No upcoming meetings with/i)).toBeInTheDocument();
    expect(profile.getByText(/Last contacted/i)).toBeInTheDocument();
    expect(profile.getByText(/not part of any sales sequence/i)).toBeInTheDocument();
  });

  it('lets an in-app lead drawer switch to the full-page profile', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      state: { leadsListState: { pageIndex: 0, pageSize: 10 } },
    });

    fireEvent.click(await screen.findByRole('button', { name: /Open full page/i }));

    expect(await screen.findByRole('region', { name: 'Contact profile' })).toHaveClass('cp-full-page');
    expect(screen.queryByRole('button', { name: /Open full page/i })).not.toBeInTheDocument();
  });

  it('keeps the originating Leads page after opening full page and returning', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      search: '?page=3&limit=10',
      state: {
        returnTo: '/leads?page=3&limit=10',
        leadsListState: { pageIndex: 2, pageSize: 10 },
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: /Open full page/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Leads' }));

    expect(await screen.findByTestId('leads-list-stub')).toHaveAttribute(
      'data-search',
      '?page=3&limit=10',
    );
  });

  it('does not render the removed Generic CRM status-bar resize control', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      state: { leadsListState: { pageIndex: 0, pageSize: 10 } },
    });

    await screen.findByRole('group', { name: 'Lead status stages' });
    expect(screen.queryByRole('separator', { name: 'Resize status bar' })).not.toBeInTheDocument();
  });

  it('shows only the six-stage status bar for Generic CRM leads', async () => {
    const baseFetch = makeFetchImpl();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tenant-settings/generic.contactLifecycleStages') {
        return Promise.resolve({
          value: JSON.stringify([
            { id: 's1', title: 's1', options: [{ id: 's1', label: 's1', status: 'Lead' }] },
            { id: 'new-stage', title: 'New stage', options: [{ id: 'new-stage', label: 'New stage', status: 'Lead' }] },
          ]),
        });
      }
      return baseFetch(url, opts);
    });
    renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });

    const pipeline = await screen.findByRole('group', { name: 'Lead status stages' });
    expect(within(pipeline).getByRole('button', { name: 'New' })).toHaveClass('cp-generic-status-new');
    expect(within(pipeline).getByRole('button', { name: 'Contacted' })).toHaveClass('cp-generic-status-contacted');
    expect(within(pipeline).getByRole('button', { name: 'Interested' })).toHaveClass('cp-generic-status-interested');
    expect(within(pipeline).getByRole('button', { name: /Qualified \/ Unqualified/ })).toHaveClass('cp-generic-status-qualified-unqualified');
    expect(within(pipeline).getByRole('button', { name: 'Lost' })).toHaveClass('cp-generic-status-lost');
    expect(within(pipeline).getByRole('button', { name: 'Won' })).toHaveClass('cp-generic-status-won-churned');
    expect(within(pipeline).queryByRole('button', { name: /Junk \/ Unqualified/ })).toBeNull();
    expect(within(pipeline).queryByRole('button', { name: 's1' })).toBeNull();
    expect(within(pipeline).queryByRole('button', { name: 'New stage' })).toBeNull();
  });

  it('automatically records every positive Generic stage when jumping from New to Won', async () => {
    let savedContact = { ...BASE_CONTACT, status: 'Lead', lifecycleStageKey: 'new' };
    const patchBodies = [];
    const baseFetch = makeFetchImpl({ contact: { kind: 'ok', data: savedContact } });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/42' && opts?.method === 'PATCH') {
        const body = JSON.parse(opts.body);
        patchBodies.push(body);
        savedContact = { ...savedContact, ...body };
        return Promise.resolve(savedContact);
      }
      return baseFetch(url, opts);
    });
    renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });

    const pipeline = await screen.findByRole('group', { name: 'Lead status stages' });
    fireEvent.click(within(pipeline).getByRole('button', { name: /Won \/ Churned/ }));
    fireEvent.click(within(pipeline).getByRole('button', { name: 'Won' }));

    await waitFor(() => expect(patchBodies).toHaveLength(4));
    expect(patchBodies).toEqual([
      { status: 'Contacted', leadStatusStages: true, lifecycleStageKey: 'contacted' },
      { status: 'Interested', leadStatusStages: true, lifecycleStageKey: 'interested' },
      { status: 'Qualified', leadStatusStages: true, lifecycleStageKey: 'qualified' },
      { status: 'Won', leadStatusStages: true, lifecycleStageKey: 'won' },
    ]);
    expect(within(pipeline).getByRole('button', { name: 'Interested' })).toBeInTheDocument();
    expect(within(pipeline).getByRole('button', { name: 'Qualified' })).toBeInTheDocument();
    expect(within(pipeline).getByRole('button', { name: 'Won' })).toBeInTheDocument();
    expect(within(pipeline).getByRole('button', { name: 'Lost' })).not.toHaveClass('done');
  });

  it('clears later labels but keeps both dropdown choices after moving a Generic lead backward', async () => {
    let savedContact = { ...BASE_CONTACT, status: 'Won', lifecycleStageKey: 'won' };
    const baseFetch = makeFetchImpl({ contact: { kind: 'ok', data: savedContact } });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/42/lifecycle-history') {
        return Promise.resolve({
          data: [
            { id: 3, to: { stageKey: 'won', stage: 'Won', status: 'Won' } },
            { id: 2, to: { stageKey: 'qualified', stage: 'Qualified', status: 'Qualified' } },
            { id: 1, to: { stageKey: 'interested', stage: 'Interested', status: 'Interested' } },
          ],
        });
      }
      if (url === '/api/contacts/42' && opts?.method === 'PATCH') {
        savedContact = { ...savedContact, ...JSON.parse(opts.body) };
        return Promise.resolve(savedContact);
      }
      return baseFetch(url, opts);
    });
    renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });

    const pipeline = await screen.findByRole('group', { name: 'Lead status stages' });
    fireEvent.click(within(pipeline).getByRole('button', { name: 'Contacted' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, go back' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/42', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ status: 'Contacted', leadStatusStages: true, lifecycleStageKey: 'contacted' }),
    })));
    const groupedButton = within(pipeline).getByRole('button', { name: /Qualified \/ Unqualified/ });
    fireEvent.click(groupedButton);
    expect(within(pipeline).getByRole('button', { name: 'Qualified' })).toBeInTheDocument();
    expect(within(pipeline).getByRole('button', { name: 'Unqualified' })).toBeInTheDocument();
  });

  it.each(['Unqualified', 'Lost'])('requires a reason before selecting the negative Generic CRM status %s', async (status) => {
    const startingContact = { ...BASE_CONTACT, status: 'New' };
    const baseFetch = makeFetchImpl({ contact: { kind: 'ok', data: startingContact } });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/42' && opts?.method === 'PATCH') {
        return Promise.resolve({ ...startingContact, ...JSON.parse(opts.body) });
      }
      return baseFetch(url, opts);
    });
    renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });

    const pipeline = await screen.findByRole('group', { name: 'Lead status stages' });
    if (status === 'Unqualified') fireEvent.click(within(pipeline).getByRole('button', { name: /Qualified \/ Unqualified/ }));
    fireEvent.click(within(pipeline).getByRole('button', { name: status }));

    expect(await screen.findByRole('dialog', { name: 'Reason required' })).toBeInTheDocument();
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/contacts/42', expect.objectContaining({ method: 'PATCH' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Negative stage reason' }), {
      target: { value: 'Duplicate enquiry' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm stage' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/42', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ status, leadStatusStages: true, lifecycleStageKey: status.toLowerCase(), lifecycleTransitionReason: 'Duplicate enquiry' }),
    })));

    if (status === 'Unqualified') await waitFor(() => expect(within(pipeline).getByRole('button', { name: 'Lost' })).toBeDisabled());
    expect(within(pipeline).getByRole('button', { name: /Won \/ Churned/ })).toBeDisabled();
    expect(within(pipeline).getByRole('button', { name: status })).toBeEnabled();
  });

  it('asks for confirmation before moving a Generic CRM lead backward', async () => {
    const baseFetch = makeFetchImpl();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/42' && opts?.method === 'PATCH') {
        return Promise.resolve({ ...BASE_CONTACT, ...JSON.parse(opts.body) });
      }
      return baseFetch(url, opts);
    });
    renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });

    const pipeline = await screen.findByRole('group', { name: 'Lead status stages' });
    fireEvent.click(within(pipeline).getByRole('button', { name: 'Contacted' }));

    expect(await screen.findByRole('dialog', { name: 'Go back to a previous stage?' })).toBeInTheDocument();
    expect(screen.getByText('Are you sure you want to move back to Contacted?')).toBeInTheDocument();
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/contacts/42', expect.objectContaining({ method: 'PATCH' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, go back' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/42', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ status: 'Contacted', leadStatusStages: true, lifecycleStageKey: 'contacted' }),
    })));
  });

  it('keeps the URL page in the embedded Generic Leads list when profile state is stale', async () => {
    const baseFetch = makeFetchImpl();
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        const page = Number(new URL(url, 'http://crm.test').searchParams.get('page') || 1);
        return Promise.resolve({
          data: [{ id: page, name: `Embedded page ${page}`, status: 'Lead' }],
          total: 30,
          page,
          limit: 10,
          totalPages: 3,
        });
      }
      return baseFetch(url, opts);
    });

    renderPage({
      listType: 'leads',
      vertical: 'generic',
      search: '?page=2&limit=10',
      state: {
        returnTo: '/leads?page=1&limit=10',
        leadsListState: { pageIndex: 0, pageSize: 10 },
      },
    });

    await waitFor(() => expect(screen.getByText('Embedded page 2')).toBeInTheDocument());
    expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string'
      && url.startsWith('/api/contacts?status=Lead')
      && url.includes('page=2'),
    )).toBe(true);
    expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string'
      && url.startsWith('/api/contacts?status=Lead')
      && url.includes('page=1'),
    )).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Close profile' }));
    expect(await screen.findByTestId('leads-list-stub')).toHaveAttribute(
      'data-search',
      '?page=2&limit=10',
    );
  });

  it('keeps Generic CRM neighbor navigation in Leads and labels it as leads', async () => {
    const baseFetch = makeFetchImpl();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts?status=Lead&includeCrmStatuses=true&limit=200') {
        return Promise.resolve([{ id: 42 }, { id: 43 }]);
      }
      return baseFetch(url, opts);
    });
    renderPage({ listType: 'leads', vertical: 'generic' });

    const profile = await getProfile();
    expect(profile.getByRole('button', { name: 'Previous lead' })).toBeInTheDocument();
    fireEvent.click(profile.getByRole('button', { name: 'Next lead' }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts?status=Lead&includeCrmStatuses=true&limit=200', { silent: true });
    });
    expect(await screen.findByRole('heading', { name: 'Leads' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Contacts' })).not.toBeInTheDocument();
  });

  it('keeps Generic CRM neighbor navigation available after a lead status change', async () => {
    let savedContact = { ...BASE_CONTACT, status: 'Lead', lifecycleStageKey: 'new' };
    const baseFetch = makeFetchImpl({
      contact: { kind: 'ok', data: savedContact },
    });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/42' && opts?.method === 'PATCH') {
        savedContact = { ...savedContact, ...JSON.parse(opts.body) };
        return Promise.resolve(savedContact);
      }
      if (url === '/api/contacts?status=Lead&includeCrmStatuses=true&limit=200') {
        return Promise.resolve([{ ...savedContact }, { id: 43, status: 'Lead' }]);
      }
      if (url === '/api/contacts/42' && (!opts || (opts.method || 'GET') === 'GET')) {
        return Promise.resolve(savedContact);
      }
      return baseFetch(url, opts);
    });
    renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });

    const profile = await getProfile();
    const pipeline = await screen.findByRole('group', { name: 'Lead status stages' });
    fireEvent.click(within(pipeline).getByRole('button', { name: 'Contacted' }));
    await waitFor(() => expect(savedContact.status).toBe('Contacted'));

    fireEvent.click(profile.getByRole('button', { name: 'Next lead' }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/contacts?status=Lead&includeCrmStatuses=true&limit=200',
        { silent: true },
      );
    });
    expect(notifyObj.info).not.toHaveBeenCalledWith('This is the first lead.');
    expect(notifyObj.info).not.toHaveBeenCalledWith('This is the last lead.');
  });

  it('keeps wellness neighbor navigation in Leads', async () => {
    const baseFetch = makeFetchImpl();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts?status=Lead&limit=200') {
        return Promise.resolve([{ id: 42 }, { id: 43 }]);
      }
      return baseFetch(url, opts);
    });
    renderPage({
      listType: 'leads',
      vertical: 'wellness',
      renderBackdrop: false,
      state: { returnTo: '/leads', leadsListState: { pageIndex: 0, pageSize: 10 } },
    });

    const profile = await getProfile();
    fireEvent.click(profile.getByRole('button', { name: 'Next lead' }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts?status=Lead&limit=200', { silent: true });
    });
    expect(profile.queryByRole('button', { name: 'Next contact' })).not.toBeInTheDocument();
  });

  it('sends the lead sequence action to Marketing Campaign sequences', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ listType: 'leads', vertical: 'generic' });

    expect(await screen.findByRole('link', { name: 'Add to a sequence' }))
      .toHaveAttribute('href', '/marketing?tab=campaigns');
  });

  it('shows the current lifecycle stage and score for the contact', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage();
    const profile = await getProfile();
    expect(profile.getAllByText('Won', { exact: true }).length).toBeGreaterThan(0);
    expect(profile.getByText('85', { exact: true })).toBeInTheDocument();
  });

  it('keeps full overview values available when the compact drawer truncates them', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical: 'generic' });
    const profile = await getProfile();

    expect(document.querySelector('.cp-email-value')).toHaveAttribute('title', BASE_CONTACT.email);
    expect(profile.getByRole('button', { name: /Interested/ })).toHaveAttribute('title', 'Move to Interested');
  });

  it('opens Contact details from the Overview Show all control', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical: 'generic' });
    const profile = await getProfile();

    fireEvent.click(profile.getByRole('button', { name: 'Show all' }));

    expect(profile.getByText('Page URL')).toBeInTheDocument();
  });

  it('shows the read-only Lead ID in Generic CRM overview and contact details', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical: 'generic' });
    const profile = await getProfile();

    const overviewGrid = profile.getByText('Lead ID').closest('.cp-info-grid');
    expect(within(overviewGrid).getByText('Lead ID')).toBeInTheDocument();
    expect(within(overviewGrid).getByText(String(BASE_CONTACT.id))).toBeInTheDocument();

    fireEvent.click(profile.getByRole('button', { name: 'Contact details' }));
    const basicSection = profile.getByRole('button', { name: 'Collapse Basic information' }).closest('.cd-detail-section');
    expect(within(basicSection).getByText('Lead ID')).toBeInTheDocument();
    expect(within(basicSection).getByText(String(BASE_CONTACT.id))).toBeInTheDocument();
  });

  it('uses the Contact Details created-at format in the Generic CRM overview', async () => {
    const createdAt = '2026-11-26T09:15:00.000Z';
    fetchApiMock.mockImplementation(makeFetchImpl({
      contact: { kind: 'ok', data: { ...BASE_CONTACT, createdAt } },
    }));
    renderPage({ vertical: 'generic', listType: 'leads', renderBackdrop: false });
    const profile = await getProfile();

    const createdField = profile.getByText('Created at', { exact: true }).closest('.cp-field');
    expect(within(createdField).getByText(formatGenericCrmDateTime(createdAt))).toBeInTheDocument();
    expect(within(createdField).queryByText(formatDateTime(createdAt))).toBeNull();
    expect(within(createdField).queryByText('yesterday')).toBeNull();
  });

  it('shows table-created notes and persisted tags in the Generic CRM profile', async () => {
    const tableNote = {
      id: 88,
      type: 'Note',
      description: 'Added from the Leads table',
      createdAt: '2026-11-27T05:30:00.000Z',
    };
    const contact = {
      ...BASE_CONTACT,
      note: 'Older contact note',
      tags: ['table-tag'],
      activities: [tableNote, ...BASE_CONTACT.activities],
    };
    fetchApiMock.mockImplementation(makeFetchImpl({
      contact: { kind: 'ok', data: contact },
      activities: {
        kind: 'ok',
        data: { data: contact.activities, total: 3, page: 1, limit: 100, totalPages: 1 },
      },
    }));
    const previousPrefs = window.localStorage.getItem('cp-overview-prefs');
    window.localStorage.setItem('cp-overview-prefs', JSON.stringify({
      visibleFields: { note: true },
      fieldOrder: ['location', 'company', 'email', 'phone', 'owner', 'createdAt', 'note'],
    }));

    try {
      renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });
      const profile = await getProfile();

      expect(await profile.findByText('table-tag')).toBeInTheDocument();
      await waitFor(() => {
        expect(profile.getAllByText('Added from the Leads table').length).toBeGreaterThanOrEqual(2);
      });

      fireEvent.click(profile.getByRole('button', { name: 'Lead details' }));
      const basicSection = profile.getByRole('button', { name: 'Collapse Basic information' }).closest('.cd-detail-section');
      const noteField = within(basicSection).getByText('Note').closest('.cd-basic-field');
      expect(within(noteField).getByText('Added from the Leads table')).toBeInTheDocument();
      expect(within(noteField).queryByText('Older contact note')).toBeNull();
    } finally {
      if (previousPrefs === null) window.localStorage.removeItem('cp-overview-prefs');
      else window.localStorage.setItem('cp-overview-prefs', previousPrefs);
    }
  });

  it('limits the Generic Overview note preview and opens the complete note', async () => {
    const note = {
      id: 89,
      type: 'Note',
      description: 'Complete latest note content <img src="/note.png" alt="note attachment">',
      createdAt: '2026-11-27T06:30:00.000Z',
    };
    const contact = { ...BASE_CONTACT, note: 'Older note', activities: [note] };
    fetchApiMock.mockImplementation(makeFetchImpl({
      contact: { kind: 'ok', data: contact },
      activities: {
        kind: 'ok',
        data: { data: [note], total: 1, page: 1, limit: 100, totalPages: 1 },
      },
    }));
    const previousPrefs = window.localStorage.getItem('cp-overview-prefs');
    window.localStorage.setItem('cp-overview-prefs', JSON.stringify({
      visibleFields: { note: true },
      fieldOrder: ['note'],
    }));

    try {
      renderPage({ listType: 'leads', vertical: 'generic', renderBackdrop: false });
      const profile = await getProfile();
      const profileElement = screen.getByLabelText('Contact profile');
      const noteLabel = Array.from(profileElement.querySelectorAll('.cp-info-grid .cp-label'))
        .find((element) => element.textContent === 'Note');
      const noteField = noteLabel.closest('.cp-field');
      const preview = noteField.querySelector('.cp-generic-note-content');
      expect(preview).toBeInTheDocument();
      fireEvent.click(within(noteField).getByRole('button', { name: 'View details' }));

      const dialog = screen.getByRole('dialog', { name: 'Full note' });
      expect(within(dialog).getByText('Complete latest note content', { exact: false })).toBeInTheDocument();
      expect(within(dialog).getByRole('img', { name: 'note attachment' })).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));

      fireEvent.click(profile.getByRole('button', { name: 'Lead details' }));
      const basicSection = profile.getByRole('button', { name: 'Collapse Basic information' }).closest('.cd-detail-section');
      const contactNoteField = within(basicSection).getByText('Note').closest('.cd-basic-field');
      fireEvent.click(within(contactNoteField).getByRole('button', { name: 'View details' }));
      expect(within(screen.getByRole('dialog', { name: 'Full note' })).getByText('Complete latest note content', { exact: false })).toBeInTheDocument();
    } finally {
      if (previousPrefs === null) window.localStorage.removeItem('cp-overview-prefs');
      else window.localStorage.setItem('cp-overview-prefs', previousPrefs);
    }
  });

  it('highlights the entire Generic CRM note area for two seconds only when opened from More', async () => {
    const requestedNote = {
      id: 88,
      type: 'Note',
      description: 'Requested note',
      createdAt: '2026-11-27T05:30:00.000Z',
    };
    const activities = [requestedNote, ...BASE_CONTACT.activities];
    fetchApiMock.mockImplementation(makeFetchImpl({
      contact: { kind: 'ok', data: { ...BASE_CONTACT, activities } },
      activities: {
        kind: 'ok',
        data: { data: activities, total: 3, page: 1, limit: 100, totalPages: 1 },
      },
    }));
    renderPage({
      listType: 'leads',
      vertical: 'generic',
      renderBackdrop: false,
      state: {
        highlightNoteId: 88,
        returnTo: '/leads?page=1&limit=10',
        leadsListState: { pageIndex: 0, pageSize: 10 },
      },
    });

    await getProfile();
    await waitFor(() => {
      expect(document.querySelector('.cp-ov-side')).toHaveClass('cp-note-area-highlight');
    });
    expect(document.querySelector('[data-note-activity-id="88"]')).not.toHaveClass('cp-note-entry-highlight');
    await waitFor(() => {
      expect(document.querySelector('.cp-ov-side')).not.toHaveClass('cp-note-area-highlight');
    }, { timeout: 3000 });
  });

  it('shows the canonical Won label for a legacy Generic Customer status', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical: 'generic' });
    const profile = await getProfile();

    fireEvent.click(profile.getByRole('button', { name: 'Contact details' }));
    const basicSection = profile.getByRole('button', { name: 'Collapse Basic information' }).closest('.cd-detail-section');
    expect(within(basicSection).getByText('Won', { exact: true })).toBeInTheDocument();
    expect(within(basicSection).queryByText('Customer', { exact: true })).toBeNull();
  });

  it.each(['wellness', 'travel'])('does not show Lead ID outside Generic CRM (%s)', async (vertical) => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical });
    const profile = await getProfile();

    expect(profile.queryByText('Lead ID')).not.toBeInTheDocument();
    fireEvent.click(profile.getByRole('button', {
      name: vertical === 'wellness' ? 'Patient details' : 'Contact details',
    }));
    expect(profile.queryByText('Lead ID')).not.toBeInTheDocument();
  });

  it('does not render an orphan title/company separator when both values are empty', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl({
      contact: { kind: 'ok', data: { ...BASE_CONTACT, title: '', company: '' } },
    }));
    renderPage();
    const profile = await getProfile();
    expect(profile.getByText('Priya Sharma', { exact: true })).toBeInTheDocument();
    expect(profile.queryByText(/VP Marketing/)).toBeNull();
    expect(profile.queryByText(/Acme Retail/)).toBeNull();
  });

  it('shows the empty phone value in the overview when no phone is available', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl({
      contact: { kind: 'ok', data: { ...BASE_CONTACT, phone: '' } },
    }));
    renderPage();
    const profile = await getProfile();
    expect(profile.queryByRole('link', { name: BASE_CONTACT.phone })).toBeNull();
    expect(profile.getAllByText('Not available').length).toBeGreaterThan(0);
  });

  it('renders the contact deals in the overview', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage();
    const profile = await getProfile();
    expect(profile.getByText('Q3 Renewal')).toBeInTheDocument();
    expect(profile.getByText('Add-on package')).toBeInTheDocument();
    expect(profile.getAllByRole('button', { name: 'Add deal' }).length).toBeGreaterThan(0);
  });

  it('uses the normal action-button colour for Add deal in Generic CRM only', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    const genericPage = renderPage({ vertical: 'generic' });
    await getProfile();

    const genericActionBar = genericPage.container.querySelector('.cp-actions-bar');
    const genericAddDeal = within(genericActionBar).getByRole('button', { name: 'Add deal' });
    expect(genericAddDeal).toHaveClass('cp-action-btn');
    expect(genericAddDeal).not.toHaveClass('cp-action-primary');

    genericPage.unmount();
    fetchApiMock.mockImplementation(makeFetchImpl());
    const wellnessPage = renderPage({ vertical: 'wellness' });
    await getProfile();

    const wellnessActionBar = wellnessPage.container.querySelector('.cp-actions-bar');
    expect(within(wellnessActionBar).getByRole('button', { name: 'Add appointment' }))
      .toHaveClass('cp-action-primary');
  });

  it('opens staff appointment booking mode from a Wellness contact', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical: 'wellness' });

    const profile = await getProfile();
    fireEvent.click(profile.getAllByRole('button', { name: 'Add appointment' })[0]);

    const location = await screen.findByTestId('current-location');
    const [path, query] = location.textContent.split('?');
    expect(path).toBe('/wellness/book-appointment');
    expect(new URLSearchParams(query).get('mode')).toBe('staff');
  });

  it('shows Generic Customize-table fields and web-form tracking in Contact details', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage();
    const profile = await getProfile();

    fireEvent.click(profile.getByRole('button', { name: 'Contact details' }));
    fireEvent.click(profile.getByRole('checkbox', { name: 'Show empty fields' }));

    const detailsToolbar = profile.getByRole('heading', { name: 'Contact details' }).closest('.cd-content-toolbar');
    expect(detailsToolbar).toContainElement(profile.getByRole('tablist', { name: 'Contact detail groups' }));
    expect(detailsToolbar).toContainElement(profile.getByRole('textbox', { name: 'Search fields' }));
    expect(detailsToolbar).toContainElement(profile.getByRole('checkbox', { name: 'Show empty fields' }));

    expect(profile.getByText('Page URL')).toBeInTheDocument();
    expect(profile.getByText('https://example.com/pricing')).toBeInTheDocument();
    expect(profile.getByText('Location')).toBeInTheDocument();
    expect(profile.getByText('Koramangala, Bengaluru, Karnataka, 560034, India')).toBeInTheDocument();
    expect(profile.getByText('Website URL')).toBeInTheDocument();
    expect(profile.getByText('Source')).toBeInTheDocument();
    expect(profile.getByText('Medium')).toBeInTheDocument();
    expect(profile.getByText('Pickup Location')).toBeInTheDocument();
    expect(await profile.findByText('Kursakanta, Bihar, India')).toBeInTheDocument();
    expect(profile.getByText('Plot Assign')).toBeInTheDocument();
    expect(profile.getByText('A-17')).toBeInTheDocument();
    expect(profile.getByText('Overall Status')).toBeInTheDocument();
    expect(profile.getByText('Transport: Awaiting Transport')).toBeInTheDocument();
    expect(profile.getByText('Callified Campaign')).toBeInTheDocument();
    expect(profile.getByText('Call Status')).toBeInTheDocument();
    expect(profile.getByText('Callified Score')).toBeInTheDocument();
    expect(profile.getByText('First Touch Source')).toBeInTheDocument();
    expect(profile.getByText('Last Touch Source')).toBeInTheDocument();
  });

  it('matches the Generic lead table read-only rules in Contact details', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl({
      contact: { kind: 'ok', data: { ...BASE_CONTACT, whatsappPhone: '+91-9000000002' } },
    }));
    renderPage({ vertical: 'generic', listType: 'leads', renderBackdrop: false });
    const profile = await getProfile();

    fireEvent.click(profile.getByRole('button', { name: 'Lead details' }));
    expect(profile.getByRole('heading', { name: 'Lead details' })).toBeInTheDocument();

    const sourceField = profile.getByText('Source', { selector: '.cd-basic-field > span' }).closest('.cd-basic-field');
    const whatsappField = profile.getByText('WhatsApp Number', { selector: '.cd-basic-field > span' }).closest('.cd-basic-field');
    const emailField = profile.getByText('Email', { selector: '.cd-basic-field > span' }).closest('.cd-basic-field');

    expect(within(sourceField).queryByRole('button', { name: 'Edit field' })).toBeNull();
    expect(within(whatsappField).queryByRole('button', { name: 'Edit field' })).toBeNull();
    expect(within(emailField).getByRole('button', { name: 'Edit field' })).toBeInTheDocument();
  });

  it.each(['wellness', 'travel'])('preserves Website URL outside Generic CRM (%s)', async (vertical) => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical });
    const profile = await getProfile();

    fireEvent.click(profile.getByRole('button', {
      name: vertical === 'wellness' ? 'Patient details' : 'Contact details',
    }));

    expect(profile.getByText('Website URL')).toBeInTheDocument();
    expect(profile.queryByText('Page URL')).toBeNull();
  });

  it('renders actual SMS and email messages in the Conversation tab with the person name', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage();
    const profile = await getProfile();
    fireEvent.click(profile.getByRole('button', { name: 'Conversation' }));
    expect(await profile.findByText('Conversation (2)')).toBeInTheDocument();
    expect(profile.getByText('Hello from SMS')).toBeInTheDocument();
    expect(profile.getByText('Sent renewal quote')).toBeInTheDocument();
    expect(profile.getAllByText('Priya Sharma', { exact: true }).length).toBeGreaterThan(0);
    expect(profile.getAllByRole('button', { name: 'WhatsApp' })).toHaveLength(2);
    expect(profile.getByRole('button', { name: 'New WhatsApp' })).toBeInTheDocument();
  });

  it('shows the Generic CRM SMS delivery status and provider error', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl({
      sms: { kind: 'ok', data: [{
        id: 602,
        contactId: 42,
        body: 'Queued follow-up',
        direction: 'OUTBOUND',
        to: '+919000000001',
        status: 'FAILED',
        errorMessage: 'The From phone number is not a valid Twilio sender.',
        createdAt: '2026-05-23T10:00:00.000Z',
      }] },
      emailThreads: { kind: 'ok', data: [] },
    }));
    renderPage({ vertical: 'generic' });
    const profile = await getProfile();
    fireEvent.click(profile.getByRole('button', { name: 'Conversation' }));

    expect(await profile.findByText(/sms.*FAILED/i)).toBeInTheDocument();
    expect(profile.getByText(/Delivery failed: The From phone number is not a valid Twilio sender/i)).toBeInTheDocument();
  });

  it('shows inbox-style email previews and opens the complete message', async () => {
    const body = 'Hello Laura,\n\nThis is a long email that belongs in the reader.\nSecond paragraph.';
    fetchApiMock.mockImplementation(makeFetchImpl({
      emailThreads: { kind: 'ok', data: [{ subject: 'Follow-up', messages: [{ id: 702, contactId: 42, body, direction: 'INBOUND', from: 'laura@example.com', to: BASE_CONTACT.email, createdAt: '2026-05-22T10:00:00.000Z' }] }] },
    }));
    renderPage();
    const profile = await getProfile();
    fireEvent.click(profile.getByRole('button', { name: 'Conversation' }));
    const preview = await profile.findByRole('button', { name: 'Open email: Follow-up' });
    expect(preview).toHaveClass('cp-email-row');
    expect(preview).toHaveTextContent('laura@example.com');
    expect(preview).toHaveTextContent('Follow-up');
    expect(preview).toHaveTextContent('Hello Laura, This is a long email');
    expect(profile.queryByRole('dialog')).toBeNull();
    fireEvent.click(preview);
    const reader = profile.getByRole('dialog');
    expect(reader.querySelector('.cp-email-detail-body').textContent).toBe(body);
    expect(reader).toHaveTextContent(`to ${BASE_CONTACT.email}`);
    fireEvent.click(within(reader).getByRole('button', { name: 'Close' }));
    expect(profile.queryByRole('dialog')).toBeNull();
  });

  it('keeps activities separate and paginated from conversations', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage();
    const profile = await getProfile();
    fireEvent.click(profile.getByRole('button', { name: 'Activities' }));
    expect(await profile.findByText('Activities (2)')).toBeInTheDocument();
    expect(profile.getByText('Sent renewal quote')).toBeInTheDocument();
    expect(profile.getByText('Followed up on quote')).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/contacts/42/activities?page=1&limit=10',
      expect.objectContaining({ silent: true }),
    );
  });

  it('shows the empty activity state when the activity API returns no records', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl({
      activities: { kind: 'ok', data: { data: [], total: 0, page: 1, limit: 10, totalPages: 1 } },
    }));
    renderPage();
    const profile = await getProfile();
    fireEvent.click(profile.getByRole('button', { name: 'Activities' }));
    expect(await profile.findByText('No activities recorded yet.')).toBeInTheDocument();
  });

  it('wraps Generic overview notes and places author, time, and actions below the full text', async () => {
    const note = {
      id: 80,
      type: 'Note',
      description: 'Detailed note <img src="/note.png" alt="attachment">',
      createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      contactId: 42,
      userId: 7,
    };
    fetchApiMock.mockImplementation(makeFetchImpl({
      activities: { kind: 'ok', data: { data: [note], total: 1, page: 1, limit: 5, totalPages: 1 } },
    }));
    const page = renderPage({ vertical: 'generic' });
    const profile = await getProfile();

    const editButton = await profile.findByRole('button', { name: `Edit note ${note.description}` });
    const row = editButton.closest('.cp-generic-note-list-item');
    expect(row).not.toBeNull();
    expect(within(row).getByRole('button', { name: 'View details' })).toBeInTheDocument();
    expect(row.querySelector('.cp-generic-note-body')).toHaveTextContent('Detailed note');
    expect(within(row).getByRole('button', { name: 'Expand comment' })).toHaveAttribute('aria-expanded', 'false');
    expect(row.querySelector('.cp-generic-note-body')).toHaveClass('cp-generic-note-body--collapsed');
    expect(row.querySelector('.cp-generic-note-preview')).toHaveTextContent('Detailed note');
    fireEvent.click(within(row).getByRole('button', { name: 'Expand comment' }));
    expect(row.querySelector('.cp-generic-note-body')).not.toHaveClass('cp-generic-note-body--collapsed');
    expect(row.querySelector('.cp-generic-note-preview')).toHaveTextContent('Detailed note');
    const meta = row.querySelector('.cp-generic-note-meta');
    expect(meta).toHaveTextContent('User #7');
    expect(meta).toContainElement(editButton);
    const timestamp = meta.querySelector('time');
    expect(timestamp).toHaveAttribute('datetime', note.createdAt);
    expect(timestamp).toHaveAttribute('title');
    expect(timestamp).toHaveTextContent(formatGenericCrmDateTime(note.createdAt));
    page.unmount();
    renderPage({ vertical: 'generic' });
    const reopenedProfile = await getProfile();
    const reopenedRow = (await reopenedProfile.findByRole('button', { name: `Edit note ${note.description}` })).closest('.cp-generic-note-list-item');
    expect(within(reopenedRow).getByRole('button', { name: 'Expand comment' })).toHaveAttribute('aria-expanded', 'false');
    expect(reopenedRow.querySelector('.cp-generic-note-body')).toHaveClass('cp-generic-note-body--collapsed');

    const css = readFileSync(path.resolve(__dirname, '../components/contact/ContactProfile.css'), 'utf8');
    const noteContentRule = css.match(/\.cp-generic-note-list-item \.cp-generic-note-content:not\(\.cp-generic-note-content--image\)\s*\{([^}]*)\}/)?.[1] || '';
    expect(noteContentRule).toMatch(/overflow:\s*visible/);
    expect(noteContentRule).toMatch(/white-space:\s*normal/);
    expect(noteContentRule).not.toMatch(/white-space:\s*nowrap/);

    const overviewScrollRule = css.match(/body\[data-vertical="generic"\] \.cp-ov-side \.cp-timeline\s*\{([^}]*)\}/)?.[1] || '';
    expect(overviewScrollRule).toMatch(/overflow-y:\s*auto/);
    expect(overviewScrollRule).toMatch(/flex:\s*1 1 0/);
    expect(overviewScrollRule).toMatch(/min-height:\s*180px/);
  });

  it('opens the note editor from the pencil and persists the updated note', async () => {
    const note = {
      id: 81,
      type: 'Note',
      description: 'Original note',
      createdAt: '2026-10-21T06:00:00.000Z',
      contactId: 42,
      userId: 7,
    };
    const baseFetch = makeFetchImpl({
      activities: { kind: 'ok', data: { data: [note], total: 1, page: 1, limit: 5, totalPages: 1 } },
    });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/42/activities/81' && opts?.method === 'PATCH') {
        return Promise.resolve({ ...note, description: 'Updated note' });
      }
      return baseFetch(url, opts);
    });
    renderPage();
    const profile = await getProfile();

    fireEvent.click(await profile.findByRole('button', { name: 'Edit note Original note' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit note' });
    const editor = within(dialog).getByRole('textbox', { name: 'Note content' });
    await waitFor(() => expect(editor).toHaveTextContent('Original note'));
    editor.textContent = 'Updated note';
    fireEvent.input(editor);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/contacts/42/activities/81',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          description: 'Updated note',
          richDescriptionBase64: 'VXBkYXRlZCBub3Rl',
        }),
      }),
    ));
    expect(await profile.findByText('Updated note')).toBeInTheDocument();
    expect(notifyObj.success).toHaveBeenCalledWith('Note updated.');
  });

  it('stores a Generic CRM ampersand once instead of double-encoding it', async () => {
    const note = {
      id: 83,
      type: 'Note',
      description: 'Original note',
      createdAt: '2026-10-21T06:00:00.000Z',
      contactId: 42,
      userId: 7,
    };
    const baseFetch = makeFetchImpl({
      activities: { kind: 'ok', data: { data: [note], total: 1, page: 1, limit: 5, totalPages: 1 } },
    });
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/42/activities/83' && opts?.method === 'PATCH') {
        return Promise.resolve({ ...note, description: 'done &amp; dusted' });
      }
      return baseFetch(url, opts);
    });
    renderPage({ vertical: 'generic' });
    const profile = await getProfile();

    fireEvent.click(await profile.findByRole('button', { name: 'Edit note Original note' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit note' });
    const editor = within(dialog).getByRole('textbox', { name: 'Note content' });
    await waitFor(() => expect(editor).toHaveTextContent('Original note'));
    editor.innerHTML = 'done &amp; dusted';
    fireEvent.input(editor);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/contacts/42/activities/83',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({
          description: 'done &amp; dusted',
          richDescriptionBase64: 'ZG9uZSAmYW1wOyBkdXN0ZWQ=',
        }),
      }),
    ));
    expect(await profile.findByText('done & dusted')).toBeInTheDocument();
  });

  it('deletes a Generic CRM note after confirmation', async () => {
    const removableNote = {
      id: 82,
      type: 'Note',
      description: 'Removable note',
      createdAt: '2026-10-22T06:00:00.000Z',
      contactId: 42,
      userId: 7,
    };
    const olderNote = {
      id: 81,
      type: 'Note',
      description: 'Older note remains',
      createdAt: '2026-10-21T06:00:00.000Z',
      contactId: 42,
      userId: 7,
    };
    const baseFetch = makeFetchImpl({
      contact: { kind: 'ok', data: { ...BASE_CONTACT, activities: [removableNote, olderNote] } },
      activities: { kind: 'ok', data: { data: [removableNote, olderNote], total: 2, page: 1, limit: 100, totalPages: 1 } },
    });
    let noteDeleted = false;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/42/activities/82' && opts?.method === 'DELETE') {
        noteDeleted = true;
        return Promise.resolve({ deleted: true, id: 82 });
      }
      if (noteDeleted && /^\/api\/contacts\/42\/activities\?/.test(url)) {
        return Promise.resolve({ data: [olderNote], total: 1, page: 1, limit: 100, totalPages: 1 });
      }
      return baseFetch(url, opts);
    });
    renderPage({ vertical: 'generic' });
    const profile = await getProfile();

    fireEvent.click(await profile.findByRole('button', { name: 'Delete note Removable note' }));

    expect(notifyObj.confirm).toHaveBeenCalledWith({
      message: 'Delete this note?',
      confirmText: 'Delete',
      destructive: true,
    });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/contacts/42/activities/82',
      { method: 'DELETE' },
    ));
    await waitFor(() => {
      expect(profile.queryByRole('button', { name: 'Delete note Removable note' })).toBeNull();
    });
    expect(profile.getByText('Older note remains')).toBeInTheDocument();
    expect(notifyObj.success).toHaveBeenCalledWith('Note deleted.');
  });

  it('keeps immediately typed text in the generic note composer', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical: 'generic' });
    const profile = await getProfile();
    const user = userEvent.setup();

    await user.click(profile.getByRole('button', { name: /^Note$/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Add note' });
    const editor = within(dialog).getByRole('textbox', { name: 'Note content' });
    await user.type(editor, 'Follow up tomorrow');

    expect(within(dialog).getByText('Lead:')).toBeInTheDocument();
    expect(within(dialog).queryByText('Contact:')).toBeNull();
    expect(editor).toHaveTextContent('Follow up tomorrow');
    expect(editor).toHaveFocus();
  });

  it.each(['wellness', 'travel'])('keeps the Contact label in the %s note composer', async (vertical) => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical });
    const profile = await getProfile();

    fireEvent.click(profile.getByRole('button', { name: /^Note$/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Add note' });

    expect(within(dialog).getByText('Contact:')).toBeInTheDocument();
    expect(within(dialog).queryByText('Lead:')).toBeNull();
  });
});

describe('Generic CRM contact details', () => {
  it('closes the overlay drawer when Escape is pressed', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [] });
      return Promise.resolve({});
    });
    const onClose = vi.fn();

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer contact={BASE_CONTACT} onClose={onClose} />
      </AuthContext.Provider>,
    );

    await screen.findByRole('dialog', { name: 'Contact details' });
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('formats Created and Last Updated in the Generic workspace timezone', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [] });
      return Promise.resolve({});
    });

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic', timezone: 'Asia/Kolkata' } }}>
        <ContactDetailsDrawer
          inline
          genericTagsEnabled
          contact={{
            ...BASE_CONTACT,
            createdAt: '2026-02-25T05:30:00.000Z',
            updatedAt: '2026-02-25T06:45:00.000Z',
          }}
        />
      </AuthContext.Provider>,
    );

    expect(await screen.findByText('25 Feb 2026, 11:00 AM')).toBeInTheDocument();
    expect(screen.getByText('25 Feb 2026, 12:15 PM')).toBeInTheDocument();
  });

  it('hides empty fields by default and lets the user show them', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [] });
      return Promise.resolve({});
    });

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer inline genericTagsEnabled contact={BASE_CONTACT} />
      </AuthContext.Provider>,
    );

    const showEmptyToggle = await screen.findByRole('checkbox', { name: 'Show empty fields' });
    expect(showEmptyToggle).not.toBeChecked();
    expect(screen.queryByText('External ID')).toBeNull();

    fireEvent.click(showEmptyToggle);

    expect(showEmptyToggle).toBeChecked();
    expect(screen.getByText('External ID')).toBeInTheDocument();
  });

  it('keeps an empty section header visible until empty fields are shown', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [] });
      return Promise.resolve({});
    });

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer inline genericTagsEnabled contact={BASE_CONTACT} />
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('tab', { name: 'UTM Tracker' }));

    expect(screen.getByRole('button', { name: 'Collapse UTM Tracker' })).toBeInTheDocument();
    expect(screen.getByText('No data available')).toBeInTheDocument();
    expect(screen.queryByText('UTM Campaign')).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Show empty fields' }));

    expect(screen.queryByText('No data available')).toBeNull();
    expect(screen.getByText('UTM Campaign')).toBeInTheDocument();
  });

  it.each(['wellness', 'travel'])('keeps empty fields visible by default for %s CRM', async (vertical) => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      return Promise.resolve({});
    });

    render(
      <AuthContext.Provider value={{ tenant: { vertical } }}>
        <ContactDetailsDrawer inline contact={BASE_CONTACT} />
      </AuthContext.Provider>,
    );

    expect(await screen.findByRole('checkbox', { name: 'Show empty fields' })).toBeChecked();
  });

  it('opens the eight-option Status dropdown from New and persists its canonical value', async () => {
    const saveField = vi.fn().mockResolvedValue(undefined);
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [] });
      return Promise.resolve({});
    });

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer
          inline
          genericTagsEnabled
          contact={{ ...BASE_CONTACT, status: 'Lead' }}
          onFieldSave={saveField}
        />
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Status' }));
    const statusSelect = screen.getByRole('combobox', { name: 'Edit Status' });
    expect(statusSelect).toHaveValue('Lead');
    expect(within(statusSelect).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Select…',
      'New',
      'Contacted',
      'Interested',
      'Unqualified',
      'Qualified',
      'Lost',
      'Won',
      'Churned',
    ]);

    fireEvent.change(statusSelect, { target: { value: 'Interested' } });
    await waitFor(() => expect(saveField).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'status' }),
      'Interested',
    ));
  });

  it('filters contact data into Basic, UTM, Custom Tracking, and Ad Information tabs', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve({ fields: [{ id: 1, label: 'Service Type', fieldKey: 'service_type', fieldType: 'text' }] });
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [] });
      return Promise.resolve({});
    });
    const contact = {
      ...BASE_CONTACT,
      customFields: { service_type: 'SEO' },
      webFormSubmissions: [{
        id: 92,
        submittedAt: '2026-10-14T04:30:00.000Z',
        webForm: { id: 8, name: 'October Lead Form' },
        payloadJson: JSON.stringify({
          _meta: { tracking: { pageUrl: 'https://example.com/offer', referrerUrl: 'https://search.example/referrer', utm_source: 'meta', utm_campaign: 'October leads' } },
        }),
      }],
    };

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer inline genericTagsEnabled contact={contact} />
      </AuthContext.Provider>,
    );

    const tabs = await screen.findByRole('tablist', { name: 'Contact detail groups' });
    for (const label of ['All details', 'Basic information', 'UTM Tracker', 'Custom Tracking', 'Ad Information']) {
      expect(within(tabs).getByRole('tab', { name: label })).toBeInTheDocument();
    }

    fireEvent.click(within(tabs).getByRole('tab', { name: 'UTM Tracker' }));
    expect(screen.getByText('meta')).toBeInTheDocument();
    expect(screen.getByText('October leads')).toBeInTheDocument();
    expect(screen.queryByText('UTM Referrer')).toBeNull();
    expect(screen.queryByText('https://search.example/referrer')).toBeNull();
    expect(screen.queryByText('Priya Sharma', { selector: '.cd-filled-value' })).toBeNull();
    expect(screen.queryByText('https://example.com/offer')).toBeNull();

    const utmSection = screen.getByRole('button', { name: 'Collapse UTM Tracker' }).closest('.cd-detail-section');
    expect(utmSection).toHaveClass('is-open');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse UTM Tracker' }));
    expect(utmSection).not.toHaveClass('is-open');
    expect(screen.queryByText('October leads')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Expand UTM Tracker' }));
    expect(screen.getByText('October leads')).toBeInTheDocument();

    fireEvent.click(within(tabs).getByRole('tab', { name: 'Custom Tracking' }));
    expect(await screen.findByText('Service Type')).toBeInTheDocument();
    expect(screen.getByText('SEO')).toBeInTheDocument();
    expect(screen.queryByText('October leads')).toBeNull();

    fireEvent.click(within(tabs).getByRole('tab', { name: 'Ad Information' }));
    expect(screen.getByText('https://example.com/offer')).toBeInTheDocument();
    expect(screen.getByText('https://search.example/referrer')).toBeInTheDocument();
    expect(screen.queryByText('SEO')).toBeNull();

    fireEvent.click(within(tabs).getByRole('tab', { name: 'All details' }));
    expect(screen.getByText('October leads')).toBeInTheDocument();
    expect(screen.getByText('October Lead Form')).toBeInTheDocument();
    expect(screen.getByText('SEO')).toBeInTheDocument();
    expect(screen.getByText('https://example.com/offer')).toBeInTheDocument();
  });

  it('shows imported touchpoint attribution in the UTM and ad detail sections', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [] });
      return Promise.resolve({});
    });

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer
          inline
          genericTagsEnabled
          contact={{
            ...BASE_CONTACT,
            genericImportData: {
              gclid: 'google-click-123',
              fbclid: 'meta-click-456',
              formName: 'Meta Lead Form',
            },
            touchpoints: [{
              source: 'meta_Ads',
              medium: 'leads',
              utmCampaign: '1.2025E+17',
              utmContent: '1.2025E+17',
              landingPage: 'https://example.com/landing',
            }],
          }}
        />
      </AuthContext.Provider>,
    );

    const tabs = await screen.findByRole('tablist', { name: 'Contact detail groups' });
    fireEvent.click(within(tabs).getByRole('tab', { name: 'UTM Tracker' }));
    expect(screen.getByText('meta_Ads')).toBeInTheDocument();
    expect(screen.getByText('leads')).toBeInTheDocument();
    expect(screen.getAllByText('120250000000000000')).toHaveLength(2);
    expect(screen.getByText('google-click-123')).toBeInTheDocument();
    expect(screen.getByText('meta-click-456')).toBeInTheDocument();

    fireEvent.click(within(tabs).getByRole('tab', { name: 'Ad Information' }));
    expect(screen.getByText('https://example.com/landing')).toBeInTheDocument();
    expect(screen.getByText('Meta Lead Form')).toBeInTheDocument();
  });

  it('shows an imported web form name when no matching Web Form submission exists', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [] });
      return Promise.resolve({});
    });

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer
          inline
          genericTagsEnabled
          contact={{ ...BASE_CONTACT, genericImportData: { webForm: 'Imported Landing Form' } }}
        />
      </AuthContext.Provider>,
    );

    fireEvent.click((await screen.findByRole('tablist', { name: 'Contact detail groups' }))
      && screen.getByRole('tab', { name: 'Basic information' }));
    expect(screen.getByText('Imported Landing Form')).toBeInTheDocument();
  });

  it('wraps long generic tracking values inside their field instead of overlapping adjacent data', async () => {
    const longCampaign = 'TEST_ONLY_CAMPAIGN_20261123_WITH_A_VERY_LONG_UNBROKEN_PROVIDER_IDENTIFIER';
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [] });
      return Promise.resolve({});
    });

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer
          inline
          genericTagsEnabled
          contact={{
            ...BASE_CONTACT,
            webFormSubmissions: [{
              id: 93,
              payloadJson: JSON.stringify({ _meta: { tracking: { utm_campaign: longCampaign } } }),
            }],
          }}
        />
      </AuthContext.Provider>,
    );

    const value = await screen.findByText(longCampaign);
    const css = readFileSync(path.resolve(__dirname, '../components/contact/ContactDetailsDrawer.css'), 'utf8');
    const genericValueRule = css.match(/\.cd-generic-sections \.cd-filled-value\s*\{([^}]*)\}/)?.[1] || '';

    expect(value).toHaveClass('cd-filled-value');
    expect(value.closest('.cd-generic-sections')).not.toBeNull();
    expect(genericValueRule).toMatch(/white-space:\s*normal/);
    expect(genericValueRule).toMatch(/overflow-wrap:\s*anywhere/);
    expect(genericValueRule).toMatch(/word-break:\s*break-word/);
  });

  it('selects an existing tag and creates a new tag without duplicates', async () => {
    const saveTags = vi.fn().mockResolvedValue(undefined);
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags' && options.method === 'POST') return Promise.resolve({ name: 'Renewal', color: '#db2777' });
      if (url === '/api/contacts/tags') return Promise.resolve({ tags: [{ name: 'VIP', color: '#2563eb' }, { name: 'Prospect', color: '#059669' }] });
      return Promise.resolve({});
    });
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer inline genericTagsEnabled contact={{ ...BASE_CONTACT, tags: ['VIP'] }} onFieldSave={saveTags} />
      </AuthContext.Provider>,
    );

    const tagCard = document.querySelector('.cd-generic-tags-card');
    expect(tagCard).toBeInTheDocument();
    expect(tagCard.querySelector('.cd-generic-tag-edit')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Edit tags' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit tags' }));
    const picker = await screen.findByRole('dialog', { name: 'Tag selector' });
    const vipLabel = within(picker).getByText('VIP', { exact: true });
    expect(vipLabel.closest('button')).toHaveAttribute('aria-selected', 'true');
    expect(within(picker).queryByLabelText(/Change color for/i)).toBeNull();
    expect(within(picker).getByLabelText('New tag color')).toBeInTheDocument();
    fireEvent.click(within(picker).getByText('Prospect', { exact: true }));
    fireEvent.change(within(picker).getByRole('textbox', { name: 'New tag name' }), { target: { value: 'Renewal' } });
    fireEvent.click(within(picker).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/tags', expect.objectContaining({ method: 'POST' })));
    fireEvent.click(within(picker).getByRole('button', { name: 'Apply tags' }));

    await waitFor(() => expect(saveTags).toHaveBeenCalledWith({ key: 'tags' }, ['VIP', 'Prospect', 'Renewal']));
  });

  it('deletes a saved Generic tag from the detail picker and current lead', async () => {
    const saveTags = vi.fn().mockResolvedValue(undefined);
    fetchApiMock.mockImplementation((url, options = {}) => {
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (url === '/api/contacts/tags' && options.method === 'DELETE') {
        return Promise.resolve({ deletedTag: 'VIP', updatedContacts: 2 });
      }
      if (url === '/api/contacts/tags') {
        return Promise.resolve({ tags: [{ name: 'VIP', color: '#2563eb' }] });
      }
      return Promise.resolve({});
    });

    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' } }}>
        <ContactDetailsDrawer inline genericTagsEnabled contact={{ ...BASE_CONTACT, tags: ['VIP'] }} onFieldSave={saveTags} />
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Edit tags' }));
    const picker = await screen.findByRole('dialog', { name: 'Tag selector' });
    const deleteButton = within(picker).getByRole('button', { name: 'Delete saved tag VIP' });
    expect(deleteButton).toBeVisible();
    expect(deleteButton.querySelector('svg')).not.toBeNull();
    fireEvent.click(deleteButton);

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/tags', {
      method: 'DELETE',
      body: JSON.stringify({ tag: 'VIP', status: 'Lead' }),
    }));
    await waitFor(() => expect(saveTags).toHaveBeenCalledWith({ key: 'tags' }, []));
    expect(within(picker).queryByText('VIP', { exact: true })).toBeNull();
  });

  it.each(['wellness', 'travel'])('does not request the Generic tag catalog for %s CRM', async (vertical) => {
    fetchApiMock.mockImplementation(makeFetchImpl());
    renderPage({ vertical });

    expect(await screen.findByLabelText('Contact profile')).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/contacts/tags')).toBe(false);
    expect(fetchApiMock.mock.calls.some(([url]) => String(url).startsWith('/api/pickup-plot-inventory/lead-status'))).toBe(false);
  });
});

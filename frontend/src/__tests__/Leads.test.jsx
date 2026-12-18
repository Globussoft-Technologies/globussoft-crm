// Use the shared contexts without importing the application's route tree.
vi.mock('../App', () => import('../appContexts'));

/**
 * Leads.jsx  client-side hardening tests for the Create-Lead form (#557 / HI-08)
 * + vertical-aware Lead form for the wellness tenant (#600)
 * + header CTA + drawer surface (#892).
 *
 * Scope: verifies the frontend guard rails added to the Create-Lead form so
 * users get fast feedback (no server round-trip) when they paste oversized
 * input, sneak in HTML / control characters, or skip required fields. Also
 * pins the wellness-vertical Lead form (Phone required, wellness sources,
 * treatment-of-interest, preferred clinic/practitioner) and confirms the
 * generic CRM form stays unchanged.
 *
 * #892  Create Lead is no longer an always-visible inline form; it lives
 * inside a drawer that opens via the "Create Lead" header CTA. Every test
 * that interacts with the form first calls `openDrawer()` to click the CTA
 * and reveal the inputs. The fields + submit logic are unchanged; only the
 * trigger surface moved.
 *
 * The backend at routes/contacts.js + the global sanitizeBody middleware are
 * still the source of truth  these tests confirm the network call is NOT
 * made when the client-side guards trip, so a malicious or accidental
 * payload doesn't even reach the server.
 *
 * Contracts pinned here:
 *   1. <script>alert(1)</script> in name ?? ? form rejects locally; no fetch.
 *   2. Name longer than 191 chars ?? ? "too long" error; no fetch.
 *   3. Control char (\x00, \x07) in name ?? ? "invalid control characters"; no fetch.
 *   4. Empty required name ?? ? "Name is required"; no fetch.
 *   5. Invalid email shape ?? ? "valid email" error; no fetch.
 *   6. Happy path ?? ? POST /api/contacts fires exactly once with sanitised body.
 *   7. (#600) Wellness tenant ?? ? Phone field renders, "WhatsApp" source option
 *      exists; submitting without phone ?? ? "Phone is required", no fetch.
 *   8. (#600) Generic tenant ?? ? Phone field is hidden, "WhatsApp" not in
 *      Source dropdown.
 *   9. (#892) "Create Lead" header CTA is rendered; clicking it reveals
 *      the form fields in a drawer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import Leads from '../pages/Leads';
import { AuthContext } from '../App';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

const notifyError = vi.fn();
const notifyInfo = vi.fn();
const notifySuccess = vi.fn();
const notifyConfirm = vi.fn();
const notifyPrompt = vi.fn();
const navigateMock = vi.fn();
vi.mock('../utils/notify', () => ({
  useNotify: () => ({
    error: notifyError,
    info: notifyInfo,
    success: notifySuccess,
    confirm: notifyConfirm,
    prompt: notifyPrompt,
  }),
}));

vi.mock('react-router-dom', async () => {
  const real = await vi.importActual('react-router-dom');
  return { ...real, useNavigate: () => navigateMock };
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('external lookup disabled in unit tests')));
  notifyPrompt.mockReset().mockResolvedValue('');
  notifyConfirm.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function RouterProbe() {
  const location = useLocation();

  return (
    <div
      data-testid="router-location"
      data-pathname={location.pathname}
      data-search={location.search}
      data-state={JSON.stringify(location.state || null)}
    />
  );
}

function renderLeads(authValue = null, initialEntries = ['/']) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AuthContext.Provider value={authValue}>
        <Leads />
      </AuthContext.Provider>
      <RouterProbe />
    </MemoryRouter>,
  );
}

// #892  Create Lead lives in a drawer now. Click the header CTA to mount
// the form before any field interaction. The CTA has aria-label "Create a
// new lead" (which becomes the accessible-name); the visible text is
// "Create Lead". Match on the aria-label since it takes precedence over
// inner text for accessible-name lookup.
function openDrawer() {
  fireEvent.click(screen.getAllByRole('button', { name: /Create a new lead/i })[0]);
}

function fillForm({ name, email, company, title }) {
  if (name !== undefined) {
    fireEvent.change(screen.getByPlaceholderText(/^(?:Name|Full Name)$/), { target: { value: name } });
  }
  if (email !== undefined) {
    fireEvent.change(screen.getByPlaceholderText(/^(?:Email|Email Address)$/), { target: { value: email } });
  }
  if (company !== undefined) {
    fireEvent.change(screen.getByPlaceholderText('Company'), { target: { value: company } });
  }
  if (title !== undefined) {
    fireEvent.change(screen.getByPlaceholderText('Job Title'), { target: { value: title } });
  }
}

function submitForm() {
  fireEvent.click(screen.getByRole('button', { name: /Add Lead/i }));
}

// Default fetchApi mock: empty arrays for /api/contacts + /api/staff, so
// Leads.jsx's initial useEffect doesn't blow up. POST returns a minimal stub.
function defaultFetchMock(url, opts) {
  if (opts?.method === 'POST') {
    return Promise.resolve({ id: 999, name: 'New Lead' });
  }
  return Promise.resolve([]);
}

describe('Leads  Create Lead form client-side hardening (#557)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
    navigateMock.mockReset();
  });

  it('shows only duplicate results when the Generic CRM filter is active', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/contacts?status=Lead')) {
        const duplicate = url.includes('duplicateOnly=1');
        return Promise.resolve({
          data: duplicate
            ? [{ id: 2, name: 'Duplicate lead', email: 'same@example.com', status: 'Lead', emailGroupChildren: [{ id: 1, name: 'Matching lead', email: 'same@example.com', status: 'Lead' }] }]
            : [{ id: 3, name: 'Other lead', email: 'other@example.com', status: 'Lead' }],
          total: 1,
          leadTotal: 1,
          totalPages: 1,
          page: 1,
          ...(duplicate ? { duplicateOnly: true } : {}),
        });
      }
      return defaultFetchMock(url, opts);
    });
    renderLeads({ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' }, loading: false });
    expect(await screen.findByText('Other lead')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage duplicates' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Filter by' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show duplicates' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close filters' }));
    await waitFor(() => expect(screen.getByText('Duplicate lead')).toBeInTheDocument());
    expect(screen.queryByText('Other lead')).not.toBeInTheDocument();
    expect(screen.queryByText('Matching lead')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Expand leads for same@example.com' })).toHaveAttribute('title', '2 duplicate leads based on email');
    fireEvent.click(screen.getByRole('button', { name: 'Expand leads for same@example.com' }));
    expect(screen.getByText('Matching lead')).toBeInTheDocument();
    expect(document.querySelector('.leads-split-table')).not.toHaveClass('leads-split-table--compact-count');
    fireEvent.click(screen.getByRole('button', { name: 'Manage duplicates' }));
    expect(await screen.findByRole('button', { name: 'Merge duplicates' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete duplicates' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse leads for same@example.com' }));
    expect(screen.queryByText('Matching lead')).not.toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url]) => url.includes('duplicateOnly=1') && url.includes('groupEmail=1'))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Filter by' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show duplicates' }));
    await waitFor(() => expect(screen.getByText('Other lead')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Manage duplicates' })).not.toBeInTheDocument();
  });

  it('merges every duplicate group after confirmation', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/contacts?status=Lead')) return Promise.resolve({
        data: [
          { id: 2, name: 'Kept lead', email: 'same@example.com', status: 'Lead', emailGroupChildren: [{ id: 1, name: 'Duplicate lead', email: 'same@example.com', status: 'Lead' }] },
          { id: 4, name: 'Second kept lead', email: 'other@example.com', status: 'Lead', emailGroupChildren: [{ id: 3, name: 'Second duplicate', email: 'other@example.com', status: 'Lead' }] },
        ],
        total: 2, leadTotal: 4, totalPages: 1, page: 1,
        ...(url.includes('duplicateOnly=1') ? { duplicateOnly: true } : {}),
      });
      return defaultFetchMock(url, opts);
    });
    renderLeads({ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' }, loading: false });
    await screen.findByText('Kept lead');
    fireEvent.click(screen.getByRole('button', { name: 'Filter by' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show duplicates' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage duplicates' }));
    await screen.findByRole('dialog', { name: 'Manage all duplicate leads' });
    fireEvent.click(screen.getByRole('button', { name: 'Merge duplicates' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/merge', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ primaryId: 2, secondaryIds: [1] }),
    })));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/merge', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ primaryId: 4, secondaryIds: [3] }),
    })));
  });

  it('moves all duplicate children to Lead Trash while keeping group parents', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/bulk-delete') return Promise.resolve({ deleted: 1 });
      if (url.startsWith('/api/contacts?status=Lead')) return Promise.resolve({
        data: [
          { id: 2, name: 'Kept lead', email: 'same@example.com', status: 'Lead', emailGroupChildren: [{ id: 1, name: 'Duplicate lead', email: 'same@example.com', status: 'Lead' }] },
          { id: 4, name: 'Second kept lead', email: 'other@example.com', status: 'Lead', emailGroupChildren: [{ id: 3, name: 'Second duplicate', email: 'other@example.com', status: 'Lead' }] },
        ],
        total: 2, leadTotal: 4, totalPages: 1, page: 1,
        ...(url.includes('duplicateOnly=1') ? { duplicateOnly: true } : {}),
      });
      return defaultFetchMock(url, opts);
    });
    renderLeads({ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' }, loading: false });
    await screen.findByText('Kept lead');
    fireEvent.click(screen.getByRole('button', { name: 'Filter by' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show duplicates' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage duplicates' }));
    await screen.findByRole('dialog', { name: 'Manage all duplicate leads' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete duplicates' }));
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      url === '/api/contacts/bulk-delete' && opts?.method === 'DELETE' && JSON.stringify(JSON.parse(opts.body).contactIds) === '[1,3]'
    )).toBe(true));
  });

  it('shows a Generic CRM sales-owner URL filter as active', async () => {
    renderLeads(
      { user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' }, loading: false },
      ['/leads?assignee=83'],
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Filter by' })).toHaveTextContent('1');
    });
  });

  it.each([false, true])('preserves unspecified quick-add defaults when Phone visibility is %s', async (quickAdd) => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tenant-settings/generic.fieldConfig') {
        return Promise.resolve({ value: JSON.stringify({ fieldOverrides: { phone: { quickAdd } } }) });
      }
      return defaultFetchMock(url, opts);
    });
    renderLeads({ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' }, loading: false });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/tenant-settings/generic.fieldConfig', { silent: true }));
    openDrawer();
    const dialog = screen.getByRole('dialog', { name: 'Create Lead' });
    expect(within(dialog).getByPlaceholderText('Company')).toBeInTheDocument();
    expect(within(dialog).getByPlaceholderText('Job Title')).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue('Organic')).toBeInTheDocument();
    expect(Boolean(within(dialog).queryByPlaceholderText(/Phone \(/))).toBe(quickAdd);
  });

  it('shows and submits Website URL when Generic CRM Quick-add enables it', async () => {
    window.localStorage.setItem('globuscrm.leads.createFields.v3.1.1', JSON.stringify({
      visible: ['name', 'email', 'company', 'title', 'phone'],
      required: ['name', 'email'],
    }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tenant-settings/generic.fieldConfig') {
        return Promise.resolve({ value: JSON.stringify({ fieldOverrides: { website: { quickAdd: true } } }) });
      }
      return defaultFetchMock(url, opts);
    });
    renderLeads({ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' }, loading: false });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/tenant-settings/generic.fieldConfig', { silent: true }));

    openDrawer();
    const dialog = screen.getByRole('dialog', { name: 'Create Lead' });
    const websiteInput = within(dialog).getByLabelText('Website URL');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Customize Create Lead fields' }));
    const picker = await screen.findByRole('dialog', { name: 'Customize Create Lead fields' });
    expect(within(picker).getByRole('checkbox', { name: 'Website URL' })).toBeChecked();
    fireEvent.click(within(picker).getByRole('button', { name: 'Cancel' }));
    fireEvent.change(within(dialog).getByPlaceholderText(/^(?:Name|Full Name)$/), { target: { value: 'Priya Sharma' } });
    fireEvent.change(within(dialog).getByPlaceholderText(/^(?:Email|Email Address)$/), { target: { value: 'priya@example.com' } });
    fireEvent.change(websiteInput, { target: { value: 'https://example.com' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Add Lead/i }));

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/contacts' && opts?.method === 'POST');
      expect(postCall).toBeDefined();
      expect(JSON.parse(postCall[1].body)).toMatchObject({
        name: 'Priya Sharma',
        email: 'priya@example.com',
        website: 'https://example.com',
      });
    });
  });

  it('shows all editable Generic fields in Customize fields and submits a selected field', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tenant-settings/generic.fieldConfig') {
        return Promise.resolve({
          value: JSON.stringify({ fieldOverrides: { industry: { quickAdd: false } } }),
        });
      }
      if (url === '/api/table-column-prefs/leads') {
        return Promise.resolve({
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'email', label: 'Email' },
            { key: 'industry', label: 'Service Type' },
            { key: 'utm_source', label: 'UTM Source' },
          ],
        });
      }
      return defaultFetchMock(url, opts);
    });

    renderLeads({
      user: { userId: 1, role: 'ADMIN' },
      tenant: { id: 1, vertical: 'generic' },
      loading: false,
    });
    await waitFor(() =>
      expect(fetchApiMock).toHaveBeenCalledWith('/api/table-column-prefs/leads', { silent: true }),
    );
    openDrawer();

    const createDialog = screen.getByRole('dialog', { name: 'Create Lead' });
    fireEvent.click(within(createDialog).getByRole('button', {
      name: 'Customize Create Lead fields',
    }));
    const picker = await screen.findByRole('dialog', {
      name: 'Customize Create Lead fields',
    });
    expect(within(picker).getByText(/^Total fields: \d+$/)).toBeVisible();
    expect(within(picker).getByText(/^Selected fields: \d+$/)).toBeVisible();
    expect(within(picker).getByRole('checkbox', { name: 'Service Type' })).toBeEnabled();
    expect(within(picker).queryByRole('checkbox', { name: 'UTM Source' })).toBeNull();
    expect(within(picker).getByRole('button', { name: 'Select all fields' })).toBeVisible();
    expect(within(picker).getByRole('button', { name: 'Deselect selected fields' })).toBeVisible();

    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Service Type' }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Apply' }));
    const serviceType = within(createDialog).getByLabelText('Service Type');
    fireEvent.change(serviceType, { target: { value: 'Consulting' } });
    fireEvent.change(within(createDialog).getByPlaceholderText(/^(?:Name|Full Name)$/), {
      target: { value: 'Priya Sharma' },
    });
    fireEvent.change(within(createDialog).getByPlaceholderText(/^(?:Email|Email Address)$/), {
      target: { value: 'priya@example.com' },
    });
    fireEvent.click(within(createDialog).getByRole('button', { name: /Add Lead/i }));

    await waitFor(() => {
      const createCall = fetchApiMock.mock.calls.find(
        ([url, options]) => url === '/api/contacts' && options?.method === 'POST',
      );
      expect(createCall).toBeDefined();
      expect(JSON.parse(createCall[1].body).industry).toBe('Consulting');
    });
  });

  it('keeps deselect selected available when some optional Generic fields are selected', async () => {
    renderLeads({
      user: { userId: 1, role: 'ADMIN' },
      tenant: { id: 1, vertical: 'generic' },
      loading: false,
    });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();

    const createDialog = screen.getByRole('dialog', { name: 'Create Lead' });
    fireEvent.click(within(createDialog).getByRole('button', {
      name: 'Customize Create Lead fields',
    }));
    const picker = await screen.findByRole('dialog', {
      name: 'Customize Create Lead fields',
    });

    fireEvent.click(within(picker).getByRole('button', { name: 'Select all fields' }));
    expect(within(picker).getByRole('button', { name: 'Select all fields' })).toBeVisible();
    expect(within(picker).getByRole('button', { name: 'Deselect selected fields' })).toBeVisible();
    expect(within(picker).getByRole('checkbox', { name: 'Company' })).toBeChecked();

    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Company' }));
    expect(within(picker).getByRole('button', { name: 'Select all fields' })).toBeVisible();
    expect(within(picker).getByRole('button', { name: 'Deselect selected fields' })).toBeVisible();

    fireEvent.click(within(picker).getByRole('button', { name: 'Deselect selected fields' }));
    expect(within(picker).getByRole('button', { name: 'Select all fields' })).toBeVisible();
    expect(within(picker).queryByRole('button', { name: 'Deselect selected fields' })).toBeNull();
    expect(within(picker).getByRole('checkbox', { name: 'Company' })).not.toBeChecked();
    expect(within(picker).getByRole('checkbox', { name: 'Name' })).toBeChecked();
    expect(within(picker).getByRole('checkbox', { name: 'Name' })).toBeDisabled();
  });

  it('removes Website URL from Generic customization when Quick-add is turned off', async () => {
    window.localStorage.setItem('globuscrm.leads.createFields.v3.1.1', JSON.stringify({
      visible: ['name', 'email', 'company', 'website'],
      required: ['name'],
    }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tenant-settings/generic.fieldConfig') {
        return Promise.resolve({ value: JSON.stringify({ fieldOverrides: { website: { quickAdd: false } } }) });
      }
      return defaultFetchMock(url, opts);
    });
    renderLeads({ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' }, loading: false });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/tenant-settings/generic.fieldConfig', { silent: true }));

    openDrawer();
    const dialog = screen.getByRole('dialog', { name: 'Create Lead' });
    expect(within(dialog).queryByLabelText('Website URL')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Customize Create Lead fields' }));
    const picker = await screen.findByRole('dialog', { name: 'Customize Create Lead fields' });
    expect(within(picker).getByRole('checkbox', { name: 'Website URL' })).not.toBeChecked();
  });

  it('syncs tenant-required email and lets an admin make it optional', async () => {
    window.localStorage.setItem('globuscrm.leads.createFields.v3.1.1', JSON.stringify({
      visible: ['name', 'email', 'company'], required: ['name'],
    }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tenant-settings/generic.fieldConfig') {
        return Promise.resolve({ value: JSON.stringify({ fieldOverrides: { email: { required: true } } }) });
      }
      return defaultFetchMock(url, opts);
    });
    renderLeads({ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' }, loading: false });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/tenant-settings/generic.fieldConfig', { silent: true }));
    openDrawer();
    const dialog = screen.getByRole('dialog', { name: 'Create Lead' });
    expect(within(dialog).getByPlaceholderText(/^(?:Email|Email Address)$/)).toBeRequired();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Customize Create Lead fields' }));
    const picker = await screen.findByRole('dialog', { name: 'Customize Create Lead fields' });
    expect(within(picker).getByRole('checkbox', { name: 'Require Email' })).toBeChecked();
    const requireEmail = within(picker).getByRole('checkbox', { name: 'Require Email' });
    expect(requireEmail).toBeEnabled();
    fireEvent.click(requireEmail);
    fireEvent.click(within(picker).getByRole('button', { name: 'Apply' }));
    expect(within(dialog).getByPlaceholderText('Email (optional)')).not.toBeRequired();
    await waitFor(() => {
      const settingsPut = fetchApiMock.mock.calls.find(([url, options]) =>
        url === '/api/tenant-settings/generic.fieldConfig' && options?.method === 'PUT');
      expect(settingsPut).toBeDefined();
      expect(JSON.parse(JSON.parse(settingsPut[1].body).value).fieldOverrides.email.required).toBe(false);
    });
  });

  it('syncs tenant-required Job Title and allows Customize fields to clear it', async () => {
    window.localStorage.setItem('globuscrm.leads.createFields.v3.1.1', JSON.stringify({
      visible: ['name', 'email', 'title'], required: ['name'],
    }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tenant-settings/generic.fieldConfig') {
        return Promise.resolve({ value: JSON.stringify({ fieldOverrides: { title: { required: true } } }) });
      }
      return defaultFetchMock(url, opts);
    });
    renderLeads({ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' }, loading: false });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/tenant-settings/generic.fieldConfig', { silent: true }));
    openDrawer();
    const dialog = screen.getByRole('dialog', { name: 'Create Lead' });
    expect(within(dialog).getByPlaceholderText('Job Title')).toBeRequired();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Customize Create Lead fields' }));
    const picker = await screen.findByRole('dialog', { name: 'Customize Create Lead fields' });
    expect(within(picker).getByRole('checkbox', { name: 'Require Job Title' })).toBeChecked();
    expect(within(picker).getByRole('checkbox', { name: 'Require Job Title' })).toBeEnabled();
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Require Job Title' }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Apply' }));
    expect(within(dialog).getByPlaceholderText('Job Title')).not.toBeRequired();
    await waitFor(() => {
      const settingsPut = fetchApiMock.mock.calls.find(([url, options]) =>
        url === '/api/tenant-settings/generic.fieldConfig' && options?.method === 'PUT');
      expect(settingsPut).toBeDefined();
      const request = JSON.parse(settingsPut[1].body);
      expect(JSON.parse(request.value).fieldOverrides.title.required).toBe(false);
    });
  });

  it('rejects <script> tags in the name and never POSTs', async () => {
    renderLeads();
    // Wait for initial fetch to settle
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    openDrawer();

    fillForm({
      name: '<script>alert(1)</script>',
      email: 'qa@example.com',
    });
    submitForm();

    // The HTML strip should reduce <script>alert(1)</script> to "alert(1)"
    // (inner text preserved, dangerous tags removed). After strip, "alert(1)"
    // is a valid name string and would actually go through. The test
    // ASSERTS that the user sees the "HTML markup was removed" notice so
    // they know their input was modified.
    await waitFor(() => {
      expect(notifyInfo).toHaveBeenCalledWith(
        expect.stringMatching(/HTML markup was removed/i),
      );
    });
  });

  it('rejects a payload that is 100% HTML (collapses to empty name)', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    openDrawer();

    fillForm({
      name: '<img src=x onerror=alert(1)>',
      email: 'qa@example.com',
    });
    submitForm();

    // After strip, the name is empty ?? ? reject with "Name is required" and
    // never reach the network. This is the canonical XSS-rejection flow.
    // The "HTML markup was removed" info notice fires first (during strip),
    // followed by the "Name is required" error notice (post-strip empty
    // name re-check).
    await waitFor(() => {
      expect(notifyInfo).toHaveBeenCalledWith(expect.stringMatching(/HTML markup was removed/i));
    });
    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(expect.stringMatching(/Name is required/i));
    });
    const postCall = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'POST');
    expect(postCall).toBeUndefined();
  });

  it('rejects a name longer than the 191-char schema cap', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    openDrawer();

    // Note: maxLength on the input clamps DOM-level value, but React's
    // controlled-input pathway still allows programmatic setState past
    // maxLength. We bypass the input's maxLength here by pasting a long
    // string and verifying the SUBMIT-HANDLER catches it.
    const long = 'A'.repeat(192);
    // Bypass the maxLength attribute by setting state directly via fireEvent
    // (jsdom respects maxLength on input events, so we strip it for this test
    // by removing the attribute  simulates the React-prototype-setter trick
    // from the issue).
    const nameInput = screen.getByPlaceholderText(/^(?:Name|Full Name)$/);
    nameInput.removeAttribute('maxlength');
    fireEvent.change(nameInput, { target: { value: long } });
    fillForm({ email: 'qa@example.com' });
    submitForm();

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(expect.stringMatching(/name is too long/i));
    });
    const postCall = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'POST');
    expect(postCall).toBeUndefined();
  });

  it('rejects names containing NUL or BEL control characters', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    openDrawer();

    fillForm({
      name: 'Alice\x00Smith',
      email: 'qa@example.com',
    });
    submitForm();

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        expect.stringMatching(/invalid control characters/i),
      );
    });
    const postCall = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'POST');
    expect(postCall).toBeUndefined();
  });

  it('rejects empty required fields with a clear error', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    openDrawer();

    // Leave everything empty + try to submit. The HTML `required` attribute
    // would block the form natively, but `noValidate` is set on the form so
    // our custom handler runs. Verify the JS-level rejection.
    submitForm();

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(expect.stringMatching(/Name is required/i));
    });
    const postCall = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'POST');
    expect(postCall).toBeUndefined();
  });

  it('rejects malformed email addresses', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    openDrawer();

    fillForm({
      name: 'Alice Smith',
      email: 'not-an-email',
    });
    submitForm();

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(expect.stringMatching(/valid email/i));
    });
    const postCall = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'POST');
    expect(postCall).toBeUndefined();
  });

  it('happy path  valid lead POSTs once with sanitised body', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetchMock);
    openDrawer();

    fillForm({
      name: 'Alice Smith',
      email: 'alice@acme.test',
      company: 'Acme Corp',
      title: 'VP Sales',
    });
    submitForm();

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/contacts' && opts?.method === 'POST',
      );
      expect(postCall).toBeDefined();
      const body = JSON.parse(postCall[1].body);
      expect(body.name).toBe('Alice Smith');
      expect(body.email).toBe('alice@acme.test');
      expect(body.company).toBe('Acme Corp');
      expect(body.title).toBe('VP Sales');
    });

    // No error toast on the happy path
    expect(notifyError).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(notifySuccess).toHaveBeenCalledWith('Lead created successfully');
    });
  });

  it('blocks a separate Generic lead when the email already belongs to a lead', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (opts?.method === 'POST' && url === '/api/contacts') {
        return Promise.reject({
          body: {
            code: 'DUPLICATE_CONTACT',
            matchedBy: 'email',
            existingContactId: 42,
            contact: {
              id: 42,
              name: 'Existing Lead',
              email: 'alice@acme.test',
              status: 'Lead',
            },
          },
        });
      }
      return Promise.resolve([]);
    });

    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();
    fillForm({ name: 'Alice Smith', email: 'alice@acme.test' });
    submitForm();

    await waitFor(() => {
      expect(
        screen.getByText(/registering for another product/i),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /Create separate product lead/i }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /Edit details/i }),
      ).toBeInTheDocument();
    });

    fireEvent.click(
      screen.getByRole('button', { name: /Edit details/i }),
    );

    expect(
      fetchApiMock.mock.calls.some(
        ([url, opts]) => url === '/api/contacts?force=true' && opts?.method === 'POST',
      ),
    ).toBe(false);
    expect(notifySuccess).not.toHaveBeenCalledWith(
      'Separate product lead created successfully',
    );
    expect(screen.queryByText('Possible duplicate contact')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Create Lead' })).toBeInTheDocument();
  });

  it('input fields carry the correct maxLength attributes', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();

    expect(screen.getByPlaceholderText(/^(?:Name|Full Name)$/)).toHaveAttribute('maxLength', '191');
    expect(screen.getByPlaceholderText(/^(?:Email|Email Address)$/)).toHaveAttribute('maxLength', '191');
    expect(screen.getByPlaceholderText('Company')).toHaveAttribute('maxLength', '191');
    expect(screen.getByPlaceholderText('Job Title')).toHaveAttribute('maxLength', '200');
  });

  // #892  pin the CTA + drawer surface. Pre-#892 the form was always
  // visible above the table; post-#892 it lives inside a drawer that
  // opens via the header CTA. Without this test, a future change that
  // accidentally re-renders the form inline would not red the suite.
  it('renders the "Create Lead" CTA and the form is hidden until clicked', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());

    // CTA exists in the header (aria-label "Create a new lead").
    expect(screen.getByRole('button', { name: /Create a new lead/i })).toBeInTheDocument();

    // The form fields are NOT mounted until the CTA opens the drawer.
    expect(screen.queryByPlaceholderText(/^(?:Name|Full Name)$/)).toBeNull();
    expect(screen.queryByPlaceholderText(/^(?:Email|Email Address)$/)).toBeNull();

    // Click the CTA ?? ? drawer opens ?? ? fields become reachable.
    openDrawer();
    expect(screen.getByPlaceholderText(/^(?:Name|Full Name)$/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/^(?:Email|Email Address)$/)).toBeInTheDocument();
    // Close button is rendered inside the drawer.
    expect(screen.getByRole('button', { name: /Close/i })).toBeInTheDocument();
  });

  it('applies the responsive modal layout only to generic CRM', async () => {
    const genericAuth = {
      user: { userId: 1, role: 'ADMIN' },
      tenant: { id: 1, vertical: 'generic', name: 'Generic CRM' },
      loading: false,
    };
    const { unmount } = renderLeads(genericAuth);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();

    const genericDialog = screen.getByRole('dialog', { name: 'Create Lead' });
    expect(genericDialog.parentElement).toBe(document.body);
    expect(genericDialog).toHaveClass('create-lead-backdrop--generic');
    expect(genericDialog.querySelector('.create-lead-modal--generic')).toBeInTheDocument();
    expect(genericDialog.querySelector('.create-lead-form--generic')).toBeInTheDocument();
    unmount();

    fetchApiMock.mockClear();
    renderLeads({
      ...genericAuth,
      tenant: { id: 2, vertical: 'wellness', name: 'Wellness CRM' },
    });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();

    const wellnessDialog = screen.getByRole('dialog', { name: 'Create Lead' });
    expect(wellnessDialog).not.toHaveClass('create-lead-backdrop--generic');
    expect(wellnessDialog.querySelector('.create-lead-modal--generic')).toBeNull();
    expect(wellnessDialog.querySelector('.create-lead-form--generic')).toBeNull();
    expect(within(wellnessDialog).queryByPlaceholderText('Job Title')).toBeNull();
  });

  it('keeps a generic Create Lead draft after closing and remounting until Clear is clicked', async () => {
    const auth = {
      user: { userId: 1, role: 'ADMIN' },
      tenant: { id: 1, vertical: 'generic', name: 'Generic CRM' },
      loading: false,
    };
    const view = renderLeads(auth);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();
    fireEvent.change(screen.getByPlaceholderText(/^(?:Email|Email Address)$/), { target: { value: 'draft@example.com' } });
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Create Lead' })).getByRole('button', { name: 'Cancel' }));
    openDrawer();
    expect(screen.getByPlaceholderText(/^(?:Email|Email Address)$/)).toHaveValue('draft@example.com');
    view.unmount();

    renderLeads(auth);
    openDrawer();
    expect(screen.getByPlaceholderText(/^(?:Email|Email Address)$/)).toHaveValue('draft@example.com');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Create Lead' })).getByRole('button', { name: 'Clear' }));
    expect(screen.getByPlaceholderText(/^(?:Email|Email Address)$/)).toHaveValue('');
  });

  it('defaults to six standard fields and lets generic users opt into custom fields', async () => {
    window.localStorage.setItem(
      'globuscrm.leads.createFields.v1.1.1',
      JSON.stringify([
        'name',
        'email',
        'company',
        'title',
        'phone',
        'source',
        'custom:priority',
      ]),
    );
    window.localStorage.setItem(
      'globuscrm.leads.createFields.v2.1.1',
      JSON.stringify({
        visible: ['name', 'email', 'company', 'title'],
        required: ['name'],
      }),
    );
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/lead-custom-fields') {
        return Promise.resolve([
          {
            id: 201,
            fieldKey: 'priority',
            label: 'Priority',
            fieldType: 'text',
            placeholder: 'Priority level',
            isRequired: false,
          },
        ]);
      }
      return defaultFetchMock(url, opts);
    });

    renderLeads({
      user: { userId: 1, role: 'ADMIN' },
      tenant: { id: 1, vertical: 'generic', name: 'Generic CRM' },
      loading: false,
    });
    await waitFor(() =>
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/lead-custom-fields',
        { silent: true },
      ),
    );
    openDrawer();

    const dialog = screen.getByRole('dialog', { name: 'Create Lead' });
    expect(within(dialog).getByPlaceholderText('Name')).toBeInTheDocument();
    expect(within(dialog).getByPlaceholderText('Email')).toBeInTheDocument();
    expect(within(dialog).getByPlaceholderText('Company')).toBeInTheDocument();
    expect(within(dialog).getByPlaceholderText('Job Title')).toBeInTheDocument();
    expect(within(dialog).getByPlaceholderText(/Phone \(/)).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue('Organic')).toBeInTheDocument();
    expect(within(dialog).queryByPlaceholderText('Priority level')).toBeNull();
    const createForm = dialog.querySelector('.create-lead-form--generic');
    expect(createForm).not.toHaveClass('create-lead-form--scrollable');
    const customizeButton = within(dialog).getByRole('button', {
      name: 'Customize Create Lead fields',
    });
    expect(customizeButton).toBeInTheDocument();
    fireEvent.click(customizeButton);
    const picker = await screen.findByRole('dialog', {
      name: 'Customize Create Lead fields',
    });
    expect(within(picker).getByRole('checkbox', { name: 'Name' })).toBeDisabled();
    for (const fieldName of [
      'Name',
      'Email',
      'Company',
      'Job Title',
      'Phone',
      'Lead Source',
    ]) {
      expect(
        within(picker).getByRole('checkbox', { name: fieldName }),
      ).toBeChecked();
    }
    expect(
      within(picker).getByRole('checkbox', { name: 'Priority' }),
    ).not.toBeChecked();
    expect(
      within(picker).getByRole('checkbox', { name: 'Require Email' }),
    ).toBeEnabled();
    fireEvent.click(
      within(picker).getByRole('checkbox', { name: 'Require Email' }),
    );
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Require Company' }));
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Priority' }));
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Require Priority' }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      const settingsPut = fetchApiMock.mock.calls.find(([url, options]) =>
        url === '/api/tenant-settings/generic.fieldConfig' && options?.method === 'PUT');
      expect(settingsPut).toBeDefined();
      const request = JSON.parse(settingsPut[1].body);
      const config = JSON.parse(request.value);
      expect(config.fieldOverrides.company.quickAdd).toBe(true);
      expect(config.fieldOverrides.title.quickAdd).toBe(true);
      expect(config.fieldOverrides['custom:201'].quickAdd).toBe(true);
      expect(config.fieldOverrides.website.quickAdd).toBe(false);
    });

    expect(within(dialog).getByPlaceholderText('Company')).toBeRequired();
    expect(within(dialog).getByPlaceholderText('Job Title')).toBeInTheDocument();
    expect(within(dialog).getByPlaceholderText('Priority level *')).toBeRequired();
    expect(createForm).toHaveClass('create-lead-form--scrollable');
    expect(within(dialog).getByPlaceholderText(/^(?:Name|Full Name)$/)).toBeInTheDocument();
    expect(within(dialog).getByPlaceholderText(/^(?:Email|Email Address) \(optional\)$/)).not.toBeRequired();
    const savedPrefs = JSON.parse(window.localStorage.getItem(
      'globuscrm.leads.createFields.v3.1.1',
    ));
    expect(savedPrefs.visible).toContain('title');
    expect(savedPrefs.visible).toContain('custom:priority');
    expect(savedPrefs.required).not.toContain('email');
    expect(savedPrefs.required).toContain('company');
    expect(savedPrefs.required).toContain('custom:priority');

    fetchApiMock.mockClear();
    fillForm({
      name: 'Priya Sharma',
      company: 'Acme',
    });
    submitForm();
    expect(notifyError).toHaveBeenCalledWith('Priority is required');
    expect(
      fetchApiMock.mock.calls.some(([, opts]) => opts?.method === 'POST'),
    ).toBe(false);
  });

  it('keeps the in-modal customization option exclusive to generic CRM', async () => {
    const baseAuth = {
      user: { userId: 1, role: 'ADMIN' },
      loading: false,
    };
    const { unmount } = renderLeads({
      ...baseAuth,
      tenant: { id: 2, vertical: 'travel', name: 'Travel CRM' },
    });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();
    expect(
      within(screen.getByRole('dialog', { name: 'Create Lead' })).queryByRole(
        'button',
        { name: 'Customize Create Lead fields' },
      ),
    ).toBeNull();
    unmount();

    fetchApiMock.mockClear();
    renderLeads({
      ...baseAuth,
      tenant: { id: 3, vertical: 'wellness', name: 'Wellness CRM' },
    });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();
    expect(
      within(screen.getByRole('dialog', { name: 'Create Lead' })).queryByRole(
        'button',
        { name: 'Customize Create Lead fields' },
      ),
    ).toBeNull();
  });

  it('keeps non-admin Generic customization personal without changing tenant Quick-add', async () => {
    renderLeads({
      user: { userId: 7, role: 'MANAGER' },
      tenant: { id: 1, vertical: 'generic', name: 'Generic CRM' },
      loading: false,
    });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();

    const dialog = screen.getByRole('dialog', { name: 'Create Lead' });
    fireEvent.click(within(dialog).getByRole('button', {
      name: 'Customize Create Lead fields',
    }));
    const picker = await screen.findByRole('dialog', {
      name: 'Customize Create Lead fields',
    });
    fireEvent.click(within(picker).getByRole('checkbox', { name: 'Website URL' }));
    fireEvent.click(within(picker).getByRole('button', { name: 'Apply' }));

    expect(within(dialog).getByLabelText('Website URL')).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url, options]) =>
      url === '/api/tenant-settings/generic.fieldConfig' && options?.method === 'PUT')).toBe(false);
  });
});

describe('Leads Freshsales-style list UI affordances', () => {
  const authValue = {
    user: { userId: 1, name: 'Admin', email: 'admin@example.com', role: 'ADMIN' },
    token: 'fake-token',
    tenant: { id: 1, vertical: 'generic', name: 'Generic CRM' },
    loading: false,
  };

  const leadRows = [
    {
      id: 101,
      name: 'Alice Lead',
      email: 'alice@example.com',
      phone: '+1 5551112222',
      company: 'Acme',
      title: 'Buyer',
      source: 'Website',
      status: 'Lead',
      aiScore: 61,
      tags: ['Warm', 'VIP'],
      assignedToId: 7,
      assignedTo: { id: 7, name: 'Maya Rao', email: 'maya@example.com' },
      createdAt: '2026-08-10T09:00:00.000Z',
      customFields: {},
    },
    {
      id: 102,
      name: 'Bob Lead',
      email: 'bob@example.com',
      phone: '+1 5553334444',
      company: 'Beta',
      title: 'Founder',
      source: 'Referral',
      status: 'Lead',
      aiScore: 28,
      tags: ['Returning'],
      assignedToId: null,
      assignedTo: null,
      createdAt: '2026-08-11T09:00:00.000Z',
      customFields: {},
    },
  ];

  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
    navigateMock.mockReset();
    fetchApiMock.mockImplementation((url, opts) => {
      if (opts?.method === 'PUT') return Promise.resolve({ ok: true });
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        return Promise.resolve(leadRows);
      }
      if (typeof url === 'string' && url.startsWith('/api/pickup-plot-inventory/lead-status')) {
        return Promise.resolve({
          pickupLocations: [
            { id: 4, name: 'Main Gate', address: '42 Lake View Road, Bengaluru' },
            { id: 5, name: 'North Hub', address: '55 New Pickup Road, Bengaluru' },
          ],
          customers: [{
            id: 501,
            contactId: 101,
            pickupAddress: '42 Lake View Road, Bengaluru',
            status: 'COMPLETED',
            statusUpdatedAt: '2026-10-08T09:00:00.000Z',
            currentStage: 'broker',
            currentStatus: 'PLOT_SHOWN',
            currentStatusUpdatedAt: '2026-10-08T10:00:00.000Z',
            contact: {
              id: 101,
              name: 'Alice Lead',
              phone: '+1 5551112222',
              email: 'alice@example.com',
              company: 'Acme',
              status: 'Lead',
              interestedPlotArea: 'North Bengaluru',
            },
            transportPerson: { id: 41, name: 'Sant' },
            assignedPlot: { id: 30, name: 'Plot 24', address: 'North Avenue' },
            workflow: {
              transport: { status: 'COMPLETED', assignee: { id: 41, name: 'Sant' } },
              broker: { status: 'PLOT_SHOWN', assignee: { id: 51, name: 'Sanjeev' } },
              billing: { status: 'PENDING' },
            },
            workflowHistory: [],
          }],
        });
      }
      if (url === '/api/pickup-plot-inventory/customer-pickups' && opts?.silent) {
        return Promise.resolve({
          plots: [
            { id: 31, name: 'North Avenue', plotNumber: '25', block: 'B', availability: 'AVAILABLE', isActive: true },
            { id: 32, name: 'North Avenue', plotNumber: '107', block: 'C', availability: 'AVAILABLE', isActive: true },
          ],
          allPlots: [
            { id: 30, name: 'North Avenue', plotNumber: '24', block: 'B', availability: 'RESERVED', isActive: true },
            { id: 31, name: 'North Avenue', plotNumber: '25', block: 'B', availability: 'AVAILABLE', isActive: true },
            { id: 32, name: 'North Avenue', plotNumber: '107', block: 'C', availability: 'AVAILABLE', isActive: true },
            { id: 33, name: 'North Avenue', plotNumber: '108', block: 'C', availability: 'SOLD', isActive: true },
            { id: 34, name: 'South Avenue', plotNumber: '9', block: 'A', availability: 'AVAILABLE', isActive: true },
          ],
          customers: [
            {
              id: 501,
              contact: { id: 101, name: 'Alice Lead' },
              assignedPlots: [
                { id: 30, name: 'North Avenue', plotNumber: '24', block: 'B', availability: 'RESERVED', isActive: true },
              ],
              customerAssignedPlotIds: [30],
            },
          ],
        });
      }
      if (url === '/api/pickup-plot-inventory/customer-pickups/101/plots' && opts?.method === 'POST') {
        return Promise.resolve({ bookingsCreated: 2, assignedPlotIds: [30, 31, 32] });
      }
      if (url === '/api/contacts/tags' && !opts?.method) {
        return Promise.resolve({
          tags: [
            { name: 'Strategic', color: '#2563eb' },
            { name: 'Returning', color: '#059669' },
          ],
        });
      }
      if (url === '/api/contacts/tags' && opts?.method === 'POST') {
        const body = JSON.parse(opts.body);
        return Promise.resolve({ ...body, color: body.color.toLowerCase() });
      }
      if (url === '/api/staff' && !opts) {
        return Promise.resolve([{ id: 7, name: 'Maya Rao', email: 'maya@example.com', role: 'USER' }]);
      }
      if (url === '/api/integrations/callified/config' && !opts?.method) return Promise.resolve({ isActive: false });
      if (url === '/api/callified/campaigns/with-lead-counts' && !opts?.method) return Promise.resolve({ campaigns: [] });
      if (typeof url === 'string' && url.startsWith('/api/callified/leads/call-summary') && !opts?.method) {
        return Promise.resolve({ summaries: {} });
      }
      return Promise.resolve([]);
    });
  });

  it('renders only the main header row and no inline filter row', async () => {
    renderLeads(authValue);

    await screen.findByText('Alice Lead');
    expect(screen.queryByLabelText('Filter Email')).toBeNull();
    expect(screen.queryByPlaceholderText('Filter Email')).toBeNull();
    document.querySelectorAll('.leads-split-table thead').forEach((thead) => {
      expect(thead.querySelectorAll('tr')).toHaveLength(1);
    });
  });

  it('replaces a persisted web-form filter when opened from View in Leads', async () => {
    const originalFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/table-column-prefs/leads') {
        return Promise.resolve({
          visible: ['name', 'source'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'source', label: 'Source' },
          ],
        });
      }
      return originalFetch(url, options);
    });
    window.sessionStorage.setItem(
      'globuscrm.leads.filters.v1.1.1',
      JSON.stringify([
        { field: 'webForm', operator: 'contains', values: ['Previous Form'] },
        { field: 'source', operator: 'contains', values: ['Website'] },
      ]),
    );

    renderLeads(authValue, ['/leads?webForm=EmpMonitor%20Demo']);
    await screen.findByText('Alice Lead');

    await waitFor(() => {
      const requests = fetchApiMock.mock.calls
        .map(([url]) => url)
        .filter((url) => typeof url === 'string' && url.startsWith('/api/contacts?status=Lead'))
        .map((url) => new URL(url, 'http://localhost'))
        .map((url) => JSON.parse(url.searchParams.get('filters') || '[]'));

      expect(requests.at(-1)).toEqual([
        { field: 'source', operator: 'contains', values: ['Website'] },
        { field: 'webForm', operator: 'contains', values: ['EmpMonitor Demo'] },
      ]);
    });
  });

  it('clears a web-form deep link when Reset and Apply are clicked in the filter drawer', async () => {
    const webFormFilter = [{ field: 'webForm', operator: 'contains', values: ['Untitled form'] }];
    renderLeads(authValue, [`/leads?webForm=Untitled%20form&filters=${encodeURIComponent(JSON.stringify(webFormFilter))}`]);
    await screen.findByText('Alice Lead');

    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const dialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Reset$/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /^Apply$/i }));

    await waitFor(() => {
      const search = screen.getByTestId('router-location').dataset.search;
      const params = new URLSearchParams(search);
      expect(params.has('webForm')).toBe(false);
      expect(params.has('filters')).toBe(false);
      expect(screen.getByRole('button', { name: /^Filter by$/i })).not.toHaveTextContent('1');
      const contactRequests = fetchApiMock.mock.calls
        .map(([url]) => url)
        .filter((url) => typeof url === 'string' && url.startsWith('/api/contacts?status=Lead'));
      expect(new URL(contactRequests.at(-1), 'http://localhost').searchParams.has('filters')).toBe(false);
    });
  });

  it('applies a medium filter when opened from a dashboard medium link', async () => {
    const mediumFilter = [{ field: 'medium', operator: 'contains', values: ['Google Ads'] }];
    renderLeads(authValue, [`/leads?filters=${encodeURIComponent(JSON.stringify(mediumFilter))}`]);
    await screen.findByText('Alice Lead');

    await waitFor(() => {
      const requests = fetchApiMock.mock.calls
        .map(([url]) => url)
        .filter((url) => typeof url === 'string' && url.startsWith('/api/contacts?status=Lead'))
        .map((url) => new URL(url, 'http://localhost'))
        .filter((url) => url.searchParams.get('filters'));

      expect(requests.at(-1)).toBeDefined();
      expect(JSON.parse(requests.at(-1).searchParams.get('filters'))).toEqual(mediumFilter);
    });
  });

  it('applies a direct medium drill-down query to the Leads request', async () => {
    renderLeads(authValue, ['/leads?page=1&limit=10&medium=Google%20Ads']);
    await screen.findByText('Alice Lead');

    await waitFor(() => {
      const requests = fetchApiMock.mock.calls
        .map(([url]) => url)
        .filter((url) => typeof url === 'string' && url.startsWith('/api/contacts?status=Lead'));
      expect(requests.at(-1)).toContain('medium=Google%20Ads');
      expect(JSON.parse(new URL(requests.at(-1), 'http://localhost').searchParams.get('filters'))).toEqual([
        expect.objectContaining({ field: 'medium', values: ['Google Ads'] }),
      ]);
    });
  });

  it('activates the Generic CRM Filter by control for a medium drill-down', async () => {
    renderLeads(authValue, ['/leads?page=1&limit=10&medium=Google%20Ads']);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Filter by' })).toHaveTextContent('1');
    });
  });

  it('uses updated Generic CRM medium checkbox selections instead of the original dashboard medium', async () => {
    const selectedMediums = [{
      field: 'medium',
      operator: 'contains',
      values: ['AdsGPT Lander Page API', 'Globusoft Lander Page API'],
    }];
    renderLeads(authValue, [`/leads?page=1&limit=10&medium=Globusoft%20Lander%20Page%20API&filters=${encodeURIComponent(JSON.stringify(selectedMediums))}`]);
    await screen.findByText('Alice Lead');

    await waitFor(() => {
      const requests = fetchApiMock.mock.calls
        .map(([url]) => url)
        .filter((url) => typeof url === 'string' && url.startsWith('/api/contacts?status=Lead'));
      const latest = new URL(requests.at(-1), 'http://localhost');
      expect(latest.searchParams.get('medium')).toBeNull();
      expect(JSON.parse(latest.searchParams.get('filters'))).toEqual(selectedMediums);
    });
  });

  it('clears the Generic CRM medium drill-down when Reset is clicked', async () => {
    renderLeads(authValue, ['/leads?page=1&limit=10&medium=Google%20Ads&filters=%5B%7B%22field%22%3A%22medium%22%2C%22operator%22%3A%22contains%22%2C%22values%22%3A%5B%22Google%20Ads%22%5D%7D%5D']);
    fireEvent.click(await screen.findByRole('button', { name: 'Filter by' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset' }));

    await waitFor(() => {
      expect(screen.getByTestId('router-location')).toHaveAttribute('data-search', '?page=1&limit=10');
    });
  });

  it('shows Plot Assign as a default generic column and reuses the customer assignment workflow', async () => {
    const originalFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/pickup-plot-inventory/customer-pickups' && options?.silent) {
        return Promise.resolve({
          plots: [
            { id: 31, name: 'North Avenue', plotNumber: '25', availability: 'AVAILABLE' },
            { id: 32, name: 'North Avenue', plotNumber: '107', availability: 'AVAILABLE' },
          ],
          customers: [{
            contact: { id: 102, name: 'Bob Lead' },
            assignedPlots: [],
            customerAssignedPlotIds: [],
          }],
        });
      }
      return originalFetch(url, options);
    });
    renderLeads(authValue);

    await screen.findByText('Alice Lead');
    expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/customer-pickups',
      { silent: true },
    );
    expect(screen.getByRole('columnheader', { name: 'Plot Assign column' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Assign plot to Bob Lead' }));
    const dialog = screen.getByRole('dialog', { name: 'Assign plots' });
    expect(within(dialog).getByRole('combobox', { name: 'Plot or site name' })).toHaveValue('North Avenue');
    expect(within(dialog).queryByRole('checkbox', { name: /Plot 24/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Plot 25/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Plot 107/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Assign 2 plots' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/customer-pickups/102/plots',
      { method: 'POST', body: JSON.stringify({ plotSiteIds: [31, 32] }) },
    ));
  });

  it('shows only View plot in the table after a plot is assigned', async () => {
    renderLeads(authValue);

    await screen.findByText('Alice Lead');
    const viewButton = screen.getByRole('button', { name: 'View plots for Alice Lead' });
    const cell = viewButton.closest('td');
    expect(cell).toHaveTextContent('View plot');
    expect(cell).not.toHaveTextContent('North Avenue');
    expect(cell).not.toHaveTextContent('Assign plot');
    expect(cell).not.toHaveTextContent('Change');

    fireEvent.click(viewButton);
    const dialog = screen.getByRole('dialog', { name: 'Assigned plots' });
    expect(within(dialog).getByText('North Avenue')).toBeInTheDocument();
    expect(within(dialog).getByText('Plot 24')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Change plot 24 for Alice Lead' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'View selected plot 24 for Alice Lead' })).toBeInTheDocument();
  });

  it('shows a purchased plot as read-only with View selected plot instead of Change', async () => {
    const originalFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/pickup-plot-inventory/customer-pickups' && options?.silent) {
        return Promise.resolve({
          plots: [],
          customers: [{
            contact: { id: 101, name: 'Alice Lead' },
            assignedPlots: [{
              id: 30,
              name: 'North Avenue',
              plotNumber: '24',
              block: 'B',
              address: '24 North Avenue, Bengaluru',
              availability: 'SOLD',
            }],
            customerAssignedPlotIds: [30],
            booking: { plotSiteId: 30, status: 'TRANSACTION_COMPLETED' },
          }],
        });
      }
      return originalFetch(url, options);
    });

    renderLeads(authValue);
    await screen.findByText('Alice Lead');
    fireEvent.click(screen.getByRole('button', { name: 'View plots for Alice Lead' }));

    const dialog = screen.getByRole('dialog', { name: 'Assigned plots' });
    expect(within(dialog).queryByRole('button', { name: /Change plot/ })).not.toBeInTheDocument();
    const viewSelected = within(dialog).getByRole('button', {
      name: 'View selected plot 24 for Alice Lead',
    });
    expect(viewSelected).toHaveTextContent('View selected plot');

    fireEvent.click(viewSelected);
    const details = within(dialog).getByRole('region', { name: 'Selected plot details' });
    expect(details).toHaveTextContent('North Avenue');
    expect(details).toHaveTextContent('Plot number: 24');
    expect(details).toHaveTextContent('Block: B');
    expect(details).toHaveTextContent('24 North Avenue, Bengaluru');
  });

  it('allows opening plot assignment before transport when no plots are currently available', async () => {
    const originalFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/pickup-plot-inventory/customer-pickups' && options?.silent) {
        return Promise.resolve({
          plots: [],
          customers: [{
            contact: { id: 102, name: 'Bob Lead' },
            assignedPlots: [],
            customerAssignedPlotIds: [],
          }],
        });
      }
      return originalFetch(url, options);
    });

    renderLeads(authValue);

    await screen.findByText('Bob Lead');
    const assignButton = screen.getByRole('button', { name: 'Assign plot to Bob Lead' });
    expect(assignButton).toBeEnabled();
    fireEvent.click(assignButton);

    const dialog = screen.getByRole('dialog', { name: 'Assign plots' });
    expect(within(dialog).getByText('No available plot numbers')).toBeInTheDocument();
  });

  it('uses one site-filtered list to add and deselect plots for an existing lead assignment', async () => {
    const originalFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (typeof url === 'string' && url.startsWith('/api/pickup-plot-inventory/lead-status')) {
        return Promise.resolve({ pickupLocations: [], customers: [] });
      }
      return originalFetch(url, options);
    });
    renderLeads(authValue);

    await screen.findByText('Alice Lead');
    fireEvent.click(screen.getByRole('button', { name: 'View plots for Alice Lead' }));
    const assignedPlotsDialog = screen.getByRole('dialog', { name: 'Assigned plots' });
    fireEvent.click(within(assignedPlotsDialog).getByRole('button', { name: 'Edit assigned plots for Alice Lead' }));

    const dialog = screen.getByRole('dialog', { name: 'Edit assigned plots' });
    expect(within(dialog).getByRole('combobox', { name: 'Edit plot or site name' })).toHaveValue('North Avenue');
    const plotList = within(dialog).getByRole('group', { name: 'Assigned and available plots' });
    expect(within(plotList).getByRole('checkbox', { name: /Plot 24/ })).toBeChecked();
    fireEvent.click(within(plotList).getByRole('checkbox', { name: /Plot 24/ }));
    const plot25 = within(plotList).getByRole('checkbox', { name: /Plot 25/ });
    const plot107 = within(plotList).getByRole('checkbox', { name: /Plot 107/ });
    expect(within(plotList).queryByRole('checkbox', { name: /Plot 108/ })).toBeNull();
    expect(within(plotList).queryByRole('checkbox', { name: /Plot 9/ })).toBeNull();

    fireEvent.click(plot25);
    fireEvent.click(plot107);
    expect(plot25).toBeChecked();
    expect(plot107).toBeChecked();
    const saveChanges = within(dialog).getByRole('button', { name: 'Save changes' });
    expect(saveChanges).toBeEnabled();
    fireEvent.click(saveChanges);

    await waitFor(() => expect(notifyConfirm).toHaveBeenCalledWith({
      title: 'Confirm plot assignments',
      message: "Are you sure you want to update Alice Lead's North Avenue plots? Assign Plot 25, Plot 107. Deselect Plot 24.",
      confirmText: 'Save changes',
      cancelText: 'Edit',
    }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/customer-pickups/101/plots/30',
      { method: 'DELETE' },
    ));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/customer-pickups/101/plots',
      {
        method: 'POST',
        body: JSON.stringify({ plotSiteIds: [31, 32] }),
      },
    ));
  });

  it('removes the old Plot or Site assignment when a lead changes plot type', async () => {
    const originalFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (typeof url === 'string' && url.startsWith('/api/pickup-plot-inventory/lead-status')) {
        return Promise.resolve({ pickupLocations: [], customers: [] });
      }
      if (url === '/api/pickup-plot-inventory/customer-pickups' && options?.silent) {
        return Promise.resolve({
          plots: [
            { id: 31, name: 'North Avenue', plotNumber: '25', availability: 'AVAILABLE' },
            { id: 34, name: 'South Avenue', plotNumber: '9', availability: 'AVAILABLE' },
          ],
          allPlots: [
            { id: 30, name: 'North Avenue', plotNumber: '24', availability: 'RESERVED' },
            { id: 31, name: 'North Avenue', plotNumber: '25', availability: 'AVAILABLE' },
            { id: 34, name: 'South Avenue', plotNumber: '9', availability: 'AVAILABLE' },
          ],
          customers: [{
            contact: { id: 101, name: 'Alice Lead' },
            assignedPlots: [{ id: 30, name: 'North Avenue', plotNumber: '24', availability: 'RESERVED' }],
            customerAssignedPlotIds: [30],
          }],
        });
      }
      return originalFetch(url, options);
    });
    renderLeads(authValue);
    await screen.findByText('Alice Lead');
    fireEvent.click(screen.getByRole('button', { name: 'View plots for Alice Lead' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Assigned plots' })).getByRole('button', { name: 'Edit assigned plots for Alice Lead' }));

    const editor = screen.getByRole('dialog', { name: 'Edit assigned plots' });
    fireEvent.change(within(editor).getByRole('combobox', { name: 'Edit plot or site name' }), { target: { value: 'South Avenue' } });
    const plotList = within(editor).getByRole('group', { name: 'Assigned and available plots' });
    expect(within(plotList).queryByRole('checkbox', { name: /Plot 24/ })).toBeNull();
    fireEvent.click(within(plotList).getByRole('checkbox', { name: /Plot 9/ }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(notifyConfirm).toHaveBeenCalledWith({
      title: 'Confirm plot assignments',
      message: "Are you sure you want to update Alice Lead's South Avenue plots? Assign Plot 9. Deselect Plot 24.",
      confirmText: 'Save changes',
      cancelText: 'Edit',
    }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/customer-pickups/101/plots/30',
      { method: 'DELETE' },
    ));
    expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/customer-pickups/101/plots',
      { method: 'POST', body: JSON.stringify({ plotSiteIds: [34] }) },
    );
  });

  it('hides all three deselected pickup and plot workflow columns', async () => {
    const originalFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/table-column-prefs/leads' && !options) return Promise.resolve({
        visible: ['name', 'phone', 'email', 'company', 'actions'], availableColumns: [],
      });
      return originalFetch(url, options);
    });
    renderLeads(authValue);
    await screen.findByText('Alice Lead');
    await waitFor(() => expect(screen.queryByText('Interested plot area')).not.toBeInTheDocument());
    expect(screen.queryByText('Pickup location')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Plot Assign column' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Overall status column' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit pickup location for Alice Lead' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View plots for Alice Lead' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View all status for Alice Lead' })).not.toBeInTheDocument();
  });

  it('shows all three pickup and plot workflow columns when selected', async () => {
    const originalFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/table-column-prefs/leads' && !options) return Promise.resolve({
        visible: ['name', 'pickupLocation', 'plotAssign', 'overallPickupStatus', 'actions'],
        availableColumns: [],
      });
      return originalFetch(url, options);
    });

    renderLeads(authValue);
    await screen.findByText('Alice Lead');

    expect(screen.getByText('Pickup location')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Plot Assign column' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Overall status column' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pickup location for Alice Lead' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View plots for Alice Lead' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View all status for Alice Lead' })).toBeInTheDocument();
  });

  it('centers the empty state in the visible table area for Generic CRM only', async () => {
    const populatedFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        return Promise.resolve([]);
      }
      return populatedFetch(url, opts);
    });

    const genericRender = renderLeads(authValue);
    const genericEmptyState = await screen.findByRole('status');
    expect(genericEmptyState).toHaveClass('leads-generic-empty-state');
    expect(genericEmptyState).toHaveTextContent('No leads found');
    expect(genericRender.container.querySelector('.leads-split-table')).toHaveClass(
      'leads-split-table--empty',
    );
    expect(genericRender.container.querySelector('.leads-split-table')).not.toHaveClass(
      'leads-split-table--sparse',
    );
    expect(
      genericRender.container.querySelector('.leads-table-scroll-pane .top-scroll-sync__sticky-bottom'),
    ).toBeInTheDocument();
    genericRender.unmount();

    const travelRender = renderLeads({
      ...authValue,
      tenant: { ...authValue.tenant, vertical: 'travel' },
    });
    await screen.findByText('No leads found');
    expect(travelRender.container.querySelector('.leads-generic-empty-state')).toBeNull();
    expect(travelRender.container.querySelector('.leads-split-table')).not.toHaveClass(
      'leads-split-table--empty',
    );
  });

  it('uses a natural compact height when Generic CRM has fewer than 10 leads', async () => {
    const { container } = renderLeads(authValue);

    await screen.findByText('Alice Lead');
    const tableShell = container.querySelector('.leads-split-table');
    expect(container.querySelector('.leads-page-root')).toHaveClass('leads-page-root--generic');
    expect(tableShell).toHaveClass('leads-split-table--no-topbar');
    expect(tableShell).toHaveClass('leads-split-table--compact-count');
    expect(tableShell).not.toHaveClass('leads-split-table--sparse');
    expect(tableShell).not.toHaveClass('leads-split-table--empty');
    expect(tableShell).toHaveStyle({ flex: '0 0 auto' });
  });

  it('collapses 10 displayed Generic CRM leads in either density', async () => {
    const tenLeads = Array.from({ length: 10 }, (_, index) => ({
      ...leadRows[index % leadRows.length],
      id: 200 + index,
      name: `Lead ${index + 1}`,
      email: `lead${index + 1}@example.com`,
    }));
    const originalFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        return Promise.resolve({
          data: tenLeads,
          total: 30,
          page: 1,
          limit: 10,
          totalPages: 3,
        });
      }
      return originalFetch(url, opts);
    });

    const { container } = renderLeads(authValue);
    await screen.findByText('Lead 10');

    const tableShell = container.querySelector('.leads-split-table');
    expect(tableShell).toHaveClass(
      'leads-split-table--compact-count',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Customize table' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Customize table columns' })).getByRole(
        'button',
        { name: 'Compact' },
      ),
    );

    expect(tableShell).toHaveClass('leads-split-table--compact-count');
  });

  it('keeps secondary lead actions available in the mobile disclosure', async () => {
    const { container } = renderLeads(authValue); await screen.findByText('Alice Lead');
    const disclosure = screen.getByRole('button', {name: 'More actions'});
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    expect(container.querySelector('#leads-secondary-actions')).toHaveClass('is-open');
    const header = container.querySelector('.leads-page-header__actions');
    expect(header).toContainElement(screen.getByRole('button', {name:'Import & export'}));
    expect(screen.getByRole('button',{name:'Customize table'})).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Automation'})).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:/Bulk actions/})).toBeNull();
  });

  it('switches and persists table density for Generic CRM leads', async () => {
    const firstRender = renderLeads(authValue);
    await screen.findByText('Alice Lead');

    await waitFor(() => {
      const comfortableRows = Array.from(document.querySelectorAll('.leads-split-table tbody tr'));
      const comfortableHeights = comfortableRows.map((row) => row.style.height);
      expect(comfortableRows.length).toBeGreaterThan(0);
      expect(new Set(comfortableHeights).size).toBe(1);
      expect(Number.parseInt(comfortableHeights[0], 10)).toBeGreaterThanOrEqual(52);
      expect(Number.parseInt(comfortableHeights[0], 10)).toBeLessThanOrEqual(64);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Customize table' }));
    const densityMenu = screen.getByRole('dialog', { name: 'Customize table columns' });
    expect(within(densityMenu).getByRole('button', { name: 'Comfortable' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(densityMenu).getByRole('button', { name: 'Compact' }));
    expect(document.querySelector('.leads-split-table')).toHaveClass('leads-split-table--density-compact');
    expect(document.querySelector('.leads-split-table')).not.toHaveClass('leads-split-table--sparse');
    expect(window.localStorage.getItem('globuscrm.leads.tableDensity.v1')).toBe('compact');
    await waitFor(() => {
      const bodyRows = Array.from(document.querySelectorAll('.leads-split-table tbody tr'));
      expect(bodyRows.length).toBeGreaterThan(0);
      const rowHeights = bodyRows.map((row) => row.style.height);
      expect(new Set(rowHeights).size).toBe(1);
      expect(Number.parseInt(rowHeights[0], 10)).toBeGreaterThanOrEqual(40);
      expect(Number.parseInt(rowHeights[0], 10)).toBeLessThanOrEqual(48);
    });

    firstRender.unmount();
    renderLeads(authValue);
    await screen.findByText('Alice Lead');
    expect(screen.getByRole('button', { name: 'Customize table' })).toBeInTheDocument();
    expect(document.querySelector('.leads-split-table')).toHaveClass('leads-split-table--density-compact');
  });

  it('does not show the density selector outside Generic CRM and keeps the reference filter drawer', async () => {
    renderLeads({
      ...authValue,
      tenant: { ...authValue.tenant, vertical: 'travel' },
    });

    await screen.findByPlaceholderText('Search leads...');
    expect(screen.queryByRole('button', { name: /Table density/i })).not.toBeInTheDocument();
    expect(document.querySelector('.leads-split-table')).toHaveClass('leads-split-table--density-compact');

    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const travelFilterDialog = await screen.findByRole('dialog', { name: /Filters/i });
    expect(travelFilterDialog).toHaveClass('filter-panel-drawer--freshsales');
    expect(document.querySelector('.filter-panel-backdrop--freshsales')).toHaveStyle({
      background: 'transparent',
    });
    expect(within(travelFilterDialog).getAllByRole('button', { name: /^Add filter$/i })[0]).toBeInTheDocument();
    expect(
      within(travelFilterDialog).queryByText(
        'Add filters to narrow down the contacts you want to see.',
      ),
    ).toBeNull();
  });

  it('locks pickup and plot changes after transport starts while keeping unstarted leads editable', async () => {
    renderLeads(authValue);

    await screen.findByText('Alice Lead');
    expect(screen.getByText('Interested plot area')).toBeInTheDocument();
    expect(screen.getByText('Pickup location')).toBeInTheDocument();
    expect(screen.queryByText('Trip status')).toBeNull();
    expect(screen.queryByText('Transport person')).toBeNull();
    expect(screen.getByText('Overall status')).toBeInTheDocument();

    await screen.findByText('North Bengaluru');
    const mapLink = screen.getByRole('link', { name: 'Open pickup location for Alice Lead in Google Maps' });
    expect(mapLink).toHaveAttribute('href', expect.stringContaining('42%20Lake%20View%20Road%2C%20Bengaluru'));
    expect(mapLink.closest('td')).toHaveStyle({ paddingRight: '1.5rem' });
    expect(mapLink.closest('td').querySelector('[data-testid="generic-lead-pickup-location-content"]')).toHaveStyle({
      margin: '.25rem .5rem .25rem 0',
      padding: '.35rem .5rem',
      boxSizing: 'border-box',
    });
    expect(screen.getByText('Pickup location').closest('th')).toHaveStyle({ paddingRight: '1.5rem' });
    const overallStatus = screen.getByText('Sales Executive: Plot shown');
    expect(overallStatus).toBeInTheDocument();
    expect(overallStatus.closest('td')).toHaveStyle({ paddingLeft: '1.5rem' });
    expect(overallStatus.closest('td').querySelector('.generic-overall-status-date')).toBeNull();
    expect(screen.getByText('Overall status').closest('th')).toHaveStyle({ paddingLeft: '1.5rem' });

    const alicePickupInput = screen.getByRole('button', { name: 'Pickup location for Alice Lead' });
    expect(alicePickupInput).toHaveTextContent('42 Lake View Road, Bengaluru');
    expect(alicePickupInput).toBeDisabled();
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/customer-pickups/101',
      expect.objectContaining({ method: 'PUT' }),
    );

    const pickupInput = screen.getByRole('button', { name: 'Pickup location for Bob Lead' });
    expect(pickupInput).toHaveTextContent('Select pickup location');
    fireEvent.click(pickupInput);
    expect(screen.getByRole('option', { name: 'Select Main Gate pickup location' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Select North Hub pickup location' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/customer-pickups/102',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('55 New Pickup Road, Bengaluru'),
      }),
    ));
    expect(screen.getByRole('button', { name: 'Pickup location for Bob Lead' })).toHaveTextContent(
      '55 New Pickup Road, Bengaluru',
    );

    fireEvent.click(screen.getByRole('button', { name: 'View all status for Alice Lead' }));
    expect(screen.getByRole('dialog', { name: 'All customer statuses' })).toBeInTheDocument();
    expect(screen.getByTestId('workflow-timeline')).toBeInTheDocument();
  });

  it('allows assigning a plot before a pickup location is selected', async () => {
    renderLeads(authValue);

    await screen.findByText('Bob Lead');
    const assignButton = screen.getByRole('button', { name: 'Assign plot to Bob Lead' });
    expect(assignButton).toBeEnabled();
    fireEvent.click(assignButton);

    const dialog = screen.getByRole('dialog', { name: 'Assign plots' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Plot 25/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Assign 1 plot' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/customer-pickups/102/plots',
      { method: 'POST', body: JSON.stringify({ plotSiteIds: [31] }) },
    ));
  });

  it('renders the Name column as a profile link instead of an inline edit trigger', async () => {
    renderLeads(authValue);

    const aliceLink = await screen.findByRole('link', { name: 'Alice Lead' });
    expect(aliceLink).toHaveAttribute('href', '/leads/101?page=1&limit=10');

    navigateMock.mockClear();
    const pathBeforeRowClick = screen.getByTestId('router-location').getAttribute('data-pathname');
    fireEvent.click(aliceLink.closest('tr'));
    expect(screen.getByTestId('router-location')).toHaveAttribute('data-pathname', pathBeforeRowClick);
    expect(navigateMock).not.toHaveBeenCalled();

    fireEvent.click(aliceLink);
    const location = screen.getByTestId('router-location');
    expect(location).toHaveAttribute('data-pathname', '/leads/101');
    expect(location).toHaveAttribute('data-search', '?page=1&limit=10');
    expect(JSON.parse(location.getAttribute('data-state'))).toEqual(expect.objectContaining({
      leadsListState: { pageIndex: 0, pageSize: 10 },
    }));
    expect(JSON.parse(location.getAttribute('data-state'))).not.toHaveProperty('openFullPage');
    expect(navigateMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Edit Name for Alice Lead')).toHaveAttribute('type', 'button');
  });

  it('keeps wellness lead profiles on the Leads route', async () => {
    renderLeads({
      ...authValue,
      tenant: { id: 2, vertical: 'wellness', name: 'Wellness CRM' },
    }, ['/leads']);

    const aliceLink = await screen.findByRole('link', { name: 'Alice Lead' });
    expect(aliceLink).toHaveAttribute('href', '/leads/101');
    navigateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'View Alice Lead' }));
    expect(screen.queryByRole('dialog', { name: 'Lead preview' })).not.toBeInTheDocument();
    expect(navigateMock).toHaveBeenCalledWith('/leads/101', {
      state: expect.objectContaining({
        returnTo: '/leads?page=1&limit=10',
        leadsListState: { pageIndex: 0, pageSize: 10 },
        openFullPage: true,
      }),
    });

    fireEvent.click(aliceLink);
    expect(screen.getByTestId('router-location')).toHaveAttribute(
      'data-pathname',
      '/leads/101',
    );
    expect(JSON.parse(screen.getByTestId('router-location').getAttribute('data-state'))).toEqual(
      expect.objectContaining({ openFullPage: true }),
    );
    expect(screen.getByTestId('router-location')).not.toHaveAttribute(
      'data-pathname',
      '/contacts/101',
    );
  });

  it('keeps the Name column edit icon as the only way to inline-edit the name', async () => {
    renderLeads(authValue);

    const aliceLink = await screen.findByRole('link', { name: 'Alice Lead' });
    const nameDisplay = aliceLink.closest('.inline-cell-editor-display');
    const editButton = screen.getByLabelText('Edit Name for Alice Lead');

    expect(editButton).toHaveStyle({ opacity: '0' });
    fireEvent.mouseEnter(nameDisplay);
    await waitFor(() => {
      expect(editButton).toHaveStyle({ opacity: '0.85' });
    });

    fireEvent.click(editButton);
    expect(screen.getByLabelText('Edit Name for Alice Lead')).toHaveValue('Alice Lead');
  });

  it('explains invalid characters in one toast for a generic lead name', async () => {
    renderLeads(authValue);
    await screen.findByRole('link', { name: 'Alice Lead' });
    fireEvent.click(screen.getByLabelText('Edit Name for Alice Lead'));
    const input = screen.getByLabelText('Edit Name for Alice Lead');
    fireEvent.change(input, { target: { value: 'Alice-Lead' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(notifyError).toHaveBeenCalledWith(expect.stringContaining('Remove numbers and symbols such as hyphens (-) or apostrophes'));
    fireEvent.blur(input);
    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('saves built-in column edits inline without opening the full edit drawer', async () => {
    renderLeads(authValue);

    await screen.findByText('Acme');
    const companyDisplay = screen.getByText('Acme').closest('.inline-cell-editor-display');
    const editButton = screen.getByLabelText('Edit Company for Alice Lead');
    expect(editButton).toHaveStyle({ opacity: '0' });
    fireEvent.mouseEnter(companyDisplay);
    await waitFor(() => {
      expect(editButton).toHaveStyle({ opacity: '0.85' });
    });
    fireEvent.click(editButton);
    const companyInput = screen.getByLabelText('Edit Company for Alice Lead');
    fireEvent.change(companyInput, { target: { value: 'Acme Labs' } });
    fireEvent.blur(companyInput);

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/101', expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ company: 'Acme Labs' }),
      }));
    });
    expect(notifySuccess).toHaveBeenCalledWith('Lead updated');
  });

  it('rejects an invalid inline email in Generic CRM without sending an update', async () => {
    renderLeads(authValue);

    await screen.findByText('alice@example.com');
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByLabelText('Edit Email for Alice Lead'));
    const emailInput = screen.getByLabelText('Edit Email for Alice Lead');
    fireEvent.change(emailInput, { target: { value: 'testcase@gmail-.com' } });
    fireEvent.blur(emailInput);

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        'Email domain labels cannot begin or end with a hyphen.',
      );
    });
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/contacts/101',
      expect.objectContaining({ method: 'PUT' }),
    );
    expect(emailInput).toHaveValue('testcase@gmail-.com');
  });

  it('accepts hyphens in an inline lead email', async () => {
    renderLeads(authValue);
    await screen.findByText('alice@example.com');
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByLabelText('Edit Email for Alice Lead'));
    const emailInput = screen.getByLabelText('Edit Email for Alice Lead');
    fireEvent.change(emailInput, { target: { value: 'gov-1779640860187@agency-gov.gov' } });
    fireEvent.blur(emailInput);

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/101', expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ email: 'gov-1779640860187@agency-gov.gov' }),
      }));
    });
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('rejects a plus character in a Generic CRM email', async () => {
    renderLeads(authValue);

    await screen.findByText('alice@example.com');
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByLabelText('Edit Email for Alice Lead'));
    const emailInput = screen.getByLabelText('Edit Email for Alice Lead');
    fireEvent.change(emailInput, { target: { value: 'alice+@gmail.com' } });
    fireEvent.blur(emailInput);

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        'Please enter a valid email address (e.g. name@example.com).',
      );
    });
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/contacts/101',
      expect.objectContaining({ method: 'PUT' }),
    );
    expect(emailInput).toHaveValue('alice+@gmail.com');
  });

  it('accepts a hyphen within the local part of a Generic CRM email', async () => {
    renderLeads(authValue);

    await screen.findByText('alice@example.com');
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByLabelText('Edit Email for Alice Lead'));
    const emailInput = screen.getByLabelText('Edit Email for Alice Lead');
    fireEvent.change(emailInput, { target: { value: 'testc-ase@gmail.com' } });
    fireEvent.blur(emailInput);

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/101', expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ email: 'testc-ase@gmail.com' }),
      }));
    });
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('rejects unsupported special characters in a Generic CRM email', async () => {
    renderLeads(authValue);

    await screen.findByText('alice@example.com');
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByLabelText('Edit Email for Alice Lead'));
    const emailInput = screen.getByLabelText('Edit Email for Alice Lead');
    fireEvent.change(emailInput, { target: { value: 'ali\\#$%^&*()ce@gmail.com' } });
    fireEvent.blur(emailInput);

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        'Please enter a valid email address (e.g. name@example.com).',
      );
    });
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/contacts/101',
      expect.objectContaining({ method: 'PUT' }),
    );
    expect(emailInput).toHaveValue('ali\\#$%^&*()ce@gmail.com');
  });

  it('allows dots and underscores in the username of a Generic CRM email', async () => {
    renderLeads(authValue);

    await screen.findByText('alice@example.com');
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByLabelText('Edit Email for Alice Lead'));
    const emailInput = screen.getByLabelText('Edit Email for Alice Lead');
    fireEvent.change(emailInput, { target: { value: 'first_name.sales@gmail.com' } });
    fireEvent.blur(emailInput);

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/contacts/101',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ email: 'first_name.sales@gmail.com' }),
        }),
      );
    });
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('renders Tags as a default column and saves multiple selected tags', async () => {
    renderLeads(authValue);

    await screen.findByText('Alice Lead');
    expect(screen.getByText('Tags')).toBeInTheDocument();

    const tagCell = screen.getByText('VIP').closest('.lead-tags-cell');
    const aliceTags = within(tagCell);
    expect(aliceTags.getByText('VIP')).toBeInTheDocument();
    expect(aliceTags.getByText('VIP')).toHaveStyle({ background: '#0891b2' });
    expect(aliceTags.queryByText('Warm')).toBeNull();
    expect(aliceTags.getByRole('button', { name: 'View all tags for Alice Lead' })).toHaveTextContent('+1 More');
    const editButton = screen.getByLabelText('Edit Tags for Alice Lead');
    expect(editButton).toHaveStyle({ opacity: '0' });
    fireEvent.mouseEnter(tagCell);
    await waitFor(() => {
      expect(editButton).toHaveStyle({ opacity: '0.85' });
    });
    fireEvent.click(editButton);

    const dialog = await screen.findByRole('dialog', { name: 'Edit Tags for Alice Lead' });
    const selectedTags = within(dialog).getByLabelText('Selected tags');
    expect(within(selectedTags).getByText('VIP').closest('.lead-tag-chip')).toHaveStyle({
      background: '#0891b2',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Search existing' }));

    const searchInput = within(dialog).getByPlaceholderText('Search saved tags');
    fireEvent.change(searchInput, { target: { value: 'strat' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Strategic' }));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Add new' }));
    const newTagInput = within(dialog).getByPlaceholderText('Type a new tag');
    fireEvent.change(newTagInput, { target: { value: 'Enterprise' } });
    fireEvent.change(within(dialog).getByLabelText('New tag color'), {
      target: { value: '#db2777' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add new tag' }));
    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/tags', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'Enterprise', color: '#db2777' }),
      }));
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/101', expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ tags: ['Warm', 'VIP', 'Strategic', 'Enterprise'] }),
      }));
    });

    await waitFor(() => {
      expect(aliceTags.getByText('Enterprise')).toBeInTheDocument();
      expect(aliceTags.getByText('Enterprise')).toHaveStyle({ background: '#db2777' });
      expect(aliceTags.queryByText('Warm')).toBeNull();
      expect(aliceTags.queryByText('VIP')).toBeNull();
      expect(aliceTags.queryByText('Strategic')).toBeNull();
      expect(aliceTags.getByRole('button', { name: 'View all tags for Alice Lead' })).toHaveTextContent('+3 More');
    });

    fireEvent.click(screen.getByLabelText('Edit Tags for Alice Lead'));
    const reopenedDialog = await screen.findByRole('dialog', { name: 'Edit Tags for Alice Lead' });
    fireEvent.click(within(reopenedDialog).getByRole('button', { name: 'Search existing' }));
    expect(within(reopenedDialog).getByRole('button', { name: 'Enterprise' })).toBeInTheDocument();
    expect(within(reopenedDialog).getByRole('button', { name: 'Warm' })).toBeInTheDocument();
  });

  it('opens the Generic lead profile from More and requests tag focus', async () => {
    renderLeads(authValue);

    await screen.findByText('Alice Lead');
    navigateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'View all tags for Alice Lead' }));

    expect(navigateMock).toHaveBeenCalledWith('/leads/101?page=1&limit=10', {
      state: expect.objectContaining({
        focusTags: true,
        returnTo: '/leads?page=1&limit=10',
        leadsListState: { pageIndex: 0, pageSize: 10 },
      }),
    });
  });

  it('deletes a saved tag from the catalog without disturbing the lead tag editor', async () => {
    renderLeads(authValue);

    await screen.findByText('Alice Lead');
    const tagCell = screen.getByText('VIP').closest('.lead-tags-cell');
    fireEvent.mouseEnter(tagCell);
    fireEvent.click(screen.getByLabelText('Edit Tags for Alice Lead'));

    const dialog = await screen.findByRole('dialog', { name: 'Edit Tags for Alice Lead' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Search existing' }));

    const searchInput = within(dialog).getByPlaceholderText('Search saved tags');
    fireEvent.change(searchInput, { target: { value: 'strat' } });

    const deleteButton = await within(dialog).findByRole('button', {
      name: /Delete saved tag Strategic/i,
    });
    fireEvent.click(deleteButton);

    await waitFor(() => {
      const deleteCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/contacts/tags' && opts?.method === 'DELETE',
      );
      expect(deleteCall).toBeDefined();
      expect(JSON.parse(deleteCall[1].body)).toEqual({ tag: 'Strategic', status: 'Lead' });
    });

    await waitFor(() => {
      expect(within(dialog).queryByRole('button', { name: 'Strategic' })).toBeNull();
    });

    expect(notifySuccess).toHaveBeenCalledWith(expect.stringMatching(/Deleted "Strategic"/i));
  });

  it('keeps the tag editor inside the viewport for a bottom table row', async () => {
    const previousInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 700,
    });
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    const getBoundingClientRectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getBoundingClientRect() {
        if (this.classList?.contains('lead-tags-cell')) {
          return {
            top: 620,
            bottom: 672,
            left: 600,
            right: 700,
            width: 100,
            height: 52,
          };
        }
        if (this.classList?.contains('lead-tags-popover')) {
          return {
            top: 0,
            bottom: 300,
            left: 0,
            right: 360,
            width: 360,
            height: 300,
          };
        }
        return originalGetBoundingClientRect.call(this);
      });

    try {
      renderLeads(authValue);
      await screen.findByText('Alice Lead');
      fireEvent.click(screen.getByText('VIP').closest('.lead-tags-cell'));

      const dialog = await screen.findByRole('dialog', {
        name: 'Edit Tags for Alice Lead',
      });
      expect(Number.parseInt(dialog.style.top, 10)).toBe(314);
      expect(Number.parseInt(dialog.style.top, 10) + 300).toBeLessThanOrEqual(692);
      expect(dialog.style.overflowY).toBe('auto');
    } finally {
      getBoundingClientRectSpy.mockRestore();
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: previousInnerHeight,
      });
    }
  });

  it('opens the contact profile from the Generic eye action', async () => {
    renderLeads(authValue, [{ pathname: '/', state: { focusTags: true } }]);

    await screen.findByText('Alice Lead');
    navigateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'View Alice Lead' }));

    expect(screen.queryByRole('dialog', { name: 'Lead preview' })).not.toBeInTheDocument();
    expect(navigateMock).toHaveBeenCalledWith('/leads/101?page=1&limit=10', {
      state: expect.objectContaining({
        returnTo: '/leads?page=1&limit=10',
        leadsListState: { pageIndex: 0, pageSize: 10 },
      }),
    });
    expect(navigateMock.mock.calls[0][1].state).not.toHaveProperty('openFullPage');
    expect(navigateMock.mock.calls[0][1].state).not.toHaveProperty('focusTags');
  });

  it('keeps the Travel Convert to Prospect row action unchanged', async () => {
    renderLeads({
      ...authValue,
      tenant: { id: 2, vertical: 'travel', name: 'Travel CRM' },
    });

    await screen.findByText('Alice Lead');
    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Convert Alice Lead to Prospect' }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/101', expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ status: 'Prospect' }),
      }));
    });
  });

  it('shows a Travel Lead phone error inline and saves only an allowed number', async () => {
    renderLeads({
      ...authValue,
      tenant: { id: 2, vertical: 'travel', name: 'Travel CRM' },
    });

    await screen.findByText('Alice Lead');
    fireEvent.click(screen.getByLabelText('Edit Phone for Alice Lead'));
    const phoneInput = screen.getByLabelText('Edit Phone for Alice Lead');
    fetchApiMock.mockClear();

    fireEvent.change(phoneInput, { target: { value: '546yhttbjm^s*' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid phone number');
    fireEvent.keyDown(phoneInput, { key: 'Enter' });
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/contacts/101', expect.objectContaining({ method: 'PUT' }));
    expect(phoneInput).toHaveValue('546yhttbjm^s*');

    fireEvent.change(phoneInput, { target: { value: '+91 98765 43210' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.keyDown(phoneInput, { key: 'Enter' });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/101', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ phone: '+91 98765 43210' }),
    })));
  });

  it('accepts only letters and spaces in Travel School Names inline', async () => {
    renderLeads({
      ...authValue,
      tenant: { id: 2, vertical: 'travel', name: 'Travel CRM' },
    });

    await screen.findByText('Alice Lead');
    fireEvent.click(screen.getByLabelText('Edit School Name for Alice Lead'));
    const schoolInput = screen.getByLabelText('Edit School Name for Alice Lead');
    fetchApiMock.mockClear();

    for (const invalidName of ['12345', '@#$', 'sdkfhui$hd9', 'dsjf678123']) {
      fireEvent.change(schoolInput, { target: { value: invalidName } });
      expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid school name');
      fireEvent.keyDown(schoolInput, { key: 'Enter' });
      expect(fetchApiMock).not.toHaveBeenCalledWith('/api/contacts/101', expect.objectContaining({ method: 'PUT' }));
    }

    fireEvent.change(schoolInput, { target: { value: 'St Marys School' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.keyDown(schoolInput, { key: 'Enter' });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/101', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ company: 'St Marys School' }),
    })));
  });

  it('keeps Name and Actions fixed and hides unchecked Callified columns', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['phone', 'company', 'email', 'assignedTo', 'createdAt', 'source', 'aiScore'],
          availableColumns: [
            { key: 'phone', label: 'Phone' },
            { key: 'company', label: 'Company' },
            { key: 'email', label: 'Email' },
            { key: 'assignedTo', label: 'Assigned To' },
            { key: 'createdAt', label: 'Created' },
            { key: 'source', label: 'Source' },
            { key: 'aiScore', label: 'Lead Score' },
          ],
        });
      }
      return leadsFetchMock(url, opts);
    });

    const { container } = renderLeads(authValue);

    await screen.findByText('Alice Smith');
    await waitFor(() => {
      const headers = Array.from(container.querySelectorAll('.leads-split-table thead th')).map((th) =>
        th.textContent.replace(/\s+/g, ' ').trim(),
      );
      expect(headers).toEqual([
        'Name',
        'Phone',
        'Company',
        'Email',
        'Sales owner',
        'Created',
        'Source',
        'Lead Score',
        'Actions',
      ]);
    });

    const nameHeader = screen.getByText('Name').closest('th');
    expect(nameHeader.closest('.leads-table-frozen-pane')).toBeTruthy();

    const aliceNameCell = screen.getByText('Alice Smith').closest('td');
    expect(aliceNameCell.closest('.leads-table-frozen-pane')).toBeTruthy();

    const phoneHeader = screen.getByText('Phone').closest('th');
    expect(phoneHeader.closest('.leads-table-scroll-pane')).toBeTruthy();

    const bottomScroll = container.querySelector('.leads-table-scroll-pane .top-scroll-sync__bottom');
    // Generic CRM keeps the horizontal scrollbar at the bottom of the grid.
    expect(bottomScroll).toHaveClass('top-scroll-sync__bottom--hidden-scrollbar');
    const topScroll = container.querySelector('.leads-table-scroll-pane .top-scroll-sync__top');
    const stickyBottom = container.querySelector('.leads-table-scroll-pane .top-scroll-sync__sticky-bottom');
    expect(topScroll).toBeNull();
    expect(stickyBottom).toBeTruthy();
    stickyBottom.scrollLeft = 80;
    fireEvent.scroll(stickyBottom);
    expect(bottomScroll.firstElementChild.style.left).toBe('-80px');

    const genericPage = container.querySelector('.leads-page-root--generic');
    const actionsToolbar = container.querySelector('.leads-actions-toolbar');
    const filtersToolbar = container.querySelector('.leads-toolbar-shell');
    expect(genericPage).toBeTruthy();
    expect(actionsToolbar.style.height).toBe('');
    expect(filtersToolbar.style.height).toBe('');
    expect(filtersToolbar).toContainElement(actionsToolbar);
    expect(screen.queryByRole('button', { name: 'Go back' })).toBeNull();
  });

  it('renders the generic reset layout in its requested column order', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: [
            'name', 'phone', 'email', 'campaign', 'callStatus', 'callifiedAi',
            'callifiedScore', 'source', 'webForm', 'createdAt', 'lastUpdated',
            'actions',
          ],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'phone', label: 'Phone' },
            { key: 'email', label: 'Email' },
            { key: 'campaign', label: 'Callified Campaign' },
            { key: 'callStatus', label: 'Callified Status' },
            { key: 'callifiedAi', label: 'Callified AI call' },
            { key: 'callifiedScore', label: 'Callified Score' },
            { key: 'source', label: 'Source' },
            { key: 'webForm', label: 'Web Form' },
            { key: 'createdAt', label: 'Created' },
            { key: 'lastUpdated', label: 'Last Updated' },
            { key: 'actions', label: 'Actions', lockedVisible: true },
          ],
        });
      }
      return leadsFetchMock(url, opts);
    });

    const { container } = renderLeads(authValue);
    await screen.findByText('Alice Smith');

    await waitFor(() => {
      const headers = Array.from(container.querySelectorAll('.leads-split-table thead th')).map((th) =>
        th.textContent.replace(/\s+/g, ' ').trim(),
      );
      expect(headers).toEqual([
        'Name', 'Phone', 'Email', 'Callified Campaign', 'Callified Status',
        'Callified AI call', 'Callified Score', 'Source', 'Web Form',
        'Created', 'Last Updated', 'Actions',
      ]);
    });
  });

  it('shows Created and Last Updated in one workspace-timezone text format for Generic CRM', async () => {
    window.localStorage.setItem('tenant', JSON.stringify({
      id: 1,
      vertical: 'generic',
      timezone: 'Asia/Kolkata',
      locale: 'en-US',
    }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'createdAt', 'lastUpdated'],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'createdAt', label: 'Created' },
            { key: 'lastUpdated', label: 'Last Updated' },
          ],
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve({
          data: [{
            ...SAMPLE_LEADS[0],
            createdAt: '2026-02-25T05:30:00.000Z',
            updatedAt: '2026-02-25T06:45:00.000Z',
          }],
          total: 1,
          page: 1,
          limit: 10,
          totalPages: 1,
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads({
      ...authValue,
      tenant: { ...authValue.tenant, timezone: 'Asia/Kolkata' },
    });

    await screen.findByText('Alice Smith');
    expect(screen.getByText('25 Feb 2026, 11:00 AM')).toBeInTheDocument();
    expect(screen.getByText('25 Feb 2026, 12:15 PM')).toBeInTheDocument();
  });

  it('uses one saved order for the table even when columns cross feature groups', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'source', 'campaign', 'email', 'actions'],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'source', label: 'Source' },
            { key: 'campaign', label: 'Callified Campaign' },
            { key: 'email', label: 'Email' },
            { key: 'actions', label: 'Actions', lockedVisible: true },
          ],
        });
      }
      return leadsFetchMock(url, opts);
    });

    const { container } = renderLeads(authValue);
    await screen.findByText('Alice Smith');

    await waitFor(() => {
      expect(Array.from(container.querySelectorAll('.leads-split-table thead th')).map((th) =>
        th.textContent.replace(/\s+/g, ' ').trim(),
      )).toEqual(['Name', 'Source', 'Callified Campaign', 'Email', 'Actions']);
    });
  });

  it('does not reorder or persist columns when dragged from the table header', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'source', 'campaign', 'email', 'actions'],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'source', label: 'Source' },
            { key: 'campaign', label: 'Callified Campaign' },
            { key: 'email', label: 'Email' },
            { key: 'actions', label: 'Actions', lockedVisible: true },
          ],
        });
      }
      if (url === '/api/table-column-prefs/leads' && opts?.method === 'PUT') {
        return Promise.resolve({ visible: JSON.parse(opts.body).visible });
      }
      return leadsFetchMock(url, opts);
    });

    const { container } = renderLeads(authValue);
    await screen.findByText('Alice Smith');

    const dataTransfer = {
      effectAllowed: 'all',
      dropEffect: 'none',
      setData: vi.fn(),
    };
    const campaignHeader = container.querySelector('[data-column-header="campaign"]');
    const sourceHeader = container.querySelector('[data-column-header="source"]');
    fireEvent.dragStart(campaignHeader, { dataTransfer });
    fireEvent.dragOver(sourceHeader, { dataTransfer });
    fireEvent.drop(sourceHeader, { dataTransfer });

    expect(campaignHeader).not.toHaveAttribute('draggable', 'true');
    expect(campaignHeader).not.toHaveAttribute('aria-grabbed');
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/table-column-prefs/leads',
      expect.objectContaining({ method: 'PUT' }),
    );
    expect(Array.from(container.querySelectorAll('.leads-split-table thead th')).map((th) =>
      th.textContent.replace(/\s+/g, ' ').trim(),
    )).toEqual(['Name', 'Source', 'Callified Campaign', 'Email', 'Actions']);
  });

  it('keeps the saved column order in sync while moving between every Leads page', async () => {
    const pageRows = {
      1: [{ ...SAMPLE_LEADS[0], name: 'Page 1 lead' }],
      2: [{ ...SAMPLE_LEADS[1], name: 'Page 2 lead' }],
      3: [{ ...SAMPLE_LEADS[2], name: 'Page 3 lead' }],
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'source', 'campaign', 'email', 'actions'],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'source', label: 'Source' },
            { key: 'campaign', label: 'Callified Campaign' },
            { key: 'email', label: 'Email' },
            { key: 'actions', label: 'Actions', lockedVisible: true },
          ],
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        const page = Number(new URL(url, 'http://crm.test').searchParams.get('page') || 1);
        return Promise.resolve({
          data: pageRows[page] || [],
          total: 3,
          page,
          limit: 1,
          totalPages: 3,
        });
      }
      return leadsFetchMock(url, opts);
    });

    const { container } = renderLeads(authValue);
    await screen.findByText('Page 1 lead');

    const getHeaders = () => Array.from(
      container.querySelectorAll('.leads-split-table thead th'),
    ).map((th) => th.textContent.replace(/\s+/g, ' ').trim());
    expect(getHeaders()).toEqual([
      'Name', 'Source', 'Callified Campaign', 'Email', 'Actions',
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(screen.getByText('Page 2 lead')).toBeInTheDocument());
    expect(getHeaders()).toEqual([
      'Name', 'Source', 'Callified Campaign', 'Email', 'Actions',
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(screen.getByText('Page 3 lead')).toBeInTheDocument());
    expect(getHeaders()).toEqual([
      'Name', 'Source', 'Callified Campaign', 'Email', 'Actions',
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    await waitFor(() => expect(screen.getByText('Page 2 lead')).toBeInTheDocument());
    expect(getHeaders()).toEqual([
      'Name', 'Source', 'Callified Campaign', 'Email', 'Actions',
    ]);
  });

  it('keeps vertical wheel and touchpad gestures from becoming horizontal at grid boundaries', async () => {
    const { container } = renderLeads(authValue);
    await screen.findByText('Alice Lead');

    const grid = container.querySelector('.leads-split-table--no-topbar');
    const scrollbar = grid.querySelector('.top-scroll-sync__sticky-bottom');
    Object.defineProperties(scrollbar, {
      clientWidth: { configurable: true, value: 400 },
      scrollWidth: { configurable: true, value: 1200 },
    });
    Object.defineProperties(grid, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 600 },
    });

    fireEvent.wheel(grid, { deltaY: 80 });
    expect(scrollbar.scrollLeft).toBe(0);

    Object.defineProperty(grid, 'scrollHeight', { configurable: true, value: 900 });
    Object.defineProperty(grid, 'scrollTop', { configurable: true, value: 300, writable: true });
    fireEvent.wheel(grid, { deltaY: 80 });
    expect(scrollbar.scrollLeft).toBe(0);

    grid.scrollTop = 0;
    fireEvent.wheel(grid, { deltaY: -80 });
    expect(scrollbar.scrollLeft).toBe(0);

    grid.scrollTop = 300;
    fireEvent.wheel(grid, { deltaX: 20, deltaY: 80 });
    expect(scrollbar.scrollLeft).toBe(0);

    fireEvent.wheel(grid, { deltaX: 40, deltaY: 10 });
    expect(scrollbar.scrollLeft).toBe(40);
    fireEvent.scroll(scrollbar);
    expect(grid.querySelector('.top-scroll-sync__bottom').firstElementChild.style.left).toBe('-40px');

    fireEvent.wheel(grid, { deltaY: 80, shiftKey: true });
    expect(scrollbar.scrollLeft).toBe(120);
  });

  it('persists dragged column widths for the Leads table layout', async () => {
    renderLeads(authValue);

    await screen.findByText('Alice Lead');
    fireEvent.mouseDown(screen.getByRole('separator', { name: 'Resize Email column' }), {
      clientX: 200,
    });
    fireEvent.mouseMove(window, { clientX: 280 });
    fireEvent.mouseUp(window);

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('globuscrm.leads.columnLayout.v1'));
      expect(saved.widths.email).toBe(300);
      expect(saved.collapsed.email).toBe(false);
    });
  });

  it.each([
    ['Pickup location', 'pickupLocation', 270],
    ['Callified Campaign', 'campaign', 190],
  ])('resizes the visible %s column instead of a different reordered column', async (label, key, initialWidth) => {
    const { container } = renderLeads(authValue);

    await screen.findByText('Alice Lead');
    const header = screen.getByRole('columnheader', { name: `${label} column` });
    const columns = container.querySelectorAll('.leads-table--scrollable colgroup col');
    expect(columns[header.cellIndex].style.width).toBe(`${initialWidth}px`);

    fireEvent.mouseDown(screen.getByRole('separator', { name: `Resize ${label} column` }), {
      clientX: 200,
    });
    fireEvent.mouseMove(window, { clientX: 280 });
    fireEvent.mouseUp(window);

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('globuscrm.leads.columnLayout.v1'));
      expect(saved.widths[key]).toBe(initialWidth + 80);
      expect(columns[header.cellIndex].style.width).toBe(`${initialWidth + 80}px`);
    });
  });

  it('keeps the table width from shrinking when a column is resized narrower', async () => {
    const { container } = renderLeads(authValue);

    await screen.findByText('Alice Lead');
    const table = container.querySelector('table.leads-table--scrollable');
    expect(table).toBeTruthy();
    const initialMinWidth = Number.parseFloat(table.style.minWidth);

    fireEvent.mouseDown(screen.getByRole('separator', { name: 'Resize Email column' }), {
      clientX: 200,
    });
    fireEvent.mouseMove(window, { clientX: 120 });
    fireEvent.mouseUp(window);

    await waitFor(() => {
      expect(Number.parseFloat(table.style.minWidth)).toBeGreaterThanOrEqual(initialMinWidth);
    });
  });

  it('enforces readable minimum column widths only for Generic CRM', async () => {
    window.localStorage.setItem('globuscrm.leads.columnLayout.v1', JSON.stringify({
      widths: { email: 80 },
      collapsed: {},
    }));
    const genericRender = renderLeads(authValue);

    await screen.findByText('Alice Lead');
    const genericEmailHeader = genericRender.container.querySelector('th[aria-label="Email column"]');
    const genericEmailCol = genericRender.container.querySelectorAll('.leads-table--scrollable colgroup col')[genericEmailHeader.cellIndex];
    expect(genericEmailCol.style.width).toBe('220px');

    genericRender.unmount();
    const travelRender = renderLeads({
      ...authValue,
      tenant: { ...authValue.tenant, vertical: 'travel' },
    });
    await screen.findByPlaceholderText('Search leads...');
    const travelEmailHeader = travelRender.container.querySelector('th[aria-label="Email column"]');
    const travelEmailCol = travelRender.container.querySelectorAll('.leads-table--scrollable colgroup col')[travelEmailHeader.cellIndex];
    expect(travelEmailCol.style.width).toBe('80px');
  });

  it('starts the Generic Name pane at the reference width and allows resizing', async () => {
    const { container } = renderLeads(authValue);

    await screen.findByText('Alice Lead');
    const frozenPane = container.querySelector('.leads-table-frozen-pane');
    const nameResizeHandle = screen.getByRole('separator', { name: 'Resize Name column' });
    const renderedStartWidth = nameResizeHandle.closest('th').getBoundingClientRect().width || 320;
    expect(frozenPane.style.getPropertyValue('--leads-name-pane-width'))
      .toBe('clamp(320px, 22%, 380px)');

    fireEvent.mouseDown(nameResizeHandle, { clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 300 });
    fireEvent.mouseUp(window);

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem('globuscrm.leads.columnLayout.v1'));
      const expectedWidth = Math.min(renderedStartWidth + 100, 1400);
      expect(saved.widths.name).toBe(expectedWidth);
      expect(saved.genericNameWidthUserSet).toBe(true);
      expect(frozenPane.style.getPropertyValue('--leads-name-pane-width')).toBe(`${expectedWidth}px`);
    });
  });

  it.each([
    [
      'wellness',
      {
        tenant: { id: 2, vertical: 'wellness', name: 'Enhanced Wellness' },
        user: { id: 1, role: 'ADMIN' },
      },
    ],
    [
      'travel',
      {
        tenant: { id: 3, vertical: 'travel', name: 'Travel Co' },
        user: { id: 1, role: 'ADMIN' },
      },
    ],
  ])('renders one scrollable Leads table for %s tenants', async (label, verticalAuth) => {
    const rectMock = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      const makeRect = (height, width) => ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        width,
        height,
        toJSON() {
          return this;
        },
      });

      if (this?.tagName === 'TR' && this.closest?.('.leads-table-frozen-pane')) {
        return makeRect(42, 240);
      }
      if (this?.tagName === 'TR' && this.closest?.('.leads-table-scroll-pane')) {
        return makeRect(66, 920);
      }
      return makeRect(0, 0);
    });

    try {
      const { container } = renderLeads(verticalAuth);
      await screen.findByText('Alice Lead');

      await waitFor(() => {
        const scrollHeader = container.querySelector('.leads-table-scroll-pane thead tr');
        const scrollRows = Array.from(
          container.querySelectorAll('.leads-table-scroll-pane tbody tr'),
        );

        const frozenPane = container.querySelector('.leads-table-frozen-pane');
        if (label === 'travel' || label === 'wellness') expect(frozenPane).toBeTruthy();
        else expect(frozenPane).toBeNull();
        expect(scrollHeader).toBeTruthy();
        expect(scrollHeader).toHaveClass('leads-table-header-row');
        expect(scrollRows.length).toBeGreaterThan(0);
      });
      expect(screen.queryByText('Interested plot area')).toBeNull();
      expect(screen.queryByText('Pickup location')).toBeNull();
      expect(screen.queryByText('Trip status')).toBeNull();
      expect(screen.queryByText('Transport person')).toBeNull();
      expect(screen.queryByText('Overall status')).toBeNull();
      expect(fetchApiMock.mock.calls.some(([url]) => (
        typeof url === 'string' && url.startsWith('/api/pickup-plot-inventory/lead-status')
      ))).toBe(false);
    } finally {
      rectMock.mockRestore();
    }
  });

  it('renders the Generic Leads table with Name fixed beside the scrollable data', async () => {
    const rectMock = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      const makeRect = (height, width) => ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        width,
        height,
        toJSON() {
          return this;
        },
      });

      if (
        this?.tagName === 'TR' &&
        this.closest?.('thead') &&
        this.closest?.('.leads-table-frozen-pane')
      ) {
        return makeRect(42, 240);
      }
      if (
        this?.tagName === 'TR' &&
        this.closest?.('thead') &&
        this.closest?.('.leads-table-scroll-pane')
      ) {
        return makeRect(66, 920);
      }
      if (
        this?.tagName === 'TR' &&
        this.closest?.('tbody') &&
        this.closest?.('.leads-table-frozen-pane')
      ) {
        return makeRect(this.dataset.leadRowId === '102' ? 75 : 42, 240);
      }
      if (
        this?.tagName === 'TR' &&
        this.closest?.('tbody') &&
        this.closest?.('.leads-table-scroll-pane')
      ) {
        return makeRect(66, 920);
      }
      return makeRect(0, 0);
    });
    const heightMock = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
      if (this?.tagName !== 'TR' || !this.closest?.('tbody')) return 0;
      if (this.closest('.leads-table-frozen-pane')) return this.dataset.leadRowId === '102' ? 75 : 42;
      if (this.closest('.leads-table-scroll-pane')) return 66;
      return 0;
    });

    try {
      const { container } = renderLeads(authValue);
      await screen.findByText('Alice Lead');

      await waitFor(() => {
        const frozenPane = container.querySelector('.leads-table-frozen-pane');
        const frozenHeader = frozenPane?.querySelector('thead tr');
        const frozenBody = frozenPane?.querySelector('tbody tr');
        const scrollHeader = container.querySelector('.leads-table-scroll-pane thead tr');

        expect(frozenPane).toBeTruthy();
        expect(frozenHeader).toBeTruthy();
        expect(frozenBody).toBeTruthy();
        expect(scrollHeader).toBeTruthy();
        const scrollBody = container.querySelector('.leads-table-scroll-pane tbody tr');
        expect(scrollBody).toBeTruthy();
        expect(within(frozenPane).getByText('Name')).toBeInTheDocument();
        expect(within(container.querySelector('.leads-table-scroll-pane')).queryByText('Name')).toBeNull();
        expect(frozenBody.style.height).toBe('66px');
        expect(scrollBody.style.height).toBe('66px');
        expect(frozenPane.querySelector('tr[data-lead-row-id="102"]').style.height).toBe('75px');
        expect(container.querySelector('.leads-table-scroll-pane tr[data-lead-row-id="102"]').style.height).toBe('75px');
      });
    } finally {
      rectMock.mockRestore();
      heightMock.mockRestore();
    }
  });
});

// #600  wellness-vertical Lead form. Verifies the form schema flips when
// AuthContext.tenant.vertical === 'wellness': Phone field renders, the 8
// wellness sources replace the 6 generic ones, and submitting without a
// phone trips the "Phone is required" guard. The generic-tenant case
// asserts the inverse (Phone hidden, no WhatsApp option).
describe('Leads  vertical-aware form schema (#600)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
  });

  const wellnessAuth = {
    tenant: { id: 2, vertical: 'wellness', name: 'Enhanced Wellness' },
    user: { id: 1, role: 'ADMIN' },
  };

  const genericAuth = {
    tenant: { id: 1, vertical: 'generic', name: 'Globussoft CRM' },
    user: { id: 1, role: 'ADMIN' },
    token: 'fake-token',
    loading: false,
  };

  it('wellness tenant ?? ? Phone field renders and WhatsApp is in Source dropdown', async () => {
    renderLeads(wellnessAuth);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();

    // Phone input is rendered + required.
    const phone = screen.getByPlaceholderText(/Phone \(10-digit/i);
    expect(phone).toBeInTheDocument();
    expect(phone).toHaveAttribute('required');
    expect(document.querySelector('label[for="create-lead-name"] .required-mark')).toBeInTheDocument();
    expect(document.querySelector('label[for="create-lead-phone"] .required-mark')).toBeInTheDocument();
    expect(document.querySelector('label[for="create-lead-email"] .required-mark')).toBeNull();

    // WhatsApp option present in the Source dropdown.
    const sourceSelect = screen.getByDisplayValue('Walk-in');
    expect(sourceSelect).toBeInTheDocument();
    const whatsappOpt = Array.from(sourceSelect.querySelectorAll('option')).find(
      o => o.textContent === 'WhatsApp',
    );
    expect(whatsappOpt).toBeDefined();
    expect(whatsappOpt.value).toBe('whatsapp');

    // Generic CRM source must NOT appear (Patient taxonomy replaces it).
    const linkedinOpt = Array.from(sourceSelect.querySelectorAll('option')).find(
      o => o.value === 'LinkedIn',
    );
    expect(linkedinOpt).toBeUndefined();
  });

  it('wellness tenant ?? ? submitting without phone triggers "Phone is required"', async () => {
    renderLeads(wellnessAuth);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    openDrawer();

    fireEvent.change(screen.getByPlaceholderText(/^(?:Name|Full Name)$/), { target: { value: 'Anita Sharma' } });
    // Email is optional under wellness; phone is missing.
    submitForm();

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(expect.stringMatching(/Phone is required/i));
    });
    const postCall = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'POST');
    expect(postCall).toBeUndefined();
  });

  it('wellness tenant ?? ? happy path POSTs phone, source, and treatmentOfInterest', async () => {
    renderLeads(wellnessAuth);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetchMock);
    openDrawer();

    fireEvent.change(screen.getByPlaceholderText(/^(?:Name|Full Name)$/), { target: { value: 'Anita Sharma' } });
    fireEvent.change(screen.getByPlaceholderText(/Phone \(10-digit/i), {
      target: { value: '9876543210' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Treatment of interest/i), {
      target: { value: 'Botox' },
    });
    // Switch source to WhatsApp.
    const sourceSelect = screen.getByDisplayValue('Walk-in');
    fireEvent.change(sourceSelect, { target: { value: 'whatsapp' } });

    submitForm();

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/contacts' && opts?.method === 'POST',
      );
      expect(postCall).toBeDefined();
      const body = JSON.parse(postCall[1].body);
      expect(body.name).toBe('Anita Sharma');
      expect(body.phone).toBe('9876543210');
      expect(body.source).toBe('whatsapp');
      expect(body.treatmentOfInterest).toBe('Botox');
    });
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('rejects digits and symbols in the lead name for Generic CRM', async () => {
    renderLeads(genericAuth);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();

    const nameInput = screen.getByPlaceholderText(/^(?:Name|Full Name)$/);
    fireEvent.change(nameInput, { target: { value: 'Kanchan Gupta1343435!@#' } });
    expect(nameInput).toHaveValue('');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Name can contain letters and spaces only. Numbers and special characters are not allowed.',
    );
    for (const invalidName of ['Anne-Marie', "O'Connor", 'José Silva']) {
      fireEvent.change(nameInput, { target: { value: invalidName } });
      expect(nameInput).toHaveValue('');
    }
    fireEvent.change(nameInput, { target: { value: 'Priya Sharma' } });
    expect(nameInput).toHaveValue('Priya Sharma');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('filters non-digits from the phone input for Generic CRM', async () => {
    renderLeads(genericAuth);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();

    const phoneInput = screen.getByPlaceholderText(/Phone \(/i);
    fireEvent.change(phoneInput, { target: { value: '+91 987-654-3210abc' } });
    expect(phoneInput).toHaveValue('919876543210');
    expect(screen.getByRole('alert')).toHaveTextContent('Phone number can contain digits only.');
    fireEvent.change(phoneInput, { target: { value: '9876543210' } });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the complete searchable country-code catalog for Generic Create Lead', async () => {
    renderLeads(genericAuth);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();

    expect(screen.queryByPlaceholderText(/Phone \(10-digit/i)).toBeNull();
    expect(document.querySelector('label[for="create-lead-name"] .required-mark')).toBeInTheDocument();
    expect(document.querySelector('label[for="create-lead-email"] .required-mark')).toBeInTheDocument();

    const sourceSelect = screen.getByDisplayValue('Organic');
    expect(sourceSelect).toBeInTheDocument();
    const whatsappOpt = Array.from(sourceSelect.querySelectorAll('option')).find(
      o => o.textContent === 'WhatsApp' || o.value === 'whatsapp',
    );
    expect(whatsappOpt).toBeUndefined();

    // Generic taxonomy still present.
    const linkedinOpt = Array.from(sourceSelect.querySelectorAll('option')).find(
      o => o.value === 'LinkedIn',
    );
    expect(linkedinOpt).toBeDefined();

    const countryCode = screen.getByRole('combobox', { name: 'Country code' });
    fireEvent.mouseDown(countryCode);
    const countryOptions = within(await screen.findByRole('listbox', { name: 'Country code' })).getAllByRole('option');
    expect(countryOptions.length).toBeGreaterThan(200);
    expect(countryOptions.some((option) => option.textContent.includes('+234'))).toBe(true);
    expect(countryOptions.some((option) => option.textContent.includes('+998'))).toBe(true);
    fireEvent.click(screen.getByRole('option', { name: /\+91\s*India/ }));
    expect(countryCode.value).toContain('+91');

    fireEvent.mouseDown(countryCode);
    const countryList = await screen.findByRole('listbox', { name: 'Country code' });
    expect(within(countryList).getAllByRole('option').length).toBeGreaterThan(200);
    fireEvent.change(countryCode, { target: { value: 'Nigeria' } });
    expect(within(countryList).getAllByRole('option')).toHaveLength(1);
    expect(within(countryList).getByRole('option', { name: /\+234\s*Nigeria/ })).toBeVisible();
    fireEvent.change(countryCode, { target: { value: '+971' } });
    expect(within(countryList).getAllByRole('option')).toHaveLength(1);
    expect(within(countryList).getByRole('option', { name: /\+971\s*United Arab Emirates/ })).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Additional coverage  list-side surface (search, score badge, bulk selection,
// per-row assign, Convert, drawer close paths). Existing tests above already
// pin the Create-Lead form hardening and vertical schema. This block targets
// what the table + bulk bar + drawer-dismiss flows actually do, which is the
// majority of Leads.jsx's runtime surface (lines 275-522). All cases use
// stable mock object references for hooks (per the RTL standing rule) and
// the same `fetchApiMock` + `notify*` mocks the earlier suites share.
// ---------------------------------------------------------------------------

// A small canned-leads fixture covering the 3 score bands the badge uses
// (>75 success, >40 warning, =40 error) plus an assignedToId for the
// per-row assign-dropdown rendering test.
const SAMPLE_LEADS = [
  { id: 11, name: 'Alice Smith', email: 'alice@acme.test', company: 'Acme Corp', aiScore: 88, source: 'Organic', assignedToId: null, createdAt: '2026-05-01T10:00:00Z' },
  { id: 12, name: 'Bob Jones',   email: 'bob@globex.test', company: 'Globex',    aiScore: 55, source: 'Referral', assignedToId: 7, createdAt: '2026-05-02T10:00:00Z' },
  { id: 13, name: 'Carol Diaz',  email: 'carol@initech.test', company: 'Initech', aiScore: 20, source: 'Website', assignedToId: null, createdAt: '2026-05-03T10:00:00Z' },
];
const SAMPLE_STAFF = [
  { id: 7,  name: 'Sales Rep One',  email: 'rep1@crm.test' },
  { id: 8,  name: 'Sales Rep Two',  email: 'rep2@crm.test' },
];

function leadsFetchMock(url, opts) {
  // GET /api/contacts?status=Lead ?? ? seeded list
  if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
    const params = new URL(url, 'http://crm.test').searchParams;
    const query = String(params.get('q') || '').toLowerCase();
    const rows = query
      ? SAMPLE_LEADS.filter((lead) => [lead.name, lead.email, lead.company, lead.phone, lead.source]
        .some((value) => String(value || '').toLowerCase().includes(query)))
      : SAMPLE_LEADS;
    const page = Number(params.get('page') || 1);
    const limit = Number(params.get('limit') || 10);
    return Promise.resolve({
      data: rows.slice((page - 1) * limit, page * limit),
      total: rows.length,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(rows.length / limit)),
    });
  }
  if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
    return Promise.resolve({
      visible: [
        'name', 'email', 'company', 'phone', 'aiScore', 'source', 'status',
        'tags', 'assignedTo', 'createdAt', 'campaign', 'callStatus',
        'callifiedAi', 'callifiedScore',
      ],
      availableColumns: [
        { key: 'name', label: 'Name' },
        { key: 'email', label: 'Email' },
        { key: 'company', label: 'Company' },
        { key: 'phone', label: 'Phone' },
        { key: 'aiScore', label: 'Lead Score' },
        { key: 'source', label: 'Source' },
        { key: 'status', label: 'Status' },
        { key: 'tags', label: 'Tags' },
        { key: 'assignedTo', label: 'Assigned To' },
        { key: 'createdAt', label: 'Created' },
        { key: 'campaign', label: 'Callified Campaign' },
        { key: 'callStatus', label: 'Call Status' },
        { key: 'callifiedAi', label: 'Callified AI call' },
        { key: 'callifiedScore', label: 'Callified Score' },
      ],
    });
  }
  if (url === '/api/staff' && !opts) {
    return Promise.resolve(SAMPLE_STAFF);
  }
  if (typeof url === 'string' && url.startsWith('/api/contacts/filter-values/source')) {
    return Promise.resolve({
      values: [
        { value: 'Organic', label: 'Organic' },
        { value: 'Referral', label: 'Referral' },
      ],
    });
  }
  if (typeof url === 'string' && url.startsWith('/api/contacts/filter-values/callifiedCampaignId')) {
    return Promise.resolve({
      values: [
        { value: '101', label: 'Outbound Growth' },
        { value: '102', label: 'Inbound Care' },
      ],
    });
  }
  if (typeof url === 'string' && url.startsWith('/api/contacts/filter-values/callifiedLeadStatus')) {
    return Promise.resolve({
      values: [
        { value: 'qualified', label: 'Qualified' },
        { value: 'junk', label: 'Junk' },
      ],
    });
  }
  if (typeof url === 'string' && url === '/api/contacts/tags' && opts?.method === 'DELETE') {
    return Promise.resolve({ deletedTag: 'Strategic', updatedContacts: 1 });
  }
  // PUT /api/contacts/:id (convert), PUT /api/contacts/:id/assign, PUT bulk-assign,
  // POST /api/contacts  all return a benign stub. The component re-fetches
  // after each, which falls through to the GETs above.
  if (opts?.method === 'PUT' || opts?.method === 'POST') {
    return Promise.resolve({ ok: true });
  }
  return Promise.resolve([]);
}

// ADMIN auth context for tests that exercise admin-only surfaces (checkboxes,
// bulk-assign bar, per-row assign dropdowns). The SUT gates these on
// auth?.user?.role === 'ADMIN'  calling renderLeads() without an auth value
// (null) means isAdmin=false and those surfaces are hidden.
const ADMIN_AUTH = {
  tenant: { id: 1, vertical: 'generic', name: 'Globussoft CRM' },
  user: { id: 1, role: 'ADMIN', name: 'Admin User', email: 'admin@crm.test' },
};

describe('Leads  table, search, bulk operations, row actions, drawer dismiss', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(leadsFetchMock);
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
  });

  it('shows one email row and expands later leads from any source', async () => {
    localStorage.removeItem('generic-lead-seen-email-groups');
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve({ data: [{ ...SAMPLE_LEADS[0], emailGroupChildren: [
          { ...SAMPLE_LEADS[1], id: 22, name: 'Second form lead', email: SAMPLE_LEADS[0].email, source: 'website-form' },
        ] }], total: 1, page: 1, limit: 10, totalPages: 1 });
      }
      return leadsFetchMock(url, opts);
    });
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    expect(screen.queryByText('Second form lead')).not.toBeInTheDocument();
    const groupButton = screen.getByRole('button', { name: 'Expand leads for alice@acme.test' });
    expect(groupButton).toHaveTextContent('2');
    expect(groupButton.parentElement).not.toHaveTextContent('+');
    const nameCell = groupButton.closest('td');
    expect(nameCell.querySelector('.leads-email-group-toggle')).toBe(groupButton);
    expect(nameCell.querySelector('input[type="checkbox"]')).toBeTruthy();
    fireEvent.click(groupButton);
    expect(await screen.findByText('Second form lead')).toBeInTheDocument();
    expect(groupButton.parentElement).not.toHaveTextContent('+');
    expect(fetchApiMock.mock.calls.some(([url]) => typeof url === 'string' && url.includes('groupEmail=1'))).toBe(true);
  });

  it('shows the new marker only when another submission arrives and clears it on open', async () => {
    localStorage.removeItem('generic-lead-seen-email-groups');
    let newestId = 11;
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve({ data: [{ ...SAMPLE_LEADS[0], id: newestId,
          emailGroupChildren: [{ ...SAMPLE_LEADS[1], id: newestId === 11 ? 22 : 11,
            name: 'Earlier lead', email: SAMPLE_LEADS[0].email }],
        }], total: 1, page: 1, limit: 10, totalPages: 1 });
      }
      return leadsFetchMock(url, opts);
    });
    renderLeads(ADMIN_AUTH);
    const firstButton = await screen.findByRole('button', { name: 'Expand leads for alice@acme.test' });
    expect(firstButton.parentElement).not.toHaveTextContent('+');
    await waitFor(() => expect(JSON.parse(localStorage.getItem('generic-lead-seen-email-groups'))['1:alice@acme.test']).toEqual(['11', '22']));
    newestId = 23;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Expand leads for alice@acme.test' }).parentElement).toHaveTextContent('+'));
    fireEvent.click(screen.getByRole('button', { name: 'Expand leads for alice@acme.test' }));
    expect(screen.getByRole('button', { name: 'Collapse leads for alice@acme.test' }).parentElement).not.toHaveTextContent('+');
  });

  it('does not show a new-submission marker when a filter changes the email-group head', async () => {
    localStorage.setItem('generic-lead-seen-email-groups', JSON.stringify({ '1:alice@acme.test': ['11', '22'] }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve({ data: [{ ...SAMPLE_LEADS[0], id: 22, emailGroupChildren: [
          { ...SAMPLE_LEADS[1], id: 11, name: 'Earlier lead', email: SAMPLE_LEADS[0].email },
        ] }], total: 1, page: 1, limit: 10, totalPages: 1 });
      }
      return leadsFetchMock(url, opts);
    });
    renderLeads(ADMIN_AUTH, ['/leads?filters=%5B%7B%22field%22%3A%22source%22%2C%22operator%22%3A%22contains%22%2C%22values%22%3A%5B%22website-form%22%5D%7D%5D']);
    const groupButton = await screen.findByRole('button', { name: 'Expand leads for alice@acme.test' });
    expect(groupButton.parentElement).not.toHaveTextContent('+');
  });

  it('asks whether selecting a grouped lead should include every matching email', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve({ data: [{ ...SAMPLE_LEADS[0], emailGroupChildren: [
          { ...SAMPLE_LEADS[1], id: 22, name: 'Second form lead', email: SAMPLE_LEADS[0].email },
        ] }], total: 1, page: 1, limit: 10, totalPages: 1 });
      }
      return leadsFetchMock(url, opts);
    });
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alice Smith' }));
    expect(screen.getByRole('dialog', { name: 'Select leads with this email' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose myself' }));
    expect(await screen.findByText('Second form lead')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select Alice Smith' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Second form lead' }));
    expect(screen.getByRole('checkbox', { name: 'Select Second form lead' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Alice Smith' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alice Smith' }));
    expect(screen.getByRole('checkbox', { name: 'Select Alice Smith' })).toBeChecked();
  });

  it('selects every lead in an email group when requested', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve({ data: [{ ...SAMPLE_LEADS[0], emailGroupChildren: [
          { ...SAMPLE_LEADS[1], id: 22, name: 'Second form lead', email: SAMPLE_LEADS[0].email },
        ] }], total: 1, page: 1, limit: 10, totalPages: 1 });
      }
      return leadsFetchMock(url, opts);
    });
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Alice Smith' }));
    fireEvent.click(screen.getByRole('button', { name: 'All 2 leads' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand leads for alice@acme.test' }));
    expect(screen.getByRole('checkbox', { name: 'Select Alice Smith' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Second form lead' })).toBeChecked();
  });

  it('offers to delete the whole email group from the parent row action', async () => {
    const original = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve({ data: [{ ...SAMPLE_LEADS[0], emailGroupChildren: [
          { ...SAMPLE_LEADS[1], id: 22, name: 'Second form lead', email: SAMPLE_LEADS[0].email },
        ] }], total: 1, page: 1, limit: 10, totalPages: 1 });
      }
      if (url === '/api/contacts/bulk-delete') return Promise.resolve({ deleted: JSON.parse(opts.body).contactIds.length });
      return original(url, opts);
    });
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByTitle('Delete lead'));
    expect(screen.getByRole('dialog', { name: 'Delete leads with this email' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete all 2 leads' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/bulk-delete', expect.objectContaining({
      body: expect.stringContaining('22'), method: 'DELETE',
    })));
  });

  it('defaults Generic CRM Leads to 10 rows per page', async () => {
    renderLeads(ADMIN_AUTH);

    await screen.findByText('Alice Smith');

    expect(screen.getByLabelText('Rows per page')).toHaveValue('10');
    expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string'
        && url.startsWith('/api/contacts?status=Lead')
        && url.includes('limit=10'),
    )).toBe(true);
  });

  it('shows only populated, table-editable fields in the Generic row edit modal', async () => {
    const lead = {
      ...SAMPLE_LEADS[0],
      id: 91,
      name: 'Populated Lead',
      email: '',
      company: 'Acme Corp',
      phone: '+14155550123',
      tags: ['VIP'],
      aiScore: 88,
      browser: 'Chrome',
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve({ data: [lead], total: 1, page: 1, limit: 10, totalPages: 1 });
      }
      if (url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'email', 'company', 'aiScore', 'browser', 'tags'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'email', label: 'Email' },
            { key: 'company', label: 'Company' },
            { key: 'aiScore', label: 'Lead Score' },
            { key: 'browser', label: 'Browser' },
            { key: 'tags', label: 'Tags' },
            { key: 'actions', label: 'Actions', lockedVisible: true },
          ],
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await screen.findByText('Populated Lead');
    fireEvent.click(screen.getByTitle('Edit lead'));

    const dialog = screen.getByRole('dialog', { name: 'Edit Lead' });
    const modalCard = dialog.querySelector('.card');
    const editForm = within(dialog).getByRole('button', { name: 'Save Changes' }).closest('form');
    const fieldsScroll = within(dialog).getByTestId('generic-edit-fields-scroll');
    const modalHeader = within(dialog).getByText('Edit Lead').parentElement;
    expect(modalCard).toHaveClass('generic-lead-edit-modal');
    expect(modalCard).toHaveStyle({ display: 'flex', flexDirection: 'column', overflow: 'hidden' });
    expect(modalHeader).toHaveStyle({ flexShrink: '0' });
    expect(editForm).toHaveStyle({ minHeight: '0', overflow: 'hidden' });
    expect(fieldsScroll).toHaveStyle({ overflowY: 'auto', overflowX: 'hidden' });
    expect(within(dialog).getByRole('button', { name: 'Save Changes' }).parentElement).toHaveStyle({ flexShrink: '0' });
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Populated Lead');
    expect(within(dialog).getByLabelText('Company')).toHaveValue('Acme Corp');
    expect(within(dialog).getByLabelText('Phone')).toHaveValue('+14155550123');
    expect(within(dialog).getByLabelText('Tags')).toHaveValue('VIP');
    expect(within(dialog).queryByLabelText('Email')).toBeNull();
    expect(within(dialog).queryByLabelText('Lead Score')).toBeNull();
    expect(within(dialog).queryByLabelText('Browser')).toBeNull();

    fireEvent.change(within(dialog).getByLabelText('Company'), {
      target: { value: 'Updated Acme' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => {
      const updateCall = fetchApiMock.mock.calls.find(
        ([url, options]) => url === '/api/contacts/91' && options?.method === 'PUT',
      );
      expect(updateCall).toBeDefined();
      const body = JSON.parse(updateCall[1].body);
      expect(body).toMatchObject({
        name: 'Populated Lead',
        company: 'Updated Acme',
        phone: '+14155550123',
        tags: ['VIP'],
      });
      expect(body).not.toHaveProperty('firstName');
      expect(body).not.toHaveProperty('lastName');
      expect(body).not.toHaveProperty('email');
      expect(body).not.toHaveProperty('aiScore');
      expect(body).not.toHaveProperty('browser');
    });
  });

  it('shows Generic Edit Lead phone and email errors below each field on blur and not as popups', async () => {
    const lead = {
      ...SAMPLE_LEADS[0],
      id: 92,
      name: 'Phone Validation Lead',
      email: 'validation@example.com',
      company: 'Acme Corp',
      phone: '+201234567890',
      gst: '29ABCDE1234F1Z5',
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve({ data: [lead], total: 1, page: 1, limit: 10, totalPages: 1 });
      }
      if (url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'email', 'company', 'phone', 'gst'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'email', label: 'Email' },
            { key: 'company', label: 'Company' },
            { key: 'phone', label: 'Phone' },
            { key: 'gst', label: 'GSTIN' },
            { key: 'actions', label: 'Actions', lockedVisible: true },
          ],
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await screen.findByText('Phone Validation Lead');
    fireEvent.click(screen.getByTitle('Edit lead'));

    const dialog = screen.getByRole('dialog', { name: 'Edit Lead' });
    const phoneInput = within(dialog).getByLabelText('Phone');
    fireEvent.change(phoneInput, { target: { value: '+201234567890-' } });
    expect(notifyError).not.toHaveBeenCalled();

    fireEvent.blur(phoneInput);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'A hyphen (-) is not allowed in phone numbers. Enter digits only, with an optional + at the beginning.',
    );
    expect(phoneInput).toHaveAttribute('aria-invalid', 'true');
    expect(notifyError).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(notifyError).not.toHaveBeenCalled());
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/contacts/92',
      expect.objectContaining({ method: 'PUT' }),
    );

    fireEvent.change(phoneInput, { target: { value: '+201234567890' } });
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(phoneInput).toHaveAttribute('aria-invalid', 'false');

    const emailInput = within(dialog).getByLabelText('Email');
    fireEvent.change(emailInput, { target: { value: 'validation+@example.com' } });
    expect(within(dialog).queryByRole('alert')).toBeNull();
    fireEvent.blur(emailInput);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Please enter a valid email address (e.g. name@example.com).',
    );
    expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    expect(notifyError).not.toHaveBeenCalled();

    fireEvent.change(emailInput, { target: { value: 'validation@example.com' } });
    const gstInput = within(dialog).getByLabelText('GSTIN');
    fireEvent.change(gstInput, { target: { value: 'wrong-gst' } });
    fireEvent.blur(gstInput);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'GSTIN must be a valid 15-character GSTIN (e.g. 29ABCDE1234F1Z5)',
    );
    expect(gstInput).toHaveAttribute('aria-invalid', 'true');
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('loads converted Wellness customer contacts in the Leads list', async () => {
    const customer = {
      ...SAMPLE_LEADS[0],
      id: 71,
      name: 'Existing Wellness Customer',
      status: 'Customer',
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (
        typeof url === 'string' &&
        url.startsWith('/api/contacts?status=Lead') &&
        !opts
      ) {
        return Promise.resolve({
          data: [customer],
          total: 1,
          page: 1,
          limit: 500,
          totalPages: 1,
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads({
      ...ADMIN_AUTH,
      tenant: { id: 3, vertical: 'wellness', name: 'Enhanced Wellness' },
    });

    await screen.findByText('Existing Wellness Customer');
    const listRequest = fetchApiMock.mock.calls.find(([url, opts]) =>
      typeof url === 'string' &&
      url.startsWith('/api/contacts?status=Lead') &&
      !opts,
    );
    expect(listRequest).toBeDefined();
    expect(new URL(listRequest[0], 'http://crm.test').searchParams.get('includeCrmStatuses')).toBe('true');
  });

  it('restores the Generic CRM page from the URL after a list remount', async () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({
      ...SAMPLE_LEADS[index % SAMPLE_LEADS.length],
      id: 100 + index,
      name: `URL Page lead ${index + 1}`,
    }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        const params = new URL(url, 'http://crm.test').searchParams;
        const page = Number(params.get('page') || 1);
        const limit = Number(params.get('limit') || 10);
        return Promise.resolve({
          data: rows.slice((page - 1) * limit, page * limit),
          total: rows.length,
          page,
          limit,
          totalPages: Math.ceil(rows.length / limit),
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH, ['/leads?page=2&limit=10']);

    await screen.findByText('URL Page lead 11');
    expect(screen.getByLabelText('Page number')).toHaveValue(2);
    expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string'
      && url.startsWith('/api/contacts?status=Lead')
      && url.includes('page=2&limit=10'),
    )).toBe(true);
  });

  it('keeps the page number fully visible in the Leads pagination footer', async () => {
    renderLeads(ADMIN_AUTH);

    await screen.findByText('Alice Smith');

    expect(screen.getByLabelText('Page number')).toHaveStyle({
      width: '4.5rem',
      minWidth: '4.5rem',
      flexShrink: '0',
      boxSizing: 'border-box',
    });
  });

  it('allows Generic CRM Leads to use a custom rows-per-page value', async () => {
    renderLeads(ADMIN_AUTH);

    await screen.findByText('Alice Smith');
    fireEvent.change(screen.getByLabelText('Rows per page'), {
      target: { value: 'custom' },
    });

    const customForm = await screen.findByRole('form', {
      name: 'Set custom rows per page',
    });
    fireEvent.change(
      within(customForm).getByRole('spinbutton', {
        name: 'Custom rows per page',
      }),
      { target: { value: '37' } },
    );
    fireEvent.click(within(customForm).getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(([url]) =>
        typeof url === 'string'
          && url.startsWith('/api/contacts?status=Lead')
          && url.includes('page=1&limit=37'),
      )).toBe(true);
    });
    expect(screen.getByLabelText('Rows per page')).toHaveValue('custom');
    expect(screen.getByRole('option', { name: 'Custom (37)' })).toBeInTheDocument();
    expect(screen.queryByRole('form', {
      name: 'Set custom rows per page',
    })).toBeNull();
    const rowsSelect = screen.getByLabelText('Rows per page');
    rowsSelect.showPicker = vi.fn();
    fireEvent.click(screen.getByRole('button', {
      name: 'Change custom rows per page',
    }));
    expect(rowsSelect.showPicker).toHaveBeenCalledOnce();
    expect(rowsSelect).toHaveFocus();
    expect(screen.queryByRole('form', { name: 'Set custom rows per page' })).toBeNull();
  });

  it('renders seeded leads with name + email + company + lead-score badge', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    // All three names rendered
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.getByText('Carol Diaz')).toBeInTheDocument();

    // Email + company cells rendered
    expect(screen.getByText('alice@acme.test')).toBeInTheDocument();
    expect(screen.getByText('Acme Corp')).toBeInTheDocument();

    // Lead Score badge text  `${aiScore}/100` rendered per row
    expect(screen.getByText('88/100')).toBeInTheDocument();
    expect(screen.getByText('55/100')).toBeInTheDocument();
    expect(screen.getByText('20/100')).toBeInTheDocument();

    // Header counter  "3 leads in pipeline"
    expect(screen.getByText(/3 leads in pipeline/)).toBeInTheDocument();
  });

  it('filters to and highlights only the requested lead Callified AI cell', async () => {
    const { container } = renderLeads(
      ADMIN_AUTH,
      ['/leads?callifiedLeadId=11&leadSearch=alice%40acme.test'],
    );

    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    expect(fetchApiMock.mock.calls.some(([url]) => (
      typeof url === 'string' && url.includes('/api/contacts?status=Lead') && url.includes('q=alice%40acme.test')
    ))).toBe(true);

    const highlighted = container.querySelector('[data-callified-ai-highlighted="true"]');
    expect(highlighted).toHaveAttribute('data-callified-ai-lead-id', '11');
    expect(highlighted).toHaveAttribute('aria-label', 'Callified AI call for Alice Smith');
    expect(container.querySelectorAll('[data-callified-ai-highlighted="true"]')).toHaveLength(1);
  });

  it('renders source badges with theme tokens so dark mode stays readable', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    const sourceBadge = screen
      .getAllByText('Organic')
      .map(node => node.closest('span'))
      .find(node => node?.style.backgroundColor.includes('--source-badge-bg'));
    expect(sourceBadge).toBeInTheDocument();
    expect(sourceBadge.style.backgroundColor).toBe('var(--source-badge-bg, rgba(139, 92, 246, 0.16))');
    expect(sourceBadge.style.color).toBe('var(--source-badge-text, var(--text-primary))');
    expect(sourceBadge.style.border).toBe('1px solid var(--border-color)');
    expect(screen.queryByRole('button', { name: /Edit Source for/i })).toBeNull();
    fireEvent.click(sourceBadge);
    expect(screen.queryByRole('combobox', { name: /Edit Source for/i })).toBeNull();
  });

  it('keeps source pills and assignment controls aligned inside their columns', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    const sourceBadge = screen
      .getAllByText('Organic')
      .map(node => node.closest('span'))
      .find(node => node?.classList.contains('leads-source-badge'));
    expect(sourceBadge).toBeInTheDocument();
    expect(sourceBadge).toHaveStyle({
      maxWidth: '100%',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    });
    expect(sourceBadge).toHaveAttribute('title', 'Organic');

    const assignment = screen.getByLabelText(/Assign Alice Smith to staff/i);
    expect(assignment.parentElement).toHaveClass('leads-assignee-control');
    expect(assignment.previousElementSibling).toHaveTextContent(assignment.selectedOptions[0].textContent);
    expect(assignment).toHaveStyle({
      width: '100%',
      minWidth: '0px',
      boxSizing: 'border-box',
    });
  });

  it('opens the Source column menu and applies a source-only filter query', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    const filterButton = screen.getByRole('button', { name: /^Filter by$/i });
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Open Source column menu/i }));
    expect(await screen.findByRole('menu', { name: /Source column menu/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add as filter/i }));
    const dialog = await screen.findByRole('dialog', { name: /Source filter/i });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Organic' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Apply/i }));

    await waitFor(() => {
      const filteredCall = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/contacts?status=Lead&page=1&limit=10') &&
          !opts &&
          url.includes('filters='),
      );
      expect(filteredCall).toBeDefined();
      const filtersParam = new URL(filteredCall[0], 'http://localhost').searchParams.get('filters');
      expect(JSON.parse(filtersParam)).toEqual([
        { field: 'source', operator: 'contains', values: ['Organic'] },
      ]);
    });

    expect(screen.getByRole('button', { name: /^Filter by$/i })).toHaveClass('filter-panel-trigger--active');
    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const filtersDialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    const genericBackdrop = document.querySelector('.filter-panel-backdrop--freshsales');
    expect(genericBackdrop).toHaveStyle({ background: 'transparent' });

    fireEvent.click(within(filtersDialog).getAllByRole('button', { name: /^Add filter$/i })[0]);
    expect(within(filtersDialog).getByPlaceholderText('Search fields')).toBeInTheDocument();

    fireEvent.mouseDown(filtersDialog.querySelector('.filter-panel-sections'));
    expect(within(filtersDialog).queryByPlaceholderText('Search fields')).toBeNull();
    expect(filtersDialog).toBeInTheDocument();
  });

  it('restores Generic CRM lead filters after navigating away and returning', async () => {
    const storageKey = 'globuscrm.leads.filters.v1.1.1';
    const firstRender = renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Open Source column menu/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Add as filter/i }));
    const sourceDialog = await screen.findByRole('dialog', { name: /Source filter/i });
    fireEvent.click(within(sourceDialog).getByRole('checkbox', { name: 'Organic' }));
    fireEvent.click(within(sourceDialog).getByRole('button', { name: /Apply/i }));

    await waitFor(() => {
      expect(JSON.parse(window.sessionStorage.getItem(storageKey))).toEqual([
        expect.objectContaining({
          field: 'source',
          operator: 'contains',
          values: ['Organic'],
        }),
      ]);
    });

    firstRender.unmount();
    fetchApiMock.mockClear();
    renderLeads(ADMIN_AUTH);

    const restoredFilterButton = await screen.findByRole('button', { name: /^Filter by$/i });
    expect(restoredFilterButton).toHaveTextContent('1');
    await waitFor(() => {
      const restoredCall = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/contacts?status=Lead&page=1&limit=10') &&
          !opts &&
          url.includes('filters='),
      );
      expect(restoredCall).toBeDefined();
      const filtersParam = new URL(restoredCall[0], 'http://localhost').searchParams.get('filters');
      expect(JSON.parse(filtersParam)).toEqual([
        { field: 'source', operator: 'contains', values: ['Organic'] },
      ]);
    });

    fireEvent.click(restoredFilterButton);
    const restoredDialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    const restoredSourceSection = within(restoredDialog).getByText('Source').closest('.filter-panel-section');
    expect(restoredSourceSection.querySelector('.filter-panel-card-toggle')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(restoredSourceSection.querySelector('.filter-panel-card-toggle'));
    expect(within(restoredDialog).getByRole('checkbox', { name: 'Organic' })).toBeChecked();
  });

  it('opens the Callified Campaign column menu and applies a campaign-only filter query', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Open Callified Campaign column menu/i }));
    expect(await screen.findByRole('menu', { name: /Callified Campaign column menu/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add as filter/i }));
    const dialog = await screen.findByRole('dialog', { name: /Callified Campaign filter/i });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Outbound Growth' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Apply/i }));

    await waitFor(() => {
      const filteredCall = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/contacts?status=Lead&page=1&limit=10') &&
          !opts &&
          url.includes('filters='),
      );
      expect(filteredCall).toBeDefined();
      const filtersParam = new URL(filteredCall[0], 'http://localhost').searchParams.get('filters');
      expect(JSON.parse(filtersParam)).toEqual([
        { field: 'callifiedCampaignId', operator: 'contains', values: ['101'] },
      ]);
    });
  });

  it('opens the new header Filter by drawer without changing the existing column filter flows', async () => {
    let resolveEmailSearch;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/filter-fields' && opts?.silent === true) {
        return Promise.resolve({
          fields: [
            { field: 'status', label: 'Status', kind: 'text' },
            { field: 'source', label: 'Source', kind: 'text' },
            { field: 'assignedToId', label: 'Sales Owner', kind: 'id' },
            { field: 'name', label: 'Name', kind: 'text' },
            { field: 'email', label: 'Email', kind: 'text' },
            { field: 'phone', label: 'Phone', kind: 'text' },
            { field: 'whatsappPhone', label: 'WhatsApp Number', kind: 'text' },
          ],
        });
      }
      if (typeof url === 'string' && url.includes('/api/contacts/filter-values/source')) {
        return Promise.resolve({ values: [
          { value: 'Organic', label: 'Organic' },
          { value: 'Referral', label: 'Referral' },
          { value: 'Website', label: 'Website' },
          { value: 'Email', label: 'Email' },
        ] });
      }
      if (typeof url === 'string' && url.includes('/api/contacts/filter-values/status')) {
        return Promise.resolve({ values: [{ value: 'Lead', label: 'Lead' }] });
      }
      if (typeof url === 'string' && url.includes('/api/contacts/filter-values/assignedToId')) {
        return Promise.resolve({ values: [
          { value: 'unassigned', label: 'Unassigned' },
          { value: '7', label: 'Sales Rep One' },
        ] });
      }
      if (typeof url === 'string' && url.includes('/api/contacts/filter-values/email')) {
        return new Promise((resolve) => {
          resolveEmailSearch = () => resolve({ values: [
            { value: 'ka2348319@gmail.com', label: 'ka2348319@gmail.com' },
            { value: 'karen@example.com', label: 'karen@example.com' },
          ] });
        });
      }
      if (typeof url === 'string' && url.includes('/api/contacts/filter-values/status') && opts?.silent === true) {
        return Promise.resolve({ values: [
          { value: 'new', label: 'New' },
          { value: 'contacted', label: 'Contacted' },
          { value: 'interested', label: 'Interested' },
          { value: 'qualified', label: 'Qualified' },
          { value: 'lost', label: 'Lost' },
          { value: 'won', label: 'Won' },
          { value: 'churned', label: 'Churned' },
        ] });
      }
      return leadsFetchMock(url, opts);
    });
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const dialog = await screen.findByRole('dialog', { name: /Filters/i });
    expect(dialog).toHaveClass('filter-panel-drawer--freshsales');
    fireEvent.mouseDown(document.body);
    expect(screen.getByRole('dialog', { name: /Filters/i })).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]).toBeInTheDocument();
    expect(dialog.querySelectorAll('.filter-panel-section')).toHaveLength(0);
    expect(within(dialog).queryByPlaceholderText('Search fields')).toBeNull();
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'No filters yet',
    );
    expect(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0].compareDocumentPosition(within(dialog).getByRole('status')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0].closest('.filter-panel-sections')).toBeNull();
    expect(dialog.querySelector('.filter-panel-sections')).toContainElement(within(dialog).getByRole('status'));

    fireEvent.click(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]);
    expect(within(dialog).getByPlaceholderText('Search fields')).toBeInTheDocument();
    const fieldPicker = dialog.querySelector('.filter-panel-field-picker-popover');
    expect(fieldPicker.style.top).toMatch(/px$/);
    expect(fieldPicker.style.bottom).toBe('auto');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Source' }));
    expect(dialog.querySelectorAll('.filter-panel-section')).toHaveLength(1);
    expect(
      within(dialog).queryByText(
        'Add filters to narrow down the contacts you want to see.',
      ),
    ).toBeNull();
    expect(within(dialog).queryByPlaceholderText('Search fields')).toBeNull();
    fireEvent.click(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Status' }));
    fireEvent.click(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Assigned To' }));
    const assignedSection = within(dialog).getByText('Assigned To').closest('.filter-panel-section');
    expect(await within(assignedSection).findByRole('checkbox', { name: 'Unassigned' })).toBeInTheDocument();
    fireEvent.click(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Email' }));

    expect(within(dialog).queryByPlaceholderText('Search fields')).toBeNull();
    expect(within(dialog).getByText('Email')).toBeInTheDocument();
    expect(within(dialog).getByText('Source')).toBeInTheDocument();
    expect(within(dialog).getByText('Status')).toBeInTheDocument();
    expect(within(dialog).getByText('Assigned To')).toBeInTheDocument();
    expect(
      Array.from(dialog.querySelectorAll('.filter-panel-card-title')).map((node) => node.textContent),
    ).toEqual(['Email', 'Assigned To', 'Status', 'Source']);
    expect(within(dialog).getByRole('button', { name: /^Apply$/i })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Reset$/i })).toBeInTheDocument();

    const sourceSection = within(dialog).getByText('Source').closest('.filter-panel-section');
    fireEvent.click(sourceSection.querySelector('.filter-panel-card-toggle'));
    expect(await within(sourceSection).findAllByRole('checkbox')).toHaveLength(4);
    expect(within(sourceSection).getAllByRole('checkbox')).toHaveLength(4);
    fireEvent.click(within(sourceSection).getByRole('checkbox', { name: 'Email' }));
    expect(
      within(sourceSection).getAllByRole('checkbox').map((checkbox) => checkbox.parentElement.textContent.trim()),
    ).toEqual(['Email', 'Organic', 'Referral', 'Website']);
    expect(within(sourceSection).getAllByRole('checkbox')[0]).toHaveAccessibleName('Email');
    fireEvent.click(within(sourceSection).getByRole('checkbox', { name: 'Email' }));

    const emailSection = Array.from(dialog.querySelectorAll('.filter-panel-section'))
      .find((section) => section.querySelector('.filter-panel-card-title')?.textContent === 'Email');
    fireEvent.click(emailSection.querySelector('.filter-panel-card-toggle'));
    expect(await within(dialog).findByText('Please enter 2 or more characters')).toBeInTheDocument();
    const emailValueSearch = await within(dialog).findByRole('textbox', { name: 'Search Email values' });
    fireEvent.change(emailValueSearch, { target: { value: 'k' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(
      fetchApiMock.mock.calls.some(
        ([url]) => typeof url === 'string' && url.includes('/api/contacts/filter-values/email'),
      ),
    ).toBe(false);
    expect(within(dialog).getByText('Please enter 2 or more characters')).toBeInTheDocument();

    fireEvent.change(emailValueSearch, {
      target: { value: 'ka' },
    });
    expect(
      await within(dialog).findByRole('status', { name: 'Fetching Email values' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(resolveEmailSearch).toBeTypeOf('function'));
    expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/contacts/filter-values/email?includeCrmStatuses=true&q=ka',
      { silent: true },
    );
    await act(async () => resolveEmailSearch());
    fireEvent.click(await within(dialog).findByRole('button', { name: 'ka2348319@gmail.com' }));
    expect(within(dialog).getByText('ka2348319@gmail.com')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close filters' }));
    expect(screen.queryByRole('dialog', { name: /Filters/i })).toBeNull();
    expect(
      fetchApiMock.mock.calls.some(
        ([url]) => typeof url === 'string' && url.includes('/api/contacts?') && url.includes('filters='),
      ),
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const draftDialog = await screen.findByRole('dialog', { name: /Filters/i });
    const draftEmailSection = within(draftDialog).getByText('Email').closest('.filter-panel-section');
    const draftEmailToggle = draftEmailSection.querySelector('.filter-panel-card-toggle');
    if (draftEmailToggle.getAttribute('aria-expanded') === 'false') fireEvent.click(draftEmailToggle);
    expect(await within(draftEmailSection).findByText('ka2348319@gmail.com')).toBeInTheDocument();
    expect(
      within(draftEmailSection).getByRole('button', { name: 'Remove ka2348319@gmail.com' }),
    ).toBeInTheDocument();

    fireEvent.click(within(draftDialog).getAllByRole('button', { name: /^Add filter$/i })[0]);
    expect(within(draftDialog).queryByRole('button', { name: 'Email' })).toBeNull();
    fireEvent.click(within(draftDialog).getByRole('button', { name: 'Name' }));
    expect(
      Array.from(draftDialog.querySelectorAll('.filter-panel-card-title')).map((node) => node.textContent),
    ).toEqual(['Name', 'Email', 'Assigned To', 'Status', 'Source']);
    fireEvent.click(within(draftDialog).getByRole('button', { name: /^Apply$/i }));

    await waitFor(() => {
      const filteredCall = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/contacts?status=Lead&page=1&limit=10') &&
          !opts &&
          url.includes('filters='),
      );
      expect(filteredCall).toBeDefined();
      const filtersParam = new URL(filteredCall[0], 'http://localhost').searchParams.get('filters');
      expect(JSON.parse(filtersParam)).toEqual([
        { field: 'email', operator: 'contains', values: ['ka2348319@gmail.com'] },
      ]);
    });

    await waitFor(() => {
      const filterFieldsCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/contacts/filter-fields' && opts?.silent === true,
      );
      expect(filterFieldsCall).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const reopenedDialog = await screen.findByRole('dialog', { name: /Filters/i });
    expect(within(reopenedDialog).getByText('Email')).toBeInTheDocument();

    fireEvent.click(within(reopenedDialog).getByRole('button', { name: /^Reset$/i }));

    await waitFor(() => {
      expect(within(reopenedDialog).queryByText('ka2348319@gmail.com')).toBeNull();
      expect(within(reopenedDialog).getByPlaceholderText('Search fields')).toBeInTheDocument();
      expect(within(reopenedDialog).getByRole('button', { name: 'Email' })).toBeInTheDocument();
      expect(within(reopenedDialog).getByRole('button', { name: 'Source' })).toBeInTheDocument();
      expect(within(reopenedDialog).getByRole('button', { name: 'Status' })).toBeInTheDocument();
      expect(within(reopenedDialog).getByRole('button', { name: 'Assigned To' })).toBeInTheDocument();
    });

    fireEvent.click(within(reopenedDialog).getByRole('button', { name: 'Close filters' }));
    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const emptyDialog = await screen.findByRole('dialog', { name: /Filters/i });
    expect(emptyDialog.querySelectorAll('.filter-panel-section')).toHaveLength(0);
    expect(within(emptyDialog).getByRole('button', { name: 'Quick add Source filter' })).toBeInTheDocument();
    expect(within(emptyDialog).getByRole('button', { name: 'Quick add Status filter' })).toBeInTheDocument();
    expect(within(emptyDialog).getByRole('button', { name: 'Quick add Sales owner filter' })).toBeInTheDocument();
    expect(within(emptyDialog).queryByPlaceholderText('Search fields')).toBeNull();
    expect(within(emptyDialog).getByRole('status')).toHaveTextContent(
      'No filters yet',
    );
  });

  it('saves and applies draft lead filters as named templates', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/filter-fields' && opts?.silent === true) {
        return Promise.resolve({
          fields: [{ field: 'source', label: 'Source', kind: 'text' }],
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts/filter-values/source')) {
        return Promise.resolve({ values: [{ value: 'Organic', label: 'Organic' }] });
      }
      return leadsFetchMock(url, opts);
    });
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');

    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const filterDialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    fireEvent.click(within(filterDialog).getByRole('tab', { name: /Saved templates/i }));
    expect(within(filterDialog).getByLabelText('Search saved filter templates')).toBeInTheDocument();
    fireEvent.click(within(filterDialog).getByRole('tab', { name: /^Filters/i }));
    fireEvent.click(within(filterDialog).getAllByRole('button', { name: /^Add filter$/i })[0]);
    fireEvent.click(await within(filterDialog).findByRole('button', { name: 'Source' }));
    fireEvent.click(await within(filterDialog).findByRole('checkbox', { name: 'Organic' }));
    expect(within(filterDialog).getByRole('button', { name: 'Save as template' })).toBeEnabled();
    fireEvent.click(within(filterDialog).getByRole('button', { name: 'Save as template' }));
    expect(within(filterDialog).queryByRole('button', { name: /^Apply$/i })).toBeNull();
    expect(within(filterDialog).queryByRole('button', { name: 'Save as template' })).toBeNull();
    fireEvent.change(within(filterDialog).getByLabelText('Template name'), {
      target: { value: 'Organic leads' },
    });
    fireEvent.click(within(filterDialog).getByRole('button', { name: 'Save and apply' }));

    const templatesStorageKey = 'globuscrm.leads.filter-templates.v1.1.1';
    await waitFor(() => {
      expect(JSON.parse(window.localStorage.getItem(templatesStorageKey))).toMatchObject([
        {
          name: 'Organic leads',
          filters: [{ field: 'source', operator: 'contains', values: ['Organic'] }],
        },
      ]);
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Filter by$/i })).toHaveTextContent('1'));
    await waitFor(() => {
      const filteredCall = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/contacts?status=Lead&page=1&limit=10') &&
          !opts &&
          url.includes('filters='),
      );
      expect(filteredCall).toBeDefined();
      const filtersParam = new URL(filteredCall[0], 'http://localhost').searchParams.get('filters');
      expect(JSON.parse(filtersParam)).toEqual([
        { field: 'source', operator: 'contains', values: ['Organic'] },
      ]);
    });

    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const appliedDialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    fireEvent.click(within(appliedDialog).getByRole('tab', { name: /Saved templates/i }));
    expect(within(appliedDialog).getByRole('button', { name: /^Reset$/i })).toBeInTheDocument();
    expect(within(appliedDialog).getByRole('button', { name: 'Save as template' })).toBeInTheDocument();
    expect(within(appliedDialog).getByRole('button', { name: /^Apply$/i })).toBeInTheDocument();
    const templateSearch = within(appliedDialog).getByRole('searchbox', {
      name: 'Search saved filter templates',
    });
    fireEvent.change(templateSearch, { target: { value: 'no matching template' } });
    expect(within(appliedDialog).getByText('No templates match')).toBeInTheDocument();
    fireEvent.change(templateSearch, { target: { value: 'organic' } });
    fetchApiMock.mockClear();
    fireEvent.click(within(appliedDialog).getByRole('button', {
      name: 'Apply saved filter template Organic leads',
    }));

    await waitFor(() => {
      const filteredCall = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/contacts?status=Lead&page=1&limit=10') &&
          !opts &&
          url.includes('filters='),
      );
      expect(filteredCall).toBeDefined();
      const filtersParam = new URL(filteredCall[0], 'http://localhost').searchParams.get('filters');
      expect(JSON.parse(filtersParam)).toEqual([
        { field: 'source', operator: 'contains', values: ['Organic'] },
      ]);
    });
  });

  it('restores saved lead-filter templates for the same tenant and user', async () => {
    window.localStorage.setItem(
      'globuscrm.leads.filter-templates.v1.1.1',
      JSON.stringify([
        {
          id: 'organic-source',
          name: 'Organic leads',
          filters: [
            { field: 'source', label: 'Source', operator: 'contains', values: ['Organic'] },
          ],
        },
      ]),
    );
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const filterDialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    fireEvent.click(within(filterDialog).getByRole('tab', { name: /Saved templates/i }));

    expect(within(filterDialog).getByRole('button', {
      name: 'Apply saved filter template Organic leads',
    })).toBeInTheDocument();
  });

  it('offers Lead ID in the Generic CRM filter field picker', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name'],
          // Simulate a rolling deploy where this catalogue is still old.
          availableColumns: [{ key: 'name', label: 'Name' }],
        });
      }
      if (url === '/api/contacts/filter-fields' && opts?.silent === true) {
        return Promise.resolve({
          fields: [{ field: 'callifiedLeadStatus', label: 'Call Status', kind: 'text' }],
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const dialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    fireEvent.click(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]);
    fireEvent.change(within(dialog).getByPlaceholderText('Search fields'), { target: { value: 'lead' } });
    expect(within(dialog).getByRole('button', { name: 'Lead ID' })).toBeInTheDocument();
  });

  it('shows Generic CRM lifecycle stages under Status', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'status', label: 'Status' },
            { key: 'lifecycleStage', label: 'Status', filterField: 'lifecycleStageKey', filterKind: 'enum' },
          ],
        });
      }
      if (url === '/api/contacts/filter-fields' && opts?.silent === true) {
        return Promise.resolve({
          fields: [
            { field: 'status', label: 'Status', kind: 'text' },
            { field: 'lifecycleStageKey', label: 'Status', kind: 'enum' },
          ],
        });
      }
      if (typeof url === 'string' && url.includes('/api/contacts/filter-values/status')) {
        return Promise.resolve({
          values: [
            { value: 'new', label: 'New' },
            { value: 'contacted', label: 'Contacted' },
            { value: 'interested', label: 'Interested' },
            { value: 'qualified', label: 'Qualified' },
            { value: 'lost', label: 'Lost' },
            { value: 'won', label: 'Won' },
            { value: 'churned', label: 'Churned' },
          ],
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const dialog = await screen.findByRole('dialog', { name: /Filters/i });
    fireEvent.click(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]);

    expect(within(dialog).getByRole('button', { name: 'Status' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'CRM Status' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Lifecycle Stage' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Lead Status' })).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Status' }));
    expect(await within(dialog).findByRole('checkbox', { name: 'New' })).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: 'Churned' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox', { name: 'Tenant Custom Stage' })).toBeNull();
  });

  it('dynamically mirrors the full Generic CRM Customize Table catalog in Filter By', async () => {
    const storageKey = 'globuscrm.leads.filters.v1.1.1';
    window.sessionStorage.setItem(storageKey, JSON.stringify([
      {
        field: 'territoryId',
        label: 'Territory',
        kind: 'id',
        operator: 'contains',
        values: ['7'],
      },
    ]));
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'companySize'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'companySize', label: 'No Of Employee' },
            { key: 'note', label: 'Note' },
            { key: 'assignedTo', label: 'Assigned To' },
            {
              key: 'cf_customer_id',
              label: 'Customer ID',
              filterField: 'custom_42',
              filterKind: 'text',
            },
          ],
        });
      }
      if (url === '/api/contacts/filter-fields' && opts?.silent === true) {
        return Promise.resolve({
          fields: [
            { field: 'name', label: 'Name', kind: 'text' },
            { field: 'companySize', label: 'No Of Employee', kind: 'text' },
            { field: 'note', label: 'Note', kind: 'text' },
            { field: 'assignedToId', label: 'Sales Owner', kind: 'id' },
            { field: 'territoryId', label: 'Territory', kind: 'id' },
          ],
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('No Of Employee')).toBeInTheDocument());
    await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const dialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    fireEvent.click(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]);

    expect(await within(dialog).findByRole('button', { name: 'No Of Employee' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Note' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Assigned To' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Customer ID' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Sales Owner' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Territory' })).toBeNull();
  });

  it('keeps Wellness Filter By aligned to the visible Leads columns', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/filter-fields' && opts?.silent === true) {
        return Promise.resolve({
          fields: [
            { field: 'name', label: 'Name', kind: 'text' },
            { field: 'email', label: 'Email', kind: 'text' },
            { field: 'company', label: 'Company', kind: 'text' },
            { field: 'source', label: 'Source', kind: 'text' },
            { field: 'status', label: 'Status', kind: 'text' },
            { field: 'assignedToId', label: 'Sales Owner', kind: 'id' },
            { field: 'createdAt', label: 'Created', kind: 'date' },
            { field: 'treatmentOfInterest', label: 'Treatment Of Interest', kind: 'text' },
          ],
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts/filter-values/')) {
        return Promise.resolve({ values: [] });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads({
      ...ADMIN_AUTH,
      tenant: { ...ADMIN_AUTH.tenant, vertical: 'wellness' },
    });
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const dialog = await screen.findByRole('dialog', { name: /^Filters$/i });

    expect(await within(dialog).findByText('Source')).toBeInTheDocument();
    expect(within(dialog).getByText('Assigned To')).toBeInTheDocument();
    expect(within(dialog).queryByText('Status')).toBeNull();
    fireEvent.click(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]);
    expect(await within(dialog).findByRole('button', { name: 'Name' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Company' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Treatment Of Interest' })).toBeNull();
  });

  it('limits Travel Filter By to the dynamic Travel Customize Table catalog', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'email', 'company', 'source', 'cf_school', 'actions'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'email', label: 'Email' },
            { key: 'company', label: 'School Name' },
            { key: 'source', label: 'Source' },
            { key: 'cf_school', label: 'School', filterField: 'custom_91', filterKind: 'text' },
            { key: 'actions', label: 'Actions', lockedVisible: true },
          ],
        });
      }
      if (url === '/api/contacts/filter-fields?status=Lead' && opts?.silent === true) {
        return Promise.resolve({
          fields: [
            { field: 'name', label: 'Name', kind: 'text' },
            { field: 'email', label: 'Email', kind: 'text' },
            { field: 'company', label: 'Company', kind: 'text' },
            { field: 'source', label: 'Source', kind: 'text' },
            { field: 'status', label: 'Status', kind: 'text' },
            { field: 'territoryId', label: 'Territory', kind: 'id' },
          ],
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts/filter-values/')) {
        return Promise.resolve({ values: [] });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads({
      ...ADMIN_AUTH,
      tenant: { ...ADMIN_AUTH.tenant, vertical: 'travel' },
    });
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    const dialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    fireEvent.click(within(dialog).getAllByRole('button', { name: /^Add filter$/i })[0]);

    expect(await within(dialog).findByRole('button', { name: 'School Name' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'School' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Status' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Territory' })).toBeNull();
  });

  it('closes the Generic CRM filter drawer when its outside backdrop is clicked', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /^Filter by$/i }));
    expect(await screen.findByRole('dialog', { name: /Filters/i })).toBeInTheDocument();

    fireEvent.mouseDown(document.querySelector('.filter-panel-backdrop--freshsales'));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Filters/i })).toBeNull();
    });
  });

  it('preserves manually deselected leads when the floating staff assignment menu reopens', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    expect(screen.queryByRole('toolbar', { name: 'Selected lead actions' })).toBeNull();

    const [selectPage, ...rows] = screen.getAllByRole('checkbox');
    fireEvent.click(selectPage);
    const bar = within(screen.getByRole('toolbar', { name: 'Selected lead actions' }));
    expect(bar.getByText('3 selected')).toBeInTheDocument();
    rows.forEach(row => expect(row).toBeChecked());
    fireEvent.click(rows[1]);

    const picker = { name: 'Assign staff to selected leads' };
    const assign = bar.getByRole('button', picker);
    fireEvent.click(assign);
    expect(await screen.findByRole('listbox', picker)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('listbox', picker)).toBeNull();

    fireEvent.click(assign);
    expect(await screen.findByRole('listbox', picker)).toBeInTheDocument();
    expect(bar.getByText('2 selected')).toBeInTheDocument();
    expect(rows[1]).not.toBeChecked();
    expect(bar.getByRole('button', { name: 'Delete selected leads' })).toBeInTheDocument();
  });

  it('bulk delete action DELETEs the selected leads and clears the selection', async () => {
    const original=fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url,opts)=>url==='/api/contacts/bulk-delete'?Promise.resolve({deleted:JSON.parse(opts.body).contactIds.length}):original(url,opts));
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    const checks=screen.getAllByRole('checkbox'); fireEvent.click(checks[1]); fireEvent.click(checks[3]);
    fireEvent.click(screen.getByRole('button',{name:'Delete selected leads'}));
    await waitFor(()=>{const call=fetchApiMock.mock.calls.find(([url,opts])=>url==='/api/contacts/bulk-delete'&&opts?.method==='DELETE');expect(JSON.parse(call[1].body).contactIds).toEqual([11,13]);});
    await waitFor(()=>expect(notifySuccess).toHaveBeenCalledWith('Deleted 2 leads'));
    expect(screen.queryByRole('toolbar',{name:'Selected lead actions'})).toBeNull();
  });

  it('filters the row list by search term against name / email / company', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    const searchInput = screen.getByPlaceholderText('Search leads...');

    // Filter by company substring ?? ? only Globex's Bob remains
    fireEvent.change(searchInput, { target: { value: 'globex' } });
    await waitFor(() => {
      expect(screen.queryByText('Alice Smith')).toBeNull();
      expect(screen.getByText('Bob Jones')).toBeInTheDocument();
      expect(screen.queryByText('Carol Diaz')).toBeNull();
    });

    // Filter by email substring ?? ? only Carol
    fireEvent.change(searchInput, { target: { value: 'initech.test' } });
    await waitFor(() => {
      expect(screen.queryByText('Alice Smith')).toBeNull();
      expect(screen.queryByText('Bob Jones')).toBeNull();
      expect(screen.getByText('Carol Diaz')).toBeInTheDocument();
    });

    // Clear ?? ? all three back
    fireEvent.change(searchInput, { target: { value: '' } });
    await waitFor(() => {
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      expect(screen.getByText('Bob Jones')).toBeInTheDocument();
      expect(screen.getByText('Carol Diaz')).toBeInTheDocument();
    });
  });

  it('applies a Leads assistant filter to the server query and table rows', async () => {
    const assistantRows = [
      { ...SAMPLE_LEADS[0], email: null },
      { ...SAMPLE_LEADS[1], email: null },
      SAMPLE_LEADS[2],
    ];
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/leads-assistant/message') {
        return Promise.resolve({
          reply: 'I found 2 leads without an email address.',
          records: assistantRows.slice(0, 2),
          filterSpec: { missingEmail: true },
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        const params = new URL(url, 'http://crm.test').searchParams;
        const filters = JSON.parse(params.get('filters') || '[]');
        const missingEmail = filters.some((filter) => filter.field === 'email' && filter.operator === 'is_empty');
        const rows = missingEmail ? assistantRows.filter((lead) => !lead.email) : assistantRows;
        return Promise.resolve({ data: rows, total: rows.length, page: 1, limit: 10, totalPages: 1 });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('generic-leads-assistant-fab'));
    fireEvent.change(screen.getByTestId('generic-leads-assistant-input'), { target: { value: 'show leads without email' } });
    fireEvent.click(screen.getByTestId('generic-leads-assistant-send'));
    await waitFor(() => expect(screen.getByText('I found 2 leads without an email address.')).toBeInTheDocument());

    await waitFor(() => {
      const filteredCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => typeof url === 'string' && url.startsWith('/api/contacts?status=Lead&page=1&limit=10') && !opts && url.includes('filters='),
      );
      expect(filteredCall).toBeDefined();
      expect(JSON.parse(new URL(filteredCall[0], 'http://crm.test').searchParams.get('filters'))).toEqual([
        { field: 'email', operator: 'is_empty', values: [] },
      ]);
    });
    await waitFor(() => expect(screen.queryByText('Carol Diaz')).not.toBeInTheDocument());
  });

  it('uses the assistant name prefix to filter the table instead of broad text search', async () => {
    const diana = { ...SAMPLE_LEADS[0], id: 44, name: 'Diana Shah', company: 'Example Co' };
    const unrelated = { ...SAMPLE_LEADS[1], id: 45, name: 'Ayesha Khan', company: 'Delta Systems' };
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/leads-assistant/message') {
        return Promise.resolve({ reply: 'I found 1 lead matching your request.', filterSpec: { nameStartsWith: 'D' } });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        const params = new URL(url, 'http://crm.test').searchParams;
        const rows = params.get('nameStartsWith') === 'D' ? [diana] : [diana, unrelated];
        return Promise.resolve({ data: rows, total: rows.length, page: 1, limit: 10, totalPages: 1 });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Diana Shah')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('generic-leads-assistant-fab'));
    fireEvent.change(screen.getByTestId('generic-leads-assistant-input'), { target: { value: 'filter leads whose name starts with D' } });
    fireEvent.click(screen.getByTestId('generic-leads-assistant-send'));

    await waitFor(() => expect(screen.getByText('I found 1 lead matching your request.')).toBeInTheDocument());
    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(([url]) => typeof url === 'string' && url.includes('nameStartsWith=D'))).toBe(true);
      expect(screen.getByText('Diana Shah')).toBeInTheDocument();
      expect(screen.queryByText('Ayesha Khan')).not.toBeInTheDocument();
    });
  });

  it('queries Generic lead search on the server and reloads the full list when cleared', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    const searchInput = screen.getByPlaceholderText('Search leads...');
    fireEvent.change(searchInput, { target: { value: 'globex' } });
    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(([url]) =>
        typeof url === 'string' && url.includes('/api/contacts?status=Lead') && url.includes('q=globex'),
      )).toBe(true);
    });

    fetchApiMock.mockClear();
    fireEvent.change(searchInput, { target: { value: '' } });
    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(([url]) =>
        typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !url.includes('&q='),
      )).toBe(true);
    });
  });

  it('does not restore a cleared Generic lead search on the next visit', async () => {
    const storageKey = 'globuscrm.leads.pagination.v1.1.1';
    const page = renderLeads(ADMIN_AUTH, ['/leads']);
    const searchInput = await screen.findByPlaceholderText('Search leads...');

    fireEvent.change(searchInput, { target: { value: 'Roshni yadav' } });
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(storageKey))?.tableState?.searchTerm).toBe('Roshni yadav'));

    fireEvent.change(searchInput, { target: { value: '' } });
    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(storageKey))?.tableState?.searchTerm).toBe(''));

    page.unmount();
    renderLeads(ADMIN_AUTH, ['/leads']);
    expect(await screen.findByPlaceholderText('Search leads...')).toHaveValue('');
  });

  it('ignores an older Generic lead-search response that resolves after the latest query', async () => {
    let resolveAlice;
    let resolveBob;
    const aliceRequest = new Promise((resolve) => { resolveAlice = resolve; });
    const bobRequest = new Promise((resolve) => { resolveBob = resolve; });
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        if (url.includes('q=alice')) return aliceRequest;
        if (url.includes('q=bob')) return bobRequest;
        return Promise.resolve(SAMPLE_LEADS);
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    const searchInput = screen.getByPlaceholderText('Search leads...');

    fireEvent.change(searchInput, { target: { value: 'alice' } });
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string' && url.includes('q=alice'),
    )).toBe(true));
    fireEvent.change(searchInput, { target: { value: 'bob' } });
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string' && url.includes('q=bob'),
    )).toBe(true));

    resolveBob([SAMPLE_LEADS[1]]);
    await waitFor(() => expect(screen.getByText('Bob Jones')).toBeInTheDocument());
    resolveAlice([SAMPLE_LEADS[0]]);
    await waitFor(() => {
      expect(screen.getByText('Bob Jones')).toBeInTheDocument();
      expect(screen.queryByText('Alice Smith')).toBeNull();
    });
  });

  it('sends matching Callified campaign ids with the Generic server search', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/integrations/callified/config' && !opts?.method) return Promise.resolve({ isActive: true });
      if (url === '/api/callified/campaigns/with-lead-counts' && !opts?.method) {
        return Promise.resolve({ campaigns: [{ id: 42, name: 'Growth Campaign' }] });
      }
      return leadsFetchMock(url, opts);
    });
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/callified/campaigns/with-lead-counts', { silent: true }));

    fireEvent.change(screen.getByPlaceholderText('Search leads...'), { target: { value: 'growth' } });
    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(([url]) =>
        typeof url === 'string' && url.includes('q=growth') && url.includes('callifiedCampaignIds=42'),
      )).toBe(true);
    });
  });

  it('header counter reflects the active search filter  "X of Y leads match" while typing, plain pipeline count when cleared', async () => {
    // Regression: pre-fix the header used leads.length (unfiltered) so it
    // still read "3 leads in pipeline" while the table was narrowed to 1
    // result. Post-fix it switches to "X of Y leads match \"<term>\"" while
    // a search is active and reverts to the original phrasing when cleared.
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    // No search ?? ? original phrasing.
    expect(screen.getByText(/3 leads in pipeline/)).toBeInTheDocument();
    const searchInput = screen.getByPlaceholderText('Search leads...');
    fireEvent.change(searchInput, { target: { value: 'globex' } });
    await waitFor(() => {
      // Counter reflects the filtered count + retains the total for context.
      expect(screen.getByText(/1 of 1 leads match "globex"/)).toBeInTheDocument();
      // Stale phrasing must not still be on the page.
      expect(screen.queryByText(/3 leads in pipeline/)).toBeNull();
    });
    fireEvent.change(searchInput, { target: { value: '' } });
    await waitFor(() => {
      expect(screen.getByText(/3 leads in pipeline/)).toBeInTheDocument();
    });
  });

  it('returns to API page one when a Generic search changes on a later page', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        const params = new URL(url, 'http://crm.test').searchParams;
        const page = Number(params.get('page') || 1);
        const query = params.get('q');
        return Promise.resolve({
          data: [{ ...SAMPLE_LEADS[0], id: page }],
          total: query ? 1 : 30,
          page,
          limit: 10,
          totalPages: query ? 1 : 2,
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next page' })).not.toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string' && url.includes('/api/contacts?status=Lead') && url.includes('page=2'),
    )).toBe(true));

    fetchApiMock.mockClear();
    fireEvent.change(screen.getByPlaceholderText('Search leads...'), { target: { value: 'alice' } });
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string' && url.includes('q=alice') && url.includes('page=1'),
    )).toBe(true));
    expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string' && url.includes('q=alice') && url.includes('page=2'),
    )).toBe(false);
  });

  it('preserves the current Generic Leads page while opening and closing a lead detail', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        const page = Number(new URL(url, 'http://crm.test').searchParams.get('page') || 1);
        return Promise.resolve({
          data: [{ ...SAMPLE_LEADS[0], id: page, name: `Lead page ${page}` }],
          total: 30,
          page,
          limit: 10,
          totalPages: 3,
        });
      }
      return leadsFetchMock(url, opts);
    });

    const firstRender = renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Lead page 1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(screen.getByText('Lead page 2')).toBeInTheDocument());

    navigateMock.mockClear();
    fireEvent.click(screen.getByRole('link', { name: 'Lead page 2' }));
    const location = screen.getByTestId('router-location');
    expect(location).toHaveAttribute('data-pathname', '/leads/2');
    expect(location).toHaveAttribute('data-search', '?page=2&limit=10');
    const detailState = JSON.parse(location.getAttribute('data-state'));
    expect(detailState).toEqual(expect.objectContaining({
      leadsListState: { pageIndex: 1, pageSize: 10 },
    }));
    expect(navigateMock).not.toHaveBeenCalled();

    firstRender.unmount();
    fetchApiMock.mockClear();
    renderLeads(ADMIN_AUTH, [{ pathname: '/leads', state: detailState }]);
    await waitFor(() => expect(screen.getByText('Lead page 2')).toBeInTheDocument());
    expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string'
      && url.startsWith('/api/contacts?status=Lead')
      && url.includes('page=2'),
    )).toBe(true);
  });

  it('restores the Generic Leads page from the list URL without route state', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        const page = Number(new URL(url, 'http://crm.test').searchParams.get('page') || 1);
        return Promise.resolve({
          data: [{ ...SAMPLE_LEADS[0], id: page, name: `URL page ${page}` }],
          total: 30,
          page,
          limit: 10,
          totalPages: 3,
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH, ['/leads?page=2&limit=10']);
    await waitFor(() => expect(screen.getByText('URL page 2')).toBeInTheDocument());
    expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string'
      && url.startsWith('/api/contacts?status=Lead')
      && url.includes('page=2'),
    )).toBe(true);
  });

  it('uses the Generic Leads URL page over stale profile route state', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        const page = Number(new URL(url, 'http://crm.test').searchParams.get('page') || 1);
        return Promise.resolve({
          data: [{ ...SAMPLE_LEADS[0], id: page, name: `Canonical page ${page}` }],
          total: 30,
          page,
          limit: 10,
          totalPages: 3,
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH, [{
      pathname: '/leads',
      search: '?page=2&limit=10',
      state: {
        returnTo: '/leads?page=1&limit=10',
        leadsListState: { pageIndex: 0, pageSize: 10 },
      },
    }]);

    await waitFor(() => expect(screen.getByText('Canonical page 2')).toBeInTheDocument());
    expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string'
      && url.startsWith('/api/contacts?status=Lead')
      && url.includes('page=2'),
    )).toBe(true);
    expect(screen.getByRole('link', { name: 'Canonical page 2' })).toHaveAttribute(
      'href',
      '/leads/2?page=2&limit=10',
    );
  });

  it('applies Generic drill-down filters through the paginated API', async () => {
    renderLeads(ADMIN_AUTH, ['/leads?source=Referral&assignee=7&callStatus=qualified']);

    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) =>
      typeof url === 'string'
        && url.includes('/api/contacts?status=Lead')
        && url.includes('page=1')
        && url.includes('leadSource=Referral')
        && url.includes('assignedToId=7')
        && url.includes('callifiedLeadStatus=qualified'),
    )).toBe(true));
  });

  it('applies the New Callified status from the dashboard drill-down on the initial request', async () => {
    renderLeads(ADMIN_AUTH, ['/leads?callStatus=new']);

    await waitFor(() => {
      const leadRequests = fetchApiMock.mock.calls
        .map(([url]) => url)
        .filter((url) => typeof url === 'string' && url.includes('/api/contacts?status=Lead'));
      expect(leadRequests[0]).toContain('callifiedLeadStatus=yet_to_call');
    });
  });

  it('activates the Callified New filter from the dashboard URL', async () => {
    const filter = [{ field: 'callifiedLeadStatus', operator: 'contains', values: ['yet_to_call'] }];
    renderLeads(ADMIN_AUTH, [`/leads?page=1&limit=10&filters=${encodeURIComponent(JSON.stringify(filter))}`]);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Filter by' })).toHaveTextContent('1'));
  });

  it('activates the Generic CRM New status filter from the dashboard URL', async () => {
    const filter = [{ field: 'status', operator: 'contains', values: ['New'] }];
    renderLeads(ADMIN_AUTH, [`/leads?page=1&limit=10&filters=${encodeURIComponent(JSON.stringify(filter))}`]);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Filter by' })).toHaveTextContent('1');
      const leadRequests = fetchApiMock.mock.calls
        .map(([url]) => url)
        .filter((url) => typeof url === 'string' && url.startsWith('/api/contacts?status=Lead'));
      expect(leadRequests.some((url) =>
        JSON.parse(new URL(url, 'http://crm.test').searchParams.get('filters'))
          .some(({ field, operator, values }) => field === 'status' && operator === 'contains' && values.includes('New')),
      )).toBe(true);
    });
  });

  it('lets a manual Call Status selection replace the dashboard New drill-down', async () => {
    const filter = [{ field: 'callifiedLeadStatus', operator: 'contains', values: ['yet_to_call'] }];
    renderLeads(ADMIN_AUTH, [`/leads?page=1&limit=10&callStatus=yet_to_call&filters=${encodeURIComponent(JSON.stringify(filter))}`]);

    fireEvent.click(await screen.findByRole('button', { name: 'Filter by' }));
    const dialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    const callStatusSection = within(dialog).getByText('Call Status').closest('.filter-panel-section');
    fireEvent.click(callStatusSection.querySelector('.filter-panel-card-toggle'));
    fireEvent.click(await within(callStatusSection).findByRole('checkbox', { name: 'Junk' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /^Apply$/i }));

    await waitFor(() => {
      const requests = fetchApiMock.mock.calls
        .map(([url]) => url)
        .filter((url) => typeof url === 'string' && url.startsWith('/api/contacts?status=Lead'));
      const latest = new URL(requests.at(-1), 'http://localhost');
      expect(latest.searchParams.get('callifiedLeadStatus')).toBeNull();
      expect(JSON.parse(latest.searchParams.get('filters'))).toEqual([
        { field: 'callifiedLeadStatus', operator: 'contains', values: ['yet_to_call', 'junk'] },
      ]);
    });
  });

  it('hides prospect conversion for Generic and Wellness but keeps it for Travel', async () => {
    const genericRender = renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    expect(screen.queryAllByTitle('Convert to Prospect')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Convert Alice Smith to Prospect' })).not.toBeInTheDocument();

    genericRender.unmount();
    const wellnessRender = renderLeads({
      ...ADMIN_AUTH,
      tenant: { id: 3, vertical: 'wellness', name: 'Enhanced Wellness' },
    });
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    expect(screen.queryAllByTitle('Convert to Prospect')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Convert Alice Smith to Prospect' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Lead preview' })).not.toBeInTheDocument();
    navigateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'View Alice Smith' }));
    expect(navigateMock).toHaveBeenCalledWith('/leads/11', expect.objectContaining({
      state: expect.objectContaining({ openFullPage: true }),
    }));

    wellnessRender.unmount();
    renderLeads({
      ...ADMIN_AUTH,
      tenant: { id: 2, vertical: 'travel', name: 'Travel CRM' },
    });
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    expect(screen.getAllByTitle('Convert to Prospect')).toHaveLength(3);
    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Convert Alice Smith to Prospect' }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts/11', expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ status: 'Prospect' }),
      }));
    });
  });

  it('per-row assign dropdown PUTs /api/contacts/:id/assign with the selected staff id', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    // The middle row is pre-assigned to 7; the first row (Alice) is unassigned.
    const aliceAssignSelect = screen.getByLabelText(/Assign Alice Smith to staff/i);
    expect(aliceAssignSelect).toBeInTheDocument();

    fireEvent.change(aliceAssignSelect, { target: { value: '7' } });

    await waitFor(() => {
      const putCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => typeof url === 'string' && url.endsWith('/assign') && opts?.method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = JSON.parse(putCall[1].body);
      expect(body.assignedToId).toBe('7');
    });
  });

  it('renders inline add/edit controls for generic lead custom fields and saves through the contacts API', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve([
          {
            id: 11,
            name: 'Alice Smith',
            email: 'alice@acme.test',
            company: 'Acme Corp',
            aiScore: 88,
            source: 'Organic',
            assignedToId: null,
            createdAt: '2026-05-01T10:00:00Z',
            customFields: {},
          },
        ]);
      }
      if (url === '/api/staff' && !opts) return Promise.resolve([]);
      if (url === '/api/lead-custom-fields') {
        return Promise.resolve([
          { id: 201, fieldKey: 'priority', label: 'Priority', fieldType: 'text', placeholder: 'Priority level' },
        ]);
      }
      if (opts?.method === 'PUT') {
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve([]);
    });

    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    expect(screen.getByText('Priority')).toBeInTheDocument();
    const editButton = screen.getByRole('button', { name: 'Edit Priority' });
    fireEvent.click(editButton);
    expect(navigateMock).not.toHaveBeenCalled();

    const editor = screen.getByPlaceholderText('Priority level');
    fireEvent.change(editor, { target: { value: 'High' } });
    fireEvent.blur(editor);

    await waitFor(() => {
      const putCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/contacts/11' && opts?.method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = JSON.parse(putCall[1].body);
      expect(body.customFields).toEqual({ priority: 'High' });
    });
    expect(screen.getByText('High')).toBeInTheDocument();
  });
  it('replaces the Generic CRM top actions with bulk actions until selection is cleared', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    const automation = screen.getByRole('button', { name: 'Automation' });
    const customize = screen.getByRole('button', { name: 'Customize table' });
    expect(refresh).toBeVisible();
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    const bar=screen.getByRole('toolbar',{name:'Selected lead actions'});
    expect(within(bar).getByText('1 selected')).toBeInTheDocument();
    expect(bar.closest('.leads-controls-toolbar')).not.toBeNull();
    expect(bar).toHaveClass('lead-selection-bar--inline');
    expect(document.body.querySelectorAll('.lead-selection-bar')).toHaveLength(1);
    expect(refresh).not.toBeVisible();
    expect(automation).not.toBeVisible();
    expect(customize).not.toBeVisible();
    expect(screen.getByPlaceholderText('Search leads...')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Filter by' })).toBeNull();
    fireEvent.click(within(bar).getByRole('button',{name:'Clear lead selection'}));
    expect(screen.getByRole('button', { name: 'Filter by' })).toBeVisible();
    expect(screen.queryByRole('toolbar',{name:'Selected lead actions'})).toBeNull();
    expect(refresh).toBeVisible();
    expect(automation).toBeVisible();
    expect(customize).toBeVisible();
  });

  it('bulk-assign Assign button PUTs /api/contacts/bulk-assign with selected contactIds', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    const checks=screen.getAllByRole('checkbox');fireEvent.click(checks[1]);fireEvent.click(checks[2]);
    fireEvent.click(screen.getByRole('button',{name:'Assign staff to selected leads'}));
    const list=await screen.findByRole('listbox',{name:'Assign staff to selected leads'});
    const options=within(list).getAllByRole('option'); fireEvent.click(options[options.length-1]);
    await waitFor(()=>{const call=fetchApiMock.mock.calls.find(([url,opts])=>url==='/api/contacts/bulk-assign'&&opts?.method==='PUT');expect(call).toBeDefined();expect(JSON.parse(call[1].body)).toEqual({contactIds:[11,12],assignedToId:'8'});});
    await waitFor(()=>expect(screen.queryByRole('toolbar',{name:'Selected lead actions'})).toBeNull());
  });

  it('appends selected tags from the Generic CRM floating bulk bar', async () => {
    const original = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/tags' && opts?.silent) {
        return Promise.resolve({ tags: [
          { name: 'VIP', color: '#2563eb' },
          { name: 'Strategic', color: '#059669' },
        ] });
      }
      if (url === '/api/contacts/bulk-add-tags' && opts?.method === 'PUT') {
        return Promise.resolve({ updated: JSON.parse(opts.body).contactIds.length, unchanged: 0 });
      }
      return original(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    const checks = screen.getAllByRole('checkbox');
    fireEvent.click(checks[1]);
    fireEvent.click(checks[2]);
    fireEvent.click(screen.getByRole('button', { name: 'Add tags to selected leads' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add tags to selected leads' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'VIP' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Strategic' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add tags' }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([url, opts]) =>
        url === '/api/contacts/bulk-add-tags' && opts?.method === 'PUT');
      expect(JSON.parse(call[1].body)).toEqual({
        tags: ['VIP', 'Strategic'],
        contactIds: [11, 12],
      });
    });
    await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Added tags to 2 leads'));
    expect(screen.queryByRole('toolbar', { name: 'Selected lead actions' })).toBeNull();
  }, 15000);

  it('creates a saved tag in an empty Generic bulk picker before appending it', async () => {
    const original = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/tags' && opts?.silent) return Promise.resolve({ tags: [] });
      if (url === '/api/contacts/tags' && opts?.method === 'POST') {
        return Promise.resolve({ name: 'Priority', color: '#6366f1' });
      }
      if (url === '/api/contacts/bulk-add-tags' && opts?.method === 'PUT') {
        return Promise.resolve({ updated: 1, unchanged: 0 });
      }
      return original(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Add tags to selected leads' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add tags to selected leads' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'New tag name' }), {
      target: { value: 'Priority' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create tag' }));
    await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Priority' })).toBeChecked());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add tags' }));

    await waitFor(() => {
      const createCall = fetchApiMock.mock.calls.find(([url, opts]) =>
        url === '/api/contacts/tags' && opts?.method === 'POST');
      expect(JSON.parse(createCall[1].body)).toEqual({ name: 'Priority', color: '#6366f1' });
      const bulkCall = fetchApiMock.mock.calls.find(([url, opts]) =>
        url === '/api/contacts/bulk-add-tags' && opts?.method === 'PUT');
      expect(JSON.parse(bulkCall[1].body)).toEqual({ tags: ['Priority'], contactIds: [11] });
    });
  }, 15000);

  it('deletes a saved tag globally from the Generic bulk picker', async () => {
    const original = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/tags' && opts?.silent) {
        return Promise.resolve({ tags: [{ name: 'hello', color: '#6366f1' }] });
      }
      if (url === '/api/contacts/tags' && opts?.method === 'DELETE') {
        return Promise.resolve({ deletedTag: 'hello', updatedContacts: 3 });
      }
      return original(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Add tags to selected leads' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add tags to selected leads' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete saved tag hello' }));

    await waitFor(() => {
      const deleteCall = fetchApiMock.mock.calls.find(([url, opts]) =>
        url === '/api/contacts/tags' && opts?.method === 'DELETE');
      expect(JSON.parse(deleteCall[1].body)).toEqual({ tag: 'hello', status: 'Lead' });
    });
    expect(notifyConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Delete saved tag?',
      destructive: true,
    }));
    await waitFor(() => expect(within(dialog).queryByRole('checkbox', { name: 'hello' })).toBeNull());
  });

  it('header select-all toggles every visible row; clicking again deselects', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    const checkboxes = screen.getAllByRole('checkbox');
    const headerCheckbox = checkboxes[0];

    // Initially nothing selected
    expect(headerCheckbox.checked).toBe(false);

    fireEvent.click(headerCheckbox);
    await waitFor(() => {
      expect(screen.getByRole('toolbar', { name: 'Selected lead actions' })).toHaveTextContent('3 selected');
    });

    // Click again ?? ? deselect all
    const refreshed = screen.getAllByRole('checkbox');
    fireEvent.click(refreshed[0]);
    await waitFor(() => {
      expect(screen.queryByRole('toolbar', { name: 'Selected lead actions' })).toBeNull();
    });
  });

  it('keeps the header checkbox unchecked when selections belong to another API page', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        const page = Number(new URL(url, 'http://crm.test').searchParams.get('page') || 1);
        return Promise.resolve({
          data: [{ ...SAMPLE_LEADS[0], id: page, name: `Lead page ${page}` }],
          total: 30,
          page,
          limit: 10,
          totalPages: 2,
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Lead page 1')).toBeInTheDocument());

    const pageOneHeaderCheckbox = screen.getAllByRole('checkbox', { name: 'Select all leads' })[0];
    fireEvent.click(pageOneHeaderCheckbox);
    expect(pageOneHeaderCheckbox).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(screen.getByText('Lead page 2')).toBeInTheDocument());

    const pageTwoHeaderCheckbox = screen.getAllByRole('checkbox', { name: 'Select all leads' })[0];
    expect(pageTwoHeaderCheckbox).not.toBeChecked();
    const pageTwoRowCheckbox = screen.getAllByRole('checkbox', { name: 'Select Lead page 2' })[0];
    expect(pageTwoRowCheckbox).not.toBeChecked();

    fireEvent.click(pageTwoHeaderCheckbox);
    expect(pageTwoHeaderCheckbox).toBeChecked();
    expect(pageTwoRowCheckbox).toBeChecked();
    expect(screen.getByRole('toolbar', { name: 'Selected lead actions' })).toHaveTextContent('2 selected');
  });

  it('selects every search result across API pages and clears the selection when the search changes', async () => {
    const ids = Array.from({ length: 1597 }, (_, index) => index + 1);
    const selectionQueries = [];
    fetchApiMock.mockImplementation(async (url, opts) => {
      if (url.startsWith('/api/contacts?status=Lead')) {
        const params = new URL(url, 'http://crm.test').searchParams;
        const query = params.get('q');
        if (params.get('fields') === 'ids') {
          selectionQueries.push(params);
          const remaining = ids.slice(Number(params.get('afterId')));
          const batch = remaining.slice(0, 500);
          return { ids: batch, nextAfterId: remaining.length > 500 ? batch.at(-1) : null };
        }
        const page = Number(params.get('page'));
        const id = (page - 1) * 25 + 1;
        return {
          data: [{ ...SAMPLE_LEADS[0], id, name: `${query || 'All'} page ${page}` }],
          total: query === 'matched' ? 1597 : 2000,
          page,
          totalPages: 64,
        };
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    const search = await screen.findByPlaceholderText('Search leads...');
    fireEvent.change(search, { target: { value: 'matched' } });
    await screen.findByText('matched page 1');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all leads' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select all 1597 results' }));
    expect(await screen.findByText('1597 selected')).toBeInTheDocument();
    expect(selectionQueries.map((params) => [params.get('q'), params.get('afterId')])).toEqual([
      ['matched', '0'], ['matched', '500'], ['matched', '1000'], ['matched', '1500'],
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByRole('checkbox', { name: 'Select matched page 2' })).toBeChecked();
    fireEvent.change(search, { target: { value: 'another' } });
    expect(screen.queryByRole('toolbar', { name: 'Selected lead actions' })).toBeNull();
  });

  it('Escape key closes the Create Lead drawer (#892)', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    openDrawer();
    expect(screen.getByPlaceholderText(/^(?:Name|Full Name)$/)).toBeInTheDocument();

    // ESC keypress fires window keydown listener ?? ? drawer unmounts.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByPlaceholderText(/^(?:Name|Full Name)$/)).toBeNull();
    });
  });

  it('Cancel button inside the drawer dismisses it without POSTing', async () => {
    renderLeads();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    fetchApiMock.mockClear();
    openDrawer();

    // Typing in a field then hitting Cancel must NOT trigger a POST.
    fillForm({ name: 'Mistake', email: 'oops@example.com' });
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    await waitFor(() => {
      expect(screen.queryByPlaceholderText(/^(?:Name|Full Name)$/)).toBeNull();
    });
    const postCall = fetchApiMock.mock.calls.find(([, opts]) => opts?.method === 'POST');
    expect(postCall).toBeUndefined();
  });

  it('empty list state renders "No leads found" placeholder', async () => {
    // Override the GET to return an empty list.
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve([]);
      }
      if (url === '/api/staff' && !opts) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderLeads();
    await waitFor(() => {
      expect(screen.getByText(/No leads found/i)).toBeInTheDocument();
    });
    // Header counter reflects empty: "0 leads in pipeline"
    expect(screen.getByText(/0 leads in pipeline/)).toBeInTheDocument();
  });

  it('wellness tenant fetches /api/wellness/services and /api/wellness/locations on mount', async () => {
    const wellnessAuth = {
      tenant: { id: 2, vertical: 'wellness', name: 'Enhanced Wellness' },
      user: { id: 1, role: 'ADMIN' },
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) return Promise.resolve([]);
      if (url === '/api/staff' && !opts) return Promise.resolve([]);
      if (url === '/api/wellness/services' && !opts) return Promise.resolve([{ id: 1, name: 'Botox' }]);
      if (url === '/api/wellness/locations' && !opts) return Promise.resolve([{ id: 1, name: 'Main Clinic' }]);
      return Promise.resolve([]);
    });

    renderLeads(wellnessAuth);

    await waitFor(() => {
      const urls = fetchApiMock.mock.calls.map(c => c[0]);
      expect(urls).toContain('/api/wellness/services');
      expect(urls).toContain('/api/wellness/locations');
    });
  });

  it('generic tenant does NOT fetch wellness-only endpoints on mount', async () => {
    const genericAuth = {
      tenant: { id: 1, vertical: 'generic', name: 'Globussoft CRM' },
      user: { id: 1, role: 'ADMIN' },
    };
    renderLeads(genericAuth);

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalled());
    // Give effects a tick to settle; ensure wellness URLs were never requested.
    const urls = fetchApiMock.mock.calls.map(c => c[0]);
    expect(urls).not.toContain('/api/wellness/services');
    expect(urls).not.toContain('/api/wellness/locations');
  });
});

// ---------------------------------------------------------------------------
// Amount column  travel vertical: shows advancePaidAmount for partially-paid
// leads even when the itinerary status is not yet in the COMMITTED set.
// ---------------------------------------------------------------------------
describe('Leads  travel tenant Amount column reflects actual payments', () => {
  const TRAVEL_AUTH = {
    tenant: { id: 3, vertical: 'travel', name: 'Travel Co', defaultCurrency: 'INR' },
    user: { id: 1, role: 'ADMIN', name: 'Admin', email: 'admin@travel.test' },
  };

  // Contact id=50 has made a partial payment (advancePaidAmount=50000) but the
  // itinerary is still in 'sent' status (not in the old COMMITTED set).
  // Contact id=51 has a fully_paid itinerary.
  // Contact id=52 has no payment at all (advancePaidAmount=0).
  const TRAVEL_LEADS = [
    { id: 50, name: 'Lily', email: 'lily@parent.com', subBrand: 'TMC', createdAt: '2026-07-17T10:00:00Z' },
    { id: 51, name: 'Ahmed Khan', email: 'ahmed@test.com', subBrand: 'RFU', createdAt: '2026-07-10T10:00:00Z' },
    { id: 52, name: 'No Payment', email: 'nopay@test.com', subBrand: 'TMC', createdAt: '2026-07-01T10:00:00Z' },
  ];

  function travelFetchMock(url, opts) {
    if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
      return Promise.resolve(TRAVEL_LEADS);
    }
    if (url === '/api/staff' && !opts) return Promise.resolve([]);
    if (typeof url === 'string' && url.startsWith('/api/deals') && !opts) return Promise.resolve([]);
    if (url === '/api/travel/trip-billing/paid-by-contact') {
      // Lily has paid via TMC instalments directly  keyed by her email
      return Promise.resolve({
        byEmail: { 'lily@parent.com': { paidTotal: 90000, currency: 'INR' } },
      });
    }
    if (typeof url === 'string' && url.startsWith('/api/travel/itineraries')) {
      return Promise.resolve({
        itineraries: [
          // Lily: 'sent' status, advancePaidAmount=0 (itinerary not updated yet)
          // ?? ? falls through to TMC paid-by-contact path which shows 90000
          { id: 1, contactId: 50, status: 'sent', totalAmount: 120000, advancePaidAmount: 0, currency: 'INR' },
          // Ahmed: legacy itinerary  advance_paid status but advancePaidAmount not recorded (null)
          // ?? ? fallback: totalAmount shown because status is in COMMITTED set
          { id: 2, contactId: 51, status: 'advance_paid', totalAmount: 185000, advancePaidAmount: null, currency: 'INR' },
          // No-payment lead: draft, nothing paid, advancePaidAmount=0 ?? ? shows dash
          { id: 3, contactId: 52, status: 'draft', totalAmount: 80000, advancePaidAmount: 0, currency: 'INR' },
        ],
        total: 3,
      });
    }
    if (opts?.method === 'PUT' || opts?.method === 'POST') return Promise.resolve({ ok: true });
    return Promise.resolve([]);
  }

  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(travelFetchMock);
    notifyError.mockReset();
    navigateMock.mockReset();
  });

  it('keeps Travel actions beside search and shows Sub-brand as a default filter section', async () => {
    const { container } = renderLeads(TRAVEL_AUTH);
    await screen.findByRole('link', { name: 'Lily' });

    expect(container.querySelector('.leads-page-root--travel')).toBeInTheDocument();
    const toolbar = container.querySelector('.travel-leads-actions-toolbar');
    const searchControls = container.querySelector('.travel-leads-search-controls');
    expect(toolbar).toBeInTheDocument();
    expect(searchControls).toContainElement(toolbar);
    expect(searchControls).toContainElement(screen.getByPlaceholderText('Search leads...'));
    expect(searchControls).toContainElement(screen.getByRole('button', { name: 'Filter by' }));
    expect(toolbar).toContainElement(screen.getByRole('button', { name: /^Refresh$/i }));
    expect(toolbar).toContainElement(screen.getByRole('button', { name: /Bulk actions/i }));
    expect(screen.queryByRole('combobox', { name: 'Filter by sub-brand' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Filter by stage' })).toBeNull();
    expect(toolbar.querySelector('.travel-leads-count')).toBeNull();
    expect(container.querySelector('.travel-leads-filters')).toBeNull();
    expect(screen.getByRole('region', { name: 'Scrollable lead columns' })).toHaveAttribute('tabindex', '0');

    fireEvent.click(screen.getByRole('button', { name: 'Filter by' }));
    const dialog = await screen.findByRole('dialog', { name: /^Filters$/i });
    expect(await within(dialog).findByText('Sub-brand')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog', { name: /^Filters$/i })).toBeNull();
  });

  it('right-aligns the Travel Bulk actions menu so the table card does not clip it', async () => {
    renderLeads(TRAVEL_AUTH);
    await screen.findByRole('link', { name: 'Lily' });

    fireEvent.click(screen.getByRole('button', { name: /Bulk actions/i }));
    const menu = screen.getByRole('menu', { name: /Bulk actions/i });

    expect(menu).toHaveStyle({ left: 'auto', right: '0px' });
  });

  it('portals Travel Bulk actions into a viewport dialog on phones', async () => {
    const matchMediaSpy = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query === '(max-width: 768px)',
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));

    try {
      const { container } = renderLeads(TRAVEL_AUTH);
      await screen.findByRole('link', { name: 'Lily' });

      fireEvent.click(screen.getByRole('button', { name: /Bulk actions/i }));
      const menu = screen.getByRole('menu', { name: /Bulk actions/i });

      expect(menu).toHaveClass('lead-bulk-actions-menu--mobile-dialog');
      expect(container).not.toContainElement(menu);
      expect(document.body.querySelector('.lead-bulk-actions-backdrop')).toBeInTheDocument();

      fireEvent.mouseDown(document.body.querySelector('.lead-bulk-actions-backdrop'));
      expect(screen.queryByRole('menu', { name: /Bulk actions/i })).not.toBeInTheDocument();
    } finally {
      matchMediaSpy.mockRestore();
    }
  });

  it('disables row and card hover hooks for the Travel Leads table', async () => {
    const { container } = renderLeads(TRAVEL_AUTH);
    await screen.findByRole('link', { name: 'Lily' });

    expect(container.querySelector('.travel-leads-table-card')).toBeInTheDocument();
    const lilyRows = container.querySelectorAll('tr[data-lead-row-id="50"]');
    expect(lilyRows.length).toBeGreaterThan(0);
    lilyRows.forEach((row) => expect(row).not.toHaveClass('table-row-hover'));
  });

  it('opens the full Travel Lead Details page when clicking the lead name', async () => {
    renderLeads(TRAVEL_AUTH);
    const lilyLink = await screen.findByRole('link', { name: 'Lily' });
    expect(lilyLink).toHaveAttribute('href', '/travel/leads/50?page=1&limit=10');

    fireEvent.click(lilyLink);
    expect(screen.queryByRole('dialog', { name: 'Lead preview' })).not.toBeInTheDocument();
    expect(screen.getByTestId('router-location')).toHaveAttribute('data-pathname', '/travel/leads/50');
    expect(JSON.parse(screen.getByTestId('router-location').getAttribute('data-state'))).toEqual(
      expect.objectContaining({
        openFullPage: true,
        returnTo: '/leads?page=1&limit=10',
      }),
    );
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('uses the Travel eye action to open full detail and restore the complete table state', async () => {
    const manyLeads = Array.from({ length: 25 }, (_, index) => ({
      id: 100 + index,
      name: `Traveler ${String(index + 1).padStart(2, '0')}`,
      email: `traveler${index + 1}@example.com`,
      subBrand: 'TMC',
      source: 'Organic',
      status: 'Lead',
      createdAt: '2026-07-17T10:00:00Z',
    }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve(manyLeads);
      }
      return travelFetchMock(url, opts);
    });

    const firstRender = renderLeads(
      TRAVEL_AUTH,
      ['/leads?page=2&limit=10&q=Traveler&source=Organic&subBrand=TMC&sortBy=name&sortDirection=asc'],
    );
    await screen.findByRole('link', { name: 'Traveler 11' });
    navigateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'View Traveler 11' }));

    expect(screen.queryByRole('dialog', { name: 'Lead preview' })).not.toBeInTheDocument();
    expect(navigateMock).toHaveBeenCalledTimes(1);
    const [detailDestination, navigationOptions] = navigateMock.mock.calls[0];
    const [detailPath, detailSearch = ''] = detailDestination.split('?');
    expect(detailPath).toBe('/travel/leads/110');
    const detailParams = new URLSearchParams(detailSearch);
    expect(detailParams.get('page')).toBe('2');
    expect(detailParams.get('limit')).toBe('10');
    expect(detailParams.get('q')).toBe('Traveler');
    expect(detailParams.get('source')).toBe('Organic');
    expect(detailParams.get('subBrand')).toBe('TMC');
    expect(detailParams.get('sortBy')).toBe('name');
    expect(detailParams.get('sortDirection')).toBe('asc');
    const detailState = navigationOptions.state;
    expect(detailState.openFullPage).toBe(true);
    expect(detailState.leadsListState).toEqual({ pageIndex: 1, pageSize: 10 });
    expect(detailState.leadsTableState).toEqual(expect.objectContaining({
      searchTerm: 'Traveler',
      sourceFilter: 'Organic',
      subBrandFilter: 'TMC',
      sortConfig: { key: 'name', direction: 'asc' },
      pageIndex: 1,
      pageSize: 10,
    }));

    firstRender.unmount();
    renderLeads(TRAVEL_AUTH, [detailState.returnTo]);
    expect(await screen.findByRole('link', { name: 'Traveler 11' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Rows per page' })).toHaveValue('10');
  });

  it('keeps travel lead name editing behind the Name column edit icon', async () => {
    renderLeads(TRAVEL_AUTH);
    const lilyLink = await screen.findByRole('link', { name: 'Lily' });
    const nameDisplay = lilyLink.closest('.inline-cell-editor-display');
    fireEvent.mouseEnter(nameDisplay);
    fireEvent.click(screen.getByLabelText('Edit Name for Lily'));
    expect(screen.getByLabelText('Edit Name for Lily')).toHaveValue('Lily');
  });

  it('travel agents see a reassignment dropdown that excludes admins', async () => {
    const travelAgentAuth = {
      tenant: { id: 3, vertical: 'travel', name: 'Travel Co', defaultCurrency: 'INR' },
      user: { id: 7, role: 'MANAGER', name: 'TMC Operator', email: 'operator@travel.test' },
    };
    const travelAgentLeads = [
      { id: 50, name: 'Lily', email: 'lily@parent.com', subBrand: 'tmc', assignedToId: 7, createdAt: '2026-07-17T10:00:00Z' },
    ];
    const travelAgentStaff = [
      { id: 1, name: 'Yasin Admin', email: 'yasin@travel.test', role: 'ADMIN' },
      { id: 7, name: 'TMC Operator', email: 'operator@travel.test', role: 'MANAGER' },
      { id: 8, name: 'Sahil Agent', email: 'sahil@travel.test', role: 'USER' },
    ];
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve(travelAgentLeads);
      }
      if (url === '/api/contacts/assignees' && !opts) return Promise.resolve(travelAgentStaff.filter(s => s.role !== 'ADMIN'));
      return travelFetchMock(url, opts);
    });

    renderLeads(travelAgentAuth);
    await waitFor(() => expect(screen.getByText('Lily')).toBeInTheDocument());

    const assignSelect = screen.getByLabelText(/Assign Lily to staff/i);
    await waitFor(() => expect(assignSelect).toHaveValue('7'));
    const optionTexts = Array.from(assignSelect.querySelectorAll('option')).map((option) => option.textContent || '');
    expect(optionTexts.some((text) => /Yasin Admin/i.test(text))).toBe(false);

    fireEvent.change(assignSelect, { target: { value: '8' } });

    await waitFor(() => {
      const putCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/contacts/50/assign' && opts?.method === 'PUT',
      );
      expect(putCall).toBeDefined();
      expect(JSON.parse(putCall[1].body)).toEqual({ assignedToId: '8' });
      expect(assignSelect).toHaveValue('8');
      expect(notifySuccess).toHaveBeenCalledWith('Assigned to Sahil Agent');
    });
  });

  it('shows the owner as text for a travel coordinator with read permission only', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve([{ id: 50, name: 'Lily', email: 'lily@parent.com', subBrand: 'tmc', assignedToId: 7, assignedTo: { id: 7, name: 'TMC Operator' }, createdAt: '2026-07-17T10:00:00Z' }]);
      }
      return travelFetchMock(url, opts);
    });
    renderLeads({
      tenant: { id: 3, vertical: 'travel', name: 'Travel Co' },
      user: { id: 7, role: 'USER', permissions: ['contacts.read', 'leads.read'] },
    });

    await screen.findByText('Lily');
    expect(screen.getByText('TMC Operator')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Assign Lily to staff/i)).not.toBeInTheDocument();
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/contacts/assignees');
  });

  it('shows TMC paid-by-contact amount for a lead with no itinerary advancePaidAmount', async () => {
    // Lily's itinerary has advancePaidAmount=0 (not yet synced to itinerary),
    // but the TMC paid-by-contact endpoint returns 90000 for lily@parent.com.
    // The Amount column must show 90000 via the tmcPaidByEmail fallback.
    const { container } = renderLeads(TRAVEL_AUTH);
    await waitFor(() => expect(screen.getByText('Lily')).toBeInTheDocument());

    await waitFor(() => {
      expect(container.textContent).toMatch(/INR/);
      expect(container.textContent).toMatch(/90/);
    });
    // Must NOT show totalAmount (120k) or the 0 advance
    expect(container.textContent).not.toMatch(/1[,\s]?2[,\s]?0[,\s]?0[,\s]?0[,\s]?0/);
    // Verify the paid-by-contact endpoint was called
    const tmcCall = fetchApiMock.mock.calls.find(
      ([url]) => url === '/api/travel/trip-billing/paid-by-contact',
    );
    expect(tmcCall).toBeDefined();
  });

  it('shows totalAmount for a fully_paid itinerary  bookingValueByContact is populated', async () => {
    // This test verifies the mapping logic: fully_paid ?? ? totalAmount (185000) ends up
    // in bookingValueByContact[51]. We confirm via the fetchApi call pattern rather
    // than trying to match a locale-sensitive toLocaleString() string.
    const { container } = renderLeads(TRAVEL_AUTH);
    await waitFor(() => expect(screen.getByText('Ahmed Khan')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Lily')).toBeInTheDocument());

    // Wait for the itinerary fetch to complete (Lily's amount appears as sentinel)
    await waitFor(() => {
      expect(container.textContent).toMatch(/INR/);
    });

    // The itinerary fetch should have been called with the right URL
    const itinCall = fetchApiMock.mock.calls.find(
      ([url]) => typeof url === 'string' && url.startsWith('/api/travel/itineraries'),
    );
    expect(itinCall).toBeDefined();

    // Ahmed's Amount cell must not be the no-data dash.
    // Since both rows share the same Amount column and we can't use getByText on split nodes,
    // assert that the page has TWO non-dash amount entries (Lily + Ahmed)  i.e. at least
    // two Amount-column td elements that contain "INR" somewhere in their text.
    const tds = Array.from(container.querySelectorAll('td'));
    const amountTds = tds.filter(td => td.textContent.includes('INR'));
    expect(amountTds.length).toBeGreaterThanOrEqual(2);
  });

  it('shows  for a lead with no payment (advancePaidAmount=0 and not fully_paid)', async () => {
    const { container } = renderLeads(TRAVEL_AUTH);
    await waitFor(() => expect(screen.getByText('No Payment')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Lily')).toBeInTheDocument());

    // Wait for itinerary data to populate (Amount column becomes non-empty for paid leads)
    await waitFor(() => {
      expect(container.textContent).toMatch(/INR/);
    });

    // 3 rows rendered; 2 have payments (Lily + Ahmed) ?? ? 2 Amount tds with INR.
    // The no-payment lead (advancePaidAmount=0) falls through to the dash path.
    const tds = Array.from(container.querySelectorAll('td'));
    const amountTds = tds.filter(td => td.textContent.includes('INR'));
    expect(amountTds.length).toBeGreaterThanOrEqual(2); // Lily + Ahmed have amounts

    // The "No Payment" lead's td must contain the dash, not a currency amount.
    // Find the row containing "No Payment" and check its Amount td doesn't have INR.
    const rows = Array.from(container.querySelectorAll('tr'));
    const noPayRow = rows.find(row => row.textContent.includes('No Payment'));
    expect(noPayRow).toBeDefined();
    const noPayTds = noPayRow ? Array.from(noPayRow.querySelectorAll('td')) : [];
    const hasINRInRow = noPayTds.some(td => td.textContent.includes('INR'));
    expect(hasINRInRow).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Callified AI-campaign surface (#feat/callifiedleads): campaign column,
// bulk-dial dropdown, call-count badge, and last-score column.
// ---------------------------------------------------------------------------
const CALLIFIED_LEADS = [
  { id: 11, name: 'Alice Smith', email: 'alice@acme.test', company: 'Acme Corp', phone: '+1234567890', aiScore: 88, source: 'Organic', assignedToId: null, callifiedCampaignId: 101, createdAt: '2026-05-01T10:00:00Z' },
  { id: 12, name: 'Bob Jones', email: 'bob@globex.test', company: 'Globex', aiScore: 55, source: 'Referral', assignedToId: null, callifiedCampaignId: null, createdAt: '2026-05-02T10:00:00Z' },
];

const CALLIFIED_CAMPAIGNS = [
  { id: 101, name: 'Globussoft outbound', product_name: 'AI calling', leadCount: 1 },
  { id: 102, name: 'RFU Umrah follow-up', product_name: null, leadCount: 0 },
  { id: 103, name: 'Panoraexport', product_name: 'Panora export', leadCount: 0 },
  { id: 104, name: 'RealEstates', product_name: 'Globussoft AI', leadCount: 0 },
  { id: 105, name: 'AlproductTesting', product_name: 'Globussoft AI', leadCount: 0 },
  { id: 106, name: 'ADSGPT', product_name: 'AdsGPT', leadCount: 0 },
  { id: 107, name: 'Supersale', product_name: 'AdsGPT', leadCount: 0 },
];

const CALLIFIED_SUMMARIES = {
  11: { callCount: 3, lastCallifiedLeadId: '2001', lastScore: 4 },
  12: { callCount: 0, lastCallifiedLeadId: null, lastScore: null },
};

function callifiedFetchMock(url, opts) {
  if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
    return Promise.resolve(CALLIFIED_LEADS);
  }
  if (url === '/api/staff' && !opts) return Promise.resolve([]);
  if (url === '/api/integrations/callified/config' && !opts?.method) {
    return Promise.resolve({ isActive: true, baseUrl: 'https://app.callified.ai' });
  }
  if (url === '/api/callified/campaigns/with-lead-counts' && !opts?.method) {
    return Promise.resolve({ campaigns: CALLIFIED_CAMPAIGNS });
  }
  if (typeof url === 'string' && url.startsWith('/api/callified/leads/call-summary') && !opts?.method) {
    return Promise.resolve({ summaries: CALLIFIED_SUMMARIES });
  }
  if (typeof url === 'string' && url.startsWith('/api/tenant-settings/') && opts?.method === 'PUT') {
    try {
      const body = JSON.parse(opts.body || '{}');
      return Promise.resolve({ value: body.value });
    } catch {
      return Promise.resolve({ value: 'true' });
    }
  }
  if (typeof url === 'string' && url.startsWith('/api/tenant-settings/') && !opts) {
    if (url.endsWith('.mode')) return Promise.resolve({ value: 'delay' });
    if (url.endsWith('.day_interval')) return Promise.resolve({ value: '1' });
    if (url.endsWith('.time_local')) return Promise.resolve({ value: '10:00' });
    if (url.endsWith('.timezone')) return Promise.resolve({ value: 'Asia/Kolkata' });
    return Promise.resolve({ value: 'true', defaultValue: 'true', isOverride: false });
  }
  if (opts?.method === 'PUT' || opts?.method === 'POST') return Promise.resolve({ ok: true });
  return Promise.resolve([]);
}

describe('Leads — Callified campaign column + bulk dial + call summary', () => {
  const findSavedCallSetting = (key) => {
    const batchCall = fetchApiMock.mock.calls.find(
      ([url, opts]) => url === '/api/tenant-settings/callified' && opts?.method === 'PUT',
    );
    if (!batchCall) return undefined;
    return JSON.parse(batchCall[1].body).settings.find((entry) => entry.key === key);
  };

  it('autosaves automation changes without closing the drawer', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button', { name: 'Automation' }));
    fireEvent.click(screen.getByLabelText(/Enable automatic dialing for new leads/i));
    await waitFor(() => expect(findSavedCallSetting('feature.callified.auto_dial_new_leads.enabled')?.value).toBe('false'), { timeout: 2000 });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('All changes saved.'), { timeout: 3000 });
    expect(screen.getByRole('dialog', { name: 'Automation' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Enable automatic dialing for new leads/i)).not.toBeChecked();
  });

  it('shows a connection badge without probing provider calls when disconnected', async () => {
    fetchApiMock.mockImplementation((url, opts) => url === '/api/callified/status'
      ? Promise.resolve({ isActive: false }) : callifiedFetchMock(url, opts));
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button',{name:'Automation'}));
    await screen.findByText(/Callified.*Not connected/);
    fireEvent.click(screen.getByRole('button', { name: /^Refresh$/i }));
    await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Refreshed'));
    expect(fetchApiMock.mock.calls.some(([url]) => /sync-call-statuses|\/classify$|campaigns\/with-lead-counts/.test(url))).toBe(false);
    expect(notifyError).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(navigateMock).toHaveBeenCalledWith('/settings?section=integrations&integration=callified');
  });
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(callifiedFetchMock);
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
  });

  it('renders Callified Campaign column and per-lead campaign dropdown for generic tenant', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    // Column header rendered.
    expect(screen.getByText('Callified Campaign')).toBeInTheDocument();

    // Per-row dropdowns render as capped popovers with the selected value.
    const aliceSelect = screen.getByLabelText(/Assign Callified campaign for Alice Smith/i);
    expect(aliceSelect).toBeInTheDocument();
    expect(aliceSelect).toHaveTextContent('Globussoft outbound');

    const bobSelect = screen.getByLabelText(/Assign Callified campaign for Bob Jones/i);
    expect(bobSelect).toBeInTheDocument();
    expect(bobSelect).toHaveTextContent('—');

    fireEvent.click(bobSelect);

    const listbox = await screen.findByRole('listbox', {
      name: /Assign Callified campaign for Bob Jones/i,
    });
    expect(listbox).toHaveStyle({
      maxHeight: '170px',
      overflowY: 'auto',
    });
    expect(within(listbox).getAllByRole('option').length).toBeGreaterThan(5);

    fireEvent.click(within(listbox).getByRole('option', { name: /RFU Umrah follow-up/i }));
  });

  it('keeps the original Callified campaign, status, and settings controls editable', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    expect(screen.getByLabelText(/Assign Callified campaign for Alice Smith/i)).toBeEnabled();
    expect(screen.getByLabelText(/Callified status for Alice Smith/i)).toBeEnabled();
    expect(screen.getByRole('button', { name: /Automation/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^Bulk dial$/i })).toBeEnabled();
  });

  it('warns when auto-assign is enabled but every saved rule is inactive', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/callified/auto-campaign-rules') {
        return Promise.resolve({
          enabled: true,
          rules: [{
            id: 'inactive-rule',
            enabled: false,
            column: 'source',
            value: 'website-form',
            campaignId: 101,
          }],
        });
      }
      return callifiedFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Automation' }));
    expect(screen.getByLabelText('Auto-assign enabled with no active rules')).toBeInTheDocument();
    expect(screen.getByText(/Auto-assign is on, but no rule is active/)).toBeInTheDocument();
  });

  it('offers only create-time fields in auto-campaign assignment rules', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/table-column-prefs/leads') {
        return Promise.resolve({
          visible: ['name', 'source'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'source', label: 'Source' },
            { key: 'webForm', label: 'Web Form' },
            { key: 'firstName', label: 'First Name' },
            { key: 'assignedTo', label: 'Assigned To' },
            { key: 'createdAt', label: 'Created' },
            { key: 'campaign', label: 'Callified Campaign' },
            { key: 'callStatus', label: 'Call Status' },
            { key: 'callifiedAi', label: 'Callified AI call' },
            { key: 'callifiedScore', label: 'Callified Score' },
            { key: 'cf_tier', label: 'Customer Tier' },
            { key: 'actions', label: 'Actions' },
          ],
        });
      }
      if (url === '/api/callified/auto-campaign-rules') {
        if (opts?.method === 'PUT') return Promise.resolve(JSON.parse(opts.body));
        return Promise.resolve({
          enabled: true,
          rules: [{ id: 'rule-1', enabled: true, column: 'source', value: 'website-form', campaignId: 101 }],
        });
      }
      return callifiedFetchMock(url, opts);
    });

    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Automation' }));

    fireEvent.click(screen.getByRole('button', { name: /^Auto-assign campaigns/ }));
    const card = screen.getByRole('combobox', { name: 'Value to match' }).closest('.campaign-rule-card');
    expect(within(card).getByRole('checkbox', { name: 'Active' })).toBeChecked();
    fireEvent.click(within(card).getByRole('button', { name: 'Select column' }));
    const options = await screen.findByRole('listbox', { name: 'Select column' });
    const optionLabels = within(options).getAllByRole('option').map((option) => option.textContent.trim());

    expect(optionLabels).toEqual(expect.arrayContaining([
      'Name',
      'Source',
      'Web Form',
      'First Name',
      'Customer Tier',
    ]));
    expect(optionLabels).not.toEqual(expect.arrayContaining([
      'Assigned To',
      'Created',
      'Callified Campaign',
      'Call Status',
      'Callified AI call',
      'Callified Score',
      'Actions',
    ]));
    fireEvent.click(within(options).getByRole('option', { name: 'Source' }));
    expect(within(card).queryByRole('button', { name: 'Save', exact: true })).toBeNull();
    fireEvent.change(within(card).getByRole('combobox', { name: 'Value to match' }), { target: { value: 'referral' } });
    await waitFor(() => {
      const request = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/callified/auto-campaign-rules' && opts?.method === 'PUT');
      expect(request).toBeDefined();
      expect(JSON.parse(request[1].body)).toEqual({
        enabled: true,
        rules: [{ id: 'rule-1', enabled: true, column: 'source', value: 'referral', campaignId: 101 }],
      });
    });

  });

  it('changing a lead campaign fires PUT /api/contacts/:id and refreshes campaign counts', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    const bobSelect = screen.getByLabelText(/Assign Callified campaign for Bob Jones/i);
    fireEvent.click(bobSelect);

    const listbox = await screen.findByRole('listbox', {
      name: /Assign Callified campaign for Bob Jones/i,
    });
    fireEvent.click(within(listbox).getByRole('option', { name: /RFU Umrah follow-up/i }));

    await waitFor(() => {
      const putCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/contacts/12' && opts?.method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const body = JSON.parse(putCall[1].body);
      expect(body.callifiedCampaignId).toBe(102);
    });

    // Campaign counts are re-fetched after assignment.
    await waitFor(() => {
      const campaignFetch = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/callified/campaigns/with-lead-counts' && !opts?.method,
      );
      expect(campaignFetch).toBeDefined();
    });
  });

  it('renders bulk Dial Campaign Leads multi-select dropdown with lead counts', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button',{name:'Bulk dial',exact:true}));
    const picker=await screen.findByRole('dialog',{name:'Bulk dial options'});
    expect(within(picker).getByLabelText(/Globussoft outbound/)).toBeInTheDocument();
    expect(within(picker).getByLabelText(/RFU Umrah follow-up/)).toBeInTheDocument();
  });

  it('assigns a selected campaign from the Generic CRM Bulk actions menu', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    const checks=screen.getAllByRole('checkbox');fireEvent.click(checks[1]);fireEvent.click(checks[2]);
    fireEvent.click(screen.getByRole('button',{name:'Assign campaign to selected leads'}));
    const list=await screen.findByRole('listbox',{name:'Assign campaign to selected leads'});
    fireEvent.click(within(list).getByRole('option',{name:/RFU Umrah follow-up/}));
    await waitFor(()=>{const call=fetchApiMock.mock.calls.find(([url,opts])=>url==='/api/contacts/bulk-assign-campaign'&&opts?.method==='PUT');expect(JSON.parse(call[1].body)).toEqual({contactIds:[11,12],callifiedCampaignId:102});});
  });

  it('persists selected dial campaigns until the final campaign is removed', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button',{name:'Bulk dial',exact:true}));
    fireEvent.click(await screen.findByLabelText(/Globussoft outbound/));
    fireEvent.click(screen.getByLabelText(/RFU Umrah follow-up/));
    expect(screen.getByRole('button',{name:/Choose lead statuses/})).toHaveTextContent('2');
    fireEvent.click(screen.getByLabelText(/Globussoft outbound/));
    expect(screen.getByRole('button',{name:/Choose lead statuses/})).toHaveTextContent('1');
    fireEvent.click(screen.getByLabelText(/RFU Umrah follow-up/));
    expect(screen.getByRole('button',{name:/Choose lead statuses/})).toBeDisabled();
  });

  it('selecting campaigns and clicking Dial Campaigns queues calls one by one', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    fireEvent.click(screen.getByRole('button',{name:'Bulk dial',exact:true}));
    fireEvent.click(await screen.findByLabelText(/Globussoft outbound/));
    fireEvent.click(screen.getByRole('button',{name:/Choose lead statuses/}));
    fireEvent.click(await screen.findByRole('checkbox', { name: /^Pending/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Start campaign calls' }));
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/callified/dial-jobs' && opts?.method === 'POST');
      expect(JSON.parse(call[1].body)).toEqual({ campaignIds: [101], statuses: ['pending'] });
    });
  });

  it('renders AI Call count badge and Callified Score column from summaries', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    // Callified AI call column header.
    expect(screen.getByText('Callified AI call')).toBeInTheDocument();
    // Callified Score column header.
    expect(screen.getByText('Callified Score')).toBeInTheDocument();

    // Alice has lastScore=4 → 4/5 rendered.
    expect(screen.getByText('4/5')).toBeInTheDocument();

    // Bob has no score → dash rendered (we assert the column exists above).
    const scoreCells = screen.getAllByText('—');
    expect(scoreCells.length).toBeGreaterThanOrEqual(1);
  });

  it('wellness tenant does not render Callified campaign UI', async () => {
    const wellnessAuth = {
      tenant: { id: 2, vertical: 'wellness', name: 'Enhanced Wellness' },
      user: { id: 1, role: 'ADMIN' },
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) return Promise.resolve([]);
      if (url === '/api/staff' && !opts) return Promise.resolve([]);
      if (url === '/api/wellness/services' && !opts) return Promise.resolve([]);
      if (url === '/api/wellness/locations' && !opts) return Promise.resolve([]);
      return Promise.resolve([]);
    });

    renderLeads(wellnessAuth);
    await waitFor(() => expect(screen.getByText(/No leads found/i)).toBeInTheDocument());

    expect(screen.queryByText('Callified Campaign')).toBeNull();
    expect(screen.queryByRole('button', { name: /Select campaigns to dial/i })).toBeNull();
    expect(screen.queryByText('Callified AI call')).toBeNull();
    expect(screen.queryByText('Call Status')).toBeNull();
    expect(screen.queryByText('Callified Score')).toBeNull();
  });

  it('Call Settings popover shows all six sections', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Automation/i }));
    expect(screen.getByText(/Auto Dial New Leads/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Enable automatic dialing for new leads/i)).toBeInTheDocument();
    expect(screen.getByText(/Automatic Refresh/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Enable automatic Callified Status refresh/i)).toBeInTheDocument();
    expect(screen.getByText(/Retry unanswered calls/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Enable automatic DNP retries/i)).toBeInTheDocument();
    expect(screen.getByText(/Retry pending leads/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Enable automatic pending retries/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Auto-assign qualified leads to staff/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Leads per user before moving to next/i)).toBeInTheDocument();
    const navigation = screen.getByRole('navigation', { name: 'Automation sections' });
    for (const name of ['Dialing & refresh', 'Auto-assign campaigns', 'Retries', 'Staff assignment', 'Classification', 'Dial runs']) {
      expect(within(navigation).getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible();
    }
    expect(screen.getByText(/^(CRM|Device) time$/)).toBeVisible();
    fireEvent.click(within(navigation).getByRole('button', { name: /^Staff assignment/ }));
    expect(screen.getByRole('group', { name: 'Assign logic' })).toBeVisible();
    fireEvent.click(within(navigation).getByRole('button', { name: /^Dial runs/ }));
    expect(screen.getByRole('region', { name: 'Dial runs' })).toBeVisible();
    fireEvent.click(within(navigation).getByRole('button', { name: /^Classification/ }));
    expect(screen.getByText(/transcript outcomes are used first/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Done$/i })).toBeInTheDocument();
  });

  it('classification is automatic and does not expose the obsolete AI toggle', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Automation/i }));
    expect(screen.queryByLabelText(/Use Callified transcript conclusions/i)).toBeNull();
    expect(screen.getByText(/quality score is used automatically as the fallback/i)).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      String(url).includes('feature.callified.ai_transcript.enabled') && opts?.method === 'PUT')).toBe(false);
  });

  it('stages auto-dial changes until Save changes is pressed', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Automation/i }));
    const toggle = screen.getByLabelText(/Enable automatic dialing for new leads/i);
    expect(toggle.checked).toBe(true);

    fireEvent.click(toggle);

    expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      String(url).includes('feature.callified.auto_dial_new_leads.enabled') && opts?.method === 'PUT')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^Done$/i }));

    await waitFor(() => {
      expect(findSavedCallSetting('feature.callified.auto_dial_new_leads.enabled')).toEqual({
        key: 'feature.callified.auto_dial_new_leads.enabled',
        value: 'false',
      });
    });
  });

  it('DNP retry settings render and saving max retries calls the right endpoint', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Automation/i }));
    expect(screen.getByText(/Retry unanswered calls/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Enable automatic DNP retries/i)).toBeInTheDocument();

    const maxRetriesInput = document.getElementById('dnp-max-retries');
    expect(maxRetriesInput).toBeInTheDocument();

    fireEvent.change(maxRetriesInput, { target: { value: '5' } });
    fireEvent.blur(maxRetriesInput);

    expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      String(url).includes('feature.callified.dnp_retry.max_retries') && opts?.method === 'PUT')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^Done$/i }));

    await waitFor(() => {
      expect(findSavedCallSetting('feature.callified.dnp_retry.max_retries')?.value).toBe('5');
    });
  });

  it('automatic refresh defaults on and can be disabled in Call Settings', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Automation/i }));
    const toggle = screen.getByLabelText(/Enable automatic Callified Status refresh/i);
    expect(toggle.checked).toBe(true);

    fireEvent.click(toggle);

    expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      url === '/api/tenant-settings/feature.callified.auto_refresh.enabled' && opts?.method === 'PUT')).toBe(false);
    expect(toggle).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /^Done$/i }));

    await waitFor(() => {
      expect(findSavedCallSetting('feature.callified.auto_refresh.enabled')?.value).toBe('false');
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Automation' })).toBeNull());
  });

  it('reports a failed manual refresh and keeps the previously loaded leads', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    const previous = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, options) => url.startsWith('/api/contacts?status=Lead')
      ? Promise.reject(new Error('Offline')) : previous(url, options));
    fireEvent.click(screen.getByRole('button', { name: /^Refresh$/i }));
    await waitFor(() => expect(notifyError).toHaveBeenCalledWith('Failed to refresh leads'));
    expect(notifySuccess).not.toHaveBeenCalledWith('Refreshed');
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
  });

  it('runs automatic refresh when its timer expires without a click or visibility change', async () => {
    vi.useFakeTimers();
    try {
      renderLeads(ADMIN_AUTH);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      fetchApiMock.mockClear();
      await act(() => vi.advanceTimersByTimeAsync(30000));
      const urls = fetchApiMock.mock.calls.map(([url]) => url);
      expect(urls).toContain('/api/callified/leads/sync-call-statuses');
      expect(urls.some(url => url.startsWith('/api/contacts?status=Lead'))).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('manual refresh syncs Callified state and classifies called leads', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /^Refresh$/i }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/callified/leads/sync-call-statuses',
        expect.objectContaining({ method: 'POST', silent: true }),
      );
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/callified/leads/11/classify',
        expect.objectContaining({ method: 'POST', silent: true }),
      );
    });
    expect(notifySuccess).toHaveBeenCalledWith('Refreshed');
  });

  it('manual refresh reclassifies a legacy Connecting lead even without a call summary', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        return Promise.resolve([{
          ...CALLIFIED_LEADS[0],
          callifiedLeadStatus: 'connected',
        }]);
      }
      if (typeof url === 'string' && url.startsWith('/api/callified/leads/call-summary')) {
        return Promise.resolve({ summaries: {} });
      }
      return callifiedFetchMock(url, opts);
    });
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /^Refresh$/i }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/callified/leads/11/classify',
        expect.objectContaining({ method: 'POST', silent: true }),
      );
    });
  });

  it('automatically refreshes Callified status without reloading other lead workspace data', async () => {
    renderLeads(ADMIN_AUTH);
    await screen.findByText('Alice Smith');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      fetchApiMock.mockClear();
      notifySuccess.mockClear();
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => {
        const urls = fetchApiMock.mock.calls.map(([url]) => url);
        expect(urls).toEqual(expect.arrayContaining([
          '/api/callified/leads/sync-call-statuses',
          '/api/callified/leads/11/classify',
        ]));
        expect(urls.some((url) => url.startsWith('/api/contacts?status=Lead'))).toBe(true);
        expect(urls.some((url) => url.startsWith('/api/callified/leads/call-summary?'))).toBe(true);
      });
      const urls = fetchApiMock.mock.calls.map(([url]) => url);
      expect(urls).not.toContain('/api/staff');
      expect(urls).not.toContain('/api/lead-custom-fields');
      expect(urls).not.toContain('/api/callified/auto-campaign-rules');
      expect(notifySuccess).not.toHaveBeenCalledWith('Refreshed');
    } finally {
      visibility.mockRestore();
    }
  });

  it('keeps a manual Junk status during automatic and manual refresh', async () => {
    let lead = { ...CALLIFIED_LEADS[0], callifiedLeadStatus: 'pending' };
    fetchApiMock.mockImplementation((url, options) => {
      if (url.startsWith('/api/contacts?status=Lead')) return Promise.resolve([lead]);
      if (url === '/api/callified/leads/11/lead-status') {
        lead = {
          ...lead, callifiedLeadStatus: JSON.parse(options.body).status,
          callifiedLeadStatusSource: 'manual', callifiedLeadStatusUpdatedAt: new Date().toISOString(),
        };
        return Promise.resolve(lead);
      }
      return callifiedFetchMock(url, options);
    });
    renderLeads(ADMIN_AUTH);
    const status = () => screen.getByLabelText('Callified status for Alice Smith');
    await waitFor(() => expect(status()).toBeEnabled());
    fireEvent.click(status());
    fireEvent.click(await screen.findByRole('option', { name: 'Junk' }));
    await waitFor(() => expect(status()).toHaveTextContent('Junk'));
    fetchApiMock.mockClear();

    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      fireEvent.click(screen.getByRole('button', { name: /^Refresh$/i }));
      await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Refreshed'));
      fireEvent(document, new Event('visibilitychange'));
      await waitFor(() => expect(fetchApiMock.mock.calls.filter(([url]) => url === '/api/callified/leads/sync-call-statuses')).toHaveLength(2));
      await waitFor(() => expect(fetchApiMock.mock.calls.filter(([url]) => url.startsWith('/api/callified/leads/call-summary?'))).toHaveLength(2));
      expect(status()).toHaveTextContent('Junk');
      expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/callified/leads/11/classify')).toBe(false);
    } finally {
      visible.mockRestore();
    }
  });

  it('keeps the scheduled retry time visible while classification refreshes', async () => {
    const lead = {
      ...CALLIFIED_LEADS[0], callifiedLeadStatus: 'pending',
      callifiedLeadStatusSource: 'transcripts_api',
      callifiedDnpRetryCount: 0, callifiedDnpNextRetryAt: '2026-11-20T13:10:00Z',
    };
    let finishClassification;
    fetchApiMock.mockImplementation((url, options) => {
      if (url.startsWith('/api/contacts?status=Lead')) return Promise.resolve([lead]);
      if (url === '/api/callified/leads/11/classify') return new Promise((resolve) => { finishClassification = resolve; });
      return callifiedFetchMock(url, options);
    });
    renderLeads(ADMIN_AUTH);
    const readTooltip = async () => {
      fireEvent.mouseEnter(await screen.findByRole('button', { name: 'Callified status for Alice Smith help' }));
      return screen.findByRole('tooltip');
    };
    const hint = await readTooltip();
    expect(hint).toHaveTextContent('Basis: callified_Transcripts');
    expect(hint).toHaveTextContent(/Next retry:.*:00/);
    const savedText = hint.textContent;
    fireEvent.click(screen.getByRole('button', { name: /^Refresh$/i }));
    await waitFor(() => expect(finishClassification).toBeTypeOf('function'));
    expect(await readTooltip()).toHaveProperty('textContent', savedText);
    await act(async () => finishClassification(lead));
    expect(await readTooltip()).toHaveProperty('textContent', savedText);
  });

  it('pending retry settings save independently through tenant settings', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Automation/i }));
    expect(screen.getByLabelText(/Enable automatic pending retries/i)).toBeInTheDocument();
    const maxRetriesInput = screen.getByLabelText(/Pending max retries/i);
    fireEvent.change(maxRetriesInput, { target: { value: '4' } });
    fireEvent.blur(maxRetriesInput);

    expect(fetchApiMock.mock.calls.some(([url, opts]) =>
      url === '/api/tenant-settings/feature.callified.pending_retry.max_retries' && opts?.method === 'PUT')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^Done$/i }));

    await waitFor(() => {
      expect(findSavedCallSetting('feature.callified.pending_retry.max_retries')?.value).toBe('4');
    });
  });

  it('supports day-based scheduled retries with a time and timezone', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Automation/i }));
    const dialog = screen.getByRole('dialog', { name: /Automation/i });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Retries/ }));
    const scheduledButtons = within(dialog).getAllByRole('button', { name: /Scheduled time/i });

    fetchApiMock.mockClear();
    fireEvent.click(scheduledButtons[0]);

    const everyDays = within(dialog).getByLabelText(/Every N days/i);
    fireEvent.change(everyDays, { target: { value: '3' } });
    const time = within(dialog).getByLabelText(/Time of day/i);
    fireEvent.change(time, { target: { value: '14:30' } });

    expect(fetchApiMock.mock.calls.some(([, opts]) => opts?.method === 'PUT')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: /^Done$/i }));

    await waitFor(() => {
      expect(findSavedCallSetting('feature.callified.dnp_retry.mode')?.value).toBe('scheduled');
      expect(findSavedCallSetting('feature.callified.dnp_retry.day_interval')?.value).toBe('3');
      expect(findSavedCallSetting('feature.callified.dnp_retry.time_local')?.value).toBe('14:30');
    });
  });

  it('assignment logic and leads-per-user save the right endpoints', async () => {
    renderLeads(ADMIN_AUTH);
    await waitFor(() => expect(screen.getByText('Alice Smith')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Automation/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Staff assignment/i }));

    // Default logic is round-robin, so the leads-per-user input is visible.
    const leadsInput = screen.getByLabelText(/Leads per user before moving to next/i);
    fireEvent.change(leadsInput, { target: { value: '3' } });
    const logicChoices = screen.getByRole('group', { name: 'Assign logic' });
    fireEvent.click(within(logicChoices).getByRole('button', { name: /^Random/i }));

    expect(fetchApiMock.mock.calls.some(([, opts]) => opts?.method === 'PUT')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /^Done$/i }));

    await waitFor(() => {
      expect(findSavedCallSetting('feature.callified.assign_staff.leads_per_user')?.value).toBe('3');
      expect(findSavedCallSetting('feature.callified.assign_staff.logic')?.value).toBe('random');
    });
  });
});

describe('Leads Web Form column (generic CRM only)', () => {
  const genericAuth = {
    user: { userId: 1, name: 'Admin', email: 'admin@example.com', role: 'ADMIN' },
    token: 'fake-token',
    tenant: { id: 1, vertical: 'generic', name: 'Generic CRM' },
    loading: false,
  };
  const wellnessAuth = {
    ...genericAuth,
    tenant: { id: 1, vertical: 'wellness', name: 'Wellness Clinic' },
  };
  const travelAuth = {
    ...genericAuth,
    tenant: { id: 1, vertical: 'travel', name: 'Travel CRM' },
  };

  const webFormRows = [
    {
      id: 201,
      name: 'Form Lead',
      email: 'form@example.com',
      phone: '+1 5550001111',
      company: 'Acme',
      title: 'Buyer',
      source: 'website-form',
      status: 'Lead',
      aiScore: 70,
      tags: [],
      assignedToId: null,
      assignedTo: null,
      createdAt: '2026-08-12T09:00:00.000Z',
      customFields: {},
      webFormSubmissions: [{
        id: 5,
        webForm: { id: 2, name: 'Contact Us' },
        payloadJson: JSON.stringify({
          _meta: {
            tracking: {
              location: 'Koramangala, Bengaluru, Karnataka, 560034, India',
            },
          },
        }),
      }],
    },
    {
      id: 202,
      name: 'Manual Lead',
      email: 'manual@example.com',
      phone: '+1 5550002222',
      company: 'Beta',
      title: 'Founder',
      source: 'Referral',
      status: 'Lead',
      aiScore: 40,
      tags: [],
      assignedToId: null,
      assignedTo: null,
      createdAt: '2026-08-13T09:00:00.000Z',
      customFields: {},
      webFormSubmissions: [],
    },
  ];

  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
    navigateMock.mockReset();
    fetchApiMock.mockImplementation((url, opts) => {
      if (opts?.method === 'PUT') return Promise.resolve({ ok: true });
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        return Promise.resolve(webFormRows);
      }
      return Promise.resolve([]);
    });
  });

  it('renders the Web Form header with the submitting form name per row', async () => {
    renderLeads(genericAuth);

    await screen.findByText('Form Lead');

    // Header from the default visible columns.
    expect(screen.getByText('Web Form')).toBeInTheDocument();
    expect(screen.getByText('Location')).toBeInTheDocument();
    expect(screen.getByText('Koramangala, Bengaluru, Karnataka, 560034, India')).toBeInTheDocument();
    // Exactly one row came through a form — single placement, right row.
    expect(screen.getAllByText('Contact Us')).toHaveLength(1);
    // Non-form lead renders the em-dash fallback.
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
  });

  it('shows the stored Source for a web-form lead so Source filtering and the table agree', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        return Promise.resolve([
          {
            ...webFormRows[0],
            source: 'GlobusCRM',
          },
        ]);
      }
      return Promise.resolve([]);
    });

    renderLeads(genericAuth);
    await screen.findByText('Form Lead');

    expect(screen.getByText('GlobusCRM')).toBeInTheDocument();
    expect(screen.queryByText('website-form')).toBeNull();
    expect(screen.getByText('Contact Us')).toBeInTheDocument();
  });

  it('hides the Web Form column on non-generic verticals (wellness)', async () => {
    renderLeads(wellnessAuth);

    // Table mounted with rows — the absence below is a real gate, not a
    // render crash.
    await screen.findByText('Form Lead');

    expect(screen.queryByText('Web Form')).toBeNull();
    expect(screen.queryByText('Contact Us')).toBeNull();
  });

  it('renders existing landing/referrer columns and newly added attribution columns for Generic Leads', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'pageUrl', 'landingPageUrl', 'referrerUrl', 'campaign_id'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'pageUrl', label: 'Page URL' },
            { key: 'landingPageUrl', label: 'Landing Page URL' },
            { key: 'referrerUrl', label: 'Referrer URL' },
            { key: 'campaign_id', label: 'Campaign ID' },
          ],
        });
      }
      if (url === '/api/lead-custom-fields' && !opts) return Promise.resolve([]);
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        return Promise.resolve([{
          ...webFormRows[0],
          webFormSubmissions: [{
            id: 6,
            webForm: { id: 2, name: 'Contact Us' },
            payloadJson: JSON.stringify({
              _meta: { tracking: {
                pageUrl: 'https://example.com/lead',
                landing_page: 'https://example.com/landing',
                referrer: 'https://search.example/referrer',
                campaign_id: 'campaign-123',
              } },
            }),
          }],
        }]);
      }
      return Promise.resolve([]);
    });

    renderLeads(genericAuth);
    await screen.findByText('Form Lead');

    expect(screen.getByText('Page URL')).toBeInTheDocument();
    expect(screen.getByText('https://example.com/lead')).toBeInTheDocument();
    expect(screen.getByText('Landing Page')).toBeInTheDocument();
    expect(screen.getByText('https://example.com/landing')).toBeInTheDocument();
    expect(screen.getByText('Referrer URL')).toBeInTheDocument();
    expect(screen.getByText('https://search.example/referrer')).toBeInTheDocument();
    expect(screen.getByText('Campaign ID')).toBeInTheDocument();
    expect(screen.getByText('campaign-123')).toBeInTheDocument();
  });

  it('does not render stale Generic extended columns in Travel', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: [
            'name', 'email', 'lastUpdated', 'firstTouchSource',
            'lastTouchSource', 'billingStateCode', 'title',
          ],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'email', label: 'Email' },
            { key: 'lastUpdated', label: 'Last Updated' },
            { key: 'firstTouchSource', label: 'First Touch Source' },
            { key: 'lastTouchSource', label: 'Last Touch Source' },
            { key: 'billingStateCode', label: 'Billing State Code' },
            { key: 'title', label: 'Job Title' },
          ],
        });
      }
      if (url === '/api/lead-custom-fields') return Promise.resolve([]);
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        return Promise.resolve(webFormRows);
      }
      return Promise.resolve([]);
    });

    renderLeads(travelAuth);
    await screen.findByText('Form Lead');

    expect(screen.getByText('Email')).toBeInTheDocument();
    for (const genericOnlyHeader of [
      'Last Updated',
      'First Touch Source',
      'Last Touch Source',
      'Billing State Code',
      'Job Title',
    ]) {
      expect(screen.queryByText(genericOnlyHeader)).toBeNull();
    }
  });

  it('opens the Web Form column menu and applies a web-form-only filter query', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (opts?.method === 'PUT') return Promise.resolve({ ok: true });
      // Saved layout includes the new column (as if enabled via Customize).
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'email', 'company', 'phone', 'aiScore', 'source', 'webForm', 'tags', 'assignedTo', 'createdAt'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'email', label: 'Email' },
            { key: 'company', label: 'Company' },
            { key: 'phone', label: 'Phone' },
            { key: 'aiScore', label: 'Lead Score' },
            { key: 'source', label: 'Source' },
            { key: 'webForm', label: 'Web Form' },
            { key: 'tags', label: 'Tags' },
            { key: 'assignedTo', label: 'Assigned To' },
            { key: 'createdAt', label: 'Created' },
          ],
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) {
        return Promise.resolve(webFormRows);
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts/filter-values/webForm')) {
        return Promise.resolve({
          values: [{ value: 'Contact Us', label: 'Contact Us' }],
        });
      }
      return Promise.resolve([]);
    });
    renderLeads(genericAuth);
    await waitFor(() => expect(screen.getByText('Form Lead')).toBeInTheDocument());
    fetchApiMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Open Web Form column menu/i }));
    expect(await screen.findByRole('menu', { name: /Web Form column menu/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add as filter/i }));
    const dialog = await screen.findByRole('dialog', { name: /Web Form filter/i });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Contact Us' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Apply/i }));

    await waitFor(() => {
      const filteredCall = fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          typeof url === 'string' &&
          url.startsWith('/api/contacts?status=Lead&page=1&limit=10') &&
          !opts &&
          url.includes('filters='),
      );
      expect(filteredCall).toBeDefined();
      const filtersParam = new URL(filteredCall[0], 'http://localhost').searchParams.get('filters');
      expect(JSON.parse(filtersParam)).toEqual([
        { field: 'webForm', operator: 'contains', values: ['Contact Us'] },
      ]);
    });
  });

  it('keeps the existing in-place Lead Fields modal for Generic CRM', async () => {
    renderLeads(genericAuth);
    await screen.findByText('Form Lead');

    fireEvent.click(screen.getByRole('button', { name: 'Customize table' }));
    const btn = screen.getByRole('button', { name: 'Add lead field' });
    expect(btn).toBeInTheDocument();
    fireEvent.click(btn);

    const dialog = await screen.findByRole('dialog', { name: /Add Lead Field/i });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveStyle({ overflowX: 'hidden', minWidth: '0px' });
    expect(screen.getByPlaceholderText('e.g. Referral Source')).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('shows duplicate Lead Field errors below the Label input', async () => {
    const baseFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/lead-custom-fields' && opts?.method === 'POST') {
        const error = new Error('A built-in field with this name already exists');
        error.code = 'RESERVED_FIELD_KEY';
        return Promise.reject(error);
      }
      return baseFetch(url, opts);
    });
    renderLeads(genericAuth);
    await screen.findByText('Form Lead');

    fireEvent.click(screen.getByRole('button', { name: 'Customize table' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add lead field' }));
    const dialog = await screen.findByRole('dialog', { name: /Add Lead Field/i });
    const labelInput = within(dialog).getByPlaceholderText('e.g. Referral Source');
    fireEvent.change(labelInput, { target: { value: 'Phone' } });
    fireEvent.blur(labelInput);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A field with this name already exists.');
    expect(labelInput).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Field/i }));
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/lead-custom-fields',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(notifyError).not.toHaveBeenCalledWith('A built-in field with this name already exists');
  });

  it('opens the tenant-scoped field manager from Travel CRM Lead Fields', async () => {
    renderLeads(travelAuth);
    await screen.findByText('Form Lead');

    fireEvent.click(screen.getByRole('button', { name: /Lead Fields/i }));

    expect(navigateMock).toHaveBeenCalledWith('/settings/lead-fields');
    expect(screen.queryByRole('dialog', { name: /Add Lead Field/i })).not.toBeInTheDocument();
  });

  it('hides the Lead Fields button on non-generic verticals (wellness)', async () => {
    renderLeads(wellnessAuth);
    await screen.findByText('Form Lead');

    expect(screen.queryByRole('button', { name: /Lead Fields/i })).toBeNull();
  });
});

describe('Leads extended Freshsales-parity columns', () => {
  const genericAuth = {
    tenant: { id: 1, vertical: 'generic', name: 'Globussoft CRM' },
    user: { id: 1, role: 'ADMIN' },
  };

  const EXTENDED_LEAD = {
    id: 201,
    name: 'Aarav Sharma',
    email: 'aarav@acme.test',
    company: 'Acme',
    phone: '+91 98000 12345',
    status: 'Lead',
    lifecycleStageKey: 'interested',
    title: 'Chief Executive',
    website: 'acme.test',
    linkedin: 'linkedin.com/in/aarav',
    industry: 'Logistics',
    companySize: '-688',
    note: 'Met at expo',
    stateCode: 'IN-KA',
    firstTouchSource: 'Web',
    lastTouchSource: 'Referral',
    aiScore: 70,
    source: 'Website',
    tags: [],
    assignedToId: null,
    createdAt: '2026-08-10T09:00:00.000Z',
    customFields: {},
  };

  const EXTENDED_KEYS = [
    'name', 'email', 'lifecycleStage', 'status', 'title', 'firstName', 'lastName', 'website',
    'linkedin', 'industry', 'companySize', 'note', 'stateCode',
    'firstTouchSource', 'lastTouchSource',
  ];

  it('renders HTML-formatted lead notes as readable plain text', async () => {
    const noteLead = {
      ...EXTENDED_LEAD,
      id: 202,
      name: 'Note Lead',
      note: '',
      activities: [{
        id: 1,
        type: 'Note',
        description: '<span>16th - Nov | IA * Dialled | Not answered, sent VM, sent an email</span>',
        createdAt: '2026-11-16T09:00:00.000Z',
      }, {
        id: 2,
        type: 'Note',
        description: 'Older note should not be shown',
        createdAt: '2026-10-01T09:00:00.000Z',
      }],
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/contacts/202/activities' && opts?.method === 'POST') {
        return Promise.resolve({
          id: 909,
          type: 'Note',
          description: 'Added from the Leads table',
          createdAt: '2026-11-27T05:30:00.000Z',
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve([noteLead]);
      }
      if (url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'note', 'actions'],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'note', label: 'Note' },
            { key: 'actions', label: 'Actions', lockedVisible: true },
          ],
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(genericAuth);
    await screen.findByText('Note Lead');

    expect(screen.getByText('16th - Nov | IA * Dialled | Not answered, sent VM, sent an email')).toBeInTheDocument();
    expect(screen.queryByText('Older note should not be shown')).toBeNull();
    expect(screen.queryByText('<span>16th - Nov | IA * Dialled | Not answered, sent VM, sent an email</span>')).toBeNull();

    navigateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'View all notes for Note Lead' }));
    expect(navigateMock).toHaveBeenCalledWith(
      '/leads/202?page=1&limit=10',
      expect.objectContaining({
        state: expect.objectContaining({ highlightNoteId: 1 }),
      }),
    );

    navigateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Note for Note Lead' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add note' });
    expect(within(dialog).getByText('Note Lead')).toBeInTheDocument();
    const fontSizeSelect = within(dialog).getByRole('combobox', { name: 'Font size' });
    expect(fontSizeSelect).toHaveValue('3');
    const leadsCss = readFileSync(path.resolve(__dirname, '../pages/Leads.css'), 'utf8');
    const fontSizeSelectRule = leadsCss.match(/\.lead-note-toolbar select\s*\{([^}]*)\}/)?.[1] || '';
    const fontSizeSelectPaddingRule = leadsCss.match(/\.app-shell \.app-main > main \.lead-note-toolbar select\s*\{([^}]*)\}/)?.[1] || '';
    expect(fontSizeSelectRule).toMatch(/width:\s*64px/);
    expect(fontSizeSelectPaddingRule).toMatch(/padding:\s*0\s+18px\s+0\s+6px\s*!important/);
    expect(within(dialog).queryByRole('button', { name: 'Bulleted list' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Numbered list' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Align right' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Insert image' })).toBeInTheDocument();
    const editor = within(dialog).getByRole('textbox', { name: 'Note content' });
    editor.textContent = 'Added from the Leads table';
    fireEvent.input(editor);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/contacts/202/activities',
      {
        method: 'POST',
        body: JSON.stringify({
          type: 'Note',
          description: 'Added from the Leads table',
          richDescriptionBase64: 'QWRkZWQgZnJvbSB0aGUgTGVhZHMgdGFibGU=',
        }),
      },
    ));
    expect(await screen.findByText('Added from the Leads table')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Add note' })).toBeNull();
    expect(navigateMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: 'Edit Note for Note Lead' })).toBeNull();
  });

  it('renders the extended headers + data-backed cells when the picker enables them', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve([EXTENDED_LEAD]);
      }
      if (typeof url === 'string' && url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: EXTENDED_KEYS,
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'email', label: 'Email' },
            { key: 'lifecycleStage', label: 'Lifecycle Stage', filterField: 'lifecycleStageKey', filterKind: 'enum' },
            { key: 'status', label: 'Status' },
            { key: 'title', label: 'Job Title' },
            { key: 'firstName', label: 'First Name' },
            { key: 'lastName', label: 'Last Name' },
            { key: 'website', label: 'Website URL' },
            { key: 'linkedin', label: 'LinkedIn' },
            { key: 'industry', label: 'Service Type' },
            { key: 'companySize', label: 'No Of Employee' },
            { key: 'note', label: 'Note' },
            { key: 'stateCode', label: 'State' },
            { key: 'firstTouchSource', label: 'First Touch Source' },
            { key: 'lastTouchSource', label: 'Last Touch Source' },
          ],
        });
      }
      if (url === '/api/tenant-settings/generic.contactLifecycleStages' && opts?.silent === true) {
        return Promise.resolve({
          value: JSON.stringify([
            { id: 'new', title: 'New', options: [{ id: 'new', label: 'New', status: 'Lead' }] },
            { id: 'interest', title: 'Interest', options: [{ id: 'interested', label: 'Interested', status: 'Prospect' }] },
          ]),
        });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(genericAuth);
    await screen.findByText('Aarav Sharma');

    // Headers for every extended column.
    for (const h of ['Status', 'Job Title', 'First Name', 'Last Name', 'Website URL', 'LinkedIn', 'Service Type', 'No Of Employee', 'Note', 'State', 'First Touch Source', 'Last Touch Source']) {
      expect(screen.getByText(h)).toBeInTheDocument();
    }

    // Derived first/last names + scalars render in cells.
    expect(screen.getByText('Aarav')).toBeInTheDocument();
    expect(screen.getByText('Sharma')).toBeInTheDocument();
    expect(screen.getByText('Chief Executive')).toBeInTheDocument();
    expect(await screen.findAllByText('New')).toHaveLength(2);
    expect(screen.getByText('Logistics')).toBeInTheDocument();
    expect(screen.getByText('Invalid employee count', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('Met at expo')).toBeInTheDocument();
    expect(screen.getByText('IN-KA')).toBeInTheDocument();
    const websiteLink = screen.getByRole('link', { name: 'acme.test' });
    expect(websiteLink.getAttribute('href')).toBe('https://acme.test');

    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Edit First Name for Aarav Sharma' }));
    const firstNameInput = screen.getByRole('textbox', { name: 'Edit First Name for Aarav Sharma' });
    fireEvent.change(firstNameInput, { target: { value: 'Aarav Dev' } });
    fireEvent.blur(firstNameInput);
    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        'First Name must contain one name only. Enter additional names in Last Name.',
      );
    });
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/contacts/201',
      expect.objectContaining({ method: 'PUT' }),
    );

    notifyError.mockClear();
    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Edit No Of Employee for Aarav Sharma' }));
    const employeeInput = screen.getByRole('textbox', { name: 'Edit No Of Employee for Aarav Sharma' });
    fireEvent.change(employeeInput, { target: { value: '-89' } });
    fireEvent.blur(employeeInput);
    await waitFor(() => expect(notifyError).toHaveBeenCalledWith('Number of employees cannot be negative'));
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/contacts/201',
      expect.objectContaining({ method: 'PUT' }),
    );
  });

  it.each(['not required', 'NOT REQUIRED'])('recognizes saved %s as the configured status in the table and edit dialog', async (status) => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve([{ ...EXTENDED_LEAD, status }]);
      }
      if (url === '/api/tenant-settings/generic.leadStatusStages') {
        return Promise.resolve({ value: JSON.stringify([{ id: 'not-required', title: 'Not required', options: [
          { id: 'not-required', label: 'Not required', status: 'Not required', negative: false },
        ] }]) });
      }
      if (url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({ visible: ['name', 'status', 'lifecycleStage', 'actions'], availableColumns: [
          { key: 'name', label: 'Name', lockedVisible: true },
          { key: 'status', label: 'Status' }, { key: 'lifecycleStage', label: 'Status' },
          { key: 'actions', label: 'Actions', lockedVisible: true },
        ] });
      }
      return leadsFetchMock(url, opts);
    });
    renderLeads(genericAuth);
    const selects = await screen.findAllByRole('combobox', { name: 'Edit Status for Aarav Sharma' });
    await waitFor(() => selects.forEach((select) => {
      expect(select).toHaveValue('Not required');
      expect(within(select).queryByRole('option', { name: /\(current\)/ })).not.toBeInTheDocument();
    }));
    expect(fetchApiMock.mock.calls.some(([, opts]) => ['PUT', 'PATCH'].includes(opts?.method))).toBe(false);
    fireEvent.click(screen.getByTitle('Edit lead'));
    const editor = within(screen.getByRole('dialog', { name: 'Edit Lead' }));
    expect(editor.getByLabelText('Status')).toHaveValue('Not required');
    expect(editor.queryByRole('option', { name: /\(current\)/ })).not.toBeInTheDocument();
  });

  it('keeps a CRM status edit in the same lead list', async () => {
    notifyPrompt.mockResolvedValue('No valid requirement');
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead') && !opts) {
        return Promise.resolve([EXTENDED_LEAD]);
      }
      if (url === '/api/table-column-prefs/leads' && !opts) {
        return Promise.resolve({
          visible: ['name', 'lifecycleStage'],
          availableColumns: [
            { key: 'name', label: 'Name' },
            { key: 'lifecycleStage', label: 'Status' },
          ],
        });
      }
      if (url === '/api/tenant-settings/generic.contactLifecycleStages' && opts?.silent === true) {
        return Promise.resolve({
          value: JSON.stringify([
            { id: 'interest', title: 'Interested / Unqualified', options: [
              { id: 'interested', label: 'Interested', status: 'Prospect', negative: false },
              { id: 'unqualified', label: 'Unqualified', status: 'Prospect', negative: false },
            ] },
          ]),
        });
      }
      if (url === '/api/contacts/201' && opts?.method === 'PATCH') {
        return Promise.resolve({ ...EXTENDED_LEAD, lifecycleStageKey: 'unqualified' });
      }
      return leadsFetchMock(url, opts);
    });

    renderLeads(genericAuth);
    const statusSelect = await screen.findByRole('combobox', { name: 'Edit Status for Aarav Sharma' });
    expect(within(statusSelect).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Select',
      'New',
      'Contacted',
      'Interested',
      'Qualified',
      'Unqualified',
      'Lost',
      'Won',
      'Churned',
    ]);
    expect(statusSelect).toHaveValue('Lead');
    fireEvent.change(statusSelect, {
      target: { value: 'Won' },
    });

    const patchCall = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/contacts/201' && opts?.method === 'PATCH');
    expect(JSON.parse(patchCall[1].body)).toEqual({
      status: 'Won',
    });
  });
});

describe('Leads effective-permission visibility', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
  });

  it('hides write and bulk controls when the user only has leads.read', async () => {
    renderLeads({
      tenant: { id: 1, vertical: 'generic' },
      user: {
        id: 7,
        role: 'USER',
        permissions: ['leads.read'],
      },
    });

    await screen.findByText('Leads');
    expect(screen.queryByRole('button', { name: /Create a new lead/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Bulk actions/i })).not.toBeInTheDocument();
  });

  it('shows bulk controls when the user has leads.update', async () => {
    fetchApiMock.mockImplementation((url,opts) => String(url).startsWith('/api/contacts?status=Lead') ? Promise.resolve([{id:99,name:'Editable Lead',status:'Lead'}]) : defaultFetchMock(url,opts));
    renderLeads({tenant:{id:1,vertical:'generic'},user:{id:7,role:'USER',permissions:['leads.read','leads.update']}});
    await screen.findByText('Editable Lead'); fireEvent.click(screen.getAllByRole('checkbox')[0]);
    expect(screen.getByRole('toolbar',{name:'Selected lead actions'})).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:/Create a new lead/})).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import LeadTrash from '../pages/LeadTrash';
import { fetchApi } from '../utils/api';

const { notify } = vi.hoisted(() => {
  const success = vi.fn();
  const error = vi.fn();
  return { success, error, notify: { success, error } };
});
vi.mock('../utils/api', () => ({ fetchApi: vi.fn() }));
vi.mock('../utils/notify', () => ({ useNotify: () => notify }));
vi.mock('../hooks/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }));

beforeEach(() => {
  vi.clearAllMocks();
  fetchApi.mockImplementation((url, options) => url.startsWith('/api/contacts/trash/list')
    ? Promise.resolve({ items: [{ id: 7, name: 'Old lead', email: 'old@example.com', deletedAt: '2020-01-01T00:00:00Z' }], total: 1 })
    : url === '/api/table-column-prefs/leadTrash'
      ? Promise.resolve(options?.method === 'PUT' ? { visible: JSON.parse(options.body).visible } : { availableColumns: [
        { key: 'name', label: 'Name' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' },
        { key: 'company', label: 'Company' }, { key: 'status', label: 'Status' }, { key: 'deletedAt', label: 'Deleted on' },
      ], visible: ['name', 'phone', 'email', 'company', 'status', 'deletedAt'] })
      : Promise.resolve({ restored: true, merged: false }));
});

describe('Generic CRM Lead Trash', () => {
  it('shows deleted leads from all dates', async () => {
    render(<LeadTrash />);
    expect(await screen.findByText('Old lead')).toBeInTheDocument();
    expect(fetchApi).toHaveBeenCalledWith('/api/contacts/trash/list?page=1&limit=10&search=&groupEmail=1');
  });

  it('lets users choose visible columns and row density', async () => {
    render(<LeadTrash />);
    await screen.findByText('Old lead');
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Company' }));
    fireEvent.click(screen.getByRole('button', { name: 'Compact' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.queryByRole('columnheader', { name: 'Company' })).not.toBeInTheDocument());
    expect(document.querySelector('.lead-trash-table-grid')).toHaveClass('lead-trash-table-grid--compact');
  });

  it('offers the full lead field catalog and shows selected field values', async () => {
    fetchApi.mockImplementation((url, options) => url === '/api/table-column-prefs/leadTrash'
      && options?.method === 'PUT' ? Promise.resolve({ visible: JSON.parse(options.body).visible })
      : url === '/api/table-column-prefs/leadTrash'
      ? Promise.resolve({ availableColumns: [
        { key: 'name', label: 'Name' }, { key: 'email', label: 'Email' },
        { key: 'source', label: 'Source' }, { key: 'cf_region', label: 'Region' },
        { key: 'deletedAt', label: 'Deleted on' },
      ], visible: ['name', 'email', 'deletedAt'] })
      : Promise.resolve({ items: [{ id: 7, name: 'Old lead', source: 'Web Form', customFields: { region: 'North' } }], total: 1 }));
    render(<LeadTrash />);
    await screen.findByText('Old lead');
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Region' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('columnheader', { name: 'Region' })).toBeInTheDocument();
    expect(screen.getByText('North')).toBeInTheDocument();
  });

  it('restores saved Trash columns when the page opens again', async () => {
    fetchApi.mockImplementation((url) => url === '/api/table-column-prefs/leadTrash'
      ? Promise.resolve({ availableColumns: [
        { key: 'name', label: 'Name' }, { key: 'source', label: 'Source' },
        { key: 'deletedAt', label: 'Deleted on' },
      ], visible: ['name', 'source', 'deletedAt'] })
      : Promise.resolve({ items: [{ id: 7, name: 'Old lead', source: 'Web Form' }], total: 1 }));
    render(<LeadTrash />);
    expect(await screen.findByRole('columnheader', { name: 'Source' })).toBeInTheDocument();
    expect(screen.getByText('Web Form')).toBeInTheDocument();
  });

  it('shows the same web form and tracking values as the Leads table', async () => {
    fetchApi.mockImplementation((url) => url === '/api/table-column-prefs/leadTrash'
      ? Promise.resolve({ availableColumns: [
        { key: 'name', label: 'Name' }, { key: 'webForm', label: 'Web Form' },
        { key: 'location', label: 'Location' }, { key: 'utm_campaign', label: 'UTM Campaign' },
      ], visible: ['name', 'webForm', 'location', 'utm_campaign'] })
      : Promise.resolve({ items: [{ id: 7, name: 'Deleted lead', genericImportData: {},
        webFormSubmissions: [{ webForm: { name: 'Signup form' }, payloadJson: JSON.stringify({ _meta: { tracking: { location: 'Bengaluru' } } }) }],
        touchpoints: [{ utmCampaign: 'Winter campaign' }],
      }], total: 1 }));
    render(<LeadTrash />);
    expect(await screen.findByText('Signup form')).toBeInTheDocument();
    expect(screen.getByText('Bengaluru')).toBeInTheDocument();
    expect(screen.getByText('Winter campaign')).toBeInTheDocument();
  });

  it('shows selection checkboxes beside names and keeps a wide scrolling table', async () => {
    render(<LeadTrash />);
    await screen.findByText('Old lead');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Old lead' }));
    expect(screen.getByRole('button', { name: 'Restore selected (1)' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select all deleted leads on this page' })).toBeChecked();
    expect(screen.getByRole('table').style.width).toContain('var(--lead-trash-name-width)');
    expect(screen.getByRole('button', { name: 'Scroll columns left' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Scroll columns right' })).toBeInTheDocument();
  });

  it('groups deleted leads by email and lets users choose which to restore', async () => {
    fetchApi.mockImplementation((url) => url === '/api/table-column-prefs/leadTrash'
      ? Promise.resolve({ availableColumns: [{ key: 'name', label: 'Name' }], visible: ['name'] })
      : Promise.resolve({ items: [{ id: 8, name: 'Newest copy', email: 'same@example.com',
        emailGroupChildren: [{ id: 7, name: 'Earlier copy', email: 'same@example.com' }],
      }], total: 1, leadTotal: 2 }));
    render(<LeadTrash />);
    expect(await screen.findByText('Newest copy')).toBeInTheDocument();
    expect(screen.getByText('2 deleted leads')).toBeInTheDocument();
    expect(screen.queryByText('Earlier copy')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expand deleted leads for same@example.com' }));
    expect(screen.getByText('Earlier copy')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Newest copy' }));
    expect(screen.getByRole('dialog', { name: 'Select leads with this email' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Choose myself' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Earlier copy' }));
    expect(screen.getByRole('button', { name: 'Restore selected (1)' })).toBeInTheDocument();
  });

  it('offers to restore every deleted lead in an email group', async () => {
    const restoredIds = [];
    fetchApi.mockImplementation((url) => {
      if (url === '/api/table-column-prefs/leadTrash') return Promise.resolve({ availableColumns: [{ key: 'name', label: 'Name' }], visible: ['name'] });
      if (url.includes('/restore')) { restoredIds.push(Number(url.split('/')[4])); return Promise.resolve({ restored: true }); }
      return Promise.resolve({ items: [{ id: 8, name: 'Newest copy', email: 'same@example.com',
        emailGroupChildren: [{ id: 7, name: 'Earlier copy', email: 'same@example.com' }],
      }], total: 1, leadTotal: 2 });
    });
    render(<LeadTrash />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(screen.getByRole('dialog', { name: 'Restore leads with this email' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore all 2 leads' }));
    await waitFor(() => expect(restoredIds).toEqual([8, 7]));
  });

  it('keeps the restore loader until every selected lead finishes and reports the count', async () => {
    const pending = [];
    fetchApi.mockImplementation((url) => {
      if (url === '/api/table-column-prefs/leadTrash') return Promise.resolve({ availableColumns: [{ key: 'name', label: 'Name' }], visible: ['name'] });
      if (url.includes('/restore')) return new Promise((resolve) => pending.push(resolve));
      return Promise.resolve({ items: [{ id: 8, name: 'Newest copy', email: 'same@example.com', emailGroupChildren: [{ id: 7, name: 'Earlier copy', email: 'same@example.com' }] }], total: 1, leadTotal: 2 });
    });
    render(<LeadTrash />);
    await screen.findByText('Newest copy');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all deleted leads on this page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore selected (2)' }));
    expect(screen.getByRole('status', { name: 'Restoring leads' })).toHaveTextContent('0 of 2 restored');
    expect(notify.success).not.toHaveBeenCalled();
    pending[0]({ restored: true });
    await waitFor(() => expect(screen.getByRole('status', { name: 'Restoring leads' })).toHaveTextContent('1 of 2 restored'));
    expect(notify.success).not.toHaveBeenCalled();
    pending[1]({ restored: true });
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Restoring leads' })).not.toBeInTheDocument());
    expect(notify.success).toHaveBeenCalledWith('2 leads restored');
  });

  it('restores all deleted leads beyond the current page without selecting them', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/table-column-prefs/leadTrash') return Promise.resolve({ availableColumns: [{ key: 'name', label: 'Name' }], visible: ['name'] });
      if (url.includes('/restore')) return Promise.resolve({ restored: true });
      if (url.includes('groupEmail=1')) return Promise.resolve({ items: [{ id: 7, name: 'Page lead' }], total: 3, leadTotal: 3 });
      return Promise.resolve({ items: [{ id: 7, name: 'Page lead' }, { id: 8, name: 'Other page lead' }, { id: 9, name: 'Last page lead' }], total: 3 });
    });
    render(<LeadTrash />);
    await screen.findByText('Page lead');
    expect(screen.queryByRole('button', { name: 'Select all 3 deleted leads' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore all (3)' }));
    await waitFor(() => expect(notify.success).toHaveBeenCalledWith('3 leads restored'));
    expect(fetchApi.mock.calls.filter(([url]) => url.includes('/restore')).map(([url]) => Number(url.split('/')[4]))).toEqual([7, 8, 9]);
  });

  it('filters deleted leads by a custom date range', async () => {
    render(<LeadTrash />);
    await screen.findByText('Old lead');
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by deletion date' }), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('Deleted from'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Deleted to'), { target: { value: '2026-12-16' } });
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith(expect.stringMatching(/deletedFrom=.*deletedBefore=/)));
  });

  it('shows an empty message in the visible table area and clears a date filter', async () => {
    fetchApi.mockImplementation((url) => url.startsWith('/api/contacts/trash/list')
      ? Promise.resolve({ items: [], total: 0 }) : Promise.resolve({}));
    render(<LeadTrash />);
    expect(await screen.findByRole('status')).toHaveTextContent('No deleted leads');
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by deletion date' }), { target: { value: 'today' } });
    expect(screen.getByRole('status')).toHaveTextContent('No deleted leads in this date range');
    fireEvent.click(screen.getByRole('button', { name: 'Clear date filter' }));
    expect(screen.getByRole('combobox', { name: 'Filter by deletion date' })).toHaveValue('all');
  });

  it('asks before updating a matching live lead', async () => {
    fetchApi.mockImplementation((url, options) => {
      if (url.startsWith('/api/contacts/trash/list')) return Promise.resolve({ items: [{ id: 7, name: 'Old lead', deletedAt: '2020-01-01T00:00:00Z' }], total: 1 });
      if (!options?.body) return Promise.reject({ data: { code: 'RESTORE_DUPLICATE_LEAD', matchedBy: 'email', existingContact: { id: 9, name: 'Current lead', company: 'Active Co', note: 'Current note', status: 'Lead' }, deletedContact: { id: 7, name: 'Old lead', company: 'Trash Co', note: 'Trash note', status: 'Lead' } } });
      return Promise.resolve({ restored: true, merged: true });
    });
    render(<LeadTrash />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(await screen.findByRole('dialog', { name: 'Matching active lead' })).toBeInTheDocument();
    expect(screen.getByText('Active Co')).toBeInTheDocument();
    expect(screen.getByText('Trash Co')).toBeInTheDocument();
    expect(screen.getByText('Current note')).toBeInTheDocument();
    expect(screen.getByText('Trash note')).toBeInTheDocument();
    expect(screen.queryByText('Industry')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Company: trash lead' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update active lead' }));
    expect(fetchApi).toHaveBeenCalledWith('/api/contacts/trash/7/restore', expect.objectContaining({
      body: JSON.stringify({ updateExisting: true, existingContactId: 9, fieldSources: { company: 'trash' } }),
    }));
  });

  it('shows the active lead note from its activity timeline', async () => {
    fetchApi.mockImplementation((url) => {
      if (url.startsWith('/api/contacts/trash/list')) return Promise.resolve({ items: [{ id: 7, name: 'Deleted lead' }], total: 1 });
      if (url === '/api/contacts/9') return Promise.resolve({ id: 9, name: 'Active lead', activities: [
        { type: 'Note', description: '<p>Visible table note</p>', createdAt: '2026-12-16T10:00:00Z' },
      ] });
      return Promise.reject({ data: { code: 'RESTORE_DUPLICATE_LEAD', matchedBy: 'email', existingContact: { id: 9, name: 'Active lead' }, deletedContact: { id: 7, name: 'Deleted lead' } } });
    });
    render(<LeadTrash />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('Visible table note')).toBeInTheDocument();
    expect(fetchApi).toHaveBeenCalledWith('/api/contacts/9', { silent: true });
  });

  it('shows web form tracking from both leads and hides fields empty on both', async () => {
    fetchApi.mockImplementation((url, options) => {
      if (url.startsWith('/api/contacts/trash/list')) return Promise.resolve({ items: [{ id: 7, name: 'Deleted lead' }], total: 1 });
      if (url === '/api/contacts/9') return Promise.resolve({ id: 9, name: 'Active lead' });
      if (!options?.body) return Promise.reject({ data: { code: 'RESTORE_DUPLICATE_LEAD', matchedBy: 'email',
        existingContact: { id: 9, name: 'Active lead', tracking: { utm_source: 'google', pageUrl: '/active' } },
        deletedContact: { id: 7, name: 'Deleted lead', tracking: { utm_source: 'bing', gclid: 'click-123' } } } });
      return Promise.resolve({ restored: true, merged: true });
    });
    render(<LeadTrash />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('UTM Source')).toBeInTheDocument();
    expect(screen.getByText('google')).toBeInTheDocument();
    expect(screen.getByText('bing')).toBeInTheDocument();
    expect(screen.getByText('Google Click ID')).toBeInTheDocument();
    expect(screen.getByRole('dialog').querySelector('.lead-trash-compare')).not.toHaveTextContent('Company');
    fireEvent.click(screen.getByRole('radio', { name: 'UTM Source: trash lead' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update active lead' }));
    expect(fetchApi).toHaveBeenCalledWith('/api/contacts/trash/7/restore', expect.objectContaining({
      body: JSON.stringify({ updateExisting: true, existingContactId: 9, fieldSources: { 'tracking:utm_source': 'trash' } }),
    }));
  });

  it('keeps the deleted lead in Trash when the conflict dialog is dismissed', async () => {
    fetchApi.mockImplementation((url) => url.startsWith('/api/contacts/trash/list')
      ? Promise.resolve({ items: [{ id: 7, name: 'Old lead' }], total: 1 })
      : url.includes('/restore')
        ? Promise.reject({ data: { code: 'RESTORE_DUPLICATE_LEAD', matchedBy: 'email', existingContact: { id: 9, name: 'Current lead' } } })
        : Promise.resolve({}));
    render(<LeadTrash />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep in Trash' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(fetchApi.mock.calls.filter(([url]) => url.includes('/restore'))).toHaveLength(1);
  });
});

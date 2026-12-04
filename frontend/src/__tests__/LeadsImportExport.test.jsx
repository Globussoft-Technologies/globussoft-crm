/**
 * LeadsImportExport.test.jsx - wiring test for the Leads page import/export toolbar.
 *
 * Pins the page-level contract that the Leads header renders the shared CSV/XLSX
 * toolbar with the generic contacts endpoints, so the page keeps showing the same
 * import/export affordance as Patients.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: vi.fn(() => 'fake-token'),
}));

const toolbarSpy = vi.fn();
vi.mock('../components/wellness/CsvImportExportToolbar', () => ({
  default: (props) => {
    toolbarSpy(props);
    return (
      <div
        data-testid="leads-csv-toolbar"
        data-entity={props.entity}
        data-label={props.label || ''}
        data-formats={JSON.stringify(props.formats || [])}
        data-columns={JSON.stringify(props.exportColumnOptions || [])}
        data-export={props.endpoints?.export || ''}
        data-template={props.endpoints?.template || ''}
        data-import={props.endpoints?.import || ''}
      />
    );
  },
}));

import { AuthContext } from '../App';
import Leads from '../pages/Leads';

function renderLeads(vertical = 'generic') {
  const authValue = {
    user: { userId: 1, name: 'Admin', email: 'admin@example.com', role: 'ADMIN' },
    token: 'fake-token',
    tenant: { id: 1, vertical, name: vertical === 'wellness' ? 'Enhanced Wellness' : 'Generic CRM' },
    loading: false,
  };

  return render(
    <MemoryRouter>
      <AuthContext.Provider value={authValue}>
        <Leads />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  fetchApiMock.mockReset();
  toolbarSpy.mockReset();
  fetchApiMock.mockImplementation((url, opts) => {
    if (opts?.method === 'POST') return Promise.resolve({ id: 1 });
    if (opts?.method === 'PUT') return Promise.resolve({ ok: true });
    if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) return Promise.resolve([]);
    if (url === '/api/staff' && !opts) return Promise.resolve([]);
    if (url === '/api/integrations/callified/config' && !opts) return Promise.resolve({ isActive: false });
    if (url === '/api/callified/campaigns/with-lead-counts' && !opts) return Promise.resolve({ campaigns: [] });
    if (typeof url === 'string' && url.startsWith('/api/callified/leads/call-summary') && !opts) {
      return Promise.resolve({ summaries: {} });
    }
    return Promise.resolve([]);
  });
});

describe('<Leads /> import/export toolbar wiring', () => {
  it('renders the shared contacts CSV/XLSX toolbar with the leads endpoints', async () => {
    renderLeads();

    await waitFor(() => expect(screen.getByTestId('leads-csv-toolbar')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: /Leads/i })).toBeInTheDocument();
    expect(toolbarSpy).toHaveBeenCalled();

    const props = toolbarSpy.mock.calls.at(-1)[0];
    expect(props.entity).toBe('contacts');
    expect(props.label).toBe('Leads');
    expect(props.formats).toEqual(['csv', 'xlsx']);
    expect(props.compact).toBe(true);
    expect(props.endpoints).toMatchObject({
      export: '/api/csv/contacts/export.csv',
      template: '/api/csv/contacts/template.csv',
      meta: '/api/csv/contacts',
      import: '/api/csv/contacts/import.csv',
    });
    expect(props.getExportBody).toEqual(expect.any(Function));
    expect(props.exportColumnOptions).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'name', label: 'Name' }),
    ]));
  });

  it('resolves export IDs from the same filtered leads query', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead&fields=ids&afterId=0')) {
        return Promise.resolve({ ids: [41, 42], nextAfterId: null });
      }
      if (opts?.method === 'POST') return Promise.resolve({ id: 1 });
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) return Promise.resolve([]);
      if (url === '/api/staff' && !opts) return Promise.resolve([]);
      if (url === '/api/integrations/callified/config' && !opts) return Promise.resolve({ isActive: false });
      if (url === '/api/callified/campaigns/with-lead-counts' && !opts) return Promise.resolve({ campaigns: [] });
      if (typeof url === 'string' && url.startsWith('/api/callified/leads/call-summary') && !opts) {
        return Promise.resolve({ summaries: {} });
      }
      return Promise.resolve([]);
    });

    renderLeads();
    await waitFor(() => expect(toolbarSpy).toHaveBeenCalled());

    const props = toolbarSpy.mock.calls.at(-1)[0];
    await expect(props.getExportBody('csv', ['name'])).resolves.toMatchObject({
      leadIds: [41, 42],
      columns: [expect.objectContaining({ key: 'name', label: 'Name' })],
    });
    expect(fetchApiMock).toHaveBeenCalledWith(
      expect.stringMatching(/^\/api\/contacts\?status=Lead&fields=ids&afterId=0.*includeCrmStatuses=true/),
      { silent: true },
    );
  });

  it('offers tenant custom fields that are shown or hidden in the Leads table', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/lead-custom-fields') {
        return Promise.resolve([
          { id: 9, fieldKey: 'referral_source', label: 'Referral Source', fieldType: 'text' },
          { id: 10, fieldKey: 'partner_region', label: 'Partner Region', fieldType: 'text' },
        ]);
      }
      if (url === '/api/table-column-prefs/leads') {
        return Promise.resolve({
          visible: ['name', 'cf_referral_source', 'actions'],
          availableColumns: [
            { key: 'name', label: 'Name', lockedVisible: true },
            { key: 'cf_referral_source', label: 'Referral Source' },
            { key: 'cf_partner_region', label: 'Partner Region' },
            { key: 'email', label: 'Email' },
            { key: 'actions', label: 'Actions', lockedVisible: true },
          ],
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead&fields=ids&afterId=0')) {
        return Promise.resolve({ ids: [41], nextAfterId: null });
      }
      if (typeof url === 'string' && url.startsWith('/api/contacts?status=Lead')) return Promise.resolve([]);
      if (url === '/api/staff' && !opts) return Promise.resolve([]);
      if (url === '/api/integrations/callified/config' && !opts) return Promise.resolve({ isActive: false });
      if (url === '/api/callified/campaigns/with-lead-counts' && !opts) return Promise.resolve({ campaigns: [] });
      if (typeof url === 'string' && url.startsWith('/api/callified/leads/call-summary') && !opts) {
        return Promise.resolve({ summaries: {} });
      }
      return Promise.resolve([]);
    });

    renderLeads();
    await waitFor(() => {
      const props = toolbarSpy.mock.calls.at(-1)?.[0];
      expect(props?.exportColumnOptions).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: 'cf_referral_source', label: 'Referral Source', shownInTable: true }),
        expect.objectContaining({ key: 'cf_partner_region', label: 'Partner Region', shownInTable: false }),
        expect.objectContaining({ key: 'email', label: 'Email', shownInTable: false }),
      ]));
    });

    const props = toolbarSpy.mock.calls.at(-1)[0];
    await expect(props.getExportBody('csv', ['cf_partner_region'])).resolves.toMatchObject({
      leadIds: [41],
      columns: [{ key: 'cf_partner_region', label: 'Partner Region' }],
    });
  });

  it('also renders the shared contacts CSV/XLSX toolbar for wellness tenants', async () => {
    renderLeads('wellness');

    await waitFor(() => expect(screen.getByTestId('leads-csv-toolbar')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: /Leads/i })).toBeInTheDocument();
    expect(toolbarSpy).toHaveBeenCalled();

    const props = toolbarSpy.mock.calls.at(-1)[0];
    expect(props.entity).toBe('contacts');
    expect(props.label).toBe('Leads');
    expect(props.formats).toEqual(['csv', 'xlsx']);
    expect(props.compact).toBe(true);
  });
});

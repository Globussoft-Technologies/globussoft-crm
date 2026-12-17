import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import WebFormLeadsModal from '../components/WebFormLeadsModal';
import { fetchApi, getActiveTenantId, getAuthToken } from '../utils/api';
vi.mock('../utils/api', () => ({ fetchApi: vi.fn(), getActiveTenantId: vi.fn(), getAuthToken: vi.fn() }));
const form = { id: 7, name: 'Brand intake' };
beforeEach(() => {
  vi.clearAllMocks();
  getAuthToken.mockReturnValue('test-token');
  getActiveTenantId.mockReturnValue(42);
});
test('shows dynamic fields, separate source and medium, dates and backend pagination/search', async () => {
  fetchApi.mockResolvedValue({ fields: [{ id: 's', label: 'Source' }, { id: 'm', label: 'Medium' }], total: 26,
  leads: [
    { id: 1, contactId: 7, isLead: true, values: ['Website', 'Google'], createdAt: '2026-01-01', updatedAt: '2026-02-01' },
    { id: 4, contactId: 8, isLead: true, isDuplicate: true, values: ['Duplicate Website', 'Same campaign'], createdAt: '2026-01-04', updatedAt: '2026-02-04' },
    { id: 5, contactId: 9, isLead: true, isDuplicate: true, values: ['Duplicate Website', 'Same campaign'], createdAt: '2026-01-05', updatedAt: '2026-02-05' },
    { id: 2, values: ['Deleted Website', 'Old campaign'], createdAt: '2026-01-02', updatedAt: '2026-02-02', deletedAt: '2026-02-03' },
    { id: 3, values: ['Missing Lead', 'Unlinked campaign'], createdAt: '2026-01-03', updatedAt: '2026-02-03', contactId: null, isLead: false },
  ] });
  const close = vi.fn();
  render(<WebFormLeadsModal form={form} onClose={close} />);
  expect(await screen.findByText('Google')).toBeInTheDocument();
  expect(screen.getByText('Blue rows share the same email.').closest('[title]')).toHaveAttribute('title', 'Blue rows share the same submitted email in this form. Red rows have a deleted, missing, or inaccessible related record.');
  for (const name of ['Source', 'Medium', 'Created', 'Last Updated']) expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
  expect(screen.getByText('01 Jan 2026, 12:00 AM')).toBeInTheDocument();
  const presentRow = screen.getByText('Website').closest('tr');
  expect(presentRow).not.toHaveStyle({ color: '#1d4ed8' });
  const duplicateRows = screen.getAllByText('Duplicate Website').map((cell) => cell.closest('tr'));
  duplicateRows.forEach((row) => expect(row).toHaveStyle({ color: '#1d4ed8', backgroundColor: 'rgba(59, 130, 246, 0.1)' }));
  const deletedRow = screen.getByText('Deleted Website').closest('tr');
  expect(deletedRow).toHaveAttribute('title', 'Marked red: unavailable in Leads. This lead was deleted from Leads');
  expect(deletedRow).toHaveStyle({ color: '#b91c1c' });
  expect(deletedRow).toHaveStyle({ display: 'table-row' });
  expect(screen.getByText('Deleted Website').closest('td')).toHaveStyle({ overflowWrap: 'break-word', wordBreak: 'normal' });
  expect(screen.getByText('Missing Lead').closest('tr')).toHaveAttribute('title', 'Marked red: unavailable in Leads. This submission no longer has a lead record in Leads');
  fireEvent.click(screen.getByRole('button', { name: 'Go to page 2', exact: true }));
  await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/forms/7/leads?page=2&limit=10&search='));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Priya' } });
  await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/forms/7/leads?page=1&limit=10&search=Priya'));
  fireEvent.click(screen.getByLabelText('Close dialog'));
  expect(close).toHaveBeenCalled();
});
test('renders empty and error states', async () => {
  let leadRequestCount = 0;
  fetchApi.mockImplementation((url) => {
    if (url === '/api/table-column-prefs/leads') return Promise.resolve({ availableColumns: [] });
    leadRequestCount += 1;
    return leadRequestCount === 1
      ? Promise.resolve({ fields: [], leads: [], total: 0 })
      : Promise.reject(new Error('Request failed'));
  });
  render(<WebFormLeadsModal form={form} onClose={() => {}} />);
  expect(await screen.findByText('No leads found for this web form.')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } });
  expect(await screen.findByRole('alert')).toHaveTextContent('Request failed');
});
test('keeps six-lead rows compact and sizes the modal to its content', async () => {
  fetchApi.mockImplementation((url) => url === '/api/table-column-prefs/leads'
    ? Promise.resolve({ availableColumns: [] })
    : Promise.resolve({ fields: [{ id: 'name', label: 'Name' }], total: 6,
      leads: Array.from({ length: 6 }, (_, index) => ({ id: index + 1, values: [`Lead ${index + 1}`] })) }));
  render(<WebFormLeadsModal form={form} onClose={() => {}} />);
  await screen.findByText('Lead 6');
  expect(document.querySelector('.web-form-leads-table')).not.toHaveStyle({ minHeight: '100%' });
  expect(screen.getByRole('dialog', { name: /Leads — Brand intake/ })).not.toHaveStyle({ height: '80vh' });
});
test('groups configured web-form fields with audit columns and leaves unrelated Lead fields as extra', async () => {
  fetchApi.mockImplementation((url) => {
    if (url === '/api/table-column-prefs/leads') return Promise.resolve({
      availableColumns: [
        { key: 'name', label: 'Name' },
        { key: 'phone', label: 'Phone' },
        { key: 'webForm', label: 'Web Form' },
        { key: 'createdAt', label: 'Created' },
        { key: 'lastUpdated', label: 'Last Updated' },
        { key: 'cf_budget', label: 'Budget' },
        { key: 'actions', label: 'Actions' },
      ],
    });
    return Promise.resolve({
      fields: [
        { id: 'full-name', sourceKind: 'contact', sourceKey: 'name', label: 'Full Name', fieldType: 'text' },
        { id: 'project-budget', sourceKind: 'lead_custom', sourceKey: 'budget', label: 'Project Budget', fieldType: 'number' },
        { id: 'visitor-note', sourceKind: 'custom', sourceKey: 'visitorNote', label: 'Visitor Note', fieldType: 'textarea' },
      ],
      leads: [],
      total: 4,
    });
  });
  const csvBlob = new Blob(['Name\r\nPriya'], { type: 'text/csv' });
  const fetchDownload = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, blob: async () => csvBlob });
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:web-form-leads');
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const clickDownload = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

  render(<WebFormLeadsModal form={form} onClose={() => {}} />);
  const exportButton = await screen.findByRole('button', { name: 'Export Leads' });
  await waitFor(() => expect(exportButton).not.toBeDisabled());
  fireEvent.click(exportButton);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Export as CSV' }));

  const chooser = await screen.findByRole('dialog', { name: 'Choose export columns' });
  const webFormFields = within(chooser).getByRole('region', { name: 'Web form fields' });
  const extraFields = within(chooser).getByRole('region', { name: 'Extra fields' });
  const selectAllColumns = within(chooser).getByRole('checkbox', { name: 'Select all columns' });
  const selectAllWebFormFields = within(webFormFields).getByRole('checkbox', { name: 'Select all Web Form Fields' });
  const selectAllExtraFields = within(extraFields).getByRole('checkbox', { name: 'Select all Extra Fields' });
  expect(selectAllColumns).toBeChecked();
  expect(selectAllWebFormFields).toBeChecked();
  expect(selectAllExtraFields).toBeChecked();

  fireEvent.click(selectAllWebFormFields);
  expect(selectAllWebFormFields).not.toBeChecked();
  expect(within(webFormFields).getByRole('checkbox', { name: 'Web Form' })).not.toBeChecked();
  expect(within(extraFields).getByRole('checkbox', { name: 'Phone' })).toBeChecked();
  expect(selectAllColumns).not.toBeChecked();
  fireEvent.click(selectAllWebFormFields);
  expect(selectAllWebFormFields).toBeChecked();

  fireEvent.click(selectAllExtraFields);
  expect(selectAllExtraFields).not.toBeChecked();
  expect(within(extraFields).getByRole('checkbox', { name: 'Phone' })).not.toBeChecked();
  expect(within(webFormFields).getByRole('checkbox', { name: 'Web Form' })).toBeChecked();
  fireEvent.click(selectAllColumns);
  expect(selectAllColumns).toBeChecked();
  expect(selectAllExtraFields).toBeChecked();

  for (const label of ['Web Form', 'Created', 'Last Updated', 'Full Name', 'Project Budget', 'Visitor Note']) {
    expect(within(webFormFields).getByRole('checkbox', { name: label })).toBeChecked();
    expect(within(extraFields).queryByRole('checkbox', { name: label })).not.toBeInTheDocument();
  }
  for (const label of ['Phone']) {
    expect(within(extraFields).getByRole('checkbox', { name: label })).toBeChecked();
    expect(within(webFormFields).queryByRole('checkbox', { name: label })).not.toBeInTheDocument();
  }
  expect(within(extraFields).queryByRole('checkbox', { name: 'Name' })).not.toBeInTheDocument();
  expect(within(extraFields).queryByRole('checkbox', { name: 'Budget' })).not.toBeInTheDocument();
  expect(within(chooser).queryByRole('checkbox', { name: 'Actions' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search export columns' }), { target: { value: 'Budget' } });
  expect(screen.getByRole('checkbox', { name: 'Project Budget' })).toBeChecked();
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search export columns' }), { target: { value: '' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Full Name' }));
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

  await waitFor(() => expect(fetchDownload).toHaveBeenCalledWith('/api/forms/7/leads/export.csv?columns=webForm%2CcreatedAt%2ClastUpdated%2Cfield%3Aproject-budget%2Cfield%3Avisitor-note%2Cphone', {
    credentials: 'include',
    headers: { Authorization: 'Bearer test-token', 'X-Active-Tenant': '42' },
  }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Export Leads' })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: 'Export Leads' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Export as Excel' }));
  await screen.findByRole('dialog', { name: 'Choose export columns' });
  fireEvent.click(screen.getByRole('button', { name: 'Export XLSX' }));
  await waitFor(() => expect(fetchDownload).toHaveBeenCalledWith('/api/forms/7/leads/export.xlsx?columns=webForm%2CcreatedAt%2ClastUpdated%2Cfield%3Afull-name%2Cfield%3Aproject-budget%2Cfield%3Avisitor-note%2Cphone', {
    credentials: 'include',
    headers: { Authorization: 'Bearer test-token', 'X-Active-Tenant': '42' },
  }));
  expect(createObjectURL).toHaveBeenCalledWith(csvBlob);
  expect(clickDownload).toHaveBeenCalledTimes(2);
  expect(revokeObjectURL).toHaveBeenCalledTimes(2);

  fetchDownload.mockRestore();
  createObjectURL.mockRestore();
  revokeObjectURL.mockRestore();
  clickDownload.mockRestore();
});

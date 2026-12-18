// Use the shared contexts without importing the application's route tree.
vi.mock('../App', () => import('../appContexts'));

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act, within } from "@testing-library/react";
import CsvImportExportToolbar, { formatImportedLeadTimestamp, importReportBaseName } from "../components/wellness/CsvImportExportToolbar";
import * as XLSX from "xlsx";
import { AuthContext } from '../appContexts';

const { fetchApiMock } = vi.hoisted(() => ({
  fetchApiMock: vi.fn(),
}));

const notify = {
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(),
};

const fetchMock = vi.fn();

it('shows imported lead timestamps in the Leads table timezone and format', () => {
  expect(formatImportedLeadTimestamp('Created at', '2026-03-04 23:59:05 UTC', 'Asia/Kolkata'))
    .toBe('05 Mar 2026, 5:29 AM');
  expect(formatImportedLeadTimestamp('Last Updated', '2026-03-04 23:59:05 UTC', 'Asia/Kolkata'))
    .toBe('05 Mar 2026, 5:29 AM');
  expect(formatImportedLeadTimestamp('Status', 'New', 'Asia/Kolkata')).toBe('New');
  expect(formatImportedLeadTimestamp('Created at', '2026-03-04 23:59:05 UTC', 'Asia/Kolkata', {
    currentCreatedAt: '2026-03-05T06:00:00.000Z',
  })).toBe('05 Mar 2026, 11:30 AM');
});

it('uses Leads in downloaded Generic CRM import report names', () => {
  expect(importReportBaseName('Contacts12_random_500.csv', true)).toBe('leads12_random_500');
  expect(importReportBaseName('prospects.csv', true)).toBe('leads-prospects');
  expect(importReportBaseName('contacts.csv', false)).toBe('contacts');
});

it('renders an imported lead with the saved CRM timestamp in the supplied workspace timezone', async () => {
  fetchApiMock.mockImplementation((url) => {
    if (url === '/api/csv/contacts/import-history') return Promise.resolve([{
      id: 1, fileName: 'leads.csv', inserted: 1, updated: 0, skipped: 0, errors: 0,
      contacts: [{ id: 1 }],
    }]);
    if (url === '/api/csv/contacts/import-history/1/report?format=json&scope=leads') return Promise.resolve({
      columns: ['Name', 'Created at'],
      rows: [{ values: { Name: 'Roshni', 'Created at': '2026-03-04 23:59:05 UTC' },
        leadState: 'active', duplicate: false, currentCreatedAt: '2026-03-04T23:59:05.000Z' }],
    });
    return Promise.resolve({});
  });
  render(<CsvImportExportToolbar entity="contacts" label="Leads" combinedMenu genericLeadWizard genericCrm genericLeadTimeZone="Asia/Kolkata" />);
  fireEvent.click(screen.getByRole('button', { name: 'Import & export' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'View import history' }));
  const history = await screen.findByRole('dialog', { name: 'Past imports' });
  fireEvent.click(within(history).getByRole('button', { name: 'View leads' }));
  const details = await screen.findByRole('dialog', { name: 'Leads from leads.csv' });
  expect(within(details).getByText('05 Mar 2026, 5:29 AM')).toBeInTheDocument();
});

vi.mock("../utils/api", () => ({
  fetchApi: fetchApiMock,
  getAuthToken: vi.fn(() => "test-token"),
}));

vi.mock("../utils/notify", () => ({
  useNotify: () => notify,
}));

beforeEach(() => {
  notify.error.mockReset();
  notify.success.mockReset();
  notify.info.mockReset();
  notify.confirm.mockReset();
  fetchMock.mockReset();
  fetchApiMock.mockReset();
  fetchApiMock.mockResolvedValue({
    headers: ["name"],
    thresholds: { rows: 5000, bytes: 5 * 1024 * 1024 },
  });
  vi.stubGlobal("fetch", fetchMock);

  if (typeof URL.createObjectURL !== "function") {
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(() => "blob:mock"),
    });
  } else {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock");
  }

  if (typeof URL.revokeObjectURL !== "function") {
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  } else {
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("CsvImportExportToolbar", () => {
  const renderStatusImport = (genericCrm = true, role = 'ADMIN') => render(
    <AuthContext.Provider value={{ user: { userId: 7, role }, tenant: { id: 12, vertical: genericCrm ? 'generic' : 'wellness' } }}>
    <CsvImportExportToolbar entity="contacts" label="Leads" genericLeadWizard genericCrm={genericCrm} skipMeta
      formats={['csv', 'xlsx']}
      mappingFields={[{ key: 'name', label: 'Name' }, { key: 'status', label: 'Status' }]}
      endpoints={{ import: '/api/csv/contacts/import.csv' }} />
    </AuthContext.Provider>,
  );

  const uploadStatuses = async (statuses, format = 'csv') => {
    fireEvent.click(screen.getByRole('button', { name: /^Import Leads$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Next$/i }));
    const rows = [['name', 'Status'], ...statuses.map((status) => ['Priya Sharma', status])];
    let file;
    if (format === 'xlsx') {
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Leads');
      const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
      file = new File([buffer], 'leads.xlsx');
      Object.defineProperty(file, 'arrayBuffer', { value: async () => buffer });
    } else {
      const csv = rows.map((row) => row.join(',')).join('\n');
      file = new File([csv], 'leads.csv', { type: 'text/csv' });
      Object.defineProperty(file, 'text', { value: async () => csv });
    }
    fireEvent.change(screen.getByLabelText('Select CSV or Excel file'), { target: { files: [file] } });
    await screen.findByRole('checkbox', { name: 'Import Status' });
  };

  it.each(['csv', 'xlsx'])('warns and blocks Generic %s imports for unknown statuses beyond the preview rows', async (format) => {
    fetchApiMock.mockResolvedValue({});
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ imported: 11, errors: [] }) });
    renderStatusImport();
    await uploadStatuses([...Array(10).fill('New'), 'Awaiting review'], format);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Import Status' }).parentElement).not.toHaveClass('generic-import-status-warning-row');
    expect(screen.getByLabelText('Mapped Status')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Review unknown statuses for Status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage lead statuses' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(/Awaiting review.*manage your lead statuses first/);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Back to mapping' }));

    // An excluded status column is not imported and must not block the file.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Import Status' }));
    expect(screen.getByRole('checkbox', { name: 'Import Status' }).parentElement).not.toHaveClass('generic-import-status-warning-row');
    expect(screen.getByRole('button', { name: 'Go to next page to see preview' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import', exact: true }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/csv/contacts/import.csv', expect.objectContaining({ method: 'POST' })));
    const formData = fetchMock.mock.calls[0][1].body;
    expect(JSON.parse(formData.get('mapping'))).not.toHaveProperty('Status');
    const uploadedCsv = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(formData.get('file'));
    });
    expect(uploadedCsv).not.toContain('Status');
    expect(uploadedCsv).not.toContain('Awaiting review');
  });

  it.each(['pending', 'failed'])('blocks import when status verification is %s', async (state) => {
    let finishLoading;
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/tenant-settings/generic.leadStatusStages') {
        return state === 'failed' ? Promise.reject(new Error('Settings unavailable'))
          : new Promise((resolve) => { finishLoading = resolve; });
      }
      return Promise.resolve({});
    });
    renderStatusImport();
    await uploadStatuses(['New']);
    const next = screen.getByRole('button', { name: 'Go to next page to see preview' });
    next.focus();
    fireEvent.click(next);
    const warning = await screen.findByRole('alertdialog');
    expect(warning).toHaveAccessibleName('Manage lead statuses before importing');
    expect(warning).toHaveAccessibleDescription('Lead statuses could not be verified. Please reload and try again.');
    expect(warning).toHaveFocus();
    expect(screen.getByTestId('generic-import-modal')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('button', { name: 'Manage lead statuses' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.keyDown(warning, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(next).toHaveFocus();
    expect(screen.getByTestId('generic-import-modal')).not.toHaveAttribute('aria-hidden');
    if (finishLoading) await act(async () => finishLoading({}));
  });

  it('opens the existing status editor from the warning and continues the same import after saving', async () => {
    fetchApiMock.mockResolvedValue({});
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ imported: 1, errors: [] }) });
    renderStatusImport();
    await uploadStatuses(['Awaiting review']);
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Awaiting review');
    fireEvent.click(screen.getByRole('button', { name: 'Manage lead statuses' }));
    expect(await screen.findByRole('dialog', { name: 'Customize lead statuses' })).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add status', exact: true }));
    fireEvent.change(screen.getByLabelText('Stage 7 status 1 name'), { target: { value: 'Awaiting review' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save statuses' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Customize lead statuses' })).not.toBeInTheDocument());
    expect(fetchApiMock).toHaveBeenCalledWith('/api/tenant-settings/generic.leadStatusStages', expect.objectContaining({ method: 'PUT' }));
    expect(screen.getByRole('checkbox', { name: 'Import Status' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Import Status' }).parentElement).not.toHaveClass('generic-import-status-warning-row');
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/csv/contacts/import.csv', expect.objectContaining({ method: 'POST' })));
  });

  it('keeps the import blocked when the status editor is cancelled', async () => {
    fetchApiMock.mockResolvedValue({});
    renderStatusImport();
    await uploadStatuses(['Awaiting review']);
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manage lead statuses' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
    expect(screen.getByLabelText('Mapped Status')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Awaiting review');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retains status-management permissions in the import warning', async () => {
    fetchApiMock.mockResolvedValue({});
    renderStatusImport(true, 'USER');
    await uploadStatuses(['Awaiting review']);
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Ask an administrator');
    expect(screen.queryByRole('button', { name: 'Manage lead statuses' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps blank, configured, and legacy Generic statuses importable', async () => {
    fetchApiMock.mockResolvedValue({});
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ imported: 8, errors: [] }) });
    renderStatusImport();
    await uploadStatuses(['', 'New', 'Lead', 'Contacted', 'Qualified', 'Prospect', 'Customer', 'Junk']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to next page to see preview' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import', exact: true }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/csv/contacts/import.csv', expect.objectContaining({ method: 'POST' })));
  });

  it.each(['csv', 'xlsx'])('matches configured custom status names regardless of capitalization in %s imports', async (format) => {
    const stages = ['Lord', 'Not required', 'Bad'].map((label, index) => ({
      id: `custom-${index}`, title: label,
      options: [{ id: `custom-${index}`, label, status: `saved-${index}`, negative: false }],
    }));
    fetchApiMock.mockImplementation(async (url) => url === '/api/tenant-settings/generic.leadStatusStages'
      ? { value: JSON.stringify(stages) } : {});
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ imported: 7, errors: [] }) });
    renderStatusImport();
    await uploadStatuses(['Lord', 'lord', 'LORD', 'not required', 'NOT REQUIRED', 'bad', 'BAD'], format);
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import', exact: true }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/csv/contacts/import.csv', expect.objectContaining({ method: 'POST' })));
  });

  it('does not apply Generic status warnings to other import flows', async () => {
    fetchApiMock.mockResolvedValue({});
    renderStatusImport(false);
    await uploadStatuses(['Awaiting review']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Go to next page to see preview' })).toBeEnabled();
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/tenant-settings/generic.leadStatusStages', expect.anything());
  });

  it("uses an opt-in Leads download filename without changing the contacts endpoint", async () => {
    let downloadedName = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function captureDownload() {
      downloadedName = this.download;
    });
    fetchMock.mockResolvedValue({ ok: true, blob: async () => new Blob(["name\nPriya Sharma\n"]) });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        downloadBaseName="leads"
        endpoints={{ export: "/api/csv/contacts/export.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Export Leads as CSV" }));

    await waitFor(() => expect(downloadedName).toMatch(/^leads-\d{4}-\d{2}-\d{2}\.csv$/));
    expect(fetchMock).toHaveBeenCalledWith("/api/csv/contacts/export.csv", expect.any(Object));
  });

  it("uses an opt-in fully opaque import modal surface", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        opaqueModal
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Import Leads" }));

    const dialog = await screen.findByRole("dialog", { name: "Import Leads from CSV" });
    expect(dialog.querySelector(".glass")).toHaveStyle({ background: "var(--modal-bg, #ffffff)", opacity: "1" });
    const template = screen.getByRole('button', { name: 'Download CSV template' });
    expect(template).toHaveClass('generic-import-template-download');
  });

  it("uses the Leads base name for the downloadable import template", async () => {
    let downloadedName = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function captureDownload() {
      downloadedName = this.download;
    });
    fetchMock.mockResolvedValue({ ok: true, blob: async () => new Blob(["name,email\n"]) });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        downloadBaseName="leads"
        endpoints={{ template: "/api/csv/contacts/template.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Import Leads" }));
    fireEvent.click(await screen.findByRole("button", { name: "Download CSV template" }));

    await waitFor(() => expect(downloadedName).toBe("leads-template.csv"));
    expect(fetchMock).toHaveBeenCalledWith("/api/csv/contacts/template.csv", expect.any(Object));
  });

  it('combines import and export into one menu without losing format choices', async () => {
    render(<CsvImportExportToolbar entity="contacts" label="Leads" combinedMenu genericLeadWizard formats={['csv', 'xlsx']} leadCountForMenu={3} />);
    expect(screen.queryByRole('button', { name: 'Import leads' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Import & export' }));
    expect(screen.getByRole('menuitem', { name: 'Import leads' })).toBeInTheDocument();
    expect(screen.getByText('3 leads')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Export leads' })).toHaveAttribute('aria-description', '3 leads will be exported');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export leads' }));
    expect(screen.getByRole('menuitem', { name: 'CSV' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Excel (XLSX)' })).toBeInTheDocument();
  });

  it("posts resolved lead IDs when the caller scopes an export", async () => {
    const getExportBody = vi.fn().mockResolvedValue({
      leadIds: [12, 18],
      columns: [{ key: "cf_referral_source", label: "Referral Source" }],
    });
    fetchMock.mockResolvedValue({
      ok: true,
      blob: async () => new Blob(["id,name\n12,Selected Lead\n"]),
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        combinedMenu
        formats={["csv", "xlsx"]}
        getExportBody={getExportBody}
        exportColumnOptions={[
          { key: "name", label: "Name" },
          { key: "cf_referral_source", label: "Referral Source" },
        ]}
        endpoints={{ export: "/api/csv/contacts/export.csv" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Import & export" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Export leads" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "CSV" }));
    expect(await screen.findByRole("dialog", { name: "Choose export columns" })).toBeInTheDocument();
    expect(await screen.findByText("2 leads will be exported")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Name" }));
    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/csv/contacts/export.csv?format=csv",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer test-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          leadIds: [12, 18],
          columns: [{ key: "cf_referral_source", label: "Referral Source" }],
        }),
      }),
    ));
    expect(getExportBody).toHaveBeenCalledWith("csv", ["name", "cf_referral_source"]);
  });

  it("lets users select every available Leads column", async () => {
    const getExportBody = vi.fn().mockResolvedValue({
      leadIds: [12],
      columns: [{ key: "name", label: "Name" }, { key: "email", label: "Email" }],
    });
    fetchMock.mockResolvedValue({ ok: true, blob: async () => new Blob(["ok"]) });
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        combinedMenu
        formats={["csv", "xlsx"]}
        getExportBody={getExportBody}
        exportColumnOptions={[{ key: "name", label: "Name" }, { key: "email", label: "Email" }]}
        endpoints={{ export: "/api/csv/contacts/export.csv" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Import & export" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Export leads" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "CSV" }));
    await screen.findByRole("dialog", { name: "Choose export columns" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Name" }));
    expect(screen.getByRole("checkbox", { name: "Select all columns" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all columns" }));
    expect(screen.getByRole("checkbox", { name: "Name" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Email" })).toBeChecked();
  });

  it("groups shown and hidden columns and lets users select either group", async () => {
    const getExportBody = vi.fn().mockResolvedValue({ leadIds: [12], columns: [] });
    fetchMock.mockResolvedValue({ ok: true, blob: async () => new Blob(["ok"]) });
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        combinedMenu
        formats={["csv", "xlsx"]}
        getExportBody={getExportBody}
        exportColumnOptions={[
          { key: "name", label: "Name", shownInTable: true },
          { key: "phone", label: "Phone", shownInTable: true },
          { key: "email", label: "Email", shownInTable: false },
          { key: "cf_campaign", label: "Campaign", shownInTable: false },
        ]}
        endpoints={{ export: "/api/csv/contacts/export.csv" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Import & export" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Export leads" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "CSV" }));
    const chooserDialog = await screen.findByRole("dialog", { name: "Choose export columns" });
    expect(chooserDialog.firstElementChild).toHaveStyle({ maxHeight: 'min(760px, calc(100vh - 32px))' });
    expect(await screen.findByText("1 lead will be exported")).toBeInTheDocument();

    const shownGroup = screen.getByRole("group", { name: "Shown in table" });
    const hiddenGroup = screen.getByRole("group", { name: "Hidden columns" });
    expect(shownGroup).toBeInTheDocument();
    expect(hiddenGroup).toBeInTheDocument();
    const selectionOptions = screen.getByTestId("export-column-selection-options");
    expect(within(selectionOptions).getByText("Select all")).toBeInTheDocument();
    expect(within(shownGroup).getByRole("heading", { name: "Shown in table" }).parentElement).toHaveTextContent("2 of 2");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all columns" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select columns shown in table" }));
    expect(screen.getByRole("checkbox", { name: "Name" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Phone" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Email" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Campaign" })).not.toBeChecked();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select columns that are hidden" }));
    expect(screen.getByRole("checkbox", { name: "Email" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Campaign" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all columns" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select columns that are hidden" }));
    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(getExportBody).toHaveBeenCalledWith("csv", ["name", "phone", "email", "cf_campaign"]);
    expect(JSON.parse(fetchMock.mock.calls.at(-1)[1].body).columns).toEqual([
      { key: "email", label: "Email" },
      { key: "cf_campaign", label: "Campaign" },
    ]);
  });

  it("searches export columns without losing selections and keeps select-all scoped to the full list", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        combinedMenu
        formats={["csv", "xlsx"]}
        getExportBody={vi.fn().mockResolvedValue({ leadIds: [12], columns: [] })}
        exportColumnOptions={[
          { key: "name", label: "Name" },
          { key: "email", label: "Email" },
          { key: "cf_referral_source", label: "Referral Source" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Import & export" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Export leads" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "CSV" }));
    await screen.findByRole("dialog", { name: "Choose export columns" });

    const search = screen.getByRole("searchbox", { name: "Search export columns" });
    fireEvent.change(search, { target: { value: "referral" } });
    expect(screen.getByRole("checkbox", { name: "Referral Source" })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "Name" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Referral Source" }));

    fireEvent.change(search, { target: { value: "no matching column" } });
    expect(screen.getByText("No columns match your search.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all columns" }));
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.getByRole("checkbox", { name: "Name" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Email" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Referral Source" })).toBeChecked();
  });

  it("shows the newest Generic CRM import from backend history instead of session storage", async () => {
    window.sessionStorage.setItem("generic-crm-latest-import", JSON.stringify({
      fileName: "stale-local.csv",
      inserted: 99,
      updated: 0,
      skipped: 0,
      errors: 0,
      completedAt: "2025-01-01T00:00:00.000Z",
    }));
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/csv/contacts/import-history") {
        return Promise.resolve([
          { id: 2, fileName: "latest-backend.csv", inserted: 4, updated: 2, skipped: 1, errors: 1, completedAt: "2026-12-01T10:00:00.000Z", contacts: [{ id: 22, action: "created", name: "Latest Lead" }] },
          { id: 1, fileName: "older-backend.csv", inserted: 3, updated: 0, skipped: 0, errors: 0, completedAt: "2026-11-30T10:00:00.000Z" },
        ]);
      }
      return Promise.resolve({});
    });

    render(<CsvImportExportToolbar entity="contacts" label="Leads" combinedMenu genericLeadWizard genericCrm />);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/csv/contacts/import-history", { silent: true }));
    fireEvent.click(screen.getByRole("button", { name: "Import & export" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "View recent import status" }));

    const dialog = await screen.findByRole("dialog", { name: "Your recent import" });
    expect(dialog.firstElementChild).toHaveStyle({
      background: "var(--modal-bg, #fff)",
      color: "var(--text-primary)",
      maxHeight: "calc(100dvh - 32px)",
    });
    expect(within(dialog).getByText("latest-backend.csv")).toBeInTheDocument();
    expect(within(dialog).queryByText("stale-local.csv")).not.toBeInTheDocument();
    expect(within(dialog).queryByText("older-backend.csv")).not.toBeInTheDocument();
    expect(within(dialog).getByText("4")).toBeInTheDocument();
    expect(within(dialog).getByText("2")).toBeInTheDocument();
    const recentTable = within(dialog).getByTestId("generic-recent-import-table");
    expect(within(recentTable).getByRole("columnheader", { name: "Status" })).toHaveStyle({
      background: "var(--modal-bg, #ffffff)",
      color: "var(--text-primary)",
    });
    expect(within(dialog).getByRole("button", { name: "Close recent import" })).toHaveStyle({
      background: "var(--subtle-bg)",
      color: "var(--text-primary)",
    });
    expect(within(recentTable).getAllByRole("columnheader").map((header) => header.getAttribute("aria-label"))).toEqual(["Import label", "Created", "Updated", "Skipped", "Errors", "Status", "Imported at", "Leads"]);
    expect(within(recentTable).getAllByRole("row")).toHaveLength(2);
    expect(within(recentTable).getByRole("button", { name: "Choose download format for latest-backend.csv" })).toBeInTheDocument();
    expect(within(recentTable).getByRole("button", { name: "View leads" })).toBeInTheDocument();
    const createdHeader = within(recentTable).getByRole("columnheader", { name: "Created" });
    fireEvent.pointerDown(within(recentTable).getByRole("separator", { name: "Resize recent Created column" }), { clientX: 100 });
    fireEvent.pointerMove(document, { clientX: 150 });
    fireEvent.pointerUp(document);
    expect(createdHeader).toHaveStyle({ width: "190px", minWidth: "190px", maxWidth: "190px" });
    window.sessionStorage.removeItem("generic-crm-latest-import");
  });

  it("keeps the Generic CRM import-history header fixed and uses lead terminology", async () => {
    fetchMock.mockResolvedValue({ ok: true, blob: async () => new Blob(["report"]) });
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/csv/contacts/import-history") {
        return Promise.resolve([{
          id: 1,
          fileName: "leads.csv",
          inserted: 1,
          updated: 1,
          skipped: 1,
          errors: 1,
          columns: ["Name", "Email", "Created at"],
          completedAt: "2026-11-30T10:00:00.000Z",
          contacts: [
            { id: "lead-1", action: "created", importData: { Name: "Asha Patel", Email: "asha@example.com", "Created at": "2026-03-04 23:59:05 UTC" } },
            { id: "lead-2", action: "updated", importData: { Name: "Arjun Mehta", Email: "arjun@example.com", "Created at": "2026-03-04 23:59:05 UTC" } },
          ],
          errorRows: [{ rowNumber: 2, field: "Email", reason: "Invalid email", data: { Name: "Rejected Lead", Email: "invalid", "Created at": "2026-03-04 23:59:05 UTC" } }],
        }]);
      }
      if (url === "/api/csv/contacts/import-history/1/report?format=json&scope=leads") {
        return Promise.resolve({
          columns: ["Id", "Name", "Email", "Department", "UTM Campaign Content", "Tags"],
          rows: [
            { values: { Id: "4.02201E+11", Name: "Asha Patel", Email: "asha@example.com", Department: "Sales", "UTM Campaign Content": "Autumn launch", Tags: "Not able to reach" }, leadState: "active", duplicate: false },
            { values: { Id: "4.02202E+11", Name: "Arjun Mehta", Email: "arjun@example.com", Department: "Support", "UTM Campaign Content": "Autumn launch", Tags: "JUNK" }, leadState: "active", duplicate: true },
            { values: { Id: "4.02203E+11", Name: "Priya Sharma", Email: "priya@example.com", Department: "Finance", "UTM Campaign Content": "Winter launch", Tags: "Follow up" }, leadState: "unavailable", duplicate: false },
          ],
        });
      }
      return Promise.resolve({});
    });
    render(<CsvImportExportToolbar entity="contacts" label="Leads" combinedMenu genericLeadWizard genericCrm genericLeadTimeZone="Asia/Kolkata" />);

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/csv/contacts/import-history", { silent: true }));
    fireEvent.click(screen.getByRole("button", { name: "Import & export" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "View import history" }));

    const historyDialog = await screen.findByRole("dialog", { name: "Past imports" });
    const historyPanel = historyDialog.firstElementChild;
    expect(historyPanel).toHaveStyle({
      background: "var(--modal-bg, #fff)",
      color: "var(--text-primary)",
      maxHeight: "calc(100dvh - 32px)",
    });
    expect(historyPanel.style.height).toBe("");
    const leadsHeader = await screen.findByRole("columnheader", { name: "Leads" });
    expect(leadsHeader).toHaveStyle({ position: "sticky", top: "0px", background: "color-mix(in srgb, var(--modal-bg, #fff) 94%, var(--text-primary) 6%)", color: "var(--text-primary)", opacity: "1" });
    expect(leadsHeader.style.right).toBe("");
    const historyTableScroll = screen.getByTestId("generic-import-history-table-scroll");
    const historyTable = screen.getByTestId("generic-import-history-table");
    expect(historyTableScroll).toHaveStyle({ overflowX: "auto", maxWidth: "100%", maxHeight: "calc(100dvh - 112px)", scrollbarGutter: "stable both-edges" });
    expect(historyTable).toHaveStyle({ width: "1420px", minWidth: "1420px", tableLayout: "fixed" });
    const createdHeader = screen.getByRole("columnheader", { name: "Created" });
    const createdResizeHandle = screen.getByRole("separator", { name: "Resize Created column" });
    fireEvent.pointerDown(createdResizeHandle, { clientX: 100 });
    fireEvent.pointerMove(document, { clientX: 160 });
    fireEvent.pointerUp(document);
    expect(createdHeader).toHaveStyle({ width: "200px", minWidth: "200px", maxWidth: "200px" });
    expect(historyTable).toHaveStyle({ width: "1480px", minWidth: "1480px" });
    expect(screen.queryByRole("columnheader", { name: "Contacts" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View leads" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View leads" }).closest("td").style.position).toBe("");
    expect(screen.queryByRole("button", { name: "View contacts" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "View created import data" }));
    const createdLeadsDialog = screen.getByRole("dialog", { name: "Created leads from leads.csv" });
    expect(within(createdLeadsDialog).getByText("Asha Patel")).toBeInTheDocument();
    expect(within(createdLeadsDialog).getByText("05 Mar 2026, 5:29 AM")).toBeInTheDocument();
    expect(within(createdLeadsDialog).getAllByRole("columnheader").slice(0, 3).map((header) => header.getAttribute("aria-label"))).toEqual(["Name", "Email", "Created at"]);
    expect(within(createdLeadsDialog).queryByText("Arjun Mehta")).not.toBeInTheDocument();
    const actionTableScroll = within(createdLeadsDialog).getByTestId("generic-import-action-table-scroll");
    const actionTable = within(createdLeadsDialog).getByTestId("generic-import-action-table");
    expect(actionTableScroll).toHaveStyle({ overflowX: "auto", overflowY: "auto", scrollbarGutter: "stable both-edges" });
    expect(actionTable).toHaveStyle({ tableLayout: "fixed", borderCollapse: "separate" });
    const nameHeader = within(createdLeadsDialog).getByRole("columnheader", { name: "Name" });
    expect(nameHeader).toHaveStyle({ position: "sticky", top: "0px", background: "#eef2ff", opacity: "1" });
    const nameResizeHandle = within(createdLeadsDialog).getByRole("separator", { name: "Resize Name column" });
    expect(nameResizeHandle).toHaveStyle({ cursor: "col-resize", borderRight: "3px solid #818cf8" });
    fireEvent.pointerDown(nameResizeHandle, { clientX: 100 });
    fireEvent.pointerMove(document, { clientX: 160 });
    fireEvent.pointerUp(document);
    expect(nameHeader).toHaveStyle({ width: "200px", minWidth: "200px", maxWidth: "200px" });
    fireEvent.click(within(createdLeadsDialog).getByRole("button", { name: "Close import action data" }));

    fireEvent.click(screen.getByRole("button", { name: "View updated import data" }));
    const updatedLeadsDialog = screen.getByRole("dialog", { name: "Updated leads from leads.csv" });
    expect(within(updatedLeadsDialog).getByText("Arjun Mehta")).toBeInTheDocument();
    expect(within(updatedLeadsDialog).getByText("05 Mar 2026, 5:29 AM")).toBeInTheDocument();
    expect(within(updatedLeadsDialog).getAllByRole("columnheader").slice(0, 3).map((header) => header.getAttribute("aria-label"))).toEqual(["Name", "Email", "Created at"]);
    expect(within(updatedLeadsDialog).queryByText("Asha Patel")).not.toBeInTheDocument();
    fireEvent.click(within(updatedLeadsDialog).getByRole("button", { name: "Close import action data" }));

    fireEvent.click(screen.getByRole("button", { name: "View skipped import data" }));
    const skippedDialog = screen.getByRole("dialog", { name: "Skipped records from leads.csv" });
    expect(within(skippedDialog).getByRole("columnheader", { name: "Name" })).toHaveStyle({ position: "sticky", background: "#eef2ff" });
    expect(within(skippedDialog).getByText("Rejected Lead")).toBeInTheDocument();
    expect(within(skippedDialog).getByText("05 Mar 2026, 5:29 AM")).toBeInTheDocument();
    expect(within(skippedDialog).getAllByRole("columnheader").slice(0, 3).map((header) => header.getAttribute("aria-label"))).toEqual(["Name", "Email", "Created at"]);
    fireEvent.click(within(skippedDialog).getByRole("button", { name: "Close import action data" }));

    fireEvent.click(screen.getByRole("button", { name: "View error import data" }));
    const errorsDialog = screen.getByRole("dialog", { name: "Errors from leads.csv" });
    expect(within(errorsDialog).getByRole("columnheader", { name: "reason" })).toHaveStyle({ position: "sticky", background: "#eef2ff" });
    expect(within(errorsDialog).getByText("Invalid email")).toBeInTheDocument();
    expect(within(errorsDialog).getByText("05 Mar 2026, 5:29 AM")).toBeInTheDocument();
    expect(within(errorsDialog).getAllByRole("columnheader").slice(0, 3).map((header) => header.getAttribute("aria-label"))).toEqual(["Name", "Email", "Created at"]);
    fireEvent.click(within(errorsDialog).getByRole("button", { name: "Close import action data" }));

    const downloadFormatButton = screen.getByRole("button", { name: "Choose download format for leads.csv" });
    expect(downloadFormatButton).toHaveTextContent("");
    expect(downloadFormatButton).toHaveStyle({ transform: "none", clipPath: "none", overflow: "visible", margin: "2px 0" });
    expect(downloadFormatButton.parentElement).toHaveStyle({ display: "flex", alignItems: "center", gap: "8px" });
    expect(downloadFormatButton.closest("td")).toHaveStyle({ overflow: "visible" });
    fireEvent.click(downloadFormatButton);
    expect(screen.getByRole("menuitem", { name: "CSV" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Excel (XLSX)" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/csv/contacts/import-history/1/report?format=xlsx&scope=successful",
      expect.objectContaining({ headers: { Authorization: "Bearer test-token" } }),
    ));
    expect(screen.queryByRole("menu", { name: "Download leads.csv format" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "View leads" }));
    expect(await screen.findByRole("heading", { name: "Leads from leads.csv" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close imported leads" })).toBeInTheDocument();
    expect(screen.getByTestId("generic-imported-leads-total")).toHaveTextContent("Total leads: 3");
    const legend = screen.getByTestId("generic-imported-leads-legend");
    expect(legend).toHaveTextContent("Blue rows are exact duplicate submissions.");
    expect(legend).toHaveTextContent("Red rows are deleted or unavailable in Leads.");
    expect(legend).toHaveStyle({ marginTop: "6px" });
    const detailsTable = screen.getByTestId("generic-imported-leads-table");
    expect(within(detailsTable).getAllByRole("columnheader").map((header) => header.getAttribute("aria-label"))).toEqual(["Id", "Name", "Email", "Department", "UTM Campaign Content", "Tags"]);
    expect(detailsTable).toHaveStyle({ overflowX: "auto", overflowY: "auto", maxWidth: "100%", scrollbarGutter: "stable both-edges" });
    expect(within(detailsTable).getByRole("table")).toHaveStyle({ tableLayout: "fixed" });
    expect(Number.parseFloat(within(detailsTable).getByRole("table").style.width)).toBeGreaterThan(900);
    expect(within(detailsTable).getByRole("columnheader", { name: "UTM Campaign Content" })).toHaveStyle({ minWidth: "216px", whiteSpace: "nowrap", overflow: "visible", textOverflow: "clip" });
    const idCell = within(detailsTable).getByText("4.02201E+11");
    const tagsCell = within(detailsTable).getByText("Not able to reach");
    expect(idCell).toHaveStyle({ minWidth: "160px", whiteSpace: "nowrap", wordBreak: "normal", overflowWrap: "normal" });
    expect(tagsCell).toHaveStyle({ minWidth: "189px", whiteSpace: "nowrap", wordBreak: "normal", overflowWrap: "normal" });
    const idHeader = within(detailsTable).getByRole("columnheader", { name: "Id" });
    expect(idHeader.style.borderRight).toBe("1px solid var(--border-color)");
    expect(idCell).toHaveStyle({ borderRight: "1px solid #e2e8f0" });
    const idResizeHandle = within(detailsTable).getByRole("separator", { name: "Resize Id column" });
    expect(idResizeHandle.style.borderRight).toBe("3px solid var(--accent-color)");
    expect(idResizeHandle).toHaveStyle({ cursor: "col-resize" });
    expect(idResizeHandle).toHaveAttribute("title", "Drag to resize Id");
    fireEvent.pointerDown(idResizeHandle, { clientX: 100 });
    fireEvent.pointerMove(document, { clientX: 180 });
    fireEvent.pointerUp(document);
    expect(idHeader).toHaveStyle({ width: "240px", minWidth: "240px", maxWidth: "240px" });
    expect(within(detailsTable).getByText("Arjun Mehta").closest("tr")).toHaveAttribute("data-duplicate", "true");
    expect(within(detailsTable).getByText("Priya Sharma").closest("tr")).toHaveAttribute("data-lead-state", "unavailable");
  });

  it("shows saved leads for an older Generic CRM updated-only import", async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/csv/contacts/import-history") {
        return Promise.resolve([{
          id: 7,
          fileName: "older-updated-leads.csv",
          inserted: 0,
          updated: 1,
          skipped: 0,
          errors: 0,
          completedAt: "2026-10-30T10:00:00.000Z",
          contacts: [{ id: "lead-7", name: "Legacy Updated Lead", email: "legacy@example.com" }],
        }]);
      }
      return Promise.resolve({});
    });

    render(<CsvImportExportToolbar entity="contacts" label="Leads" combinedMenu genericLeadWizard genericCrm />);
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/csv/contacts/import-history", { silent: true }));
    fireEvent.click(screen.getByRole("button", { name: "Import & export" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "View import history" }));
    fireEvent.click(await screen.findByRole("button", { name: "View updated import data" }));

    const dialog = screen.getByRole("dialog", { name: "Updated leads from older-updated-leads.csv" });
    expect(within(dialog).getByText("Legacy Updated Lead")).toBeInTheDocument();
    expect(within(dialog).getByText("legacy@example.com")).toBeInTheDocument();
  });

  it("renders default endpoints when no endpoint overrides are supplied", () => {
    render(<CsvImportExportToolbar entity="bookings" label="Bookings" />);

    expect(screen.getByRole("button", { name: /Export Bookings as CSV/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Import Bookings/i })).toBeInTheDocument();
  });

  it("uses endpoint overrides when provided", () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        endpoints={{
          export: "/custom/export.csv",
          template: "/custom/template.csv",
          meta: "/custom/meta",
          import: "/custom/import.csv",
          importAsync: "/custom/import-async",
          job: (jobId) => `/custom/jobs/${jobId}`,
        }}
      />,
    );

    expect(screen.getByRole("button", { name: /Export Contacts as CSV/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Import Contacts/i })).toBeInTheDocument();
  });

  it("uses the default label map for the wellness inventory entities", () => {
    render(<CsvImportExportToolbar entity="product-categories" />);

    expect(screen.getByRole("button", { name: /^Export Product Categories as CSV$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Import Product Categories$/i })).toBeInTheDocument();
  });

  it("adds a leading question mark when exporting multi-format CSV and XLSX", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      blob: async () => new Blob(["name\nexample\n"], { type: "text/csv" }),
    });

    render(
      <CsvImportExportToolbar
        entity="product-categories"
        label="Product Categories"
        formats={["csv", "xlsx"]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Export Product Categories$/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Excel \(XLSX\)$/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/wellness/csv/product-categories/export?format=xlsx",
        expect.objectContaining({
          headers: { Authorization: "Bearer test-token" },
        }),
      );
    });
  });

  it("keeps export and import menus inside a narrow viewport", () => {
    const viewportWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 36,
      right: 128,
      top: 40,
      bottom: 72,
      width: 92,
      height: 32,
      x: 36,
      y: 40,
      toJSON: () => ({}),
    });

    try {
      render(
        <CsvImportExportToolbar
          entity="contacts"
          label="Contacts"
          formats={["csv", "xlsx"]}
          genericLeadWizard
        />,
      );

      fireEvent.click(screen.getByRole("button", { name: /^Export Contacts$/i }));
      const exportMenu = screen.getByRole("menu", { name: /Export Contacts format/i });
      expect(exportMenu).toHaveStyle({ position: "fixed" });
      expect(Number.parseFloat(exportMenu.style.left)).toBeGreaterThanOrEqual(8);
      expect(Number.parseFloat(exportMenu.style.left) + Number.parseFloat(exportMenu.style.width)).toBeLessThanOrEqual(312);

      fireEvent.click(screen.getByRole("button", { name: "Import Contacts options" }));
      const importMenu = screen.getByRole("menu", { name: "Import Contacts options" });
      expect(importMenu).toHaveStyle({ position: "fixed" });
      expect(Number.parseFloat(importMenu.style.left) + Number.parseFloat(importMenu.style.width)).toBeLessThanOrEqual(312);
    } finally {
      if (viewportWidth) Object.defineProperty(window, "innerWidth", viewportWidth);
    }
  });

  it("renders export-only when allowImport is false", () => {
    render(
      <CsvImportExportToolbar entity="attendance" label="Attendance" allowImport={false} />,
    );

    expect(screen.getByRole("button", { name: /Export Attendance as CSV/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Import Attendance$/i })).toBeNull();
  });

  it("renders a theme-safe file picker in the import modal", async () => {
    render(
      <CsvImportExportToolbar
        entity="product-categories"
        label="Product Categories"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Product Categories$/i }));

    expect(await screen.findByRole("dialog", { name: /Import Product Categories from CSV/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Choose CSV file/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Download CSV template/i })).toBeInTheDocument();
  });

  it("describes column mapping only in the Generic CRM lead import wizard", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        formats={["csv", "xlsx"]}
        genericLeadWizard
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Leads$/i }));
    expect(screen.getByText("My file has information about leads")).toBeInTheDocument();
    expect(screen.queryByText("My file has information about people")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));

    expect(screen.getByText("Only CSV and Excel (XLSX) files are accepted. Review and map columns before importing.")).toBeInTheDocument();
    expect(screen.queryByText(/with these columns/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Extra columns are ignored/i)).not.toBeInTheDocument();
  });

  it("keeps the fixed-column description for non-Generic CRM imports", async () => {
    render(
      <CsvImportExportToolbar
        entity="bookings"
        label="Bookings"
        expectedHeaders={["name", "email"]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Bookings$/i }));

    expect(await screen.findByText(/with these columns/i)).toBeInTheDocument();
    expect(screen.getByText(/Extra columns are ignored/i)).toBeInTheDocument();
    expect(screen.queryByText(/map its columns to CRM lead fields/i)).not.toBeInTheDocument();
  });

  it("uses theme-aware foregrounds for the selected import card and highlighted mapping controls", async () => {
    render(<CsvImportExportToolbar entity="contacts" label="Leads" genericLeadWizard skipMeta
      mappingFields={[{ key: "email", fieldKey: "email", label: "Email", fieldType: "text" }]}
      endpoints={{ import: "/api/csv/contacts/import.csv" }} />);

    const accentForeground = "var(--accent-text, var(--text-primary, inherit))";
    fireEvent.click(screen.getByRole("button", { name: /^Import Leads$/i }));
    const leadCard = screen.getByRole("button", { name: /Leads My file has information about leads/i });
    expect(leadCard).toHaveAttribute("aria-pressed", "true");
    expect(leadCard.style.color).toBe(accentForeground);
    fireEvent.click(leadCard);
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));

    const csv = "email,Department\npriya@example.com,Sales\n";
    const file = new File([csv], "leads.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    const unmapped = await screen.findByRole("combobox", { name: "CRM field for Department" });
    expect(unmapped).toHaveValue("");
    expect(screen.getByRole("checkbox", { name: "Import Department" })).not.toBeChecked();
    expect(unmapped.parentElement.querySelector("button").style.color).toBe(accentForeground);

    const mapped = screen.getByRole("combobox", { name: "CRM field for email" });
    expect(mapped).toHaveValue("email");
    fireEvent.click(mapped.parentElement.querySelector("button"));
    const listbox = screen.getByRole("listbox", { name: "CRM field for email options" });
    const selectedOption = within(listbox).getByRole("option", { name: "Email" });
    expect(selectedOption).toHaveAttribute("aria-selected", "true");
    expect(selectedOption.style.color).toBe(accentForeground);
    fireEvent.click(selectedOption);
    expect(mapped).toHaveValue("email");
  });

  it("allows selecting the field type in the Generic lead mapping wizard", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        mappingFields={[{ key: "email", fieldKey: "email", label: "Email", fieldType: "text" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));

    const file = new File(["email\ntest@example.com\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("email\ntest@example.com\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByText("Review the mapping of your fields")).toBeInTheDocument();
    expect(screen.getByTestId("import-sample-email")).toHaveTextContent("test@example.com");
    expect(screen.queryByText(/Missing required column\(s\): name/i)).not.toBeInTheDocument();
    const fieldType = screen.getByRole("combobox", { name: "Field type for email" });
    expect(fieldType).toHaveValue("text");
    expect(fieldType).toHaveTextContent("Dropdown");
    fireEvent.change(fieldType, { target: { value: "dropdown" } });
    expect(fieldType).toHaveValue("dropdown");
  });

  it("warns immediately for the Generic CRM action column and offers a safely named custom field", async () => {
    fetchApiMock.mockImplementation((url, options) => {
      if (url === "/api/lead-custom-fields" && options?.method === "POST") {
        return Promise.resolve({ id: 91, fieldKey: "imported_action", label: "Imported action", fieldType: "text" });
      }
      if (url === "/api/lead-custom-fields") return Promise.resolve([]);
      return Promise.resolve({});
    });
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[{ key: "actions", fieldKey: "actions", label: "Actions", fieldType: "text" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const file = new File(["action\nupdated\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("action\nupdated\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByText("Action cannot be updated")).toBeInTheDocument();
    expect(screen.getByText(/system-managed CRM field/i)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Import action" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Field type for action" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Create custom field instead" }));
    const labelInput = screen.getByRole("textbox", { name: "New CRM field label" });
    expect(labelInput).toHaveValue("Imported action");
    fireEvent.change(labelInput, { target: { value: "Action" } });
    fireEvent.blur(labelInput);
    expect(await screen.findByText(/Action is a system-managed CRM field/i)).toBeInTheDocument();
    expect(labelInput).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(labelInput, { target: { value: "Imported action" } });
    fireEvent.blur(labelInput);
    expect(screen.queryByText(/Use a different name, such as Imported action/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Create field" }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith("/api/lead-custom-fields", expect.objectContaining({ method: "POST" })));
    await waitFor(() => expect(screen.queryByText("Action cannot be updated")).not.toBeInTheDocument());
    expect(screen.getByRole("checkbox", { name: "Import action" })).toBeChecked();
  });

  it("shows the same warning when Actions is manually selected as a Generic CRM mapping", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[
          { key: "email", fieldKey: "email", label: "Email", fieldType: "text" },
          { key: "actions", fieldKey: "actions", label: "Actions", fieldType: "text" },
        ]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const file = new File(["email\ntest@example.com\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("email\ntest@example.com\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByText("Review the mapping of your fields")).toBeInTheDocument();
    const crmFieldDropdown = screen.getByRole("combobox", { name: "CRM field for email" });
    fireEvent.click(crmFieldDropdown.parentElement.querySelector("button"));
    const mappingOptions = screen.getByRole("listbox", { name: "CRM field for email options" });
    fireEvent.click(within(mappingOptions).getByRole("option", { name: "Actions" }));

    expect(await screen.findByText("Action cannot be updated")).toBeInTheDocument();
    expect(screen.getByText(/system-managed CRM field/i)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Import email" })).toBeDisabled();
    expect(screen.getByLabelText("Unmapped email")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Choose another field" }));
    expect(screen.queryByText("Action cannot be updated")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "CRM field for email" })).toBeInTheDocument();
  });

  it("shows the protected-field warning when Lead ID is manually selected in Generic CRM", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[
          { key: "email", fieldKey: "email", label: "Email", fieldType: "text" },
          { key: "id", fieldKey: "id", label: "Lead ID", fieldType: "text" },
        ]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const file = new File(["email\ntest@example.com\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("email\ntest@example.com\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByText("Review the mapping of your fields")).toBeInTheDocument();
    const crmFieldDropdown = screen.getByRole("combobox", { name: "CRM field for email" });
    fireEvent.click(crmFieldDropdown.parentElement.querySelector("button"));
    const mappingOptions = screen.getByRole("listbox", { name: "CRM field for email options" });
    fireEvent.click(within(mappingOptions).getByRole("option", { name: "Lead ID" }));

    expect(await screen.findByText("Lead ID cannot be updated")).toBeInTheDocument();
    expect(screen.getByText(/Lead ID is a system-managed CRM field/i)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Import email" })).toBeDisabled();
    expect(screen.getByLabelText("Unmapped email")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create custom field instead" }));
    const labelInput = screen.getByRole("textbox", { name: "New CRM field label" });
    expect(labelInput).toHaveValue("Imported lead ID");
    fireEvent.change(labelInput, { target: { value: "Lead ID" } });
    fireEvent.blur(labelInput);
    expect(await screen.findByText(/Lead ID is a system-managed CRM field.*Imported lead ID/i)).toBeInTheDocument();
    expect(labelInput).toHaveAttribute("aria-invalid", "true");
  });

  it("keeps the CRM field picker openable after choosing another field for a Lead ID column", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[
          { key: "id", fieldKey: "id", label: "Lead ID", fieldType: "text" },
          { key: "externalId", fieldKey: "externalId", label: "External ID", fieldType: "text" },
        ]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const file = new File(["Lead ID\n402201000000\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("Lead ID\n402201000000\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByText("Lead ID cannot be updated")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Choose another field" }));

    expect(screen.queryByText("Lead ID cannot be updated")).not.toBeInTheDocument();
    const crmFieldDropdown = screen.getByRole("combobox", { name: "CRM field for Lead ID" });
    fireEvent.change(crmFieldDropdown, { target: { value: "externalId" } });
    expect(screen.getByLabelText("Mapped Lead ID")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Import Lead ID" })).toBeChecked();
  });

  it("enlarges only the Generic CRM finalize step and keeps at least three preview rows below a fixed header", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        genericLeadWizard
        genericCrm
        skipMeta
        mappingFields={[
          { key: "name", fieldKey: "name", label: "Name", fieldType: "text" },
          { key: "company", fieldKey: "company", label: "Company", fieldType: "text" },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Leads$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "name,company\nAsha Patel,Acme\nArjun Mehta,Globex\nPriya Sharma,Initech\nVikram Rao,Umbrella\n";
    const file = new File([csv], "leads.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    const initialPreviewScroller = (await screen.findByText("Preview (first 4 rows)")).nextElementSibling;
    initialPreviewScroller.scrollTop = 80;
    initialPreviewScroller.scrollLeft = 60;
    fireEvent.click(await screen.findByRole("button", { name: "Go to next page to see preview" }));

    const modal = screen.getByTestId("generic-import-modal");
    const previewScroller = screen.getByTestId("generic-import-preview-scroll");
    const actions = screen.getByTestId("generic-import-actions");
    expect(modal).toHaveStyle({ maxWidth: "1000px", height: "820px", maxHeight: "92vh" });
    expect(screen.getByRole("heading", { name: "Import Leads from CSV" })).toHaveStyle({ justifyContent: "center", textAlign: "center" });
    expect(screen.getByText(/Only CSV(?: and Excel \(XLSX\))? files are accepted\. Review and map columns before importing\./i)).toHaveStyle({ textAlign: "center" });
    expect(previewScroller).toHaveStyle({ height: "300px", maxHeight: "300px", overflow: "auto" });
    expect(previewScroller.parentElement).toHaveClass("generic-import-preview-section");
    expect(previewScroller.scrollTop).toBe(0);
    expect(previewScroller.scrollLeft).toBe(0);
    expect(actions).toHaveClass("generic-import-actions");
    expect(actions).toHaveStyle({ background: "var(--modal-bg, #ffffff)" });
    expect(within(actions).getByRole("button", { name: "Import" })).toBeEnabled();
    expect(within(previewScroller).getAllByRole("columnheader")).toHaveLength(2);
    const firstHeader = within(previewScroller).getByRole("columnheader", { name: "name" });
    expect(firstHeader).toHaveStyle({ position: "sticky", top: "0px", background: "var(--modal-bg, #ffffff)", color: "var(--text-primary, inherit)", opacity: "1", textAlign: "left" });
    expect(firstHeader.style.borderRight).toBe("1px solid var(--border-color, rgba(0,0,0,0.1))");
    expect(within(previewScroller).getByRole("columnheader", { name: "company" }).style.borderRight).toBe("");
    expect(within(previewScroller).getByText("Asha Patel").style.borderRight).toBe("1px solid var(--border-color, rgba(0,0,0,0.1))");
    const resizeHandle = within(previewScroller).getByRole("separator", { name: "Resize name preview column" });
    expect(resizeHandle).toHaveStyle({ cursor: "col-resize" });
    fireEvent.pointerDown(resizeHandle, { clientX: 100 });
    fireEvent.pointerMove(document, { clientX: 160 });
    fireEvent.pointerUp(document);
    expect(firstHeader).toHaveStyle({ width: "220px", minWidth: "220px", maxWidth: "220px" });
    expect(within(previewScroller).getAllByRole("row")).toHaveLength(5);
  });

  it("hides unchecked Generic CRM columns from the mapping preview", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        mappingFields={[
          { key: "email", fieldKey: "email", label: "Email", fieldType: "text" },
          { key: "company", fieldKey: "company", label: "Company", fieldType: "text" },
        ]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "email,company\ntest@example.com,Acme\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("checkbox", { name: "Import company" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Import company" }));

    expect(screen.getByRole("checkbox", { name: "Import company" })).not.toBeChecked();
    expect(screen.getByRole("combobox", { name: "CRM field for company" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));
    expect(await screen.findByText(/Preview \(first/i)).toBeInTheDocument();
    expect(screen.queryByText("Acme")).not.toBeInTheDocument();
    expect(screen.getByText("test@example.com")).toBeInTheDocument();
  });

  it("does not validate missing staff references from unchecked Generic CRM columns", async () => {
    let resolveCustomFields;
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ imported: 1, updated: 0, skipped: 0, errors: [], importedContacts: [] }),
    });
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/staff") return Promise.resolve([]);
      if (url === "/api/lead-custom-fields") {
        return new Promise((resolve) => { resolveCustomFields = resolve; });
      }
      return Promise.resolve({});
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Leads"
        genericLeadWizard
        genericCrm
        skipMeta
        mappingFields={[
          { key: "name", fieldKey: "name", label: "Name", fieldType: "text" },
          { key: "assignedTo", fieldKey: "assignedTo", label: "Sales owner", fieldType: "dropdown" },
          { key: "createdById", fieldKey: "createdById", label: "Created by", fieldType: "dropdown" },
          { key: "updatedById", fieldKey: "updatedById", label: "Updated by", fieldType: "dropdown" },
        ]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Leads$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "Name,Sales owner,Created by,Updated by\nAsha Patel,402000000001,402000000002,402000000003\n";
    const file = new File([csv], "leads.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findAllByText(/Not in Staff:/)).toHaveLength(3);
    ["Sales owner", "Created by", "Updated by"].forEach((header) => {
      fireEvent.click(screen.getByRole("checkbox", { name: `Import ${header}` }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));

    expect(await screen.findByText(/Preview \(first/i)).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await act(async () => { resolveCustomFields([]); });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    ["Sales owner", "Created by", "Updated by"].forEach((header) => {
      expect(screen.getByRole("checkbox", { name: `Import ${header}` })).not.toBeChecked();
    });

    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/csv/contacts/import.csv",
      expect.objectContaining({ method: "POST" }),
    ));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("prefers an exact CRM label over another field's matching internal key", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[
          { key: "createdBy", fieldKey: "createdById", label: "Created By", fieldType: "text" },
          { key: "cf_created_by_id", fieldKey: "created_by_id", label: "Created by id", fieldType: "text" },
        ]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "Created by id\n402000000000\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("combobox", { name: "CRM field for Created by id" })).toHaveValue("cf_created_by_id");
  });

  it("expands scientific notation in the mapping sample without changing the uploaded value", async () => {
    render(<CsvImportExportToolbar entity="contacts" label="Contacts" genericLeadWizard skipMeta
      mappingFields={[{ key: "id", fieldKey: "id", label: "Id", fieldType: "text" }]}
      endpoints={{ import: "/api/csv/contacts/import.csv" }} />);

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "Id\n4.02196E+11\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    const sample = await screen.findByTestId("import-sample-Id");
    expect(sample).toHaveTextContent("402196000000");
    expect(sample).not.toHaveTextContent("4.02196E+11");
  });

  it("marks only the required Generic CRM fields in the import Add staff modal", async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/staff") return Promise.resolve([]);
      if (url === "/api/roles") {
        return Promise.resolve({ roles: [{ id: 7, key: "USER", name: "User", userType: "STAFF", isActive: true }] });
      }
      if (url === "/api/lead-custom-fields" || url === "/api/csv/contacts/import-history") {
        return Promise.resolve([]);
      }
      return Promise.resolve({});
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        genericCrm
        skipMeta
        mappingFields={[{ key: "assignedTo", fieldKey: "assignedTo", label: "Sales owner", fieldType: "dropdown" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "Sales owner\nAsha Patel\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("combobox", { name: "CRM field for Sales owner" })).toHaveValue("assignedTo");
    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));
    const warning = await screen.findByRole("alertdialog", { name: "Sales owner(s) not found in Staff" });
    expect(within(warning).getByRole("button", { name: "Assign sales owner to active staff" })).toBeInTheDocument();
    fireEvent.click(within(warning).getByRole("button", { name: "Assign sales owner to active staff" }));
    const assignmentDialog = await screen.findByRole("dialog", { name: "Resolve sales owner" });
    expect(within(assignmentDialog).getByRole("button", { name: "Reassign to active staff" })).toBeInTheDocument();
    expect(within(assignmentDialog).queryByRole("button", { name: /Keep in .*'s name/ })).not.toBeInTheDocument();
    fireEvent.click(within(assignmentDialog).getByRole("button", { name: "Add Asha Patel to Staff" }));

    const dialog = await screen.findByRole("dialog", { name: "Add staff member" });
    expect(dialog.firstElementChild).toHaveStyle({
      background: "var(--modal-bg, #ffffff)",
      color: "var(--text-primary, #172033)",
    });
    const requiredControls = [
      within(dialog).getByLabelText(/^Working name/i),
      within(dialog).getByLabelText(/^Work email/i),
      within(dialog).getByLabelText(/^Temporary password/i),
      within(dialog).getByLabelText(/^Mobile number/i),
      within(dialog).getByRole("combobox", { name: /^Role/i }),
    ];
    requiredControls.forEach((control) => {
      expect(control.closest("label").querySelector('span[aria-hidden="true"]')).toHaveTextContent("*");
      expect(control).toBeRequired();
    });
    const temporaryPassword = requiredControls[2];
    const showPassword = within(dialog).getByRole("button", { name: "Show password" });
    expect(temporaryPassword).toHaveAttribute("type", "password");
    expect(showPassword.querySelector("svg")).toHaveClass("lucide-eye-off");
    fireEvent.click(showPassword);
    expect(temporaryPassword).toHaveAttribute("type", "text");
    expect(within(dialog).getByRole("button", { name: "Hide password" }).querySelector("svg"))
      .toHaveClass("lucide-eye");

    ["Job title", "Work number", "Reporting to"].forEach((label) => {
      const control = within(dialog).getByLabelText(new RegExp(`^${label}$`, "i"));
      expect(control.closest("label").querySelector('span[aria-hidden="true"]')).toBeNull();
    });

    fireEvent.change(within(dialog).getByLabelText(/^Work email/i), { target: { value: "asha@example.com" } });
    fireEvent.change(within(dialog).getByLabelText(/^Temporary password/i), { target: { value: "secret1" } });
    fireEvent.change(within(dialog).getByRole("combobox", { name: /^Role/i }), { target: { value: "7" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add staff member" }));

    expect(notify.error).toHaveBeenCalledWith("Mobile number is required.");
    expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });

  it.each([
    ["createdById", "Created by", "Creator User"],
    ["updatedById", "Updated by", "Updater User"],
  ])("prefills the Add staff name for an unmatched %s reference", async (fieldKey, label, value) => {
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/staff") return Promise.resolve([]);
      if (url === "/api/roles") {
        return Promise.resolve({ roles: [{ id: 7, key: "USER", name: "User", userType: "STAFF", isActive: true }] });
      }
      if (url === "/api/lead-custom-fields" || url === "/api/csv/contacts/import-history") {
        return Promise.resolve([]);
      }
      return Promise.resolve({});
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        genericCrm
        skipMeta
        mappingFields={[{ key: fieldKey, fieldKey, label, fieldType: "text" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const file = new File([`${label}\n${value}\n`], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(`${label}\n${value}\n`) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("combobox", { name: `CRM field for ${label}` })).toHaveValue(fieldKey);
    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));
    const warning = await screen.findByRole("alertdialog");
    fireEvent.click(within(warning).getByRole("button", { name: "Add staff" }));

    const dialog = await screen.findByRole("dialog", { name: "Add staff member" });
    expect(within(dialog).getByLabelText(/^Working name/i)).toHaveValue(value);
  });

  it("opens assignment for an inactive Created by reference", async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/staff") return Promise.resolve([{ id: 9, name: "Creator User", email: "creator@example.com", deactivatedAt: "2026-01-01T00:00:00.000Z" }]);
      if (url === "/api/lead-custom-fields" || url === "/api/csv/contacts/import-history") return Promise.resolve([]);
      return Promise.resolve({});
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        genericCrm
        skipMeta
        mappingFields={[{ key: "createdById", fieldKey: "createdById", label: "Created by", fieldType: "dropdown" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "Created by\nCreator User\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("combobox", { name: "CRM field for Created by" })).toHaveValue("createdById");
    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));

    const dialog = await screen.findByRole("dialog", { name: "Resolve created by" });
    expect(within(dialog).getByText(/Creator User is inactive/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Reassign to active staff" }));
    expect(within(dialog).getByText(/Distribute 1 created by reference/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Assign" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Add Creator User to Staff" })).not.toBeInTheDocument();
  });

  it("hides the Generic CRM sales-owner resolution scrollbar without disabling scrolling", async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/staff") return Promise.resolve([{ id: 9, name: "Tanmay Gurav", email: "tanmay@example.com", deactivatedAt: "2026-01-01T00:00:00.000Z" }]);
      if (url === "/api/lead-custom-fields" || url === "/api/csv/contacts/import-history") return Promise.resolve([]);
      return Promise.resolve({});
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        genericCrm
        skipMeta
        mappingFields={[{ key: "assignedTo", fieldKey: "assignedTo", label: "Sales owner", fieldType: "dropdown" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "Sales owner\nTanmay Gurav\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("combobox", { name: "CRM field for Sales owner" })).toHaveValue("assignedTo");
    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));

    const dialog = await screen.findByRole("dialog", { name: "Resolve sales owner" });
    expect(dialog.firstElementChild).toHaveClass("generic-sales-owner-resolution-panel");
    expect(dialog.firstElementChild).toHaveStyle({ overflowY: "auto", scrollbarWidth: "none" });
  });

  it("puts Add new field above CRM fields and prefills an editable CSV column name for Generic CRM", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        mappingFields={[
          { key: "id", fieldKey: "id", label: "Lead ID", fieldType: "text" },
          { key: "cf_id", fieldKey: "id", label: "Imported ID", fieldType: "text" },
          { key: "owner", fieldKey: "assignedTo", label: "Sales owner", fieldType: "dropdown" },
          { key: "assignedTo", fieldKey: "assignedTo", label: "Assigned To", fieldType: "dropdown" },
        ]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));

    const file = new File(["Department\nSales\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("Department\nSales\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByText("Review the mapping of your fields")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Import Department" })).not.toBeChecked();
    const crmFieldDropdown = screen.getByRole("combobox", { name: "CRM field for Department" });
    const options = Array.from(crmFieldDropdown.options).map((option) => option.textContent);
    fireEvent.click(crmFieldDropdown.parentElement.querySelector("button"));
    const mappingOptions = screen.getByRole("listbox", { name: "CRM field for Department options" });
    expect(within(mappingOptions).getByText("Total fields: 3")).toBeInTheDocument();
    expect(within(mappingOptions).getByRole("option", { name: "Lead ID" })).toBeInTheDocument();
    expect(within(mappingOptions).getByRole("option", { name: "Imported ID" })).toBeInTheDocument();
    expect(within(mappingOptions).getByRole("option", { name: "Assigned To" })).toBeInTheDocument();
    expect(options).toEqual(expect.arrayContaining(["Lead ID", "Imported ID"]));
    expect(Array.from(crmFieldDropdown.options).map((option) => option.value)).toEqual(
      expect.arrayContaining(["id", "cf_id"]),
    );
    expect(screen.getByText("＋ Department (new field)").closest("div")).toHaveAttribute("data-proposed-field", "true");

    fireEvent.click(screen.getByRole("button", { name: "Edit proposed CRM field Department" }));
    expect(await screen.findByRole("dialog", { name: "Edit field" })).toBeInTheDocument();
    const labelInput = await screen.findByRole("textbox", { name: "New CRM field label" });
    expect(labelInput).toHaveValue("Department");

    fireEvent.change(labelInput, { target: { value: "Customer department" } });
    expect(labelInput).toHaveValue("Customer department");

    fetchApiMock.mockResolvedValueOnce({
      id: 17,
      fieldKey: "customer_department",
      label: "Customer department",
      fieldType: "text",
    });
    fireEvent.click(screen.getByRole("button", { name: "Save field" }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith("/api/lead-custom-fields", {
        method: "POST",
        body: JSON.stringify({
          label: "Customer department",
          fieldType: "text",
          isRequired: false,
        }),
      });
      expect(screen.getByRole("combobox", { name: "CRM field for Department" })).toHaveValue("cf_customer_department");
    });
    expect(screen.queryByRole("button", { name: "Edit proposed CRM field Department" })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Customer department" })).toBeInTheDocument();
  });

  it("sorts CRM fields alphabetically and filters them with the mapping search", async () => {
    render(<CsvImportExportToolbar entity="contacts" label="Contacts" genericLeadWizard skipMeta
      mappingFields={[
        { key: "zeta", fieldKey: "zeta", label: "Zeta", fieldType: "text" },
        { key: "alpha", fieldKey: "alpha", label: "Alpha", fieldType: "text" },
        { key: "email", fieldKey: "email", label: "Email", fieldType: "text" },
      ]}
      endpoints={{ import: "/api/csv/contacts/import.csv" }} />);

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "Email\nsales@example.com\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    const dropdown = await screen.findByRole("combobox", { name: "CRM field for Email" });
    expect(Array.from(dropdown.options).map((option) => option.textContent).slice(0, 4)).toEqual([
      "Select CRM field", "＋ Add new field", "Alpha", "Email",
    ]);
    fireEvent.click(dropdown.parentElement.querySelector("button"));
    const listbox = screen.getByRole("listbox", { name: "CRM field for Email options" });
    expect(listbox).toHaveClass("generic-import-mapping-picker");
    expect(listbox).toHaveStyle({ minWidth: "240px", maxWidth: "min(270px, calc(100vw - 2rem))" });
    const pickerHeader = within(listbox).getByRole("searchbox", { name: "CRM field for Email search" }).parentElement;
    expect(pickerHeader).toHaveClass("generic-import-mapping-picker-header");
    expect(within(pickerHeader).getByRole("option", { name: /Add new field/i })).toHaveClass("generic-import-mapping-picker-add");
    const pickerOptions = within(listbox).getByTestId("generic-import-mapping-picker-options");
    expect(pickerOptions).toHaveClass("generic-import-mapping-picker-options");
    expect(within(pickerOptions).queryByRole("option", { name: /Add new field/i })).not.toBeInTheDocument();
    fireEvent.change(within(listbox).getByRole("searchbox", { name: "CRM field for Email search" }), { target: { value: "zeta" } });
    expect(within(listbox).getByRole("option", { name: "Zeta" })).toBeInTheDocument();
    expect(within(listbox).queryByRole("option", { name: "Alpha" })).not.toBeInTheDocument();
  });

  it("matches Generic CRM headers case-insensitively", async () => {
    render(<CsvImportExportToolbar entity="contacts" label="Contacts" genericLeadWizard skipMeta
      mappingFields={[{ key: "email", fieldKey: "email", label: "Email", fieldType: "text" }]}
      endpoints={{ import: "/api/csv/contacts/import.csv" }} />);

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "EMAIL\nsales@example.com\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    const field = await screen.findByRole("combobox", { name: "CRM field for EMAIL" });
    expect(field).toHaveValue("email");
  });

  it("reuses an existing custom field whose key matches an automatic tracking key", async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/lead-custom-fields") {
        return Promise.resolve([
          { id: 17, fieldKey: "utm_term", label: "UTM Term", fieldType: "text" },
        ]);
      }
      return Promise.resolve({});
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        mappingFields={[]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));

    const file = new File(["UTM Term\nkeyword\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("UTM Term\nkeyword\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByText("Review the mapping of your fields")).toBeInTheDocument();
    expect(screen.queryByText("＋ UTM Term (new field)")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "CRM field for UTM Term" })).toHaveValue("cf_utm_term");
  });

  it("opens the existing-field list from the proposed field dropdown without opening the editor", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        mappingFields={[{ key: "email", fieldKey: "email", label: "Email", fieldType: "text" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const file = new File(["Work\nOffice\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("Work\nOffice\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("button", { name: "Edit proposed CRM field Work" })).toBeInTheDocument();
    const dropdown = screen.getByRole("combobox", { name: "CRM field for Work" });
    expect(dropdown.parentElement.querySelector("svg")).toBeInTheDocument();
    fireEvent.change(dropdown, { target: { value: "email" } });

    expect(screen.queryByRole("dialog", { name: "Add new field" })).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "CRM field for Work" })).toHaveValue("email");
  });

  it("automatically remaps a repeated spreadsheet column when its saved custom field finishes loading", async () => {
    let resolveSavedFields;
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/lead-custom-fields") {
        return new Promise((resolve) => { resolveSavedFields = resolve; });
      }
      return Promise.resolve({});
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[{ key: "name", fieldKey: "name", label: "Name", fieldType: "text" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const file = new File(["name,,Department\nAsha Patel,ignored,Sales\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("name,,Department\nAsha Patel,ignored,Sales\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("button", { name: "Edit proposed CRM field Department" })).toBeInTheDocument();

    await act(async () => {
      resolveSavedFields([{ id: 31, fieldKey: "department", label: "Department", fieldType: "text" }]);
    });

    await waitFor(() => {
      expect(screen.getByRole("combobox", { name: "CRM field for Department" })).toHaveValue("cf_department");
    });
    expect(screen.queryByRole("button", { name: "Edit proposed CRM field Department" })).not.toBeInTheDocument();
  });

  it("leaves non-exact Generic CRM headers unmapped and unchecked", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[{ key: "phone", fieldKey: "phone", label: "Phone", fieldType: "text" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const file = new File(["Mobile\n+919876543210\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("Mobile\n+919876543210\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByRole("checkbox", { name: "Import Mobile" })).not.toBeChecked();
      expect(screen.getByLabelText("Unmapped Mobile")).toBeInTheDocument();
    });
    expect(screen.getByRole("combobox", { name: "CRM field for Mobile" })).toHaveValue("");
  });

  it("imports selected Generic CRM columns while skipping unchecked columns", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ imported: 1, errors: [] }) });
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[{ key: "name", fieldKey: "name", label: "Name", fieldType: "text" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "name,Mobile\nAsha Patel,+919876543210\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("checkbox", { name: "Import Mobile" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/csv/contacts/import.csv",
      expect.objectContaining({ method: "POST" }),
    ));
    const form = fetchMock.mock.calls[0][1].body;
    expect(form.get("mapping")).toBe(JSON.stringify({ name: "name" }));
  });

  it("creates proposed Generic columns in the database before importing their values", async () => {
    fetchApiMock.mockImplementation((url, options) => {
      if (url === "/api/lead-custom-fields" && options?.method === "POST") {
        const payload = JSON.parse(options.body);
        return Promise.resolve({ id: payload.label === "Department" ? 44 : 45, fieldKey: payload.label === "Department" ? "department" : "unnamed_2", label: payload.label, fieldType: "text" });
      }
      if (url === "/api/lead-custom-fields") return Promise.resolve([]);
      return Promise.resolve({});
    });
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ imported: 1, updated: 0, skipped: 0, errors: [], importedContacts: [] }),
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[{ key: "name", fieldKey: "name", label: "Name", fieldType: "text" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const file = new File(["name,,Department\nAsha Patel,ignored,Sales\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("name,,Department\nAsha Patel,ignored,Sales\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByRole("button", { name: "Edit proposed CRM field Department" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Import Department" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Import Unnamed: 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith("/api/lead-custom-fields", {
        method: "POST",
        body: JSON.stringify({ label: "Department", fieldType: "text", isRequired: false }),
      });
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/csv/contacts/import.csv",
        expect.objectContaining({ method: "POST" }),
      );
    });

    const createFieldCalls = fetchApiMock.mock.calls.filter(
      ([url, options]) => url === "/api/lead-custom-fields" && options?.method === "POST",
    );
    expect(createFieldCalls).toHaveLength(2);

    const importOptions = fetchMock.mock.calls.find(([url]) => url === "/api/csv/contacts/import.csv")[1];
    expect(JSON.parse(importOptions.body.get("mapping"))).toEqual({
      name: "name",
      Department: "cf_department",
      "Unnamed: 2": "cf_unnamed_2",
    });
  });

  it("maps an existing Generic custom field with its cf_ storage identity", async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === "/api/lead-custom-fields") {
        return Promise.resolve([
          { id: 44, fieldKey: "department", label: "Department", fieldType: "text" },
        ]);
      }
      return Promise.resolve({});
    });
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ imported: 1, updated: 0, skipped: 0, errors: [], importedContacts: [] }),
    });

    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        genericLeadWizard
        skipMeta
        mappingFields={[{ key: "name", fieldKey: "name", label: "Name", fieldType: "text" }]}
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Next$/i }));
    const csv = "name,Department\nAsha Patel,Sales\n";
    const file = new File([csv], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue(csv) });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    const departmentCheckbox = await screen.findByRole("checkbox", { name: "Import Department" });
    expect(departmentCheckbox).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Go to next page to see preview" }));
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/csv/contacts/import.csv",
      expect.objectContaining({ method: "POST" }),
    ));
    const importOptions = fetchMock.mock.calls[0][1];
    expect(JSON.parse(importOptions.body.get("mapping"))).toEqual({
      name: "name",
      Department: "cf_department",
    });
    expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  });

  it.each(['csv', 'xlsx'])("uses all %s rows and preserves blank-column alignment when creating dropdown options", async (format) => {
    fetchApiMock.mockImplementation((url, options) => {
      if (options?.method === 'POST') {
        const payload = JSON.parse(options.body);
        return Promise.resolve(payload.label === 'Tier'
          ? { id: 44, fieldKey: 'tier', fieldType: 'dropdown' }
          : { id: 45, fieldKey: 'unnamed_2', fieldType: 'text' });
      }
      return Promise.resolve([]);
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ imported: 11, errors: [] }) });
    render(<CsvImportExportToolbar entity="contacts" label="Contacts" genericLeadWizard skipMeta
      mappingFields={[{ fieldKey: 'name', label: 'Name', fieldType: 'text' }]}
      endpoints={{ import: '/api/csv/contacts/import.csv' }} />);
    fireEvent.click(screen.getByRole('button', { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Next$/i }));
    const rows = [['name', '', 'Tier'], ...Array.from({ length: 11 }, (_, index) =>
      ['Asha Patel', 'ignored', index === 10 ? 'Silver' : 'Gold'])];
    let file;
    if (format === 'xlsx') {
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Leads');
      const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
      file = new File([buffer], 'leads.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      Object.defineProperty(file, 'arrayBuffer', { value: async () => buffer });
    } else {
      const csv = rows.map(row => row.join(',')).join('\n');
      file = new File([csv], 'leads.csv', { type: 'text/csv' });
      Object.defineProperty(file, 'text', { value: async () => csv });
    }
    fireEvent.change(screen.getByLabelText('Select CSV file'), { target: { files: [file] } });
    const type = await screen.findByRole('combobox', { name: 'Field type for Tier' });
    expect(screen.getAllByText('ignored').length).toBeGreaterThan(0);
    expect(screen.queryByText('Silver')).not.toBeInTheDocument(); // Outside the preview.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Import Unnamed: 2' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Import Tier' }));
    fireEvent.change(type, { target: { value: 'dropdown' } });
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/lead-custom-fields', {
      method: 'POST', body: JSON.stringify({ label: 'Tier', fieldType: 'dropdown', isRequired: false, options: ['Gold', 'Silver'] }),
    }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/csv/contacts/import.csv', expect.anything()));
    const payload = fetchMock.mock.calls.find(([url]) => url === '/api/csv/contacts/import.csv')[1].body;
    expect(JSON.parse(payload.get('mapping'))).toEqual({ name: 'name', 'Unnamed: 2': expect.any(String), Tier: 'cf_tier' });
  });

  it("explains when an XLSX has data in the first row instead of headers", async () => {
    fetchApiMock.mockResolvedValue([]);
    render(<CsvImportExportToolbar entity="contacts" label="Contacts" formats={['csv', 'xlsx']} genericLeadWizard skipMeta
      endpoints={{ import: '/api/csv/contacts/import.csv' }} />);
    fireEvent.click(screen.getByRole('button', { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Next$/i }));

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ['12006225923', 'Abdellah', 'Afif'],
      ['12006225924', 'Dask', 'Kdkaskd'],
    ]), 'Leads');
    const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
    const file = new File([buffer], 'leads.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => buffer });
    fireEvent.change(screen.getByLabelText('Select CSV or Excel file'), { target: { files: [file] } });

    const changeFileButton = await screen.findByRole('button', { name: /Change file/i });
    const selectedFile = screen.getByText('Selected: leads.xlsx');
    expect(selectedFile.parentElement).toHaveClass('generic-import-template-row');
    expect(within(changeFileButton).queryByText('Selected: leads.xlsx')).not.toBeInTheDocument();
    expect(screen.queryByText('Accepted: CSV, XLSX')).not.toBeInTheDocument();
    expect(screen.queryByText(/Excel file selected - column \+ row validation/i)).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Import 12006225923' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Go to next page to see preview' }));
    expect(await screen.findByText(/Invalid or missing column headers/)).toBeInTheDocument();
    expect(screen.getByText(/first row must contain column names/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
  });

  it('rejects option sets over the API limit rather than silently dropping values', async () => {
    fetchApiMock.mockResolvedValue([]);
    render(<CsvImportExportToolbar entity="contacts" label="Contacts" genericLeadWizard skipMeta
      endpoints={{ import: '/api/csv/contacts/import.csv' }} />);
    fireEvent.click(screen.getByRole('button', { name: /^Import Contacts$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Next$/i }));
    const csv = 'Tier\n' + Array.from({ length: 51 }, (_, i) => 'Tier ' + i).join('\n');
    const file = new File([csv], 'leads.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', { value: async () => csv });
    fireEvent.change(screen.getByLabelText('Select CSV file'), { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Import Tier' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Field type for Tier' }), { target: { value: 'dropdown' } });
    fireEvent.click(screen.getByRole('button', { name: 'Go to next page to see preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith(expect.stringMatching(/more than 50 options/)));
    expect(fetchApiMock.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps required-column validation for non-Generic imports", async () => {
    render(
      <CsvImportExportToolbar
        entity="contacts"
        label="Contacts"
        expectedHeaders={["name"]}
        skipMeta
        endpoints={{ import: "/api/csv/contacts/import.csv" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Import Contacts$/i }));
    const file = new File(["email\ntest@example.com\n"], "contacts.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: vi.fn().mockResolvedValue("email\ntest@example.com\n") });
    fireEvent.change(screen.getByLabelText("Select CSV file"), { target: { files: [file] } });

    expect(await screen.findByText("Missing required column(s): name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm import" })).toBeDisabled();
  });
});

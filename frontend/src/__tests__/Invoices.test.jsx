/**
 * Invoices.test.jsx — vitest + RTL coverage for the Invoices ledger page.
 *
 * Scope: pins the page-surface invariants for the daily-driver invoice
 * ledger — currency-aware money rendering, status badges + their hide/show
 * logic on row actions, Mark Paid + Void destructive flows, and the
 * create-invoice dialog POST shape, including Wellness percentage tax and
 * coupon calculations.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

// Stable notify object so the useCallback identity stays stable across
// renders (Wave-11 standing rule — fresh objects per call cause infinite
// useCallback-dependency loops).
const notifyError = vi.fn();
const notifyInfo = vi.fn();
const notifySuccess = vi.fn();
const notifyConfirm = vi.fn(() => Promise.resolve(true));
const notifyPrompt = vi.fn(() => Promise.resolve('Customer requested cancellation'));
const notifyObj = {
  error: notifyError,
  info: notifyInfo,
  success: notifySuccess,
  confirm: notifyConfirm,
  prompt: notifyPrompt,
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

// Keep symbols deterministic while exercising each row's selected currency.
vi.mock('../utils/money', () => ({
  formatMoney: (v, opts = {}) => `${{ INR: '₹', USD: '$', EUR: '€' }[opts.currency || 'USD'] || opts.currency}${(Number(v) || 0).toFixed(2)}`,
  currencySymbol: (currency = 'USD') => ({ INR: '₹', USD: '$', EUR: '€' })[currency] || currency,
}));
vi.mock('../utils/date', () => ({
  formatDate: (d) => (d ? new Date(d).toISOString().slice(0, 10) : '—'),
  formatDateTime: (d) => (d ? new Date(d).toISOString().replace('T', ' ').slice(0, 16) : '—'),
  formatGenericCrmDateTime: (d, timeZone) => (d ? new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZone || 'UTC',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(d)).replace(/\b(am|pm)\b/gi, (period) => period.toUpperCase()) : '—'),
}));

import { AuthContext } from '../App';
import Invoices from '../pages/Invoices';

const ADMIN_USER = { userId: 1, name: 'Admin', email: 'a@x.com', role: 'ADMIN' };

function renderInvoices(user = ADMIN_USER, tenantOverrides = {}, initialEntries = ['/invoices']) {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AuthContext.Provider value={{ user, token: 'tk', tenant: { id: 1, defaultCurrency: 'USD', ...tenantOverrides }, loading: false }}>
        <Invoices />
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

async function openCreateInvoiceForm() {
  fireEvent.click(screen.getByRole('button', { name: /Create Invoice/i }));
  await screen.findByRole('heading', { name: /Create Invoice/i });
}

function openInvoiceActions(invoiceNum) {
  fireEvent.click(
    screen.getByRole('button', {
      name: `More actions for invoice ${invoiceNum}`,
    }),
  );
}

const sampleInvoices = [
  {
    id: 1,
    invoiceNum: 'INV-001',
    amount: 1234.56,
    status: 'UNPAID',
    dueDate: '2026-06-01',
    issuedDate: '2026-05-01',
    contact: { id: 1, name: 'Acme Corp', email: 'billing@acme.test' },
    deal: { id: 1, title: 'Acme Renewal' },
    isRecurring: false,
  },
  {
    id: 2,
    invoiceNum: 'INV-002',
    amount: 5000,
    status: 'PAID',
    dueDate: '2026-05-15',
    issuedDate: '2026-04-15',
    paidAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    contact: { id: 2, name: 'Globex Inc', email: 'billing@globex.test' },
    deal: null,
    isRecurring: false,
  },
  {
    id: 3,
    invoiceNum: 'INV-003',
    amount: 250,
    status: 'VOIDED',
    dueDate: '2026-04-01',
    issuedDate: '2026-03-01',
    contact: { id: 3, name: 'Initech', email: 'billing@initech.test' },
    deal: null,
    isRecurring: false,
  },
];

const sampleContacts = [
  { id: 1, name: 'Acme Corp', email: 'billing@acme.test' },
  { id: 2, name: 'Globex Inc', email: 'billing@globex.test' },
];

const sampleDeals = [
  { id: 1, title: 'Acme Renewal', amount: 50000, currency: 'USD' },
];

const samplePaymentConfig = {
  stripe: { configured: false },
  razorpay: { configured: false },
};

const samplePatients = [
  {
    id: 11,
    name: 'Priya Sharma',
    phone: '+919876543210',
    email: 'priya@example.in',
    gst: null,
    contactId: null,
  },
  {
    id: 12,
    name: 'Arjun Mehta',
    phone: '+919876543211',
    email: 'arjun@example.in',
    gst: null,
    contactId: null,
  },
];

const sampleVisit = {
  id: 501,
  visitDate: '2026-06-10',
  status: 'completed',
  service: { id: 21, name: 'Skin consultation' },
};

const sampleVisitConsumptions = [
  { id: 601, productId: 31, productName: 'Aftercare kit', qty: 2, unitCost: 500 },
];

const sampleWellnessInvoices = [
  {
    ...sampleInvoices[0],
    patientId: 11,
    customerName: 'Priya Sharma',
    customerPhone: '+919876543210',
    customerEmail: 'priya@example.in',
    paymentMode: 'upi',
    lineItemsJson: JSON.stringify([
      { type: 'service', itemId: 21, name: 'Skin consultation', quantity: 2, unitPrice: 1500, amount: 3000 },
      { type: 'product', itemId: 31, name: 'Aftercare kit', quantity: 1, unit: '100', unitPrice: 500, amount: 500 },
    ]),
  },
];

const sampleServices = [
  { id: 21, name: 'Skin consultation', basePrice: 1500, discountedPrice: null },
];

const sampleProducts = [
  { id: 31, name: 'Aftercare kit', price: 500, discountedPrice: null },
];

const sampleCoupons = [
  { id: 51, code: 'SAVE10', discountType: 'PERCENT', discountValue: 10, isActive: true },
];

function defaultFetchMock(url, opts) {
  if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
    return Promise.resolve(sampleInvoices);
  }
  if (url === '/api/contacts') return Promise.resolve(sampleContacts);
  if (url === '/api/contacts?status=Lead') return Promise.resolve(sampleContacts);
  if (url === '/api/deals') return Promise.resolve(sampleDeals);
  if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
  if (url === '/api/wellness/patients?limit=50&offset=0&fields=full') {
    return Promise.resolve({ patients: samplePatients, total: samplePatients.length });
  }
  if (url === '/api/wellness/patients/11/visits') return Promise.resolve([sampleVisit]);
  if (url === '/api/wellness/visits/501/consumptions') return Promise.resolve(sampleVisitConsumptions);
  if (url === '/api/wellness/services') return Promise.resolve(sampleServices);
  if (url === '/api/wellness/coupons?isActive=true&limit=200') return Promise.resolve(sampleCoupons);
  if (url === '/api/wellness/products?paginate=true&page=1&limit=100') {
    return Promise.resolve({ items: sampleProducts, pagination: { total: sampleProducts.length } });
  }
  return Promise.resolve(null);
}

describe('<Invoices /> — page surface', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
    notifyConfirm.mockReset();
    notifyConfirm.mockResolvedValue(true);
    notifyPrompt.mockReset();
    notifyPrompt.mockResolvedValue('Customer requested cancellation');
    fetchApiMock.mockImplementation(defaultFetchMock);
  });

  it('retries transient gateway responses when loading the invoice ledger', async () => {
    renderInvoices();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/billing', { silent: false, retryTransient: true },
    ));
  });

  it('uses leads for the generic invoice ledger and create form', async () => {
    renderInvoices();

    expect(await screen.findByRole('columnheader', { name: /^Lead$/i })).toBeInTheDocument();
    await openCreateInvoiceForm();
    expect(screen.getByLabelText(/^Lead$/i)).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts?status=Lead', { silent: true });
  });

  it('renders the Generic CRM search beside Create Invoice without the redundant ledger heading', async () => {
    renderInvoices();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /^Invoices$/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole('heading', { name: /Create Invoice/i })).toBeNull();
    expect(screen.queryByText(/Invoice Ledger/i)).toBeNull();
    const invoicePage = document.querySelector('.invoices-mobile-page');
    const summaryControls = document.querySelector('.invoice-summary-controls');
    const invoiceFilters = summaryControls.querySelector('.invoice-filters');
    const search = screen.getByRole('search');
    const createButton = screen.getByRole('button', { name: /Create Invoice/i });
    expect(invoicePage).toHaveClass('invoices-generic-page');
    expect(summaryControls.querySelector('.invoice-summary-badges')).toBeInTheDocument();
    expect(invoiceFilters).toContainElement(search);
    expect(invoiceFilters).toContainElement(createButton);
    expect(search.nextElementSibling).toBe(createButton);
    const matchedControlStyle = Array.from(document.querySelectorAll('style')).find((style) =>
      style.textContent.includes('.invoice-filters > :is(.invoice-ledger-search, .invoice-create-button)'),
    );
    expect(matchedControlStyle?.textContent).toContain('height: 38px !important');
    expect(matchedControlStyle?.textContent).toContain('padding-block: 0 !important');
    expect(createButton).toHaveStyle({
      background: 'var(--primary-color, var(--accent-color))',
    });
    expect(screen.getByRole('columnheader', { name: /^Lead$/i })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Products \/ Services/i })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Payment Mode/i })).toBeNull();
    await openCreateInvoiceForm();
    expect(screen.getByRole('button', { name: /Issue Invoice/i })).toBeInTheDocument();
    expect(screen.queryByText('Include GST in PDF')).toBeNull();
  });

  it('marks only the required Generic CRM create-invoice fields with an asterisk', async () => {
    renderInvoices();
    await screen.findByRole('heading', { name: /^Invoices$/i });
    await openCreateInvoiceForm();

    const dialog = screen.getByRole('dialog', { name: 'Create Invoice' });
    expect(dialog.firstElementChild).toHaveStyle({ height: 'auto' });
    const markedLabels = Array.from(
      dialog.querySelectorAll('.invoice-required-mark'),
      (mark) => mark.closest('label').textContent.replace(/\s+/g, ' ').trim(),
    );

    expect(markedLabels).toEqual([
      'Lead *',
      'Status *',
      'Currency *',
      'Amount ($) *',
      'Issue Date *',
      'Due Date *',
    ]);
    expect(screen.getByText('Deal (Optional)').querySelector('.invoice-required-mark')).toBeNull();
  });

  it('places the Generic CRM status field beside the Deal field', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/tenant-settings/generic.billing.fieldConfig') {
        return Promise.resolve({ value: JSON.stringify({
          invoices: { billingNumber: true, billDate: true, gstTax: true, uploadPdf: true },
          expenses: { billingNumber: true, billDate: true, gstTax: true, uploadPdf: true },
        }) });
      }
      return defaultFetchMock(url);
    });

    renderInvoices();
    await screen.findByRole('heading', { name: /^Invoices$/i });
    await openCreateInvoiceForm();

    const statusField = screen.getByLabelText('Invoice status').parentElement;
    expect(statusField).toHaveClass('invoice-status-field');
    expect(statusField).not.toHaveStyle({ gridColumn: '1 / -1' });
    expect(statusField.previousElementSibling.querySelector('[aria-label="Associated deal"]')).toBeInTheDocument();
  });

  it('renders one row per invoice with invoiceNum, contact, amount, and status', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    expect(screen.getByText('INV-002')).toBeInTheDocument();
    expect(screen.getByText('INV-003')).toBeInTheDocument();
    expect(screen.getByText('Acme Corp')).toBeInTheDocument();
    expect(screen.getByText('Globex Inc')).toBeInTheDocument();
    expect(screen.getByText('$1234.56')).toBeInTheDocument();
    expect(screen.getByText('$5000.00')).toBeInTheDocument();
    // Status badges (Paid/Unpaid/Voided). Multiple elements may match — Unpaid
    // and Paid also appear as <option>s in the create-form Status dropdown,
    // and Voided in the ledger's status-filter dropdown.
    expect(screen.getAllByText('Unpaid').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Paid').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Voided').length).toBeGreaterThanOrEqual(1);
    const genericUnpaidBadge = screen.getAllByText('Unpaid').find((node) => node.closest('tr'));
    expect(genericUnpaidBadge.getAttribute('style')).not.toMatch(/border:\s*none/i);
  });

  it('renders Generic CRM issued timestamps in the selected tenant timezone', async () => {
    const issuedAt = '2026-05-01T00:30:00.000Z';
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([{ ...sampleInvoices[0], issuedDate: issuedAt }]);
      }
      return defaultFetchMock(url, opts);
    });

    renderInvoices(ADMIN_USER, { vertical: 'generic', timezone: 'America/Los_Angeles' });

    const invoiceRow = (await screen.findByText('INV-001')).closest('tr');
    expect(invoiceRow).toHaveTextContent('30 Apr 2026, 5:30 PM');
  });

  it('does not invent a time for date-only Generic CRM issued values', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([{ ...sampleInvoices[0], issuedDate: '2026-05-01T00:00:00.000Z' }]);
      }
      return defaultFetchMock(url, opts);
    });

    renderInvoices(ADMIN_USER, { vertical: 'generic', timezone: 'Asia/Kolkata' });

    const invoiceRow = (await screen.findByText('INV-001')).closest('tr');
    expect(invoiceRow).toHaveTextContent('2026-05-01');
    expect(invoiceRow).not.toHaveTextContent('5:30 AM');
  });

  it('shows the most recently issued Generic CRM invoices first', async () => {
    const unorderedInvoices = [
      { ...sampleInvoices[1], id: 21, invoiceNum: 'OLDER-INVOICE', issuedDate: '2026-08-31' },
      { ...sampleInvoices[0], id: 22, invoiceNum: 'NEWEST-INVOICE', issuedDate: '2026-10-19' },
      { ...sampleInvoices[2], id: 23, invoiceNum: 'MIDDLE-INVOICE', issuedDate: '2026-09-15' },
    ];
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(unorderedInvoices);
      }
      return defaultFetchMock(url, opts);
    });

    renderInvoices();

    await waitFor(() => expect(screen.getByText('NEWEST-INVOICE')).toBeInTheDocument());
    const invoiceNumbers = Array.from(
      screen.getByRole('table', { name: 'Invoices table' }).querySelectorAll('tbody tr td:nth-child(2)'),
      (cell) => cell.textContent.trim(),
    );
    expect(invoiceNumbers).toEqual(['NEWEST-INVOICE', 'MIDDLE-INVOICE', 'OLDER-INVOICE']);
  });

  it('preserves a stored USD invoice when the Generic tenant defaults to INR', async () => {
    fetchApiMock.mockImplementation((url, opts) => url === '/api/billing'
      ? Promise.resolve([{ ...sampleInvoices[0], currency: 'USD', invoiceNum: 'USD-ORIGINAL' }])
      : defaultFetchMock(url, opts));
    renderInvoices(ADMIN_USER, { vertical: 'generic', defaultCurrency: 'INR' });
    const label = await screen.findByText('USD-ORIGINAL');
    expect(label.closest('tr')).toHaveTextContent('$1234.56');
    expect(label.closest('tr')).not.toHaveTextContent('₹1234.56');
  });

  it('shows partial plot-payment progress in the Generic CRM ledger', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([{
          ...sampleInvoices[0],
          invoiceNum: 'PLOT-PARTIAL',
          amount: 200000,
          amountPaid: 1,
          balance: 199999,
          status: 'UNPAID',
        }]);
      }
      return defaultFetchMock(url, opts);
    });

    renderInvoices();

    await waitFor(() => expect(screen.getByText('PLOT-PARTIAL')).toBeInTheDocument());
    expect(screen.getByText('Partially paid')).toBeInTheDocument();
    expect(screen.getByText('Paid $1.00')).toBeInTheDocument();
    expect(screen.getByText('Balance $199999.00')).toBeInTheDocument();
  });

  it('shows the compact plot-name code and plot number and hides recurring billing for plot invoices', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([{
          ...sampleInvoices[0],
          invoiceNum: 'PLOT-ABC12345',
          plotDetails: {
            plotId: 91,
            plotNumber: 'A-101',
            siteName: 'Green Valley',
            block: 'A',
            referenceCode: 'GV-A101',
            bookingId: 73,
            bookingNumber: 'BOOK-00073',
            description: 'Green Valley — Plot No. A-101',
          },
        }]);
      }
      return defaultFetchMock(url, opts);
    });

    renderInvoices();

    const invoiceNumber = await screen.findByText('PLOT-GRE-A-101');
    const row = invoiceNumber.closest('tr');
    expect(row).not.toHaveTextContent('PLOT-ABC12345');
    expect(row).not.toHaveTextContent('Site: Green Valley');
    expect(row.querySelector('.plot-invoice-number')).not.toHaveAttribute('style');

    openInvoiceActions('PLOT-ABC12345');
    expect(screen.queryByRole('menuitem', { name: /Create Recurring/i })).toBeNull();
  });

  it('refreshes the Generic CRM invoice ledger when returning from payment', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    const initialBillingCalls = fetchApiMock.mock.calls.filter(([url]) => url === '/api/billing').length;

    fireEvent.focus(window);

    await waitFor(() => {
      const billingCalls = fetchApiMock.mock.calls.filter(([url]) => url === '/api/billing').length;
      expect(billingCalls).toBeGreaterThan(initialBillingCalls);
    });
  });

  it('keeps the Generic CRM page chrome fixed and makes only the table viewport scrollable', async () => {
    renderInvoices();

    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    expect(document.querySelector('.invoices-generic-page > .invoice-ledger-card')).toBeInTheDocument();
    expect(document.querySelector('.invoice-table-scroll .top-scroll-sync__bottom')).toHaveStyle({
      overflowY: 'auto',
    });
    const firstInvoiceRow = screen.getByText('INV-001').closest('tr');
    fireEvent.mouseOver(firstInvoiceRow);
    expect(firstInvoiceRow.style.background).toBe('');
  });

  it('renders only billing API rows even when an unrelated lookup request fails', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([{ ...sampleInvoices[0], invoiceNum: 'LIVE-INVOICE-ONLY' }]);
      }
      if (url === '/api/contacts' || url === '/api/contacts?status=Lead') return Promise.reject(new Error('contacts unavailable'));
      if (url === '/api/deals') return Promise.resolve([]);
      if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
      return Promise.resolve(null);
    });

    renderInvoices();

    expect(await screen.findByText('LIVE-INVOICE-ONLY')).toBeInTheDocument();
    expect(screen.queryByText('INV-002')).toBeNull();
    expect(screen.queryByText('INV-003')).toBeNull();
    expect(fetchApiMock).toHaveBeenCalledWith('/api/contacts?status=Lead', { silent: true });
    expect(fetchApiMock).toHaveBeenCalledWith('/api/deals', { silent: true });
  });

  it('shows invoice amounts and recorded payments in their own currencies', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) return Promise.resolve([
        { ...sampleInvoices[0], currency: 'INR' },
        { ...sampleInvoices[1], currency: 'USD', paidAt: new Date().toISOString(), receivedPayments: [{ currency: 'EUR', amount: 4500 }] },
      ]);
      if (url === '/api/currencies?fields=summary') return Promise.resolve([
        { code: 'USD', exchangeRate: 1, isBase: true },
        { code: 'INR', exchangeRate: 80, isBase: false },
        { code: 'EUR', exchangeRate: 0.9, isBase: false },
      ]);
      return defaultFetchMock(url, opts);
    });
    renderInvoices();
    expect(await screen.findByText('₹1234.56')).toBeInTheDocument();
    expect(screen.getByText('$5000.00')).toBeInTheDocument();
    expect(screen.getByText(/Received: €4500\.00/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Outstanding: \$15\.43/)).toBeInTheDocument());
    expect(screen.getByText(/Paid This Month: \$5000\.00/)).toBeInTheDocument();
  });

  it('does not combine unconvertible amounts into a misleading currency total', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) return Promise.resolve([
        { ...sampleInvoices[0], currency: 'INR' },
      ]);
      if (url === '/api/currencies?fields=summary') return Promise.resolve([{ code: 'USD', exchangeRate: 1 }]);
      return defaultFetchMock(url, opts);
    });
    renderInvoices();
    expect(await screen.findByText(/Outstanding: Unavailable \(missing exchange rate\): ₹1234\.56/)).toBeInTheDocument();
  });

  it('shows the empty-state message when /api/billing returns []', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/billing') return Promise.resolve([]);
      if (url === '/api/contacts' || url === '/api/contacts?status=Lead') return Promise.resolve([]);
      if (url === '/api/deals') return Promise.resolve([]);
      if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
      return Promise.resolve(null);
    });
    renderInvoices();
    await waitFor(() => {
      expect(
        screen.getByText(/No invoices yet\. Create one to get started\./i)
      ).toBeInTheDocument();
    });
  });

  it('UNPAID rows show Mark Paid; PAID rows hide Mark Paid; VOIDED rows hide Void + Recur', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    openInvoiceActions('INV-001');
    expect(screen.getByRole('menuitem', { name: /Mark invoice INV-001 as paid/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Void invoice INV-001/i })).toBeInTheDocument();

    openInvoiceActions('INV-002');
    expect(screen.queryByRole('menuitem', { name: /Mark invoice INV-002 as paid/i })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /Void invoice INV-002/i })).toBeInTheDocument();

    openInvoiceActions('INV-003');
    expect(screen.queryByRole('menuitem', { name: /Mark invoice INV-003 as paid/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Void invoice INV-003/i })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Create Recurring/i })).toBeNull();
  });

  it('clicking "Mark Paid" fires PUT /api/billing/<id>/pay', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing/1/pay' && opts?.method === 'PUT') {
        return Promise.resolve({ id: 1, status: 'PAID' });
      }
      return defaultFetchMock(url, opts);
    });

    openInvoiceActions('INV-001');
    const markPaidBtn = screen.getByRole('menuitem', { name: /Mark invoice INV-001 as paid/i });
    fireEvent.click(markPaidBtn);

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/billing/1/pay' && opts?.method === 'PUT'
      );
      expect(call).toBeTruthy();
    });
  });

  it('asks for a reason, confirms, then PUTs the reason to /api/billing/<id>/void', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing/1/void' && opts?.method === 'PUT') {
        return Promise.resolve({ id: 1, status: 'VOIDED' });
      }
      return defaultFetchMock(url, opts);
    });

    openInvoiceActions('INV-001');
    const voidBtn = screen.getByRole('menuitem', { name: /Void invoice INV-001/i });
    fireEvent.click(voidBtn);

    await waitFor(() => expect(notifyPrompt).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Void invoice INV-001',
      message: expect.stringContaining('reason'),
    })));
    // confirm() called with destructive:true.
    await waitFor(() => expect(notifyConfirm).toHaveBeenCalled());
    const confirmArg = notifyConfirm.mock.calls[0][0];
    expect(confirmArg).toMatchObject({ destructive: true });
    expect(confirmArg.confirmText).toMatch(/Void/i);

    // PUT /void fires after confirm resolves true.
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/billing/1/void' && opts?.method === 'PUT'
      );
      expect(call).toBeTruthy();
      expect(call[1].body).toBe(JSON.stringify({ reason: 'Customer requested cancellation' }));
    });
  });

  it('does not confirm or call the API when the void reason prompt is cancelled', async () => {
    notifyPrompt.mockResolvedValueOnce(null);
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockClear();

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Void invoice INV-001/i }));

    await waitFor(() => expect(notifyPrompt).toHaveBeenCalled());
    expect(notifyConfirm).not.toHaveBeenCalled();
    expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/billing/1/void')).toBe(false);
  });

  it('allows a paid invoice to be voided after its reason is provided', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-002')).toBeInTheDocument());
    fetchApiMock.mockClear();

    openInvoiceActions('INV-002');
    fireEvent.click(screen.getByRole('menuitem', { name: /Void invoice INV-002/i }));

    await waitFor(() => expect(notifyPrompt).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('within 5 days of payment'),
    })));
    await waitFor(() => expect(notifyConfirm).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('does not refund money'),
    })));
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/billing/2/void' && opts?.method === 'PUT',
      );
      expect(call?.[1]?.body).toBe(JSON.stringify({ reason: 'Customer requested cancellation' }));
    });
  });

  it('does not void when the entered reason is shorter than five characters', async () => {
    notifyPrompt.mockResolvedValueOnce('no');
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockClear();

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Void invoice INV-001/i }));

    await waitFor(() => expect(notifyError).toHaveBeenCalledWith(
      'Void reason must be between 5 and 500 characters',
    ));
    expect(notifyConfirm).not.toHaveBeenCalled();
    expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/billing/1/void')).toBe(false);
  });

  it('Void: if user cancels the confirm, the void PUT does NOT fire', async () => {
    notifyConfirm.mockResolvedValue(false);
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockClear();

    openInvoiceActions('INV-001');
    const voidBtn = screen.getByRole('menuitem', { name: /Void invoice INV-001/i });
    fireEvent.click(voidBtn);

    await waitFor(() => expect(notifyConfirm).toHaveBeenCalled());
    // Let any pending microtasks settle, then assert no /void PUT fired.
    await new Promise((r) => setTimeout(r, 30));
    const voidCall = fetchApiMock.mock.calls.find(
      ([url, opts]) => url === '/api/billing/1/void' && opts?.method === 'PUT'
    );
    expect(voidCall).toBeFalsy();
  });

  it('submitting the create form POSTs /api/billing with the form payload', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    await openCreateInvoiceForm();
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && opts?.method === 'POST') {
        return Promise.resolve({ id: 4, invoiceNum: 'INV-004', status: 'PAID' });
      }
      return defaultFetchMock(url, opts);
    });

    // Select the contact via the labeled Contact combobox (now SearchableSingleSelect).
    const user = userEvent.setup();
    const contactSelect = screen.getByLabelText(/^Lead$/i);
    await user.click(contactSelect);
    await user.click(await screen.findByRole('option', { name: /Acme Corp \(billing@acme.test\)/i }));

    // Amount input — placeholder is "0.00".
    const amountInput = screen.getByPlaceholderText('0.00');
    fireEvent.change(amountInput, { target: { value: '999.99' } });

    // Due date input — labeled "Due date".
    fireEvent.change(screen.getByLabelText(/^Issue date$/i), { target: { value: new Date().toISOString().slice(0, 10) } });
    const dateInput = screen.getByLabelText(/^Due date$/i);
    fireEvent.change(dateInput, { target: { value: '2099-07-01' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Invoice status' }), { target: { value: 'PAID' } });

    fireEvent.click(screen.getByRole('button', { name: /Issue Invoice/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/billing' && opts?.method === 'POST'
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.contactId).toBe('1');
      expect(body.amount).toBe('999.99');
      expect(body.currency).toBe('USD');
      expect(body.status).toBe('PAID');
      expect(body.issuedDate).toMatch(/T/);
      expect(body.dueDate).toBe('2099-07-01');
      expect(body.includeGstInPdf).toBe(true);
    });
  });

  it('starts a new invoice in the tenant currency', async () => {
    renderInvoices(ADMIN_USER, { defaultCurrency: 'INR' });
    await openCreateInvoiceForm();
    expect(screen.getByRole('combobox', { name: 'Invoice currency' })).toHaveValue('INR');
    expect(screen.getByText('Amount (₹)')).toBeInTheDocument();
  });

  it('blocks previous due dates and keeps the create modal open', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    await openCreateInvoiceForm();

    fireEvent.change(screen.getByLabelText(/^Issue date$/i), { target: { value: '2026-01-01' } });
    const dateInput = screen.getByLabelText(/^Due date$/i);
    expect(dateInput).toHaveAttribute('min', '2026-01-01');

    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '10.00' } });
    fireEvent.change(dateInput, { target: { value: '2000-01-01' } });
    fireEvent.submit(screen.getByRole('button', { name: /Issue Invoice/i }).closest('form'));

    await waitFor(() => expect(notifyError).toHaveBeenCalledWith('Due date cannot be before the issue date'));
    expect(fetchApiMock.mock.calls.some(([url, opts]) => url === '/api/billing' && opts?.method === 'POST')).toBe(false);
    expect(screen.getByRole('dialog', { name: /Create Invoice/i })).toBeInTheDocument();
  });

  it('rejects a future Generic CRM issue date', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    await openCreateInvoiceForm();

    const issueDate = screen.getByLabelText(/^Issue date$/i);
    expect(issueDate).toHaveAttribute('max', expect.any(String));
    fireEvent.change(issueDate, { target: { value: '2099-01-01' } });
    fireEvent.change(screen.getByLabelText(/^Due date$/i), { target: { value: '2099-01-02' } });
    fireEvent.submit(screen.getByRole('button', { name: /Issue Invoice/i }).closest('form'));

    await waitFor(() => expect(notifyError).toHaveBeenCalledWith('Issue date cannot be in the future'));
    expect(fetchApiMock.mock.calls.some(([url, opts]) => url === '/api/billing' && opts?.method === 'POST')).toBe(false);
  });

  it('opens the native date picker when the due-date field itself is clicked', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    await openCreateInvoiceForm();

    fireEvent.change(screen.getByLabelText(/^Issue date$/i), { target: { value: '2026-01-01' } });
    const dateInput = screen.getByLabelText(/^Due date$/i);
    const showPicker = vi.fn();
    Object.defineProperty(dateInput, 'showPicker', { configurable: true, value: showPicker });
    fireEvent.click(dateInput);

    expect(showPicker).toHaveBeenCalledTimes(1);
  });

  it('Outstanding pill renders a currency-formatted total from formatMoney', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    // Outstanding = UNPAID (1234.56) — PAID + VOIDED are excluded.
    expect(screen.getByText(/Outstanding:\s*\$1234\.56/i)).toBeInTheDocument();
  });

  it('Invoice # field is read-only and seeded from nextInvoiceNum', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    await openCreateInvoiceForm();

    // Seed has INV-001, INV-002, INV-003 → next should be INV-004.
    const invoiceDialog = screen.getByRole('dialog', { name: 'Create Invoice' });
    const invInput = within(invoiceDialog).getByLabelText('Invoice number (auto-generated on save)');
    expect(invInput.value).toMatch(/INV-004/);
    // Field is marked readOnly so the user can't pre-set it.
    expect(invInput).toHaveAttribute('readOnly');
  });

  it('renders the optional Deal dropdown with seeded deals', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    await openCreateInvoiceForm();

    const dealSelect = screen.getByLabelText(/Associated deal/i);
    expect(dealSelect).toBeInTheDocument();
    // Includes the placeholder "-- No Deal --" + the one seeded deal.
    expect(dealSelect.querySelectorAll('option').length).toBeGreaterThanOrEqual(2);
    expect(dealSelect.textContent).toMatch(/Acme Renewal/);
  });

  it('create-form POST includes dealId when a deal is selected', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    await openCreateInvoiceForm();
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && opts?.method === 'POST') {
        return Promise.resolve({ id: 99 });
      }
      return defaultFetchMock(url, opts);
    });

    const user = userEvent.setup();
    await user.click(screen.getByLabelText(/^Lead$/i));
    await user.click(await screen.findByRole('option', { name: /Acme Corp \(billing@acme.test\)/i }));
    fireEvent.change(screen.getByLabelText(/Associated deal/i), { target: { value: '1' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '250.00' } });
    fireEvent.change(screen.getByLabelText(/^Issue date$/i), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText(/^Due date$/i), { target: { value: '2099-08-15' } });

    fireEvent.click(screen.getByRole('button', { name: /Issue Invoice/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/billing' && opts?.method === 'POST'
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.dealId).toBe('1');
    });
  });

  it('create-form: failed POST surfaces a notify.error', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    await openCreateInvoiceForm();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && opts?.method === 'POST') {
        return Promise.reject(new Error('boom'));
      }
      return defaultFetchMock(url, opts);
    });

    const user = userEvent.setup();
    await user.click(screen.getByLabelText(/^Lead$/i));
    await user.click(await screen.findByRole('option', { name: /Acme Corp \(billing@acme.test\)/i }));
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '10.00' } });
    fireEvent.change(screen.getByLabelText(/^Issue date$/i), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText(/^Due date$/i), { target: { value: '2099-07-01' } });
    fireEvent.click(screen.getByRole('button', { name: /Issue Invoice/i }));

    await waitFor(() => expect(notifyError).toHaveBeenCalled());
    expect(notifyError.mock.calls[0][0]).toBe('boom');
  });

  it('Mark Paid failure surfaces a notify.error', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing/1/pay' && opts?.method === 'PUT') {
        return Promise.reject(new Error('server-blew-up'));
      }
      return defaultFetchMock(url, opts);
    });

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Mark invoice INV-001 as paid/i }));

    await waitFor(() => expect(notifyError).toHaveBeenCalled());
    expect(notifyError.mock.calls[0][0]).toMatch(/Failed to mark invoice as paid/i);
  });

  it('renders compact View and More actions for each invoice row', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    expect(screen.getAllByRole('button', { name: /View invoice/i })).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: /More actions for invoice/i })).toHaveLength(3);
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toHaveStyle({ textAlign: 'left' });

    openInvoiceActions('INV-001');
    expect(screen.getByRole('menu', { name: /Actions for invoice INV-001/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Download PDF for invoice INV-001/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Generate payment link for invoice INV-001/i })).toBeInTheDocument();
    const moreButton = screen.getByRole('button', { name: /More actions for invoice INV-001/i });
    expect(moreButton).toHaveTextContent('More');
    expect(moreButton.querySelector('.lucide-more-horizontal')).toBeNull();
    const menu = screen.getByRole('menu');
    expect(menu.parentElement).toBe(document.body);
    expect(menu.style.top).not.toBe('');
    expect(moreButton.closest('td')).toHaveClass('invoice-actions-cell--menu-open');
  });

  it('keeps the More menu outside the table and moves it above the button near the viewport edge', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    openInvoiceActions('INV-001');

    const button = screen.getByRole('button', { name: /More actions for invoice INV-001/i });
    const menu = screen.getByRole('menu', { name: /Actions for invoice INV-001/i });
    Object.defineProperty(menu, 'offsetWidth', { configurable: true, value: 200 });
    Object.defineProperty(menu, 'offsetHeight', { configurable: true, value: 100 });
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      top: 700, bottom: 730, left: 900, right: 1000, width: 100, height: 30,
    });

    fireEvent.scroll(window);
    expect(menu).toHaveStyle({ top: '593px', left: '800px' });
    expect(menu.closest('.invoice-table-scroll')).toBeNull();
  });

  it('gives the wellness invoice and product columns consistent usable widths', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    const columns = screen.getByRole('table').querySelectorAll('col');
    expect(columns[0].style.width).toBe('180px');
    expect(columns[2].style.width).toBe('250px');
    expect(columns[3].style.width).toBe('130px');
    expect(columns[9].style.width).toBe('250px');
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toHaveStyle({ textAlign: 'left' });
    expect(screen.getByRole('button', { name: /View invoice INV-001/i }).closest('td'))
      .toHaveStyle({ textAlign: 'left' });
    expect(screen.queryByRole('button', { name: 'Filter Invoice #' })).toBeNull();
    expect(screen.getByLabelText('Filter invoices by date range')).toBeInTheDocument();
    expect(screen.getByLabelText('Filter invoices by status')).toBeInTheDocument();
  });

  it('keeps the missing-quantity message fully visible in the wider quantity column', async () => {
    const invoiceWithoutQuantity = {
      ...sampleWellnessInvoices[0],
      id: 99,
      invoiceNum: 'INV-MISSING-QTY',
      lineItemsJson: JSON.stringify([
        { type: 'service', itemId: 21, name: 'Consultation', unitPrice: 1000, amount: 1000 },
      ]),
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([invoiceWithoutQuantity]);
      }
      return defaultFetchMock(url, opts);
    });
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });

    await waitFor(() => expect(screen.getByText('INV-MISSING-QTY')).toBeInTheDocument());
    const quantityCell = screen.getByText('No quantity recorded').closest('td');
    expect(quantityCell).toHaveClass('invoice-quantity-cell');
    expect(quantityCell).toHaveStyle({ whiteSpace: 'normal', overflow: 'visible' });
  });

  it('status filter narrows the ledger to a single status', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    // All three rows visible initially.
    expect(screen.getByText('INV-001')).toBeInTheDocument();
    expect(screen.getByText('INV-002')).toBeInTheDocument();
    expect(screen.getByText('INV-003')).toBeInTheDocument();

    // Filter -> PAID: only INV-002 remains.
    fireEvent.click(screen.getByRole('button', { name: 'Filter Status' }));
    const filter = screen.getByLabelText('Filter table by status');
    fireEvent.change(filter, { target: { value: 'PAID' } });
    expect(screen.queryByText('INV-001')).toBeNull();
    expect(screen.getByText('INV-002')).toBeInTheDocument();
    expect(screen.queryByText('INV-003')).toBeNull();

    // Filter -> ALL: all three rows back.
    fireEvent.change(filter, { target: { value: 'ALL' } });
    expect(screen.getByText('INV-001')).toBeInTheDocument();
    expect(screen.getByText('INV-002')).toBeInTheDocument();
    expect(screen.getByText('INV-003')).toBeInTheDocument();
  });

  it('opens Generic CRM column filters as popups from funnel buttons in the header', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    const table = screen.getByRole('table', { name: 'Invoices table' });
    expect(table.querySelectorAll('thead tr')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Filter Invoice #' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Filter Amount' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter Status' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter Due date' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter Issued' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter Lead' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Filter invoices by date range')).toBeNull();
    expect(screen.queryByLabelText('Filter invoices by status')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filter Amount' }));
    expect(screen.getByLabelText('Filter by currency')).toBeInTheDocument();
    expect(screen.queryByLabelText('Filter by exact amount')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filter Lead' }));
    const contactFilter = screen.getByLabelText('Filter by lead');
    expect(contactFilter.closest('.invoice-header-filter-popover')?.parentElement).toBe(document.body);
    fireEvent.change(contactFilter, { target: { value: 'Globex' } });
    expect(screen.queryByText('INV-001')).toBeNull();
    expect(screen.getByText('INV-002')).toBeInTheDocument();

    const clearFilters = screen.getByRole('button', { name: 'Clear filters' });
    expect(clearFilters.closest('th')).toHaveTextContent('Actions');
    fireEvent.click(clearFilters);
    expect(screen.getByText('INV-001')).toBeInTheDocument();
    expect(screen.getByText('INV-003')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Filter Status' }));
    fireEvent.change(screen.getByLabelText('Filter table by status'), { target: { value: 'VOIDED' } });
    expect(screen.getByText('INV-003')).toBeInTheDocument();
    expect(screen.queryByText('INV-001')).toBeNull();
  });

  it('offers preset and custom ranges in the Generic CRM due and issued date popups', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Filter Due date' }));
    const dueRange = screen.getByLabelText('Filter by due date range');
    expect([...dueRange.options].map((option) => option.textContent)).toEqual([
      'All time', 'Last 7 days', 'Last 30 days', 'Last 90 days', 'This month', 'This year', 'Custom range…',
    ]);
    fireEvent.change(dueRange, { target: { value: 'CUSTOM' } });
    const dueFrom = screen.getByLabelText('Filter due date from');
    const dueTo = screen.getByLabelText('Filter due date to');
    const dueFromPicker = vi.fn();
    const dueToPicker = vi.fn();
    Object.defineProperty(dueFrom, 'showPicker', { configurable: true, value: dueFromPicker });
    Object.defineProperty(dueTo, 'showPicker', { configurable: true, value: dueToPicker });
    fireEvent.click(dueFrom);
    fireEvent.click(dueTo);
    expect(dueFromPicker).toHaveBeenCalledTimes(1);
    expect(dueToPicker).toHaveBeenCalledTimes(1);
    fireEvent.change(dueFrom, { target: { value: '2026-05-15' } });
    fireEvent.change(dueTo, { target: { value: '2026-05-15' } });
    expect(screen.getByText('INV-002')).toBeInTheDocument();
    expect(screen.queryByText('INV-001')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Filter Issued' }));
    const issuedRange = screen.getByLabelText('Filter by issued date range');
    fireEvent.change(issuedRange, { target: { value: 'CUSTOM' } });
    const issuedFrom = screen.getByLabelText('Filter issued date from');
    const issuedTo = screen.getByLabelText('Filter issued date to');
    const issuedFromPicker = vi.fn();
    const issuedToPicker = vi.fn();
    Object.defineProperty(issuedFrom, 'showPicker', { configurable: true, value: issuedFromPicker });
    Object.defineProperty(issuedTo, 'showPicker', { configurable: true, value: issuedToPicker });
    fireEvent.click(issuedFrom);
    fireEvent.click(issuedTo);
    expect(issuedFromPicker).toHaveBeenCalledTimes(1);
    expect(issuedToPicker).toHaveBeenCalledTimes(1);
  });

  it('converts ledger amounts when a display currency is selected from the Amount popup', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/currencies?fields=summary') {
        return Promise.resolve([
          { code: 'USD', exchangeRate: 1, isBase: true },
          { code: 'INR', exchangeRate: 80, isBase: false },
        ]);
      }
      return defaultFetchMock(url, opts);
    });
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Filter Amount' }));
    const currency = screen.getByLabelText('Filter by currency');
    await waitFor(() => expect(currency.querySelector('option[value="INR"]')).not.toBeNull());
    fireEvent.change(currency, { target: { value: 'INR' } });

    const firstRow = screen.getByText('INV-001').closest('tr');
    expect(firstRow).toHaveTextContent('₹98764.80');
    expect(screen.getByText('INV-002')).toBeInTheDocument();
    expect(screen.getByText('INV-003')).toBeInTheDocument();
  });

  it('paginates invoice rows with a custom page size and keeps page bounds', async () => {
    const pagedInvoices = Array.from({ length: 12 }, (_, index) => ({
      ...sampleInvoices[0],
      id: index + 1,
      invoiceNum: `INV-${String(index + 1).padStart(3, '0')}`,
      status: index % 2 === 0 ? 'PAID' : 'UNPAID',
    }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing') return Promise.resolve(pagedInvoices);
      return defaultFetchMock(url, opts);
    });

    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    const table = screen.getByRole('table', { name: 'Invoices table' });
    expect(table.querySelectorAll('tbody tr')).toHaveLength(10);
    expect(screen.getByLabelText('Showing 1-10 of 12')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous invoice page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next invoice page' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Next invoice page' }));
    expect(screen.queryByText('INV-001')).toBeNull();
    expect(screen.getByText('INV-011')).toBeInTheDocument();
    expect(screen.getByLabelText('Showing 11-12 of 12')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next invoice page' })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Invoices per page'), {
      target: { value: 'custom' },
    });
    const customPageSize = screen.getByLabelText('Custom invoices per page');
    expect(customPageSize).toHaveValue(10);
    fireEvent.change(customPageSize, { target: { value: '3' } });
    expect(screen.getByLabelText('Showing 1-3 of 12')).toBeInTheDocument();
    expect(table.querySelectorAll('tbody tr')).toHaveLength(3);

    fireEvent.change(screen.getByLabelText('Invoices per page'), {
      target: { value: '25' },
    });
    expect(screen.getByLabelText('Showing 1-12 of 12')).toBeInTheDocument();
    expect(screen.getByText('INV-001')).toBeInTheDocument();
    expect(screen.getByText('INV-012')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous invoice page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next invoice page' })).toBeDisabled();
  });

  it('keeps the table header visible and offers Clear filters when no rows match', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/billing') return Promise.resolve([sampleInvoices[0]]);
      if (url === '/api/contacts' || url === '/api/contacts?status=Lead') return Promise.resolve(sampleContacts);
      if (url === '/api/deals') return Promise.resolve(sampleDeals);
      if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
      return Promise.resolve(null);
    });
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Filter Status' }));
    const filter = screen.getByLabelText('Filter table by status');
    fireEvent.change(filter, { target: { value: 'PAID' } });

    expect(screen.queryByText('INV-001')).toBeNull();
    expect(screen.getByText(/No invoices match the/i)).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Invoice #' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('INV-001')).toBeInTheDocument();
  });

  it('renders three clickable KPI filters and removes the Generic total-count chip', async () => {
    const currentPaidInvoice = {
      ...sampleInvoices[1],
      paidAt: new Date().toISOString(),
    };
    const overdueInvoice = {
      ...sampleInvoices[2],
      status: 'OVERDUE',
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing') return Promise.resolve([sampleInvoices[0], currentPaidInvoice, overdueInvoice]);
      return defaultFetchMock(url, opts);
    });
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    const outstanding = screen.getByRole('button', { name: /Outstanding:/i });
    const paidThisMonth = screen.getByRole('button', { name: /Paid This Month:/i });
    const overdue = screen.getByRole('button', { name: /1 Overdue/i });
    expect(screen.queryByText(/3 total invoices/i)).toBeNull();

    fireEvent.click(outstanding);
    expect(screen.getByText('INV-001')).toBeInTheDocument();
    expect(screen.queryByText('INV-002')).toBeNull();
    expect(screen.getByText('INV-003')).toBeInTheDocument();

    fireEvent.click(paidThisMonth);
    expect(screen.getByText('INV-002')).toBeInTheDocument();
    expect(screen.queryByText('INV-001')).toBeNull();

    fireEvent.click(overdue);
    expect(screen.getByText('INV-003')).toBeInTheDocument();
    expect(screen.queryByText('INV-002')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('INV-001')).toBeInTheDocument();
    expect(screen.getByText('INV-002')).toBeInTheDocument();
    expect(screen.getByText('INV-003')).toBeInTheDocument();
  });

  it('OVERDUE invoices surface an overdue-count pill', async () => {
    const withOverdue = [
      { ...sampleInvoices[0], id: 10, invoiceNum: 'INV-010', status: 'OVERDUE' },
      { ...sampleInvoices[0], id: 11, invoiceNum: 'INV-011', status: 'OVERDUE' },
    ];
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/billing') return Promise.resolve(withOverdue);
      if (url === '/api/contacts' || url === '/api/contacts?status=Lead') return Promise.resolve(sampleContacts);
      if (url === '/api/deals') return Promise.resolve(sampleDeals);
      if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
      return Promise.resolve(null);
    });
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-010')).toBeInTheDocument());
    expect(screen.getByText(/2 Overdue/i)).toBeInTheDocument();
    expect(screen.getAllByText('Overdue').length).toBeGreaterThanOrEqual(2);
  });

  it('clicking "Generate Payment Link" opens the payment-link modal scoped to that invoice', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing/1/payment-link' && opts?.method === 'POST') {
        return Promise.resolve({ url: 'http://test.example/pay/inv-001' });
      }
      return defaultFetchMock(url, opts);
    });

    openInvoiceActions('INV-001');
    const generateBtn = screen.getByRole('menuitem', { name: /Generate payment link for invoice INV-001/i });
    fireEvent.click(generateBtn);

    await waitFor(() => expect(screen.getByText(/Payment Link/i)).toBeInTheDocument());
    expect(screen.getByText('http://test.example/pay/inv-001')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Close payment dialog/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Close payment dialog/i }));
    expect(screen.queryByRole('button', { name: /Close payment dialog/i })).toBeNull();
  });

  it('keeps only the blue setup notice for a missing Generic CRM Razorpay gateway', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing/1/payment-link' && opts?.method === 'POST') {
        return Promise.reject(Object.assign(
          new Error('Razorpay is not configured for this account. Please add your keys in Settings → Payment.'),
          { code: 'NO_GATEWAY' },
        ));
      }
      return defaultFetchMock(url, opts);
    });

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Generate payment link for invoice INV-001/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/billing/1/payment-link',
      expect.objectContaining({ method: 'POST' }),
    ));
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('payment modal displays the generated link and a Copy button', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing/1/payment-link' && opts?.method === 'POST') {
        return Promise.resolve({ url: 'http://test.example/pay/inv-001' });
      }
      return defaultFetchMock(url, opts);
    });

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Generate payment link for invoice INV-001/i }));
    await waitFor(() => expect(screen.getByText(/Payment Link/i)).toBeInTheDocument());

    expect(screen.getByText('http://test.example/pay/inv-001')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Copy$/i })).toBeInTheDocument();
  });

  it('clicking "Recur" opens the recur modal with frequency options', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Create Recurring/i }));

    expect(screen.getByText(/Set up recurring billing/i)).toBeInTheDocument();
    const recurringDialog = screen.getByText(/Set up recurring billing/i).closest('.card');
    expect(recurringDialog).toHaveClass('invoice-recurring-modal--generic');
    expect(recurringDialog.parentElement).toHaveClass('invoice-recurring-backdrop--generic');
    // The activate button reads "Activate monthly" by default.
    expect(screen.getByRole('button', { name: /Activate monthly/i })).toBeInTheDocument();
  });

  it('activating recurring PUTs /api/billing/<id>/recurring with isRecurring=true', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing/1/recurring' && opts?.method === 'PUT') {
        return Promise.resolve({ id: 1, isRecurring: true });
      }
      return defaultFetchMock(url, opts);
    });

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Create Recurring/i }));

    fireEvent.click(screen.getByRole('button', { name: /Activate monthly/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/billing/1/recurring' && opts?.method === 'PUT'
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.isRecurring).toBe(true);
      expect(body.recurFrequency).toBe('monthly');
    });
  });

  it('a recurring invoice shows its frequency label on the Recur button, not "Recur"', async () => {
    const withRecurring = [
      { ...sampleInvoices[0], id: 50, invoiceNum: 'INV-050', isRecurring: true, recurFrequency: 'quarterly' },
    ];
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/billing') return Promise.resolve(withRecurring);
      if (url === '/api/contacts' || url === '/api/contacts?status=Lead') return Promise.resolve(sampleContacts);
      if (url === '/api/deals') return Promise.resolve(sampleDeals);
      if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
      return Promise.resolve(null);
    });
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-050')).toBeInTheDocument());

    openInvoiceActions('INV-050');
    expect(screen.getByRole('menuitem', { name: /Recurring: quarterly/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Create Recurring/i })).toBeNull();
  });

  it('opening Recur on an already-recurring invoice offers "Stop recurring" (not Activate)', async () => {
    const withRecurring = [
      { ...sampleInvoices[0], id: 51, invoiceNum: 'INV-051', isRecurring: true, recurFrequency: 'monthly' },
    ];
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/billing') return Promise.resolve(withRecurring);
      if (url === '/api/contacts' || url === '/api/contacts?status=Lead') return Promise.resolve(sampleContacts);
      if (url === '/api/deals') return Promise.resolve(sampleDeals);
      if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
      return Promise.resolve(null);
    });
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-051')).toBeInTheDocument());

    openInvoiceActions('INV-051');
    fireEvent.click(screen.getByRole('menuitem', { name: /Recurring: monthly/i }));

    expect(screen.getByText(/Stop recurring billing/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Stop recurring/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Activate monthly/i })).toBeNull();
  });

  it('row with null contact shows a clear no-customer message', async () => {
    const noContact = [
      { ...sampleInvoices[0], id: 70, invoiceNum: 'INV-070', contact: null },
    ];
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/billing') return Promise.resolve(noContact);
      if (url === '/api/contacts' || url === '/api/contacts?status=Lead') return Promise.resolve(sampleContacts);
      if (url === '/api/deals') return Promise.resolve(sampleDeals);
      if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
      return Promise.resolve(null);
    });
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-070')).toBeInTheDocument());
    expect(screen.getByText('No customer data')).toBeInTheDocument();
  });

  it('nextInvoiceNum defaults to INV-001 when the invoice list is empty', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/billing') return Promise.resolve([]);
      if (url === '/api/contacts' || url === '/api/contacts?status=Lead') return Promise.resolve(sampleContacts);
      if (url === '/api/deals') return Promise.resolve(sampleDeals);
      if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
      return Promise.resolve(null);
    });
    renderInvoices();
    await waitFor(() => expect(screen.getByText(/No invoices yet/i)).toBeInTheDocument());
    await openCreateInvoiceForm();
    const invoiceDialog = screen.getByRole('dialog', { name: 'Create Invoice' });
    const invInput = within(invoiceDialog).getByLabelText('Invoice number (auto-generated on save)');
    expect(invInput.value).toBe('INV-001');
  });

  it('OVERDUE rows still expose Mark Paid + Generate Payment Link + Void (status branches as not-paid not-voided)', async () => {
    const overdue = [
      { ...sampleInvoices[0], id: 80, invoiceNum: 'INV-080', status: 'OVERDUE' },
    ];
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/billing') return Promise.resolve(overdue);
      if (url === '/api/contacts' || url === '/api/contacts?status=Lead') return Promise.resolve(sampleContacts);
      if (url === '/api/deals') return Promise.resolve(sampleDeals);
      if (url === '/api/payments/config') return Promise.resolve(samplePaymentConfig);
      return Promise.resolve(null);
    });
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-080')).toBeInTheDocument());

    openInvoiceActions('INV-080');
    expect(screen.getByRole('menuitem', { name: /Generate payment link for invoice INV-080/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Mark invoice INV-080 as paid/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Void invoice INV-080/i })).toBeInTheDocument();
  });

  it('Generate Payment Link is hidden on PAID rows AND on VOIDED rows', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    openInvoiceActions('INV-002');
    expect(screen.queryByRole('menuitem', { name: /Generate payment link for invoice INV-002/i })).toBeNull();
    openInvoiceActions('INV-003');
    expect(screen.queryByRole('menuitem', { name: /Generate payment link for invoice INV-003/i })).toBeNull();
    openInvoiceActions('INV-001');
    expect(screen.getByRole('menuitem', { name: /Generate payment link for invoice INV-001/i })).toBeInTheDocument();
  });

  it('clicking PDF on a row fires fetch against /api/billing/<id>/pdf with Bearer token', async () => {
    const blobSpy = vi.fn(() => Promise.resolve(new Blob(['%PDF-stub'], { type: 'application/pdf' })));
    const fetchSpy = vi.fn(() => Promise.resolve({ ok: true, blob: blobSpy }));
    const origFetch = global.fetch;
    global.fetch = fetchSpy;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:stub');
    URL.revokeObjectURL = vi.fn();

    try {
      renderInvoices();
      await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

      openInvoiceActions('INV-001');
      fireEvent.click(screen.getByRole('menuitem', { name: /Download PDF for invoice INV-001/i }));

      await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
      const [url, opts] = fetchSpy.mock.calls[0];
      expect(url).toMatch(/\/api\/billing\/1\/pdf$/);
      expect(opts.headers.Authorization).toMatch(/^Bearer test-token$/);
    } finally {
      global.fetch = origFetch;
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('opens the invoice in a branded preview dialog with a direct PDF download action', async () => {
    const fetchSpy = vi.fn(() => Promise.resolve({
      ok: true,
      blob: () => Promise.resolve(new Blob(['%PDF-preview'], { type: 'application/pdf' })),
    }));
    const origFetch = global.fetch;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    global.fetch = fetchSpy;
    URL.createObjectURL = vi.fn(() => 'blob:invoice-preview');
    URL.revokeObjectURL = vi.fn();

    try {
      renderInvoices();
      await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

      fireEvent.click(screen.getByRole('button', { name: /View invoice INV-001/i }));

      const dialog = await screen.findByRole('dialog', { name: 'Invoice preview INV-001' });
      expect(dialog).toHaveClass('invoice-pdf-preview--generic');
      expect(within(dialog).getByText('Invoice PDF')).toBeInTheDocument();
      expect(within(dialog).getByRole('link', { name: 'Download invoice INV-001' }))
        .toHaveAttribute('download', 'INV-001.pdf');
      expect(within(dialog).getByTitle('Invoice preview INV-001')).toHaveAttribute('src', 'blob:invoice-preview');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Close invoice preview' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    } finally {
      global.fetch = origFetch;
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('PDF fetch failure surfaces a notify.error', async () => {
    const fetchSpy = vi.fn(() => Promise.resolve({ ok: false, blob: () => Promise.resolve(new Blob()) }));
    const origFetch = global.fetch;
    global.fetch = fetchSpy;

    try {
      renderInvoices();
      await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

      openInvoiceActions('INV-001');
      fireEvent.click(screen.getByRole('menuitem', { name: /Download PDF for invoice INV-001/i }));

      await waitFor(() => expect(notifyError).toHaveBeenCalled());
      expect(notifyError.mock.calls.some(c => /Failed to download PDF/i.test(String(c[0])))).toBe(true);
    } finally {
      global.fetch = origFetch;
    }
  });

  it('Recur modal Cancel closes the modal without firing a PUT', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Create Recurring/i }));
    expect(screen.getByText(/Set up recurring billing/i)).toBeInTheDocument();

    fetchApiMock.mockClear();
    const cancels = screen.getAllByRole('button', { name: /^Cancel$/i });
    fireEvent.click(cancels[cancels.length - 1]);

    expect(screen.queryByText(/Set up recurring billing/i)).toBeNull();
    const recurCall = fetchApiMock.mock.calls.find(
      ([url, opts]) => /\/recurring$/.test(url) && opts?.method === 'PUT'
    );
    expect(recurCall).toBeFalsy();
  });

  it('payment modal summary names the invoice contact and amount', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing/1/payment-link' && opts?.method === 'POST') {
        return Promise.resolve({ url: 'http://test.example/pay/inv-001' });
      }
      return defaultFetchMock(url, opts);
    });

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Generate payment link for invoice INV-001/i }));
    await waitFor(() => expect(screen.getByText(/Payment Link/i)).toBeInTheDocument());

    const summary = screen.getByText((content, element) =>
      /Share this link with/.test(content) &&
      element?.textContent?.includes('Acme Corp') &&
      element?.textContent?.includes('INV-001')
    );
    expect(summary).toBeInTheDocument();
  });

  it('payment modal closes when the dark overlay is clicked (outside the dialog body)', async () => {
    renderInvoices();
    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing/1/payment-link' && opts?.method === 'POST') {
        return Promise.resolve({ url: 'http://test.example/pay/inv-001' });
      }
      return defaultFetchMock(url, opts);
    });

    openInvoiceActions('INV-001');
    fireEvent.click(screen.getByRole('menuitem', { name: /Generate payment link for invoice INV-001/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Close payment dialog/i })).toBeInTheDocument());

    // Walk up to the overlay (first ancestor with position:fixed).
    const heading = screen.getByRole('heading', { name: /Payment Link/i });
    let node = heading;
    while (node && node.style?.position !== 'fixed') node = node.parentElement;
    expect(node).toBeTruthy();
    fireEvent.click(node);

    await waitFor(() => expect(screen.queryByRole('button', { name: /Close payment dialog/i })).toBeNull());
  });
});

describe('<Invoices /> — wellness customer invoice form', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
    notifyConfirm.mockReset();
    notifyConfirm.mockResolvedValue(true);
    fetchApiMock.mockImplementation(defaultFetchMock);
  });

  it('shows the wellness-only customer details and catalog sections without travel controls', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText('Invoice Ledger')).toBeInTheDocument());
    const wellnessInvoicePage = document.querySelector('.invoices-mobile-page');
    const wellnessSummaryControls = document.querySelector('.invoice-summary-controls');
    expect(wellnessInvoicePage).toHaveClass('invoices-wellness-page');
    expect(wellnessInvoicePage).not.toHaveClass('invoices-generic-page');
    expect(wellnessSummaryControls.querySelector('.invoice-summary-badges')).toBeInTheDocument();
    expect(wellnessSummaryControls.querySelector('.invoice-filters')).toBeInTheDocument();
    await openCreateInvoiceForm();

    expect(screen.getByRole('heading', { name: /Customer Details/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Invoice items/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Customer or patient/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Patient visit/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Customer ID/i)).toBeNull();
    expect(screen.getByLabelText(/Full name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Phone number/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Email address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/GSTIN/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Billing address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Shipping or service address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Payment mode/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Filter invoices by sub-brand/i)).toBeNull();
    expect(screen.queryByLabelText(/^Sub-brand$/i)).toBeNull();
  });

  it('uses a bounded backend search for wellness patients', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/wellness/patients?limit=50&offset=0&fields=full') {
        return Promise.resolve({ patients: [samplePatients[0]], total: 1 });
      }
      if (url === '/api/wellness/patients?limit=50&offset=0&fields=full&q=Arjun') {
        return Promise.resolve({ patients: [samplePatients[1]], total: 1 });
      }
      return defaultFetchMock(url, opts);
    });
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText('Invoice Ledger')).toBeInTheDocument());
    await openCreateInvoiceForm();

    const patientPicker = screen.getByRole('combobox', { name: /Customer or patient/i });
    fireEvent.focus(patientPicker);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Priya Sharma/ })).toBeInTheDocument();
    });
    fireEvent.change(patientPicker, { target: { value: 'Arjun' } });
    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/wellness/patients?limit=50&offset=0&fields=full&q=Arjun',
        { silent: true },
      );
      expect(screen.getByRole('option', { name: /Arjun Mehta/ })).toBeInTheDocument();
    });
    expect(fetchApiMock.mock.calls.some(([url]) => String(url).includes('offset=50'))).toBe(false);
  });

  it('finds products beyond the first catalogue page through backend search', async () => {
    const rareProduct = { id: 999, name: 'Rare treatment kit', price: 725, discountedPrice: null };
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/wellness/products?paginate=true&page=1&limit=100&q=Rare') {
        return Promise.resolve({ items: [rareProduct], pagination: { total: 1 } });
      }
      return defaultFetchMock(url, opts);
    });
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText('Invoice Ledger')).toBeInTheDocument());
    await openCreateInvoiceForm();

    fireEvent.change(screen.getByLabelText(/Line item 1 type/i), { target: { value: 'product' } });
    const productPicker = screen.getByRole('combobox', { name: /Line item 1 product or service/i });
    fireEvent.click(productPicker);
    const productSearch = screen.getByRole('searchbox', { name: /Search products/i });
    fireEvent.change(productSearch, { target: { value: 'Rare' } });

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/wellness/products?paginate=true&page=1&limit=100&q=Rare',
      );
      expect(screen.getByRole('option', { name: 'Rare treatment kit' })).toBeInTheDocument();
    });
  });

  it('keeps the create modal fixed while scrolling only its form content', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText('Invoice Ledger')).toBeInTheDocument());
    await openCreateInvoiceForm();

    const dialog = screen.getByRole('dialog', { name: /Create Invoice/i });
    const formScroller = dialog.querySelector('.invoice-create-form-scroll');
    expect(dialog.style.position).toBe('fixed');
    expect(dialog.style.overflow).toBe('hidden');
    expect(formScroller.style.overflowY).toBe('auto');
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.click(screen.getByRole('button', { name: /Close create invoice form/i }));
    await waitFor(() => expect(document.body.style.overflow).toBe(''));
  });

  it('prefills a patient profile, calculates catalog totals, and POSTs wellness invoice details', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText('Invoice Ledger')).toBeInTheDocument());
    await openCreateInvoiceForm();

    const patientPicker = screen.getByRole('combobox', { name: /Customer or patient/i });
    fireEvent.focus(patientPicker);
    fireEvent.click(screen.getByRole('option', { name: /Priya Sharma/i }));

    expect(screen.getByLabelText(/Full name/i).value).toBe('Priya Sharma');
    expect(screen.getByLabelText(/Phone number/i).value).toBe('+919876543210');
    expect(screen.getByLabelText(/Email address/i).value).toBe('priya@example.in');

    await waitFor(() => expect(screen.getByRole('option', { name: /Skin consultation/ })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/Patient visit/i), { target: { value: '501' } });
    await waitFor(() => {
      expect(screen.getByLabelText(/Line item 1 product or service/i)).toHaveTextContent('Skin consultation');
      expect(screen.getByLabelText(/Line item 2 product or service/i)).toHaveTextContent('Aftercare kit');
    });
    expect(screen.getByText('₹2500.00', { selector: 'strong' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Invoice tax percentage'), { target: { value: '5' } });
    expect(screen.getByText(/Tax \(5%\)/)).toBeInTheDocument();
    expect(screen.getByText(/2625\.00/, { selector: 'strong' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Billing address/i), { target: { value: '12 Clinic Road, Ranchi' } });
    fireEvent.change(screen.getByLabelText(/Shipping or service address/i), { target: { value: '12 Clinic Road, Ranchi' } });
    fireEvent.change(screen.getByLabelText(/^Issue date$/i), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText(/Due date/i), { target: { value: '2099-12-31' } });
    fireEvent.change(screen.getByLabelText(/Payment mode/i), { target: { value: 'upi' } });

    fireEvent.click(screen.getByRole('button', { name: /Issue Invoice/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/billing' && opts?.method === 'POST',
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.patientId).toBe('11');
      expect(body.visitId).toBe('501');
      expect(body.customerName).toBe('Priya Sharma');
      expect(body.customerEmail).toBe('priya@example.in');
      expect(body.billingAddress).toBe('12 Clinic Road, Ranchi');
      expect(body.paymentMode).toBe('upi');
      expect(body.taxPercent).toBe(5);
      expect(body.amount).toBe(2625);
      expect(body.lineItems).toEqual([
        expect.objectContaining({ type: 'service', itemId: '21', quantity: 1, unitPrice: '1500' }),
        expect.objectContaining({ type: 'product', itemId: '31', quantity: 2, unitPrice: '500' }),
      ]);
      expect(body.subBrand).toBeUndefined();
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Create Invoice/i })).toBeNull();
      expect(notifySuccess).toHaveBeenCalledWith('Invoice created successfully');
    });
  });

  it('calculates a coupon against the subtotal plus tax and submits the final total', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText('Invoice Ledger')).toBeInTheDocument());
    await openCreateInvoiceForm();

    const patientPicker = screen.getByRole('combobox', { name: /Customer or patient/i });
    fireEvent.focus(patientPicker);
    fireEvent.click(screen.getByRole('option', { name: /Priya Sharma/i }));

    const servicePicker = screen.getByRole('combobox', { name: /Line item 1 product or service/i });
    fireEvent.click(servicePicker);
    fireEvent.click(await screen.findByRole('option', { name: /Skin consultation/i }));
    fireEvent.click(screen.getByRole('button', { name: /Add item/i }));
    fireEvent.change(screen.getByLabelText(/Line item 2 type/i), { target: { value: 'coupon' } });
    const couponPicker = screen.getByRole('combobox', { name: /Line item 2 product or service/i });
    fireEvent.click(couponPicker);
    fireEvent.click(await screen.findByRole('option', { name: /SAVE10 \(10% off\)/i }));
    fireEvent.change(screen.getByLabelText('Invoice tax percentage'), { target: { value: '4' } });

    expect(screen.getByLabelText(/Line item 2 unit price/i).value).toBe('-156.00');
    expect(screen.getByText(/Discount \/ coupon/i)).toBeInTheDocument();
    expect(screen.getByText(/1404\.00/, { selector: 'strong' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Issue date$/i), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText(/Due date/i), { target: { value: '2099-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: /Issue Invoice/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/billing' && opts?.method === 'POST',
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.taxPercent).toBe(4);
      expect(body.amount).toBe(1404);
      expect(body.lineItems).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'service', itemId: '21' }),
        expect.objectContaining({ type: 'coupon', itemId: '51', unitPrice: null, quantity: 1 }),
      ]));
    });
  });

  it('uses the persisted final visit bill instead of the catalogue service price', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/wellness/patients/11/visits') {
        return Promise.resolve([{ ...sampleVisit, amountCharged: 5000 }]);
      }
      if (url === '/api/wellness/visits/501/consumptions') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });

    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText('Invoice Ledger')).toBeInTheDocument());
    await openCreateInvoiceForm();

    const patientPicker = screen.getByRole('combobox', { name: /Customer or patient/i });
    fireEvent.focus(patientPicker);
    fireEvent.click(screen.getByRole('option', { name: /Priya Sharma/i }));
    await waitFor(() => expect(screen.getByRole('option', { name: /Skin consultation/ })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/Patient visit/i), { target: { value: '501' } });

    await waitFor(() => {
      expect(screen.getByLabelText(/Line item 1 unit price/i).value).toBe('5000');
      expect(screen.getByText('₹5000.00', { selector: 'strong' })).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/^Issue date$/i), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText(/Due date/i), { target: { value: '2099-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: /Issue Invoice/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/billing' && opts?.method === 'POST',
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.amount).toBe(5000);
      expect(body.lineItems).toEqual([
        expect.objectContaining({ type: 'service', itemId: '21', unitPrice: '5000' }),
      ]);
    });
  });

  it('does not submit line items whose rounded total differs from the visit final bill', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/wellness/patients/11/visits') {
        return Promise.resolve([{ ...sampleVisit, amountCharged: 100 }]);
      }
      if (url === '/api/wellness/visits/501/consumptions') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });

    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText('Invoice Ledger')).toBeInTheDocument());
    await openCreateInvoiceForm();

    const patientPicker = screen.getByRole('combobox', { name: /Customer or patient/i });
    fireEvent.focus(patientPicker);
    fireEvent.click(screen.getByRole('option', { name: /Priya Sharma/i }));
    await waitFor(() => expect(screen.getByRole('option', { name: /Skin consultation/ })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/Patient visit/i), { target: { value: '501' } });
    await waitFor(() => expect(screen.getByLabelText(/Line item 1 unit price/i).value).toBe('100'));

    fireEvent.change(screen.getByLabelText(/Line item 1 quantity/i), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText(/^Issue date$/i), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText(/Due date/i), { target: { value: '2099-12-31' } });
    fireEvent.click(screen.getByRole('button', { name: /Issue Invoice/i }));

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        'The invoice line items must add up exactly to the visit final bill',
      );
    });
    expect(
      fetchApiMock.mock.calls.some(
        ([url, opts]) => url === '/api/billing' && opts?.method === 'POST',
      ),
    ).toBe(false);
  });

  it('shows wellness customer, product/service, quantity, and payment columns in the ledger', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleWellnessInvoices);
      }
      return defaultFetchMock(url, opts);
    });
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });

    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    expect(screen.getByRole('columnheader', { name: /Customer \/ Patient/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Invoice Items/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /^Qty$/i })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Payment Mode/i })).toBeInTheDocument();
    expect(screen.getByText('Priya Sharma')).toBeInTheDocument();
    expect(screen.getByText('Skin consultation')).toBeInTheDocument();
    expect(screen.getByText('Aftercare kit')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '2 1' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: /1 100/ })).toBeNull();
    expect(screen.getByText('UPI')).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '2026-06-01' }).querySelector('svg')).toBeNull();
    const wellnessUnpaidBadge = screen.getAllByText('Unpaid').find((node) => node.closest('tr'));
    expect(wellnessUnpaidBadge.getAttribute('style')).toMatch(/border:\s*0px?\s+solid\s+transparent/i);
  });

  it('shows the imported mixed payment split alongside the generated service for INV-002145', async () => {
    const invoice = {
      id: 2145,
      invoiceNum: 'INV-002145',
      amount: 6275,
      amountPaid: 6275,
      balance: 0,
      status: 'PAID',
      dueDate: '2026-10-29',
      issuedDate: '2026-10-29',
      patientId: 11,
      customerName: 'Dipika',
      paymentMode: 'combined',
      lineItemsJson: JSON.stringify([
        { type: 'service', itemId: 21, name: 'Dr Consultation', quantity: 1, unitPrice: 6275, amount: 6275 },
      ]),
      importedPaymentSplit: { Cash: 6200, UPI: 75 },
    };
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/billing' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([invoice]);
      }
      return defaultFetchMock(url, opts);
    });

    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });

    const invoiceNumber = await screen.findByText('INV-002145');
    const row = invoiceNumber.closest('tr');
    expect(row).toHaveTextContent('Dr Consultation');
    expect(row).toHaveTextContent('Mixed payment');
    expect(row).toHaveTextContent(/Cash: ₹6?,?200\.00/);
    expect(row).toHaveTextContent(/UPI: ₹75\.00/);
    expect(screen.getByText('Cash: ₹6200.00')).toBeInTheDocument();
    expect(screen.getByText('UPI: ₹75.00')).toBeInTheDocument();
  });
});

describe('<Invoices /> — server-side date filter', () => {
  /** Same as defaultFetchMock but tolerant of a query string on /api/billing. */
  function rangeAwareMock(url, opts) {
    if (String(url).startsWith('/api/billing') && (!opts || !opts.method || opts.method === 'GET')) {
      return Promise.resolve(sampleInvoices);
    }
    return defaultFetchMock(url, opts);
  }

  /** The most recent GET to the ledger endpoint. */
  function lastLedgerCall() {
    const calls = fetchApiMock.mock.calls.filter(
      ([url, opts]) => String(url).startsWith('/api/billing') && (!opts || !opts.method || opts.method === 'GET'),
    );
    return calls.length ? String(calls[calls.length - 1][0]) : null;
  }

  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyError.mockReset();
    notifyInfo.mockReset();
    notifySuccess.mockReset();
    notifyConfirm.mockReset();
    notifyConfirm.mockResolvedValue(true);
    fetchApiMock.mockImplementation(rangeAwareMock);
  });

  it('sends no date params by default, so the ledger URL is unchanged', async () => {
    renderInvoices();
    await waitFor(() => expect(lastLedgerCall()).toBe('/api/billing'));
    // The whole point of defaulting to "All time": every existing caller and
    // test keeps hitting the bare endpoint.
    expect(lastLedgerCall()).not.toContain('from=');
    expect(lastLedgerCall()).not.toContain('dateField=');
  });

  it('re-fetches from the backend with a date range when a preset is picked', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(lastLedgerCall()).toBe('/api/billing'));

    fireEvent.change(screen.getByLabelText(/filter invoices by date range/i), {
      target: { value: '30' },
    });

    // The assertion that matters for "make sure it is from the backend": the
    // page issues a NEW request rather than slicing the array it already has.
    await waitFor(() => expect(lastLedgerCall()).toContain('from='));
    const url = lastLedgerCall();
    expect(url).toMatch(/from=\d{4}-\d{2}-\d{2}/);
    expect(url).not.toContain('dateField=');
    // A relative preset has no upper bound — "last 30 days" runs to now.
    expect(url).not.toContain('to=');
  });

  it('does not render a separate date-column filter next to the date range', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(lastLedgerCall()).toBe('/api/billing'));

    expect(screen.queryByLabelText(/choose which invoice date to filter on/i)).toBeNull();
    expect(screen.getByLabelText(/filter invoices by date range/i))
      .toHaveClass('invoice-date-range-filter');
    expect(screen.getByLabelText(/filter invoices by status/i)).toBeInTheDocument();
  });

  it('custom range exposes both date inputs and sends from + to', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(lastLedgerCall()).toBe('/api/billing'));

    fireEvent.change(screen.getByLabelText(/filter invoices by date range/i), {
      target: { value: 'CUSTOM' },
    });
    fireEvent.change(screen.getByLabelText(/^from date$/i), { target: { value: '2026-08-01' } });
    fireEvent.change(screen.getByLabelText(/^to date$/i), { target: { value: '2026-08-28' } });

    await waitFor(() => expect(lastLedgerCall()).toContain('to=2026-08-28'));
    expect(lastLedgerCall()).toContain('from=2026-08-01');
    expect(lastLedgerCall()).not.toContain('dateField=');
  });

  it('leaves color-scheme to the stylesheet so the picker icon survives both themes', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(lastLedgerCall()).toBe('/api/billing'));

    fireEvent.change(screen.getByLabelText(/filter invoices by date range/i), {
      target: { value: 'CUSTOM' },
    });

    // index.css drives `color-scheme` off [data-theme] for every date input so
    // the browser's native calendar button renders dark-on-light in light mode
    // and light-on-dark in dark mode. An INLINE color-scheme outranks that
    // stylesheet rule — pinning "dark" painted a light icon onto light mode's
    // light input and the button vanished. Nothing here may set it inline.
    for (const label of [/^from date$/i, /^to date$/i]) {
      const input = screen.getByLabelText(label);
      expect(input.style.colorScheme).toBe('');
      expect(input.getAttribute('style') || '').not.toMatch(/color-scheme/i);
    }
  });

  it('the count chip stops claiming a tenant-wide total once a range is active', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' });
    await waitFor(() => expect(screen.getByText(/total invoices/i)).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText(/filter invoices by date range/i), {
      target: { value: '30' },
    });

    // Every KPI chip is derived from the now-filtered array, so a label
    // reading "total invoices" would misreport the ledger.
    await waitFor(() => expect(screen.getByText(/invoices in range/i)).toBeInTheDocument());
    expect(screen.queryByText(/total invoices/i)).toBeNull();
  });
});

describe('<Invoices /> — report drill-down filter', () => {
  it('filters the ledger to invoice ids supplied by a report link', async () => {
    renderInvoices(ADMIN_USER, { vertical: 'wellness', defaultCurrency: 'INR' }, ['/invoices?invoiceIds=1']);

    await waitFor(() => expect(screen.getByText('INV-001')).toBeInTheDocument());
    expect(screen.queryByText('INV-002')).toBeNull();
    expect(screen.queryByText('INV-003')).toBeNull();
    expect(screen.getByText(/Report drill-down: 1 invoice/i)).toBeInTheDocument();
  });
});

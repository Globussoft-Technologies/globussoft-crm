/**
 * Expenses.test.jsx — vitest + RTL coverage for frontend/src/pages/Expenses.jsx.
 *
 * Pinned to the CURRENT component shape (recipient + payment-method-split form,
 * 21 CATEGORY_OPTIONS, single Submit-for-Approval button, notify.prompt-based
 * rejection modal, notify.confirm-based delete). An earlier version of this
 * file pinned a speculative shape (Save-as-Draft, contacts dropdown,
 * window.prompt) that the component never implemented; this rewrite pins to
 * code reality per the verifying-gap-card-claims standing rule.
 *
 * Scope:
 *   1. Page chrome: heading, 4 Generic CRM summary cards (Pending / Approved /
 *      Reimbursed / total count), New Expense button + modal form +
 *      Submit-for-Approval button.
 *   2. Mount fires GET /api/expenses (component does NOT load /api/contacts).
 *   3. Empty list renders "No expenses recorded yet." + a zero total-expenses
 *      summary card.
 *   4. Each row renders title + $-formatted amount + CategoryBadge +
 *      StatusBadge + user-name-or-email-or-em-dash + formatted date; long
 *      payment/category values expose their full text as native tooltips.
 *   5. Category dropdown lists the canonical 21-item CATEGORY_OPTIONS with
 *      default "Building Rent".
 *   6. Submit POSTs /api/expenses with the canonical body shape (title +
 *      description + amount-as-float + category + expenseDate + notes +
 *      status:Pending), then closes the modal + notify.success + reload.
 *   7. Required-field validators fire notify.error WITHOUT POSTing.
 *   8. Payment-method total mismatch fires notify.error WITHOUT POSTing;
 *      matching breakdown encodes into notes as JSON.
 *   9. Amount input pins type=number + step=0.01 + min=0 + required.
 *  10. Row-action gating per status: Draft→Submit, Pending→Approve+Reject,
 *      Approved→Reimburse (title="Mark Reimbursed"), every row→Delete.
 *  11. Approve PATCHes /api/expenses/:id/approve + success toast.
 *  12. Reject prompts via notify.prompt; cancel (null) aborts; reason PATCHes
 *      /api/expenses/:id/reject with { reason } body.
 *  13. Reimburse PUTs /api/expenses/:id with { status: 'Reimbursed' }.
 *  14. Delete confirms via notify.confirm; cancel aborts; confirm DELETEs.
 *  15. Failed POST surfaces notify.error AND does NOT clear the form.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const indexCss = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

// Stable notify object reference (the page uses useNotify inside async
// handlers — fresh objects per render risk identity-change cascades for any
// future useCallback dep). Mirrors the Patients/Approvals patterns.
const notifyError = vi.fn();
const notifySuccess = vi.fn();
const notifyConfirm = vi.fn();
const notifyPrompt = vi.fn();
const notifyObj = {
  error: notifyError,
  info: vi.fn(),
  success: notifySuccess,
  confirm: (...args) => notifyConfirm(...args),
  prompt: (...args) => notifyPrompt(...args),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

vi.mock('../utils/money', () => ({
  formatMoney: (n, options) => `${options?.currency === 'INR' ? '₹' : '$'}${Number(n).toFixed(2)}`,
  currencySymbol: () => '$',
}));

vi.mock('../utils/date', () => ({
  formatDate: (d) => (d ? new Date(d).toISOString().slice(0, 10) : '—'),
  formatGenericCrmDateTime: (d) => (d ? `Generic ${new Date(d).toISOString()}` : '—'),
  todayDateInput: () => '2099-12-31',
}));

import Expenses from '../pages/Expenses';
import { AuthContext } from '../appContexts';

const sampleExpenses = [
  {
    id: 1,
    title: 'Office stationery',
    amount: 120.5,
    category: 'Stationery',
    status: 'Draft',
    expenseDate: '2026-04-01',
    createdAt: '2026-11-12T11:21:00.000Z',
    pdfUrl: 'https://files.example.test/expense-1.pdf',
    pdfFileName: 'expense-1.pdf',
    notes: JSON.stringify({ payment: { cash: 60, card: 40, online: 20, upi: 10 } }),
    user: { id: 7, name: 'Priya Kapoor', email: 'priya@x.test' },
  },
  {
    id: 2,
    title: 'Figma seat',
    amount: 15,
    category: 'Software/Tech Expenses',
    status: 'Pending',
    expenseDate: '2026-04-03',
    notes: '',
    user: { id: 7, name: 'Priya Kapoor', email: 'priya@x.test' },
  },
  {
    id: 3,
    title: 'Electricity bill',
    amount: 42.75,
    category: 'Electricity Bill',
    status: 'Approved',
    expenseDate: '2026-04-05',
    notes: '',
    user: null,
  },
  {
    id: 4,
    title: 'AdWords March',
    amount: 1000,
    category: 'Marketing Expenses',
    status: 'Reimbursed',
    expenseDate: '2026-03-31',
    notes: '',
    user: { id: 8, name: null, email: 'finance@x.test' },
  },
];

function defaultFetch(url, opts) {
  const method = opts?.method || 'GET';
  if (url === '/api/expenses' && method === 'GET') {
    return Promise.resolve(sampleExpenses);
  }
  if (url === '/api/expenses/types' && method === 'GET') {
    return Promise.resolve([{ id: 4, name: 'Office' }]);
  }
  if (url === '/api/expenses/public-links' && method === 'POST') {
    return Promise.resolve({ url: 'http://localhost:5173/expense/test-token', expiresAt: '2026-12-13T00:00:00.000Z' });
  }
  return Promise.resolve({ ok: true });
}

function renderExpenses() {
  return render(
    <AuthContext.Provider value={{
      user: { userId: 7, role: 'ADMIN' },
      tenant: { id: 1, vertical: 'generic', defaultCurrency: 'USD' },
    }}>
      <Expenses />
    </AuthContext.Provider>,
  );
}

function renderTravelExpenses() {
  return render(
    <AuthContext.Provider value={{
      user: { userId: 7, role: 'ADMIN', tenant: { vertical: 'travel' } },
      tenant: { id: 1, vertical: 'travel' },
    }}>
      <Expenses />
    </AuthContext.Provider>,
  );
}

// The component's labels lack htmlFor/id pairing, so getByLabelText doesn't
// resolve the date input. There's exactly one input[type="date"] on the page
// (the Transaction Date field) — query it directly.
function getDateInput() {
  const el = document.querySelector('input[type="date"]');
  if (!el) throw new Error('Transaction Date input not found');
  return el;
}

async function openCreateExpenseForm() {
  fireEvent.click(screen.getByRole('button', { name: /New Expense/i }));
  await screen.findByRole('heading', { name: /New Expense/i });
}

describe('<Expenses /> — page surface', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetch);
    notifyError.mockReset();
    notifySuccess.mockReset();
    notifyConfirm.mockReset();
    notifyPrompt.mockReset();
    notifyConfirm.mockResolvedValue(true);
    notifyPrompt.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the Generic summary cards + New Expense button, and opens the form on click', async () => {
    renderExpenses();
    expect(
      await screen.findByRole('heading', { name: /Expense Management/i }),
    ).toBeInTheDocument();
    const pendingCard = screen.getByRole('button', { name: /Show pending expenses/i });
    const approvedCard = screen.getByRole('button', { name: /Show approved expenses/i });
    const reimbursedCard = screen.getByRole('button', { name: /Show paid-back expenses/i });
    expect(pendingCard).toHaveStyle({ height: '38px' });
    const totalCard = screen.getByRole('button', { name: /Show all expenses/i });
    expect(pendingCard).toHaveTextContent('$15.00');
    expect(approvedCard).toHaveTextContent('$42.75');
    expect(reimbursedCard).toHaveTextContent('$1000.00');
    expect(totalCard).toHaveTextContent('4 total expenses');
    expect(document.querySelector('.expenses-page--generic')).toBeInTheDocument();
    expect(document.querySelector('.expenses-table-scroll')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /New Expense/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /New Expense/i }));
    expect(await screen.findByRole('heading', { name: /New Expense/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Create Expense$/i })).toBeInTheDocument();
    const dialog = screen.getByRole('dialog', { name: 'Create Expense' });
    const modal = dialog.querySelector('.expense-create-modal--generic');
    const body = modal.querySelector('.expense-create-modal__body');
    const footer = modal.querySelector('.expense-create-modal__footer');
    expect(dialog).toHaveClass('expense-create-backdrop--generic');
    expect(modal).toContainElement(body);
    expect(modal).toContainElement(footer);
    expect(body).not.toContainElement(footer);
    expect(screen.queryByText('Include GST in PDF')).toBeNull();
    expect(screen.queryByText('Bill Date')).toBeNull();
    expect(screen.getAllByText('Transaction Date').length).toBeGreaterThanOrEqual(2);

    fireEvent.click(dialog);
    expect(screen.getByRole('heading', { name: /New Expense/i })).toBeInTheDocument();
  });

  it('opens the generated expense URL in a dialog with copy and close actions', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');

    fireEvent.click(screen.getByRole('button', { name: /Generate Expense URL/i }));

    const linkDialog = await screen.findByRole('dialog', { name: /Expense URL generated/i });
    expect(within(linkDialog).getByDisplayValue('http://localhost:5173/expense/test-token')).toBeInTheDocument();
    expect(within(linkDialog).getByText(/Expires in 2 days/i)).toBeInTheDocument();
    expect(within(linkDialog).getByRole('button', { name: /Copy expense URL/i })).toBeInTheDocument();

    expect(within(linkDialog).queryByRole('button', { name: /Add Expense/i })).toBeNull();
  });

  it('places the Generic date filter beside New Expense without an expense-list heading', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');

    expect(document.querySelector('.expenses-summary-row')).toHaveStyle({ marginBottom: '1rem' });
    const headerActions = document.querySelector('.expenses-header-actions');
    expect(headerActions).not.toBeNull();
    expect(within(headerActions).getByRole('combobox')).toHaveValue('all');
    expect(within(headerActions).getByRole('button', { name: /New Expense/i })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'All Expenses' })).not.toBeInTheDocument();
    expect(document.querySelector('.expenses-page--generic .finance-page__section-header')).toBeNull();
  });

  it('lets the Generic table viewport shrink inside its card so the bottom edge is not clipped', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');

    const tableViewport = document.querySelector('.expenses-page--generic .expenses-table-scroll');
    expect(tableViewport).toHaveStyle({
      minHeight: '0px',
      height: 'auto',
      maxHeight: '520px',
      flex: '0 1 auto',
      marginLeft: '1rem',
    });
    expect(tableViewport.closest('.finance-page__table-card')).toHaveStyle({
      padding: '0px',
      minHeight: '0px',
      overflow: 'visible',
    });
  });

  it('uses the same equal 1rem outer gutter as the Generic Leads page', () => {
    expect(indexCss).toMatch(
      /body\[data-vertical="generic"\][\s\S]*?main\.generic-expenses-page-content\s*\{[^}]*padding:\s*1rem\s*!important/s,
    );
  });

  it('uses the remaining Generic desktop height for the table workspace', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');

    const componentCss = [...document.querySelectorAll('style')]
      .map((style) => style.textContent)
      .join('\n');
    expect(componentCss).toMatch(
      /@media \(min-width:\s*1201px\)[\s\S]*?\.expenses-page--generic\s*\{[^}]*height:\s*100%\s*!important/,
    );
    expect(componentCss).toMatch(
      /\.expenses-page--generic \.finance-page__table-card\s*\{[^}]*flex:\s*1 1 auto\s*!important/,
    );
    expect(componentCss).toMatch(
      /body\[data-vertical="generic"\][^{]*main\.generic-expenses-page-content[^{]*\.expenses-page--generic \.finance-page__table-card\.card\s*\{[^}]*padding-bottom:\s*0\s*!important/,
    );
    expect(componentCss).toMatch(
      /\.expenses-page--generic \.expenses-table-scroll\s*\{[^}]*flex:\s*1 1 auto\s*!important[^}]*max-height:\s*none\s*!important/,
    );
  });

  it('keeps Generic expense rows visually unchanged on hover', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');

    const componentCss = [...document.querySelectorAll('style')]
      .map((style) => style.textContent)
      .join('\n');
    expect(componentCss).toMatch(
      /\.expenses-page--generic \.expenses-table tbody tr:hover[\s\S]*?background:\s*transparent\s*!important/,
    );
    expect(componentCss).toMatch(
      /\.expenses-page--generic \.finance-page__table-card\.card,[\s\S]*?\.expenses-page--generic \.finance-page__table-card\.card:hover\s*\{[^}]*transform:\s*none\s*!important[^}]*transition:\s*none\s*!important[^}]*box-shadow:\s*none\s*!important/,
    );
    expect(componentCss).toMatch(
      /\.expenses-page--generic \.finance-page__table-card\.card::before,[\s\S]*?\.expenses-page--generic \.finance-page__table-card\.card:hover::before\s*\{[^}]*display:\s*none\s*!important[^}]*content:\s*none\s*!important/,
    );
  });

  it('initial mount fires GET /api/expenses', async () => {
    renderExpenses();
    await waitFor(() => {
      const expensesCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/expenses' && (!o || !o.method || o.method === 'GET'),
      );
      expect(expensesCall).toBeTruthy();
    });
    // Component does NOT call /api/contacts — pin the negative shape so a
    // future regression that adds a stray GET wouldn't pass silently.
    const contactsCall = fetchApiMock.mock.calls.find(([u]) => u === '/api/contacts');
    expect(contactsCall).toBeFalsy();
  });

  it('uses backend pagination and status filtering for Travel expenses', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/expenses?limit=25') return Promise.resolve(sampleExpenses);
      if (url === '/api/expenses?limit=25&status=Pending') {
        return Promise.resolve(sampleExpenses.filter((expense) => expense.status === 'Pending'));
      }
      if (url === '/api/expenses/stats') return Promise.resolve({ total: 4 });
      if (url.startsWith('/api/travel/quotes')) return Promise.resolve({ quotes: [] });
      if (url.startsWith('/api/travel/trips')) return Promise.resolve({ trips: [] });
      return Promise.resolve({});
    });
    renderTravelExpenses();

    const pendingFilter = await screen.findByRole('button', { name: /Show pending expenses/i });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/expenses?limit=25'));
    const tableHeader = document.querySelector('.finance-page__section-header');
    expect(within(tableHeader).getByRole('heading', { name: 'All Expenses' })).toBeInTheDocument();
    expect(within(tableHeader).getByRole('combobox', { name: 'Filter by payment status' })).toHaveValue('all');
    fireEvent.click(pendingFilter);

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/expenses?limit=25&status=Pending'));
    expect(await screen.findByText('Figma seat')).toBeInTheDocument();
  });

  it('lets a Travel admin create an expense without an approval prompt', async () => {
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/expenses' && options?.method === 'POST') return Promise.resolve({ id: 31, status: 'Approved' });
      if (url.startsWith('/api/expenses?')) return Promise.resolve([]);
      if (url.startsWith('/api/travel/quotes')) return Promise.resolve({ quotes: [] });
      if (url.startsWith('/api/travel/trips')) return Promise.resolve({ trips: [] });
      return Promise.resolve({});
    });
    renderTravelExpenses();
    await openCreateExpenseForm();
    const dialog = screen.getByRole('dialog', { name: 'Create Expense' });
    expect(within(dialog).getByRole('button', { name: 'Create Expense' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Submit for Approval' })).toBeNull();
    fireEvent.change(within(dialog).getByPlaceholderText('Enter expense title'), { target: { value: 'Office rent' } });
    fireEvent.change(dialog.querySelector('input[type="date"]'), { target: { value: '2026-12-18' } });
    fireEvent.change(dialog.querySelector('input[required][type="number"]'), { target: { value: '100' } });
    expect(within(dialog).getByRole('button', { name: 'Create Expense' })).toBeDisabled();
    fireEvent.change(within(dialog).getAllByPlaceholderText('0.00')[0], { target: { value: '25' } });
    expect(within(dialog).getByRole('button', { name: 'Create Expense' })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create Expense' }));

    await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Expense created as Approved'));
  });

  it('blocks an unpaid Travel expense before posting it', async () => {
    renderTravelExpenses();
    await openCreateExpenseForm();
    const dialog = screen.getByRole('dialog', { name: 'Create Expense' });
    fireEvent.change(within(dialog).getByPlaceholderText('Enter expense title'), { target: { value: 'Unpaid bill' } });
    fireEvent.change(dialog.querySelector('input[type="date"]'), { target: { value: '2026-12-18' } });
    fireEvent.change(dialog.querySelector('input[required][type="number"]'), { target: { value: '100' } });

    expect(within(dialog).getByText('Enter a payment amount to create this expense.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create Expense' })).toBeDisabled();
    fireEvent.submit(dialog.querySelector('form'));

    expect(notifyError).toHaveBeenCalledWith('Enter at least one payment amount for a Travel expense');
    expect(fetchApiMock.mock.calls.some(([url, options]) => url === '/api/expenses' && options?.method === 'POST')).toBe(false);
  });

  it('shows the initial uploaded PDF with the first Travel payment, without a separate bill row', async () => {
    const row = {
      id: 93, title: 'TMC bus bill', amount: 1200, status: 'Approved',
      currency: 'INR', notes: '{}', pdfUrl: 'https://files.example.test/tmc-bus-bill.pdf',
      pdfFileName: 'tmc-bus-bill.pdf',
    };
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/expenses?')) return Promise.resolve([row]);
      if (url === '/api/expenses/93') return Promise.resolve({ ...row, payments: [{ id: 1, amount: 1200, method: 'cash', paidAt: '2026-12-18', status: 'ACTIVE' }] });
      if (url.startsWith('/api/travel/quotes')) return Promise.resolve({ quotes: [] });
      if (url.startsWith('/api/travel/trips')) return Promise.resolve({ trips: [] });
      return Promise.resolve({});
    });
    renderTravelExpenses();
    await screen.findByText('TMC bus bill');
    fireEvent.click(screen.getAllByRole('button', { name: 'View details for TMC bus bill' })[1]);

    const dialog = screen.getByRole('dialog', { name: 'Expense details for TMC bus bill' });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/expenses/93', { silent: true }));
    expect(within(dialog).queryByText('Bill PDF')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'View payment proof' })).toHaveAttribute('href', row.pdfUrl);
    expect(within(dialog).getByRole('link', { name: 'View payment proof' })).toHaveAttribute('title', row.pdfFileName);
    expect(within(dialog).queryByTitle('Expense PDF preview')).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Replace proofs for payment 1'), {
      target: { files: [new File(['replacement'], 'replacement.pdf', { type: 'application/pdf' })] },
    });
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/expenses/93/payments/1/proofs')).toBe(true));
  });

  it('uploads a bill PDF when creating a Travel expense with its first payment', async () => {
    fetchApiMock.mockImplementation((url, options) => {
      if (url.startsWith('/api/expenses?')) return Promise.resolve([]);
      if (url === '/api/expenses' && options?.method === 'POST') return Promise.resolve({ id: 93, status: 'Approved' });
      if (url === '/api/expenses/93/pdf' && options?.method === 'POST') return Promise.resolve({ pdfUrl: 'https://files.example.test/first-bill.pdf' });
      if (url.startsWith('/api/travel/quotes')) return Promise.resolve({ quotes: [] });
      if (url.startsWith('/api/travel/trips')) return Promise.resolve({ trips: [] });
      return Promise.resolve({});
    });
    renderTravelExpenses();
    await openCreateExpenseForm();
    const dialog = screen.getByRole('dialog', { name: 'Create Expense' });
    const pdf = new File(['bill'], 'first-bill.pdf', { type: 'application/pdf' });
    fireEvent.change(within(dialog).getByPlaceholderText('Enter expense title'), { target: { value: 'First payment bill' } });
    fireEvent.change(dialog.querySelector('input[type="date"]'), { target: { value: '2026-12-18' } });
    fireEvent.change(dialog.querySelector('input[required][type="number"]'), { target: { value: '100' } });
    fireEvent.change(within(dialog).getAllByPlaceholderText('0.00')[0], { target: { value: '40' } });
    fireEvent.change(within(dialog).getByLabelText('Upload bill'), { target: { files: [pdf] } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create Expense' }));

    await waitFor(() => {
      const upload = fetchApiMock.mock.calls.find(([url]) => url === '/api/expenses/93/pdf');
      expect(upload?.[1].body.get('document')).toBe(pdf);
    });
  });

  it('uses a searchable TMC trip selector in the new trip expense form', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/expenses?limit=25') return Promise.resolve([]);
      if (url.startsWith('/api/travel/quotes')) return Promise.resolve({ quotes: [] });
      if (url.startsWith('/api/travel/trips')) {
        return Promise.resolve({
          trips: [
            { id: 101, tripCode: 'tmc-jaipur-2025', destination: 'Jaipur' },
            { id: 102, tripCode: 'tmc-bali-2026', destination: 'Bali' },
          ],
        });
      }
      return Promise.resolve({});
    });
    renderTravelExpenses();
    await screen.findByRole('button', { name: /New Expense/i });
    fireEvent.click(screen.getByRole('button', { name: /New Expense/i }));
    expect(screen.getByText('Upload bill')).toBeInTheDocument();

    const modal = document.querySelector('.expense-create-modal');
    fireEvent.change(modal.querySelector('select'), { target: { value: 'TRIP' } });
    await waitFor(() => expect(document.querySelectorAll('.expense-create-modal select')).toHaveLength(2));
    fireEvent.change(document.querySelectorAll('.expense-create-modal select')[1], { target: { value: 'tmc' } });

    const tripSearch = await screen.findByRole('combobox', { name: 'TMC Trip' });
    expect(tripSearch).toHaveAttribute('placeholder', 'Search TMC trips...');
    fireEvent.focus(tripSearch);
    fireEvent.change(tripSearch, { target: { value: 'bali' } });
    expect(await screen.findByRole('option', { name: /tmc-bali-2026/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /tmc-jaipur-2025/i })).toBeNull();
  });

  it('shows Travel payment balances, filters by payment status and records a partial payment', async () => {
    const row = { id: 91, title: 'Travel expense', amount: 100, paidAmount: 20, balanceDue: 80, paymentStatus: 'Partially Paid', status: 'Approved', notes: '{}', currency: 'INR' };
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/expenses?')) return Promise.resolve([row]);
      if (url === '/api/expenses/91/payments' && opts?.method === 'POST') return Promise.resolve({ payment: { id: 10 } });
      if (url === '/api/expenses/91') return Promise.resolve({ ...row, payments: [] });
      if (url.startsWith('/api/travel/quotes')) return Promise.resolve({ quotes: [] });
      if (url.startsWith('/api/travel/trips')) return Promise.resolve({ trips: [] });
      return Promise.resolve({});
    });
    renderTravelExpenses();
    await screen.findByText('Travel expense');
    expect(within(document.querySelector('.expenses-table')).getByText('Partially Paid')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by payment status' }), { target: { value: 'Partially Paid' } });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/expenses?limit=25&paymentStatus=Partially+Paid'));
    fireEvent.click(screen.getByRole('button', { name: 'Record Payment' }));
    const dialog = screen.getByRole('dialog', { name: 'Record Payment' });
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: 'Payment amount' }), { target: { value: '30' } });
    const proofInput = within(dialog).getByLabelText('Payment proofs');
    expect(proofInput).toHaveAttribute('multiple');
    fireEvent.change(proofInput, { target: { files: [new File(['first'], 'first.pdf', { type: 'application/pdf' }), new File(['second'], 'second.pdf', { type: 'application/pdf' })] } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record Payment' }));
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url, opts]) => url === '/api/expenses/91/payments' && JSON.parse(opts.body).amount === 30)).toBe(true));
    await waitFor(() => expect(fetchApiMock.mock.calls.find(([url]) => url === '/api/expenses/91/payments/10/proofs')?.[1].body.getAll('documents')).toHaveLength(2));
  });

  it('shows all active payments in Travel details without a cancellation control', async () => {
    const row = { id: 92, title: 'Office rent', amount: 10000, paidAmount: 8000, balanceDue: 2000, paymentStatus: 'Partially Paid', status: 'Pending', notes: JSON.stringify({ payment: { cash: 5000 } }), currency: 'INR' };
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/expenses?')) return Promise.resolve([row]);
      if (url === '/api/expenses/92') return Promise.resolve({ ...row, payments: [
        { id: 1, amount: 5000, method: 'cash', paidAt: '2026-12-18', status: 'ACTIVE' },
        { id: 2, amount: 3000, method: 'cash', paidAt: '2026-12-18', status: 'ACTIVE', proofs: [{ url: 'https://files.example.test/proof-a.pdf', name: 'proof-a.pdf' }, { url: 'https://files.example.test/proof-b.pdf', name: 'proof-b.pdf' }] },
      ] });
      if (url.startsWith('/api/travel/quotes')) return Promise.resolve({ quotes: [] });
      if (url.startsWith('/api/travel/trips')) return Promise.resolve({ trips: [] });
      return Promise.resolve({});
    });
    renderTravelExpenses();
    await screen.findByText('Office rent');
    fireEvent.click(screen.getAllByRole('button', { name: 'View details for Office rent' })[1]);
    const dialog = screen.getByRole('dialog', { name: 'Expense details for Office rent' });
    await waitFor(() => expect(within(dialog).getByText('Cash (₹8000.00)')).toBeInTheDocument());
    expect(dialog.querySelectorAll('.expense-payment-history__entry')).toHaveLength(2);
    expect(within(dialog).getByRole('link', { name: 'View payment proof 1' })).toHaveAttribute('title', 'proof-a.pdf');
    expect(within(dialog).getByRole('link', { name: 'View payment proof 2' })).toHaveAttribute('title', 'proof-b.pdf');
    expect(within(dialog).queryByLabelText('Replace proofs for payment 1')).toBeNull();
    const replaceProofs = within(dialog).getByLabelText('Replace proofs for payment 2');
    expect(replaceProofs).toHaveAttribute('multiple');
    fireEvent.change(replaceProofs, { target: { files: [new File(['third'], 'proof-c.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(fetchApiMock.mock.calls.find(([url]) => url === '/api/expenses/92/payments/2/proofs/replace')?.[1].body.getAll('documents')).toHaveLength(1));
    expect(within(dialog).queryByRole('button', { name: 'Cancel payment' })).toBeNull();
  });

  it('shows live unpaid, partial and full summaries and blocks an excess initial payment', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/expenses?')) return Promise.resolve([]);
      if (url.startsWith('/api/travel/quotes')) return Promise.resolve({ quotes: [] });
      if (url.startsWith('/api/travel/trips')) return Promise.resolve({ trips: [] });
      if (url === '/api/expenses' && opts?.method === 'POST') return Promise.resolve({ id: 31 });
      return Promise.resolve({});
    });
    renderTravelExpenses();
    await openCreateExpenseForm();
    const dialog = screen.getByRole('dialog', { name: 'Create Expense' });
    const inputs = within(dialog).getAllByPlaceholderText('0.00');
    const amount = dialog.querySelector('input[required][type="number"]');
    fireEvent.change(within(dialog).getByPlaceholderText('Enter expense title'), { target: { value: 'Office payment test' } });
    fireEvent.change(dialog.querySelector('input[type="date"]'), { target: { value: '2026-12-18' } });
    fireEvent.change(amount, { target: { value: '100' } });
    expect(within(dialog).getByRole('status')).toHaveTextContent('Unpaid');
    fireEvent.change(inputs[0], { target: { value: '40' } });
    expect(within(dialog).getByRole('status')).toHaveTextContent('Partially Paid');
    fireEvent.change(inputs[1], { target: { value: '60' } });
    expect(within(dialog).getByRole('status')).toHaveTextContent('Paid');
    fireEvent.change(inputs[1], { target: { value: '70' } });
    fireEvent.submit(dialog.querySelector('form'));
    expect(notifyError).toHaveBeenCalledWith('Payments cannot exceed the expense amount');
    expect(fetchApiMock.mock.calls.some(([url, opts]) => url === '/api/expenses' && opts?.method === 'POST')).toBe(false);
  });

  it('empty list renders the "No expenses recorded yet." placeholder + zero total card', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/expenses') return Promise.resolve([]);
      return Promise.resolve(null);
    });
    renderExpenses();
    expect(
      await screen.findByText(/No expenses recorded yet\./i),
    ).toBeInTheDocument();
    const totalCard = screen.getByRole('button', { name: /Show all expenses/i });
    expect(totalCard).toHaveTextContent('0 total expenses');
  });

  it('renders one row per expense with title, $-formatted amount, category, status, user-or-em-dash, date', async () => {
    renderExpenses();
    expect(await screen.findByText('Office stationery')).toBeInTheDocument();
    expect(screen.getByText('Figma seat')).toBeInTheDocument();
    expect(screen.getByText('Electricity bill')).toBeInTheDocument();
    expect(screen.getByText('AdWords March')).toBeInTheDocument();

    // Row amounts now use the canonical formatMoney() helper (mocked above
    // as `$${Number(n).toFixed(2)}` — real INR/USD switching is covered by
    // money.test.js).
    const expenseTable = screen.getByRole('table');
    expect(within(expenseTable).getByText('$120.50')).toBeInTheDocument();
    expect(within(expenseTable).getByText('$15.00')).toBeInTheDocument();
    expect(within(expenseTable).getByText('$42.75')).toBeInTheDocument();
    expect(within(expenseTable).getByText('$1000.00')).toBeInTheDocument();

    // Category badges are rendered in the table. SearchableSelect options are
    // portal-rendered only while the picker is open, so they are not present
    // in this table-only assertion.
    expect(screen.getByText('Stationery')).toBeInTheDocument();
    expect(screen.getByText('Software/Tech Expenses')).toBeInTheDocument();
    expect(screen.getByText('Electricity Bill')).toBeInTheDocument();
    expect(screen.getByText('Marketing Expenses')).toBeInTheDocument();

    // Status badges.
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('Approved')).toBeInTheDocument();
    expect(screen.getByText('Reimbursed')).toBeInTheDocument();

    // Row 3's user is null → em-dash placeholder in the User column.
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
    // Row 4's user has no name; falls back to email.
    expect(screen.getByText('finance@x.test')).toBeInTheDocument();

    // Formatted dates (mocked to ISO date prefix).
    expect(screen.getByText('01 Apr 2026, 4:51 PM')).toBeInTheDocument();
    expect(screen.getByText('Generic 2026-03-31T00:00:00.000Z')).toBeInTheDocument();
  });

  it('shows payment methods without amounts and preserves the category tooltip', async () => {
    renderExpenses();

    const paymentLabel = await screen.findByText('Cash, Card, Online, UPI');
    expect(paymentLabel).toHaveAttribute('title', 'View expense details');
    expect(screen.queryByText(/Cash \(\$60\.00\)/)).not.toBeInTheDocument();
    expect(screen.getByText('Software/Tech Expenses')).toHaveAttribute(
      'title',
      'Software/Tech Expenses',
    );

    fireEvent.click(paymentLabel);
    const detailsDialog = screen.getByRole('dialog', { name: /Expense details for/i });
    expect(detailsDialog).toHaveClass('expense-details-backdrop--generic');
    expect(detailsDialog.querySelector('.expense-details-modal--generic')).toBeInTheDocument();
  });

  it('uses the Generic tenant currency for payment amounts in expense details', async () => {
    render(
      <AuthContext.Provider value={{
        user: { userId: 7, role: 'ADMIN' },
        tenant: { id: 1, vertical: 'generic', defaultCurrency: 'INR' },
      }}>
        <Expenses />
      </AuthContext.Provider>,
    );

    const buttons = await screen.findAllByRole('button', { name: 'View details for Office stationery' });
    fireEvent.click(buttons[buttons.length - 1]);
    const dialog = screen.getByRole('dialog', { name: /Expense details for Office stationery/i });
    expect(within(dialog).getByText('₹120.50')).toBeInTheDocument();
    expect(within(dialog).getByText(/Cash \(₹60\.00\)/)).toBeInTheDocument();
  });

  it('shows the generic created timestamp with time and previews an uploaded PDF', async () => {
    renderExpenses();

    const officeDetailsButtons = await screen.findAllByRole('button', { name: 'View details for Office stationery' });
    fireEvent.click(officeDetailsButtons[officeDetailsButtons.length - 1]);

    const detailsDialog = screen.getByRole('dialog', { name: /Expense details for Office stationery/i });
    expect(within(detailsDialog).getByText('12 Nov 2026, 4:51 PM')).toBeInTheDocument();
    expect(within(detailsDialog).getByText('expense-1.pdf')).toBeInTheDocument();
    expect(within(detailsDialog).getByTitle('Expense PDF preview')).toHaveAttribute(
      'src',
      'https://files.example.test/expense-1.pdf',
    );
  });

  it('does not show a PDF row when the expense has no uploaded PDF', async () => {
    renderExpenses();

    const figmaDetailsButtons = await screen.findAllByRole('button', { name: 'View details for Figma seat' });
    fireEvent.click(figmaDetailsButtons[figmaDetailsButtons.length - 1]);

    const detailsDialog = screen.getByRole('dialog', { name: /Expense details for Figma seat/i });
    expect(within(detailsDialog).queryByText('PDF')).not.toBeInTheDocument();
    expect(within(detailsDialog).queryByTitle('Expense PDF preview')).not.toBeInTheDocument();
  });

  it('shows the generic created timestamp with time and previews an uploaded PDF', async () => {
    renderExpenses();

    const officeDetailsButtons = await screen.findAllByRole('button', { name: 'View details for Office stationery' });
    fireEvent.click(officeDetailsButtons[officeDetailsButtons.length - 1]);

    const detailsDialog = screen.getByRole('dialog', { name: /Expense details for Office stationery/i });
    expect(within(detailsDialog).getByText('12 Nov 2026, 4:51 PM')).toBeInTheDocument();
    expect(within(detailsDialog).getByText('expense-1.pdf')).toBeInTheDocument();
    expect(within(detailsDialog).getByTitle('Expense PDF preview')).toHaveAttribute(
      'src',
      'https://files.example.test/expense-1.pdf',
    );
  });

  it('does not show a PDF row when the expense has no uploaded PDF', async () => {
    renderExpenses();

    const figmaDetailsButtons = await screen.findAllByRole('button', { name: 'View details for Figma seat' });
    fireEvent.click(figmaDetailsButtons[figmaDetailsButtons.length - 1]);

    const detailsDialog = screen.getByRole('dialog', { name: /Expense details for Figma seat/i });
    expect(within(detailsDialog).queryByText('PDF')).not.toBeInTheDocument();
    expect(within(detailsDialog).queryByTitle('Expense PDF preview')).not.toBeInTheDocument();
  });

  it('Category dropdown defaults to "Building Rent" and lists the canonical 21-item CATEGORY_OPTIONS', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();
    const categoryPicker = screen.getByRole('combobox', { name: 'Category' });
    expect(categoryPicker).toHaveValue('Building Rent');
    fireEvent.focus(categoryPicker);
    const categoryListbox = await screen.findByRole('listbox', { name: 'Category' });
    const options = within(categoryListbox)
      .getAllByRole('option')
      .map((option) => option.textContent.trim());
    expect(options).toEqual([
      '＋ Add Category',
      'Building Rent',
      'Business Loan Repayment',
      'Electricity Bill',
      'Employee Commission',
      'Employee Salary',
      'Equipment Purchase',
      'Insurance Expenses',
      'Internet Bill',
      'Janitorial Expenses',
      'Marketing Expenses',
      'Miscellaneous',
      'Pantry',
      'Phone Bill',
      'Product Purchase',
      'Repair & Maintenance',
      'Software/Tech Expenses',
      'Staff Rent Expenses',
      'Stationery',
      'Supplier Payment',
      'Tips for Staff',
      'Travel',
    ]);
  });

  it('Submit for Approval POSTs /api/expenses with the canonical body shape (status:Pending), then success + reload', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    // Fill the three required fields: recipient name, amount, date.
    fireEvent.change(screen.getByPlaceholderText(/Enter expense title/i), {
      target: { value: 'AWS bill April' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Enter amount/i), {
      target: { value: '249.99' },
    });
    fireEvent.change(getDateInput(), {
      target: { value: '2026-05-01' },
    });

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetch);

    fireEvent.click(screen.getByRole('button', { name: /^Create Expense$/i }));

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/expenses' && o?.method === 'POST',
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(postCall[1].body);
      expect(body.title).toBe('AWS bill April');
      expect(body.amount).toBe(249.99);                  // parseFloat'd
      expect(body.category).toBe('Building Rent');       // CATEGORY_OPTIONS[0]
      expect(body.expenseDate).toBe('2026-05-01');
      expect(body.status).toBe('Pending');
      // No payment breakdown entered → notes stays empty/null.
      expect(body.notes).toBeNull();
      // Description is empty → null (component normalizes blank to null).
      expect(body.description).toBeNull();
      expect(body.includeGstInPdf).toBe(true);
    });

    await waitFor(() => {
      expect(notifySuccess).toHaveBeenCalledWith(
        expect.stringMatching(/Expense created as Pending/i),
      );
    });
    expect(screen.queryByRole('dialog', { name: /Create Expense/i })).toBeNull();
    expect(screen.getByRole('heading', { name: /Expense Management/i })).toBeInTheDocument();
    // loadData() refetch after success.
    await waitFor(() => {
      const refetch = fetchApiMock.mock.calls.filter(
        ([u, o]) => u === '/api/expenses' && (!o || !o.method || o.method === 'GET'),
      );
      expect(refetch.length).toBeGreaterThanOrEqual(1);
    });
  });

  it('encodes payment-method breakdown into notes JSON when entered (totals must match Amount)', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    fireEvent.change(screen.getByPlaceholderText(/Enter expense title/i), {
      target: { value: 'Cafeteria stock' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Enter amount/i), {
      target: { value: '100' },
    });
    fireEvent.change(getDateInput(), {
      target: { value: '2026-05-10' },
    });
    // Payment breakdown: cash=60, card=40 (sums to 100, matches Amount).
    const paymentInputs = screen.getAllByPlaceholderText('0.00');
    expect(paymentInputs.length).toBe(4); // cash, card, online, upi
    fireEvent.change(paymentInputs[0], { target: { value: '60' } }); // cash
    fireEvent.change(paymentInputs[1], { target: { value: '40' } }); // card

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetch);

    fireEvent.click(screen.getByRole('button', { name: /^Create Expense$/i }));

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/expenses' && o?.method === 'POST',
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(postCall[1].body);
      expect(body.notes).not.toBeNull();
      const decoded = JSON.parse(body.notes);
      expect(decoded.payment).toEqual({ cash: 60, card: 40 });
    });
  });

  it('payment-method total mismatch fires notify.error WITHOUT POSTing', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    fireEvent.change(screen.getByPlaceholderText(/Enter expense title/i), {
      target: { value: 'Mismatched payment' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Enter amount/i), {
      target: { value: '100' },
    });
    fireEvent.change(getDateInput(), {
      target: { value: '2026-05-10' },
    });
    // Breakdown sums to 80 ≠ 100 → should reject.
    const paymentInputs = screen.getAllByPlaceholderText('0.00');
    fireEvent.change(paymentInputs[0], { target: { value: '50' } });
    fireEvent.change(paymentInputs[1], { target: { value: '30' } });

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetch);

    fireEvent.click(screen.getByRole('button', { name: /^Create Expense$/i }));

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        expect.stringMatching(/Payment-method total .* doesn't match Amount/i),
      );
    });
    const postCall = fetchApiMock.mock.calls.find(
      ([u, o]) => u === '/api/expenses' && o?.method === 'POST',
    );
    expect(postCall).toBeFalsy();
  });

  it('Amount input pins type=number + step=0.01 + min=0 + required (browser-validation surface)', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();
    const amountInput = screen.getByPlaceholderText(/Enter amount/i);
    expect(amountInput).toHaveAttribute('type', 'number');
    expect(amountInput).toHaveAttribute('step', '0.01');
    expect(amountInput).toHaveAttribute('min', '0');
    expect(amountInput).toBeRequired();
  });

  it('Generic CRM hides Reimburse while keeping the other expense actions', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    // Submit button — only the Draft row (id=1) renders it.
    expect(screen.getAllByRole('button', { name: /^Submit$/i }).length).toBe(1);
    // Approve + Reject — only Pending row (id=2).
    expect(screen.getAllByRole('button', { name: /^Approve$/i }).length).toBe(1);
    expect(screen.getAllByRole('button', { name: /^Reject$/i }).length).toBe(1);
    expect(screen.queryByRole('button', { name: /^Reimburse$/i })).not.toBeInTheDocument();
    // Delete — every row (4 total).
    expect(screen.getAllByRole('button', { name: /^Delete$/i }).length).toBe(4);
  });

  it('clicking Approve PATCHes /api/expenses/:id/approve and fires success toast', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/expenses/2/approve' && opts?.method === 'PATCH') {
        return Promise.resolve({ id: 2, status: 'Approved' });
      }
      return defaultFetch(url, opts);
    });

    fireEvent.click(screen.getByRole('button', { name: /^Approve$/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/expenses/2/approve' && o?.method === 'PATCH',
      );
      expect(call).toBeTruthy();
    });
    await waitFor(() => {
      expect(notifySuccess).toHaveBeenCalledWith('Expense approved');
    });
  });

  it('clicking Reject prompts via notify.prompt; cancel (null) aborts; reason PATCHes /:id/reject with { reason }', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    // First case: prompt resolves null (cancel) → no PATCH.
    notifyPrompt.mockResolvedValueOnce(null);
    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Reject$/i }));
    await waitFor(() => {
      expect(notifyPrompt).toHaveBeenCalled();
    });
    const cancelledCall = fetchApiMock.mock.calls.find(
      ([u, o]) => u.includes('/reject') && o?.method === 'PATCH',
    );
    expect(cancelledCall).toBeUndefined();

    // Second case: prompt resolves with a reason → PATCH fires.
    notifyPrompt.mockResolvedValueOnce('Out of policy');
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/expenses/2/reject' && opts?.method === 'PATCH') {
        return Promise.resolve({ id: 2, status: 'Rejected' });
      }
      return defaultFetch(url, opts);
    });
    fireEvent.click(screen.getByRole('button', { name: /^Reject$/i }));
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/expenses/2/reject' && o?.method === 'PATCH',
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.reason).toBe('Out of policy');
    });
    await waitFor(() => {
      expect(notifySuccess).toHaveBeenCalledWith('Expense rejected');
    });
  });

  it('clicking Reimburse PUTs /api/expenses/:id with { status: "Reimbursed" }', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.startsWith('/api/expenses?') && (!opts || opts.method === 'GET')) return Promise.resolve(sampleExpenses);
      if (url === '/api/expenses/3' && opts?.method === 'PUT') return Promise.resolve({ id: 3, status: 'Reimbursed' });
      return defaultFetch(url, opts);
    });
    renderTravelExpenses();
    await screen.findByText('Electricity bill');

    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Reimburse/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/expenses/3' && o?.method === 'PUT',
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(call[1].body);
      expect(body.status).toBe('Reimbursed');
    });
  });

  it('clicking Delete confirms via notify.confirm; cancel aborts; confirm DELETEs /api/expenses/:id', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    // First case: confirm resolves false (cancel) → no DELETE.
    notifyConfirm.mockResolvedValueOnce(false);
    fetchApiMock.mockClear();
    fireEvent.click(screen.getAllByRole('button', { name: /^Delete$/i })[0]);
    await waitFor(() => {
      expect(notifyConfirm).toHaveBeenCalledWith(
        expect.stringMatching(/Delete this expense/i),
      );
    });
    const cancelledDelete = fetchApiMock.mock.calls.find(
      ([u, o]) => u.startsWith('/api/expenses/') && o?.method === 'DELETE',
    );
    expect(cancelledDelete).toBeUndefined();

    // Second case: confirm resolves true → DELETE for the row's id.
    notifyConfirm.mockResolvedValueOnce(true);
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/expenses/1' && opts?.method === 'DELETE') {
        return Promise.resolve({ ok: true });
      }
      return defaultFetch(url, opts);
    });
    fireEvent.click(screen.getAllByRole('button', { name: /^Delete$/i })[0]);
    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/expenses/1' && o?.method === 'DELETE',
      );
      expect(call).toBeTruthy();
    });
  });

  it('failed POST surfaces notify.error AND does NOT clear the form', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    fireEvent.change(screen.getByPlaceholderText(/Enter expense title/i), {
      target: { value: 'Will fail' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Enter amount/i), {
      target: { value: '99' },
    });
    fireEvent.change(getDateInput(), {
      target: { value: '2026-05-15' },
    });

    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/expenses' && opts?.method === 'POST') {
        return Promise.reject(new Error('Create failed'));
      }
      return defaultFetch(url, opts);
    });

    fireEvent.click(screen.getByRole('button', { name: /^Create Expense$/i }));

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        expect.stringMatching(/Failed to create expense/i),
      );
    });
    // Form state survives the failure — recipient name input still holds "Will fail".
    expect(screen.getByPlaceholderText(/Enter expense title/i)).toHaveValue('Will fail');
  });

  it('clicking Submit on a Draft row PATCHes /api/expenses/:id/submit and fires success toast', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/expenses/1/submit' && opts?.method === 'PATCH') {
        return Promise.resolve({ id: 1, status: 'Pending' });
      }
      return defaultFetch(url, opts);
    });

    fireEvent.click(screen.getByRole('button', { name: /^Submit$/i }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/expenses/1/submit' && o?.method === 'PATCH',
      );
      expect(call).toBeTruthy();
    });
    await waitFor(() => {
      expect(notifySuccess).toHaveBeenCalledWith('Expense submitted for approval');
    });
  });

  it('whitespace-only recipient name fires notify.error without POSTing (JS-side .trim() check)', async () => {
    renderExpenses();
    await screen.findByText('Office stationery');
    await openCreateExpenseForm();

    // Fill recipientName with whitespace only — satisfies the HTML5 `required`
    // attribute (any non-empty string counts) but the component's
    // `.trim()` JS validator rejects it. Pins the JS-side guard separately
    // from the browser validation surface.
    fireEvent.change(screen.getByPlaceholderText(/Enter expense title/i), {
      target: { value: '   ' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Enter amount/i), {
      target: { value: '50' },
    });
    fireEvent.change(getDateInput(), {
      target: { value: '2026-05-20' },
    });

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetch);

    fireEvent.click(screen.getByRole('button', { name: /^Create Expense$/i }));

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        expect.stringMatching(/Title is required/i),
      );
    });
    const postCall = fetchApiMock.mock.calls.find(
      ([u, o]) => u === '/api/expenses' && o?.method === 'POST',
    );
    expect(postCall).toBeFalsy();
  });
});

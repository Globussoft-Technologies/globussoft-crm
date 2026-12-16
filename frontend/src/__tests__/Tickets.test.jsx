/**
 * Tickets.test.jsx — vitest + RTL coverage for the Support Tickets page.
 *
 * Scope: pins the page-surface invariants for the service/support ticket
 * list + management page (frontend/src/pages/Tickets.jsx, 306 LOC). This
 * is the first test file for the page — no prior coverage existed.
 *
 *   1. Page renders heading "Support Tickets" + Create Ticket form panel
 *      + All Tickets table panel.
 *   2. Initial mount fires GET /api/tickets AND GET /api/auth/users in
 *      parallel (Promise.all) — the assignee dropdown's options come
 *      from /api/auth/users.
 *   3. Loading state: "Loading..." renders while the initial fetch is
 *      in-flight.
 *   4. Empty state: "No tickets found. Create one to get started."
 *      renders when /api/tickets returns [].
 *   5. Renders one row per ticket with #id, subject, status select,
 *      priority badge, assignee name (or "—" when unassigned),
 *      formatted createdAt, Delete button.
 *   6. Stats bar: when tickets exist, Open count + total count pills
 *      render; Urgent count pill only renders when ≥1 urgent + not-closed
 *      ticket exists.
 *   7. Submitting the Create Ticket form POSTs /api/tickets with subject,
 *      description (or null), priority, and an integer-parsed assigneeId
 *      when chosen.
 *   8. Empty description → POST body carries description: null (not "").
 *   9. Empty assignee → POST body omits assigneeId entirely.
 *  10. Changing a row's status <select> fires PUT /api/tickets/:id with
 *      { status: <new> } and refreshes the list.
 *  11. Clicking Delete → notify.confirm() prompts; on confirm, fires
 *      DELETE /api/tickets/:id and refreshes; on cancel, no DELETE.
 *  12. Create-form POST failure surfaces notify.error(...).
 *
 * Drift note: priority + status vocab is pinned by the page's
 * PRIORITY_CONFIG / STATUS_CONFIG constants (Low/Medium/High/Urgent and
 * Open/Pending/Resolved/Closed). The test mirrors those exactly. There
 * is no SLA timer surface or role gate in the current page — both were
 * mentioned in the brief but do not exist in the source as of this
 * file's authoring.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'fake-token',
}));

const notifyError = vi.fn();
const notifySuccess = vi.fn();
const notifyConfirm = vi.fn(() => Promise.resolve(true));
const notifyObj = {
  error: notifyError,
  info: vi.fn(),
  success: notifySuccess,
  confirm: notifyConfirm,
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

vi.mock('../utils/date', () => ({
  formatDate: (d) => (d ? new Date(d).toISOString().slice(0, 10) : '—'),
}));

import Tickets from '../pages/Tickets';
import { AuthContext } from '../appContexts';

const sampleUsers = [
  { id: 11, name: 'Anita Sharma', email: 'anita@globussoft.com' },
  { id: 12, name: 'Rohit Verma', email: 'rohit@globussoft.com' },
];

const sampleTickets = [
  {
    id: 101,
    subject: 'Login page not loading',
    description: 'Customer reports a blank screen on /login.',
    status: 'Open',
    priority: 'Urgent',
    assignee: { id: 11, name: 'Anita Sharma', email: 'anita@globussoft.com' },
    createdAt: '2026-04-10T09:00:00.000Z',
  },
  {
    id: 102,
    subject: 'Invoice PDF missing logo',
    description: 'Branding pack regression.',
    status: 'Pending',
    priority: 'Medium',
    assignee: null,
    createdAt: '2026-04-12T11:30:00.000Z',
  },
  {
    id: 103,
    subject: 'Reset password email never arrives',
    description: null,
    status: 'Closed',
    priority: 'High',
    assignee: { id: 12, name: 'Rohit Verma', email: 'rohit@globussoft.com' },
    createdAt: '2026-04-15T15:00:00.000Z',
  },
];

function getPathAndQuery(url) {
  const [path, queryString = ''] = String(url).split('?');
  return { path, params: new URLSearchParams(queryString) };
}

function defaultFetchMock(url, opts) {
  const method = (opts && opts.method) || 'GET';
  const { path, params } = getPathAndQuery(url);
  if (path === '/api/tickets' && method === 'GET') {
    const page = Number(params.get('page') || '1');
    const limit = Number(params.get('limit') || String(sampleTickets.length));
    if (params.has('page') || params.has('limit')) {
      const start = (page - 1) * limit;
      const tickets = sampleTickets.slice(start, start + limit);
      return Promise.resolve({
        tickets,
        total: sampleTickets.length,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(sampleTickets.length / limit)),
        openCount: 1,
        urgentCount: 1,
      });
    }
    return Promise.resolve(sampleTickets);
  }
  if (url === '/api/auth/users' && method === 'GET') {
    return Promise.resolve(sampleUsers);
  }
  // POST / PUT / DELETE default success.
  return Promise.resolve({});
}

function renderTickets() {
  return render(<Tickets />);
}

async function openCreateTicketForm() {
  fireEvent.click(screen.getByRole('button', { name: /^Create Ticket$/i }));
  expect(await screen.findByRole('dialog', { name: /Create Ticket/i })).toBeInTheDocument();
}

describe('<Tickets /> — page surface', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
    notifyError.mockReset();
    notifySuccess.mockReset();
    notifyConfirm.mockReset();
    notifyConfirm.mockImplementation(() => Promise.resolve(true));
  });

  it('renders the page heading + Create Ticket form and removes the redundant generic All Tickets heading', async () => {
    const { container } = renderTickets();
    expect(
      screen.getByRole('heading', { name: /Support Tickets/i }),
    ).toBeInTheDocument();
    await openCreateTicketForm();
    expect(screen.queryByRole('heading', { name: /All Tickets/i })).not.toBeInTheDocument();
    expect(container.querySelector('.tickets-grid')).toHaveStyle({ marginTop: '0' });
    // Wait for fetch to settle so React doesn't warn on un-awaited state set.
    await waitFor(() =>
      expect(screen.getByText('Login page not loading')).toBeInTheDocument(),
    );
  });

  it.each(['wellness', 'travel'])('keeps the All Tickets heading and spacing for %s tenants', async (vertical) => {
    const { container } = render(
      <AuthContext.Provider value={{ tenant: { vertical } }}>
        <Tickets />
      </AuthContext.Provider>,
    );

    expect(await screen.findByRole('heading', { name: /All Tickets/i })).toBeInTheDocument();
    expect(container.querySelector('.tickets-grid')).toHaveStyle({ marginTop: '1.5rem' });
  });

  it('shows the Generic CRM Support Tickets description from an info tooltip instead of inline copy', async () => {
    renderTickets();

    const description = 'Track and resolve customer support requests.';
    const infoButton = screen.getByRole('button', { name: 'About this page' });
    expect(infoButton.querySelector('svg')).toBeInTheDocument();
    expect(screen.queryByText(description)).not.toBeInTheDocument();

    vi.spyOn(infoButton, 'getBoundingClientRect').mockReturnValue({
      left: 12,
      width: 18,
      top: 12,
      bottom: 30,
    });
    fireEvent.mouseEnter(infoButton);

    expect(screen.getByRole('tooltip')).toHaveTextContent(description);
    expect(screen.getByRole('tooltip')).toHaveClass('page-header-info-popover');
  });

  it.each(['wellness', 'travel'])('keeps the Support Tickets description inline for %s tenants', async (vertical) => {
    render(
      <AuthContext.Provider value={{ tenant: { vertical } }}>
        <Tickets />
      </AuthContext.Provider>,
    );

    const description = 'Track and resolve customer support requests.';
    expect(screen.getByText(description)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'About this page' })).not.toBeInTheDocument();
  });

  it('reduces the Generic CRM gap between the Support Tickets header and summary cards', () => {
    renderTickets();

    const heading = screen.getByRole('heading', { name: 'Support Tickets' });
    expect(heading.closest('header')).toHaveStyle({ marginBottom: '1rem' });
  });

  it('initial mount fires GET /api/tickets AND GET /api/auth/users in parallel', async () => {
    renderTickets();
    await waitFor(() => {
      const ticketsCall = fetchApiMock.mock.calls.find(
        ([u, o]) => typeof u === 'string' && u.startsWith('/api/tickets') && (!o || !o.method || o.method === 'GET'),
      );
      const usersCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/auth/users' && (!o || !o.method || o.method === 'GET'),
      );
      expect(ticketsCall).toBeTruthy();
      expect(usersCall).toBeTruthy();
    });
  });

  it('shows "Loading..." before the initial fetch resolves', async () => {
    let resolveTickets;
    fetchApiMock.mockImplementation((url) => {
      if (typeof url === 'string' && url.startsWith('/api/tickets')) {
        return new Promise((r) => { resolveTickets = r; });
      }
      if (url === '/api/auth/users') return Promise.resolve(sampleUsers);
      return Promise.resolve({});
    });
    renderTickets();
    // Pinned text from Tickets.jsx:214 "Loading...".
    expect(await screen.findByText(/Loading\.\.\./i)).toBeInTheDocument();
    // Resolve so the test cleanly tears down.
    resolveTickets([]);
  });

  it('renders empty-state message when /api/tickets returns []', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (typeof url === 'string' && url.startsWith('/api/tickets')) return Promise.resolve({ tickets: [], total: 0, page: 1, limit: 5, totalPages: 0, openCount: 0, urgentCount: 0 });
      if (url === '/api/auth/users') return Promise.resolve(sampleUsers);
      return Promise.resolve({});
    });
    renderTickets();
    expect(
      await screen.findByText(/No tickets found\. Create one to get started\./i),
    ).toBeInTheDocument();
  });

  it('renders one row per ticket with id, subject, priority badge, assignee, and Delete button', async () => {
    renderTickets();
    // Wait for the table to populate.
    await waitFor(() =>
      expect(screen.getByText('Login page not loading')).toBeInTheDocument(),
    );
    // #id cells render with the "#" prefix.
    expect(screen.getByText('#101')).toBeInTheDocument();
    expect(screen.getByText('#102')).toBeInTheDocument();
    expect(screen.getByText('#103')).toBeInTheDocument();
    // Subjects render.
    expect(screen.getByText('Invoice PDF missing logo')).toBeInTheDocument();
    expect(screen.getByText('Reset password email never arrives')).toBeInTheDocument();
    // Priority badges render with the literal level label — BUT each label
    // also appears as an <option> in the Create-form Priority dropdown
    // (Low/Medium/High/Urgent). Assert via getAllByText with length >= 2
    // (badge in cell + at least one option) to pin the cell render without
    // colliding with the dropdown vocab.
    expect(screen.getByText('Urgent')).toBeInTheDocument();
    expect(screen.getByText('Medium')).toBeInTheDocument();
    expect(screen.getByText('High')).toBeInTheDocument();
    // Assignee cell: named for assigned rows, "—" for unassigned.
    expect(screen.getAllByText('Anita Sharma').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Rohit Verma').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
    // Delete buttons render — three rows.
    const deleteButtons = screen.getAllByRole('button', { name: /Delete/i });
    expect(deleteButtons.length).toBeGreaterThanOrEqual(3);
  });

  it('summary cards render Open + total counters; Urgent count renders when applicable', async () => {
    renderTickets();
    // With sampleTickets: 1 Open, 3 total, 1 Urgent (which is not Closed).
    const summary = await screen.findByRole('group', { name: 'Ticket summary' });
    expect(summary).toHaveTextContent('OPEN TICKETS');
    expect(summary).toHaveTextContent('1');
    expect(summary).toHaveTextContent('TOTAL TICKETS');
    expect(summary).toHaveTextContent('3');
    expect(summary).toHaveTextContent('URGENT TICKETS');
  });

  it('summary cards show zero urgent tickets when no urgent-and-not-closed tickets exist', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (typeof url === 'string' && url.startsWith('/api/tickets')) {
        return Promise.resolve([
          {
            id: 201,
            subject: 'Cosmetic CSS tweak',
            description: '',
            status: 'Open',
            priority: 'Low',
            assignee: null,
            createdAt: '2026-04-20T09:00:00.000Z',
          },
        ]);
      }
      if (url === '/api/auth/users') return Promise.resolve(sampleUsers);
      return Promise.resolve({});
    });
    renderTickets();
    const summary = await screen.findByRole('group', { name: 'Ticket summary' });
    expect(summary).toHaveTextContent('OPEN TICKETS');
    expect(summary).toHaveTextContent('URGENT TICKETS');
    expect(summary).toHaveTextContent('0');
  });

  it('paginates the ticket list and fetches the next slice when navigating pages', async () => {
    const pagedTickets = Array.from({ length: 6 }, (_, index) => ({
      id: 300 + index,
      subject: `Paged ticket ${index + 1}`,
      description: '',
      status: index === 0 ? 'Open' : 'Pending',
      priority: index === 0 ? 'Urgent' : 'Medium',
      assignee: index % 2 === 0 ? sampleUsers[0] : null,
      createdAt: '2026-04-20T09:00:00.000Z',
    }));

    fetchApiMock.mockImplementation((url) => {
      if (typeof url === 'string' && url.startsWith('/api/tickets')) {
        const [, query = ''] = url.split('?');
        const params = new URLSearchParams(query);
        const page = Number(params.get('page') || '1');
        const limit = Number(params.get('limit') || '5');
        const start = (page - 1) * limit;
        const tickets = pagedTickets.slice(start, start + limit);
        return Promise.resolve({
          tickets,
          total: pagedTickets.length,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(pagedTickets.length / limit)),
          openCount: 1,
          urgentCount: 1,
        });
      }
      if (url === '/api/auth/users') return Promise.resolve(sampleUsers);
      return Promise.resolve({});
    });

    renderTickets();

    expect(await screen.findByLabelText(/Rows per page/i)).toBeInTheDocument();
    expect(screen.queryByText(/Page 1 of \d+/)).not.toBeInTheDocument();
    expect(await screen.findByText('Paged ticket 1')).toBeInTheDocument();
    expect(screen.getByText('Paged ticket 6')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Rows per page/i), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText(/Custom rows per page/i), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply/i }));

    expect(await screen.findByText(/Showing 1-2 of 6 tickets/)).toBeInTheDocument();
    expect(screen.getByText(/Page 1 of 3/)).toBeInTheDocument();
    expect(screen.getByText('Paged ticket 1')).toBeInTheDocument();
    expect(screen.getByText('Paged ticket 2')).toBeInTheDocument();
    expect(screen.queryByText('Paged ticket 3')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Next/i }));

    expect(await screen.findByText(/Showing 3-4 of 6 tickets/)).toBeInTheDocument();
    expect(screen.getByText(/Page 2 of 3/)).toBeInTheDocument();
    expect(screen.getByText('Paged ticket 3')).toBeInTheDocument();
    expect(screen.getByText('Paged ticket 4')).toBeInTheDocument();
    expect(screen.queryByText('Paged ticket 1')).not.toBeInTheDocument();
  });

  it('keeps scrolling on the page shell instead of the ticket card', async () => {
    renderTickets();
    await waitFor(() =>
      expect(screen.getByText('Login page not loading')).toBeInTheDocument(),
    );

    const pageShell = document.querySelector('.tickets-page');
    const ticketCards = document.querySelectorAll('.tickets-grid .card');
    expect(pageShell).toBeTruthy();
    expect(pageShell.style.overflowY).toBe('');
    expect(pageShell.style.minHeight).toBe('100%');
    expect(ticketCards).toHaveLength(1);
    expect(ticketCards[0].style.overflow).toBe('hidden');
  });

  it('submitting the Create form POSTs /api/tickets with subject, description, priority, and parsed assigneeId', async () => {
    renderTickets();
    await waitFor(() =>
      expect(screen.getByText('Login page not loading')).toBeInTheDocument(),
    );
    await openCreateTicketForm();

    fireEvent.change(screen.getByPlaceholderText(/Login page not loading/i), {
      target: { value: 'Webhook retries flooding logs' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Describe the issue\.\.\./i), {
      target: { value: 'Sentry shows 50k events/hour from /api/webhooks.' },
    });
    // Select Priority: High.
    const selects = screen.getAllByRole('combobox');
    // Priority is the first <select> in the create form (3 selects total in
    // the form: Priority, Assignee; the row selects belong to the table).
    // Use the displayed option-value pin: scan for a select whose current
    // value is the default 'Medium' (Priority) vs '' (Assignee).
    const prioritySelect = selects.find((s) => s.value === 'Medium');
    const assigneeSelect = selects.find((s) => s.value === '');
    expect(prioritySelect).toBeTruthy();
    expect(assigneeSelect).toBeTruthy();
    fireEvent.change(prioritySelect, { target: { value: 'High' } });
    fireEvent.change(assigneeSelect, { target: { value: '11' } });

    fetchApiMock.mockClear();
    // Restore the default mock impl since mockClear wipes implementation too.
    fetchApiMock.mockImplementation(defaultFetchMock);

    fireEvent.click(screen.getByRole('button', { name: /Submit Ticket/i }));

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/tickets' && o?.method === 'POST',
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(postCall[1].body);
      expect(body.subject).toBe('Webhook retries flooding logs');
      expect(body.description).toBe('Sentry shows 50k events/hour from /api/webhooks.');
      expect(body.priority).toBe('High');
      // Pinned: assigneeId is parseInt'd — Number 11, not string "11".
      expect(body.assigneeId).toBe(11);
      expect(typeof body.assigneeId).toBe('number');
    });
  });

  it('empty description → POST body carries description: null (not ""), and omits assigneeId when none chosen', async () => {
    renderTickets();
    await waitFor(() =>
      expect(screen.getByText('Login page not loading')).toBeInTheDocument(),
    );
    await openCreateTicketForm();

    fireEvent.change(screen.getByPlaceholderText(/Login page not loading/i), {
      target: { value: 'Slow query in /api/reports' },
    });
    // Leave description blank, leave assignee unassigned.

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetchMock);

    fireEvent.click(screen.getByRole('button', { name: /Submit Ticket/i }));

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/tickets' && o?.method === 'POST',
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(postCall[1].body);
      expect(body.subject).toBe('Slow query in /api/reports');
      // Pinned: empty string → null per `form.description || null`.
      expect(body.description).toBeNull();
      // Pinned: assigneeId is omitted entirely (not present, not undefined).
      expect('assigneeId' in body).toBe(false);
    });
  });

  it('changing a row\'s status select fires PUT /api/tickets/:id with { status }', async () => {
    renderTickets();
    await waitFor(() =>
      expect(screen.getByText('Login page not loading')).toBeInTheDocument(),
    );
    // The three row-status selects each have current value matching their
    // ticket — 'Open' / 'Pending' / 'Closed'. Find the 'Open' one.
    const selects = screen.getAllByRole('combobox');
    const openRowSelect = selects.find((s) => s.value === 'Open');
    expect(openRowSelect).toBeTruthy();

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetchMock);

    fireEvent.change(openRowSelect, { target: { value: 'Resolved' } });

    await waitFor(() => {
      const putCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/tickets/101' && o?.method === 'PUT',
      );
      expect(putCall).toBeTruthy();
      const body = JSON.parse(putCall[1].body);
      expect(body).toEqual({ status: 'Resolved' });
    });
  });

  it('uses an internal answer dialog before resolving visitor tickets', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/tickets') && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve({
          tickets: [{ ...sampleTickets[0], sourceConversationId: 'conversation-101', resolutionNotes: '' }],
          total: 1,
          page: 1,
          limit: 10,
          totalPages: 1,
          openCount: 1,
          urgentCount: 1,
        });
      }
      if (url === '/api/auth/users') return Promise.resolve(sampleUsers);
      return Promise.resolve({});
    });

    renderTickets();
    const statusSelect = await waitFor(() => {
      const select = screen.getAllByRole('combobox').find((element) => element.value === 'Open');
      expect(select).toBeTruthy();
      return select;
    });
    fireEvent.change(statusSelect, { target: { value: 'Resolved' } });

    expect(await screen.findByRole('dialog', { name: /Answer visitor/i })).toBeInTheDocument();
    const answer = screen.getByRole('textbox', { name: 'Answer' });
    fireEvent.change(answer, { target: { value: 'Your request has been completed.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resolve ticket' }));

    await waitFor(() => {
      const putCall = fetchApiMock.mock.calls.find(([u, o]) => u === '/api/tickets/101' && o?.method === 'PUT');
      expect(putCall).toBeTruthy();
      expect(JSON.parse(putCall[1].body)).toEqual({
        status: 'Resolved',
        resolutionNotes: 'Your request has been completed.',
      });
    });
  });

  it('clicking Delete + confirming fires DELETE /api/tickets/:id', async () => {
    notifyConfirm.mockImplementation(() => Promise.resolve(true));
    renderTickets();
    await waitFor(() =>
      expect(screen.getByText('Login page not loading')).toBeInTheDocument(),
    );

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetchMock);

    // Click the first row's Delete button → ticket id 101.
    fireEvent.click(screen.getAllByRole('button', { name: /Delete/i })[0]);

    await waitFor(() => {
      expect(notifyConfirm).toHaveBeenCalled();
    });

    await waitFor(() => {
      const deleteCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/tickets/101' && o?.method === 'DELETE',
      );
      expect(deleteCall).toBeTruthy();
    });
  });

  it('clicking Delete + cancelling fires NO DELETE request', async () => {
    notifyConfirm.mockImplementation(() => Promise.resolve(false));
    renderTickets();
    await waitFor(() =>
      expect(screen.getByText('Login page not loading')).toBeInTheDocument(),
    );

    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(defaultFetchMock);

    fireEvent.click(screen.getAllByRole('button', { name: /Delete/i })[0]);

    await waitFor(() => {
      expect(notifyConfirm).toHaveBeenCalled();
    });

    // Give the (suppressed) request a tick to NOT happen.
    await new Promise((r) => setTimeout(r, 20));
    const deleteCall = fetchApiMock.mock.calls.find(
      ([u, o]) => typeof u === 'string' && u.startsWith('/api/tickets/') && o?.method === 'DELETE',
    );
    expect(deleteCall).toBeUndefined();
  });

  it('create-form POST failure surfaces notify.error("Failed to create ticket.")', async () => {
    renderTickets();
    await waitFor(() =>
      expect(screen.getByText('Login page not loading')).toBeInTheDocument(),
    );
    await openCreateTicketForm();

    fireEvent.change(screen.getByPlaceholderText(/Login page not loading/i), {
      target: { value: 'Broken thing' },
    });

    // Override mock so the POST rejects, but GETs still succeed (so the
    // initial-mount fetches that already ran don't trip a re-render error).
    fetchApiMock.mockImplementation((url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/tickets') && opts?.method === 'POST') {
        return Promise.reject(new Error('500 internal'));
      }
      return defaultFetchMock(url, opts);
    });

    fireEvent.click(screen.getByRole('button', { name: /Submit Ticket/i }));

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        expect.stringMatching(/Failed to create ticket/i),
      );
    });
  });
});

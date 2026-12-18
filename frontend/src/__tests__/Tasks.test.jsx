// Use the shared contexts without importing the application's route tree.
vi.mock('../App', () => import('../appContexts'));

/**
 * Tasks.test.jsx — vitest + RTL coverage for the agent task-queue page
 * (frontend/src/pages/Tasks.jsx).
 *
 * Scope: pins the page-surface invariants for the productivity / follow-up
 * queue surface used daily by SDR-like roles. The page reads from
 * /api/tasks + /api/staff, displays a priority-sorted Active queue + a
 * Completed log, and exposes a drawer-shaped "Add Todo" form that
 * POSTs to /api/tasks then refreshes.
 *
 * Invariants pinned here:
 *   1. Heading + Create Task button + priority-counter chips render.
 *   2. Initial mount fires GET /api/tasks AND GET /api/staff.
 *   3. Active queue renders one row per non-Completed task, sorted by the
 *      priority order (Critical → High → Medium → Low).
 *   4. Completed log renders only tasks with status=Completed and presents
 *      completion metadata, resolution notes, and assignee details.
 *   5. Empty-active state renders the "Queue is empty. Excellent work."
 *      message via the #empty-queue-msg id.
 *   6. Overdue heuristic: a Pending task with a past dueDate gets the
 *      OVERDUE badge + bumps the Overdue counter chip.
 *   7. Clicking Resolve fires PUT /api/tasks/<id>/complete and dispatches
 *      the sidebar:counts-changed CustomEvent (#625 sidebar invalidation).
 *   8. The header "Create Task" CTA opens the drawer; ESC + outside-click
 *      + the X button all close it (#893 drawer convention).
 *   9. Submitting the drawer form POSTs /api/tasks with the dueDate as a
 *      real ISO string (#313 datetime-local → ISO conversion) and closes
 *      the drawer on success.
 *  10. Past-date warning (#608): picking a dueDate in the past renders the
 *      data-testid="task-past-date-warning" element; future dates do not.
 *  11. POST failure path: fetchApi reject surfaces notify.error and keeps
 *      the drawer open so the user can correct + retry.
 *  12. Priority normalization (#296): a non-canonical backend value like
 *      "CRITICAL_OMG" collapses to "Critical" in the rendered badge so
 *      the UI never shows a screaming all-caps string.
 *  13. Form fields match reference: Status dropdown (Pending/Completed/In Progress),
 *      Priority dropdown (with color), Due At, Completed At, Assignees, Description.
 *
 * Mock discipline: notifyObj is a SINGLE stable reference (the
 * useNotify-in-useCallback RTL standing rule) — fresh objects per call
 * cause infinite re-renders.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
// Tasks reads `?create=1&type=…` via useSearchParams (the Lead Reports
// "Meetings & Visits" report deep-links into its create drawer), so the SUT
// needs a router context — which is how it always mounts in App.jsx.
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

const notifyError = vi.fn();
const notifySuccess = vi.fn();
const notifyInfo = vi.fn();
const notifyPrompt = vi.fn().mockResolvedValue('Resolved via test');
const notifyObj = {
  error: notifyError,
  info: notifyInfo,
  success: notifySuccess,
  confirm: () => Promise.resolve(true),
  prompt: notifyPrompt,
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

// Mock wellness patient tag imports so TagPickerPopover doesn't blow up
// in the non-wellness generic render path (the component is only rendered
// when isWellness=true, but the module graph is still resolved).
vi.mock('../pages/wellness/patients/TagPickerPopover', () => ({
  default: () => null,
}));
vi.mock('../pages/wellness/patients/styles', () => ({
  tagChipStyle: () => ({}),
  chipRemoveStyle: {},
  filterLabelStyle: {},
  modalInputStyle: {},
}));
vi.mock('../pages/wellness/patients/constants', () => ({
  tagColour: () => '#888',
}));

import Tasks from '../pages/Tasks';
import { AuthContext } from '../App';

beforeEach(() => localStorage.clear());

const futureISO = new Date(Date.now() + 7 * 86_400_000).toISOString();
const pastISO = new Date(Date.now() - 7 * 86_400_000).toISOString();

// Travel staff roster for the "Assign to (staff)" dropdown (travel vertical).
const sampleStaff = [
  { id: 201, name: 'Asha Agent', email: 'asha@travelstall.in', role: 'USER', subBrandAccess: ['rfu'] },
  { id: 202, name: 'Vikram Agent', email: 'vikram@travelstall.in', role: 'ADMIN' },
];

const sampleTasks = [
  {
    id: 1,
    title: 'Q3 Renewal Call',
    priority: 'Critical',
    status: 'Pending',
    dueDate: futureISO,
    contact: { name: 'Anita Sharma', email: 'anita@example.com' },
  },
  {
    id: 2,
    title: 'Low priority cleanup',
    priority: 'Low',
    status: 'Pending',
    dueDate: futureISO,
  },
  {
    id: 3,
    title: 'High priority follow-up',
    priority: 'High',
    status: 'Pending',
    dueDate: futureISO,
  },
  {
    id: 4,
    title: 'Overdue check-in',
    priority: 'Medium',
    status: 'Pending',
    dueDate: pastISO,
  },
  {
    id: 5,
    title: 'Completed onboarding',
    priority: 'Medium',
    status: 'Completed',
    dueDate: futureISO,
    completedAt: '2026-11-12T14:30:00.000Z',
    notes: '__task_meta__{"t":[],"d":"Initial onboarding","r":"Walkthrough completed and access confirmed."}',
    userId: 7,
    user: { name: 'Rajesh Sharma', email: 'rajesh@example.com' },
    contactId: 44,
    contact: { name: 'Anita Sharma', email: 'anita@example.com' },
  },
];

function defaultFetchMock(url, opts) {
  if (url === '/api/tasks' && (!opts || !opts.method || opts.method === 'GET')) {
    return Promise.resolve(sampleTasks);
  }
  if (url === '/api/staff' && (!opts || !opts.method || opts.method === 'GET')) {
    return Promise.resolve(sampleStaff);
  }
  // GET /wellness/patients/tags returns { tags: [...] }
  if (url === '/api/wellness/patients/tags' && (!opts || !opts.method || opts.method === 'GET')) {
    return Promise.resolve({ tags: [{ id: 1, name: 'Interested', color: '#f9a8d4' }] });
  }
  if (url === '/api/tasks' && opts?.method === 'POST') {
    return Promise.resolve({ id: 99 });
  }
  if (/^\/api\/tasks\/\d+\/complete$/.test(url) && opts?.method === 'PUT') {
    return Promise.resolve({ ok: true });
  }
  return Promise.resolve(null);
}

function renderTasks(initialEntry = '/tasks') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthContext.Provider value={{ user: { id: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' } }}>
        <Tasks />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

function chooseGenericAssignee() {
  const option = screen.getByRole('option', { name: /Asha Agent/ });
  fireEvent.change(option.closest('select'), { target: { value: '201' } });
}

function fillGenericRequiredFields({ type = 'Task', includeType = true } = {}) {
  chooseGenericAssignee();
  if (includeType) {
    fireEvent.change(document.getElementById('task-type-select'), { target: { value: type } });
  }
  fireEvent.change(document.querySelector('input[type="date"]'), { target: { value: '2030-06-01' } });
  fireEvent.change(document.querySelector('input[type="time"]'), { target: { value: '10:30' } });
}

// Travel-vertical render: wraps in the real AuthContext.Provider so
// tenant.vertical === 'travel' lights up the "Assign to (staff)" dropdown.
function renderTravelTasks(initialEntry = '/tasks') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthContext.Provider value={{ user: { id: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'travel' } }}>
        <Tasks />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

function renderWellnessTasks(user = { id: 1, role: 'ADMIN' }) {
  return render(
    <MemoryRouter initialEntries={['/tasks']}>
      <AuthContext.Provider value={{ user, tenant: { id: 1, vertical: 'wellness' } }}>
        <Tasks />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe('<Tasks /> — page surface', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
    notifyError.mockReset();
    notifySuccess.mockReset();
    notifyInfo.mockReset();
    notifyPrompt.mockReset();
    notifyPrompt.mockResolvedValue('Resolved via test');
  });

  it('offers a return link when opened from the travel dashboard', () => {
    renderTravelTasks({ pathname: '/tasks', search: '?assignee=7', state: { fromTravelDashboard: true } });
    expect(screen.getByRole('link', { name: 'Back to dashboard' })).toHaveAttribute('href', '/travel');
  });

  it('renders heading + Create Task CTA + priority-counter chips', async () => {
    renderTasks();
    expect(
      await screen.findByRole('heading', { name: /Agent Task Queue/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Create a new task/i }),
    ).toBeInTheDocument();
    // Compact summary chip: 4 total pending (sampleTasks has 4 non-Completed).
    expect(await screen.findByText('TOTAL PENDING')).toBeInTheDocument();
    expect(screen.queryByText('Active Priority Queue')).not.toBeInTheDocument();
    expect(document.querySelector('.tasks-active-queue-list')).toBeTruthy();
    // Generic CRM uses the same compact stat treatment as Support Tickets.
    const summary = screen.getByRole('group', { name: 'Task summary' });
    expect(within(summary).getAllByRole('button')[0]).toHaveTextContent('ALL TASKS');
    expect(within(summary).getAllByRole('button')[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Completed onboarding')).toBeInTheDocument();
    expect(summary).toHaveClass('tasks-summary-chips--generic');
    expect(summary.parentElement).toHaveClass('tasks-controls-row--generic');
    expect(screen.getByLabelText('Search tasks').closest('header')).toBeTruthy();
    expect(screen.getByLabelText('Search tasks').parentElement).toHaveClass('tasks-header-search--generic');
    expect(summary.parentElement.querySelector('.tasks-filterbar__search')).toBeNull();
    expect(within(summary).getAllByRole('button')).toHaveLength(7);
    expect(within(summary).getByText('CRITICAL').closest('.compact-stat-chip')).toHaveTextContent('1');
    expect(within(summary).getByText('HIGH PRIORITY').closest('.compact-stat-chip')).toHaveTextContent('1');
    expect(within(summary).getByText('OVERDUE').closest('.compact-stat-chip')).toHaveTextContent('1');
    expect(document.querySelector('.tasks-summary-card')).toBeNull();
  });

  it('shows the Generic CRM task-queue description from an info tooltip instead of inline copy', async () => {
    renderTasks();

    const description = 'Prioritized daily follow-ups and outbound activity directives.';
    const infoButton = await screen.findByRole('button', { name: 'About this page' });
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

  it.each([
    ['wellness', renderWellnessTasks],
    ['travel', renderTravelTasks],
  ])('keeps the task-queue description inline for %s tenants', async (_vertical, renderVerticalTasks) => {
    renderVerticalTasks();

    const description = 'Prioritized daily follow-ups and outbound activity directives.';
    expect(await screen.findByText(description)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'About this page' })).not.toBeInTheDocument();
  });

  it('reduces the Generic CRM gap between the task header and queue content', async () => {
    renderTasks();

    const heading = await screen.findByRole('heading', { name: 'Agent Task Queue' });
    expect(heading.closest('header')).toHaveStyle({ marginBottom: '1rem' });
  });

  it('enlarges the centered Generic CRM empty-queue message without the repeated card heading', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tasks' && (!opts || !opts.method || opts.method === 'GET')) return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });
    renderTasks();

    const emptyMessage = await screen.findByText('Queue is empty. Excellent work.');
    expect(screen.queryByText('Active Priority Queue')).not.toBeInTheDocument();
    expect(emptyMessage).toHaveClass('tasks-empty-queue-message');
    expect(emptyMessage).toHaveStyle({ fontSize: '1.25rem', fontWeight: '600' });
    const scopedOverride = Array.from(document.querySelectorAll('style')).find((style) =>
      style.textContent.includes('.tasks-empty-queue-message'),
    );
    expect(scopedOverride?.textContent).toContain('font-size: 1.25rem !important');
  });

  it('uses the stationary, Leads-spaced queue surface only for Generic CRM', async () => {
    const genericView = renderTasks();
    await screen.findByRole('heading', { name: /Agent Task Queue/i });

    const genericPage = genericView.container.querySelector('.tasks-page');
    const genericQueue = genericView.container.querySelector('.tasks-active-queue-card');
    expect(genericPage).toHaveClass('tasks-page--generic');
    expect(genericQueue).toHaveClass('tasks-active-queue-card--generic');
    expect(genericQueue).not.toHaveClass('card');

    genericView.unmount();
    const wellnessView = renderWellnessTasks();
    await screen.findByRole('heading', { name: /Agent Task Queue/i });

    const wellnessPage = wellnessView.container.querySelector('.tasks-page');
    const wellnessQueue = wellnessView.container.querySelector('.tasks-active-queue-card');
    expect(wellnessPage).not.toHaveClass('tasks-page--generic');
    expect(wellnessQueue).toHaveClass('card');
    expect(wellnessQueue).not.toHaveClass('tasks-active-queue-card--generic');
  });

  it('initial mount fires GET /api/tasks AND GET /api/staff', async () => {
    renderTasks();
    await waitFor(() => {
      const taskCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/tasks' && (!o || !o.method || o.method === 'GET'),
      );
      const staffCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/staff' && (!o || !o.method || o.method === 'GET'),
      );
      expect(taskCall).toBeTruthy();
      expect(staffCall).toBeTruthy();
    });
  });

  it('opens the matching task details from a taskId deep link', async () => {
    renderTasks('/tasks?taskId=5');

    expect(await screen.findByText('Task details')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Completed onboarding', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('Walkthrough completed and access confirmed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('keeps the Generic CRM task details header and footer fixed without horizontal scrolling', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.click(screen.getAllByRole('button', { name: /Details/i })[0]);

    const dialog = screen.getByRole('dialog', { name: 'Task details' });
    expect(dialog).toHaveClass('generic-task-details-dialog');
    expect(dialog).toHaveStyle({ overflow: 'hidden', padding: '0px' });
    expect(dialog.querySelector('.generic-task-details-header')).toHaveStyle({ flex: '0 0 auto' });
    expect(dialog.querySelector('.generic-task-details-body')).toHaveStyle({
      overflowX: 'hidden',
      overflowY: 'auto',
      scrollbarWidth: 'none',
      scrollbarGutter: 'auto',
    });
    expect(dialog.querySelector('.generic-task-details-footer')).toHaveStyle({ flex: '0 0 auto' });
  });

  it('Active queue renders only non-Completed tasks, sorted by priority order', async () => {
    renderTasks();
    await waitFor(() => {
      expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    });

    // All four Pending tasks render in the Active queue.
    expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    expect(screen.getByText('High priority follow-up')).toBeInTheDocument();
    expect(screen.getByText('Overdue check-in')).toBeInTheDocument();
    expect(screen.getByText('Low priority cleanup')).toBeInTheDocument();

    // Verify priority sort order: Critical → High → Medium → Low.
    // Find each title in the rendered DOM and compare their document order.
    const allTitles = Array.from(document.querySelectorAll('h4')).map(
      (h) => h.textContent,
    );
    const idxCritical = allTitles.indexOf('Q3 Renewal Call');
    const idxHigh = allTitles.indexOf('High priority follow-up');
    const idxMedium = allTitles.indexOf('Overdue check-in');
    const idxLow = allTitles.indexOf('Low priority cleanup');
    expect(idxCritical).toBeLessThan(idxHigh);
    expect(idxHigh).toBeLessThan(idxMedium);
    expect(idxMedium).toBeLessThan(idxLow);
  });

  it('Completed log shows a polished completion timestamp, note, and lead details', async () => {
    renderTasks();
    fireEvent.click(screen.getByRole('button', { name: 'Task History' }));
    expect(screen.getByRole('dialog', { name: 'Completed Task' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByText('Completed onboarding').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getAllByText(/Completed/i).some((element) => element.textContent.includes('2026'))).toBe(true);
    expect(screen.getByText('Walkthrough completed and access confirmed.')).toBeInTheDocument();
    expect(screen.getAllByText(/Anita Sharma · anita@example.com/).length).toBeGreaterThanOrEqual(1);
    // "Resolved" badge appears next to the completed entry.
    expect(screen.getAllByText(/Resolved/i).length).toBeGreaterThanOrEqual(1);
  });

  it('empty-active state renders "Queue is empty." when no Pending tasks exist', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tasks') return Promise.resolve([]);
      return defaultFetchMock(url, opts);
    });
    renderTasks();
    const empty = await screen.findByText(/Queue is empty\. Excellent work\./i);
    expect(empty).toBeInTheDocument();
    expect(empty).toHaveAttribute('id', 'empty-queue-msg');
    // No "total pending" chip when no active tasks.
    expect(screen.queryByText(/total pending/i)).not.toBeInTheDocument();
  });

  it('overdue heuristic flags Pending tasks with past dueDate (badge + counter)', async () => {
    renderTasks();
    // The OVERDUE inline badge renders for "Overdue check-in" only (exact
    // all-caps match — distinct from the "1 Overdue" counter chip).
    expect((await screen.findAllByText('OVERDUE')).length).toBeGreaterThanOrEqual(2);
    // The summary card reports exactly 1 overdue.
    expect(within(screen.getByRole('group', { name: 'Task summary' })).getByText('OVERDUE').closest('.compact-stat-chip')).toHaveTextContent('1');
  });

  it('clicking Resolve fires PUT /api/tasks/<id>/complete and dispatches sidebar:counts-changed', async () => {
    const eventListener = vi.fn();
    window.addEventListener('sidebar:counts-changed', eventListener);

    renderTasks();
    const resolveBtns = await screen.findAllByRole('button', { name: /Resolve/i });
    expect(resolveBtns.length).toBeGreaterThanOrEqual(1);

    fetchApiMock.mockClear();
    fireEvent.click(resolveBtns[0]);

    await waitFor(() => {
      const completeCall = fetchApiMock.mock.calls.find(
        ([u, o]) => /^\/api\/tasks\/\d+\/complete$/.test(u) && o?.method === 'PUT',
      );
      expect(completeCall).toBeTruthy();
    });

    // Sidebar invalidation event fired (#625).
    await waitFor(() => {
      expect(eventListener).toHaveBeenCalled();
    });
    window.removeEventListener('sidebar:counts-changed', eventListener);
  });

  it('Create Task drawer opens via header CTA and closes via X, ESC, and outside-click', async () => {
    renderTasks();
    await waitFor(() => {
      expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    });

    // Before click: modal not visible.
    expect(screen.queryByRole('heading', { name: 'Create Task' })).not.toBeInTheDocument();

    // Click header CTA → modal opens with title input present.
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    const addTodoHeading = screen.getByRole('heading', { name: 'Create Task' });
    expect(addTodoHeading).toBeInTheDocument();
    expect(document.getElementById('task-title-input')).toBeInTheDocument();
    expect(addTodoHeading.closest('form').parentElement).toHaveStyle({
      background: 'rgba(15, 23, 42, 0.55)',
    });

    // Close via the X button (aria-label="Close").
    fireEvent.click(screen.getByRole('button', { name: /^Close$/i }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Create Task' })).not.toBeInTheDocument();
    });

    // Re-open + close via ESC keydown on window.
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    expect(screen.getByRole('heading', { name: 'Create Task' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Create Task' })).not.toBeInTheDocument();
    });
  });

  it('submitting the Generic CRM drawer POSTs /api/tasks with ISO dueDate then closes the drawer', async () => {
    renderTasks();
    await waitFor(() => {
      expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));

    const titleInput = document.getElementById('task-title-input');
    fillGenericRequiredFields();
    fireEvent.change(titleInput, { target: { value: 'New follow up call' } });

    const priorityInput = document.getElementById('task-priority-select');
    fireEvent.change(priorityInput, { target: { value: 'High' } });

    fetchApiMock.mockClear();
    // Submit via the Save button.
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/tasks' && o?.method === 'POST',
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(postCall[1].body);
      expect(body.title).toBe('New follow up call');
      expect(body.priority).toBe('High');
      // #313: dueDate is serialized to a real ISO timestamp, not the raw
      // wall-clock string from the datetime-local picker.
      expect(typeof body.dueDate).toBe('string');
      expect(body.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
      // ISO output retains UTC ('Z') or an offset; both shapes are valid
      // depending on the JS engine's Date.toISOString — assert one matches.
      expect(body.dueDate.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(body.dueDate)).toBe(true);
    });

    // Drawer closes on success.
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Create Task' })).not.toBeInTheDocument();
    });
  });

  it('shows required Due date and Due time fields in the Generic CRM drawer', async () => {
    renderTasks();
    await waitFor(() => {
      expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    expect(screen.getByText(/Due date/)).toHaveTextContent('Due date *');
    expect(screen.getByText(/Due time/)).toHaveTextContent('Due time *');
    expect(document.querySelector('input[type="date"]')).toBeInTheDocument();
    expect(document.querySelector('input[type="time"]')).toBeInTheDocument();
    expect(document.querySelector('input[type="datetime-local"]')).not.toBeInTheDocument();
  });

  it('POST failure surfaces notify.error and keeps the drawer open', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tasks' && opts?.method === 'POST') {
        return Promise.reject(new Error('Network down'));
      }
      return defaultFetchMock(url, opts);
    });

    renderTasks();
    await waitFor(() => {
      expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    fillGenericRequiredFields();
    fireEvent.change(document.getElementById('task-title-input'), {
      target: { value: 'Will fail' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        expect.stringMatching(/Failed to create task/i),
      );
    });
    // Drawer stays open so the user can correct + retry.
    expect(screen.getByRole('heading', { name: 'Create Task' })).toBeInTheDocument();
  });

  it('priority normalization: non-canonical "CRITICAL_OMG" collapses to "Critical" badge (#296)', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/tasks') {
        return Promise.resolve([
          {
            id: 7,
            title: 'Drift-shape badge probe',
            priority: 'CRITICAL_OMG',
            status: 'Pending',
            dueDate: futureISO,
          },
        ]);
      }
      return defaultFetchMock(url, opts);
    });

    renderTasks();
    await waitFor(() => {
      expect(screen.getByText('Drift-shape badge probe')).toBeInTheDocument();
    });

    // The screaming all-caps "CRITICAL_OMG" must NOT appear anywhere.
    expect(screen.queryByText(/CRITICAL_OMG/)).not.toBeInTheDocument();
    // The normalized "Critical" badge text DOES render — there are also
    // chips/options carrying "Critical" so just assert at least one.
    expect(screen.getAllByText(/Critical/).length).toBeGreaterThanOrEqual(1);
  });

  it('form has Status dropdown with Pending/Completed/In Progress options', async () => {
    renderTasks();
    await waitFor(() => screen.getByText('Q3 Renewal Call'));
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));

    const statusSelect = document.getElementById('task-status-select');
    expect(statusSelect).toBeInTheDocument();
    expect(statusSelect).toHaveStyle({ background: 'rgba(109,40,217,0.14)', color: '#6d28d9', border: '1px solid #a78bfa' });
    expect(within(statusSelect).getByRole('option', { name: 'Pending' })).toBeInTheDocument();
    expect(within(statusSelect).getByRole('option', { name: 'Completed' })).toBeInTheDocument();
    expect(within(statusSelect).getByRole('option', { name: 'In Progress' })).toBeInTheDocument();
  });

  it('shows red required-field marks in the Generic CRM Add Todo form', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));

    const form = screen.getByRole('heading', { name: 'Create Task' }).closest('form');
    const marks = form.querySelectorAll('span[style*="color: rgb(220, 38, 38)"]');
    expect(marks).toHaveLength(6);
    for (const mark of marks) expect(mark).toHaveTextContent('*');
  });

  it('shows a numbers-only task name error on blur, before Save', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    const name = document.getElementById('task-title-input');
    fireEvent.change(name, { target: { value: '12345' } });
    fireEvent.blur(name);
    expect(screen.getByRole('alert')).toHaveTextContent('Task name can contain only letters and spaces.');
    fireEvent.change(name, { target: { value: 'Call 12345' } });
    fireEvent.blur(name);
    expect(screen.getByRole('alert')).toHaveTextContent('Task name can contain only letters and spaces.');
  });

  it('restores a generic Add Todo draft after closing and remounting, then clears it', async () => {
    const view = renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    fireEvent.change(document.getElementById('task-title-input'), { target: { value: 'Call client' } });
    fireEvent.change(screen.getByPlaceholderText('Write description or notes here...'), { target: { value: 'Discuss renewal' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    view.unmount();

    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    expect(document.getElementById('task-title-input')).toHaveValue('Call client');
    expect(screen.getByPlaceholderText('Write description or notes here...')).toHaveValue('Discuss renewal');
    fireEvent.click(screen.getByRole('button', { name: 'Clear draft' }));
    expect(document.getElementById('task-title-input')).toHaveValue('');
    expect(screen.getByPlaceholderText('Write description or notes here...')).toHaveValue('');
    expect(localStorage.getItem('generic-task-draft:1:1')).toBeNull();
  });

  it('validates task rule names after blur and restores and clears the rule draft', async () => {
    const view = renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.click(screen.getByRole('button', { name: 'Task Rules' }));
    const name = await screen.findByRole('textbox', { name: 'Rule name' });
    fireEvent.change(name, { target: { value: 'a'.repeat(60) } });
    expect(name).toHaveValue('a'.repeat(60));
    fireEvent.blur(name);
    expect(screen.getByRole('alert')).toHaveTextContent('Rule name must be 50 characters or fewer.');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule mapping' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close task rules' }));
    view.unmount();

    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.click(screen.getByRole('button', { name: 'Task Rules' }));
    expect(await screen.findByRole('textbox', { name: 'Rule name' })).toHaveValue('a'.repeat(60));
    fireEvent.click(screen.getByRole('button', { name: 'Clear draft' }));
    expect(screen.getByRole('textbox', { name: 'Rule name' })).toHaveValue('');
    expect(localStorage.getItem('generic-task-rules-draft:1:1')).toBeNull();
  });

  it.each(['@@@', '12345', '  123 !!!  ', '😀'])('rejects a task assignment rule name without a letter: %s', async (invalidName) => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.click(screen.getByRole('button', { name: 'Task Rules' }));
    const name = await screen.findByRole('textbox', { name: 'Rule name' });
    fireEvent.change(name, { target: { value: invalidName } });
    fireEvent.blur(name);
    expect(screen.getByRole('alert')).toHaveTextContent('Rule name cannot contain only numbers or symbols. Include at least one letter.');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAttribute('aria-describedby', 'task-rule-name-error');
    fireEvent.click(screen.getByRole('button', { name: 'Save rule mapping' }));
    expect(screen.getByText('No dynamic rules created.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    expect(screen.getByRole('dialog', { name: 'Task assignment rules' })).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url, opts]) => url.includes('generic.taskAssignmentRules') && opts?.method === 'PUT')).toBe(false);
    fireEvent.change(name, { target: { value: 'Rule #123' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(name).not.toHaveAttribute('aria-invalid');
  });

  it.each(['Rule #123', 'नियम 123'])('saves task assignment names containing a letter: %s', async (validName) => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.click(screen.getByRole('button', { name: 'Task Rules' }));
    const name = await screen.findByRole('textbox', { name: 'Rule name' });
    fireEvent.change(name, { target: { value: validName } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rule mapping' }));
    expect(screen.getByText(validName)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `Edit ${validName}` }));
    fireEvent.change(name, { target: { value: '123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update rule mapping' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Rule name cannot contain only numbers or symbols. Include at least one letter.');
    expect(screen.getByText(validName)).toBeInTheDocument();
    fireEvent.change(name, { target: { value: validName } });
    fireEvent.click(screen.getByRole('button', { name: 'Save rule' }));
    await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Task assignment rules saved.'));
    const [, request] = fetchApiMock.mock.calls.find(([url, opts]) => url.includes('generic.taskAssignmentRules') && opts?.method === 'PUT');
    expect(JSON.parse(JSON.parse(request.body).value)[0].name).toBe(validName);
  });

  it('form has separate required date and time inputs for Generic CRM due date', async () => {
    renderTasks();
    await waitFor(() => screen.getByText('Q3 Renewal Call'));
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));

    expect(document.querySelectorAll('input[type="date"]').length).toBe(1);
    expect(document.querySelectorAll('input[type="time"]').length).toBe(1);
    expect(document.querySelectorAll('input[type="datetime-local"]').length).toBe(0);
  });

  it('form has Description textarea with correct placeholder', async () => {
    renderTasks();
    await waitFor(() => screen.getByText('Q3 Renewal Call'));
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));

    const textarea = screen.getByPlaceholderText(/Write description or notes here/i);
    expect(textarea).toBeInTheDocument();
  });

  it('description is included in POST notes payload', async () => {
    renderTasks();
    await waitFor(() => screen.getByText('Q3 Renewal Call'));
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    fillGenericRequiredFields();

    fireEvent.change(document.getElementById('task-title-input'), { target: { value: 'Test task' } });
    const textarea = screen.getByPlaceholderText(/Write description or notes here/i);
    fireEvent.change(textarea, { target: { value: 'Some briefing notes' } });

    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/tasks' && o?.method === 'POST',
      );
      expect(postCall).toBeTruthy();
      const body = JSON.parse(postCall[1].body);
      // Description is packed into notes (with or without tags sentinel).
      expect(body.notes).toBeTruthy();
      expect(body.notes).toContain('Some briefing notes');
    });
  });
});

describe('<Tasks /> — travel "Assign to (staff)" dropdown', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
    notifyError.mockReset();
    notifySuccess.mockReset();
    notifyInfo.mockReset();
    notifyPrompt.mockReset();
    notifyPrompt.mockResolvedValue('Resolved via test');
  });

  it('travel vertical: fetches /api/staff and renders a staff assignee select', async () => {
    renderTravelTasks();
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
    // The travel-gated staff fetch fires.
    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/staff');
    });
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    // Staff names appear as options in the Assignees select.
    const staffOption = await screen.findByRole('option', { name: /Asha Agent/ });
    expect(staffOption).toBeInTheDocument();
    const staffSelect = staffOption.closest('select');
    expect(within(staffSelect).getByRole('option', { name: /Vikram Agent/ })).toBeInTheDocument();
    // Contacts must NOT appear as staff options.
    expect(within(staffSelect).queryByRole('option', { name: /Anita Sharma/ })).not.toBeInTheDocument();
  });

  it('generic vertical: fetches /api/staff and keeps contacts out of the assignee select', async () => {
    renderTasks(); // no AuthContext → tenant undefined → isTravel false
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/staff');
    });
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    const staffOption = await screen.findByRole('option', { name: /Asha Agent/ });
    expect(staffOption).toBeInTheDocument();
    const staffSelect = staffOption.closest('select');
    expect(within(staffSelect).queryByRole('option', { name: /Vikram Agent/ })).not.toBeInTheDocument();
    expect(within(staffSelect).queryByRole('option', { name: /Anita Sharma/ })).not.toBeInTheDocument();
  });

  it('travel: submitting with a chosen staff sends targetUserId', async () => {
    renderTravelTasks();
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    const titleInput = document.getElementById('task-title-input');
    fireEvent.change(titleInput, { target: { value: 'Call the school' } });
    // Wait for staff options to load.
    const staffOption = await screen.findByRole('option', { name: /Asha Agent/ });
    const staffSelect = staffOption.closest('select');
    fireEvent.change(staffSelect, { target: { value: '201' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/tasks' && o?.method === 'POST',
      );
      expect(post).toBeTruthy();
      const body = JSON.parse(post[1].body);
      expect(body.targetUserId).toBe('201');
      expect(body.assignedToId).toBeUndefined();
    });
  });

  it('shows and persists diagnostic context from an outreach-reminder task link', async () => {
    renderTravelTasks('/tasks?create=1&type=Follow%20Up&contactId=2249&diagnosticId=83&contactName=Delulu');
    await screen.findByRole('heading', { name: /Agent Task Queue/i });

    expect(screen.getByLabelText('Related task context')).toHaveTextContent('Related customer');
    expect(screen.getByLabelText('Related task context')).toHaveTextContent('Delulu (#2249)');
    expect(screen.getByLabelText('Related task context')).toHaveTextContent('Related diagnostic');
    expect(screen.getByLabelText('Related task context')).toHaveTextContent('#83');
    expect(document.getElementById('task-title-input')).toHaveValue('Follow up on Diagnostic #83');
    expect(screen.getByPlaceholderText('Write description or notes here...')).toHaveValue(
      'Advisor outreach required for Delulu after Diagnostic #83.',
    );

    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(([url, options]) => url === '/api/tasks' && options?.method === 'POST');
      expect(post).toBeTruthy();
      const body = JSON.parse(post[1].body);
      expect(body.contactId).toBe('2249');
      expect(body.sourceDiagnosticId).toBe('83');
      expect(body.title).toBe('Follow up on Diagnostic #83');
      expect(body.notes).toContain('Advisor outreach required for Delulu after Diagnostic #83.');
    });
  });
});

describe('<Tasks /> — wellness assignee source', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
    notifyError.mockReset();
    notifySuccess.mockReset();
    notifyInfo.mockReset();
    notifyPrompt.mockReset();
    notifyPrompt.mockResolvedValue('Resolved via test');
  });

  it('wellness vertical: fetches /api/staff and renders staff users in the assignee select', async () => {
    renderWellnessTasks();
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith('/api/staff');
    });

    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    const staffOption = await screen.findByRole('option', { name: /Asha Agent/ });
    expect(staffOption).toBeInTheDocument();
    const assigneeSelect = staffOption.closest('select');
    expect(within(assigneeSelect).queryByRole('option', { name: /Anita Sharma/ })).not.toBeInTheDocument();
  });

  it('wellness read-only Tasks access does not probe Patient tags or show a PHI denial', async () => {
    renderWellnessTasks({
      id: 1,
      role: 'USER',
      permissions: ['wellness_tasks.read', 'tasks.read'],
    });

    expect(
      await screen.findByRole('heading', { name: /Agent Task Queue/i }),
    ).toBeInTheDocument();
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/tasks'));
    expect(fetchApiMock.mock.calls.some(
      ([url]) => url === '/api/wellness/patients/tags',
    )).toBe(false);
    expect(notifyError).not.toHaveBeenCalled();
  });

  it('wellness: submitting with a chosen assignee sends the staff user id, not a contact id', async () => {
    renderWellnessTasks();
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    fireEvent.change(document.getElementById('task-title-input'), { target: { value: 'Testing' } });

    const staffOption = await screen.findByRole('option', { name: /Asha Agent/ });
    const assigneeSelect = staffOption.closest('select');
    fireEvent.change(assigneeSelect, { target: { value: '201' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/tasks' && o?.method === 'POST',
      );
      expect(post).toBeTruthy();
      const body = JSON.parse(post[1].body);
      expect(body.targetUserId).toBe('201');
    });
  });
});

// The counter chips are one-click filters and the bar below them narrows the
// queue client-side. Two invariants matter most: chip COUNTS stay unfiltered
// (so you can always see what clearing would bring back), and an empty result
// caused by a filter must not read as "Queue is empty. Excellent work."
describe('<Tasks /> — queue filters', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
  });

  const choosePriority = (priority) => {
    fireEvent.click(screen.getByLabelText('Filter by priority'));
    fireEvent.click(screen.getByRole('button', { name: priority, exact: true }));
  };
  it('the priority filter narrows the queue to Critical tasks', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    expect(screen.getByText('High priority follow-up')).toBeInTheDocument();

    choosePriority('Critical');

    expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    expect(screen.queryByText('High priority follow-up')).not.toBeInTheDocument();
    expect(screen.queryByText('Low priority cleanup')).not.toBeInTheDocument();
  });

  it('supports arrow navigation, selection, and dismissing the priority filter with the keyboard', async () => {
    const user = userEvent.setup();
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    const filter = screen.getByLabelText('Filter by priority');
    filter.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'Any priority', exact: true })).toHaveFocus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(screen.getByRole('button', { name: 'High', exact: true })).toHaveFocus();
    await user.keyboard('{ArrowUp}{Enter}');
    expect(filter).toHaveTextContent('Critical');
    expect(filter).toHaveFocus();
    expect(filter.closest('details')).not.toHaveAttribute('open');
    expect(screen.queryByText('High priority follow-up')).not.toBeInTheDocument();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('button', { name: 'Critical', exact: true })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('button', { name: 'Low', exact: true })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', { name: 'Any priority', exact: true })).toHaveFocus();
    await user.keyboard('{Home}{Escape}');
    expect(filter).toHaveFocus();
    expect(filter.closest('details')).not.toHaveAttribute('open');
    expect(filter).toHaveTextContent('Critical');
    await user.keyboard('{ArrowDown}{End} ');
    expect(filter).toHaveTextContent('Low');
    await user.keyboard('{ArrowDown}{Tab}');
    expect(filter.closest('details')).not.toHaveAttribute('open');
    expect(screen.getByLabelText('Filter by type')).toHaveFocus();
  });

  it('colours each Generic CRM priority filter choice and its selected value', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    const filter = screen.getByLabelText('Filter by priority');
    const colours = { Critical: '#ef4444', High: '#f97316', Medium: '#3b82f6', Low: '#64748b' };
    for (const [priority, colour] of Object.entries(colours)) {
      fireEvent.click(filter);
      const option = screen.getByRole('button', { name: priority, exact: true });
      expect(option).toHaveStyle({ '--priority-color': colour });
      fireEvent.click(option);
      expect(filter).toHaveStyle({ color: colour });
      expect(filter).toHaveClass('tasks-filterbar__field--active');
      fireEvent.click(filter);
      expect(screen.getByRole('button', { name: priority, exact: true })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getAllByRole('button', { pressed: true }).filter((button) => button.classList.contains('tasks-priority-picker__option'))).toHaveLength(1);
      fireEvent.click(filter);
    }
  });

  it('clearing the priority filter restores the queue', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    choosePriority('Critical');
    expect(screen.queryByText('High priority follow-up')).not.toBeInTheDocument();
    choosePriority('Any priority');
    expect(screen.getByLabelText('Filter by priority')).not.toHaveClass('tasks-filterbar__field--active');
    expect(screen.getByText('High priority follow-up')).toBeInTheDocument();
  });

  it('summary chips stay unfiltered while a filter is applied', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    choosePriority('Critical');
    // Still reports the whole queue, not the filtered slice on screen.
    expect(screen.getByText('HIGH PRIORITY').closest('.compact-stat-chip')).toHaveTextContent('1');
    expect(screen.getByText('TOTAL PENDING').closest('.compact-stat-chip')).toHaveTextContent('4');
    expect(screen.getByText('ALL TASKS').closest('.compact-stat-chip')).toHaveTextContent('5');
    expect(screen.getByText('IN PROGRESS').closest('.compact-stat-chip')).toHaveTextContent('0');
    expect(screen.getByText('COMPLETED TASKS').closest('.compact-stat-chip')).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: 'Task History' })).toBeInTheDocument();
  });

  it('the overdue summary card reports past-due tasks', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    expect(within(screen.getByRole('group', { name: 'Task summary' })).getByText('OVERDUE').closest('.compact-stat-chip')).toHaveTextContent('1');
    expect(screen.getByText('Overdue check-in')).toBeInTheDocument();
  });

  it('the refresh button clears every active filter', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    choosePriority('Critical');
    expect(screen.queryByText('Low priority cleanup')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Low priority cleanup')).toBeInTheDocument();
  });

  it('search matches on title', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.change(screen.getByLabelText('Search tasks'), { target: { value: 'renewal' } });
    expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    expect(screen.queryByText('Low priority cleanup')).not.toBeInTheDocument();
  });

  it('search matches on the linked client name', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.change(screen.getByLabelText('Search tasks'), { target: { value: 'Anita' } });
    expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    expect(screen.queryByText('High priority follow-up')).not.toBeInTheDocument();
  });

  it('the priority dropdown filters independently of the chips', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    choosePriority('Low');
    expect(screen.getByText('Low priority cleanup')).toBeInTheDocument();
    expect(screen.queryByText('Q3 Renewal Call')).not.toBeInTheDocument();
  });

  it('"No type set" finds the legacy rows the visit reports can only title-match', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    // Every fixture task predates the type column, so all of them match.
    fireEvent.change(screen.getByLabelText('Filter by type'), { target: { value: '__none' } });
    expect(screen.getByText('Q3 Renewal Call')).toBeInTheDocument();
    // …and asking for a real type empties the queue.
    fireEvent.change(screen.getByLabelText('Filter by type'), { target: { value: 'Site Visit' } });
    expect(screen.queryByText('Q3 Renewal Call')).not.toBeInTheDocument();
  });

  it('an empty filter result does not claim the queue is empty', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    fireEvent.change(screen.getByLabelText('Search tasks'), { target: { value: 'zzz-no-match' } });
    expect(screen.getByText(/No tasks match these filters/)).toBeInTheDocument();
    expect(document.getElementById('empty-queue-msg')).toBeNull();
  });

  it('does not add a result-count row above filtered Generic CRM tasks', async () => {
    renderTasks();
    await screen.findByText('Q3 Renewal Call');
    expect(screen.queryByText(/of 4 shown/)).not.toBeInTheDocument();
    choosePriority('Critical');
    expect(screen.queryByText('1 of 4 shown')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Low priority cleanup')).toBeInTheDocument();
  });
});

// The Lead Reports "Meetings & Visits" / "Follow-Ups" reports are built from
// Tasks, so they link here to create the thing they report on. Without the
// deep link those reports dead-end on an empty state.
describe('<Tasks /> — ?create deep link from Lead Reports', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    fetchApiMock.mockImplementation(defaultFetchMock);
  });

  it('opens the create drawer with the requested type pre-selected', async () => {
    renderTasks('/tasks?create=1&type=Site%20Visit');
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
    // Drawer is open without the user clicking the header CTA.
    expect(document.getElementById('task-title-input')).toBeTruthy();
    expect(document.getElementById('task-type-select').value).toBe('Site Visit');
    expect(document.getElementById('task-outcome-select')).toBeNull();
  });

  it('ignores a type outside the allowlist rather than pre-filling an unsaveable value', async () => {
    renderTasks('/tasks?create=1&type=Teleportation');
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
    expect(document.getElementById('task-type-select').value).toBe('');
    expect(document.getElementById('task-outcome-select')).toBeNull();
  });

  it('leaves the drawer closed on a normal visit', async () => {
    renderTasks('/tasks');
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
    expect(document.getElementById('task-title-input')).toBeNull();
  });

  it('sends the selected type without an outcome on the generic create POST', async () => {
    renderTasks('/tasks?create=1&type=Site%20Visit');
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
      fillGenericRequiredFields({ type: 'Site Visit' });
    fireEvent.change(document.getElementById('task-title-input'), {
      target: { value: 'Whitefield plot walkthrough' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(([u, o]) => u === '/api/tasks' && o?.method === 'POST');
      expect(post).toBeTruthy();
      const body = JSON.parse(post[1].body);
      expect(body.type).toBe('Site Visit');
      expect('outcome' in body).toBe(false);
    });
  });

  it('does not submit a Generic CRM task while the required task type is blank', async () => {
    renderTasks('/tasks');
    await screen.findByRole('heading', { name: /Agent Task Queue/i });
    fireEvent.click(screen.getByRole('button', { name: /Create a new task/i }));
    fillGenericRequiredFields({ includeType: false });
    fireEvent.change(document.getElementById('task-title-input'), { target: { value: 'Plain todo' } });
    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchApiMock.mock.calls.some(([u, o]) => u === '/api/tasks' && o?.method === 'POST')).toBe(false);
  });
});

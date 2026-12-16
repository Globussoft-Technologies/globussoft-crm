/**
 * Attendance.jsx — vitest + RTL component coverage.
 *
 * Carry-over from v3.5.0 → v3.5.1 → v3.5.2: Wave 2B (`3f0b68c`) shipped
 * the Attendance + Biometric + Leave Management surface. This file pins the
 * page-surface behavior and manager detail/export workflows:
 *
 *   1. Pre-clock-in state: regular user sees the Punch In big button
 *      enabled and Punch Out disabled (no open clock-in for today).
 *   2. Punch In action: clicking Punch In fires POST /api/attendance/clock-in.
 *      After the post resolves, the page reloads /api/attendance/me?from=
 *      and flips Punch Out to enabled.
 *   3. Post-clock-in state: when /me returns a today row with clockInAt
 *      and no clockOutAt, the Punch Out button is enabled and the time
 *      label renders (formatted via toLocaleTimeString).
 *   4. Punch Out action: clicking Punch Out fires POST /api/attendance/clock-out.
 *      Status + total-minutes label render after the second /me reload.
 *   5. 30-day history table: page renders one <tr> per /me row, with
 *      Date / Clock-in / Clock-out / Total / Status / Source columns, with
 *      a wellness-only correction action that opens the request form.
 *   6. Manager Staff section: for role=ADMIN or role=MANAGER, the
 *      "All Staff — Selected Period" section renders, hits GET
 *      /api/attendance/summary for the default selected period, and renders a
 *      per-user row when the response carries `byUser` entries.
 *   7. Empty state: when /me returns [], the table is replaced with a
 *      "No attendance rows yet. Clock in to get started." message.
 *   8. Error state: if /clock-in rejects with `body.error`, notify.error
 *      fires with that message instead of "Clocked in".
 *   9. Already-clocked-in 409 contract: a 409 with body.error="Already
 *      clocked in today" surfaces verbatim through notify.error.
 *  10. #802 (Zylu-Gap ATT-001): manager KPI grid renders all six tiles
 *      from the spec (Total, Absent, Present, Early, On-Time, Late) plus
 *      Half-day and Total-minutes. Early + On-Time render 0 when the
 *      backend omits them (gap surfaced in commit body).
 *  11. Managers can open an eye-button detail dialog for an individual staff
 *      member; the date-wise table shows worked time, arrival/departure
 *      statuses, and punch-source details.
 *  12. Managers can export detailed CSV and XLSX files for the selected date
 *      range through GET /api/attendance/export.
 *
 * Backend contracts pinned by this test
 * ─────────────────────────────────────
 *   - GET   /api/attendance/me?from=YYYY-MM-DD       → array of rows
 *   - POST  /api/attendance/clock-in                 (no body required)
 *   - POST  /api/attendance/clock-out                (no body required)
 *   - GET   /api/attendance/summary?from=&to=        → { present, halfDay,
 *                                                       late, absent,
 *                                                       totalMinutes,
 *                                                       byUser: {...} }
 *   - GET   /api/attendance/list?from=&to=&userId=   -> { items, count }
 *   - GET   /api/attendance/export?from=&to=&format= -> CSV or XLSX download
 *
 * The team summary uses /summary; details use /list with a userId filter so
 * the backend provides its timezone-aware arrival and departure statuses.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

const notify = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(() => Promise.resolve(true)),

  prompt: vi.fn(() => Promise.resolve("")),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notify,
}));

import Attendance from '../pages/wellness/Attendance';
import { AuthContext } from '../App';

const todayKey = new Date().toLocaleDateString('en-CA');
const thirtyDaysAgoKey = (() => {
  const date = new Date();
  date.setDate(date.getDate() - 30);
  return date.toISOString().slice(0, 10);
})();

function makeMyRow(overrides = {}) {
  // Default: a closed-out PRESENT row from a prior day so the today
  // logic (todayKey filter) doesn't pick it up. Caller can override
  // .date to surface it as "today's open clock-in".
  return {
    id: overrides.id ?? 1,
    date: overrides.date ?? '2026-04-01T00:00:00.000Z',
    clockInAt: overrides.clockInAt ?? '2026-04-01T03:30:00.000Z',
    clockOutAt: overrides.clockOutAt ?? '2026-04-01T12:30:00.000Z',
    totalMinutes: overrides.totalMinutes ?? 540,
    status: overrides.status ?? 'PRESENT',
    source: overrides.source ?? 'manual',
    ...overrides,
  };
}

const regularUser = {
  id: 7,
  userId: 7,
  name: 'Sandeep Bose',
  email: 'sandeep@enhancedwellness.in',
  role: 'USER',
  wellnessRole: 'professional',
};
const adminUser = {
  id: 1,
  userId: 1,
  name: 'Rishu Goyal',
  email: 'rishu@enhancedwellness.in',
  role: 'ADMIN',
  wellnessRole: 'doctor',
};
const wellnessTenant = {
  id: 2,
  name: 'Enhanced Wellness',
  slug: 'enhanced-wellness',
  vertical: 'wellness',
  defaultCurrency: 'INR',
};
const travelTenant = {
  id: 3,
  name: 'Travel Ops',
  slug: 'travel-ops',
  vertical: 'travel',
  defaultCurrency: 'INR',
};

function mockLocationPermission(state = 'granted') {
  const permissionStatus = { state, onchange: null };
  Object.defineProperty(global.navigator, 'permissions', {
    configurable: true,
    value: {
      query: vi.fn(() => Promise.resolve(permissionStatus)),
    },
  });
  Object.defineProperty(global.navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition: vi.fn((success, error) => { if (error) error(new Error('location unavailable')); }),
    },
  });
  return permissionStatus;
}

beforeEach(() => {
  mockLocationPermission('granted');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderAttendance({ user = regularUser, tenant = wellnessTenant } = {}) {
  return render(
    <AuthContext.Provider
      value={{
        user,
        setUser: () => {},
        token: 'test-token',
        setToken: () => {},
        tenant,
        setTenant: () => {},
        loading: false,
      }}
    >
      <MemoryRouter>
        <Attendance />
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe('<Attendance /> — pre-clock-in state', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notify.success.mockReset();
    notify.error.mockReset();
    mockLocationPermission('granted');
  });

  it('renders Punch In enabled and Punch Out disabled when no today row exists', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      return Promise.resolve(null);
    });

    renderAttendance();

    const punchIn = await screen.findByRole('button', { name: /Punch In/i });
    const punchOut = await screen.findByRole('button', { name: /Punch Out/i });
    expect(punchIn).toBeEnabled();
    expect(punchOut).toBeDisabled();
    // Status placeholder for the today panel.
    expect(screen.getByText(/Not clocked in/i)).toBeInTheDocument();
  });
});

describe('<Attendance /> — punch-in action', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notify.success.mockReset();
    notify.error.mockReset();
  });

  it('POSTs /api/attendance/clock-in and flips Punch Out to enabled after reload', async () => {
    let clockedIn = false;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/attendance/clock-in' && opts?.method === 'POST') {
        clockedIn = true;
        return Promise.resolve({ success: true });
      }
      if (url.startsWith('/api/attendance/me')) {
        return Promise.resolve(
          clockedIn
            ? [makeMyRow({ id: 99, date: `${todayKey}T00:00:00.000Z`, clockInAt: new Date().toISOString(), clockOutAt: null, totalMinutes: null, status: 'PRESENT' })]
            : []
        );
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance();

    const punchIn = await screen.findByRole('button', { name: /Punch In/i });
    await user.click(punchIn);

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/attendance/clock-in' && opts?.method === 'POST'
      );
      expect(postCall).toBeTruthy();
    });

    // After reload, Punch Out becomes enabled and the today row's status
    // 'PRESENT' renders in the today panel.
    await waitFor(() => {
      const punchOut = screen.getByRole('button', { name: /Punch Out/i });
      expect(punchOut).toBeEnabled();
    });
    expect(notify.success).toHaveBeenCalledWith('Clocked in');
  });
});

describe('<Attendance /> — post-clock-in state', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notify.success.mockReset();
    notify.error.mockReset();
  });

  it('shows Punch Out enabled and Punch In disabled when today has an open clock-in', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) {
        return Promise.resolve([
          makeMyRow({
            id: 200,
            date: `${todayKey}T00:00:00.000Z`,
            clockInAt: `${todayKey}T03:30:00.000Z`,
            clockOutAt: null,
            totalMinutes: null,
            status: 'PRESENT',
          }),
        ]);
      }
      return Promise.resolve(null);
    });

    renderAttendance();

    const punchOut = await screen.findByRole('button', { name: /Punch Out/i });
    const punchIn = await screen.findByRole('button', { name: /Punch In/i });
    expect(punchOut).toBeEnabled();
    expect(punchIn).toBeDisabled();
    // The today panel + the history table both surface the PRESENT
    // status text (today's row appears in both places). Pin via
    // getAllByText so the assertion accepts the duplication.
    expect(screen.getAllByText('PRESENT').length).toBeGreaterThanOrEqual(1);
  });
});

describe('<Attendance /> — punch-out action', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notify.success.mockReset();
    notify.error.mockReset();
  });

  it('POSTs /api/attendance/clock-out and renders total minutes after reload', async () => {
    let clockedOut = false;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/attendance/clock-out' && opts?.method === 'POST') {
        clockedOut = true;
        return Promise.resolve({ success: true, totalMinutes: 480 });
      }
      if (url.startsWith('/api/attendance/me')) {
        return Promise.resolve([
          makeMyRow({
            id: 300,
            date: `${todayKey}T00:00:00.000Z`,
            clockInAt: `${todayKey}T03:30:00.000Z`,
            clockOutAt: clockedOut ? `${todayKey}T11:30:00.000Z` : null,
            totalMinutes: clockedOut ? 480 : null,
            status: 'PRESENT',
          }),
        ]);
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance();

    const punchOut = await screen.findByRole('button', { name: /Punch Out/i });
    await user.click(punchOut);

    await waitFor(() => {
      const postCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/attendance/clock-out' && opts?.method === 'POST'
      );
      expect(postCall).toBeTruthy();
    });

    // After reload the total label "8h 0m" renders. Today's row shows
    // both in the today panel AND in the 30-day history row, so use
    // getAllByText.
    await waitFor(() => {
      expect(screen.getAllByText(/8h 0m/).length).toBeGreaterThanOrEqual(1);
    });
    expect(notify.success).toHaveBeenCalledWith('Clocked out');
  });
});

describe('<Attendance /> — 30-day history table', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notify.success.mockReset();
    notify.error.mockReset();
  });

  it('renders one <tr> per row returned from /api/attendance/me', async () => {
    const rows = [
      makeMyRow({ id: 1, date: '2026-04-30T00:00:00.000Z', status: 'PRESENT' }),
      makeMyRow({ id: 2, date: '2026-04-29T00:00:00.000Z', status: 'HALF_DAY' }),
      makeMyRow({ id: 3, date: '2026-04-28T00:00:00.000Z', status: 'LATE' }),
    ];
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve(rows);
      return Promise.resolve(null);
    });

    renderAttendance();

    await waitFor(() => expect(screen.getByText(/My attendance/i)).toBeInTheDocument());
    // The history table includes its core columns; wellness adds a correction action.
    expect(screen.getByRole('columnheader', { name: /^Date$/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /^Clock-in$/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /^Clock-out$/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /^Status$/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /^Source$/ })).toBeInTheDocument();
    // 3 data rows + 1 header row.
    const allRows = screen.getAllByRole('row');
    expect(allRows.length).toBe(1 + rows.length);
    // Each status badge appears.
    expect(screen.getByText('PRESENT')).toBeInTheDocument();
    expect(screen.getByText('HALF_DAY')).toBeInTheDocument();
    expect(screen.getByText('LATE')).toBeInTheDocument();
  });

  it('shows the empty-state message when /me returns []', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      return Promise.resolve(null);
    });

    renderAttendance();

    await waitFor(() =>
      expect(
        screen.getByText(/No attendance rows yet\. Clock in to get started\./i)
      ).toBeInTheDocument()
    );
    // The history <table> isn't rendered in the empty branch.
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('<Attendance /> — manager Staff section', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notify.success.mockReset();
    notify.error.mockReset();
  });

  it('does NOT render the manager section for role=USER', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve({});
      return Promise.resolve(null);
    });

    renderAttendance({ user: regularUser });

    await waitFor(() => expect(screen.getByText(/My attendance/i)).toBeInTheDocument());
    // The manager-only "All Staff — Selected Period" heading must not be present.
    expect(screen.queryByText(/All Staff — Selected Period/i)).not.toBeInTheDocument();
    // /summary must not have been called.
    const summaryCall = fetchApiMock.mock.calls.find(([u]) =>
      typeof u === 'string' && u.startsWith('/api/attendance/summary')
    );
    expect(summaryCall).toBeFalsy();
  });

  it('renders the Staff section for role=ADMIN, fetches /summary, and renders byUser rows', async () => {
    const summary = {
      present: 4,
      halfDay: 1,
      late: 2,
      absent: 0,
      totalMinutes: 1380,
      byUser: {
        7: { userId: 7, days: 1, minutes: 480 },
        8: { userId: 8, days: 1, minutes: 420 },
      },
    };
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve(summary);
      return Promise.resolve(null);
    });

    renderAttendance({ user: adminUser });

    fireEvent.click(screen.getByRole('tab', { name: /All Staff/i }));

    await waitFor(() =>
      expect(screen.getByText(/All Staff — Selected Period/i)).toBeInTheDocument()
    );

    // The manager snapshot defaults to a 30-day range ending today.
    await waitFor(() => {
      const summaryCall = fetchApiMock.mock.calls.find(([u]) =>
        typeof u === 'string' && u.startsWith('/api/attendance/summary?')
      );
      expect(summaryCall).toBeTruthy();
      const url = summaryCall[0];
      expect(url).toMatch(new RegExp(`from=${thirtyDaysAgoKey}`));
      expect(url).toMatch(new RegExp(`to=${new Date().toISOString().slice(0, 10)}`));
    });

    // Stat tiles render with the summary numbers.
    const teamPanel = document.getElementById('attendance-panel-team');
    expect(within(teamPanel).getByText(/^Present$/)).toBeInTheDocument();
    expect(within(teamPanel).getByText('4')).toBeInTheDocument();
    expect(within(teamPanel).getByText(/^Half-day$/)).toBeInTheDocument();
    expect(within(teamPanel).getByText('1380')).toBeInTheDocument();

    // byUser table has a row per entry. The component renders "User #<id>".
    expect(within(teamPanel).getByText('User #7')).toBeInTheDocument();
    expect(within(teamPanel).getByText('User #8')).toBeInTheDocument();
  });

  // #802 Zylu-Gap ATT-001 — pin the six-tile KPI grid layout.
  it('renders all Zylu-spec KPI tiles (Total, Absent, Present, Early, On-Time, Late, Half-day)', async () => {
    const summary = {
      present: 4,
      halfDay: 1,
      late: 2,
      absent: 3,
      totalMinutes: 1800,
      byUser: {},
      // backend doesn't currently emit early/onTime — tiles should default to 0
    };
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve(summary);
      return Promise.resolve(null);
    });

    renderAttendance({ user: adminUser });

    fireEvent.click(screen.getByRole('tab', { name: /All Staff/i }));

    // All six Zylu-spec tile labels must be present.
    const teamPanel = document.getElementById('attendance-panel-team');
    await waitFor(() => expect(within(teamPanel).getByText(/^Total$/)).toBeInTheDocument());
    expect(within(teamPanel).getByText(/^Absent$/)).toBeInTheDocument();
    expect(within(teamPanel).getByText(/^Present$/)).toBeInTheDocument();
    expect(within(teamPanel).getByText(/^Early$/)).toBeInTheDocument();
    expect(within(teamPanel).getByText(/^On-Time$/)).toBeInTheDocument();
    expect(within(teamPanel).getByText(/^Late$/)).toBeInTheDocument();
    expect(within(teamPanel).getByText(/^Half-day$/)).toBeInTheDocument();

    // Total = present + absent + late + halfDay = 4 + 3 + 2 + 1 = 10.
    // The byUser is empty here so the "Nobody clocked in today yet." message
    // shows; that exclusion is incidental to the KPI grid.
    expect(within(teamPanel).getByText('10')).toBeInTheDocument(); // Total
    // Absent (3) value renders.
    expect(within(teamPanel).getByText('3')).toBeInTheDocument();
    // Late (2) value renders.
    expect(within(teamPanel).getByText('2')).toBeInTheDocument();
  });

  it('opens a date-wise detail dialog with worked time and arrival/departure punch statuses', async () => {
    const summary = {
      byUser: {
        100: { userId: 100, name: 'Priya Sharma', email: 'priya@clinic.test', days: 1, minutes: 510 },
      },
    };
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve(summary);
      if (url.startsWith('/api/attendance/list')) {
        return Promise.resolve({
          count: 1,
          items: [{
            id: 45,
            date: '2026-12-01T00:00:00.000Z',
            clockInAt: '2026-12-01T03:20:00.000Z',
            clockOutAt: '2026-12-01T11:50:00.000Z',
            totalMinutes: 510,
            status: 'LATE',
            arrivalStatus: 'AFTER',
            departureStatus: 'EARLY',
            checkInRecordedVia: 'biometric',
            checkOutRecordedVia: 'manual',
          }],
        });
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance({ user: adminUser });
    await user.click(screen.getByRole('tab', { name: /All Staff/i }));
    await user.click(await screen.findByRole('button', { name: /View attendance details for Priya Sharma/i }));

    const dialog = await screen.findByRole('dialog', { name: /Attendance details/i });
    expect(within(dialog).getByText('8h 30m')).toBeInTheDocument();
    expect(within(dialog).getByText('Late')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Early logout').length).toBeGreaterThan(0);
    expect(fetchApiMock).toHaveBeenCalledWith(expect.stringMatching(
      /\/api\/attendance\/list\?.*userId=100/,
    ), { silent: true });

    await user.click(within(dialog).getByText('View events (2)'));
    expect(within(dialog).getByText('Late check-in')).toBeInTheDocument();
    expect(within(dialog).getByText('via biometric')).toBeInTheDocument();
    expect(within(dialog).queryByText('via manual')).not.toBeInTheDocument();
  });
});

// The manager export uses the detailed, date-filtered CSV/XLSX endpoint.
describe('<Attendance /> — detailed attendance exports', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notify.success.mockReset();
    notify.error.mockReset();
  });

  it('renders one export menu and a date-range filter for managers', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve({ byUser: {} });
      return Promise.resolve(null);
    });

    renderAttendance({ user: adminUser });
    fireEvent.click(screen.getByRole('tab', { name: /All Staff/i }));

    await waitFor(() => expect(screen.getByText(/All Staff — Selected Period/i)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Export attendance/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'CSV' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Excel (XLSX)' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Select attendance date range/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/Payroll CSV from date/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Payroll CSV to date/i)).not.toBeInTheDocument();
  });

  it('opens the two-month date-range calendar from the range button', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve({ byUser: {} });
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance({ user: adminUser });

    await user.click(screen.getByRole('tab', { name: /All Staff/i }));

    await user.click(await screen.findByRole('button', { name: /Select attendance date range/i }));
    expect(screen.getByRole('dialog', { name: /Select date range/i })).toBeInTheDocument();
    expect(screen.getByText('Select range')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save/i })).toBeInTheDocument();
  });

  it('does NOT show detailed exports to regular users', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      return Promise.resolve(null);
    });

    renderAttendance({ user: regularUser });

    await waitFor(() => expect(screen.getByText(/My Last 30 Days/i)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Export attendance/i })).not.toBeInTheDocument();
  });

  it.each(['csv', 'xlsx'])('downloads detailed %s attendance for the selected period', async (format) => {
    const createObjectURLSpy = vi.fn(() => 'blob:csv-mock');
    const revokeObjectURLSpy = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob(['attendance export'])),
    }));
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: createObjectURLSpy,
      revokeObjectURL: revokeObjectURLSpy,
    });

    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance({ user: adminUser });

    await user.click(screen.getByRole('tab', { name: /All Staff/i }));

    await user.click(await screen.findByRole('button', { name: /Export attendance/i }));
    const formatOption = format === 'csv' ? 'CSV' : 'Excel (XLSX)';
    await user.click(screen.getByRole('menuitem', { name: formatOption }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining(`/api/attendance/export?from=${thirtyDaysAgoKey}`),
        expect.objectContaining({ credentials: 'include' }),
      );
    });
    expect(global.fetch.mock.calls[0][0]).toContain(`&to=${new Date().toISOString().slice(0, 10)}&format=${format}`);
    expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer test-token');

    await waitFor(() => expect(createObjectURLSpy).toHaveBeenCalled());
    expect(notify.success).toHaveBeenCalledWith(`Attendance ${format.toUpperCase()} exported`);
  });
});

describe('<Attendance /> — error states', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notify.success.mockReset();
    notify.error.mockReset();
  });

  it('surfaces a 4xx error message from /clock-in via notify.error', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/attendance/clock-in' && opts?.method === 'POST') {
        // fetchApi's real error shape attaches `code`/`serverMessage`
        // directly on the thrown Error (see utils/api.js) — NOT
        // `err.body.error`, which never existed on this contract.
        const err = new Error('Bad request');
        err.code = 'CLOCK_IN_WINDOW_CLOSED';
        err.serverMessage = 'Clock-in window closed';
        return Promise.reject(err);
      }
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance();

    const punchIn = await screen.findByRole('button', { name: /Punch In/i });
    await user.click(punchIn);

    await waitFor(() => {
      expect(notify.error).toHaveBeenCalledWith('Clock-in window closed');
    });
    // Success notification must NOT fire on the rejected path.
    expect(notify.success).not.toHaveBeenCalledWith('Clocked in');
  });

  it('surfaces an "already clocked in" 409 contract verbatim via notify.error', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/attendance/clock-in' && opts?.method === 'POST') {
        const err = new Error('Conflict');
        err.status = 409;
        err.code = 'ALREADY_CLOCKED_IN';
        err.serverMessage = 'Already clocked in today';
        return Promise.reject(err);
      }
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance();

    const punchIn = await screen.findByRole('button', { name: /Punch In/i });
    await user.click(punchIn);

    await waitFor(() => {
      expect(notify.error).toHaveBeenCalledWith('Already clocked in today');
    });
  });

  it('falls back to a generic message when the rejection has no serverMessage', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/attendance/clock-in' && opts?.method === 'POST') {
        // No code/serverMessage attached (e.g. a network-level failure) —
        // geofenceErrorMessage() returns undefined, so the component's own
        // final fallback string is what should surface.
        return Promise.reject(new Error('network down'));
      }
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance();

    const punchIn = await screen.findByRole('button', { name: /Punch In/i });
    await user.click(punchIn);

    await waitFor(() => {
      expect(notify.error).toHaveBeenCalledWith('Clock-in failed. Please try again.');
    });
  });
});

describe('<Attendance /> — wellness regularisation', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    notify.success.mockReset();
    notify.error.mockReset();
    mockLocationPermission('granted');
  });

  it('opens the correction form from a row edit in a popup for wellness attendance only', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([makeMyRow()]);
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const { rerender } = renderAttendance();
    expect(screen.queryByRole('heading', { name: /Request Attendance Regularization/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Request correction$/i })).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Edit attendance for/ }));
    const dialog = await screen.findByRole('dialog', { name: /Request Attendance Regularization/i });
    expect(within(dialog).getByLabelText('Regularization date')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Requested Check In')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Requested Check Out')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /Close correction form/i }));
    expect(screen.queryByRole('dialog', { name: /Request Attendance Regularization/i })).not.toBeInTheDocument();

    rerender(
      <AuthContext.Provider value={{ user: regularUser, tenant: travelTenant }}>
        <MemoryRouter><Attendance /></MemoryRouter>
      </AuthContext.Provider>
    );
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Request Attendance Regularization/i })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Edit attendance for/ })).not.toBeInTheDocument();
  });

  it('opens a selected attendance row with its date and punch times prefilled', async () => {
    const date = '2026-04-01';
    const checkInAt = new Date(`${date}T09:00:00`).toISOString();
    const checkOutAt = new Date(`${date}T17:00:00`).toISOString();
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([
        makeMyRow({ id: 55, date: `${date}T00:00:00.000Z`, clockInAt: checkInAt, clockOutAt: checkOutAt }),
      ]);
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance();
    await user.click(await screen.findByRole('button', { name: /Edit attendance for/ }));

    const dialog = screen.getByRole('dialog', { name: /Request Attendance Regularization/i });
    expect(within(dialog).getByLabelText('Regularization date')).toHaveValue(date);
    expect(within(dialog).getByLabelText('Requested Check In')).toHaveValue(`${date}T09:00`);
    expect(within(dialog).getByLabelText('Requested Check Out')).toHaveValue(`${date}T17:00`);
  });

  it('submits the selected day, requested times and reason, then shows the pending request', async () => {
    let created = null;
    fetchApiMock.mockImplementation((url, options) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([makeMyRow()]);
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      if (url === '/api/attendance/regularization-requests' && options?.method === 'POST') {
        created = {
          id: 701,
          date: `${JSON.parse(options.body).date}T00:00:00.000Z`,
          requestedCheckInAt: `${JSON.parse(options.body).date}T03:30:00.000Z`,
          requestedCheckOutAt: `${JSON.parse(options.body).date}T11:30:00.000Z`,
          reason: 'Forgot to check out',
          status: 'PENDING',
        };
        return Promise.resolve(created);
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance();
    await user.click(await screen.findByRole('button', { name: /Edit attendance for/ }));
    const dialog = screen.getByRole('dialog', { name: /Request Attendance Regularization/i });
    const date = within(dialog).getByLabelText('Regularization date').value;
    fireEvent.change(within(dialog).getByLabelText('Requested Check In'), { target: { value: `${date}T09:00` } });
    fireEvent.change(within(dialog).getByLabelText('Requested Check Out'), { target: { value: `${date}T17:00` } });
    await user.type(within(dialog).getByLabelText('Regularization reason'), 'Forgot to check out');
    await user.click(within(dialog).getByRole('button', { name: /Submit Request/i }));

    await waitFor(() => expect(notify.success).toHaveBeenCalledWith('Attendance regularisation request submitted'));
    const postCall = fetchApiMock.mock.calls.find(([url, options]) => url === '/api/attendance/regularization-requests' && options?.method === 'POST');
    expect(JSON.parse(postCall[1].body)).toEqual({
      date,
      requestedCheckInAt: `${date}T09:00`,
      requestedCheckOutAt: `${date}T17:00`,
      reason: 'Forgot to check out',
    });
    expect(await screen.findByText('PENDING')).toBeInTheDocument();
    expect(screen.getByText('Forgot to check out')).toBeInTheDocument();
    expect(created).toBeTruthy();
  });

  it('lets admins review staff requests from the Attendance Regularisation tab', async () => {
    const pending = {
      id: 77,
      userId: 9,
      user: { id: 9, name: 'Clinic Staff', email: 'staff@wellness.demo' },
      date: '2026-11-25T00:00:00.000Z',
      requestedCheckInAt: '2026-11-25T03:30:00.000Z',
      requestedCheckOutAt: '2026-11-25T11:30:00.000Z',
      reason: 'Forgot to punch in',
      status: 'PENDING',
    };
    fetchApiMock.mockImplementation((url, options) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([makeMyRow()]);
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve({ byUser: {} });
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      if (url === '/api/attendance/regularization-requests?status=PENDING') return Promise.resolve([pending]);
      if (url === '/api/attendance/regularization-requests/77' && options?.method === 'PATCH') {
        return Promise.resolve({ request: { ...pending, status: 'APPROVED' }, attendance: { id: 501 } });
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance({ user: adminUser });
    const regularizationTab = screen.getByRole('tab', { name: /Attendance Regularisation/i });
    expect(regularizationTab).toBeInTheDocument();
    await user.click(regularizationTab);
    expect(await screen.findByText('Clinic Staff')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Attendance Regularization Requests/i })).toBeInTheDocument();
    const approveButton = screen.getByRole('button', { name: /Approve/i });
    expect(approveButton).toBeDisabled();
    expect(approveButton.parentElement).toHaveAttribute('data-icon-tip', 'Enter a decision reason to enable this action.');
    expect(approveButton.parentElement).toHaveAttribute('tabindex', '0');
    await user.hover(approveButton);
    const reviewedBeforeReason = fetchApiMock.mock.calls.some(([url, options]) => (
      url.endsWith('/regularization-requests/77') && options?.method === 'PATCH'
    ));
    expect(reviewedBeforeReason).toBe(false);
    await user.type(screen.getByRole('textbox', { name: /Decision reason for Clinic Staff/i }), 'Verified against the clinic register');
    expect(approveButton).toBeEnabled();
    expect(approveButton.parentElement).toHaveAttribute('data-icon-tip', 'Approve the correction and update the attendance record.');
    await user.click(approveButton);

    await waitFor(() => expect(notify.success).toHaveBeenCalledWith('Attendance request approved'));
    const patchCall = fetchApiMock.mock.calls.find(([url, options]) => url.endsWith('/regularization-requests/77') && options?.method === 'PATCH');
    expect(JSON.parse(patchCall[1].body)).toMatchObject({ decision: 'APPROVE', reviewNote: 'Verified against the clinic register' });
  });

  it('does not show team attendance or the approval inbox without an attendance manage grant', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([makeMyRow()]);
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve({ byUser: {} });
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    renderAttendance({ user: {
      ...adminUser, role: 'MANAGER', isOwner: false,
      permissions: ['attendance.read', 'reports.read'],
    } });
    expect(screen.queryByRole('tab', { name: /Attendance Regularisation/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /All Staff/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Attendance Regularization Requests/i })).not.toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/attendance/regularization-requests?status=PENDING')).toBe(false);
  });
});

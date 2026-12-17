/**
 * Attendance page coverage for personal actions, the permissioned staff list,
 * search, attendance details, and regularization review.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const { fetchApiMock, notify } = vi.hoisted(() => ({
  fetchApiMock: vi.fn(),
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    confirm: vi.fn(() => Promise.resolve(true)),
    prompt: vi.fn(() => Promise.resolve('')),
  },
}));

vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

vi.mock('../utils/notify', () => ({
  useNotify: () => notify,
}));

import Attendance from '../pages/wellness/Attendance';
import { AuthContext } from '../App';

const todayKey = new Date().toISOString().slice(0, 10);
const regularUser = {
  id: 7,
  userId: 7,
  name: 'Sandeep Bose',
  email: 'sandeep@enhancedwellness.in',
  role: 'USER',
  wellnessRole: 'professional',
  permissions: ['wellness_attendance.read', 'wellness_attendance.write'],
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

function makeMyRow(overrides = {}) {
  return {
    id: 1,
    date: '2026-12-08T00:00:00.000Z',
    clockInAt: '2026-12-08T09:00:00.000Z',
    clockOutAt: '2026-12-08T17:00:00.000Z',
    totalMinutes: 480,
    status: 'PRESENT',
    source: 'manual',
    ...overrides,
  };
}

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
    </AuthContext.Provider>,
  );
}

function setEmptyAttendanceResponses() {
  fetchApiMock.mockImplementation((url) => {
    if (url === '/api/attendance/context') {
      return Promise.resolve({ geofence: { enabled: false }, attendanceTimezone: 'UTC', attendanceDate: todayKey });
    }
    if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
    if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
    if (url.startsWith('/api/attendance/summary')) return Promise.resolve({ byUser: {} });
    return Promise.resolve(null);
  });
}

beforeEach(() => {
  fetchApiMock.mockReset();
  notify.success.mockReset();
  notify.error.mockReset();
  notify.info.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('<Attendance /> personal tab', () => {
  it('opens My attendance by default when the user has access to every tab', async () => {
    setEmptyAttendanceResponses();
    renderAttendance({ user: adminUser });

    expect(await screen.findByRole('tab', { name: /My attendance/i })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: /My Attendance Overview/i })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /All Staff — Selected Period/i })).not.toBeInTheDocument();
  });

  it('shows personal history and punch controls to a My Attendance user', async () => {
    setEmptyAttendanceResponses();
    renderAttendance();

    expect(await screen.findByRole('tab', { name: /My attendance/i })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Punch In/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Punch Out/i })).toBeDisabled();
    expect(screen.queryByRole('tab', { name: /All Staff/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Attendance Regularisation/i })).not.toBeInTheDocument();
  });

  it('posts a punch-in action and reloads the personal attendance row', async () => {
    let clockedIn = false;
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/attendance/context') {
        return Promise.resolve({ geofence: { enabled: false }, attendanceTimezone: 'UTC', attendanceDate: todayKey });
      }
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      if (url === '/api/attendance/clock-in' && options?.method === 'POST') {
        clockedIn = true;
        return Promise.resolve({ success: true });
      }
      if (url.startsWith('/api/attendance/me')) {
        return Promise.resolve(clockedIn
          ? [makeMyRow({ date: `${todayKey}T00:00:00.000Z`, clockInAt: new Date().toISOString(), clockOutAt: null, totalMinutes: null })]
          : []);
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance();
    await user.click(await screen.findByRole('button', { name: /Punch In/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/attendance/clock-in',
      expect.objectContaining({ method: 'POST' }),
    ));
    expect(await screen.findByRole('button', { name: /Punch Out/i })).toBeEnabled();
    expect(notify.success).toHaveBeenCalledWith('Clocked in');
  });

  it('keeps punching and correction actions hidden for read-only My Attendance access', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([makeMyRow()]);
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    renderAttendance({ user: { ...regularUser, permissions: ['wellness_attendance.read'] } });
    expect(await screen.findByRole('heading', { name: /Attendance History/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Punch In|Punch Out/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit attendance/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /^Action$/i })).not.toBeInTheDocument();
  });

  it('allows a staff member to request a correction from their attendance row', async () => {
    const row = makeMyRow();
    const created = {
      id: 92,
      date: row.date,
      requestedCheckInAt: row.clockInAt,
      requestedCheckOutAt: row.clockOutAt,
      reason: 'Missed clock out',
      status: 'PENDING',
    };
    fetchApiMock.mockImplementation((url, options) => {
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([row]);
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      if (url === '/api/attendance/regularization-requests' && options?.method === 'POST') return Promise.resolve(created);
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance();
    await user.click(await screen.findByRole('button', { name: /Edit attendance/i }));
    const dialog = screen.getByRole('dialog', { name: /Request Attendance Regularization/i });
    await user.type(within(dialog).getByLabelText('Regularization reason'), 'Missed clock out');
    await user.click(within(dialog).getByRole('button', { name: /Submit Request/i }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/attendance/regularization-requests',
      expect.objectContaining({ method: 'POST' }),
    ));
    expect(notify.success).toHaveBeenCalledWith('Attendance regularisation request submitted');
  });
});

describe('<Attendance /> All Staff tab', () => {
  const staffSummary = {
    byUser: {
      100: { userId: 100, name: 'Priya Sharma', email: 'priya@clinic.test', days: 2, minutes: 960 },
      101: { userId: 101, name: 'Ravi Kumar', email: 'ravi@clinic.test', days: 1, minutes: 480 },
    },
  };

  it('shows only the staff roster and search while All Staff is selected', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve(staffSummary);
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    renderAttendance({ user: adminUser });
    const teamPanel = document.getElementById('attendance-panel-team');
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: /All Staff/i }));
    expect(await within(teamPanel).findByText('Priya Sharma')).toBeInTheDocument();
    expect(within(teamPanel).getByText('Ravi Kumar')).toBeInTheDocument();
    expect(within(teamPanel).getByRole('searchbox', { name: /Search staff/i })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Working Summary/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Today, /i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Punch In|Punch Out/i })).not.toBeInTheDocument();
    expect(within(teamPanel).queryByText(/^Present$/)).not.toBeInTheDocument();
  });

  it('filters the roster by name or email and displays a no-match state', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve(staffSummary);
      if (url.startsWith('/api/attendance/me')) return Promise.resolve([]);
      if (url === '/api/attendance/regularization-requests/me') return Promise.resolve([]);
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance({ user: adminUser });
    await user.click(screen.getByRole('tab', { name: /All Staff/i }));
    const teamPanel = document.getElementById('attendance-panel-team');
    const search = within(teamPanel).getByRole('searchbox', { name: /Search staff/i });
    await user.type(search, 'priya@clinic.test');
    expect(within(teamPanel).getByText('Priya Sharma')).toBeInTheDocument();
    expect(within(teamPanel).queryByText('Ravi Kumar')).not.toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'nobody');
    expect(within(teamPanel).getByText(/No staff match your search/i)).toBeInTheDocument();
  });

  it('shows only All Staff when only that tab permission is granted', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve(staffSummary);
      return Promise.resolve(null);
    });

    renderAttendance({ user: { ...regularUser, permissions: ['wellness_attendance_dashboard.read'] } });
    expect(await screen.findByRole('tab', { name: /All Staff/i })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /My attendance/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Punch In|Punch Out/i })).not.toBeInTheDocument();
  });

  it('keeps the date range Save action visibly styled and enabled in the team view', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve(staffSummary);
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance({ user: adminUser });
    await user.click(screen.getByRole('tab', { name: /All Staff/i }));
    await user.click(await screen.findByRole('button', { name: /Select attendance date range/i }));

    const dialog = await screen.findByRole('dialog', { name: /Select date range/i });
    const save = within(dialog).getByRole('button', { name: 'Save' });
    expect(save).toBeEnabled();
    expect(save).toHaveClass('date-range-modal-save');
  });

  it('opens a date-wise attendance detail dialog for a staff member', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve({
        byUser: { 100: staffSummary.byUser[100] },
      });
      if (url.startsWith('/api/attendance/list')) return Promise.resolve({
        count: 1,
        items: [makeMyRow({ id: 45, status: 'LATE', totalMinutes: 510 })],
      });
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance({ user: adminUser });
    await user.click(screen.getByRole('tab', { name: /All Staff/i }));
    await user.click(await screen.findByRole('button', { name: /View attendance details for Priya Sharma/i }));
    const dialog = await screen.findByRole('dialog', { name: /Attendance details/i });
    expect(within(dialog).getByText('Priya Sharma')).toBeInTheDocument();
    expect(within(dialog).getByRole('columnheader', { name: /^Worked$/i })).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/attendance\/list\?.*userId=100/), { silent: true });
  });
});

describe('<Attendance /> Regularisation tab', () => {
  const pendingRequest = {
    id: 77,
    userId: 9,
    user: { id: 9, name: 'Clinic Staff', email: 'staff@wellness.demo' },
    date: '2026-11-25T00:00:00.000Z',
    requestedCheckInAt: '2026-11-25T03:30:00.000Z',
    requestedCheckOutAt: '2026-11-25T11:30:00.000Z',
    reason: 'Forgot to punch in',
    status: 'PENDING',
  };

  it('lets an admin review requests and keeps decisions disabled until a reason is entered', async () => {
    fetchApiMock.mockImplementation((url, options) => {
      if (url.startsWith('/api/attendance/summary')) return Promise.resolve({ byUser: {} });
      if (url === '/api/attendance/regularization-requests?status=PENDING') return Promise.resolve([pendingRequest]);
      if (url.endsWith('/regularization-requests/77') && options?.method === 'PATCH') {
        return Promise.resolve({ request: { ...pendingRequest, status: 'APPROVED' } });
      }
      return Promise.resolve(null);
    });

    const user = userEvent.setup();
    renderAttendance({ user: adminUser });
    await user.click(screen.getByRole('tab', { name: /Attendance Regularisation/i }));
    expect(await screen.findByText('Clinic Staff')).toBeInTheDocument();
    const approve = screen.getByRole('button', { name: /Approve/i });
    expect(approve).toBeDisabled();
    await user.type(screen.getByRole('textbox', { name: /Decision reason for Clinic Staff/i }), 'Verified');
    await user.click(approve);

    await waitFor(() => expect(notify.success).toHaveBeenCalledWith('Attendance request approved'));
  });

  it('shows the review tab read-only without the manage permission', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/attendance/regularization-requests?status=PENDING') return Promise.resolve([pendingRequest]);
      return Promise.resolve(null);
    });

    const user = { ...regularUser, permissions: ['wellness_attendance_regularization.read'] };
    const actor = userEvent.setup();
    renderAttendance({ user });
    await actor.click(screen.getByRole('tab', { name: /Attendance Regularisation/i }));
    expect(await screen.findByText('Clinic Staff')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reject/i })).not.toBeInTheDocument();
  });

  it('does not grant All Staff or review access through the generic Reports permission', async () => {
    setEmptyAttendanceResponses();
    renderAttendance({ user: {
      ...regularUser,
      role: 'MANAGER',
      permissions: ['wellness_attendance.read', 'reports.read'],
    } });

    expect(await screen.findByRole('tab', { name: /My attendance/i })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /All Staff/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Attendance Regularisation/i })).not.toBeInTheDocument();
  });
});

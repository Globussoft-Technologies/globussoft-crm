// Wave 2 Agent JJ — Staff Attendance page (Google Doc audit, 8 May 2026).
//
// Layout:
//   - Today's punch card and working summary share the top row.
//   - Personal history and the manager-only team summary use separate tabs.
//   - Plain users only see their own attendance view.
//
// Uses /api/attendance/* endpoints. Dual-vertical (works under both wellness
// and generic verticals); the route is mounted at /wellness/attendance for
// the wellness sidebar but the page itself doesn't gate on tenant.vertical.
import { useEffect, useState, useContext, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Clock, LogIn, LogOut, Calendar, Users, Upload, ClipboardCheck, Check, X, Pencil, Eye, ChevronDown, Search } from 'lucide-react';
import { fetchApi, getAuthToken } from '../../utils/api';
import { useNotify } from '../../utils/notify';
import { AuthContext } from '../../App';
import { usePermissions } from '../../hooks/usePermissions';
import { DateRangeFilter, DateRangeModal, resolveDateRangeYmd } from '../../components/wellness/DateRangeFilter';
import TopScrollSync from '../../components/TopScrollSync';
import IconTooltipScope from '../../components/ui/IconTooltipScope';
import './Attendance.css';

// Wraps navigator.geolocation.getCurrentPosition in a promise. Resolves to
// null (never rejects) when geolocation is unsupported, denied, or times
// out — the backend's geofence check already fails open with LOCATION_REQUIRED
// when no coords are sent, so the punch flow degrades gracefully either way.
function getCurrentCoords() {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) {
      resolve(null);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
      }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  });
}

function fmtDate(s) {
  if (!s) return '—';
  // Attendance.date is stored as a UTC-anchored calendar day; render that
  // calendar day without shifting it for the browser's timezone.
  return new Date(`${String(s).slice(0, 10)}T00:00:00`).toLocaleDateString();
}

function fmtTime(s, timezone) {
  if (!s) return '—';
  const date = new Date(s);
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      ...(timezone ? { timeZone: timezone } : {}),
    }).format(date);
  } catch {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
}

function fmtMinutes(m) {
  if (m === null || m === undefined) return '—';
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${h}h ${mm}m`;
}

function localDateKey(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function toAttendanceDateTimeLocal(value, timezone) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en', {
      ...(timezone ? { timeZone: timezone } : {}),
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
  } catch {
    return date.toISOString().slice(0, 16);
  }
}

function formatDateRangeLabel(from, to) {
  const format = (value) => new Date(`${value}T00:00:00`).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return `${format(from)} – ${format(to)}`;
}

function attendanceStatusLabel(status) {
  const labels = {
    AFTER: 'Late',
    ON_TIME: 'On time',
    EARLY: 'Early',
    LATE: 'Late',
    PRESENT: 'Present',
    HALF_DAY: 'Half-day',
    ABSENT: 'Absent',
    HOLIDAY: 'Holiday',
  };
  return labels[status] || (status ? String(status).replaceAll('_', ' ').toLowerCase() : '—');
}

function attendanceArrivalLabel(status) {
  if (status === 'AFTER') return 'Late arrival';
  if (status === 'EARLY') return 'Early arrival';
  if (status === 'ON_TIME') return 'On time';
  return '—';
}

function attendanceDepartureLabel(status) {
  if (status === 'EARLY') return 'Early logout';
  if (status === 'LATE') return 'Late logout';
  if (status === 'ON_TIME') return 'On time';
  return '—';
}

function attendancePunctualityClass(status) {
  if (status === 'AFTER' || status === 'LATE') return 'late';
  if (status === 'EARLY') return 'early';
  if (status === 'ON_TIME') return 'present';
  return 'unknown';
}

function attendanceWorkedMinutes(row) {
  if (row.totalMinutes !== null && row.totalMinutes !== undefined) return Number(row.totalMinutes) || 0;
  if (!row.clockInAt || !row.clockOutAt) return null;
  const minutes = Math.floor((new Date(row.clockOutAt).getTime() - new Date(row.clockInAt).getTime()) / 60000);
  return Number.isFinite(minutes) ? Math.max(0, minutes) : null;
}

function attendancePunchEvents(row) {
  const events = [];
  if (row.clockInAt) {
    const arrival = row.arrivalStatus === 'AFTER' ? 'Late check-in'
      : row.arrivalStatus === 'EARLY' ? 'Early check-in'
        : 'Check-in';
    events.push({
      label: arrival,
      at: row.clockInAt,
      source: row.checkInRecordedVia || row.source || 'manual',
    });
  }
  if (row.clockOutAt) {
    const departure = row.departureStatus === 'EARLY' ? 'Early logout'
      : row.departureStatus === 'LATE' ? 'Late logout'
        : 'Check-out';
    events.push({
      label: departure,
      at: row.clockOutAt,
      source: row.checkOutRecordedVia || row.source || 'manual',
    });
  }
  return events;
}

// Turns the backend's geofence error codes (see lib/attendanceGeofence.js)
// into a friendlier message. fetchApi (utils/api.js) attaches `code` and
// `serverMessage` directly on the thrown Error — NOT `e.body.code` /
// `e.body.error`, which don't exist on this error shape (a prior version of
// this helper read those and silently always fell through to the generic
// fallback, because e.body was always undefined).
//
// For OUTSIDE_RADIUS and ACCURACY_TOO_LOW specifically, the SERVER's message
// is already the best copy — lib/attendanceGeofence.js builds it with the
// actual clinic name, live distance, and required radius baked in (e.g.
// "You're 3400m from Ranchi — outside the allowed range. Move closer and
// try again."). Don't replace that with a generic string; only LOCATION_REQUIRED
// needs frontend-authored copy, since the server's version of that message
// doesn't mention the browser-permission angle.
function geofenceErrorMessage(e) {
  const code = e && e.code;
  const serverMsg = e && e.serverMessage;
  if (code === 'LOCATION_REQUIRED') {
    return 'Location access is required to clock in/out here. Please allow location access in your browser and try again.';
  }
  return serverMsg;
}

function statusClass(s) {
  switch (s) {
    case 'PRESENT': return { color: '#0a9050', bg: '#e7f6ed' };
    case 'HALF_DAY': return { color: '#a36b00', bg: '#fff5dc' };
    case 'LATE': return { color: '#a01a1a', bg: '#fde7e7' };
    case 'ABSENT': return { color: '#666', bg: '#eee' };
    case 'HOLIDAY': return { color: '#1a4ea0', bg: '#e7eefd' };
    default: return { color: '#444', bg: '#eee' };
  }
}

export default function Attendance() {
  const notify = useNotify();
  const { user, tenant } = useContext(AuthContext) || {};
  const {
    isReady: permissionsReady,
    isOwner,
    permissions = [],
  } = usePermissions();
  const isWellnessTenant = tenant?.vertical === 'wellness';
  const hasExactOrLegacyPermission = (module, action, legacy = []) => (
    isOwner
    || permissions.includes(`${module}.${action}`)
    || legacy.some((permission) => permissions.includes(permission))
    || (permissions.includes('*') && (
      String(user?.role || '').toUpperCase() === 'ADMIN'
      || (
        String(user?.role || '').toUpperCase() === 'MANAGER'
        && ((module === 'wellness_attendance' && ['read', 'write'].includes(action))
          || (module === 'wellness_attendance_dashboard' && action === 'read'))
      )
    ))
  );
  const canSeeMyAttendance = permissionsReady && (
    !isWellnessTenant
      ? true
      : hasExactOrLegacyPermission('wellness_attendance', 'read', ['attendance.read', 'attendance.manage'])
  );
  const canPunch = permissionsReady && (
    !isWellnessTenant
      ? true
      : hasExactOrLegacyPermission('wellness_attendance', 'write', ['attendance.write', 'attendance.manage'])
  );
  const canRequestCorrection = isWellnessTenant && permissionsReady && (
    hasExactOrLegacyPermission('wellness_attendance', 'write', ['attendance.write', 'attendance.manage'])
  );
  const canSeeTeamAttendance = permissionsReady && (
    isWellnessTenant
      ? hasExactOrLegacyPermission('wellness_attendance_dashboard', 'read', ['attendance.manage'])
      : user?.role === 'ADMIN' || user?.role === 'MANAGER'
  );
  const canSeeRegularization = isWellnessTenant && permissionsReady && (
    hasExactOrLegacyPermission('wellness_attendance_regularization', 'read', ['attendance.manage'])
  );
  const canManageRegularization = isWellnessTenant && permissionsReady && (
    hasExactOrLegacyPermission('wellness_attendance_regularization', 'manage', ['attendance.manage'])
  );
  const availableViews = [
    ...(canSeeTeamAttendance ? ['team'] : []),
    ...(canSeeMyAttendance ? ['mine'] : []),
    ...(canSeeRegularization ? ['regularization'] : []),
  ];
  const [attendanceView, setAttendanceView] = useState('mine');
  const activeAttendanceView = availableViews.includes(attendanceView)
    ? attendanceView
    : (availableViews[0] || null);
  const showAttendanceTabs = availableViews.length > 0;

  const [history, setHistory] = useState([]);
  const [regularizationRequests, setRegularizationRequests] = useState([]);
  const [regularizationLoading, setRegularizationLoading] = useState(false);
  const [regularizationBusy, setRegularizationBusy] = useState(false);
  const [regularizationOpen, setRegularizationOpen] = useState(false);
  const [regularizationForm, setRegularizationForm] = useState({
    date: localDateKey(),
    reason: '',
    requestedCheckInAt: '',
    requestedCheckOutAt: '',
  });
  const [attendanceTimezone, setAttendanceTimezone] = useState('');
  const [attendanceToday, setAttendanceToday] = useState(localDateKey());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [geofenceLoading, setGeofenceLoading] = useState(isWellnessTenant && canPunch);
  const [geofenceEnabled, setGeofenceEnabled] = useState(false);
  const [locationPermission, setLocationPermission] = useState('unknown');
  const [permissionLoading, setPermissionLoading] = useState(false);
  // Attendance requires a window — opt out of "All time" and default to last30
  // (matches the prior 30-day default).
  const [dateFilter, setDateFilter] = useState({ preset: 'last30', start: '', end: '' });
  const [from, to] = resolveDateRangeYmd(dateFilter);

  // Today's row (clockInAt/clockOutAt) — derived from history's first row.
  const todayKey = attendanceToday;
  const todayRow = history.find((r) => (r.date || '').slice(0, 10) === todayKey) || null;
  const isClockedIn = todayRow && todayRow.clockInAt && !todayRow.clockOutAt;
  const isClockedOut = todayRow && todayRow.clockOutAt;
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const thisMonthHistory = history.filter((r) => String(r.date || '').slice(0, 7) === currentMonth);
  const getMinutesTotal = (rows) => rows.reduce((sum, row) => sum + (Number(row.totalMinutes) || 0), 0);
  const visibleMinutes = getMinutesTotal(history);
  const monthMinutes = getMinutesTotal(thisMonthHistory);
  const attendanceDays = new Set(history.map((r) => String(r.date || '').slice(0, 10)).filter(Boolean)).size;
  const averageMinutes = attendanceDays ? Math.round(visibleMinutes / attendanceDays) : 0;
  const countStatus = (statuses) => history.filter((r) => statuses.includes(String(r.status || '').toUpperCase())).length;

  const load = useCallback(() => {
    if (!from || !to || !canSeeMyAttendance) return;
    setLoading(true);
    fetchApi(`/api/attendance/me?from=${from}&to=${to}`)
      .then((rows) => setHistory(Array.isArray(rows) ? rows : []))
      .catch(() => setHistory([]))
      .finally(() => setLoading(false));
  }, [from, to, canSeeMyAttendance]);
  useEffect(load, [load]);

  useEffect(() => {
    if (!isWellnessTenant || !canSeeMyAttendance) return undefined;
    let active = true;
    setRegularizationLoading(true);
    fetchApi('/api/attendance/regularization-requests/me')
      .then((rows) => {
        if (active) setRegularizationRequests(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (active) setRegularizationRequests([]);
      })
      .finally(() => {
        if (active) setRegularizationLoading(false);
      });
    return () => { active = false; };
  }, [isWellnessTenant, canSeeMyAttendance]);

  useEffect(() => {
    if (!isWellnessTenant || !canPunch) {
      setGeofenceEnabled(false);
      setGeofenceLoading(false);
      return undefined;
    }

    let active = true;
    setGeofenceLoading(true);
    fetchApi('/api/attendance/context')
      .then((data) => {
        if (!active) return;
        setGeofenceEnabled(Boolean(data?.geofence?.enabled));
        if (data?.attendanceTimezone) setAttendanceTimezone(data.attendanceTimezone);
        if (data?.attendanceDate) {
          setAttendanceToday(data.attendanceDate);
          setRegularizationForm((current) => ({ ...current, date: data.attendanceDate }));
        }
      })
      .catch(() => {
        if (active) setGeofenceEnabled(false);
      })
      .finally(() => {
        if (active) setGeofenceLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isWellnessTenant, canPunch]);

  useEffect(() => {
    if (!isWellnessTenant || !canPunch || !geofenceEnabled) {
      setLocationPermission('unknown');
      setPermissionLoading(false);
      return undefined;
    }
    if (!('geolocation' in navigator)) {
      setLocationPermission('unsupported');
      setPermissionLoading(false);
      return undefined;
    }
    if (!navigator.permissions?.query) {
      setLocationPermission('unknown');
      setPermissionLoading(false);
      return undefined;
    }

    let active = true;
    let permissionStatusRef = null;
    setPermissionLoading(true);
    const syncPermission = () => {
      if (active && permissionStatusRef) {
        setLocationPermission(permissionStatusRef.state || 'unknown');
        setPermissionLoading(false);
      }
    };

    navigator.permissions.query({ name: 'geolocation' })
      .then((permissionStatus) => {
        if (!active) return;
        permissionStatusRef = permissionStatus;
        syncPermission();
        permissionStatus.onchange = syncPermission;
      })
      .catch(() => {
        if (active) {
          setLocationPermission('unknown');
          setPermissionLoading(false);
        }
      });

    return () => {
      active = false;
      if (permissionStatusRef) permissionStatusRef.onchange = null;
    };
  }, [isWellnessTenant, canPunch, geofenceEnabled]);

  const showLocationStatus = isWellnessTenant && canPunch && (geofenceLoading || (geofenceEnabled && permissionLoading));
  const locationDenied = geofenceEnabled && locationPermission === 'denied';
  const showLocationWarning = geofenceEnabled && (locationPermission === 'denied' || locationPermission === 'prompt');

  const onClockIn = async () => {
    setBusy(true);
    try {
      const coords = await getCurrentCoords();
      // silent: true — fetchApi's default auto-toast would show the raw
      // server error alongside our friendlier geofenceErrorMessage below,
      // stacking two red banners for one failure. We handle the toast
      // ourselves here so there's exactly one.
      await fetchApi('/api/attendance/clock-in', { method: 'POST', body: JSON.stringify(coords || {}), silent: true });
      notify.success('Clocked in');
      load();
    } catch (e) {
      notify.error(geofenceErrorMessage(e) || 'Clock-in failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const onClockOut = async () => {
    setBusy(true);
    try {
      const coords = await getCurrentCoords();
      await fetchApi('/api/attendance/clock-out', { method: 'POST', body: JSON.stringify(coords || {}), silent: true });
      notify.success('Clocked out');
      load();
    } catch (e) {
      notify.error(geofenceErrorMessage(e) || 'Clock-out failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const openRegularization = (row = null) => {
    const date = row?.date ? String(row.date).slice(0, 10) : todayKey;
    setRegularizationForm({
      date,
      reason: '',
      requestedCheckInAt: toAttendanceDateTimeLocal(row?.clockInAt, attendanceTimezone),
      requestedCheckOutAt: toAttendanceDateTimeLocal(row?.clockOutAt, attendanceTimezone),
    });
    setRegularizationOpen(true);
  };

  useEffect(() => {
    if (!regularizationOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setRegularizationOpen(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [regularizationOpen]);

  const onSubmitRegularization = async (event) => {
    event.preventDefault();
    setRegularizationBusy(true);
    try {
      const created = await fetchApi('/api/attendance/regularization-requests', {
        method: 'POST',
        body: JSON.stringify(regularizationForm),
        silent: true,
      });
      setRegularizationRequests((current) => [created, ...current].slice(0, 50));
      setRegularizationOpen(false);
      notify.success('Attendance regularisation request submitted');
    } catch (e) {
      notify.error(e?.serverMessage || 'Could not submit the regularisation request. Please try again.');
    } finally {
      setRegularizationBusy(false);
    }
  };

  return (
    <div className="wellness-attendance-page">
      <header className="attendance-page-header">
        <div>
          <h1><Clock size={27} aria-hidden="true" /> Attendance</h1>
          <p>Track attendance, working hours and team records.</p>
        </div>
        <div className="attendance-page-date">
          <Calendar size={16} aria-hidden="true" />
          Today, {now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', ...(attendanceTimezone ? { timeZone: attendanceTimezone } : {}) })} ({now.toLocaleDateString(undefined, { weekday: 'short', ...(attendanceTimezone ? { timeZone: attendanceTimezone } : {}) })})
        </div>
      </header>

      {showAttendanceTabs && (
        <div className="attendance-view-tabs" role="tablist" aria-label="Attendance views">
          {canSeeMyAttendance && (
            <button id="attendance-tab-mine" type="button" role="tab" aria-selected={activeAttendanceView === 'mine'} aria-controls="attendance-panel-mine" onClick={() => setAttendanceView('mine')}>
              <Calendar size={16} aria-hidden="true" /> My attendance
            </button>
          )}
          {canSeeTeamAttendance && (
            <button id="attendance-tab-team" type="button" role="tab" aria-selected={activeAttendanceView === 'team'} aria-controls="attendance-panel-team" onClick={() => setAttendanceView('team')}>
              <Users size={16} aria-hidden="true" /> All Staff
            </button>
          )}
          {canSeeRegularization && (
            <button id="attendance-tab-regularization" type="button" role="tab" aria-selected={activeAttendanceView === 'regularization'} aria-controls="attendance-panel-regularization" onClick={() => setAttendanceView('regularization')}>
              <ClipboardCheck size={16} aria-hidden="true" /> Attendance Regularisation
            </button>
          )}
        </div>
      )}

      {activeAttendanceView === 'mine' && canSeeMyAttendance && (
      <div className="attendance-overview-grid">
      {/* Today's punch card */}
      <section className="attendance-today-card" aria-labelledby="attendance-today-title">
        <div className="attendance-today-heading">
          <div>
            <h2 id="attendance-today-title">Today, {now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', ...(attendanceTimezone ? { timeZone: attendanceTimezone } : {}) })}</h2>
          </div>
          <span className={`attendance-shift-status${isClockedIn ? ' is-active' : isClockedOut ? ' is-complete' : ''}`}>
            {isClockedIn ? 'Clocked in' : isClockedOut ? 'Clocked out' : 'Not clocked in'}
          </span>
        </div>

        <div className="attendance-today-metrics">
          <div className="attendance-today-metric">
            <span>Clock-in</span>
            <strong>{fmtTime(todayRow?.clockInAt, attendanceTimezone)}</strong>
          </div>
          <div className="attendance-today-metric">
            <span>Clock-out</span>
            <strong>{fmtTime(todayRow?.clockOutAt, attendanceTimezone)}</strong>
          </div>
          <div className="attendance-today-metric">
            <span>Total hours</span>
            <strong>{fmtMinutes(todayRow?.totalMinutes)}</strong>
          </div>
        </div>

        <div className="attendance-today-footer">
          {showLocationStatus && (
            <div className="attendance-location-note">Checking attendance location requirements...</div>
          )}
          {showLocationWarning && (
            <div
              role="alert"
              className={`attendance-location-warning${locationDenied ? ' is-denied' : ''}`}
            >
              {locationDenied ? (
                <>
                  <div>Location access is turned off. Enable location permission to mark attendance for wellness geofencing.</div>
                  <div className="attendance-location-help">To re-enable it, open your browser or device site settings and turn Location back on for this app.</div>
                </>
              ) : 'Location access will be requested when you mark attendance. Please allow it so wellness geofencing can verify your location.'}
            </div>
          )}
          {canPunch && (
            <div className="attendance-punch-actions">
              <button
                type="button"
                className="attendance-punch-in"
                onClick={onClockIn}
                disabled={busy || isClockedIn || isClockedOut || locationDenied}
                aria-label="Punch In"
              >
                <LogIn size={17} aria-hidden /> Punch In
              </button>
              <button
                type="button"
                className="attendance-punch-out"
                onClick={onClockOut}
                disabled={busy || !isClockedIn || locationDenied}
                aria-label="Punch Out"
              >
                <LogOut size={17} aria-hidden /> Punch Out
              </button>
            </div>
          )}
        </div>
      </section>

      <section className="attendance-working-summary" aria-labelledby="attendance-working-summary-title">
        <h2 id="attendance-working-summary-title">Working Summary</h2>
        <dl>
          <div><dt>{dateFilter.preset === 'last30' ? `This Month (${now.toLocaleDateString(undefined, { month: 'short' })})` : 'This Month (selected period)'}</dt><dd>{fmtMinutes(monthMinutes)}</dd></div>
          <div><dt>{dateFilter.preset === 'last30' ? 'Last 30 Days' : 'Selected Period'}</dt><dd>{fmtMinutes(visibleMinutes)}</dd></div>
          <div><dt>Average per Day</dt><dd>{fmtMinutes(averageMinutes)}</dd></div>
        </dl>
      </section>
      </div>
      )}

      {canSeeMyAttendance && <section
        id="attendance-panel-mine"
        className="attendance-tab-panel"
        role={showAttendanceTabs ? 'tabpanel' : undefined}
        aria-labelledby={showAttendanceTabs ? 'attendance-tab-mine' : undefined}
        hidden={activeAttendanceView !== 'mine'}
      >
        <section className="attendance-panel attendance-personal-overview">
          <div className="attendance-panel-header">
            <h2>My Attendance Overview</h2>
            <DateRangeFilter value={dateFilter} onChange={setDateFilter} label={null} includeAllOption={false} />
          </div>
          <div className="attendance-personal-stats">
            <div><strong>{countStatus(['PRESENT'])}</strong><span>Present</span></div>
            <div><strong>{countStatus(['ABSENT'])}</strong><span>Absent</span></div>
            <div><strong>{countStatus(['LATE'])}</strong><span>Late</span></div>
            <div><strong>{countStatus(['HALF_DAY'])}</strong><span>Half-day</span></div>
            <div><strong>{countStatus(['EARLY'])}</strong><span>Early</span></div>
            <div><strong>{visibleMinutes}</strong><span>Total Minutes</span></div>
          </div>
        </section>

        <section className={`attendance-panel attendance-history-panel${isWellnessTenant ? ' has-regularization' : ''}`}>
          <div className="attendance-panel-header">
            <div>
              <h2><Calendar size={19} aria-hidden="true" /> Attendance History</h2>
              <p>{dateFilter.preset === 'last30' ? 'My Last 30 Days' : 'Selected attendance period'}</p>
            </div>
          </div>
        {loading ? (
          <div className="attendance-empty-state" role="status">Loading&hellip;</div>
        ) : history.length === 0 ? (
          <div className="attendance-empty-state">{canPunch ? 'No attendance rows yet. Clock in to get started.' : 'No attendance rows yet.'}</div>
        ) : (
          <TopScrollSync>
          <table className="attendance-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Clock-in</th>
                <th>Clock-out</th>
                <th>Total</th>
                <th>Status</th>
                <th>Source</th>
                {canRequestCorrection && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {history.map((r) => {
                const sc = statusClass(r.status);
                return (
                  <tr key={r.id}>
                    <td>{fmtDate(r.date)}</td>
                    <td>{fmtTime(r.clockInAt, attendanceTimezone)}</td>
                    <td>{fmtTime(r.clockOutAt, attendanceTimezone)}</td>
                    <td>{fmtMinutes(r.totalMinutes)}</td>
                    <td>
                      <span className="attendance-status-badge" style={{ background: sc.bg, color: sc.color }}>
                        {r.status}
                      </span>
                    </td>
                    <td>{r.source}</td>
                    {canRequestCorrection && (
                      <td>
                        <button
                          type="button"
                          className="attendance-row-correction-button"
                          aria-label={`Edit attendance for ${fmtDate(r.date)}`}
                          onClick={() => openRegularization(r)}
                        >
                          <Pencil size={14} aria-hidden="true" /> Edit
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
          </TopScrollSync>
        )}
        </section>

        {canRequestCorrection && regularizationOpen && createPortal(
          <div
            className="attendance-regularization-modal-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setRegularizationOpen(false);
            }}
          >
            <section className="attendance-panel attendance-regularization-panel" role="dialog" aria-modal="true" aria-labelledby="attendance-regularization-title">
              <div className="attendance-panel-header">
                <div>
                  <h2 id="attendance-regularization-title"><ClipboardCheck size={19} aria-hidden="true" /> Request Attendance Regularization</h2>
                  <p>Enter times in your clinic attendance timezone. Request a correction for a missed or incorrect punch; for an overnight shift, choose the next day for check-out.</p>
                </div>
                <button type="button" className="attendance-regularization-close" aria-label="Close correction form" onClick={() => setRegularizationOpen(false)}>
                  <X size={17} aria-hidden="true" />
                </button>
              </div>
              <form className="attendance-regularization-form" onSubmit={onSubmitRegularization}>
                <label>
                  <span>Date <b>*</b></span>
                  <input
                    aria-label="Regularization date"
                    type="date"
                    max={todayKey}
                    required
                    value={regularizationForm.date}
                    onChange={(event) => setRegularizationForm((current) => ({ ...current, date: event.target.value }))}
                  />
                </label>
                <label>
                  <span>Reason <b>*</b></span>
                  <input
                    aria-label="Regularization reason"
                    type="text"
                    maxLength={500}
                    placeholder="e.g. Forgot to check out"
                    required
                    value={regularizationForm.reason}
                    onChange={(event) => setRegularizationForm((current) => ({ ...current, reason: event.target.value }))}
                  />
                </label>
                <label>
                  <span>Requested Check In <b>*</b></span>
                  <input
                    aria-label="Requested Check In"
                    type="datetime-local"
                    required
                    value={regularizationForm.requestedCheckInAt}
                    onChange={(event) => setRegularizationForm((current) => ({ ...current, requestedCheckInAt: event.target.value }))}
                  />
                </label>
                <label>
                  <span>Requested Check Out <b>*</b></span>
                  <input
                    aria-label="Requested Check Out"
                    type="datetime-local"
                    required
                    value={regularizationForm.requestedCheckOutAt}
                    onChange={(event) => setRegularizationForm((current) => ({ ...current, requestedCheckOutAt: event.target.value }))}
                  />
                </label>
                <button type="submit" className="attendance-regularization-submit" disabled={regularizationBusy}>
                  <ClipboardCheck size={16} aria-hidden="true" />
                  {regularizationBusy ? 'Submitting…' : 'Submit Request'}
                </button>
              </form>
            </section>
          </div>,
          document.body
        )}
        {isWellnessTenant && canSeeMyAttendance && regularizationRequests.length > 0 && (
          <section className="attendance-panel attendance-regularization-history" aria-labelledby="attendance-regularization-history-title" aria-live="polite">
            <div className="attendance-panel-header">
              <div>
                <h2 id="attendance-regularization-history-title">Your regularization requests</h2>
                <p>Track the review status of your attendance corrections.</p>
              </div>
            </div>
            {regularizationLoading ? (
              <div className="attendance-empty-state" role="status">Loading requests…</div>
            ) : (
              <div className="attendance-regularization-list">
                {regularizationRequests.map((request) => (
                  <article className="attendance-regularization-item" key={request.id}>
                    <div className="attendance-regularization-item-heading">
                      <strong>{fmtDate(request.date)}</strong>
                      <span className={`attendance-request-status is-${String(request.status || 'PENDING').toLowerCase()}`}>{request.status || 'PENDING'}</span>
                    </div>
                    <div className="attendance-regularization-times">
                      <span>Check in: {fmtTime(request.requestedCheckInAt, attendanceTimezone)}</span>
                      <span>Check out: {fmtTime(request.requestedCheckOutAt, attendanceTimezone)}</span>
                    </div>
                    <p>{request.reason}</p>
                    {request.reviewNote && <small>Reviewer note: {request.reviewNote}</small>}
                  </article>
                ))}
              </div>
            )}
          </section>
        )}
      </section>}

      {/* All Staff view: attendance records for the selected period */}
      {canSeeTeamAttendance && (
        <div
          id="attendance-panel-team"
          role={showAttendanceTabs ? 'tabpanel' : undefined}
          aria-labelledby={showAttendanceTabs ? 'attendance-tab-team' : undefined}
          hidden={activeAttendanceView !== 'team'}
        >
          <ManagerStaffSnapshot attendanceTimezone={attendanceTimezone} />
        </div>
      )}
      {canSeeRegularization && (
        <div
          id="attendance-panel-regularization"
          role={showAttendanceTabs ? 'tabpanel' : undefined}
          aria-labelledby={showAttendanceTabs ? 'attendance-tab-regularization' : undefined}
          hidden={activeAttendanceView !== 'regularization'}
        >
          {activeAttendanceView === 'regularization' && <RegularizationInbox attendanceTimezone={attendanceTimezone} canManage={canManageRegularization} />}
        </div>
      )}
    </div>
  );
}

function ManagerStaffSnapshot({ attendanceTimezone = '' }) {
  const notify = useNotify();
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [selectedStaff, setSelectedStaff] = useState(null);
  const [staffAttendance, setStaffAttendance] = useState([]);
  const [staffDetailLoading, setStaffDetailLoading] = useState(false);
  const staffDetailRequest = useRef(0);
  const todayKey = new Date().toISOString().slice(0, 10);
  const thirtyDaysAgo = (() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  })();
  const [exportFrom, setExportFrom] = useState(thirtyDaysAgo);
  const [exportTo, setExportTo] = useState(todayKey);
  const [exportDatePickerOpen, setExportDatePickerOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState('');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [staffSearch, setStaffSearch] = useState('');
  const exportMenuRef = useRef(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchApi(`/api/attendance/summary?from=${exportFrom}&to=${exportTo}`)
      .then((data) => { if (active) setSummary(data); })
      .catch(() => { if (active) setSummary(null); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [exportFrom, exportTo]);

  useEffect(() => {
    if (!exportMenuOpen) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!exportMenuRef.current?.contains(event.target)) setExportMenuOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setExportMenuOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [exportMenuOpen]);

  const onExport = async (format) => {
    setExportMenuOpen(false);
    setExportingFormat(format);
    try {
      const token = getAuthToken();
      const response = await fetch(
        `/api/attendance/export?from=${encodeURIComponent(exportFrom)}&to=${encodeURIComponent(exportTo)}&format=${format}`,
        { credentials: 'include', headers: token ? { Authorization: `Bearer ${token}` } : {} },
      );
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || `Attendance export failed (${response.status})`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `attendance-${exportFrom}-to-${exportTo}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      notify.success(`Attendance ${format.toUpperCase()} exported`);
    } catch (e) {
      notify.error(e.message || 'Attendance export failed');
    } finally {
      setExportingFormat('');
    }
  };

  const openStaffDetails = async (staff) => {
    const requestId = staffDetailRequest.current + 1;
    staffDetailRequest.current = requestId;
    setSelectedStaff(staff);
    setStaffAttendance([]);
    setStaffDetailLoading(true);
    try {
      const data = await fetchApi(
        `/api/attendance/list?from=${encodeURIComponent(exportFrom)}&to=${encodeURIComponent(exportTo)}&userId=${encodeURIComponent(staff.userId)}`,
        { silent: true },
      );
      if (staffDetailRequest.current === requestId) {
        setStaffAttendance(Array.isArray(data?.items) ? data.items : []);
      }
    } catch (_error) {
      if (staffDetailRequest.current === requestId) {
        notify.error('Could not load this staff member’s attendance details');
      }
    } finally {
      if (staffDetailRequest.current === requestId) setStaffDetailLoading(false);
    }
  };

  const closeStaffDetails = () => {
    staffDetailRequest.current += 1;
    setSelectedStaff(null);
    setStaffDetailLoading(false);
  };

  const staff = Object.values(summary?.byUser || {}).sort((a, b) => (
    String(a.name || a.email || a.userId).localeCompare(String(b.name || b.email || b.userId))
  ));
  const searchTerm = staffSearch.trim().toLocaleLowerCase();
  const filteredStaff = searchTerm
    ? staff.filter((member) => (
      `${member.name || ''} ${member.email || ''} ${member.userId || ''}`
        .toLocaleLowerCase()
        .includes(searchTerm)
    ))
    : staff;

  return (
    <div className="attendance-manager-panels">
    <section className="attendance-panel attendance-team-panel">
      <div className="attendance-panel-header attendance-team-header">
        <div>
          <h2><Users size={19} aria-hidden="true" /> All Staff — Selected Period</h2>
          <p>Search staff and view attendance records for this period.</p>
        </div>
        <div className="attendance-team-actions">
          <button
            type="button"
            className="attendance-secondary-button"
            onClick={() => setExportDatePickerOpen(true)}
            aria-label="Select attendance date range"
          >
            <Calendar size={14} aria-hidden />
            {formatDateRangeLabel(exportFrom, exportTo)}
          </button>
          <div className="attendance-export-menu" ref={exportMenuRef}>
            <button
              type="button"
              className="attendance-secondary-button"
              onClick={() => setExportMenuOpen((open) => !open)}
              disabled={Boolean(exportingFormat)}
              aria-label="Export attendance"
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
            >
              <Upload size={14} /> {exportingFormat ? 'Exporting…' : 'Export'}
              <ChevronDown size={13} aria-hidden="true" />
            </button>
            {exportMenuOpen && (
              <div className="attendance-export-menu-list" role="menu" aria-label="Attendance export formats">
                <button type="button" role="menuitem" onClick={() => onExport('csv')}>CSV</button>
                <button type="button" role="menuitem" onClick={() => onExport('xlsx')}>Excel (XLSX)</button>
              </div>
            )}
          </div>
        </div>
      </div>
      {exportDatePickerOpen && (
        <DateRangeModal
          initialStart={exportFrom}
          initialEnd={exportTo}
          onClose={() => setExportDatePickerOpen(false)}
          onSave={(start, end) => {
            setExportFrom(start);
            setExportTo(end);
            setExportDatePickerOpen(false);
          }}
        />
      )}
      <label className="attendance-team-search">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          aria-label="Search staff"
          placeholder="Search staff by name or email"
          value={staffSearch}
          onChange={(event) => setStaffSearch(event.target.value)}
        />
      </label>
      {loading ? (
        <div className="attendance-empty-state" role="status">Loading&hellip;</div>
      ) : !summary ? (
        <div className="attendance-empty-state">No data yet.</div>
      ) : (
        <div>
          {staff.length > 0 && filteredStaff.length > 0 ? (
            <TopScrollSync>
            <table className="attendance-table attendance-team-table">
              <thead>
                <tr>
                  <th>Staff member</th>
                  <th>Days</th>
                  <th>Minutes</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {filteredStaff.map((u) => (
                  <tr key={u.userId}>
                    <td>
                      <div>{u.name || u.email || `User #${u.userId}`}</div>
                      {u.name && u.email && (
                        <div className="attendance-staff-email">{u.email}</div>
                      )}
                    </td>
                    <td>{u.days}</td>
                    <td>{u.minutes}</td>
                    <td>
                      <button
                        type="button"
                        className="attendance-view-details-button"
                        aria-label={`View attendance details for ${u.name || u.email || `User #${u.userId}`}`}
                        title="View date-wise attendance"
                        onClick={() => openStaffDetails(u)}
                      >
                        <Eye size={16} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </TopScrollSync>
          ) : staff.length > 0 ? (
            <div className="attendance-empty-state attendance-team-empty">No staff match your search.</div>
          ) : (
            <div className="attendance-empty-state attendance-team-empty">
              {exportFrom === todayKey && exportTo === todayKey
                ? 'Nobody clocked in today yet.'
                : 'No attendance rows for the selected period.'}
            </div>
          )}
        </div>
      )}
    </section>
    {selectedStaff && createPortal(
      <StaffAttendanceDetailDialog
        staff={selectedStaff}
        rows={staffAttendance}
        loading={staffDetailLoading}
        from={exportFrom}
        to={exportTo}
        attendanceTimezone={attendanceTimezone}
        onClose={closeStaffDetails}
      />,
      document.body,
    )}
    </div>
  );
}

function StaffAttendanceDetailDialog({ staff, rows, loading, from, to, attendanceTimezone, onClose }) {
  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  const totalMinutes = rows.reduce((sum, row) => sum + (attendanceWorkedMinutes(row) || 0), 0);

  return (
    <div
      className="attendance-detail-backdrop"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section className="attendance-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="attendance-detail-title">
        <header className="attendance-detail-header">
          <div>
            <h2 id="attendance-detail-title">Attendance details</h2>
            <p>{staff.name || `User #${staff.userId}`}{staff.email ? ` · ${staff.email}` : ''}</p>
            <small>{formatDateRangeLabel(from, to)}</small>
          </div>
          <button type="button" className="attendance-regularization-close" aria-label="Close attendance details" onClick={onClose}>
            <X size={17} aria-hidden="true" />
          </button>
        </header>

        <div className="attendance-detail-stats">
          <Stat label="Attendance days" value={rows.length} />
          <Stat label="Total worked" value={fmtMinutes(totalMinutes)} />
        </div>

        {loading ? (
          <div className="attendance-empty-state" role="status">Loading attendance details…</div>
        ) : rows.length === 0 ? (
          <div className="attendance-empty-state">No attendance rows for this staff member in the selected period.</div>
        ) : (
          <div className="attendance-detail-table-wrap">
            <table className="attendance-table attendance-detail-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Check-in</th>
                  <th>Check-out</th>
                  <th>Worked</th>
                  <th>Status</th>
                  <th>Arrival</th>
                  <th>Departure</th>
                  <th>Punch details</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const statusClassName = String(row.status || 'unknown').toLowerCase().replaceAll('_', '-');
                  const events = attendancePunchEvents(row);
                  return (
                    <tr key={row.id}>
                      <td>{fmtDate(row.date)}</td>
                      <td>{fmtTime(row.clockInAt, attendanceTimezone)}</td>
                      <td>{fmtTime(row.clockOutAt, attendanceTimezone)}</td>
                      <td>{fmtMinutes(attendanceWorkedMinutes(row))}</td>
                      <td><span className={`attendance-detail-badge is-${statusClassName}`}>{attendanceStatusLabel(row.status)}</span></td>
                      <td><span className={`attendance-detail-badge is-${attendancePunctualityClass(row.arrivalStatus)}`}>{attendanceArrivalLabel(row.arrivalStatus)}</span></td>
                      <td><span className={`attendance-detail-badge is-${attendancePunctualityClass(row.departureStatus)}`}>{attendanceDepartureLabel(row.departureStatus)}</span></td>
                      <td>
                        <details className="attendance-punch-details">
                          <summary>View events ({events.length})</summary>
                          {events.length ? (
                            <ol>
                              {events.map((event, index) => (
                                <li key={`${row.id}-${index}`}>
                                  <time>{fmtTime(event.at, attendanceTimezone)}</time>
                                  <span>{event.label}</span>
                                  {String(event.source).toLowerCase() !== 'manual' && (
                                    <small>via {String(event.source).replaceAll('_', ' ').toLowerCase()}</small>
                                  )}
                                </li>
                              ))}
                            </ol>
                          ) : <p>No check-in or check-out events recorded.</p>}
                        </details>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function RegularizationInbox({ attendanceTimezone = '', canManage = false }) {
  const notify = useNotify();
  const [requests, setRequests] = useState([]);
  const [statusFilter, setStatusFilter] = useState('PENDING');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [reviewNotes, setReviewNotes] = useState({});

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchApi(`/api/attendance/regularization-requests?status=${statusFilter}`)
      .then((rows) => { if (active) setRequests(Array.isArray(rows) ? rows : []); })
      .catch(() => { if (active) setRequests([]); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [statusFilter]);

  const onReview = async (requestId, decision) => {
    setBusyId(requestId);
    try {
      const result = await fetchApi(`/api/attendance/regularization-requests/${requestId}`, {
        method: 'PATCH',
        body: JSON.stringify({ decision, reviewNote: reviewNotes[requestId] || '' }),
        silent: true,
      });
      setRequests((current) => statusFilter === 'PENDING'
        ? current.filter((item) => item.id !== requestId)
        : current.map((item) => item.id === requestId ? { ...item, ...result.request } : item));
      notify.success(decision === 'APPROVE' ? 'Attendance request approved' : 'Attendance request rejected');
    } catch (e) {
      notify.error(e?.serverMessage || `Could not ${decision.toLowerCase()} the request`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="attendance-panel attendance-regularization-inbox" aria-labelledby="attendance-regularization-inbox-title">
      <IconTooltipScope className="attendance-regularization-tooltip-scope">
      <div className="attendance-panel-header attendance-regularization-inbox-header">
        <div>
          <h2 id="attendance-regularization-inbox-title"><ClipboardCheck size={19} aria-hidden="true" /> Attendance Regularization Requests</h2>
          <p>{canManage
            ? 'Review staff corrections. Approved times update the attendance record.'
            : 'View staff attendance correction requests and their review status.'}</p>
        </div>
        <label className="attendance-request-filter">
          <span>Show</span>
          <select
            aria-label="Regularization request status"
            data-icon-tip="Choose whether to show pending requests or all reviewed requests."
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
          >
            <option value="PENDING">Pending</option>
            <option value="ALL">All requests</option>
          </select>
        </label>
      </div>
      {loading ? (
        <div className="attendance-empty-state" role="status">Loading requests…</div>
      ) : requests.length === 0 ? (
        <div className="attendance-empty-state">{statusFilter === 'PENDING' ? 'No attendance requests are waiting for review.' : 'No attendance requests found.'}</div>
      ) : (
        <div className="attendance-regularization-list">
          {requests.map((request) => {
            const reviewNote = String(reviewNotes[request.id] || '').trim();
            const isReviewBusy = busyId === request.id;
            const actionDisabled = isReviewBusy || !reviewNote;
            const disabledTip = isReviewBusy
              ? 'This decision is being submitted.'
              : 'Enter a decision reason to enable this action.';

            return (
              <article className="attendance-regularization-item" key={request.id}>
                <div className="attendance-regularization-item-heading">
                  <strong>{request.user?.name || request.user?.email || `Staff member #${request.userId}`}</strong>
                  <span className={`attendance-request-status is-${String(request.status || 'PENDING').toLowerCase()}`}>{request.status || 'PENDING'}</span>
                </div>
                <div className="attendance-regularization-meta">
                  <span>{fmtDate(request.date)}</span>
                  <span>Check in: {fmtTime(request.requestedCheckInAt, attendanceTimezone)}</span>
                  <span>Check out: {fmtTime(request.requestedCheckOutAt, attendanceTimezone)}</span>
                </div>
                <p>{request.reason}</p>
                {request.reviewNote && <small>Reviewer note: {request.reviewNote}</small>}
                {canManage && request.status === 'PENDING' && (
                  <div className="attendance-regularization-review-actions">
                    <label>
                      <span className="attendance-sr-only">Required decision reason for {request.user?.name || `staff member ${request.userId}`}</span>
                      <input
                        type="text"
                        maxLength={500}
                        aria-label={`Decision reason for ${request.user?.name || `staff member ${request.userId}`}`}
                        data-icon-tip="Enter a reason before approving or rejecting this request."
                        placeholder="Required reason for this decision"
                        aria-required="true"
                        value={reviewNotes[request.id] || ''}
                        onChange={(event) => setReviewNotes((current) => ({ ...current, [request.id]: event.target.value }))}
                      />
                    </label>
                    <span
                      className="attendance-review-action-tooltip"
                      data-icon-tip={actionDisabled ? disabledTip : 'Approve the correction and update the attendance record.'}
                      role={actionDisabled ? 'group' : undefined}
                      aria-label={actionDisabled ? `Approve unavailable. ${disabledTip}` : undefined}
                      tabIndex={actionDisabled ? 0 : undefined}
                    >
                      <button type="button" className="attendance-request-approve" disabled={actionDisabled} onClick={() => onReview(request.id, 'APPROVE')}>
                        <Check size={15} aria-hidden="true" /> Approve
                      </button>
                    </span>
                    <span
                      className="attendance-review-action-tooltip"
                      data-icon-tip={actionDisabled ? disabledTip : 'Reject the correction and save your decision reason.'}
                      role={actionDisabled ? 'group' : undefined}
                      aria-label={actionDisabled ? `Reject unavailable. ${disabledTip}` : undefined}
                      tabIndex={actionDisabled ? 0 : undefined}
                    >
                      <button type="button" className="attendance-request-reject" disabled={actionDisabled} onClick={() => onReview(request.id, 'REJECT')}>
                        <X size={15} aria-hidden="true" /> Reject
                      </button>
                    </span>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
      </IconTooltipScope>
    </section>
  );
}

function Stat({ label, value }) {
  return (
    <div className="attendance-summary-stat">
      <div>{label}</div>
      <strong>{value}</strong>
    </div>
  );
}

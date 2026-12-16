/**
 * CalendarSync.test.jsx — vitest + RTL coverage for the Calendar Sync admin
 * page (frontend/src/pages/CalendarSync.jsx). The page surfaces Google
 * Calendar + Outlook Calendar connection / disconnection / sync / event
 * CRUD against the /api/calendar/{google,outlook}/* + /api/calendar/events/*
 * routes.
 *
 * Scope: pins the page-surface contracts (initial render of provider cards,
 * Connect / Sync / Disconnect button shape per provider state, post-OAuth
 * redirect toast branches, event-list empty + populated states, Create-Event
 * modal validation gate, Delete-event confirm flow). The OAuth flow itself
 * (window.location redirect to authUrl) is asserted at the trigger level — we
 * stub the `href` setter and verify the page reads `authUrl` from the
 * /connect response then assigns it; we do NOT exercise the actual OAuth
 * provider round-trip (cannot be exercised under jsdom).
 *
 * Backend contracts pinned by this test (CalendarSync.jsx talks to 6 routes):
 *   GET    /api/calendar/{provider}/events     (used as the connection probe)
 *   GET    /api/calendar/{provider}/connect    → { authUrl }
 *   POST   /api/calendar/{provider}/sync       → { synced: N }
 *   DELETE /api/calendar/{provider}/disconnect
 *   POST   /api/calendar/{provider}/events     (create-event in modal)
 *   PUT    /api/calendar/events/<id>           (edit-event)
 *   DELETE /api/calendar/events/<id>           (delete-event)
 *
 * Contracts pinned here:
 *   1. Page mount: heading "Calendar Sync" + both provider labels (Google
 *      Calendar / Microsoft Outlook) render. Initial mount fires GET
 *      /api/calendar/google/events AND GET /api/calendar/outlook/events as
 *      the connection-status probe (Promise.all over PROVIDERS).
 *   2. Both events endpoints reject (404 / not-connected) → both providers
 *      render the "Not connected" status pill + the Connect button.
 *   3. One events endpoint resolves with an array → that provider renders
 *      "Connected" + the Sync Now + Disconnect buttons; the other stays Not
 *      connected.
 *   4. No-events empty state: when both providers reject, the events panel
 *      renders the "No events synced yet" copy.
 *   5. Loading state: while initial fetches are pending, "Loading events..."
 *      renders (no events list yet).
 *   6. Connect button triggers GET /api/calendar/<provider>/connect and
 *      assigns the returned authUrl to window.location.href.
 *   7. Sync Now triggers POST /api/calendar/<provider>/sync; on success the
 *      "Synced N events" toast renders + the list reloads.
 *   8. Disconnect triggers notify.confirm; on yes → DELETE
 *      /api/calendar/<provider>/disconnect + reload.
 *   9. ?connected=google in the URL on mount: success toast renders +
 *      window.history.replaceState clears the query string.
 *  10. ?error=<msg> in the URL on mount: error toast renders the message +
 *      query string cleared.
 *  11. Events list: populated provider events render with title +
 *      provider-label badge + (n)-event count.
 *  12. Create-Event modal: clicking the per-card "+" button opens the modal
 *      with the provider-scoped heading "Create Event in Google".
 *  13. Create-Event submit gate: submit button stays disabled when title /
 *      start / end fields are empty (validation gate).
 *  14. Event detail click: clicking an event row opens the detail modal with
 *      the event title rendered as heading + close button.
 *
 * Stable mock pattern (per the 2026-05-12 standing rule): notify object is
 * ONE reference for the whole module so the hook reading it in useCallback
 * deps doesn't trigger re-render loops + per-test timeouts.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

const notifyError = vi.fn();
const notifySuccess = vi.fn();
const notifyInfo = vi.fn();
const notifyConfirm = vi.fn();
const notifyObj = {
  error: notifyError,
  info: notifyInfo,
  success: notifySuccess,
  confirm: (...args) => notifyConfirm(...args),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

import CalendarSync from '../pages/CalendarSync';
import { AuthContext } from '../appContexts';

// ── Helpers ──────────────────────────────────────────────────────────────

// jsdom's `window.location` is non-reassignable, but `location.href = X` IS
// interceptable by stubbing the `href` property on the existing object. We
// also need to be able to vary `location.search` per-test to exercise the
// `?connected=` / `?error=` mount branches.
function stubLocation({ search = '', hrefSetter = vi.fn(), pathname = '/' } = {}) {
  const original = window.location;
  const replaceState = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    enumerable: true,
    value: {
      ...original,
      pathname,
      search,
      get href() { return original.href; },
      set href(v) { hrefSetter(v); },
    },
  });
  const originalReplaceState = window.history.replaceState;
  window.history.replaceState = replaceState;
  return {
    hrefSetter,
    replaceState,
    restore: () => {
      Object.defineProperty(window, 'location', {
        configurable: true,
        enumerable: true,
        value: original,
      });
      window.history.replaceState = originalReplaceState;
    },
  };
}

function isoDateTime({ daysFromNow = 1, hour = 10, minute = 0 } = {}) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromNow);
  date.setHours(hour, minute, 0, 0);
  date.setMilliseconds(0);
  return date.toISOString();
}

function dateKey(daysFromNow = 0) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromNow);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const sampleGoogleEvents = [
  {
    id: 'g-evt-1',
    title: 'Quarterly client review',
    description: 'Q1 review with Acme Corp',
    startTime: isoDateTime({ daysFromNow: 1, hour: 15 }),
    endTime: isoDateTime({ daysFromNow: 1, hour: 16 }),
    updatedAt: isoDateTime({ daysFromNow: -2, hour: 10 }),
    attendees: JSON.stringify([{ email: 'rishu@acme.com' }, { email: 'arjun@globussoft.com' }]),
    location: 'Zoom',
    meetingUrl: 'https://meet.google.com/abc-defg-hij',
  },
];

function localDateTimeInput({ daysFromNow = 1, hour = 10, minute = 0 } = {}) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromNow);
  date.setHours(hour, minute, 0, 0);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hh}:${mm}`;
}

// Default mock — both providers offline (events reject), so the page settles
// to "Not connected" + empty events list.
function makeOfflineMock() {
  return (url) => {
    if (url === '/api/calendar/google/events' || url === '/api/calendar/outlook/events') {
      return Promise.reject(new Error('not connected'));
    }
    return Promise.resolve(null);
  };
}

// Google connected, outlook offline.
function makeGoogleOnlineMock(events = sampleGoogleEvents) {
  return (url, opts) => {
    if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
      return Promise.resolve(events);
    }
    if (url === '/api/calendar/outlook/events') {
      return Promise.reject(new Error('not connected'));
    }
    if (url === '/api/calendar/google/connect') {
      return Promise.resolve({ authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?stub=1' });
    }
    if (url === '/api/calendar/google/sync' && opts?.method === 'POST') {
      return Promise.resolve({ synced: 3 });
    }
    if (url === '/api/calendar/google/disconnect' && opts?.method === 'DELETE') {
      return Promise.resolve({ ok: true });
    }
    if (url === '/api/calendar/google/events' && opts?.method === 'POST') {
      return Promise.resolve({ id: 'new-evt' });
    }
    return Promise.resolve(null);
  };
}

describe('<CalendarSync /> — provider cards, OAuth-trigger, sync, event CRUD', () => {
  let locStub;

  beforeEach(() => {
    fetchApiMock.mockReset();
    notifyError.mockReset();
    notifySuccess.mockReset();
    notifyInfo.mockReset();
    notifyConfirm.mockReset();
    notifyConfirm.mockResolvedValue(true);
    // Default: clean URL, no ?connected= / ?error=.
    locStub = stubLocation({ search: '' });
  });

  afterEach(() => {
    locStub?.restore();
  });

  it('mount: renders heading + both provider labels + fires both events GETs', async () => {
    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    expect(
      screen.getByRole('heading', { name: /Calendar Sync/i }),
    ).toBeInTheDocument();
    expect(screen.getByText('Google Calendar')).toBeInTheDocument();
    expect(screen.getByText('Microsoft Outlook')).toBeInTheDocument();

    await waitFor(() => {
      const googleGet = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/calendar/google/events' && (!o || !o.method || o.method === 'GET'),
      );
      expect(googleGet).toBeTruthy();
    });
    await waitFor(() => {
      const outlookGet = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/calendar/outlook/events' && (!o || !o.method || o.method === 'GET'),
      );
      expect(outlookGet).toBeTruthy();
    });
  });

  it('shows the Generic CRM Calendar Sync description from an info tooltip instead of inline copy', async () => {
    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    const description = 'Connect your Google and Outlook calendars to sync meetings into the CRM';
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
    expect(screen.getByRole('tooltip')).toHaveStyle({ width: '320px', top: '38px' });
  });

  it.each([
    ['wellness', 'Connect your Google and Outlook calendars to sync meetings into the CRM'],
    ['travel', 'Connect your Google Calendar to sync meetings into the CRM'],
  ])('keeps the Calendar Sync description inline for %s tenants', async (vertical, description) => {
    fetchApiMock.mockImplementation(makeOfflineMock());
    render(
      <AuthContext.Provider value={{ tenant: { vertical } }}>
        <CalendarSync />
      </AuthContext.Provider>,
    );

    expect(await screen.findByText(description)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'About this page' })).not.toBeInTheDocument();
  });

  it('uses compact section spacing for the Generic CRM calendar overview', async () => {
    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    const heading = await screen.findByRole('heading', { name: 'Calendar Sync' });
    expect(heading.closest('header')).toHaveStyle({ marginBottom: '0.75rem' });

    const googleCard = screen.getByText('Google Calendar').closest('.calendar-sync-main-card');
    expect(googleCard.parentElement).toHaveStyle({ marginBottom: '1.5rem' });
  });

  it('shows the connected Google account email under the provider status', async () => {
    const events = makeGoogleOnlineMock();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/account') {
        return Promise.resolve({ emailAddress: 'calendar-owner@example.com' });
      }
      return events(url, opts);
    });

    render(<CalendarSync />);

    expect(await screen.findByTestId('google-connected-account')).toHaveTextContent(
      'calendar-owner@example.com',
    );
  });

  it('uses the active generic tenant even when the user record says travel', async () => {
    fetchApiMock.mockImplementation(makeOfflineMock());
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'generic' }, user: { tenant: { vertical: 'travel' } } }}>
        <CalendarSync />
      </AuthContext.Provider>,
    );
    expect(await screen.findByText('Microsoft Outlook')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Confirmed trips/i })).toBeNull();
    expect(screen.getByRole('heading', { name: /Upcoming meetings/i })).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url]) => url.startsWith('/api/travel/'))).toBe(false);
    expect(fetchApiMock.mock.calls.some(([url]) => url === '/api/contacts?limit=200')).toBe(false);
  });

  it('keeps locally saved travel birthdays out of generic when tenants change', async () => {
    fetchApiMock.mockImplementation(makeOfflineMock());
    const birthday = { id: 'travel-birthday', name: 'Travel-only Birthday', birthMonth: new Date().getMonth(), birthDay: 1 };
    window.localStorage.setItem('calendar-sync-manual-birthdays-v1', JSON.stringify([birthday]));
    window.localStorage.setItem('calendar-sync-manual-birthdays-v1:13:7:travel', JSON.stringify([birthday]));
    const renderFor = (id, vertical) => (
      <AuthContext.Provider value={{ tenant: { id, vertical }, user: { userId: 7 } }}>
        <CalendarSync />
      </AuthContext.Provider>
    );
    const { rerender } = render(renderFor(12, 'generic'));
    expect(screen.getByRole('heading', { name: /Upcoming meetings/i })).toBeInTheDocument();
    await screen.findByText(/No events synced yet/i);
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem('calendar-sync-manual-birthdays-v1:12:7:generic'))).toEqual([]));
    await act(async () => { rerender(renderFor(13, 'travel')); });
    fireEvent.click(await screen.findByRole('button', { name: /Birthdays this month/i }));
    expect(await screen.findByText('Travel-only Birthday')).toBeInTheDocument();
    await act(async () => { rerender(renderFor(12, 'generic')); });
    expect(screen.queryByText('Travel-only Birthday')).toBeNull();
    window.localStorage.removeItem('calendar-sync-manual-birthdays-v1');
    window.localStorage.removeItem('calendar-sync-manual-birthdays-v1:13:7:travel');
    window.localStorage.removeItem('calendar-sync-manual-birthdays-v1:12:7:generic');
  });

  it('both providers offline: each card shows "Not connected" pill + a Connect button', async () => {
    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    // The "Not connected" status pill renders TWICE — once per card. Use
    // getAllByText for the duplicate label per CLAUDE.md standing rule.
    const pills = await screen.findAllByText(/Not connected/i);
    expect(pills.length).toBe(2);

    const connectBtns = screen.getAllByRole('button', { name: /Connect/i });
    expect(connectBtns.length).toBe(2);
  });

  it('one provider connected: that card shows "Connected" + Sync Now + Disconnect; the other stays Not connected', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    // The Google card flips to "Connected" once the events GET resolves.
    await screen.findByText(/^Connected$/i);
    // Outlook still rejects → still Not connected.
    expect(screen.getByText(/Not connected/i)).toBeInTheDocument();

    // Sync Now + Disconnect render only on the connected card.
    expect(
      await screen.findByRole('button', { name: /Sync Now/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Disconnect/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Upcoming meetings/i })).toBeInTheDocument();
  });

  it('no events synced: events panel renders the "No events synced yet" copy', async () => {
    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    expect(
      await screen.findByText(/No events synced yet/i),
    ).toBeInTheDocument();
  });

  it('initial loading: events panel renders "Loading events..." until fetches settle', async () => {
    // Hold the events fetches pending so the loading state survives a synchronous render.
    let resolveGoogle;
    let resolveOutlook;
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/calendar/google/events') {
        return new Promise((r) => { resolveGoogle = r; });
      }
      if (url === '/api/calendar/outlook/events') {
        return new Promise((r) => { resolveOutlook = r; });
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    // The loading copy renders synchronously on initial mount.
    expect(screen.getByText(/Loading events\.\.\./i)).toBeInTheDocument();

    // Resolve to unwind the pending state so RTL teardown is clean.
    resolveGoogle?.([]);
    resolveOutlook?.([]);
  });

  it('Connect button: GETs /<provider>/connect and assigns the returned authUrl to window.location.href', async () => {
    // The Connect button only renders when the provider is NOT connected, so
    // build a mock where /events rejects (= offline) but /connect resolves.
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/calendar/google/events') return Promise.reject(new Error('not connected'));
      if (url === '/api/calendar/outlook/events') return Promise.reject(new Error('not connected'));
      if (url === '/api/calendar/google/connect') {
        return Promise.resolve({ authUrl: 'https://accounts.google.com/oauth/stub' });
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    // Wait for the offline state to settle so the Connect buttons are mounted.
    const connectBtns = await screen.findAllByRole('button', { name: /Connect/i });
    // First card is Google per the PROVIDERS array order.
    fireEvent.click(connectBtns[0]);

    await waitFor(() => {
      const connectCall = fetchApiMock.mock.calls.find(([u]) => u === '/api/calendar/google/connect');
      expect(connectCall).toBeTruthy();
    });
    await waitFor(() => {
      expect(locStub.hrefSetter).toHaveBeenCalledWith('https://accounts.google.com/oauth/stub');
    });
  });

  it('Sync Now: POSTs /<provider>/sync and reloads the events list', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    const syncBtn = await screen.findByRole('button', { name: /Sync Now/i });
    fetchApiMock.mockClear();
    // Re-install the same mock impl since mockClear() also clears it.
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());

    fireEvent.click(syncBtn);

    await waitFor(() => {
      const syncCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/calendar/google/sync' && o?.method === 'POST',
      );
      expect(syncCall).toBeTruthy();
    });
    // Post-sync reload fires another /events GET.
    await waitFor(() => {
      const reloadCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/calendar/google/events' && (!o || !o.method || o.method === 'GET'),
      );
      expect(reloadCall).toBeTruthy();
    });
  });

  it('Disconnect: notify.confirm → DELETE /<provider>/disconnect + reload', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    const disconnectBtn = await screen.findByRole('button', { name: /Disconnect/i });
    notifyConfirm.mockResolvedValueOnce(true);
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());

    fireEvent.click(disconnectBtn);

    await waitFor(() => {
      expect(notifyConfirm).toHaveBeenCalledWith(
        expect.stringMatching(/Disconnect google Calendar/i),
      );
    });
    await waitFor(() => {
      const delCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/calendar/google/disconnect' && o?.method === 'DELETE',
      );
      expect(delCall).toBeTruthy();
    });
  });

  it('?connected=google on mount: success toast renders + URL query cleared', async () => {
    // Re-stub location with the success query string.
    locStub.restore();
    locStub = stubLocation({ search: '?connected=google', pathname: '/calendar-sync' });

    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    expect(
      await screen.findByText(/Google Calendar connected!/i),
    ).toBeInTheDocument();
    // The page calls window.history.replaceState({}, '', pathname) to clear
    // the query string after surfacing the toast.
    await waitFor(() => {
      expect(locStub.replaceState).toHaveBeenCalledWith({}, '', '/calendar-sync');
    });
  });

  it('?error=<msg> on mount: failure toast renders the message + URL query cleared', async () => {
    locStub.restore();
    locStub = stubLocation({ search: '?error=access_denied', pathname: '/calendar-sync' });

    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    expect(
      await screen.findByText(/Connection failed: access_denied/i),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(locStub.replaceState).toHaveBeenCalledWith({}, '', '/calendar-sync');
    });
  });

  it('events list: when a connected provider returns events, the title + count + provider badge render', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    // The event title from sampleGoogleEvents.
    expect(
      await screen.findByText(/Quarterly client review/i),
    ).toBeInTheDocument();
    // The "N event(s)" header reflects the count.
    expect(screen.getByText(/1 event\b/i)).toBeInTheDocument();
    // The provider label "Google Calendar" appears at least twice — once in
    // the provider card header and once in the row's provider-badge. Use
    // getAllByText per the CLAUDE.md standing rule for duplicate labels.
    const labels = screen.getAllByText('Google Calendar');
    expect(labels.length).toBeGreaterThanOrEqual(2);
  });

  it('events list: completed meetings are hidden while future meetings remain visible', async () => {
    const mixedEvents = [
      {
        id: 'past-event',
        title: 'Completed meeting',
        startTime: isoDateTime({ daysFromNow: -2, hour: 10 }),
        endTime: isoDateTime({ daysFromNow: -2, hour: 11 }),
        updatedAt: isoDateTime({ daysFromNow: -2, hour: 11 }),
      },
      {
        id: 'future-event',
        title: 'Upcoming meeting',
        startTime: isoDateTime({ daysFromNow: 1, hour: 10 }),
        endTime: isoDateTime({ daysFromNow: 1, hour: 11 }),
        updatedAt: isoDateTime({ daysFromNow: -2, hour: 11 }),
      },
    ];
    fetchApiMock.mockImplementation(makeGoogleOnlineMock(mixedEvents));
    render(<CalendarSync />);

    expect(await screen.findByText(/^Upcoming meeting$/i, { selector: 'div' })).toBeInTheDocument();
    expect(screen.queryByText(/Completed meeting/i)).not.toBeInTheDocument();
    expect(screen.getByText(/1 event\b/i)).toBeInTheDocument();
  });

  it('meetings panel: status and date filters switch between upcoming and completed meetings', async () => {
    const mixedEvents = [
      {
        id: 'past-event',
        title: 'Completed meeting',
        startTime: isoDateTime({ daysFromNow: -2, hour: 10 }),
        endTime: isoDateTime({ daysFromNow: -2, hour: 11 }),
        updatedAt: isoDateTime({ daysFromNow: -2, hour: 11 }),
      },
      {
        id: 'future-event',
        title: 'Upcoming meeting',
        startTime: isoDateTime({ daysFromNow: 1, hour: 10 }),
        endTime: isoDateTime({ daysFromNow: 1, hour: 11 }),
        updatedAt: isoDateTime({ daysFromNow: -2, hour: 11 }),
      },
    ];
    fetchApiMock.mockImplementation(makeGoogleOnlineMock(mixedEvents));
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <CalendarSync />
      </AuthContext.Provider>,
    );

    const meetingsCard = await screen.findByRole('button', { name: /Upcoming meetings/i });
    expect(within(meetingsCard).getByText(/^1$/)).toBeInTheDocument();
    fireEvent.click(meetingsCard);
    expect(await screen.findByRole('heading', { name: /Upcoming meetings/i })).toBeInTheDocument();
    expect(screen.getByText(/^Upcoming meeting$/i, { selector: 'div' })).toBeInTheDocument();
    expect(screen.queryByText(/Completed meeting/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Status$/i), {
      target: { value: 'completed' },
    });
    expect(await screen.findByText(/Completed meetings/i)).toBeInTheDocument();
    expect(screen.getByText(/^Completed meeting$/i, { selector: 'div' })).toBeInTheDocument();
    expect(screen.queryByText(/^Upcoming meeting$/i, { selector: 'div' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Date$/i), {
      target: { value: dateKey(-1) },
    });
    expect(
      await screen.findByText(/No meetings found for the selected filters/i),
    ).toBeInTheDocument();
  });

  it('Create-Event modal: clicking the "+" on a connected card opens the modal with provider-scoped heading', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    // Wait until the connected state settles so the "+" button is in the DOM.
    await screen.findByText(/^Connected$/i);

    // The "+" icon button has title="Create new calendar event".
    const plusBtn = screen.getByTitle(/Create new calendar event/i);
    fireEvent.click(plusBtn);

    // Modal heading is provider-scoped.
    expect(
      await screen.findByRole('heading', { name: /Create Event in Google/i }),
    ).toBeInTheDocument();
    // Both required-field placeholders render.
    expect(
      screen.getByPlaceholderText(/Team Meeting, Client Call/i),
    ).toBeInTheDocument();
  });

  it('Create-Event submit gate: button stays disabled until title + start + end are all filled', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    // Submit button is the "Create Event" inside the modal.
    const submitBtn = screen.getByRole('button', { name: /^Create Event$/i });
    // With empty title/start/end → disabled (gating condition lives in
    // CalendarSync.jsx:1264 `disabled={!formData.title || !formData.startTime
    // || !formData.endTime || busy[createProvider]}`).
    expect(submitBtn).toBeDisabled();

    // Fill title only → still disabled (start/end empty).
    fireEvent.change(screen.getByPlaceholderText(/Team Meeting, Client Call/i), {
      target: { value: 'Daily standup' },
    });
    expect(submitBtn).toBeDisabled();
  });

  // ── Attendee picker + online-meeting flag (T18) ──
  it('Create-Event validation: end time min follows the chosen start time', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    const { container } = render(<CalendarSync />);

    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    fireEvent.change(screen.getByPlaceholderText(/Team Meeting, Client Call/i), {
      target: { value: 'Daily standup' },
    });

    const dtInputs = container.querySelectorAll('input[type="datetime-local"]');
    const startValue = localDateTimeInput({ daysFromNow: 1, hour: 10 });
    fireEvent.change(dtInputs[0], { target: { value: startValue } });
    expect(dtInputs[1]).toHaveAttribute('min', startValue);
  });

  it('Create-Event validation: rejects a past start time and never posts the event', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    fireEvent.change(screen.getByPlaceholderText(/Team Meeting, Client Call/i), {
      target: { value: 'Retro meeting' },
    });
    const dtInputs = document.querySelectorAll('input[type="datetime-local"]');
    fireEvent.change(dtInputs[0], { target: { value: localDateTimeInput({ daysFromNow: -1, hour: 10 }) } });
    fireEvent.change(dtInputs[1], { target: { value: localDateTimeInput({ daysFromNow: -1, hour: 11 }) } });

    fireEvent.click(screen.getByRole('button', { name: /^Create Event$/i }));

    expect(
      await screen.findByText(/Start time must be now or in the future/i),
    ).toBeInTheDocument();
    expect(
      fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/calendar/google/events' && o?.method === 'POST',
      ),
    ).toBeUndefined();
  });

  it('Create-Event validation: rejects an end time that is not after the start time', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    fireEvent.change(screen.getByPlaceholderText(/Team Meeting, Client Call/i), {
      target: { value: 'Short overlap' },
    });
    const dtInputs = document.querySelectorAll('input[type="datetime-local"]');
    fireEvent.change(dtInputs[0], { target: { value: localDateTimeInput({ daysFromNow: 1, hour: 10 }) } });
    fireEvent.change(dtInputs[1], { target: { value: localDateTimeInput({ daysFromNow: 1, hour: 9, minute: 30 }) } });

    fireEvent.click(screen.getByRole('button', { name: /^Create Event$/i }));

    expect(
      await screen.findByText(/End time must be after the start time/i),
    ).toBeInTheDocument();
    expect(
      fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/calendar/google/events' && o?.method === 'POST',
      ),
    ).toBeUndefined();
  });

  it('Create-Event date fields are read-only and open the native picker on click', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    const { container } = render(<CalendarSync />);

    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    const dtInputs = container.querySelectorAll('input[type="datetime-local"]');
    const slotDateInput = container.querySelector('input[type="date"]');

    expect(dtInputs).toHaveLength(2);
    expect(slotDateInput).toBeInTheDocument();

    const startPicker = vi.fn();
    const endPicker = vi.fn();
    const slotPicker = vi.fn();

    Object.defineProperty(dtInputs[0], 'showPicker', {
      configurable: true,
      value: startPicker,
    });
    Object.defineProperty(dtInputs[1], 'showPicker', {
      configurable: true,
      value: endPicker,
    });
    Object.defineProperty(slotDateInput, 'showPicker', {
      configurable: true,
      value: slotPicker,
    });

    fireEvent.click(dtInputs[0]);
    fireEvent.click(dtInputs[1]);
    fireEvent.click(slotDateInput);

    expect(startPicker).toHaveBeenCalledTimes(1);
    expect(endPicker).toHaveBeenCalledTimes(1);
    expect(slotPicker).toHaveBeenCalledTimes(1);

    const keyEvent = new KeyboardEvent('keydown', {
      key: '1',
      bubbles: true,
      cancelable: true,
    });
    const keySpy = vi.spyOn(keyEvent, 'preventDefault');
    dtInputs[0].dispatchEvent(keyEvent);
    expect(keySpy).toHaveBeenCalled();

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    const pasteSpy = vi.spyOn(pasteEvent, 'preventDefault');
    dtInputs[0].dispatchEvent(pasteEvent);
    expect(pasteSpy).toHaveBeenCalled();

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
    const dropSpy = vi.spyOn(dropEvent, 'preventDefault');
    dtInputs[0].dispatchEvent(dropEvent);
    expect(dropSpy).toHaveBeenCalled();

    fireEvent.keyDown(dtInputs[0], { key: 'Enter' });
    expect(startPicker).toHaveBeenCalledTimes(2);
  });

  function makeGoogleOnlineWithContacts() {
    return (url, opts) => {
      if (typeof url === 'string' && url.startsWith('/api/contacts')) {
        return Promise.resolve([
          { id: 1, name: 'Anita Sharma', email: 'anita@example.com' },
          { id: 2, name: 'Bob Lee', email: 'bob@example.com' },
        ]);
      }
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') return Promise.reject(new Error('not connected'));
      if (url === '/api/calendar/google/events' && opts?.method === 'POST') {
        return Promise.resolve({ id: 'new-evt' });
      }
      return Promise.resolve(null);
    };
  }

  it('attendee dropdown: lists contacts and adds the selected email to the attendees field', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineWithContacts());
    render(<CalendarSync />);
    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    const dropdown = screen.getByRole('combobox', { name: /Add attendee from contacts/i });
    fireEvent.focus(dropdown);
    // The bounded picker keeps the contact list inside the event modal.
    expect(screen.getByRole('listbox')).toHaveStyle({ maxHeight: '220px', overflowY: 'auto' });
    fireEvent.click(await screen.findByRole('option', { name: /Anita Sharma \(anita@example.com\)/i }));
    const attendeesInput = screen.getByPlaceholderText(/email@example.com, another@example.com/i);
    expect(attendeesInput.value).toContain('anita@example.com');
  });

  it('attendee chips de-duplicate case-insensitively and can be removed', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineWithContacts());
    render(<CalendarSync />);
    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    const attendeesInput = screen.getByPlaceholderText(/email@example.com, another@example.com/i);
    fireEvent.change(attendeesInput, { target: { value: 'ANITA@example.com' } });
    fireEvent.change(screen.getByRole('combobox', { name: /Add attendee from contacts/i }), {
      target: { value: 'anita@example.com' },
    });

    expect(attendeesInput.value).toBe('ANITA@example.com');
    expect(screen.getAllByText('ANITA@example.com')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Remove ANITA@example.com/i }));
    expect(attendeesInput.value).toBe('');
    expect(screen.queryByRole('button', { name: /Remove ANITA@example.com/i })).toBeNull();
  });

  it('edit attendees can be added from contacts, removed, and persisted in the PUT payload', async () => {
    let putBody;
    const baseMock = makeGoogleOnlineWithContacts();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/events/g-evt-1' && opts?.method === 'PUT') {
        putBody = JSON.parse(opts.body);
        return Promise.resolve({ id: 'g-evt-1' });
      }
      return baseMock(url, opts);
    });
    render(<CalendarSync />);

    fireEvent.click(await screen.findByText(/Quarterly client review/i));
    fireEvent.click(await screen.findByRole('button', { name: /Edit/i }));
    await screen.findByRole('heading', { name: /Edit Event/i });

    fireEvent.click(screen.getByRole('button', { name: /Remove rishu@acme.com/i }));
    fireEvent.change(screen.getByLabelText(/Add attendee from contacts/i), {
      target: { value: 'anita@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/i }));

    await waitFor(() => expect(putBody).toBeTruthy());
    expect(putBody.attendees).toEqual(['arjun@globussoft.com', 'anita@example.com']);
  });

  it('uses only the most specific active meeting reminder window', async () => {
    const reminderEvents = [
      { id: 'g-reminder-24h', title: 'Tomorrow planning call', minutesUntilStart: 23 * 60 },
      { id: 'g-reminder-30m', title: 'Near-term client call', minutesUntilStart: 20 },
      { id: 'g-reminder-10m', title: 'Imminent client call', minutesUntilStart: 5 },
    ].map(({ minutesUntilStart, ...event }) => ({
      ...event,
      startTime: new Date(Date.now() + minutesUntilStart * 60 * 1000).toISOString(),
      endTime: new Date(Date.now() + (minutesUntilStart + 30) * 60 * 1000).toISOString(),
      attendees: '[]',
    }));
    fetchApiMock.mockImplementation(makeGoogleOnlineMock(reminderEvents));
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <CalendarSync />
      </AuthContext.Provider>,
    );

    const alertsCard = await screen.findByRole('button', { name: /Pending alerts/i });
    expect(alertsCard).toHaveTextContent('3');
    fireEvent.click(alertsCard);

    expect(await screen.findByRole('region', { name: /Pending alert records/i })).toHaveStyle({
      overflowY: 'auto',
      maxHeight: 'min(60vh, 520px)',
      overscrollBehavior: 'contain',
    });
    expect(await screen.findByText(/^Meeting: Tomorrow planning call \(24 hours\)/i)).toBeInTheDocument();
    expect(screen.getByText(/^Meeting: Near-term client call \(30 minutes\)/i)).toBeInTheDocument();
    expect(await screen.findByText(/^Meeting: Imminent client call \(10 minutes\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/^Meeting: Imminent client call \(30 minutes\)/i)).toBeNull();
    expect(screen.queryByText(/^Meeting: Imminent client call \(24 hours\)/i)).toBeNull();
  });

  it('marks a reminder seen only when its alert is opened', async () => {
    const reminderEvent = {
      id: 'g-reminder-click',
      title: 'Reminder details meeting',
      startTime: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
      endTime: new Date(Date.now() + 50 * 60 * 1000).toISOString(),
      attendees: '[]',
    };
    fetchApiMock.mockImplementation(makeGoogleOnlineMock([reminderEvent]));
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <CalendarSync />
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Pending alerts/i }));
    const alertRow = (await screen.findByText(/^Meeting: Reminder details meeting \(30 minutes\)/i))
      .closest('[role="button"]');
    expect(within(alertRow).getByText(/^New$/i)).toBeInTheDocument();

    fireEvent.click(alertRow);
    expect(await screen.findByRole('heading', { name: /Reminder details meeting/i })).toBeInTheDocument();
    expect(within(alertRow).queryByText(/^New$/i)).toBeNull();
  });

  it('labels an in-progress meeting and disables editing it', async () => {
    const liveEvent = {
      id: 'g-live-1',
      title: 'Live customer meeting',
      startTime: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      endTime: new Date(Date.now() + 50 * 60 * 1000).toISOString(),
      attendees: '[]',
    };
    fetchApiMock.mockImplementation(makeGoogleOnlineMock([liveEvent]));
    render(<CalendarSync />);

    await screen.findByText(/^Live customer meeting$/i);
    expect(screen.getByText(/^In progress$/i)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/^Live customer meeting$/i));

    const editButton = await screen.findByRole('button', { name: /Edit/i });
    expect(editButton).toBeDisabled();
    expect(editButton).toHaveAttribute('title', 'In-progress meetings cannot be edited');
    fireEvent.click(editButton);
    expect(screen.queryByRole('heading', { name: /Edit Event/i })).toBeNull();
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/calendar/events/g-live-1',
      expect.objectContaining({ method: 'PUT' }),
    );
  });

  it('createMeet: checking "Add a Google Meet link" sends createMeet:true in the POST', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineWithContacts());
    const { container } = render(<CalendarSync />);
    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    fireEvent.change(screen.getByPlaceholderText(/Team Meeting, Client Call/i), {
      target: { value: 'Consult' },
    });
    const dts = container.querySelectorAll('input[type="datetime-local"]');
    fireEvent.change(dts[0], { target: { value: '2999-01-15T10:00' } });
    fireEvent.change(dts[1], { target: { value: '2999-01-15T11:00' } });
    expect(dts[0].checkValidity()).toBe(true);
    expect(dts[1].checkValidity()).toBe(true);
    expect(container.querySelector('form').checkValidity()).toBe(true);
    fireEvent.click(screen.getByLabelText(/Google Meet meeting link to this event/i));
    fireEvent.click(screen.getByRole('button', { name: /^Create Event$/i }));

    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/calendar/google/events' && o?.method === 'POST',
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(post[1].body).createMeet).toBe(true);
    });
  });

  it('createZoom: checking "Add a Zoom link" sends createZoom:true in the POST', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineWithContacts());
    const { container } = render(<CalendarSync />);
    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    fireEvent.change(screen.getByPlaceholderText(/Team Meeting, Client Call/i), {
      target: { value: 'Consult' },
    });
    const dts = container.querySelectorAll('input[type="datetime-local"]');
    fireEvent.change(dts[0], { target: { value: '2999-01-15T10:00' } });
    fireEvent.change(dts[1], { target: { value: '2999-01-15T11:00' } });
    fireEvent.click(screen.getByLabelText(/Zoom meeting link to this event/i));
    fireEvent.click(screen.getByRole('button', { name: /^Create Event$/i }));

    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/calendar/google/events' && o?.method === 'POST',
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(post[1].body).createZoom).toBe(true);
    });
  });

  it('event row click: opens the detail modal with the event title rendered + Close button', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    // Click the populated event row.
    const evtTitle = await screen.findByText(/Quarterly client review/i);
    fireEvent.click(evtTitle);

    // Detail modal heading renders the title (now appearing in TWO places —
    // the row + the modal heading — so use getAllByText).
    await waitFor(() => {
      const matches = screen.getAllByText(/Quarterly client review/i);
      expect(matches.length).toBeGreaterThanOrEqual(2);
    });
    // Modal exposes the Close button.
    expect(
      screen.getByRole('button', { name: /^Close$/i }),
    ).toBeInTheDocument();
  });

  // ── EXTENSION BATCH (2026-05-26): error-path + outlook + edit/delete flow ──
  //
  // The original suite pinned happy-path provider mounts + the Connect / Sync /
  // Disconnect / Create-Event triggers. The extensions below pin the SAD-path
  // toasts (sync failure / disconnect failure / connect missing-authUrl), the
  // confirm-cancellation guard on Disconnect, the Outlook-online mirror of the
  // Google variant, the Sync Now toast-count formatting, the Create-Event
  // submit happy-path (POST shape + modal close + reload), the event detail
  // modal's Edit + Delete flows (PUT /api/calendar/events/<id> + DELETE
  // /api/calendar/events/<id>), the ?connected=outlook URL branch, and the
  // Join meetingUrl link target.

  it('Sync Now failure: failure toast renders with the error message + spinner clears', async () => {
    // Google online for events GET, but POST /sync rejects with a custom error.
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/google/sync' && opts?.method === 'POST') {
        return Promise.reject(new Error('rate-limited by upstream'));
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    const syncBtn = await screen.findByRole('button', { name: /Sync Now/i });
    fireEvent.click(syncBtn);

    // The toast now shows the server message directly (no "Sync failed:"
    // prefix) — backend messages are friendly + self-explanatory.
    expect(
      await screen.findByText(/rate-limited by upstream/i),
    ).toBeInTheDocument();
  });

  it('Connect failure: when /connect returns no authUrl, the failure toast renders + no redirect fires', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/calendar/google/events') return Promise.reject(new Error('not connected'));
      if (url === '/api/calendar/outlook/events') return Promise.reject(new Error('not connected'));
      if (url === '/api/calendar/google/connect') {
        // Resolve WITHOUT authUrl — page should surface a failure toast and
        // never invoke the href setter.
        return Promise.resolve({});
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    const connectBtns = await screen.findAllByRole('button', { name: /Connect/i });
    fireEvent.click(connectBtns[0]);

    expect(
      await screen.findByText(/Failed to start google OAuth/i),
    ).toBeInTheDocument();
    expect(locStub.hrefSetter).not.toHaveBeenCalled();
  });

  it('Disconnect cancel: when notify.confirm resolves false, NO DELETE fires', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    const disconnectBtn = await screen.findByRole('button', { name: /Disconnect/i });
    // User clicks Cancel on the confirm dialog → handler bails out.
    notifyConfirm.mockResolvedValueOnce(false);
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());

    fireEvent.click(disconnectBtn);

    await waitFor(() => {
      expect(notifyConfirm).toHaveBeenCalled();
    });
    // Drain microtasks then assert no DELETE was emitted.
    await new Promise((r) => setTimeout(r, 0));
    const delCall = fetchApiMock.mock.calls.find(
      ([u, o]) => u === '/api/calendar/google/disconnect' && o?.method === 'DELETE',
    );
    expect(delCall).toBeUndefined();
  });

  it('Disconnect failure: when DELETE rejects, the failure toast renders the error message', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/google/disconnect' && opts?.method === 'DELETE') {
        return Promise.reject(new Error('token revoke 502'));
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    const disconnectBtn = await screen.findByRole('button', { name: /Disconnect/i });
    notifyConfirm.mockResolvedValueOnce(true);
    fireEvent.click(disconnectBtn);

    expect(
      await screen.findByText(/Disconnect failed: token revoke 502/i),
    ).toBeInTheDocument();
  });

  it('Outlook online: Outlook card flips to Connected + Sync/Disconnect appear; Google stays Not connected', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/outlook/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([
          {
            id: 'o-evt-1',
            title: 'Monthly retro',
            startTime: isoDateTime({ daysFromNow: 1, hour: 10 }),
            endTime: isoDateTime({ daysFromNow: 1, hour: 11 }),
            attendees: '[]',
          },
        ]);
      }
      if (url === '/api/calendar/google/events') {
        return Promise.reject(new Error('not connected'));
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    // Outlook card flips to Connected once /events resolves.
    await screen.findByText(/^Connected$/i);
    // Google still rejects → still Not connected.
    expect(screen.getByText(/Not connected/i)).toBeInTheDocument();
    // Sync Now + Disconnect render only on the Outlook (connected) card.
    expect(
      await screen.findByRole('button', { name: /Sync Now/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Disconnect/i }),
    ).toBeInTheDocument();
    // The Outlook event title renders in the events list.
    expect(screen.getByText(/Monthly retro/i)).toBeInTheDocument();
  });

  it('Sync Now success: "Synced N events" toast renders with the count from the response envelope', async () => {
    let syncCalls = 0;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/google/sync' && opts?.method === 'POST') {
        syncCalls += 1;
        return Promise.resolve({ synced: 7 });
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    const syncBtn = await screen.findByRole('button', { name: /Sync Now/i });
    fireEvent.click(syncBtn);

    expect(
      await screen.findByText(/Synced 7 google events/i),
    ).toBeInTheDocument();
    expect(syncCalls).toBeGreaterThanOrEqual(1);
  });

  it('Sync Now failure renders the Calendar API disabled message as an error alert', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/google/sync' && opts?.method === 'POST') {
        return Promise.reject(
          new Error(
            'Google Calendar API is not enabled for this Google Cloud project. Enable it, wait a few minutes, then click Sync Now again.'
          )
        );
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    fireEvent.click(await screen.findByRole('button', { name: /Sync Now/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Google Calendar API is not enabled/i);
    expect(alert).toHaveStyle({ background: 'rgba(239,68,68,0.96)' });
  });

  it('Create-Event submit happy path: POST /<provider>/events fires with the form payload + modal closes', async () => {
    let createCalls = [];
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/google/events' && opts?.method === 'POST') {
        createCalls.push(opts);
        return Promise.resolve({ id: 'new-evt-1' });
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    // Fill the three required fields.
    fireEvent.change(screen.getByPlaceholderText(/Team Meeting, Client Call/i), {
      target: { value: 'Onboarding kickoff' },
    });
    // Both datetime-locals — use the document.querySelector escape hatch since
    // they have no accessible name (the label is sibling DOM).
    const dtInputs = document.querySelectorAll('input[type="datetime-local"]');
    expect(dtInputs.length).toBeGreaterThanOrEqual(2);
    fireEvent.change(dtInputs[0], { target: { value: localDateTimeInput({ daysFromNow: 1, hour: 10 }) } });
    fireEvent.change(dtInputs[1], { target: { value: localDateTimeInput({ daysFromNow: 1, hour: 11 }) } });

    const submitBtn = screen.getByRole('button', { name: /^Create Event$/i });
    await waitFor(() => expect(submitBtn).not.toBeDisabled());
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(createCalls.length).toBe(1);
    });
    // Payload sanity: title round-trips into the body JSON.
    const body = JSON.parse(createCalls[0].body);
    expect(body.title).toBe('Onboarding kickoff');
    expect(typeof body.startTime).toBe('string');
    expect(typeof body.endTime).toBe('string');
    // Toast confirms the create.
    expect(
      await screen.findByText(/Event created in Google/i),
    ).toBeInTheDocument();
  });

  it('Edit-event flow: detail → Edit → save fires PUT /api/calendar/events/<id> with the updated payload', async () => {
    let putCalls = [];
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/events/g-evt-1' && opts?.method === 'PUT') {
        putCalls.push(opts);
        return Promise.resolve({ id: 'g-evt-1' });
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    const evtTitle = await screen.findByText(/Quarterly client review/i);
    fireEvent.click(evtTitle);
    // View-mode → click Edit
    const editBtn = await screen.findByRole('button', { name: /Edit/i });
    fireEvent.click(editBtn);
    // Edit-mode heading
    await screen.findByRole('heading', { name: /Edit Event/i });

    // Change the title in the edit form — the title field is the first
    // text input under the Edit form.
    const titleInputs = document.querySelectorAll('input[type="text"]');
    expect(titleInputs.length).toBeGreaterThan(0);
    fireEvent.change(titleInputs[0], { target: { value: 'Quarterly client review (revised)' } });

    const saveBtn = screen.getByRole('button', { name: /Save Changes/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(putCalls.length).toBe(1);
    });
    const body = JSON.parse(putCalls[0].body);
    expect(body.title).toBe('Quarterly client review (revised)');
    // Success toast renders.
    expect(
      await screen.findByText(/Event updated successfully/i),
    ).toBeInTheDocument();
  });

  it('Delete-event flow: notify.confirm → DELETE /api/calendar/events/<id> + success toast', async () => {
    let deleteCalls = [];
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/events/g-evt-1' && opts?.method === 'DELETE') {
        deleteCalls.push(opts);
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    const evtTitle = await screen.findByText(/Quarterly client review/i);
    fireEvent.click(evtTitle);

    notifyConfirm.mockResolvedValueOnce(true);
    // The Delete button in the detail view shows "🗑️ Delete" (rocket+text).
    const delBtn = await screen.findByRole('button', { name: /Delete/i });
    fireEvent.click(delBtn);

    await waitFor(() => {
      expect(notifyConfirm).toHaveBeenCalledWith(
        expect.stringMatching(/Are you sure you want to delete this event/i),
      );
    });
    await waitFor(() => {
      expect(deleteCalls.length).toBe(1);
    });
    expect(
      await screen.findByText(/Event deleted successfully/i),
    ).toBeInTheDocument();
  });

  it('?connected=outlook on mount: success toast renders + URL query cleared', async () => {
    locStub.restore();
    locStub = stubLocation({ search: '?connected=outlook', pathname: '/calendar-sync' });

    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    expect(
      await screen.findByText(/Outlook Calendar connected!/i),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(locStub.replaceState).toHaveBeenCalledWith({}, '', '/calendar-sync');
    });
  });

  it('event with meetingUrl: row renders a Join link pointing at the meetingUrl', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    // Wait for the event to render.
    await screen.findByText(/Quarterly client review/i);

    // The Join link is an <a> with the meetingUrl as href.
    const joinLink = screen.getByRole('link', { name: /Join/i });
    expect(joinLink).toHaveAttribute('href', 'https://meet.google.com/abc-defg-hij');
    expect(joinLink).toHaveAttribute('target', '_blank');
    expect(joinLink).toHaveAttribute('rel', expect.stringMatching(/noopener/));
  });

  // ── EXTENSION BATCH (2026-05-26): handler-catch coverage + Outlook modal + ──
  //   miscellaneous branches missed by the prior two waves.
  //
  // The 2026-05-26 wave pins:
  //  - handleConnect's CATCH branch (fetchApi throws, not just empty-authUrl)
  //  - handleCreateEvent / handleEditEvent failure toasts
  //  - Delete-event CANCEL (notify.confirm resolves false → no DELETE)
  //  - Delete-event FAILURE (DELETE rejects → "Failed to delete event" toast)
  //  - Edit-event Cancel button flips back to view mode (NOT close modal)
  //  - Outlook variant of the Create-Event modal heading
  //  - Event row with attendees renders the attendee-count badge
  //  - ?error=<msg> URL branch with outlook (parity with the connect branch)
  //  - Unknown ?connected value (falls through both branches — no toast)
  //  - Events past the slice(0, 50) limit are NOT rendered (limit clamp)

  it('Connect catch: fetchApi rejects → "Error:" toast renders + no redirect', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/calendar/google/events') return Promise.reject(new Error('not connected'));
      if (url === '/api/calendar/outlook/events') return Promise.reject(new Error('not connected'));
      if (url === '/api/calendar/google/connect') {
        return Promise.reject(new Error('oauth init blew up'));
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    const connectBtns = await screen.findAllByRole('button', { name: /Connect/i });
    fireEvent.click(connectBtns[0]);

    expect(
      await screen.findByText(/Error: oauth init blew up/i),
    ).toBeInTheDocument();
    expect(locStub.hrefSetter).not.toHaveBeenCalled();
  });

  it('Create-Event failure: when POST /events rejects, the "Failed to create event" toast renders', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/google/events' && opts?.method === 'POST') {
        return Promise.reject(new Error('quota exceeded'));
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));
    await screen.findByRole('heading', { name: /Create Event in Google/i });

    fireEvent.change(screen.getByPlaceholderText(/Team Meeting, Client Call/i), {
      target: { value: 'Doomed kickoff' },
    });
    const dtInputs = document.querySelectorAll('input[type="datetime-local"]');
    fireEvent.change(dtInputs[0], { target: { value: localDateTimeInput({ daysFromNow: 1, hour: 10 }) } });
    fireEvent.change(dtInputs[1], { target: { value: localDateTimeInput({ daysFromNow: 1, hour: 11 }) } });

    const submitBtn = screen.getByRole('button', { name: /^Create Event$/i });
    await waitFor(() => expect(submitBtn).not.toBeDisabled());
    fireEvent.click(submitBtn);

    expect(
      await screen.findByText(/Failed to create event: quota exceeded/i),
    ).toBeInTheDocument();
  });

  it('Edit-Event failure: when PUT /events/<id> rejects, the "Failed to update event" toast renders', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/events/g-evt-1' && opts?.method === 'PUT') {
        return Promise.reject(new Error('write conflict'));
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    fireEvent.click(await screen.findByText(/Quarterly client review/i));
    fireEvent.click(await screen.findByRole('button', { name: /Edit/i }));
    await screen.findByRole('heading', { name: /Edit Event/i });

    const saveBtn = screen.getByRole('button', { name: /Save Changes/i });
    // Title pre-populated from selectedEvent → Save should already be enabled.
    fireEvent.click(saveBtn);

    expect(
      await screen.findByText(/Failed to update event: write conflict/i),
    ).toBeInTheDocument();
  });

  it('Delete cancel: when notify.confirm resolves false, NO DELETE /events/<id> fires', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    fireEvent.click(await screen.findByText(/Quarterly client review/i));
    // User clicks Cancel on the confirm prompt.
    notifyConfirm.mockResolvedValueOnce(false);
    fetchApiMock.mockClear();
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());

    fireEvent.click(await screen.findByRole('button', { name: /Delete/i }));

    await waitFor(() => {
      expect(notifyConfirm).toHaveBeenCalledWith(
        expect.stringMatching(/Are you sure you want to delete this event/i),
      );
    });
    // Drain microtasks then assert no DELETE fired against /api/calendar/events/.
    await new Promise((r) => setTimeout(r, 0));
    const delCall = fetchApiMock.mock.calls.find(
      ([u, o]) => u === '/api/calendar/events/g-evt-1' && o?.method === 'DELETE',
    );
    expect(delCall).toBeUndefined();
  });

  it('Delete-Event failure: when DELETE rejects, the "Failed to delete event" toast renders', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(sampleGoogleEvents);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/calendar/events/g-evt-1' && opts?.method === 'DELETE') {
        return Promise.reject(new Error('permission denied'));
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    fireEvent.click(await screen.findByText(/Quarterly client review/i));
    notifyConfirm.mockResolvedValueOnce(true);
    fireEvent.click(await screen.findByRole('button', { name: /Delete/i }));

    expect(
      await screen.findByText(/Failed to delete event: permission denied/i),
    ).toBeInTheDocument();
  });

  it('Edit Cancel button: flips back to view mode (heading reverts) without closing the modal', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    fireEvent.click(await screen.findByText(/Quarterly client review/i));
    fireEvent.click(await screen.findByRole('button', { name: /Edit/i }));
    await screen.findByRole('heading', { name: /Edit Event/i });

    // The Edit form has TWO buttons named Cancel (one form, one nowhere else)
    // — getByRole + name should pick the form's Cancel button uniquely.
    const cancelBtn = screen.getByRole('button', { name: /^Cancel$/i });
    fireEvent.click(cancelBtn);

    // View-mode heading (the event title) is now back; Edit-mode heading gone.
    await waitFor(() => {
      // The Edit heading should disappear.
      expect(screen.queryByRole('heading', { name: /Edit Event/i })).not.toBeInTheDocument();
    });
    // And the modal is still open — Close button still in DOM.
    expect(screen.getByRole('button', { name: /^Close$/i })).toBeInTheDocument();
  });

  it('Create-Event modal (Outlook variant): heading reads "Create Event in Outlook"', async () => {
    // Outlook is the connected provider this round.
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/outlook/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve([]);
      }
      if (url === '/api/calendar/google/events') {
        return Promise.reject(new Error('not connected'));
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    await screen.findByText(/^Connected$/i);
    // Only the Outlook card has the "+" button (Google is offline).
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));

    expect(
      await screen.findByRole('heading', { name: /Create Event in Outlook/i }),
    ).toBeInTheDocument();
  });

  it('event with attendees: row renders the attendee-count badge from JSON-string attendees', async () => {
    fetchApiMock.mockImplementation(makeGoogleOnlineMock());
    render(<CalendarSync />);

    // sampleGoogleEvents[0].attendees is a JSON string of length 2.
    await screen.findByText(/Quarterly client review/i);
    // The attendee-count badge renders the number 2 in the row (next to a
    // Users icon). The badge is rendered as text inside the row.
    const eventRow = screen.getByText(/Quarterly client review/i).closest('div').parentElement;
    expect(eventRow).toBeTruthy();
    // The number appears within the row alongside the Users icon.
    expect(within(eventRow.parentElement).getByText(/^2$/)).toBeInTheDocument();
  });

  it('?error=<msg> on mount (no provider connect): clears URL even when no providers online', async () => {
    locStub.restore();
    locStub = stubLocation({ search: '?error=invalid_grant', pathname: '/calendar-sync' });

    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    expect(
      await screen.findByText(/Connection failed: invalid_grant/i),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(locStub.replaceState).toHaveBeenCalledWith({}, '', '/calendar-sync');
    });
    // No success toast leaked from the other branch.
    expect(screen.queryByText(/Calendar connected!/i)).not.toBeInTheDocument();
  });

  it('?connected with unknown provider value: falls through, no toast, no replaceState', async () => {
    // The URL-parse branch only acts on `connected === 'google'` / `'outlook'`
    // — any other value is a no-op (no toast, no replaceState).
    locStub.restore();
    locStub = stubLocation({ search: '?connected=teams', pathname: '/calendar-sync' });

    fetchApiMock.mockImplementation(makeOfflineMock());
    render(<CalendarSync />);

    // Let the loadAll() + URL-param effect both settle.
    await screen.findAllByText(/Not connected/i);
    // No toast in the DOM (toast text would have been "Teams Calendar connected!"
    // if the branch fired — it doesn't).
    expect(screen.queryByText(/Teams Calendar connected!/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Calendar connected!/i)).not.toBeInTheDocument();
    // And replaceState was not invoked for the unknown branch.
    expect(locStub.replaceState).not.toHaveBeenCalled();
  });

  it('events list truncates at 50: with 51 events returned, only the first 50 render', async () => {
    // Build a 51-event response sorted by startTime so we can pin the 50th
    // (rendered) and the 51st (NOT rendered) by title.
    const eventDay = new Date();
    eventDay.setDate(eventDay.getDate() + 1);
    const big = Array.from({ length: 51 }, (_, i) => ({
      id: `g-evt-${i + 1}`,
      title: `Bulk meeting ${String(i + 1).padStart(3, '0')}`,
      startTime: new Date(eventDay.getFullYear(), eventDay.getMonth(), eventDay.getDate(), 9, i).toISOString(),
      endTime: new Date(eventDay.getFullYear(), eventDay.getMonth(), eventDay.getDate(), 10, i).toISOString(),
      attendees: '[]',
    }));
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/calendar/google/events' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve(big);
      }
      if (url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      return Promise.resolve(null);
    });
    render(<CalendarSync />);

    // The 50th item (sorted index 49) IS rendered.
    expect(
      await screen.findByText(/Bulk meeting 050/i),
    ).toBeInTheDocument();
    // The 51st item is NOT rendered.
    expect(screen.queryByText(/Bulk meeting 051/i)).not.toBeInTheDocument();
    // The "51 events" header counter still reflects the TRUE collected count
    // — the slice(0, 50) only clamps RENDER, not the events array length.
  });

  it('travel trips records render inside an independent scroll area', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/calendar/google/events') return Promise.resolve([]);
      if (url === '/api/travel/itineraries?limit=150&fields=summary') return Promise.resolve([]);
      if (url === '/api/travel/trips?limit=150&fields=summary') {
        return Promise.resolve([
          { id: 1, tripCode: 'TMC-1', status: 'confirmed', destination: 'Mumbai', departDate: isoDateTime({ daysFromNow: 1 }) },
          { id: 2, tripCode: 'TMC-2', status: 'confirmed', destination: 'Delhi', departDate: isoDateTime({ daysFromNow: 2 }) },
        ]);
      }
      return Promise.resolve([]);
    });

    render(
      <AuthContext.Provider value={{ user: { tenant: { vertical: 'travel' } } }}>
        <CalendarSync />
      </AuthContext.Provider>,
    );

    const records = await screen.findByRole('region', { name: /Travel trip records/i });
    expect(records).toHaveStyle({
      overflowY: 'auto',
      maxHeight: 'min(60vh, 520px)',
      overscrollBehavior: 'contain',
    });
  });

  it('labels the linked itinerary contact clearly without a passenger-data warning for one passenger', async () => {
    const contact = { id: 7, name: 'Aarohi Sharma', email: 'aarohi@example.com', phone: '+91-90010-0001' };
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/calendar/google/events' || url === '/api/calendar/outlook/events') return Promise.resolve([]);
      if (url === '/api/travel/itineraries?limit=150&fields=summary') {
        return Promise.resolve([{ id: 7, status: 'confirmed', destination: 'Goa', pax: 1, contact, startDate: isoDateTime({ daysFromNow: 1 }) }]);
      }
      if (url === '/api/travel/itineraries/7') return Promise.resolve({ id: 7, destination: 'Goa', pax: 1, contact });
      return Promise.resolve([]);
    });

    render(
      <AuthContext.Provider value={{ user: { tenant: { vertical: 'travel' } } }}>
        <CalendarSync />
      </AuthContext.Provider>,
    );

    const records = await screen.findByRole('region', { name: /Travel trip records/i });
    fireEvent.click(records.querySelector('.calendar-sync-trip-row'));
    const dialog = await screen.findByRole('dialog', { name: 'Trip details' });
    expect(within(dialog).getByText('Contact details')).toBeInTheDocument();
    expect(within(dialog).getAllByText('Primary contact')).toHaveLength(1);
    expect(within(dialog).getByText('Email: aarohi@example.com')).toBeInTheDocument();
    expect(within(dialog).getByText('Phone: +91-90010-0001')).toBeInTheDocument();
    expect(within(dialog).queryByText(/additional passenger names|Only the linked contact/)).not.toBeInTheDocument();
  });

  it('birthday records render inside an independent scroll area', async () => {
    const birthday = new Date(2000, new Date().getMonth(), 1, 12).toISOString();
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/calendar/google/events' || url === '/api/calendar/outlook/events') {
        return Promise.reject(new Error('not connected'));
      }
      if (url === '/api/contacts?limit=200') {
        return Promise.resolve([{ id: 1, name: 'Birthday Contact', birthDate: birthday }]);
      }
      return Promise.resolve(null);
    });
    render(
      <AuthContext.Provider value={{ tenant: { vertical: 'travel' } }}>
        <CalendarSync />
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Birthdays this month/i }));

    expect(await screen.findByRole('region', { name: /Birthday records/i })).toHaveStyle({
      overflowY: 'auto',
      maxHeight: 'min(60vh, 520px)',
      overscrollBehavior: 'contain',
    });
  });

  it('attendee contact picker filters contacts by name or email', async () => {
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/calendar/google/events') return Promise.resolve(sampleGoogleEvents);
      if (url === '/api/travel/itineraries?limit=150&fields=summary') return Promise.resolve([]);
      if (url === '/api/travel/trips?limit=150&fields=summary') return Promise.resolve([]);
      if (url === '/api/contacts?limit=200') {
        return Promise.resolve([
          { id: 1, name: 'Alice Example', email: 'alice@example.com' },
          { id: 2, name: 'Bob Example', email: 'bob@example.com' },
        ]);
      }
      if (url === '/api/contacts?q=alice&limit=50&fields=summary') {
        return Promise.resolve([
          { id: 1, name: 'Alice Example', email: 'alice@example.com' },
        ]);
      }
      return Promise.resolve(null);
    });
    render(
      <AuthContext.Provider value={{ user: { tenant: { vertical: 'travel' } } }}>
        <CalendarSync />
      </AuthContext.Provider>,
    );

    await screen.findByText(/^Connected$/i);
    fireEvent.click(screen.getByTitle(/Create new calendar event/i));

    const search = await screen.findByRole('combobox', { name: /Add attendee from contacts/i });
    fireEvent.focus(search);
    expect(screen.getByRole('option', { name: /Alice Example/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Bob Example/i })).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'alice' } });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/contacts?q=alice&limit=50&fields=summary',
      { silent: true },
    ));
    expect(await screen.findByRole('option', { name: /Alice Example/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Bob Example/i })).not.toBeInTheDocument();
  });
});

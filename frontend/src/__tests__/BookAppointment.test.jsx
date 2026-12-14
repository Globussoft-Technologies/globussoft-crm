/**
 * BookAppointment.test.jsx — vitest + RTL coverage for the wellness
 * appointment booking page (frontend/src/pages/wellness/BookAppointment.jsx).
 *
 * Focus: the date/time past-booking validation added in the upload/passport
 * branch. Three layers are pinned:
 *   1. `min` attribute on the date input equals today's local date (not UTC).
 *   2. `filterPastSlots` — past time slots are removed from the dropdown when
 *      today's date is selected; all slots appear for a future date.
 *   3. Submit guard — `handleBookAppointment` calls notify.error and does NOT
 *      call the API when the selected date+time is in the past.
 *
 * Timer strategy: `vi.useFakeTimers({ toFake: ['Date'] })` — fakes only
 * `Date` so `new Date()` in filterPastSlots/todayLocalDate returns the pinned
 * value, while `setTimeout`/`setInterval` remain real so RTL's internal
 * `waitFor` polling and `findBy*` queries work without manual timer-advance.
 *
 * Query strategy: the form's date input and time select have NO htmlFor/id
 * association, so getByLabelText is unreliable for them. We use direct DOM
 * selectors (container.querySelector / querySelectorAll) which are stable
 * regardless of ARIA association state or disabled status.
 *
 * Mocking discipline (per CLAUDE.md RTL standing rules):
 *   - `fetchApi` mocked at `../utils/api` with a stable vi.fn().
 *   - `notifyObj` is a STABLE module-level reference (fresh-per-call objects
 *     cause useCallback dep churn → infinite re-render loop).
 *   - `AuthContext` is provided via the real Provider wrapper.
 *
 * Path: flat __tests__/BookAppointment.test.jsx — matches sibling convention.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// ── Stable notify reference ──────────────────────────────────────────────────
const notifyError = vi.fn();
const notifySuccess = vi.fn();
const notifyObj = {
  error: notifyError,
  success: notifySuccess,
  info: vi.fn(),
  confirm: vi.fn(() => Promise.resolve(true)),
};
vi.mock('../utils/notify', () => ({ useNotify: () => notifyObj }));

// ── fetchApi — controlled per-test ───────────────────────────────────────────
const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

// AuthContext comes from the real App module; wrap with its Provider in render.
import { AuthContext } from '../App';
import BookAppointment from '../pages/wellness/BookAppointment';

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Default fetchApi: all 4 load calls resolve immediately so loading clears. */
function installDefaultMock({
  doctors = [],
  services = [],
  appointments = [],
  memberships = [],
  packages = [],
  patientSearchResults = [],
  patientContext = null,
  createdPatient = { id: 73, name: 'Walk-in Patient', phone: '9876543210', email: '' },
} = {}) {
  fetchApiMock.mockImplementation((url, options = {}) => {
    if (url.includes('/api/wellness/doctors/availability')) return Promise.resolve(doctors);
    if (/\/api\/wellness\/doctors\/\d+\/time-slots/.test(url)) {
      return Promise.resolve({ available: true, slots: ['11:00'] });
    }
    if (url.includes('/api/wellness/services'))             return Promise.resolve(services);
    if (url.includes('/api/wellness/appointments/my-memberships')) return Promise.resolve(memberships);
    if (url.includes('/api/wellness/appointments/my-packages')) return Promise.resolve(packages);
    if (url.includes('/api/wellness/appointments/my'))      return Promise.resolve(appointments);
    if (url.includes('/api/wellness/appointments/booking-patients?q=')) {
      return Promise.resolve({ patients: patientSearchResults });
    }
    if (/\/api\/wellness\/appointments\/booking-patients\/\d+\/context/.test(url)) {
      return Promise.resolve(patientContext || { patient: null, memberships: [], packages: [], appointments: [] });
    }
    if (url === '/api/wellness/appointments/booking-patients' && options.method === 'POST') {
      return Promise.resolve(createdPatient);
    }
    if (url === '/api/wellness/appointments/book-for-patient' && options.method === 'POST') {
      return Promise.resolve({ success: true, appointment: { doctorAssigned: false, doctorName: 'Pending assignment' } });
    }
    return Promise.resolve({});
  });
}

const SAMPLE_APPOINTMENT = {
  id: 101,
  doctorAssigned: true,
  doctorName: 'Priya Sharma',
  serviceName: 'Skin consultation',
  status: 'booked',
  appointmentDate: '2026-07-08T11:00:00.000Z',
  reason: 'Routine follow-up',
};

/**
 * Render the page and return { container, getDateInput, getTimeSelect }.
 * The date input is the only `input[type="date"]` on the page.
 * Time is a searchable combobox, addressed by its accessible name.
 */
function renderPage({ user = { id: 1, name: 'Test Patient' }, initialEntry = '/wellness/book' } = {}) {
  const { container } = render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthContext.Provider value={{ user }}>
        <BookAppointment />
      </AuthContext.Provider>
    </MemoryRouter>
  );

  const getDateInput  = () => container.querySelector('input[type="date"]');
  const getTimeSelect = () => container.querySelector('[aria-label="Appointment time"]');

  return { container, getDateInput, getTimeSelect };
}

// ── Setup / teardown ─────────────────────────────────────────────────────────
beforeEach(() => {
  notifyError.mockClear();
  notifySuccess.mockClear();
  notifyObj.info.mockClear();
  notifyObj.confirm.mockClear();
  fetchApiMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

// ─────────────────────────────────────────────────────────────────────────────
describe('<BookAppointment /> — page chrome', () => {
  it('stops the shared page scroll at the cards while keeping appointment-list scrolling', async () => {
    installDefaultMock({ appointments: [SAMPLE_APPOINTMENT] });
    const { container } = render(
      <MemoryRouter initialEntries={['/wellness/book-appointment']}>
        <AuthContext.Provider value={{ user: { id: 1, name: 'Test Patient' } }}>
          <main data-tour="page-content"><BookAppointment /></main>
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    await screen.findByTestId('my-appointments-scroll');

    const main = container.querySelector('main');
    const page = main.firstElementChild;
    Object.defineProperty(main, 'clientHeight', { configurable: true, value: 708 });
    main.getBoundingClientRect = () => ({ top: 65 });
    page.getBoundingClientRect = () => ({ bottom: 575 });
    main.scrollTop = 409;

    fireEvent.scroll(main);

    expect(main.scrollTop).toBe(211);
    expect(screen.getByTestId('my-appointments-scroll')).toHaveStyle({
      maxHeight: '60vh',
      overflowY: 'auto',
    });
  });

  it('renders the "Book an Appointment" heading once loading completes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    installDefaultMock();
    renderPage();
    expect(await screen.findByRole('heading', { name: /Book an Appointment/i })).toBeInTheDocument();
  });

  it('shows "Loading..." while the initial fetches are in flight', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    fetchApiMock.mockImplementation(() => new Promise(() => {})); // never resolves
    renderPage();
    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });
});

describe('<BookAppointment /> — staff booking on behalf of a patient', () => {
  const staffUser = { id: 7, name: 'Clinic Admin', role: 'ADMIN', userType: 'STAFF' };
  const patient = { id: 42, name: 'Anita Sharma', phone: '9876543210', email: 'anita@example.com' };
  const patientContext = {
    patient,
    memberships: [{ id: 8, planName: 'Wellness Membership', endDate: '2026-12-31T00:00:00.000Z' }],
    packages: [{
      id: 9,
      name: 'Six-session facial package',
      serviceId: 21,
      service: { id: 21, name: 'Advanced Acne Facial' },
      totalSessions: 6,
      completedSessions: 1,
      status: 'active',
    }],
    appointments: [],
  };

  it('keeps patient self-booking free of staff patient and package controls', async () => {
    installDefaultMock();
    renderPage({ user: { id: 1, name: 'Customer', role: 'USER', userType: 'CUSTOMER' } });

    await screen.findByRole('heading', { name: /Book an Appointment/i });
    expect(screen.queryByRole('combobox', { name: 'Search patients' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Package' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Preferred doctor' })).toBeInTheDocument();
    expect(screen.getByText(/Our team will assign a doctor/)).toBeInTheDocument();
    expect(screen.getByText('My Appointments')).toBeInTheDocument();
  });

  it('shows the logged-in USER their own memberships and packages without patient controls', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    const assignedPackage = {
      id: 29,
      name: 'My assigned package',
      totalSessions: 5,
      completedSessions: 1,
      serviceId: 21,
      service: { id: 21, name: 'Skin consultation' },
    };
    installDefaultMock({
      memberships: [{ id: 18, planName: 'My membership', endDate: '2027-01-01T00:00:00.000Z' }],
      packages: [assignedPackage],
      services: [{ id: 21, name: 'Skin consultation', basePrice: 1500 }],
    });
    const { container, getDateInput } = renderPage({
      user: { id: 17, name: 'Demo User', role: 'USER', userType: 'STAFF' },
    });

    await screen.findByRole('heading', { name: /Book an Appointment/i });
    expect(screen.queryByRole('combobox', { name: 'Search patients' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add walk-in patient' })).toBeNull();
    expect(screen.queryByRole('link', { name: /Manage memberships/i })).toBeNull();
    expect(screen.getByText('My Appointments')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Package' })).toHaveTextContent('My assigned package');
    expect(screen.getByRole('combobox', { name: 'Membership' })).toHaveTextContent('My membership');
    expect(fetchApiMock).toHaveBeenCalledWith('/api/wellness/appointments/my-packages');

    fireEvent.change(screen.getByRole('combobox', { name: 'Package' }), { target: { value: '29' } });
    fireEvent.change(container.querySelector('textarea'), { target: { value: 'Package follow-up' } });
    fireEvent.change(getDateInput(), { target: { value: '2026-07-08' } });
    const timeInput = screen.getByRole('combobox', { name: 'Appointment time' });
    fireEvent.mouseDown(timeInput);
    fireEvent.focus(timeInput);
    fireEvent.click(await screen.findByRole('option', { name: '11:00' }));
    const phone = screen.getByRole('textbox', { name: /phone number/i });
    expect(phone).toBeRequired();
    expect(screen.getByText('+91', { exact: true })).toBeVisible();
    fireEvent.change(phone, { target: { value: 'abc9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Appointment' }));
    expect(fetchApiMock.mock.calls.some(([url]) => url.endsWith('/appointments/book'))).toBe(false);
    fireEvent.change(phone, { target: { value: '+91 98765 43210' } });
    expect(screen.queryByText('+91', { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Appointment' }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([url, options]) => (
        url === '/api/wellness/appointments/book' && options?.method === 'POST'
      ));
      expect(call).toBeTruthy();
      expect(JSON.parse(call[1].body)).toEqual(expect.objectContaining({
        phone: '+919876543210',
        treatmentPlanId: 29,
        serviceId: 21,
        appointmentDate: '2026-07-08',
        appointmentTime: '11:00',
      }));
      expect(JSON.parse(call[1].body)).not.toHaveProperty('patientId');
    });
  });

  it('keeps patient mode for a custom staff role explicitly routed to staff booking', async () => {
    installDefaultMock();
    renderPage({ user: {
      id: 23,
      name: 'Reception Staff',
      role: 'USER',
      userType: 'STAFF',
      roles: ['RECEPTIONIST'],
      permissions: ['book_appointment.write'],
    }, initialEntry: '/wellness/book-appointment?mode=staff' });

    expect(await screen.findByRole('combobox', { name: 'Search patients' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add walk-in patient' })).toBeInTheDocument();
  });

  it('keeps a regular USER in self-booking even when appointment write is granted and staff mode is requested', async () => {
    installDefaultMock();
    renderPage({ user: {
      id: 24,
      name: 'Demo User',
      role: 'USER',
      userType: 'STAFF',
      roles: ['USER'],
      permissions: ['book_appointment.write'],
    }, initialEntry: '/wellness/book-appointment?mode=staff' });

    await screen.findByRole('heading', { name: /Book an Appointment/i });
    expect(screen.queryByRole('combobox', { name: 'Search patients' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add walk-in patient' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Preferred doctor' })).toBeInTheDocument();
  });

  it('prefills the selected doctor, date and time from a calendar booking link', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    installDefaultMock({
      doctors: [{ id: 11, name: 'Anjali', wellnessRole: 'doctor', specialty: 'Dermatology', available: true }],
    });
    const { getDateInput, getTimeSelect } = renderPage({
      user: staffUser,
      initialEntry: '/wellness/book-appointment?doctorId=11&date=2026-07-08&time=18%3A00',
    });

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    expect(getDateInput()).toHaveValue('2026-07-08');
    expect(getTimeSelect()).toHaveValue('18:00');
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Assign doctor' }))
        .toHaveValue('Dr. Anjali — Dermatology');
    });
  });

  it('searches for a patient, loads their membership/package and books the selected package', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    installDefaultMock({
      doctors: [{ id: 11, name: 'Anjali', wellnessRole: 'doctor', specialty: 'Dermatology', available: true }],
      services: [{ id: 21, name: 'Advanced Acne Facial', basePrice: 6999 }],
      patientSearchResults: [patient],
      patientContext,
    });
    const { container } = renderPage({ user: staffUser });

    const search = await screen.findByRole('combobox', { name: 'Search patients' });
    fireEvent.change(search, { target: { value: 'Anita' } });
    fireEvent.click(await screen.findByRole('option', { name: /Anita Sharma/ }));

    expect(await screen.findByTestId('booking-selected-patient')).toHaveTextContent('Anita Sharma');
    expect(screen.getByRole('combobox', { name: 'Assign doctor' })).toBeInTheDocument();
    expect(screen.getByText(/Select a doctor to assign this appointment now/)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Package' })).toHaveTextContent('Six-session facial package');
      expect(screen.getByRole('combobox', { name: 'Membership' })).toHaveTextContent('Wellness Membership');
    });

    fireEvent.change(screen.getByRole('combobox', { name: 'Package' }), { target: { value: '9' } });
    fireEvent.change(container.querySelector('textarea'), { target: { value: 'Walk-in consultation' } });
    fireEvent.change(container.querySelector('input[type="date"]'), { target: { value: '2026-07-08' } });
    const doctorInput = screen.getByRole('combobox', { name: 'Assign doctor' });
    fireEvent.mouseDown(doctorInput);
    fireEvent.focus(doctorInput);
    fireEvent.click(await screen.findByRole('option', { name: /Anjali.*Dermatology/ }));
    const timeInput = screen.getByRole('combobox', { name: 'Appointment time' });
    fireEvent.mouseDown(timeInput);
    fireEvent.focus(timeInput);
    fireEvent.click(await screen.findByRole('option', { name: '11:00' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Appointment' }));

    await waitFor(() => {
      const call = fetchApiMock.mock.calls.find(([url, options]) => (
        url === '/api/wellness/appointments/book-for-patient' && options?.method === 'POST'
      ));
      expect(call).toBeTruthy();
      expect(JSON.parse(call[1].body)).toEqual(expect.objectContaining({
        patientId: 42,
        treatmentPlanId: 9,
        serviceId: 21,
        doctorId: 11,
        appointmentDate: '2026-07-08',
        appointmentTime: '11:00',
        reason: 'Walk-in consultation',
      }));
    });
  });

  it('creates a walk-in patient and selects them for booking', async () => {
    installDefaultMock({ createdPatient: { id: 73, name: 'Walk-in Patient', phone: '9876543210' } });
    renderPage({ user: staffUser });

    await screen.findByRole('heading', { name: /Book an Appointment/i });
    fireEvent.click(screen.getByRole('button', { name: 'Add walk-in patient' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Patient name' }), { target: { value: 'Walk-in Patient' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Patient phone' }), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save patient' }));

    expect(await screen.findByTestId('booking-selected-patient')).toHaveTextContent('Walk-in Patient');
    const createCall = fetchApiMock.mock.calls.find(([url, options]) => (
      url === '/api/wellness/appointments/booking-patients' && options?.method === 'POST'
    ));
    expect(JSON.parse(createCall[1].body)).toEqual(expect.objectContaining({
      name: 'Walk-in Patient',
      phone: '9876543210',
      source: 'walk-in',
    }));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('<BookAppointment /> — date input min attribute', () => {
  it('date input min equals today\'s local date (not UTC)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    installDefaultMock();
    const { getDateInput } = renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    expect(getDateInput()).toHaveAttribute('min', '2026-07-07');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('<BookAppointment /> — filterPastSlots: time dropdown for today', () => {
  it('hides past + within-30-min slots when today is selected (clock = 10:00)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Cutoff = 10:30. Slots at or before 10:30 are hidden; 11:00+ are shown.
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    installDefaultMock();
    const { getTimeSelect } = renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    fireEvent.focus(getTimeSelect());
    await screen.findByRole('option', { name: '11:00' });
    const slotValues = screen.getAllByRole('option').map((option) => option.textContent.trim());

    // Past + buffer slots must be absent.
    expect(slotValues).not.toContain('09:00');
    expect(slotValues).not.toContain('09:30');
    expect(slotValues).not.toContain('10:00');
    expect(slotValues).not.toContain('10:30'); // exactly at cutoff, excluded by strict >

    // Future slots must be present.
    expect(slotValues).toContain('11:00');
    expect(slotValues).toContain('19:00');
  });

  it('shows no available-slot options when clock is at 18:30 (all at or past cutoff)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Cutoff = 19:00. Max GENERIC_SLOT is 19:00 — excluded by strict >.
    vi.setSystemTime(new Date('2026-07-07T18:30:00'));
    installDefaultMock();
    const { getTimeSelect } = renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    expect(getTimeSelect()).toBeDisabled();
    expect(getTimeSelect()).toHaveAttribute('placeholder', expect.stringMatching(/No available slots/i));
  });

  it('shows all generic slots after date changes to a future date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    installDefaultMock();
    const { getDateInput, getTimeSelect } = renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    // Change to tomorrow — filterPastSlots returns all GENERIC_SLOTS because
    // '2026-07-08' !== todayLocalDate() ('2026-07-07').
    fireEvent.change(getDateInput(), { target: { value: '2026-07-08' } });
    fireEvent.focus(getTimeSelect());

    expect(await screen.findByRole('option', { name: '09:00' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '09:30' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '19:00' })).toBeInTheDocument();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('<BookAppointment /> — past date+time guard', () => {
  it('rejects a past date immediately and does NOT call the booking API', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T14:00:00'));
    installDefaultMock();
    const { getDateInput, getTimeSelect } = renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    // Fill the required reason field.
    fireEvent.change(
      screen.getByPlaceholderText(/Briefly describe the issue/i),
      { target: { value: 'Routine checkup' } }
    );

    // Change date to yesterday — fireEvent bypasses the `min` native constraint,
    // so the component's change-time guard must still reject it.
    fireEvent.change(getDateInput(), { target: { value: '2026-07-06' } });

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        'Please select a future date and time for your appointment'
      );
    });
    expect(getDateInput()).toHaveValue('2026-07-07');
    expect(getTimeSelect()).toHaveValue('');

    // The booking API must NOT have been called.
    const bookingCall = fetchApiMock.mock.calls.find(
      ([url, opts]) => url === '/api/wellness/appointments/book' && opts?.method === 'POST'
    );
    expect(bookingCall).toBeUndefined();
  });

  it('does NOT trigger the past-time error and proceeds to book for a future date+time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    fetchApiMock.mockImplementation((url, opts) => {
      if (url.includes('/api/wellness/doctors/availability')) return Promise.resolve([]);
      if (url.includes('/api/wellness/services'))             return Promise.resolve([]);
      if (url.includes('/api/wellness/appointments/my-memberships')) return Promise.resolve([]);
      if (url.includes('/api/wellness/appointments/my'))      return Promise.resolve([]);
      if (url === '/api/wellness/appointments/book' && opts?.method === 'POST') {
        return Promise.resolve({
          success: true,
          appointment: { doctorAssigned: false, doctorName: 'TBD' },
        });
      }
      return Promise.resolve({});
    });
    const { getTimeSelect } = renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    // Fill required reason.
    fireEvent.change(
      screen.getByPlaceholderText(/Briefly describe the issue/i),
      { target: { value: 'Follow-up consultation' } }
    );

    // Select 15:00 — clock is 10:00 so this is well in the future.
    fireEvent.focus(getTimeSelect());
    fireEvent.click(await screen.findByRole('option', { name: '15:00' }));

    fireEvent.change(screen.getByPlaceholderText('Enter your phone number'), { target: { value: '9876543210' } });
    // Submit.
    fireEvent.click(screen.getByRole('button', { name: /Confirm Appointment/i }));

    // The past-date error must NOT appear.
    await waitFor(() => {
      const pastCalls = notifyError.mock.calls.filter(
        ([msg]) => /future date and time/i.test(msg)
      );
      expect(pastCalls).toHaveLength(0);
    });

    // The booking API must have been called.
    await waitFor(() => {
      const bookingCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/wellness/appointments/book' && opts?.method === 'POST'
      );
      expect(bookingCall).toBeTruthy();
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('<BookAppointment /> — existing validation gates', () => {
  it('submit button is disabled when reason is empty (canSubmit=false)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    installDefaultMock();
    renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    // No reason, no time → canSubmit = false.
    expect(screen.getByRole('button', { name: /Confirm Appointment/i })).toBeDisabled();
  });

  it('submit button is disabled when no time slot is available (all slots past)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 18:30 → filterPastSlots returns [] → time select disabled → canSubmit=false.
    vi.setSystemTime(new Date('2026-07-07T18:30:00'));
    installDefaultMock();
    renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    fireEvent.change(
      screen.getByPlaceholderText(/Briefly describe the issue/i),
      { target: { value: 'Late-day query' } }
    );

    // appointmentTime stays '' (no slots) → canSubmit=false even with reason filled.
    expect(screen.getByRole('button', { name: /Confirm Appointment/i })).toBeDisabled();
  });
});
describe('<BookAppointment /> — theme-aware card surfaces', () => {
  it('renders the booking panels and empty state with theme tokens', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    installDefaultMock();
    renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    expect(screen.getByTestId('book-appointment-form-card')).toHaveStyle(
      'background: var(--surface-color); border-width: 1px; border-style: solid;',
    );
    expect(screen.getByTestId('book-appointment-list-card')).toHaveStyle(
      'background: var(--surface-color); border-width: 1px; border-style: solid;',
    );
    expect(screen.getByTestId('book-appointment-empty-state')).toHaveStyle(
      'background: var(--subtle-bg); border-width: 1px; border-style: dashed;',
    );
  });

  it('renders booked appointments with the nested card treatment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
    installDefaultMock({ appointments: [SAMPLE_APPOINTMENT] });
    renderPage();

    await screen.findByRole('heading', { name: /Book an Appointment/i });

    expect(await screen.findByTestId('book-appointment-item-101')).toHaveStyle(
      'background: var(--subtle-bg); border-style: solid; border-left-width: 4px; border-left-style: solid;',
    );
  });
});


// ─────────────────────────────────────────────────────────────────────────────
describe('<BookAppointment /> — searchable doctor + service comboboxes', () => {
  const DOCTORS = [
    { id: 11, name: 'Anjali', wellnessRole: 'doctor', specialty: 'Dermatology', available: true },
    { id: 12, name: 'ARJUN KUMAR', wellnessRole: 'doctor', specialty: '', available: true },
    { id: 13, name: 'Balveer Bairwa', wellnessRole: 'doctor', specialty: '', available: false, unavailableReason: 'On Leave' },
  ];
  const SERVICES = [
    { id: 21, name: 'Abdomen - Stretch Marks', basePrice: 9999 },
    { id: 22, name: 'Advanced Acne Facial', basePrice: 6999 },
    { id: 23, name: 'ACRYLIC EXTENSION', basePrice: 1999 },
  ];

  const openCombobox = (name) => {
    const input = screen.getByRole('combobox', { name });
    fireEvent.mouseDown(input);
    fireEvent.focus(input);
    return input;
  };
  // Scoped to the combobox's own listbox — the page still renders native
  // <select>s (membership, time) whose <option>s would otherwise be swept
  // up by an unscoped getAllByRole('option').
  const listbox = (name) => screen.getByRole('listbox', { name });
  const options = (name) => within(listbox(name)).getAllByRole('option');
  const optionLabels = (name) => options(name).map((o) => o.textContent);

  const primeToday = () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-07T10:00:00'));
  };

  it('filters the doctor list as the patient types, matching on name', async () => {
    primeToday();
    installDefaultMock({ doctors: DOCTORS });
    renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    const input = openCombobox(/Preferred doctor/i);
    expect(optionLabels(/Preferred doctor/i).length).toBe(4); // 3 doctors + "No preference"

    fireEvent.change(input, { target: { value: 'arjun' } });
    expect(optionLabels(/Preferred doctor/i)).toEqual(['Dr. ARJUN KUMAR']);
  });

  it('refreshes live date-specific doctor availability when the dropdown opens', async () => {
    primeToday();
    installDefaultMock({ doctors: DOCTORS });
    renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });
    const beforeOpen = fetchApiMock.mock.calls.filter(([url]) =>
      String(url).includes('/api/wellness/doctors/availability')).length;

    openCombobox(/Preferred doctor/i);

    await waitFor(() => {
      const calls = fetchApiMock.mock.calls.filter(([url]) =>
        String(url).includes('/api/wellness/doctors/availability'));
      expect(calls.length).toBeGreaterThan(beforeOpen);
      expect(calls.at(-1)[0]).toContain('date=2026-07-07');
      expect(calls.at(-1)[0]).toContain('withSlots=true');
    });
  });

  it('refreshes doctor availability for the newly selected date', async () => {
    primeToday();
    installDefaultMock({ doctors: DOCTORS });
    const { getDateInput } = renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    fireEvent.change(getDateInput(), { target: { value: '2026-07-08' } });

    await waitFor(() => {
      expect(fetchApiMock.mock.calls.some(([url]) =>
        String(url).includes('/api/wellness/doctors/availability?') &&
        String(url).includes('date=2026-07-08') &&
        String(url).includes('withSlots=true'))).toBe(true);
    });
  });

  it('explains when every doctor has no slots on the selected date', async () => {
    primeToday();
    installDefaultMock({ doctors: [
      { id: 11, name: 'Anjali', wellnessRole: 'doctor', available: false, unavailableReason: 'No available slots on this date' },
    ] });
    renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    expect(await screen.findByText(/No doctors have available slots on this date/i)).toBeInTheDocument();
    openCombobox(/Preferred doctor/i);
    const [doctor] = options(/Preferred doctor/i).filter((option) => option.textContent.includes('Anjali'));
    expect(doctor).toBeDisabled();
    expect(doctor.textContent).toMatch(/No available slots on this date/i);
  });

  it('matches a doctor on specialty, which is not part of the visible label', async () => {
    primeToday();
    installDefaultMock({ doctors: DOCTORS });
    renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    const input = openCombobox(/Preferred doctor/i);
    fireEvent.change(input, { target: { value: 'dermat' } });
    expect(optionLabels(/Preferred doctor/i)).toEqual([
      'Dr. Anjali — Dermatology',
    ]);
  });

  it('keeps unavailable doctors visible but unselectable', async () => {
    primeToday();
    installDefaultMock({ doctors: DOCTORS });
    renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    const input = openCombobox(/Preferred doctor/i);
    fireEvent.change(input, { target: { value: 'balveer' } });

    const [onLeave] = options(/Preferred doctor/i);
    expect(onLeave.textContent).toMatch(/On Leave/);
    expect(onLeave).toBeDisabled();
  });

  it('filters services on multi-word queries regardless of word order', async () => {
    primeToday();
    installDefaultMock({ services: SERVICES });
    renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    const input = openCombobox(/^Service$/i);
    fireEvent.change(input, { target: { value: 'facial acne' } });
    expect(optionLabels(/^Service$/i)).toEqual(['Advanced Acne Facial(₹6999)']);
  });

  it('selecting a service writes the id into form state and closes the list', async () => {
    primeToday();
    installDefaultMock({ services: SERVICES });
    renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    const input = openCombobox(/^Service$/i);
    fireEvent.change(input, { target: { value: 'acrylic' } });
    fireEvent.click(options(/^Service$/i)[0]);

    await waitFor(() =>
      expect(screen.queryByRole('listbox', { name: /^Service$/i })).toBeNull(),
    );
    expect(screen.getByRole('combobox', { name: /^Service$/i })).toHaveValue(
      'ACRYLIC EXTENSION',
    );
  });

  it('ignores stale slot responses after the selected service changes', async () => {
    primeToday();
    let resolveUnscopedSlots;
    let resolveServiceSlots;
    const unscopedSlots = new Promise((resolve) => { resolveUnscopedSlots = resolve; });
    const serviceSlots = new Promise((resolve) => { resolveServiceSlots = resolve; });
    fetchApiMock.mockImplementation((url) => {
      const value = String(url);
      if (value.includes('/api/wellness/doctors/availability')) return Promise.resolve(DOCTORS);
      if (value === '/api/wellness/services') return Promise.resolve(SERVICES);
      if (value.includes('/api/wellness/appointments/my-memberships')) return Promise.resolve([]);
      if (value.includes('/api/wellness/appointments/my')) return Promise.resolve([]);
      if (value.includes('/api/wellness/doctors/11/time-slots')) {
        return value.includes('serviceId=21') ? serviceSlots : unscopedSlots;
      }
      return Promise.resolve({});
    });

    const { getTimeSelect } = renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    openCombobox(/Preferred doctor/i);
    fireEvent.click(options(/Preferred doctor/i).find((option) => option.textContent.includes('Anjali')));
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) =>
      String(url).includes('/api/wellness/doctors/11/time-slots') &&
      !String(url).includes('serviceId='),
    )).toBe(true));

    openCombobox(/^Service$/i);
    fireEvent.click(options(/^Service$/i).find((option) => option.textContent.includes('Stretch Marks')));
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url]) =>
      String(url).includes('/api/wellness/doctors/11/time-slots') &&
      String(url).includes('serviceId=21'),
    )).toBe(true));

    fireEvent.focus(getTimeSelect());
    resolveServiceSlots({ available: true, slots: ['15:00'] });
    await waitFor(() => {
      const timeListbox = screen.getByRole('listbox', { name: 'Appointment time' });
      expect(within(timeListbox).getByRole('option', { name: '15:00' })).toBeInTheDocument();
    });

    resolveUnscopedSlots({ available: true, slots: ['11:00'] });
    await waitFor(() => {
      const timeListbox = screen.getByRole('listbox', { name: 'Appointment time' });
      expect(within(timeListbox).getByRole('option', { name: '15:00' })).toBeInTheDocument();
      expect(within(timeListbox).queryByRole('option', { name: '11:00' })).toBeNull();
    });
  });

  it('shows an empty-state row rather than a blank list when nothing matches', async () => {
    primeToday();
    installDefaultMock({ services: SERVICES });
    renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    const input = openCombobox(/^Service$/i);
    fireEvent.change(input, { target: { value: 'zzzz' } });

    expect(
      within(listbox(/^Service$/i)).queryAllByRole('option'),
    ).toHaveLength(0);
    expect(screen.getByText('No service matches that search')).toBeInTheDocument();
  });

  it('Enter picks the highlighted option instead of submitting the form', async () => {
    primeToday();
    installDefaultMock({ services: SERVICES });
    renderPage();
    await screen.findByRole('heading', { name: /Book an Appointment/i });

    const input = openCombobox(/^Service$/i);
    fireEvent.change(input, { target: { value: 'stretch' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(input).toHaveValue('Abdomen - Stretch Marks');
    // No booking POST was fired by the Enter keypress.
    expect(
      fetchApiMock.mock.calls.some(([url]) =>
        String(url).includes('/appointments/book'),
      ),
    ).toBe(false);
  });
});

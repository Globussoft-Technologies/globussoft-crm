import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

const notifyObj = { error: vi.fn(), success: vi.fn(), info: vi.fn(), confirm: vi.fn() };
vi.mock('../utils/notify', () => ({ useNotify: () => notifyObj }));

vi.mock('../pages/wellness/Calendar', () => ({
  AssignDoctorModal: () => null,
  displayStatus: (visit) =>
    !visit?.doctorId && visit?.status === 'booked' ? 'pending' : visit?.status,
}));
vi.mock('../components/CallifiedCallDialog', () => ({ default: () => null }));

import { AuthContext } from '../App';
import Appointments from '../pages/wellness/Appointments';

const VISIT = {
  id: 900,
  visitDate: '2026-08-28T10:00:00.000Z',
  status: 'completed',
  doctorId: 7,
  patient: { id: 5, name: 'Mohit das', phone: '+916200039874' },
  service: { id: 11, name: 'Basic FUE' },
  doctor: { id: 7, name: 'Rupal Sharma' },
  treatmentPlan: null,
};

function payload(visits = [VISIT]) {
  return {
    visits,
    pagination: { total: visits.length, page: 1, limit: 25, offset: 0, pages: 1, hasPrev: false, hasNext: false },
  };
}

function visitUrls() {
  return fetchApiMock.mock.calls
    .map(([u]) => u)
    .filter((u) => typeof u === 'string' && u.startsWith('/api/wellness/visits'));
}

function renderPage() {
  fetchApiMock.mockImplementation((url) => {
    if (typeof url === 'string' && url.startsWith('/api/wellness/visits')) {
      return Promise.resolve(payload());
    }
    if (url === '/api/staff') return Promise.resolve([]);
    return Promise.resolve({});
  });
  return render(
    <AuthContext.Provider value={{ user: { role: 'ADMIN' }, tenant: { name: 'Clinic' } }}>
      <MemoryRouter><Appointments /></MemoryRouter>
    </AuthContext.Provider>,
  );
}

beforeEach(() => {
  fetchApiMock.mockReset();
  notifyObj.error.mockReset();
  // jsdom has no Element.scrollTo; the table resets its scroll on every reload.
  Element.prototype.scrollTo = vi.fn();
});

describe('Appointment date filter', () => {
  const query = () => new URL(visitUrls().at(-1), 'http://localhost').searchParams;
  const choose = name => fireEvent.click(screen.getByRole('button', { name }));

  it('starts at All time and applies Today to the paginated visit query', async () => {
    renderPage();
    await screen.findByText('Basic FUE');
    expect(query().has('from')).toBe(false);
    expect(query().has('to')).toBe(false);
    choose(/Appointment date All time/);
    choose('Today');
    const start = new Date(), end = new Date(start);
    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
    await waitFor(() => expect(query().get('from')).toBe(start.toISOString()));
    expect(query().get('to')).toBe(end.toISOString());
    expect(query().get('paginate')).toBe('true');
  });

  it('applies an inclusive custom range and clears both bounds', async () => {
    renderPage();
    await screen.findByText('Basic FUE');
    choose(/Appointment date All time/);
    choose('Custom range');
    const now = new Date();
    const day = n => new Date(now.getFullYear(), now.getMonth(), n);
    const dayLabel = n => day(n).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    choose(dayLabel(3));
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    choose(dayLabel(7));
    choose('Apply');
    const end = day(7);
    end.setHours(23, 59, 59, 999);
    await waitFor(() => expect(query().get('to')).toBe(end.toISOString()));
    expect(query().get('from')).toBe(day(3).toISOString());
    choose(/Appointment date/);
    choose('Clear');
    await waitFor(() => expect(query().has('from')).toBe(false));
    expect(query().has('to')).toBe(false);
  });
});

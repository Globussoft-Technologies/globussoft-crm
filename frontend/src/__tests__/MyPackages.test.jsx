import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApi = vi.fn();
const notify = { success: vi.fn(), error: vi.fn(), info: vi.fn(), confirm: vi.fn(), prompt: vi.fn() };
const checkout = { buy: vi.fn(), buyingId: null };

vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApi(...args) }));
vi.mock('../utils/notify', () => ({ useNotify: () => notify }));
vi.mock('../pages/wellness/services/usePackageCheckout', () => ({
  default: () => checkout,
}));

import MyPackages from '../pages/wellness/MyPackages';

const ASSIGNED_PACKAGE = {
  id: 7,
  name: 'Assigned Wellness Plan',
  description: null,
  serviceIds: [10],
  services: [{ id: 10, name: 'GFC Hair' }],
  sessions: 4,
  price: 900,
  grossPrice: 1200,
  isActive: true,
  isPublic: false,
  ownedPlan: {
    id: 301,
    status: 'active',
    paymentStatus: 'unpaid',
    totalSessions: 4,
    completedSessions: 1,
    totalPrice: 1200,
    startedAt: '2026-11-01T00:00:00.000Z',
    nextDueAt: '2099-12-31T00:00:00.000Z',
  },
};

const UNASSIGNED_PACKAGE = {
  ...ASSIGNED_PACKAGE,
  id: 8,
  name: 'Another Customer Package',
  ownedPlan: null,
};

describe('<MyPackages />', () => {
  beforeEach(() => {
    fetchApi.mockReset().mockResolvedValue({ packages: [ASSIGNED_PACKAGE, UNASSIGNED_PACKAGE] });
  });

  it('loads the caller-scoped list and shows assigned packages only', async () => {
    render(<MemoryRouter><MyPackages /></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'My Packages' })).toBeInTheDocument();
    expect(await screen.findByTestId('package-card-7')).toBeInTheDocument();
    expect(screen.queryByTestId('package-card-8')).not.toBeInTheDocument();
    expect(screen.getByText('Payment due')).toBeInTheDocument();
    expect(screen.getByText('₹1,200')).toBeInTheDocument();
    expect(screen.queryByText('₹900')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pay ₹1,200' })).toBeInTheDocument();
    expect(screen.queryByText(/request a session/i)).not.toBeInTheDocument();
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/wellness/packages?mine=true'));
  });

  it('shows paid status and removes checkout after payment is confirmed', async () => {
    fetchApi.mockResolvedValue({ packages: [{
      ...ASSIGNED_PACKAGE,
      ownedPlan: { ...ASSIGNED_PACKAGE.ownedPlan, paymentStatus: 'paid' },
    }] });

    render(<MemoryRouter><MyPackages /></MemoryRouter>);

    expect(await screen.findByText('Paid package')).toBeInTheDocument();
    expect(screen.queryByTestId('package-buy-7')).not.toBeInTheDocument();
  });
});

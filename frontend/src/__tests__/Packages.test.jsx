import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../utils/api', () => ({ fetchApi: vi.fn() }));

const notify = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(() => Promise.resolve(false)),
  prompt: vi.fn(),
};
vi.mock('../utils/notify', () => ({ useNotify: () => notify }));

const usePermissionsMock = vi.fn(() => ({
  isReady: true,
  userType: 'STAFF',
  hasPermission: (module, action) => module === 'services' && action === 'write',
}));
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: (...args) => usePermissionsMock(...args),
}));

import { fetchApi } from '../utils/api';
import Packages from '../pages/wellness/Packages';

const services = [
  { id: 1, name: 'Skin Renewal', ticketTier: 'high', basePrice: 5000, durationMin: 45, isActive: true },
];

function defaultFetch(url) {
  if (url === '/api/wellness/services') return Promise.resolve(services);
  if (url === '/api/wellness/packages') return Promise.resolve({ packages: [] });
  if (url === '/api/wellness/activetreatment') return Promise.resolve({ data: [] });
  if (url === '/api/staff') return Promise.resolve([]);
  return Promise.resolve({ requests: [] });
}

describe('<Packages />', () => {
  beforeEach(() => {
    fetchApi.mockReset().mockImplementation(defaultFetch);
    usePermissionsMock.mockReturnValue({
      isReady: true,
      userType: 'STAFF',
      hasPermission: (module, action) => ({
        wellness_packages: ['read', 'write', 'update', 'delete'],
        services: ['read', 'write'],
        patients: ['read', 'update'],
        visits: ['read'],
        appointments: ['read', 'update'],
      }[module] || []).includes(action),
    });
  });

  it('provides separate tabs for creating, offering, and tracking packages', async () => {
    render(<MemoryRouter><Packages /></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Packages', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Packages' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Packages you offer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Patient packages in progress' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: /Build a package/i })).toBeInTheDocument();
    await waitFor(() => expect(fetchApi).toHaveBeenCalledWith('/api/wellness/services'));
  });

  it('shows clinic offers in their own tab', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/wellness/services') return Promise.resolve(services);
      if (url === '/api/wellness/packages') {
        return Promise.resolve({
          packages: [{
            id: 9,
            name: 'Renewal Bundle',
            serviceIds: [1],
            services: [{ id: 1, name: 'Skin Renewal', basePrice: 5000 }],
            missingServiceIds: [],
            sessions: 4,
            discountPercent: 10,
            grossPrice: 20000,
            price: 18000,
            isActive: true,
            isPublic: true,
          }],
        });
      }
      return defaultFetch(url);
    });
    render(<MemoryRouter><Packages /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Packages you offer' }));

    expect(await screen.findByText('Renewal Bundle')).toBeInTheDocument();
    expect(fetchApi).toHaveBeenCalledWith('/api/wellness/packages');
    expect(fetchApi).not.toHaveBeenCalledWith('/api/wellness/activetreatment');
  });

  it('shows patient packages in progress in a separate tab', async () => {
    fetchApi.mockImplementation((url) => {
      if (url === '/api/wellness/services') return Promise.resolve(services);
      if (url === '/api/wellness/activetreatment') {
        return Promise.resolve({
          data: [{
            id: 51,
            name: 'Skin Renewal Course',
            status: 'active',
            totalSessions: 6,
            completedSessions: 2,
            totalPrice: 30000,
            startedAt: '2026-10-01T00:00:00Z',
            patient: { name: 'Asha Iyer' },
            service: { name: 'Skin Renewal' },
          }],
        });
      }
      if (url === '/api/wellness/packages/session-requests') return Promise.resolve({ requests: [] });
      if (url === '/api/staff') return Promise.resolve([]);
      return Promise.resolve({});
    });
    render(<MemoryRouter><Packages /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Patient packages in progress' }));

    expect(await screen.findByText('Skin Renewal Course')).toBeInTheDocument();
    expect(screen.getByText(/Asha Iyer/)).toBeInTheDocument();
    expect(screen.getByText(/2\/6 visits/)).toBeInTheDocument();
    expect(fetchApi).toHaveBeenCalledWith('/api/wellness/activetreatment');
  });

  it('searches and filters patient packages by status', async () => {
    const patientPackages = [
      {
        id: 51,
        name: 'Skin Renewal Course',
        status: 'active',
        totalSessions: 6,
        completedSessions: 2,
        totalPrice: 30000,
        patient: { name: 'Asha Iyer', phone: '9876500011' },
        service: { name: 'Skin Renewal' },
      },
      {
        id: 52,
        name: 'Glow Maintenance',
        status: 'paused',
        totalSessions: 3,
        completedSessions: 1,
        totalPrice: 12000,
        patient: { name: 'Meera Shah', email: 'meera@example.com' },
        service: { name: 'Glow Facial' },
      },
      {
        id: 53,
        name: 'Acne Care Plan',
        status: 'completed',
        totalSessions: 4,
        completedSessions: 4,
        totalPrice: 16000,
        patient: { name: 'Ravi Kumar' },
        service: { name: 'Acne Care' },
      },
    ];
    fetchApi.mockImplementation((url) => {
      if (url === '/api/wellness/activetreatment') return Promise.resolve({ data: patientPackages });
      if (url === '/api/staff') return Promise.resolve([]);
      if (url === '/api/wellness/packages/session-requests') return Promise.resolve({ requests: [] });
      return defaultFetch(url);
    });
    render(<MemoryRouter><Packages /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: 'Patient packages in progress' }));

    const search = await screen.findByRole('searchbox', { name: 'Search patient packages' });
    expect(screen.getByTestId('treatment-card-51')).toBeInTheDocument();
    expect(screen.getByTestId('treatment-card-52')).toBeInTheDocument();
    expect(screen.getByTestId('treatment-card-53')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'meera' } });
    expect(screen.getByTestId('treatment-card-52')).toBeInTheDocument();
    expect(screen.queryByTestId('treatment-card-51')).not.toBeInTheDocument();
    expect(screen.queryByTestId('treatment-card-53')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: '' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter patient packages by status' }), {
      target: { value: 'completed' },
    });
    expect(screen.getByTestId('treatment-card-53')).toBeInTheDocument();
    expect(screen.queryByTestId('treatment-card-51')).not.toBeInTheDocument();
    expect(screen.queryByTestId('treatment-card-52')).not.toBeInTheDocument();
  });

  it('hides package creation from staff without services.write', async () => {
    usePermissionsMock.mockReturnValue({
      isReady: true,
      userType: 'STAFF',
      hasPermission: () => false,
    });
    render(<MemoryRouter><Packages /></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: /^Packages/i, level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Packages' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Build a package/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Packages you offer' })).toBeInTheDocument();
  });
});

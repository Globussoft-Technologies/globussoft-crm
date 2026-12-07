import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { usePermissionsMock } = vi.hoisted(() => ({ usePermissionsMock: vi.fn() }));
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: (...args) => usePermissionsMock(...args),
}));

vi.mock('../components/RoleGuard', () => ({
  default: ({ children }) => children,
}));

import PackageCatalogRoute from '../components/wellness/PackageCatalogRoute';

function renderRoute() {
  return render(
    <MemoryRouter initialEntries={['/wellness/packages']}>
      <Routes>
        <Route
          path="/wellness/packages"
          element={(
            <PackageCatalogRoute>
              <h1>Clinic package catalog</h1>
            </PackageCatalogRoute>
          )}
        />
        <Route path="/wellness/my-packages" element={<h1>My Packages</h1>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('PackageCatalogRoute', () => {
  beforeEach(() => {
    usePermissionsMock.mockReset();
  });

  it('sends a My Packages-only user to their assigned package page from an old catalog URL', async () => {
    usePermissionsMock.mockReturnValue({
      isReady: true,
      hasPermission: (module, action) => module === 'wellness_my_packages' && action === 'read',
    });

    renderRoute();

    expect(await screen.findByRole('heading', { name: 'My Packages' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Clinic package catalog' })).not.toBeInTheDocument();
  });

  it('keeps the catalog route for users who have the Packages read permission', () => {
    usePermissionsMock.mockReturnValue({
      isReady: true,
      hasPermission: (module, action) => module === 'wellness_packages' && action === 'read',
    });

    renderRoute();

    expect(screen.getByRole('heading', { name: 'Clinic package catalog' })).toBeInTheDocument();
  });
});

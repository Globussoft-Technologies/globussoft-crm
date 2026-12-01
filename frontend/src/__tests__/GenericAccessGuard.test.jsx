import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../utils/notify', () => ({
  useNotify: () => ({
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
  }),
}));

import { AuthContext } from '../appContexts';
import GenericAccessGuard from '../components/GenericAccessGuard';

function renderDashboard(permissions) {
  const user = {
    userId: 7,
    role: 'USER',
    permissions,
  };

  return render(
    <AuthContext.Provider
      value={{
        user,
        token: 'dashboard-guard-token',
        tenant: { vertical: 'generic' },
        loading: false,
      }}
    >
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route
            path="/dashboard"
            element={(
              <GenericAccessGuard>
                <div data-testid="dashboard-page">Dashboard</div>
              </GenericAccessGuard>
            )}
          />
          <Route path="/home" element={<div data-testid="home-page">Home</div>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

function renderDataImportExport(permissions) {
  const user = {
    userId: 7,
    role: 'USER',
    permissions,
  };

  return render(
    <AuthContext.Provider
      value={{
        user,
        token: 'data-import-guard-token',
        tenant: { vertical: 'generic' },
        loading: false,
      }}
    >
      <MemoryRouter initialEntries={['/data-import-export']}>
        <Routes>
          <Route
            path="/data-import-export"
            element={(
              <GenericAccessGuard path="/data-import-export">
                <div data-testid="data-import-page">Data import</div>
              </GenericAccessGuard>
            )}
          />
          <Route path="/dashboard" element={<div data-testid="dashboard-page">Dashboard</div>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('<GenericAccessGuard /> dashboard fallback', () => {
  it('renders the shared Generic CRM /dashboard without a separate dashboard grant', () => {
    renderDashboard([]);

    expect(screen.getByTestId('dashboard-page')).toBeInTheDocument();
    expect(screen.queryByTestId('home-page')).not.toBeInTheDocument();
  });

  it('renders /dashboard when the user has dashboards.read', () => {
    renderDashboard(['dashboards.read']);

    expect(screen.getByTestId('dashboard-page')).toBeInTheDocument();
    expect(screen.queryByTestId('home-page')).not.toBeInTheDocument();
  });
});

describe('<GenericAccessGuard /> permission precedence', () => {
  it('allows a custom role with the configured permission even when the legacy role tier does not match', () => {
    renderDataImportExport(['data_import_export.read']);

    expect(screen.getByTestId('data-import-page')).toBeInTheDocument();
  });
});

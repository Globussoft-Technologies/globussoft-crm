/**
 * RolesAdmin-legacy-perms.test.jsx — RolesAdmin regression coverage.
 *
 * Originally pinned the "Hidden permissions detected" modal (Bug 1).
 * That modal was removed when a tester misread it as cross-CRM data
 * leakage — the backend is tenant-scoped at every role-permission
 * write endpoint (verified in roles.js GET/POST/DELETE/PUT) and the
 * "legacy" perms are inert cross-vertical noise from pre-2026-06-15
 * seed pollution. The PUT is full-replace, so the next save silently
 * cleans them up. Tests covering Bug 2 (system-role delete disabled)
 * and Bug 5 (table badge count) remain.
 *
 * Stub strategy mirrors Approvals.test.jsx — mock fetchApi, useNotify,
 * usePermissions, render via MemoryRouter + AuthContext.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Stable mock for fetchApi so call counts across renders are
// inspectable. Each test sets per-endpoint handlers via fetchApiMock.
const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

let activeSubBrand = null;
let rolesResponse = [];
let tenantVertical = 'travel';
let catalogResponse;
let pagesCatalogResponse = [];
vi.mock('../utils/subBrand', () => ({
  useActiveSubBrand: () => ({
    activeSubBrand,
    setActiveSubBrand: vi.fn(),
  }),
}));

// Stable notify mock (see Approvals.test.jsx for the rationale on stable
// object identity for hooks consumed by useCallback dependency arrays).
const notifyObj = {
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  confirm: () => Promise.resolve(true),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

// usePermissions controls page-level access. Mock ADMIN with manage so
// the page renders the matrix instead of AccessDenied.
const permissionsMock = {
  hasPermission: (m, a) => m === 'roles' && (a === 'read' || a === 'manage'),
  isLoading: false,
  isReady: true,
  // refresh must return a Promise — refreshAll in RolesAdmin chains a
  // .catch() on the return value.
  refresh: vi.fn(() => Promise.resolve()),
  permissions: ['roles.read', 'roles.manage'],
  roles: [],
  isOwner: false,
  userType: 'STAFF',
  hasAllPermissions: () => true,
  hasAnyPermission: () => true,
};
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => permissionsMock,
  invalidatePermissionCache: vi.fn(),
}));

// useScrollLock is a noop side-effect; stub so the modal renders.
vi.mock('../hooks/useScrollLock', () => ({
  useScrollLock: () => {},
}));

import { AuthContext } from '../App';
import RolesAdmin from '../pages/RolesAdmin';

// Travel-tenant catalog (subset — enough to cover the cases). Anything
// outside this is a "legacy" perm from the modal's perspective.
const TRAVEL_CATALOG = {
  catalog: {
    contacts: ['read', 'write', 'update', 'delete', 'export'],
    deals: ['read', 'write'],
    itineraries: ['read', 'write', 'update', 'delete'],
    suppliers: ['read', 'write', 'manage'],
    roles: ['read', 'manage'],
  },
  modules: [
    { module: 'contacts', actions: ['read', 'write', 'update', 'delete', 'export'] },
    { module: 'deals', actions: ['read', 'write'] },
    { module: 'itineraries', actions: ['read', 'write', 'update', 'delete'] },
    { module: 'suppliers', actions: ['read', 'write', 'manage'] },
    { module: 'roles', actions: ['read', 'manage'] },
  ],
  domains: [
    { domain: 'CRM Core', modules: [{ module: 'contacts', actions: ['read', 'write', 'update', 'delete', 'export'] }, { module: 'deals', actions: ['read', 'write'] }] },
    { domain: 'Travel Itineraries & Trips', modules: [{ module: 'itineraries', actions: ['read', 'write', 'update', 'delete'] }] },
    { domain: 'Travel Suppliers', modules: [{ module: 'suppliers', actions: ['read', 'write', 'manage'] }] },
    { domain: 'Admin & Platform', modules: [{ module: 'roles', actions: ['read', 'manage'] }] },
  ],
  vertical: 'travel',
};

// Role with 3 in-catalog perms + 3 legacy/foreign perms (wellness
// leftovers + a removed module). The QA spec's worked example talks
// about 74 → 58 deltas; the test only needs the symptom, not the scale.
const dirtyRoleFromList = {
  id: 9,
  key: 'MANAGER',
  name: 'Manager',
  description: 'Tenant manager',
  isSystem: false,
  isActive: true,
  userType: 'STAFF',
  landingPath: null,
  userCount: 2,
  permissionCount: 6,
  visiblePermissionCount: 3,
  hiddenPermissionCount: 3,
  permissions: [
    { module: 'contacts', action: 'read' },
    { module: 'itineraries', action: 'read' },
    { module: 'suppliers', action: 'read' },
    // Foreign / legacy — modules NOT in TRAVEL_CATALOG above:
    { module: 'patients', action: 'read' },
    { module: 'appointments', action: 'write' },
    { module: 'consents', action: 'delete' },
  ],
};

function renderPageTree() {
  return (
    <AuthContext.Provider
      value={{
        user: { id: 1, role: 'ADMIN', userType: 'STAFF', email: 'a@b' },
        tenant: { vertical: tenantVertical },
        token: 'tok',
        loading: false,
      }}
    >
      <MemoryRouter>
        <RolesAdmin />
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

function renderPage({ roles = [dirtyRoleFromList], activeBrand = null } = {}) {
  activeSubBrand = activeBrand;
  rolesResponse = roles;
  return render(renderPageTree());
}

beforeEach(() => {
  activeSubBrand = null;
  tenantVertical = 'travel';
  catalogResponse = TRAVEL_CATALOG;
  pagesCatalogResponse = [];
  rolesResponse = [dirtyRoleFromList];
  fetchApiMock.mockReset();
  notifyObj.error.mockReset();
  notifyObj.success.mockReset();
  notifyObj.info.mockReset();
  // Default endpoint handlers — every test that runs the page hits these.
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/roles' && (!opts || opts.method == null || opts.method === 'GET')) {
      return Promise.resolve({ roles: rolesResponse, tenantId: 11 });
    }
    if (url === '/api/roles/catalog') {
      return Promise.resolve(catalogResponse);
    }
    if (url === '/api/pages/catalog') {
      return Promise.resolve({ catalog: pagesCatalogResponse });
    }
    if (url === `/api/roles/${dirtyRoleFromList.id}/permissions` && opts?.method === 'PUT') {
      return Promise.resolve({
        roleId: dirtyRoleFromList.id,
        permissions: [],
        landingPathCleared: false,
      });
    }
    return Promise.resolve({});
  });
});

describe('Home permission presentation', () => {
  it.each(['generic', 'wellness', 'travel'])(
    'hides Home for the %s vertical while preserving its stored grant on save',
    async (vertical) => {
      tenantVertical = vertical;
      const homeModule = vertical === 'wellness' ? 'wellness_home' : 'home';
      const role = {
        ...dirtyRoleFromList,
        permissions: [
          { module: homeModule, action: 'read' },
          { module: 'roles', action: 'read' },
        ],
      };
      rolesResponse = [role];
      catalogResponse = {
        ...TRAVEL_CATALOG,
        vertical,
        catalog: { ...TRAVEL_CATALOG.catalog, [homeModule]: ['read'] },
        modules: [
          { module: homeModule, actions: ['read'] },
          { module: 'roles', actions: ['read', 'manage'] },
        ],
        domains: [
          { domain: 'Core', modules: [{ module: homeModule, actions: ['read'] }] },
          { domain: 'Admin & Platform', modules: [{ module: 'roles', actions: ['read', 'manage'] }] },
        ],
      };

      render(renderPageTree());
      fireEvent.click(await screen.findByRole('button', { name: /View permissions for Manager/i }));
      await screen.findByText('Permissions: Manager');

      fireEvent.change(screen.getByRole('textbox', { name: /Search permissions/i }), {
        target: { value: 'home' },
      });
      expect(screen.getByText(/No permissions match/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Save permissions/i }));
      await waitFor(() => {
        const putCall = fetchApiMock.mock.calls.find(
          ([url, opts]) => url === `/api/roles/${role.id}/permissions` && opts?.method === 'PUT',
        );
        expect(putCall).toBeDefined();
        const body = JSON.parse(putCall[1].body);
        expect(body.permissions).toContainEqual({ module: homeModule, action: 'read' });
      });
    },
  );
});

describe('Wellness shared WhatsApp permission migration', () => {
  it('hides the shared WhatsApp card and preserves its legacy read grant as page grants on save', async () => {
    tenantVertical = 'wellness';
    const role = {
      ...dirtyRoleFromList,
      permissions: [{ module: 'whatsapp', action: 'read' }],
    };
    rolesResponse = [role];
    catalogResponse = {
      vertical: 'wellness',
      catalog: {
        whatsapp: ['read'],
        marketing: ['read', 'write'],
        wellness_whatsapp_chatbox: ['read'],
        wellness_whatsapp_campaigns: ['read', 'write'],
        wellness_whatsapp_templates: ['read'],
        wellness_whatsapp_automations: ['read', 'write'],
        roles: ['read', 'manage'],
      },
      modules: [
        { module: 'whatsapp', actions: ['read'] },
        { module: 'marketing', actions: ['read', 'write'] },
        { module: 'wellness_whatsapp_chatbox', actions: ['read'] },
        { module: 'wellness_whatsapp_campaigns', actions: ['read', 'write'] },
        { module: 'wellness_whatsapp_templates', actions: ['read'] },
        { module: 'wellness_whatsapp_automations', actions: ['read', 'write'] },
        { module: 'roles', actions: ['read', 'manage'] },
      ],
      domains: [
        {
          domain: 'WhatsApp',
          modules: [
            { module: 'wellness_whatsapp_chatbox', actions: ['read'] },
            { module: 'wellness_whatsapp_campaigns', actions: ['read', 'write'] },
            { module: 'wellness_whatsapp_templates', actions: ['read'] },
            { module: 'wellness_whatsapp_automations', actions: ['read', 'write'] },
          ],
        },
        {
          domain: 'Shared API access',
          modules: [
            { module: 'whatsapp', actions: ['read'] },
            { module: 'marketing', actions: ['read', 'write'] },
          ],
        },
        { domain: 'Admin & Platform', modules: [{ module: 'roles', actions: ['read', 'manage'] }] },
      ],
    };

    render(renderPageTree());
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Manager/i }));
    await screen.findByText('Permissions: Manager');
    fireEvent.change(screen.getByRole('textbox', { name: /Search permissions/i }), {
      target: { value: 'whatsapp' },
    });

    expect(screen.queryByText('Shared WhatsApp access')).not.toBeInTheDocument();
    expect(screen.getAllByText(/wellness whatsapp chatbox/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/wellness whatsapp campaigns/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/wellness whatsapp templates/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/wellness whatsapp automations/i).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /Save permissions/i }));
    await waitFor(() => {
      const putCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === `/api/roles/${role.id}/permissions` && opts?.method === 'PUT',
      );
      expect(putCall).toBeDefined();
      const saved = JSON.parse(putCall[1].body).permissions;
      expect(saved).toContainEqual({ module: 'wellness_whatsapp_chatbox', action: 'read' });
      expect(saved).toContainEqual({ module: 'wellness_whatsapp_templates', action: 'read' });
      expect(saved).not.toContainEqual({ module: 'whatsapp', action: 'read' });
    });
  });
});

describe('Settings permission popup', () => {
  it('shows Billing and PDF only for Generic CRM', async () => {
    const verticals = ['generic', 'wellness', 'travel'];

    for (const vertical of verticals) {
      tenantVertical = vertical;
      rolesResponse = [{
        ...dirtyRoleFromList,
        permissions: [{ module: 'settings', action: 'read' }],
      }];
      catalogResponse = {
        catalog: {
          settings: ['read', 'manage'],
          settings_sections: ['general', 'branding', 'appearance', 'api_webhooks'],
          roles: ['read', 'manage'],
        },
        modules: [
          { module: 'settings', actions: ['read', 'manage'] },
          { module: 'settings_sections', actions: ['general', 'branding', 'appearance', 'api_webhooks'] },
          { module: 'roles', actions: ['read', 'manage'] },
        ],
        domains: [{
          domain: 'Admin & Platform',
          modules: [
            { module: 'roles', actions: ['read', 'manage'] },
            { module: 'settings', actions: ['read', 'manage'] },
            { module: 'settings_sections', actions: ['general', 'branding', 'appearance', 'api_webhooks'] },
          ],
        }],
        vertical,
      };

      render(renderPageTree());
      fireEvent.click(await screen.findByRole('button', { name: /View permissions for Manager/i }));
      fireEvent.click(screen.getByRole('button', { name: 'Configure' }));
      const popup = await screen.findByRole('dialog', { name: 'Settings options' });

      if (vertical === 'generic') {
        expect(within(popup).getByRole('button', { name: 'Add Billing' })).toBeInTheDocument();
        expect(within(popup).getByRole('button', { name: 'Add PDF' })).toBeInTheDocument();
        fireEvent.click(within(popup).getByRole('button', { name: 'Add Billing' }));
        fireEvent.click(within(popup).getByRole('button', { name: 'Add PDF' }));
        fireEvent.click(within(popup).getByRole('button', { name: 'Done' }));
        fireEvent.click(screen.getByRole('button', { name: 'Save permissions' }));
        await waitFor(() => {
          const putCall = fetchApiMock.mock.calls.find(
            ([url, opts]) => url === `/api/roles/${dirtyRoleFromList.id}/permissions` && opts?.method === 'PUT',
          );
          const body = JSON.parse(putCall[1].body);
          expect(body.permissions).toEqual(expect.arrayContaining([
            { module: 'settings_sections', action: 'billing' },
            { module: 'settings_sections', action: 'pdf' },
          ]));
        });
      } else {
        expect(within(popup).queryByRole('button', { name: 'Add Billing' })).not.toBeInTheDocument();
        expect(within(popup).queryByRole('button', { name: 'Add PDF' })).not.toBeInTheDocument();
      }

      fireEvent.click(within(popup).getByRole('button', { name: 'Close' }));
      cleanup();
    }
  });

  it.each(['generic', 'wellness', 'travel'])(
    'opens from the Settings card and saves nested options for %s CRM',
    async (vertical) => {
      tenantVertical = vertical;
      const settingsModule = 'settings';
      const role = {
        ...dirtyRoleFromList,
        permissions: [{ module: settingsModule, action: 'read' }],
      };
      rolesResponse = [role];
      catalogResponse = {
        catalog: {
          [settingsModule]: ['read', 'manage'],
          settings_sections: ['general', 'branding', 'product_tours', 'appearance', 'notification_settings', 'notifications_inbox', 'members', 'role_recovery', 'integrations', 'ai_generation', 'forms_tracking', 'api_webhooks', 'website_hosting', 'consent_templates', 'clinical_role_types'],
          notifications: ['read'],
          notification_settings: ['read'],
          roles: ['read', 'manage'],
        },
        modules: [
          { module: settingsModule, actions: ['read', 'manage'] },
          { module: 'settings_sections', actions: ['general', 'branding', 'product_tours', 'appearance', 'notification_settings', 'notifications_inbox', 'members', 'role_recovery', 'integrations', 'ai_generation', 'forms_tracking', 'api_webhooks', 'website_hosting', 'consent_templates', 'clinical_role_types'] },
          { module: 'notifications', actions: ['read'] },
          { module: 'notification_settings', actions: ['read'] },
          { module: 'roles', actions: ['read', 'manage'] },
        ],
        domains: [{
          domain: 'Admin & Platform',
          modules: [
            { module: 'roles', actions: ['read', 'manage'] },
            { module: settingsModule, actions: ['read', 'manage'] },
            { module: 'settings_sections', actions: ['general', 'branding', 'product_tours', 'appearance', 'notification_settings', 'notifications_inbox', 'members', 'role_recovery', 'integrations', 'ai_generation', 'forms_tracking', 'api_webhooks', 'website_hosting', 'consent_templates', 'clinical_role_types'] },
            { module: 'notifications', actions: ['read'] },
            { module: 'notification_settings', actions: ['read'] },
          ],
        }],
        vertical,
      };
      if (vertical === 'wellness') {
        pagesCatalogResponse = [
          {
            path: '/settings',
            label: 'Settings',
            description: 'Tenant settings and integrations.',
            requiredPermissions: [{ module: 'settings', action: 'read' }],
          },
          {
            path: '/admin/embed-allowlist',
            label: 'Embed Allowlist',
            description: 'iframe embed permissions.',
            requiredPermissions: [{ module: 'settings', action: 'manage' }],
          },
        ];
      }

      render(renderPageTree());
      fireEvent.click(await screen.findByRole('button', { name: /View permissions for Manager/i }));
      fireEvent.change(screen.getByRole('textbox', { name: /Search permissions/i }), {
        target: { value: 'set' },
      });

      expect(screen.queryByText('NOTIFICATION SETTINGS')).not.toBeInTheDocument();
      if (vertical === 'wellness') {
        const settingsCard = await screen.findByTestId('settings-permission-card');
        expect(within(settingsCard).getByText('Settings')).toBeInTheDocument();
        expect(within(settingsCard).queryByText('Embed Allowlist')).not.toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole('button', { name: 'Configure' }));
      const popup = await screen.findByRole('dialog', { name: 'Settings options' });
      expect(popup).toHaveStyle({
        background: 'rgba(15, 23, 42, 0.48)',
        backdropFilter: 'blur(8px) saturate(0.85)',
      });
      expect(popup).toHaveTextContent('Available sections');
      expect(screen.getByRole('button', { name: 'Add Appearance' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add My Subscription' })).toBeInTheDocument();
      const verticalOption = vertical === 'generic'
        ? 'Product Tours'
        : vertical === 'travel'
          ? 'Website Hosting'
          : 'Consent Templates';
      expect(screen.getByRole('button', { name: `Add ${verticalOption}` })).toBeInTheDocument();
      if (vertical !== 'generic') expect(screen.queryByRole('button', { name: 'Add Product Tours' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Add Notification Settings' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add My Subscription' }));
      fireEvent.click(screen.getByRole('button', { name: 'Add Notifications Inbox' }));
      fireEvent.click(screen.getByRole('button', { name: `Add ${verticalOption}` }));
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));

      const settingsCard = screen.getByTestId('settings-permission-card');
      expect(within(settingsCard).getByRole('checkbox', { name: 'read' })).toBeChecked();
      expect(within(settingsCard).getByRole('checkbox', { name: /^manage/i })).not.toBeChecked();
      expect(within(settingsCard).queryByRole('checkbox', { name: 'notification settings' })).not.toBeInTheDocument();
      expect(within(settingsCard).queryByRole('checkbox', { name: 'notifications inbox' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Configure' }));
      expect(await screen.findByRole('dialog', { name: 'Settings options' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove Notification Settings' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove My Subscription' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `Remove ${verticalOption}` })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      fireEvent.click(screen.getByRole('button', { name: /Save permissions/i }));

      await waitFor(() => {
        const putCall = fetchApiMock.mock.calls.find(
          ([url, opts]) => url === `/api/roles/${role.id}/permissions` && opts?.method === 'PUT',
        );
        const body = JSON.parse(putCall[1].body);
        expect(body.permissions).toEqual(expect.arrayContaining([
          { module: settingsModule, action: 'read' },
          { module: 'notification_settings', action: 'read' },
          { module: 'notifications', action: 'read' },
          { module: 'settings_sections', action: 'notification_settings' },
          { module: 'settings_sections', action: 'my_subscription' },
          { module: 'settings_sections', action: 'notifications_inbox' },
          { module: 'settings_sections', action: vertical === 'generic' ? 'product_tours' : vertical === 'travel' ? 'website_hosting' : 'consent_templates' },
        ]));
      });
    },
  );
});

describe('Legacy perms — silent cleanup on Save (modal removed)', () => {
  it('does NOT surface any "Hidden permissions detected" modal on Save', async () => {
    renderPage();

    const permBtn = await screen.findByRole('button', { name: /View permissions for Manager/i });
    fireEvent.click(permBtn);
    await screen.findByText('Permissions: Manager');

    const saveBtn = await screen.findByRole('button', { name: /Save permissions/i });
    fireEvent.click(saveBtn);

    // No modal — the legacy-perm acknowledgement was removed to avoid
    // tester confusion (perms are inert cross-vertical noise; backend
    // is tenant-scoped so save cannot affect another tenant).
    expect(screen.queryByTestId('legacy-perms-confirm-modal')).toBeNull();
    expect(screen.queryByText(/Hidden permissions detected/i)).toBeNull();
  });

  it('Save fires the PUT with only the visible-catalog perms (legacy ones silently dropped)', async () => {
    renderPage();
    const permBtn = await screen.findByRole('button', { name: /View permissions for Manager/i });
    fireEvent.click(permBtn);
    await screen.findByText('Permissions: Manager');
    fireEvent.click(await screen.findByRole('button', { name: /Save permissions/i }));

    await waitFor(() => {
      const putCalls = fetchApiMock.mock.calls.filter(
        ([url, opts]) =>
          url === `/api/roles/${dirtyRoleFromList.id}/permissions` && opts?.method === 'PUT',
      );
      expect(putCalls).toHaveLength(1);
    });
    const putBody = JSON.parse(
      fetchApiMock.mock.calls.find(
        ([url, opts]) =>
          url === `/api/roles/${dirtyRoleFromList.id}/permissions` && opts?.method === 'PUT',
      )[1].body,
    );
    const sent = new Set(putBody.permissions.map((p) => `${p.module}.${p.action}`));
    // The 3 visible perms are present.
    expect(sent.has('contacts.read')).toBe(true);
    expect(sent.has('itineraries.read')).toBe(true);
    expect(sent.has('suppliers.read')).toBe(true);
    // The 3 legacy / cross-vertical perms are NOT in the payload — the
    // backend's full-replace semantics cleans them up.
    expect(sent.has('patients.read')).toBe(false);
    expect(sent.has('appointments.write')).toBe(false);
    expect(sent.has('consents.delete')).toBe(false);
  });
});

describe('Bug 2 — Delete button is disabled for system roles', () => {
  it('renders Delete disabled with the spec-pinned tooltip on a system role', async () => {
    const systemRole = {
      id: 1,
      key: 'ADMIN',
      name: 'Administrator',
      description: 'Built-in admin',
      isSystem: true,
      isActive: true,
      userType: 'STAFF',
      landingPath: null,
      userCount: 1,
      permissionCount: 50,
      visiblePermissionCount: 50,
      hiddenPermissionCount: 0,
      permissions: [],
    };
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/roles') return Promise.resolve({ roles: [systemRole], tenantId: 11 });
      if (url === '/api/roles/catalog') return Promise.resolve(TRAVEL_CATALOG);
      if (url === '/api/pages/catalog') return Promise.resolve({ catalog: [] });
      return Promise.resolve({});
    });
    renderPage();

    const deleteBtn = await screen.findByTestId('role-delete-ADMIN');
    expect(deleteBtn).toBeDisabled();
    expect(deleteBtn.getAttribute('title')).toMatch(/system role/i);
    expect(deleteBtn.getAttribute('title')).toMatch(/identity/i);
  });

  it('renders Delete enabled on a custom role', async () => {
    const customRole = {
      id: 9,
      key: 'CUSTOM',
      name: 'Custom',
      description: 'Custom role',
      isSystem: false,
      isActive: true,
      userType: 'STAFF',
      landingPath: null,
      userCount: 0,
      permissionCount: 5,
      visiblePermissionCount: 5,
      hiddenPermissionCount: 0,
      permissions: [],
    };
    fetchApiMock.mockImplementation((url) => {
      if (url === '/api/roles') return Promise.resolve({ roles: [customRole], tenantId: 11 });
      if (url === '/api/roles/catalog') return Promise.resolve(TRAVEL_CATALOG);
      if (url === '/api/pages/catalog') return Promise.resolve({ catalog: [] });
      return Promise.resolve({});
    });
    renderPage();

    const deleteBtn = await screen.findByTestId('role-delete-CUSTOM');
    expect(deleteBtn).not.toBeDisabled();
  });
});

describe('Bug 5 / Step-6 — Table badge count matches editor count', () => {
  it('keeps Users and Permissions icons at a fixed size for different counts', async () => {
    const roles = [0, 1, 2, 12].map((count, index) => ({
      ...dirtyRoleFromList,
      id: 100 + index,
      key: `COUNT_${count}`,
      name: `Count ${count}`,
      userCount: count,
      visiblePermissionCount: count,
    }));
    renderPage({ roles });

    for (const count of [0, 1, 2, 12]) {
      const usersBadge = await screen.findByRole('button', {
        name: `View ${count} users in Count ${count}`,
      });
      const permissionsBadge = screen.getByRole('button', {
        name: `View permissions for Count ${count}`,
      });

      for (const badge of [usersBadge, permissionsBadge]) {
        const icon = badge.querySelector('svg');
        expect(badge).toHaveStyle({ minWidth: '3.25rem', justifyContent: 'center' });
        expect(icon).toHaveStyle({
          width: '14px',
          height: '14px',
          minWidth: '14px',
          flex: '0 0 14px',
        });
      }
    }
  });

  it('renders the visible count from the API (not the raw count) on the table badge', async () => {
    renderPage();
    // The dirty role has permissionCount=6 but visiblePermissionCount=3.
    // The badge button should show 3, not 6.
    const badge = await screen.findByRole('button', { name: /View permissions for Manager/i });
    expect(badge.textContent).toMatch(/\b3\b/);
    expect(badge.textContent).not.toMatch(/\b6\b/);
  });

  it('does not disclose legacy permissions in the table or permissions editor', async () => {
    renderPage();
    const badge = await screen.findByRole('button', { name: /View permissions for Manager/i });
    // The chip was removed per the post-cleanup UI follow-up. The
    // tooltip no longer mentions "hidden" either — that concept was
    // dropped along with the legacy-perms modal (no surface for the
    // admin to act on the hidden count, so naming it just confused
    // testers into thinking it was cross-tenant leakage).
    expect(badge.textContent.trim()).toBe('3');
    expect(badge.getAttribute('title')).toBe('3 permissions');
    expect(badge.getAttribute('aria-label')).toBe('View permissions for Manager');
    fireEvent.click(badge);
    expect(await screen.findByText('Permissions: Manager')).toBeInTheDocument();
    expect(screen.queryByTestId('hidden-permissions-banner')).toBeNull();
    expect(screen.queryByText(/hidden legacy|outside this tenant/i)).toBeNull();
  });
});


describe('Role scope controls', () => {
  it('filters roles when the active travel sub-brand switches between brands', async () => {
    const roles = [
      { ...dirtyRoleFromList, id: 9, name: 'Shared Manager', subBrandScope: [], subBrandScopeJson: null },
      { ...dirtyRoleFromList, id: 10, name: 'TMC Specialist', subBrandScope: ['tmc'], subBrandScopeJson: '["tmc"]' },
      { ...dirtyRoleFromList, id: 11, name: 'RFU Specialist', subBrandScope: ['rfu'], subBrandScopeJson: '["rfu"]' },
    ];
    const view = renderPage({ roles, activeBrand: 'tmc' });

    await screen.findByText('Shared Manager');
    expect(screen.getByText('TMC Specialist')).toBeInTheDocument();
    expect(screen.queryByText('RFU Specialist')).not.toBeInTheDocument();
    expect(screen.getByText((_, el) => el?.textContent === 'Filtering to roles available in TMC.')).toBeInTheDocument();

    activeSubBrand = 'rfu';
    view.rerender(renderPageTree());

    await waitFor(() => {
      expect(screen.getByText('RFU Specialist')).toBeInTheDocument();
      expect(screen.queryByText('TMC Specialist')).not.toBeInTheDocument();
    });
    expect(screen.getByText((_, el) => el?.textContent === 'Filtering to roles available in RFU.')).toBeInTheDocument();
  });
});

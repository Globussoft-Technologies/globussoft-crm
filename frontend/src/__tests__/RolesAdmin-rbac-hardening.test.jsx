/**
 * RolesAdmin-rbac-hardening.test.jsx — Phase 3 + Phase 5 + Phase 7
 * regression tests for the lockout-prevention and version-history UI.
 *
 * Pins (mapped to the spec's named scenarios):
 *   Scenario 1 — single admin attempt to strip critical perms returns
 *                409; UI shows the lockout-error banner with
 *                "View role history" recovery link.
 *   Scenario 3 — clicking Restore on a previous version POSTs the
 *                restore endpoint with versionId; success toast
 *                mentions the new version number.
 *   Scenario 4 — when admin's save would remove a critical permission,
 *                the warning modal appears with the affected
 *                Roles & Permissions surface listed and a Continue
 *                button that chains into persistSave.
 *
 * The page-level hookup (history modal opens, restore handler closes
 * matrix on success) is pinned via the data-testid attributes added
 * to the components.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
}));

const notifyObj = {
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  confirm: vi.fn(() => Promise.resolve(true)),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

const permissionsMock = {
  hasPermission: (m, a) => m === 'roles' && (a === 'read' || a === 'manage'),
  isLoading: false,
  isReady: true,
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

vi.mock('../hooks/useScrollLock', () => ({
  useScrollLock: () => {},
}));

import { AuthContext } from '../App';
import RolesAdmin from '../pages/RolesAdmin';

const CATALOG = {
  catalog: {
    contacts: ['read', 'write'],
    roles: ['read', 'manage'],
    staff: ['read', 'manage'],
    // `developer.manage` is in SENSITIVE_PERMISSIONS_CLIENT but is
    // NOT in CRITICAL_RBAC_KEYS — used by the "derived from metadata"
    // test below to prove badge rendering doesn't hardcode a
    // staff/roles allow-list. If a future change removes developer
    // from SENSITIVE_PERMISSIONS_CLIENT, that test will surface it
    // before the badge silently disappears.
    developer: ['read', 'manage'],
  },
  modules: [
    { module: 'contacts', actions: ['read', 'write'] },
    { module: 'roles', actions: ['read', 'manage'] },
    { module: 'staff', actions: ['read', 'manage'] },
    { module: 'developer', actions: ['read', 'manage'] },
  ],
  domains: [
    { domain: 'CRM Core', modules: [{ module: 'contacts', actions: ['read', 'write'] }] },
    {
      domain: 'Admin & Platform',
      modules: [
        { module: 'roles', actions: ['read', 'manage'] },
        { module: 'staff', actions: ['read', 'manage'] },
        { module: 'developer', actions: ['read', 'manage'] },
      ],
    },
  ],
  vertical: 'travel',
};

// Role currently holds BOTH critical perms — used to test the
// removal-warning path.
const ADMIN_ROLE = {
  id: 193,
  key: 'ADMIN',
  name: 'Administrator',
  description: 'Tenant admin',
  isSystem: true,
  isActive: true,
  userType: 'STAFF',
  landingPath: null,
  userCount: 1,
  permissionCount: 4,
  visiblePermissionCount: 4,
  hiddenPermissionCount: 0,
  permissions: [
    { module: 'contacts', action: 'read' },
    { module: 'roles', action: 'read' },
    { module: 'roles', action: 'manage' },
    { module: 'staff', action: 'manage' },
  ],
};

function renderPage(roles = [ADMIN_ROLE], extraResponses = {}, vertical = 'travel') {
  fetchApiMock.mockImplementation((url, opts) => {
    const responseKey = Object.keys(extraResponses).find(
      (key) => url === key || url.startsWith(`${key}?`),
    );
    if (responseKey) {
      const value = extraResponses[responseKey];
      return Promise.resolve(typeof value === 'function' ? value(opts) : value);
    }
    if (url === '/api/roles' && (!opts || !opts.method || opts.method === 'GET')) {
      return Promise.resolve({ roles, tenantId: 11 });
    }
    if (url === '/api/roles/catalog') return Promise.resolve(CATALOG);
    if (url === '/api/pages/catalog') return Promise.resolve({ catalog: [] });
    return Promise.resolve({});
  });
  return render(
    <AuthContext.Provider
      value={{
        user: { id: 1, role: 'ADMIN', userType: 'STAFF', email: 'admin@x' },
        tenant: { vertical },
        token: 'tok',
        loading: false,
      }}
    >
      <MemoryRouter>
        <RolesAdmin />
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

beforeEach(() => {
  fetchApiMock.mockReset();
  notifyObj.error.mockReset();
  notifyObj.success.mockReset();
  notifyObj.info.mockReset();
  notifyObj.confirm.mockReset();
  notifyObj.confirm.mockImplementation(() => Promise.resolve(true));
});

describe('role key editing', () => {
  it('shows the same Generic CRM permission count in the role row and editor', async () => {
    const role = {
      ...ADMIN_ROLE,
      visiblePermissionCount: 2,
      permissions: [
        { module: 'roles', action: 'read' },
        { module: 'contacts', action: 'read' },
      ],
    };
    const catalog = {
      catalog: { roles: ['read'], contacts: ['read'] },
      modules: [
        { module: 'roles', actions: ['read'] },
        { module: 'contacts', actions: ['read'] },
      ],
      domains: [
        { domain: 'CRM Core', modules: [{ module: 'contacts', actions: ['read'] }] },
        { domain: 'Admin & Platform', modules: [{ module: 'roles', actions: ['read'] }] },
      ],
      vertical: 'generic',
    };

    renderPage([role], { '/api/roles/catalog': catalog }, 'generic');

    const permissionsButton = await screen.findByRole('button', { name: /View permissions for Administrator/i });
    await waitFor(() => expect(permissionsButton).toHaveTextContent('1'));
    fireEvent.click(permissionsButton);
    expect(await screen.findByRole('button', { name: 'Selected (1)' })).toBeInTheDocument();
  });

  it('keeps long Generic CRM role descriptions inside the existing role column', async () => {
    const longDescription = 'A'.repeat(100);
    renderPage([{ ...ADMIN_ROLE, description: longDescription }], {
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
    }, 'generic');

    const description = await screen.findByText(longDescription);
    const roleCell = description.closest('td');

    expect(roleCell).toHaveStyle({ width: '38%', maxWidth: '0' });
    expect(description).toHaveStyle({
      whiteSpace: 'normal',
      overflowWrap: 'anywhere',
      wordBreak: 'break-word',
    });
  });

  it('caps Generic CRM role descriptions at 100 characters and warns immediately', async () => {
    renderPage([], {
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    const dialog = screen.getByRole('dialog', { name: 'Create a new role' });
    const description = within(dialog).getByPlaceholderText('What this role is for');

    fireEvent.change(description, { target: { value: 'A'.repeat(101) } });

    expect(description).toHaveValue('A'.repeat(100));
    expect(within(dialog).getByText('You cannot enter more than 100 characters.')).toHaveAttribute(
      'role',
      'alert',
    );
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/roles', expect.objectContaining({ method: 'POST' }));
  });

  it('caps edited Generic CRM role descriptions and clears the warning after correction', async () => {
    renderPage([{ ...ADMIN_ROLE, name: 'Billing Department' }], {
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Billing Department' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit role: Billing Department' });
    const description = dialog.querySelector('textarea');

    fireEvent.change(description, { target: { value: 'B'.repeat(101) } });
    expect(description).toHaveValue('B'.repeat(100));
    expect(within(dialog).getByText('You cannot enter more than 100 characters.')).toBeInTheDocument();

    fireEvent.change(description, { target: { value: 'Corrected description' } });
    expect(within(dialog).queryByText('You cannot enter more than 100 characters.')).toBeNull();
  });

  it('leaves the role-description limit off non-Generic CRM forms', async () => {
    renderPage([], {}, 'travel');

    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    const dialog = screen.getByRole('dialog', { name: 'Create a new role' });
    const description = within(dialog).getByPlaceholderText('What this role is for');
    fireEvent.change(description, { target: { value: 'A'.repeat(101) } });
    expect(description).toHaveValue('A'.repeat(101));
    expect(within(dialog).queryByText('You cannot enter more than 100 characters.')).toBeNull();
  });

  it('keeps at least one Generic CRM dashboard widget in the role layout', async () => {
    renderPage([ADMIN_ROLE], {
      '/api/widgets/catalog': {
        catalog: [{
          key: 'generic-total-deals',
          title: 'Total Deals',
          description: 'Total deals visible to the signed-in role.',
          category: 'Dashboard KPIs',
        }],
      },
      [`/api/roles/${ADMIN_ROLE.id}/widgets`]: {
        widgets: [{
          widgetKey: 'generic-total-deals',
          position: 10,
          isEnabled: true,
        }],
      },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: /Widgets/i }));
    const dialog = await screen.findByRole('dialog', { name: /Dashboard widgets: Administrator/i });
    const body = dialog.querySelector('[data-modal-region="body"]');
    const footer = dialog.querySelector('[data-modal-region="footer"]');
    expect(body).toBeInTheDocument();
    expect(footer).toBeInTheDocument();
    expect(within(footer).getByRole('button', { name: 'Save layout' })).toBeInTheDocument();
    expect(within(body).queryByRole('button', { name: 'Save layout' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'You cannot remove all widgets. At least one widget must remain.',
    );
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect(within(dialog).getByText('Total Deals')).toBeInTheDocument();
    expect(within(dialog).getByText(/Shown on \/dashboard \(1\)/i)).toBeInTheDocument();
  });

  it('excludes retired KPIs from the widget picker even with a stale catalog and saved role layout', async () => {
    const catalog = [
      { key: 'generic-expected-revenue', title: 'Expected Revenue' },
      { key: 'generic-total-contacts', title: 'Total Contacts' },
      { key: 'generic-conversion-rate', title: 'Conversion Rate' },
      { key: 'generic-total-deals', title: 'Total Deals' },
    ].map((widget) => ({ ...widget, category: 'Dashboard KPIs' }));
    renderPage([ADMIN_ROLE], {
      '/api/widgets/catalog': { catalog },
      [`/api/roles/${ADMIN_ROLE.id}/widgets`]: {
        widgets: catalog.map((widget, index) => ({ widgetKey: widget.key, position: index * 10, isEnabled: index !== 1 })),
      },
    }, 'generic');
    fireEvent.click(await screen.findByRole('button', { name: /Widgets/i }));
    const dialog = await screen.findByRole('dialog', { name: /Dashboard widgets: Administrator/i });
    await waitFor(() => expect(within(dialog).getByText('Total Deals')).toBeInTheDocument());
    for (const title of ['Expected Revenue', 'Total Contacts', 'Conversion Rate']) expect(within(dialog).queryByText(title)).not.toBeInTheDocument();
    const checks = within(dialog).getAllByRole('checkbox');
    expect(checks).toHaveLength(1);
    expect(checks[0]).toBeChecked();
  });

  it('shows Staff and Customer details in an icon tooltip for generic CRM only', async () => {
    renderPage([], {
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    const helpIcon = screen.getByRole('button', { name: 'Explain staff and customer user types' });
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.mouseEnter(helpIcon.parentElement);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip).toHaveTextContent(/Staff: Internal employees who work in the CRM/i);
    expect(tooltip).toHaveTextContent(/Customer: External users with a login account/i);
    expect(tooltip).toHaveStyle({
      position: 'absolute',
      background: 'var(--popover-bg, #fff)',
      opacity: '1',
    });

    fireEvent.mouseLeave(helpIcon.parentElement);
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.focus(helpIcon);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.blur(helpIcon);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    renderPage([], {}, 'travel');
    fireEvent.click((await screen.findAllByRole('button', { name: 'New role' })).at(-1));
    expect(screen.getByRole('option', { name: 'Staff' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Customer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Explain staff and customer user types' })).toBeNull();
  });

  it('offers only the Staff user type when creating a Generic CRM role', async () => {
    renderPage([], {
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));

    const dialog = screen.getByRole('dialog', { name: 'Create a new role' });
    const userType = within(dialog).getByRole('combobox', { name: 'User type' });
    expect(within(userType).getByRole('option', { name: 'Staff' })).toBeInTheDocument();
    expect(within(userType).queryByRole('option', { name: 'Customer' })).toBeNull();
  });

  it('suggests a key from the new role name until the key is edited', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    const name = screen.getByPlaceholderText('e.g. Receptionist');
    const key = screen.getByTestId('create-role-key-input');
    fireEvent.change(name, { target: { value: 'Travel Broker' } });
    expect(key.value).toBe('TRAVEL_BROKER');
    fireEvent.change(key, { target: { value: 'BROKER' } });
    fireEvent.change(name, { target: { value: 'Senior Travel Broker' } });
    expect(key.value).toBe('BROKER');
  });

  it.each(['travel', 'wellness'])('removes Page permission from the %s role-creation flow', async (vertical) => {
    renderPage([], {
      '/api/roles': (opts) => opts?.method === 'POST'
        ? { id: 501, name: 'Receptionist', key: 'RECEPTIONIST', permissions: [] }
        : { roles: [], tenantId: 11 },
      '/api/pages/catalog': {
        catalog: [{
          label: 'Contacts',
          path: '/contacts',
          category: 'CRM Core',
          requiredPermissions: [{ module: 'contacts', action: 'read' }],
        }],
      },
    }, vertical);
    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    const createDialog = screen.getByRole('dialog', { name: 'Create a new role' });
    for (const label of ['Display name', 'Key', 'User type', 'Data scope']) {
      expect(within(createDialog).getByText(label).parentElement.textContent).toContain('*');
    }
    expect(within(createDialog).getByText('Description (optional)').parentElement.textContent).not.toContain('*');
    expect(within(createDialog).queryByText('Page permission')).toBeNull();
    expect(within(createDialog).queryByRole('button', { name: 'Add permission' })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('e.g. Receptionist'), { target: { value: 'Receptionist' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/roles', expect.objectContaining({
      method: 'POST',
    })));
    const createCall = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/roles' && opts?.method === 'POST');
    expect(JSON.parse(createCall[1].body)).not.toHaveProperty('permissions');
    expect(screen.queryByRole('dialog', { name: 'Permissions: Receptionist' })).toBeNull();
  });

  it('requires the Add permission matrix only for generic CRM roles', async () => {
    renderPage([], {
      '/api/roles': (opts) => opts?.method === 'POST'
        ? {
            id: 502,
            name: 'Receptionist',
            key: 'RECEPTIONIST',
            permissions: [{ module: 'roles', action: 'read' }],
          }
        : { roles: [], tenantId: 11 },
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
      '/api/pages/catalog': {
        catalog: [{
          label: 'Roles',
          path: '/settings/roles',
          category: 'Admin & Platform',
          requiredPermissions: [{ module: 'roles', action: 'read' }],
        }],
      },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Receptionist'), { target: { value: 'Receptionist' } });
    expect(screen.queryByRole('combobox', { name: 'Page permission' })).toBeNull();
    expect(screen.getByText('Page permission').parentElement.textContent).toContain('*');

    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    expect(await screen.findByText('Please give this role permission to at least one page before creating it.')).toBeTruthy();
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/roles', expect.objectContaining({ method: 'POST' }));

    fireEvent.click(screen.getByRole('button', { name: 'Add permission' }));
    const draftDialog = await screen.findByRole('dialog', { name: 'Permissions: Receptionist' });
    fireEvent.click(draftDialog.querySelector('[aria-describedby="perm-desc-roles-read"]'));
    fireEvent.click(within(draftDialog).getByRole('button', { name: 'Apply permissions' }));
    expect(await screen.findByText('1 permission selected')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Create role' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/roles', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"permissions":[{"module":"roles","action":"read"}]'),
    })));
    expect(screen.queryByRole('dialog', { name: 'Permissions: Receptionist' })).toBeNull();
  });

  it('keeps generic role actions in a fixed footer outside the scrollable form body', async () => {
    renderPage([], {
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    const dialog = screen.getByRole('dialog', { name: 'Create a new role' });
    const body = dialog.querySelector('[data-modal-region="body"]');
    const footer = dialog.querySelector('[data-modal-region="footer"]');

    expect(body).toHaveStyle({ overflowY: 'auto', minHeight: '0' });
    expect(footer).toHaveStyle({ flexShrink: '0' });
    expect(body).toContainElement(within(dialog).getByPlaceholderText('e.g. Receptionist'));
    expect(footer).toContainElement(within(dialog).getByRole('button', { name: 'Create role' }));
    expect(body).not.toContainElement(within(dialog).getByRole('button', { name: 'Create role' }));
  });

  it('keeps Generic CRM permission actions fixed outside the scrollable matrix body', async () => {
    renderPage([], {
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: 'New role' }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Receptionist'), { target: { value: 'Receptionist' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add permission' }));

    const dialog = await screen.findByRole('dialog', { name: 'Permissions: Receptionist' });
    const body = dialog.querySelector('[data-modal-region="body"]');
    const footer = dialog.querySelector('[data-modal-region="footer"]');
    const applyButton = within(dialog).getByRole('button', { name: 'Apply permissions' });

    expect(body).toHaveStyle({ overflowY: 'auto', minHeight: '0' });
    expect(footer).toHaveStyle({ flexShrink: '0' });
    expect(footer).toContainElement(within(dialog).getByText('0 permissions selected'));
    expect(footer).toContainElement(applyButton);
    expect(body).not.toContainElement(applyButton);
  });

  it('keeps Generic CRM edit-role actions fixed outside the scrollable form body', async () => {
    renderPage([{ ...ADMIN_ROLE, name: 'Client' }], {
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: 'Edit Client' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit role: Client' });
    const body = dialog.querySelector('[data-modal-region="body"]');
    const footer = dialog.querySelector('[data-modal-region="footer"]');
    const saveButton = within(dialog).getByRole('button', { name: 'Save changes' });

    expect(body).toHaveStyle({ overflowY: 'auto', minHeight: '0' });
    expect(body).toContainElement(within(dialog).getByDisplayValue('Client'));
    expect(footer).toHaveStyle({ flexShrink: '0' });
    expect(footer).toContainElement(saveButton);
    expect(body).not.toContainElement(saveButton);
    expect(saveButton).toHaveAttribute('form', 'edit-role-form');
  });

  it('keeps Generic CRM lead visibility actions fixed while its data scrolls', async () => {
    renderPage([ADMIN_ROLE], {
      '/api/roles/catalog': { ...CATALOG, vertical: 'generic' },
      '/api/roles/lead-visibility': { visibility: 'closed' },
    }, 'generic');

    fireEvent.click(await screen.findByRole('button', { name: /Lead visibility:/i }));
    const dialog = screen.getByRole('dialog', { name: 'Lead visibility' });
    const body = dialog.querySelector('[data-modal-region="body"]');
    const footer = dialog.querySelector('[data-modal-region="footer"]');
    const options = within(dialog).getByRole('radiogroup', { name: 'Lead visibility bucket' });
    const saveButton = within(dialog).getByRole('button', { name: 'Save visibility' });

    expect(body).toHaveStyle({ overflowY: 'auto', minHeight: '0' });
    expect(body).toContainElement(options);
    expect(footer).toHaveStyle({ flexShrink: '0' });
    expect(footer).toContainElement(saveButton);
    expect(body).not.toContainElement(saveButton);
    expect(saveButton).toHaveAttribute('form', 'lead-visibility-form');
  });

  it('allows correcting the key of an unassigned custom role', async () => {
    renderPage([{ ...ADMIN_ROLE, id: 44, key: 'BROKER', name: 'broker', isSystem: false, userCount: 0 }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit broker' }));
    const key = screen.getByDisplayValue('BROKER');
    expect(key.disabled).toBe(false);
    fireEvent.change(key, { target: { value: 'SENIOR_BROKER' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/roles/44', expect.objectContaining({
      method: 'PUT',
      body: expect.stringContaining('"key":"SENIOR_BROKER"'),
    })));
  });

  it('locks the key when users are assigned', async () => {
    renderPage([{ ...ADMIN_ROLE, id: 44, key: 'BROKER', name: 'broker', isSystem: false, userCount: 1 }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit broker' }));
    expect(screen.getByDisplayValue('BROKER').disabled).toBe(true);
  });
});

describe('permission review', () => {
  it('shows exact page impact, flags missing page grants, and filters changed permissions', async () => {
    const role = {
      ...ADMIN_ROLE,
      permissions: ADMIN_ROLE.permissions.filter((permission) => permission.module !== 'contacts'),
    };
    renderPage([role], {
      '/api/pages/catalog': {
        catalog: [{
          label: 'Contact workspace',
          path: '/contacts',
          requiredPermissions: [
            { module: 'contacts', action: 'read' },
            { module: 'contacts', action: 'write' },
          ],
        }],
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = screen.getByRole('dialog', { name: /Permissions: Administrator/i });
    expect(dialog.style.width).toBe('100vw');
    expect(dialog.style.placeItems).toBe('center');
    await within(dialog).findAllByText(/Required for: Contact workspace/);
    const contactCard = within(dialog).getByText('Contacts').closest('div[style*="border-radius"]');
    const writeTooltip = within(contactCard).getByRole('checkbox', { name: /write/i }).closest('label').getAttribute('title');
    expect(writeTooltip).toMatch(/contacts\.write: Create new records in this module/i);
    expect(writeTooltip).toMatch(/Traveller, customer, and partner contact directory/i);
    expect(writeTooltip).toMatch(/Required for: Contact workspace/i);
    expect(writeTooltip).toMatch(/Create new records in this module/i);
    const touchButton = within(contactCard).getByLabelText('Details for contacts.write', { selector: 'button' });
    fireEvent.click(touchButton);
    expect(touchButton.getAttribute('aria-expanded')).toBe('true');
    expect(within(contactCard).getByRole('note').textContent).toContain(writeTooltip);
    fireEvent.click(touchButton);
    expect(within(contactCard).queryByRole('note')).toBeNull();
    fireEvent.click(within(contactCard).getByRole('checkbox', { name: /write/i }));
    expect(within(contactCard).getByText(/Contact workspace also needs/i)).toBeTruthy();
    fireEvent.click(within(contactCard).getByRole('button', { name: 'contacts.read' }));
    expect(within(contactCard).queryByText(/also needs/i)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: /Changed \(2\)/i }));
    expect(within(dialog).getByText('Contacts')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /Collapse all/i }));
    expect(within(dialog).queryByRole('checkbox', { name: 'Read all modules for CRM Core' })).toBeNull();
  });
});

// ─────────── Phase 3 — Critical permission warning ───────────

describe('Phase 3 — critical permission removal warning', () => {
  it('shows the warning when admin would uncheck roles.manage', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    await screen.findByText(/Permissions: Administrator/i);

    // Uncheck roles.manage directly; bulk selectors are separate from permission actions.
    const dialog = screen.getByRole('dialog', { name: /Permissions: Administrator/i });
    fireEvent.click(dialog.querySelector('[aria-describedby="perm-desc-roles-manage"]'));

    fireEvent.click(await screen.findByRole('button', { name: /Save permissions/i }));

    // Critical warning surfaces
    const modal = await screen.findByTestId('critical-perms-confirm-modal');
    expect(modal).toBeTruthy();
    expect(modal.textContent).toMatch(/Roles & Permissions/i);
    expect(modal.textContent).toMatch(/roles\.manage/);
  });

  it('does NOT show the warning when no critical perm is unchecked', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    await screen.findByText(/Permissions: Administrator/i);

    // Toggle contacts.write only (non-critical)
    const dialog = screen.getByRole('dialog', { name: /Permissions: Administrator/i });
    fireEvent.click(dialog.querySelector('[aria-describedby="perm-desc-contacts-write"]'));
    fireEvent.click(await screen.findByRole('button', { name: /Save permissions/i }));

    // The critical warning should NOT appear; the PUT goes straight
    // through (fetchApi mock returns {} which becomes success).
    await waitFor(() => {
      expect(screen.queryByTestId('critical-perms-confirm-modal')).toBeNull();
    });
  });

  it('Continue button on the warning fires the PUT', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/roles' && (!opts || !opts.method)) {
        return Promise.resolve({ roles: [ADMIN_ROLE], tenantId: 11 });
      }
      if (url === '/api/roles/catalog') return Promise.resolve(CATALOG);
      if (url === '/api/pages/catalog') return Promise.resolve({ catalog: [] });
      if (url === `/api/roles/${ADMIN_ROLE.id}/permissions` && opts?.method === 'PUT') {
        return Promise.resolve({
          roleId: ADMIN_ROLE.id,
          permissions: [],
          newVersion: { id: 99, versionNumber: 3, changeType: 'UPDATE' },
        });
      }
      return Promise.resolve({});
    });
    render(
      <AuthContext.Provider
        value={{ user: { id: 1, role: 'ADMIN', userType: 'STAFF', email: 'admin@x' }, tenant: { vertical: 'travel' }, token: 'tok', loading: false }}
      >
        <MemoryRouter><RolesAdmin /></MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    await screen.findByText(/Permissions: Administrator/i);

    // Uncheck roles.manage directly; bulk selectors are separate from permission actions.
    const dialog = screen.getByRole('dialog', { name: /Permissions: Administrator/i });
    fireEvent.click(dialog.querySelector('[aria-describedby="perm-desc-roles-manage"]'));

    fireEvent.click(await screen.findByRole('button', { name: /Save permissions/i }));
    const continueBtn = await screen.findByTestId('critical-perms-continue');
    fireEvent.click(continueBtn);

    await waitFor(() => {
      const puts = fetchApiMock.mock.calls.filter(
        ([url, opts]) => url === `/api/roles/${ADMIN_ROLE.id}/permissions` && opts?.method === 'PUT',
      );
      expect(puts.length).toBeGreaterThanOrEqual(1);
    });
  });
});

// ─────────── Scenario 1 — lockout error banner ───────────

describe('Member delete — destructive removal from the role modal', () => {
  it('opens the delete confirmation and DELETEs the member account endpoint', async () => {
    renderPage([ADMIN_ROLE], {
      [`/api/roles/${ADMIN_ROLE.id}/users`]: {
        users: [
          {
            id: 7,
            name: 'Demo User',
            email: 'user@acme.test',
            userType: 'STAFF',
          },
        ],
      },
    });

    fireEvent.click(
      await screen.findByRole('button', { name: /View 1 users in Administrator/i }),
    );

    const modal = await screen.findByRole('dialog', { name: /Members of Administrator/i });
    fireEvent.click(within(modal).getByRole('button', { name: /^Delete$/i }));

    await waitFor(() => {
      expect(notifyObj.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Delete user account',
          message: expect.stringContaining('permanently deletes the user account'),
          confirmText: 'Delete',
          destructive: true,
        }),
      );
      const delCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === `/api/roles/${ADMIN_ROLE.id}/members/7` && opts?.method === 'DELETE',
      );
      expect(delCall).toBeTruthy();
      expect(notifyObj.success).toHaveBeenCalledWith('User deleted');
    });
  });
});

describe('Scenario 1 — 409 LOCKOUT_PREVENTED surfaces the error banner with recovery link', () => {
  it('renders the lockout banner when PUT returns 409 with the spec body', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/roles' && (!opts || !opts.method)) {
        return Promise.resolve({ roles: [ADMIN_ROLE], tenantId: 11 });
      }
      if (url === '/api/roles/catalog') return Promise.resolve(CATALOG);
      if (url === '/api/pages/catalog') return Promise.resolve({ catalog: [] });
      if (url === `/api/roles/${ADMIN_ROLE.id}/permissions` && opts?.method === 'PUT') {
        const err = new Error('This change would remove RBAC administration access from all active users.');
        err.status = 409;
        err.body = {
          error: 'This change would remove RBAC administration access from all active users.',
          code: 'LOCKOUT_PREVENTED',
          criticalPermissions: ['roles.read', 'roles.manage'],
          qualifyingUserCount: 0,
          qualifyingUserIds: [],
        };
        return Promise.reject(err);
      }
      return Promise.resolve({});
    });
    render(
      <AuthContext.Provider value={{ user: { id: 1, role: 'ADMIN', userType: 'STAFF', email: 'admin@x' }, tenant: { vertical: 'travel' }, token: 'tok', loading: false }}>
        <MemoryRouter><RolesAdmin /></MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    await screen.findByText(/Permissions: Administrator/i);
    // Uncheck BOTH critical perms directly; module selectors are separate from actions.
    const dialog = screen.getByRole('dialog', { name: /Permissions: Administrator/i });
    fireEvent.click(dialog.querySelector('[aria-describedby="perm-desc-roles-read"]'));
    fireEvent.click(dialog.querySelector('[aria-describedby="perm-desc-roles-manage"]'));
    fireEvent.click(await screen.findByRole('button', { name: /Save permissions/i }));
    // Past the critical-warning modal
    fireEvent.click(await screen.findByTestId('critical-perms-continue'));

    // Wait for the lockout banner
    const banner = await screen.findByTestId('lockout-error-banner');
    expect(banner.textContent).toMatch(/Save rejected/i);
    expect(banner.textContent).toMatch(/lockout/i);
    expect(banner.textContent).toMatch(/0 active user/i);
    // Recovery link present
    const historyBtn = within(banner).getByRole('button', { name: /View role history/i });
    expect(historyBtn).toBeTruthy();
  });
});

// ─────────── Scenario 3 — Restore previous version ───────────

describe('Scenario 3 — restore previous version', () => {
  it('clicking Restore on a non-current version POSTs /restore with versionId', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/roles' && (!opts || !opts.method)) {
        return Promise.resolve({ roles: [ADMIN_ROLE], tenantId: 11 });
      }
      if (url === '/api/roles/catalog') return Promise.resolve(CATALOG);
      if (url === '/api/pages/catalog') return Promise.resolve({ catalog: [] });
      if (url === `/api/roles/${ADMIN_ROLE.id}/permissions/versions`) {
        return Promise.resolve({
          roleId: ADMIN_ROLE.id,
          versions: [
            {
              id: 102,
              roleId: ADMIN_ROLE.id,
              versionNumber: 2,
              permissionCount: 4,
              changeType: 'UPDATE',
              changedAt: '2026-06-16T12:00:00Z',
              note: null,
              changedBy: { id: 1, name: 'Admin', email: 'a@x' },
              permissions: [],
              isCurrent: true,
            },
            {
              id: 101,
              roleId: ADMIN_ROLE.id,
              versionNumber: 1,
              permissionCount: 7,
              changeType: 'INITIAL',
              changedAt: '2026-06-16T11:00:00Z',
              note: 'Auto-snapshot',
              changedBy: null,
              permissions: [],
              isCurrent: false,
            },
          ],
        });
      }
      if (url === `/api/roles/${ADMIN_ROLE.id}/permissions/restore` && opts?.method === 'POST') {
        return Promise.resolve({
          roleId: ADMIN_ROLE.id,
          permissions: [],
          newVersion: { id: 103, versionNumber: 3, changeType: 'RESTORE' },
        });
      }
      return Promise.resolve({});
    });
    render(
      <AuthContext.Provider value={{ user: { id: 1, role: 'ADMIN', userType: 'STAFF', email: 'admin@x' }, tenant: { vertical: 'travel' }, token: 'tok', loading: false }}>
        <MemoryRouter><RolesAdmin /></MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    await screen.findByText(/Permissions: Administrator/i);
    fireEvent.click(await screen.findByTestId('open-permissions-history'));

    // History modal renders both versions
    const list = await screen.findByTestId('permissions-history-list');
    expect(list).toBeTruthy();
    // v1 has a Restore button (not current); v2 does not
    const restoreBtn = await screen.findByTestId('restore-version-1');
    expect(restoreBtn).toBeTruthy();
    expect(screen.queryByTestId('restore-version-2')).toBeNull();

    fireEvent.click(restoreBtn);

    await waitFor(() => {
      const posts = fetchApiMock.mock.calls.filter(
        ([url, opts]) => url === `/api/roles/${ADMIN_ROLE.id}/permissions/restore` && opts?.method === 'POST',
      );
      expect(posts).toHaveLength(1);
      const body = JSON.parse(posts[0][1].body);
      expect(body.versionId).toBe(101);
    });
    // Success toast confirms the restore in plain language — no
    // internal version numbers leak into user-facing copy. The
    // History modal is the place admins see "Version N"; the toast
    // anchors on the source-version's date instead.
    await waitFor(() =>
      expect(notifyObj.success).toHaveBeenCalledWith(
        expect.stringMatching(/Restored "Administrator" to/i),
      ),
    );
    const lastCallArg = notifyObj.success.mock.calls.at(-1)[0];
    expect(lastCallArg).not.toMatch(/\bv\d+\b/);
    expect(lastCallArg).not.toMatch(/saved as/i);
  });
});

// ─────────── Phase 2 — severity badges (Critical / Caution) ──────────

describe('Phase 2 — severity badges in the permissions matrix', () => {
  // Each test opens the matrix and asserts badge presence/severity by
  // testid. The badges derive from the existing CRITICAL_RBAC_KEYS +
  // SENSITIVE_PERMISSIONS_CLIENT constants in RolesAdmin.jsx — no
  // UI-only allow-list. Test #7 below uses `developer.manage` to
  // prove the derivation.

  async function openMatrix() {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    await screen.findByText(/Permissions: Administrator/i);
  }

  it('1. roles.read renders a Critical badge', async () => {
    await openMatrix();
    const badge = await screen.findByTestId('perm-badge-roles-read');
    expect(badge).toBeTruthy();
    expect(badge.dataset.severity).toBe('critical');
    expect(badge.textContent).toMatch(/Critical/i);
  });

  it('2. roles.manage renders a Critical badge (Critical wins over Caution)', async () => {
    await openMatrix();
    const badge = await screen.findByTestId('perm-badge-roles-manage');
    // roles.manage is in BOTH CRITICAL_RBAC_KEYS and
    // SENSITIVE_PERMISSIONS_CLIENT — the classifier returns
    // 'critical' first, so the badge is Critical (precedence rule).
    expect(badge.dataset.severity).toBe('critical');
    expect(badge.textContent).toMatch(/Critical/i);
    expect(badge.textContent).not.toMatch(/Caution/i);
  });

  it('3. Critical tooltip text renders correctly', async () => {
    await openMatrix();
    const badge = await screen.findByTestId('perm-badge-roles-read');
    const title = badge.getAttribute('title') || '';
    expect(title).toMatch(/RBAC-critical permission/i);
    expect(title).toMatch(/Removing this can prevent users from administering/i);
    expect(title).toMatch(/The server will reject changes/i);
  });

  it('4. Caution-classified permissions render a Caution badge', async () => {
    await openMatrix();
    // staff.manage is in SENSITIVE_PERMISSIONS_CLIENT but NOT in
    // CRITICAL_RBAC_KEYS — should classify as Caution.
    const staffManageBadge = await screen.findByTestId('perm-badge-staff-manage');
    expect(staffManageBadge.dataset.severity).toBe('caution');
    expect(staffManageBadge.textContent).toMatch(/Caution/i);
    expect(staffManageBadge.textContent).not.toMatch(/Critical/i);
  });

  it('5. Caution tooltip text renders correctly', async () => {
    await openMatrix();
    const badge = await screen.findByTestId('perm-badge-staff-manage');
    const title = badge.getAttribute('title') || '';
    expect(title).toMatch(/Operationally important permission/i);
    expect(title).toMatch(/user management, onboarding, reporting/i);
    expect(title).toMatch(/Review carefully before saving/i);
  });

  it('6. Ordinary permissions render no badge', async () => {
    await openMatrix();
    // contacts.read / contacts.write are in neither classification set
    expect(screen.queryByTestId('perm-badge-contacts-read')).toBeNull();
    expect(screen.queryByTestId('perm-badge-contacts-write')).toBeNull();
    // staff.read is in neither set (only the write-tier staff.* are
    // sensitive). Pins the contract: the badge tracks the existing
    // SENSITIVE_PERMISSIONS_CLIENT exactly, not a broader allow-list.
    expect(screen.queryByTestId('perm-badge-staff-read')).toBeNull();
    // developer.read — read-tier dev perm is not sensitive
    expect(screen.queryByTestId('perm-badge-developer-read')).toBeNull();
  });

  it('7. Badge rendering is driven by permission classification metadata, not hardcoded UI checks', async () => {
    await openMatrix();
    // developer.manage is in SENSITIVE_PERMISSIONS_CLIENT (defined
    // independently of any roles/staff hardcoding). If the badge
    // were keyed to a hardcoded ["roles.*", "staff.*"] allow-list,
    // this test would fail. The badge appearing here proves the
    // classifier reads from the existing source-of-truth set.
    const devManageBadge = await screen.findByTestId('perm-badge-developer-manage');
    expect(devManageBadge.dataset.severity).toBe('caution');
    expect(devManageBadge.textContent).toMatch(/Caution/i);
    // Same metadata-driven assertion in the opposite direction:
    // developer.read is NOT in the sensitive set, so no badge.
    expect(screen.queryByTestId('perm-badge-developer-read')).toBeNull();
  });
});

// ─────── Phase 2 — CriticalPermsConfirmModal copy update ─────────────

describe('Phase 2 — CriticalPermsConfirmModal carries the restore guidance', () => {
  it('renders the History recovery hint inside the confirmation modal', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    await screen.findByText(/Permissions: Administrator/i);

    // Uncheck the Critical badge's roles.manage action.
    const dialog = screen.getByRole('dialog', { name: /Permissions: Administrator/i });
    fireEvent.click(dialog.querySelector('[aria-describedby="perm-desc-roles-manage"]'));

    fireEvent.click(await screen.findByRole('button', { name: /Save permissions/i }));
    const modal = await screen.findByTestId('critical-perms-confirm-modal');
    expect(modal).toBeTruthy();

    // Recovery callout block present + names History as the recovery
    // path — spec-pinned copy.
    const hint = await screen.findByTestId('critical-perms-recovery-hint');
    expect(hint.textContent).toMatch(/restore a previous version from .*History/i);
    expect(hint.textContent).toMatch(/required permissions/i);
  });
});

// ─────────── Per-vertical MODULE_DESCRIPTIONS override ────────────
//
// The permissions matrix renders one module card per catalog entry
// with a one-line description. Some descriptions used to leak
// wellness-specific terminology into the travel CRM — e.g. the
// shared `invoices` module's description read "Patient + customer
// invoice records …" on every vertical. The fix routes every
// description lookup through getModuleDescription(module, vertical)
// which consults a per-vertical override map (only entries that
// differ get overrides; everything else falls through to the base
// description).
//
// These tests pin: (a) travel tenants see travel-flavoured wording,
// (b) wellness keeps its existing wording, (c) generic falls through
// to the neutral base.

describe('Per-vertical MODULE_DESCRIPTIONS overrides', () => {
  const INVOICES_CATALOG = {
    catalog: {
      invoices: ['read', 'write'],
      contacts: ['read'],
    },
    modules: [
      { module: 'invoices', actions: ['read', 'write'] },
      { module: 'contacts', actions: ['read'] },
    ],
    domains: [
      { domain: 'Financial', modules: [{ module: 'invoices', actions: ['read', 'write'] }] },
      { domain: 'CRM Core',  modules: [{ module: 'contacts', actions: ['read'] }] },
    ],
    vertical: 'travel',
  };
  const ROLE_FIXTURE = {
    id: 100,
    key: 'CUSTOM',
    name: 'Custom',
    description: 'A role',
    isSystem: false,
    isActive: true,
    userType: 'STAFF',
    landingPath: null,
    userCount: 0,
    permissionCount: 0,
    visiblePermissionCount: 0,
    hiddenPermissionCount: 0,
    permissions: [],
  };

  function renderWithVertical(vertical) {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/roles' && (!opts || !opts.method || opts.method === 'GET')) {
        return Promise.resolve({ roles: [ROLE_FIXTURE], tenantId: 11 });
      }
      if (url === '/api/roles/catalog') {
        return Promise.resolve({ ...INVOICES_CATALOG, vertical });
      }
      if (url === '/api/pages/catalog') return Promise.resolve({ catalog: [] });
      return Promise.resolve({});
    });
    return render(
      <AuthContext.Provider
        value={{
          user: { id: 1, role: 'ADMIN', userType: 'STAFF', email: 'admin@x' },
          tenant: { vertical },
          token: 'tok',
          loading: false,
        }}
      >
        <MemoryRouter>
          <RolesAdmin />
        </MemoryRouter>
      </AuthContext.Provider>,
    );
  }

  it('travel tenant shows the exact Travel sidebar invoices description (no "Patient")', async () => {
    renderWithVertical('travel');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Custom/i }));
    await screen.findByText(/Permissions: Custom/i);
    // The matrix renders the description as the text underneath the
    // module name. Find it by partial match.
    expect(
      await screen.findByText(/Travel customer invoices and payment links/i),
    ).toBeTruthy();
    expect(screen.queryByText(/Patient \+ customer/i)).toBeNull();
    const dialog = screen.getByRole('dialog', { name: /Permissions: Custom/i });
    expect(within(dialog).getByText('Invoices').closest('div[style*="border-radius"]').querySelector('[aria-describedby="perm-desc-invoices-read"]').closest('label').getAttribute('title'))
      .toMatch(/invoices\.read:.*Travel customer invoices and payment links/i);
  });

  it('wellness tenant keeps its existing wellness-flavoured invoices description', async () => {
    renderWithVertical('wellness');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Custom/i }));
    await screen.findByText(/Permissions: Custom/i);
    expect(
      await screen.findByText(/Patient \+ customer invoice records/i),
    ).toBeTruthy();
    expect(screen.queryByText(/Customer \+ traveler/i)).toBeNull();
  });

  it('generic tenant uses the exact Generic sidebar description', async () => {
    renderWithVertical('generic');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Custom/i }));
    await screen.findByText(/Permissions: Custom/i);
    // Generic uses the same wording as its sidebar search catalogue.
    expect(
      await screen.findByText(/^Invoice ledger \+ payment links$/i),
    ).toBeTruthy();
    expect(screen.queryByText(/Patient/i)).toBeNull();
    expect(screen.queryByText(/traveler/i)).toBeNull();
  });
});

describe('tenant page visibility in the permission matrix', () => {
  it('checks a stored grant when its page becomes available while the modal is open', async () => {
    let catalog = {
      catalog: { roles: ['read', 'manage'] },
      modules: [{ module: 'roles', actions: ['read', 'manage'] }],
      domains: [{ domain: 'Admin & Platform', modules: [{ module: 'roles', actions: ['read', 'manage'] }] }],
      hiddenModules: ['deals'],
      vertical: 'generic',
    };
    const roleWithStoredDealAccess = {
      ...ADMIN_ROLE,
      permissions: [...ADMIN_ROLE.permissions, { module: 'deals', action: 'read' }],
      unavailablePermissions: [{ module: 'deals', action: 'read' }],
    };

    renderPage([roleWithStoredDealAccess], { '/api/roles/catalog': () => catalog }, 'generic');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });
    expect(within(dialog).queryByText('Deals')).not.toBeInTheDocument();

    catalog = {
      catalog: { roles: ['read', 'manage'], deals: ['read'] },
      modules: [
        { module: 'roles', actions: ['read', 'manage'] },
        { module: 'deals', actions: ['read'] },
      ],
      domains: [
        { domain: 'CRM Core', modules: [{ module: 'deals', actions: ['read'] }] },
        { domain: 'Admin & Platform', modules: [{ module: 'roles', actions: ['read', 'manage'] }] },
      ],
      hiddenModules: [],
      vertical: 'generic',
    };
    fireEvent(window, new CustomEvent('tenant:page-visibility-changed'));

    expect(await within(dialog).findByText('Deals')).toBeInTheDocument();
    expect(dialog.querySelector('[aria-describedby="perm-desc-deals-read"]')).toBeChecked();
  });

  it('counts only visible checked permissions while preserving hidden stored grants', async () => {
    const roleWithHiddenGrant = {
      ...ADMIN_ROLE,
      permissions: [
        { module: 'roles', action: 'read' },
        { module: 'roles', action: 'manage' },
        { module: 'deals', action: 'read' },
      ],
      unavailablePermissions: [{ module: 'deals', action: 'read' }],
    };
    const catalog = {
      catalog: { roles: ['read', 'manage'] },
      modules: [{ module: 'roles', actions: ['read', 'manage'] }],
      domains: [{ domain: 'Admin & Platform', modules: [{ module: 'roles', actions: ['read', 'manage'] }] }],
      hiddenModules: ['deals'],
      vertical: 'generic',
    };

    renderPage([roleWithHiddenGrant], { '/api/roles/catalog': catalog }, 'generic');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });

    expect(within(dialog).getByRole('button', { name: 'Selected (2)' })).toBeInTheDocument();
    expect(within(dialog).getByText('2 permissions selected')).toBeInTheDocument();
  });

  it('uses separate Wellness sidebar names and descriptions for Wellness modules', async () => {
    const catalog = {
      catalog: {
        wellness_services: ['read'],
        wellness_service_categories: ['read'],
        wellness_memberships: ['read'],
      },
      modules: [
        { module: 'wellness_services', actions: ['read'] },
        { module: 'wellness_service_categories', actions: ['read'] },
        { module: 'wellness_memberships', actions: ['read'] },
      ],
      domains: [{
        domain: 'Catalog',
        modules: [
          { module: 'wellness_services', actions: ['read'] },
          { module: 'wellness_service_categories', actions: ['read'] },
          { module: 'wellness_memberships', actions: ['read'] },
        ],
      }],
      vertical: 'wellness',
    };
    const pageCatalog = {
      catalog: [
        {
          path: '/wellness/services',
          label: 'Service Catalog',
          description: 'Service catalogue + packages',
          requiredPermissions: [{ module: 'wellness_services', action: 'read' }],
        },
        {
          path: '/wellness/service-categories',
          label: 'Service Categories',
          description: 'Hierarchical taxonomy of services',
          requiredPermissions: [{ module: 'wellness_service_categories', action: 'read' }],
        },
        {
          path: '/wellness/memberships',
          label: 'Memberships',
          description: 'Membership plans + tiers',
          requiredPermissions: [{ module: 'wellness_memberships', action: 'read' }],
        },
      ],
    };

    renderPage([ADMIN_ROLE], {
      '/api/roles/catalog': catalog,
      '/api/pages/catalog': pageCatalog,
    }, 'wellness');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = screen.getByRole('dialog', { name: /Permissions: Administrator/i });

    expect(await within(dialog).findByText('Service Catalog')).toBeInTheDocument();
    expect(within(dialog).getByText('Service Categories')).toBeInTheDocument();
    expect(within(dialog).getByText('Memberships')).toBeInTheDocument();
    expect(within(dialog).getByText('Service catalogue + packages')).toBeInTheDocument();
    expect(within(dialog).getByText('Hierarchical taxonomy of services')).toBeInTheDocument();
    expect(within(dialog).getByText('Membership plans + tiers')).toBeInTheDocument();
  });

  it('labels the three Attendance permissions exactly like the Attendance tabs', async () => {
    const modules = [
      { module: 'wellness_attendance', actions: ['read', 'write'] },
      { module: 'wellness_attendance_dashboard', actions: ['read'] },
      { module: 'wellness_attendance_regularization', actions: ['read', 'manage'] },
    ];
    const catalog = {
      catalog: Object.fromEntries(modules.map(({ module, actions }) => [module, actions])),
      modules,
      domains: [{ domain: 'Attendance', modules }],
      vertical: 'wellness',
    };

    renderPage([ADMIN_ROLE], {
      '/api/roles/catalog': catalog,
      '/api/pages/catalog': { catalog: [] },
    }, 'wellness');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });

    expect(within(dialog).getByRole('button', { name: /Attendance.*3 modules/i })).toBeInTheDocument();
    expect(within(dialog).getByText('My attendance')).toBeInTheDocument();
    expect(within(dialog).getByText('All Staff')).toBeInTheDocument();
    expect(within(dialog).getByText('Attendance Regularisation')).toBeInTheDocument();
    expect(within(dialog).queryByText('wellness attendance dashboard')).not.toBeInTheDocument();
  });

  it('uses separate Travel sidebar names and descriptions for Travel modules', async () => {
    const catalog = {
      catalog: {
        travel_dashboard: ['read'],
        quote_builder: ['read'],
        supplier_credentials: ['read'],
      },
      modules: [
        { module: 'travel_dashboard', actions: ['read'] },
        { module: 'quote_builder', actions: ['read'] },
        { module: 'supplier_credentials', actions: ['read'] },
      ],
      domains: [{
        domain: 'Travel',
        modules: [
          { module: 'travel_dashboard', actions: ['read'] },
          { module: 'quote_builder', actions: ['read'] },
          { module: 'supplier_credentials', actions: ['read'] },
        ],
      }],
      vertical: 'travel',
    };

    renderPage([ADMIN_ROLE], { '/api/roles/catalog': catalog }, 'travel');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = screen.getByRole('dialog', { name: /Permissions: Administrator/i });

    expect(within(dialog).getByText('Dashboard')).toBeInTheDocument();
    expect(within(dialog).getByText('Quote Builder')).toBeInTheDocument();
    expect(within(dialog).getByText('Supplier Credentials')).toBeInTheDocument();
    expect(within(dialog).getByText('Travel sales, operations, and performance overview.')).toBeInTheDocument();
    expect(within(dialog).getByText('Build detailed customer travel quotations.')).toBeInTheDocument();
    expect(within(dialog).getByText('Supplier integration credentials and access settings.')).toBeInTheDocument();
  });

  it.each(['generic', 'wellness', 'travel'])(
    'selects all non-admin permissions while preserving Admin & Platform grants for %s roles',
    async (vertical) => {
      const catalog = {
        ...CATALOG,
        vertical,
        catalog: { ...CATALOG.catalog, leads: ['read', 'write'] },
        modules: [...CATALOG.modules, { module: 'leads', actions: ['read', 'write'] }],
        domains: CATALOG.domains.map((domain) => domain.domain === 'CRM Core'
          ? {
              ...domain,
              modules: [...domain.modules, { module: 'leads', actions: ['read', 'write'] }],
            }
          : domain),
      };
      const managerRole = {
        ...ADMIN_ROLE,
        key: 'MANAGER',
        name: 'Manager',
        permissions: [
          { module: 'leads', action: 'read' },
          { module: 'roles', action: 'read' },
        ],
      };

      renderPage([managerRole], { '/api/roles/catalog': catalog }, vertical);
      fireEvent.click(await screen.findByRole('button', { name: /View permissions for Manager/i }));
      const dialog = await screen.findByRole('dialog', { name: /Permissions: Manager/i });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Select all non-admin permissions' }));

      expect(dialog.querySelector('[aria-describedby="perm-desc-leads-read"]')).toBeChecked();
      expect(dialog.querySelector('[aria-describedby="perm-desc-leads-write"]')).toBeChecked();
      expect(dialog.querySelector('[aria-describedby="perm-desc-roles-read"]')).toBeChecked();
      expect(dialog.querySelector('[aria-describedby="perm-desc-roles-manage"]')).not.toBeChecked();
      expect(dialog.querySelector('[aria-describedby="perm-desc-staff-read"]')).not.toBeChecked();
      expect(dialog.querySelector('[aria-describedby="perm-desc-developer-manage"]')).not.toBeChecked();
    },
  );

  it.each(['generic', 'wellness', 'travel'])(
    'bulk-selects each standard action across non-admin modules only for %s CRM',
    async (vertical) => {
      const businessModules = [
        { module: 'deals', actions: ['read', 'write', 'update', 'delete', 'export'] },
        { module: 'leads', actions: ['read', 'write', 'update', 'delete'] },
        { module: 'reports', actions: ['read', 'export'] },
      ];
      const adminModule = { module: 'roles', actions: ['read', 'write', 'update', 'delete', 'manage'] };
      const catalog = {
        ...CATALOG,
        vertical,
        catalog: Object.fromEntries(
          [...businessModules, adminModule].map(({ module, actions }) => [module, actions]),
        ),
        modules: [...businessModules, adminModule],
        domains: [
          { domain: 'CRM Core', modules: businessModules },
          { domain: 'Admin & Platform', modules: [adminModule] },
        ],
      };
      const role = { ...ADMIN_ROLE, permissions: [] };

      renderPage([role], { '/api/roles/catalog': catalog }, vertical);
      fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
      const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });
      expect(within(dialog).getByRole('heading', {
        name: `All non-admin modules · ${businessModules.length} modules`,
      })).toBeInTheDocument();

      for (const action of ['read', 'write', 'update', 'delete']) {
        const actionName = `${action[0].toUpperCase()}${action.slice(1)} all non-admin modules`;
        const actionToggle = within(dialog).getByRole('checkbox', { name: actionName });
        fireEvent.click(actionToggle);

        businessModules.forEach(({ module, actions }) => {
          const checkbox = dialog.querySelector(`[aria-describedby="perm-desc-${module}-${action}"]`);
          if (actions.includes(action)) expect(checkbox).toBeChecked();
          else expect(checkbox).toBeNull();
        });
        expect(dialog.querySelector(`[aria-describedby="perm-desc-roles-${action}"]`)).not.toBeChecked();
        expect(dialog.querySelector('[aria-describedby="perm-desc-deals-export"]')).not.toBeChecked();

        fireEvent.click(actionToggle);
      }
    },
  );

  it('keeps the global bulk action non-admin-only for the Admin role too', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });
    const bulkToggle = within(dialog).getByRole('button', { name: 'Select all non-admin permissions' });

    fireEvent.click(bulkToggle);

    expect(dialog.querySelector('[aria-describedby="perm-desc-contacts-write"]')).toBeChecked();
    expect(dialog.querySelector('[aria-describedby="perm-desc-roles-read"]')).toBeChecked();
    expect(dialog.querySelector('[aria-describedby="perm-desc-roles-manage"]')).toBeChecked();
    expect(dialog.querySelector('[aria-describedby="perm-desc-staff-manage"]')).toBeChecked();
    expect(dialog.querySelector('[aria-describedby="perm-desc-staff-read"]')).not.toBeChecked();
    expect(dialog.querySelector('[aria-describedby="perm-desc-developer-manage"]')).not.toBeChecked();
  });

  it('selects every module permission in a domain together', async () => {
    const crmModules = [
      { module: 'contacts', actions: ['read', 'write'] },
      { module: 'leads', actions: ['read', 'write'] },
      { module: 'tasks', actions: ['read', 'write'] },
      { module: 'quotes', actions: ['read', 'write'] },
    ];
    const catalog = {
      ...CATALOG,
      catalog: {
        ...CATALOG.catalog,
        leads: ['read', 'write'],
        tasks: ['read', 'write'],
        quotes: ['read', 'write'],
      },
      modules: [...CATALOG.modules, ...crmModules.slice(1)],
      domains: CATALOG.domains.map((domain) => domain.domain === 'CRM Core'
        ? { ...domain, modules: crmModules }
        : domain),
    };
    const role = { ...ADMIN_ROLE, permissions: [] };
    renderPage([role], { '/api/roles/catalog': catalog });
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });
    const domainToggle = within(dialog).getByRole('checkbox', {
      name: 'Select all module permissions for CRM Core',
    });

    expect(domainToggle).not.toBeChecked();
    fireEvent.click(domainToggle);
    crmModules.forEach(({ module, actions }) => {
      actions.forEach((action) => {
        expect(dialog.querySelector(`[aria-describedby="perm-desc-${module}-${action}"]`)).toBeChecked();
      });
    });
    expect(domainToggle).toBeChecked();

    fireEvent.click(domainToggle);
    crmModules.forEach(({ module, actions }) => {
      actions.forEach((action) => {
        expect(dialog.querySelector(`[aria-describedby="perm-desc-${module}-${action}"]`)).not.toBeChecked();
      });
    });
    expect(domainToggle).not.toBeChecked();
  });

  it.each(['generic', 'wellness', 'travel'])(
    'bulk-selects read, write, update, and delete independently within a category for %s CRM',
    async (vertical) => {
      const crmModules = [
        { module: 'deals', actions: ['read', 'write', 'update', 'delete', 'export'] },
        { module: 'leads', actions: ['read', 'write', 'update', 'delete'] },
        { module: 'reports', actions: ['read', 'export'] },
      ];
      const catalog = {
        ...CATALOG,
        vertical,
        catalog: Object.fromEntries(crmModules.map(({ module, actions }) => [module, actions])),
        modules: crmModules,
        domains: [{ domain: 'CRM Core', modules: crmModules }],
      };
      const role = { ...ADMIN_ROLE, permissions: [] };

      renderPage([role], { '/api/roles/catalog': catalog }, vertical);
      fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
      const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });

      for (const action of ['read', 'write', 'update', 'delete']) {
        const actionToggle = within(dialog).getByRole('checkbox', {
          name: `${action[0].toUpperCase()}${action.slice(1)} all modules for CRM Core`,
        });
        fireEvent.click(actionToggle);

        crmModules.forEach(({ module, actions }) => {
          const checkbox = dialog.querySelector(`[aria-describedby="perm-desc-${module}-${action}"]`);
          if (actions.includes(action)) expect(checkbox).toBeChecked();
          else expect(checkbox).toBeNull();
        });
        expect(dialog.querySelector('[aria-describedby="perm-desc-deals-export"]')).not.toBeChecked();

        fireEvent.click(actionToggle);
        crmModules
          .filter(({ actions }) => actions.includes(action))
          .forEach(({ module }) => {
            expect(dialog.querySelector(`[aria-describedby="perm-desc-${module}-${action}"]`)).not.toBeChecked();
          });
      }
    },
  );

  it.each(['generic', 'wellness', 'travel'])(
    'shows the prior module-level Select all control in %s CRM',
    async (vertical) => {
      const catalog = { ...CATALOG, vertical };
      const role = {
        ...ADMIN_ROLE,
        permissions: [{ module: 'roles', action: 'read' }],
      };
      renderPage([role], {
        '/api/roles/catalog': catalog,
      }, vertical);
      fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
      const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });
      const rolesRead = dialog.querySelector('[aria-describedby="perm-desc-roles-read"]');
      const rolesManage = dialog.querySelector('[aria-describedby="perm-desc-roles-manage"]');
      const moduleToggle = within(dialog).getByRole('button', { name: /Select all permissions for roles/i });

      fireEvent.click(moduleToggle);
      expect(rolesRead).toBeChecked();
      expect(rolesManage).toBeChecked();

      fireEvent.click(within(dialog).getByRole('button', { name: /Clear permissions for roles/i }));
      expect(rolesRead).not.toBeChecked();
      expect(rolesManage).not.toBeChecked();
    },
  );

  it('lets Travel admins grant the dedicated Teacher OnBoarding page permission', async () => {
    const catalog = {
      ...CATALOG,
      catalog: { ...CATALOG.catalog, teacher_onboarding: ['read'] },
      modules: [...CATALOG.modules, { module: 'teacher_onboarding', actions: ['read'] }],
      domains: [...CATALOG.domains, {
        domain: 'Travel Administration',
        modules: [{ module: 'teacher_onboarding', actions: ['read'] }],
      }],
    };
    const pages = {
      catalog: [{
        path: '/travel/tmc/teachers',
        label: 'Teacher OnBoarding',
        description: 'TMC teacher registration, profiles, trips, and parent registrations.',
        requiredPermissions: [{ module: 'teacher_onboarding', action: 'read' }],
      }],
    };

    renderPage([ADMIN_ROLE], {
      '/api/roles/catalog': catalog,
      '/api/pages/catalog': pages,
    }, 'travel');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });

    expect(within(dialog).getByText('Teacher OnBoarding')).toBeInTheDocument();
    expect(within(dialog).getByText('TMC teacher registration, profiles, trips, and parent registrations.')).toBeInTheDocument();
    const readCheckbox = dialog.querySelector('[aria-describedby="perm-desc-teacher_onboarding-read"]');
    expect(readCheckbox).not.toBeChecked();
    fireEvent.click(readCheckbox);
    fireEvent.click(within(dialog).getByRole('button', { name: /Save permissions/i }));

    await waitFor(() => {
      const saveCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === `/api/roles/${ADMIN_ROLE.id}/permissions` && opts?.method === 'PUT',
      );
      expect(saveCall).toBeTruthy();
      expect(JSON.parse(saveCall[1].body).permissions)
        .toContainEqual({ module: 'teacher_onboarding', action: 'read' });
    });
  });

  it('hides requested Generic-only modules from the permission matrix without dropping stored grants', async () => {
    const extraHiddenModules = [
      'ab_tests', 'chatbots', 'social', 'playbooks', 'sla', 'contracts',
      'csp_violations', 'admin_status', 'commission_profiles', 'commission_data',
      'channels', 'industry_templates',
      'signatures', 'document_templates', 'projects',
    ];
    const catalog = {
      ...CATALOG,
      vertical: 'generic',
      catalog: {
        ...CATALOG.catalog,
        workflows: ['read', 'write', 'update', 'delete', 'manage'],
        sequences: ['read', 'write', 'update', 'delete', 'manage'],
        web_visitors: ['read'],
        ...Object.fromEntries(extraHiddenModules.map((module) => [module, ['read']])),
      },
      modules: [
        ...CATALOG.modules,
        { module: 'workflows', actions: ['read', 'write', 'update', 'delete', 'manage'] },
        { module: 'sequences', actions: ['read', 'write', 'update', 'delete', 'manage'] },
        { module: 'web_visitors', actions: ['read'] },
        ...extraHiddenModules.map((module) => ({ module, actions: ['read'] })),
      ],
      domains: [
        ...CATALOG.domains,
        { domain: 'Automation', modules: [
          { module: 'workflows', actions: ['read', 'write', 'update', 'delete', 'manage'] },
          { module: 'sequences', actions: ['read', 'write', 'update', 'delete', 'manage'] },
        ] },
        { domain: 'Analytics', modules: [
          { module: 'web_visitors', actions: ['read'] },
        ] },
        { domain: 'Hidden Generic Pages', modules: extraHiddenModules.map((module) => ({ module, actions: ['read'] })) },
      ],
      hiddenModules: [],
    };

    const roleWithAutomationAccess = {
      ...ADMIN_ROLE,
      permissions: [
        ...ADMIN_ROLE.permissions,
        { module: 'workflows', action: 'read' },
        { module: 'sequences', action: 'read' },
        { module: 'web_visitors', action: 'read' },
        ...extraHiddenModules.map((module) => ({ module, action: 'read' })),
      ],
    };
    renderPage([roleWithAutomationAccess], { '/api/roles/catalog': catalog }, 'generic');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    await screen.findByText(/Permissions: Administrator/i);

    expect(screen.queryByText('Workflows')).not.toBeInTheDocument();
    expect(screen.queryByText('Build trigger, condition, and action automations')).not.toBeInTheDocument();
    expect(screen.queryByText('Sequences')).not.toBeInTheDocument();
    expect(screen.queryByText('Multi-step email/SMS drip cadences and enrollments.')).not.toBeInTheDocument();
    expect(screen.queryByText('Web Visitors')).not.toBeInTheDocument();
    for (const label of [
      'A/B Tests', 'Chatbots', 'Social Media', 'Playbooks', 'SLA Policies', 'Contracts',
      'CSP Violations', 'Status', 'Commission Profiles', 'Commission Data', 'Channels',
      'Industry Templates',
      'E-Signatures', 'Doc Templates', 'Projects',
    ]) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('button', { name: /Save permissions/i }));
    await waitFor(() => {
      const saveCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === `/api/roles/${ADMIN_ROLE.id}/permissions` && opts?.method === 'PUT',
      );
      expect(saveCall).toBeTruthy();
      expect(JSON.parse(saveCall[1].body).permissions).toContainEqual({ module: 'workflows', action: 'read' });
      expect(JSON.parse(saveCall[1].body).permissions).toContainEqual({ module: 'sequences', action: 'read' });
      expect(JSON.parse(saveCall[1].body).permissions).toContainEqual({ module: 'web_visitors', action: 'read' });
      for (const module of extraHiddenModules) {
        expect(JSON.parse(saveCall[1].body).permissions).toContainEqual({ module, action: 'read' });
      }
    });
  });

  it('uses Generic sidebar names without renaming another vertical', async () => {
    const catalog = {
      ...CATALOG,
      vertical: 'generic',
      catalog: {
        deals: ['read'],
        pipeline: ['read'],
        inbox: ['read'],
      },
      modules: [
        { module: 'deals', actions: ['read'] },
        { module: 'pipeline', actions: ['read'] },
        { module: 'inbox', actions: ['read'] },
      ],
      domains: [{
        domain: 'CRM Core',
        modules: [
          { module: 'deals', actions: ['read'] },
          { module: 'pipeline', actions: ['read'] },
          { module: 'inbox', actions: ['read'] },
        ],
      }],
      hiddenModules: [],
    };

    renderPage([ADMIN_ROLE], { '/api/roles/catalog': catalog }, 'generic');
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    const dialog = await screen.findByRole('dialog', { name: /Permissions: Administrator/i });

    expect(within(dialog).getByText('Deals')).toBeInTheDocument();
    expect(within(dialog).getByText('Pipelines')).toBeInTheDocument();
    expect(within(dialog).getByText('Inbox')).toBeInTheDocument();
  });

  it('does not render a module whose page is disabled for the tenant', async () => {
    const catalog = {
      ...CATALOG,
      modules: [
        ...CATALOG.modules,
        { module: 'lead_scoring', actions: ['read', 'write'] },
      ],
      catalog: {
        ...CATALOG.catalog,
        lead_scoring: ['read', 'write'],
      },
      domains: [
        ...CATALOG.domains,
        { domain: 'Generic CRM Pages', modules: [{ module: 'lead_scoring', actions: ['read', 'write'] }] },
      ],
      hiddenModules: ['lead_scoring'],
    };

    renderPage([ADMIN_ROLE], { '/api/roles/catalog': catalog });
    fireEvent.click(await screen.findByRole('button', { name: /View permissions for Administrator/i }));
    await screen.findByText(/Permissions: Administrator/i);

    expect(screen.queryByText('lead_scoring')).toBeNull();
  });
});

describe('RolesAdmin teacher onboarding isolation', () => {
  it('does not load teacher records while managing roles and permissions', async () => {
    renderPage([], {
      '/api/portal/tmc/staff/teachers': {
        teachers: [{ id: 7, name: 'Asha Rao', email: 'asha@example.com' }],
      },
    });

    expect(await screen.findByRole('heading', { name: 'Roles & permissions' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Teacher onboarding/i })).not.toBeInTheDocument();
    expect(fetchApiMock).not.toHaveBeenCalledWith('/api/portal/tmc/staff/teachers', expect.anything());
  });
});

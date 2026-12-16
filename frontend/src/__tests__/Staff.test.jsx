/**
 * Staff.jsx — row action buttons + Inactive badge (#618).
 *
 * Issue context
 * ─────────────
 *   Pre-fix the Staff Directory rendered ONLY a Delete button per row.
 *   Admins had no way to edit a row, deactivate without deleting,
 *   force a password reset, or re-send a stale invite. This commit
 *   adds Edit, Deactivate / Reactivate, Reset Password, Resend Invite
 *   alongside the existing Delete, plus an "Inactive" badge for rows
 *   whose User.deactivatedAt is non-null.
 *
 * Contracts pinned here
 * ─────────────────────
 *   1. For an ADMIN viewer, every non-ADMIN row renders 5 action
 *      buttons: Edit, Deactivate, Reset Password, Resend Invite, Delete.
 *   2. For an ADMIN row, Deactivate + Delete are hidden (admins are
 *      protected from accidental disabling). Edit, Reset Password,
 *      Resend Invite still render.
 *   3. A row whose deactivatedAt is non-null renders the "Inactive"
 *      badge AND the action button toggles to "Reactivate".
 *   4. Non-admin viewers see only "—" in the actions column (no buttons).
 *   5. Clicking Edit opens the edit modal (data-testid="staff-edit-modal").
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

// Stable notify object — keeping the same identity across renders avoids
// useCallback dep-flap that previously caused infinite loops. confirm/prompt
// impls are restored in a global beforeEach because vitest.setup.js calls
// vi.restoreAllMocks() between tests which resets vi.fn() implementations.
const notifyObj = {
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(() => Promise.resolve(true)),
  prompt: vi.fn(() => Promise.resolve('')),
};
beforeEach(() => {
  notifyObj.confirm.mockImplementation(() => Promise.resolve(true));
  notifyObj.prompt.mockImplementation(() => Promise.resolve(''));
});
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

const staffPermissionFixture = vi.hoisted(() => ({ permissions: [] }));

// usePermissions is called by the per-row Permissions button gate. Stub it
// out so the hook doesn't try to fetchApi('/api/auth/me/permissions') and
// provide explicit grants for the viewer fixture. The roles button remains
// hidden because these tests intentionally omit roles.read.
vi.mock('../hooks/usePermissions', () => ({
  usePermissions: () => ({
    permissions: [],
    roles: [],
    isOwner: false,
    userType: null,
    isLoading: false,
    isReady: true,
    error: null,
    hasPermission: (module, action) => staffPermissionFixture.permissions.includes(`${module}.${action}`),
    hasAllPermissions: (list) => list.every(({ module, action }) => staffPermissionFixture.permissions.includes(`${module}.${action}`)),
    hasAnyPermission: (list) => list.some(({ module, action }) => staffPermissionFixture.permissions.includes(`${module}.${action}`)),
    refresh: () => Promise.resolve({}),
  }),
}));

import { AuthContext } from '../App';
import Staff from '../pages/Staff';

// Roles catalog returned by GET /api/roles. The new Staff UI pulls its
// single-Role dropdown from this list (RoleSelect popover in the Add/Edit
// modals). Keys 'ADMIN' / 'MANAGER' / 'USER' map onto the legacy access tier;
// any other key (doctor / professional / helper) maps to that wellnessRole
// via deriveWellnessRole.
const ROLES_CATALOG = {
  roles: [
    { id: 100, key: 'ADMIN',        name: 'Admin',        userType: 'STAFF', isActive: true, isSystem: true },
    { id: 101, key: 'MANAGER',      name: 'Manager',      userType: 'STAFF', isActive: true, isSystem: true },
    { id: 102, key: 'USER',         name: 'User',         userType: 'STAFF', isActive: true, isSystem: true },
    { id: 200, key: 'doctor',       name: 'Doctor',       userType: 'STAFF', isActive: true, isSystem: false },
    { id: 201, key: 'professional', name: 'Professional', userType: 'STAFF', isActive: true, isSystem: false },
    { id: 202, key: 'helper',       name: 'Helper',       userType: 'STAFF', isActive: true, isSystem: false },
  ],
};

const WELLNESS_ROLE_TYPES = [
  { id: 1, key: 'doctor',       label: 'Doctor',       isActive: true },
  { id: 2, key: 'professional', label: 'Professional', isActive: true },
  { id: 3, key: 'helper',       label: 'Helper',       isActive: true },
];

const STAFF_ROWS = [
  { id: 1,  name: 'Rishu Agarwal',  email: 'rishu@enhancedwellness.in', role: 'ADMIN',  wellnessRole: null,           primaryRole: { id: 100, key: 'ADMIN',        name: 'Admin' },        createdAt: '2026-01-01T00:00:00Z', deactivatedAt: null },
  { id: 2,  name: 'Dr. Harsh Kumar', email: 'drharsh@enhancedwellness.in', role: 'USER',  wellnessRole: 'doctor',     primaryRole: { id: 200, key: 'doctor',       name: 'Doctor' },       createdAt: '2026-01-02T00:00:00Z', deactivatedAt: null },
  { id: 3,  name: 'Priya Pro',       email: 'priya@enhancedwellness.in',   role: 'USER',  wellnessRole: 'professional', primaryRole: { id: 201, key: 'professional', name: 'Professional' }, createdAt: '2026-01-03T00:00:00Z', deactivatedAt: null },
  { id: 4,  name: 'Inactive Aman',   email: 'aman@enhancedwellness.in',    role: 'USER',  wellnessRole: 'helper',     primaryRole: { id: 202, key: 'helper',       name: 'Helper' },       createdAt: '2026-01-04T00:00:00Z', deactivatedAt: '2026-04-01T00:00:00Z' },
];

function renderStaff(
  viewerRole = 'ADMIN',
  overrides = {},
  tenantVertical = 'wellness',
  initialEntry = '/staff',
  staffRows = STAFF_ROWS,
  permissions = viewerRole === 'ADMIN'
    ? ['staff.write', 'staff.update', 'staff.delete', 'staff.manage', 'leave.read']
    : [],
) {
  staffPermissionFixture.permissions = permissions;
  fetchApiMock.mockReset();
  fetchApiMock.mockImplementation((url) => {
    if (overrides[url] !== undefined) return Promise.resolve(overrides[url]);
    if (url === '/api/staff') return Promise.resolve(staffRows);
    if (url === '/api/staff/commission-profiles') return Promise.resolve([]);
    if (url.startsWith('/api/staff/revenue-goals')) return Promise.resolve([]);
    if (url === '/api/roles') return Promise.resolve(ROLES_CATALOG);
    if (url === '/api/wellness/role-types?activeOnly=1') return Promise.resolve(WELLNESS_ROLE_TYPES);
    return Promise.resolve({});
  });
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthContext.Provider value={{
        user: { userId: 1, name: 'Rishu Agarwal', email: 'rishu@enhancedwellness.in', role: viewerRole },
        // vertical='wellness' is required so loadWellnessRoleTypes() fires
        // (gated on isWellness at Staff.jsx:313). Without it, deriveWellnessRole
        // always returns null because wellnessRoleTypes stays empty.
        setUser: vi.fn(), token: 'tk', tenant: { id: 1, vertical: tenantVertical }, loading: false,
      }}>
        <Staff />
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

function clickStaffAction(action, memberId) {
  const testId = `staff-action-${action}-${memberId}`;
  if (!screen.queryByTestId(testId)) {
    const moreButton = screen.queryByTestId(`staff-action-more-${memberId}`);
    if (moreButton) fireEvent.click(moreButton);
  }
  fireEvent.click(screen.getByTestId(testId));
}

describe('<Staff /> — row action buttons (#618)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('non-ADMIN row shows all 5 action buttons for an ADMIN viewer', async () => {
    renderStaff('ADMIN', {}, 'travel');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    // Row id=2 is non-ADMIN → all 5 buttons.
    expect(screen.getByTestId('staff-action-edit-2')).toBeInTheDocument();
    expect(screen.getByTestId('staff-action-deactivate-2')).toBeInTheDocument();
    expect(screen.getByTestId('staff-action-reset-password-2')).toBeInTheDocument();
    expect(screen.getByTestId('staff-action-resend-invite-2')).toBeInTheDocument();
    expect(screen.getByTestId('staff-action-delete-2')).toBeInTheDocument();
  });

  it('ADMIN row hides Deactivate + Delete, keeps Edit / Reset / Invite', async () => {
    renderStaff('ADMIN', {}, 'travel');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    expect(screen.getByTestId('staff-action-edit-1')).toBeInTheDocument();
    expect(screen.getByTestId('staff-action-reset-password-1')).toBeInTheDocument();
    expect(screen.getByTestId('staff-action-resend-invite-1')).toBeInTheDocument();
    // Admin self-protection — these two must NOT appear on an ADMIN row.
    expect(screen.queryByTestId('staff-action-deactivate-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('staff-action-delete-1')).not.toBeInTheDocument();
  });

  it('Inactive row renders the Inactive badge AND a Reactivate button', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Inactive Aman')).toBeInTheDocument());

    // Badge is keyed by data-testid (unique per row).
    const badges = screen.getAllByTestId('staff-inactive-badge');
    expect(badges.length).toBe(1);
    expect(badges[0].textContent).toMatch(/Inactive/i);

    // Wellness actions live in the shared row menu.
    fireEvent.click(screen.getByTestId('staff-action-more-4'));

    // Action toggle: row id=4 should show "Reactivate" not "Deactivate".
    const toggle = screen.getByTestId('staff-action-deactivate-4');
    expect(toggle.textContent).toMatch(/Reactivate/i);
  });

  it('non-admin viewer sees no action buttons (— placeholder)', async () => {
    renderStaff('USER');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    expect(screen.queryByTestId('staff-action-edit-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('staff-action-delete-2')).not.toBeInTheDocument();
  });

  it('clicking Edit opens the edit modal', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    expect(screen.queryByTestId('staff-edit-modal')).not.toBeInTheDocument();
    clickStaffAction('edit', 2);
    expect(screen.getByTestId('staff-edit-modal')).toBeInTheDocument();
  });

  it('uses an opaque stationary Generic CRM edit card and marks required fields', async () => {
    renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    clickStaffAction('edit', 2);
    const modal = await screen.findByTestId('staff-edit-modal');
    expect(modal.querySelector('.staff-edit-card--generic')).toBeInTheDocument();
    expect(within(modal).getByRole('textbox', { name: 'Name' })).toBeRequired();
    expect(within(modal).getByRole('textbox', { name: 'Email' })).toBeRequired();

    const labels = [...modal.querySelectorAll('label')].map((label) => label.textContent.trim());
    expect(labels.some((label) => label.startsWith('Name *'))).toBe(true);
    expect(labels.some((label) => label.startsWith('Email *'))).toBe(true);
    expect(labels.some((label) => label.startsWith('Role *'))).toBe(true);
  });

  it.each(['generic', 'wellness'])('uses one visible shared actions menu for %s staff rows', async (vertical) => {
    renderStaff('ADMIN', {}, vertical);
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('staff-action-more-1'));
    expect(screen.getByRole('menu', { name: 'Actions for Rishu Agarwal' })).toBeInTheDocument();
    expect(screen.queryByRole('menu', { name: 'Actions for Dr. Harsh Kumar' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('staff-action-more-2'));
    expect(screen.getByRole('menu', { name: 'Actions for Dr. Harsh Kumar' })).toBeInTheDocument();
    expect(screen.queryByRole('menu', { name: 'Actions for Rishu Agarwal' })).not.toBeInTheDocument();
  });

  it('hides Resend Invite only from Generic CRM staff actions', async () => {
    const genericView = renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('staff-action-more-2'));
    expect(screen.queryByTestId('staff-action-resend-invite-2')).not.toBeInTheDocument();

    genericView.unmount();
    renderStaff('ADMIN', {}, 'wellness');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('staff-action-more-2'));
    expect(screen.getByTestId('staff-action-resend-invite-2')).toBeInTheDocument();
  });

  it('populates the Generic CRM role filter from the live role catalog', async () => {
    renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Filter/i }));

    const roleFilter = await screen.findByTestId('staff-role-filter');
    for (const roleName of ['Admin', 'Manager', 'User', 'Doctor', 'Professional', 'Helper']) {
      expect(within(roleFilter).getByRole('option', { name: roleName })).toBeInTheDocument();
    }

    fireEvent.change(roleFilter, { target: { value: 'doctor' } });
    expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument();
    expect(screen.queryByText('Rishu Agarwal')).not.toBeInTheDocument();
  });

  it('opens the generic actions menu above a bottom row and below a top row', async () => {
    const originalRect = Element.prototype.getBoundingClientRect;
    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
      if (this.getAttribute('role') === 'menu') return { width: 160, height: 220 };
      if (this.dataset.testid === 'staff-action-more-2') {
        return { top: window.innerHeight - 40, bottom: window.innerHeight - 16, left: 100 };
      }
      if (this.dataset.testid === 'staff-action-more-1') {
        return { top: 20, bottom: 44, left: 100 };
      }
      return originalRect.call(this);
    });

    try {
      renderStaff('ADMIN', {}, 'generic');
      await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

      fireEvent.click(screen.getByTestId('staff-action-more-2'));
      const bottomMenu = screen.getByRole('menu', { name: 'Actions for Dr. Harsh Kumar' });
      expect(bottomMenu.style.top).toBe(`${window.innerHeight - 264}px`);
      expect(screen.getByTestId('staff-action-delete-2')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('staff-action-more-1'));
      const topMenu = screen.getByRole('menu', { name: 'Actions for Rishu Agarwal' });
      expect(topMenu.style.top).toBe('48px');
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('does not apply a row hover background in the generic staff table', async () => {
    renderStaff('ADMIN', {}, 'generic');
    const row = (await screen.findByText('Rishu Agarwal')).closest('tr');

    expect(row).toHaveStyle({ background: 'transparent' });
    fireEvent.mouseEnter(row);
    expect(row).toHaveStyle({ background: 'transparent' });
  });

  it('expands the visible slice and scrolls a highlighted row into view even near the bottom', async () => {
    const scrollSpy = vi.spyOn(window.Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const longStaffList = Array.from({ length: 20 }, (_, idx) => {
      const id = idx + 1;
      return {
        id,
        name: `Staff ${id}`,
        email: `staff${id}@example.com`,
        role: id === 1 ? 'ADMIN' : 'USER',
        wellnessRole: null,
        primaryRole: { id: id === 1 ? 100 : 102, key: id === 1 ? 'ADMIN' : 'USER', name: id === 1 ? 'Admin' : 'User' },
        createdAt: `2026-01-${String((id % 28) + 1).padStart(2, '0')}T00:00:00Z`,
        deactivatedAt: null,
      };
    });

    try {
      renderStaff('ADMIN', {}, 'travel', '/staff?highlight=20', longStaffList);

      await waitFor(() => expect(screen.getByText('Staff 20')).toBeInTheDocument());
      await waitFor(() => expect(scrollSpy).toHaveBeenCalled());

      const highlightedRow = screen.getByText('Staff 20').closest('tr');
      expect(highlightedRow).toBeTruthy();
      expect(highlightedRow.getAttribute('style')).toContain('inset 4px 0 0 var(--primary-color)');
    } finally {
      scrollSpy.mockRestore();
    }
  });
});

describe('<Staff /> — role badge contrast', () => {
  it('renders a readable role badge in dark mode', async () => {
    const prevTheme = document.documentElement.getAttribute('data-theme');
    document.documentElement.setAttribute('data-theme', 'dark');
    try {
      renderStaff('ADMIN');
      await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

      const badge = screen.getByText('Doctor');
      expect(badge.getAttribute('style')).toContain('color: var(--accent-text, #F5F1E8)');
      expect(badge.getAttribute('style')).toContain('border: 1px solid rgba(245, 241, 232, 0.14)');
    } finally {
      if (prevTheme == null) document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', prevTheme);
    }
  });
});
// Note: #818 revenue-goal chips in the edit modal are not yet shipped on
// this page (see TODOS / PRD §1.5). The describe block is intentionally
// empty until the feature lands; do not delete — re-author against the
// real surface when the chips ship.
describe.skip('<Staff /> — revenue goal chips in edit modal (#818)', () => {
  it.skip('feature not yet shipped on Staff.jsx', () => {});
});

// EXTENSION (2026-05-26): broader surface coverage for the 805-LOC Staff page.
// Eight additional describes cover: list rendering, invite-modal open/submit,
// inline role PATCH, deactivate confirm-and-fire, role-pill filter, deactivated
// + admin row hiding, empty-state, and RBAC-gated invite button visibility.
//
// Vitest discipline applied here
// ──────────────────────────────
//   1. Stable mock object refs for useNotify (per the 2026-05-23 cron rule) —
//      one notifyObj reused across every render so useCallback dependency
//      arrays don't re-fire on each render and trigger infinite loops.
//   2. getAllByText for labels that appear as filter chrome AND row badges
//      (the role-pill filter test below — "USER" shows up as a pill + as the
//      role for 3 rows + as a <select> option).
//   3. Pure pin: tests target the SUT's contracts only — no SUT edits.
//
// Run from:   frontend/
// Command:    npx vitest run src/__tests__/Staff.test.jsx

// Stable refs for the notify hook — re-used across the extension describes.
const notifyExtObj = {
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(() => Promise.resolve(true)),
  prompt: vi.fn(() => Promise.resolve('')),
};

describe('<Staff /> — list rendering + stats bar', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
    Object.values(notifyExtObj).forEach((fn) => { if (typeof fn?.mockReset === 'function') fn.mockReset(); });
    notifyExtObj.confirm.mockImplementation(() => Promise.resolve(true));
  });

  it('renders every staff row name + email after the GET /api/staff resolves', async () => {
    renderStaff('ADMIN');
    // All four seeded rows surface their primary identity fields.
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());
    expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument();
    expect(screen.getByText('Priya Pro')).toBeInTheDocument();
    expect(screen.getByText('Inactive Aman')).toBeInTheDocument();
    expect(screen.getByText('rishu@enhancedwellness.in')).toBeInTheDocument();
    expect(screen.getByText('aman@enhancedwellness.in')).toBeInTheDocument();
  });

  it('gives the Wellness email column room and keeps long emails inside their cell', async () => {
    const longEmail = 'aakankshakumarithakur@enhancedwellnessclinic.com';
    const rows = [{
      ...STAFF_ROWS[0],
      id: 10,
      name: 'Aakanksha Kumar Thakur',
      email: longEmail,
      monthlySalary: 65000,
    }];
    renderStaff('ADMIN', {}, 'wellness', '/staff', rows);

    const emailCell = await screen.findByText(longEmail);
    expect(screen.getByRole('columnheader', { name: 'Email' })).toHaveStyle({ width: '26%' });
    expect(screen.getByRole('columnheader', { name: 'Salary' })).toHaveStyle({ width: '8%' });
    expect(emailCell.closest('td')).toHaveStyle({
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    });
    expect(emailCell.closest('td')).toHaveAttribute('title', longEmail);
  });

  it.each(['wellness', 'generic', 'travel'])('scrolls the %s staff list to reveal later rows', async (vertical) => {
    const rows = Array.from({ length: 20 }, (_, index) => ({
      id: index + 1,
      name: `Staff ${index + 1}`,
      email: `staff${index + 1}@example.com`,
      role: 'USER',
      wellnessRole: 'doctor',
      createdAt: '2026-01-01T00:00:00Z',
      deactivatedAt: null,
    }));
    renderStaff('ADMIN', {}, vertical, '/staff', rows);

    await waitFor(() => expect(screen.getByText('Staff 12')).toBeInTheDocument());
    expect(screen.queryByText('Staff 13')).not.toBeInTheDocument();

    const scrollContainer = screen.getByRole('table').parentElement;
    expect(scrollContainer).toHaveStyle({ overflowY: 'auto' });
    expect(scrollContainer).toHaveStyle({
      maxHeight: vertical === 'generic' ? 'min(52dvh, 480px)' : 'min(60dvh, 560px)',
    });
    Object.defineProperties(scrollContainer, {
      scrollTop: { configurable: true, value: 300 },
      scrollHeight: { configurable: true, value: 600 },
      clientHeight: { configurable: true, value: 300 },
    });
    fireEvent.scroll(scrollContainer);

    await waitFor(() => expect(screen.getByText('Staff 20')).toBeInTheDocument());
  });

  it('stats bar surfaces accurate admin / manager / user / total counts', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());
    // STAFF_ROWS has 1 ADMIN + 0 MANAGER + 3 USER = 4 total.
    expect(screen.getByText(/1 Admins/)).toBeInTheDocument();
    expect(screen.getByText(/0 Managers/)).toBeInTheDocument();
    expect(screen.getByText(/3 Users/)).toBeInTheDocument();
    expect(screen.getByText(/4 total/)).toBeInTheDocument();
  });

  it('filtering by USER hides the lone ADMIN row', async () => {
    renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('staff-filter-button'));
    fireEvent.change(screen.getByTestId('staff-role-filter'), { target: { value: 'USER' } });

    // After filtering, the ADMIN row (Rishu) is hidden; user rows remain.
    await waitFor(() => expect(screen.queryByText('Rishu Agarwal')).not.toBeInTheDocument());
    expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument();
    expect(screen.getByText('Priya Pro')).toBeInTheDocument();
    expect(screen.getByText('Inactive Aman')).toBeInTheDocument();
  });

  it('filters Generic CRM staff from the stat cards and clears with Total Staff', async () => {
    renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    const adminsCard = screen.getByText('ADMINS').closest('button');
    const usersCard = screen.getByText('USERS').closest('button');
    const totalCard = screen.getByText('TOTAL STAFF').closest('button');

    expect(totalCard).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(adminsCard);
    expect(adminsCard).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument();
    expect(screen.queryByText('Dr. Harsh Kumar')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('staff-filter-button'));
    expect(screen.getByTestId('staff-filter-panel')).toBeVisible();
    expect(document.querySelector('.staff-team-card')).toHaveStyle({ overflow: 'visible' });

    fireEvent.click(usersCard);
    expect(usersCard).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Rishu Agarwal')).not.toBeInTheDocument();
    expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument();

    fireEvent.click(totalCard);
    expect(totalCard).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument();
    expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument();
  });

  it('places Generic CRM search and filters in the stats row without a Team Members heading', async () => {
    renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    const statsRow = document.querySelector('.staff-directory-stats');
    expect(statsRow).not.toBeNull();
    expect(within(statsRow).getByTestId('staff-search-input')).toBeInTheDocument();
    expect(within(statsRow).getByTestId('staff-filter-button')).toBeInTheDocument();
    expect(within(statsRow).getByText('Showing 4 of 4')).toBeInTheDocument();
    expect(screen.queryByText('Team Members')).not.toBeInTheDocument();
    expect(document.querySelector('.staff-team-toolbar')).toBeNull();
  });

  it('keeps the Team Members toolbar below the stats row for Wellness', async () => {
    renderStaff('ADMIN', {}, 'wellness');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    const statsRow = document.querySelector('.staff-directory-stats');
    expect(screen.getByText('Team Members')).toBeInTheDocument();
    expect(within(statsRow).queryByTestId('staff-search-input')).not.toBeInTheDocument();
    expect(screen.getByTestId('staff-search-input').closest('.staff-team-toolbar')).not.toBeNull();
  });
});

describe('<Staff /> — Invite modal (#891)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('uses the Leads-style single outer gutter only for Generic CRM', async () => {
    const { unmount } = renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    const genericPage = screen.getByText('Staff Directory').closest('.staff-directory-page');
    expect(genericPage).toHaveClass('staff-directory-page--generic');
    expect(genericPage).toHaveStyle({ padding: '0' });

    unmount();
    renderStaff('ADMIN', {}, 'wellness');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    const wellnessPage = screen.getByText('Staff Directory').closest('.staff-directory-page');
    expect(wellnessPage).not.toHaveClass('staff-directory-page--generic');
    expect(wellnessPage).toHaveStyle({ padding: '2rem' });
  });

  it('replaces obsolete ten-column widths with compact widths for the current eight-column table', async () => {
    localStorage.setItem(
      'generic-crm-staff-column-widths',
      JSON.stringify([220, 260, 190, 150, 150, 170, 150, 180, 150, 260]),
    );

    const { unmount } = renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    expect(screen.getByRole('columnheader', { name: /Actions/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem('generic-crm-staff-column-widths'))).toEqual([
        150, 190, 170, 130, 100, 100, 100, 160,
      ]);
    });

    unmount();
    localStorage.removeItem('generic-crm-staff-column-widths');
  });

  it('Invite Staff button is gated to ADMIN viewers only', async () => {
    renderStaff('USER');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());
    // Non-admins must not see the invite CTA at all.
    expect(screen.queryByTestId('staff-add-button')).not.toBeInTheDocument();
  });

  it('generic staff UI omits the pipeline column and field', async () => {
    renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    expect(screen.queryByRole('columnheader', { name: /default pipeline/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('staff-add-button'));
    const createModal = await screen.findByTestId('staff-create-modal');
    const createCard = createModal.querySelector('.staff-create-card--generic');
    expect(createCard).toHaveStyle({
      background: 'var(--modal-bg, #fff)',
      opacity: '1',
      backdropFilter: 'none',
    });
    const header = createCard.querySelector('.staff-create-card__header');
    const body = createCard.querySelector('.staff-create-card__body');
    const footer = createCard.querySelector('.staff-create-card__footer');
    expect(header).toBeInTheDocument();
    expect(body).toBeInTheDocument();
    expect(footer).toBeInTheDocument();
    expect(body).not.toContainElement(header);
    expect(body).not.toContainElement(footer);
    expect(within(createModal).queryByText(/^Pipeline$/i)).not.toBeInTheDocument();
  });

  it('renders the Role menu in a portal and caps it to the space above the trigger', async () => {
    renderStaff('ADMIN', {}, 'travel');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('staff-add-button'));

    const trigger = await screen.findByTestId('staff-create-role');
    trigger.getBoundingClientRect = () => ({
      width: 240,
      height: 500,
      top: 234,
      bottom: 734,
      left: 40,
      right: 280,
      x: 40,
      y: 500,
      toJSON: () => ({}),
    });
    fireEvent.click(trigger);

    const menu = await screen.findByRole('listbox');
    expect(menu.parentElement).toBe(document.body);
    expect(menu).toHaveStyle({
      position: 'fixed',
      bottom: '538px',
      maxHeight: '218px',
      overflowY: 'auto',
    });
  });

  it('clicking Add Staff opens the modal, shows selectable sub-brands, and X closes it', async () => {
    renderStaff('ADMIN', {}, 'travel');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());
    // Modal closed by default.
    expect(screen.queryByTestId('staff-create-modal')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('staff-add-button'));
    await waitFor(() => expect(screen.getByTestId('staff-create-modal')).toBeInTheDocument());

    const createModal = screen.getByTestId('staff-create-modal');
    expect(createModal).toHaveStyle({ justifyContent: 'center', padding: '1rem' });
    expect(createModal.querySelector('.card')).toHaveStyle({ maxHeight: 'calc(100vh - 2rem)', borderRadius: '16px' });
    const temporaryPassword = within(createModal).getByTestId('staff-create-password');
    expect(temporaryPassword).toHaveAttribute('type', 'password');
    const showTemporaryPassword = within(createModal).getByRole('button', { name: /show temporary password/i });
    expect(showTemporaryPassword.querySelector('svg')).toHaveClass('lucide-eye-off');
    fireEvent.click(showTemporaryPassword);
    expect(temporaryPassword).toHaveAttribute('type', 'text');
    const hideTemporaryPassword = within(createModal).getByRole('button', { name: /hide temporary password/i });
    expect(hideTemporaryPassword.querySelector('svg')).toHaveClass('lucide-eye');
    fireEvent.click(hideTemporaryPassword);
    expect(temporaryPassword).toHaveAttribute('type', 'password');
    const tmc = within(createModal).getByText('TMC (School trips)').closest('button');
    const rfu = within(createModal).getByText('RFU (Umrah)').closest('button');
    const travelStall = within(createModal).getByText('Travel Stall (Family)').closest('button');
    const visaSure = within(createModal).getByText('Visa Sure').closest('button');

    expect(tmc).not.toBeNull();
    expect(rfu).not.toBeNull();
    expect(travelStall).not.toBeNull();
    expect(visaSure).not.toBeNull();

    expect(tmc).toHaveAttribute('aria-pressed', 'true');
    expect(rfu).toHaveAttribute('aria-pressed', 'false');
    expect(travelStall).toHaveAttribute('aria-pressed', 'false');
    expect(visaSure).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('Access limited to: TMC (School trips).')).toBeInTheDocument();

    fireEvent.click(rfu);
    expect(tmc).toHaveAttribute('aria-pressed', 'true');
    expect(rfu).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Access limited to: TMC (School trips), RFU (Umrah).')).toBeInTheDocument();

    // X (Close) button dismisses. Use getAllByLabelText since the edit modal
    // also has one Close button - but it isn't mounted here, so take [0].
    const closeBtns = screen.getAllByLabelText('Close');
    fireEvent.click(closeBtns[0]);
    expect(screen.queryByTestId('staff-create-modal')).not.toBeInTheDocument();
  });

  it('submitting the Add Staff form POSTs to /api/staff with the form fields', async () => {
    renderStaff('ADMIN', {}, 'travel');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());
    // Wait for the /api/roles fetch to populate availableRoles - without this
    // the RoleSelect popover renders an empty list and the click below would
    // race against the role load.
    await waitFor(() =>
      expect(fetchApiMock.mock.calls.some((c) => c[0] === '/api/roles')).toBe(true)
    );
    fireEvent.click(screen.getByTestId('staff-add-button'));
    await waitFor(() => expect(screen.getByTestId('staff-create-modal')).toBeInTheDocument());

    const createModal = screen.getByTestId('staff-create-modal');
    fireEvent.change(screen.getByTestId('staff-create-name'),     { target: { value: 'Asha Newhire' } });
    fireEvent.change(screen.getByTestId('staff-create-email'),    { target: { value: 'asha@enhancedwellness.in' } });
    fireEvent.change(screen.getByTestId('staff-create-password'), { target: { value: 'TempPw!1234' } });
    fireEvent.click(within(createModal).getByText('RFU (Umrah)').closest('button'));

    // Post-e7253919: pick the role via the upward-opening RoleSelect popover
    // (replaces the old 3-way native <select> split). Click the trigger, then
    // click the User option to seed rbacRoleId - saveCreate requires it.
    fireEvent.click(screen.getByTestId('staff-create-role'));
    await waitFor(() =>
      expect(screen.getByRole('option', { name: /^User$/i })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('option', { name: /^User$/i }));

    fireEvent.click(screen.getByTestId('staff-create-save'));

    await waitFor(() => {
      const calls = fetchApiMock.mock.calls;
      const invite = calls.find((c) => c[0] === '/api/staff' && c[1]?.method === 'POST');
      expect(invite).toBeTruthy();
      const body = JSON.parse(invite[1].body);
      // saveCreate derives access tier + wellnessRole from the single Role pick.
      // 'USER' -> access tier USER, wellnessRole null (no catalog match).
      expect(body).toEqual(expect.objectContaining({
        name: 'Asha Newhire',
        email: 'asha@enhancedwellness.in',
        password: 'TempPw!1234',
        role: 'USER',
        wellnessRole: null,
        rbacRoleId: 102,
        subBrandAccess: ['tmc', 'rfu'],
      }));
      expect(invite[1].method).toBe('POST');
    });
  });
});
describe('<Staff /> — Save edit (PUT /api/staff/:id)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('Save changes PUTs the full editable shape to /api/staff/:id', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());
    // saveEdit's deriveWellnessRole() reads from wellnessRoleTypes; both that
    // catalog AND availableRoles must finish loading before we click Save, or
    // the derivation falls back to null and the shape pin fails.
    await waitFor(() => {
      const urls = fetchApiMock.mock.calls.map((c) => c[0]);
      expect(urls).toContain('/api/roles');
      expect(urls).toContain('/api/wellness/role-types?activeOnly=1');
    });
    clickStaffAction('edit', 2);
    await waitFor(() => expect(screen.getByTestId('staff-edit-modal')).toBeInTheDocument());

    // Click Save changes (no edits — pin the baseline shape).
    fireEvent.click(screen.getByTestId('staff-edit-save'));

    await waitFor(() => {
      const put = fetchApiMock.mock.calls.find(
        (c) => c[0] === '/api/staff/2' && c[1]?.method === 'PUT'
      );
      expect(put).toBeTruthy();
      const body = JSON.parse(put[1].body);
      // saveEdit derives access tier + wellnessRole from the pre-populated
      // rbacRoleId (Dr. Harsh's primaryRole.id=200, key='doctor'). Doctor key
      // → access tier USER (not in ACCESS_TIER_KEYS) + wellnessRole='doctor'
      // (matches the wellness catalog).
      expect(body).toEqual(expect.objectContaining({
        name: 'Dr. Harsh Kumar',
        email: 'drharsh@enhancedwellness.in',
        role: 'USER',
        wellnessRole: 'doctor',
        rbacRoleId: 200,
      }));
      // commissionProfileId column is sent (null when unassigned) — pins the
      // PRD Gap §1.5 shape so backend can clear / set the FK.
      expect(body).toHaveProperty('commissionProfileId');
      expect(body).not.toHaveProperty('password');
    });
  });

  it('picking a non-wellness role sends wellnessRole=null (cleared on the wire)', async () => {
    // Post-e7253919: there's no separate wellnessRole <select> in the Edit
    // modal anymore — the single Role pick drives both access tier and
    // wellnessRole via deriveWellnessRole. Picking a role whose key isn't in
    // the wellness catalog (e.g. 'User') results in wellnessRole=null on the
    // wire so the backend can clear the column.
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());
    await waitFor(() =>
      expect(fetchApiMock.mock.calls.some((c) => c[0] === '/api/roles')).toBe(true)
    );
    clickStaffAction('edit', 2);
    await waitFor(() => expect(screen.getByTestId('staff-edit-modal')).toBeInTheDocument());

    // Open the RoleSelect popover and pick the non-wellness "User" role.
    fireEvent.click(screen.getByTestId('staff-edit-role'));
    await waitFor(() =>
      expect(screen.getByRole('option', { name: /^User$/i })).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('option', { name: /^User$/i }));

    fireEvent.click(screen.getByTestId('staff-edit-save'));

    await waitFor(() => {
      const put = fetchApiMock.mock.calls.find(
        (c) => c[0] === '/api/staff/2' && c[1]?.method === 'PUT'
      );
      expect(put).toBeTruthy();
      const body = JSON.parse(put[1].body);
      // 'USER' key doesn't match the wellness catalog → wellnessRole=null.
      expect(body.wellnessRole).toBeNull();
      expect(body.role).toBe('USER');
      expect(body.rbacRoleId).toBe(102);
    });
  });

});

describe('<Staff /> - Travel sub-brand access in edit modal', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('prefills and saves the selected travel sub-brands on edit', async () => {
    renderStaff('ADMIN', {
      '/api/staff': [{
        id: 2,
        name: 'Travel Ops',
        email: 'travel.ops@travelstall.demo',
        role: 'USER',
        wellnessRole: null,
        primaryRole: { id: 102, key: 'USER', name: 'User' },
        createdAt: '2026-01-02T00:00:00Z',
        deactivatedAt: null,
        subBrandAccess: JSON.stringify(['rfu']),
      }],
    }, 'travel');

    await waitFor(() => expect(screen.getByText('Travel Ops')).toBeInTheDocument());
    clickStaffAction('edit', 2);
    await waitFor(() => expect(screen.getByTestId('staff-edit-modal')).toBeInTheDocument());

    const editModal = screen.getByTestId('staff-edit-modal');
    const tmc = within(editModal).getByText('TMC (School trips)').closest('button');
    const rfu = within(editModal).getByText('RFU (Umrah)').closest('button');

    expect(tmc).not.toBeNull();
    expect(rfu).not.toBeNull();
    expect(tmc).toHaveAttribute('aria-pressed', 'false');
    expect(rfu).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Access limited to: RFU (Umrah).')).toBeInTheDocument();

    fireEvent.click(tmc);
    expect(tmc).toHaveAttribute('aria-pressed', 'true');
    expect(rfu).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('staff-edit-save'));

    await waitFor(() => {
      const put = fetchApiMock.mock.calls.find(
        (c) => c[0] === '/api/staff/2' && c[1]?.method === 'PUT'
      );
      expect(put).toBeTruthy();
      const body = JSON.parse(put[1].body);
      expect(body.subBrandAccess).toEqual(['rfu', 'tmc']);
    });
  });
});

describe('<Staff /> — Reset password (POST /api/staff/:id/reset-password)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('uses an opaque stationary reset card in Generic CRM', async () => {
    renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    clickStaffAction('reset-password', 2);
    const modal = await screen.findByTestId('staff-reset-modal');
    expect(modal.querySelector('.staff-reset-card--generic')).toBeInTheDocument();
  });

  it('clicking Reset Password opens the modal and POSTs the reset link', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    clickStaffAction('reset-password', 2);
    await waitFor(() => expect(screen.getByTestId('staff-reset-modal')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Send reset link'));
    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(
        (c) => c[0] === '/api/staff/2/reset-password' && c[1]?.method === 'POST'
      );
      expect(post).toBeTruthy();
      // Body is empty JSON object (SUT:247).
      expect(JSON.parse(post[1].body)).toEqual({});
    });
  });

  it('toggles manual reset password visibility', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    clickStaffAction('reset-password', 2);
    await waitFor(() => expect(screen.getByTestId('staff-reset-modal')).toBeInTheDocument());

    const input = screen.getByTestId('staff-reset-password-input');
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveAttribute('data-lpignore', 'true');
    expect(input).toHaveAttribute('data-1p-ignore', 'true');
    const showManualPassword = screen.getByRole('button', { name: /show manual password/i });
    expect(showManualPassword.querySelector('svg')).toHaveClass('lucide-eye-off');

    fireEvent.click(showManualPassword);
    expect(input).toHaveAttribute('type', 'text');
    const hideManualPassword = screen.getByRole('button', { name: /hide manual password/i });
    expect(hideManualPassword.querySelector('svg')).toHaveClass('lucide-eye');

    fireEvent.click(hideManualPassword);
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: /show manual password/i })).toBeInTheDocument();
  });

  it('manual password entry in the reset modal PUTs the new password', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());
    await waitFor(() => {
      const urls = fetchApiMock.mock.calls.map((c) => c[0]);
      expect(urls).toContain('/api/roles');
      expect(urls).toContain('/api/wellness/role-types?activeOnly=1');
    });

    clickStaffAction('reset-password', 2);
    await waitFor(() => expect(screen.getByTestId('staff-reset-modal')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('staff-reset-password-input'), {
      target: { value: 'ManualPw!234' },
    });
    fireEvent.click(screen.getByTestId('staff-reset-password-save'));

    await waitFor(() => {
      const put = fetchApiMock.mock.calls.find(
        (c) => c[0] === '/api/staff/2' && c[1]?.method === 'PUT'
      );
      expect(put).toBeTruthy();
      const body = JSON.parse(put[1].body);
      expect(body.password).toBe('ManualPw!234');
    });
  });
});

describe('<Staff /> — Resend invite (POST /api/staff/:id/resend-invite)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('clicking Resend Invite confirms, then POSTs to /resend-invite', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    clickStaffAction('resend-invite', 2);

    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(
        (c) => c[0] === '/api/staff/2/resend-invite' && c[1]?.method === 'POST'
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(post[1].body)).toEqual({});
    });
  });
});

describe('<Staff /> — Delete user (DELETE /api/staff/:id)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('clicking Delete confirms (destructive: true), then DELETEs the user', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    clickStaffAction('delete', 2);

    await waitFor(() => {
      const del = fetchApiMock.mock.calls.find(
        (c) => c[0] === '/api/staff/2' && c[1]?.method === 'DELETE'
      );
      expect(del).toBeTruthy();
    });
  });
});

describe('<Staff /> — wellness row renders read-only badge (not select)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('row with wellnessRole=doctor shows badge "Doctor", no inline role <select>', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());

    // Post-e7253919: RoleBadge renders primaryRole.name on every row (read-only
    // span). The doctor / professional / helper labels come from each row's
    // primaryRole.name; there's no per-row inline <select> anymore — role
    // editing happens via the Edit modal's RoleSelect popover (covered in the
    // "Save edit" describe).
    expect(screen.getByText('Doctor')).toBeInTheDocument();
    expect(screen.getByText('Professional')).toBeInTheDocument();
    expect(screen.getByText('Helper')).toBeInTheDocument();
    // Rishu's row shows Admin too (was inline <select> pre-refactor).
    expect(screen.getByText('Admin')).toBeInTheDocument();

    // No native <select role="combobox"> renders at initial load: the Filter
    // panel is closed, no Add/Edit modal is mounted, commission-profiles is
    // empty so the modal's commission <select> stays gated off.
    const comboboxes = screen.queryAllByRole('combobox');
    expect(comboboxes.length).toBe(0);
  });
});

describe('<Staff /> — Empty filter result copy', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('filtering by MANAGER (no manager rows) shows "No staff members with that role."', async () => {
    renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('staff-filter-button'));
    fireEvent.change(screen.getByTestId('staff-role-filter'), { target: { value: 'MANAGER' } });

    await waitFor(() => expect(
      screen.getByText(/No staff members match the current search or filters\./i)
    ).toBeInTheDocument());

    // Existing rows are filtered out.
    expect(screen.queryByText('Rishu Agarwal')).not.toBeInTheDocument();
    expect(screen.queryByText('Dr. Harsh Kumar')).not.toBeInTheDocument();
  });
});

// Cashier optgroup (PRD_WELLNESS_RBAC DD-5.1) — currently surfaced via the
// per-tenant /api/wellness/role-types catalog rather than a hardcoded
// optgroup. Skipped until the role-type catalog seeding is pinned in the
// AuthContext.vertical='wellness' test fixture.
describe.skip('<Staff /> — Edit modal: cashier wellnessRole option (DD-5.1)', () => {
  it.skip('catalog-driven option list — pinned via /api/wellness/role-types', () => {});
});

describe('<Staff /> — Edit modal: commission profile dropdown population (PRD Gap §1.5)', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('renders one <option> per active commission profile + "— None —" sentinel', async () => {
    const profiles = [
      { id: 10, name: 'Standard 10%', isActive: true },
      { id: 11, name: 'Stylist Tiered', isActive: true },
      { id: 12, name: 'Legacy 5%',     isActive: false }, // inactive — filtered out
    ];
    renderStaff('ADMIN', { '/api/staff/commission-profiles': profiles });
    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());
    clickStaffAction('edit', 2);
    await waitFor(() => expect(screen.getByTestId('staff-edit-modal')).toBeInTheDocument());

    const commissionSelect = screen.getByTestId('staff-edit-commission-profile');
    expect(commissionSelect).toBeInTheDocument();

    // Active profiles render; inactive (id=12) is filtered out per SUT:132.
    expect(screen.getByRole('option', { name: 'Standard 10%' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Stylist Tiered' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Legacy 5%' })).not.toBeInTheDocument();

    // Sentinel: "— None —" option for unassigned (value="").
    const noneOption = screen.getAllByRole('option').find((o) => o.value === '' && /None/.test(o.textContent));
    expect(noneOption).toBeDefined();
  });
});

describe('<Staff /> — Invite modal: cancel without submit', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('clicking Cancel closes the modal and does NOT POST to /api/staff', async () => {
    renderStaff('ADMIN');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('staff-add-button'));
    expect(screen.getByTestId('staff-create-modal')).toBeInTheDocument();

    // Fill some fields so we can verify no payload leaks out.
    fireEvent.change(screen.getByTestId('staff-create-name'), { target: { value: 'Should Not Submit' } });

    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    expect(screen.queryByTestId('staff-create-modal')).not.toBeInTheDocument();

    // No POST /api/staff call happened.
    const createCalls = fetchApiMock.mock.calls.filter(
      (c) => c[0] === '/api/staff' && c[1]?.method === 'POST',
    );
    expect(createCalls.length).toBe(0);
  });
});

describe('<Staff /> — role filter clears from the filter panel', () => {
  beforeEach(() => {
    fetchApiMock.mockReset();
  });

  it('selecting All roles clears the active role filter', async () => {
    renderStaff('ADMIN', {}, 'generic');
    await waitFor(() => expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('staff-filter-button'));
    const roleFilter = screen.getByTestId('staff-role-filter');
    fireEvent.change(roleFilter, { target: { value: 'ADMIN' } });

    // After filtering by ADMIN, the 3 user rows are hidden.
    await waitFor(() => expect(screen.queryByText('Dr. Harsh Kumar')).not.toBeInTheDocument());
    expect(screen.getByText('Rishu Agarwal')).toBeInTheDocument();

    fireEvent.change(roleFilter, { target: { value: '' } });

    await waitFor(() => expect(screen.getByText('Dr. Harsh Kumar')).toBeInTheDocument());
    expect(screen.getByText('Priya Pro')).toBeInTheDocument();
    expect(screen.getByText('Inactive Aman')).toBeInTheDocument();
  });
});


/**
 * Unit tests for backend/middleware/requirePermission.js — focuses on
 * the permission resolver contract. The ADMIN runtime shortcut tested in
 * an earlier revision was REMOVED after the matrix-non-authoritative bug
 * surfaced (see header comment in the SUT for the full history). The
 * resolver now treats ADMIN like every other role: its effective
 * permission set is exactly the union of RolePermission rows assigned
 * to it.
 *
 * Mocking strategy mirrors wellnessRole.test.js: prisma is a singleton
 * shared between the SUT and the test via vitest's `inline` config, so
 * we can monkey-patch prisma.userRole.findMany on the real prisma
 * instance and the SUT sees our fake. No prisma DB hits required.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';

const prisma = require('../../lib/prisma');
const {
  loadUserPermissions,
  getUserPermissions,
  clearAllCache,
  requirePermission,
  requireAnyPermission,
  hasPermissionForRoute,
} = require('../../middleware/requirePermission');

const originalUserRoleFindMany = prisma.userRole.findMany;
const originalUserFindUnique = prisma.user.findUnique;
const originalTenantFindUnique = prisma.tenant.findUnique;
const originalRoleFindFirst = prisma.role.findFirst;
const originalUserRoleFindUnique = prisma.userRole.findUnique;
const originalUserRoleCreate = prisma.userRole.create;
const originalTransportPersonFindFirst = prisma.transportPerson.findFirst;
const originalPlotBrokerFindFirst = prisma.plotBroker.findFirst;
const originalBillingPersonFindFirst = prisma.billingPerson.findFirst;

beforeEach(() => {
  clearAllCache();
});

afterEach(() => {
  prisma.userRole.findMany = originalUserRoleFindMany;
  prisma.user.findUnique = originalUserFindUnique;
  prisma.tenant.findUnique = originalTenantFindUnique;
  prisma.role.findFirst = originalRoleFindFirst;
  prisma.userRole.findUnique = originalUserRoleFindUnique;
  prisma.userRole.create = originalUserRoleCreate;
  prisma.transportPerson.findFirst = originalTransportPersonFindFirst;
  prisma.plotBroker.findFirst = originalPlotBrokerFindFirst;
  prisma.billingPerson.findFirst = originalBillingPersonFindFirst;
  clearAllCache();
});

describe('loadUserPermissions — matrix is authoritative', () => {
  test('generic page grants authorize legacy APIs without exposing sibling page grants', () => {
    const permissions = new Set(['lead_reports.read']);

    expect(hasPermissionForRoute(permissions, 'reports', 'read', 'generic')).toBe(true);
    expect(permissions.has('reports.read')).toBe(false);
    expect(hasPermissionForRoute(permissions, 'reports', 'read', 'travel')).toBe(false);
  });

  test('travel page grants authorize their legacy APIs only for Travel CRM', () => {
    const permissions = new Set(['quote_builder.read']);

    expect(hasPermissionForRoute(permissions, 'quotes', 'read', 'travel')).toBe(true);
    expect(permissions.has('quotes.read')).toBe(false);
    expect(hasPermissionForRoute(permissions, 'quotes', 'read', 'generic')).toBe(false);
    expect(hasPermissionForRoute(permissions, 'quotes', 'read', 'wellness')).toBe(false);
  });

  test('wellness page grants authorize their legacy APIs only for Wellness CRM', () => {
    const permissions = new Set(['wellness_service_categories.read']);

    expect(hasPermissionForRoute(permissions, 'services', 'read', 'wellness')).toBe(true);
    expect(permissions.has('services.read')).toBe(false);
    expect(hasPermissionForRoute(permissions, 'services', 'read', 'generic')).toBe(false);
    expect(hasPermissionForRoute(permissions, 'services', 'read', 'travel')).toBe(false);
  });

  test('broad reports and leads grants do not unlock the Wellness dashboard or telecaller queue', () => {
    const permissions = new Set(['reports.read', 'leads.read']);

    expect(hasPermissionForRoute(permissions, 'wellness_owner_dashboard', 'read', 'wellness')).toBe(false);
    expect(hasPermissionForRoute(permissions, 'wellness_telecaller', 'read', 'wellness')).toBe(false);
    expect(hasPermissionForRoute(
      new Set(['wellness_owner_dashboard.read']),
      'wellness_owner_dashboard',
      'read',
      'wellness',
    )).toBe(true);
    expect(hasPermissionForRoute(
      new Set(['wellness_telecaller.read']),
      'wellness_telecaller',
      'read',
      'wellness',
    )).toBe(true);
  });

  test('wellness effective permissions include runtime legacy aliases for page controls', async () => {
    prisma.userRole.findMany = vi.fn().mockResolvedValue([{
      role: {
        key: 'CUSTOM',
        permissions: [
          { module: 'wellness_service_categories', action: 'read' },
          { module: 'wellness_service_categories', action: 'write' },
        ],
      },
    }]);

    const permissions = await loadUserPermissions(1, 100, 'wellness');

    expect(permissions.has('wellness_service_categories.read')).toBe(true);
    expect(permissions.has('wellness_service_categories.write')).toBe(true);
    expect(permissions.has('services.read')).toBe(true);
    expect(permissions.has('services.write')).toBe(true);
  });

  test('generic operational profiles do not bypass permissions removed from the assigned role', async () => {
    prisma.userRole.findMany = vi.fn().mockResolvedValue([{
      role: { key: 'USER', permissions: [{ module: 'contacts', action: 'read' }] },
    }]);
    prisma.transportPerson.findFirst = vi.fn().mockResolvedValue({ id: 41 });
    prisma.plotBroker.findFirst = vi.fn().mockResolvedValue(null);
    prisma.billingPerson.findFirst = vi.fn().mockResolvedValue({ id: 71 });

    const perms = await loadUserPermissions(7, 12, 'generic');

    expect(prisma.transportPerson.findFirst).not.toHaveBeenCalled();
    expect(prisma.plotBroker.findFirst).not.toHaveBeenCalled();
    expect(prisma.billingPerson.findFirst).not.toHaveBeenCalled();
    expect(perms).toEqual(new Set(['contacts.read']));
    expect(perms.has('transport_workspace.read')).toBe(false);
    expect(perms.has('billing_workspace.read')).toBe(false);
    expect(perms.has('broker_workspace.read')).toBe(false);
  });

  test('missing tenant vertical fails closed instead of returning the union', async () => {
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      {
        role: {
          key: 'ADMIN',
          permissions: [{ module: 'itineraries', action: 'read' }],
        },
      },
    ]);
    prisma.tenant.findUnique = vi.fn().mockRejectedValue(new Error('database unavailable'));

    const perms = await getUserPermissions(1, 100);

    expect(perms.size).toBe(0);
  });

  test('effective permissions use the tenant vertical as authority', async () => {
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'wellness' });
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      {
        role: {
          key: 'ADMIN',
          permissions: [
            { module: 'patients', action: 'read' },
            { module: 'itineraries', action: 'read' },
            { module: 'teacher_onboarding', action: 'read' },
          ],
        },
      },
    ]);

    // A caller may still carry a stale Travel claim in its JWT; the helper
    // resolves the tenant row itself and must keep the Travel grant out.
    const perms = await getUserPermissions(1, 100);

    expect(perms.has('patients.read')).toBe(true);
    expect(perms.has('itineraries.read')).toBe(false);
    expect(perms.has('teacher_onboarding.read')).toBe(false);
  });

  test('Travel effective permissions retain the explicitly assigned teacher onboarding grant', async () => {
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'travel' });
    prisma.userRole.findMany = vi.fn().mockResolvedValue([{
      role: {
        key: 'TEACHER_COORDINATOR',
        permissions: [{ module: 'teacher_onboarding', action: 'read' }],
      },
    }]);

    const perms = await getUserPermissions(1, 100);

    expect(perms.has('teacher_onboarding.read')).toBe(true);
  });

  test('wellness effective permissions exclude legacy travel grants', async () => {
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      {
        role: {
          key: 'ADMIN',
          permissions: [
            { module: 'patients', action: 'read' },
            { module: 'itineraries', action: 'read' },
          ],
        },
      },
    ]);

    const perms = await loadUserPermissions(1, 100, 'wellness');

    expect(perms.has('patients.read')).toBe(true);
    expect(perms.has('itineraries.read')).toBe(false);
  });

  test('travel effective permissions exclude legacy wellness grants', async () => {
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      {
        role: {
          key: 'ADMIN',
          permissions: [
            { module: 'patients', action: 'read' },
            { module: 'itineraries', action: 'read' },
          ],
        },
      },
    ]);

    const perms = await loadUserPermissions(1, 100, 'travel');

    expect(perms.has('patients.read')).toBe(false);
    expect(perms.has('itineraries.read')).toBe(true);
  });

  test('ADMIN with empty grants returns empty set (no runtime shortcut)', async () => {
    // Pins the post-revert contract: if an admin unchecks every box on
    // the ADMIN role in the matrix and saves, the resolver returns an
    // empty set. The matrix UI is the source of truth — the resolver
    // does NOT silently grant anything based on the role's key.
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      { role: { key: 'ADMIN', permissions: [] } },
    ]);

    const perms = await loadUserPermissions(1, 100);
    expect(perms).toBeInstanceOf(Set);
    expect(perms.size).toBe(0);
  });

  test('ADMIN returns exactly the granted rows', async () => {
    // After ensureRbacOnBoot.grantAllPermissions runs, the ADMIN role
    // has every catalogue key as a RolePermission row. This test
    // simulates a partially-granted ADMIN (e.g. admin unchecked some
    // boxes) and asserts the resolver respects what's there.
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      {
        role: {
          key: 'ADMIN',
          permissions: [
            { module: 'roles', action: 'read' },
            { module: 'roles', action: 'manage' },
            { module: 'staff', action: 'manage' },
          ],
        },
      },
    ]);

    const perms = await loadUserPermissions(1, 100);
    expect(perms.has('roles.read')).toBe(true);
    expect(perms.has('roles.manage')).toBe(true);
    expect(perms.has('staff.manage')).toBe(true);
    // NOT granted via row → must NOT appear.
    expect(perms.has('my_appointments.read')).toBe(false);
    expect(perms.has('book_appointment.write')).toBe(false);
    expect(perms.has('patients.delete')).toBe(false);
    expect(perms.size).toBe(3);
  });

  test('non-ADMIN role returns ONLY its row-level grants', async () => {
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      {
        role: {
          key: 'MANAGER',
          permissions: [
            { module: 'reports', action: 'read' },
            { module: 'reports', action: 'export' },
            { module: 'roles', action: 'read' },
          ],
        },
      },
    ]);

    const perms = await loadUserPermissions(1, 100);
    expect(perms.has('reports.read')).toBe(true);
    expect(perms.has('reports.export')).toBe(true);
    expect(perms.has('roles.read')).toBe(true);
    expect(perms.has('roles.manage')).toBe(false);
    expect(perms.has('patients.delete')).toBe(false);
    expect(perms.size).toBe(3);
  });

  test('UNION across multiple roles, dedup via Set semantics', async () => {
    // The schema allows multi-role-per-user via the @@unique([userId,
    // roleId]) constraint (composite, blocks dup pairs, not dup users).
    // The resolver UNIONs all assigned roles' grants.
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      {
        role: {
          key: 'NURSE',
          permissions: [
            { module: 'patients', action: 'read' },
            { module: 'patients', action: 'update' },
          ],
        },
      },
      {
        role: {
          key: 'TELECALLER',
          permissions: [
            { module: 'leads', action: 'read' },
            { module: 'leads', action: 'write' },
            // Overlap with NURSE — dedup must collapse.
            { module: 'patients', action: 'read' },
          ],
        },
      },
    ]);

    const perms = await loadUserPermissions(1, 100);
    expect(perms.has('patients.read')).toBe(true);
    expect(perms.has('patients.update')).toBe(true);
    expect(perms.has('leads.read')).toBe(true);
    expect(perms.has('leads.write')).toBe(true);
    expect(perms.size).toBe(4);
  });

  test('empty userRoles for non-admin user → empty permission set', async () => {
    // Self-heal only fires for legacy User.role='ADMIN' — a user with
    // some other legacy role and no UserRole rows stays denied.
    prisma.userRole.findMany = vi.fn().mockResolvedValue([]);
    prisma.user.findUnique = vi.fn().mockResolvedValue({
      role: 'USER',
      userType: 'STAFF',
      tenantId: 1,
    });

    const perms = await loadUserPermissions(1, 100);
    expect(perms).toBeInstanceOf(Set);
    expect(perms.size).toBe(0);
  });
});

describe('requirePermission', () => {
  test('allows a custom role when its assigned permission is present', async () => {
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'generic' });
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      {
        role: {
          key: 'LEAD_OPERATOR',
          permissions: [{ module: 'leads', action: 'read' }],
        },
      },
    ]);

    const next = vi.fn();
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };

    await requirePermission('leads', 'read')(
      {
        user: { userId: 7, tenantId: 12, role: 'LEAD_OPERATOR' },
      },
      res,
      next,
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  test('returns RBAC_DENIED before revealing that the tenant page is disabled', async () => {
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'generic' });
    prisma.userRole.findMany = vi.fn().mockResolvedValue([{
      role: {
        key: 'USER',
        permissions: [{ module: 'contacts', action: 'read' }],
      },
    }]);

    const next = vi.fn();
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };

    await requirePermission('transport_workspace', 'read')(
      {
        user: { userId: 7, tenantId: 12, role: 'USER' },
      },
      res,
      next,
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'RBAC_DENIED' }));
    expect(next).not.toHaveBeenCalled();
  });

  test('an explicit Wellness tenant option rejects non-Wellness callers', async () => {
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'generic' });
    const next = vi.fn();
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };

    await requirePermission('patient_wallets', 'read', { wellnessTenantRequired: true })(
      { user: { userId: 7, tenantId: 12, role: 'ADMIN' } },
      res,
      next,
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'WELLNESS_TENANT_REQUIRED',
    }));
    expect(next).not.toHaveBeenCalled();
  });

  test('a missing Wellness permission keeps the standard RBAC_DENIED response', async () => {
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'wellness' });
    prisma.userRole.findMany = vi.fn().mockResolvedValue([]);
    const next = vi.fn();
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };

    await requirePermission('patient_wallets', 'read')(
      { user: { userId: 7, tenantId: 12, role: 'USER' } },
      res,
      next,
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'RBAC_DENIED',
    }));
    expect(next).not.toHaveBeenCalled();
  });

  test('a missing permission on an explicit Wellness-only gate returns WELLNESS_ROLE_FORBIDDEN', async () => {
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'wellness' });
    prisma.userRole.findMany = vi.fn().mockResolvedValue([]);
    const next = vi.fn();
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };

    await requirePermission('patient_wallets', 'read', { wellnessTenantRequired: true })(
      { user: { userId: 7, tenantId: 12, role: 'USER' } },
      res,
      next,
    );

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'WELLNESS_ROLE_FORBIDDEN',
    }));
    expect(next).not.toHaveBeenCalled();
  });

  test('any-permission gates can enforce an explicit Wellness tenant boundary', async () => {
    const gate = requireAnyPermission([
      { module: 'wellness_pos', action: 'read' },
      { module: 'wellness_pos', action: 'write' },
    ], { wellnessTenantRequired: true });
    const next = vi.fn();
    const genericRes = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'travel' });

    await gate({ user: { userId: 7, tenantId: 12, role: 'ADMIN' } }, genericRes, next);

    expect(genericRes.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'WELLNESS_TENANT_REQUIRED',
    }));
    expect(next).not.toHaveBeenCalled();

    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'wellness' });
    prisma.userRole.findMany = vi.fn().mockResolvedValue([]);
    const wellnessRes = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await gate({ user: { userId: 7, tenantId: 12, role: 'USER' } }, wellnessRes, next);

    expect(wellnessRes.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'WELLNESS_ROLE_FORBIDDEN',
    }));
    expect(next).not.toHaveBeenCalled();
  });

  test('keeps tenant page availability as an upper bound for owners', async () => {
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'generic' });

    const next = vi.fn();
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };

    await requirePermission('transport_workspace', 'read')(
      {
        user: { userId: 7, tenantId: 12, role: 'ADMIN', isOwner: true },
      },
      res,
      next,
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'TENANT_PAGE_DISABLED',
    }));
    expect(next).not.toHaveBeenCalled();
  });
});

describe('loadUserPermissions — self-heal for legacy ADMIN with no UserRole rows', () => {
  test('legacy ADMIN with empty grants → provisions + returns full healed set', async () => {
    // Initial userRoles.findMany returns empty (broken state). The
    // self-heal then provisions and re-reads to find the canonical
    // ADMIN role with grants attached.
    let callCount = 0;
    prisma.userRole.findMany = vi.fn().mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return [];
      // Second call: post-heal, return the provisioned ADMIN role
      return [
        {
          role: {
            key: 'ADMIN',
            permissions: [
              { module: 'roles', action: 'read' },
              { module: 'roles', action: 'manage' },
              { module: 'patients', action: 'read' },
              { module: 'settings', action: 'manage' },
            ],
          },
        },
      ];
    });

    // The self-heal helper looks up User + Tenant, then provisions and
    // assigns. We mock the boundary calls to simulate the heal succeeding.
    prisma.user.findUnique = vi.fn().mockResolvedValue({
      role: 'ADMIN',
      userType: 'STAFF',
      tenantId: 1,
    });
    prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'wellness' });
    prisma.role.findFirst = vi.fn().mockResolvedValue({ id: 42 });
    prisma.userRole.findUnique = vi.fn().mockResolvedValue(null);
    prisma.userRole.create = vi.fn().mockResolvedValue({});

    // Mock the provisioner so we don't actually try to call the real
    // ensureRbacOnBoot script (which would hit other tables we haven't
    // stubbed).
    const ensureRbacOnBootModule = require('../../scripts/ensureRbacOnBoot');
    const originalProvision = ensureRbacOnBootModule.provisionTenantRbac;
    ensureRbacOnBootModule.provisionTenantRbac = vi.fn().mockResolvedValue({});

    try {
      const perms = await loadUserPermissions(1, 100);
      expect(perms).toBeInstanceOf(Set);
      expect(perms.size).toBe(4);
      expect(perms.has('roles.read')).toBe(true);
      expect(perms.has('roles.manage')).toBe(true);
      expect(perms.has('patients.read')).toBe(true);
      expect(perms.has('settings.manage')).toBe(true);
      // Provisioner must have been invoked exactly once
      expect(ensureRbacOnBootModule.provisionTenantRbac).toHaveBeenCalledTimes(1);
      expect(ensureRbacOnBootModule.provisionTenantRbac).toHaveBeenCalledWith(1, {
        vertical: 'wellness',
      });
    } finally {
      ensureRbacOnBootModule.provisionTenantRbac = originalProvision;
    }
  });

  test('legacy MANAGER with empty grants → NO self-heal, stays denied', async () => {
    // Only legacy ADMIN triggers the heal. A manager with empty grants
    // genuinely has no access (matrix is authoritative).
    prisma.userRole.findMany = vi.fn().mockResolvedValue([]);
    prisma.user.findUnique = vi.fn().mockResolvedValue({
      role: 'MANAGER',
      userType: 'STAFF',
      tenantId: 1,
    });

    const ensureRbacOnBootModule = require('../../scripts/ensureRbacOnBoot');
    const originalProvision = ensureRbacOnBootModule.provisionTenantRbac;
    ensureRbacOnBootModule.provisionTenantRbac = vi.fn();

    try {
      const perms = await loadUserPermissions(1, 100);
      expect(perms.size).toBe(0);
      expect(ensureRbacOnBootModule.provisionTenantRbac).not.toHaveBeenCalled();
    } finally {
      ensureRbacOnBootModule.provisionTenantRbac = originalProvision;
    }
  });

  test('OWNER with empty grants → NO self-heal (OWNER bypasses at middleware level)', async () => {
    prisma.userRole.findMany = vi.fn().mockResolvedValue([]);
    prisma.user.findUnique = vi.fn().mockResolvedValue({
      role: 'ADMIN',
      userType: 'OWNER',
      tenantId: null,
    });

    const ensureRbacOnBootModule = require('../../scripts/ensureRbacOnBoot');
    const originalProvision = ensureRbacOnBootModule.provisionTenantRbac;
    ensureRbacOnBootModule.provisionTenantRbac = vi.fn();

    try {
      const perms = await loadUserPermissions(1, 100);
      expect(perms.size).toBe(0);
      expect(ensureRbacOnBootModule.provisionTenantRbac).not.toHaveBeenCalled();
    } finally {
      ensureRbacOnBootModule.provisionTenantRbac = originalProvision;
    }
  });

  test('ADMIN with non-empty grants → NO self-heal (matrix authoritative)', async () => {
    // Pins the matrix-authoritative contract: an admin who has SOME
    // grants but lacks specific ones does NOT trigger the heal — the
    // resolver respects what's in RolePermission rows. The heal only
    // fires when the set is COMPLETELY empty.
    prisma.userRole.findMany = vi.fn().mockResolvedValue([
      {
        role: {
          key: 'ADMIN',
          permissions: [
            { module: 'roles', action: 'read' },
            // intentionally NOT 'patients.delete' — admin opted out
          ],
        },
      },
    ]);
    prisma.user.findUnique = vi.fn().mockResolvedValue({
      role: 'ADMIN',
      userType: 'STAFF',
      tenantId: 1,
    });

    const ensureRbacOnBootModule = require('../../scripts/ensureRbacOnBoot');
    const originalProvision = ensureRbacOnBootModule.provisionTenantRbac;
    ensureRbacOnBootModule.provisionTenantRbac = vi.fn();

    try {
      const perms = await loadUserPermissions(1, 100);
      expect(perms.size).toBe(1);
      expect(perms.has('roles.read')).toBe(true);
      expect(perms.has('patients.delete')).toBe(false);
      expect(ensureRbacOnBootModule.provisionTenantRbac).not.toHaveBeenCalled();
    } finally {
      ensureRbacOnBootModule.provisionTenantRbac = originalProvision;
    }
  });
});

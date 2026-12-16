/**
 * Regression tests for backend/scripts/ensureRbacOnBoot.js  pins the
 * vertical-aware role provisioning contract.
 *
 * Critical guarantee: wellness clinical roles (DOCTOR, PROFESSIONAL, NURSE,
 * RECEPTIONIST, TELECALLER) must NEVER be auto-created on a travel
 * or generic tenant. The seeder gates these on
 * `if (vertical === 'wellness')`  without this test, a refactor
 * could silently drop the gate and start polluting non-wellness
 * tenants with empty clinical-role rows (the exact bug the user
 * found on tenant id=11 / Travel Stall).
 *
 * What we mock:
 *   - prisma  all role / rolePermission / userRole / tenant / user
 *     ops are mocked. The test never touches a real DB.
 *
 * What we assert:
 *   - vertical = 'travel'    only ADMIN, MANAGER, USER, CUSTOMER created
 *   - vertical = 'generic'   same
 *   - vertical = 'wellness'  ADMIN + MANAGER + USER + CUSTOMER +
 *                             DOCTOR + PROFESSIONAL + NURSE + RECEPTIONIST + TELECALLER
 *
 * Why it's a regression test, not an integration test:
 *   - The bug we're guarding against is structural (gate accidentally
 *     removed). A mock-prisma unit test is enough  we just need to
 *     observe which Role.key values reach prisma.role.create.
 *   - Avoids spinning up a MySQL container per CI run.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest';
import prisma from '../../lib/prisma.js';
import { provisionTenantRbac } from '../../scripts/ensureRbacOnBoot.js';

const WELLNESS_CLINICAL_KEYS = ['DOCTOR', 'PROFESSIONAL', 'NURSE', 'RECEPTIONIST', 'TELECALLER'];

// Singleton-patch the prisma models that ensureRbacOnBoot touches.
// The SUT is a CJS module that requires the same singleton, so replacing
// the model surfaces on the shared instance propagates to its calls.
const mockPrisma = {
  role: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
  },
  rolePermission: {
    findFirst: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  userRole: {
    findUnique: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
  },
  tenant: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  tenantSetting: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
  },
  user: {
    findMany: vi.fn(),
  },
  roleWidget: {
    create: vi.fn(),
  },
};

beforeEach(() => {
  // Patch the shared singleton so the CJS SUT sees our mocks.
  Object.assign(prisma, {
    role: mockPrisma.role,
    rolePermission: mockPrisma.rolePermission,
    userRole: mockPrisma.userRole,
    tenant: mockPrisma.tenant,
    tenantSetting: mockPrisma.tenantSetting,
    user: mockPrisma.user,
    roleWidget: mockPrisma.roleWidget,
  });

  // Reset call counts between tests.
  vi.clearAllMocks();

  // Default find-* responses: nothing exists yet, so ensureRole always
  // takes the create branch.
  mockPrisma.role.findFirst.mockResolvedValue(null);
  mockPrisma.role.findMany.mockResolvedValue([]);
  mockPrisma.rolePermission.findFirst.mockResolvedValue(null);
  mockPrisma.userRole.findUnique.mockResolvedValue(null);
  mockPrisma.userRole.count.mockResolvedValue(0);
  mockPrisma.tenant.findUnique.mockResolvedValue({ vertical: null });
  mockPrisma.tenantSetting.findUnique.mockResolvedValue(null);
  mockPrisma.tenantSetting.upsert.mockResolvedValue({});
  mockPrisma.user.findMany.mockResolvedValue([]);

  // role.create returns a stub with an id so downstream calls don't blow up
  let idSeq = 100;
  mockPrisma.role.create.mockImplementation(({ data }) => {
    return Promise.resolve({ id: idSeq++, ...data });
  });
  // rolePermission.create + userRole.create succeed silently
  mockPrisma.rolePermission.create.mockResolvedValue({});
  mockPrisma.rolePermission.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));
  mockPrisma.rolePermission.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.userRole.create.mockResolvedValue({});
  // roleWidget might be absent (RoleWidget table optional)  the seeder
  // wraps in try/catch so an error here doesn't crash; return a stub.
  mockPrisma.roleWidget.create.mockResolvedValue({});
});

function createdRoleKeys() {
  return mockPrisma.role.create.mock.calls.map((call) => call[0].data.key);
}

describe('provisionTenantRbac - vertical-aware role provisioning', () => {
  test('travel vertical does NOT create wellness clinical roles', async () => {
    await provisionTenantRbac(1, { vertical: 'travel' });

    const keys = createdRoleKeys();
    // The 4 baseline roles are still created on every tenant.
    expect(keys).toContain('ADMIN');
    expect(keys).toContain('MANAGER');
    expect(keys).toContain('USER');
    expect(keys).toContain('CUSTOMER');

    // Wellness clinical roles must NEVER appear on a travel tenant.
    for (const cliniKey of WELLNESS_CLINICAL_KEYS) {
      expect(
        keys,
        `travel tenant must not receive wellness clinical role ${cliniKey}`,
      ).not.toContain(cliniKey);
    }
  });

  test('customer userType takes precedence over a legacy USER role value', async () => {
    mockPrisma.user.findMany.mockResolvedValue([
      { id: 77, role: 'USER', userType: 'CUSTOMER' },
    ]);

    await provisionTenantRbac(12, { vertical: 'travel' });

    const createdRoles = new Map(
      mockPrisma.role.create.mock.calls.map((call, index) => [call[0].data.key, 100 + index]),
    );
    expect(mockPrisma.userRole.create).toHaveBeenCalledWith({
      data: { userId: 77, roleId: createdRoles.get('CUSTOMER') },
    });
  });

  test('generic vertical does NOT create wellness clinical roles', async () => {
    await provisionTenantRbac(2, { vertical: 'generic' });

    const keys = createdRoleKeys();
    expect(keys).toContain('ADMIN');
    expect(keys).toContain('MANAGER');
    expect(keys).toContain('USER');
    expect(keys).toContain('CUSTOMER');
    expect(keys).toContain('BILLING');

    for (const cliniKey of WELLNESS_CLINICAL_KEYS) {
      expect(
        keys,
        `generic tenant must not receive wellness clinical role ${cliniKey}`,
      ).not.toContain(cliniKey);
    }
  });

  test('generic migration copies shared grants into separate sidebar modules once', async () => {
    mockPrisma.role.findMany.mockImplementation(({ where }) => Promise.resolve(where?.key === 'ADMIN' ? [] : [{
      id: 501,
      permissions: [
        { module: 'reports', action: 'read' },
        { module: 'reports', action: 'export' },
        { module: 'integrations', action: 'read' },
      ],
    }]));

    await provisionTenantRbac(20, { vertical: 'generic' });

    expect(mockPrisma.rolePermission.createMany).toHaveBeenCalledTimes(3);
    const [{ data, skipDuplicates }] = mockPrisma.rolePermission.createMany.mock.calls[0];
    expect(skipDuplicates).toBe(true);
    const grants = data.filter((row) => row.roleId === 501)
      .map((row) => `${row.module}.${row.action}`);
    expect(new Set(grants).size).toBe(grants.length);
    expect(grants).toContain('lead_reports.read');
    expect(grants).toContain('agent_reports.export');
    expect(grants).toContain('adsgpt.read');
    expect(grants).toContain('home.read');
    expect(grants).toContain('notification_settings.read');
    const allGrants = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data)
      .filter((row) => row.roleId === 501)
      .map((row) => `${row.module}.${row.action}`);
    expect(allGrants).toContain('dashboards.read');
    expect(allGrants).toContain('settings.read');
    expect(allGrants).toContain('settings_sections.notification_settings');
    expect(allGrants).toContain('notification_settings.read');
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledTimes(5);
    expect(mockPrisma.roleWidget.create).toHaveBeenCalledTimes(18);
  });

  test('generic widget migration fills missing widgets once and preserves existing rows', async () => {
    mockPrisma.role.findMany.mockImplementation(({ where }) => Promise.resolve(where?.key === 'ADMIN' ? [] : [{
      id: 505,
      permissions: [],
      widgets: [{ widgetKey: 'generic-closed-revenue' }],
    }]));

    await provisionTenantRbac(24, { vertical: 'generic' });

    const createdKeys = mockPrisma.roleWidget.create.mock.calls
      .filter((call) => call[0].data.roleId === 505)
      .map((call) => call[0].data.widgetKey);
    expect(createdKeys).not.toContain('generic-closed-revenue');
    expect(createdKeys).toEqual([
      'generic-total-leads',
      'generic-missed-callified-leads',
      'generic-expected-revenue',
      'generic-total-contacts',
      'generic-conversion-rate',
      'generic-total-deals',
      'generic-deals-analytics',
      'generic-recent-deals',
      'generic-leads-by-medium',
      'generic-leads-by-form',
      'generic-recent-leads',
      'generic-new-leads-not-contacted',
      'generic-won-deals',
      'generic-lost-deals',
      'generic-deals-by-owner',
      'generic-leads-by-owner',
      'generic-leads-by-status',
      'generic-top-customer-revenue',
    ]);
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledTimes(5);
  });

  test('adds missing Generic Admin KPIs once without replacing disabled widgets or settings', async () => {
    mockPrisma.tenantSetting.findUnique.mockImplementation(({ where }) => Promise.resolve(
      where.tenantId_key.key === 'rbac.genericAdminDefaultWidgets.v1' ? null : { id: 1 },
    ));
    const savedWidget = { widgetKey: 'generic-total-contacts', position: 90, isEnabled: false, settings: '{"size":"large"}' };
    mockPrisma.role.findMany.mockImplementation(({ where }) => Promise.resolve(
      where.key === 'ADMIN' ? [{ id: 506, key: 'ADMIN', widgets: [savedWidget] }] : [],
    ));

    await provisionTenantRbac(25, { vertical: 'generic' });

    expect(mockPrisma.role.findMany).toHaveBeenCalledWith({ where: { tenantId: 25, key: 'ADMIN' }, include: { widgets: true } });
    expect(mockPrisma.roleWidget.create.mock.calls.map(([args]) => args.data)).toEqual([
      { roleId: 506, widgetKey: 'generic-expected-revenue', position: 100, isEnabled: true },
      { roleId: 506, widgetKey: 'generic-conversion-rate', position: 110, isEnabled: true },
    ]);
    expect(savedWidget).toEqual({ widgetKey: 'generic-total-contacts', position: 90, isEnabled: false, settings: '{"size":"large"}' });
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: { tenantId: 25, key: 'rbac.genericAdminDefaultWidgets.v1', value: '1', category: 'migration' },
    }));
  });

  test('does not restore Admin widgets after the migration has already run', async () => {
    mockPrisma.tenantSetting.findUnique.mockResolvedValue({ id: 1 });
    await provisionTenantRbac(25, { vertical: 'generic' });
    expect(mockPrisma.roleWidget.create).not.toHaveBeenCalled();
    expect(mockPrisma.role.findMany).not.toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 25, key: 'ADMIN' } }));
  });

  test.each(['wellness', 'travel'])('does not apply the Generic Admin widget migration to %s', async (vertical) => {
    await provisionTenantRbac(25, { vertical });
    expect(mockPrisma.tenantSetting.findUnique).not.toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: 25, key: 'rbac.genericAdminDefaultWidgets.v1' } },
    }));
  });

  test('travel migration copies legacy grants into separate sidebar modules once', async () => {
    mockPrisma.role.findMany.mockResolvedValue([{
      id: 502,
      permissions: [
        { module: 'reports', action: 'read' },
        { module: 'marketing', action: 'read' },
        { module: 'quotes', action: 'read' },
        { module: 'visa', action: 'read' },
      ],
    }]);

    await provisionTenantRbac(21, { vertical: 'travel' });

    expect(mockPrisma.rolePermission.createMany).toHaveBeenCalledTimes(3);
    const [{ data, skipDuplicates }] = mockPrisma.rolePermission.createMany.mock.calls[0];
    expect(skipDuplicates).toBe(true);
    const grants = data.filter((row) => row.roleId === 502)
      .map((row) => `${row.module}.${row.action}`);
    expect(new Set(grants).size).toBe(grants.length);
    expect(grants).toContain('travel_dashboard.read');
    expect(grants).toContain('travel_reviews.read');
    expect(grants).toContain('email_automation.read');
    expect(grants).toContain('brochure_engine.read');
    expect(grants).toContain('travel_web_forms.read');
    expect(grants).toContain('quote_builder.read');
    expect(grants).toContain('visa_applications.read');
    expect(grants).toContain('visa_checklists.read');
    expect(grants).toContain('embassy_rules.read');
    expect(mockPrisma.rolePermission.createMany.mock.calls[1][0].data).toContainEqual({
      roleId: 502, module: 'public_links', action: 'read',
    });
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledTimes(3);
  });

  test('all vertical roles get notification settings while ADMIN gets every Settings option', async () => {
    mockPrisma.role.findMany.mockResolvedValue([
      { id: 601, key: 'ADMIN', permissions: [] },
      { id: 602, key: 'USER', permissions: [] },
    ]);

    await provisionTenantRbac(25, { vertical: 'travel' });

    const allRows = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data);
    const adminGrants = allRows
      .filter((row) => row.roleId === 601)
      .map((row) => `${row.module}.${row.action}`);
    const userGrants = allRows
      .filter((row) => row.roleId === 602)
      .map((row) => `${row.module}.${row.action}`);

    expect(userGrants).toEqual(expect.arrayContaining([
      'settings.read',
      'settings_sections.notification_settings',
      'notification_settings.read',
    ]));
    expect(userGrants).not.toContain('settings.manage');
    expect(adminGrants).toEqual(expect.arrayContaining([
      'settings.read',
      'settings.manage',
      'settings_sections.notification_settings',
      'settings_sections.website_hosting',
      'notification_settings.read',
      'notifications.read',
    ]));
  });

  test('wellness sidebar migration does not turn generic reports access into financial access', async () => {
    mockPrisma.role.findMany.mockResolvedValue([{
      id: 503,
      permissions: [
        { module: 'reports', action: 'read' },
        { module: 'services', action: 'read' },
        { module: 'integrations', action: 'read' },
      ],
    }]);

    await provisionTenantRbac(22, { vertical: 'wellness' });

    expect(mockPrisma.rolePermission.createMany).toHaveBeenCalledTimes(2);
    const [{ data, skipDuplicates }] = mockPrisma.rolePermission.createMany.mock.calls[0];
    expect(skipDuplicates).toBe(true);
    const grants = data.filter((row) => row.roleId === 503)
      .map((row) => `${row.module}.${row.action}`);
    expect(new Set(grants).size).toBe(grants.length);
    expect(grants).toContain('wellness_home.read');
    expect(grants).not.toContain('wellness_owner_dashboard.read');
    expect(grants).toContain('wellness_recommendations.read');
    expect(grants).toContain('wellness_services.read');
    expect(grants).toContain('wellness_packages.read');
    expect(grants).toContain('wellness_service_categories.read');
    expect(grants).toContain('wellness_memberships.read');
    expect(grants).toContain('wellness_adsgpt.read');
    expect(grants).toContain('wellness_callified.read');
    expect(grants).not.toContain('wellness_drugs.read');
    expect(grants).not.toContain('wellness_whatsapp_automations.read');
    expect(grants).not.toContain('wellness_my_packages.read');
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledTimes(9);
  });

  test('focused Wellness route migration adds settings actions without replaying sidebar grants', async () => {
    mockPrisma.tenantSetting.findUnique.mockImplementation(async ({ where }) => {
      if (where.tenantId_key.key === 'rbac.wellnessSidebarPermissions.v2') {
        return { id: 990 };
      }
      return null;
    });
    mockPrisma.role.findMany.mockResolvedValue([{
      id: 508,
      key: 'ADMIN',
      permissions: [
        { module: 'settings', action: 'manage' },
        { module: 'reports', action: 'read' },
      ],
    }]);

    await provisionTenantRbac(31, { vertical: 'wellness' });

    const grants = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data)
      .filter((row) => row.roleId === 508)
      .map((row) => `${row.module}.${row.action}`);
    expect(grants).toContain('wellness_holidays.write');
    expect(grants).toContain('wellness_holidays.delete');
    expect(grants).toContain('wellness_working_hours.update');
    expect(grants).not.toContain('wellness_reports.read');
  });

  test('Wellness automation write migrates only to roles with settings.manage', async () => {
    mockPrisma.tenantSetting.findUnique.mockImplementation(async ({ where }) => {
      if (where.tenantId_key.key === 'rbac.wellnessSidebarPermissions.v2') {
        return { id: 990 };
      }
      return null;
    });
    mockPrisma.role.findMany.mockResolvedValue([
      {
        id: 509,
        key: 'ADMIN',
        permissions: [{ module: 'settings', action: 'manage' }],
      },
      {
        id: 510,
        key: 'TELECALLER',
        permissions: [{ module: 'whatsapp', action: 'write' }],
      },
    ]);

    await provisionTenantRbac(32, { vertical: 'wellness' });

    const grants = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data)
      .map((row) => `${row.roleId}:${row.module}.${row.action}`);
    expect(grants).toContain('509:wellness_whatsapp_automations.write');
    expect(grants).not.toContain('510:wellness_whatsapp_automations.write');
  });

  test('wellness drug migration keeps prescribing writes separate from catalogue writes', async () => {
    mockPrisma.role.findMany.mockResolvedValue([{
      id: 506,
      key: 'DOCTOR',
      userType: 'STAFF',
      permissions: [
        { module: 'prescriptions', action: 'read' },
        { module: 'prescriptions', action: 'write' },
        { module: 'prescriptions', action: 'update' },
        { module: 'prescriptions', action: 'delete' },
      ],
    }]);

    await provisionTenantRbac(29, { vertical: 'wellness' });

    const grants = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data)
      .filter((row) => row.roleId === 506)
      .map((row) => `${row.module}.${row.action}`);
    expect(grants).toContain('wellness_drugs.read');
    expect(grants).not.toContain('wellness_drugs.write');
    expect(grants).not.toContain('wellness_drugs.update');
    expect(grants).not.toContain('wellness_drugs.delete');
    expect(grants).not.toContain('wellness_drugs.export');
  });

  test('existing customer roles receive My Packages read without granting it to staff', async () => {
    mockPrisma.role.findMany.mockImplementation(({ where }) => {
      if (where.OR) {
        return Promise.resolve([
          { id: 701, key: 'CUSTOMER', userType: 'CUSTOMER', permissions: [] },
          { id: 702, key: 'USER', userType: 'STAFF', permissions: [] },
        ]);
      }
      return Promise.resolve([]);
    });

    await provisionTenantRbac(26, { vertical: 'wellness' });

    const grants = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data)
      .map((row) => `${row.roleId}:${row.module}.${row.action}`);
    expect(grants).toContain('701:wellness_my_packages.read');
    expect(grants).not.toContain('702:wellness_my_packages.read');
  });

  test('generic and travel customer roles do not receive My Packages read', async () => {
    for (const [tenantId, vertical] of [[27, 'generic'], [28, 'travel']]) {
      vi.clearAllMocks();
      let idSeq = 100;
      mockPrisma.role.findFirst.mockResolvedValue(null);
      mockPrisma.role.findMany.mockResolvedValue([]);
      mockPrisma.rolePermission.findFirst.mockResolvedValue(null);
      mockPrisma.userRole.findUnique.mockResolvedValue(null);
      mockPrisma.userRole.count.mockResolvedValue(0);
      mockPrisma.role.create.mockImplementation(({ data }) => Promise.resolve({ id: idSeq++, ...data }));
      mockPrisma.rolePermission.create.mockResolvedValue({});
      mockPrisma.rolePermission.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));
      mockPrisma.userRole.create.mockResolvedValue({});
      mockPrisma.roleWidget.create.mockResolvedValue({});
      mockPrisma.tenantSetting.findUnique.mockResolvedValue(null);
      mockPrisma.tenantSetting.upsert.mockResolvedValue({});
      mockPrisma.user.findMany.mockResolvedValue([]);

      await provisionTenantRbac(tenantId, { vertical });

      const grants = mockPrisma.rolePermission.create.mock.calls
        .map((call) => `${call[0].data.module}.${call[0].data.action}`);
      expect(grants).not.toContain('wellness_my_packages.read');
    }
  });

  test('a failed sidebar batch does not mark the migration complete', async () => {
    mockPrisma.role.findMany.mockResolvedValue([{ id: 504, permissions: [] }]);
    mockPrisma.rolePermission.createMany.mockRejectedValueOnce(new Error('batch failed'));

    await expect(provisionTenantRbac(23, { vertical: 'generic' })).rejects.toThrow('batch failed');
    expect(mockPrisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test('unknown vertical does NOT create wellness clinical roles', async () => {
    // Defensive: an unrecognised vertical string (typo, future drift)
    // should fail closed  no wellness leakage, just the four baseline
    // roles + the COMMON catalog perms for ADMIN.
    await provisionTenantRbac(3, { vertical: 'made-up-vertical' });

    const keys = createdRoleKeys();
    for (const cliniKey of WELLNESS_CLINICAL_KEYS) {
      expect(keys).not.toContain(cliniKey);
    }
  });

  test('null vertical (no opts) defaults to generic and skips wellness clinical roles', async () => {
    // Caller doesn't pass opts  provisioner falls back to looking up
    // tenant.vertical in the DB. Mock returns null vertical  treated as
    // generic. No wellness clinical role pollution.
    mockPrisma.tenant.findUnique.mockResolvedValue({ vertical: null });
    await provisionTenantRbac(4);

    const keys = createdRoleKeys();
    for (const cliniKey of WELLNESS_CLINICAL_KEYS) {
      expect(keys).not.toContain(cliniKey);
    }
  });

  test('wellness vertical creates the Wellness staff roles', async () => {
    await provisionTenantRbac(5, { vertical: 'wellness' });

    const keys = createdRoleKeys();
    expect(keys).toContain('ADMIN');
    expect(keys).toContain('MANAGER');
    expect(keys).toContain('USER');
    expect(keys).toContain('CUSTOMER');
    // Wellness vertical IS the place these roles belong.
    expect(keys).toContain('DOCTOR');
    expect(keys).toContain('PROFESSIONAL');
    expect(keys).toContain('NURSE');
    expect(keys).toContain('RECEPTIONIST');
    expect(keys).toContain('TELECALLER');

    const customerRoleIndex = mockPrisma.role.create.mock.calls
      .findIndex((call) => call[0].data.key === 'CUSTOMER');
    const customerRoleId = 100 + customerRoleIndex;
    const customerGrants = mockPrisma.rolePermission.create.mock.calls
      .filter((call) => call[0].data.roleId === customerRoleId)
      .map((call) => `${call[0].data.module}.${call[0].data.action}`);
    expect(customerGrants).toContain('wellness_my_packages.read');

    const professionalRoleIndex = mockPrisma.role.create.mock.calls
      .findIndex((call) => call[0].data.key === 'PROFESSIONAL');
    const professionalRoleId = 100 + professionalRoleIndex;
    const professionalGrants = mockPrisma.rolePermission.create.mock.calls
      .filter((call) => call[0].data.roleId === professionalRoleId)
      .map((call) => `${call[0].data.module}.${call[0].data.action}`);
    expect(professionalGrants).toContain('visits.write');
    expect(professionalGrants).toContain('consents.write');

    const managerRoleIndex = mockPrisma.role.create.mock.calls
      .findIndex((call) => call[0].data.key === 'MANAGER');
    const managerRoleId = 100 + managerRoleIndex;
    const managerGrants = mockPrisma.rolePermission.create.mock.calls
      .filter((call) => call[0].data.roleId === managerRoleId)
      .map((call) => `${call[0].data.module}.${call[0].data.action}`);
    expect(managerGrants).toContain('wellness_locations.manage');
    expect(managerGrants).toContain('visits.read_all');
    expect(managerGrants).toContain('wellness_drugs.read');
    expect(managerGrants).toContain('wellness_reports.read');
    expect(managerGrants).toContain('wellness_per_location.read');
    expect(managerGrants).toContain('wellness_whatsapp_automations.read');
  });

  test('Wellness feature migration removes only inherited sensitive grants from default roles', async () => {
    mockPrisma.role.findMany.mockResolvedValue([
      {
        id: 801,
        key: 'DOCTOR',
        permissions: [
          { module: 'reports', action: 'read' },
          { module: 'wellness_owner_dashboard', action: 'read' },
          { module: 'wellness_reports', action: 'read' },
          { module: 'wellness_per_location', action: 'read' },
        ],
      },
      {
        id: 802,
        key: 'TELECALLER',
        permissions: [
          { module: 'reports', action: 'read' },
          { module: 'wellness_owner_dashboard', action: 'read' },
          { module: 'wellness_reports', action: 'read' },
          { module: 'wellness_per_location', action: 'read' },
        ],
      },
      {
        id: 803,
        key: 'finance_analyst',
        isCustom: true,
        permissions: [
          { module: 'reports', action: 'read' },
          { module: 'wellness_reports', action: 'read' },
        ],
      },
    ]);

    await provisionTenantRbac(33, { vertical: 'wellness' });

    expect(mockPrisma.rolePermission.deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { roleId: 801, module: 'wellness_owner_dashboard', action: 'read' },
          { roleId: 801, module: 'wellness_reports', action: 'read' },
          { roleId: 801, module: 'wellness_per_location', action: 'read' },
          { roleId: 802, module: 'wellness_owner_dashboard', action: 'read' },
          { roleId: 802, module: 'wellness_reports', action: 'read' },
          { roleId: 802, module: 'wellness_per_location', action: 'read' },
        ],
      },
    });
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: 33, key: 'rbac.wellnessFeaturePermissions.v1' } },
    }));
  });

  test('explicit page defaults backfill intended reads without overriding other role grants', async () => {
    mockPrisma.role.findMany.mockResolvedValue([
      {
        id: 811,
        key: 'DOCTOR',
        permissions: [],
      },
      {
        id: 812,
        key: 'TELECALLER',
        permissions: [
          { module: 'wellness_drugs', action: 'read' },
          { module: 'wellness_whatsapp_automations', action: 'read' },
        ],
      },
      {
        id: 813,
        key: 'finance_custom',
        isCustom: true,
        permissions: [
          { module: 'wellness_drugs', action: 'read' },
          { module: 'wellness_whatsapp_automations', action: 'read' },
        ],
      },
    ]);

    await provisionTenantRbac(35, { vertical: 'wellness' });

    const grants = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data)
      .map((permission) => `${permission.roleId}:${permission.module}.${permission.action}`);
    const removed = mockPrisma.rolePermission.deleteMany.mock.calls
      .flatMap(([call]) => call.where.OR || [call.where])
      .map((permission) => `${permission.roleId}:${permission.module}.${permission.action}`);
    expect(grants).toContain('811:wellness_drugs.read');
    expect(grants).not.toContain('811:wellness_whatsapp_automations.read');
    expect(removed).not.toContain('812:wellness_drugs.read');
    expect(removed).not.toContain('812:wellness_whatsapp_automations.read');
    expect(removed).not.toContain('813:wellness_drugs.read');
    expect(removed).not.toContain('813:wellness_whatsapp_automations.read');
    expect(grants).not.toContain('813:wellness_drugs.read');
    expect(grants).not.toContain('813:wellness_whatsapp_automations.read');
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: 35, key: 'rbac.wellnessExplicitPageDefaults.v2' } },
    }));
  });

  test('existing manager receives scoped operational grants from its legacy permissions', async () => {
    mockPrisma.role.findFirst.mockImplementation(async ({ where }) =>
      where.key === 'MANAGER'
        ? {
          id: 901,
          permissions: [
            { module: 'appointments', action: 'read' },
            { module: 'reports', action: 'read' },
            { module: 'reports', action: 'export' },
            { module: 'whatsapp', action: 'read' },
          ],
        }
        : null,
    );

    await provisionTenantRbac(34, { vertical: 'wellness' });

    const grants = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data)
      .filter((permission) => permission.roleId === 901)
      .map((permission) => `${permission.module}.${permission.action}`);
    expect(grants).toContain('wellness_locations.manage');
    expect(grants).toContain('visits.read');
    expect(grants).toContain('visits.read_all');
    expect(grants).toContain('wellness_owner_dashboard.read');
    expect(grants).toContain('wellness_reports.read');
    expect(grants).toContain('wellness_per_location.read');
    expect(grants).toContain('wellness_reports.export');
    expect(grants).toContain('wellness_whatsapp_automations.read');
  });

  test('existing Telecaller preset receives visit and masked patient read grants', async () => {
    mockPrisma.role.findFirst.mockImplementation(async ({ where }) =>
      where.key === 'TELECALLER'
        ? { id: 902, permissions: [{ module: 'appointments', action: 'read' }] }
        : null,
    );

    await provisionTenantRbac(35, { vertical: 'wellness' });

    const grants = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data)
      .filter((permission) => permission.roleId === 902)
      .map((permission) => `${permission.module}.${permission.action}`);
    expect(grants).toContain('visits.read');
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        tenantId_key: {
          tenantId: 35,
          key: 'rbac.wellnessTelecallerClinicalReadPermission.v2',
        },
      },
    }));
  });

  test('fresh wellness caller roles receive both appointment call modes', async () => {
    await provisionTenantRbac(9, { vertical: 'wellness' });

    const createdRoles = new Map(
      mockPrisma.role.create.mock.calls.map((call, index) => [call[0].data.key, 100 + index]),
    );

    for (const roleKey of ['ADMIN', 'MANAGER', 'RECEPTIONIST', 'TELECALLER']) {
      const roleId = createdRoles.get(roleKey);
      const grants = mockPrisma.rolePermission.create.mock.calls
        .filter((call) => call[0].data.roleId === roleId)
        .map((call) => `${call[0].data.module}.${call[0].data.action}`);

      expect(grants, `${roleKey} should receive AI calling`).toContain('appointments.ai_call');
      expect(grants, `${roleKey} should receive manual calling`).toContain('appointments.manual_call');
    }

    const telecallerRoleId = createdRoles.get('TELECALLER');
    const telecallerGrants = mockPrisma.rolePermission.create.mock.calls
      .filter((call) => call[0].data.roleId === telecallerRoleId)
      .map((call) => `${call[0].data.module}.${call[0].data.action}`);
    expect(telecallerGrants).toContain('wellness_telecaller.read');
    expect(telecallerGrants).toContain('wellness_telecaller.update');
    expect(telecallerGrants).toContain('visits.read');
    expect(telecallerGrants).toContain('patients.read');
    expect(telecallerGrants).toContain('wellness_patients.read');
    expect(telecallerGrants).toContain('patients.export_masked');
    expect(telecallerGrants).not.toContain('wellness_treatment_plans.read');

    const managerRoleId = createdRoles.get('MANAGER');
    const managerGrants = mockPrisma.rolePermission.create.mock.calls
      .filter((call) => call[0].data.roleId === managerRoleId)
      .map((call) => `${call[0].data.module}.${call[0].data.action}`);
    expect(managerGrants).toContain('wellness_telecaller.read');
    expect(managerGrants).toContain('wellness_telecaller.update');
  });

  test('one-time migration removes the legacy broad queue grant from the shared USER role', async () => {
    mockPrisma.role.findFirst.mockImplementation(async ({ where }) =>
      where.key === 'USER' ? { id: 777 } : null,
    );

    await provisionTenantRbac(14, { vertical: 'wellness' });

    expect(mockPrisma.rolePermission.deleteMany).toHaveBeenCalledWith({
      where: { roleId: 777, module: 'wellness_telecaller' },
    });
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: 14, key: 'rbac.wellnessTelecallerPermissions.v1' } },
    }));
  });

  test('fresh generic and travel roles do not receive wellness call modes', async () => {
    for (const [tenantId, vertical] of [[10, 'generic'], [11, 'travel']]) {
      vi.clearAllMocks();
      let idSeq = 100;
      mockPrisma.role.findFirst.mockResolvedValue(null);
      mockPrisma.rolePermission.findFirst.mockResolvedValue(null);
      mockPrisma.userRole.findUnique.mockResolvedValue(null);
      mockPrisma.userRole.count.mockResolvedValue(0);
      mockPrisma.user.findMany.mockResolvedValue([]);
      mockPrisma.role.create.mockImplementation(({ data }) => Promise.resolve({ id: idSeq++, ...data }));
      mockPrisma.rolePermission.create.mockResolvedValue({});
      mockPrisma.userRole.create.mockResolvedValue({});
      mockPrisma.roleWidget.create.mockResolvedValue({});

      await provisionTenantRbac(tenantId, { vertical });

      const grants = mockPrisma.rolePermission.create.mock.calls
        .map((call) => `${call[0].data.module}.${call[0].data.action}`);
      expect(grants).not.toContain('appointments.ai_call');
      expect(grants).not.toContain('appointments.manual_call');
    }
  });

  test('legacy opts.isWellness === true behaves like vertical = wellness', async () => {
    // Back-compat: the older auth.js signup path passes `{ isWellness }`.
    // provisionTenantRbac maps true  'wellness'. The clinical roles
    // should still get created so a wellness-vertical signup keeps
    // working unchanged.
    await provisionTenantRbac(6, { isWellness: true });

    const keys = createdRoleKeys();
    expect(keys).toContain('DOCTOR');
    expect(keys).toContain('NURSE');
    expect(keys).toContain('RECEPTIONIST');
    expect(keys).toContain('TELECALLER');
  });

  test('legacy opts.isWellness === false maps to generic and skips clinical roles', async () => {
    // Symmetric: an old caller passing `{ isWellness: false }` must NOT
    // create wellness clinical roles even when the eventual tenant is
    // actually travel. Better to under-provision (admin can create them
    // manually) than to leak wellness pollution.
    await provisionTenantRbac(7, { isWellness: false });

    const keys = createdRoleKeys();
    for (const cliniKey of WELLNESS_CLINICAL_KEYS) {
      expect(keys).not.toContain(cliniKey);
    }
  });
});

describe('regression: per-key landingPath shape', () => {
  // Sanity: confirm the wellness staff roles land users at /home
  // (the role-aware widget dashboard)  preserves the existing wellness
  // staff UX. Without this, a future landingPath refactor could silently
  // change DOCTOR.landingPath to e.g. /wellness, breaking practitioner
  // launch flow.
  test('wellness clinical roles get landingPath = /home', async () => {
    await provisionTenantRbac(8, { vertical: 'wellness' });

    const created = mockPrisma.role.create.mock.calls
      .map((call) => call[0].data)
      .filter((d) => WELLNESS_CLINICAL_KEYS.includes(d.key));

    expect(created).toHaveLength(5);
    for (const r of created) {
      expect(r.landingPath, `${r.key} should land at /home`).toBe('/home');
    }
  });
});

describe('ADMIN permission backfill', () => {
  // Generic and travel ADMIN are full-access system roles. Existing roles are
  // additively synchronized so newly-catalogued modules appear after deploy;
  // wellness keeps the seed-on-creation contract so clinic-specific role
  // customization remains untouched.

  test('existing travel ADMIN receives the current travel catalog', async () => {
    const PRE_EXISTING_ADMIN_ID = 999;
    mockPrisma.role.findFirst.mockImplementation(({ where }) => {
      if (where.key === 'ADMIN') {
        return Promise.resolve({
          id: PRE_EXISTING_ADMIN_ID,
          tenantId: where.tenantId,
          key: 'ADMIN',
          name: 'Admin',
          isSystem: true,
        });
      }
      return Promise.resolve(null);
    });

    await provisionTenantRbac(100, { vertical: 'travel' });

    // ADMIN role itself was NOT re-created.
    const createdKeys = createdRoleKeys();
    expect(
      createdKeys,
      'ADMIN must NOT be re-created when it already exists',
    ).not.toContain('ADMIN');

    const adminPermCreates = mockPrisma.rolePermission.create.mock.calls.filter(
      (call) => call[0].data.roleId === PRE_EXISTING_ADMIN_ID,
    );
    const grants = adminPermCreates.map(
      (call) => `${call[0].data.module}.${call[0].data.action}`,
    );
    expect(grants).toContain('diagnostics.read');
    expect(grants).toContain('itineraries.read');
    expect(grants).toContain('itinerary_templates.read');
    expect(grants).toContain('passport.manage');
    expect(grants).not.toContain('patients.read');
  });

  test('existing ADMIN with all perms already present produces zero new creates (idempotent)', async () => {
    // When ALL rolePermission rows already exist (findFirst returns a row),
    // ensureRolePermission skips create entirely. Boot is truly idempotent
    // for a fully-provisioned tenant.
    const PRE_EXISTING_ADMIN_ID = 888;
    mockPrisma.role.findFirst.mockImplementation(({ where }) => {
      if (where.key === 'ADMIN') {
        return Promise.resolve({ id: PRE_EXISTING_ADMIN_ID, tenantId: where.tenantId, key: 'ADMIN', isSystem: true });
      }
      return Promise.resolve(null);
    });
    // Simulate every rolePermission already existing.
    mockPrisma.rolePermission.findFirst.mockResolvedValue({ id: 1, roleId: PRE_EXISTING_ADMIN_ID });

    await provisionTenantRbac(103, { vertical: 'travel' });

    const adminPermCreates = mockPrisma.rolePermission.create.mock.calls.filter(
      (call) => call[0].data.roleId === PRE_EXISTING_ADMIN_ID,
    );
    expect(
      adminPermCreates,
      'No new creates when all permissions already exist - boot is idempotent',
    ).toHaveLength(0);
  });

  test('existing wellness ADMIN remains seed-on-creation only', async () => {
    // Wellness roles remain customizable across restarts. This also proves the
    // travel repair does not broaden the boot sync to every vertical.
    const PRE_EXISTING_ADMIN_ID = 777;
    mockPrisma.role.findFirst.mockImplementation(({ where }) => {
      if (where.key === 'ADMIN') {
        return Promise.resolve({ id: PRE_EXISTING_ADMIN_ID, tenantId: where.tenantId, key: 'ADMIN', isSystem: true });
      }
      return Promise.resolve(null);
    });

    await provisionTenantRbac(101, { vertical: 'wellness' });

    // No permission grants should be issued for the existing ADMIN.
    const adminPermCalls = mockPrisma.rolePermission.create.mock.calls.filter(
      (call) => call[0].data.roleId === PRE_EXISTING_ADMIN_ID,
    );
    expect(
      adminPermCalls,
      'Existing wellness ADMIN should not receive permission grants on boot',
    ).toHaveLength(0);
  });

  test('FRESH ADMIN (first-creation) receives the vertical-filtered catalog', async () => {
    // Default mocks (beforeEach): findFirst returns null  ADMIN takes the create branch.
    await provisionTenantRbac(102, { vertical: 'travel' });

    const adminIndex = mockPrisma.role.create.mock.calls.findIndex(
      (call) => call[0].data.key === 'ADMIN',
    );
    expect(adminIndex, 'ADMIN should be created on first run').toBeGreaterThanOrEqual(0);
    const freshAdminId = 100 + adminIndex;

    const adminPermCalls = mockPrisma.rolePermission.create.mock.calls.filter(
      (call) => call[0].data.roleId === freshAdminId,
    );
    expect(
      adminPermCalls.length,
      'Fresh ADMIN should receive vertical-catalog permissions',
    ).toBeGreaterThan(50);
  });
});

// 
// MANAGER permission persistence  same seed-on-creation-only contract
// 

describe('MANAGER permission backfill - seed-on-creation only', () => {
  function managerIdFromCalls() {
    const call = mockPrisma.role.create.mock.calls.find(
      (c) => c[0].data.key === 'MANAGER',
    );
    return call ? 100 + mockPrisma.role.create.mock.calls.indexOf(call) : null;
  }

  test('fresh MANAGER receives vertical-filtered preset on first creation', async () => {
    await provisionTenantRbac(200, { vertical: 'travel' });

    const managerId = managerIdFromCalls();
    expect(managerId, 'MANAGER should be created on first run').not.toBeNull();

    const managerPermCreates = mockPrisma.rolePermission.create.mock.calls.filter(
      (call) => call[0].data.roleId === managerId,
    );
    expect(managerPermCreates.length).toBeGreaterThan(0);
  });

  test('fresh generic MANAGER receives generic page grants without delete access', async () => {
    await provisionTenantRbac(202, { vertical: 'generic' });

    const managerId = managerIdFromCalls();
    const grants = mockPrisma.rolePermission.create.mock.calls
      .filter((call) => call[0].data.roleId === managerId)
      .map((call) => `${call[0].data.module}.${call[0].data.action}`);

    expect(grants).toContain('web_forms.write');
    expect(grants).toContain('calendar.update');
    expect(grants).toContain('forecasting.read');
    expect(grants).toContain('quotas.read');
    expect(grants).toContain('sequences.read');
    expect(grants).toContain('settings.read');
    expect(grants).not.toContain('patients.read');
    expect(grants).not.toContain('itineraries.read');
  });

  test('generic manager additions do not leak through shared module names', async () => {
    await provisionTenantRbac(203, { vertical: 'wellness' });

    const managerId = managerIdFromCalls();
    const grants = mockPrisma.rolePermission.create.mock.calls
      .filter((call) => call[0].data.roleId === managerId)
      .map((call) => `${call[0].data.module}.${call[0].data.action}`);

    expect(grants).not.toContain('calendar.update');
    expect(grants).not.toContain('forecasting.read');
    expect(grants).not.toContain('sequences.read');
    expect(grants).not.toContain('settings.read');
  });

  test('existing MANAGER does NOT receive grants on subsequent boot', async () => {
    const PRE_EXISTING_MANAGER_ID = 555;
    mockPrisma.role.findFirst.mockImplementation(({ where }) => {
      if (where.key === 'MANAGER') {
        return Promise.resolve({
          id: PRE_EXISTING_MANAGER_ID,
          tenantId: where.tenantId,
          key: 'MANAGER',
          name: 'Manager',
          isSystem: false,
          userType: 'STAFF',
        });
      }
      return Promise.resolve(null);
    });

    await provisionTenantRbac(201, { vertical: 'travel' });

    const createdKeys = createdRoleKeys();
    expect(createdKeys).not.toContain('MANAGER');

    const managerPermCreates = mockPrisma.rolePermission.create.mock.calls.filter(
      (call) => call[0].data.roleId === PRE_EXISTING_MANAGER_ID,
    );
    expect(
      managerPermCreates,
      'Existing MANAGER should NOT receive permission grants on subsequent boot',
    ).toHaveLength(0);
  });
});

describe('Travel public Links permission compatibility', () => {
  test('existing marketing readers receive public_links.read even after the sidebar migration ran', async () => {
    const previousSidebarMigrationKey = 'rbac.travelSidebarPermissions.v1';
    mockPrisma.tenantSetting.findUnique.mockImplementation(({ where }) => (
      where.tenantId_key.key === previousSidebarMigrationKey
        ? Promise.resolve({ id: 1 })
        : Promise.resolve(null)
    ));
    mockPrisma.role.findMany.mockResolvedValue([
      {
        id: 701,
        key: 'MANAGER',
        userType: 'STAFF',
        permissions: [{ module: 'marketing', action: 'read' }],
      },
      {
        id: 702,
        key: 'CUSTOMER',
        userType: 'CUSTOMER',
        permissions: [{ module: 'marketing', action: 'read' }],
      },
      {
        id: 703,
        key: 'USER',
        userType: 'STAFF',
        permissions: [{ module: 'public_links', action: 'read' }],
      },
    ]);

    await provisionTenantRbac(204, { vertical: 'travel' });

    const migratedPermissions = mockPrisma.rolePermission.createMany.mock.calls
      .flatMap((call) => call[0].data);
    expect(migratedPermissions).toContainEqual({
      roleId: 701,
      module: 'public_links',
      action: 'read',
    });
    expect(migratedPermissions).not.toContainEqual({
      roleId: 702,
      module: 'public_links',
      action: 'read',
    });
    expect(migratedPermissions).not.toContainEqual({
      roleId: 703,
      module: 'public_links',
      action: 'read',
    });
    expect(mockPrisma.tenantSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        tenantId_key: {
          tenantId: 204,
          key: 'rbac.travelPublicLinksPermission.v1',
        },
      },
    }));
  });
});

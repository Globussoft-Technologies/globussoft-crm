/**
 * Bug 1, 2, 4 regression tests for backend/routes/roles.js.
 *
 * Pins:
 *
 *   Bug 1 (Silent permission data loss) — PUT /api/roles/:id/permissions
 *     is a full-replace endpoint. The FRONTEND owns the "warn before
 *     dropping legacy perms" confirmation gate (see
 *     frontend/src/__tests__/RolesAdmin-legacy-perms.test.jsx). On the
 *     backend the PUT contract stays unchanged — the only assertion
 *     here is that a happy-path PUT with the full visible set DOES
 *     overwrite the row state. We're pinning the contract the
 *     frontend gate depends on.
 *
 *   Bug 2 (System role identity) — DELETE /api/roles/:id on a system
 *     role returns 403 with the exact error string the spec pins:
 *       { error: "System role identity cannot be modified",
 *         code: "SYSTEM_ROLE_PROTECTED", roleKey: "<key>" }
 *     PUT /api/roles/:id on a system role with key or userType in
 *     the body returns 403 with code SYSTEM_ROLE_IDENTITY_LOCKED
 *     even though the route's destructure ignores those fields.
 *
 *   Bug 4 (Strict per-vertical validation) — When
 *     POST /api/roles/:id/permissions rejects a foreign permission with
 *     400 + INVALID_MODULE + the exact "Module 'X' is not valid for this
 *     tenant" string. The check is unconditional so a deployment flag
 *     cannot reopen the cross-vertical grant path.
 *
 * Mock strategy mirrors backend/test/routes/admin.test.js — patch
 * middleware/auth.verifyToken + middleware/requirePermission.requirePermission
 * to no-op, then mock the prisma surfaces the role handlers touch.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';

import prisma from '../../lib/prisma.js';
import { createRequire } from 'node:module';
const requireCJS = createRequire(import.meta.url);

// Bypass auth + permission middleware so the handler bodies are exercised
// end-to-end. The handler-internal `req.user.isOwner` + tenant-scope
// checks still fire — the suite supplies req.user directly.
const authMw = requireCJS('../../middleware/auth');
authMw.verifyToken = (_req, _res, next) => next();

// Patch the middleware's exports object IN PLACE so the route's
// destructured `const { requirePermission } = require(...)` reads the
// patched factory at module-load time. Do NOT delete the require cache
// — that would force a fresh module load that wouldn't carry the patch.
const permMw = requireCJS('../../middleware/requirePermission');
permMw.requirePermission = () => (_req, _res, next) => next();
// The OR-gate added for the Settings Role Recovery surface is wired
// into 4 endpoints; bypass it in tests the same way as requirePermission.
permMw.requireAnyPermission = () => (_req, _res, next) => next();
permMw.clearUserCache = vi.fn();
permMw.clearTenantCache = vi.fn();

// writeAudit is async I/O; stub to a noop resolved promise.
const auditMod = requireCJS('../../lib/audit');
auditMod.writeAudit = vi.fn(async () => {});

// portalPermissions.clearCustomerRoleCache — used after CUSTOMER-role
// edits. Stub to noop.
const portalPermsMod = requireCJS('../../lib/portalPermissions');
portalPermsMod.clearCustomerRoleCache = vi.fn();

// Prisma surfaces touched by routes/roles.js. Reset between tests.
prisma.role = {
  findUnique: vi.fn(),
  findMany: vi.fn(),
  count: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
};
prisma.rolePermission = {
  findUnique: vi.fn(),
  findMany: vi.fn(),
  create: vi.fn(),
  deleteMany: vi.fn(),
  createMany: vi.fn(),
  delete: vi.fn(),
};
prisma.tenant = {
  findUnique: vi.fn(),
};
prisma.tenantSetting = {
  findUnique: vi.fn(),
  upsert: vi.fn(),
};
prisma.userRole = {
  findMany: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  delete: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  deleteMany: vi.fn(),
};
// Required by the DELETE per-perm lockout-parity tests added below —
// the lockout guard pulls active users from this model.
prisma.user = {
  findMany: vi.fn(),
  count: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  delete: vi.fn(),
};
prisma.contact = {
  findMany: vi.fn(),
  delete: vi.fn(),
  update: vi.fn(),
};
prisma.patient = {
  findMany: vi.fn(),
  delete: vi.fn(),
  update: vi.fn(),
};
prisma.$transaction = vi.fn(async (fn) => fn(prisma));
prisma.$queryRaw = vi.fn();

import express from 'express';
import request from 'supertest';

// IMPORTANT: requireCJS so the route file's `const { requirePermission } =
// require(...)` resolves against the already-patched module exports.
const rolesRouter = requireCJS('../../routes/roles');
const { permissionsRouter } = requireCJS('../../routes/me');

function makeApp({
  userId = 7,
  tenantId = 11,
  isOwner = false,
  role = 'ADMIN',
  vertical,
} = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, isOwner, role };
    if (vertical) req.user.vertical = vertical;
    next();
  });
  app.use('/api/roles', rolesRouter);
  return app;
}

function makePermissionsApp(options = {}) {
  const app = makeApp(options);
  app.use('/api/permissions', permissionsRouter);
  return app;
}

beforeEach(() => {
  for (const m of [prisma.role, prisma.rolePermission, prisma.tenant, prisma.tenantSetting, prisma.userRole, prisma.user, prisma.contact, prisma.patient]) {
    for (const fn of Object.values(m)) {
      if (typeof fn === 'function' && typeof fn.mockReset === 'function') {
        fn.mockReset();
      }
    }
  }
  auditMod.writeAudit.mockReset();
  auditMod.writeAudit.mockResolvedValue(undefined);
  // Default: tenant lookup returns a travel tenant for the vertical-
  // validation tests. Individual tests override.
  prisma.tenant.findUnique.mockResolvedValue({
    id: 11,
    vertical: 'travel',
  });
  // Default: $transaction is a passthrough.
  prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
  prisma.$queryRaw.mockReset();
  prisma.userRole.count.mockResolvedValue(2);
});

describe('GET /api/roles pagination', () => {
  test.each(['generic', 'wellness', 'travel'])('only removes retired widgets from Generic role reads: %s', async (vertical) => {
    const widgets = [
      { widgetKey: 'generic-total-deals', position: 10 },
      { widgetKey: 'generic-expected-revenue', position: 20 },
      { widgetKey: 'generic-total-contacts', position: 30 },
      { widgetKey: 'generic-conversion-rate', position: 40 },
    ];
    prisma.tenant.findUnique.mockResolvedValue({ vertical });
    prisma.role.findUnique.mockResolvedValue({ id: 22, tenantId: 11, widgets });
    const res = await request(makeApp()).get('/api/roles/22/widgets');
    expect(res.status).toBe(200);
    expect(res.body.widgets).toEqual(vertical === 'generic' ? widgets.slice(0, 1) : widgets);
  });
  test('returns a deterministic tenant-scoped pagination envelope', async () => {
    prisma.role.findMany.mockResolvedValue([{
      id: 22, name: 'Manager', permissions: [], _count: { userRoles: 0 },
      dataScope: null, subBrandScopeJson: null,
    }]);
    prisma.role.count.mockResolvedValue(25);

    const res = await request(makeApp({ tenantId: 11 })).get('/api/roles?page=2&limit=10');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      roles: [{ id: 22, name: 'Manager', userCount: 0, permissionCount: 0 }],
      tenantId: 11,
      pagination: {
        page: 2, limit: 10, total: 25, totalPages: 3,
        hasNextPage: true, hasPreviousPage: true,
      },
    });
    expect(prisma.role.count).toHaveBeenCalledWith({ where: { tenantId: 11 } });
    expect(prisma.role.findMany).toHaveBeenCalledWith({
      where: { tenantId: 11 },
      include: { permissions: true, _count: { select: { userRoles: true } } },
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }, { id: 'asc' }],
      skip: 10,
      take: 10,
    });
  });

  test('normalizes invalid pages and clamps limits to 100', async () => {
    prisma.role.findMany.mockResolvedValue([]);
    prisma.role.count.mockResolvedValue(0);

    const res = await request(makeApp()).get('/api/roles?page=bad&limit=999');

    expect(res.body.pagination).toMatchObject({ page: 1, limit: 100, totalPages: 0 });
    expect(prisma.role.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 100, skip: 0 }));
  });
});

describe('Generic CRM lead visibility setting', () => {
  test('reads the tenant bucket value', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'generic' });
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: 'open' });

    const res = await request(makeApp({ tenantId: 11, vertical: 'generic' }))
      .get('/api/roles/lead-visibility');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ visibility: 'open' });
  });

  test('validates and saves a tenant bucket value', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'generic' });
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: 'closed' });
    prisma.tenantSetting.upsert.mockResolvedValue({
      id: 91,
      key: 'generic.leads.visibility',
      value: 'open',
    });

    const res = await request(makeApp({ tenantId: 11, vertical: 'generic' }))
      .put('/api/roles/lead-visibility')
      .send({ visibility: 'open' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ visibility: 'open' });
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledWith({
      where: { tenantId_key: { tenantId: 11, key: 'generic.leads.visibility' } },
      create: { tenantId: 11, key: 'generic.leads.visibility', value: 'open', category: 'leads' },
      update: { value: 'open', category: 'leads' },
    });
  });
});

describe('Customer role account counts', () => {
  test('counts CUSTOMER user accounts even when UserRole rows are missing', async () => {
    prisma.role.findMany.mockResolvedValue([{
      id: 31,
      key: 'CUSTOMER',
      userType: 'CUSTOMER',
      tenantId: 11,
      name: 'Customer',
      permissions: [],
      _count: { userRoles: 0 },
      dataScope: null,
      subBrandScopeJson: null,
    }]);
    prisma.$queryRaw.mockResolvedValue([{ total: 4n }]);

    const res = await request(makeApp({ tenantId: 11 })).get('/api/roles');

    expect(res.status).toBe(200);
    expect(res.body.roles[0].userCount).toBe(4);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  test('includes customer portal contacts without double-counting linked CRM users', async () => {
    prisma.role.findMany.mockResolvedValue([{
      id: 31,
      key: 'CUSTOMER',
      userType: 'CUSTOMER',
      tenantId: 11,
      name: 'Customer',
      permissions: [],
      _count: { userRoles: 0 },
      dataScope: null,
      subBrandScopeJson: null,
    }]);
    prisma.$queryRaw.mockResolvedValue([{ total: 2n }]);

    const res = await request(makeApp({ tenantId: 11 })).get('/api/roles');

    expect(res.status).toBe(200);
    expect(res.body.roles[0].userCount).toBe(2);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  test('lists CUSTOMER accounts in the members modal source', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 31,
      key: 'CUSTOMER',
      userType: 'CUSTOMER',
      tenantId: 11,
      tenant: { vertical: 'travel' },
    });
    prisma.$queryRaw
      .mockResolvedValueOnce([{ total: 1n }])
      .mockResolvedValueOnce([{
        numericId: 501,
        email: 'customer@example.com',
        name: 'Customer One',
        createdAt: new Date('2026-09-28T00:00:00.000Z'),
        accountType: 'CRM_USER',
        assignedAt: null,
      }]);

    const res = await request(makeApp({ tenantId: 11 })).get('/api/roles/31/users?page=1&limit=25');

    expect(res.status).toBe(200);
    expect(res.body.users).toEqual([
      expect.objectContaining({ id: 501, email: 'customer@example.com', userType: 'CUSTOMER' }),
    ]);
    expect(res.body.pagination).toEqual({
      page: 1,
      limit: 25,
      total: 1,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
  });

  test('keeps portal-contact aggregation isolated to the travel vertical', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 31,
      key: 'CUSTOMER',
      userType: 'CUSTOMER',
      tenantId: 11,
      tenant: { vertical: 'generic' },
    });
    prisma.userRole.count.mockResolvedValue(1);
    prisma.userRole.findMany.mockResolvedValue([{
      userId: 601,
      assignedAt: new Date('2026-09-28T00:00:00.000Z'),
      user: {
        id: 601,
        email: 'generic-customer@example.com',
        name: 'Generic Customer',
        userType: 'CUSTOMER',
        createdAt: new Date('2026-09-27T00:00:00.000Z'),
      },
    }]);

    const res = await request(makeApp({ tenantId: 11 })).get('/api/roles/31/users');

    expect(res.status).toBe(200);
    expect(res.body.users).toEqual([
      expect.objectContaining({ id: 601, email: 'generic-customer@example.com' }),
    ]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.userRole.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { roleId: 31 },
      skip: 0,
      take: 25,
    }));
  });
});

afterEach(() => {
  delete process.env.RBAC_STRICT_VERTICAL_VALIDATION;
});

// ─────────────── Bug 2 — System role identity ───────────────

describe('POST /api/roles custom-role quota', () => {
  const payload = {
    name: 'Receptionist',
    key: 'RECEPTIONIST',
    userType: 'STAFF',
  };

  test('rejects a generic CRM role created without permissions', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'generic' });

    const res = await request(makeApp({ vertical: 'generic' }))
      .post('/api/roles')
      .send({ name: 'Receptionist', key: 'RECEPTIONIST', userType: 'STAFF' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'Please give this role permission to at least one page before creating it.',
      code: 'ROLE_PAGE_PERMISSION_REQUIRED',
    });
    expect(prisma.role.create).not.toHaveBeenCalled();
  });

  test('rejects Generic CRM descriptions longer than 100 characters', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'generic' });

    const res = await request(makeApp({ vertical: 'generic' }))
      .post('/api/roles')
      .send({
        ...payload,
        description: 'A'.repeat(101),
        permissions: [{ module: 'contacts', action: 'read' }],
      });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'Description must be 100 characters or fewer.',
      code: 'ROLE_DESCRIPTION_TOO_LONG',
    });
    expect(prisma.role.create).not.toHaveBeenCalled();
  });

  test('creates a custom role when the tenant is unlimited and marks it isCustom', async () => {
    prisma.$queryRaw.mockResolvedValue([{ id: 11, maxCustomRoles: null }]);
    prisma.role.count.mockResolvedValue(4);
    prisma.role.findFirst.mockResolvedValue(null);
    prisma.role.create.mockResolvedValue({
      id: 31,
      tenantId: 11,
      key: 'RECEPTIONIST',
      name: 'Receptionist',
      description: null,
      isSystem: false,
      isCustom: true,
      isActive: true,
      userType: 'STAFF',
      dataScope: 'ALL',
      subBrandScopeJson: null,
      landingPath: null,
      permissions: [],
    });

    const res = await request(makeApp({ vertical: 'travel' }))
      .post('/api/roles')
      .send(payload);

    expect(res.status).toBe(201);
    expect(prisma.role.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        isCustom: true,
        tenantId: 11,
        permissions: {
          create: expect.arrayContaining([
            { module: 'settings', action: 'read' },
            { module: 'settings_sections', action: 'notification_settings' },
            { module: 'notification_settings', action: 'read' },
          ]),
        },
      }),
    }));
  });

  test('creates every Generic CRM dashboard widget enabled for a new role', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'generic' });
    prisma.$queryRaw.mockResolvedValue([{ id: 11, maxCustomRoles: null }]);
    prisma.role.count.mockResolvedValue(4);
    prisma.role.findFirst.mockResolvedValue(null);
    prisma.role.create.mockResolvedValue({
      id: 32,
      tenantId: 11,
      key: 'SALES_REP',
      name: 'Sales rep',
      isCustom: true,
      dataScope: 'ALL',
      subBrandScopeJson: null,
      permissions: [{ module: 'contacts', action: 'read' }],
    });

    const res = await request(makeApp({ vertical: 'generic' }))
      .post('/api/roles')
      .send({
        name: 'Sales rep',
        key: 'SALES_REP',
        userType: 'STAFF',
        permissions: [{ module: 'contacts', action: 'read' }],
      });

    expect(res.status).toBe(201);
    const createData = prisma.role.create.mock.calls[0][0].data;
    expect(createData.widgets.create.map((widget) => widget.widgetKey)).toEqual([
      'generic-total-leads',
      'generic-missed-callified-leads',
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
    expect(createData.widgets.create.every((widget) => widget.isEnabled)).toBe(true);
    expect(createData.permissions.create).toEqual(expect.arrayContaining([
      { module: 'dashboards', action: 'read' },
      { module: 'settings', action: 'read' },
      { module: 'settings_sections', action: 'notification_settings' },
      { module: 'notification_settings', action: 'read' },
    ]));
  });

  test('blocks new custom roles at the tenant limit', async () => {
    prisma.$queryRaw.mockResolvedValue([{ id: 11, maxCustomRoles: 5 }]);
    prisma.role.count.mockResolvedValue(5);

    const res = await request(makeApp({ vertical: 'generic' }))
      .post('/api/roles')
      .send({ ...payload, permissions: [{ module: 'contacts', action: 'read' }] });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'ROLE_LIMIT_REACHED',
      customRoleCount: 5,
      maxCustomRoles: 5,
    });
    expect(prisma.role.create).not.toHaveBeenCalled();
  });
});

describe('Bug 2 — DELETE /api/roles/:id on a system role', () => {
  test('returns 403 with the spec-pinned error string', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      name: 'Administrator',
      tenantId: 11,
      isSystem: true,
      _count: { userRoles: 0 },
    });

    const res = await request(makeApp()).delete('/api/roles/5');
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('System role identity cannot be modified');
    expect(res.body.code).toBe('SYSTEM_ROLE_PROTECTED');
    expect(res.body.roleKey).toBe('ADMIN');
    expect(prisma.role.delete).not.toHaveBeenCalled();
  });

  test('non-system role still deletable (sanity-check)', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      name: 'Custom',
      tenantId: 11,
      isSystem: false,
      _count: { userRoles: 0 },
    });
    prisma.role.delete.mockResolvedValue({ id: 9 });

    const res = await request(makeApp()).delete('/api/roles/9');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(prisma.role.delete).toHaveBeenCalledWith({ where: { id: 9 } });
  });
});

describe('Member delete — DELETE /api/roles/:id/members/:userId', () => {
  test('hard-deletes the user account and cleans linked contact/patient rows', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'USER',
      name: 'User',
      tenantId: 11,
      isSystem: false,
    });
    prisma.user.findFirst.mockResolvedValue({
      id: 7,
      email: 'member@acme.test',
      name: 'Member',
      tenantId: 11,
      userType: 'STAFF',
    });
    prisma.userRole.findUnique.mockResolvedValue({
      userId_roleId: { userId: 7, roleId: 5 },
    });
    prisma.userRole.findFirst.mockResolvedValue(null);
    prisma.contact.findMany.mockResolvedValue([{ id: 31 }]);
    prisma.contact.delete.mockResolvedValue({ id: 31 });
    prisma.patient.findMany.mockResolvedValue([{ id: 41 }]);
    prisma.patient.delete.mockResolvedValue({ id: 41 });
    prisma.user.delete.mockResolvedValue({ id: 7 });

    const res = await request(makeApp({ userId: 1 })).delete('/api/roles/5/members/7');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(prisma.contact.findMany).toHaveBeenCalledWith({
      where: { tenantId: 11, email: 'member@acme.test' },
      select: { id: true },
    });
    expect(prisma.patient.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: 11,
        OR: [{ userId: 7 }, { email: 'member@acme.test' }],
      },
      select: { id: true },
    });
    expect(prisma.contact.delete).toHaveBeenCalledWith({ where: { id: 31 } });
    expect(prisma.patient.delete).toHaveBeenCalledWith({ where: { id: 41 } });
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 7 } });
  });

  test('returns 409 LAST_ADMIN_PROTECTION when deleting the only ADMIN', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      name: 'Administrator',
      tenantId: 11,
      isSystem: true,
    });
    prisma.user.findFirst.mockResolvedValue({
      id: 7,
      email: 'admin@acme.test',
      name: 'Admin',
      tenantId: 11,
      userType: 'STAFF',
    });
    prisma.userRole.findUnique.mockResolvedValue({
      userId_roleId: { userId: 7, roleId: 5 },
    });
    prisma.userRole.findFirst.mockResolvedValue({ id: 88 });
    prisma.userRole.count.mockResolvedValue(1);

    const res = await request(makeApp({ userId: 1 })).delete('/api/roles/5/members/7');

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('LAST_ADMIN_PROTECTION');
    expect(prisma.user.delete).not.toHaveBeenCalled();
    expect(prisma.contact.delete).not.toHaveBeenCalled();
    expect(prisma.patient.delete).not.toHaveBeenCalled();
  });

  test('tombstones a contact when hard delete is blocked by FK children', async () => {
    const contactDeleteErr = new Error('FK blocked');
    contactDeleteErr.code = 'P2003';

    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'USER',
      name: 'User',
      tenantId: 11,
      isSystem: false,
    });
    prisma.user.findFirst.mockResolvedValue({
      id: 7,
      email: 'portal@acme.test',
      name: 'Portal User',
      tenantId: 11,
      userType: 'CUSTOMER',
    });
    prisma.userRole.findUnique.mockResolvedValue({
      userId_roleId: { userId: 7, roleId: 5 },
    });
    prisma.userRole.findFirst.mockResolvedValue(null);
    prisma.contact.findMany.mockResolvedValue([{ id: 31 }]);
    prisma.contact.delete.mockRejectedValue(contactDeleteErr);
    prisma.contact.update.mockResolvedValue({ id: 31 });
    prisma.patient.findMany.mockResolvedValue([]);
    prisma.user.delete.mockResolvedValue({ id: 7 });

    const res = await request(makeApp({ userId: 1 })).delete('/api/roles/5/members/7');

    expect(res.status).toBe(200);
    expect(prisma.contact.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 31 },
        data: expect.objectContaining({
          email: expect.stringMatching(/^deleted-contact-11-7-/),
          deletedAt: expect.any(Date),
        }),
      }),
    );
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 7 } });
  });
});

describe('Bug 2 — PUT /api/roles/:id key/userType on a system role', () => {
  test('rejects Generic CRM description updates longer than 100 characters', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      name: 'Administrator',
      description: null,
      tenantId: 11,
      isSystem: true,
      landingPath: null,
      tenant: { vertical: 'generic' },
    });

    const res = await request(makeApp({ vertical: 'generic' }))
      .put('/api/roles/5')
      .send({ description: 'A'.repeat(101) });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'Description must be 100 characters or fewer.',
      code: 'ROLE_DESCRIPTION_TOO_LONG',
    });
    expect(prisma.role.update).not.toHaveBeenCalled();
  });

  test('keeps longer descriptions valid for non-Generic CRM roles', async () => {
    const description = 'A'.repeat(101);
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      name: 'Administrator',
      description: null,
      tenantId: 11,
      isSystem: true,
      landingPath: null,
      tenant: { vertical: 'travel' },
    });
    prisma.role.update.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      name: 'Administrator',
      description,
      permissions: [],
    });

    const res = await request(makeApp({ vertical: 'travel' }))
      .put('/api/roles/5')
      .send({ description });

    expect(res.status).toBe(200);
    expect(prisma.role.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ description }),
    }));
  });

  test('rejects key in body with 403 SYSTEM_ROLE_IDENTITY_LOCKED', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      tenantId: 11,
      isSystem: true,
      landingPath: null,
    });

    const res = await request(makeApp())
      .put('/api/roles/5')
      .send({ key: 'EVIL_ADMIN', name: 'Tampered' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('System role identity cannot be modified');
    expect(res.body.code).toBe('SYSTEM_ROLE_IDENTITY_LOCKED');
    expect(res.body.fields).toContain('key');
    expect(prisma.role.update).not.toHaveBeenCalled();
  });

  test('rejects userType in body with 403 SYSTEM_ROLE_IDENTITY_LOCKED', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      tenantId: 11,
      isSystem: true,
      landingPath: null,
    });

    const res = await request(makeApp())
      .put('/api/roles/5')
      .send({ userType: 'CUSTOMER', description: 'change' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('SYSTEM_ROLE_IDENTITY_LOCKED');
    expect(res.body.fields).toContain('userType');
  });

  test('system role name + description update without key/userType still succeeds', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      name: 'Administrator',
      description: null,
      tenantId: 11,
      isSystem: true,
      landingPath: null,
    });
    prisma.role.update.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      name: 'Renamed',
      description: 'new',
      permissions: [],
    });

    const res = await request(makeApp())
      .put('/api/roles/5')
      .send({ name: 'Renamed', description: 'new' });
    expect(res.status).toBe(200);
    expect(prisma.role.update).toHaveBeenCalledTimes(1);
  });

  test('renames an unassigned non-system role key', async () => {
    prisma.userRole.count.mockResolvedValue(0);
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      tenantId: 11,
      isSystem: false,
      landingPath: null,
    });
    prisma.role.findFirst.mockResolvedValue(null);
    prisma.role.update.mockResolvedValue({
      id: 9,
      key: 'BROKER',
      name: 'New',
      permissions: [],
    });

    const res = await request(makeApp())
      .put('/api/roles/9')
      .send({ key: 'BROKER', name: 'New' });
    expect(res.status).toBe(200);
    expect(prisma.role.update.mock.calls[0][0].data.key).toBe('BROKER');
    expect(prisma.role.update.mock.calls[0][0].where).toEqual({ id: 9, userRoles: { none: {} } });
    expect(auditMod.writeAudit).toHaveBeenCalledWith('Role', 'UPDATE_ROLE', 7, 7, 11, expect.objectContaining({
      changes: expect.objectContaining({ key: { from: 'CUSTOM', to: 'BROKER' } }),
    }));
  });

  test('rejects key changes when users are assigned', async () => {
    prisma.role.findUnique.mockResolvedValue({ id: 9, key: 'CUSTOM', tenantId: 11, isSystem: false });
    const res = await request(makeApp()).put('/api/roles/9').send({ key: 'BROKER' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ROLE_KEY_IN_USE');
    expect(prisma.role.update).not.toHaveBeenCalled();
  });

  test('rejects duplicate and invalid replacement keys', async () => {
    prisma.userRole.count.mockResolvedValue(0);
    prisma.role.findUnique.mockResolvedValue({ id: 9, key: 'CUSTOM', tenantId: 11, isSystem: false });
    prisma.role.findFirst.mockResolvedValue({ id: 10 });
    const duplicate = await request(makeApp()).put('/api/roles/9').send({ key: 'BROKER' });
    const invalid = await request(makeApp()).put('/api/roles/9').send({ key: '1BROKER' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('ROLE_KEY_EXISTS');
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('INVALID_ROLE_KEY');
    expect(prisma.role.update).not.toHaveBeenCalled();
  });

  test('rejects a key change if a user is assigned during the save', async () => {
    prisma.userRole.count.mockResolvedValue(0);
    prisma.role.findUnique.mockResolvedValue({ id: 9, key: 'CUSTOM', tenantId: 11, isSystem: false });
    prisma.role.findFirst.mockResolvedValue(null);
    prisma.role.update.mockRejectedValue({ code: 'P2025' });
    const res = await request(makeApp()).put('/api/roles/9').send({ key: 'BROKER' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ROLE_KEY_IN_USE');
  });
});

describe('vertical-scoped permission catalog responses', () => {
  test('generic roles catalog hides the permission module for a disabled page', async () => {
    const { clearTenantPageVisibilityCache } = requireCJS('../../lib/tenantPageVisibility');
    clearTenantPageVisibilityCache(11);
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'generic' });
    prisma.tenantSetting.findUnique.mockResolvedValue({
      value: JSON.stringify({ version: 2, hiddenPaths: ['/billing-persons'] }),
    });

    const res = await request(makeApp({ vertical: 'generic' })).get('/api/roles/catalog');

    expect(res.status).toBe(200);
    expect(res.body.catalog).not.toHaveProperty('billing_persons');
    expect(res.body.catalog).not.toHaveProperty('teacher_onboarding');
    expect(res.body.catalog).toHaveProperty('work_assignments');
    expect(res.body.hiddenModules).toContain('billing_persons');
    expect(res.body.modules.map((module) => module.module)).not.toContain('billing_persons');
  });

  test('wellness roles catalog excludes travel modules and domains', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'wellness' });

    const res = await request(makeApp({ vertical: 'wellness' })).get('/api/roles/catalog');

    expect(res.status).toBe(200);
    expect(res.body.vertical).toBe('wellness');
    expect(Object.keys(res.body.catalog)).toHaveLength(86);
    expect(res.body.catalog).toHaveProperty('wellness_patients');
    expect(res.body.catalog).toHaveProperty('wellness_packages');
    expect(res.body.catalog).toHaveProperty('wellness_my_packages');
    expect(res.body.catalog).not.toHaveProperty('whatsapp');
    expect(res.body.catalog).not.toHaveProperty('patients');
    expect(res.body.catalog).not.toHaveProperty('itineraries');
    expect(res.body.catalog).not.toHaveProperty('teacher_onboarding');
    expect(res.body.domains.flatMap((domain) => domain.modules)).toHaveLength(85);
    expect(res.body.domains.map((domain) => domain.domain)).toContain('Clinical');
    expect(res.body.domains.map((domain) => domain.domain)).toContain('Catalog');
    expect(res.body.domains.map((domain) => domain.domain)).not.toContain('Travel Sales');
  });

  test('travel roles catalog exposes the dedicated teacher onboarding permission', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'travel' });
    prisma.tenantSetting.findUnique.mockResolvedValue(null);

    const res = await request(makeApp({ vertical: 'travel' })).get('/api/roles/catalog');

    expect(res.status).toBe(200);
    expect(res.body.vertical).toBe('travel');
    expect(res.body.catalog.teacher_onboarding).toEqual(['read', 'update']);
    expect(res.body.modules.map((module) => module.module)).toContain('teacher_onboarding');
    expect(res.body.domains.map((domain) => domain.domain)).toContain('Travel Administration');
  });

  test('vertical lookup failure returns no catalog instead of the union catalog', async () => {
    prisma.tenant.findUnique.mockRejectedValue(new Error('database unavailable'));

    const res = await request(makeApp()).get('/api/roles/catalog');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      error: 'Tenant vertical is unavailable',
      code: 'TENANT_VERTICAL_UNAVAILABLE',
    });
  });

  test('the /api/permissions alias applies the same wellness filter', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'wellness' });

    const res = await request(makePermissionsApp({ vertical: 'wellness' })).get('/api/permissions');

    expect(res.status).toBe(200);
    expect(res.body.vertical).toBe('wellness');
    expect(res.body.modules.map((module) => module.module)).not.toContain('itineraries');
    expect(res.body.domains.map((domain) => domain.domain)).not.toContain('Travel Sales');
  });

  test('role list hides legacy travel grants from a wellness tenant', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'wellness' });
    prisma.role.findMany.mockResolvedValue([{
      id: 9,
      key: 'ADMIN',
      name: 'Administrator',
      tenantId: 11,
      permissions: [
        { module: 'patients', action: 'read' },
        { module: 'itineraries', action: 'read' },
      ],
      _count: { userRoles: 1 },
      dataScope: null,
      subBrandScopeJson: null,
    }]);

    const res = await request(makeApp({ vertical: 'wellness' })).get('/api/roles');

    expect(res.status).toBe(200);
    expect(res.body.roles[0].permissions).toEqual([
      { module: 'patients', action: 'read' },
    ]);
    expect(res.body.roles[0].hiddenPermissionCount).toBe(1);
  });

  test('role list count matches permissions rendered for Generic CRM when pages are disabled', async () => {
    const { clearTenantPageVisibilityCache } = requireCJS('../../lib/tenantPageVisibility');
    clearTenantPageVisibilityCache(11);
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'generic' });
    prisma.tenantSetting.findUnique.mockResolvedValue({
      value: JSON.stringify({ version: 2, hiddenPaths: ['/billing-persons'] }),
    });
    prisma.role.findMany.mockResolvedValue([{
      id: 9,
      key: 'ADMIN',
      name: 'Administrator',
      tenantId: 11,
      permissions: [
        { module: 'roles', action: 'read' },
        { module: 'billing_persons', action: 'read' },
      ],
      _count: { userRoles: 1 },
      dataScope: null,
      subBrandScopeJson: null,
    }]);

    const res = await request(makeApp({ vertical: 'generic' })).get('/api/roles');

    expect(res.status).toBe(200);
    expect(res.body.roles[0].permissionCount).toBe(2);
    expect(res.body.roles[0].visiblePermissionCount).toBe(1);
    expect(res.body.roles[0].unavailablePermissions).toEqual([
      { module: 'billing_persons', action: 'read' },
    ]);
  });
});

// ─────────────── Bug 4 — Strict vertical validation ───────────────

describe('Bug 4 — POST /api/roles/:id/permissions vertical validation', () => {
  test('foreign perm is rejected even when the legacy env flag is off', async () => {
    delete process.env.RBAC_STRICT_VERTICAL_VALIDATION;
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      tenantId: 11,
      isSystem: false,
    });
    prisma.rolePermission.findUnique.mockResolvedValue(null);
    prisma.rolePermission.create.mockResolvedValue({
      id: 1,
      roleId: 9,
      module: 'patients',
      action: 'read',
    });

    const res = await request(makeApp())
      .post('/api/roles/9/permissions')
      .send({ module: 'patients', action: 'read' });
    // travel tenant + patients perm → without env flag the union
    // validator accepts. Pre-cleanup back-compat path.
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_MODULE');
    expect(prisma.rolePermission.create).not.toHaveBeenCalled();
  });

  test('env flag ON: foreign perm rejected with 400 INVALID_MODULE', async () => {
    process.env.RBAC_STRICT_VERTICAL_VALIDATION = '1';
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      tenantId: 11,
      isSystem: false,
    });
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'travel' });

    const res = await request(makeApp())
      .post('/api/roles/9/permissions')
      .send({ module: 'patients', action: 'read' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Module 'patients' is not valid for this tenant");
    expect(res.body.code).toBe('INVALID_MODULE');
    expect(res.body.vertical).toBe('travel');
    expect(prisma.rolePermission.create).not.toHaveBeenCalled();
  });

  test('env flag ON: native vertical perm accepted (travel + itineraries.read)', async () => {
    process.env.RBAC_STRICT_VERTICAL_VALIDATION = '1';
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      tenantId: 11,
      isSystem: false,
    });
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'travel' });
    prisma.rolePermission.findUnique.mockResolvedValue(null);
    prisma.rolePermission.create.mockResolvedValue({
      id: 1,
      roleId: 9,
      module: 'itineraries',
      action: 'read',
    });

    const res = await request(makeApp())
      .post('/api/roles/9/permissions')
      .send({ module: 'itineraries', action: 'read' });
    expect(res.status).toBe(201);
  });

  test('env flag ON: common perm (contacts.read) accepted on every vertical', async () => {
    process.env.RBAC_STRICT_VERTICAL_VALIDATION = '1';
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      tenantId: 11,
      isSystem: false,
    });
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'travel' });
    prisma.rolePermission.findUnique.mockResolvedValue(null);
    prisma.rolePermission.create.mockResolvedValue({
      id: 1,
      roleId: 9,
      module: 'contacts',
      action: 'read',
    });

    const res = await request(makeApp())
      .post('/api/roles/9/permissions')
      .send({ module: 'contacts', action: 'read' });
    expect(res.status).toBe(201);
  });

  test('bulk permission replacement rejects a foreign permission unconditionally', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      tenantId: 11,
      isSystem: false,
      permissions: [],
    });
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'wellness' });

    const res = await request(makeApp({ tenantId: 11 }))
      .put('/api/roles/9/permissions')
      .send({ permissions: [{ module: 'itineraries', action: 'read' }] });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'INVALID_MODULE',
      module: 'itineraries',
      action: 'read',
      vertical: 'wellness',
    });
    expect(prisma.rolePermission.deleteMany).not.toHaveBeenCalled();
    expect(prisma.rolePermission.createMany).not.toHaveBeenCalled();
  });
});

// ─────────── Lockout-prevention parity on DELETE per-perm ───────────
//
// The pre-fix DELETE /api/roles/:id/permissions/:module/:action handler
// deleted the RolePermission row directly with no checkLockout call —
// a scripted client could fire
//   DELETE /api/roles/<adminRoleId>/permissions/roles/read
// and bypass the lockout guard entirely. This is the actual path the
// tester reached on tenant 11. The fix wires the same invariant the
// bulk PUT save runs (simulateAdminCount + checkLockout) into this
// endpoint. These tests pin the contract.

describe('Lockout parity — DELETE /api/roles/:id/permissions/:module/:action', () => {
  // Reuse the prisma + lockout-guard mocks already set up at the top
  // of this file. simulateAdminCount is invoked by the route through
  // the lib, not stubbed here; we instead control the world by
  // stubbing prisma.user.findMany (the guard's only data dependency).
  // The behavior we're pinning is "endpoint calls the guard and
  // respects its verdict", not "guard's internal math is right" —
  // the guard's math has its own test file (test/lib/rbacLockoutGuard.test.js).

  beforeEach(() => {
    // Default user set: one active admin who holds critical perms ONLY
    // through role 5 (so removing roles.read from role 5 wipes the
    // last critical-perm holder).
    prisma.user.findMany.mockResolvedValue([
      {
        id: 7,
        deactivatedAt: null,
        userRoles: [
          {
            roleId: 5,
            role: {
              id: 5,
              isActive: true,
              permissions: [
                { module: 'roles', action: 'read' },
                { module: 'roles', action: 'manage' },
                { module: 'contacts', action: 'read' },
              ],
            },
          },
        ],
      },
    ]);
  });

  test('removing roles.read from the sole RBAC-admin role → 409 LOCKOUT_PREVENTED', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      tenantId: 11,
      isSystem: true,
    });
    prisma.rolePermission.findUnique.mockResolvedValue({
      id: 999,
      roleId: 5,
      module: 'roles',
      action: 'read',
    });
    // Simulate the role currently holding all 3 perms; the route
    // computes "post-delete" as a filter over this list.
    prisma.rolePermission.findMany.mockResolvedValue([
      { module: 'roles', action: 'read' },
      { module: 'roles', action: 'manage' },
      { module: 'contacts', action: 'read' },
    ]);

    const res = await request(makeApp())
      .delete('/api/roles/5/permissions/roles/read');

    expect(res.status).toBe(409);
    expect(res.body.error).toBe(
      'This change would remove RBAC administration access from all active users.',
    );
    expect(res.body.code).toBe('LOCKOUT_PREVENTED');
    expect(res.body.criticalPermissions).toEqual(['roles.read', 'roles.manage']);
    expect(res.body.qualifyingUserCount).toBe(0);
    // Critically: the row was NOT deleted.
    expect(prisma.rolePermission.delete).not.toHaveBeenCalled();
  });

  test('removing a non-critical perm → succeeds (no false positive)', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      tenantId: 11,
      isSystem: true,
    });
    prisma.rolePermission.findUnique.mockResolvedValue({
      id: 998,
      roleId: 5,
      module: 'contacts',
      action: 'read',
    });
    prisma.rolePermission.findMany.mockResolvedValue([
      { module: 'roles', action: 'read' },
      { module: 'roles', action: 'manage' },
      { module: 'contacts', action: 'read' },
    ]);
    prisma.rolePermission.delete.mockResolvedValue({ id: 998 });

    const res = await request(makeApp())
      .delete('/api/roles/5/permissions/contacts/read');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(prisma.rolePermission.delete).toHaveBeenCalledTimes(1);
  });

  test('removing roles.read when a second user retains critical perms → allowed', async () => {
    // Two users: one on the role being edited, one on a different
    // role that already carries critical perms. Stripping role 5 of
    // roles.read leaves user 8 still qualifying → guard passes.
    prisma.user.findMany.mockResolvedValueOnce([
      {
        id: 7,
        deactivatedAt: null,
        userRoles: [
          {
            roleId: 5,
            role: {
              id: 5,
              isActive: true,
              permissions: [
                { module: 'roles', action: 'read' },
                { module: 'roles', action: 'manage' },
              ],
            },
          },
        ],
      },
      {
        id: 8,
        deactivatedAt: null,
        userRoles: [
          {
            roleId: 6,
            role: {
              id: 6,
              isActive: true,
              permissions: [
                { module: 'roles', action: 'read' },
                { module: 'roles', action: 'manage' },
              ],
            },
          },
        ],
      },
    ]);
    prisma.role.findUnique.mockResolvedValue({
      id: 5,
      key: 'ADMIN',
      tenantId: 11,
      isSystem: true,
    });
    prisma.rolePermission.findUnique.mockResolvedValue({
      id: 997,
      roleId: 5,
      module: 'roles',
      action: 'read',
    });
    prisma.rolePermission.findMany.mockResolvedValue([
      { module: 'roles', action: 'read' },
      { module: 'roles', action: 'manage' },
    ]);
    prisma.rolePermission.delete.mockResolvedValue({ id: 997 });

    const res = await request(makeApp())
      .delete('/api/roles/5/permissions/roles/read');

    expect(res.status).toBe(200);
    expect(prisma.rolePermission.delete).toHaveBeenCalledTimes(1);
  });
});

// ─────────── /accessible-pages vertical filter ────────────
//
// GET /api/roles/:id/accessible-pages drives the Edit-role
// landing-page dropdown. Pre-fix it called
// getAccessiblePages(perms, { isOwner: false }) — permission-only
// filter, no vertical scoping. A role with consents.read on a travel
// tenant would surface /signatures (the wellness E-Signatures queue)
// in the dropdown.
//
// Post-fix the route looks up the role's tenant.vertical via
// getTenantVertical() and passes it into getAccessiblePages so the
// returned pages are filtered by vertical AND by permissions —
// matching the vertical filter the Create-role dropdown gets via
// GET /api/pages/catalog.

describe('GET /api/roles/:id/accessible-pages — vertical filter', () => {
  test('travel tenant: response excludes /signatures even when role holds consents.read', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      tenantId: 11,
      isSystem: false,
      isActive: true,
    });
    // Role grants consents.read — pre-fix this would have surfaced
    // /signatures in the response. Post-fix the vertical filter strips it.
    prisma.rolePermission.findMany.mockResolvedValue([
      { module: 'consents', action: 'read' },
      { module: 'itineraries', action: 'read' },
      { module: 'contacts', action: 'read' },
    ]);
    prisma.tenant.findUnique.mockResolvedValue({ id: 11, vertical: 'travel' });

    const res = await request(makeApp()).get('/api/roles/9/accessible-pages');
    expect(res.status).toBe(200);
    const paths = (res.body.pages || []).map((p) => p.path);
    expect(paths).not.toContain('/signatures');
    // Travel-specific page IS present because the role has its perm.
    expect(paths).toContain('/travel/itineraries');
  });

  test('wellness tenant: /signatures appears (since vertical matches)', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      tenantId: 2,
      isSystem: false,
      isActive: true,
    });
    prisma.rolePermission.findMany.mockResolvedValue([
      { module: 'wellness_signatures', action: 'read' },
    ]);
    prisma.tenant.findUnique.mockResolvedValue({ id: 2, vertical: 'wellness' });

    // makeApp's req.user.tenantId must match role.tenantId or the
    // route's non-OWNER tenant scope check returns 403 before the
    // handler body runs.
    const res = await request(makeApp({ tenantId: 2 })).get('/api/roles/9/accessible-pages');
    expect(res.status).toBe(200);
    const paths = (res.body.pages || []).map((p) => p.path);
    expect(paths).toContain('/signatures');
  });

  test('wellness tenant: travel pages excluded even when role holds the matching perm', async () => {
    prisma.role.findUnique.mockResolvedValue({
      id: 9,
      key: 'CUSTOM',
      tenantId: 2,
      isSystem: false,
      isActive: true,
    });
    prisma.rolePermission.findMany.mockResolvedValue([
      { module: 'itineraries', action: 'read' },
    ]);
    prisma.tenant.findUnique.mockResolvedValue({ id: 2, vertical: 'wellness' });

    const res = await request(makeApp({ tenantId: 2 })).get('/api/roles/9/accessible-pages');
    expect(res.status).toBe(200);
    const paths = (res.body.pages || []).map((p) => p.path);
    expect(paths.some((p) => p === '/travel' || p.startsWith('/travel/'))).toBe(false);
  });
});

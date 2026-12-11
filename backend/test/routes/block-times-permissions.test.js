import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const prisma = requireCJS('../../lib/prisma');

prisma.blockTime = {
  findMany: vi.fn(),
  create: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
};
prisma.user = { ...(prisma.user || {}), findFirst: vi.fn() };

const authModule = requireCJS('../../middleware/auth');
authModule.verifyToken = (_req, _res, next) => next();

const permissionModule = requireCJS('../../middleware/requirePermission');
const tenantVerticalModule = requireCJS('../../lib/tenantVertical');
const originalGetUserPermissions = permissionModule.getUserPermissions;
const originalResolveTenantVerticalDetailed = tenantVerticalModule.resolveTenantVerticalDetailed;
tenantVerticalModule.resolveTenantVerticalDetailed = vi.fn().mockResolvedValue({
  vertical: 'wellness',
  lookupFailed: false,
  error: null,
});
permissionModule.getUserPermissions = vi.fn().mockResolvedValue(new Set(['calendar.write']));

const router = requireCJS('../../routes/block-times');

function makeApp() {
  const express = requireCJS('express');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = {
      userId: 42,
      tenantId: 9,
      role: 'USER',
      userType: 'STAFF',
      wellnessRole: 'custom_staff',
    };
    next();
  });
  app.use('/api/block-times', router);
  return app;
}

beforeEach(() => {
  tenantVerticalModule.resolveTenantVerticalDetailed.mockResolvedValue({
    vertical: 'wellness',
    lookupFailed: false,
    error: null,
  });
  permissionModule.getUserPermissions.mockResolvedValue(new Set(['calendar.write']));
  for (const fn of Object.values(prisma.blockTime)) fn.mockReset();
  prisma.user.findFirst.mockReset();
});

afterAll(() => {
  permissionModule.getUserPermissions = originalGetUserPermissions;
  tenantVerticalModule.resolveTenantVerticalDetailed = originalResolveTenantVerticalDetailed;
});

describe('block-times write authorization', () => {
  test.each([
    ['POST', '/', { targetUserId: 14, startAt: '2026-12-11T10:00:00Z', endAt: '2026-12-11T11:00:00Z', reason: 'Clinic closure' }],
    ['PATCH', '/23', { reason: 'Updated closure' }],
    ['DELETE', '/23', undefined],
  ])('allows a custom Wellness staff role with calendar.write on %s %s', async (method, path, body) => {
    prisma.user.findFirst.mockResolvedValue({ id: 14, tenantId: 9 });
    prisma.blockTime.findFirst.mockResolvedValue({ id: 23, tenantId: 9 });
    prisma.blockTime.create.mockResolvedValue({ id: 23, tenantId: 9 });
    prisma.blockTime.update.mockResolvedValue({ id: 23, tenantId: 9, reason: body?.reason });
    prisma.blockTime.delete.mockResolvedValue({ id: 23 });

    let req = requireCJS('supertest')(makeApp());
    req = req[method.toLowerCase()](`/api/block-times${path}`);
    if (body) req = req.send(body);
    const res = await req;

    expect(res.status).toBe(method === 'POST' ? 201 : 200);
    expect(permissionModule.getUserPermissions).toHaveBeenCalledWith(9, 42, 'wellness');
    if (method === 'POST') expect(prisma.blockTime.create).toHaveBeenCalledOnce();
    if (method === 'PATCH') expect(prisma.blockTime.update).toHaveBeenCalledOnce();
    if (method === 'DELETE') expect(prisma.blockTime.delete).toHaveBeenCalledOnce();
  });

  test.each([
    ['POST', '/', { targetUserId: 14, startAt: '2026-12-11T10:00:00Z', endAt: '2026-12-11T11:00:00Z', reason: 'Clinic closure' }],
    ['PATCH', '/23', { reason: 'Updated closure' }],
    ['DELETE', '/23', undefined],
  ])('denies a custom Wellness staff role without calendar.write on %s %s', async (method, path, body) => {
    permissionModule.getUserPermissions.mockResolvedValue(new Set());

    let req = requireCJS('supertest')(makeApp());
    req = req[method.toLowerCase()](`/api/block-times${path}`);
    if (body) req = req.send(body);
    const res = await req;

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
    expect(prisma.blockTime.create).not.toHaveBeenCalled();
    expect(prisma.blockTime.update).not.toHaveBeenCalled();
    expect(prisma.blockTime.delete).not.toHaveBeenCalled();
  });
});

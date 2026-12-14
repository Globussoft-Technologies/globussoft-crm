import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const prisma = requireCJS('../../lib/prisma');
prisma.whatsAppConfig = { ...(prisma.whatsAppConfig || {}), findFirst: vi.fn() };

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
permissionModule.getUserPermissions = vi.fn().mockResolvedValue(new Set(['settings.manage']));

const router = requireCJS('../../routes/whatsapp_onboard');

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
  app.use('/api/whatsapp/onboard', router);
  return app;
}

beforeEach(() => {
  tenantVerticalModule.resolveTenantVerticalDetailed.mockResolvedValue({
    vertical: 'wellness',
    lookupFailed: false,
    error: null,
  });
  permissionModule.getUserPermissions.mockResolvedValue(new Set(['settings.manage']));
  prisma.whatsAppConfig.findFirst.mockReset().mockResolvedValue(null);
});

afterAll(() => {
  permissionModule.getUserPermissions = originalGetUserPermissions;
  tenantVerticalModule.resolveTenantVerticalDetailed = originalResolveTenantVerticalDetailed;
});

describe('WhatsApp onboarding settings authorization', () => {
  test('allows custom Wellness staff with settings.manage to read the masked config route', async () => {
    const request = requireCJS('supertest');
    const res = await request(makeApp()).get('/api/whatsapp/onboard/config');

    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(prisma.whatsAppConfig.findFirst).toHaveBeenCalledWith({
      where: { tenantId: 9, provider: 'meta_cloud' },
    });
  });

  test('denies custom Wellness staff without settings.manage before reading config', async () => {
    permissionModule.getUserPermissions.mockResolvedValue(new Set());
    const request = requireCJS('supertest');
    const res = await request(makeApp()).get('/api/whatsapp/onboard/config');

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
    expect(prisma.whatsAppConfig.findFirst).not.toHaveBeenCalled();
  });
});

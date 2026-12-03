import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createRequire } from 'node:module';
import prisma from '../../lib/prisma.js';

const requireCJS = createRequire(import.meta.url);
const { JWT_SECRET } = requireCJS('../../config/secrets');
const permissionModule = requireCJS('../../middleware/requirePermission');
const realGetUserPermissions = permissionModule.getUserPermissions;

prisma.tenantSetting = prisma.tenantSetting || {};
prisma.tenantSetting.findUnique = vi.fn();

const router = requireCJS('../../routes/wellness_whatsapp_automations');

function bearer({
  tenantId = 7,
  role = 'USER',
  wellnessRole = 'doctor',
  vertical = 'wellness',
} = {}) {
  const token = jwt.sign({
    userId: 41,
    tenantId,
    role,
    wellnessRole,
    vertical,
    userType: 'STAFF',
    isOwner: false,
  }, JWT_SECRET);
  return `Bearer ${token}`;
}

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/wellness', router);
  return app;
}

beforeEach(() => {
  prisma.tenantSetting.findUnique.mockReset();
  prisma.tenantSetting.findUnique.mockResolvedValue(null);
});

afterEach(() => {
  permissionModule.getUserPermissions = realGetUserPermissions;
});

describe('Wellness WhatsApp automation authorization', () => {
  test('a doctor stays forbidden even when the seeded role grants whatsapp.read', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['whatsapp.read']));

    const res = await request(makeApp())
      .get('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer());

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
  });

  test('a generic-tenant admin is rejected before the settings handler', async () => {
    const res = await request(makeApp())
      .get('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer({
        tenantId: 1,
        role: 'ADMIN',
        wellnessRole: null,
        vertical: 'generic',
      }));

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_TENANT_REQUIRED');
    expect(prisma.tenantSetting.findUnique).not.toHaveBeenCalled();
  });

  test('a telecaller cannot update settings through whatsapp.write', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['whatsapp.write']));

    const res = await request(makeApp())
      .put('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer({ wellnessRole: 'telecaller' }))
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
    expect(prisma.tenantSetting.findUnique).not.toHaveBeenCalled();
  });

  test('a non-denied custom role can read settings through whatsapp.read', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['whatsapp.read']));

    const res = await request(makeApp())
      .get('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer({ wellnessRole: 'automation_operator' }));

    expect(res.status).toBe(200);
    expect(res.body.settings).toBeTruthy();
  });
});

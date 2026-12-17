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
prisma.tenantSetting.upsert = vi.fn().mockResolvedValue({ updatedAt: new Date('2026-01-01T00:00:00.000Z') });
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'wellness' });
prisma.whatsAppConfig = prisma.whatsAppConfig || {};
prisma.whatsAppConfig.findFirst = vi.fn().mockResolvedValue(null);
prisma.whatsAppTemplate = prisma.whatsAppTemplate || {};
prisma.whatsAppTemplate.findMany = vi.fn().mockResolvedValue([]);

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
  prisma.tenant.findUnique.mockReset().mockImplementation(async ({ where }) => ({
    vertical: where.id === 1 ? 'generic' : 'wellness',
  }));
  prisma.tenantSetting.findUnique.mockReset();
  prisma.tenantSetting.findUnique.mockResolvedValue(null);
  prisma.tenantSetting.upsert.mockReset().mockResolvedValue({ updatedAt: new Date('2026-01-01T00:00:00.000Z') });
  prisma.whatsAppConfig.findFirst.mockReset().mockResolvedValue(null);
  prisma.whatsAppTemplate.findMany.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  permissionModule.getUserPermissions = realGetUserPermissions;
});

describe('Wellness WhatsApp automation authorization', () => {
  test('the shared whatsapp.read grant does not authorize automation settings', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['whatsapp.read']));

    const res = await request(makeApp())
      .get('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer());

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
    expect(prisma.tenantSetting.findUnique).not.toHaveBeenCalled();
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

  test('a telecaller with the automation write grant can update automation settings', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['wellness_whatsapp_automations.write']));

    const res = await request(makeApp())
      .put('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer({ wellnessRole: 'telecaller' }))
      .send({ settings: {} });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledOnce();
  });

  test('rejects a service reminder assigned an approved booking confirmation template', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['wellness_whatsapp_automations.write']));
    prisma.whatsAppTemplate.findMany.mockResolvedValue([{ id: 7, purposeCategoryKey: 'bookingConfirmation' }]);
    const res = await request(makeApp()).put('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer())
      .send({ settings: { serviceReminder: { enabled: true, daysAfterService: 5, templateId: 7 } } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TEMPLATE_NOT_APPROVED');
    expect(prisma.whatsAppTemplate.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: 'APPROVED', purpose: 'AUTOMATION' }),
    }));
  });

  test('the shared whatsapp.write grant does not authorize automation changes', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['whatsapp.write']));

    const res = await request(makeApp())
      .put('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer({ wellnessRole: 'telecaller' }))
      .send({ settings: {} });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test('requires a birthday template to resolve its variables using birthday data or configured text', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['wellness_whatsapp_automations.write']));
    const syncedAt = '2030-01-01T00:00:00Z';
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ businessAccountId: 'clinic',
      settings: JSON.stringify({ templateSync: { businessAccountId: 'clinic', syncedAt } }) });
    prisma.whatsAppTemplate.findMany.mockResolvedValue([{ id: 7, name: 'greeting', body: 'Hi {{1}}, {{2}}',
      purposeCategoryKey: 'birthday', status: 'APPROVED', lastSyncedAt: new Date(syncedAt) }]);
    const save = bindings => request(makeApp()).put('/api/wellness/whatsapp-automations').set('Authorization', bearer())
      .send({ settings: { birthday: { enabled: true, templateId: 7, bindings } } });
    expect((await save({})).body).toMatchObject({ code: 'INVALID_TEMPLATE_VALUES', error: expect.stringContaining('{{2}}') });
    const bindings = { body2: { source: 'text', value: 'Happy birthday!' } };
    expect((await save(bindings)).body.settings.birthday.bindings).toEqual(bindings);
  });

  test('a custom role with the exact automation read grant can view settings', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['wellness_whatsapp_automations.read']));

    const res = await request(makeApp())
      .get('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer({ wellnessRole: 'automation_operator' }));

    expect(res.status).toBe(200);
    expect(res.body.settings).toBeTruthy();
  });

  test('returns the configured organization timezone for automation send-time controls', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['wellness_whatsapp_automations.read']));
    prisma.tenantSetting.findUnique.mockImplementation(async ({ where }) => (
      where.tenantId_key.key === 'wellness.organization.timezone' ? { value: 'Europe/London' } : null
    ));

    const res = await request(makeApp())
      .get('/api/wellness/whatsapp-automations')
      .set('Authorization', bearer({ wellnessRole: 'automation_operator' }));

    expect(res.status).toBe(200);
    expect(res.body.organizationTimezone).toBe('Europe/London');
    expect(res.body).not.toHaveProperty('serverTimezone');
  });

  test('a doctor with whatsapp.read cannot view patient occasion lists', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['whatsapp.read']));

    const res = await request(makeApp())
      .get('/api/wellness/whatsapp-automations/occasions/birthday/patients')
      .set('Authorization', bearer({ wellnessRole: 'doctor' }));

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
  });

  test('an arbitrary role with the automation page grant reaches occasion validation', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['wellness_whatsapp_automations.write']));

    const res = await request(makeApp())
      .get('/api/wellness/whatsapp-automations/occasions/unknown/patients')
      .set('Authorization', bearer({ wellnessRole: 'automation_operator' }));

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_OCCASION');
  });
});

// @ts-check
/**
 * /api/tenant-settings — admin override surface for the per-tenant cap pattern.
 *
 * Pins the contract for backend/routes/tenant_settings.js, the 5th part of
 * the per-tenant cap pattern resolved 2026-05-24 (DECISIONS_TRACKER commit
 * a8f24ca). The helper (backend/lib/tenantSettings.js) + 4 consumers
 * (llmRouter live, adsGptClient/ratehawkClient/callifiedClient stub) all
 * read caps via getBudgetCap(tenantId, integration); this route is the
 * operator-writable surface so the cap isn't permanently env-var-only.
 *
 * What's pinned
 * -------------
 *   - GET   /                      list + defaults envelope
 *   - GET   /:key                  override row OR env-var default fallback
 *   - GET   /:key unset            isOverride=false, value reflects default
 *   - PUT   /:key happy path       upserts + writes audit + 200 envelope
 *   - PUT   /:key unknown key      400 INVALID_SETTING_KEY + lists allowed
 *   - PUT   /:key as USER          403 RBAC_DENIED
 *   - DELETE /:key happy path      204 + audit
 *   - DELETE /:key not found       404
 *
 * Test pattern mirrors backend/test/routes/travel_suppliers.test.js — patch
 * the prisma singleton with vi.fn() shapes BEFORE requiring the router,
 * then drive supertest with real HS256 JWTs signed with the same fallback
 * secret the middleware uses in dev. verifyToken + verifyRole stay live in
 * the chain so the auth + role gates are exercised end-to-end.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import prisma from '../../lib/prisma.js';

// Patch prisma BEFORE requiring the router.
prisma.tenantSetting = {
  findMany: vi.fn(),
  findUnique: vi.fn(),
  upsert: vi.fn(),
  delete: vi.fn(),
};
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.deal = { updateMany: vi.fn() };
prisma.$transaction = vi.fn(async (callback) => callback(prisma));
prisma.auditLog = {
  ...(prisma.auditLog || {}),
  create: vi.fn().mockResolvedValue({ id: 1 }),
  findFirst: vi.fn().mockResolvedValue(null),
};
prisma.revokedToken = prisma.revokedToken || {};
prisma.revokedToken.findUnique = vi.fn().mockResolvedValue(null);

import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const JWT_SECRET = process.env.JWT_SECRET || 'enterprise_super_secret_key_2026';
const tenantSettingsRouter = requireCJS('../../routes/tenant_settings');
const { KEYS, DEFAULTS } = requireCJS('../../lib/tenantSettings');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/tenant-settings', tenantSettingsRouter);
  return app;
}

function tokenFor(role = 'ADMIN', { userId = 7, tenantId = 1 } = {}) {
  return jwt.sign(
    { userId, tenantId, role, email: `${role.toLowerCase()}@test.local` },
    JWT_SECRET,
    { expiresIn: '1h' },
  );
}

beforeEach(() => {
  prisma.tenantSetting.findMany.mockReset();
  prisma.tenantSetting.findUnique.mockReset();
  prisma.tenantSetting.upsert.mockReset();
  prisma.deal.updateMany.mockReset().mockResolvedValue({ count: 2 });
  prisma.tenantSetting.delete.mockReset();
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ vertical: 'generic' });
  prisma.$transaction.mockClear();
  prisma.auditLog.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.auditLog.findFirst.mockReset().mockResolvedValue(null);
});

describe('GET /api/tenant-settings/', () => {
  test('redacts every Telegram channel configuration from the shared settings endpoint', async () => {
    prisma.tenantSetting.findMany.mockResolvedValue([{ key: 'generic.telegram.channel.abc', value: '{"encryptedToken":"telegram-secret"}', category: 'telegram' }]);
    const res = await request(makeApp()).get('/api/tenant-settings/').set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body.settings[0]).toEqual({ key: 'generic.telegram.channel.abc', value: '', category: 'telegram', hasValue: true });
    expect(JSON.stringify(res.body)).not.toContain('telegram-secret');
  });
  test('uses IST as the attendance timezone default for Indian tenants', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ country: 'IN' });
    prisma.tenantSetting.findMany.mockResolvedValue([]);

    const res = await request(makeApp())
      .get('/api/tenant-settings/')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);

    expect(res.status).toBe(200);
    expect(res.body.defaults[KEYS.ATTENDANCE_TIMEZONE]).toBe('Asia/Kolkata');
  });

  test('returns settings list + defaults envelope', async () => {
    prisma.tenantSetting.findMany.mockResolvedValue([
      {
        key: KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS,
        value: '7500',
        category: 'budget',
      },
      {
        key: KEYS.GENERIC_RECAPTCHA_SECRET_KEY,
        value: 'stored-secret',
        category: 'general',
      },
      {
        key: 'travel.promotionalWebsite.sftp',
        value: '{"password":"ftp-secret","privateKey":"private-key"}',
        category: 'travel-hosting',
      },
      {
        key: 'travel.email.sendgrid',
        value: 'encrypted-sendgrid-secret',
        category: 'travel-email',
      },
      {
        key: 'wellness.email.sendgrid',
        value: 'encrypted-wellness-sendgrid-secret',
        category: 'wellness-email',
      },
    ]);
    const res = await request(makeApp())
      .get('/api/tenant-settings/')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body.settings).toEqual([
      { key: KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS, value: '7500', category: 'budget' },
      { key: KEYS.GENERIC_RECAPTCHA_SECRET_KEY, value: '', category: 'general', hasValue: true },
      { key: 'travel.promotionalWebsite.sftp', value: '', category: 'travel-hosting', hasValue: true },
      { key: 'travel.email.sendgrid', value: '', category: 'travel-email', hasValue: true },
      { key: 'wellness.email.sendgrid', value: '', category: 'wellness-email', hasValue: true },
    ]);
    // defaults map MUST include every canonical key so the UI can render
    // the "currently overridden" badge without a second round trip.
    expect(res.body.defaults).toEqual({
      ...DEFAULTS,
      [KEYS.GENERIC_RECAPTCHA_SECRET_KEY]: null,
      [KEYS.TRAVEL_RECAPTCHA_SECRET_KEY]: null,
    });
    expect(res.body.sensitiveDefaults).toEqual({
      [KEYS.GENERIC_RECAPTCHA_SECRET_KEY]: Boolean(DEFAULTS[KEYS.GENERIC_RECAPTCHA_SECRET_KEY]),
      [KEYS.TRAVEL_RECAPTCHA_SECRET_KEY]: Boolean(DEFAULTS[KEYS.TRAVEL_RECAPTCHA_SECRET_KEY]),
      'travel.promotionalWebsite.sftp': false,
      'travel.email.sendgrid': false,
      'wellness.email.sendgrid': false,
    });
    expect(JSON.stringify(res.body)).not.toContain('stored-secret');
    expect(JSON.stringify(res.body)).not.toContain('ftp-secret');
    expect(JSON.stringify(res.body)).not.toContain('private-key');
    expect(JSON.stringify(res.body)).not.toContain('encrypted-sendgrid-secret');
    expect(JSON.stringify(res.body)).not.toContain('encrypted-wellness-sendgrid-secret');
    expect(res.body.allowedKeys).toEqual(expect.arrayContaining(Object.values(KEYS)));
    // tenant scope MUST come from req.user.tenantId, not body.
    expect(prisma.tenantSetting.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 1 },
      }),
    );
  });
});

describe('GET /api/tenant-settings/:key', () => {
  test('never exposes a stored reCAPTCHA secret', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({
      key: KEYS.GENERIC_RECAPTCHA_SECRET_KEY,
      value: 'server-only-secret',
      category: 'general',
    });
    const res = await request(makeApp())
      .get(`/api/tenant-settings/${KEYS.GENERIC_RECAPTCHA_SECRET_KEY}`)
      .set('Authorization', `Bearer ${tokenFor('USER')}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: KEYS.GENERIC_RECAPTCHA_SECRET_KEY,
      value: '',
      defaultValue: null,
      hasValue: true,
      isOverride: true,
    });
    expect(JSON.stringify(res.body)).not.toContain('server-only-secret');
  });

  test('never exposes stored Travel hosting credentials', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({
      key: 'travel.promotionalWebsite.sftp',
      value: 'TRAVEL_ENC:v1:credential-ciphertext',
      category: 'travel-hosting',
    });
    const res = await request(makeApp())
      .get('/api/tenant-settings/travel.promotionalWebsite.sftp')
      .set('Authorization', `Bearer ${tokenFor('USER')}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: 'travel.promotionalWebsite.sftp',
      value: '',
      defaultValue: null,
      hasValue: true,
      isOverride: true,
    });
    expect(JSON.stringify(res.body)).not.toContain('credential-ciphertext');
  });

  test('returns active value + defaultValue + isOverride=true when row exists', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({
      key: KEYS.LLM_MONTHLY_CAP_USD_CENTS,
      value: '12345',
      category: 'budget',
    });
    const res = await request(makeApp())
      .get(`/api/tenant-settings/${KEYS.LLM_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: KEYS.LLM_MONTHLY_CAP_USD_CENTS,
      value: '12345',
      defaultValue: DEFAULTS[KEYS.LLM_MONTHLY_CAP_USD_CENTS],
      isOverride: true,
      category: 'budget',
    });
  });

  test('returns default + isOverride=false when no row exists', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    const res = await request(makeApp())
      .get(`/api/tenant-settings/${KEYS.RATEHAWK_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: KEYS.RATEHAWK_MONTHLY_CAP_USD_CENTS,
      defaultValue: DEFAULTS[KEYS.RATEHAWK_MONTHLY_CAP_USD_CENTS],
      isOverride: false,
      category: 'budget',
    });
    // value mirrors the env-var default so the UI can show one consistent
    // string regardless of whether an override row exists.
    expect(res.body.value).toBe(String(DEFAULTS[KEYS.RATEHAWK_MONTHLY_CAP_USD_CENTS]));
  });

  test('automatic Leads refresh is enabled by default when no override exists', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    const res = await request(makeApp())
      .get(`/api/tenant-settings/${KEYS.CALLIFIED_AUTO_REFRESH_ENABLED}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: KEYS.CALLIFIED_AUTO_REFRESH_ENABLED,
      value: 'true',
      defaultValue: 'true',
      isOverride: false,
    });
  });
});

describe('generic Field Config setting', () => {
  test('accepts a valid tenant-scoped field configuration for generic CRM', async () => {
    const config = { fieldOverrides: { email: { required: true } }, customGroups: [] };
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    prisma.tenantSetting.upsert.mockResolvedValue({ id: 77, key: KEYS.GENERIC_FIELD_CONFIG, value: JSON.stringify(config), category: 'fields' });

    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.GENERIC_FIELD_CONFIG}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: JSON.stringify(config), category: 'fields' });

    expect(res.status).toBe(200);
    expect(res.body.value).toBe(JSON.stringify(config));
  });

  test('rejects malformed field configuration JSON', async () => {
    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.GENERIC_FIELD_CONFIG}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: '{bad json', category: 'fields' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_FIELD_CONFIG' });
  });
});

describe('PUT /api/tenant-settings/:key', () => {
  test('renaming a deal type atomically moves only this tenant’s existing deals', async () => {
    const oldTypes = [{ id: 'new-business', name: 'New Business', stages: [{ id: 'lead', name: 'Lead' }] }];
    const types = [{ id: 'new-business', name: 'Sales', stages: [{ id: 'lead', name: 'Lead' }] }];
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify(oldTypes) });
    prisma.tenantSetting.upsert.mockResolvedValue({ id: 1, key: KEYS.GENERIC_DEAL_TYPES, value: JSON.stringify(types), category: 'deals' });
    const res = await request(makeApp()).put(`/api/tenant-settings/${KEYS.GENERIC_DEAL_TYPES}`)
      .set('Authorization', `Bearer ${tokenFor()}`).send({ value: JSON.stringify(types), category: 'deals' });
    expect(res.status).toBe(200);
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.deal.updateMany).toHaveBeenCalledWith({ where: { tenantId: 1, OR: [{ dealType: 'New Business' }, { dealType: null }] }, data: { dealType: 'Sales' } });
  });
  test('rejects duplicate deal type names without changing existing deals', async () => {
    const types = [
      { id: 'a', name: 'Sales', stages: [{ id: 's', name: 'Lead' }] },
      { id: 'b', name: 'sales', stages: [{ id: 's', name: 'Lead' }] },
    ];
    const res = await request(makeApp()).put(`/api/tenant-settings/${KEYS.GENERIC_DEAL_TYPES}`)
      .set('Authorization', `Bearer ${tokenFor()}`).send({ value: JSON.stringify(types) });
    expect(res.status).toBe(400);
    expect(prisma.deal.updateMany).not.toHaveBeenCalled();
  });
  test('masks a reCAPTCHA secret in the response and audit details', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: 'old-secret' });
    prisma.tenantSetting.upsert.mockResolvedValue({
      id: 101,
      key: KEYS.GENERIC_RECAPTCHA_SECRET_KEY,
      value: 'new-secret',
      category: 'general',
    });
    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.GENERIC_RECAPTCHA_SECRET_KEY}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: 'new-secret' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ value: '', defaultValue: null, hasValue: true });
    expect(JSON.stringify(res.body)).not.toContain('new-secret');

    const details = JSON.parse(prisma.auditLog.create.mock.calls[0][0].data.details);
    expect(details).toMatchObject({
      key: KEYS.GENERIC_RECAPTCHA_SECRET_KEY,
      oldValue: '[REDACTED]',
      newValue: '[REDACTED]',
    });
    expect(JSON.stringify(details)).not.toContain('old-secret');
    expect(JSON.stringify(details)).not.toContain('new-secret');
  });

  test('happy path upserts + writes audit + returns 200 envelope', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null); // no prior row
    prisma.tenantSetting.upsert.mockResolvedValue({
      id: 99,
      key: KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS,
      value: '8000',
      category: 'budget',
    });
    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: 8000 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS,
      value: '8000',
      defaultValue: DEFAULTS[KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS],
      isOverride: true,
      category: 'budget',
    });
    // Upsert call MUST scope by (tenantId, key) and stringify the value.
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId_key: { tenantId: 1, key: KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS } },
        create: expect.objectContaining({
          tenantId: 1,
          key: KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS,
          value: '8000',
          category: 'budget',
        }),
      }),
    );
    // Audit row written with CREATE action (no prior row).
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          entity: 'TenantSetting',
          action: 'CREATE',
          entityId: 99,
          userId: 7,
          tenantId: 1,
        }),
      }),
    );
  });

  test('saves validated lifecycle stages for Generic CRM only', async () => {
    const stages = [{ id: 'new', title: 'New', options: [{ id: 'new', label: 'New', status: 'Lead', negative: false }] }];
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    prisma.tenantSetting.upsert.mockResolvedValue({
      id: 120,
      key: KEYS.GENERIC_CONTACT_LIFECYCLE_STAGES,
      value: JSON.stringify(stages),
      category: 'lifecycle',
    });

    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.GENERIC_CONTACT_LIFECYCLE_STAGES}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: JSON.stringify(stages), category: 'lifecycle' });

    expect(res.status).toBe(200);
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledOnce();
  });

  test('rejects invalid lifecycle stage mappings and non-Generic tenants', async () => {
    const invalid = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.GENERIC_CONTACT_LIFECYCLE_STAGES}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: JSON.stringify([{ id: 'bad', title: 'Bad', options: [{ id: 'bad', label: 'Bad', status: 'Unknown' }] }]) });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('INVALID_LIFECYCLE_STAGES');

    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });
    const nonGeneric = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.GENERIC_CONTACT_LIFECYCLE_STAGES}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: DEFAULTS[KEYS.GENERIC_CONTACT_LIFECYCLE_STAGES] });
    expect(nonGeneric.status).toBe(404);
    expect(nonGeneric.body.code).toBe('GENERIC_ONLY');
  });

  test('rejects unknown key with 400 INVALID_SETTING_KEY + allowed list', async () => {
    const res = await request(makeApp())
      .put('/api/tenant-settings/not_a_real_key')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: '123' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_SETTING_KEY' });
    expect(res.body.allowedKeys).toEqual(expect.arrayContaining(Object.values(KEYS)));
    // Each canonical key name MUST appear in the human-readable error string
    // so an operator copy-pasting the message into the UI sees the right options.
    expect(res.body.error).toMatch(/budgetCap_adsgpt_monthly_usd_cents/);
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test('rejects missing value body with 400 MISSING_VALUE', async () => {
    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.LLM_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_VALUE' });
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test('USER role cannot PUT (403 RBAC_DENIED)', async () => {
    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.LLM_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ value: '5000' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'RBAC_DENIED' });
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });
});

describe('PUT /api/tenant-settings/callified', () => {
  test('recalculates existing Pending retry times when the timing policy changes', async () => {
    const key = KEYS.CALLIFIED_PENDING_RETRY_INTERVAL_MINUTES;
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: '60' });
    prisma.tenantSetting.upsert.mockResolvedValue({ id: 201, key, value: '5' });
    prisma.contact.updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const res = await request(makeApp())
      .put('/api/tenant-settings/callified')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ settings: [{ key, value: '5' }] });
    expect(res.status).toBe(200);
    expect(prisma.contact.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { tenantId: 1, status: 'Lead', deletedAt: null, callifiedLeadStatus: 'pending', callifiedDnpNextRetryAt: { not: null } },
      data: { callifiedDnpNextRetryAt: null },
    });
  });
  test('validates then saves all Generic Callified settings in one transaction', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    prisma.tenantSetting.upsert
      .mockResolvedValueOnce({
        id: 201,
        key: KEYS.CALLIFIED_DNP_RETRY_ENABLED,
        value: 'true',
        category: 'feature-flag',
      })
      .mockResolvedValueOnce({
        id: 202,
        key: KEYS.CALLIFIED_DNP_RETRY_MAX_RETRIES,
        value: '4',
        category: 'feature-flag',
      });

    const res = await request(makeApp())
      .put('/api/tenant-settings/callified')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ settings: [
        { key: KEYS.CALLIFIED_DNP_RETRY_ENABLED, value: 'true' },
        { key: KEYS.CALLIFIED_DNP_RETRY_MAX_RETRIES, value: '4' },
      ] });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true });
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.tenantSetting.upsert.mock.calls[0][0].where).toEqual({
      tenantId_key: { tenantId: 1, key: KEYS.CALLIFIED_DNP_RETRY_ENABLED },
    });
  });

  test('rejects non-Callified keys before opening the transaction', async () => {
    const res = await request(makeApp())
      .put('/api/tenant-settings/callified')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ settings: [{ key: KEYS.LLM_MONTHLY_CAP_USD_CENTS, value: '5000' }] });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_SETTING_KEY' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test('rejects a duplicate key so the batch remains unambiguous', async () => {
    const key = KEYS.CALLIFIED_AUTO_REFRESH_ENABLED;
    const res = await request(makeApp())
      .put('/api/tenant-settings/callified')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ settings: [{ key, value: 'true' }, { key, value: 'false' }] });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'DUPLICATE_SETTING_KEY' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test('does not expose Generic Callified settings to another CRM theme', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel' });
    const res = await request(makeApp())
      .put('/api/tenant-settings/callified')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ settings: [{ key: KEYS.CALLIFIED_AUTO_REFRESH_ENABLED, value: 'true' }] });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'CALLIFIED_SETTINGS_NOT_AVAILABLE' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/tenant-settings/:key', () => {
  test('happy path returns 204 + writes DELETE audit', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({
      id: 42,
      value: '9000',
    });
    prisma.tenantSetting.delete.mockResolvedValue({ id: 42 });
    const res = await request(makeApp())
      .delete(`/api/tenant-settings/${KEYS.RATEHAWK_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(204);
    expect(res.body).toEqual({});
    expect(prisma.tenantSetting.delete).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId_key: { tenantId: 1, key: KEYS.RATEHAWK_MONTHLY_CAP_USD_CENTS } },
      }),
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          entity: 'TenantSetting',
          action: 'DELETE',
          entityId: 42,
          userId: 7,
          tenantId: 1,
        }),
      }),
    );
  });

  test('returns 404 when no row exists', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    const res = await request(makeApp())
      .delete(`/api/tenant-settings/${KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    expect(prisma.tenantSetting.delete).not.toHaveBeenCalled();
  });
});

// ───────────────────────────────────────────────────────────────────────
// +8 NEW CASES (extension wave)
//
// What's pinned beyond the original 9
// -----------------------------------
//   - GET / without Authorization header → 401 (verifyToken gate is live)
//   - GET /:key with malformed bearer    → 401 + WWW-Authenticate header
//   - GET / when prisma throws           → 500 (error-shape envelope)
//   - GET /:key for unknown key          → defaultValue null + general category
//     (covers the "unknown key but no row" branch of defaultCategoryFor)
//   - PUT /:key UPDATE path              → action='UPDATE' + audit captures oldValue
//   - PUT /:key with explicit category   → overrides the budget/general default
//   - PUT /:key with empty-string value  → 400 MISSING_VALUE (zero-coercion guard)
//   - DELETE /:key as USER               → 403 RBAC_DENIED (no row lookup, no audit)
//
// The 401 + 500 cases lock down the failure-shape envelope so a future
// middleware refactor (e.g. swapping the auth header reader for a cookie
// reader, or changing the catch-all error message) cannot silently degrade
// the operator UI's error handling.
// ───────────────────────────────────────────────────────────────────────

describe('Authentication gate (GET)', () => {
  test('GET / without Authorization header → 401 + WWW-Authenticate', async () => {
    const res = await request(makeApp()).get('/api/tenant-settings/');
    expect(res.status).toBe(401);
    // RFC 7235: missing credentials must carry the WWW-Authenticate header so
    // SDK clients know which scheme to retry with.
    expect(res.headers['www-authenticate']).toMatch(/^Bearer/);
    expect(prisma.tenantSetting.findMany).not.toHaveBeenCalled();
  });

  test('GET /:key with malformed bearer → 401', async () => {
    const res = await request(makeApp())
      .get(`/api/tenant-settings/${KEYS.LLM_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', 'Bearer not-a-real-jwt');
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer/);
    expect(prisma.tenantSetting.findUnique).not.toHaveBeenCalled();
  });
});

describe('Error-shape envelope', () => {
  test('GET / when prisma throws → 500 { error }', async () => {
    prisma.tenantSetting.findMany.mockRejectedValue(new Error('boom'));
    const res = await request(makeApp())
      .get('/api/tenant-settings/')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(500);
    // Generic error string — must NOT leak the underlying "boom" detail.
    expect(res.body).toEqual({ error: 'Failed to list tenant settings' });
    expect(res.body.error).not.toMatch(/boom/);
  });
});

describe('GET /:key — unknown key branch', () => {
  test('unknown key with no row → defaultValue=null, category=general, isOverride=false', async () => {
    // The route does not validate the key on GET (read-side is permissive
    // so the UI can preview before save). DEFAULTS lookup misses → null.
    // defaultCategoryFor falls through to "general" for non-budgetCap_* keys.
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    const res = await request(makeApp())
      .get('/api/tenant-settings/some_unknown_key')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      key: 'some_unknown_key',
      value: null,
      defaultValue: null,
      isOverride: false,
      category: 'general',
    });
  });
});

describe('PUT /api/tenant-settings/:key — additional shapes', () => {
  test('UPDATE path: prior row exists → audit action=UPDATE + captures oldValue', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: '5000' });
    prisma.tenantSetting.upsert.mockResolvedValue({
      id: 12,
      key: KEYS.AI_CALLING_MONTHLY_CAP_USD_CENTS,
      value: '15000',
      category: 'budget',
    });
    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.AI_CALLING_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: '15000' });
    expect(res.status).toBe(200);
    expect(res.body.value).toBe('15000');
    // The audit row must record CREATE-vs-UPDATE based on prior existence,
    // not always UPDATE. The oldValue surfaces the prior row's value verbatim
    // so a chain reader can see the exact delta without joining tables.
    const auditCall = prisma.auditLog.create.mock.calls[0][0];
    expect(auditCall.data.action).toBe('UPDATE');
    // details is JSON-stringified before being stored; assert against the parsed shape.
    const details = JSON.parse(auditCall.data.details);
    expect(details).toMatchObject({
      key: KEYS.AI_CALLING_MONTHLY_CAP_USD_CENTS,
      oldValue: '5000',
      newValue: '15000',
    });
  });

  test('explicit body.category overrides the default budget/general inference', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    prisma.tenantSetting.upsert.mockResolvedValue({
      id: 21,
      key: KEYS.LLM_MONTHLY_CAP_USD_CENTS,
      value: '20000',
      category: 'cost-control',
    });
    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.LLM_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: '20000', category: 'cost-control' });
    expect(res.status).toBe(200);
    expect(res.body.category).toBe('cost-control');
    // The create branch of upsert MUST carry the caller's override, not the
    // budgetCap_*-derived "budget" default.
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ category: 'cost-control' }),
        update: expect.objectContaining({ category: 'cost-control' }),
      }),
    );
  });

  test('empty-string value rejected with 400 MISSING_VALUE', async () => {
    // The route's guard treats undefined / null / "" as missing — an admin
    // sending an empty form field shouldn't accidentally overwrite a real
    // cap with a falsy value. Pinning here so a future "trim then check"
    // refactor doesn't silently allow whitespace-only values.
    const res = await request(makeApp())
      .put(`/api/tenant-settings/${KEYS.LLM_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ value: '' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_VALUE' });
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe('Generic lead status settings', () => {
  test('returns the new default pairing for a tenant without a saved override', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    const key = KEYS.GENERIC_LEAD_STATUS_STAGES;
    const res = await request(makeApp()).get(`/api/tenant-settings/${key}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN', { tenantId: 5 })}`);

    expect(res.status).toBe(200);
    expect(res.body.isOverride).toBe(false);
    expect(JSON.parse(res.body.value).map((stage) => stage.title)).toEqual([
      'New', 'Contacted', 'Interested', 'Qualified / Unqualified', 'Lost', 'Won / Churned',
    ]);
    expect(res.body.defaultValue).toBe(res.body.value);
    expect(prisma.tenantSetting.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: 5, key } },
    }));
  });

  test('persists reordered/custom statuses only under the current tenant', async () => {
    const key = KEYS.GENERIC_LEAD_STATUS_STAGES;
    const value = JSON.stringify([{ id: 'follow-up', title: 'Follow up', options: [{ id: 'follow-up', label: 'Follow up', status: 'Follow up', negative: false }] }]);
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    prisma.tenantSetting.upsert.mockResolvedValue({ id: 20, key, value, category: 'leads' });
    const res = await request(makeApp()).put(`/api/tenant-settings/${key}`)
      .set('Authorization', `Bearer ${tokenFor('ADMIN', { tenantId: 5 })}`).send({ value, category: 'leads' });
    expect(res.status).toBe(200);
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId_key: { tenantId: 5, key } } }));
    expect(prisma.auditLog.create).toHaveBeenCalled();
  });

  test.each(['wellness', 'travel'])('rejects status changes for %s tenants', async (vertical) => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical });
    const res = await request(makeApp()).put(`/api/tenant-settings/${KEYS.GENERIC_LEAD_STATUS_STAGES}`)
      .set('Authorization', `Bearer ${tokenFor()}`).send({ value: DEFAULTS[KEYS.GENERIC_LEAD_STATUS_STAGES] });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('GENERIC_ONLY');
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test('rejects empty configurations and unauthorized writes', async () => {
    const url = `/api/tenant-settings/${KEYS.GENERIC_LEAD_STATUS_STAGES}`;
    expect((await request(makeApp()).put(url).set('Authorization', `Bearer ${tokenFor()}`).send({ value: '[]' })).status).toBe(400);
    expect((await request(makeApp()).put(url).set('Authorization', `Bearer ${tokenFor('USER')}`).send({ value: DEFAULTS[KEYS.GENERIC_LEAD_STATUS_STAGES] })).status).toBe(403);
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });
});

describe('Generic task assignment rule name validation', () => {
  const key = KEYS.GENERIC_TASK_ASSIGNMENT_RULES;
  const ruleFor = (name) => ({ id: 'rule-one', name, isActive: true, isDefault: true, mappings: [{ assignerRole: 'ADMIN', assigneeRole: 'MANAGER' }] });

  test.each(['@@@', '12345', '  123 !!!  ', '😀'])('rejects names without letters: %s', async (name) => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    const res = await request(makeApp()).put(`/api/tenant-settings/${key}`)
      .set('Authorization', `Bearer ${tokenFor()}`).send({ value: JSON.stringify([ruleFor(name)]) });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'Rule name cannot contain only numbers or symbols. Include at least one letter.', code: 'INVALID_TASK_ASSIGNMENT_RULES' });
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test.each(['Rule #123', 'नियम 123'])('accepts names with a letter: %s', async (name) => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    const value = JSON.stringify([ruleFor(name)]);
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    prisma.tenantSetting.upsert.mockResolvedValue({ id: 30, key, value, category: 'task-assignment' });
    const res = await request(makeApp()).put(`/api/tenant-settings/${key}`)
      .set('Authorization', `Bearer ${tokenFor()}`).send({ value });
    expect(res.status).toBe(200);
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: 1, key } },
      create: expect.objectContaining({ value }),
    }));
  });
});

describe('DELETE /api/tenant-settings/:key — RBAC gate', () => {
  test('USER role cannot DELETE (403 RBAC_DENIED) and never touches DB', async () => {
    const res = await request(makeApp())
      .delete(`/api/tenant-settings/${KEYS.ADSGPT_MONTHLY_CAP_USD_CENTS}`)
      .set('Authorization', `Bearer ${tokenFor('USER')}`);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'RBAC_DENIED' });
    // The gate must short-circuit BEFORE prisma.findUnique fires — a USER
    // shouldn't even be able to probe whether an override exists by
    // observing 404 vs 403.
    expect(prisma.tenantSetting.findUnique).not.toHaveBeenCalled();
    expect(prisma.tenantSetting.delete).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

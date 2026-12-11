// @ts-check
/**
 * Unit + integration tests for backend/routes/whatsapp.js — pins the
 * WhatsApp Cloud API send + thread + opt-out + template + config + webhook
 * contracts that ship across #435, #651, #681, Wave-2-Agent-KK 2-way
 * completion (threads + opt-outs), and Wave-7D PRD-Gap §7-item-5 (the
 * Meta 24h re-engagement window).
 *
 * Why this file exists
 * ────────────────────
 *   routes/whatsapp.js is a 1205-LOC multi-tier module:
 *     1. Config CRUD — GET /config + PUT /config/:provider require the
 *        `settings.manage` grant. Credentials are
 *        masked on read (#651 — `{configured, last4}` shape, never
 *        plaintext) via maskConfigRow().
 *     2. AUTHED send / list / threads / templates / opt-outs — tenant
 *        scoped via req.user.tenantId. Send enforces opt-out gate.
 *     3. PUBLIC webhook — GET /webhook (Meta verify challenge) + POST
 *        /webhook (Meta event ingress) have NO auth; tenant inferred from
 *        matched contact, defaults to 1.
 *
 * What this file pins
 * ───────────────────
 *   SEND
 *   1. POST /send 400s when `to` is missing.
 *   2. POST /send 400s when neither `body` nor `templateName` is given.
 *   3. POST /send 422 CONTACT_OPTED_OUT when the recipient has a
 *      WhatsAppOptOut row in the tenant (DPDP/TRAI compliance, Wave-2 KK).
 *   4. POST /send 400 when no active WhatsAppConfig row exists for the
 *      tenant (after opt-out + window gates pass).
 *
 *   THREAD MANAGEMENT (Wave-2 KK)
 *   6. POST /threads/:id/assign — non-manager cannot cross-assign to
 *      another user (403). Self-assign + unassign open to all roles.
 *   7. POST /threads/:id/snooze — `until` in the past → 400.
 *   8. POST /threads/:id/snooze — invalid ISO string → 400.
 *
 *   OPT-OUTS (Wave-2 KK, DPDP §11)
 *   9. POST /opt-outs requires `contactPhone` → 400 otherwise.
 *  10. DELETE /opt-outs/:id 400 REASON_REQUIRED when reason < 10 chars
 *      (DPDP §11 audit requirement — pinned reason string ≥10).
 *
 *   TEMPLATES
 *  11. POST /templates 400 when name or body is missing.
 *  12. PUT /templates/:id 404 when template lives in another tenant
 *      (regression pin: tenantId filter on existence-check is the
 *      cross-tenant guard).
 *
 *   CONFIG + ROTATION (#651)
 *  13. GET /config is denied without `settings.manage` and allowed for a
 *      custom Wellness staff role with that grant.
 *  14. GET /config returns the masked `{configured, last4}` shape for
 *      accessToken + webhookVerifyToken — plaintext never round-trips.
 *
 *   WEBHOOK (NO AUTH)
 *  15. GET /webhook with a failing verify token → 403.
 *  16. POST /webhook responds 200 {received:true} immediately + drops
 *      payloads whose `object` is not 'whatsapp_business_account'.
 *
 * Test pattern
 * ────────────
 *   Mirror of backend/test/routes/sms.test.js (commit 7c1ab1f3) — prisma
 *   singleton monkey-patch BEFORE the router is required, then monkey-
 *   patch verifyToken to a pass-through. The permission middleware remains
 *   real so role grants on /config are exercised. Mock the
 *   services/whatsappProvider via the require-cache so no outbound HTTP
 *   fires (per the CJS-self-mocking-seam cron-learning, services/ mocks
 *   via vi.mock are unreliable — we monkey-patch the module-exports
 *   directly so the route's `require('../services/whatsappProvider')`
 *   sees the replacements).
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';

import prisma from '../../lib/prisma.js';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);

// ─── Auth middleware bypass ─────────────────────────────────────────────────
// Pass through verifyToken so we exercise the route + permission flow without
// minting JWTs. Permission middleware stays REAL for the /config assertion.
const authMw = requireCJS('../../middleware/auth');
authMw.verifyToken = (_req, _res, next) => next();
const permissionModule = requireCJS('../../middleware/requirePermission');

// ─── Monkey-patch the whatsappProvider service ──────────────────────────────
// Per the CJS-self-mocking-seam cron-learning, vi.mock can be flaky for
// services/ modules; monkey-patch the cached module's exports BEFORE the
// router is required so route's require('../services/whatsappProvider')
// sees these no-op replacements.
const providerMod = requireCJS('../../services/whatsappProvider');
providerMod.sendTemplate = vi.fn().mockResolvedValue({
  success: true,
  providerMsgId: 'wamid.mock-template',
});
providerMod.sendText = vi.fn().mockResolvedValue({
  success: true,
  providerMsgId: 'wamid.mock-text',
});
providerMod.submitTemplateToMeta = vi.fn();
providerMod.deleteTemplateFromMeta = vi.fn();
providerMod.verifyWebhook = vi.fn().mockImplementation((req) => {
  const mode = req?.query?.['hub.mode'];
  const token = req?.query?.['hub.verify_token'];
  const challenge = req?.query?.['hub.challenge'];
  if (mode === 'subscribe' && token === 'good-token') {
    return { verified: true, challenge };
  }
  return { verified: false };
});

// Mock audit so writeAudit() doesn't call any unmocked prisma surface.
const auditMod = requireCJS('../../lib/audit');
auditMod.writeAudit = vi.fn().mockResolvedValue({ id: 9999 });

// Keep successful /send tests inside the process: the route only needs to
// prove that it enqueues the persisted message, not exercise the queue engine.
const queueMod = requireCJS('../../lib/whatsappQueue');
const enqueueSend = vi.fn().mockResolvedValue({ jobId: 123, status: 'PENDING' });
queueMod.getQueue = () => ({ enqueueSend });
const cronRegistry = requireCJS('../../lib/cronRegistry');
cronRegistry.listRegistered = vi.fn(() => [
  { name: 'whatsappOutboundEngine', scheduled: true },
]);
cronRegistry.runTick = vi.fn().mockResolvedValue({ status: 'success' });

// Mock credentialMasking decryptCredential to passthrough so the route doesn't
// hit the AES helper. encryptCredential too (route uses it on PUT /config).
const credMaskMod = requireCJS('../../lib/credentialMasking');
// Keep maskConfigRow REAL — we want to assert it produces the masked shape.
// decryptCredential / encryptCredential become identity functions for the
// duration of these tests so credentials round-trip predictably.
credMaskMod.decryptCredential = (v) => v;
credMaskMod.encryptCredential = (v) => v;

// ─── Prisma singleton patching ──────────────────────────────────────────────
// Must happen BEFORE the router is required so the route's
// `require('../lib/prisma')` resolves to this patched singleton.
prisma.whatsAppConfig = {
  findFirst: vi.fn(),
  findMany: vi.fn(),
  upsert: vi.fn(),
  updateMany: vi.fn(),
};
prisma.whatsAppMessage = {
  findFirst: vi.fn(),
  findMany: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  count: vi.fn(),
};
prisma.whatsAppTemplate = {
  findFirst: vi.fn(),
  findMany: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
};
prisma.whatsAppThread = {
  findFirst: vi.fn(),
  findMany: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  upsert: vi.fn(),
  updateMany: vi.fn(),
  count: vi.fn(),
};
prisma.whatsAppOptOut = {
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  create: vi.fn(),
  upsert: vi.fn(),
  delete: vi.fn(),
  count: vi.fn(),
};
prisma.contact = prisma.contact || {};
prisma.contact.findFirst = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findFirst = vi.fn();
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.tenantSetting = prisma.tenantSetting || {};
prisma.tenantSetting.findUnique = vi.fn();
prisma.campaign = prisma.campaign || {};
prisma.campaign.findFirst = vi.fn();

import express from 'express';
import request from 'supertest';

const whatsappRouter = requireCJS('../../routes/whatsapp');

function makeApp({ tenantId = 1, userId = 7, role = 'ADMIN' } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = {
      userId,
      tenantId,
      role,
      userType: 'STAFF',
      wellnessRole: role === 'USER' ? 'custom_staff' : null,
    };
    next();
  });
  app.use('/api/whatsapp', whatsappRouter);
  return app;
}

beforeEach(() => {
  // Reset all the prisma mocks. (vi.fn() instances).
  for (const surface of [
    prisma.whatsAppConfig,
    prisma.whatsAppMessage,
    prisma.whatsAppTemplate,
    prisma.whatsAppThread,
    prisma.whatsAppOptOut,
  ]) {
    for (const fn of Object.values(surface)) {
      if (typeof fn?.mockReset === 'function') fn.mockReset();
    }
  }
  prisma.contact.findFirst.mockReset();
  prisma.user.findFirst.mockReset();
  prisma.tenant.findUnique.mockReset();
  prisma.tenantSetting.findUnique.mockReset();
  prisma.campaign.findFirst.mockReset();
  enqueueSend.mockReset();
  cronRegistry.listRegistered.mockReturnValue([
    { name: 'whatsappOutboundEngine', scheduled: true },
  ]);
  cronRegistry.runTick.mockReset().mockResolvedValue({ status: 'success' });
  providerMod.sendTemplate.mockClear();
  providerMod.sendText.mockClear();
  providerMod.submitTemplateToMeta.mockReset();
  providerMod.deleteTemplateFromMeta.mockReset();
  providerMod.verifyWebhook.mockClear();
  auditMod.writeAudit.mockClear();

  // Sensible defaults — most tests assert one specific behavior so the rest
  // of the prisma surface should default to "empty".
  prisma.whatsAppConfig.findMany.mockResolvedValue([]);
  prisma.whatsAppConfig.findFirst.mockResolvedValue(null);
  prisma.whatsAppConfig.updateMany.mockResolvedValue({ count: 0 });
  prisma.whatsAppMessage.findMany.mockResolvedValue([]);
  prisma.whatsAppMessage.findFirst.mockResolvedValue(null);
  prisma.whatsAppMessage.count.mockResolvedValue(0);
  prisma.whatsAppMessage.updateMany.mockResolvedValue({ count: 0 });
  prisma.whatsAppTemplate.findMany.mockResolvedValue([]);
  prisma.whatsAppThread.findMany.mockResolvedValue([]);
  prisma.whatsAppThread.count.mockResolvedValue(0);
  prisma.whatsAppThread.updateMany.mockResolvedValue({ count: 0 });
  prisma.whatsAppOptOut.findUnique.mockResolvedValue(null);
  prisma.whatsAppOptOut.findMany.mockResolvedValue([]);
  prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });
  prisma.tenantSetting.findUnique.mockResolvedValue(null);
  prisma.campaign.findFirst.mockResolvedValue(null);
  enqueueSend.mockResolvedValue({ jobId: 123, status: 'PENDING' });
});

// ─── POST /send — validation + opt-out + 24h-window gates ───────────────────

describe('POST /send — validation', () => {
  test('400 when `to` is missing', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/send')
      .send({ body: 'hello' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/to is required/i);
  });

  test('400 when neither body nor templateName is provided', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/send')
      .send({ to: '+919876543210' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/body or templateName is required/i);
  });

  test('422 CONTACT_OPTED_OUT when recipient has an opt-out row (Wave-2 KK)', async () => {
    // Stub: an opt-out exists for this (tenant, phone).
    prisma.whatsAppOptOut.findUnique.mockResolvedValue({
      id: 11,
      tenantId: 1,
      contactPhone: '+919876543210',
      reason: 'STOP_KEYWORD',
      capturedAt: new Date('2026-05-01T00:00:00Z'),
    });

    const app = makeApp({ tenantId: 1 });
    const res = await request(app)
      .post('/api/whatsapp/send')
      .send({ to: '+919876543210', body: 'hello' });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CONTACT_OPTED_OUT');
    expect(res.body.reason).toBe('STOP_KEYWORD');
    // Never reached the provider or message create.
    expect(providerMod.sendText).not.toHaveBeenCalled();
    expect(prisma.whatsAppMessage.create).not.toHaveBeenCalled();
  });

  test('400 when no active WhatsAppConfig row exists for the tenant', async () => {
    prisma.whatsAppOptOut.findUnique.mockResolvedValue(null);
    // Template-bypass for 24h gate so we hit the config check.
    prisma.whatsAppConfig.findFirst.mockResolvedValueOnce(null);

    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/send')
      .send({
        to: '+919876543210',
        templateName: 'welcome_v1', // bypasses 24h-window gate
        parameters: ['Sumit'],
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/No active WhatsApp provider configured/i);
    expect(providerMod.sendTemplate).not.toHaveBeenCalled();
  });

  test('503 when the outbound worker is paused, without leaving a queued message', async () => {
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ phoneNumberId: 'meta-number-1' });
    cronRegistry.listRegistered.mockReturnValue([
      { name: 'whatsappOutboundEngine', scheduled: false },
    ]);

    const res = await request(makeApp())
      .post('/api/whatsapp/send')
      .send({ to: '+919876543210', body: 'hello' });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('WHATSAPP_DISPATCHER_PAUSED');
    expect(prisma.whatsAppMessage.create).not.toHaveBeenCalled();
    expect(enqueueSend).not.toHaveBeenCalled();
  });

  test('Generic CRM sends reconcile to the canonical E.164 thread and return its id', async () => {
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ phoneNumberId: 'meta-number-1' });
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.whatsAppThread.upsert.mockResolvedValue({
      id: 71,
      contactPhone: '+919876543210',
      status: 'OPEN',
      unreadCount: 0,
    });
    prisma.whatsAppThread.findMany.mockResolvedValue([]);
    prisma.whatsAppMessage.create.mockResolvedValue({ id: 81 });

    const res = await request(makeApp({ tenantId: 1, userId: 7 }))
      .post('/api/whatsapp/send')
      .send({ to: '98765 43210', body: 'hello', contactId: 22 });

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ success: true, messageId: 81, threadId: 71 });
    expect(prisma.whatsAppThread.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_contactPhone: { tenantId: 1, contactPhone: '+919876543210' } },
    }));
    expect(prisma.whatsAppThread.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, contactPhone: '919876543210', id: { not: 71 } },
    });
    expect(prisma.whatsAppMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ threadId: 71, contactId: 22, status: 'QUEUED' }),
    });
    expect(prisma.whatsAppMessage.create.mock.calls[0][0].data.to).toBe('919876543210');
    expect(enqueueSend).toHaveBeenCalledWith({ messageId: 81, tenantId: 1 });
  });

  test('Generic CRM template sends fill mapped variables from the selected contact', async () => {
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ phoneNumberId: 'meta-number-1' });
    prisma.tenant.findUnique.mockResolvedValue({ id: 1, name: 'NovaCrest Technologies', vertical: 'generic' });
    prisma.whatsAppTemplate.findFirst.mockResolvedValue({
      id: 91,
      name: 'generic_new_lead_pickup_plot',
      body: 'Hi {{1}}, thank you for contacting {{5}} through {{6}}. Company: {{2}}. Email: {{3}}. Phone: {{4}}. Link: {{7}}',
      variableMapping: JSON.stringify({
        1: 'contact.first_name',
        2: 'contact.company',
        3: 'contact.email',
        4: 'contact.phone',
        5: 'organization.name',
        6: 'form.name',
        7: 'system.pickupPlotLink',
      }),
    });
    prisma.contact.findFirst.mockResolvedValue({
      id: 22,
      name: 'Kanchan Gupta',
      email: 'kanchangupta@globussoft.in',
      phone: '+919876543210',
      whatsappPhone: null,
      company: 'Globussoft',
      tagsJson: null,
      leadCustomFieldValues: [],
    });
    prisma.user.findFirst.mockResolvedValue({ name: 'Rajesh Sharma', email: 'rajesh@example.com' });
    prisma.whatsAppThread.upsert.mockResolvedValue({ id: 73, status: 'OPEN', unreadCount: 0 });
    prisma.whatsAppThread.findMany.mockResolvedValue([]);
    prisma.whatsAppMessage.create.mockResolvedValue({ id: 83 });

    const res = await request(makeApp({ tenantId: 1, userId: 7 }))
      .post('/api/whatsapp/send')
      .send({
        to: '+919876543210',
        templateName: 'generic_new_lead_pickup_plot',
        language: 'en_US',
        contactId: 22,
      });

    expect(res.status).toBe(202);
    const createData = prisma.whatsAppMessage.create.mock.calls[0][0].data;
    const metadata = JSON.parse(createData.interactiveJson);
    expect(createData.to).toBe('919876543210');
    expect(metadata.parameters.slice(0, 6)).toEqual([
      'Kanchan',
      'Globussoft',
      'kanchangupta@globussoft.in',
      '+919876543210',
      'NovaCrest Technologies',
      'Generic CRM',
    ]);
    expect(metadata.parameters[6]).toContain('/pickup-plot-selection/');
    expect(createData.body).toContain('Hi Kanchan, thank you for contacting NovaCrest Technologies through Generic CRM.');
    expect(createData.contactId).toBe(22);
  });

  test('Meta template sends require a fresh sync for the active WABA', async () => {
    prisma.whatsAppConfig.findFirst.mockResolvedValue({
      provider: 'meta_cloud',
      phoneNumberId: 'meta-number-2',
      businessAccountId: 'waba-current',
      settings: JSON.stringify({
        templateSync: {
          businessAccountId: 'waba-previous',
          phoneNumberId: 'meta-number-1',
          syncedAt: '2026-12-03T13:00:00.000Z',
        },
      }),
    });
    prisma.whatsAppTemplate.findFirst.mockResolvedValue({
      id: 92,
      name: 'new_lead',
      body: 'Hi {{1}}',
      status: 'APPROVED',
      language: 'en_US',
      lastSyncedAt: new Date('2026-12-03T13:00:00.000Z'),
    });

    const res = await request(makeApp({ tenantId: 2, userId: 8 }))
      .post('/api/whatsapp/send')
      .send({ to: '+919876543210', templateName: 'new_lead' });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('TEMPLATE_SYNC_REQUIRED');
    expect(res.body.error).toMatch(/Sync templates from Meta before sending/i);
    expect(prisma.whatsAppMessage.create).not.toHaveBeenCalled();
    expect(enqueueSend).not.toHaveBeenCalled();
  });

  test('Meta template sends are queued after the current WABA sync approves them', async () => {
    const syncedAt = new Date('2026-12-03T13:00:00.000Z');
    prisma.whatsAppConfig.findFirst.mockResolvedValue({
      provider: 'meta_cloud',
      phoneNumberId: 'meta-number-2',
      businessAccountId: 'waba-current',
      settings: JSON.stringify({ templateSync: {
        businessAccountId: 'waba-current',
        phoneNumberId: 'meta-number-2',
        syncedAt: syncedAt.toISOString(),
      } }),
    });
    prisma.whatsAppTemplate.findFirst.mockResolvedValue({
      id: 93,
      name: 'booking_confirmation',
      body: 'Hello {{1}}',
      variableMapping: null,
      status: 'APPROVED',
      language: 'en_US',
      lastSyncedAt: syncedAt,
    });
    prisma.whatsAppThread.upsert.mockResolvedValue({ id: 74, status: 'OPEN' });
    prisma.whatsAppMessage.create.mockResolvedValue({ id: 84 });

    const res = await request(makeApp({ tenantId: 2, userId: 8 }))
      .post('/api/whatsapp/send')
      .send({ to: '+919876543210', templateName: 'booking_confirmation' });

    expect(res.status).toBe(202);
    expect(prisma.whatsAppMessage.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ templateName: 'booking_confirmation', status: 'QUEUED' }),
    }));
  });

  test('non-Generic sends preserve the existing direct thread upsert path', async () => {
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ phoneNumberId: 'meta-number-2' });
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });
    prisma.whatsAppThread.upsert.mockResolvedValue({ id: 72, status: 'OPEN' });
    prisma.whatsAppMessage.create.mockResolvedValue({ id: 82 });

    const res = await request(makeApp({ tenantId: 2, userId: 8 }))
      .post('/api/whatsapp/send')
      .send({ to: '+919876543210', body: 'hello' });

    expect(res.status).toBe(202);
    expect(res.body.threadId).toBe(72);
    expect(prisma.whatsAppThread.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_contactPhone: { tenantId: 2, contactPhone: '+919876543210' } },
    }));
    expect(prisma.whatsAppThread.findMany).not.toHaveBeenCalled();
    expect(prisma.whatsAppMessage.create.mock.calls[0][0].data.to).toBe('919876543210');
    expect(cronRegistry.runTick).toHaveBeenCalledWith('whatsappOutboundEngine', 'manual');
  });
});

describe('GET /templates — active Meta account verification', () => {
  test('annotates stale approvals so the picker cannot present them as sendable', async () => {
    const syncedAt = new Date('2026-12-03T13:00:00.000Z');
    prisma.whatsAppTemplate.findMany.mockResolvedValue([
      { id: 1, name: 'new_lead', status: 'APPROVED', lastSyncedAt: new Date('2026-12-03T12:00:00.000Z') },
      { id: 2, name: 'hello_world', status: 'APPROVED', lastSyncedAt: syncedAt },
    ]);
    prisma.whatsAppConfig.findFirst.mockResolvedValue({
      provider: 'meta_cloud',
      businessAccountId: 'waba-current',
      phoneNumberId: 'meta-number-2',
      settings: JSON.stringify({ templateSync: {
        businessAccountId: 'waba-current',
        phoneNumberId: 'meta-number-2',
        syncedAt: syncedAt.toISOString(),
      } }),
    });

    const res = await request(makeApp()).get('/api/whatsapp/templates');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject([
      { name: 'new_lead', isAvailableForCurrentAccount: false, requiresMetaSync: false, missingFromCurrentAccountSync: true },
      { name: 'hello_world', isAvailableForCurrentAccount: true, requiresMetaSync: false },
    ]);
  });
});

// ─── Threads — assignment + snooze validation (Wave-2 KK) ──────────────────

describe('POST /threads/:id/assign — RBAC for cross-assign', () => {
  test('role=USER cannot cross-assign to a different user (403)', async () => {
    const app = makeApp({ role: 'USER', userId: 5, tenantId: 1 });
    const res = await request(app)
      .post('/api/whatsapp/threads/42/assign')
      .send({ targetUserId: 99 }); // not self → cross-assign attempt

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/Only managers can assign threads/i);
    // Never reached the thread fetch — guard tripped first.
    expect(prisma.whatsAppThread.findFirst).not.toHaveBeenCalled();
  });
});

describe('POST /threads/:id/snooze — validation', () => {
  test('400 when `until` is missing', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/threads/1/snooze')
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/until is required/i);
  });

  test('400 when `until` is in the past', async () => {
    const app = makeApp();
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const res = await request(app)
      .post('/api/whatsapp/threads/1/snooze')
      .send({ until: past });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/must be in the future/i);
  });

  test('400 when `until` is an invalid ISO string', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/threads/1/snooze')
      .send({ until: 'not-a-date' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/valid ISO datetime/i);
  });
});

// ─── Opt-outs — validation + DPDP §11 (Wave-2 KK) ───────────────────────────

describe('POST /opt-outs — manager-only, validation', () => {
  test('400 when contactPhone is missing', async () => {
    const app = makeApp({ role: 'ADMIN' });
    const res = await request(app)
      .post('/api/whatsapp/opt-outs')
      .send({ reason: 'USER_REQUESTED' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/contactPhone is required/i);
  });
});

describe('DELETE /opt-outs/:id — DPDP §11 reason-required', () => {
  test('400 REASON_REQUIRED when reason < 10 chars', async () => {
    const app = makeApp({ role: 'ADMIN' });
    const res = await request(app)
      .delete('/api/whatsapp/opt-outs/1')
      .send({ reason: 'too short' }); // 9 chars
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('REASON_REQUIRED');
    expect(res.body.error).toMatch(/DPDP/);
    // Never reached the opt-out fetch.
    expect(prisma.whatsAppOptOut.findFirst).not.toHaveBeenCalled();
  });
});

// ─── Templates CRUD ─────────────────────────────────────────────────────────

describe('POST /templates — validation', () => {
  test('uploads a PDF sample and submits the returned handle for review', async () => {
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ appId: '123', businessAccountId: 'waba', accessToken: 'token' });
    const upload = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'upload:abc' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ h: 'review-handle' }) });
    providerMod.submitTemplateToMeta.mockResolvedValue({ ok: true, data: { id: 'template' } });
    try {
      const res = await request(makeApp()).post('/api/whatsapp/templates')
        .field('name', 'visit_guide').field('body', 'Your guide').field('headerType', 'DOCUMENT')
        .attach('file', Buffer.from('%PDF-1.7 sample'), { filename: 'guide.pdf', contentType: 'application/pdf' });
      expect(res.status).toBe(201);
      expect(upload).toHaveBeenCalledTimes(2);
      expect(providerMod.submitTemplateToMeta).toHaveBeenCalledWith(expect.objectContaining({
        mediaHeader: { format: 'DOCUMENT', handle: 'review-handle' },
      }));
    } finally { upload.mockRestore(); }
  });
  test('400 when name or body is missing', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/templates')
      .send({ name: 'welcome' }); // missing body
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/name and body are required/i);
  });

  test('returns a specific code when the template name and language already exist in Meta', async () => {
    prisma.whatsAppConfig.findFirst.mockResolvedValue({
      businessAccountId: 'waba-1',
      accessToken: 'token-1',
    });
    providerMod.submitTemplateToMeta.mockResolvedValue({
      ok: false,
      code: 100,
      subcode: 2388024,
      userTitle: 'Content in this language already exists',
      error: 'There is already English (US) content for this template.',
    });

    const res = await request(makeApp())
      .post('/api/whatsapp/templates')
      .send({ name: 'generic_new_lead_pickup_plot', body: 'Hi {{1}}, welcome to our team.' });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('META_TEMPLATE_ALREADY_EXISTS');
    expect(prisma.whatsAppTemplate.create).not.toHaveBeenCalled();
  });

  test('rejects a local duplicate name before submitting the template to Meta', async () => {
    prisma.whatsAppTemplate.findFirst.mockResolvedValueOnce({ id: 40, name: 'welcome' });

    const res = await request(makeApp())
      .post('/api/whatsapp/templates')
      .send({ name: 'welcome', body: 'Hi {{1}}, welcome to our team.' });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: 'A WhatsApp template with this name already exists',
      code: 'TEMPLATE_NAME_EXISTS',
    });
    expect(prisma.whatsAppTemplate.findFirst).toHaveBeenCalledWith({
      where: { tenantId: 1, name: 'welcome' },
      select: { id: true },
    });
    expect(prisma.whatsAppConfig.findFirst).not.toHaveBeenCalled();
    expect(providerMod.submitTemplateToMeta).not.toHaveBeenCalled();
    expect(prisma.whatsAppTemplate.create).not.toHaveBeenCalled();
  });

  test('stores an automation category separately from Meta template category', async () => {
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ businessAccountId: 'waba-1', accessToken: 'token-1' });
    providerMod.submitTemplateToMeta.mockResolvedValue({ ok: true, data: { id: 'meta-automation-1', status: 'PENDING' } });
    prisma.whatsAppTemplate.create.mockResolvedValue({ id: 51, purpose: 'AUTOMATION', purposeCategoryKey: 'serviceReminder' });

    const res = await request(makeApp())
      .post('/api/whatsapp/templates')
      .send({
        name: 'service_follow_up',
        body: 'Hello {{1}}, it is time to book again.',
        category: 'UTILITY',
        purpose: 'AUTOMATION',
        purposeCategoryKey: 'serviceReminder',
        buttons: [{ type: 'QUICK_REPLY', text: 'Book again' }],
      });

    expect(res.status).toBe(201);
    expect(prisma.whatsAppTemplate.create.mock.calls[0][0].data).toMatchObject({
      category: 'UTILITY',
      purpose: 'AUTOMATION',
      purposeCategoryKey: 'serviceReminder',
      purposeCategoryName: 'Service reminder',
      buttons: JSON.stringify([{ type: 'QUICK_REPLY', text: 'Book again' }]),
    });
    expect(providerMod.submitTemplateToMeta.mock.calls[0][0].buttons).toEqual([
      { type: 'QUICK_REPLY', text: 'Book again' },
    ]);
  });

  test('stores a reusable campaign category without a campaign record', async () => {
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ businessAccountId: 'waba-1', accessToken: 'token-1' });
    providerMod.submitTemplateToMeta.mockResolvedValue({ ok: true, data: { id: 'meta-promotion-1', status: 'PENDING' } });
    prisma.whatsAppTemplate.create.mockResolvedValue({ id: 52 });
    const res = await request(makeApp())
      .post('/api/whatsapp/templates')
      .send({ name: 'promotion', body: 'Welcome!', purpose: 'CAMPAIGN', purposeCategoryKey: 'campaign:promotion-general' });

    expect(res.status).toBe(201);
    expect(prisma.whatsAppTemplate.create.mock.calls[0][0].data).toMatchObject({
      purposeCategoryKey: 'campaign:promotion-general', purposeCategoryName: 'Promotion – General',
    });
    expect(prisma.campaign.findFirst).not.toHaveBeenCalled();
  });

  test('resolves campaign category names from WhatsApp campaigns in the same tenant', async () => {
    prisma.campaign.findFirst.mockResolvedValue({ id: 72, name: 'Winter wellness follow-up' });
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ businessAccountId: 'waba-1', accessToken: 'token-1' });
    providerMod.submitTemplateToMeta.mockResolvedValue({ ok: true, data: { id: 'meta-campaign-1', status: 'PENDING' } });
    prisma.whatsAppTemplate.create.mockResolvedValue({ id: 52 });

    const res = await request(makeApp({ tenantId: 8 }))
      .post('/api/whatsapp/templates')
      .send({
        name: 'winter_campaign_message',
        body: 'Hello {{1}}, see our update.',
        purpose: 'CAMPAIGN',
        purposeCategoryKey: 'campaign:72',
      });

    expect(res.status).toBe(201);
    expect(prisma.campaign.findFirst).toHaveBeenCalledWith({
      where: { id: 72, tenantId: 8, channel: 'WHATSAPP' },
      select: { id: true, name: true },
    });
    expect(prisma.whatsAppTemplate.create.mock.calls[0][0].data).toMatchObject({
      purpose: 'CAMPAIGN',
      purposeCategoryKey: 'campaign:72',
      purposeCategoryName: 'Winter wellness follow-up',
    });
  });

  test('rejects automation category keys that are not one of the seven Wellness automations', async () => {
    const res = await request(makeApp())
      .post('/api/whatsapp/templates')
      .send({ name: 'invalid_automation', body: 'Hello', purpose: 'AUTOMATION', purposeCategoryKey: 'zap' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_AUTOMATION_CATEGORY');
    expect(prisma.whatsAppConfig.findFirst).not.toHaveBeenCalled();
  });
});

describe('PUT /templates/:id — tenant isolation', () => {
  test('404 when template is in another tenant (tenantId filter pinned)', async () => {
    // findFirst returns null because the tenant filter excludes the template.
    prisma.whatsAppTemplate.findFirst.mockResolvedValue(null);

    const app = makeApp({ tenantId: 1 });
    const res = await request(app)
      .put('/api/whatsapp/templates/999')
      .send({ name: 'cross-tenant-name' });

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/Template not found/i);
    // The existence check WAS run with tenantId in the filter — pin it.
    const findArgs = prisma.whatsAppTemplate.findFirst.mock.calls[0][0];
    expect(findArgs.where.tenantId).toBe(1);
  });

  test('rejects a name already used by another WhatsApp template', async () => {
    prisma.whatsAppTemplate.findFirst
      .mockResolvedValueOnce({ id: 41, name: 'old_name' })
      .mockResolvedValueOnce({ id: 42, name: 'welcome' });

    const res = await request(makeApp({ tenantId: 1 }))
      .put('/api/whatsapp/templates/41')
      .send({ name: 'welcome' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('TEMPLATE_NAME_EXISTS');
    expect(prisma.whatsAppTemplate.findFirst).toHaveBeenNthCalledWith(2, {
      where: { tenantId: 1, name: 'welcome', id: { not: 41 } },
      select: { id: true },
    });
    expect(prisma.whatsAppTemplate.update).not.toHaveBeenCalled();
  });
});

// ─── GET /config — settings.manage gate + masking (#651) ───────────────────

describe('DELETE /templates/:id — durable Meta deletion', () => {
  test('deletes a Meta-backed template remotely before deleting its CRM row', async () => {
    prisma.whatsAppTemplate.findFirst.mockResolvedValue({ id: 41, name: 'old_notice', metaTemplateId: 'meta-41' });
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ businessAccountId: 'waba-1', accessToken: 'token-1' });
    providerMod.deleteTemplateFromMeta.mockResolvedValue({ ok: true, data: { success: true } });
    prisma.whatsAppTemplate.delete.mockResolvedValue({ id: 41 });

    const res = await request(makeApp()).delete('/api/whatsapp/templates/41');

    expect(res.status).toBe(200);
    expect(providerMod.deleteTemplateFromMeta).toHaveBeenCalledWith({ wabaId: 'waba-1', accessToken: 'token-1', name: 'old_notice' });
    expect(prisma.whatsAppTemplate.delete).toHaveBeenCalledWith({ where: { id: 41 } });
    expect(res.body.message).toBe('Template deleted from Meta and CRM');
  });

  test('keeps the CRM row when Meta deletion fails so the state stays consistent', async () => {
    prisma.whatsAppTemplate.findFirst.mockResolvedValue({ id: 42, name: 'active_notice', metaTemplateId: 'meta-42' });
    prisma.whatsAppConfig.findFirst.mockResolvedValue({ businessAccountId: 'waba-1', accessToken: 'token-1' });
    providerMod.deleteTemplateFromMeta.mockResolvedValue({ ok: false, error: 'Meta permission denied' });

    const res = await request(makeApp()).delete('/api/whatsapp/templates/42');

    expect(res.status).toBe(502);
    expect(res.body.code).toBe('META_TEMPLATE_DELETE_FAILED');
    expect(prisma.whatsAppTemplate.delete).not.toHaveBeenCalled();
  });

  test('preserves local-only template deletion without requiring Meta configuration', async () => {
    prisma.whatsAppTemplate.findFirst.mockResolvedValue({ id: 43, name: 'local_notice', metaTemplateId: null });
    prisma.whatsAppTemplate.delete.mockResolvedValue({ id: 43 });

    const res = await request(makeApp()).delete('/api/whatsapp/templates/43');

    expect(res.status).toBe(200);
    expect(providerMod.deleteTemplateFromMeta).not.toHaveBeenCalled();
    expect(prisma.whatsAppConfig.findFirst).not.toHaveBeenCalled();
    expect(prisma.whatsAppTemplate.delete).toHaveBeenCalledWith({ where: { id: 43 } });
  });
});

describe('GET /config — settings.manage + masked credentials (#651)', () => {
  test('caller without settings.manage → 403 RBAC_DENIED', async () => {
    const app = makeApp({ role: 'USER' });
    const res = await request(app).get('/api/whatsapp/config');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('RBAC_DENIED');
    // Never reached prisma.
    expect(prisma.whatsAppConfig.findMany).not.toHaveBeenCalled();
  });

  test('custom Wellness staff with settings.manage can view the current Meta configuration', async () => {
    const previousUserRole = prisma.userRole;
    prisma.userRole = {
      ...(previousUserRole || {}),
      findMany: vi.fn().mockResolvedValue([{
        role: { permissions: [{ module: 'settings', action: 'manage' }] },
      }]),
    };
    permissionModule.clearAllCache();
    prisma.whatsAppConfig.findMany.mockResolvedValue([]);

    try {
      const app = makeApp({ role: 'USER' });
      const res = await request(app).get('/api/whatsapp/config');

      expect(res.status).toBe(200);
      expect(prisma.whatsAppConfig.findMany).toHaveBeenCalled();
    } finally {
      prisma.userRole = previousUserRole;
      permissionModule.clearAllCache();
    }
  });

  test('returns masked {configured,last4} shape for accessToken + webhookVerifyToken', async () => {
    prisma.whatsAppConfig.findMany.mockResolvedValue([
      {
        id: 1,
        provider: 'meta_cloud',
        phoneNumberId: '1234567890',
        businessAccountId: 'BA9999',
        accessToken: 'super-secret-plaintext-access-token-a3f1',
        webhookVerifyToken: 'webhook-verify-secret-7890',
        isActive: true,
        tenantId: 1,
      },
    ]);

    const app = makeApp({ role: 'ADMIN' });
    const res = await request(app).get('/api/whatsapp/config');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body[0].provider).toBe('meta_cloud');
    // Plaintext NEVER round-trips — accessToken is the {configured,last4} shape.
    expect(typeof res.body[0].accessToken).toBe('object');
    expect(res.body[0].accessToken.configured).toBe(true);
    expect(res.body[0].accessToken.last4).toMatch(/^\*\*\*\*/);
    expect(res.body[0].webhookVerifyToken.configured).toBe(true);
    expect(res.body[0].webhookVerifyToken.last4).toMatch(/^\*\*\*\*/);
    // Non-secret fields pass through verbatim.
    expect(res.body[0].phoneNumberId).toBe('1234567890');
    expect(res.body[0].businessAccountId).toBe('BA9999');
  });
});

// ─── Webhook (NO AUTH) ──────────────────────────────────────────────────────

// ─── Webhook handlers on routes/whatsapp.js are TOMBSTONES (P1) ─────────────
//
// The real Meta webhook handlers were extracted to routes/whatsapp_webhook.js
// and are mounted in server.js BEFORE the global express.json() so the raw
// body survives X-Hub-Signature-256 verification. The handlers that remain
// in routes/whatsapp.js are deliberate tombstones that respond
// 503 WEBHOOK_MOUNT_ORDER if they ever execute — that response only happens
// when server.js's mount order is wrong.
//
// This test file mounts JUST routes/whatsapp.js, so requests to
// /api/whatsapp/webhook hit the tombstones. Pin that tombstone response
// shape so a regression that silently re-introduces a real-but-now-duplicate
// webhook implementation in routes/whatsapp.js gets caught here.

describe('GET /webhook — tombstone (real handler lives in routes/whatsapp_webhook.js)', () => {
  test('503 WEBHOOK_MOUNT_ORDER — tombstone fires when mount order is wrong', async () => {
    const app = makeApp();
    const res = await request(app)
      .get('/api/whatsapp/webhook')
      .query({
        'hub.mode': 'subscribe',
        'hub.verify_token': 'WRONG-TOKEN',
        'hub.challenge': 'abc123',
      });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('WEBHOOK_MOUNT_ORDER');
    expect(res.body.error).toMatch(/Webhook routing misconfigured/i);
  });
});

describe('POST /webhook — tombstone (real handler lives in routes/whatsapp_webhook.js)', () => {
  test('503 WEBHOOK_MOUNT_ORDER + does not touch the message table', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/webhook')
      .send({
        object: 'instagram_business_account', // not whatsapp_business_account
        entry: [{ changes: [{ field: 'messages', value: { messages: [] } }] }],
      });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('WEBHOOK_MOUNT_ORDER');
    // The tombstone returns before any DB work — no rows written.
    expect(prisma.whatsAppMessage.create).not.toHaveBeenCalled();
  });
});

// ─── POST /threads/bulk-delete (batch conversation delete) ──────────────────
//
// Pins the contract the inbox rail's "select N chats → Delete" depends on:
// Permission-gated, tenant-scoped on the READ (so a foreign id can never reach the
// delete), partial-success buckets, the 100-id cap, and one audit row per
// deleted thread.
describe('POST /threads/bulk-delete — permission gate', () => {
  function armDeleteMocks() {
    prisma.whatsAppMessage.deleteMany = vi.fn().mockResolvedValue({ count: 12 });
    prisma.whatsAppThread.deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    prisma.$transaction = vi.fn((ops) => Promise.all(ops));
  }

  test('400 INVALID_IDS when ids is not an array', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/threads/bulk-delete')
      .send({ ids: 'all' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_IDS');
  });

  test('400 EMPTY_IDS on an empty array', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/threads/bulk-delete')
      .send({ ids: [] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('EMPTY_IDS');
  });

  test('400 TOO_MANY_IDS above the 100-id cap', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/threads/bulk-delete')
      .send({ ids: Array.from({ length: 101 }, (_, i) => i + 1) });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TOO_MANY_IDS');
  });

  test('400 INVALID_IDS when an id is not an integer', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/whatsapp/threads/bulk-delete')
      .send({ ids: [1, 'optout-4'] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_IDS');
  });

  test('403 for a caller without whatsapp.delete', async () => {
    const app = makeApp({ role: 'USER' });
    const res = await request(app)
      .post('/api/whatsapp/threads/bulk-delete')
      .send({ ids: [1, 2] });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
    expect(prisma.whatsAppThread.findMany).not.toHaveBeenCalled();
  });

  test('deletes the tenant\u2019s threads, dedupes, and buckets unknown ids as notFound', async () => {
    armDeleteMocks();
    prisma.whatsAppThread.findMany.mockResolvedValue([
      { id: 1, contactPhone: '+911111111111' },
      { id: 2, contactPhone: '+922222222222' },
    ]);

    const app = makeApp({ tenantId: 17, userId: 7, role: 'ADMIN' });
    const res = await request(app)
      .post('/api/whatsapp/threads/bulk-delete')
      // 1 is repeated — it must not be counted twice; 99 belongs to nobody.
      .send({ ids: [1, 2, 1, 99] });

    expect(res.status).toBe(200);
    expect(res.body.deleted).toEqual([1, 2]);
    expect(res.body.notFound).toEqual([99]);
    expect(res.body.deletedThreads).toBe(2);
    expect(res.body.deletedMessages).toBe(12);

    // Tenant scope is enforced on the read, and the delete only ever sees the
    // ids that read resolved — never the caller's raw list.
    expect(prisma.whatsAppThread.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [1, 2, 99] }, tenantId: 17 },
      }),
    );
    expect(prisma.whatsAppMessage.deleteMany).toHaveBeenCalledWith({
      where: { threadId: { in: [1, 2] }, tenantId: 17 },
    });
    expect(prisma.whatsAppThread.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: [1, 2] }, tenantId: 17 },
    });

    // One audit row per thread, same entity/action as the single delete.
    expect(auditMod.writeAudit).toHaveBeenCalledTimes(2);
    expect(auditMod.writeAudit).toHaveBeenCalledWith(
      'WhatsAppThread', 'DELETE', 1, 7, 17,
      expect.objectContaining({ contactPhone: '+911111111111', bulk: true }),
    );
  });

  test('a batch of only foreign ids deletes nothing and never opens a transaction', async () => {
    armDeleteMocks();
    prisma.whatsAppThread.findMany.mockResolvedValue([]); // all on another tenant

    const app = makeApp({ tenantId: 17 });
    const res = await request(app)
      .post('/api/whatsapp/threads/bulk-delete')
      .send({ ids: [501, 502] });

    expect(res.status).toBe(200);
    expect(res.body.deleted).toEqual([]);
    expect(res.body.notFound).toEqual([501, 502]);
    expect(res.body.deletedThreads).toBe(0);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.whatsAppThread.deleteMany).not.toHaveBeenCalled();
    expect(auditMod.writeAudit).not.toHaveBeenCalled();
  });
});

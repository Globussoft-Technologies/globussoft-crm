// @ts-check
/**
 * Unit tests for backend/routes/contacts.js — PATCH /api/contacts/:id.
 *
 * Bug: /converted-leads "Revert to Lead" (and the bulk status chips) issue
 * `PATCH /api/contacts/:id` with a partial `{ status }` body, but the router
 * only ever registered `PUT /:id`. Express fell through to the /api catch-all
 * in server.js, so every revert failed with the toast
 * "Failed to update status: Endpoint not found" (404 API_ROUTE_NOT_FOUND).
 *
 * The fix registers the existing update handler under BOTH verbs — the body
 * was already validated as a partial update (isUpdate:true) and spread into
 * `prisma.contact.update`, so PATCH is the semantically correct verb and PUT
 * has to keep working for every existing caller.
 *
 * Why a separate file (not appended to contacts.test.js)
 * -----------------------------------------------------
 * contacts.test.js pins the broad CRUD + auth surface via PUT. This file is a
 * tight pin on the verb registration itself — that PATCH resolves at all, and
 * that it shares one handler with PUT rather than drifting into a second
 * partial implementation.
 *
 * Coverage (6 cases)
 * ------------------
 *   1. PATCH /:id with { status: 'Lead' } -> 200 + status written (the revert)
 *   2. PATCH and PUT produce an identical prisma.update argument (one handler)
 *   3. PATCH /:id with an unknown status -> 400 (validator still runs)
 *   4. PATCH /:id on a missing contact -> 404 "Contact not found", NOT the
 *      server-level "Endpoint not found"
 *   5. PATCH /:id is still tenant-scoped
 *   6. PATCH /:id emits lead.stage_changed when the status actually changes
 *
 * Mocking strategy mirrors backend/test/routes/contacts-billing-state.test.js.
 */
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import prisma from '../../lib/prisma.js';

const requireCJS = createRequire(import.meta.url);
const permissionModule = requireCJS('../../middleware/requirePermission');
const Module = requireCJS('node:module');

const writeAuditMock = vi.fn().mockResolvedValue(undefined);
const diffFieldsMock = vi.fn().mockReturnValue({});
const auditPath = requireCJS.resolve('../../lib/audit.js');
Module._cache[auditPath] = {
  id: auditPath,
  filename: auditPath,
  loaded: true,
  exports: { writeAudit: writeAuditMock, diffFields: diffFieldsMock },
};

const emitEventMock = vi.fn(() => Promise.resolve());
const eventBusPath = requireCJS.resolve('../../lib/eventBus.js');
Module._cache[eventBusPath] = {
  id: eventBusPath,
  filename: eventBusPath,
  loaded: true,
  exports: { emitEvent: emitEventMock, onEvent: () => {} },
};

const deliverWebhooksMock = vi.fn().mockResolvedValue(undefined);
const webhookPath = requireCJS.resolve('../../lib/webhookDelivery.js');
Module._cache[webhookPath] = {
  id: webhookPath,
  filename: webhookPath,
  loaded: true,
  exports: { deliverWebhooks: deliverWebhooksMock },
};

const findDuplicateMock = vi.fn().mockResolvedValue(null);
const dedupPath = requireCJS.resolve('../../utils/deduplication.js');
Module._cache[dedupPath] = {
  id: dedupPath,
  filename: dedupPath,
  loaded: true,
  exports: {
    findDuplicateContactFull: findDuplicateMock,
    normalizePhone: (p) => (p ? String(p).replace(/[^0-9]/g, '') : null),
    computeDuplicateGroupKey: (a, rest) => `key:${[a, ...rest].sort().join(',')}`,
  },
};

const leadSlaPath = requireCJS.resolve('../../lib/leadSla.js');
try {
  Module._cache[leadSlaPath] = {
    id: leadSlaPath,
    filename: leadSlaPath,
    loaded: true,
    exports: { markFirstResponseIfNeeded: vi.fn().mockResolvedValue(undefined) },
  };
} catch (_e) { /* ignore */ }

const fieldFilterPath = requireCJS.resolve('../../middleware/fieldFilter.js');
Module._cache[fieldFilterPath] = {
  id: fieldFilterPath,
  filename: fieldFilterPath,
  loaded: true,
  exports: {
    filterReadFields: async (rows) => rows,
    filterWriteFields: async (body) => body,
  },
};

const audienceCtrlPath = requireCJS.resolve('../../controllers/audienceController.js');
try {
  Module._cache[audienceCtrlPath] = {
    id: audienceCtrlPath,
    filename: audienceCtrlPath,
    loaded: true,
    exports: { getContactsByStatus: (_req, res) => res.json([]) },
  };
} catch (_e) { /* ignore */ }

const authMw = requireCJS('../../middleware/auth');
authMw.verifyToken = (_req, _res, next) => next();
authMw.verifyRole = (_roles) => (_req, _res, next) => next();

prisma.contact = prisma.contact || {};
prisma.contact.findFirst = vi.fn();
prisma.contact.findUnique = vi.fn();
prisma.contact.update = vi.fn();
prisma.activity = prisma.activity || {};
prisma.activity.create = vi.fn();
prisma.activity.findMany = vi.fn();
prisma.activity.count = vi.fn();
prisma.activity.findFirst = vi.fn();
prisma.activity.update = vi.fn();
prisma.auditLog = prisma.auditLog || {};
prisma.auditLog.findMany = vi.fn();
prisma.callLog = prisma.callLog || {};
prisma.callLog.findMany = vi.fn();
prisma.callLog.count = vi.fn();
prisma.task = prisma.task || {};
prisma.task.findMany = vi.fn();
prisma.task.count = vi.fn();
prisma.$transaction = vi.fn();
prisma.patient = prisma.patient || {};
prisma.patient.findFirst = vi.fn().mockResolvedValue(null);
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'wellness' });
prisma.tenantSetting = { ...(prisma.tenantSetting || {}), findUnique: vi.fn().mockResolvedValue(null) };
prisma.wallet = prisma.wallet || {};
prisma.wallet.findFirst = vi.fn().mockResolvedValue(null);
prisma.webhook = prisma.webhook || {};
prisma.webhook.findMany = vi.fn().mockResolvedValue([]);

import express from 'express';
import request from 'supertest';
const contactsRouter = requireCJS('../../routes/contacts');

const TENANT_ID = 1;
const USER_ID = 7;
const CONTACT_ID = 4242;

function makeApp({ role = 'ADMIN', vertical = 'generic' } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId: USER_ID, tenantId: TENANT_ID, role, vertical };
    next();
  });
  app.use('/api/contacts', contactsRouter);
  // Mirror server.js's /api catch-all so a missing verb registration surfaces
  // here exactly as it does in the browser ("Endpoint not found") instead of
  // as Express's default HTML 404.
  app.use('/api', (_req, res) => res.status(404).json({
    error: 'Endpoint not found',
    code: 'API_ROUTE_NOT_FOUND',
  }));
  return app;
}

const prospect = {
  id: CONTACT_ID,
  name: 'Isabella Rossi',
  email: 'isabella@milandesign.it',
  status: 'Prospect',
  assignedToId: null,
  phone: null,
  tenantId: TENANT_ID,
};

beforeEach(() => {
  permissionModule.PERMISSION_CACHE.delete(`${TENANT_ID}::${USER_ID}`);
  prisma.contact.findFirst.mockReset().mockResolvedValue(null);
  prisma.contact.findUnique.mockReset().mockResolvedValue(null);
  prisma.contact.update.mockReset();
  prisma.activity.create.mockReset().mockResolvedValue({});
  prisma.activity.findMany.mockReset().mockResolvedValue([]);
  prisma.activity.count.mockReset().mockResolvedValue(0);
  prisma.activity.findFirst.mockReset().mockResolvedValue(null);
  prisma.activity.update.mockReset();
  prisma.auditLog.findMany.mockReset().mockResolvedValue([]);
  prisma.callLog.findMany.mockReset().mockResolvedValue([]);
  prisma.callLog.count.mockReset().mockResolvedValue(0);
  prisma.$transaction.mockReset().mockImplementation(async (callback) => callback(prisma));
  prisma.patient.findFirst.mockReset().mockResolvedValue(null);
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ vertical: 'wellness' });
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.wallet.findFirst.mockReset().mockResolvedValue(null);
  prisma.webhook.findMany.mockReset().mockResolvedValue([]);
  writeAuditMock.mockReset().mockResolvedValue(undefined);
  diffFieldsMock.mockReset().mockReturnValue({});
  emitEventMock.mockReset().mockImplementation(() => Promise.resolve());
  deliverWebhooksMock.mockReset().mockResolvedValue(undefined);
  findDuplicateMock.mockReset().mockResolvedValue(null);
});

describe('custom Generic lead statuses', () => {
  const stages = [{ id: 'follow-up', title: 'Follow up', options: [{ id: 'follow-up', label: 'Follow up', status: 'Follow up', negative: false }] }];

  test('saves a configured custom status and its stage with tenant-scoped configuration', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.contact.findFirst.mockResolvedValue(prospect);
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify(stages) });
    prisma.contact.update.mockResolvedValue({ ...prospect, status: 'Follow up', lifecycleStageKey: 'follow-up' });
    const res = await request(makeApp()).patch(`/api/contacts/${CONTACT_ID}`).send({ status: 'Follow up', lifecycleStageKey: 'follow-up', leadStatusStages: true });
    expect(res.status).toBe(200);
    expect(prisma.tenantSetting.findUnique).toHaveBeenCalledWith({ where: { tenantId_key: { tenantId: TENANT_ID, key: 'generic.leadStatusStages' } }, select: { value: true } });
    expect(prisma.contact.update.mock.calls[0][0].data).toMatchObject({ status: 'Follow up', lifecycleStageKey: 'follow-up' });
    expect(prisma.contact.update.mock.calls[0][0].data).not.toHaveProperty('leadStatusStages');
  });

  test('rejects a custom status from another tenant or a deleted configuration', async () => {
    prisma.contact.findFirst.mockResolvedValue(prospect);
    const res = await request(makeApp()).patch(`/api/contacts/${CONTACT_ID}`).send({ status: 'Follow up' });
    expect(res.status).toBe(400);
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  test.each(['travel', 'wellness'])('keeps %s status validation unchanged', async (vertical) => {
    prisma.contact.findFirst.mockResolvedValue({ ...prospect, assignedToId: USER_ID });
    const res = await request(makeApp({ vertical })).patch(`/api/contacts/${CONTACT_ID}`).send({ status: 'Follow up' });
    expect(res.status).toBe(400);
    expect(prisma.tenantSetting.findUnique).not.toHaveBeenCalled();
  });

  test('rejects a status which does not match the selected lead stage', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.contact.findFirst.mockResolvedValue(prospect);
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify(stages) });
    const res = await request(makeApp()).patch(`/api/contacts/${CONTACT_ID}`).send({ status: 'Lead', lifecycleStageKey: 'follow-up', leadStatusStages: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('LIFECYCLE_STATUS_MISMATCH');
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/contacts/:id — revert a converted lead', () => {
  test('Generic CRM normalizes a frontend New status update to backend Lead', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.contact.update.mockResolvedValueOnce({ ...prospect, status: 'Lead' });

    const res = await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}`)
      .send({ status: 'New' });

    expect(res.status).toBe(200);
    expect(prisma.contact.update.mock.calls[0][0].data.status).toBe('Lead');
  });

  test('case 1: { status: "Lead" } resolves and writes the status', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.contact.update.mockResolvedValueOnce({ ...prospect, status: 'Lead' });

    const res = await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}`)
      .send({ status: 'Lead' });

    expect(res.status).toBe(200);
    expect(res.body.error).toBeUndefined();
    expect(prisma.contact.update).toHaveBeenCalledOnce();
    const call = prisma.contact.update.mock.calls[0][0];
    expect(call.where).toEqual({ id: CONTACT_ID });
    expect(call.data.status).toBe('Lead');
    expect(res.body.status).toBe('Lead');
  });

  test('case 2: PATCH and PUT share one handler — identical update argument', async () => {
    prisma.contact.findFirst.mockResolvedValue(prospect);
    prisma.contact.update.mockResolvedValue({ ...prospect, status: 'Customer' });

    const app = makeApp();
    await request(app).patch(`/api/contacts/${CONTACT_ID}`).send({ status: 'Customer' });
    const patchArg = prisma.contact.update.mock.calls[0][0];

    prisma.contact.update.mockClear();
    await request(app).put(`/api/contacts/${CONTACT_ID}`).send({ status: 'Customer' });
    const putArg = prisma.contact.update.mock.calls[0][0];

    expect(patchArg).toEqual(putArg);
  });

  test('case 3: unknown status returns 400 — the validator still runs on PATCH', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);

    const res = await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}`)
      .send({ status: 'NotAStatus' });

    expect(res.status).toBe(400);
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  test('case 4: missing contact returns "Contact not found", not "Endpoint not found"', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(null);

    const res = await request(makeApp())
      .patch('/api/contacts/999999')
      .send({ status: 'Lead' });

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Contact not found');
    expect(res.body.code).not.toBe('API_ROUTE_NOT_FOUND');
  });

  test('case 5: the lookup stays tenant-scoped', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(null);

    const res = await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}`)
      .send({ status: 'Lead' });

    expect(res.status).toBe(404);
    expect(prisma.contact.findFirst.mock.calls[0][0].where.tenantId).toBe(TENANT_ID);
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  test('case 6: a real status change still delivers lead.stage_changed', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.contact.update.mockResolvedValueOnce({ ...prospect, status: 'Lead' });

    await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}`)
      .send({ status: 'Lead' });

    const events = deliverWebhooksMock.mock.calls.map((c) => c[0]);
    expect(events).toContain('contact.updated');
    expect(events).toContain('lead.stage_changed');
    const stageCall = deliverWebhooksMock.mock.calls.find((c) => c[0] === 'lead.stage_changed');
    expect(stageCall[1].previousStatus).toBe('Prospect');
    expect(stageCall[1].status).toBe('Lead');
  });

  test('case 7: every lifecycle transition is recorded in Activities', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.contact.update.mockResolvedValueOnce({ ...prospect, status: 'Customer' });

    const res = await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}`)
      .send({ status: 'Customer' });

    expect(res.status).toBe(200);
    expect(prisma.activity.create).toHaveBeenCalledWith({
      data: {
        type: 'Lead Status updated',
        description: 'Updated from Prospect to Customer',
        contactId: CONTACT_ID,
        userId: USER_ID,
        tenantId: TENANT_ID,
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
    });
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });

  test('case 8: status mutation and lifecycle Activity share one transaction', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.contact.update.mockResolvedValueOnce({ ...prospect, status: 'Customer' });

    await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}`)
      .send({ status: 'Customer' });

    const transactionBody = prisma.$transaction.mock.calls[0][0];
    expect(transactionBody).toBeTypeOf('function');
    expect(prisma.contact.update).toHaveBeenCalledOnce();
    expect(prisma.activity.create).toHaveBeenCalledOnce();
  });

  test.each(['Churned', 'Junk'])('requires a reason before changing status to %s', async (status) => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);

    const res = await request(makeApp())
      .put(`/api/contacts/${CONTACT_ID}`)
      .send({ status });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TERMINAL_STATUS_REASON_REQUIRED');
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(prisma.activity.create).not.toHaveBeenCalled();
  });

  test('records a terminal-status reason and returns the authored Activity', async () => {
    const activity = {
      id: 91,
      type: 'Lead Status updated',
      description: 'Updated from Prospect to Churned. Reason: Budget was withdrawn',
      createdAt: '2026-11-16T08:30:00.000Z',
      user: { id: USER_ID, name: 'Yasin', email: 'yasin@example.com' },
    };
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.contact.update.mockResolvedValueOnce({ ...prospect, status: 'Churned' });
    prisma.activity.create.mockResolvedValueOnce(activity);

    const res = await request(makeApp())
      .put(`/api/contacts/${CONTACT_ID}`)
      .send({ status: 'Churned', lifecycleTransitionReason: '  Budget was withdrawn  ' });

    expect(res.status).toBe(200);
    expect(res.body.lifecycleActivity).toEqual(activity);
    expect(prisma.activity.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        description: 'Updated from Prospect to Churned. Reason: Budget was withdrawn',
        userId: USER_ID,
      }),
    }));
    expect(prisma.contact.update.mock.calls[0][0].data).not.toHaveProperty('lifecycleTransitionReason');
  });
});

describe('GET /api/contacts/:id/activities — deterministic pagination', () => {
  test('uses tenant scope, a unique ordering tie-breaker, and a total envelope', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.activity.findMany.mockResolvedValueOnce([{ id: 12 }, { id: 11 }]);
    prisma.activity.count.mockResolvedValueOnce(12);
    prisma.task.findMany.mockResolvedValueOnce([]);
    prisma.task.count.mockResolvedValueOnce(0);

    const res = await request(makeApp()).get(`/api/contacts/${CONTACT_ID}/activities?page=2&limit=5`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 12, page: 2, limit: 5, totalPages: 3 });
    expect(prisma.activity.findMany).toHaveBeenCalledWith({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID },
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 5,
      skip: 5,
    });
    expect(prisma.activity.count).toHaveBeenCalledWith({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID },
    });
  });

  test('filters the Wellness activity timeline to notes when requested', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.activity.findMany.mockResolvedValueOnce([{ id: 12, type: 'Note' }]);
    prisma.activity.count.mockResolvedValueOnce(1);

    const res = await request(makeApp()).get(`/api/contacts/${CONTACT_ID}/activities?page=1&limit=20&type=Note`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 1, page: 1, limit: 20, totalPages: 1 });
    expect(prisma.activity.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID, type: 'Note' },
      take: 20,
      skip: 0,
    }));
    expect(prisma.activity.count).toHaveBeenCalledWith({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID, type: 'Note' },
    });
  });

  test('excludes notes from the Wellness activity timeline when requested', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.activity.findMany.mockResolvedValueOnce([{ id: 13, type: 'Patient journey stage updated' }]);
    prisma.activity.count.mockResolvedValueOnce(1);

    const res = await request(makeApp()).get(`/api/contacts/${CONTACT_ID}/activities?page=1&limit=20&excludeType=Note`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ id: 13, type: 'Patient journey stage updated' }]);
    expect(prisma.activity.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID, type: { not: 'Note' } },
      take: 20,
      skip: 0,
    }));
    expect(prisma.activity.count).toHaveBeenCalledWith({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID, type: { not: 'Note' } },
    });
  });

  test('merges all Generic CRM CallLogs as Call activities', async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'generic' });
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.activity.findMany.mockResolvedValueOnce([
      { id: 12, type: 'Note', createdAt: '2026-09-22T10:00:00.000Z' },
    ]);
    prisma.callLog.findMany.mockResolvedValueOnce([
      {
        id: 77,
        contactId: CONTACT_ID,
        userId: USER_ID,
        provider: 'callified',
        status: 'INITIATED',
        createdAt: '2026-09-22T11:00:00.000Z',
      },
      {
        id: 78,
        contactId: CONTACT_ID,
        userId: USER_ID,
        provider: null,
        status: 'COMPLETED',
        createdAt: '2026-09-22T10:30:00.000Z',
      },
    ]);
    prisma.activity.count.mockResolvedValueOnce(1);
    prisma.callLog.count.mockResolvedValueOnce(2);
    prisma.task.findMany.mockResolvedValueOnce([]);
    prisma.task.count.mockResolvedValueOnce(0);

    const res = await request(makeApp()).get(`/api/contacts/${CONTACT_ID}/activities?page=1&limit=10`);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.data[0]).toMatchObject({
      id: 'callified-77',
      type: 'Call',
      description: 'Callified call initiated',
      contactId: CONTACT_ID,
      userId: USER_ID,
      provider: 'callified',
      status: 'INITIATED',
      callLogId: 77,
    });
    expect(res.body.data[1]).toMatchObject({
      id: 'crm-78',
      type: 'Call',
      description: 'CRM call completed',
      contactId: CONTACT_ID,
      userId: USER_ID,
      provider: 'crm',
      status: 'COMPLETED',
      callLogId: 78,
    });
    expect(prisma.callLog.findMany).toHaveBeenCalledWith({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
    });
  });

  test('merges historical Generic CRM tasks into the activity timeline', async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'generic' });
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.activity.findMany.mockResolvedValueOnce([]);
    prisma.activity.count.mockResolvedValueOnce(0);
    prisma.callLog.findMany.mockResolvedValueOnce([]);
    prisma.callLog.count.mockResolvedValueOnce(0);
    prisma.task.findMany.mockResolvedValueOnce([
      {
        id: 44,
        title: 'Historical follow-up',
        contactId: CONTACT_ID,
        userId: USER_ID,
        status: 'Pending',
        dueDate: '2026-11-12T10:00:00.000Z',
        createdAt: '2026-11-10T10:00:00.000Z',
      },
    ]);
    prisma.task.count.mockResolvedValueOnce(1);

    const res = await request(makeApp()).get(`/api/contacts/${CONTACT_ID}/activities?page=1&limit=10`);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.data[0]).toMatchObject({
      id: 'task-44',
      type: 'Task',
      description: 'Task created: Historical follow-up',
      contactId: CONTACT_ID,
      taskId: 44,
      status: 'Pending',
    });
    expect(prisma.task.findMany).toHaveBeenCalledWith({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
    });
  });

  test('bounds Generic activity sources to the requested merge window', async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'generic' });
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.activity.findMany.mockResolvedValueOnce([]);
    prisma.activity.count.mockResolvedValueOnce(250);
    prisma.callLog.findMany.mockResolvedValueOnce([]);
    prisma.callLog.count.mockResolvedValueOnce(150);
    prisma.task.findMany.mockResolvedValueOnce([]);
    prisma.task.count.mockResolvedValueOnce(0);

    const res = await request(makeApp()).get(`/api/contacts/${CONTACT_ID}/activities?page=3&limit=10`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 400, page: 3, limit: 10, totalPages: 40 });
    expect(prisma.activity.findMany).toHaveBeenCalledWith({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID },
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 30,
      skip: 0,
    });
    expect(prisma.callLog.findMany).toHaveBeenCalledWith({
      where: { contactId: CONTACT_ID, tenantId: TENANT_ID },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 30,
    });
  });
});

describe('GET /api/contacts/:id/lifecycle-history', () => {
  test('returns tenant-scoped lifecycle changes with actor and from/to details', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.activity.findMany.mockResolvedValueOnce([{
      id: 91,
      userId: USER_ID,
      description: 'Updated from Prospect to Churned. Reason: Budget was withdrawn',
      createdAt: new Date('2026-10-22T07:29:58.000Z'),
    }]);
    prisma.auditLog.findMany.mockResolvedValueOnce([
      {
        id: 88,
        createdAt: new Date('2026-10-22T07:30:00.000Z'),
        userId: USER_ID,
        user: { id: USER_ID, name: 'Rajesh Sharma', email: 'rajesh@example.com' },
        details: JSON.stringify({
          changedFields: {
            status: { from: 'Prospect', to: 'Churned' },
            lifecycleStageKey: { from: 'qualified', to: 'churned' },
          },
          lifecycleTransition: {
            fromStage: 'Qualified',
            toStage: 'Churned',
            fromStatus: 'Prospect',
            toStatus: 'Churned',
          },
        }),
      },
    ]);

    const res = await request(makeApp()).get(`/api/contacts/${CONTACT_ID}/lifecycle-history`);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.data[0]).toMatchObject({
      changedBy: { id: USER_ID, name: 'Rajesh Sharma', email: 'rajesh@example.com' },
      from: { stageKey: 'qualified', stage: 'Qualified', status: 'Prospect' },
      to: { stageKey: 'churned', stage: 'Churned', status: 'Churned' },
      reason: 'Budget was withdrawn',
    });
    expect(prisma.auditLog.findMany.mock.calls[0][0].where).toMatchObject({
      tenantId: TENANT_ID,
      entity: 'Contact',
      entityId: CONTACT_ID,
      action: 'UPDATE',
    });
    expect(prisma.activity.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, contactId: CONTACT_ID, type: 'Lead Status updated' },
      select: { id: true, userId: true, description: true, createdAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
  });

  test('does not read Generic status activities for another CRM vertical', async () => {
    permissionModule.PERMISSION_CACHE.set(`${TENANT_ID}::${USER_ID}`, {
      permissions: new Set(['leads.read']),
      timestamp: Date.now(),
      vertical: 'wellness',
    });
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.auditLog.findMany.mockResolvedValueOnce([{
      id: 89,
      createdAt: new Date('2026-10-22T07:30:00.000Z'),
      userId: USER_ID,
      user: { id: USER_ID, name: 'Wellness User', email: 'wellness@example.com' },
      details: JSON.stringify({ changedFields: { status: { from: 'Lead', to: 'Prospect' } } }),
    }]);

    const res = await request(makeApp({ vertical: 'wellness' })).get(`/api/contacts/${CONTACT_ID}/lifecycle-history`);

    expect(res.status).toBe(200);
    expect(res.body.data[0].reason).toBeNull();
    expect(prisma.activity.findMany).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/contacts/:id/activities/:activityId — edit note', () => {
  test('updates only the tenant-scoped Note description', async () => {
    const note = {
      id: 91,
      type: 'Note',
      description: 'Original note',
      contactId: CONTACT_ID,
      tenantId: TENANT_ID,
    };
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);
    prisma.activity.findFirst.mockResolvedValueOnce(note);
    prisma.activity.update.mockResolvedValueOnce({ ...note, description: 'Updated note' });

    const res = await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}/activities/${note.id}`)
      .send({ description: '  Updated note  ' });

    expect(res.status).toBe(200);
    expect(res.body.description).toBe('Updated note');
    expect(prisma.activity.findFirst).toHaveBeenCalledWith({
      where: {
        id: note.id,
        contactId: CONTACT_ID,
        tenantId: TENANT_ID,
        type: 'Note',
      },
    });
    expect(prisma.activity.update).toHaveBeenCalledWith({
      where: { id: note.id },
      data: { description: 'Updated note' },
    });
  });

  test('rejects an empty note without writing', async () => {
    const res = await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}/activities/91`)
      .send({ description: '   ' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('DESCRIPTION_REQUIRED');
    expect(prisma.activity.update).not.toHaveBeenCalled();
  });

  test('does not update a note outside the contact and tenant scope', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(prospect);

    const res = await request(makeApp())
      .patch(`/api/contacts/${CONTACT_ID}/activities/999`)
      .send({ description: 'Updated note' });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOTE_NOT_FOUND');
    expect(prisma.activity.update).not.toHaveBeenCalled();
  });
});

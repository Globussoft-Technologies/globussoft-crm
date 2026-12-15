// @ts-check
/**
 * Unit tests for backend/routes/deals.js — pin the Deal CRUD + pipeline
 * stage-transitions + win/loss + /stats contract against accidental regression.
 *
 * Why this file exists
 * ────────────────────
 * deals.js is a 633-LOC route surface that backs the Pipeline page, Dashboard
 * KPIs, and forecasting. Several historical issues are encoded in its
 * contract:
 *   - #188      — `parseInt('foo') ⇒ NaN` short-circuit at the param level
 *                 (return 400 INVALID_ID instead of leaking 500 on bare
 *                 GET /api/deals/funnel until that literal route exists).
 *   - #162 #173 — Stage is a closed enum
 *                 {lead, contacted, proposal, negotiation, won, lost};
 *                 unknown stage → 400 INVALID_STAGE.
 *   - #162 #168 — amount + probability bounds validation; bad inputs return
 *                 400, not 500.
 *   - #167      — DELETE is a SOFT delete (sets deletedAt); list endpoint
 *                 excludes soft-deleted unless ?includeDeleted=true; restore
 *                 is admin-gated and idempotent.
 *   - #173      — Terminal-stage state machine: once a deal is `won` or
 *                 `lost`, PUT-flipping the stage to anything else returns 422
 *                 INVALID_DEAL_TRANSITION (forecast / win-loss history are
 *                 frozen at terminal).
 *   - #567      — /stats returns the additive aggregate envelope
 *                 (totalDeals, totalValue, avgDealSize, winRate, byStage,
 *                 closedThisMonth, wonCount, wonValue, lostCount, lostValue,
 *                 expectedValue) computed over the FULL tenant population,
 *                 not a paginated window.
 *   - #588      — USER role sees own-deals only (ownerId scoped to
 *                 req.user.userId); ADMIN/MANAGER see full tenant aggregates.
 *
 * What this file pins
 * ───────────────────
 *   1. GET /         — tenant-scoping in `where`, soft-delete exclusion by
 *                      default, USER-role own-deals override.
 *   2. GET /:id      — happy path, 404 on missing, INVALID_ID param guard.
 *   3. POST /        — happy path (defaults currency from tenant), 400 on
 *                      missing title, 400 on invalid stage, 400 on negative
 *                      amount.
 *   4. PUT /:id      — happy update; terminal-stage 422 from `won`; 404 on
 *                      missing.
 *   5. POST /:id/won — flips to won, probability → 100, emits deal.won.
 *   6. POST /:id/lost — flips to lost, probability → 0, persists lostReason.
 *   7. DELETE /:id   — soft delete (sets deletedAt); idempotent on re-delete.
 *   8. GET /stats    — aggregate envelope shape; USER role narrows ownerId.
 *
 * Pattern reference: backend/test/routes/billing.test.js (a218f556) — same
 * auth-middleware-bypass + prisma-singleton-monkey-patch + eventBus stub
 * pattern. The route's CJS `require('../middleware/auth')` + destructured
 * `verifyToken` / `verifyRole` is replaced at module-load with pass-through
 * fns so we exercise route logic without minting JWTs. `req.user` is
 * injected by the test's express middleware.
 *
 * What this file does NOT cover (intentional, out of scope for ≥12 cases):
 *   - POST /:id/restore   — admin-gated undo of the soft-delete; symmetric to
 *                           DELETE/idempotent and covered by API-spec smoke.
 *   - PUT /:id/stage      — legacy backwards-compat shape; not used by the
 *                           current Pipeline UI which goes through PUT /:id.
 *   - GET /:id/timeline   — merged activity/email/call/task timeline; covered
 *                           by dedicated timeline integration specs.
 *   - includeDeleted=true — flag is read by GET /:id and GET / but assertion
 *                           value is small relative to setup overhead.
 */
import { describe, test, expect, beforeEach, vi } from 'vitest';

import prisma from '../../lib/prisma.js';
import { createRequire } from 'node:module';
const requireCJS = createRequire(import.meta.url);

// Patch the auth middleware BEFORE the deals router is required — the
// router does `const { verifyToken, verifyRole } = require(...)` at
// module-load, so the destructured reference captures whatever
// `authMw.{verifyToken,verifyRole}` points at THE MOMENT the route is
// required. Pass-through both so handlers see whatever req.user we inject.
const authMw = requireCJS('../../middleware/auth');
authMw.verifyToken = (_req, _res, next) => next();
authMw.verifyRole = () => (_req, _res, next) => next();

// Patch eventBus.emitEvent BEFORE the router is required so emit attempts
// from inside the route don't hit the real DB-backed workflow path. The
// route already wraps every emit in try/catch, but stubbing keeps the
// test output clean.
const eventBus = requireCJS('../../lib/eventBus');
eventBus.emitEvent = vi.fn().mockResolvedValue(undefined);

// Prisma singleton patching — replace the lazy delegates with bare vi.fn()
// surfaces. The route touches deal, activity, tenant, auditLog, and
// (transitively, via filterReadFields/filterWriteFields) fieldPermission.
prisma.deal = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
};
prisma.activity = {
  create: vi.fn(),
  findMany: vi.fn(),
  count: vi.fn(),
};
prisma.emailMessage = prisma.emailMessage || {};
prisma.emailMessage.findMany = vi.fn().mockResolvedValue([]);
prisma.callLog = prisma.callLog || {};
prisma.callLog.findMany = vi.fn().mockResolvedValue([]);
prisma.task = prisma.task || {};
prisma.task.findMany = vi.fn().mockResolvedValue([]);
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.currency = prisma.currency || {};
prisma.currency.findMany = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findUnique = vi.fn().mockResolvedValue({ role: 'ADMIN', subBrandAccess: null });
prisma.auditLog = {
  findFirst: vi.fn(),
  create: vi.fn(),
};
// fieldFilter helpers query this — return empty perms so they no-op.
prisma.fieldPermission = {
  findMany: vi.fn().mockResolvedValue([]),
};
// validateDealInput queries this to derive the tenant's allowed stage slugs.
// Empty list = only the LEGACY_DEAL_STAGES backstop applies, which preserves
// the historical generic-CRM enum (lead/contacted/proposal/negotiation/won/lost)
// for these unit tests.
prisma.pipelineStage = {
  findMany: vi.fn().mockResolvedValue([]),
};
prisma.tenantSetting = { findUnique: vi.fn() };
prisma.contact = prisma.contact || {};
prisma.contact.findFirst = vi.fn();

import express from 'express';
import request from 'supertest';
const dealsRouter = requireCJS('../../routes/deals');

function makeApp({ tenantId = 1, userId = 7, role = 'ADMIN' } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, role };
    next();
  });
  app.use('/api/deals', dealsRouter);
  return app;
}

beforeEach(() => {
  prisma.deal.findMany.mockReset();
  prisma.deal.findFirst.mockReset();
  prisma.deal.count.mockReset();
  prisma.deal.create.mockReset();
  prisma.deal.update.mockReset();
  prisma.activity.create.mockReset();
  prisma.activity.findMany.mockReset();
  prisma.activity.count.mockReset();
  prisma.tenant.findUnique.mockReset();
  prisma.currency.findMany.mockReset();
  prisma.auditLog.findFirst.mockReset();
  prisma.auditLog.create.mockReset();
  prisma.fieldPermission.findMany.mockReset();
  prisma.fieldPermission.findMany.mockResolvedValue([]);
  prisma.pipelineStage.findMany.mockReset();
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.contact.findFirst.mockReset();
  prisma.pipelineStage.findMany.mockResolvedValue([]);
  // Sensible defaults — happy-path resolves.
  prisma.auditLog.findFirst.mockResolvedValue(null);
  prisma.auditLog.create.mockResolvedValue({ id: 1 });
  prisma.activity.create.mockResolvedValue({ id: 100 });
  prisma.activity.findMany.mockResolvedValue([]);
  prisma.activity.count.mockResolvedValue(0);
  prisma.deal.count.mockResolvedValue(0);
  prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'USD' });
  prisma.currency.findMany.mockResolvedValue([{ code: 'USD', exchangeRate: 1 }]);
  prisma.user.findUnique.mockReset();
  prisma.user.findUnique.mockResolvedValue({ role: 'ADMIN', subBrandAccess: null });
  eventBus.emitEvent.mockClear();
});

// ─── GET / — list with tenant + soft-delete + USER-role scoping ─────

describe('GET /api/deals — list with tenant + soft-delete + role scoping', () => {
  test('list and detail only select public identity fields for related users', async () => {
    const identity = { id: true, name: true, email: true };
    const relations = {
      contact: { include: { assignedTo: { select: identity } } },
      owner: { select: identity },
    };
    prisma.deal.findMany.mockResolvedValue([]);
    prisma.deal.findFirst.mockResolvedValue({ id: 81, tenantId: 1 });
    const app = makeApp();
    expect((await request(app).get('/api/deals')).status).toBe(200);
    expect(prisma.deal.findMany.mock.calls[0][0].include).toEqual(relations);
    expect((await request(app).get('/api/deals/81')).status).toBe(200);
    expect(prisma.deal.findFirst.mock.calls[0][0].include).toMatchObject(relations);
  });
  test.each(['/api/deals?dealType=Renewal', '/api/deals/stats?dealType=Renewal'])(
    'keeps legacy stages visible for a selected deal type in %s', async (url) => {
      prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
      prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify([
        { id: 'new-business', name: 'New Business', isDefault: true, stages: [{ name: 'New Lead' }] },
        { id: 'renewal', name: 'Renewal', stages: [{ name: 'Review' }, { name: 'Won' }] },
      ]) });
      const legacy = { id: 81, title: 'Existing renewal', dealType: 'Renewal', stage: 'retired-stage',
        amount: 125, currency: 'USD', tenantId: 1, contact: null, owner: null };
      prisma.deal.findMany.mockImplementation(async ({ where }) =>
        where.AND?.some(condition => condition.stage?.in && !condition.stage.in.includes(legacy.stage)) ? [] : [legacy]);
      const response = await request(makeApp()).get(url);
      expect(response.status).toBe(200);
      const where = prisma.deal.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ tenantId: 1, dealType: 'Renewal' });
      expect(JSON.stringify(where)).not.toContain('"stage"');
      if (url.includes('/stats')) {
        expect(response.body.totalDeals).toBe(1);
        expect(response.body.totalValue).toBe(125);
        expect(response.body.byStage).toEqual(expect.arrayContaining([expect.objectContaining({ stage: 'retired-stage', count: 1 })]));
      } else expect(response.body).toEqual(expect.arrayContaining([expect.objectContaining({ id: 81, stage: 'retired-stage' })]));
    },
  );

  test.each(['/api/deals?dealType=Sales', '/api/deals/stats?dealType=Sales'])('includes untyped deals for the renamed New Business type in %s', async (url) => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify([
      { id: 'new-business', name: 'Sales', isDefault: false, stages: [{ name: 'Review' }] },
      { id: 'renew', name: 'Renew', isDefault: true, stages: [{ name: 'Review' }] },
    ]) });
    prisma.deal.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get(url);
    expect(res.status).toBe(200);
    expect(prisma.deal.findMany.mock.calls[0][0].where).toEqual(expect.objectContaining({
      tenantId: 1, AND: [{ OR: [{ dealType: 'Sales' }, { dealType: null }] }],
    }));
  });

  test('does not assign untyped deals to a different selected type', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify([
      { id: 'new-business', name: 'Sales' }, { id: 'renew', name: 'Renew', isDefault: true },
    ]) });
    prisma.deal.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get('/api/deals?dealType=Renew');
    expect(res.status).toBe(200);
    expect(prisma.deal.findMany.mock.calls[0][0].where.dealType).toBe('Renew');
  });

  test('keeps legacy contacted deals visible under a configured Contracted stage', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify([
      { id: 'new-business', name: 'Sales', stages: [{ name: 'New Lead' }, { name: 'Contracted' }, { name: 'Won' }, { name: 'Lost' }] },
    ]) });
    prisma.deal.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get('/api/deals?dealType=Sales');
    expect(res.status).toBe(200);
    const where = prisma.deal.findMany.mock.calls[0][0].where;
    expect(where.AND?.some((clause) => clause.stage) || false).toBe(false);
  });

  test('name search spans all stages while an explicit stage filter remains authoritative', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify([
      { id: 'new-business', name: 'Sales', stages: [{ name: 'Review' }] },
    ]) });
    prisma.deal.findMany.mockResolvedValue([]);

    const app = makeApp();
    const searchResponse = await request(app).get('/api/deals?dealType=Sales&search=historic');
    expect(searchResponse.status).toBe(200);
    const searchWhere = prisma.deal.findMany.mock.calls[0][0].where;
    expect(searchWhere.AND).toEqual(expect.arrayContaining([
      { OR: [
        { title: { contains: 'historic' } },
        { company: { contains: 'historic' } },
        { contact: { is: { name: { contains: 'historic' } } } },
        { owner: { is: { name: { contains: 'historic' } } } },
      ] },
    ]));
    expect(searchWhere.AND.some((clause) => clause.stage)).toBe(false);

    await request(app).get('/api/deals?dealType=Sales&search=historic&stage=review');
    const stageWhere = prisma.deal.findMany.mock.calls[1][0].where;
    expect(stageWhere.stage).toBe('review');
    expect(stageWhere.AND.some((clause) => clause.stage)).toBe(false);
  });

  test('generic CRM searches deal names and related contact names', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.deal.findMany.mockResolvedValue([]);

    const res = await request(makeApp()).get('/api/deals?dealType=Sales&search=cloud');
    expect(res.status).toBe(200);
    const searchClauses = prisma.deal.findMany.mock.calls[0][0].where.AND || [];
    expect(searchClauses).toEqual(expect.arrayContaining([
      { OR: [{ title: { contains: 'cloud' } }, { dealType: { contains: 'cloud' } }, { contact: { is: { name: { contains: 'cloud' } } } }] },
    ]));
    expect(JSON.stringify(searchClauses)).not.toContain('company');
    expect(JSON.stringify(searchClauses)).not.toContain('owner');

    await request(makeApp()).get('/api/deals?dealType=Sales&search=31');
    const idSearchClauses = prisma.deal.findMany.mock.calls[1][0].where.AND || [];
    expect(idSearchClauses).toEqual(expect.arrayContaining([
      { OR: [{ title: { contains: '31' } }, { dealType: { contains: '31' } }, { contact: { is: { name: { contains: '31' } } } }, { id: 31 }] },
    ]));
  });
  test.each(['/api/deals?search=Alice', '/api/deals/stats?search=Alice'])(
    'contact-name search retains tenant and role scoping in %s', async (url) => {
      prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
      prisma.deal.findMany.mockResolvedValue([]);
      const response = await request(makeApp({ role: 'USER', userId: 7 })).get(url);
      expect(response.status).toBe(200);
      const where = prisma.deal.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ tenantId: 1, ownerId: 7, deletedAt: null });
      expect(where.AND).toEqual(expect.arrayContaining([
        { OR: expect.arrayContaining([{ contact: { is: { name: { contains: 'Alice' } } } }]) },
      ]));
    });

  test('happy path: list returns rows scoped to tenant, soft-deletes excluded by default', async () => {
    prisma.deal.findMany.mockResolvedValue([
      { id: 1, title: 'Acme Q3', stage: 'lead', amount: 1000, tenantId: 1, contact: null, owner: null },
      { id: 2, title: 'Initech', stage: 'proposal', amount: 5000, tenantId: 1, contact: { id: 5, source: 'Organic' }, owner: null },
    ]);
    const app = makeApp();
    const res = await request(app).get('/api/deals');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    // Travel leads page derives the deal's channel from Contact.source;
    // non-inbound sources surface as null so the UI falls back to "manual".
    expect(res.body[0].channel).toBeNull();
    expect(res.body[1].channel).toBeNull();
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    expect(findArgs.where.tenantId).toBe(1);
    // Soft-deleted exclusion is the default
    expect(findArgs.where.deletedAt).toBeNull();
    // Default pagination (take=100, skip=0)
    expect(findArgs.take).toBe(100);
    expect(findArgs.skip).toBe(0);
  });

  test('USER role: ownerId is forced to req.user.userId (#588 own-deals scope)', async () => {
    prisma.deal.findMany.mockResolvedValue([]);
    const app = makeApp({ role: 'USER', userId: 42 });
    // User attempts to probe a colleague's pipeline via URL.
    const res = await request(app).get('/api/deals?ownerId=999');
    expect(res.status).toBe(200);
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    // Even though ?ownerId=999 was passed, USER scope overrides to 42.
    expect(findArgs.where.ownerId).toBe(42);
  });
});

// ─── GET / — travel source/channel filter (PRD_TRAVEL_MULTICHANNEL_LEADS) ──

describe('GET /api/deals — travel source/channel filter', () => {
  test('?channel=web_form filters by Contact.source "inbound:webform" and "inbound:web_form"', async () => {
    prisma.deal.findMany.mockResolvedValue([
      { id: 10, title: 'Web lead', stage: 'lead', tenantId: 1, contact: { id: 6, source: 'inbound:webform' }, owner: null },
    ]);
    const app = makeApp();
    const res = await request(app).get('/api/deals?channel=web_form');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].channel).toBe('web_form');
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    expect(findArgs.where.contact.source.in).toEqual(['inbound:web_form', 'inbound:webform']);
  });

  test('?channel=meta_ad normalises legacy "inbound:metaads" source and derives channel', async () => {
    prisma.deal.findMany.mockResolvedValue([
      { id: 11, title: 'Meta lead', stage: 'lead', tenantId: 1, contact: { id: 7, source: 'inbound:metaads' }, owner: null },
    ]);
    const app = makeApp();
    const res = await request(app).get('/api/deals?channel=meta_ad');
    expect(res.status).toBe(200);
    expect(res.body[0].channel).toBe('meta_ad');
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    expect(findArgs.where.contact.source.in).toEqual(['inbound:meta_ad', 'inbound:metaads']);
  });

  test('?channel=manual matches deals with non-inbound or missing contact source', async () => {
    prisma.deal.findMany.mockResolvedValue([
      { id: 12, title: 'Manual deal', stage: 'lead', tenantId: 1, contact: { id: 8, source: 'Organic' }, owner: null },
      { id: 13, title: 'No contact', stage: 'lead', tenantId: 1, contact: null, owner: null },
    ]);
    const app = makeApp();
    const res = await request(app).get('/api/deals?channel=manual');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    expect(findArgs.where.OR).toBeDefined();
  });

  test('landing-page sources (tmc_registration / brochure_request) derive channel=web_form', async () => {
    prisma.deal.findMany.mockResolvedValue([
      { id: 14, title: 'LP reg', stage: 'lead', tenantId: 1, contact: { id: 9, source: 'tmc_registration' }, owner: null },
      { id: 15, title: 'Brochure', stage: 'lead', tenantId: 1, contact: { id: 10, source: 'brochure_request' }, owner: null },
    ]);
    const app = makeApp();
    const res = await request(app).get('/api/deals');
    expect(res.status).toBe(200);
    expect(res.body[0].channel).toBe('web_form');
    expect(res.body[1].channel).toBe('web_form');
  });
});

// ─── GET /:id — fetch single deal (#188 param guard) ────────────────

describe('GET /api/deals/:id — fetch one (#188)', () => {
  test('happy path: returns deal scoped to tenant', async () => {
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'Acme Q3', stage: 'lead', amount: 1000, tenantId: 1,
      contactId: null, contact: null, owner: null,
      attachments: [], invoices: [], quotes: [], contracts: [],
      estimates: [], projects: [], deletedAt: null,
    });
    const app = makeApp();
    const res = await request(app).get('/api/deals/7');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(7);
    const findArgs = prisma.deal.findFirst.mock.calls[0][0];
    expect(findArgs.where).toEqual({ id: 7, tenantId: 1 });
  });

  test('non-numeric id → 400 INVALID_ID (router.param parseInt-NaN guard, #188)', async () => {
    const app = makeApp();
    const res = await request(app).get('/api/deals/funnel');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_ID');
    // Crucially, the parseInt-NaN guard must short-circuit BEFORE Prisma.
    expect(prisma.deal.findFirst).not.toHaveBeenCalled();
  });

  test('missing deal → 404', async () => {
    prisma.deal.findFirst.mockResolvedValue(null);
    const app = makeApp();
    const res = await request(app).get('/api/deals/99999');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Deal not found');
  });

  test('returns only a deterministic activity preview', async () => {
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'Acme Q3', stage: 'lead', amount: 1000, tenantId: 1,
      contactId: 17, contact: { id: 17 }, owner: null,
      attachments: [], invoices: [], quotes: [], contracts: [],
      estimates: [], projects: [], deletedAt: null,
    });
    prisma.activity.findMany.mockResolvedValue([{ id: 3, type: 'Note' }]);

    const res = await request(makeApp()).get('/api/deals/7');

    expect(res.status).toBe(200);
    expect(res.body.activities).toEqual([{ id: 3, type: 'Note' }]);
    expect(prisma.activity.findMany).toHaveBeenCalledWith({
      where: { contactId: 17, tenantId: 1 },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
    });
  });
});

describe('GET /api/deals/:id/activities — paginated activity feed', () => {
  test('returns a tenant-scoped page and pagination metadata', async () => {
    prisma.deal.findFirst.mockResolvedValue({ contactId: 17, title: 'Acme Deal', deletedAt: null });
    prisma.activity.findMany.mockResolvedValue([{ id: 3, type: 'Note', description: 'Third' }]);
    prisma.activity.count.mockResolvedValue(21);

    const res = await request(makeApp()).get('/api/deals/7/activities?page=2&limit=10');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [{ id: 3, type: 'Note', description: 'Third' }],
      total: 21,
      page: 2,
      limit: 10,
      totalPages: 3,
    });
    expect(prisma.activity.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        contactId: 17,
        tenantId: 1,
        OR: [
          { type: { in: ['Note', 'Meeting', 'Appointment'] } },
          { type: 'Deal', description: { contains: '[deal:7]' } },
          { type: 'Deal', description: { contains: 'Deal "Acme Deal"' } },
        ],
      },
      skip: 10,
      take: 10,
    }));
    expect(prisma.activity.count).toHaveBeenCalledWith({ where: {
      contactId: 17,
      tenantId: 1,
      OR: [
        { type: { in: ['Note', 'Meeting', 'Appointment'] } },
        { type: 'Deal', description: { contains: '[deal:7]' } },
        { type: 'Deal', description: { contains: 'Deal "Acme Deal"' } },
      ],
    } });
  });
});

// ─── POST / — create deal (validation contract) ─────────────────────

describe('POST /api/deals — create (#162 #168 #173 validation)', () => {
  test('accepts default deal type stages before the setting is saved', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
    prisma.deal.create.mockResolvedValue({ id: 11, title: 'Deal', stage: 'new-lead', tenantId: 1 });
    const res = await request(makeApp()).post('/api/deals').send({ title: 'Deal', dealType: 'New Business', stage: 'new-lead' });
    expect(res.status).toBe(201);
  });
  test('happy path: defaults currency from tenant, stage→lead, probability→50', async () => {
    prisma.deal.create.mockResolvedValue({
      id: 11, title: 'New Deal', amount: 250, probability: 50,
      stage: 'lead', currency: 'INR', tenantId: 1, ownerId: 7,
      contactId: null, contact: null, owner: null,
    });
    prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'INR' });
    const app = makeApp();
    const res = await request(app)
      .post('/api/deals')
      .send({ title: 'New Deal', amount: 250 });
    expect(res.status).toBe(201);
    expect(res.body.id).toBe(11);
    const createArgs = prisma.deal.create.mock.calls[0][0];
    expect(createArgs.data.title).toBe('New Deal');
    expect(createArgs.data.amount).toBe(250);
    expect(createArgs.data.stage).toBe('lead');
    expect(createArgs.data.probability).toBe(50);
    expect(createArgs.data.tenantId).toBe(1);
    expect(createArgs.data.ownerId).toBe(7);
    expect(createArgs.data.currency).toBe('INR');
  });

  test('generic lead deals accept non-customer lifecycle statuses', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
    prisma.contact.findFirst.mockResolvedValue({ id: 9 });
    prisma.deal.create.mockResolvedValue({
      id: 12, title: 'Kanchan Gupta Deal', amount: 1200, probability: 50,
      stage: 'lead', currency: 'USD', tenantId: 1, ownerId: 7,
      contactId: 9, contact: { id: 9, name: 'Kanchan Gupta' }, owner: null,
    });
    const res = await request(makeApp()).post('/api/deals').send({
      title: 'Kanchan Gupta Deal', amount: 1200, contactId: 9, contactType: 'lead',
    });
    expect(res.status).toBe(201);
    expect(prisma.contact.findFirst).toHaveBeenCalledWith({
      where: { id: 9, tenantId: 1 },
      select: { id: true },
    });
    expect(prisma.deal.count).toHaveBeenCalledWith({
      where: { tenantId: 1, contactId: 9, deletedAt: null },
    });
    expect(prisma.deal.create.mock.calls[0][0].data.contactId).toBe(9);
  });

  test('generic lead deals still reject customer records', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
    prisma.contact.findFirst.mockResolvedValue({ id: 10 });
    prisma.deal.count.mockResolvedValue(1);
    const res = await request(makeApp()).post('/api/deals').send({
      title: 'Wrong type', amount: 1200, contactId: 10, contactType: 'lead',
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('CONTACT_TYPE_MISMATCH');
    expect(prisma.deal.create).not.toHaveBeenCalled();
  });

  test('missing title → 400', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/deals')
      .send({ amount: 250 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/title/i);
    expect(prisma.deal.create).not.toHaveBeenCalled();
  });

  test('unknown stage → 400 INVALID_STAGE (#173 closed enum)', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/deals')
      .send({ title: 'X', stage: 'parked' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_STAGE');
    expect(prisma.deal.create).not.toHaveBeenCalled();
  });

  // Travel-vertical tenants seed an 8-stage taxonomy (New, Diagnostic
  // Complete, Qualifying, Quoted, Negotiating, Won, Lost, Dormant). The
  // validator must accept those slugs when the tenant's PipelineStage rows
  // include them, even though they aren't part of LEGACY_DEAL_STAGES.
  test('travel-tenant stage slug → accepted when tenant seeded it', async () => {
    prisma.pipelineStage.findMany.mockResolvedValueOnce([
      { name: 'New' },
      { name: 'Diagnostic Complete' },
      { name: 'Qualifying' },
      { name: 'Quoted' },
      { name: 'Negotiating' },
      { name: 'Won' },
      { name: 'Lost' },
      { name: 'Dormant' },
    ]);
    prisma.deal.create.mockResolvedValue({
      id: 42, title: 'Umrah package', stage: 'qualifying', amount: 0, currency: 'INR',
    });
    const app = makeApp();
    const res = await request(app)
      .post('/api/deals')
      .send({ title: 'Umrah package', stage: 'qualifying' });
    expect(res.status).toBe(201);
    expect(prisma.deal.create).toHaveBeenCalledOnce();
    expect(prisma.deal.create.mock.calls[0][0].data.stage).toBe('qualifying');
  });

  test('negative amount → 400 INVALID_AMOUNT (#162)', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/deals')
      .send({ title: 'X', amount: -50 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_AMOUNT');
    expect(prisma.deal.create).not.toHaveBeenCalled();
  });

  test('probability > 100 → 400 INVALID_PROBABILITY', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/deals')
      .send({ title: 'X', amount: 100, probability: 150 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_PROBABILITY');
    expect(prisma.deal.create).not.toHaveBeenCalled();
  });

  // #977 — POST destructure was previously missing `lostReason` and
  // `winLossReasonId`, so a deal created directly in the 'lost' stage with a
  // free-text reason had no reason persisted. GET /api/win-loss/analysis then
  // omitted the row from byReason (analysis groups by lostReason fallback).
  // Pin that both fields are now threaded through to prisma.deal.create's data.
  test('#977: lostReason is persisted when POSTing a deal directly in stage=lost', async () => {
    prisma.deal.create.mockResolvedValue({
      id: 12, title: 'Lost Deal', amount: 500, probability: 50,
      stage: 'lost', currency: 'USD', tenantId: 1, ownerId: 7,
      lostReason: 'price too high', winLossReasonId: null,
      contactId: null, contact: null, owner: null,
    });
    const app = makeApp();
    const res = await request(app)
      .post('/api/deals')
      .send({ title: 'Lost Deal', amount: 500, stage: 'lost', lostReason: 'price too high' });
    expect(res.status).toBe(201);
    const createArgs = prisma.deal.create.mock.calls[0][0];
    expect(createArgs.data.stage).toBe('lost');
    expect(createArgs.data.lostReason).toBe('price too high');
  });

  test('#977: winLossReasonId is persisted (and coerced to int) when POSTing a lost deal', async () => {
    prisma.deal.create.mockResolvedValue({
      id: 13, title: 'Lost Deal 2', amount: 500, probability: 50,
      stage: 'lost', currency: 'USD', tenantId: 1, ownerId: 7,
      lostReason: null, winLossReasonId: 42,
      contactId: null, contact: null, owner: null,
    });
    const app = makeApp();
    const res = await request(app)
      .post('/api/deals')
      .send({ title: 'Lost Deal 2', amount: 500, stage: 'lost', winLossReasonId: '42' });
    expect(res.status).toBe(201);
    const createArgs = prisma.deal.create.mock.calls[0][0];
    expect(createArgs.data.winLossReasonId).toBe(42);
  });
});

// ─── PUT /:id — update + terminal-stage guard (#173) ─────────────────

describe('PUT /api/deals/:id — terminal-stage guard (#173)', () => {
  test('validates a stage-only update using the stored deal type', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify([{ name: 'Renew', stages: [{ name: 'Review' }, { name: 'Approved' }] }]) });
    prisma.deal.findFirst.mockResolvedValue({ id: 7, tenantId: 1, dealType: 'Renew', stage: 'review' });
    prisma.deal.update.mockResolvedValue({ id: 7, tenantId: 1, dealType: 'Renew', stage: 'approved' });
    const res = await request(makeApp()).put('/api/deals/7').send({ stage: 'approved' });
    expect(res.status).toBe(200);
    const invalid = await request(makeApp()).put('/api/deals/7').send({ stage: 'proposal' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('INVALID_STAGE');
  });
  test('legacy untyped deals use the default New Business stages on update', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.deal.findFirst.mockResolvedValue({ id: 7, tenantId: 1, dealType: null, stage: 'lead' });
    prisma.deal.update.mockResolvedValue({ id: 7, tenantId: 1, stage: 'contracted' });
    const res = await request(makeApp()).put('/api/deals/7').send({ stage: 'contracted' });
    expect(res.status).toBe(200);
  });
  test('legacy untyped deals retain legacy stage transitions', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.deal.findFirst.mockResolvedValue({ id: 7, tenantId: 1, dealType: null, stage: 'lead' });
    prisma.deal.update.mockResolvedValue({ id: 7, tenantId: 1, stage: 'proposal' });
    const res = await request(makeApp()).put('/api/deals/7').send({ stage: 'proposal' });
    expect(res.status).toBe(200);
    expect(res.body.stage).toBe('proposal');
  });
  test('explicitly assigning a type does not allow unrelated legacy stages', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.deal.findFirst.mockResolvedValue({ id: 7, tenantId: 1, dealType: null, stage: 'lead' });
    const res = await request(makeApp()).put('/api/deals/7').send({ dealType: 'New Business', stage: 'proposal' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_STAGE');
  });
  test('legacy untyped deals validate using the renamed type stages', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify([{ id: 'new-business', name: 'Sales', stages: [{ name: 'Review' }] }]) });
    prisma.deal.findFirst.mockResolvedValue({ id: 7, tenantId: 1, dealType: null, stage: 'lead' });
    prisma.deal.update.mockResolvedValue({ id: 7, tenantId: 1, stage: 'review' });
    const res = await request(makeApp()).put('/api/deals/7').send({ stage: 'review' });
    expect(res.status).toBe(200);
  });
  test('happy path: updates non-stage fields', async () => {
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'Old', stage: 'lead', amount: 100, tenantId: 1,
    });
    prisma.deal.update.mockResolvedValue({
      id: 7, title: 'New', stage: 'lead', amount: 200, tenantId: 1,
      contactId: null, contact: null, owner: null,
    });
    const app = makeApp();
    const res = await request(app)
      .put('/api/deals/7')
      .send({ title: 'New', amount: 200 });
    expect(res.status).toBe(200);
    expect(res.body.title).toBe('New');
    expect(prisma.deal.update).toHaveBeenCalledTimes(1);
  });

  test('generic CRM expected-close updates record the exact new date in deal activity', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'NewBusiness-36', stage: 'lead', amount: 100, tenantId: 1,
      contactId: 42, expectedClose: null,
    });
    prisma.deal.update.mockResolvedValue({
      id: 7, title: 'NewBusiness-36', stage: 'lead', amount: 100, currency: 'USD', tenantId: 1,
      contactId: 42, expectedClose: new Date('2026-12-31T00:00:00.000Z'), contact: null, owner: null,
    });

    const res = await request(makeApp())
      .put('/api/deals/7')
      .send({ expectedClose: '2026-12-31' });

    expect(res.status).toBe(200);
    expect(prisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'Deal',
        description: '[deal:7] Deal "NewBusiness-36" expected close updated to 2026-12-31',
      }),
    });
  });

  test('generic CRM expected-close removal records that the date was cleared', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'NewBusiness-36', stage: 'lead', amount: 100, tenantId: 1,
      contactId: 42, expectedClose: new Date('2026-12-31T00:00:00.000Z'),
    });
    prisma.deal.update.mockResolvedValue({
      id: 7, title: 'NewBusiness-36', stage: 'lead', amount: 100, currency: 'USD', tenantId: 1,
      contactId: 42, expectedClose: null, contact: null, owner: null,
    });

    const res = await request(makeApp())
      .put('/api/deals/7')
      .send({ expectedClose: null });

    expect(res.status).toBe(200);
    expect(prisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        description: '[deal:7] Deal "NewBusiness-36" expected close cleared',
      }),
    });
  });

  test('non-generic expected-close activity keeps the existing field-list wording', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel', defaultCurrency: 'INR' });
    prisma.deal.findFirst.mockResolvedValue({
      id: 8, title: 'Travel Deal', stage: 'lead', amount: 100, tenantId: 1,
      contactId: 43, expectedClose: null,
    });
    prisma.deal.update.mockResolvedValue({
      id: 8, title: 'Travel Deal', stage: 'lead', amount: 100, currency: 'INR', tenantId: 1,
      contactId: 43, expectedClose: new Date('2026-12-31T00:00:00.000Z'), contact: null, owner: null,
    });

    const res = await request(makeApp())
      .put('/api/deals/8')
      .send({ expectedClose: '2026-12-31' });

    expect(res.status).toBe(200);
    expect(prisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        description: '[deal:8] Deal "Travel Deal" updated: expectedClose',
      }),
    });
  });

  test('won → lost transition → 422 INVALID_DEAL_TRANSITION (terminal-stage frozen)', async () => {
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'Closed', stage: 'won', amount: 1000, tenantId: 1,
    });
    const app = makeApp();
    const res = await request(app)
      .put('/api/deals/7')
      .send({ stage: 'lost' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('INVALID_DEAL_TRANSITION');
    expect(res.body.currentStage).toBe('won');
    expect(prisma.deal.update).not.toHaveBeenCalled();
  });

  test('missing deal → 404', async () => {
    prisma.deal.findFirst.mockResolvedValue(null);
    const app = makeApp();
    const res = await request(app)
      .put('/api/deals/99999')
      .send({ title: 'X' });
    expect(res.status).toBe(404);
    expect(prisma.deal.update).not.toHaveBeenCalled();
  });
});

// ─── POST /:id/won — mark deal as won ───────────────────────────────

describe('POST /api/deals/:id/won — mark deal as won', () => {
  test('flips stage to won, probability → 100, emits deal.won', async () => {
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'Acme Q3', stage: 'proposal', amount: 5000, tenantId: 1, contactId: 42,
    });
    prisma.deal.update.mockResolvedValue({
      id: 7, title: 'Acme Q3', stage: 'won', amount: 5000, probability: 100,
      currency: 'USD', tenantId: 1, contactId: 42, contact: null, owner: null,
    });
    const app = makeApp();
    const res = await request(app).post('/api/deals/7/won').send({});
    expect(res.status).toBe(200);
    expect(res.body.stage).toBe('won');
    const updateArgs = prisma.deal.update.mock.calls[0][0];
    expect(updateArgs.data.stage).toBe('won');
    expect(updateArgs.data.probability).toBe(100);
    // deal.won emitted on the event bus
    const eventNames = eventBus.emitEvent.mock.calls.map(([name]) => name);
    expect(eventNames).toContain('deal.won');
  });
});

// ─── POST /:id/lost — mark deal as lost ─────────────────────────────

describe('POST /api/deals/:id/lost — mark deal as lost', () => {
  test('flips stage to lost, probability → 0, persists lostReason', async () => {
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'Acme Q3', stage: 'negotiation', amount: 5000, tenantId: 1, contactId: 42,
    });
    prisma.deal.update.mockResolvedValue({
      id: 7, title: 'Acme Q3', stage: 'lost', amount: 5000, probability: 0,
      lostReason: 'budget cuts', tenantId: 1, contactId: 42, contact: null, owner: null,
    });
    const app = makeApp();
    const res = await request(app)
      .post('/api/deals/7/lost')
      .send({ lostReason: 'budget cuts' });
    expect(res.status).toBe(200);
    expect(res.body.stage).toBe('lost');
    const updateArgs = prisma.deal.update.mock.calls[0][0];
    expect(updateArgs.data.stage).toBe('lost');
    expect(updateArgs.data.probability).toBe(0);
    expect(updateArgs.data.lostReason).toBe('budget cuts');
    const eventNames = eventBus.emitEvent.mock.calls.map(([name]) => name);
    expect(eventNames).toContain('deal.lost');
  });
});

// ─── DELETE /:id — soft delete + idempotency (#167) ─────────────────

describe('DELETE /api/deals/:id — soft delete (#167)', () => {
  test('soft-deletes by setting deletedAt (NOT a hard delete)', async () => {
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'Acme Q3', stage: 'lead', tenantId: 1, deletedAt: null,
    });
    prisma.deal.update.mockResolvedValue({
      id: 7, title: 'Acme Q3', stage: 'lead', tenantId: 1, deletedAt: new Date(),
    });
    const app = makeApp();
    const res = await request(app).delete('/api/deals/7');
    expect(res.status).toBe(200);
    expect(res.body.softDeleted).toBe(true);
    expect(res.body.success).toBe(true);
    const updateArgs = prisma.deal.update.mock.calls[0][0];
    // Confirm the update is a deletedAt-flip, NOT a prisma.delete().
    expect(updateArgs.data.deletedAt).toBeInstanceOf(Date);
  });

  test('already-soft-deleted → idempotent 200 (no double-write)', async () => {
    prisma.deal.findFirst.mockResolvedValue({
      id: 7, title: 'Acme Q3', stage: 'lead', tenantId: 1, deletedAt: new Date('2026-01-01'),
    });
    const app = makeApp();
    const res = await request(app).delete('/api/deals/7');
    expect(res.status).toBe(200);
    expect(res.body.idempotent).toBe(true);
    expect(res.body.softDeleted).toBe(true);
    // No second deletedAt-flip.
    expect(prisma.deal.update).not.toHaveBeenCalled();
  });
});

// ─── GET /stats — pipeline aggregate envelope (#567 #588) ───────────

describe('GET /api/deals/stats — aggregate envelope (#567 #588)', () => {
  test('passes the selected creation-date range to the aggregate query', async () => {
    prisma.deal.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get('/api/deals/stats?from=2026-10-15&to=2026-10-20T23:59:59.999Z');
    expect(res.status).toBe(200);
    expect(prisma.deal.findMany.mock.calls[0][0].where.createdAt).toEqual({
      gte: new Date('2026-10-15'),
      lte: new Date('2026-10-20T23:59:59.999Z'),
    });
  });

  test('returns full additive envelope with byStage + closed counts', async () => {
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    prisma.deal.findMany.mockResolvedValue([
      { id: 1, stage: 'lead', amount: 1000, createdAt: new Date('2025-01-01') },
      { id: 2, stage: 'proposal', amount: 5000, createdAt: new Date('2025-01-01') },
      { id: 3, stage: 'won', amount: 10000, createdAt: monthStart },
      { id: 4, stage: 'lost', amount: 2000, createdAt: monthStart },
    ]);
    const app = makeApp();
    const res = await request(app).get('/api/deals/stats');
    expect(res.status).toBe(200);
    expect(res.body.totalDeals).toBe(4);
    expect(res.body.totalValue).toBe(18000);
    expect(res.body.avgDealSize).toBe(4500);
    // 1 won + 1 lost → winRate = 50.
    expect(res.body.winRate).toBe(50);
    // #567 additive aggregates
    expect(res.body.wonCount).toBe(1);
    expect(res.body.wonValue).toBe(10000);
    expect(res.body.lostCount).toBe(1);
    expect(res.body.lostValue).toBe(2000);
    // Expected Revenue includes only the open lead and proposal deals.
    expect(res.body.expectedValue).toBe(3600);
    // closedThisMonth = won + lost rows with createdAt >= monthStart → 2
    expect(res.body.closedThisMonth).toBe(2);
    // byStage groups all four stages
    expect(res.body.byStage).toHaveLength(4);
    const wonGroup = res.body.byStage.find((s) => s.stage === 'closed-won');
    expect(wonGroup.count).toBe(1);
    expect(wonGroup.value).toBe(10000);
  });

  test('returns Generic CRM deal aggregates grouped by sales owner', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
    prisma.deal.findMany.mockResolvedValue([
      { id: 1, stage: 'lead', amount: 1000, owner: { id: 11, name: 'Alex Sales', email: 'alex@example.com' }, createdAt: new Date('2025-01-01') },
      { id: 2, stage: 'won', amount: 5000, owner: { id: 11, name: 'Alex Sales', email: 'alex@example.com' }, createdAt: new Date('2025-01-01') },
      { id: 3, stage: 'lost', amount: 2500, owner: { id: 12, name: 'Sam Sales', email: 'sam@example.com' }, createdAt: new Date('2025-01-01') },
    ]);
    const res = await request(makeApp()).get('/api/deals/stats');
    expect(res.status).toBe(200);
    expect(res.body.byOwner).toEqual([
      { ownerId: 11, name: 'Alex Sales', count: 2, totalAmount: 6000 },
      { ownerId: 12, name: 'Sam Sales', count: 1, totalAmount: 2500 },
    ]);
  });

  test('groups deals by the contact salesperson shown in the Deals list, falling back to deal owner', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic', defaultCurrency: 'USD' });
    prisma.deal.findMany.mockResolvedValue([
      {
        id: 1, stage: 'contacted', amount: 900, owner: { id: 11, name: 'Rajesh Sharma' },
        contact: { assignedTo: { id: 12, name: 'Tejeshwini S' } }, createdAt: new Date('2025-01-01'),
      },
      {
        id: 2, stage: 'won', amount: 700, owner: { id: 11, name: 'Rajesh Sharma' },
        contact: { assignedTo: { id: 13, name: 'Tanmay Gurav' } }, createdAt: new Date('2025-01-01'),
      },
      {
        id: 3, stage: 'lead', amount: 500, owner: { id: 11, name: 'Rajesh Sharma' },
        contact: { assignedTo: null }, createdAt: new Date('2025-01-01'),
      },
    ]);

    const res = await request(makeApp()).get('/api/deals/stats');

    expect(res.status).toBe(200);
    expect(res.body.byOwner).toEqual([
      { ownerId: 12, name: 'Tejeshwini S', count: 1, totalAmount: 900 },
      { ownerId: 13, name: 'Tanmay Gurav', count: 1, totalAmount: 700 },
      { ownerId: 11, name: 'Rajesh Sharma', count: 1, totalAmount: 500 },
    ]);
    expect(prisma.deal.findMany.mock.calls.at(-1)[0].include.contact.select.assignedTo).toEqual({
      select: { id: true, name: true, email: true },
    });
  });

  test('excludes closed-won deals from expected revenue', async () => {
    prisma.deal.findMany.mockResolvedValue([
      { id: 1, stage: 'closed-won', amount: 10000, createdAt: new Date('2025-01-01') },
      { id: 2, stage: 'proposal-sent', amount: 1000, createdAt: new Date('2025-01-01') },
    ]);
    const res = await request(makeApp()).get('/api/deals/stats');
    expect(res.status).toBe(200);
    expect(res.body.wonValue).toBe(10000);
    expect(res.body.expectedValue).toBe(700);
  });

  test('uses saved probability for open negotiation and custom stages', async () => {
    prisma.deal.findMany.mockResolvedValue([
      { id: 1, stage: 'negotiation', amount: 10000, probability: 80, createdAt: new Date('2025-01-01') },
      { id: 2, stage: 'qualified', amount: 2000, probability: 50, createdAt: new Date('2025-01-01') },
      { id: 3, stage: 'proposal-sent', amount: 5000, probability: 0, createdAt: new Date('2025-01-01') },
      { id: 4, stage: 'closed-won', amount: 3000, probability: 100, createdAt: new Date('2025-01-01') },
    ]);
    const res = await request(makeApp()).get('/api/deals/stats');
    expect(res.status).toBe(200);
    expect(res.body.expectedValue).toBe(9000);
    expect(res.body.wonValue).toBe(3000);
    expect(res.body.byStage.find((stage) => stage.stage === 'negotiation').expectedValue).toBe(8000);
    expect(res.body.byStage.find((stage) => stage.stage === 'closed-won').expectedValue).toBe(0);
  });

  test('converts each deal into the reporting currency before adding revenue', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'INR' });
    prisma.currency.findMany.mockResolvedValue([
      { code: 'USD', exchangeRate: 1 },
      { code: 'INR', exchangeRate: 80 },
    ]);
    prisma.deal.findMany.mockResolvedValue([
      { id: 1, stage: 'closed-won', amount: 100, currency: 'USD', probability: 100, createdAt: new Date('2025-01-01') },
      { id: 2, stage: 'negotiation', amount: 4000, currency: 'INR', probability: 50, createdAt: new Date('2025-01-01') },
      { id: 3, stage: 'proposal-sent', amount: 50, currency: 'USD', probability: 60, createdAt: new Date('2025-01-01') },
    ]);
    const res = await request(makeApp()).get('/api/deals/stats?currency=INR');
    expect(res.status).toBe(200);
    expect(res.body.currency).toBe('INR');
    expect(res.body.totalValue).toBe(16000);
    expect(res.body.wonValue).toBe(8000);
    expect(res.body.expectedValue).toBe(4400);
    expect(res.body.byStage.reduce((sum, stage) => sum + stage.value, 0)).toBe(res.body.totalValue);
    expect(res.body.byStage.reduce((sum, stage) => sum + stage.expectedValue, 0)).toBe(res.body.expectedValue);
    expect(res.body.fx.missingRateCount).toBe(0);
  });

  test('marks money totals unavailable when a needed exchange rate is missing', async () => {
    prisma.currency.findMany.mockResolvedValue([{ code: 'USD', exchangeRate: 1 }]);
    prisma.deal.findMany.mockResolvedValue([
      { id: 1, stage: 'closed-won', amount: 100, currency: 'USD', createdAt: new Date('2025-01-01') },
      { id: 2, stage: 'negotiation', amount: 1000, currency: 'EUR', probability: 50, createdAt: new Date('2025-01-01') },
    ]);
    const res = await request(makeApp()).get('/api/deals/stats?currency=USD');
    expect(res.status).toBe(200);
    expect(res.body.fx.missingRateCount).toBe(1);
    expect(res.body.totalValue).toBeNull();
    expect(res.body.avgDealSize).toBeNull();
    expect(res.body.wonValue).toBe(100);
    expect(res.body.expectedValue).toBeNull();
    expect(res.body.byStage.find((stage) => stage.stage === 'negotiation').value).toBeNull();
    expect(res.body.byStage.find((stage) => stage.stage === 'negotiation').expectedValue).toBeNull();
  });

  test('USER role: stats are scoped to caller (#588 own-deals)', async () => {
    prisma.deal.findMany.mockResolvedValue([]);
    const app = makeApp({ role: 'USER', userId: 42 });
    const res = await request(app).get('/api/deals/stats');
    expect(res.status).toBe(200);
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    expect(findArgs.where.tenantId).toBe(1);
    // USER role narrows to own ownerId — pre-fix this leaked the org-wide
    // aggregate to every sales rep.
    expect(findArgs.where.ownerId).toBe(42);
    // Soft-deleted always excluded from /stats
    expect(findArgs.where.deletedAt).toBeNull();
  });
});

// ─── GET /?fields=summary — slim-shape PII reduction (#920 slice 2) ─

/**
 * #920 slice 2 — opt-in slim Prisma `select` to drop heavy nested includes
 * (contact + owner) and sensitive flat columns from list responses. Mirrors
 * the contacts.js shape shipped in slice 1 (commit f7790241). ADDITIVE only;
 * any non-`summary` value (or absent param) leaves the existing full shape
 * untouched. Pins:
 *   1. response rows carry only the slim keys (no nested objects on the wire).
 *   2. findManyArgs.select used; findManyArgs.include absent.
 *   3. ?fields= empty → full-shape include path is taken.
 *   4. ?fields=anything-else → full-shape include path (exact-string match).
 *   5. tenant scoping is preserved on the slim path.
 *   6. pagination params honored alongside ?fields=summary.
 */
describe('GET /api/deals?fields=summary — slim-shape opt-in (#920 slice 2)', () => {
  test('?fields=summary: response rows carry only slim keys (no nested objects)', async () => {
    prisma.deal.findMany.mockResolvedValue([
      { id: 1, title: 'Acme Q3', amount: 1000, stage: 'lead', ownerId: 7, contactId: 42, tenantId: 1, createdAt: new Date('2026-01-01') },
      { id: 2, title: 'Initech',  amount: 5000, stage: 'proposal', ownerId: 8, contactId: 43, tenantId: 1, createdAt: new Date('2026-01-02') },
    ]);
    const app = makeApp();
    const res = await request(app).get('/api/deals?fields=summary');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    // No nested includes leaked into the response.
    expect(res.body[0].contact).toBeUndefined();
    expect(res.body[0].owner).toBeUndefined();
    // Slim keys present.
    expect(res.body[0]).toHaveProperty('id');
    expect(res.body[0]).toHaveProperty('title');
    expect(res.body[0]).toHaveProperty('amount');
    expect(res.body[0]).toHaveProperty('stage');
    expect(res.body[0]).toHaveProperty('ownerId');
    expect(res.body[0]).toHaveProperty('contactId');
    expect(res.body[0]).toHaveProperty('tenantId');
    expect(res.body[0]).toHaveProperty('createdAt');
  });

  test('?fields=summary: prisma.deal.findMany called with select (not include)', async () => {
    prisma.deal.findMany.mockResolvedValue([]);
    const app = makeApp();
    await request(app).get('/api/deals?fields=summary');
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    // Slim path: select is set, include is absent.
    expect(findArgs.select).toBeDefined();
    expect(findArgs.include).toBeUndefined();
    // The slim select contains exactly the documented field set.
    expect(findArgs.select).toEqual({
      id: true,
      title: true,
      amount: true,
      stage: true,
      ownerId: true,
      contactId: true,
      tenantId: true,
      createdAt: true,
    });
  });

  test('?fields= (empty/absent): existing full-shape include path is preserved', async () => {
    prisma.deal.findMany.mockResolvedValue([]);
    const app = makeApp();
    await request(app).get('/api/deals');
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    // Full-shape path: include is set, select is absent.
    expect(findArgs.include).toEqual({ contact: { include: { assignedTo: { select: { id: true, name: true, email: true } } } }, owner: { select: { id: true, name: true, email: true } } });
    expect(findArgs.select).toBeUndefined();
  });

  test('?fields=anything-else: opt-in is exact-string only, NOT a prefix match', async () => {
    prisma.deal.findMany.mockResolvedValue([]);
    const app = makeApp();
    await request(app).get('/api/deals?fields=summaryfoo');
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    // Any non-exact 'summary' value falls through to the full-shape include.
    expect(findArgs.include).toEqual({ contact: { include: { assignedTo: { select: { id: true, name: true, email: true } } } }, owner: { select: { id: true, name: true, email: true } } });
    expect(findArgs.select).toBeUndefined();
  });

  test('?fields=summary: auth + tenant scoping preserved on slim path', async () => {
    prisma.deal.findMany.mockResolvedValue([]);
    const app = makeApp({ tenantId: 42, userId: 7, role: 'ADMIN' });
    await request(app).get('/api/deals?fields=summary');
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    // Tenant isolation must survive the shape swap — slim path is still
    // scoped to the caller's tenantId.
    expect(findArgs.where.tenantId).toBe(42);
    // Soft-delete exclusion still applied.
    expect(findArgs.where.deletedAt).toBeNull();
    // Slim path was taken.
    expect(findArgs.select).toBeDefined();
  });

  test('?fields=summary: pagination params honored alongside slim shape', async () => {
    prisma.deal.findMany.mockResolvedValue([]);
    const app = makeApp();
    await request(app).get('/api/deals?fields=summary&limit=25&offset=50');
    const findArgs = prisma.deal.findMany.mock.calls[0][0];
    expect(findArgs.take).toBe(25);
    expect(findArgs.skip).toBe(50);
    expect(findArgs.orderBy).toEqual([
      { createdAt: 'desc' },
      { id: 'desc' },
    ]);
    // Slim path still in effect — pagination doesn't override the shape.
    expect(findArgs.select).toBeDefined();
    expect(findArgs.include).toBeUndefined();
  });
});

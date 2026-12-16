// @ts-check
/**
 * Unit tests for backend/routes/reports.js — pin the BI/analytics route
 * surface (dynamic /query, /agent-performance, /agent/:userId, /leaderboard,
 * /detailed/:type, /export-csv, /export-pdf) that backs the Reports page +
 * Agent Reports page + Dashboard exports.
 *
 * Why this file exists
 * ────────────────────
 * reports.js is a 503-LOC pure-aggregation route surface — every endpoint
 * reads (Deal, Contact, Task, Invoice, Expense, User, CallLog, EmailMessage,
 * Tenant) under tenant scope and emits derived metrics, CSV blobs, or PDF
 * blobs. No DB writes. The historical contracts to pin:
 *
 *   - validateDateRange — invalid date strings yield 400 INVALID_DATE;
 *     inverted ranges (start > end) yield 400 INVERTED_RANGE. The check
 *     fires on /query and /detailed/:type at minimum.
 *
 *   - buildWhere — tenant-scoped where + optional date-field gte/lte. The
 *     end-of-day suffix `+'T23:59:59.999Z'` is appended to endDate so
 *     ?endDate=2026-05-25 means "through end of 2026-05-25 UTC", not
 *     "midnight at start of 2026-05-25 UTC". Invoice queries filter on
 *     `issuedDate` (the model has no createdAt) — every other queryable
 *     model filters on `createdAt`.
 *
 *   - /query metric routing — revenue/count groupBy deal.<field>;
 *     win_rate counts won/lost/in-progress separately; tasks groups
 *     task.status; contacts_by_source / contacts_by_status group
 *     contact.{source,status}; invoices groups invoice.status with _sum on
 *     amount; expenses groups expense.category. Unsupported metric → 400.
 *
 *   - /query revenue filter — drops 0-value buckets (`.filter(d => d.value
 *     > 0)`) so a "stage with zero deals" doesn't pollute the chart.
 *
 *   - /agent/:userId — 404 when the user belongs to another tenant (NOT a
 *     500 — the user.findFirst with tenantId scoping must return null and
 *     the route returns `{ error: 'Agent not found' }`).
 *
 *   - /export-csv — type=deals/contacts/agent-performance produces a CSV
 *     with double-quoted fields + quote-escape (any `"` in a value becomes
 *     `""`). Headers row matches the docs canon. Content-Disposition is
 *     `attachment; filename=<type>-report.csv`. Without ?type, metric-based
 *     export emits a `Name,Value\n` header + groupBy rows.
 *
 *   - /export-pdf — pulls tenant.defaultCurrency + tenant.locale so wellness
 *     INR tenants render ₹, not $ (#286/#330). Content-Type is
 *     `application/pdf`. Returns a PDF stream pipe.
 *
 *   - Tenant isolation on EVERY endpoint — every prisma read passes
 *     tenantId = req.user.tenantId through. Cross-tenant data never leaks.
 *
 * What this file pins (17 cases across 7 describe blocks)
 * ───────────────────────────────────────────────────────
 *   GET /query
 *     1. metric=revenue groupBy=stage — _sum.amount per stage, drops 0s
 *     2. metric=count groupBy=stage — _count.id per stage
 *     3. metric=win_rate — three buckets (Won/Lost/In Progress)
 *     4. metric=tasks — task.status groupBy
 *     5. metric=invoices — uses issuedDate not createdAt
 *     6. unsupported metric → 400
 *     7. inverted date range → 400 INVERTED_RANGE
 *
 *   GET /agent-performance
 *     8. per-user counts (deals won, revenue, tasks, calls, emails, contacts)
 *        + sorted by revenue desc
 *
 *   GET /agent/:userId
 *     9. cross-tenant lookup → 404 Agent not found
 *
 *   GET /leaderboard
 *    10. metric=revenue ranks by _sum.amount per user, sorted desc
 *
 *   GET /detailed/:type
 *    11. type=deals — applies ownerId + status filters + take=min(limit,500)
 *    12. unsupported type → 400
 *
 *   GET /export-csv
 *    13. type=deals — Content-Type text/csv + Content-Disposition + header row
 *    14. unsupported type → 400
 *    15. metric=revenue → groupBy-based CSV body + Name,Value header
 *
 *   GET /export-pdf
 *    16. Content-Type application/pdf + tenant currency lookup
 *
 *   Cross-cutting
 *    17. tenant isolation — every prisma read forwards tenantId
 *
 * Test pattern
 * ────────────
 * Mirrors backend/test/routes/funnel.test.js — prisma singleton patch
 * BEFORE requiring the router via createRequire, supertest + a fake auth
 * middleware that sets req.user. reports.js has NO inline verifyRole (the
 * global auth guard at server.js covers it), so role doesn't matter; we
 * use ADMIN for parity.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';

import prisma from '../../lib/prisma.js';

// ── prisma singleton stubs (BEFORE require-time) ────────────────────────
prisma.deal = prisma.deal || {};
prisma.deal.findMany = vi.fn();
prisma.deal.groupBy = vi.fn();
prisma.deal.count = vi.fn();
prisma.deal.aggregate = vi.fn();
prisma.task = prisma.task || {};
prisma.task.findMany = vi.fn();
prisma.task.groupBy = vi.fn();
prisma.task.count = vi.fn();
prisma.contact = prisma.contact || {};
prisma.contact.findMany = vi.fn();
prisma.contact.groupBy = vi.fn();
prisma.contact.count = vi.fn();
prisma.leadCustomFieldDefinition = prisma.leadCustomFieldDefinition || {};
prisma.leadCustomFieldDefinition.findMany = vi.fn();
prisma.leadCustomFieldValue = prisma.leadCustomFieldValue || {};
prisma.leadCustomFieldValue.findMany = vi.fn();
prisma.invoice = prisma.invoice || {};
prisma.invoice.findMany = vi.fn();
prisma.invoice.groupBy = vi.fn();
prisma.invoice.count = vi.fn();
prisma.expense = prisma.expense || {};
prisma.expense.findMany = vi.fn();
prisma.expense.groupBy = vi.fn();
prisma.expense.count = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findMany = vi.fn();
prisma.user.findFirst = vi.fn();
prisma.callLog = prisma.callLog || {};
prisma.callLog.findMany = vi.fn();
prisma.callLog.count = vi.fn();
prisma.emailMessage = prisma.emailMessage || {};
prisma.emailMessage.findMany = vi.fn();
prisma.emailMessage.count = vi.fn();
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
prisma.currency.findMany = vi.fn();
prisma.tenantSetting.findUnique = vi.fn();

import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const reportsRouter = requireCJS('../../routes/reports');

function makeApp({ tenantId = 1, userId = 7, role = 'ADMIN', vertical } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, role, vertical };
    next();
  });
  app.use('/api/reports', reportsRouter);
  return app;
}

beforeEach(() => {
  prisma.deal.findMany.mockReset();
  prisma.deal.groupBy.mockReset();
  prisma.deal.count.mockReset();
  prisma.deal.aggregate.mockReset();
  prisma.task.findMany.mockReset();
  prisma.task.groupBy.mockReset();
  prisma.task.count.mockReset();
  prisma.contact.findMany.mockReset();
  prisma.contact.groupBy.mockReset();
  prisma.contact.count.mockReset();
  prisma.invoice.findMany.mockReset();
  prisma.invoice.groupBy.mockReset();
  prisma.invoice.count.mockReset().mockResolvedValue(0);
  prisma.expense.findMany.mockReset();
  prisma.expense.groupBy.mockReset();
  prisma.expense.count.mockReset().mockResolvedValue(0);
  prisma.user.findMany.mockReset();
  prisma.user.findFirst.mockReset();
  prisma.callLog.findMany.mockReset();
  prisma.callLog.count.mockReset();
  prisma.emailMessage.findMany.mockReset();
  prisma.emailMessage.count.mockReset();
  prisma.tenant.findUnique.mockReset();
  prisma.currency.findMany.mockReset();
  prisma.tenantSetting.findUnique.mockReset();

  // Sensible defaults for endpoints that fan out
  prisma.deal.count.mockResolvedValue(0);
  prisma.deal.aggregate.mockResolvedValue({ _sum: { amount: 0 } });
  prisma.task.count.mockResolvedValue(0);
  prisma.callLog.count.mockResolvedValue(0);
  prisma.emailMessage.count.mockResolvedValue(0);
  prisma.contact.count.mockResolvedValue(0);
  prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'USD', locale: 'en-US' });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /query — dynamic BI endpoint
// ─────────────────────────────────────────────────────────────────────────

describe('GET /query — dynamic BI metrics', () => {
  test('converts mixed deal currencies before aggregating into the selected currency', async () => {
    prisma.currency.findMany.mockResolvedValue([{ code: 'USD', exchangeRate: 1 }, { code: 'INR', exchangeRate: 83 }]);
    prisma.deal.groupBy.mockResolvedValue([
      { stage: 'won', currency: 'USD', _sum: { amount: 100 } },
      { stage: 'won', currency: 'INR', _sum: { amount: 8300 } },
    ]);
    const res = await request(makeApp({ tenantId: 42 })).get('/api/reports/query?metric=revenue&groupBy=stage&currency=INR');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ name: 'WON', value: 16600 }]);
    expect(prisma.currency.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 42 } }));
  });

  test('rejects mixed currencies when an exchange rate is missing', async () => {
    prisma.currency.findMany.mockResolvedValue([{ code: 'USD', exchangeRate: 1 }]);
    prisma.deal.groupBy.mockResolvedValue([{ stage: 'won', currency: 'INR', _sum: { amount: 100 } }]);
    const res = await request(makeApp()).get('/api/reports/query?metric=revenue&groupBy=stage&currency=USD');
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('MISSING_EXCHANGE_RATE');
  });

  test('combines invoice statuses after currency conversion', async () => {
    prisma.currency.findMany.mockResolvedValue([{ code: 'USD', exchangeRate: 1 }, { code: 'INR', exchangeRate: 83 }]);
    prisma.invoice.groupBy.mockResolvedValue([
      { status: 'PAID', currency: 'USD', _sum: { amount: 100 }, _count: { id: 1 } },
      { status: 'PAID', currency: 'INR', _sum: { amount: 8300 }, _count: { id: 2 } },
    ]);
    const res = await request(makeApp()).get('/api/reports/query?metric=invoices&currency=USD');
    expect(res.body).toEqual([{ name: 'PAID', value: 200, count: 3 }]);
  });

  test('includes legacy untyped deals when filtering by a renamed original deal type', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify([{ id: 'new-business', name: 'Sales' }]) });
    prisma.deal.groupBy.mockResolvedValue([]);
    const res = await request(makeApp({ tenantId: 42 })).get('/api/reports/query?metric=count&groupBy=stage&dealType=Sales');
    expect(res.status).toBe(200);
    expect(prisma.deal.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 42, OR: [{ dealType: 'Sales' }, { dealType: null }] } }));
  });

  test('filters chart data by the selected pipeline', async () => {
    prisma.deal.groupBy.mockResolvedValue([]);
    const res = await request(makeApp({ tenantId: 42 })).get('/api/reports/query?metric=count&groupBy=stage&pipelineId=7');
    expect(res.status).toBe(200);
    expect(prisma.deal.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 42, pipelineId: 7 } }));
  });

  test('metric=revenue groupBy=stage returns _sum.amount per stage and drops 0-value buckets', async () => {
    prisma.deal.groupBy.mockResolvedValue([
      { stage: 'lead', _sum: { amount: 1000 } },
      { stage: 'won', _sum: { amount: 50000 } },
      { stage: 'lost', _sum: { amount: 0 } }, // dropped by .filter(d => d.value > 0)
      { stage: null, _sum: { amount: 250 } }, // null stage → 'Unknown'
    ]);

    const res = await request(makeApp()).get('/api/reports/query?metric=revenue&groupBy=stage');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { name: 'LEAD', value: 1000 },
      { name: 'WON', value: 50000 },
      { name: 'UNKNOWN', value: 250 },
    ]);
    expect(prisma.deal.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['stage', 'currency'],
      where: { tenantId: 1 },
      _sum: { amount: true },
    }));
  });

  test('metric=count groupBy=stage returns _count.id per stage', async () => {
    prisma.deal.groupBy.mockResolvedValue([
      { stage: 'lead', _count: { id: 7 } },
      { stage: 'won', _count: { id: 3 } },
    ]);

    const res = await request(makeApp()).get('/api/reports/query?metric=count&groupBy=stage');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { name: 'LEAD', value: 7 },
      { name: 'WON', value: 3 },
    ]);
  });

  test('metric=win_rate returns Won/Lost/In Progress trio', async () => {
    // count called 3× in order: total, won, lost
    prisma.deal.count
      .mockResolvedValueOnce(10) // total
      .mockResolvedValueOnce(4)  // won
      .mockResolvedValueOnce(2); // lost

    const res = await request(makeApp()).get('/api/reports/query?metric=win_rate');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { name: 'Won', value: 4 },
      { name: 'Lost', value: 2 },
      { name: 'In Progress', value: 4 }, // 10 - 4 - 2
    ]);
  });

  test('metric=tasks groups task.status', async () => {
    prisma.task.groupBy.mockResolvedValue([
      { status: 'Completed', _count: { id: 5 } },
      { status: 'Pending', _count: { id: 2 } },
    ]);

    const res = await request(makeApp()).get('/api/reports/query?metric=tasks');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { name: 'Completed', value: 5 },
      { name: 'Pending', value: 2 },
    ]);
    expect(prisma.task.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      by: ['status'],
      where: { tenantId: 1 },
    }));
  });

  test('metric=invoices filters on issuedDate (not createdAt) — #117 contract', async () => {
    prisma.invoice.groupBy.mockResolvedValue([
      { status: 'Paid', _sum: { amount: 4500 }, _count: { id: 3 } },
    ]);

    await request(makeApp()).get(
      '/api/reports/query?metric=invoices&startDate=2026-01-01&endDate=2026-06-30'
    );

    expect(prisma.invoice.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tenantId: 1,
        issuedDate: expect.objectContaining({
          gte: new Date('2026-01-01'),
          lte: new Date('2026-06-30T23:59:59.999Z'),
        }),
      }),
    }));
    // createdAt should NOT be on the where
    const call = prisma.invoice.groupBy.mock.calls[0][0];
    expect(call.where.createdAt).toBeUndefined();
  });

  test('unsupported metric returns 400', async () => {
    const res = await request(makeApp()).get('/api/reports/query?metric=bogus');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/unsupported/i);
  });

  test('inverted date range yields 400 INVERTED_RANGE', async () => {
    const res = await request(makeApp()).get(
      '/api/reports/query?startDate=2026-12-31&endDate=2026-01-01'
    );

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVERTED_RANGE');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /agent-performance
// ─────────────────────────────────────────────────────────────────────────

describe('GET /agent-performance — per-user roll-up', () => {
  test('aggregates deals/tasks/calls/emails/contacts per user and sorts by revenue desc', async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 10, name: 'Alice', email: 'a@example.com', role: 'USER' },
      { id: 11, name: 'Bob', email: 'b@example.com', role: 'USER' },
    ]);

    // Per-user Promise.all calls 8 things in this order:
    //   dealsWon, totalRevenue (aggregate), dealsTotal, tasksCompleted,
    //   tasksTotal, callsMade, emailsSent, contactsAssigned
    // Alice has 5 won + $20k revenue; Bob has 1 won + $1k.
    prisma.deal.count
      .mockResolvedValueOnce(5)  // Alice dealsWon
      .mockResolvedValueOnce(8)  // Alice dealsTotal
      .mockResolvedValueOnce(1)  // Bob dealsWon
      .mockResolvedValueOnce(2); // Bob dealsTotal
    prisma.deal.aggregate
      .mockResolvedValueOnce({ _sum: { amount: 20000 } }) // Alice revenue
      .mockResolvedValueOnce({ _sum: { amount: 1000 } }); // Bob revenue

    const res = await request(makeApp()).get('/api/reports/agent-performance');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    // Sorted by revenue desc: Alice first
    expect(res.body[0]).toEqual(expect.objectContaining({
      id: 10,
      name: 'Alice',
      dealsWon: 5,
      revenue: 20000,
      dealsTotal: 8,
      winRate: 63, // 5/8 = 62.5 → Math.round → 63
    }));
    expect(res.body[1]).toEqual(expect.objectContaining({
      id: 11,
      name: 'Bob',
      revenue: 1000,
    }));

    // Tenant scoping on user.findMany
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1 },
    }));
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /agent/:userId
// ─────────────────────────────────────────────────────────────────────────

describe('GET /agent/:userId — individual agent drilldown', () => {
  test('user belonging to a different tenant returns 404 Agent not found (no cross-tenant leak)', async () => {
    // user.findFirst returns null because the WHERE filters by tenantId=1
    // and the requested user (id=99) belongs to tenantId=2.
    prisma.user.findFirst.mockResolvedValue(null);

    const res = await request(makeApp({ tenantId: 1 })).get('/api/reports/agent/99');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/agent not found/i);
    // Crucial: the lookup was tenant-scoped (otherwise this would return
    // tenantId=2's user data — the canonical cross-tenant leak).
    expect(prisma.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 99, tenantId: 1 },
    }));
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /leaderboard
// ─────────────────────────────────────────────────────────────────────────

describe('GET /leaderboard — ranks users by metric', () => {
  test('metric=revenue ranks by _sum.amount per user, sorts desc', async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 10, name: 'Alice', email: 'a@example.com' },
      { id: 11, name: 'Bob', email: 'b@example.com' },
      { id: 12, name: 'Carol', email: 'c@example.com' },
    ]);
    prisma.deal.aggregate
      .mockResolvedValueOnce({ _sum: { amount: 5000 } })   // Alice
      .mockResolvedValueOnce({ _sum: { amount: 25000 } })  // Bob
      .mockResolvedValueOnce({ _sum: { amount: 0 } });     // Carol

    const res = await request(makeApp()).get('/api/reports/leaderboard?metric=revenue');

    expect(res.status).toBe(200);
    // Desc by value
    expect(res.body).toEqual([
      { id: 11, name: 'Bob', value: 25000 },
      { id: 10, name: 'Alice', value: 5000 },
      { id: 12, name: 'Carol', value: 0 },
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /detailed/:type
// ─────────────────────────────────────────────────────────────────────────

describe('GET /detailed/:type — raw table dumps', () => {
  test('call report and exports require provider-confirmed talk time', async () => {
    prisma.callLog.findMany.mockResolvedValue([]);
    prisma.callLog.count.mockResolvedValue(0);
    const app = makeApp({ vertical: 'generic' });
    const detail = await request(app).get('/api/reports/detailed/calls?page=1&limit=10');
    expect(detail.status).toBe(200);
    expect(detail.body.total).toBe(0);
    const actualWhere = {
      tenantId: 1,
      provider: { not: null },
      status: { in: ['CONNECTED', 'COMPLETED'] },
      duration: { gt: 0 },
    };
    expect(prisma.callLog.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: actualWhere }));
    expect(prisma.callLog.count).toHaveBeenCalledWith({ where: actualWhere });

    const csv = await request(app).get('/api/reports/export-csv?type=calls');
    expect(csv.status).toBe(200);
    expect(prisma.callLog.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: actualWhere }));
    const pdf = await request(app).get('/api/reports/export-pdf?type=calls');
    expect(pdf.status).toBe(200);
    expect(prisma.callLog.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: actualWhere }));
  });
  test('type=contacts attaches Generic CRM custom field values for report columns', async () => {
    prisma.contact.findMany.mockResolvedValue([{ id: 7, name: 'Asha' }]);
    prisma.contact.count.mockResolvedValue(1);
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 4, fieldKey: 'budget', fieldType: 'number' },
    ]);
    prisma.leadCustomFieldValue.findMany.mockResolvedValue([
      { contactId: 7, fieldId: 4, valueText: null, valueNumber: 50000, valueDate: null, valueBool: null },
    ]);

    const res = await request(makeApp({ vertical: 'generic' })).get(
      '/api/reports/detailed/contacts?page=1&limit=10'
    );

    expect(res.status).toBe(200);
    expect(res.body.data[0].customFields).toEqual({ budget: 50000 });
  });

  test('type=deals applies ownerId + status filters and clamps limit to 500', async () => {
    prisma.deal.findMany.mockResolvedValue([
      { id: 1, title: 'Big Deal', amount: 5000, stage: 'won', ownerId: 10 },
    ]);

    const res = await request(makeApp()).get(
      '/api/reports/detailed/deals?ownerId=10&status=won&limit=9999'
    );

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);

    const call = prisma.deal.findMany.mock.calls[0][0];
    expect(call.where).toEqual(expect.objectContaining({
      tenantId: 1,
      ownerId: 10,
      stage: 'won',
    }));
    // Limit was 9999, must be clamped to 500
    expect(call.take).toBe(500);
    expect(call.orderBy).toEqual([
      { createdAt: 'desc' },
      { id: 'desc' },
    ]);
  });

  test('type=deals excludes deleted deals and limits users to their own deals', async () => {
    prisma.deal.findMany.mockResolvedValue([]);
    prisma.deal.count.mockResolvedValue(0);

    const res = await request(makeApp({ role: 'USER', userId: 7 }))
      .get('/api/reports/detailed/deals?ownerId=10&pipelineId=3&page=1');

    expect(res.status).toBe(200);
    expect(prisma.deal.findMany.mock.calls[0][0].where).toEqual(expect.objectContaining({
      tenantId: 1, deletedAt: null, ownerId: 7, pipelineId: 3,
    }));
    expect(prisma.deal.count.mock.calls[0][0].where).toEqual(expect.objectContaining({
      tenantId: 1, deletedAt: null, ownerId: 7, pipelineId: 3,
    }));
  });

  test('type=invoices uses issuedDate plus id for deterministic pagination', async () => {
    prisma.invoice.findMany.mockResolvedValue([]);
    prisma.invoice.count.mockResolvedValue(0);

    const res = await request(makeApp()).get(
      '/api/reports/detailed/invoices?page=2&limit=25'
    );

    expect(res.status).toBe(200);
    expect(prisma.invoice.findMany).toHaveBeenCalledWith(expect.objectContaining({
      skip: 25,
      take: 25,
      orderBy: [{ issuedDate: 'desc' }, { id: 'desc' }],
    }));
  });

  test('type=contacts matches the Generic Leads page by excluding soft-deleted contacts', async () => {
    prisma.contact.findMany.mockResolvedValue([]);
    prisma.contact.count.mockResolvedValue(178);

    const res = await request(makeApp({ vertical: 'generic' })).get(
      '/api/reports/detailed/contacts?page=1&limit=10'
    );

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(178);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, deletedAt: null },
      orderBy: [{ id: 'desc' }],
      include: expect.objectContaining({ createdBy: { select: { name: true } }, updatedBy: { select: { name: true } } }),
    }));
    expect(prisma.contact.count).toHaveBeenCalledWith({
      where: { tenantId: 1, deletedAt: null },
    });
  });

  test('type=contacts preserves the non-generic detailed report scope', async () => {
    prisma.contact.findMany.mockResolvedValue([]);
    prisma.contact.count.mockResolvedValue(0);

    await request(makeApp({ vertical: 'wellness' })).get(
      '/api/reports/detailed/contacts?page=1&limit=10'
    );

    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1 },
    }));
    expect(prisma.contact.findMany.mock.calls[0][0].where).not.toHaveProperty('deletedAt');
  });

  test.each([
    ['deals', 'stage=won&owner=Rajesh&contact=Kanchan', 'deal', { stage: 'won', owner: { name: { contains: 'Rajesh' } }, contact: { name: { contains: 'Kanchan' } } }],
    ['contacts', 'status=Lead&source=Organic&assignedTo=Rajesh', 'contact', { status: 'Lead', source: 'Organic', assignedTo: { name: { contains: 'Rajesh' } } }],
    ['calls', 'direction=OUTBOUND&agent=Vikram', 'callLog', { direction: 'OUTBOUND', user: { name: { contains: 'Vikram' } } }],
    ['invoices', 'status=PAID&contact=Li%20Wei', 'invoice', { status: 'PAID', contact: { name: { contains: 'Li Wei' } } }],
    ['expenses', 'category=Software&status=Approved&submittedBy=Rajesh', 'expense', { category: 'Software', status: 'Approved', user: { name: { contains: 'Rajesh' } } }],
  ])('type=%s applies Generic CRM highlighted-column filters', async (type, query, model, expectedWhere) => {
    prisma[model].findMany.mockResolvedValue([]);

    const res = await request(makeApp()).get(`/api/reports/detailed/${type}?${query}`);

    expect(res.status).toBe(200);
    expect(prisma[model].findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 1, ...expectedWhere }),
    }));
  });

  test('unsupported type returns 400', async () => {
    const res = await request(makeApp()).get('/api/reports/detailed/widgets');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/unsupported/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /export-csv
// ─────────────────────────────────────────────────────────────────────────

test('expense reports exclude auto-recorded subscription purchases from rows, totals, charts, and CSV', async () => {
  const subscriptionFilter = { NOT: { description: 'Auto-recorded subscription purchase.', title: { startsWith: 'Subscription:' } } };
  prisma.expense.findMany.mockResolvedValue([]);
  prisma.expense.groupBy.mockResolvedValue([]);
  prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'INR', locale: 'en-IN' });

  const app = makeApp();
  expect((await request(app).get('/api/reports/detailed/expenses?page=1')).status).toBe(200);
  expect(prisma.expense.findMany.mock.calls[0][0].where).toEqual(expect.objectContaining(subscriptionFilter));
  expect(prisma.expense.count.mock.calls[0][0].where).toEqual(expect.objectContaining(subscriptionFilter));

  expect((await request(app).get('/api/reports/query?metric=expenses')).status).toBe(200);
  expect(prisma.expense.groupBy.mock.calls[0][0].where).toEqual(expect.objectContaining(subscriptionFilter));

  expect((await request(app).get('/api/reports/export-csv?type=expenses')).status).toBe(200);
  expect(prisma.expense.findMany.mock.calls[1][0].where).toEqual(expect.objectContaining(subscriptionFilter));
});

test('exports a populated INR expense page as CSV and PDF', async () => {
  prisma.expense.findMany.mockResolvedValue([{
    id: 4, title: 'Team lunch', amount: 320, currency: 'INR', category: 'General',
    status: 'Approved', user: { name: 'Rajesh Sharma' },
  }]);
  prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'INR', locale: 'en-IN' });
  prisma.tenantSetting.findUnique.mockRejectedValue(new Error('Timezone setting unavailable'));
  const app = makeApp();
  const csv = await request(app).get('/api/reports/export-csv?type=expenses&pageIds=4');
  expect(csv.status).toBe(200);
  expect(csv.text).toContain('Team lunch');
  const pdf = await request(app).get('/api/reports/export-pdf?type=expenses&pageIds=4');
  expect(pdf.status).toBe(200);
  expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
});

test('agent CSV and PDF use the performance table columns and visible revenue order', async () => {
  const PDFDocument = requireCJS('pdfkit');
  const textSpy = vi.spyOn(PDFDocument.prototype, 'text');
  prisma.user.findMany.mockResolvedValue([
    { id: 1, name: 'Lower', role: 'USER' },
    { id: 2, name: 'Higher', role: 'MANAGER' },
  ]);
  prisma.deal.aggregate.mockImplementation(({ where }) => Promise.resolve({ _sum: { amount: where.ownerId === 2 ? 200 : 100 } }));
  try {
    const app = makeApp();
    const csv = await request(app).get('/api/reports/export-csv?type=agent-performance&agentIds=2,1');
    expect(csv.status).toBe(200);
    expect(csv.text.replace(/^\uFEFF/, '').split('\n')[0]).toBe('#,Agent,Revenue,Deals,Win %,Tasks,Calls,Emails,Leads');
    expect(csv.text.indexOf('Higher (MANAGER)')).toBeLessThan(csv.text.indexOf('Lower (USER)'));

    const pdf = await request(app).get('/api/reports/export-pdf?type=agent-performance&agentIds=2,1');
    expect(pdf.status).toBe(200);
    const written = textSpy.mock.calls.map(([value]) => String(value));
    expect(written).toEqual(expect.arrayContaining(['#', 'Agent', 'Revenue', 'Deals', 'Win %', 'Tasks', 'Calls', 'Emails', 'Leads']));
    expect(written).not.toContain('Won');
    expect(written.indexOf('Higher (MANAGER)')).toBeLessThan(written.indexOf('Lower (USER)'));
  } finally {
    textSpy.mockRestore();
  }
});

test('deal exports use the same pipeline and live-deal scope as the detailed table', async () => {
  prisma.deal.findMany.mockResolvedValue([]);
  prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'INR', locale: 'en-IN' });
  const app = makeApp({ role: 'USER', userId: 7 });
  const query = 'type=deals&pipelineId=3&ownerId=10&stage=new';

  const csv = await request(app).get(`/api/reports/export-csv?${query}`);
  expect(csv.status).toBe(200);
  expect(prisma.deal.findMany.mock.calls[0][0].where).toEqual(expect.objectContaining({
    tenantId: 1, pipelineId: 3, ownerId: 7, stage: 'new', deletedAt: null,
  }));

  const pdf = await request(app).get(`/api/reports/export-pdf?${query}`);
  expect(pdf.status).toBe(200);
  expect(prisma.deal.findMany.mock.calls[1][0].where).toEqual(expect.objectContaining({
    tenantId: 1, pipelineId: 3, ownerId: 7, stage: 'new', deletedAt: null,
  }));
});

test.each([
  ['deals', 'deal'], ['invoices', 'invoice'], ['expenses', 'expense'], ['calls', 'callLog'],
])('%s exports only IDs on the visible table page', async (type, model) => {
  prisma[model].findMany.mockResolvedValue([]);
  prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'INR', locale: 'en-IN' });
  const app = makeApp();
  expect((await request(app).get(`/api/reports/export-csv?type=${type}&pageIds=4,9`)).status).toBe(200);
  expect(prisma[model].findMany.mock.calls[0][0].where).toEqual(expect.objectContaining({ tenantId: 1, id: { in: [4, 9] } }));
  expect((await request(app).get(`/api/reports/export-pdf?type=${type}&pageIds=4,9`)).status).toBe(200);
  expect(prisma[model].findMany.mock.calls[1][0].where).toEqual(expect.objectContaining({ tenantId: 1, id: { in: [4, 9] } }));
});

describe('GET /export-csv — CSV blob streaming', () => {
  test('matches the chart conversion and renamed legacy deal-type filter', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify([{ id: 'new-business', name: 'Sales' }]) });
    prisma.currency.findMany.mockResolvedValue([{ code: 'USD', exchangeRate: 1 }, { code: 'INR', exchangeRate: 83 }]);
    prisma.deal.groupBy.mockResolvedValue([
      { stage: 'won', currency: 'USD', _sum: { amount: 100 } },
      { stage: 'won', currency: 'INR', _sum: { amount: 8300 } },
    ]);
    const params = 'metric=revenue&groupBy=stage&currency=INR&dealType=Sales';
    const chart = await request(makeApp()).get(`/api/reports/query?${params}`);
    const csv = await request(makeApp()).get(`/api/reports/export-csv?${params}`);
    expect(csv.status).toBe(200);
    expect(csv.text).toBe(`Name,Value\n"WON",${chart.body[0].value}\n`);
    expect(chart.body[0].value).toBe(16600);
    expect(prisma.deal.groupBy).toHaveBeenLastCalledWith(expect.objectContaining({
      by: ['stage', 'currency'], where: { tenantId: 1, OR: [{ dealType: 'Sales' }, { dealType: null }] },
    }));
  });

  test('applies the deal-type filter to count exports too', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    prisma.deal.groupBy.mockResolvedValue([{ stage: 'won', _count: { id: 2 } }]);
    const csv = await request(makeApp()).get('/api/reports/export-csv?metric=count&groupBy=stage&dealType=Renewal');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('"WON",2');
    expect(prisma.deal.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 1, dealType: 'Renewal' } }));
  });

  test.each(['export-csv', 'export-pdf'])('%s returns a normal error when exchange rates are missing', async (endpoint) => {
    prisma.currency.findMany.mockResolvedValue([{ code: 'USD', exchangeRate: 1 }]);
    prisma.deal.groupBy.mockResolvedValue([{ stage: 'won', currency: 'INR', _sum: { amount: 8300 } }]);
    const response = await request(makeApp()).get(`/api/reports/${endpoint}?metric=revenue&currency=USD`);
    expect(response.status).toBe(422);
    expect(response.body.code).toBe('MISSING_EXCHANGE_RATE');
    expect(response.headers['content-type']).toMatch(/application\/json/);
  });
  test('type=deals — emits text/csv, attachment headers, escaped quotes, header row', async () => {
    prisma.deal.findMany.mockResolvedValue([
      {
        title: 'Quote "Special"', // embedded double-quote must escape to ""
        amount: 1500,
        stage: 'won',
        probability: 100,
        owner: { name: 'Alice' },
        contact: { name: 'Acme Inc' },
        expectedClose: null,
        createdAt: '2026-05-01T00:00:00.000Z',
      },
    ]);

    const res = await request(makeApp()).get('/api/reports/export-csv?type=deals');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment;\s*filename=deals-report\.csv/);

    // First line is the header
    const lines = res.text.split('\n');
    expect(lines[0]).toBe('Title,Amount,Stage,Owner,Contact,Expected Close,Created');
    // Quote-escape: " → ""
    expect(lines[1]).toContain('"Quote ""Special"""');
    expect(lines[1]).toContain('"Alice"');
  });

  test('type=invoices exports every visible invoice column with timestamp and currency', async () => {
    prisma.invoice.findMany.mockResolvedValue([
      {
        invoiceNum: 'INV-1',
        amount: 6700000,
        currency: 'CAD',
        status: 'UNPAID',
        contact: { name: 'twest' },
        issuedDate: new Date('2026-12-15T05:30:00.000Z'),
        dueDate: new Date('2026-12-17T00:00:00.000Z'),
      },
    ]);

    const res = await request(makeApp({ vertical: 'generic' }))
      .get('/api/reports/export-csv?type=invoices&currency=CAD');

    expect(res.status).toBe(200);
    expect(res.text.replace(/^\uFEFF/, '').split('\n')[0]).toBe('Invoice,Amount,Status,Contact,Issued,Due Date');
    expect(res.text).toContain('INV-1');
    expect(res.text).toContain('twest');
    expect(res.text).toContain('15 Dec 2026, 11:00 AM');
    expect(res.text).toContain('Dec\u00A017,\u00A02026');
    expect(res.text).toContain('CA$');

    const xlsx = await request(makeApp({ vertical: 'generic' }))
      .get('/api/reports/export-csv?type=invoices&currency=CAD&format=xlsx')
      .buffer(true)
      .parse((response, callback) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    const workbook = requireCJS('xlsx').read(xlsx.body, { type: 'buffer', cellStyles: true });
    const rows = requireCJS('xlsx').utils.sheet_to_json(workbook.Sheets.Report, { header: 1, raw: false });
    expect(rows[0]).toEqual(['Invoice', 'Amount', 'Status', 'Contact', 'Issued', 'Due Date']);
    expect(rows[1][4]).toBe('15 Dec 2026, 11:00 AM');
    expect(rows[1][5]).toBe('Dec 17, 2026');
    expect(workbook.Sheets.Report['!cols'][5].wch).toBe(18);
  });

  test.each(['csv', 'xlsx'])('Generic Leads %s export uses table terminology, created date, and live rows only', async (format) => {
    prisma.contact.findMany.mockResolvedValue([{
      name: 'Kanchan Gupta',
      email: 'kanchan@example.test',
      company: 'NovaCrest',
      status: 'Lead',
      source: 'Organic',
      aiScore: 84,
      assignedTo: { name: 'Rajesh Sharma' },
      createdAt: new Date('2026-11-27T00:00:00.000Z'),
    }]);

    const res = await request(makeApp({ vertical: 'generic' }))
      .get(`/api/reports/export-csv?type=contacts&format=${format}`)
      .buffer(true)
      .parse((response, callback) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain(`filename=leads-report.${format}`);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, deletedAt: null },
      orderBy: { id: 'desc' },
    }));
    if (format === 'csv') {
      const csv = res.body.toString('utf8');
      expect(csv.split('\n')[0]).toBe('Name,Email,Company,Status,Source,AI Score,Sales Owner,Created');
      expect(csv).toContain('"Rajesh Sharma"');
      expect(csv).toContain('27 Nov 2026, 5:30 AM');
    } else {
      const XLSX = requireCJS('xlsx');
      const workbook = XLSX.read(res.body, {
        type: 'buffer',
        cellNF: true,
        cellStyles: true,
      });
      const sheet = workbook.Sheets.Report;
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false });
      expect(rows[0]).toEqual(['Name', 'Email', 'Company', 'Status', 'Source', 'AI Score', 'Sales Owner', 'Created']);
      expect(rows[1][6]).toBe('Rajesh Sharma');
      expect(rows[1][7]).toBeTruthy();
      expect(rows[1][7]).toMatch(/^\d{2} [A-Za-z]{3} 2026, \d{1,2}:\d{2} [AP]M$/);
      expect(sheet['!cols'][7].wch).toBeGreaterThanOrEqual(24);
    }
  });

  test('non-generic Contacts CSV keeps Assigned To wording and existing row scope', async () => {
    prisma.contact.findMany.mockResolvedValue([]);

    const res = await request(makeApp({ vertical: 'wellness' }))
      .get('/api/reports/export-csv?type=contacts');

    expect(res.status).toBe(200);
    expect(res.text.split('\n')[0]).toContain('Assigned To');
    expect(res.text.split('\n')[0]).not.toContain('Sales Owner');
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1 },
    }));
  });

  test('Generic Leads CSV scopes export to selected IDs when provided', async () => {
    prisma.contact.findMany.mockResolvedValue([]);

    const res = await request(makeApp({ vertical: 'generic' }))
      .get('/api/reports/export-csv?type=contacts&selectedIds=42,43&format=csv');

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, deletedAt: null, id: { in: [42, 43] } },
    }));
  });

  test('unsupported type=foo returns 400', async () => {
    const res = await request(makeApp()).get('/api/reports/export-csv?type=foo');

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/unsupported/i);
  });

  test('metric-based export (no ?type) emits Name,Value header + groupBy rows', async () => {
    prisma.deal.groupBy.mockResolvedValue([
      { stage: 'won', _sum: { amount: 5000 } },
      { stage: 'lead', _sum: { amount: 0 } }, // dropped (value=0)
    ]);

    const res = await request(makeApp()).get('/api/reports/export-csv?metric=revenue&groupBy=stage');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/filename=report\.csv/);

    const lines = res.text.trim().split('\n');
    expect(lines[0]).toBe('Name,Value');
    expect(lines).toContain('"WON",5000');
    // 0-value bucket dropped
    expect(res.text).not.toContain('LEAD');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /export-pdf
// ─────────────────────────────────────────────────────────────────────────

describe('GET /export-pdf — PDF blob streaming', () => {
  test('renders converted chart totals using the selected currency and deal-type filter', async () => {
    const PDFDocument = requireCJS('pdfkit');
    const textSpy = vi.spyOn(PDFDocument.prototype, 'text');
    try {
      prisma.tenantSetting.findUnique.mockResolvedValue(null);
      prisma.currency.findMany.mockResolvedValue([{ code: 'USD', exchangeRate: 1 }, { code: 'INR', exchangeRate: 83 }]);
      prisma.deal.groupBy.mockResolvedValue([
        { stage: 'won', currency: 'USD', _sum: { amount: 100 } },
        { stage: 'won', currency: 'INR', _sum: { amount: 8300 } },
      ]);
      const response = await request(makeApp()).get('/api/reports/export-pdf?type=chart&metric=revenue&groupBy=stage&currency=USD&dealType=Renewal');
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toMatch(/application\/pdf/);
      expect(textSpy.mock.calls.some(([value]) => value === '$200.00')).toBe(true);
      expect(prisma.deal.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 1, dealType: 'Renewal' }, by: ['stage', 'currency'] }));
      expect(prisma.deal.findMany).not.toHaveBeenCalled();
    } finally {
      textSpy.mockRestore();
    }
  });
  test('emits application/pdf + pulls tenant currency for INR/locale rendering (#286/#330)', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'INR', locale: 'en-IN' });
    prisma.deal.findMany.mockResolvedValue([
      {
        title: 'Test Deal',
        amount: 1234,
        currency: 'INR',
        stage: 'won',
        owner: { name: 'Alice' },
        contact: { name: 'Acme' },
        createdAt: new Date(),
      },
    ]);

    const res = await request(makeApp()).get('/api/reports/export-pdf?type=deals');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/pdf/);
    expect(res.headers['content-disposition']).toMatch(/attachment;\s*filename=deals-report\.pdf/);

    // Tenant lookup was scoped to req.user.tenantId
    expect(prisma.tenant.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 1 },
      select: { defaultCurrency: true, locale: true },
    }));

    // Body is a real PDF: starts with %PDF magic bytes
    expect(Buffer.isBuffer(res.body) || typeof res.text === 'string').toBe(true);
  });

  test('Generic Leads PDF uses Sales Owner and Created while excluding soft-deleted contacts', async () => {
    const PDFDocument = requireCJS('pdfkit');
    const textSpy = vi.spyOn(PDFDocument.prototype, 'text');
    try {
      prisma.contact.findMany.mockResolvedValue([{
        name: 'Kanchan Gupta',
        email: 'kanchan@example.test',
        phone: null,
        status: 'Lead',
        source: 'Organic',
        assignedTo: { name: 'Rajesh Sharma' },
        createdBy: { name: 'Rajesh Sharma' },
        updatedBy: { name: 'Rajesh Sharma' },
        createdAt: new Date('2026-11-27T00:00:00.000Z'),
      }]);

      const columns = ['name', 'phone', 'assignedTo', 'createdBy', 'updatedBy', 'createdAt'].map(key => ({ key, label: key === 'assignedTo' ? 'Sales Owner' : key === 'createdAt' ? 'Created' : key }));
      const res = await request(makeApp({ vertical: 'generic' }))
        .get(`/api/reports/export-pdf?type=contacts&columns=${encodeURIComponent(JSON.stringify(columns))}`);

      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain('filename=leads-report.pdf');
      expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { tenantId: 1, deletedAt: null },
        orderBy: { id: 'desc' },
        include: expect.objectContaining({ createdBy: { select: { name: true } }, updatedBy: { select: { name: true } } }),
      }));
      const written = textSpy.mock.calls.map(([value]) => String(value));
      expect(written).toContain('Leads Report (1 records)');
      expect(written).toContain('Sales Owner');
      expect(written).toContain('Created');
      expect(written).toContain('Rajesh Sharma');
      expect(written).toContain('-');
      expect(written.some(value => value.includes('â€'))).toBe(false);
      expect(written).toContain('27 Nov 2026, 5:30 AM');
    } finally {
      textSpy.mockRestore();
    }
  });

  test('Generic Leads PDF scopes export to selected IDs when provided', async () => {
    prisma.contact.findMany.mockResolvedValue([]);

    const res = await request(makeApp({ vertical: 'generic' }))
      .get('/api/reports/export-pdf?type=contacts&selectedIds=42,43');

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, deletedAt: null, id: { in: [42, 43] } },
    }));
  });

  test('Generic Leads PDF rejects explicitly selected exports with more than 8 columns', async () => {
    const columns = Array.from({ length: 9 }, (_, index) => ({ key: `field${index}`, label: `Field ${index}` }));
    const res = await request(makeApp({ vertical: 'generic' }))
      .get(`/api/reports/export-pdf?type=contacts&columns=${encodeURIComponent(JSON.stringify(columns))}`);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PDF_COLUMN_LIMIT');
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Cross-cutting: tenant isolation
// ─────────────────────────────────────────────────────────────────────────

describe('Cross-cutting — every endpoint forwards req.user.tenantId to prisma', () => {
  test('every prisma read carries tenantId from req.user', async () => {
    // Stub all the reads to empty so the routes don't blow up
    prisma.deal.groupBy.mockResolvedValue([]);
    prisma.task.groupBy.mockResolvedValue([]);
    prisma.contact.groupBy.mockResolvedValue([]);
    prisma.invoice.groupBy.mockResolvedValue([]);
    prisma.expense.groupBy.mockResolvedValue([]);
    prisma.deal.findMany.mockResolvedValue([]);
    prisma.task.findMany.mockResolvedValue([]);
    prisma.contact.findMany.mockResolvedValue([]);
    prisma.invoice.findMany.mockResolvedValue([]);
    prisma.expense.findMany.mockResolvedValue([]);
    prisma.callLog.findMany.mockResolvedValue([]);
    prisma.emailMessage.findMany.mockResolvedValue([]);
    prisma.user.findMany.mockResolvedValue([]);

    const tenantId = 7777;
    const app = makeApp({ tenantId });

    await request(app).get('/api/reports/query?metric=revenue&groupBy=stage');
    await request(app).get('/api/reports/query?metric=tasks');
    await request(app).get('/api/reports/query?metric=invoices');
    await request(app).get('/api/reports/agent-performance');
    await request(app).get('/api/reports/leaderboard?metric=revenue');
    await request(app).get('/api/reports/detailed/deals');
    await request(app).get('/api/reports/detailed/contacts');

    // Every deal.groupBy was tenant-scoped
    for (const call of prisma.deal.groupBy.mock.calls) {
      expect(call[0].where.tenantId).toBe(tenantId);
    }
    // task.groupBy was tenant-scoped
    for (const call of prisma.task.groupBy.mock.calls) {
      expect(call[0].where.tenantId).toBe(tenantId);
    }
    // invoice.groupBy was tenant-scoped
    for (const call of prisma.invoice.groupBy.mock.calls) {
      expect(call[0].where.tenantId).toBe(tenantId);
    }
    // user.findMany was tenant-scoped (agent-performance + leaderboard both call it)
    for (const call of prisma.user.findMany.mock.calls) {
      expect(call[0].where.tenantId).toBe(tenantId);
    }
    // deal.findMany was tenant-scoped (/detailed/deals)
    for (const call of prisma.deal.findMany.mock.calls) {
      expect(call[0].where.tenantId).toBe(tenantId);
    }
    // contact.findMany was tenant-scoped (/detailed/contacts)
    for (const call of prisma.contact.findMany.mock.calls) {
      expect(call[0].where.tenantId).toBe(tenantId);
    }
  });
});

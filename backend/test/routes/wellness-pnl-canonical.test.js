// @ts-check
/**
 * Unit test for #565 (HI-16) — canonical revenue source.
 *
 * Pins that GET /api/wellness/reports/pnl-by-service exposes a
 * top-level `totalRevenue` scalar that equals SUM(rows[].revenue).
 *
 * OwnerDashboard's "Revenue this month" KPI now reads from this field
 * so it agrees with the figure surfaced on /wellness/reports. Pre-fix
 * the dashboard pulled today.expectedRevenue from /api/wellness/dashboard
 * (a different scope: scheduled-not-completed) which never reconciled
 * with the P&L tab's realised revenue.
 *
 * Drift-vs-card notes:
 *   - The issue body suggested `totalRevenue` as the field name; the
 *     route already exposed `totals.revenue` (sum of bucketed rows) and
 *     `canonical.revenue` (sum across ALL completed visits including
 *     unbucketed). We add `totalRevenue` as an additive alias for the
 *     bucketed total (matches what the report's Revenue column shows)
 *     so existing callers of `totals.revenue` keep working.
 */

import { afterEach, describe, test, expect, beforeEach, vi } from 'vitest';
import prisma from '../../lib/prisma.js';

prisma.visit = prisma.visit || {};
prisma.visit.findMany = vi.fn();
prisma.service = prisma.service || {};
prisma.service.findMany = vi.fn();
prisma.serviceConsumption = prisma.serviceConsumption || {};
prisma.serviceConsumption.findMany = vi.fn();
prisma.invoice = prisma.invoice || {};
prisma.invoice.findMany = vi.fn();
prisma.patient = prisma.patient || { findFirst: vi.fn() };
prisma.contact = prisma.contact || {};
prisma.contact.findMany = vi.fn();
prisma.contact.findFirst = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findMany = vi.fn();
prisma.loyaltyTransaction = prisma.loyaltyTransaction || { findFirst: vi.fn(), aggregate: vi.fn(), findMany: vi.fn(), create: vi.fn() };
prisma.referral = prisma.referral || { findMany: vi.fn(), count: vi.fn() };
prisma.loyaltyConfig = prisma.loyaltyConfig || { findUnique: vi.fn(), upsert: vi.fn() };
prisma.auditLog = { create: vi.fn().mockResolvedValue({ id: 1 }) };

import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
const requireCJS = createRequire(import.meta.url);
const permissionModule = requireCJS('../../middleware/requirePermission');
const realGetUserPermissions = permissionModule.getUserPermissions;
const tenantVerticalModule = requireCJS('../../lib/tenantVertical');
const realResolveTenantVerticalDetailed = tenantVerticalModule.resolveTenantVerticalDetailed;
const wellnessRouter = requireCJS('../../routes/wellness');

function makeApp({ tenantId = 1, userId = 7, role = 'ADMIN', wellnessRole = 'admin' } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    // `vertical: 'wellness'` short-circuits resolveTenantVertical so we
    // don't hit prisma.tenant.findUnique (the test runner has no DB).
    req.user = { userId, tenantId, role, wellnessRole, vertical: 'wellness' };
    next();
  });
  app.use('/api/wellness', wellnessRouter);
  return app;
}

beforeEach(() => {
  tenantVerticalModule.resolveTenantVerticalDetailed = async () => ({
    vertical: 'wellness',
    lookupFailed: false,
    error: null,
  });
  prisma.visit.findMany.mockReset();
  prisma.visit.findMany.mockResolvedValue([]);
  prisma.service.findMany.mockReset();
  prisma.service.findMany.mockResolvedValue([]);
  prisma.serviceConsumption.findMany.mockReset();
  prisma.serviceConsumption.findMany.mockResolvedValue([]);
  prisma.invoice.findMany.mockReset();
  prisma.invoice.findMany.mockResolvedValue([]);
  prisma.contact.findMany.mockReset();
  prisma.contact.findMany.mockResolvedValue([]);
  prisma.contact.findFirst.mockReset();
  prisma.contact.findFirst.mockResolvedValue(null);
  prisma.user.findMany.mockReset();
  prisma.user.findMany.mockResolvedValue([]);
});

afterEach(() => {
  permissionModule.getUserPermissions = realGetUserPermissions;
  tenantVerticalModule.resolveTenantVerticalDetailed = realResolveTenantVerticalDetailed;
});

describe('GET /api/wellness/reports/pnl-by-service — #565 (HI-16)', () => {
  test('exposes top-level totalRevenue scalar equal to SUM(rows[].revenue)', async () => {
    prisma.visit.findMany.mockResolvedValue([
      { id: 1, serviceId: 10, amountCharged: 5000, doctorId: 1 },
      { id: 2, serviceId: 10, amountCharged: 7500, doctorId: 1 },
      { id: 3, serviceId: 20, amountCharged: 3000, doctorId: 2 },
    ]);
    prisma.service.findMany.mockResolvedValue([
      { id: 10, name: 'Hair Restoration', category: 'restoration', ticketTier: 'high', basePrice: 5000 },
      { id: 20, name: 'Skincare Consult', category: 'consult', ticketTier: 'low', basePrice: 1500 },
    ]);
    prisma.serviceConsumption.findMany.mockResolvedValue([]);

    const res = await request(makeApp()).get('/api/wellness/reports/pnl-by-service?from=2026-05-01&to=2026-05-08');
    expect(res.status).toBe(200);
    expect(typeof res.body.totalRevenue).toBe('number');
    const summed = res.body.rows.reduce((s, r) => s + r.revenue, 0);
    expect(res.body.totalRevenue).toBe(summed);
    expect(res.body.totalRevenue).toBe(15500);
    // Back-compat: existing fields stay populated.
    expect(res.body.totals.revenue).toBe(15500);
  });

  test('totalRevenue is 0 when no completed visits in the window', async () => {
    prisma.visit.findMany.mockResolvedValue([]);
    prisma.service.findMany.mockResolvedValue([]);
    prisma.serviceConsumption.findMany.mockResolvedValue([]);
    const res = await request(makeApp()).get('/api/wellness/reports/pnl-by-service?from=2026-05-01&to=2026-05-08');
    expect(res.status).toBe(200);
    expect(res.body.totalRevenue).toBe(0);
    expect(res.body.rows).toEqual([]);
  });
});

describe('sensitive Wellness route permission boundaries', () => {
  test('the shared reports.read grant cannot open tenant-wide financial reports', async () => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set(['reports.read']));

    const res = await request(makeApp({
      role: 'USER',
      wellnessRole: 'doctor',
    })).get('/api/wellness/reports/pnl-by-service');

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('WELLNESS_ROLE_FORBIDDEN');
    expect(prisma.visit.findMany).not.toHaveBeenCalled();
  });

  test.each([
    ['doctor', 'wellness_reports.read', '/api/wellness/reports/pnl-by-service'],
    ['telecaller', 'wellness_reports.read', '/api/wellness/reports/per-professional'],
    ['helper', 'wellness_reports.read', '/api/wellness/reports/sales-by-customer'],
    ['professional', 'wellness_telecaller.read', '/api/wellness/telecaller/queue'],
  ])('%s can use the exact granted page permission %s', async (
    wellnessRole,
    permission,
    path,
  ) => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set([permission]));

    const res = await request(makeApp({
      role: 'USER',
      wellnessRole,
    })).get(path);

    expect(res.status).toBe(200);
  });

  test('a doctor with the exact update permission can dispose telecaller work', async () => {
    permissionModule.getUserPermissions = vi.fn(
      async () => new Set(['wellness_telecaller.update']),
    );
    prisma.contact.findFirst.mockResolvedValue({ id: 1, status: 'Churned' });
    prisma.contact.update = vi.fn().mockResolvedValue({ id: 1, status: 'Lead' });
    prisma.activity = prisma.activity || {};
    prisma.activity.create = vi.fn().mockResolvedValue({ id: 2 });

    const res = await request(makeApp({
      role: 'USER',
      wellnessRole: 'doctor',
    }))
      .post('/api/wellness/telecaller/dispose')
      .send({ contactId: 1, disposition: 'interested' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, status: 'Lead' });
    expect(prisma.contact.findFirst).toHaveBeenCalledWith({
      where: { tenantId: 1, id: 1 },
    });
    expect(prisma.contact.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { status: 'Lead' },
    });
    expect(prisma.activity.create).toHaveBeenCalled();
  });

  test.each([
    ['finance_analyst', 'wellness_reports.read', '/api/wellness/reports/pnl-by-service'],
    ['frontdesk', 'wellness_telecaller.read', '/api/wellness/telecaller/queue'],
  ])('custom role %s can use its exact permission', async (
    wellnessRole,
    permission,
    path,
  ) => {
    permissionModule.getUserPermissions = vi.fn(async () => new Set([permission]));

    const res = await request(makeApp({
      role: 'USER',
      wellnessRole,
    })).get(path);

    expect(res.status).toBe(200);
  });
});

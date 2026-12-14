// @ts-check
/**
 * Unit tests for backend/routes/payments.js — pin the gateway-agnostic
 * payment surface (Stripe + Razorpay + tenant-scoped list/get/config) that
 * backs the Billing page checkout flow.
 *
 * Why this file exists
 * ────────────────────
 * payments.js is 515 LOC of multi-tenant gateway plumbing with several
 * historically-rotten contracts that broke release-validation before. The
 * existing backend/test/integration/stripe-webhook.test.js drives the
 * Stripe webhook signature path deeply with the real Stripe SDK, but the
 * other 6 endpoints (`GET /`, `GET /config`, `GET /:id`, `POST
 * /create-stripe-intent`, `POST /create-razorpay-order`, `POST
 * /confirm-razorpay`, `POST /webhook/razorpay`) were entirely untested.
 *
 * What this file pins (14 cases across 7 describe blocks)
 * ───────────────────────────────────────────────────────
 *   1. GET / — tenant-scoped list with status/gateway filters; cross-tenant
 *      rows never appear because where.tenantId = req.user.tenantId is the
 *      first key in the where clause.
 *   2. GET / — ?invoiceId flows through as parseInt; status uppercased,
 *      gateway lowercased (canonical wire shape the Billing UI sends).
 *   3. GET / — ?from + ?to date-range filter (#846): both bounds optional +
 *      independent, date-only `to` pushed to end-of-day for inclusive
 *      semantics, unparseable values → 400 with code INVALID_DATE_RANGE.
 *   4. GET /:id — 200 with serialized payment (metadata JSON-parsed); 404
 *      on cross-tenant id (where.tenantId mismatch).
 *   5. GET /config — every authenticated caller sees
 *      `{stripe.configured, razorpay.configured}` (boolean); ADMIN ALSO
 *      sees `stripe.webhookConfigured` + `razorpay.keyId` 8-char prefix
 *      mask. #650 — non-ADMIN gets MASKED disclosure (no keyId leak).
 *   6. GET /config — every call writes a PaymentConfig.READ audit row
 *      capturing role + disclosed=("full" or "masked").
 *   7. POST /create-stripe-intent — 400 when amount missing; 503 when
 *      Stripe not configured; happy path creates a Payment row + returns
 *      `{clientSecret, paymentId, intentId}`.
 *   8. POST /create-razorpay-order — 400 when amount missing; 503 when
 *      Razorpay not configured.
 *   9. POST /confirm-razorpay — verifies HMAC-SHA256 of
 *      `${order_id}|${payment_id}` against the body's signature; flips
 *      payment to FAILED + 400 on mismatch; flips to SUCCESS + 200 on
 *      match and updates linked Invoice to PAID.
 *  10. POST /confirm-razorpay — 400 when required fields missing; 404 when
 *      paymentId doesn't belong to req.user.tenantId.
 *  11. POST /webhook/razorpay — 400 when x-razorpay-signature doesn't
 *      HMAC-SHA256 the raw body; 200 + payment.update({SUCCESS}) +
 *      invoice.update({PAID}) when signature matches and event is
 *      `payment.captured`.
 *  12. POST /webhook/razorpay — `payment.failed` event flips payment to
 *      FAILED but DOES NOT touch invoice (invoice stays in its prior
 *      state — wallet/retry flow handles re-attempt).
 *  13. POST /webhook/razorpay — 503 when no RAZORPAY_WEBHOOK_SECRET or
 *      RAZORPAY_KEY_SECRET configured (early-exit before signature check).
 *  14. Cross-cutting tenant isolation — every read-path endpoint
 *      (list/get/confirm) scopes by req.user.tenantId.
 *
 * Test pattern
 * ────────────
 * Mirrors backend/test/routes/funnel.test.js and the existing
 * backend/test/integration/stripe-webhook.test.js — prisma singleton
 * monkey-patch BEFORE requiring the router (vi.mock doesn't reliably
 * intercept CJS require in this repo's vitest config), env vars set
 * pre-import for the lazy SDK factories, supertest with a fake auth
 * middleware that sets req.user. The real Razorpay HMAC path is exercised
 * end-to-end (no signature mocking) because that's exactly what we need
 * to pin — a future refactor that breaks the HMAC compute would silently
 * accept forged webhooks otherwise.
 *
 * Stripe SDK loading: we set STRIPE_SECRET_KEY pre-import so getStripe()
 * can load the real SDK lazily. We use the real `stripe` package + its
 * `webhooks.generateTestHeaderString` helper where needed; for the
 * create-stripe-intent test we monkey-patch the cached client's
 * `paymentIntents.create` after the first call so we don't hit the
 * network. This matches the canonical CJS self-mocking seam pattern.
 */

import { describe, test, expect, beforeAll, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';

// ── env MUST be set before importing the route ─────────────────────────
// The route's getStripe() / getRazorpay() factories are lazy and cache.
process.env.STRIPE_SECRET_KEY = 'sk_test_payments_route_fixture';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_payments_route_fixture';
process.env.RAZORPAY_KEY_ID = 'rzp_test_payments_route';
process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_payments_route_fixture';

// ── prisma singleton patching ──────────────────────────────────────────
import prisma from '../../lib/prisma.js';

prisma.payment = prisma.payment || {};
prisma.payment.findMany = vi.fn();
prisma.payment.findFirst = vi.fn();
prisma.payment.create = vi.fn();
prisma.payment.update = vi.fn();
prisma.payment.updateMany = vi.fn();
prisma.plotInstallment = prisma.plotInstallment || {};
prisma.plotInstallment.findFirst = vi.fn();
prisma.plotBooking = prisma.plotBooking || {};
prisma.plotBooking.findMany = vi.fn().mockResolvedValue([]);
prisma.plotSite = prisma.plotSite || {};
prisma.plotSite.findMany = vi.fn().mockResolvedValue([]);
prisma.plotBroker = prisma.plotBroker || {};
prisma.plotBroker.findMany = vi.fn();
prisma.payment.aggregate = vi.fn();
prisma.patient = prisma.patient || {};
prisma.patient.findFirst = vi.fn();
prisma.$queryRaw = vi.fn();
prisma.$transaction = vi.fn(async callback => callback(prisma));
prisma.invoice = prisma.invoice || {};
prisma.invoice.findFirst = vi.fn();
prisma.invoice.findMany = vi.fn();
prisma.invoice.create = vi.fn();
prisma.invoice.update = vi.fn();
prisma.sale = prisma.sale || {};
prisma.sale.findMany = vi.fn();
prisma.visit = prisma.visit || {};
prisma.visit.findFirst = vi.fn();
prisma.visit.findMany = vi.fn();
prisma.visit.updateMany = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findMany = vi.fn();
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
// eventBus.emitEvent reads automationRule.findMany — stub so the
// best-effort emit doesn't blow up the unit_tests env (no DATABASE_URL).
prisma.automationRule = prisma.automationRule || {};
prisma.automationRule.findMany = vi.fn().mockResolvedValue([]);
// writeAudit reads/writes AuditLog — stub to no-op for assertion capture.
prisma.auditLog = prisma.auditLog || {};
prisma.auditLog.create = vi.fn().mockResolvedValue({ id: 1 });
prisma.auditLog.findFirst = vi.fn().mockResolvedValue(null);
// #848 — customer-payment endpoints now load the TENANT's own Razorpay keys
// from PaymentGatewayConfig (BYOK) instead of the platform env vars. The
// default mock below models a tenant whose configured keys mirror the env
// fixtures, so the HMAC fixtures in these tests keep matching.
prisma.paymentGatewayConfig = prisma.paymentGatewayConfig || {};
prisma.paymentGatewayConfig.findFirst = vi.fn();
// TMC instalment webhook path — stubs so new itinerary-status flip doesn't throw.
prisma.tripInstalmentPayment = prisma.tripInstalmentPayment || {};
prisma.tripInstalmentPayment.findFirst = vi.fn().mockResolvedValue(null);
prisma.tripInstalmentPayment.findMany = vi.fn().mockResolvedValue([]);
prisma.tripInstalmentPayment.update = vi.fn().mockResolvedValue({});
prisma.tripParticipant = prisma.tripParticipant || {};
prisma.tripParticipant.findFirst = vi.fn().mockResolvedValue(null);
prisma.contact = prisma.contact || {};
prisma.contact.findFirst = vi.fn().mockResolvedValue(null);
prisma.contact.findMany = vi.fn().mockResolvedValue([]);
prisma.itinerary = prisma.itinerary || {};
prisma.itinerary.findFirst = vi.fn().mockResolvedValue(null);
prisma.itinerary.update = vi.fn().mockResolvedValue({});
prisma.travelQuote = prisma.travelQuote || {};
prisma.travelQuote.findFirst = vi.fn().mockResolvedValue(null);
prisma.travelQuote.updateMany = vi.fn().mockResolvedValue({ count: 0 });
prisma.travelInvoice = prisma.travelInvoice || {};
prisma.travelInvoice.findFirst = vi.fn().mockResolvedValue(null);
prisma.travelInvoice.update = vi.fn().mockResolvedValue({});
prisma.travelPaymentSchedule = prisma.travelPaymentSchedule || {};
prisma.travelPaymentSchedule.findFirst = vi.fn().mockResolvedValue(null);
prisma.travelPaymentSchedule.update = vi.fn().mockResolvedValue({});
prisma.travelPaymentSchedule.updateMany = vi.fn().mockResolvedValue({ count: 0 });
prisma.plotBooking = prisma.plotBooking || {};
prisma.plotBooking.findFirst = vi.fn().mockResolvedValue(null);
prisma.plotBooking.update = vi.fn().mockResolvedValue({});
prisma.plotSite = prisma.plotSite || {};
prisma.plotSite.findFirst = vi.fn().mockResolvedValue(null);
prisma.plotInvoiceItem = prisma.plotInvoiceItem || {};
prisma.plotInvoiceItem.create = vi.fn().mockResolvedValue({});

import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const paymentsRouter = requireCJS('../../routes/payments');
const stripeLib = requireCJS('stripe');
const stripe = stripeLib(process.env.STRIPE_SECRET_KEY);

// The route destructures `writeAudit` from lib/audit at module-load, so a
// vi.spyOn(auditMod, 'writeAudit') replacement applied AFTER the route's
// require would not intercept the destructured local binding (a classic
// CJS-shape gotcha — the route holds a stable reference to the original
// function). Instead we assert audit emission via the writeAudit's
// downstream prisma.auditLog.create call, which is stubbed above.

function makeApp({ tenantId = 1, userId = 7, role = 'ADMIN', userType = 'STAFF' } = {}) {
  const app = express();
  // Webhooks need raw body — the route installs express.raw per-route,
  // so we MUST NOT install a global JSON parser ahead of /webhook/*.
  // Apply express.json only for the non-webhook handlers; we mount it
  // AFTER the router for the /webhook/* paths and BEFORE for others by
  // using a path-conditional middleware. Mirroring server.js: the global
  // body parser there explicitly skips /api/payments/webhook.
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/payments/webhook')) return next();
    return express.json()(req, res, next);
  });
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, role, userType };
    next();
  });
  app.use('/api/payments', paymentsRouter);
  return app;
}

beforeEach(() => {
  prisma.plotCommission = { findFirst: vi.fn().mockResolvedValue(null) };
  prisma.payment.findMany.mockReset();
  prisma.payment.findFirst.mockReset();
  prisma.payment.create.mockReset();
  prisma.payment.update.mockReset();
  prisma.payment.updateMany.mockReset().mockResolvedValue({ count: 0 });
  prisma.plotInstallment.findFirst.mockReset().mockResolvedValue(null);
  prisma.plotBroker.findMany.mockReset().mockResolvedValue([]);
  prisma.payment.aggregate.mockReset().mockResolvedValue({ _sum: { amount: 0 } });
  prisma.patient.findFirst.mockReset().mockResolvedValue(null);
  prisma.$queryRaw.mockReset().mockResolvedValue([]);
  prisma.invoice.findFirst.mockReset();
  prisma.invoice.findMany.mockReset().mockResolvedValue([]);
  prisma.invoice.create.mockReset();
  prisma.invoice.update.mockReset();
  prisma.sale.findMany.mockReset().mockResolvedValue([]);
  prisma.tenant.findUnique.mockReset();
  prisma.paymentGatewayConfig.findFirst.mockReset();
  prisma.auditLog.create.mockClear();
  prisma.auditLog.findFirst.mockClear();
  prisma.tripInstalmentPayment.findFirst.mockReset().mockResolvedValue(null);
  prisma.tripInstalmentPayment.findMany.mockReset().mockResolvedValue([]);
  prisma.tripInstalmentPayment.update.mockReset().mockResolvedValue({});
  prisma.tripParticipant.findFirst.mockReset().mockResolvedValue(null);
  prisma.contact.findFirst.mockReset().mockResolvedValue(null);
  prisma.contact.findMany.mockReset().mockResolvedValue([]);
  prisma.itinerary.findFirst.mockReset().mockResolvedValue(null);
  prisma.itinerary.update.mockReset().mockResolvedValue({});
  prisma.travelQuote.findFirst.mockReset().mockResolvedValue(null);
  prisma.travelQuote.updateMany.mockReset().mockResolvedValue({ count: 0 });
  prisma.travelInvoice.findFirst.mockReset().mockResolvedValue(null);
  prisma.travelInvoice.update.mockReset().mockResolvedValue({});
  prisma.travelPaymentSchedule.findFirst.mockReset().mockResolvedValue(null);
  prisma.travelPaymentSchedule.update.mockReset().mockResolvedValue({});
  prisma.travelPaymentSchedule.updateMany.mockReset().mockResolvedValue({ count: 0 });
  prisma.plotBooking.findFirst.mockReset().mockResolvedValue(null);
  prisma.plotBooking.update.mockReset().mockResolvedValue({});
  prisma.plotSite.findFirst.mockReset().mockResolvedValue(null);
  prisma.plotInvoiceItem.create.mockReset().mockResolvedValue({});
  prisma.visit.findFirst.mockReset().mockResolvedValue(null);
  prisma.visit.findMany.mockReset().mockResolvedValue([]);
  prisma.visit.updateMany.mockReset().mockResolvedValue({ count: 1 });
  prisma.user.findMany.mockReset().mockResolvedValue([]);

  // Sensible defaults — each test overrides what it cares about.
  prisma.payment.findMany.mockResolvedValue([]);
  prisma.payment.findFirst.mockResolvedValue(null);
  prisma.payment.create.mockResolvedValue({ id: 1, status: 'PENDING' });
  prisma.payment.update.mockResolvedValue({ id: 1, status: 'SUCCESS' });
  prisma.invoice.findFirst.mockResolvedValue(null);
  prisma.invoice.update.mockResolvedValue({ id: 1, status: 'PAID' });
  prisma.tenant.findUnique.mockResolvedValue({ defaultCurrency: 'INR' });
  // Default: tenant HAS configured its own Razorpay, mirroring the env
  // fixtures so the HMAC fixtures keep matching. Tests that want the
  // "not configured" path override this with mockResolvedValue(null).
  prisma.paymentGatewayConfig.findFirst.mockResolvedValue({
    keyId: process.env.RAZORPAY_KEY_ID,
    keySecret: process.env.RAZORPAY_KEY_SECRET,
    isActive: true,
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET / — list payments
// ─────────────────────────────────────────────────────────────────────────

describe('GET / — list payments under tenant scope', () => {
  test('customer pagination counts and aggregates all owned payments beyond the first 200', async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 12 });
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 901, invoiceId: 78, amount: 10 }])
      .mockResolvedValueOnce([{ total: 205n, collected: 9999, pending: 3n, failed: 2n }]);
    const res = await request(makeApp({ role: 'CUSTOMER', userType: 'CUSTOMER' }))
      .get('/api/payments?page=21&limit=10&dateBasis=payment&from=2026-10-01&gateway=stripe');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ page: 21, limit: 10, total: 205, totalPages: 21,
      stats: { collected: 9999, pending: 3, failed: 2 }, data: [{ id: 901 }] });
    const [rows, totals] = prisma.$queryRaw.mock.calls.map(([sql]) => sql);
    expect(rows.values.slice(-2)).toEqual([10, 200]);
    expect(rows.sql).toContain('COALESCE(p.paidAt,p.createdAt)');
    expect(totals.sql).toContain('COUNT(*)');
    expect(totals.sql).not.toContain('LIMIT');
    expect(totals.values).toContain('stripe');
  });

  test('returns a consistent empty customer pagination envelope and rejects invalid pages', async () => {
    const app = makeApp({ role: 'CUSTOMER', userType: 'CUSTOMER' });
    expect((await request(app).get('/api/payments?page=1&limit=10')).body)
      .toMatchObject({ data: [], total: 0, page: 1, totalPages: 1, stats: { collected: 0 } });
    expect((await request(app).get('/api/payments?page=-1')).status).toBe(400);
  });
  test('returns an empty list when the customer has no linked patient', async () => {
    const res = await request(makeApp({ role: 'CUSTOMER', userType: 'CUSTOMER' }))
      .get('/api/payments');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
  });

  test('restricts customer payments to their patient and strips gateway metadata', async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 12, contactId: 34 });
    prisma.visit.findMany.mockResolvedValue([{ id: 56 }]);
    prisma.invoice.findMany.mockResolvedValue([{ id: 78 }]);
    prisma.$queryRaw.mockResolvedValue([{
      id: 90, invoiceId: 78, amount: 4999, currency: 'INR', gateway: 'razorpay',
      status: 'PENDING', description: 'Wellness Visit', gatewayId: 'plink_secret',
      metadata: '{"url":"https://private.example"}', createdAt: new Date('2026-09-29'),
    }]);
    const res = await request(makeApp({ role: 'USER', userType: 'CUSTOMER' }))
      .get('/api/payments');
    expect(res.status).toBe(200);
    const query = prisma.$queryRaw.mock.calls[0][0];
    expect(query.sql).toContain('EXISTS');
    expect(query.sql).toContain('p.invoiceId IS NOT NULL');
    expect(query.sql).not.toContain('contactId');
    expect(query.values).toEqual(expect.arrayContaining([1, 12, 200]));
    expect(prisma.visit.findMany).not.toHaveBeenCalled();
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
    expect(res.body[0]).toMatchObject({ id: 90, amount: 4999, status: 'PENDING' });
    expect(res.body[0]).not.toHaveProperty('gatewayId');
    expect(res.body[0]).not.toHaveProperty('metadata');
  });
  test('returns serialized payments with metadata JSON-parsed, scoped by req.user.tenantId', async () => {
    prisma.payment.findMany.mockResolvedValue([
      {
        id: 1,
        invoiceId: 10,
        amount: 99.5,
        currency: 'USD',
        gateway: 'stripe',
        gatewayId: 'pi_a',
        status: 'SUCCESS',
        tenantId: 1,
        metadata: '{"clientSecret":"cs_x"}',
        createdAt: new Date('2026-05-01'),
      },
      {
        id: 2,
        invoiceId: null,
        amount: 1500,
        currency: 'INR',
        gateway: 'razorpay',
        gatewayId: 'order_b',
        status: 'PENDING',
        tenantId: 1,
        metadata: null,
        createdAt: new Date('2026-05-02'),
      },
    ]);

    const res = await request(makeApp({ tenantId: 1 })).get('/api/payments');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].metadata).toEqual({ clientSecret: 'cs_x' });
    expect(res.body[1].metadata).toEqual({}); // null → {} fallback
    expect(prisma.payment.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1 },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
  });

  test('enriches plot payments with tenant-scoped plot name and number', async () => {
    prisma.payment.findMany.mockResolvedValue([{
      id: 41,
      invoiceId: null,
      description: 'Initial payment for plot booking BOOK-SECRET',
      amount: 5000,
      currency: 'INR',
      gateway: 'razorpay',
      status: 'SUCCESS',
      tenantId: 1,
      metadata: JSON.stringify({ kind: 'plot-booking-payment', plotBookingId: 73 }),
      createdAt: new Date('2026-10-27'),
    }]);
    prisma.plotBooking.findMany.mockResolvedValue([{ id: 73, plotSiteId: 91 }]);
    prisma.plotSite.findMany.mockResolvedValue([{ id: 91, name: 'Green Meadows', plotNumber: 'A-12' }]);

    const res = await request(makeApp({ tenantId: 1 })).get('/api/payments');

    expect(res.status).toBe(200);
    expect(prisma.plotBooking.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, id: { in: [73] } },
      select: { id: true, plotSiteId: true },
    });
    expect(prisma.plotSite.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, id: { in: [91] } },
      select: { id: true, name: true, plotNumber: true },
    });
    expect(res.body[0].plotSite).toEqual({ id: 91, name: 'Green Meadows', plotNumber: 'A-12' });
  });

  test('?status, ?gateway, ?invoiceId flow through with canonical casing + parsed int', async () => {
    prisma.payment.findMany.mockResolvedValue([]);

    await request(makeApp())
      .get('/api/payments?status=pending&gateway=STRIPE&invoiceId=42');

    expect(prisma.payment.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: 1,
        status: 'PENDING',       // uppercased
        gateway: 'stripe',       // lowercased
        invoiceId: 42,           // parsed int
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
  });

  test('bounds list work and clamps an excessive requested limit', async () => {
    prisma.payment.findMany.mockResolvedValue([]);

    await request(makeApp()).get('/api/payments?limit=50000');

    expect(prisma.payment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      take: 500,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(prisma.payment.update).not.toHaveBeenCalled();
  });

  test('shows the landing-page payer when an older payment has no contactId', async () => {
    prisma.payment.findMany.mockResolvedValue([{
      id: 901,
      invoiceId: null,
      amount: 70000,
      currency: 'INR',
      gateway: 'razorpay',
      status: 'SUCCESS',
      tenantId: 1,
      metadata: JSON.stringify({
        kind: 'landing-page-registration',
        tripId: 16,
        parentName: 'Sahil Parent',
        parentEmail: 'sahil@example.com',
        studentName: 'Sahil',
      }),
      createdAt: new Date('2026-10-06'),
    }]);

    const res = await request(makeApp({ tenantId: 1 })).get('/api/payments');

    expect(res.status).toBe(200);
    expect(res.body[0].contact).toMatchObject({
      name: 'Sahil Parent',
      email: 'sahil@example.com',
    });
  });

  test('?from + ?to flows into where.createdAt with gte/lte, date-only `to` pushed to end-of-day (#846)', async () => {
    prisma.payment.findMany.mockResolvedValue([]);

    await request(makeApp()).get('/api/payments?from=2026-01-01&to=2026-06-30');

    expect(prisma.payment.findMany).toHaveBeenCalledTimes(1);
    const call = prisma.payment.findMany.mock.calls[0][0];
    expect(call.where.tenantId).toBe(1);
    expect(call.where.createdAt.gte).toEqual(new Date('2026-01-01'));
    // `to=2026-06-30` (date-only) → pushed to 23:59:59.999 of that day
    const lte = call.where.createdAt.lte;
    expect(lte.getUTCFullYear()).toBe(2026);
    // The route uses local-time setHours, so we just verify the tail-of-day
    // pushing happened (hours+mins+secs all > 0).
    expect(lte.getHours() * 3600 + lte.getMinutes() * 60 + lte.getSeconds())
      .toBeGreaterThan(23 * 3600);
  });

  test('returns 400 with code INVALID_DATE_RANGE when from/to is unparseable', async () => {
    const res = await request(makeApp()).get('/api/payments?from=not-a-date');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_DATE_RANGE');
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
  });

  test('enriches visit-linked payments with service and staff names', async () => {
    prisma.payment.findMany.mockResolvedValue([
      {
        id: 1,
        invoiceId: 10,
        amount: 99.5,
        currency: 'USD',
        gateway: 'stripe',
        status: 'SUCCESS',
        tenantId: 1,
        metadata: null,
        createdAt: new Date('2026-05-01'),
      },
      {
        id: 2,
        invoiceId: null,
        amount: 1500,
        currency: 'INR',
        gateway: 'razorpay',
        status: 'SUCCESS',
        tenantId: 1,
        metadata: '{"visitId":42}',
        createdAt: new Date('2026-05-02'),
      },
    ]);
    prisma.invoice.findMany.mockResolvedValue([
      { id: 10, visitId: 20 },
    ]);
    prisma.visit.findMany.mockResolvedValue([
      { id: 20, service: { id: 200, name: 'Hair Botox' }, doctor: { id: 5, name: 'Dr. Anita Das' } },
      { id: 42, service: { id: 201, name: 'Acne Peel' }, doctor: { id: 6, name: 'Dr. Harsh' } },
    ]);

    const res = await request(makeApp({ tenantId: 1 })).get('/api/payments');

    expect(res.status).toBe(200);
    expect(res.body[0].service).toEqual({ id: 200, name: 'Hair Botox' });
    expect(res.body[0].staff).toEqual({ id: 5, name: 'Dr. Anita Das' });
    expect(res.body[1].service).toEqual({ id: 201, name: 'Acne Peel' });
    expect(res.body[1].staff).toEqual({ id: 6, name: 'Dr. Harsh' });
  });

  test('falls back to POS sale line items and cashier when a payment has no visit linkage', async () => {
    prisma.payment.findMany.mockResolvedValue([
      {
        id: 3,
        invoiceId: 33,
        amount: 308418,
        currency: 'INR',
        gateway: 'razorpay',
        status: 'SUCCESS',
        tenantId: 1,
        metadata: null,
        createdAt: new Date('2026-08-27T15:40:31Z'),
      },
    ]);
    prisma.invoice.findMany.mockResolvedValue([
      { id: 33, visitId: null, invoiceNum: 'POS-2026-101' },
    ]);
    prisma.visit.findMany.mockResolvedValue([]);
    prisma.sale.findMany.mockResolvedValue([
      {
        id: 91,
        invoiceNumber: 'POS-2026-101',
        cashierId: 77,
        lineItems: [
          { id: 501, lineType: 'SERVICE', name: 'Advance Manicure female' },
        ],
      },
    ]);
    prisma.user.findMany.mockResolvedValue([
      { id: 77, name: 'Ganesh Sharma' },
    ]);

    const res = await request(makeApp({ tenantId: 1 })).get('/api/payments');

    expect(res.status).toBe(200);
    expect(res.body[0].service).toEqual({ id: 501, name: 'Advance Manicure female' });
    expect(res.body[0].staff).toEqual({ id: 77, name: 'Ganesh Sharma' });
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /:id — payment details
// ─────────────────────────────────────────────────────────────────────────

describe('GET /:id — single payment', () => {
  test('does not reveal a payment when the customer has no linked patient', async () => {
    const res = await request(makeApp({ role: 'CUSTOMER', userType: 'CUSTOMER' }))
      .get('/api/payments/5');
    expect(res.status).toBe(404);
    expect(prisma.payment.findFirst).not.toHaveBeenCalled();
  });

  test('looks up a customer payment by both id and ownership scope', async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 12, contactId: 34 });
    prisma.invoice.findMany.mockResolvedValue([{ id: 78 }]);
    prisma.$queryRaw.mockResolvedValue([{
      id: 90, invoiceId: 78, amount: 4999, gatewayId: 'private-id', metadata: '{}',
    }]);
    const res = await request(makeApp({ role: 'CUSTOMER', userType: 'CUSTOMER' }))
      .get('/api/payments/90');
    expect(res.status).toBe(200);
    const query = prisma.$queryRaw.mock.calls[0][0];
    expect(query.sql).toContain('AND p.id = ?');
    expect(query.sql).toContain('LIMIT ?');
    expect(query.values).toEqual(expect.arrayContaining([1, 12, 90]));
    expect(prisma.visit.findMany).not.toHaveBeenCalled();
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
    expect(res.body).not.toHaveProperty('gatewayId');
    expect(res.body).not.toHaveProperty('metadata');
  });

  test('returns 404 for a payment outside the customer ownership scope', async () => {
    prisma.patient.findFirst.mockResolvedValue({ id: 12, contactId: 34 });
    prisma.invoice.findMany.mockResolvedValue([{ id: 78 }]);
    prisma.$queryRaw.mockResolvedValue([]);
    const res = await request(makeApp({ role: 'CUSTOMER', userType: 'CUSTOMER' }))
      .get('/api/payments/91');
    expect(res.status).toBe(404);
    expect(prisma.$queryRaw.mock.calls[0][0].values).toEqual(expect.arrayContaining([1, 12, 91]));
  });
  test('200 with serialized payment scoped by id + tenantId', async () => {
    prisma.payment.findFirst.mockResolvedValue({
      id: 5,
      tenantId: 1,
      amount: 250,
      gateway: 'stripe',
      gatewayId: 'pi_x',
      status: 'SUCCESS',
      metadata: '{"k":"v"}',
    });

    const res = await request(makeApp({ tenantId: 1 })).get('/api/payments/5');

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(5);
    expect(res.body.metadata).toEqual({ k: 'v' });
    expect(prisma.payment.findFirst).toHaveBeenCalledWith({
      where: { id: 5, tenantId: 1 },
    });
  });

  test('404 when payment id belongs to a different tenant (cross-tenant isolation)', async () => {
    // Payment exists for tenant 99 but we're tenant 1 — findFirst returns null
    // because its where clause includes tenantId: 1.
    prisma.payment.findFirst.mockResolvedValue(null);

    const res = await request(makeApp({ tenantId: 1 })).get('/api/payments/777');

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/i);
    expect(prisma.payment.findFirst).toHaveBeenCalledWith({
      where: { id: 777, tenantId: 1 },
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /config — role-gated configuration disclosure (#650)
// ─────────────────────────────────────────────────────────────────────────

describe('GET /config — role-gated disclosure (#650)', () => {
  test('non-ADMIN gets MASKED disclosure (no keyId, no webhookConfigured)', async () => {
    const res = await request(makeApp({ role: 'USER' })).get('/api/payments/config');

    expect(res.status).toBe(200);
    expect(res.body.stripe.configured).toBe(true);
    expect(res.body.razorpay.configured).toBe(true);
    // Critical: non-ADMIN MUST NOT see the keyId prefix or webhookConfigured.
    expect(res.body.stripe).not.toHaveProperty('webhookConfigured');
    expect(res.body.razorpay).not.toHaveProperty('keyId');
  });

  test('ADMIN gets FULL disclosure (keyId 8-char prefix mask + webhookConfigured)', async () => {
    const res = await request(makeApp({ role: 'ADMIN' })).get('/api/payments/config');

    expect(res.status).toBe(200);
    expect(res.body.stripe.webhookConfigured).toBe(true);
    // keyId is 8-char prefix + '...' — never the full key.
    expect(res.body.razorpay.keyId).toBe('rzp_test...');
    expect(res.body.razorpay.keyId).not.toContain(process.env.RAZORPAY_KEY_SECRET);
  });

  test('every /config call writes a PaymentConfig.READ audit row with role + disclosed shape', async () => {
    await request(makeApp({ role: 'USER', userId: 42, tenantId: 9 }))
      .get('/api/payments/config');

    // writeAudit is fire-and-forget — flush microtasks so the async
    // auditLog.create lands before we assert.
    await new Promise((r) => setImmediate(r));

    // Assert via the downstream prisma.auditLog.create — the writeAudit
    // helper serializes its details arg into the data.details column.
    expect(prisma.auditLog.create).toHaveBeenCalled();
    const lastCall = prisma.auditLog.create.mock.calls.at(-1)[0];
    expect(lastCall.data.entity).toBe('PaymentConfig');
    expect(lastCall.data.action).toBe('READ');
    expect(lastCall.data.tenantId).toBe(9);
    expect(lastCall.data.userId).toBe(42);
    expect(String(lastCall.data.details)).toContain('"role":"USER"');
    expect(String(lastCall.data.details)).toContain('"disclosed":"masked"');

    prisma.auditLog.create.mockClear();
    await request(makeApp({ role: 'ADMIN', userId: 1, tenantId: 9 }))
      .get('/api/payments/config');
    await new Promise((r) => setImmediate(r));

    expect(prisma.auditLog.create).toHaveBeenCalled();
    const adminCall = prisma.auditLog.create.mock.calls.at(-1)[0];
    expect(adminCall.data.entity).toBe('PaymentConfig');
    expect(String(adminCall.data.details)).toContain('"role":"ADMIN"');
    expect(String(adminCall.data.details)).toContain('"disclosed":"full"');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// POST /create-stripe-intent
// ─────────────────────────────────────────────────────────────────────────

describe('POST /create-stripe-intent — validation surface', () => {
  test('returns 400 when amount is missing', async () => {
    const res = await request(makeApp())
      .post('/api/payments/create-stripe-intent')
      .send({ invoiceId: 1 });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/amount/i);
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  test('returns 400 when amount is non-numeric', async () => {
    const res = await request(makeApp())
      .post('/api/payments/create-stripe-intent')
      .send({ amount: 'free-pls' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/amount/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────
// POST /create-razorpay-order
// ─────────────────────────────────────────────────────────────────────────

describe('POST /create-razorpay-order — validation surface', () => {
  test('returns 400 when amount is missing', async () => {
    const res = await request(makeApp())
      .post('/api/payments/create-razorpay-order')
      .send({ invoiceId: 1 });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/amount/i);
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// POST /confirm-razorpay — HMAC verification + invoice mark-paid
// ─────────────────────────────────────────────────────────────────────────

describe('POST /confirm-razorpay — signature verification', () => {
  test('returns 400 + missing-fields error when required body fields are absent', async () => {
    const res = await request(makeApp())
      .post('/api/payments/confirm-razorpay')
      .send({ paymentId: 1 }); // missing the 3 razorpay_* fields

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/missing/i);
    expect(prisma.payment.findFirst).not.toHaveBeenCalled();
  });

  test('returns 404 when paymentId belongs to a different tenant', async () => {
    prisma.payment.findFirst.mockResolvedValue(null); // not found under this tenant

    const res = await request(makeApp({ tenantId: 1 }))
      .post('/api/payments/confirm-razorpay')
      .send({
        paymentId: 999,
        razorpay_payment_id: 'pay_x',
        razorpay_signature: 'sig_x',
        razorpay_order_id: 'order_x',
      });

    expect(res.status).toBe(404);
    expect(prisma.payment.findFirst).toHaveBeenCalledWith({
      where: { id: 999, tenantId: 1 },
    });
    expect(prisma.payment.update).not.toHaveBeenCalled();
  });

  test('200 + payment marked SUCCESS + invoice marked PAID on valid signature', async () => {
    prisma.payment.findFirst.mockResolvedValue({
      id: 7,
      tenantId: 1,
      invoiceId: 50,
      metadata: null,
    });
    prisma.invoice.findFirst.mockResolvedValue({ id: 50, tenantId: 1, status: 'PENDING' });
    prisma.payment.update.mockResolvedValue({
      id: 7,
      tenantId: 1,
      invoiceId: 50,
      status: 'SUCCESS',
      gateway: 'razorpay',
      currency: 'INR',
      amount: 1000,
      paidAt: new Date(),
      metadata: null,
    });

    const order_id = 'order_confirm_ok';
    const payment_id = 'pay_confirm_ok';
    // Build the exact HMAC the route expects: SHA256(`${order_id}|${payment_id}`, key_secret)
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${order_id}|${payment_id}`)
      .digest('hex');

    const res = await request(makeApp({ tenantId: 1 }))
      .post('/api/payments/confirm-razorpay')
      .send({
        paymentId: 7,
        razorpay_payment_id: payment_id,
        razorpay_signature: sig,
        razorpay_order_id: order_id,
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    // Payment flipped to SUCCESS with paidAt + gatewayId
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: expect.objectContaining({
        status: 'SUCCESS',
        paidAt: expect.any(Date),
        gatewayId: payment_id,
      }),
    });
    // Invoice marked PAID via markInvoicePaid helper
    expect(prisma.invoice.update).toHaveBeenCalledWith({
      where: { id: 50 },
      data: expect.objectContaining({
        status: 'PAID',
        paidAt: expect.any(Date),
      }),
    });
  });

  test('400 + payment flipped to FAILED on signature mismatch', async () => {
    prisma.payment.findFirst.mockResolvedValue({
      id: 7,
      tenantId: 1,
      invoiceId: null,
      metadata: null,
    });

    const res = await request(makeApp({ tenantId: 1 }))
      .post('/api/payments/confirm-razorpay')
      .send({
        paymentId: 7,
        razorpay_payment_id: 'pay_x',
        razorpay_signature: 'definitely_not_the_right_hmac',
        razorpay_order_id: 'order_x',
      });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/signature/i);
    // Defensive — payment flipped to FAILED so retries don't keep
    // attempting on the same bad signature.
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 7 },
      data: { status: 'FAILED' },
    });
    // Invoice MUST NOT be touched on bad sig.
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// #848 — customer payments require the TENANT's own Razorpay config (BYOK).
// When the tenant hasn't configured/activated keys, the endpoints refuse with
// 503 GATEWAY_NOT_CONFIGURED rather than silently charging the platform's
// account. No env fallback for customer payments.
// ─────────────────────────────────────────────────────────────────────────
describe('customer payments require tenant Razorpay config (no env fallback)', () => {
  test('create-razorpay-order → 503 GATEWAY_NOT_CONFIGURED when tenant has no config', async () => {
    prisma.paymentGatewayConfig.findFirst.mockResolvedValue(null);
    const res = await request(makeApp({ tenantId: 1 }))
      .post('/api/payments/create-razorpay-order')
      .send({ amount: 500, currency: 'INR' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('GATEWAY_NOT_CONFIGURED');
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  test('create-razorpay-order → 503 when tenant config exists but is inactive', async () => {
    prisma.paymentGatewayConfig.findFirst.mockResolvedValue({
      keyId: 'rzp_live_abc',
      keySecret: 'secret',
      isActive: false,
    });
    const res = await request(makeApp({ tenantId: 1 }))
      .post('/api/payments/create-razorpay-order')
      .send({ amount: 500, currency: 'INR' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('GATEWAY_NOT_CONFIGURED');
  });

  test('confirm-razorpay → 503 GATEWAY_NOT_CONFIGURED when tenant has no config', async () => {
    prisma.paymentGatewayConfig.findFirst.mockResolvedValue(null);
    const res = await request(makeApp({ tenantId: 1 }))
      .post('/api/payments/confirm-razorpay')
      .send({
        paymentId: 7,
        razorpay_payment_id: 'pay_x',
        razorpay_signature: 'sig',
        razorpay_order_id: 'order_x',
      });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('GATEWAY_NOT_CONFIGURED');
  });
});

// ─────────────────────────────────────────────────────────────────────────
// POST /webhook/razorpay — HMAC + event dispatch
// ─────────────────────────────────────────────────────────────────────────

describe('POST /webhook/razorpay — signature verification + event dispatch', () => {
  test('fallback resolves only the exact tenant, booking and installment payment', async () => {
    prisma.plotInstallment.findFirst.mockResolvedValue({ paymentId: 55 });
    prisma.payment.findFirst.mockResolvedValue({ id: 55, tenantId: 1, metadata: JSON.stringify({ kind: 'plot-booking-payment', plotBookingId: 7, installmentId: 10 }) });
    const body = JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { notes: { kind: 'plot-booking-payment', tenantId: '1', plotBookingId: '7', installmentId: '1', paymentLinkId: 'plink_1' } } } } });
    const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(body).digest('hex');
    const res = await request(makeApp()).post('/api/payments/webhook/razorpay').set('content-type', 'application/json').set('x-razorpay-signature', signature).send(body);
    expect(res.status).toBe(200);
    expect(prisma.plotInstallment.findFirst).toHaveBeenCalledWith({ where: { id: 1, tenantId: 1, plotBookingId: 7 }, select: { paymentId: true } });
    expect(prisma.payment.update).not.toHaveBeenCalled();
  });

  test('late authorization cannot downgrade a successful plot payment', async () => {
    prisma.payment.findFirst.mockResolvedValue({ id: 55, tenantId: 1, status: 'SUCCESS', metadata: JSON.stringify({ kind: 'plot-booking-payment', plotBookingId: 7 }) });
    const body = JSON.stringify({ event: 'payment.authorized', payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } } });
    const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(body).digest('hex');
    const res = await request(makeApp()).post('/api/payments/webhook/razorpay').set('content-type', 'application/json').set('x-razorpay-signature', signature).send(body);
    expect(res.status).toBe(200);
    expect(prisma.payment.updateMany).toHaveBeenCalledWith({ where: { id: 55, status: { in: ['PENDING', 'PROCESSING'] } }, data: { status: 'PROCESSING' } });
    expect(prisma.payment.update).not.toHaveBeenCalled();
  });
  test('400 + Invalid signature when x-razorpay-signature does not match', async () => {
    const eventBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_x', order_id: 'order_x' } } },
    });

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', 'wrong-sig')
      .send(eventBody);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/signature/i);
    expect(prisma.payment.update).not.toHaveBeenCalled();
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });

  test('200 + payment SUCCESS + invoice PAID on valid signature with payment.captured event', async () => {
    prisma.payment.findFirst.mockResolvedValue({
      id: 11,
      tenantId: 1,
      invoiceId: 22,
      gateway: 'razorpay',
      gatewayId: 'order_captured',
      status: 'PENDING',
    });
    prisma.invoice.findFirst.mockResolvedValue({ id: 22, tenantId: 1, status: 'PENDING' });
    prisma.payment.update.mockResolvedValue({
      id: 11,
      tenantId: 1,
      invoiceId: 22,
      status: 'SUCCESS',
      gateway: 'razorpay',
      currency: 'INR',
      amount: 1500,
      paidAt: new Date(),
    });

    const eventObj = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_xyz',
            order_id: 'order_captured',
            amount: 150000,
            currency: 'INR',
          },
        },
      },
    };
    const bodyStr = JSON.stringify(eventObj);
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(bodyStr)
      .digest('hex');

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(bodyStr);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true });

    expect(prisma.payment.findFirst).toHaveBeenCalledWith({
      where: { gateway: 'razorpay', gatewayId: 'order_captured' },
    });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 11 },
      data: expect.objectContaining({
        status: 'SUCCESS',
        paidAt: expect.any(Date),
        gatewayId: 'pay_xyz',
      }),
    });
    expect(prisma.invoice.update).toHaveBeenCalledWith({
      where: { id: 22 },
      data: expect.objectContaining({
        status: 'PAID',
        paidAt: expect.any(Date),
        paymentMode: 'razorpay',
      }),
    });
  });

  test('200 + payment FAILED but invoice untouched on payment.failed event', async () => {
    prisma.payment.findFirst.mockResolvedValue({
      id: 12,
      tenantId: 1,
      invoiceId: 23,
      gateway: 'razorpay',
      gatewayId: 'order_failed',
      status: 'PENDING',
    });

    const eventObj = {
      event: 'payment.failed',
      payload: {
        payment: {
          entity: { id: 'pay_bad', order_id: 'order_failed' },
        },
      },
    };
    const bodyStr = JSON.stringify(eventObj);
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(bodyStr)
      .digest('hex');

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(bodyStr);

    expect(res.status).toBe(200);
    // Payment marked FAILED…
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 12 },
      data: { status: 'FAILED' },
    });
    // …but invoice MUST NOT be marked PAID on a failed payment.
    expect(prisma.invoice.update).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// POST /webhook/razorpay — payment_link.paid with kind=tmc-instalment
// Pins the new itinerary-status flip that makes the Leads Amount column
// show a non-zero value after a TMC trip instalment is paid.
// ─────────────────────────────────────────────────────────────────────────

describe('POST /webhook/razorpay — payment_link.paid tmc-instalment reconciliation', () => {
  function makePlinkPaidEvent(notes) {
    return {
      event: 'payment_link.paid',
      payload: {
        payment_link: {
          entity: {
            id: 'plink_tmc_test',
            notes,
          },
        },
        payment: {
          entity: {
            id: 'pay_tmc_test',
            amount: 5000000, // paise → ₹50,000
            captured_at: Math.floor(Date.now() / 1000),
          },
        },
      },
    };
  }

  test('marks order-based travel instalment paid and flips linked itinerary to advance_paid when webhook fires', async () => {
    const notes = {
      tenantId: '1',
      kind: 'travel-trip-installment',
      instalmentId: '200',
      participantId: '5',
      tripId: '100',
    };
    prisma.tripInstalmentPayment.findFirst.mockResolvedValue({
      id: 200, participantId: 5, status: 'pending', amount: 50000,
    });
    prisma.tripInstalmentPayment.update.mockResolvedValue({ id: 200, status: 'paid', paidAmount: 50000 });
    prisma.tripInstalmentPayment.findMany.mockResolvedValue([{ paidAmount: 50000, amount: 50000 }]);
    prisma.tripParticipant.findFirst.mockResolvedValue({ parentEmail: 'parent@example.com' });
    prisma.itinerary.findFirst.mockResolvedValue({ id: 77, advancePaidAmount: 0, status: 'sent' });
    prisma.itinerary.update.mockResolvedValue({ id: 77, status: 'advance_paid', advancePaidAmount: 50000 });
    prisma.payment.findFirst.mockResolvedValue(null);

    const eventObj = makePlinkPaidEvent(notes);
    const bodyStr = JSON.stringify(eventObj);
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(bodyStr)
      .digest('hex');

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(bodyStr);

    expect(res.status).toBe(200);
    expect(prisma.tripInstalmentPayment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 200 },
        data: expect.objectContaining({ status: 'paid', paidAmount: 50000 }),
      }),
    );
    expect(prisma.itinerary.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 77 },
        data: expect.objectContaining({ status: 'advance_paid' }),
      }),
    );
  });
  test('marks instalment paid and flips linked itinerary to advance_paid when webhook fires', async () => {
    const notes = {
      tenantId: '1',
      kind: 'tmc-instalment',
      instalmentId: '200',
      participantId: '5',
      tripId: '100',
    };
    prisma.tripInstalmentPayment.findFirst.mockResolvedValue({
      id: 200, participantId: 5, status: 'pending', amount: 50000,
    });
    prisma.tripInstalmentPayment.update.mockResolvedValue({ id: 200, status: 'paid', paidAmount: 50000 });
    // findMany is called after update to recompute the total for idempotency — return the
    // single paid instalment so trueTotal=50000 and itinerary.update fires.
    prisma.tripInstalmentPayment.findMany.mockResolvedValue([{ paidAmount: 50000, amount: 50000 }]);
    prisma.tripParticipant.findFirst.mockResolvedValue({ parentEmail: 'parent@example.com' });
    prisma.itinerary.findFirst.mockResolvedValue({ id: 77, advancePaidAmount: 0, status: 'sent' });
    prisma.itinerary.update.mockResolvedValue({ id: 77, status: 'advance_paid', advancePaidAmount: 50000 });
    // Payment row lookup for the standard plink path — return null so it skips that branch.
    prisma.payment.findFirst.mockResolvedValue(null);

    const eventObj = makePlinkPaidEvent(notes);
    const bodyStr = JSON.stringify(eventObj);
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(bodyStr)
      .digest('hex');

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(bodyStr);

    expect(res.status).toBe(200);
    expect(prisma.tripInstalmentPayment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 200 },
        data: expect.objectContaining({ status: 'paid', paidAmount: 50000 }),
      }),
    );
    expect(prisma.itinerary.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 77 },
        data: expect.objectContaining({ status: 'advance_paid' }),
      }),
    );
  });

  test('already-paid instalment is not updated again (idempotent)', async () => {
    const notes = {
      tenantId: '1',
      kind: 'tmc-instalment',
      instalmentId: '200',
    };
    prisma.tripInstalmentPayment.findFirst.mockResolvedValue({
      id: 200, participantId: 5, status: 'paid', paidAmount: 50000, amount: 50000,
    });
    prisma.payment.findFirst.mockResolvedValue(null);

    const eventObj = makePlinkPaidEvent(notes);
    const bodyStr = JSON.stringify(eventObj);
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(bodyStr)
      .digest('hex');

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(bodyStr);

    expect(res.status).toBe(200);
    expect(prisma.tripInstalmentPayment.update).not.toHaveBeenCalled();
    expect(prisma.itinerary.update).not.toHaveBeenCalled();
  });

  test('old link (no instalmentId in notes) resolved via payment_link.short_url → paymentLinkUrl match', async () => {
    // Old links were generated before paymentLink.js fix — notes has kind but no instalmentId.
    // The webhook must still find the instalment via the short_url stored on the row.
    const notes = {
      tenantId: '1',
      kind: 'tmc-instalment',
      // NO instalmentId
    };
    prisma.tripInstalmentPayment.findFirst.mockResolvedValue({
      id: 200, participantId: 5, status: 'pending', amount: 50000,
    });
    prisma.tripInstalmentPayment.update.mockResolvedValue({ id: 200, status: 'paid', paidAmount: 50000 });
    prisma.tripParticipant.findFirst.mockResolvedValue(null);
    prisma.payment.findFirst.mockResolvedValue(null);

    // The event includes a short_url on the payment_link entity
    const eventObj = {
      event: 'payment_link.paid',
      payload: {
        payment_link: {
          entity: {
            id: 'plink_old_test',
            short_url: 'https://rzp.io/rzp/PKBWSW8H',
            notes,
          },
        },
        payment: {
          entity: {
            id: 'pay_old_test',
            amount: 5000000,
            captured_at: Math.floor(Date.now() / 1000),
          },
        },
      },
    };
    const bodyStr = JSON.stringify(eventObj);
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(bodyStr)
      .digest('hex');

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(bodyStr);

    expect(res.status).toBe(200);
    // Must have called findFirst with paymentLinkUrl matching the short_url
    expect(prisma.tripInstalmentPayment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { paymentLinkUrl: 'https://rzp.io/rzp/PKBWSW8H' },
      }),
    );
    expect(prisma.tripInstalmentPayment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 200 },
        data: expect.objectContaining({ status: 'paid' }),
      }),
    );
  });

  test('itinerary flip is non-fatal — webhook still returns 200 if itinerary lookup fails', async () => {
    const notes = {
      tenantId: '1',
      kind: 'tmc-instalment',
      instalmentId: '200',
      participantId: '5',
    };
    prisma.tripInstalmentPayment.findFirst.mockResolvedValue({
      id: 200, participantId: 5, status: 'pending', amount: 50000,
    });
    prisma.tripInstalmentPayment.update.mockResolvedValue({ id: 200, status: 'paid', paidAmount: 50000 });
    prisma.tripParticipant.findFirst.mockRejectedValue(new Error('DB timeout'));
    prisma.payment.findFirst.mockResolvedValue(null);

    const eventObj = makePlinkPaidEvent(notes);
    const bodyStr = JSON.stringify(eventObj);
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(bodyStr)
      .digest('hex');

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(bodyStr);

    // Non-fatal: instalment was updated, webhook succeeds despite itinerary lookup error.
    expect(res.status).toBe(200);
    expect(prisma.tripInstalmentPayment.update).toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// POST /webhook/razorpay — payment_link.paid for wellness visits
// When a visit-linked payment link is paid, the Visit row must flip to
// paymentStatus='paid' so the Log Visit UI disables the copy action.
// ─────────────────────────────────────────────────────────────────────────

describe('POST /webhook/razorpay — plot-booking payment reconciliation', () => {
  test('updates paid amount and balance when an initial-payment link is paid', async () => {
    const metadata = JSON.stringify({ kind: 'plot-booking-payment', plotBookingId: 501 });
    prisma.payment.findFirst.mockResolvedValue({
      id: 801, tenantId: 1, invoiceId: null, amount: 500000,
      gateway: 'razorpay', gatewayId: 'plink_plot_501', status: 'PENDING', metadata,
    });
    prisma.payment.update.mockResolvedValue({
      id: 801, tenantId: 1, invoiceId: null, amount: 500000,
      gateway: 'razorpay', gatewayId: 'pay_plot_501', status: 'SUCCESS', metadata,
    });
    prisma.$queryRaw.mockResolvedValue([{ amountPaid: 750000 }]);
    prisma.plotBooking.findFirst.mockResolvedValue({ id: 501, tenantId: 1, totalAmount: 4500000 });
    prisma.payment.findMany.mockResolvedValue([{ amount: 500000 }, { amount: 250000 }]);
    prisma.plotBooking.findFirst.mockResolvedValue({
      id: 501, tenantId: 1, contactId: 61, plotSiteId: 30,
      invoiceId: null, totalAmount: 4500000,
    });
    prisma.contact.findFirst.mockResolvedValue({ id: 61, name: 'Sadab', email: 'sadab@example.com', phone: '9000000000' });
    prisma.plotSite.findFirst.mockResolvedValue({ id: 30, name: 'Marathahalli', plotNumber: '10' });
    prisma.invoice.create.mockImplementation(async ({ data }) => ({ id: 701, ...data }));

    const eventObj = {
      event: 'payment_link.paid',
      payload: {
        payment_link: { entity: { id: 'plink_plot_501', notes: { tenantId: '1', kind: 'plot-booking-payment', plotBookingId: '501' } } },
        payment: { entity: { id: 'pay_plot_501', method: 'upi', captured_at: Math.floor(Date.now() / 1000) } },
      },
    };
    const bodyStr = JSON.stringify(eventObj);
    const signature = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(bodyStr).digest('hex');

    const response = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', signature)
      .send(bodyStr);

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const aggregate = prisma.$queryRaw.mock.calls.find(([parts]) => parts.join('').includes('JSON_EXTRACT'));
    expect(aggregate[0].join('')).toContain("'$.plotBookingId'");
    expect(aggregate.slice(1)).toEqual([1, '501']);
    expect(prisma.plotBooking.update).toHaveBeenCalledWith({
      where: { id: 501 },
      data: { amountPaid: 750000, balance: 3750000, paymentStatus: 'PARTIAL' },
    });
    expect(prisma.invoice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactId: 61, amount: 4500000, amountPaid: 750000,
        balance: 3750000, status: 'UNPAID', tenantId: 1,
      }),
    });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 801 },
      data: { invoiceId: 701 },
    });
  });
});

describe('POST /webhook/razorpay — payment_link.paid wellness-visit reconciliation', () => {
  function makePlinkPaidEvent(plinkId) {
    return {
      event: 'payment_link.paid',
      payload: {
        payment_link: {
          entity: {
            id: plinkId,
            notes: { tenantId: '1', invoiceId: '55' },
          },
        },
        payment: {
          entity: { id: 'pay_wellness_123', method: 'upi' },
        },
      },
    };
  }

  test('marks linked invoice PAID and updates Visit.paymentStatus to paid', async () => {
    prisma.payment.findFirst.mockResolvedValue({
      id: 77,
      tenantId: 1,
      invoiceId: 55,
      gateway: 'razorpay',
      gatewayId: 'plink_visit_55',
      status: 'PENDING',
    });
    prisma.invoice.findFirst.mockResolvedValue({ id: 55, tenantId: 1, status: 'PENDING', visitId: 99 });
    prisma.payment.update.mockResolvedValue({
      id: 77,
      tenantId: 1,
      invoiceId: 55,
      status: 'SUCCESS',
      paidAt: new Date(),
    });

    const eventObj = makePlinkPaidEvent('plink_visit_55');
    const bodyStr = JSON.stringify(eventObj);
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(bodyStr)
      .digest('hex');

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(bodyStr);

    expect(res.status).toBe(200);
    expect(prisma.invoice.update).toHaveBeenCalledWith({
      where: { id: 55 },
      data: expect.objectContaining({
        status: 'PAID',
        paidAt: expect.any(Date),
        paymentMode: 'upi',
      }),
    });
    expect(prisma.visit.updateMany).toHaveBeenCalledWith({
      where: { id: 99, tenantId: 1, paymentStatus: { not: 'paid' } },
      data: { paymentStatus: 'paid' },
    });
  });

  test('still returns 200 when the visit update fails (best-effort)', async () => {
    prisma.payment.findFirst.mockResolvedValue({
      id: 78,
      tenantId: 1,
      invoiceId: 56,
      gateway: 'razorpay',
      gatewayId: 'plink_visit_56',
      status: 'PENDING',
    });
    prisma.invoice.findFirst.mockResolvedValue({ id: 56, tenantId: 1, status: 'PENDING', visitId: 100 });
    prisma.payment.update.mockResolvedValue({ id: 78, status: 'SUCCESS' });
    prisma.visit.updateMany.mockRejectedValue(new Error('DB timeout'));

    const eventObj = makePlinkPaidEvent('plink_visit_56');
    const bodyStr = JSON.stringify(eventObj);
    const sig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(bodyStr)
      .digest('hex');

    const res = await request(makeApp())
      .post('/api/payments/webhook/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-signature', sig)
      .send(bodyStr);

    expect(res.status).toBe(200);
    expect(prisma.invoice.update).toHaveBeenCalled();
    expect(prisma.visit.updateMany).toHaveBeenCalled();
  });
});

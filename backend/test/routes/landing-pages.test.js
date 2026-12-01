// @ts-check
/**
 * backend/routes/landing_pages.js — contract tests.
 *
 * Pins landing_pages route (574 LOC, 12 endpoints across authenticated CRUD
 * + public submission/render/tracking):
 *
 *   Authenticated (verifyToken, mounted at /api/landing-pages):
 *     - GET    /                  → list pages (tenant-scoped, summary cols)
 *     - GET    /templates/list    → static TEMPLATES catalogue
 *     - POST   /upload            → multer 5 MB image upload (PNG/JPG/WebP/GIF)
 *     - GET    /:id               → fetch page (tenant-scoped, 404 if missing)
 *     - POST   /                  → create page (#339 dedup, #378 slug validation)
 *     - PUT    /:id               → update (#378 slug + #456 collision/published-confirm)
 *     - DELETE /:id               → tenant-scoped delete
 *     - POST   /:id/publish       → set status=PUBLISHED + publishedAt
 *     - POST   /:id/unpublish     → set status=DRAFT
 *     - POST   /:id/duplicate     → clone with new slug suffix
 *     - GET    /:id/analytics     → events + visits/submissions/conversionRate
 *
 *   Public (no auth, mounted at /p):
 *     - GET    /:slug             → render HTML, increment visits
 *     - POST   /:slug/submit      → form submission → contact + deal + analytics
 *     - GET    /:slug/track       → 1×1 GIF + analytics event
 *
 * What's pinned
 * ─────────────
 *   - Auth gate: missing Bearer → 401 (verifyToken's RFC-7235 contract).
 *   - Tenant isolation: GET/PUT/DELETE/publish/unpublish/duplicate/analytics
 *     all scope via { id, tenantId } in findFirst — cross-tenant → 404.
 *   - POST / requires title; rejects bad slug shape (#378); dedupes against
 *     DRAFT same-title (#339 → 409 with existingId).
 *   - POST / auto-generates slug from title + timestamp suffix; honours
 *     explicit client-supplied valid slug; pulls template content when
 *     templateType supplied without content.
 *   - PUT /:id rejects invalid slug shape (#378); collision check against
 *     same-tenant rows (#456 → 409 with existingId); PUBLISHED slug change
 *     without ?confirmSlugChange=true → 409 PUBLISHED_SLUG_CHANGE_REQUIRES_CONFIRM.
 *   - GET /:id/analytics computes conversionRate as NUMBER (not string), 1 dp,
 *     returns 0 when visits==0 (#639 pin — pre-fix returned a string).
 *   - Public GET /:slug returns 404 for non-PUBLISHED / unknown slug.
 *   - Public POST /:slug/submit returns 404 for unknown slug; otherwise
 *     upserts a Contact by { email_tenantId }, creates a Deal, increments
 *     submissions, writes a FORM_SUBMIT analytics event, returns
 *     { success:true, message }.
 *   - Public GET /:slug/track always returns a 1×1 GIF (image/gif) with
 *     no-store caching; analytics insert is best-effort.
 *
 * Test pattern mirrors backend/test/routes/booking-pages.test.js — patch the
 * prisma singleton with vi.fn() shapes BEFORE requiring the router so the
 * route's `require('../lib/prisma')` resolves to the patched object. verifyToken
 * stays in the chain so the 401 contract is exercised end-to-end (no bypass).
 * HS256 JWTs signed with the dev-fallback secret drive authenticated requests;
 * public endpoints are called WITHOUT any Authorization header.
 *
 * Standing-rule notes
 * ───────────────────
 *   - JWT signing payload uses `userId` (not `id`) per the route's
 *     `req.user.userId` reads (lib/middleware/auth.js dev-fallback secret).
 *   - Date-boundary helpers use unambiguously-future dates, not midnight-of-today.
 *   - The `landingPageRenderer` service is the real one — its only side effect
 *     is returning an HTML string, no DB / network. We accept the rendered
 *     HTML output via Content-Type only, not byte-for-byte content.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import prisma from '../../lib/prisma.js';

// ─── Prisma singleton patch (must run BEFORE the router is required) ──
prisma.landingPage = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  delete: vi.fn(),
};
// $transaction is used by the feature endpoint (atomic un-feature + feature).
// The mock just runs each operation in order — the supplied operations are
// already plain Prisma promises (vi.fn() resolves) so awaiting them in
// sequence preserves the at-most-one-featured-per-scope contract from the
// test's perspective.
prisma.$transaction = vi.fn(async (ops) => Promise.all(Array.isArray(ops) ? ops : []));
prisma.landingPageAnalytics = {
  findMany: vi.fn().mockResolvedValue([]),
  create: vi.fn().mockResolvedValue({ id: 1 }),
};
prisma.contact = prisma.contact || {};
prisma.contact.findFirst = vi.fn();
prisma.contact.create = vi.fn();
prisma.contact.update = vi.fn();
prisma.deal = prisma.deal || {};
prisma.deal.create = vi.fn().mockResolvedValue({ id: 1 });
prisma.payment = prisma.payment || {};
prisma.payment.findFirst = vi.fn();
prisma.payment.findMany = vi.fn();
prisma.payment.create = vi.fn();
prisma.payment.update = vi.fn();
// PR #1399 — the submit path materialises trip instalments via
// travelTripInstalments (allowMissingPlan: true). No payment plan exists in
// these tests, so findUnique returns null and the call early-returns.
prisma.tripPaymentPlan = prisma.tripPaymentPlan || {};
prisma.tripPaymentPlan.findUnique = vi.fn().mockResolvedValue(null);
prisma.tripPaymentPlan.findMany = vi.fn().mockResolvedValue([]);
prisma.leadRoutingRule = prisma.leadRoutingRule || {};
prisma.leadRoutingRule.findFirst = vi.fn().mockResolvedValue(null);
prisma.user = prisma.user || {};
prisma.user.findFirst = vi.fn().mockResolvedValue(null);
prisma.revokedToken = prisma.revokedToken || {};
prisma.revokedToken.findUnique = vi.fn().mockResolvedValue(null);
// Phase 3 hybrid registration-draft branch — when /submit branches into
// PendingTripRegistration creation, we exercise these mocks; otherwise
// the lead-capture path leaves them untouched (assert with not.toHaveBeenCalled).
prisma.pendingTripRegistration = prisma.pendingTripRegistration || {};
prisma.pendingTripRegistration.create = vi.fn();
prisma.pendingTripRegistration.findUnique = vi.fn();
prisma.pendingTripRegistration.findFirst = vi.fn();
prisma.pendingTripRegistration.updateMany = vi.fn();
// PR #1399 — payment-linked submits mark the draft converted/OTP-verified.
prisma.pendingTripRegistration.update = vi.fn().mockResolvedValue({ id: 1 });
prisma.tripParticipant = prisma.tripParticipant || {};
prisma.tripParticipant.create = vi.fn().mockResolvedValue({ id: 1 });
prisma.tripParticipant.findFirst = vi.fn().mockResolvedValue(null);
prisma.tripParticipant.update = vi.fn().mockResolvedValue({ id: 1 });
prisma.tripInstalmentPayment = prisma.tripInstalmentPayment || {};
prisma.tripInstalmentPayment.findMany = vi.fn().mockResolvedValue([]);
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn();
// Phase 11 — PUT /:id can set tripId, which validates the trip exists
// in the requester's tenant before persisting the link.
prisma.tmcTrip = prisma.tmcTrip || {};
prisma.tmcTrip.findFirst = vi.fn();
prisma.tenantSetting = prisma.tenantSetting || {};
prisma.tenantSetting.findMany = vi.fn().mockResolvedValue([]);

import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const Module = requireCJS('node:module');
const hardDeleteContactMock = vi.fn().mockResolvedValue(1);
const emitEventMock = vi.fn().mockResolvedValue(undefined);
const eventBusPath = requireCJS.resolve('../../lib/eventBus.js');
Module._cache[eventBusPath] = {
  id: eventBusPath,
  filename: eventBusPath,
  loaded: true,
  exports: { emitEvent: emitEventMock, safeEmitEvent: vi.fn(), onEvent: () => {} },
};
const contactHardDeletePath = requireCJS.resolve('../../lib/contactHardDelete.js');
Module._cache[contactHardDeletePath] = {
  id: contactHardDeletePath,
  filename: contactHardDeletePath,
  loaded: true,
  exports: { hardDeleteContact: hardDeleteContactMock },
};
const JWT_SECRET = process.env.JWT_SECRET || 'enterprise_super_secret_key_2026';
const KEY_SECRET = 'test_key_secret_123';
const landingPageGeneratorLLM = requireCJS('../../services/landingPageGeneratorLLM');
const destinationImageProvider = requireCJS('../../services/destinationImageProvider');
const pexelsVideoProvider = requireCJS('../../services/imageProviders/pexelsVideoProvider');
const generateLandingPageContentSpy = vi.spyOn(landingPageGeneratorLLM, 'generateLandingPageContent');
const fetchStrategySpy = vi.spyOn(destinationImageProvider, 'fetchStrategy');
const isAvailableSpy = vi.spyOn(pexelsVideoProvider, 'isAvailable');
const fetchOneSpy = vi.spyOn(pexelsVideoProvider, 'fetchOne');
const getTenantRazorpayClientMock = vi.fn();
const getTenantRazorpayCredsMock = vi.fn();
const applyLandingPagePaymentToTripMock = vi.fn();
const ordersCreateMock = vi.fn();
const paymentLinksCreateMock = vi.fn();
const paymentLinksFetchMock = vi.fn();
requireCJS('../../lib/tenantPaymentGateway').getTenantRazorpayClient = getTenantRazorpayClientMock;
requireCJS('../../lib/tenantPaymentGateway').getTenantRazorpayCreds = getTenantRazorpayCredsMock;
const landingPagePayments = requireCJS('../../lib/landingPagePayments');
const ensureLandingPagePaymentRegistrationMock = vi.fn().mockResolvedValue(null);
landingPagePayments.applyLandingPagePaymentToTrip = applyLandingPagePaymentToTripMock;
landingPagePayments.ensureLandingPagePaymentRegistration = ensureLandingPagePaymentRegistrationMock;
const { router: authedRouter, publicRouter } = requireCJS('../../routes/landing_pages');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/landing-pages', authedRouter);
  app.use('/p', publicRouter);
  return app;
}

function tokenFor({ userId = 7, tenantId = 1, role = 'ADMIN' } = {}) {
  return jwt.sign(
    { userId, tenantId, role, email: 'admin@test.local' },
    JWT_SECRET,
    { expiresIn: '1h' },
  );
}

function wanderluxBlocks() {
  return [
    { type: 'destinationHero', props: { headline: 'Andaman Escape', ctaText: 'Reserve Your Spot' } },
    { type: 'highlightsGrid', props: { items: [
      { title: 'Coral Waters', body: 'Clear seas and island air.' },
      { title: 'Island Hopping', body: 'Move between calm bays.' },
      { title: 'Slow Travel', body: 'Unhurried days with room to breathe.' },
    ] } },
    { type: 'cityCards', props: { cards: [
      { title: 'Port Blair' },
      { title: 'Havelock' },
      { title: 'Neil' },
    ] } },
    { type: 'safetyFeatures', props: { items: [
      { title: 'Guide' },
      { title: 'Transfers' },
      { title: 'Support' },
    ] } },
    { type: 'inclusionsGrid', props: { items: ['Flights', 'Hotels', 'Transfers'] } },
    { type: 'itineraryTimeline', props: { days: [
      { day: 1, title: 'Arrival', bullets: ['Check in'] },
    ] } },
    { type: 'tierPricing', props: { tiers: [
      { step: 1, label: 'Deposit', amount: '25000' },
    ] } },
    { type: 'faqAccordion', props: { categories: [{ id: 'all', label: 'All' }], faqs: [
      { cat: 'tour', q: 'Q1?', a: 'A1.' },
      { cat: 'tour', q: 'Q2?', a: 'A2.' },
      { cat: 'safety', q: 'Q3?', a: 'A3.' },
      { cat: 'safety', q: 'Q4?', a: 'A4.' },
    ] } },
  ];
}

function wanderluxPaymentContent() {
  return JSON.stringify({
    investment: {
      payment: {
        enabled: true,
        allowCompletePayment: true,
        defaultMode: 'installment',
        currency: 'INR',
      },
      installments: [
        { tag: 'A. Instalment', title: 'Booking Fee', amount: '5000', dueDate: '2026-03-13' },
        { tag: 'B. Instalment', title: 'Final Payment', amount: '4500', dueDate: '2026-04-12' },
      ],
    },
  });
}

function wanderluxPaymentPage(overrides = {}) {
  return {
    id: 51,
    slug: 'australia-2026',
    status: 'PUBLISHED',
    title: 'Australia 7-Day Tour',
    templateType: 'wanderlux-v1',
    tenantId: 1,
    tripId: 7,
    content: wanderluxPaymentContent(),
    ...overrides,
  };
}

beforeEach(() => {
  emitEventMock.mockReset().mockResolvedValue(undefined);
  paymentLinksFetchMock.mockReset();
  prisma.landingPage.findMany.mockReset();
  prisma.landingPage.findFirst.mockReset();
  prisma.landingPage.findUnique.mockReset();
  prisma.landingPage.create.mockReset();
  prisma.landingPage.update.mockReset();
  prisma.landingPage.updateMany.mockReset().mockResolvedValue({ count: 0 });
  prisma.landingPage.delete.mockReset();
  prisma.$transaction.mockClear();
  prisma.landingPageAnalytics.findMany.mockReset().mockResolvedValue([]);
  prisma.landingPageAnalytics.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.contact.findFirst.mockReset().mockResolvedValue(null);
  prisma.contact.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.contact.update.mockReset().mockResolvedValue({ id: 1 });
  prisma.deal.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.payment.findFirst.mockReset();
  prisma.payment.findMany.mockReset().mockResolvedValue([]);
  prisma.payment.create.mockReset();
  prisma.payment.update.mockReset();
  prisma.leadRoutingRule.findFirst.mockReset().mockResolvedValue(null);
  prisma.user.findFirst.mockReset().mockResolvedValue(null);
  prisma.revokedToken.findUnique.mockReset().mockResolvedValue(null);
  prisma.pendingTripRegistration.create.mockReset();
  prisma.pendingTripRegistration.findUnique.mockReset().mockResolvedValue(null);
  prisma.pendingTripRegistration.findFirst.mockReset().mockResolvedValue(null);
  prisma.pendingTripRegistration.updateMany.mockReset().mockResolvedValue({ count: 1 });
  prisma.tripParticipant.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.tripParticipant.findFirst.mockReset().mockResolvedValue(null);
  prisma.tripParticipant.update.mockReset().mockResolvedValue({ id: 1 });
  prisma.tripInstalmentPayment.findMany.mockReset().mockResolvedValue([]);
  prisma.tenant.findUnique.mockReset();
  prisma.tmcTrip.findFirst.mockReset();
  hardDeleteContactMock.mockReset().mockResolvedValue(1);
  generateLandingPageContentSpy.mockReset();
  fetchStrategySpy.mockReset();
  isAvailableSpy.mockReset().mockReturnValue(false);
  fetchOneSpy.mockReset();
  ordersCreateMock.mockReset().mockResolvedValue({ id: 'order_test_1' });
  paymentLinksCreateMock.mockReset().mockResolvedValue({ id: 'plink_test_1', short_url: 'https://rzp.io/i/test', currency: 'INR' });
  getTenantRazorpayClientMock
    .mockReset()
    .mockResolvedValue({
      client: { orders: { create: ordersCreateMock }, paymentLink: { create: paymentLinksCreateMock, fetch: paymentLinksFetchMock } },
      keyId: 'rzp_test_key',
      keySecret: KEY_SECRET,
    });
  getTenantRazorpayCredsMock.mockReset().mockResolvedValue({ keySecret: KEY_SECRET });
  ensureLandingPagePaymentRegistrationMock.mockReset().mockResolvedValue(null);
  applyLandingPagePaymentToTripMock.mockReset().mockResolvedValue({
    tripId: 100,
    participantId: 77,
    paidMajor: 0,
    allocations: [],
    mode: 'installment',
    installmentIndex: 0,
  });
});

// ─── Authentication gate ──────────────────────────────────────────────

describe('Authentication gate (verifyToken)', () => {
  test('GET / without Bearer → 401', async () => {
    const res = await request(makeApp()).get('/api/landing-pages');
    expect(res.status).toBe(401);
    expect(prisma.landingPage.findMany).not.toHaveBeenCalled();
  });

  test('POST / without Bearer → 401', async () => {
    const res = await request(makeApp())
      .post('/api/landing-pages')
      .send({ title: 'Drip Page' });
    expect(res.status).toBe(401);
    expect(prisma.landingPage.create).not.toHaveBeenCalled();
  });

  test('PUT /:id without Bearer → 401', async () => {
    const res = await request(makeApp())
      .put('/api/landing-pages/42')
      .send({ title: 'Updated' });
    expect(res.status).toBe(401);
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });

  test('DELETE /:id without Bearer → 401', async () => {
    const res = await request(makeApp()).delete('/api/landing-pages/42');
    expect(res.status).toBe(401);
    expect(prisma.landingPage.delete).not.toHaveBeenCalled();
  });

  test('GET /:id/analytics without Bearer → 401', async () => {
    const res = await request(makeApp()).get('/api/landing-pages/42/analytics');
    expect(res.status).toBe(401);
    expect(prisma.landingPage.findFirst).not.toHaveBeenCalled();
  });
});

// ─── GET / (list) ─────────────────────────────────────────────────────

describe('GET /api/landing-pages (list)', () => {
  test('generic tenants retain legacy templates in their tenant-scoped list', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.landingPage.findMany.mockResolvedValue([{ id: 8, templateType: 'lead_capture' }]);
    const res = await request(makeApp()).get('/api/landing-pages').set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body[0].id).toBe(8);
    expect(prisma.landingPage.findMany.mock.calls[0][0].where).toEqual({ tenantId: 1 });
  });
  test('happy path: returns summary rows scoped to tenant', async () => {
    prisma.landingPage.findMany.mockResolvedValue([
      { id: 1, title: 'Spring Sale', slug: 'spring-sale-abc', status: 'PUBLISHED', visits: 12, submissions: 3, templateType: 'lead_capture', createdAt: new Date(), updatedAt: new Date() },
      { id: 2, title: 'Demo Webinar', slug: 'demo-webinar-xyz', status: 'DRAFT', visits: 0, submissions: 0, templateType: 'webinar_signup', createdAt: new Date(), updatedAt: new Date() },
    ]);
    const res = await request(makeApp())
      .get('/api/landing-pages')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0]).toMatchObject({ id: 1, title: 'Spring Sale', visits: 12, submissions: 3 });
    // Tenant scoping + summary-column select + recent-first ordering.
    expect(prisma.landingPage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 1 },
        orderBy: { createdAt: 'desc' },
      }),
    );
    const args = prisma.landingPage.findMany.mock.calls[0][0];
    expect(args.select).toMatchObject({ id: true, title: true, slug: true, status: true, visits: true, submissions: true });
  });

  test('GET /templates/list returns the static template catalogue', async () => {
    const res = await request(makeApp())
      .get('/api/landing-pages/templates/list')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    // All four shipped templates by id.
    const ids = res.body.map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(['lead_capture', 'product_showcase', 'event_registration', 'webinar_signup']));
  });
});

// ─── GET /:id ─────────────────────────────────────────────────────────

describe('POST /api/landing-pages/generate-from-destination', () => {
  test('reports a configured-provider failure instead of mislabeling it as missing configuration', async () => {
    landingPageGeneratorLLM.generateLandingPageContent.mockResolvedValue({
      stub: true,
      realModeError: 'Gemini generateContent failed with status 401',
    });

    const res = await request(makeApp())
      .post('/api/landing-pages/generate-from-destination')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ destination: 'Bali', durationDays: 7, tripType: 'international', autoCreate: true });

    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    expect(res.body.error).toMatch(/configured AI provider could not generate/i);
    expect(prisma.landingPage.create).not.toHaveBeenCalled();
  });

  test('reopening a linked trip reuses its draft before generating content', async () => {
    prisma.user.findUnique = vi.fn().mockResolvedValue({ role: 'ADMIN' });
    prisma.tmcTrip.findFirst.mockResolvedValue({ id: 42, landingPage: { id: 77 } });
    const res = await request(makeApp()).post('/api/landing-pages/generate-from-destination')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ tripId: 42, subBrand: 'tmc', destination: 'Goa', durationDays: 5, autoCreate: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ existing: true, page: { id: 77 } });
    expect(prisma.tmcTrip.findFirst.mock.calls[0][0].where).toEqual({ id: 42, tenantId: 1 });
    expect(prisma.landingPage.create).not.toHaveBeenCalled();
  });

  test('autoCreate persists the chosen palette inside the Wanderlux config', async () => {
    prisma.user.findUnique = vi.fn().mockResolvedValue({ role: 'ADMIN' });
    prisma.tmcTrip.findFirst.mockResolvedValue({ id: 42, landingPage: null });
    landingPageGeneratorLLM.generateLandingPageContent.mockResolvedValue({
      suggestedSlug: 'andaman-7d',
      suggestedTitle: 'Andaman Escape',
      seoMeta: { metaTitle: 'Andaman Escape', metaDescription: 'Andaman trip' },
      blocks: wanderluxBlocks(),
      source: 'gemini',
      model: 'gemini-2.5-flash',
      stub: false,
      verdict: 'passed',
      guardrailIssues: [],
    });
    destinationImageProvider.fetchStrategy.mockResolvedValue({
      hero: {},
      marquee: [],
      cultural: [],
    });
    prisma.landingPage.findFirst.mockResolvedValue(null);
    prisma.landingPage.create.mockImplementation(async (args) => ({ id: 321, ...args.data }));
    prisma.landingPage.findUnique.mockResolvedValue(null);

    const res = await request(makeApp())
      .post('/api/landing-pages/generate-from-destination')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({
        tripId: 42,
        destination: 'Andaman',
        durationDays: 7,
        audience: 'School students',
        tripType: 'day_trip',
        subBrand: 'tmc',
        themeId: 'coastal-sand',
        themeOverrides: {
          brandColor: '#1d4ed8',
          accentColor: '#f97316',
        },
        autoCreate: true,
        style: 'premium',
      });

    expect(res.status).toBe(201);
    expect(landingPageGeneratorLLM.generateLandingPageContent).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: 'Andaman',
        durationDays: 7,
        audience: 'School students',
        subBrand: 'tmc',
        __surface: 'landing-pages-generate',
      }),
    );
    expect(destinationImageProvider.fetchStrategy).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        tenantId: 1,
        __userId: 7,
        __surface: 'landing-pages-generate-wanderlux',
        excludeProviders: ['unsplash', 'pixabay', 'ai-fallback'],
      }),
    );
    const createArgs = prisma.landingPage.create.mock.calls[0][0];
    const persistedContent = JSON.parse(createArgs.data.content);
    expect(createArgs.data.tripId).toBe(42);
    expect(createArgs.data.templateType).toBe('wanderlux-v1');
    expect(persistedContent.theme.id).toBe('coastal-sand');
    expect(persistedContent.theme.brandColor).toBe('#1D4ED8');
    expect(persistedContent.theme.accentColor).toBe('#F97316');
    expect(persistedContent.register.tripType).toBe('day_trip');
    expect(res.body.page.id).toBe(321);
  });
});

describe('GET /api/landing-pages/:id', () => {
  test('generic tenants can still fetch an owned travel template', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.landingPage.findFirst.mockResolvedValue({ id: 5, tenantId: 1, templateType: 'wanderlux-v1', content: '[]' });
    const res = await request(makeApp()).get('/api/landing-pages/5').set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(prisma.landingPage.findFirst).toHaveBeenCalledWith({ where: { id: 5, tenantId: 1 } });
  });
  test('happy path: tenant-scoped fetch returns the row', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 5, title: 'Brand Launch', slug: 'brand-launch-foo', tenantId: 1, content: '[]',
    });
    const res = await request(makeApp())
      .get('/api/landing-pages/5')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 5, title: 'Brand Launch' });
    expect(prisma.landingPage.findFirst).toHaveBeenCalledWith({
      where: { id: 5, tenantId: 1 },
    });
  });

  test('cross-tenant → 404', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .get('/api/landing-pages/5')
      .set('Authorization', `Bearer ${tokenFor({ tenantId: 2 })}`);
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/i);
    expect(prisma.landingPage.findFirst).toHaveBeenCalledWith({
      where: { id: 5, tenantId: 2 },
    });
  });
});

// ─── POST / (create) ──────────────────────────────────────────────────

describe('POST /api/landing-pages (create)', () => {
  test('generic tenants can create legacy travel templates', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
    prisma.landingPage.findMany.mockResolvedValue([]);
    prisma.landingPage.create.mockImplementation(async ({ data }) => ({ id: 100, ...data }));
    const res = await request(makeApp()).post('/api/landing-pages')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ title: 'Legacy travel', templateType: 'wanderlux-v1', content: '[]' });
    expect(res.status).toBe(201);
    expect(res.body.templateType).toBe('wanderlux-v1');
  });
  test('happy path: 201 with auto-generated slug + persists tenantId from req.user', async () => {
    // No existing DRAFT for this title.
    prisma.landingPage.findMany.mockResolvedValue([]);
    prisma.landingPage.create.mockImplementation(async (args) => ({ id: 100, ...args.data }));
    const res = await request(makeApp())
      .post('/api/landing-pages')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ title: 'Discovery Call' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: 100,
      title: 'Discovery Call',
      tenantId: 1,
      userId: 7,
    });
    // Slug auto-generated: lowercased + hyphens + timestamp suffix.
    expect(res.body.slug).toMatch(/^discovery-call-[a-z0-9]+$/);
    // tenantId from req.user, not body.
    const createArgs = prisma.landingPage.create.mock.calls[0][0];
    expect(createArgs.data.tenantId).toBe(1);
    expect(createArgs.data.userId).toBe(7);
    // Empty content defaults to "[]" (not null).
    expect(createArgs.data.content).toBe('[]');
  });

  test('missing title → 400', async () => {
    const res = await request(makeApp())
      .post('/api/landing-pages')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/title/i);
    expect(prisma.landingPage.create).not.toHaveBeenCalled();
  });

  test('whitespace-only title → 400', async () => {
    const res = await request(makeApp())
      .post('/api/landing-pages')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ title: '   ' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/title/i);
    expect(prisma.landingPage.create).not.toHaveBeenCalled();
  });

  test('#378 invalid slug shape (uppercase) → 400 with helpful copy', async () => {
    const res = await request(makeApp())
      .post('/api/landing-pages')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ title: 'Page', slug: 'INVALID-SLUG' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid slug/i);
    expect(prisma.landingPage.create).not.toHaveBeenCalled();
  });

  test('#339 duplicate DRAFT title (case-insensitive trim) → 409 with existingId', async () => {
    prisma.landingPage.findMany.mockResolvedValue([
      { id: 77, title: 'Discovery Call' },
    ]);
    const res = await request(makeApp())
      .post('/api/landing-pages')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ title: '  discovery call  ' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ existingId: 77 });
    expect(res.body.error).toMatch(/already exists/i);
    expect(prisma.landingPage.create).not.toHaveBeenCalled();
  });

  test('templateType without content pulls the template body', async () => {
    prisma.landingPage.findMany.mockResolvedValue([]);
    prisma.landingPage.create.mockImplementation(async (args) => ({ id: 101, ...args.data }));
    const res = await request(makeApp())
      .post('/api/landing-pages')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ title: 'Webinar Launch', templateType: 'webinar_signup' });
    expect(res.status).toBe(201);
    const createArgs = prisma.landingPage.create.mock.calls[0][0];
    // Content comes from the matching TEMPLATES entry (stringified JSON of array).
    expect(typeof createArgs.data.content).toBe('string');
    expect(createArgs.data.content).toContain('Scaling Your Sales Pipeline');
  });
});

// ─── PUT /:id (update) ────────────────────────────────────────────────

describe('PUT /api/landing-pages/:id (update)', () => {
  test('happy path: tenant-scoped update returns 200; only present keys go to update', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, slug: 'existing-foo', status: 'DRAFT', title: 'Old',
    });
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data }));
    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ title: 'New Title', metaTitle: 'SEO title' });
    expect(res.status).toBe(200);
    const updateArgs = prisma.landingPage.update.mock.calls[0][0];
    expect(updateArgs.where).toEqual({ id: 50 });
    expect(updateArgs.data).toMatchObject({ title: 'New Title', metaTitle: 'SEO title' });
    expect(updateArgs.data.slug).toBeUndefined(); // not in body, not in update
    expect(updateArgs.data.content).toBeUndefined();
  });

  test('cross-tenant page → 404 (tenant isolation)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .put('/api/landing-pages/999')
      .set('Authorization', `Bearer ${tokenFor({ tenantId: 2 })}`)
      .send({ title: 'Hijack Attempt' });
    expect(res.status).toBe(404);
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
    expect(prisma.landingPage.findFirst).toHaveBeenCalledWith({
      where: { id: 999, tenantId: 2 },
    });
  });

  test('#378 invalid slug shape on update → 400', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({ id: 50, tenantId: 1, slug: 'existing', status: 'DRAFT' });
    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ slug: 'Bad Slug Has Spaces' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Invalid slug/i);
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });

  test('#456 slug collision against another row in same tenant → 409 with existingId', async () => {
    prisma.landingPage.findFirst
      // 1st call: load the row we're updating
      .mockResolvedValueOnce({ id: 50, tenantId: 1, slug: 'old-slug', status: 'DRAFT' })
      // 2nd call: collision lookup hits another row
      .mockResolvedValueOnce({ id: 77, title: 'Other Page', status: 'PUBLISHED' });
    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ slug: 'taken-slug' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ existingId: 77 });
    expect(res.body.error).toMatch(/already used/i);
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });

  test('#456 changing slug on PUBLISHED page without confirmSlugChange → 409 PUBLISHED_SLUG_CHANGE_REQUIRES_CONFIRM', async () => {
    prisma.landingPage.findFirst
      .mockResolvedValueOnce({ id: 50, tenantId: 1, slug: 'live-promo', status: 'PUBLISHED' })
      .mockResolvedValueOnce(null); // no collision
    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ slug: 'new-promo' });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'PUBLISHED_SLUG_CHANGE_REQUIRES_CONFIRM',
      currentSlug: 'live-promo',
      requestedSlug: 'new-promo',
    });
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });

  test('#456 PUBLISHED slug change with ?confirmSlugChange=true proceeds', async () => {
    prisma.landingPage.findFirst
      .mockResolvedValueOnce({ id: 50, tenantId: 1, slug: 'live-promo', status: 'PUBLISHED' })
      .mockResolvedValueOnce(null);
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data }));
    const res = await request(makeApp())
      .put('/api/landing-pages/50?confirmSlugChange=true')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ slug: 'new-promo' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ slug: 'new-promo' });
  });

  // Phase 11 — tripId support on PUT lets the operator link/unlink a
  // landing page to a TMC trip from the existing Landing Pages module.
  // No parallel UI on /travel/trips per decision.

  test('Phase 11 — tripId=42 verifies trip exists in tenant + persists the link', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, slug: 'trip-page', status: 'DRAFT',
    });
    prisma.tmcTrip.findFirst.mockResolvedValue({ id: 42 });
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data, tenantId: 1 }));

    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ tripId: 42 });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ tripId: 42 });
    expect(prisma.tmcTrip.findFirst).toHaveBeenCalledWith({
      where: { id: 42, tenantId: 1 },
      select: { id: true, tripCode: true, paymentPlan: true },
    });
    expect(prisma.landingPage.update.mock.calls[0][0].data).toMatchObject({ tripId: 42 });
  });

  test('automatic linking cannot take a draft claimed by a different trip', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({ id: 50, tenantId: 1, status: 'DRAFT' });
    prisma.tmcTrip.findFirst.mockResolvedValue({ id: 42 });
    prisma.landingPage.update.mockRejectedValueOnce(Object.assign(new Error(), { code: 'P2025' }));
    const res = await request(makeApp()).put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`).send({ tripId: 42, linkIfUnassigned: true });
    expect(prisma.landingPage.update.mock.calls[0][0].where).toEqual({
      id: 50, status: 'DRAFT', OR: [{ tripId: null }, { tripId: 42 }],
    });
    expect(res.status).toBe(409);
  });

  test('Phase 11 — tripId=null explicitly unlinks (no trip lookup required)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, slug: 'trip-page', status: 'DRAFT',
    });
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data, tenantId: 1 }));

    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ tripId: null });

    expect(res.status).toBe(200);
    expect(prisma.tmcTrip.findFirst).not.toHaveBeenCalled();
    expect(prisma.landingPage.update.mock.calls[0][0].data).toMatchObject({ tripId: null });
  });

  test('Phase 11 — tripId pointing at a non-existent / cross-tenant trip → 404 TRIP_NOT_FOUND', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, slug: 'trip-page', status: 'DRAFT',
    });
    prisma.tmcTrip.findFirst.mockResolvedValue(null);

    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ tripId: 999 });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'TRIP_NOT_FOUND' });
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });

  test('Phase 11 — non-numeric tripId → 400 INVALID_TRIP_ID', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, slug: 'trip-page', status: 'DRAFT',
    });
    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ tripId: 'not-a-number' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_TRIP_ID' });
    expect(prisma.tmcTrip.findFirst).not.toHaveBeenCalled();
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });

  test('Phase 11 — Prisma P2002 on tripId @unique surfaces as 409 TRIP_ALREADY_LINKED', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, slug: 'trip-page', status: 'DRAFT',
    });
    prisma.tmcTrip.findFirst.mockResolvedValue({ id: 42 });
    const conflictErr = Object.assign(new Error('Unique constraint failed'), {
      code: 'P2002',
      meta: { target: ['tripId'] },
    });
    prisma.landingPage.update.mockRejectedValue(conflictErr);

    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ tripId: 42 });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'TRIP_ALREADY_LINKED' });
  });

  test('Phase 11 — linking a Wanderlux page to a trip defaults register.mode to lead', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, slug: 'wanderlux-trip', status: 'DRAFT',
      templateType: 'wanderlux-v1',
      content: JSON.stringify({ register: { steps: [{ id: 'student' }] } }),
    });
    prisma.tmcTrip.findFirst.mockResolvedValue({ id: 42 });
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data, tenantId: 1 }));

    const res = await request(makeApp())
      .put('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ tripId: 42 });

    expect(res.status).toBe(200);
    const updatedContent = prisma.landingPage.update.mock.calls[0][0].data.content;
    expect(JSON.parse(updatedContent).register.mode).toBe('lead');
  });
});

// ─── DELETE /:id ──────────────────────────────────────────────────────

describe('DELETE /api/landing-pages/:id', () => {
  test('happy path: tenant-scoped delete returns success envelope', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({ id: 50, tenantId: 1 });
    prisma.landingPage.delete.mockResolvedValue({ id: 50 });
    const res = await request(makeApp())
      .delete('/api/landing-pages/50')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    expect(prisma.landingPage.delete).toHaveBeenCalledWith({ where: { id: 50 } });
  });

  test('cross-tenant page → 404, no delete attempted', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .delete('/api/landing-pages/777')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(404);
    expect(prisma.landingPage.delete).not.toHaveBeenCalled();
  });
});

// ─── publish / unpublish / duplicate ─────────────────────────────────

describe('POST /api/landing-pages/:id/publish | /unpublish | /duplicate', () => {
  test('publish: sets PUBLISHED + publishedAt', async () => {
    // PR-A added a publish gate: generic pages must have a valid title,
    // slug, and at least one content block. Provide a minimally-complete
    // page so the gate clears and the test asserts the publish semantics
    // (status flip + publishedAt set), not the gate logic itself —
    // that's covered in e2e/tests/landing-pages-travel-api.spec.js.
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50,
      tenantId: 1,
      status: 'DRAFT',
      title: 'Spring Sale',
      slug: 'spring-sale',
      templateType: 'lead_capture',
      content: JSON.stringify([{ type: 'heading', props: { text: 'Hi' } }]),
    });
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data }));
    const res = await request(makeApp())
      .post('/api/landing-pages/50/publish?force=true')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(prisma.landingPage.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PUBLISHED' }) }));
    expect(res.body.publishedAt).toBeTruthy();
  });

  test('publish travel page keeps featuring separate from publish', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50,
      tenantId: 1,
      status: 'DRAFT',
      title: 'Umrah Launch',
      slug: 'umrah-launch',
      templateType: 'travel_destination',
      subBrand: 'rfu',
      content: JSON.stringify([{ type: 'heading', props: { text: 'Hi' } }]),
    });
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data }));
    const res = await request(makeApp())
      .post('/api/landing-pages/50/publish?force=true')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('PUBLISHED');
    expect(prisma.landingPage.updateMany).not.toHaveBeenCalled();
    const updateArgs = prisma.landingPage.update.mock.calls[0]?.[0];
    expect(updateArgs?.where).toEqual({ id: 50 });
    expect(updateArgs?.data).toMatchObject({
      status: 'PUBLISHED',
    });
    expect(updateArgs?.data).not.toHaveProperty('isFeatured');
  });

  test('publish: allows a second generic landing site while another is already published', async () => {
    prisma.landingPage.findFirst.mockImplementation(async (args) => {
      if (args.where?.id === 50) {
        return {
          id: 50,
          tenantId: 1,
          status: 'DRAFT',
          title: 'Hair Treatment',
          slug: 'hair-treatment',
          templateType: 'generic-site-wellness-v1',
          content: JSON.stringify([]),
        };
      }
      if (args.where?.status === 'PUBLISHED') {
        return { id: 51, tenantId: 1, status: 'PUBLISHED', title: 'Skin Care', slug: 'skin-care' };
      }
      return null;
    });
    const res = await request(makeApp())
      .post('/api/landing-pages/50/publish?force=true')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(prisma.landingPage.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 50 },
      data: expect.objectContaining({ status: 'PUBLISHED' }),
    }));
  });

  test('unpublish: flips PUBLISHED back to DRAFT', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({ id: 50, tenantId: 1, status: 'PUBLISHED' });
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data }));
    const res = await request(makeApp())
      .post('/api/landing-pages/50/unpublish')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('DRAFT');
  });

  test('duplicate: returns 201 with new id + "Copy of"-prefixed title + suffixed slug', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, title: 'Spring Sale', slug: 'spring-sale-foo',
      content: '[]', cssOverrides: null, templateType: 'lead_capture',
      metaTitle: null, metaDescription: null,
    });
    prisma.landingPage.create.mockImplementation(async (args) => ({ id: 51, ...args.data }));
    const res = await request(makeApp())
      .post('/api/landing-pages/50/duplicate')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 51, title: 'Copy of Spring Sale' });
    expect(res.body.slug).toMatch(/^spring-sale-foo-copy-[a-z0-9]+$/);
    const createArgs = prisma.landingPage.create.mock.calls[0][0];
    expect(createArgs.data.tenantId).toBe(1);
    expect(createArgs.data.userId).toBe(7);
  });

  test('publish on cross-tenant page → 404', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/landing-pages/999/publish')
      .set('Authorization', `Bearer ${tokenFor({ tenantId: 2 })}`);
    expect(res.status).toBe(404);
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });

  test('unpublish auto-clears the featured flag (invariant: featured ⇒ published)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, status: 'PUBLISHED', isFeatured: true,
    });
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data }));
    const res = await request(makeApp())
      .post('/api/landing-pages/50/unpublish')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('DRAFT');
    expect(res.body.isFeatured).toBe(false);
    expect(res.body.featuredAt).toBeNull();
  });
});

// ─── Feature / Unfeature + Public resolver ───────────────────────────
//
// Verifies the "at most one featured page per (tenantId, subBrand)"
// invariant the feature endpoint enforces transactionally, the requires-
// PUBLISHED gate (409 PAGE_NOT_PUBLISHED), idempotency, and the public
// /public/featured resolver shape used by /trips.

describe('POST /api/landing-pages/:id/feature | /unfeature', () => {
  test('feature on DRAFT page → 409 PAGE_NOT_PUBLISHED (gate)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, status: 'DRAFT', isFeatured: false, subBrand: null,
    });
    const res = await request(makeApp())
      .post('/api/landing-pages/50/feature')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PAGE_NOT_PUBLISHED');
    expect(res.body.currentStatus).toBe('DRAFT');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test('feature on PUBLISHED page → demotes travel siblings + sets isFeatured + returns the updated row', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, status: 'PUBLISHED', isFeatured: false, subBrand: 'rfu',
    });
    prisma.landingPage.findUnique.mockResolvedValue({
      id: 50, tenantId: 1, status: 'PUBLISHED', isFeatured: true, featuredAt: new Date(), subBrand: 'rfu',
    });
    const res = await request(makeApp())
      .post('/api/landing-pages/50/feature')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body.isFeatured).toBe(true);
    // Transaction is what enforces the invariant — must have been called.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // updateMany should target the travel bucket EXCLUDING the target row.
    const updateManyArgs = prisma.landingPage.updateMany.mock.calls[0]?.[0];
    expect(updateManyArgs?.where?.tenantId).toBe(1);
    expect(updateManyArgs?.where?.OR).toEqual([
      { subBrand: { in: ['tmc', 'rfu', 'travelstall', 'visasure'] } },
      { templateType: { in: ['travel_destination', 'wanderlux-v1', 'educational-trip-v1', 'religious-tour-v1', 'family-trip-v1', 'luxury-tour-v1', 'travel-premium-v1'] } },
    ]);
    expect(updateManyArgs?.where?.isFeatured).toBe(true);
    expect(updateManyArgs?.where?.NOT?.id).toBe(50);
  });

  test('feature is idempotent — already-featured page is a no-op (no transaction)', async () => {
    const existing = {
      id: 50, tenantId: 1, status: 'PUBLISHED', isFeatured: true,
      featuredAt: new Date('2026-06-01T00:00:00Z'), subBrand: 'travelstall',
    };
    prisma.landingPage.findFirst.mockResolvedValue(existing);
    const res = await request(makeApp())
      .post('/api/landing-pages/50/feature')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body.isFeatured).toBe(true);
    // No transaction fired, original featuredAt preserved.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });

  test('feature on cross-tenant page → 404', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/landing-pages/999/feature')
      .set('Authorization', `Bearer ${tokenFor({ tenantId: 2 })}`);
    expect(res.status).toBe(404);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test('unfeature clears the flag + featuredAt', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, tenantId: 1, status: 'PUBLISHED', isFeatured: true,
      featuredAt: new Date(), subBrand: 'tmc',
    });
    prisma.landingPage.update.mockImplementation(async (args) => ({ id: 50, ...args.data }));
    const res = await request(makeApp())
      .post('/api/landing-pages/50/unfeature')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body.isFeatured).toBe(false);
    expect(res.body.featuredAt).toBeNull();
  });

  test('unfeature is idempotent on non-featured row — returns the row unchanged', async () => {
    const existing = {
      id: 50, tenantId: 1, status: 'PUBLISHED', isFeatured: false,
      featuredAt: null, subBrand: 'tmc',
    };
    prisma.landingPage.findFirst.mockResolvedValue(existing);
    const res = await request(makeApp())
      .post('/api/landing-pages/50/unfeature')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body.isFeatured).toBe(false);
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });
});

describe('GET /api/landing-pages/public/status/:id (no auth)', () => {
  test('returns published status for a static promotional copy gate', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({ id: 50, status: 'PUBLISHED' });
    const res = await request(makeApp()).get('/api/landing-pages/public/status/50');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ published: true, pageId: 50 });
  });

  test('returns 404 when the CRM page is unpublished', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp()).get('/api/landing-pages/public/status/50');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('PAGE_NOT_PUBLISHED');
  });
});

describe('GET /api/landing-pages/public/featured-full (no auth, full published payload)', () => {
  test('200 returns the featured PUBLISHED row with parsed content for external hosts', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50,
      slug: 'europe-2026',
      title: 'Europe 2026',
      status: 'PUBLISHED',
      templateType: 'wanderlux-v1',
      destination: 'Europe',
      subBrand: 'tmc',
      metaTitle: 'Europe 2026',
      metaDescription: 'Trip page',
      featuredAt: new Date('2026-08-01T10:00:00Z'),
      publishedAt: new Date('2026-08-01T10:00:00Z'),
      updatedAt: new Date('2026-08-02T10:00:00Z'),
      content: JSON.stringify({ theme: { brandColor: '#0F1B3D' }, brand: { subBrand: 'TMC' } }),
    });

    const res = await request(makeApp()).get('/api/landing-pages/public/featured-full?subBrand=tmc');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 50,
      slug: 'europe-2026',
      title: 'Europe 2026',
      templateType: 'wanderlux-v1',
      publicUrl: '/p/europe-2026',
      content: {
        theme: { brandColor: '#0F1B3D' },
        brand: { subBrand: 'TMC' },
      },
    });
    const findArgs = prisma.landingPage.findFirst.mock.calls[0][0];
    expect(findArgs.where.subBrand).toBe('tmc');
    expect(findArgs.orderBy).toEqual({ featuredAt: 'desc' });
  });

  test('GET /public/featured-html applies the Wanderlux CSP for rendered HTML', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50,
      slug: 'europe-2026',
      title: 'Europe 2026',
      status: 'PUBLISHED',
      templateType: 'wanderlux-v1',
      destination: 'Europe',
      subBrand: 'tmc',
      metaTitle: 'Europe 2026',
      metaDescription: 'Trip page',
      featuredAt: new Date('2026-08-01T10:00:00Z'),
      publishedAt: new Date('2026-08-01T10:00:00Z'),
      updatedAt: new Date('2026-08-02T10:00:00Z'),
      content: JSON.stringify({ theme: { brandColor: '#0F1B3D' }, brand: { subBrand: 'TMC' } }),
    });

    const res = await request(makeApp()).get('/api/landing-pages/public/featured-html?subBrand=tmc');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['content-security-policy']).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
    expect(res.text.length).toBeGreaterThan(0);
  });

  test('500 when featured page content is malformed JSON', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50,
      slug: 'broken-page',
      title: 'Broken',
      status: 'PUBLISHED',
      templateType: 'wanderlux-v1',
      destination: 'Europe',
      subBrand: 'tmc',
      metaTitle: 'Broken',
      metaDescription: 'Broken',
      featuredAt: new Date('2026-08-01T10:00:00Z'),
      publishedAt: new Date('2026-08-01T10:00:00Z'),
      updatedAt: new Date('2026-08-02T10:00:00Z'),
      content: '{bad json',
    });

    const res = await request(makeApp()).get('/api/landing-pages/public/featured-full');

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/not valid JSON/);
  });
});

describe('GET /api/landing-pages/public/by-slug/:slug (no auth, full published payload)', () => {
  test('200 returns the exact published page payload with parsed content', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 77,
      slug: 'modern-classroom',
      title: 'The Modern Classroom',
      status: 'PUBLISHED',
      templateType: 'wanderlux-v1',
      destination: 'Europe',
      subBrand: 'tmc',
      metaTitle: 'The Modern Classroom',
      metaDescription: 'Landing page',
      featuredAt: new Date('2026-08-01T10:00:00Z'),
      publishedAt: new Date('2026-08-01T10:00:00Z'),
      updatedAt: new Date('2026-08-02T10:00:00Z'),
      content: JSON.stringify({ hero: { headline: 'Where Textbooks Come Alive' } }),
    });

    const res = await request(makeApp()).get('/api/landing-pages/public/by-slug/modern-classroom');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 77,
      slug: 'modern-classroom',
      publicUrl: '/p/modern-classroom',
      content: {
        hero: { headline: 'Where Textbooks Come Alive' },
      },
    });
    expect(prisma.landingPage.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { slug: 'modern-classroom', status: 'PUBLISHED' },
      }),
    );
  });

  test('?absoluteUrls=true returns CRM-owned runtime URLs for a client Next.js host', async () => {
    const previousPublicCrmUrl = process.env.PUBLIC_CRM_URL;
    process.env.PUBLIC_CRM_URL = 'http://crm.example.test';
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 77,
      slug: 'modern-classroom',
      title: 'The Modern Classroom',
      status: 'PUBLISHED',
      templateType: 'wanderlux-v1',
      destination: 'Europe',
      subBrand: 'tmc',
      metaTitle: 'The Modern Classroom',
      metaDescription: 'Landing page',
      featuredAt: new Date('2026-08-01T10:00:00Z'),
      publishedAt: new Date('2026-08-01T10:00:00Z'),
      updatedAt: new Date('2026-08-02T10:00:00Z'),
      content: JSON.stringify({
        register: { endpoint: '/old-submit', paymentOrderEndpoint: '/old-payment' },
      }),
    });

    try {
      const res = await request(makeApp())
        .get('/api/landing-pages/public/by-slug/modern-classroom?absoluteUrls=true')
        .set('Host', 'crm.example.test');

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        publicUrl: 'http://crm.example.test/trips/77',
        submitUrl: 'http://crm.example.test/p/modern-classroom/submit',
        paymentOrderUrl: 'http://crm.example.test/p/modern-classroom/payment-order',
        clientRoute: '/trips/77',
        crmUrls: {
          page: 'http://crm.example.test/trips/77',
          runtimePage: 'http://crm.example.test/p/modern-classroom',
          json: 'http://crm.example.test/p/modern-classroom/json',
          registrationDraft: 'http://crm.example.test/p/modern-classroom/registration-draft',
          paymentStatus: 'http://crm.example.test/p/modern-classroom/payment-status',
          track: 'http://crm.example.test/p/modern-classroom/track',
        },
        content: {
          register: {
            endpoint: 'http://crm.example.test/p/modern-classroom/submit',
            paymentOrderEndpoint: 'http://crm.example.test/p/modern-classroom/payment-order',
          },
        },
      });
    } finally {
      if (previousPublicCrmUrl === undefined) delete process.env.PUBLIC_CRM_URL;
      else process.env.PUBLIC_CRM_URL = previousPublicCrmUrl;
    }
  });

  test('404 when the slug is not published', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);

    const res = await request(makeApp()).get('/api/landing-pages/public/by-slug/missing-page');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NO_PAGE_PUBLISHED');
  });
});
describe('GET /api/landing-pages/public/featured (no auth, /trips resolver)', () => {
  test('200 returns the featured PUBLISHED row by default', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'japan-2026', title: 'Japan 2026', destination: 'Japan',
      subBrand: 'tmc', featuredAt: new Date('2026-06-22T10:00:00Z'),
    });
    // Public route - no Bearer header.
    const res = await request(makeApp()).get('/api/landing-pages/public/featured');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 50, slug: 'japan-2026', title: 'Japan 2026',
      destination: 'Japan', subBrand: 'tmc',
    });
    // Default lookup returns ANY featured page across all sub-brands.
    const findArgs = prisma.landingPage.findFirst.mock.calls[0][0];
    expect(findArgs.where.isFeatured).toBe(true);
    expect(findArgs.where.status).toBe('PUBLISHED');
    expect(findArgs.where.subBrand).toBeUndefined();
    // Recency-ordered.
    expect(findArgs.orderBy).toEqual({ featuredAt: 'desc' });
  });

  test('?subBrand=tmc ignores a featured wellness row when travel is featured too', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'japan-2026', title: 'Japan 2026', destination: 'Japan',
      subBrand: 'tmc', featuredAt: new Date('2026-06-22T10:00:00Z'),
    });
    const res = await request(makeApp()).get('/api/landing-pages/public/featured?subBrand=tmc');
    expect(res.status).toBe(200);
    expect(res.body.subBrand).toBe('tmc');
    const findArgs = prisma.landingPage.findFirst.mock.calls[0][0];
    expect(findArgs.where.subBrand).toBe('tmc');
  });

  test('404 NO_FEATURED_PAGE when no row matches', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp()).get('/api/landing-pages/public/featured');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NO_FEATURED_PAGE');
  });

  test('?subBrand=tmc narrows the lookup to that bucket', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'umrah-2026', title: 'Umrah', subBrand: 'tmc', featuredAt: new Date(),
    });
    const res = await request(makeApp()).get('/api/landing-pages/public/featured?subBrand=tmc');
    expect(res.status).toBe(200);
    const findArgs = prisma.landingPage.findFirst.mock.calls[0][0];
    expect(findArgs.where.subBrand).toBe('tmc');
  });

  test('?subBrand=none filters to subBrand IS NULL', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'g', title: 'Generic', subBrand: null, featuredAt: new Date(),
    });
    const res = await request(makeApp()).get('/api/landing-pages/public/featured?subBrand=none');
    expect(res.status).toBe(200);
    const findArgs = prisma.landingPage.findFirst.mock.calls[0][0];
    expect(findArgs.where.subBrand).toBeNull();
    expect(findArgs.where.OR).toEqual(expect.arrayContaining([
      { templateType: null },
      { templateType: '' },
      expect.objectContaining({ AND: expect.any(Array) }),
    ]));
    const travelFilter = findArgs.where.OR.find((clause) => clause.AND);
    expect(travelFilter.AND).toContainEqual({
      NOT: [
        { templateType: { startsWith: 'generic-' } },
        { templateType: { startsWith: 'wellness-site-' } },
      ],
    });
  });

  test('explicit generic and wellness pages cannot be returned by the travel resolver', async () => {
    for (const templateType of ['generic-site-retail-v1', 'wellness-site-clinic-v1']) {
      prisma.landingPage.findFirst.mockResolvedValueOnce({ id: 50, templateType, subBrand: null });
      const res = await request(makeApp()).get('/api/landing-pages/public/featured?subBrand=none');
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('VERTICAL_ROUTE_MISMATCH');
    }
  });
});
// ─── GET /:id/analytics ──────────────────────────────────────────────

describe('GET /api/landing-pages/:id/analytics', () => {
  test('happy path: returns events + visits/submissions + numeric conversionRate (#639)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({ id: 50, tenantId: 1 });
    prisma.landingPageAnalytics.findMany.mockResolvedValue([
      { id: 1, eventType: 'VISIT', createdAt: new Date() },
      { id: 2, eventType: 'VISIT', createdAt: new Date() },
      { id: 3, eventType: 'VISIT', createdAt: new Date() },
      { id: 4, eventType: 'FORM_SUBMIT', createdAt: new Date() },
    ]);
    const res = await request(makeApp())
      .get('/api/landing-pages/50/analytics')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body.visits).toBe(3);
    expect(res.body.submissions).toBe(1);
    // #639: conversionRate must be a NUMBER, not a string. 1/3 → 33.3 (1 dp).
    expect(typeof res.body.conversionRate).toBe('number');
    expect(res.body.conversionRate).toBeCloseTo(33.3, 5);
    expect(Array.isArray(res.body.events)).toBe(true);
  });

  test('zero visits returns conversionRate=0 (numeric), not NaN/string', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({ id: 50, tenantId: 1 });
    prisma.landingPageAnalytics.findMany.mockResolvedValue([]);
    const res = await request(makeApp())
      .get('/api/landing-pages/50/analytics')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ visits: 0, submissions: 0, conversionRate: 0 });
    expect(typeof res.body.conversionRate).toBe('number');
  });

  test('cross-tenant → 404, no analytics fetch attempted', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .get('/api/landing-pages/999/analytics')
      .set('Authorization', `Bearer ${tokenFor({ tenantId: 2 })}`);
    expect(res.status).toBe(404);
    expect(prisma.landingPageAnalytics.findMany).not.toHaveBeenCalled();
  });
});

// ─── PUBLIC GET /:slug ────────────────────────────────────────────────

describe('GET /p/:slug (public render, no auth)', () => {
  test('happy path WITHOUT auth: PUBLISHED page renders HTML, visits incremented, VISIT event logged', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Live Page',
      content: '[]', tenantId: 1,
    });
    prisma.landingPage.update.mockResolvedValue({ id: 50, visits: 1 });
    const res = await request(makeApp()).get('/p/live-page');
    // NO Authorization header — public route must succeed.
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    // Increment + analytics insert both fired.
    expect(prisma.landingPage.update).toHaveBeenCalledWith({
      where: { id: 50 },
      data: { visits: { increment: 1 } },
    });
    expect(prisma.landingPageAnalytics.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          landingPageId: 50,
          eventType: 'VISIT',
          tenantId: 1,
        }),
      }),
    );
  });

  test('DRAFT (non-PUBLISHED) page → 302 redirect to /trips, NO visit recorded', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'draft-page', status: 'DRAFT', content: '[]', tenantId: 1,
    });
    const res = await request(makeApp()).get('/p/draft-page');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/trips');
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
    expect(prisma.landingPageAnalytics.create).not.toHaveBeenCalled();
  });

  test('unknown slug → 404', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp()).get('/p/missing-slug');
    expect(res.status).toBe(404);
    expect(prisma.landingPage.update).not.toHaveBeenCalled();
  });
});

// ─── PUBLIC POST /:slug/submit ────────────────────────────────────────

describe('POST /p/:slug/submit (public submission, no auth)', () => {
  test('happy path WITHOUT auth: upserts contact, creates deal, increments submissions, returns success envelope', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Live Page',
      content: '[]', tenantId: 1,
    });
    prisma.contact.create.mockResolvedValue({ id: 999, email: 'asha@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/live-page/submit')
      .send({ email: 'asha@example.com', name: 'Asha Iyer', phone: '+919876543210', company: 'Acme Inc' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true });
    expect(res.body.message).toMatch(/thank you/i);

    // Contact upsert uses the composite email_tenantId unique key (per the
    // route's explicit fix-note about Contact's @@unique([email, tenantId])).
    expect(prisma.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'asha@example.com',
          tenantId: 1,
        }),
      }),
    );
    // Deal created with stage="lead" and the page's tenantId (not body).
    expect(prisma.deal.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stage: 'lead',
          contactId: 999,
          tenantId: 1,
        }),
      }),
    );
    // submissions incremented + FORM_SUBMIT event logged.
    expect(prisma.landingPage.update).toHaveBeenCalledWith({
      where: { id: 50 },
      data: { submissions: { increment: 1 } },
    });
    expect(prisma.landingPageAnalytics.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'FORM_SUBMIT',
          tenantId: 1,
        }),
      }),
    );
  });

  test('generic landing-page lead uses canonical web-form source + preserves page attribution', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Live Page',
      content: '[]', tenantId: 1,
    });
    prisma.contact.create.mockResolvedValue({ id: 999, email: 'asha@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/live-page/submit')
      .send({ email: 'asha@example.com', name: 'Asha Iyer', phone: '+919876543210' });

    expect(res.status).toBe(200);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(createArgs.source).toBe('inbound:webform');
    expect(createArgs.firstTouchSource).toBe('Landing Page: Live Page');
  });

  test('trip-linked landing-page registration uses tmc_registration source', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 51, slug: 'australia-2026', status: 'PUBLISHED', title: 'Australia 7-Day Tour',
      content: '[]', templateType: 'travel_destination',
      tenantId: 1, tripId: 7,
    });
    prisma.contact.create.mockResolvedValue({ id: 500, email: 'parent@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 51, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/australia-2026/submit')
      .send({
        fields: {
          student_name: 'Aarav Iyer',
          name: 'Ravi Iyer',
          email: 'parent@example.com',
          phone: '+919876543210',
        },
      });

    expect(res.status).toBe(200);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(createArgs.source).toBe('tmc_registration');
    expect(createArgs.firstTouchSource).toBe('Landing Page: Australia 7-Day Tour');
  });

  test('brochure request uses brochure_request source so it maps to the Web channel', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: JSON.stringify({ register: { mode: 'registration-draft', steps: [{ id: 'student' }] } }),
      templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100, subBrand: 'tmc',
    });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        brochureRequest: true,
        parentName: 'Rohan Iyer',
        email: 'rohan@example.com',
        phone: '+919876543210',
      });

    expect(res.status).toBe(200);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(createArgs.source).toBe('brochure_request');
    expect(createArgs.firstTouchSource).toBe('Landing Page: Bali Trip');
  });

  test('trip-linked student registration in lead mode also creates a TripParticipant', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 51, slug: 'australia-2026', status: 'PUBLISHED', title: 'Australia 7-Day Tour',
      content: '[]', templateType: 'travel_destination',
      tenantId: 1, tripId: 7,
    });
    prisma.contact.create.mockResolvedValue({ id: 500, email: 'parent@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 51, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/australia-2026/submit')
      .send({
        fields: {
          student_name: 'Aarav Iyer',
          student_grade: '8th Grade',
          student_school: 'DPS North',
          name: 'Ravi Iyer',
          email: 'parent@example.com',
          phone: '+919876543210',
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(prisma.deal.create).toHaveBeenCalled();
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();

    expect(prisma.tripParticipant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tripId: 7,
          fullName: 'Aarav Iyer',
          OR: [
            { parentEmail: 'parent@example.com' },
            { parentPhone: '+919876543210' },
          ],
        }),
        orderBy: { id: 'desc' },
      }),
    );
    expect(prisma.tripParticipant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tripId: 7,
          fullName: 'Aarav Iyer',
          parentName: 'Ravi Iyer',
          parentEmail: 'parent@example.com',
          parentPhone: '+919876543210',
          medicalNotes: 'Grade: 8th Grade\nSchool: DPS North',
          applicationStatus: 'pending',
        }),
      }),
    );
  });

  test('trip-linked registration without explicit student_name still enrols a participant from the contact name', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 51, slug: 'australia-2026', status: 'PUBLISHED', title: 'Australia 7-Day Tour',
      content: JSON.stringify([{ type: 'registrationForm', props: { audience: 'School students' } }]),
      templateType: 'travel_destination',
      tenantId: 1, tripId: 7, subBrand: 'tmc',
    });
    prisma.contact.create.mockResolvedValue({ id: 501, email: 'mrinal@demo.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 51, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/australia-2026/submit')
      .send({
        audience: 'School students',
        name: 'Mrinal',
        email: 'mrinal@demo.com',
        phone: '+919876543210',
        school: 'DPS North',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(prisma.tripParticipant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tripId: 7,
          fullName: 'Mrinal',
          parentName: null,
          parentEmail: 'mrinal@demo.com',
          parentPhone: '+919876543210',
          medicalNotes: 'School: DPS North',
          applicationStatus: 'pending',
        }),
      }),
    );
  });

  test('wellness-style public registration stores first/last name and service interest on the lead contact', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 52,
      slug: 'blood-donation-bangalore-enhance-wellness',
      status: 'PUBLISHED',
      title: 'Enhance Wellness Blood Donation Drive',
      content: JSON.stringify([{ type: 'form', props: {} }]),
      tenantId: 2,
      templateType: 'generic-site:wellness-registration-v1',
    });
    prisma.contact.create.mockResolvedValue({ id: 1200, email: 'asha@example.com', tenantId: 2 });
    prisma.landingPage.update.mockResolvedValue({ id: 52, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/blood-donation-bangalore-enhance-wellness/submit')
      .send({
        first_name: 'Asha',
        last_name: 'Donor',
        email: 'asha@example.com',
        phone: '+919876543210',
        service_interest: 'Event Registration',
        message: 'I can donate in the morning.',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(createArgs).toMatchObject({
      name: 'Asha Donor',
      email: 'asha@example.com',
      phone: '+919876543210',
      status: 'Lead',
      source: 'inbound:webform',
      firstTouchSource: 'Landing Page: Enhance Wellness Blood Donation Drive',
      treatmentOfInterest: 'Event Registration',
      tenantId: 2,
    });
  });
  test('unknown slug → 404 (no contact/deal/analytics writes)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/p/missing/submit')
      .send({ email: 'asha@example.com', name: 'Asha' });
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/i);
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.deal.create).not.toHaveBeenCalled();
    expect(prisma.landingPageAnalytics.create).not.toHaveBeenCalled();
  });

  test('submission without an email synthesises a placeholder address (anonymous tracking)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Live Page',
      content: '[]', tenantId: 1,
    });
    prisma.contact.create.mockResolvedValue({ id: 1001, tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/live-page/submit')
      .send({ name: 'Anon User' }); // no email
    expect(res.status).toBe(200);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    // Synthesised placeholder: "lp-<slug>-<ts>@anonymous.local".
    expect(createArgs.email).toMatch(/^lp-live-page-\d+@anonymous\.local$/);
  });

  test('re-registration after contact deletion purges the tombstone before upsert', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Live Page',
      content: '[]', tenantId: 1,
    });
    prisma.contact.findFirst.mockResolvedValueOnce({ id: 9988, deletedAt: new Date() });
    prisma.contact.create.mockResolvedValue({ id: 999, email: 'returning@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/live-page/submit')
      .send({ email: 'returning@example.com', name: 'Returning User' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(hardDeleteContactMock).toHaveBeenCalledWith(expect.anything(), 9988);
    // A fresh create no longer restores the old tombstone.
    expect(createArgs).toMatchObject({
      source: 'inbound:webform',
    });
    expect(createArgs).not.toHaveProperty('deletedAt');
    expect(prisma.deal.create).toHaveBeenCalled();
  });
});

describe('POST /p/:slug/payment-order + payment submit', () => {
  test.each(['PAYMENT_PENDING', 'CONVERTED'])('resumes a persisted pending link for a %s draft without creating a new link', async (status) => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({ id: 700, tenantId: 1, tripId: 7,
      landingPageId: 51, status, draftToken: 'draft-payment-1', convertedToParticipantId: status === 'CONVERTED' ? 77 : null,
      draftTokenExpiresAt: new Date(Date.now() + 3600000) });
    prisma.payment.findMany.mockResolvedValue([{
      id: 901, status: 'PENDING', gatewayId: 'plink_existing',
      metadata: JSON.stringify({ kind: 'landing-page-registration', tripId: 7, pageId: 51,
        draftToken: 'draft-payment-1', paymentMode: 'complete', installmentIndexes: [0, 1],
        amountPaise: 950000, currency: 'INR' }),
    }]);
    paymentLinksFetchMock.mockResolvedValue({ id: 'plink_existing', status: 'created',
      amount: 950000, currency: 'INR', short_url: 'https://rzp.io/i/existing',
      expire_by: Math.floor(Date.now() / 1000) + 3600 });
    const res = await request(makeApp()).post('/p/australia-2026/payment-order')
      .send({ mode: 'complete', draftToken: 'draft-payment-1' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ resumed: true, paymentUrl: 'https://rzp.io/i/existing', amount: 950000 });
    expect(paymentLinksCreateMock).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.pendingTripRegistration.updateMany).not.toHaveBeenCalled();
  });

  test.each([new Date(0), null, 'invalid-date'])('rejects expired or invalid balance credentials: %s', async (draftTokenExpiresAt) => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({ tenantId: 1, tripId: 7,
      landingPageId: 51, draftToken: 'expired-token', draftTokenExpiresAt });
    const res = await request(makeApp()).get('/p/australia-2026/payment-balance')
      .query({ draftToken: 'expired-token' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('DRAFT_EXPIRED');
    expect(prisma.tripInstalmentPayment.findMany).not.toHaveBeenCalled();
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
  });

  test('opens the next installment for a converted participant and keeps registration converted', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({ id: 700, tenantId: 1, tripId: 7,
      landingPageId: 51, status: 'CONVERTED', convertedToParticipantId: 77,
      draftToken: 'converted-draft', draftTokenExpiresAt: new Date(Date.now() + 3600000),
      studentName: 'Student Iyer', parentEmail: 'parent@example.com', parentName: 'Ravi Iyer' });
    prisma.tripInstalmentPayment.findMany.mockResolvedValue([
      { instalmentIndex: 0, amount: 5000, paidAmount: 5000, status: 'paid' },
      { instalmentIndex: 1, amount: 4500, paidAmount: 0, status: 'pending' },
    ]);
    prisma.payment.create.mockResolvedValue({ id: 902 });

    const res = await request(makeApp()).post('/p/australia-2026/payment-order')
      .send({ mode: 'installment', installmentIndex: 1, draftToken: 'converted-draft' });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ paymentId: 902, paymentUrl: 'https://rzp.io/i/test', amount: 450000 });
    expect(prisma.pendingTripRegistration.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 700, status: 'CONVERTED' }),
      data: { status: 'PAYMENT_PENDING' },
    }));
    expect(prisma.pendingTripRegistration.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 700, status: 'PAYMENT_PENDING', convertedToParticipantId: 77 }),
      data: { status: 'CONVERTED' },
    }));
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
  });

  test.each(['open', 'expired', 'cancelled', 'wrong-selection', 'other-draft', 'missing'])('pending draft recovery: %s', async (scenario) => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({ id: 700, tenantId: 1, tripId: 7,
      landingPageId: 51, status: 'PAYMENT_PENDING', draftToken: 'draft-payment-1' });
    prisma.pendingTripRegistration.updateMany.mockResolvedValue({ count: 0 });
    const metadata = { kind: 'landing-page-registration', draftToken: scenario === 'other-draft' ? 'another-token' : 'draft-payment-1',
      pageId: 51, tripId: 7, paymentMode: scenario === 'wrong-selection' ? 'installment' : 'complete',
      amountPaise: 950000, currency: 'INR', installmentIndexes: [0, 1] };
    prisma.payment.findMany.mockResolvedValueOnce([]).mockResolvedValue(scenario === 'missing' ? [] : [
      { id: 901, gatewayId: 'plink_existing', metadata: JSON.stringify(metadata) },
    ]);
    paymentLinksFetchMock.mockResolvedValue({ id: 'plink_existing', short_url: 'https://rzp.io/i/existing',
      status: scenario === 'cancelled' ? 'cancelled' : 'created', amount: 950000, currency: 'INR',
      expire_by: Math.floor(Date.now() / 1000) + (scenario === 'expired' ? -60 : 3600) });
    const res = await request(makeApp()).post('/p/australia-2026/payment-order')
      .send({ mode: 'complete', draftToken: 'draft-payment-1', installmentIndex: 1 });
    expect(res.status).toBe(scenario === 'open' ? 200 : 409);
    if (scenario === 'open') expect(res.body).toMatchObject({ resumed: true, paymentUrl: 'https://rzp.io/i/existing' });
    else expect(res.body.code).toBe('PAYMENT_IN_PROGRESS');
    expect(paymentLinksCreateMock).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({
      id: 700,
      tenantId: 1,
      tripId: 7,
      landingPageId: 51,
      status: 'DRAFT',
      draftToken: 'draft-payment-1',
      parentName: 'Ravi Iyer',
      draftTokenExpiresAt: new Date(Date.now() + 3600000),
      parentEmail: 'parent@example.com',
      parentPhone: '+919876543210',
      studentName: 'Student Iyer',
    });
  });
  test('payment-order does not require passport or document validation', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.payment.create.mockResolvedValue({ id: 902 });

    const res = await request(makeApp())
      .post('/p/australia-2026/payment-order')
      .send({
        mode: 'installment',
        draftToken: 'draft-payment-1',
        fields: {
          name: 'Ravi Iyer',
          email: 'parent@example.com',
          phone: '+919876543210',
          passport_status: 'Applied / in process',
        },
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ paymentId: 902, paymentUrl: 'https://rzp.io/i/test' });
    expect(getTenantRazorpayClientMock).toHaveBeenCalledWith(1);
  });

  test('payment-order creates a Razorpay order for the selected complete payment flow', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.payment.create.mockResolvedValue({ id: 901 });
    paymentLinksCreateMock.mockResolvedValue({ id: 'plink_complete_1', short_url: 'https://rzp.io/i/complete', currency: 'INR' });

    const res = await request(makeApp())
      .post('/p/australia-2026/payment-order')
      .send({
        mode: 'complete',
        draftToken: 'draft-payment-1',
        installmentIndex: 1,
        fields: {
          name: 'Ravi Iyer',
          email: 'parent@example.com',
          phone: '+919876543210',
          passport_status: 'Valid for 6+ months',
        },
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      paymentId: 901,
      orderId: 'plink_complete_1',
      paymentUrl: 'https://rzp.io/i/complete',
      amount: 950000,
      amountMajor: 9500,
      paymentMode: 'complete',
      installmentIndex: 1,
      installmentIndexes: [0, 1],
      paymentTitle: 'Complete payment',
      buttonLabel: 'Complete payment',
      prefill: {
        name: 'Ravi Iyer',
        email: 'parent@example.com',
        contact: '+919876543210',
      },
    });
    expect(getTenantRazorpayClientMock).toHaveBeenCalledWith(1);
    expect(paymentLinksCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 950000,
        currency: 'INR',
        accept_partial: false,
        notes: expect.objectContaining({
          kind: 'landing-page-registration',
          pageId: '51',
          tripId: '7',
          paymentMode: 'complete',
          installmentIndex: '1',
          installmentIndexes: '[0,1]',
        }),
      }),
    );
    const paymentCreateArgs = prisma.payment.create.mock.calls[0][0];
    expect(paymentCreateArgs.data).toMatchObject({
      tenantId: 1,
      gateway: 'razorpay',
      gatewayId: 'plink_complete_1',
      amount: 9500,
      currency: 'INR',
      status: 'PENDING',
    });
    expect(JSON.parse(paymentCreateArgs.data.metadata)).toMatchObject({
      kind: 'landing-page-registration',
      pageId: 51,
      tripId: 7,
      paymentMode: 'complete',
      installmentIndexes: [0, 1],
      amountMajor: 9500,
      amountPaise: 950000,
      orderId: 'plink_complete_1',
      parentEmail: 'parent@example.com',
      parentPhone: '+919876543210',
      registration: expect.objectContaining({
        parentEmail: 'parent@example.com',
        parentPhone: '+919876543210',
      }),
    });
  });

  test('payment-order rejects a second request for an already-paid installment', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.payment.findMany.mockResolvedValue([{
      id: 903,
      status: 'SUCCESS',
      amount: 4500,
      gatewayId: 'plink_installment_1',
      metadata: JSON.stringify({
        kind: 'landing-page-registration',
        pageId: 51,
        tripId: 7,
        paymentMode: 'installment',
        installmentIndex: 1,
        installmentIndexes: [1],
        draftToken: 'draft-paid-1',
      }),
    }]);

    const res = await request(makeApp())
      .post('/p/australia-2026/payment-order')
      .send({
        mode: 'installment',
        installmentIndex: 1,
        draftToken: 'draft-paid-1',
        fields: { passport_status: 'Valid for 6+ months' },
      });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'ALREADY_PAID',
      error: expect.stringMatching(/already paid/i),
      installmentIndex: 1,
    });
    expect(paymentLinksCreateMock).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  test('a new draft cannot repay an installment already paid by the same participant', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.tripParticipant.findFirst.mockResolvedValue({ id: 77 });
    prisma.tripInstalmentPayment.findMany.mockResolvedValue([
      { instalmentIndex: 0, amount: 5000, paidAmount: 5000, status: 'paid' },
      { instalmentIndex: 1, amount: 4500, paidAmount: 0, status: 'pending' },
    ]);

    const res = await request(makeApp()).post('/p/australia-2026/payment-order')
      .send({ mode: 'installment', installmentIndex: 0, draftToken: 'draft-payment-1' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_PAID');
    expect(paymentLinksCreateMock).not.toHaveBeenCalled();
  });

  test('a confirmed payment from another draft blocks repayment before ledger reconciliation', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.payment.findMany.mockResolvedValue([{
      id: 905, gatewayId: 'plink_paid_elsewhere', status: 'SUCCESS', amount: 5000,
      metadata: JSON.stringify({ kind: 'landing-page-registration', tripId: 7,
        studentName: 'Student Iyer', parentEmail: 'parent@example.com',
        installmentIndexes: [0], draftToken: 'earlier-draft' }),
    }]);

    const res = await request(makeApp()).post('/p/australia-2026/payment-order')
      .send({ mode: 'installment', installmentIndex: 0, draftToken: 'draft-payment-1' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_PAID');
    expect(paymentLinksCreateMock).not.toHaveBeenCalled();
  });

  test('payment status returns the confirmed link for the parent portal handoff', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({ id: 700, tenantId: 1, tripId: 7,
      landingPageId: 51, draftToken: 'draft-payment-1' });
    prisma.payment.findMany.mockResolvedValue([{
      id: 907, gatewayId: 'plink_confirmed_first', status: 'SUCCESS', amount: 5000,
      metadata: JSON.stringify({ kind: 'landing-page-registration', pageId: 51,
        tripId: 7, draftToken: 'draft-payment-1', installmentIndexes: [0] }),
    }]);

    const res = await request(makeApp()).get('/p/australia-2026/payment-status')
      .query({ draftToken: 'draft-payment-1' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ paid: true, paymentLinkId: 'plink_confirmed_first' });
  });

  test('first landing-page payment confirmation emits one payment receipt event', async () => {
    const pendingPayment = {
      id: 908,
      gatewayId: 'plink_first_payment',
      status: 'PENDING',
      amount: 5000,
      currency: 'INR',
      gateway: 'razorpay',
      metadata: JSON.stringify({
        kind: 'landing-page-registration',
        pageId: 51,
        tripId: 7,
        draftToken: 'draft-first-payment',
        parentEmail: 'asha@example.com',
        registration: { parentName: 'Asha Rao', parentEmail: 'asha@example.com' },
      }),
    };
    const confirmedPayment = { ...pendingPayment, status: 'SUCCESS', paidAt: new Date() };
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({
      id: 701, tenantId: 1, tripId: 7, landingPageId: 51, draftToken: 'draft-first-payment',
    });
    prisma.payment.findMany.mockResolvedValue([pendingPayment]);
    prisma.payment.update.mockResolvedValue(confirmedPayment);
    paymentLinksFetchMock.mockResolvedValue({ status: 'paid' });

    const firstCheck = await request(makeApp()).get('/p/australia-2026/payment-status')
      .query({ draftToken: 'draft-first-payment' });

    expect(firstCheck.status).toBe(200);
    expect(firstCheck.body).toMatchObject({ paid: true, paymentLinkId: 'plink_first_payment' });
    expect(emitEventMock).toHaveBeenCalledWith(
      'payment.collected',
      expect.objectContaining({ paymentId: 908, amount: 5000, currency: 'INR' }),
      1,
      null,
    );

    prisma.payment.findMany.mockResolvedValue([{ ...confirmedPayment }]);
    const repeatedCheck = await request(makeApp()).get('/p/australia-2026/payment-status')
      .query({ draftToken: 'draft-first-payment' });

    expect(repeatedCheck.status).toBe(200);
    expect(emitEventMock).toHaveBeenCalledTimes(1);
  });

  test('an open payment link from another draft blocks a duplicate checkout', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.payment.findMany.mockResolvedValue([{
      id: 906, gatewayId: 'plink_open_elsewhere', status: 'PENDING', amount: 5000,
      metadata: JSON.stringify({ kind: 'landing-page-registration', tripId: 7,
        studentName: 'Student Iyer', parentEmail: 'parent@example.com',
        installmentIndexes: [0], draftToken: 'earlier-draft' }),
    }]);
    paymentLinksFetchMock.mockResolvedValue({ status: 'created' });

    const res = await request(makeApp()).post('/p/australia-2026/payment-order')
      .send({ mode: 'installment', installmentIndex: 0, draftToken: 'draft-payment-1' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PAYMENT_IN_PROGRESS');
    expect(paymentLinksCreateMock).not.toHaveBeenCalled();
  });

  test('complete payment charges only the remaining balance and exposes it to the page', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.tripParticipant.findFirst.mockResolvedValue({ id: 77 });
    prisma.tripInstalmentPayment.findMany.mockResolvedValue([
      { instalmentIndex: 0, amount: 5000, paidAmount: 5000, status: 'paid' },
      { instalmentIndex: 1, amount: 4500, paidAmount: 1000, status: 'partial' },
    ]);
    prisma.payment.create.mockResolvedValue({ id: 904 });

    const balance = await request(makeApp()).get('/p/australia-2026/payment-balance')
      .query({ draftToken: 'draft-payment-1' });
    expect(balance.status).toBe(200);
    expect(balance.body).toMatchObject({ totalPaise: 950000, paidPaise: 600000, remainingPaise: 350000 });
    expect(balance.body.installments).toEqual([
      { index: 0, amountPaise: 500000, paidPaise: 500000, duePaise: 0 },
      { index: 1, amountPaise: 450000, paidPaise: 100000, duePaise: 350000 },
    ]);

    const res = await request(makeApp()).post('/p/australia-2026/payment-order')
      .send({ mode: 'complete', draftToken: 'draft-payment-1' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ amount: 350000, amountMajor: 3500, installmentIndexes: [1] });
    expect(paymentLinksCreateMock).toHaveBeenCalledWith(expect.objectContaining({ amount: 350000 }));
  });

  test('complete payment cannot create a link after every installment is paid', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.tripParticipant.findFirst.mockResolvedValue({ id: 77 });
    prisma.tripInstalmentPayment.findMany.mockResolvedValue([
      { instalmentIndex: 0, amount: 5000, paidAmount: 5000, status: 'paid' },
      { instalmentIndex: 1, amount: 4500, paidAmount: 4500, status: 'paid' },
    ]);

    const res = await request(makeApp()).post('/p/australia-2026/payment-order')
      .send({ mode: 'complete', draftToken: 'draft-payment-1' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_PAID');
    expect(paymentLinksCreateMock).not.toHaveBeenCalled();
  });

  test('duplicate successful payment links count as credit against the entire trip', async () => {
    const page = wanderluxPaymentPage({ content: JSON.stringify({ investment: {
      payment: { enabled: true, currency: 'INR' },
      installments: [{ amount: '10000' }, { amount: '10000' }, { amount: '5000' }],
    } }) });
    prisma.landingPage.findFirst.mockResolvedValue(page);
    prisma.tripParticipant.findFirst.mockResolvedValue({ id: 77 });
    prisma.tripInstalmentPayment.findMany.mockResolvedValue([
      { instalmentIndex: 0, amount: 10000, paidAmount: 10000, status: 'paid' },
      { instalmentIndex: 1, amount: 10000, paidAmount: 0, status: 'pending' },
      { instalmentIndex: 2, amount: 5000, paidAmount: 0, status: 'pending' },
    ]);
    prisma.payment.findMany.mockResolvedValue([8, 9, 11].map((id) => ({
      id, gatewayId: `plink_${id}`, status: 'SUCCESS', amount: 10000,
      metadata: JSON.stringify({ kind: 'landing-page-registration', tripId: 7,
        participantId: 77, installmentIndexes: [0], draftToken: `other-draft-${id}` }),
    })));

    const balance = await request(makeApp()).get('/p/australia-2026/payment-balance')
      .query({ draftToken: 'draft-payment-1' });
    expect(balance.status).toBe(200);
    expect(balance.body).toMatchObject({ totalPaise: 2500000, paidPaise: 2500000,
      remainingPaise: 0, overpaidPaise: 500000 });

    const res = await request(makeApp()).post('/p/australia-2026/payment-order')
      .send({ mode: 'complete', draftToken: 'draft-payment-1' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_PAID');
    expect(paymentLinksCreateMock).not.toHaveBeenCalled();
  });

  test('payment-order atomically rejects a concurrent request before creating a provider link', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.pendingTripRegistration.updateMany.mockResolvedValueOnce({ count: 0 });

    const res = await request(makeApp())
      .post('/p/australia-2026/payment-order')
      .send({
        mode: 'installment',
        installmentIndex: 0,
        draftToken: 'draft-payment-1',
      });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'PAYMENT_IN_PROGRESS' });
    expect(paymentLinksCreateMock).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });

  test('payment submit verifies Razorpay, creates the participant, and marks the payment complete', async () => {
    const paymentPage = wanderluxPaymentPage();
    prisma.landingPage.findFirst.mockResolvedValue(paymentPage);
    prisma.payment.findFirst.mockResolvedValue({
      id: 902,
      tenantId: 1,
      status: 'PENDING',
      amount: 4500,
      gatewayId: 'order_installment_1',
      metadata: JSON.stringify({
        kind: 'landing-page-registration',
        pageId: 51,
        pageSlug: 'australia-2026',
        pageTitle: 'Australia 7-Day Tour',
        tripId: 7,
        tenantId: 1,
        paymentMode: 'installment',
        installmentIndex: 1,
        installmentIndexes: [1],
        amountMajor: 4500,
        amountPaise: 450000,
        currency: 'INR',
        receipt: 'lp_51_installment_1_123456',
        orderId: 'order_installment_1',
        paymentTitle: 'Booking Fee',
      }),
    });
    applyLandingPagePaymentToTripMock.mockResolvedValue({
      tripId: 7,
      participantId: 1,
      paidMajor: 4500,
      allocations: [{ id: 4001, instalmentIndex: 1, amountMajor: 4500, paidMajor: 4500, appliedMajor: 4500, status: 'paid' }],
      mode: 'installment',
      installmentIndex: 1,
    });

    const paymentId = 'pay_installment_1';
    const orderId = 'order_installment_1';
    const signature = crypto
      .createHmac('sha256', KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const res = await request(makeApp())
      .post('/p/australia-2026/submit')
      .send({
        fields: {
          student_name: 'Aarav Iyer',
          name: 'Ravi Iyer',
          email: 'parent@example.com',
          phone: '+919876543210',
        },
        payment: {
          paymentId: '902',
          orderId,
          razorpay_order_id: orderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: signature,
          mode: 'installment',
          installmentIndex: 1,
        },
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true });
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
    expect(prisma.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'parent@example.com',
          tenantId: 1,
        }),
      }),
    );
    expect(prisma.tripParticipant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tripId: 7,
          fullName: 'Aarav Iyer',
          parentName: 'Ravi Iyer',
          parentEmail: 'parent@example.com',
          parentPhone: '+919876543210',
          applicationStatus: 'pending',
        }),
      }),
    );
    expect(applyLandingPagePaymentToTripMock).toHaveBeenCalledWith(
      expect.objectContaining({
        db: prisma,
        tripId: 7,
        participantId: 1,
        amountMajor: 4500,
        mode: 'installment',
        installmentIndex: 1,
        capturedAt: expect.any(Date),
      }),
    );
    expect(prisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 902 },
        data: expect.objectContaining({
          status: 'SUCCESS',
          paidAt: expect.any(Date),
        }),
      }),
    );
    const paymentUpdateArgs = prisma.payment.update.mock.calls[0][0];
    expect(JSON.parse(paymentUpdateArgs.data.metadata)).toMatchObject({
      landingPageRegistrationCompleted: true,
      participantId: 1,
      contactId: 1,
      paymentMode: 'installment',
      installmentIndex: 1,
      amountMajor: 4500,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
    });
    expect(prisma.landingPage.update).toHaveBeenCalledWith({
      where: { id: 51 },
      data: { submissions: { increment: 1 } },
    });
  });
});

describe('POST /p/:slug/registration-draft', () => {
  test('reuses a converted registration token for its next installment', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({ id: 700, tenantId: 1, tripId: 7,
      landingPageId: 51, status: 'CONVERTED', convertedToParticipantId: 77,
      studentName: 'Student Iyer', parentEmail: 'parent@example.com',
      draftToken: 'converted-draft', draftTokenExpiresAt: new Date(Date.now() + 3600000) });

    const res = await request(makeApp()).post('/p/australia-2026/registration-draft')
      .send({ draftToken: 'converted-draft', fields: { student_name: 'Student Iyer', email: 'parent@example.com' } });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ draftToken: 'converted-draft', draftId: 700 });
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
    expect(prisma.tripParticipant.findFirst).not.toHaveBeenCalled();
  });

  test('sends an existing trip participant to their portal without creating another draft', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.tripParticipant.findFirst.mockResolvedValue({ id: 77, parentEmail: 'parent@example.com' });
    prisma.contact.findFirst.mockResolvedValue({ portalRole: 'CUSTOMER', subBrand: 'tmc', portalPasswordHash: 'hash' });

    const res = await request(makeApp()).post('/p/australia-2026/registration-draft')
      .send({ fields: { student_name: 'Student Iyer', name: 'Ravi Iyer',
        email: 'parent@example.com', phone: '+919876543210' } });

    expect(res.status).toBe(200);
    expect(res.body.redirect).toMatchObject({ type: 'existing-participant',
      url: expect.stringContaining('/travel/portal') });
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
  });

  test('uses the dedicated TMC portal for an existing parent account', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.tripParticipant.findFirst.mockResolvedValue({ id: 77, parentEmail: 'parent@example.com' });
    prisma.contact.findFirst.mockResolvedValue({ portalRole: 'PARENT', subBrand: 'tmc', portalPasswordHash: 'hash' });

    const res = await request(makeApp()).post('/p/australia-2026/registration-draft')
      .send({ fields: { student_name: 'Student Iyer', email: 'parent@example.com' } });

    expect(res.status).toBe(200);
    expect(res.body.redirect.url).toContain('/tmc/parent-portal');
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
  });

  test('sends a paid participant parent without portal credentials to TMC account setup', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage({ subBrand: 'tmc' }));
    prisma.tripParticipant.findFirst.mockResolvedValue({ id: 77, parentEmail: 'deepak@replyloop.com' });
    prisma.contact.findFirst.mockResolvedValue({ portalRole: 'CUSTOMER', subBrand: 'tmc', portalPasswordHash: null });
    prisma.tmcTrip.findFirst.mockResolvedValue({
      teacherContactId: null,
      teacherAssignments: [{ teacherContactId: 101 }],
    });

    const res = await request(makeApp()).post('/p/australia-2026/registration-draft')
      .send({ fields: { student_name: 'Deepu', email: 'deepak@replyloop.com' } });

    expect(res.status).toBe(200);
    expect(res.body.redirect).toMatchObject({ type: 'customer-registration',
      url: expect.stringContaining('/tmc/register/parent?token=') });
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
  });

  test('rejects an edit when payment claimed the draft after it was read', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(wanderluxPaymentPage());
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({ id: 702, tenantId: 1, tripId: 7,
      landingPageId: 51, status: 'DRAFT', draftToken: 'race-token',
      draftTokenExpiresAt: new Date(Date.now() + 3600000) });
    prisma.pendingTripRegistration.updateMany.mockResolvedValue({ count: 0 });
    const res = await request(makeApp()).post('/p/australia-2026/registration-draft')
      .send({ draftToken: 'race-token', fields: { name: 'Changed' } });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DRAFT_CHANGED');
    expect(prisma.pendingTripRegistration.update).not.toHaveBeenCalled();
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
  });
  test('creates a payment draft from the registration wizard field names', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 51,
      slug: 'australia-2026',
      status: 'PUBLISHED',
      tenantId: 1,
      tripId: 7,
    });
    prisma.pendingTripRegistration.create.mockResolvedValue({ id: 701, draftToken: 'new-draft-token' });

    const res = await request(makeApp())
      .post('/p/australia-2026/registration-draft')
      .send({
        fields: {
          student_name: 'Student Iyer',
          student_grade: '8th Grade',
          student_school: 'DPS North',
          name: 'Ravi Iyer',
          email: 'Parent@Example.com',
          phone: '+919876543210',
        },
    });

    expect(res.status).toBe(201);
    expect(res.body.draftId).toBe(701);
    expect(res.body.draftToken).toMatch(/^[0-9a-f]{48}$/);
    expect(prisma.pendingTripRegistration.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 1,
        tripId: 7,
        landingPageId: 51,
        studentName: 'Student Iyer',
        studentSchool: 'DPS North',
        studentClass: '8th Grade',
        parentName: 'Ravi Iyer',
        parentEmail: 'parent@example.com',
        parentPhone: '+919876543210',
        status: 'DRAFT',
      }),
    });
    expect(res.body.draftToken).toBe(prisma.pendingTripRegistration.create.mock.calls[0][0].data.draftToken);
  });

  test('updates an unfinished draft when the browser resumes with its token', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 51,
      slug: 'australia-2026',
      status: 'PUBLISHED',
      tenantId: 1,
      tripId: 7,
    });
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({
      id: 702,
      tenantId: 1,
      tripId: 7,
      landingPageId: 51,
      status: 'DRAFT',
      draftToken: 'resume-draft-token',
      draftTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    prisma.pendingTripRegistration.update.mockResolvedValue({ id: 702 });

    const res = await request(makeApp())
      .post('/p/australia-2026/registration-draft')
      .send({
        draftToken: 'resume-draft-token',
        fields: { name: 'Updated Parent', email: 'updated@example.com', phone: '+919876543211' },
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ draftToken: 'resume-draft-token', draftId: 702 });
    expect(prisma.pendingTripRegistration.updateMany).toHaveBeenCalledWith({
      where: { id: 702, tenantId: 1, tripId: 7, landingPageId: 51, status: 'DRAFT', draftTokenExpiresAt: { gt: expect.any(Date) } },
      data: expect.objectContaining({
        parentName: 'Updated Parent',
        parentEmail: 'updated@example.com',
        parentPhone: '+919876543211',
      }),
    });
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
  });

  test('keeps a payment-pending token so the payment route can reject duplicate charges', async () => {
    prisma.pendingTripRegistration.update.mockReset().mockResolvedValue({ id: 703 });
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 51,
      slug: 'australia-2026',
      status: 'PUBLISHED',
      tenantId: 1,
      tripId: 7,
    });
    prisma.pendingTripRegistration.findUnique.mockResolvedValue({
      id: 703,
      tenantId: 1,
      tripId: 7,
      landingPageId: 51,
      status: 'PAYMENT_PENDING',
      draftToken: 'payment-pending-token',
      draftTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    const res = await request(makeApp())
      .post('/p/australia-2026/registration-draft')
      .send({
        draftToken: 'payment-pending-token',
        fields: { name: 'Changed Parent', email: 'changed@example.com', phone: '+919876543212' },
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ draftToken: 'payment-pending-token', draftId: 703 });
    expect(prisma.pendingTripRegistration.update).not.toHaveBeenCalled();
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
  });
});

// ─── PUBLIC POST /:slug/submit — Phase 3 hybrid registration-draft branch ─

describe('POST /p/:slug/submit (registration-draft branch — trip-linked + mode)', () => {
  // Minimal Wanderlux templatePayload that triggers the registration-draft
  // path via page.content.register.mode === 'registration-draft'. Generic
  // block-array pages can also trigger via formProps.mode (covered below).
  const wanderluxContent = JSON.stringify({
    register: { mode: 'registration-draft', steps: [{ id: 'student' }] },
  });

  test('an already registered student opens the parent portal without another registration', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({ id: 50, slug: 'trip-bali2026',
      status: 'PUBLISHED', title: 'Bali Trip', content: wanderluxContent,
      templateType: 'wanderlux-v1', tenantId: 1, tripId: 100, subBrand: 'tmc' });
    prisma.tripParticipant.findFirst.mockResolvedValue({ id: 77, parentEmail: 'rohan@example.com' });
    prisma.contact.findFirst.mockResolvedValue({ portalRole: 'CUSTOMER', subBrand: 'tmc', portalPasswordHash: 'hash' });

    const res = await request(makeApp()).post('/p/trip-bali2026/submit')
      .send({ student: { name: 'Aarav Iyer' },
        parent: { name: 'Rohan Iyer', email: 'rohan@example.com', phone: '+919876543210' } });

    expect(res.status).toBe(200);
    expect(res.body.redirect).toMatchObject({ type: 'existing-participant',
      url: expect.stringContaining('/travel/portal') });
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
    expect(prisma.deal.create).not.toHaveBeenCalled();
  });

  test('happy path: trip-linked Wanderlux page creates a portal-registration redirect', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: wanderluxContent, templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100, subBrand: 'tmc',
    });
    prisma.pendingTripRegistration.create.mockResolvedValue({
      id: 7001, tenantId: 1, tripId: 100, status: 'DRAFT', otpVerified: false,
      draftToken: 'aaaa1111bbbb2222cccc3333dddd4444',
    });
    prisma.tenant.findUnique.mockResolvedValue({ slug: 'travel-stall' });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });
    prisma.contact.create.mockResolvedValue({ id: 8001, tenantId: 1 });

    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        student: { name: 'Aarav Iyer', dob: '2010-04-12', school: 'DPS North' },
        parent: { name: 'Rohan Iyer', email: 'rohan@example.com', phone: '+919876543210' },
        passport: { number: 'M1234567', expiry: '2031-09-01', status: 'Valid for 6+ months' },
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      ok: true,
      draftId: 7001,
      redirect: { type: 'customer-registration', url: expect.stringContaining('/customer/register') },
    });
    expect(res.body.message).toContain('registration has been received');
    expect(prisma.tenant.findUnique).toHaveBeenCalled();

    // PendingTripRegistration row was created with the right shape
    expect(prisma.pendingTripRegistration.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 1,
        tripId: 100,
        landingPageId: 50,
        studentName: 'Aarav Iyer',
        studentSchool: 'DPS North',
        parentName: 'Rohan Iyer',
        parentEmail: 'rohan@example.com',
        parentPhone: '+919876543210',
        passportNumber: 'M1234567',
        subBrand: 'tmc',
        status: 'DRAFT',
        otpVerified: false,
      }),
    });
    // draftToken is 64 hex chars and TTL is ~72h ahead
    const created = prisma.pendingTripRegistration.create.mock.calls[0][0].data;
    expect(created.draftToken).toMatch(/^[0-9a-f]{64}$/);
    const ttlHours = (created.draftTokenExpiresAt.getTime() - Date.now()) / 3_600_000;
    expect(ttlHours).toBeGreaterThan(70);
    expect(ttlHours).toBeLessThan(73);

    // Contact + Deal are also created so the registration appears in leads
    // and travel-leads lists, not just the TMC trip participants tab.
    expect(prisma.contact.create).toHaveBeenCalled();
    const draftContactCreate = prisma.contact.create.mock.calls[0][0].data;
    expect(draftContactCreate.source).toBe('tmc_registration');
    expect(draftContactCreate.firstTouchSource).toBe('Landing Page: Bali Trip');
    expect(prisma.deal.create).toHaveBeenCalled();

    // Analytics still recorded for funnel reporting
    expect(prisma.landingPage.update).toHaveBeenCalledWith({
      where: { id: 50 },
      data: { submissions: { increment: 1 } },
    });
    expect(prisma.landingPageAnalytics.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'FORM_SUBMIT',
          tenantId: 1,
        }),
      }),
    );
  });

  test('workflow dispatch failure does not leave the registration Contact without a Deal', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: wanderluxContent, templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100, subBrand: 'tmc',
    });
    prisma.pendingTripRegistration.create.mockResolvedValue({
      id: 7007, tenantId: 1, tripId: 100, status: 'DRAFT',
      draftToken: 'workflow-failure-token',
    });
    prisma.contact.create.mockResolvedValue({
      id: 8007, name: 'Rohan Iyer', email: 'rohan@example.com',
      phone: '+919876543210', status: 'Lead', source: 'tmc_registration', tenantId: 1,
    });
    emitEventMock.mockRejectedValueOnce(new Error('automation unavailable'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        student: { name: 'Aarav Iyer' },
        parent: { name: 'Rohan Iyer', email: 'rohan@example.com', phone: '+919876543210' },
      });

    expect(res.status).toBe(201);
    expect(emitEventMock).toHaveBeenCalledWith(
      'contact.created',
      expect.objectContaining({ contactId: 8007 }),
      1,
      undefined,
    );
    expect(prisma.deal.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ contactId: 8007, tenantId: 1 }),
    });
    expect(consoleError).toHaveBeenCalledWith(
      '[LandingPage] draft lead sync error:',
      'automation unavailable',
    );
    consoleError.mockRestore();
  });

  test('non-valid passport status still continues to the parent portal', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: wanderluxContent, templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100,
    });
    prisma.pendingTripRegistration.create.mockResolvedValue({
      id: 7010, status: 'DRAFT', draftToken: 'invalid-passport-token',
    });
    prisma.contact.create.mockResolvedValue({ id: 8010, tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        fields: { passport_status: 'Applied / in process' },
        student: { name: 'Aarav Iyer' },
        parent: { name: 'Rohan Iyer', email: 'rohan@example.com', phone: '+919876543210' },
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      ok: true,
      redirect: { type: 'customer-registration', url: expect.stringContaining('/customer/register') },
    });
  });

  test('redirects to customer portal for a trip-linked registration draft', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: wanderluxContent, templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100,
    });
    prisma.pendingTripRegistration.create.mockResolvedValue({
      id: 7002, status: 'DRAFT',
      draftToken: 'token',
    });
    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        student: { name: 'Priya Singh' },
        parent: { name: 'Anil Singh', email: 'anil@example.com', phone: '+919811112222' },
        passport: { status: 'Valid for 6+ months' },
      });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      ok: true,
      draftId: 7002,
      redirect: { type: 'customer-registration', url: expect.stringContaining('/customer/register') },
    });
    // Draft still created — onboarding continues through the parent portal.
    expect(prisma.pendingTripRegistration.create).toHaveBeenCalled();
  });

  test('missing required fields returns 400 MISSING_FIELDS, no draft created', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: wanderluxContent, templateType: 'wanderlux-v1', tenantId: 1, tripId: 100,
    });
    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        student: { name: 'Just a student' }, // parent missing entirely
      });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_FIELDS' });
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
  });

  test('accepts flat `fields` shape from Wanderlux dc-runtime (student_name / parent_phone / etc.)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: wanderluxContent, templateType: 'wanderlux-v1', tenantId: 1, tripId: 100,
    });
    prisma.pendingTripRegistration.create.mockResolvedValue({ id: 7005, draftToken: 't' });
    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        fields: {
          student_name: 'Meera Patel',
          student_school: 'St. Xaviers',
          parent_name: 'Kavita Patel',
          parent_email: 'kavita@example.com',
          parent_phone: '+919900112233',
          passport_number: 'N7654321',
          passport_status: 'Valid for 6+ months',
        },
      });
    expect(res.status).toBe(201);
    const created = prisma.pendingTripRegistration.create.mock.calls[0][0].data;
    expect(created).toMatchObject({
      studentName: 'Meera Patel',
      studentSchool: 'St. Xaviers',
      parentName: 'Kavita Patel',
      parentEmail: 'kavita@example.com',
      parentPhone: '+919900112233',
      passportNumber: 'N7654321',
    });
  });

  test('non-trip-linked page (tripId=null) does NOT take draft branch, falls through to lead-capture', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'plain-marketing', status: 'PUBLISHED', title: 'Plain Marketing',
      content: wanderluxContent, // mode is set, but...
      templateType: 'wanderlux-v1',
      tenantId: 1,
      tripId: null, // ...not trip-linked — falls back to lead-capture
    });
    prisma.contact.create.mockResolvedValue({ id: 998, tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/plain-marketing/submit')
      .send({ email: 'leads@example.com', name: 'Lead Person' });
    expect(res.status).toBe(200);
    expect(prisma.contact.create).toHaveBeenCalled();
    expect(prisma.deal.create).toHaveBeenCalled();
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
  });

  test('trip-linked page WITHOUT registration-draft mode falls through to lead-capture (back-compat)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-event-rsvp', status: 'PUBLISHED', title: 'Trip Event RSVP',
      content: '[{"type":"form","props":{"audience":"inquiry"}}]', // plain form block
      templateType: 'travel_destination',
      tenantId: 1, tripId: 100,
    });
    prisma.contact.create.mockResolvedValue({ id: 997, tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/trip-event-rsvp/submit')
      .send({ email: 'rsvp@example.com', name: 'Attendee', audience: 'inquiry' });
    expect(res.status).toBe(200);
    expect(prisma.contact.create).toHaveBeenCalled();
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
  });

  test('trip-linked Wanderlux page WITHOUT explicit register.mode defaults to lead mode and creates a TripParticipant', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      // Wanderlux templatePayload but no register.mode — should NOT default to draft
      content: JSON.stringify({ register: { steps: [{ id: 'student' }] } }),
      templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100,
    });
    prisma.contact.create.mockResolvedValue({ id: 997, email: 'parent@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        fields: {
          student_name: 'Ananya Rao',
          name: 'Ravi Rao',
          email: 'parent@example.com',
          phone: '+919876543210',
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    // Must NOT create a PendingTripRegistration — that would show as a draft row
    // with limited actions and would not be counted in the participant stat.
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
    // Must create a real TripParticipant so actions/counts stay in sync.
    expect(prisma.contact.create).toHaveBeenCalled();
    expect(prisma.deal.create).toHaveBeenCalled();
    expect(prisma.tripParticipant.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tripId: 100,
          fullName: 'Ananya Rao',
          parentName: 'Ravi Rao',
          parentEmail: 'parent@example.com',
          parentPhone: '+919876543210',
          applicationStatus: 'pending',
        }),
      }),
    );
  });

  test('explicit formProps.mode="registration-draft" on a generic block also triggers the draft branch', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'custom-trip', status: 'PUBLISHED', title: 'Custom Trip',
      // Generic block-array page with mode=registration-draft on the form block
      content: JSON.stringify([
        {
          type: 'registrationForm',
          props: {
            mode: 'registration-draft',
            audience: 'tmc',
          },
        },
      ]),
      templateType: 'travel_destination',
      tenantId: 1, tripId: 100,
    });
    prisma.pendingTripRegistration.create.mockResolvedValue({ id: 7006, draftToken: 't' });
    prisma.contact.create.mockResolvedValue({ id: 8002, tenantId: 1 });
    const res = await request(makeApp())
      .post('/p/custom-trip/submit')
      .send({
        audience: 'tmc',
        student: { name: 'Sara K' },
        parent: { name: 'Ravi K', email: 'ravi@example.com', phone: '+919555555555' },
      });
    expect(res.status).toBe(201);
    expect(prisma.pendingTripRegistration.create).toHaveBeenCalled();
    expect(prisma.contact.create).toHaveBeenCalled();
    expect(prisma.deal.create).toHaveBeenCalled();
    // Audience metadata flows through to the draft row
    expect(prisma.pendingTripRegistration.create.mock.calls[0][0].data.audience).toBe('tmc');
  });

  test('brochureRequest=true bypasses registration-draft and creates a lead instead', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: wanderluxContent, templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100, subBrand: 'tmc',
    });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        brochureRequest: true,
        parentName: 'Rohan Iyer',
        email: 'rohan@example.com',
        phone: '+919876543210',
      });

    expect(res.status).toBe(200);
    // Brochure requests should never create a PendingTripRegistration.
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
    // They should fall through to the lead-capture path.
    expect(prisma.contact.create).toHaveBeenCalled();
    expect(prisma.deal.create).toHaveBeenCalled();
  });

  test('type=brochure (Wanderlux payload) bypasses registration-draft and maps camelCase fields', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: wanderluxContent, templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100, subBrand: 'tmc',
    });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/p/trip-bali2026/submit')
      .send({
        type: 'brochure',
        fields: {
          parentName: 'Rohan Iyer',
          email: 'rohan@example.com',
          phone: '+919876543210',
          school: 'DPS North',
        },
      });

    expect(res.status).toBe(200);
    expect(prisma.pendingTripRegistration.create).not.toHaveBeenCalled();
    expect(prisma.contact.create).toHaveBeenCalled();
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(createArgs.name).toBe('Rohan Iyer');
    expect(createArgs.email).toBe('rohan@example.com');
    expect(createArgs.phone).toBe('+919876543210');
    expect(createArgs.company).toBe('DPS North');
    expect(createArgs.subBrand).toBe('tmc');
    expect(prisma.deal.create).toHaveBeenCalled();
  });
});

// ─── PUBLIC GET /:slug/track ──────────────────────────────────────────

describe('GET /p/:slug/track (public 1×1 pixel, no auth)', () => {
  test('happy path: returns 1×1 GIF with no-store cache; analytics event logged', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', tenantId: 1,
    });
    const res = await request(makeApp()).get('/p/live-page/track?event=VISIT');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/gif');
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(prisma.landingPageAnalytics.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          landingPageId: 50,
          eventType: 'VISIT',
          tenantId: 1,
        }),
      }),
    );
  });

  test('unknown slug still returns the GIF (silent) — no analytics insert', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp()).get('/p/missing/track');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/gif');
    expect(prisma.landingPageAnalytics.create).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────
// GET /?fields=summary — slim-shape opt-in (#920 slice 38)
// ─────────────────────────────────────────────────────────────────────────
//
// Mirrors the slim-shape contract pinned in slices 1-36. The default list
// path already excludes the heavy content @db.LongText + cssOverrides @db.Text
// + metaTitle/metaDescription columns (LandingPage schema's body JSON lives
// in `content`). When the caller passes ?fields=summary the route projects
// further down to only id + title + slug + status — exactly what a picker /
// dropdown / slug-collision-check UI needs. Anything other than the exact
// string "summary" is treated as default (analytics-bearing shape with
// visits + submissions + templateType + createdAt + updatedAt).
describe('GET /?fields=summary — slim-shape opt-in', () => {
  test('omitted ?fields returns analytics-bearing default shape (visits/submissions/templateType included)', async () => {
    prisma.landingPage.findMany.mockResolvedValue([
      {
        id: 1,
        title: 'Spring Sale',
        slug: 'spring-sale-abc',
        status: 'PUBLISHED',
        visits: 42,
        submissions: 7,
        templateType: 'lead_capture',
        createdAt: new Date('2026-04-01T00:00:00Z'),
        updatedAt: new Date('2026-04-10T00:00:00Z'),
      },
    ]);

    const res = await request(makeApp())
      .get('/api/landing-pages')
      .set('Authorization', `Bearer ${tokenFor()}`);

    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ visits: 42, submissions: 7, templateType: 'lead_capture' });
    const arg = prisma.landingPage.findMany.mock.calls[0][0];
    // Default path: full analytics-bearing select. PR-A added 6 fields
    // total — 4 travel metadata (destination / subBrand / generatedByAi /
    // generatedAt) so the list grid can render sub-brand chips + "AI
    // draft" badges, plus 2 featured fields (isFeatured / featuredAt) so
    // it can render the "★ Featured" badge + Feature / Unfeature button.
    // PR #1399 adds content + tripId so trip-linked rows can carry their
    // registration context without a second fetch.
    expect(arg.select).toEqual({
      id: true,
      title: true,
      slug: true,
      status: true,
      visits: true,
      submissions: true,
      templateType: true,
      content: true,
      tripId: true,
      createdAt: true,
      updatedAt: true,
      destination: true,
      subBrand: true,
      generatedByAi: true,
      generatedAt: true,
      isFeatured: true,
      featuredAt: true,
    });
    expect(arg.where).toEqual({ tenantId: 1 });
    expect(arg.orderBy).toEqual({ createdAt: 'desc' });
  });

  test('?fields=summary forwards select with id+title+slug+status only', async () => {
    prisma.landingPage.findMany.mockResolvedValue([
      { id: 1, title: 'Spring Sale', slug: 'spring-sale-abc', status: 'PUBLISHED' },
      { id: 2, title: 'Demo Webinar', slug: 'demo-webinar-xyz', status: 'DRAFT' },
    ]);

    const res = await request(makeApp())
      .get('/api/landing-pages?fields=summary')
      .set('Authorization', `Bearer ${tokenFor()}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    const arg = prisma.landingPage.findMany.mock.calls[0][0];
    // Heavy/analytics columns MUST NOT appear in the slim select.
    expect(arg.select).toEqual({
      id: true,
      title: true,
      slug: true,
      status: true,
    });
    expect(arg.select.visits).toBeUndefined();
    expect(arg.select.submissions).toBeUndefined();
    expect(arg.select.templateType).toBeUndefined();
    expect(arg.select.createdAt).toBeUndefined();
    expect(arg.select.updatedAt).toBeUndefined();
    expect(arg.select.content).toBeUndefined();
    expect(arg.select.cssOverrides).toBeUndefined();
    // where + orderBy unchanged from default path.
    expect(arg.where).toEqual({ tenantId: 1 });
    expect(arg.orderBy).toEqual({ createdAt: 'desc' });
  });

  test('?fields=summary respects tenant scoping (cross-tenant token → different where)', async () => {
    prisma.landingPage.findMany.mockResolvedValue([]);

    await request(makeApp())
      .get('/api/landing-pages?fields=summary')
      .set('Authorization', `Bearer ${tokenFor({ tenantId: 99 })}`);

    const arg = prisma.landingPage.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ tenantId: 99 });
    expect(arg.select).toEqual({
      id: true,
      title: true,
      slug: true,
      status: true,
    });
  });

  test('?fields=full (anything not exactly "summary") falls back to default shape', async () => {
    prisma.landingPage.findMany.mockResolvedValue([]);

    const res = await request(makeApp())
      .get('/api/landing-pages?fields=full')
      .set('Authorization', `Bearer ${tokenFor()}`);

    expect(res.status).toBe(200);
    const arg = prisma.landingPage.findMany.mock.calls[0][0];
    // Exact-string gate: only "summary" trips the slim branch.
    expect(arg.select.visits).toBe(true);
    expect(arg.select.submissions).toBe(true);
    expect(arg.select.templateType).toBe(true);
  });

  test('?fields=SUMMARY (uppercase) is treated as default — case-sensitive gate', async () => {
    prisma.landingPage.findMany.mockResolvedValue([]);

    const res = await request(makeApp())
      .get('/api/landing-pages?fields=SUMMARY')
      .set('Authorization', `Bearer ${tokenFor()}`);

    expect(res.status).toBe(200);
    const arg = prisma.landingPage.findMany.mock.calls[0][0];
    // The gate is `req.query.fields === "summary"` (case-sensitive). Pin
    // the contract so a future refactor to .toLowerCase() shows up as a
    // deliberate spec edit, not a silent behaviour change.
    expect(arg.select.visits).toBe(true);
    expect(arg.select.submissions).toBe(true);
    expect(arg.select.templateType).toBe(true);
  });
});

// ─── D1 follow-up: draft-preview workflow ─────────────────────────────

describe('POST /api/landing-pages/:id/preview-token (mint short-lived token)', () => {
  test('without Bearer → 401', async () => {
    const res = await request(makeApp()).post('/api/landing-pages/77/preview-token');
    expect(res.status).toBe(401);
    expect(prisma.landingPage.findFirst).not.toHaveBeenCalled();
  });

  test('returns { token, pageId, slug } for an authenticated tenant-owned page', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({ id: 77, slug: 'japan-2026', title: 'Japan' });
    const res = await request(makeApp())
      .post('/api/landing-pages/77/preview-token')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.body.pageId).toBe(77);
    expect(res.body.slug).toBe('japan-2026');
    expect(typeof res.body.token).toBe('string');
    // The minted token must be a valid JWT carrying the expected claims.
    const decoded = jwt.verify(res.body.token, JWT_SECRET);
    expect(decoded.previewOnly).toBe(true);
    expect(decoded.previewLandingPageId).toBe(77);
    expect(decoded.tenantId).toBe(1);
    // 5-minute expiry (give a small buffer for clock drift).
    expect(decoded.exp - decoded.iat).toBeGreaterThanOrEqual(295);
    expect(decoded.exp - decoded.iat).toBeLessThanOrEqual(310);
  });

  test('404 when page belongs to a different tenant', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/landing-pages/77/preview-token')
      .set('Authorization', `Bearer ${tokenFor({ tenantId: 99 })}`);
    expect(res.status).toBe(404);
    expect(prisma.landingPage.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 77, tenantId: 99 }) })
    );
  });

  test('400 on non-numeric page id', async () => {
    const res = await request(makeApp())
      .post('/api/landing-pages/abc/preview-token')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_ID');
  });
});

describe('GET /api/landing-pages/:id/preview (render through production renderer)', () => {
  function makePreviewToken({ landingPageId = 77, tenantId = 1, expiresIn = '5m', previewOnly = true } = {}) {
    const payload = { previewOnly, tenantId };
    if (landingPageId != null) payload.previewLandingPageId = landingPageId;
    return jwt.sign(payload, JWT_SECRET, { expiresIn });
  }

  test('rejects request without any auth credential → 401 HTML', async () => {
    const res = await request(makeApp()).get('/api/landing-pages/77/preview');
    expect(res.status).toBe(401);
    expect(res.text).toContain('Preview unavailable');
    expect(prisma.landingPage.findFirst).not.toHaveBeenCalled();
  });

  test('valid preview token → renders the production HTML for the page', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 77,
      slug: 'japan-2026',
      title: 'Japan 2026',
      status: 'DRAFT',
      tenantId: 1,
      templateType: 'educational-trip-v1',
      content: JSON.stringify({ hero: { headline: 'Where Exposure Becomes Perspective' } }),
    });
    const token = makePreviewToken();
    const res = await request(makeApp()).get(`/api/landing-pages/77/preview?previewToken=${encodeURIComponent(token)}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.headers['cache-control']).toMatch(/no-store/);
    // The page renders through the production template.
    expect(res.text).toContain('<div class="trips-page">');
    expect(res.text).toContain('Where Exposure Becomes Perspective');
  });

  test('preview renders DRAFT pages (the /p/:slug route would redirect to /trips)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 77, slug: 's', title: 'T', status: 'DRAFT', tenantId: 1, content: '[]',
    });
    const token = makePreviewToken();
    const res = await request(makeApp()).get(`/api/landing-pages/77/preview?previewToken=${token}`);
    expect(res.status).toBe(200);
  });

  test('preview suppresses the analytics tracking pixel', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 77, slug: 's', title: 'T', status: 'PUBLISHED', tenantId: 1,
      templateType: 'educational-trip-v1',
      content: JSON.stringify({ hero: { headline: 'X' } }),
    });
    const token = makePreviewToken();
    const res = await request(makeApp()).get(`/api/landing-pages/77/preview?previewToken=${token}`);
    expect(res.status).toBe(200);
    // The production render injects an analytics pixel; the preview path
    // must NOT (so operator previews don't inflate visits).
    expect(res.text).not.toContain('/api/pages/s/track?event=VISIT');
  });

  test('expired preview token → 401', async () => {
    const token = makePreviewToken({ expiresIn: '-1s' });
    const res = await request(makeApp()).get(`/api/landing-pages/77/preview?previewToken=${token}`);
    expect(res.status).toBe(401);
  });

  test('preview token for a different page id → 401', async () => {
    const token = makePreviewToken({ landingPageId: 999 });
    const res = await request(makeApp()).get(`/api/landing-pages/77/preview?previewToken=${token}`);
    expect(res.status).toBe(401);
  });

  test('non-preview JWT (operator auth token) → 401 when supplied as previewToken', async () => {
    // A regular operator JWT lacks `previewOnly: true` — must not be
    // accepted by the preview query-param path.
    const adminToken = tokenFor();
    const res = await request(makeApp()).get(`/api/landing-pages/77/preview?previewToken=${adminToken}`);
    expect(res.status).toBe(401);
  });

  test('Authorization header path also works (programmatic callers)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 77, slug: 's', title: 'T', status: 'DRAFT', tenantId: 1, content: '[]',
    });
    const res = await request(makeApp())
      .get('/api/landing-pages/77/preview')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
  });

  test('cross-tenant preview token blocked by findFirst tenant filter', async () => {
    // The preview-token carries tenantId=99; the page is in tenant 1.
    // findFirst with where: { id: 77, tenantId: 99 } → null.
    prisma.landingPage.findFirst.mockResolvedValue(null);
    const token = makePreviewToken({ tenantId: 99 });
    const res = await request(makeApp()).get(`/api/landing-pages/77/preview?previewToken=${token}`);
    expect(res.status).toBe(404);
  });
});

// ─── D1 template catalogue surface (LandingPages picker depends on this) ─

describe('GET /api/landing-pages/template-catalogue (Phase D1 picker)', () => {
  test('without Bearer → 401', async () => {
    const res = await request(makeApp()).get('/api/landing-pages/template-catalogue');
    expect(res.status).toBe(401);
  });

  test('returns the registered premium-template catalogue with defaultContent', async () => {
    const res = await request(makeApp())
      .get('/api/landing-pages/template-catalogue')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.templates)).toBe(true);
    const ids = res.body.templates.map((t) => t.id);
    // Road A (2026-06-23): the operator-facing picker now exposes ONLY
    // the Wanderlux dynamic generator. The four family templates remain
    // registered for backwards-compat but are not picker-visible.
    expect(ids).toEqual(['wanderlux-v1']);
    const tmpl = res.body.templates.find((t) => t.id === 'wanderlux-v1');
    expect(tmpl.title).toBeTruthy();
    expect(tmpl.description).toBeTruthy();
    expect(tmpl.status).toBe('ready');
    expect(tmpl.defaultContent).toBeTruthy();
    expect(typeof tmpl.defaultContent).toBe('object');
    expect(tmpl.schema).toBeTruthy();
    expect(Array.isArray(tmpl.schema.editorSlots)).toBe(true);
  });
});

// ─── publish-gate MISSING_FORM accepts all 3 lead-capture block types ─

describe('GET /api/landing-pages/:id/publish-check — lead-capture surfaces', () => {
  // Minimal travel page that satisfies every other gate check (hero with
  // headline + poster, ≥3 highlights, itinerary with day, tier with
  // amount, ≥4 FAQs, ≥3 inclusions, ≥3 cities with images). The lead-
  // capture block is the only variable across these tests.
  function travelPageScaffold(leadCaptureBlock) {
    const blocks = [
      { type: 'destinationHero', props: { headline: 'Trip', posterUrl: '/poster.jpg' } },
      { type: 'highlightsGrid', props: { items: [
        { icon: '◈', title: 'A', body: 'a' },
        { icon: '◇', title: 'B', body: 'b' },
        { icon: '◉', title: 'C', body: 'c' },
      ] } },
      { type: 'cityCards', props: { cards: [
        { tag: 'X', title: 'X', img: '/x.jpg', body: 'x' },
        { tag: 'Y', title: 'Y', img: '/y.jpg', body: 'y' },
        { tag: 'Z', title: 'Z', img: '/z.jpg', body: 'z' },
      ] } },
      { type: 'inclusionsGrid', props: { items: ['Flight', 'Hotel', 'Visa'] } },
      { type: 'itineraryTimeline', props: { days: [
        { day: 1, title: 'Day 1', bullets: ['Arrive'] },
      ] } },
      { type: 'tierPricing', props: { tiers: [{ step: 1, label: 'Deposit', amount: '50,000' }] } },
      { type: 'faqAccordion', props: { faqs: [
        { cat: 'tour', q: 'Q1?', a: 'A1.' },
        { cat: 'tour', q: 'Q2?', a: 'A2.' },
        { cat: 'safety', q: 'Q3?', a: 'A3.' },
        { cat: 'safety', q: 'Q4?', a: 'A4.' },
      ] } },
    ];
    if (leadCaptureBlock) blocks.push(leadCaptureBlock);
    return {
      id: 88, tenantId: 1, status: 'DRAFT',
      title: 'Bali 7-Day School Trip',
      slug: 'bali-school-trip-7d',
      templateType: 'travel_destination',
      content: JSON.stringify(blocks),
    };
  }

  test('travel page with ZERO lead-capture blocks → MISSING_FORM issue', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(travelPageScaffold(null));
    const res = await request(makeApp())
      .get('/api/landing-pages/88/publish-check')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    const codes = res.body.issues.map((i) => i.code);
    expect(codes).toContain('MISSING_FORM');
  });

  test('travel page with a generic `form` block → no MISSING_FORM (legacy contract)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(travelPageScaffold({
      type: 'form',
      props: { fields: [{ name: 'email', label: 'Email', type: 'email', required: true }] },
    }));
    const res = await request(makeApp())
      .get('/api/landing-pages/88/publish-check')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    const codes = res.body.issues.map((i) => i.code);
    expect(codes).not.toContain('MISSING_FORM');
  });

  test('travel page with a `registrationForm` block → no MISSING_FORM (PR-C addition)', async () => {
    // This is the regression from the Bali school-trip UAT screenshot:
    // the page had a registrationForm + brochureDownload but the gate
    // only accepted `form`, so publish was wrongly blocked.
    prisma.landingPage.findFirst.mockResolvedValue(travelPageScaffold({
      type: 'registrationForm',
      props: { audience: 'tmc-school', fields: [{ name: 'email', label: 'Email', type: 'email' }] },
    }));
    const res = await request(makeApp())
      .get('/api/landing-pages/88/publish-check')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    const codes = res.body.issues.map((i) => i.code);
    expect(codes).not.toContain('MISSING_FORM');
    expect(res.body.ok).toBe(true);
  });

  test('travel page with a `brochureDownload` block in form mode (fileUrl empty) → no MISSING_FORM', async () => {
    prisma.landingPage.findFirst.mockResolvedValue(travelPageScaffold({
      type: 'brochureDownload',
      props: { fileUrl: null, formFields: [{ name: 'email', label: 'Email', type: 'email' }] },
    }));
    const res = await request(makeApp())
      .get('/api/landing-pages/88/publish-check')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    const codes = res.body.issues.map((i) => i.code);
    expect(codes).not.toContain('MISSING_FORM');
    expect(res.body.ok).toBe(true);
  });

  test('travel page with brochureDownload in DIRECT-DOWNLOAD mode (fileUrl set) → STILL MISSING_FORM', async () => {
    // A brochure block with a fileUrl is a direct PDF download — there's
    // no lead capture. The gate must NOT accept it as a lead-capture
    // surface (defence-in-depth so an operator doesn't accidentally
    // publish a page with no lead intake).
    prisma.landingPage.findFirst.mockResolvedValue(travelPageScaffold({
      type: 'brochureDownload',
      props: { fileUrl: '/uploads/brochures/bali.pdf' },
    }));
    const res = await request(makeApp())
      .get('/api/landing-pages/88/publish-check')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    const codes = res.body.issues.map((i) => i.code);
    expect(codes).toContain('MISSING_FORM');
  });

  test('non-travel pages don\'t trigger travel-only gates', async () => {
    // The MISSING_FORM gate is travel-only — generic pages skip the
    // travel block checks.
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 90, tenantId: 1, status: 'DRAFT',
      title: 'Lead Capture',
      slug: 'lead-capture',
      templateType: 'lead_capture',
      content: JSON.stringify([{ type: 'heading', props: { text: 'Hi' } }]),
    });
    const res = await request(makeApp())
      .get('/api/landing-pages/90/publish-check')
      .set('Authorization', `Bearer ${tokenFor()}`);
    expect(res.status).toBe(200);
    const codes = res.body.issues.map((i) => i.code);
    expect(codes).not.toContain('MISSING_FORM');
  });
});

// ─── public submit: lead-routing also recognises brochureDownload ─────

describe('POST /p/:slug/submit — recognises all lead-capture block types', () => {
  test('brochureRequest body picks the brochureDownload block for routing', async () => {
    // Page has both a registrationForm AND a brochureDownload. The
    // submit body carries `brochureRequest: true`, so the routing
    // logic should prefer the brochureDownload block (its own
    // leadRoutingRuleId applies, not the registrationForm's).
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 91, slug: 'bali', tenantId: 1, title: 'Bali',
      content: JSON.stringify([
        { type: 'registrationForm', props: { audience: 'tmc-school', leadRoutingRuleId: '101' } },
        { type: 'brochureDownload', props: { fileUrl: null, leadRoutingRuleId: '202' } },
      ]),
    });
    prisma.contact.create.mockResolvedValue({ id: 1001 });
    prisma.contact.update.mockResolvedValue({});
    // Routing rule 202 is the brochure one.
    prisma.leadRoutingRule.findFirst.mockImplementation(async (args) => {
      if (args.where.id === 202) return { id: 202, assignType: 'user', assignTo: '42', tenantId: 1, isActive: true };
      return null;
    });
    const res = await request(makeApp())
      .post('/p/bali/submit')
      .set('Content-Type', 'application/json')
      .send({ brochureRequest: true, name: 'Test Parent', email: 'parent@test.local', phone: '+919999999999' });
    expect(res.status).toBe(200);
    // The brochure rule's user (id 42) was assigned, not the reg form's.
    expect(prisma.contact.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ assignedToId: 42 }) })
    );
  });

  test('audience body picks the matching registrationForm block (not the brochure)', async () => {
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 92, slug: 'umrah', tenantId: 1, title: 'Umrah',
      content: JSON.stringify([
        { type: 'registrationForm', props: { audience: 'tmc-school', leadRoutingRuleId: '101' } },
        { type: 'brochureDownload', props: { fileUrl: null, leadRoutingRuleId: '202' } },
      ]),
    });
    prisma.contact.create.mockResolvedValue({ id: 1002 });
    prisma.contact.update.mockResolvedValue({});
    prisma.leadRoutingRule.findFirst.mockImplementation(async (args) => {
      if (args.where.id === 101) return { id: 101, assignType: 'user', assignTo: '7', tenantId: 1, isActive: true };
      return null;
    });
    const res = await request(makeApp())
      .post('/p/umrah/submit')
      .set('Content-Type', 'application/json')
      .send({ audience: 'tmc-school', name: 'Test', email: 't@test.local' });
    expect(res.status).toBe(200);
    expect(prisma.contact.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ assignedToId: 7 }) })
    );
  });

  test('fallback path also accepts brochureDownload (no audience, no brochureRequest flag)', async () => {
    // A page with ONLY a brochureDownload block (lead-capture mode)
    // still routes via that block's leadRoutingRuleId.
    prisma.landingPage.findFirst.mockResolvedValue({
      id: 93, slug: 'goa', tenantId: 1, title: 'Goa',
      content: JSON.stringify([
        { type: 'brochureDownload', props: { fileUrl: null, leadRoutingRuleId: '303' } },
      ]),
    });
    prisma.contact.create.mockResolvedValue({ id: 1003 });
    prisma.contact.update.mockResolvedValue({});
    prisma.leadRoutingRule.findFirst.mockImplementation(async (args) => {
      if (args.where.id === 303) return { id: 303, assignType: 'user', assignTo: '9', tenantId: 1, isActive: true };
      return null;
    });
    const res = await request(makeApp())
      .post('/p/goa/submit')
      .set('Content-Type', 'application/json')
      .send({ name: 'Test', email: 't@test.local' });
    expect(res.status).toBe(200);
    expect(prisma.contact.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ assignedToId: 9 }) })
    );
  });
});

// ─── AUTHENTICATED POST /:id/submit (new endpoint) ────────────────────────

describe('POST /api/landing-pages/:id/submit (authenticated endpoint, ID-based)', () => {
  test('401 Unauthorized without Bearer token', async () => {
    const res = await request(makeApp())
      .post('/api/landing-pages/50/submit')
      .send({ email: 'asha@example.com', name: 'Asha' });
    // verifyToken blocks the request with 401 RFC-7235 contract
    expect(res.status).toBe(401);
  });

  test('happy path WITH auth: upserts contact, creates deal, increments submissions, returns success + successRedirectUrl', async () => {
    prisma.landingPage.findUnique.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Live Page',
      content: JSON.stringify([{ type: 'form', props: { successRedirectUrl: '/thank-you' } }]), tenantId: 1,
    });
    prisma.contact.create.mockResolvedValue({ id: 999, email: 'asha@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/api/landing-pages/50/submit')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ email: 'asha@example.com', name: 'Asha Iyer', phone: '+919876543210', company: 'Acme Inc' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true });
    expect(res.body.message).toMatch(/thank you/i);
    expect(res.body.successRedirectUrl).toBe('/thank-you');

    // Contact upsert uses the composite email_tenantId unique key
    expect(prisma.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'asha@example.com',
          tenantId: 1,
        }),
      }),
    );
    // Deal created with stage="lead" and the page's tenantId
    expect(prisma.deal.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          stage: 'lead',
          contactId: 999,
          tenantId: 1,
        }),
      }),
    );
    // submissions incremented + FORM_SUBMIT event logged
    expect(prisma.landingPage.update).toHaveBeenCalledWith({
      where: { id: 50 },
      data: { submissions: { increment: 1 } },
    });
    expect(prisma.landingPageAnalytics.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventType: 'FORM_SUBMIT',
          tenantId: 1,
        }),
      }),
    );
  });

  test('404 for invalid page ID', async () => {
    prisma.landingPage.findUnique.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/landing-pages/999/submit')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ email: 'asha@example.com', name: 'Asha' });
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/not found/i);
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.deal.create).not.toHaveBeenCalled();
  });

  test('trip-linked registration creates Contact + Deal + TripParticipant', async () => {
    prisma.landingPage.findUnique.mockResolvedValue({
      id: 51, slug: 'australia-2026', status: 'PUBLISHED', title: 'Australia 7-Day Tour',
      content: '[]', templateType: 'travel_destination',
      tenantId: 1, tripId: 7,
    });
    prisma.contact.create.mockResolvedValue({ id: 500, email: 'parent@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 51, submissions: 1 });

    const res = await request(makeApp())
      .post('/api/landing-pages/51/submit')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({
        fields: {
          student_name: 'Aarav Iyer',
          student_grade: '8th Grade',
          name: 'Ravi Iyer',
          email: 'parent@example.com',
          phone: '+919876543210',
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    // Contact created with tmc_registration source
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(createArgs.source).toBe('tmc_registration');

    // Deal created
    expect(prisma.deal.create).toHaveBeenCalled();

    // TripParticipant lookup + creation
    expect(prisma.tripParticipant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tripId: 7,
          fullName: 'Aarav Iyer',
        }),
      }),
    );
  });

  test('brochure request uses brochure_request source, no participant created', async () => {
    prisma.landingPage.findUnique.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: '[]',
      templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100, subBrand: 'tmc',
    });
    prisma.contact.create.mockResolvedValue({ id: 501, tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/api/landing-pages/50/submit')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({
        brochureRequest: true,
        parentName: 'Rohan Iyer',
        email: 'rohan@example.com',
        phone: '+919876543210',
      });

    expect(res.status).toBe(200);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(createArgs.source).toBe('brochure_request');
    // TripParticipant should NOT be created for brochure requests
    expect(prisma.tripParticipant.create).not.toHaveBeenCalled();
  });

  test('registration-draft mode branches to handleRegistrationDraft', async () => {
    prisma.landingPage.findUnique.mockResolvedValue({
      id: 50, slug: 'trip-bali2026', status: 'PUBLISHED', title: 'Bali Trip',
      content: JSON.stringify({
        register: { mode: 'registration-draft', steps: [{ id: 'student' }] },
      }),
      templateType: 'wanderlux-v1',
      tenantId: 1, tripId: 100, subBrand: 'tmc',
    });
    prisma.pendingTripRegistration.create.mockResolvedValue({
      id: 7001, tenantId: 1, tripId: 100, status: 'DRAFT', otpVerified: false,
      draftToken: 'aaaa1111bbbb2222cccc3333dddd4444',
    });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });
    prisma.contact.create.mockResolvedValue({ id: 8001, tenantId: 1 });

    const res = await request(makeApp())
      .post('/api/landing-pages/50/submit')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({
        student: { name: 'Aarav Iyer', dob: '2010-04-12', school: 'DPS North' },
        parent: { name: 'Rohan Iyer', email: 'rohan@example.com', phone: '+919876543210' },
      });

    expect(res.status).toBe(201); // handleRegistrationDraft returns 201 Created
    expect(res.body.ok).toBe(true); // registration-draft returns {ok:true}, not {success:true}
    // PendingTripRegistration should be created (not direct TripParticipant)
    expect(prisma.pendingTripRegistration.create).toHaveBeenCalled();
  });

  test('generic landing-page lead uses inbound:webform source + preserves page attribution', async () => {
    prisma.landingPage.findUnique.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Marketing Campaign',
      content: '[]', tenantId: 1,
    });
    prisma.contact.create.mockResolvedValue({ id: 999, email: 'asha@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/api/landing-pages/50/submit')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ email: 'asha@example.com', name: 'Asha Iyer', phone: '+919876543210' });

    expect(res.status).toBe(200);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(createArgs.source).toBe('inbound:webform');
    expect(createArgs.firstTouchSource).toBe('Landing Page: Marketing Campaign');
  });

  test('submission without email synthesises placeholder address (anonymous tracking)', async () => {
    prisma.landingPage.findUnique.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Live Page',
      content: '[]', tenantId: 1,
    });
    prisma.contact.create.mockResolvedValue({ id: 1001, tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/api/landing-pages/50/submit')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ name: 'Anon User' }); // no email

    expect(res.status).toBe(200);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    // Synthesised placeholder: "lp-<slug>-<ts>@anonymous.local"
    expect(createArgs.email).toMatch(/^lp-live-page-\d+@anonymous\.local$/);
  });

  test('re-registration after contact deletion purges the tombstone before upsert', async () => {
    prisma.landingPage.findUnique.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Live Page',
      content: '[]', tenantId: 1,
    });
    prisma.contact.findFirst.mockResolvedValueOnce({ id: 9988, deletedAt: new Date() });
    prisma.contact.create.mockResolvedValue({ id: 999, email: 'returning@example.com', tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/api/landing-pages/50/submit')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({ email: 'returning@example.com', name: 'Returning User' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const createArgs = prisma.contact.create.mock.calls[0][0].data;
    expect(hardDeleteContactMock).toHaveBeenCalledWith(expect.anything(), 9988);
    // The fresh create no longer restores a soft-deleted row.
    expect(createArgs).toMatchObject({
      source: 'inbound:webform',
    });
    expect(createArgs).not.toHaveProperty('deletedAt');
  });

  test('CAPTCHA verification gated on TURNSTILE_SECRET_KEY env var', async () => {
    prisma.landingPage.findUnique.mockResolvedValue({
      id: 50, slug: 'live-page', status: 'PUBLISHED', title: 'Live Page',
      content: JSON.stringify([{ type: 'form', props: { enableCaptcha: true } }]),
      tenantId: 1,
    });
    prisma.contact.create.mockResolvedValue({ id: 999, tenantId: 1 });
    prisma.landingPage.update.mockResolvedValue({ id: 50, submissions: 1 });

    const res = await request(makeApp())
      .post('/api/landing-pages/50/submit')
      .set('Authorization', `Bearer ${tokenFor()}`)
      .send({
        email: 'asha@example.com',
        name: 'Asha',
        cfTurnstileToken: 'invalid-token'
      });

    // Without TURNSTILE_SECRET_KEY, verification is skipped and submission succeeds
    // (see lib/middleware/captcha.js verifyTurnstile — returns true when env var not set)
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});

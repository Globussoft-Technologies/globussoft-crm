// @ts-check
/**
 * Unit + integration tests for backend/routes/communications.js — pins the
 * cc/bcc persistence + folder filter + outbound-direction contracts that
 * close GitHub issues #623 and #624.
 *
 * Issue context
 * ─────────────
 *   #623 — Inbox composer had no Cc/Bcc fields. Backend POST /send-email
 *          accepted only `to`/`subject`/`body`/`contactId`; cc/bcc were
 *          silently dropped at the route boundary AND the EmailMessage
 *          schema had no cc/bcc columns to land them in even if they
 *          had reached the persistence layer.
 *
 *   #624 — Sent folder remained empty even with retention ON. Root cause
 *          was twofold: (a) GET /api/communications/inbox returned every
 *          row regardless of direction (no folder filter surface), and
 *          (b) the Inbox UI had no Sent sub-tab so OUTBOUND-only mail
 *          could not be queried for. The persist step itself was already
 *          correct (rows were always written with direction='OUTBOUND'),
 *          so the symptom was UI/query, not write.
 *
 * What this file pins
 * ───────────────────
 *   1. parseRecipients — comma-split, trim, dedupe-lowercase, drop-empty
 *      contract preserved (existing #435 behaviour, retained as the
 *      single shared helper for to/cc/bcc parsing).
 *   2. isValidEmail — rfc-loose probe, the same predicate used to
 *      pre-flight cc/bcc lists before persist.
 *   3. POST /send-email accepts cc/bcc as comma-separated strings AND
 *      arrays, persists them to EmailMessage.cc / EmailMessage.bcc as
 *      single normalized strings (joined with ', ' so they round-trip
 *      identically to the parseRecipients output).
 *   4. POST /send-email persists EmailMessage with direction='OUTBOUND'
 *      so #624's Sent-folder query will surface the row (regression
 *      pin: any future "let's compute direction client-side" refactor
 *      breaks this test).
 *   5. GET /inbox?folder=sent filters where direction='OUTBOUND'.
 *      GET /inbox?folder=inbox filters where direction='INBOUND'.
 *      GET /inbox without `folder` returns both (back-compat).
 *   6. Invalid cc/bcc addresses are surfaced in the `failures` array
 *      but do NOT block a valid To-line send (cc/bcc are non-blocking).
 *
 * Test pattern
 * ────────────
 *   Mirror of backend/test/integration/stripe-webhook.test.js's prisma
 *   singleton-monkey-patch — the route's `require('../lib/prisma')` would
 *   otherwise hit the real DB on a vitest run with no MySQL up. We patch
 *   prisma.emailMessage / prisma.emailTracking / prisma.activity with
 *   vi.fn() before mounting the router. SendGrid is mocked at the env-
 *   var level (no SENDGRID_API_KEY → `sent:false, reason:'no_api_key'`,
 *   the same path CI hits today; the route still persists the row so
 *   the OUTBOUND assertions remain testable).
 *
 * Why two test tiers in one file
 * ──────────────────────────────
 *   The pure-helper unit tests (parseRecipients / isValidEmail) run in
 *   <1ms and pin the building blocks. The route-level integration tests
 *   pin the assembly: that the parsed cc/bcc actually flow into the
 *   prisma.emailMessage.create call shape. A bug in parseRecipients
 *   would surface in the unit layer; a bug in the route's data-mapping
 *   surfaces only in the integration layer. Both matter.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';

import prisma from '../../lib/prisma.js';

// Prisma singleton patching — same pattern as stripe-webhook.test.js.
// Must happen BEFORE the router is required, since the router's top-level
// `require('../lib/prisma')` resolves at import time.
prisma.emailMessage = {
  create: vi.fn(),
  delete: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  count: vi.fn(),
  updateMany: vi.fn(),
};
prisma.emailTracking = {
  create: vi.fn(),
  deleteMany: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn(),
  findUnique: vi.fn(),
};
prisma.activity = {
  create: vi.fn(),
};
prisma.sequenceEnrollment = {
  findFirst: vi.fn(),
};
prisma.campaign = {
  updateMany: vi.fn(),
};
prisma.$transaction = vi.fn(async callback => callback(prisma));
prisma.$queryRaw = vi.fn().mockResolvedValue([{ id: 55 }]);
// #611: send-email reads tenant.emailRetention to decide whether to persist.
// Stub the surface so the route doesn't try to hit a real DB.
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn().mockResolvedValue({ emailRetention: true });
prisma.tenantSetting = prisma.tenantSetting || {};
prisma.tenantSetting.findUnique = vi.fn().mockResolvedValue(null);

import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);

// Strip SENDGRID_API_KEY for these tests so the route falls into the
// `no_api_key` branch — we don't want any outbound HTTP. The route still
// persists the EmailMessage row, which is exactly what we're asserting.
delete process.env.SENDGRID_API_KEY;

const communicationsRouter = requireCJS('../../routes/communications');
const travelSendGrid = requireCJS('../../services/travelSendGrid');
const wellnessSendGrid = requireCJS('../../services/wellnessSendGrid');
const {
  parseRecipients, isValidEmail, escapeHtml, linkifyHtml, sanitizeComposeHtml, composeHtmlToText,
  decodeEscapedComposeHtml,
} = communicationsRouter;

function makeApp({ tenantId = 1, userId = 7, role = 'ADMIN', vertical = 'generic' } = {}) {
  const app = express();
  app.use(express.json());
  // Inject a fake req.user — production wires this via verifyToken
  // upstream of the router. Security audit-fix (214017c1) added
  // verifyRole([ADMIN,MANAGER]) to /inbox, /send-email, /calls, /log-call,
  // /tracking/:id — so the test identity must carry an allowed role.
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, role, vertical };
    next();
  });
  app.use('/api/communications', communicationsRouter);
  return app;
}

beforeEach(() => {
  vi.restoreAllMocks();
  prisma.$transaction.mockReset().mockImplementation(callback => callback(prisma));
  prisma.$queryRaw.mockReset().mockResolvedValue([{ id: 55 }]);
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ emailRetention: true, vertical: 'generic' });
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.emailMessage.create.mockReset();
  prisma.emailMessage.findMany.mockReset();
  prisma.emailMessage.findFirst.mockReset();
  prisma.emailMessage.count.mockReset().mockResolvedValue(0);
  prisma.emailMessage.updateMany.mockReset();
  prisma.emailTracking.create.mockReset();
  prisma.emailTracking.update.mockReset();
  prisma.emailTracking.updateMany.mockReset().mockResolvedValue({ count: 0 });
  prisma.emailTracking.findFirst.mockReset().mockResolvedValue(null);
  prisma.emailTracking.findUnique.mockReset().mockResolvedValue(null);
  prisma.sequenceEnrollment.findFirst.mockReset();
  prisma.campaign.updateMany.mockReset();
  prisma.activity.create.mockReset();
  // Default: every create resolves with a stub row.
  prisma.emailMessage.create.mockImplementation(({ data }) =>
    Promise.resolve({ id: 1001, ...data, createdAt: new Date() })
  );
  prisma.emailTracking.create.mockResolvedValue({ id: 1, trackingId: 'stub' });
  prisma.emailTracking.deleteMany.mockReset().mockResolvedValue({ count: 1 });
  prisma.emailMessage.delete.mockReset().mockResolvedValue({ id: 1001 });
  prisma.activity.create.mockResolvedValue({ id: 1 });
  prisma.emailMessage.findMany.mockResolvedValue([]);
});

describe('POST /send-email linked-contact activity', () => {
  test('keeps the email send successful when the best-effort activity write throws synchronously', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ emailRetention: true, vertical: 'travel' });
    prisma.activity.create.mockImplementationOnce(() => {
      throw new Error('Activity model unavailable');
    });

    const response = await request(makeApp({ vertical: 'travel' }))
      .post('/api/communications/send-email')
      .send({
        to: 'contact-linked@example.com',
        subject: 'contact-linked',
        body: 'hello',
        contactId: 42,
      });

    expect(response.status).toBe(200);
    expect(response.body.email.contactId).toBe(42);
  });
});

// ─── parseRecipients (pure helper) ──────────────────────────────────

describe('parseRecipients — comma-split + dedupe', () => {
  test('single email passes through trimmed', () => {
    expect(parseRecipients('alice@example.com')).toEqual(['alice@example.com']);
    expect(parseRecipients('  alice@example.com  ')).toEqual(['alice@example.com']);
  });

  test('comma-separated splits + drops empties', () => {
    expect(parseRecipients('a@x.com, b@x.com,, c@x.com,')).toEqual([
      'a@x.com', 'b@x.com', 'c@x.com',
    ]);
  });

  test('case-insensitive dedupe (preserves first-seen casing)', () => {
    expect(parseRecipients('Alice@x.com, alice@x.com, ALICE@x.com')).toEqual(['Alice@x.com']);
  });

  test('non-string returns empty array', () => {
    expect(parseRecipients(undefined)).toEqual([]);
    expect(parseRecipients(null)).toEqual([]);
    expect(parseRecipients(42)).toEqual([]);
  });

  test('empty / whitespace-only string returns empty array', () => {
    expect(parseRecipients('')).toEqual([]);
    expect(parseRecipients('   ')).toEqual([]);
    expect(parseRecipients(', , ,')).toEqual([]);
  });
});

// ─── linkifyHtml — clickable links in the HTML email body ───────────
// The unified-inbox composer builds the HTML part as
// linkifyHtml(escapeHtml(body).replace(/\n/g,'<br>')). These pin that a
// pasted URL becomes a real <a> (clickable) while staying XSS-safe.
describe('linkifyHtml — bare URLs become clickable anchors', () => {
  const compose = (b) => linkifyHtml(escapeHtml(b).replace(/\n/g, '<br>'));

  test('wraps an http(s) URL in an anchor with safe rel/target', () => {
    const out = compose('See https://app.example.com/x here');
    expect(out).toContain('<a href="https://app.example.com/x" target="_blank" rel="noopener noreferrer">https://app.example.com/x</a>');
  });

  test('keeps trailing sentence punctuation outside the link', () => {
    expect(compose('Visit https://x.com.')).toContain('>https://x.com</a>.');
  });

  test('preserves query strings (escaped & stays valid in href)', () => {
    expect(compose('Pay https://pay.me/?a=1&b=2')).toContain('href="https://pay.me/?a=1&amp;b=2"');
  });

  test('does NOT linkify javascript:/data: schemes (XSS-safe)', () => {
    const out = compose('javascript:alert(1) data:text/html,x');
    expect(out).not.toContain('<a href');
  });

  test('escapes injected HTML before linkifying (no tag break-out)', () => {
    const out = compose('<script>alert(1)</script> https://ok.com');
    expect(out).toContain('&lt;script&gt;');
    expect(out).not.toContain('<script>');
    expect(out).toContain('<a href="https://ok.com"');
  });
});

describe('Generic CRM formatted email body', () => {
  test('keeps supported formatting and strips unsafe tags/attributes', () => {
    const html = sanitizeComposeHtml('<p>Hello <strong>World</strong></p><ul><li>Item</li></ul><script>alert(1)</script>');
    expect(html).toContain('<strong>World</strong>');
    expect(html).toContain('<ul>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('alert(1)');
  });

  test('creates a plain-text alternative without exposing HTML tags', () => {
    const text = composeHtmlToText('<p>Hello <strong>World</strong></p><p>Next line<br>here</p>');
    expect(text).toContain('Hello World');
    expect(text).toContain('Next line\nhere');
    expect(text).not.toContain('<strong>');
  });

  test('decodes escaped editor markup before sanitizing', () => {
    expect(decodeEscapedComposeHtml('&lt;strong&gt;Hello&lt;/strong&gt;'))
      .toBe('<strong>Hello</strong>');
  });
});

// ─── isValidEmail (pure helper) ─────────────────────────────────────

describe('isValidEmail — rfc-loose probe', () => {
  test('accepts ordinary addresses', () => {
    expect(isValidEmail('a@b.com')).toBe(true);
    expect(isValidEmail('a.b+c@example.co.in')).toBe(true);
  });

  test('rejects malformed addresses', () => {
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail('also-bad@')).toBe(false);
    expect(isValidEmail('@nope.com')).toBe(false);
    expect(isValidEmail('a b@c.com')).toBe(false);
  });
});

// ─── POST /send-email — cc/bcc persistence (#623) ──────────────────

describe('POST /send-email — #623 cc/bcc persistence', () => {
  test('persists cc + bcc as comma-joined strings on the EmailMessage row', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/communications/send-email')
      .send({
        to: 'primary@example.com',
        cc: 'cc1@example.com, cc2@example.com',
        bcc: 'bcc1@example.com',
        subject: 'with-carbon-copy',
        body: 'hello',
      });
    expect(res.status).toBe(200);
    expect(prisma.emailMessage.create).toHaveBeenCalledTimes(1);
    const createArgs = prisma.emailMessage.create.mock.calls[0][0];
    expect(createArgs.data.to).toBe('primary@example.com');
    expect(createArgs.data.cc).toBe('cc1@example.com, cc2@example.com');
    expect(createArgs.data.bcc).toBe('bcc1@example.com');
  });

  test('cc/bcc accepted as array (UI may pass either shape)', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/communications/send-email')
      .send({
        to: 'primary@example.com',
        cc: ['x@example.com', 'y@example.com'],
        bcc: ['z@example.com'],
        subject: 'array-cc',
        body: 'hello',
      });
    expect(res.status).toBe(200);
    const createArgs = prisma.emailMessage.create.mock.calls[0][0];
    expect(createArgs.data.cc).toBe('x@example.com, y@example.com');
    expect(createArgs.data.bcc).toBe('z@example.com');
  });

  test('omitted cc/bcc → null (not empty string) so the optional column stays NULL', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/communications/send-email')
      .send({
        to: 'primary@example.com',
        subject: 'no-carbon-copy',
        body: 'hello',
      });
    expect(res.status).toBe(200);
    const createArgs = prisma.emailMessage.create.mock.calls[0][0];
    expect(createArgs.data.cc).toBeNull();
    expect(createArgs.data.bcc).toBeNull();
  });

  test('invalid cc address surfaces in failures but does NOT block the send', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/communications/send-email')
      .send({
        to: 'primary@example.com',
        cc: 'bad-cc, good-cc@example.com',
        subject: 'partial-cc-fail',
        body: 'hello',
      });
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body.success).toBe(true);
    expect(body.failures.some(f => f.to === 'bad-cc' && f.reason === 'invalid_cc_email')).toBe(true);
    // Valid cc address still persisted.
    const createArgs = prisma.emailMessage.create.mock.calls[0][0];
    expect(createArgs.data.cc).toBe('good-cc@example.com');
  });

  test('invalid bcc address surfaces in failures with reason=invalid_bcc_email', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/communications/send-email')
      .send({
        to: 'primary@example.com',
        bcc: 'no-at-sign-here',
        subject: 'bad-bcc',
        body: 'hello',
      });
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body.failures.some(f => f.to === 'no-at-sign-here' && f.reason === 'invalid_bcc_email')).toBe(true);
  });
});

// ─── POST /send-email — direction='OUTBOUND' (#624) ────────────────

describe('POST /send-email — #624 outbound persistence', () => {
  test('persists EmailMessage with direction=OUTBOUND on every send', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/communications/send-email')
      .send({
        to: 'sent-folder-probe@example.com',
        subject: 'outbound-pin',
        body: 'hello',
      });
    expect(res.status).toBe(200);
    expect(prisma.emailMessage.create).toHaveBeenCalled();
    const createArgs = prisma.emailMessage.create.mock.calls[0][0];
    // Pinning this is the entire point of #624 — the Sent folder query
    // filters on direction='OUTBOUND'. If anyone "refactors" this to a
    // null direction or 'OUTGOING' string, the Sent folder breaks again.
    expect(createArgs.data.direction).toBe('OUTBOUND');
    expect(createArgs.data.read).toBe(true);
    expect(createArgs.data.tenantId).toBe(1);
  });

  test('multi-recipient send writes one OUTBOUND row per deliverable recipient', async () => {
    const app = makeApp();
    const res = await request(app)
      .post('/api/communications/send-email')
      .send({
        to: 'a@x.com, b@x.com, c@x.com',
        subject: 'fan-out',
        body: 'hello',
      });
    expect(res.status).toBe(200);
    expect(prisma.emailMessage.create).toHaveBeenCalledTimes(3);
    for (const call of prisma.emailMessage.create.mock.calls) {
      expect(call[0].data.direction).toBe('OUTBOUND');
    }
  });
});

describe('POST /send-email — Travel SendGrid BYOK identity', () => {
  test('uses and persists the customer-managed sender name and email', async () => {
    vi.spyOn(travelSendGrid, 'resolveSendGridConfig').mockResolvedValue({
      apiKey: '',
      fromEmail: 'bookings@acme-travel.test',
      fromName: 'Acme Travel',
      source: 'tenant',
    });
    prisma.tenant.findUnique.mockResolvedValue({ emailRetention: true, vertical: 'travel' });

    const res = await request(makeApp({ tenantId: 73, vertical: 'travel' }))
      .post('/api/communications/send-email')
      .send({ to: 'guest@example.com', subject: 'Travel confirmation', body: 'Hello' });

    expect(res.status).toBe(200);
    expect(travelSendGrid.resolveSendGridConfig).toHaveBeenCalledWith(73);
    expect(prisma.emailMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 73,
        from: 'Acme Travel <bookings@acme-travel.test>',
      }),
    });
  });

  test('removes the provisional Sent row when SendGrid rejects delivery', async () => {
    vi.spyOn(travelSendGrid, 'resolveSendGridConfig').mockResolvedValue({
      apiKey: 'SG.test',
      fromEmail: 'unverified@acme-travel.test',
      fromName: 'Acme Travel',
      source: 'tenant',
    });
    prisma.tenant.findUnique.mockResolvedValue({ emailRetention: true, vertical: 'travel' });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: false,
      status: 403,
      text: () => Promise.resolve('{"errors":[{"message":"sender is not verified"}]}'),
    });

    const res = await request(makeApp({ tenantId: 73, vertical: 'travel' }))
      .post('/api/communications/send-email')
      .send({ to: 'guest@example.com', subject: 'Rejected delivery', body: 'Hello' });

    expect(res.status).toBe(200);
    expect(res.body.delivered).toBe(false);
    expect(prisma.emailTracking.deleteMany).toHaveBeenCalledWith({
      where: { emailId: 1001, tenantId: 73 },
    });
    expect(prisma.emailMessage.delete).toHaveBeenCalledWith({ where: { id: 1001 } });
  });

  test('uses the Wellness tenant sender identity without reading Travel credentials', async () => {
    vi.spyOn(wellnessSendGrid, 'resolveSendGridConfig').mockResolvedValue({
      apiKey: '',
      fromEmail: 'appointments@acme-wellness.test',
      fromName: 'Acme Wellness',
      source: 'tenant',
    });
    const travelResolver = vi.spyOn(travelSendGrid, 'resolveSendGridConfig');
    prisma.tenant.findUnique.mockResolvedValue({ emailRetention: true, vertical: 'wellness' });

    const res = await request(makeApp({ tenantId: 84, vertical: 'wellness' }))
      .post('/api/communications/send-email')
      .send({ to: 'patient@example.com', subject: 'Appointment reminder', body: 'Hello' });

    expect(res.status).toBe(200);
    expect(wellnessSendGrid.resolveSendGridConfig).toHaveBeenCalledWith(84);
    expect(travelResolver).not.toHaveBeenCalled();
    expect(prisma.emailMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 84,
        from: 'Acme Wellness <appointments@acme-wellness.test>',
      }),
    });
  });

  test('keeps a Generic CRM email for local tracking when SendGrid is unconfigured', async () => {
    const res = await request(makeApp())
      .post('/api/communications/send-email')
      .send({ to: 'client@example.com', subject: 'Follow up', body: 'Hello' });

    expect(res.status).toBe(200);
    expect(res.body.delivered).toBe(false);
    expect(res.body.reason).toBe('no_api_key');
    expect(res.body.email.id).toBe(1001);
    expect(prisma.emailTracking.deleteMany).not.toHaveBeenCalled();
    expect(prisma.emailMessage.delete).not.toHaveBeenCalled();
  });
});

// ─── GET /inbox?folder=… — Sent folder query (#624) ────────────────

describe('GET /inbox — #624 folder filter', () => {
  test('searches Generic CRM messages before pagination and uses deterministic ordering', async () => {
    prisma.emailMessage.count.mockResolvedValue(27);
    const app = makeApp();
    const res = await request(app).get('/api/communications/inbox?folder=inbox&q=quarterly&page=2&limit=10');

    expect(res.status).toBe(200);
    const args = prisma.emailMessage.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      tenantId: 1,
      direction: 'INBOUND',
      OR: [
        { from: { contains: 'quarterly' } },
        { to: { contains: 'quarterly' } },
        { subject: { contains: 'quarterly' } },
        { body: { contains: 'quarterly' } },
      ],
    });
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(args.skip).toBe(10);
    expect(args.take).toBe(10);
    expect(prisma.emailMessage.count).toHaveBeenCalledWith({ where: args.where });
    expect(res.body.pagination.total).toBe(27);
  });

  test('applies the same tenant-scoped search contract to Travel CRM', async () => {
    const app = makeApp({ vertical: 'travel' });
    const res = await request(app).get('/api/communications/inbox?q=quarterly');

    expect(res.status).toBe(200);
    expect(prisma.emailMessage.findMany.mock.calls[0][0].where).toEqual({
      tenantId: 1,
      OR: [
        { from: { contains: 'quarterly' } },
        { to: { contains: 'quarterly' } },
        { subject: { contains: 'quarterly' } },
        { body: { contains: 'quarterly' } },
      ],
    });
  });

  test('?folder=sent filters where direction=OUTBOUND', async () => {
    const app = makeApp();
    const res = await request(app).get('/api/communications/inbox?folder=sent');
    expect(res.status).toBe(200);
    expect(prisma.emailMessage.findMany).toHaveBeenCalledTimes(1);
    const args = prisma.emailMessage.findMany.mock.calls[0][0];
    expect(args.where.tenantId).toBe(1);
    expect(args.where.direction).toBe('OUTBOUND');
  });

  test('?folder=inbox filters where direction=INBOUND', async () => {
    const app = makeApp();
    const res = await request(app).get('/api/communications/inbox?folder=inbox');
    expect(res.status).toBe(200);
    const args = prisma.emailMessage.findMany.mock.calls[0][0];
    expect(args.where.direction).toBe('INBOUND');
  });

  test('omitting folder returns both directions (back-compat)', async () => {
    const app = makeApp();
    const res = await request(app).get('/api/communications/inbox');
    expect(res.status).toBe(200);
    const args = prisma.emailMessage.findMany.mock.calls[0][0];
    expect(args.where.tenantId).toBe(1);
    // No direction filter on the where clause.
    expect(args.where.direction).toBeUndefined();
  });

  test('date range filters createdAt inclusively through the next day', async () => {
    const app = makeApp();
    const res = await request(app).get('/api/communications/inbox?dateFrom=2026-09-01&dateTo=2026-09-04');
    expect(res.status).toBe(200);
    const args = prisma.emailMessage.findMany.mock.calls[0][0];
    expect(args.where.createdAt.gte).toEqual(new Date('2026-09-01T00:00:00.000Z'));
    expect(args.where.createdAt.lt).toEqual(new Date('2026-09-05T00:00:00.000Z'));
  });

  test('Sent folder roundtrip — a freshly-sent OUTBOUND row appears in ?folder=sent', async () => {
    const app = makeApp();
    // 1. Send.
    const sent = await request(app)
      .post('/api/communications/send-email')
      .send({
        to: 'roundtrip@example.com',
        subject: 'sent-folder-roundtrip',
        body: 'hello',
      });
    expect(sent.status).toBe(200);
    const createdRow = prisma.emailMessage.create.mock.calls[0][0].data;
    expect(createdRow.direction).toBe('OUTBOUND');

    // 2. Now configure findMany to behave like a real DB: return only
    //    OUTBOUND rows when the where-clause says so.
    prisma.emailMessage.findMany.mockImplementation(({ where }) => {
      const allRows = [
        { id: 1, ...createdRow, contact: null },
        { id: 2, direction: 'INBOUND', subject: 'inbound-noise', contact: null },
      ];
      if (where.direction === 'OUTBOUND') {
        return Promise.resolve(allRows.filter(r => r.direction === 'OUTBOUND'));
      }
      if (where.direction === 'INBOUND') {
        return Promise.resolve(allRows.filter(r => r.direction === 'INBOUND'));
      }
      return Promise.resolve(allRows);
    });

    // 3. Sent folder query returns the OUTBOUND row only.
    const sentRes = await request(app).get('/api/communications/inbox?folder=sent');
    expect(sentRes.status).toBe(200);
    expect(Array.isArray(sentRes.body)).toBe(true);
    expect(sentRes.body.length).toBe(1);
    expect(sentRes.body[0].subject).toBe('sent-folder-roundtrip');
    expect(sentRes.body[0].direction).toBe('OUTBOUND');
  });
});

describe('POST /inbox/mark-all-* — Generic bulk inbox actions', () => {
  test('marks all unread Generic CRM messages across folders and pages as read for the current tenant', async () => {
    prisma.emailMessage.updateMany.mockResolvedValue({ count: 4 });

    const res = await request(makeApp()).post('/api/communications/inbox/mark-all-read');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ updated: 4, read: true });
    expect(prisma.emailMessage.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 1, read: false },
      data: { read: true },
    });
  });

  test('marks all Generic CRM messages across folders and pages as unread', async () => {
    prisma.emailMessage.updateMany.mockResolvedValue({ count: 2 });

    const res = await request(makeApp()).post('/api/communications/inbox/mark-all-unread');

    expect(res.status).toBe(200);
    expect(prisma.emailMessage.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 1 },
      data: { read: false },
    });
  });

  test('supports bulk inbox actions for wellness and travel tenants', async () => {
    prisma.emailMessage.updateMany.mockResolvedValue({ count: 25000 });
    const res = await request(makeApp({ vertical: 'travel' }))
      .post('/api/communications/inbox/mark-all-read');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ updated: 25000, read: true });
    expect(prisma.emailMessage.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 1, direction: 'INBOUND', read: false },
      data: { read: true },
    });
    await request(makeApp({ vertical: 'wellness' }))
      .post('/api/communications/inbox/mark-all-unread');
    expect(prisma.emailMessage.updateMany).toHaveBeenLastCalledWith({
      where: { tenantId: 1, direction: 'INBOUND' },
      data: { read: false },
    });
  });
});

describe('POST /inbox/:id/read - persist unread-dot clearing', () => {
  test('marks own-tenant message read (tenant-scoped updateMany)', async () => {
    prisma.emailMessage.updateMany.mockResolvedValue({ count: 1 });
    const app = makeApp();
    const res = await request(app).post('/api/communications/inbox/42/read');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 42, read: true });
    expect(prisma.emailMessage.updateMany).toHaveBeenCalledWith({
      where: { id: 42, tenantId: 1 },
      data: { read: true },
    });
  });

  test('non-numeric id → 400 INVALID_ID (no DB call)', async () => {
    const app = makeApp();
    const res = await request(app).post('/api/communications/inbox/abc/read');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_ID');
    expect(prisma.emailMessage.updateMany).not.toHaveBeenCalled();
  });

  test('unknown / cross-tenant id → 404 NOT_FOUND', async () => {
    prisma.emailMessage.updateMany.mockResolvedValue({ count: 0 });
    const app = makeApp();
    const res = await request(app).post('/api/communications/inbox/999999/read');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });
});

describe('Generic campaign email tracking', () => {
  const campaignEnrollment = {
    id: 22,
    sequenceId: 12,
    tenantId: 1,
    contact: { id: 8, status: 'Lead' },
    sequence: {
      tenant: { vertical: 'generic' },
      campaigns: [{
        id: 31,
        tenantId: 1,
        sequenceId: 12,
        status: 'Active',
        scheduleFilters: JSON.stringify({
          trigger: [{ field: 'contact.status', op: 'eq', value: 'Lead' }],
        }),
      }],
    },
  };

  test('increments the Generic campaign open count once for its first delivered sequence email', async () => {
    prisma.emailTracking.findUnique.mockResolvedValue({
      trackingId: 'open-track', emailId: 55, tenantId: 1, openedAt: null,
    });
    prisma.emailTracking.updateMany.mockResolvedValue({ count: 1 });
    prisma.emailMessage.findFirst
      .mockResolvedValueOnce({ id: 55, threadId: 'seq-22' })
      .mockResolvedValueOnce({ id: 55 });
    prisma.sequenceEnrollment.findFirst.mockResolvedValue(campaignEnrollment);
    prisma.campaign.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(makeApp()).get('/api/communications/track/open-track/open.gif');

    expect(res.status).toBe(200);
    expect(prisma.campaign.updateMany).toHaveBeenCalledWith({
      where: { id: 31, tenantId: 1, sequenceId: 12 },
      data: { opened: { increment: 1 } },
    });
  });

  test('serializes concurrent clicks on different links of the same email', async () => {
    prisma.emailTracking.findUnique.mockImplementation(async ({ where }) => ({ trackingId: where.trackingId, emailId: 55, tenantId: 1 }));
    let queue = Promise.resolve();
    // Model the database's email-row mutex. Assert the SQL lock itself too.
    prisma.$transaction.mockImplementation(callback => {
      const result = queue.then(() => callback(prisma));
      queue = result.catch(() => {});
      return result;
    });
    let clicked = false;
    prisma.emailTracking.findFirst.mockImplementation(async () => clicked ? { id: 1 } : null);
    prisma.emailTracking.updateMany.mockImplementation(async () => { clicked = true; return { count: 1 }; });
    prisma.emailMessage.findFirst.mockImplementation(async () => ({ id: 55, threadId: 'seq-22' }));
    prisma.sequenceEnrollment.findFirst.mockResolvedValue(campaignEnrollment);
    prisma.campaign.updateMany.mockResolvedValue({ count: 1 });
    await Promise.all(['link-a', 'link-b'].map(id => request(makeApp()).get(`/api/communications/track/${id}/click`).query({ url: 'https://example.com' })));
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prisma.$queryRaw.mock.calls[0][0].join('')).toContain('FOR UPDATE');
    expect(prisma.$queryRaw.mock.calls[0].slice(1)).toEqual([55, 1]);
    expect(prisma.campaign.updateMany).toHaveBeenCalledTimes(1);
  });

  test('increments the Generic campaign click count once for the first clicked link', async () => {
    prisma.emailTracking.findUnique.mockResolvedValue({
      trackingId: 'click-track', emailId: 55, tenantId: 1, clickedAt: null,
    });
    prisma.emailTracking.findFirst.mockResolvedValue(null);
    prisma.emailTracking.updateMany.mockResolvedValue({ count: 1 });
    prisma.emailMessage.findFirst
      .mockResolvedValueOnce({ id: 55, threadId: 'seq-22' })
      .mockResolvedValueOnce({ id: 55 });
    prisma.sequenceEnrollment.findFirst.mockResolvedValue(campaignEnrollment);
    prisma.campaign.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(makeApp())
      .get('/api/communications/track/click-track/click')
      .query({ url: 'https://example.com' })
      .redirects(0);

    expect(res.status).toBe(302);
    expect(prisma.campaign.updateMany).toHaveBeenCalledWith({
      where: { id: 31, tenantId: 1, sequenceId: 12 },
      data: { clicked: { increment: 1 } },
    });
  });
});

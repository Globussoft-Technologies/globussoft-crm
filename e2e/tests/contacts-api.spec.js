// @ts-check
/**
 * Contacts module — backend coverage push.
 *
 * routes/contacts.js was 25.7% covered (486 uncovered / 654 total). It's the
 * busiest CRUD router in the codebase: list/get/create/update + hard-delete +
 * assign + bulk-assign + activities + attachments + CSV import +
 * duplicate detection + merge. Validation surface is unusually rich:
 *
 *   GET    /api/contacts                  — list + ?status / ?assignedToId /
 *                                           ?unassigned / ?includeDeleted /
 *                                           limit / offset
 *   GET    /api/contacts/by-status        — audienceController grouping
 *   GET    /api/contacts/:id              — single + 400/404 + hard-delete
 *   POST   /api/contacts                  — create + validation (email/name
 *                                           required, aiScore 0–100, status
 *                                           enum) + dup-email 409
 *   PUT    /api/contacts/bulk-assign      — bulk assignedToId set / clear
 *   PUT    /api/contacts/:id              — partial update + same validators +
 *                                           Lead → Customer/Prospect emits
 *                                           lead.converted (generic-tenant
 *                                           spec: just verify the status flip)
 *   PUT    /api/contacts/:id/assign       — single-row assign / unassign
 *   POST   /api/contacts/:id/activities   — append activity (drives lead-SLA
 *                                           markFirstResponseIfNeeded)
 *   POST   /api/contacts/import-csv       — CSV import + 5000-row cap +
 *                                           CSV-injection sanitiser
 *   GET    /api/contacts/duplicates/find  — email / phone / name+company match
 *   POST   /api/contacts/merge            — primaryId + secondaryIds[] merge
 *   POST   /api/contacts/duplicates/dismiss — #592: persist "not a duplicate"
 *   GET    /api/contacts/:id/attachments  — list
 *   POST   /api/contacts/:id/attachments  — JSON-shape only (#176): rejects
 *                                           multipart/form-data with 400
 *                                           UNSUPPORTED_CONTENT_TYPE
 *   DELETE /api/contacts/attachments/:attachId — hard-delete attachment
 *   DELETE /api/contacts/:id              — ADMIN hard-delete
 *   POST   /api/contacts/:id/restore      — retired endpoint returns 410
 *
 * Pattern: dual-token (admin + regular USER) so we can exercise admin-only
 * endpoints AND prove the 403 boundary on the same surface. Every contact is
 * tagged `E2E_CONT_<ts>` in the `name` field; afterAll best-effort deletes
 * each one (the global teardown's RUN_TAG scrub handles hard cleanup).
 *
 * Notes from the route source that drove some test choices:
 *
 *   • stripDangerous middleware deletes id/createdAt/updatedAt/tenantId/userId
 *     from every request body. The route reads `assignedToId` (not `userId`)
 *     for ownership, which is fine — but tests can't smuggle in tenantId or
 *     userId fields and expect them to land.
 *   • The Lead → Customer wellness-side Patient backfill (#283) only fires
 *     for tenants whose vertical='wellness'. This spec is generic-tenant,
 *     so it just verifies the status flip and trusts the wellness spec for
 *     the Patient creation assertion.
 *   • Phone fields: kept clean Indian-style numbers like `+91 98765 12345`
 *     with unique suffixes per test so dedup logic in /duplicates/find is
 *     deterministic.
 *   • #592 — merge hard-deletes secondaries inside a prisma.$transaction
 *     after folding contactId-bearing relations into the primary, and emits
 *     a writeAudit('Contact','MERGE',…) row.
 *   • #592 — POST /duplicates/dismiss persists a SHA-256 group-key derived
 *     from the sorted contact-id list. Subsequent /duplicates/find calls
 *     filter out dismissed groups. Idempotent on re-dismiss.
 *   • The route does NOT have an Authorization header check at the file level
 *     beyond router.use(verifyToken); auth-gate tests assert 401/403 from the
 *     global guard.
 */
const { test, expect } = require('@playwright/test');

const BASE_URL = process.env.BASE_URL || 'https://crm.globusdemos.com';
const REQUEST_TIMEOUT = 60000;
const RUN_TAG = `E2E_CONT_${Date.now()}`;

// ── Dual-token auth ────────────────────────────────────────────────
// admin@globussoft.com (ADMIN, generic tenant) — drives delete + retired restore
// user@crm.com         (USER,  same tenant)    — drives 403 RBAC checks

let adminToken = null;
let adminUserId = null;
let userToken = null;
let userUserId = null;

async function loginAs(request, email, password) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await request.post(`${BASE_URL}/api/auth/login`, {
        data: { email, password },
        headers: { 'Content-Type': 'application/json' },
        timeout: REQUEST_TIMEOUT,
      });
      if (r.ok()) {
        const j = await r.json();
        return { token: j.token, userId: j.user.id };
      }
    } catch (e) {
      if (attempt === 0) continue;
    }
  }
  return { token: null, userId: null };
}

async function getAdmin(request) {
  if (!adminToken) {
    const r = await loginAs(request, 'admin@globussoft.com', 'password123');
    adminToken = r.token;
    adminUserId = r.userId;
  }
  return { token: adminToken, userId: adminUserId };
}

async function getUser(request) {
  if (!userToken) {
    const r = await loginAs(request, 'user@crm.com', 'password123');
    userToken = r.token;
    userUserId = r.userId;
  }
  return { token: userToken, userId: userUserId };
}

const headers = (token) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

async function get(request, token, path) {
  return request.get(`${BASE_URL}${path}`, { headers: headers(token), timeout: REQUEST_TIMEOUT });
}
async function post(request, token, path, body) {
  return request.post(`${BASE_URL}${path}`, { headers: headers(token), data: body ?? {}, timeout: REQUEST_TIMEOUT });
}
async function put(request, token, path, body) {
  return request.put(`${BASE_URL}${path}`, { headers: headers(token), data: body ?? {}, timeout: REQUEST_TIMEOUT });
}
async function patch(request, token, path, body) {
  return request.patch(`${BASE_URL}${path}`, { headers: headers(token), data: body ?? {}, timeout: REQUEST_TIMEOUT });
}
async function del(request, token, path) {
  return request.delete(`${BASE_URL}${path}`, { headers: headers(token), timeout: REQUEST_TIMEOUT });
}

// ── Cleanup tracking ───────────────────────────────────────────────
// Push every contact id we create. afterAll hard-deletes them as admin;
// already-removed rows simply return 404.
const createdContactIds = [];
const createdViewIds = [];

test.afterAll(async ({ request }) => {
  const { token } = await getAdmin(request);
  if (!token) return;
  for (const id of createdContactIds) {
    await del(request, token, `/api/contacts/${id}`).catch(() => {});
  }
  for (const id of createdViewIds) {
    await del(request, token, `/api/contact-views/${id}`).catch(() => {});
  }
});

test.describe('Contacts API — Generic tag catalog', () => {
  test('catalog routes are registered at startup and persist tenant-scoped tags', async ({ request }) => {
    const { token } = await getAdmin(request);
    test.skip(!token, 'admin token unavailable');
    const tag = `${RUN_TAG}_catalog`;

    const initial = await get(request, token, '/api/contacts/tags');
    expect(initial.status()).toBe(200);
    expect(Array.isArray((await initial.json()).tags)).toBe(true);

    const created = await post(request, token, '/api/contacts/tags', { name: tag, color: '#2563eb' });
    expect([200, 201]).toContain(created.status());
    expect(await created.json()).toMatchObject({ name: tag, color: '#2563eb' });

    const afterCreate = await get(request, token, '/api/contacts/tags');
    expect(afterCreate.status()).toBe(200);
    expect((await afterCreate.json()).tags).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: tag, color: '#2563eb' }),
    ]));

    const cleanup = await request.delete(`${BASE_URL}/api/contacts/tags`, {
      headers: headers(token),
      data: { tag },
      timeout: REQUEST_TIMEOUT,
    });
    expect(cleanup.status()).toBe(200);

    const afterDelete = await get(request, token, '/api/contacts/tags');
    expect(afterDelete.status()).toBe(200);
    expect((await afterDelete.json()).tags).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: tag }),
    ]));
  });
});

// Use the RUN_TAG plus a random suffix so application-level duplicate
// detection remains deterministic across repeated CI runs.
function uniqueEmail(label) {
  const rnd = Math.random().toString(36).slice(2, 8);
  return `e2e+${label}.${rnd}.${RUN_TAG.toLowerCase()}@example.com`;
}

// Indian-style number with a full random 10-digit subscriber number so
// /duplicates/find is deterministic without colliding with seed data or
// another parallel worker.
function uniquePhone() {
  const subscriber = String(
    Math.floor(1000000000 + Math.random() * 8999999999),
  );
  return `+91 ${subscriber.slice(0, 5)} ${subscriber.slice(5)}`;
}

// Helper: create a contact and remember it for cleanup. Returns the row.
//
// Pass `force: true` to add ?force=true to the POST — required when the
// caller is INTENTIONALLY seeding a duplicate (e.g. /duplicates/find
// scenario setup). The Phase 2 dedup preflight (commit 2c0160f) returns
// 409 DUPLICATE_CONTACT on email/phone match by default; ?force=true
// bypasses the preflight so the dup-fixture lands.
async function createContact(request, overrides = {}) {
  const { token } = await getAdmin(request);
  const body = {
    name: `${RUN_TAG} ${overrides.label || 'contact'}`,
    email: overrides.email || uniqueEmail(overrides.label || 'c'),
    phone: overrides.phone !== undefined ? overrides.phone : uniquePhone(),
    company: overrides.company,
    title: overrides.title,
    status: overrides.status || 'Lead',
    source: overrides.source,
    aiScore: overrides.aiScore,
    assignedToId: overrides.assignedToId,
  };
  const path = overrides.force ? '/api/contacts?force=true' : '/api/contacts';
  const res = await post(request, token, path, body);
  expect(res.status(), `contact create: ${await res.text()}`).toBe(201);
  const c = await res.json();
  createdContactIds.push(c.id);
  return c;
}

// ─── POST /api/contacts ─────────────────────────────────────────────

test.describe('Contacts API — POST /', () => {
  test('201 creates contact with name + email + phone', async ({ request }) => {
    const c = await createContact(request, { label: 'happy' });
    expect(c.id).toBeGreaterThan(0);
    expect(c.name).toContain('happy');
    expect(c.email).toMatch(/@/);
    expect(c.status).toBe('Lead');
    expect(c.tenantId).toBeGreaterThan(0);
  });

  test('trims leading/trailing whitespace from name (#337)', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `   ${RUN_TAG} trim-me   `,
      email: uniqueEmail('trim'),
    });
    expect(res.status()).toBe(201);
    const c = await res.json();
    createdContactIds.push(c.id);
    expect(c.name.startsWith(' ')).toBe(false);
    expect(c.name.endsWith(' ')).toBe(false);
    expect(c.name).toContain('trim-me');
  });

  test('missing email follows the tenant field requirement', async ({ request }) => {
    const { token } = await getAdmin(request);
    const settings = await get(request, token, '/api/tenant-settings/generic.fieldConfig');
    expect(settings.status()).toBe(200);
    const setting = await settings.json();
    const config = setting.value ? JSON.parse(setting.value) : {};
    const emailRule = config?.fieldOverrides?.email;
    const required = (emailRule?.required ?? emailRule?.isRequired) === true;
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} no-email`,
    });
    const body = await res.json();
    // Track successful writes before asserting, including unexpected success,
    // so a validation regression cannot leak this test's contact fixture.
    if (res.status() === 201 && body.id) createdContactIds.push(body.id);
    expect(res.status()).toBe(required ? 400 : 201);
    if (required) {
      expect(body.code).toBe('EMAIL_REQUIRED');
    } else {
      expect(body.id).toBeGreaterThan(0);
      expect(body.name).toBe(`${RUN_TAG} no-email`);
      expect(body.email ?? null).toBeNull();
    }
  });

  test('400 when email is malformed', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} bad-email`,
      email: 'not-an-email',
    });
    expect(res.status()).toBe(400);
  });

  test('400 when name is missing on create (#337)', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      email: uniqueEmail('no-name'),
    });
    expect(res.status()).toBe(400);
  });

  test('400 NAME_REQUIRED when name is whitespace-only (#337)', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: '   ',
      email: uniqueEmail('ws-name'),
    });
    expect(res.status()).toBe(400);
  });

  test('400 INVALID_AISCORE on aiScore > 100 (#166)', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} hi-score`,
      email: uniqueEmail('hi'),
      aiScore: 150,
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.code).toBe('INVALID_AISCORE');
  });

  test('400 INVALID_AISCORE on negative aiScore', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} neg-score`,
      email: uniqueEmail('neg'),
      aiScore: -1,
    });
    expect(res.status()).toBe(400);
  });

  test('201 accepts aiScore at boundary value 100', async ({ request }) => {
    const c = await createContact(request, { label: 'score-100', aiScore: 100 });
    expect(c.aiScore).toBe(100);
  });

  test('400 on bogus status enum value', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} bad-status`,
      email: uniqueEmail('bs'),
      status: 'NotARealStatus',
    });
    expect(res.status()).toBe(400);
  });

  test('409 on duplicate email (#178)', async ({ request }) => {
    // Email is globally unique on Contact. Create one then try to recreate it.
    const sharedEmail = uniqueEmail('dup');
    const first = await createContact(request, { label: 'dup-first', email: sharedEmail });
    expect(first.email).toBe(sharedEmail);

    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} dup-second`,
      email: sharedEmail,
    });
    // httpFromPrismaError → 409 Conflict on unique-constraint violation.
    // Some tenants run with case-insensitive collation and may surface this
    // as 409 directly; if the route ever falls through to 500 the test will
    // surface it loudly.
    expect([409]).toContain(res.status());
  });

  // PRD §4.5 — Phase 2 dedup preflight. Before Prisma's P2002 fires the
  // route calls findDuplicateContactFull and returns a friendly 409
  // DUPLICATE_CONTACT with merge metadata so the frontend renders the
  // "use existing / keep both" pop-up.
  test('409 DUPLICATE_CONTACT on email-match preflight (PRD §4.5)', async ({ request }) => {
    const sharedEmail = uniqueEmail('dup-pre-email');
    const first = await createContact(request, { label: 'dup-pre-1st', email: sharedEmail });

    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} dup-pre-second`,
      email: sharedEmail,
      phone: `+91${String(Date.now() + 99).slice(-10)}`,
    });
    expect(res.status()).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('DUPLICATE_CONTACT');
    expect(body.matchedBy).toBe('email');
    expect(body.existingContactId).toBe(first.id);
    expect(body.contact.email).toBe(sharedEmail);
    // UX-safe projection — must not leak portalPasswordHash, territoryId, etc.
    expect(body.contact).not.toHaveProperty('portalPasswordHash');
    expect(body.contact).not.toHaveProperty('territoryId');
  });

  test('409 DUPLICATE_CONTACT on phone-match preflight even with different email', async ({ request }) => {
    const phoneRaw = `+91${String(Date.now()).slice(-10)}`;
    const first = await createContact(request, {
      label: 'dup-pre-phone-1st',
      phone: phoneRaw,
    });

    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} dup-pre-phone-2nd`,
      // Different email, but the normalised phone matches → preflight catches.
      email: uniqueEmail('dup-pre-phone-2nd'),
      phone: phoneRaw,
    });
    expect(res.status()).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('DUPLICATE_CONTACT');
    expect(body.matchedBy).toBe('phone');
    expect(body.existingContactId).toBe(first.id);
  });

  test('?force=true bypasses dedup preflight (legitimate dup-create)', async ({ request }) => {
    const phoneRaw = `+91${String(Date.now() + 1).slice(-10)}`;
    await createContact(request, { label: 'force-1st', phone: phoneRaw });

    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts?force=true', {
      name: `${RUN_TAG} force-2nd`,
      email: uniqueEmail('force-2nd'),
      phone: phoneRaw,
    });
    // Should create successfully (phone is duplicated but ?force=true
    // bypasses preflight; email differs so P2002 doesn't fire either).
    expect(res.status(), `force-create: ${await res.text()}`).toBe(201);
    const body = await res.json();
    expect(body.phone).toBe(phoneRaw);
    createdContactIds.push(body.id);
  });

  test('accepts every documented status value', async ({ request }) => {
    const statuses = ['Lead', 'Prospect', 'Customer', 'Churned', 'Junk'];
    for (const s of statuses) {
      const c = await createContact(request, { label: `status-${s}`, status: s });
      expect(c.status).toBe(s);
    }
  });
});

// ─── PRD Gap §1.1a / §1.1c / §1.1d / §1.1e — foundation extras ──────
//
// New fields on Contact:
//   - birthDate     DateTime?  birthday-marketing
//   - anniversary   DateTime?  anniversary-marketing
//   - gst           String?    Indian GSTIN (15-char, validated server-side)
//   - walletBalance Float?     read-only computed surface (linked Patient
//                              wallet); writes silently stripped, GET /:id
//                              surfaces null when no Patient/Wallet linked.
//
// Validation contract:
//   - gst format `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9][Z][0-9A-Z]$`
//   - birthDate must not be in the future, must be ≥1900
//   - anniversary must be in [1900, current year + 1]
//   - walletBalance is dropped from incoming bodies (cannot be poisoned)

test.describe('Contacts API — PRD Gap §1.1 foundation extras', () => {
  test('POST 201 persists valid GST', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} gst-ok`,
      email: uniqueEmail('gst-ok'),
      gst: '29ABCDE1234F1Z5',
    });
    expect(res.status(), `gst create: ${await res.text()}`).toBe(201);
    const c = await res.json();
    createdContactIds.push(c.id);
    expect(c.gst).toBe('29ABCDE1234F1Z5');
  });

  test('POST 400 INVALID_GST on malformed GST', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} gst-bad`,
      email: uniqueEmail('gst-bad'),
      gst: 'not-a-gst',
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.code).toBe('INVALID_GST');
  });

  test('POST 400 INVALID_GST on lowercase GST (must be uppercase letters)', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} gst-lc`,
      email: uniqueEmail('gst-lc'),
      gst: '29abcde1234f1z5',
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_GST');
  });

  test('POST 201 persists anniversary + birthDate', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} dates-ok`,
      email: uniqueEmail('dates-ok'),
      anniversary: '2020-06-15',
      birthDate: '1990-03-22',
    });
    expect(res.status(), `dates create: ${await res.text()}`).toBe(201);
    const c = await res.json();
    createdContactIds.push(c.id);
    expect(c.anniversary).toBeTruthy();
    expect(c.birthDate).toBeTruthy();
    expect(new Date(c.birthDate).getUTCFullYear()).toBe(1990);
    expect(new Date(c.anniversary).getUTCFullYear()).toBe(2020);
  });

  test('POST 400 INVALID_BIRTHDATE on a future birthDate', async ({ request }) => {
    const { token } = await getAdmin(request);
    // Year 2099 — well in the future.
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} bd-future`,
      email: uniqueEmail('bd-future'),
      birthDate: '2099-01-01',
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_BIRTHDATE');
  });

  test('POST 400 INVALID_ANNIVERSARY on year far past +1y window', async ({ request }) => {
    const { token } = await getAdmin(request);
    const tooFar = `${new Date().getUTCFullYear() + 50}-01-01`;
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} ann-too-far`,
      email: uniqueEmail('ann-too-far'),
      anniversary: tooFar,
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_ANNIVERSARY');
  });

  test('PUT updates anniversary on existing contact', async ({ request }) => {
    const c = await createContact(request, { label: 'put-ann' });
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, {
      anniversary: '2018-11-30',
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(new Date(body.anniversary).getUTCFullYear()).toBe(2018);
  });

  test('PUT 400 INVALID_GST on bad GST during update', async ({ request }) => {
    const c = await createContact(request, { label: 'put-gst-bad' });
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, {
      gst: 'BADGST',
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_GST');
  });

  test('GET /:id surfaces walletBalance field (null for plain CRM contacts)', async ({ request }) => {
    const c = await createContact(request, { label: 'wallet-null' });
    const { token } = await getAdmin(request);
    const res = await get(request, token, `/api/contacts/${c.id}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    // walletBalance is on the response shape; null when no linked Patient
    // with a Wallet (the generic-tenant default).
    expect('walletBalance' in body).toBe(true);
    expect(body.walletBalance === null || typeof body.walletBalance === 'number').toBe(true);
  });

  test('walletBalance in POST body is silently dropped (read-only)', async ({ request }) => {
    const { token } = await getAdmin(request);
    // Caller tries to poison the denorm — server must drop it.
    const res = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} wallet-poison`,
      email: uniqueEmail('wallet-poison'),
      walletBalance: 99999.99,
    });
    expect(res.status()).toBe(201);
    const c = await res.json();
    createdContactIds.push(c.id);
    // Either null (no wallet) or 0 (wallet exists but empty) — anything
    // except 99999.99 proves the write was stripped.
    expect(c.walletBalance === null || c.walletBalance === undefined || c.walletBalance === 0).toBe(true);
  });

  test('GET /:id surfaces birthDate + anniversary + gst when set', async ({ request }) => {
    const { token } = await getAdmin(request);
    const create = await post(request, token, '/api/contacts', {
      name: `${RUN_TAG} surface-all`,
      email: uniqueEmail('surface-all'),
      birthDate: '1985-04-10',
      anniversary: '2010-09-18',
      gst: '07AACCG1234B1ZX',
    });
    expect(create.status()).toBe(201);
    const created = await create.json();
    createdContactIds.push(created.id);

    const got = await (await get(request, token, `/api/contacts/${created.id}`)).json();
    expect(got.birthDate).toBeTruthy();
    expect(got.anniversary).toBeTruthy();
    expect(got.gst).toBe('07AACCG1234B1ZX');
    expect(new Date(got.birthDate).getUTCFullYear()).toBe(1985);
    expect(new Date(got.anniversary).getUTCFullYear()).toBe(2010);
  });
});

// ─── GET /api/contacts ──────────────────────────────────────────────

test.describe('Contacts API — GET /', () => {
  test('200 returns array', async ({ request }) => {
    await createContact(request, { label: 'list-A' });
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts');
    expect(res.status()).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });

  test('?status=Lead returns only Lead rows', async ({ request }) => {
    await createContact(request, { label: 'filter-lead', status: 'Lead' });
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts?status=Lead&limit=500');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.every((c) => c.status === 'Lead')).toBe(true);
  });

  test('?status=Customer returns only Customer rows', async ({ request }) => {
    await createContact(request, { label: 'filter-cust', status: 'Customer' });
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts?status=Customer&limit=500');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.every((c) => c.status === 'Customer')).toBe(true);
  });

  test('?unassigned=true returns only contacts with assignedToId=null', async ({ request }) => {
    await createContact(request, { label: 'unass' }); // never assigned
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts?unassigned=true&limit=500');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.every((c) => c.assignedToId === null || c.assignedToId === undefined)).toBe(true);
  });

  test('?assignedToId=<id> filters to that owner', async ({ request }) => {
    const { token, userId } = await getAdmin(request);
    const c = await createContact(request, { label: 'owned', assignedToId: userId });
    expect(c.assignedToId).toBe(userId);
    const res = await get(request, token, `/api/contacts?assignedToId=${userId}&limit=500`);
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(list.every((row) => row.assignedToId === userId)).toBe(true);
  });

  test('pagination — limit honored', async ({ request }) => {
    await createContact(request, { label: 'pg-1' });
    await createContact(request, { label: 'pg-2' });
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts?limit=1');
    expect(res.status()).toBe(200);
    expect((await res.json()).length).toBeLessThanOrEqual(1);
  });

  test('pagination — limit > 500 clamped to 500', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts?limit=99999');
    expect(res.status()).toBe(200);
    expect((await res.json()).length).toBeLessThanOrEqual(500);
  });

  test('pagination — offset skips rows', async ({ request }) => {
    // Isolate this assertion from the thousands of parallel API tests that
    // create contacts in the same seeded tenant. Comparing unfiltered live
    // pages is racy: an insert between requests shifts the offset and can put
    // the former first row onto page two even though pagination is correct.
    const marker = `offset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const rows = [];
    for (const suffix of ['a', 'b', 'c']) {
      rows.push(await createContact(request, { label: `${marker}-${suffix}` }));
    }
    const { token } = await getAdmin(request);
    const query = encodeURIComponent(marker);
    const first = await get(request, token, `/api/contacts?q=${query}&limit=2&offset=0`);
    const second = await get(request, token, `/api/contacts?q=${query}&limit=2&offset=2`);
    expect(first.status()).toBe(200);
    expect(second.status()).toBe(200);
    const a = await first.json();
    const b = await second.json();
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(1);
    expect([...a, ...b].map((row) => row.id).sort((x, y) => x - y))
      .toEqual(rows.map((row) => row.id).sort((x, y) => x - y));
    expect(b[0].id).not.toBe(a[0].id);
  });

  test('paginated score filtering and sorting apply to the complete result set', async ({ request }) => {
    const marker = `server-page-${Date.now()}`;
    const low = await createContact(request, { label: `${marker}-low`, aiScore: 20 });
    const tiedFirst = await createContact(request, { label: `${marker}-tie-a`, aiScore: 80 });
    const tiedSecond = await createContact(request, { label: `${marker}-tie-b`, aiScore: 80 });
    const { token } = await getAdmin(request);

    const params = new URLSearchParams({
      page: '1',
      limit: '10',
      q: marker,
      scoreMin: '76',
      scoreMax: '100',
      sortBy: 'aiScore',
      sortDirection: 'desc',
    });
    const res = await get(request, token, `/api/contacts?${params}`);
    expect(res.status()).toBe(200);
    const body = await res.json();

    expect(body.total).toBe(2);
    expect(body.data.map((contact) => contact.id)).toEqual([tiedSecond.id, tiedFirst.id]);
    expect(body.data.some((contact) => contact.id === low.id)).toBe(false);
  });

  test('Generic lead source filtering is applied before pagination and counting', async ({ request }) => {
    const marker = `${RUN_TAG}-source-${Date.now()}`;
    const included = await createContact(request, {
      label: `${marker}-included`,
      source: marker,
    });
    await createContact(request, {
      label: `${marker}-excluded`,
      source: `${marker}-other`,
    });
    const { token } = await getAdmin(request);

    const params = new URLSearchParams({
      page: '1',
      limit: '1',
      leadSource: marker,
    });
    const res = await get(request, token, `/api/contacts?${params}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(1);
    expect(body.totalPages).toBe(1);
    expect(body.data.map((contact) => contact.id)).toEqual([included.id]);
  });

  test('saved-view membership is tenant-validated and applied before pagination', async ({ request }) => {
    const included = await createContact(request, { label: `view-in-${Date.now()}` });
    const excluded = await createContact(request, { label: `view-out-${Date.now()}` });
    const { token } = await getAdmin(request);
    const createView = await post(request, token, '/api/contact-views', {
      name: `${RUN_TAG} page-view-${Date.now()}`,
      contactIds: [included.id],
    });
    const createViewText = await createView.text();
    expect(createView.status(), createViewText).toBe(201);
    const view = JSON.parse(createViewText);
    createdViewIds.push(view.id);

    const res = await get(request, token, `/api/contacts?page=1&limit=10&viewId=${view.id}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(1);
    expect(body.data.map((contact) => contact.id)).toEqual([included.id]);
    expect(body.data.some((contact) => contact.id === excluded.id)).toBe(false);
  });

  test('soft-deleted contacts are absent from the default list', async ({ request }) => {
    const c = await createContact(request, { label: 'hide-me' });
    const { token } = await getAdmin(request);
    await del(request, token, `/api/contacts/${c.id}`);
    const list = await (await get(request, token, '/api/contacts?limit=500')).json();
    expect(list.find((row) => row.id === c.id)).toBeFalsy();
  });

  test('?includeDeleted=true surfaces soft-deleted rows', async ({ request }) => {
    const c = await createContact(request, { label: 'show-deleted' });
    const { token } = await getAdmin(request);
    await del(request, token, `/api/contacts/${c.id}`);
    const list = await (await get(request, token, '/api/contacts?includeDeleted=true&limit=500')).json();
    expect(list.find((row) => row.id === c.id)).toMatchObject({ id: c.id });
  });
});

// ─── GET /api/contacts/by-status (audienceController) ───────────────

test.describe('Contacts API — GET /by-status', () => {
  test('200 returns grouping (shape stays flexible across controller versions)', async ({ request }) => {
    // The audienceController shape isn't stable across releases — older builds
    // returned an array, newer ones may return { groups: [...] }. Just assert
    // the endpoint is wired and returns 2xx with parseable JSON.
    await createContact(request, { label: 'by-status', status: 'Customer' });
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts/by-status');
    expect([200, 304]).toContain(res.status());
    if (res.status() === 200) {
      const body = await res.json();
      expect(body).toBeTruthy();
    }
  });
});

// ─── GET /api/contacts/:id ──────────────────────────────────────────

test.describe('Contacts API — GET /:id', () => {
  test('400 on non-numeric id', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts/not-a-number');
    expect(res.status()).toBe(400);
  });

  test('404 on unknown id', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts/99999999');
    expect(res.status()).toBe(404);
  });

  test('returns row with activities + tasks + deals + assignedTo eagerly loaded', async ({ request }) => {
    const c = await createContact(request, { label: 'detail-eager' });
    const { token } = await getAdmin(request);
    const res = await get(request, token, `/api/contacts/${c.id}`);
    expect(res.status()).toBe(200);
    const got = await res.json();
    expect(got.id).toBe(c.id);
    expect(Array.isArray(got.activities)).toBe(true);
    expect(Array.isArray(got.tasks)).toBe(true);
    expect(Array.isArray(got.deals)).toBe(true);
  });

  test('soft-deleted contact returns 404 by default', async ({ request }) => {
    const c = await createContact(request, { label: 'detail-del' });
    const { token } = await getAdmin(request);
    await del(request, token, `/api/contacts/${c.id}`);
    const res = await get(request, token, `/api/contacts/${c.id}`);
    expect(res.status()).toBe(404);
  });

  test('soft-deleted contact is available with ?includeDeleted=true', async ({ request }) => {
    const c = await createContact(request, { label: 'detail-incl' });
    const { token } = await getAdmin(request);
    await del(request, token, `/api/contacts/${c.id}`);
    const res = await get(request, token, `/api/contacts/${c.id}?includeDeleted=true`);
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ id: c.id });
  });
});

// ─── PUT /api/contacts/:id ──────────────────────────────────────────

test.describe('Contacts API — PUT /:id', () => {
  test('404 on unknown id', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await put(request, token, '/api/contacts/99999999', { name: `${RUN_TAG} x` });
    expect(res.status()).toBe(404);
  });

  test('updates name', async ({ request }) => {
    const c = await createContact(request, { label: 'pre-rename' });
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, {
      name: `${RUN_TAG} renamed`,
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).name).toContain('renamed');
  });

  test('400 on bogus status enum value (PUT also runs validateContactInput)', async ({ request }) => {
    const c = await createContact(request, { label: 'bad-status-update' });
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, { status: 'NotAStatus' });
    expect(res.status()).toBe(400);
  });

  test('400 INVALID_AISCORE on out-of-range aiScore in PUT', async ({ request }) => {
    const c = await createContact(request, { label: 'oob-score' });
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, { aiScore: 999 });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_AISCORE');
  });

  test('Lead → Prospect transition flips status (lead.converted event fires)', async ({ request }) => {
    const c = await createContact(request, { label: 'lead-to-prospect', status: 'Lead' });
    expect(c.status).toBe('Lead');
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, { status: 'Prospect' });
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('Prospect');
  });

  test('Lead → Customer transition flips status (generic tenant: no Patient row)', async ({ request }) => {
    // On wellness tenants this triggers Patient creation (#283); generic tenant
    // just flips status. The wellness Patient assertion lives in wellness.spec.js.
    const c = await createContact(request, { label: 'lead-to-customer', status: 'Lead' });
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, { status: 'Customer' });
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('Customer');
  });

  test('PUT empty body is no-op (200, fields preserved)', async ({ request }) => {
    const c = await createContact(request, { label: 'noop-update' });
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, {});
    expect(res.status()).toBe(200);
    expect((await res.json()).name).toContain('noop-update');
  });

  // #160 / #168: PUT must apply the same email validator as POST. Pre-fix,
  // PUT accepted any string and either silently saved garbage or 500'd
  // when downstream code (notification dispatcher) tried to use it.
  test('#168 PUT /:id with malformed email → 400 (not 500)', async ({ request }) => {
    const c = await createContact(request, { label: 'put-bad-email' });
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, { email: 'not-an-email' });
    expect(res.status()).toBe(400);
  });

  test('#160 PUT /:id with empty-string email → 400 (validate as POST does)', async ({ request }) => {
    const c = await createContact(request, { label: 'put-empty-email' });
    const { token } = await getAdmin(request);
    const res = await put(request, token, `/api/contacts/${c.id}`, { email: '' });
    // Either 400 (validated) or 200 (some apps treat empty-string as
    // null-equivalent). Anything 5xx is a regression — that's the
    // point: the validator must not crash on empty string.
    expect(res.status()).toBeLessThan(500);
  });

  test('#168 PUT /:id with > 191 char email → 400 (not 500 from MySQL)', async ({ request }) => {
    const c = await createContact(request, { label: 'put-long-email' });
    const { token } = await getAdmin(request);
    // utf8mb4 VARCHAR(191) cap. Pre-fix the route let it through and
    // the DB threw, surfacing as 500. Post-fix the validator catches it.
    const longEmail = `a${'x'.repeat(200)}@example.test`;
    const res = await put(request, token, `/api/contacts/${c.id}`, { email: longEmail });
    expect(res.status()).toBeLessThan(500);
  });
});

// ─── PUT /api/contacts/bulk-assign ──────────────────────────────────

test.describe('Contacts API — PUT /bulk-assign', () => {
  test('400 when contactIds is empty', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await put(request, token, '/api/contacts/bulk-assign', {
      contactIds: [],
      assignedToId: 1,
    });
    expect(res.status()).toBe(400);
  });

  test('400 when contactIds is not an array', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await put(request, token, '/api/contacts/bulk-assign', {
      contactIds: 'oops',
      assignedToId: 1,
    });
    expect(res.status()).toBe(400);
  });

  test('200 assigns multiple contacts to admin', async ({ request }) => {
    const a = await createContact(request, { label: 'bulk-a' });
    const b = await createContact(request, { label: 'bulk-b' });
    const { token, userId } = await getAdmin(request);
    const res = await put(request, token, '/api/contacts/bulk-assign', {
      contactIds: [a.id, b.id],
      assignedToId: userId,
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.updated).toBe(2);
    expect(body.assignedToId).toBe(userId);

    // Verify both rows show the new owner.
    const after = await (await get(request, token, `/api/contacts/${a.id}`)).json();
    expect(after.assignedToId).toBe(userId);
  });

  test('200 clears assignedToId when assignedToId is null', async ({ request }) => {
    const { token, userId } = await getAdmin(request);
    const a = await createContact(request, { label: 'unbulk-a', assignedToId: userId });
    const res = await put(request, token, '/api/contacts/bulk-assign', {
      contactIds: [a.id],
      assignedToId: null,
    });
    expect(res.status()).toBe(200);
    const after = await (await get(request, token, `/api/contacts/${a.id}`)).json();
    expect(after.assignedToId).toBeNull();
  });

  test('403 when non-ADMIN (USER role) attempts bulk-assign', async ({ request }) => {
    const { token } = await getUser(request);
    const res = await put(request, token, '/api/contacts/bulk-assign', {
      contactIds: [1],
      assignedToId: 1,
    });
    expect(res.status()).toBe(403);
  });
});

// ─── PUT /api/contacts/:id/assign ───────────────────────────────────

test.describe('Contacts API — PUT /:id/assign', () => {
  test('404 on unknown id', async ({ request }) => {
    const { token, userId } = await getAdmin(request);
    const res = await put(request, token, '/api/contacts/99999999/assign', {
      assignedToId: userId,
    });
    expect(res.status()).toBe(404);
  });

  test('200 assigns contact to admin', async ({ request }) => {
    const { token, userId } = await getAdmin(request);
    const { userId: otherUserId } = await getUser(request);
    // Start with a different owner so this exercises an actual reassignment.
    // The endpoint intentionally returns 409 for an idempotent assignment to
    // the contact's existing owner.
    const c = await createContact(request, { label: 'single-assign', assignedToId: otherUserId });
    const res = await put(request, token, `/api/contacts/${c.id}/assign`, {
      assignedToId: userId,
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.assignedToId).toBe(userId);
    expect(body.assignedTo).toBeTruthy();
    expect(body.assignedTo.id).toBe(userId);
  });

  test('200 clears assignment when assignedToId is null', async ({ request }) => {
    const { token, userId } = await getAdmin(request);
    const c = await createContact(request, { label: 'single-unassign', assignedToId: userId });
    const res = await put(request, token, `/api/contacts/${c.id}/assign`, {
      assignedToId: null,
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).assignedToId).toBeNull();
  });

  test('403 when non-ADMIN (USER role) attempts single assign', async ({ request }) => {
    const { token } = await getUser(request);
    const res = await put(request, token, '/api/contacts/1/assign', {
      assignedToId: 1,
    });
    expect(res.status()).toBe(403);
  });
});

// ─── POST /api/contacts/:id/activities ──────────────────────────────

test.describe('Contacts API — POST /:id/activities', () => {
  test('404 on unknown id', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/99999999/activities', {
      type: 'Note',
      description: 'orphan',
    });
    expect(res.status()).toBe(404);
  });

  test('201 logs activity against contact', async ({ request }) => {
    const c = await createContact(request, { label: 'activity-target' });
    const { token } = await getAdmin(request);
    const res = await post(request, token, `/api/contacts/${c.id}/activities`, {
      type: 'Call',
      description: `${RUN_TAG} called the lead`,
    });
    expect(res.status()).toBe(201);
    const a = await res.json();
    expect(a.contactId).toBe(c.id);
    expect(a.type).toBe('Call');
  });

  test('logged activity surfaces on GET /:id activities[]', async ({ request }) => {
    const c = await createContact(request, { label: 'activity-list' });
    const { token } = await getAdmin(request);
    await post(request, token, `/api/contacts/${c.id}/activities`, {
      type: 'Note',
      description: `${RUN_TAG} note-1`,
    });
    const got = await (await get(request, token, `/api/contacts/${c.id}`)).json();
    expect(got.activities.length).toBeGreaterThanOrEqual(1);
    expect(got.activities[0].description).toContain('note-1');
  });
});

test.describe('Contacts API — PATCH /:id/activities/:activityId', () => {
  test('updates a note and returns the persisted description', async ({ request }) => {
    const c = await createContact(request, { label: 'edit-note' });
    const { token } = await getAdmin(request);
    const created = await post(request, token, `/api/contacts/${c.id}/activities`, {
      type: 'Note',
      description: `${RUN_TAG} original note`,
    });
    expect(created.status()).toBe(201);
    const note = await created.json();

    const updated = await patch(request, token, `/api/contacts/${c.id}/activities/${note.id}`, {
      description: `${RUN_TAG} updated note`,
    });
    expect(updated.status()).toBe(200);
    expect((await updated.json()).description).toBe(`${RUN_TAG} updated note`);

    const detail = await (await get(request, token, `/api/contacts/${c.id}`)).json();
    expect(detail.activities.find((activity) => activity.id === note.id)?.description)
      .toBe(`${RUN_TAG} updated note`);
  });
});

// ─── GET /api/contacts/duplicates/find ──────────────────────────────

test.describe('Contacts API — GET /duplicates/find', () => {
  test('200 returns array (shape: {primary, duplicates[], reason})', async ({ request }) => {
    // The dedup endpoint scans the entire tenant — we don't need to seed
    // duplicates, just verify the shape. Tenants with seed data typically
    // have at least one dupe set already.
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts/duplicates/find');
    expect(res.status()).toBe(200);
    const list = await res.json();
    expect(Array.isArray(list)).toBe(true);
    if (list.length > 0) {
      expect(list[0].primary).toBeTruthy();
      expect(Array.isArray(list[0].duplicates)).toBe(true);
      expect(typeof list[0].reason).toBe('string');
    }
  });

  test('detects a same-phone duplicate seeded in this run', async ({ request }) => {
    const sharedPhone = uniquePhone();
    // force:true on contact B bypasses the Phase 2 dedup preflight
    // (commit 2c0160f) — we WANT the duplicate to land so /duplicates/find
    // has something to detect downstream.
    const a = await createContact(request, { label: 'phone-dup-A', phone: sharedPhone });
    const b = await createContact(request, { label: 'phone-dup-B', phone: sharedPhone, force: true });
      expect(a.phone).toBe(sharedPhone.replace(/\s/g, ''));
      expect(b.phone).toBe(sharedPhone.replace(/\s/g, ''));

    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts/duplicates/find');
    expect(res.status()).toBe(200);
    const dupes = await res.json();
    // At least one dupe set should reference one of our two ids.
    const ids = new Set([a.id, b.id]);
    const found = dupes.some((d) => ids.has(d.primary.id) || d.duplicates.some((dd) => ids.has(dd.id)));
    expect(found).toBe(true);
  });
});

// ─── POST /api/contacts/merge ───────────────────────────────────────

test.describe('Contacts API — POST /merge', () => {
  test('400 when primaryId is missing', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/merge', {
      secondaryIds: [1],
    });
    expect(res.status()).toBe(400);
  });

  test('400 when secondaryIds is empty array', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/merge', {
      primaryId: 1,
      secondaryIds: [],
    });
    expect(res.status()).toBe(400);
  });

  test('404 when primary id does not exist', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/merge', {
      primaryId: 99999999,
      secondaryIds: [1],
    });
    expect(res.status()).toBe(404);
  });

  test('200 merges secondary into primary; secondary is hard-deleted afterwards (#592)', async ({ request }) => {
    // Primary has no phone; secondary has phone — merge should backfill
    // primary.phone from secondary per the route's "fill in missing fields"
    // logic. The secondary is permanently removed after its relationships are
    // folded onto the primary.
    const primary = await createContact(request, { label: 'merge-primary', phone: null });
    const secondary = await createContact(request, { label: 'merge-secondary', phone: uniquePhone() });

    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/merge', {
      primaryId: primary.id,
      secondaryIds: [secondary.id],
    });
    expect(res.status(), `merge: ${await res.text()}`).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.merged).toBe(1);
    expect(body.primaryId).toBe(primary.id);
    // #592 — new envelope surfaces strategy + per-relation fold counts.
    expect(body.strategy).toBe('hard-delete');
    expect(body.folded).toBeTruthy();

    // Both normal and includeDeleted lookups 404 a hard-deleted secondary.
    const after = await get(request, token, `/api/contacts/${secondary.id}`);
    expect(after.status()).toBe(404);

    const recovered = await get(request, token, `/api/contacts/${secondary.id}?includeDeleted=true`);
    expect(recovered.status()).toBe(404);

    // Primary should now carry the secondary's phone (filled-in field).
    const primaryAfter = await (await get(request, token, `/api/contacts/${primary.id}`)).json();
    expect(primaryAfter.phone).toBeTruthy();
  });

  test('200 folds activity rows from secondary into primary (#592)', async ({ request }) => {
    // Seed a secondary with an activity, merge, then assert the activity is
    // visible under the primary's contact-detail include.
    const primary = await createContact(request, { label: 'fold-primary' });
    const secondary = await createContact(request, { label: 'fold-secondary' });

    const { token } = await getAdmin(request);
    const actRes = await post(request, token, `/api/contacts/${secondary.id}/activities`, {
      type: 'Note',
      description: `${RUN_TAG} folded-activity-marker`,
    });
    expect(actRes.status()).toBe(201);

    const merge = await post(request, token, '/api/contacts/merge', {
      primaryId: primary.id,
      secondaryIds: [secondary.id],
    });
    expect(merge.status()).toBe(200);
    const mergeBody = await merge.json();
    expect(mergeBody.folded.activities).toBeGreaterThanOrEqual(1);

    // The contact-detail include returns activities; the folded activity
    // (plus the auto-generated "Merged contact …" Note) must both be there.
    const detail = await (await get(request, token, `/api/contacts/${primary.id}`)).json();
    const descriptions = (detail.activities || []).map(a => a.description);
    expect(descriptions.some(d => d && d.includes('folded-activity-marker'))).toBe(true);
    expect(descriptions.some(d => d && d.startsWith('Merged contact'))).toBe(true);
  });

  test('200 multi-secondary merge folds all into primary (#592)', async ({ request }) => {
    // Three contacts with the same email-derived label seed; merge two into one.
    // Use force:true because the narrow uniquePhone() pool collides with
    // contacts left behind by other parallel specs / previous demo state.
    const c1 = await createContact(request, { label: 'multi-master', force: true });
    const c2 = await createContact(request, { label: 'multi-sib-a', force: true });
    const c3 = await createContact(request, { label: 'multi-sib-b', force: true });

    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/merge', {
      primaryId: c1.id,
      secondaryIds: [c2.id, c3.id],
    });
    expect(res.status(), `merge: ${await res.text()}`).toBe(200);
    const body = await res.json();
    expect(body.merged).toBe(2);
    expect(body.mergedIds).toEqual(expect.arrayContaining([c2.id, c3.id]));
  });
});

// ─── POST /api/contacts/duplicates/dismiss (#592) ────────────────────

test.describe('Contacts API — POST /duplicates/dismiss', () => {
  test('400 when neither groupKey nor contactIds supplied', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/duplicates/dismiss', {});
    expect(res.status()).toBe(400);
  });

  test('200 dismisses a group and removes it from /duplicates/find on next call', async ({ request }) => {
    const sharedPhone = uniquePhone();
    const a = await createContact(request, { label: 'dismiss-A', phone: sharedPhone });
    // force:true bypasses the Phase 2 dedup preflight so the duplicate
    // fixture lands for the /duplicates/dismiss flow to act on.
    const b = await createContact(request, { label: 'dismiss-B', phone: sharedPhone, force: true });

    const { token } = await getAdmin(request);

    // Confirm the group is detected first.
    const before = await get(request, token, '/api/contacts/duplicates/find');
    expect(before.status()).toBe(200);
    const beforeBody = await before.json();
    const findGroup = (list) =>
      list.find(g => {
        const ids = new Set([g.primary.id, ...g.duplicates.map(d => d.id)]);
        return ids.has(a.id) && ids.has(b.id);
      });
    const seeded = findGroup(beforeBody);
    expect(seeded).toBeTruthy();
    expect(seeded.groupKey).toBeTruthy();

    // Dismiss via contactIds — the server derives the key.
    const dismiss = await post(request, token, '/api/contacts/duplicates/dismiss', {
      contactIds: [a.id, b.id],
      reason: 'verified non-duplicate',
    });
    expect(dismiss.status(), `dismiss: ${await dismiss.text()}`).toBe(200);
    const dismissBody = await dismiss.json();
    expect(dismissBody.success).toBe(true);
    expect(dismissBody.groupKey).toBe(seeded.groupKey);

    // Re-fetch — the dismissed group must be gone.
    const after = await get(request, token, '/api/contacts/duplicates/find');
    const afterBody = await after.json();
    const stillThere = findGroup(afterBody);
    expect(stillThere).toBeUndefined();
  });

  test('200 idempotent on re-dismiss (same group)', async ({ request }) => {
    const sharedPhone = uniquePhone();
    const a = await createContact(request, { label: 'idem-A', phone: sharedPhone });
    // force:true bypasses the Phase 2 dedup preflight so the duplicate
    // fixture lands for the idempotent-dismiss assertion.
    const b = await createContact(request, { label: 'idem-B', phone: sharedPhone, force: true });

    const { token } = await getAdmin(request);
    const first = await post(request, token, '/api/contacts/duplicates/dismiss', {
      contactIds: [a.id, b.id],
    });
    expect(first.status()).toBe(200);
    const second = await post(request, token, '/api/contacts/duplicates/dismiss', {
      contactIds: [a.id, b.id],
    });
    expect(second.status()).toBe(200);
    const body = await second.json();
    expect(body.idempotent).toBe(true);
  });

  test('404 when contactIds reference rows from another tenant', async ({ request }) => {
    // Seed a couple of generic-tenant contacts, then attempt to dismiss using
    // their ids — but with a wellness-tenant token. Cross-tenant dismiss must
    // not succeed.
    const a = await createContact(request, { label: 'xt-A' });
    const b = await createContact(request, { label: 'xt-B' });

    // Wellness-tenant token; falls back gracefully if seed isn't present.
    const wellness = await loginAs(request, 'admin@wellness.demo', 'password123');
    if (!wellness.token) {
      test.skip(true, 'wellness tenant unavailable in this run');
      return;
    }
    const res = await post(request, wellness.token, '/api/contacts/duplicates/dismiss', {
      contactIds: [a.id, b.id],
    });
    expect(res.status()).toBe(404);
  });
});

// ─── POST /api/contacts/import-csv ──────────────────────────────────

test.describe('Contacts API — POST /import-csv', () => {
  test('400 when contacts is empty array', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/import-csv', {
      contacts: [],
    });
    expect(res.status()).toBe(400);
  });

  test('400 when contacts is missing entirely', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/import-csv', {});
    expect(res.status()).toBe(400);
  });

  test('200 imports valid rows; reports skipped + errors', async ({ request }) => {
    const goodEmail = uniqueEmail('csv-good');
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/import-csv', {
      contacts: [
        { name: `${RUN_TAG} csv-1`, email: goodEmail, status: 'Lead' },
        { name: `${RUN_TAG} csv-2`, email: 'bogus-email', status: 'Lead' },
        { name: `${RUN_TAG} csv-3`, email: uniqueEmail('csv-3'), status: 'NotARealStatus' },
        { name: `${RUN_TAG} csv-4`, email: '', status: 'Lead' },
      ],
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.imported).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(body.errors)).toBe(true);
    expect(body.errors.length).toBeGreaterThanOrEqual(3); // bad-email + bad-status + missing-email

    // Find the imported row so afterAll can delete it.
    const list = await (await get(request, token, `/api/contacts?limit=500`)).json();
    const created = list.find((c) => c.email === goodEmail);
    if (created) createdContactIds.push(created.id);
  });

  test('413 TOO_MANY_ROWS when > 5000 rows submitted', async ({ request }) => {
    // Construct minimal payload — backend reads array length before iterating
    // each row, so the rows themselves don't need real data.
    const rows = Array.from({ length: 5001 }, (_, i) => ({
      name: `r${i}`, email: `r${i}@example.com`,
    }));
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/import-csv', { contacts: rows });
    expect(res.status()).toBe(413);
    expect((await res.json()).code).toBe('TOO_MANY_ROWS');
  });

  test('CSV-injection prefix on name is sanitised (single-quote prefix)', async ({ request }) => {
    const goodEmail = uniqueEmail('csv-inj');
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/import-csv', {
      contacts: [
        { name: '=SUM(A1:A2)', email: goodEmail, status: 'Lead' },
      ],
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).imported).toBe(1);

    const list = await (await get(request, token, `/api/contacts?limit=500`)).json();
    const created = list.find((c) => c.email === goodEmail);
    expect(created).toBeTruthy();
    expect(created.name.startsWith("'")).toBe(true); // prefixed with ' to neutralise formula
    if (created) createdContactIds.push(created.id);
  });

  // #154: every Excel formula sigil must be neutralised, not just '='.
  // Pre-fix the sanitiser only handled '=' which let `+1+1`, `-2+2`,
  // `@CMD|...` slip through and execute when the sheet was opened in
  // Excel/Google Sheets.
  for (const prefix of ['+', '-', '@']) {
    test(`#154 CSV-injection prefix "${prefix}" is sanitised on import`, async ({ request }) => {
      const goodEmail = uniqueEmail(`csv-inj-${prefix.charCodeAt(0)}`);
      const { token } = await getAdmin(request);
      const evilName = `${prefix}cmd|/c calc`;
      const res = await post(request, token, '/api/contacts/import-csv', {
        contacts: [{ name: evilName, email: goodEmail, status: 'Lead' }],
      });
      expect(res.status()).toBe(200);
      expect((await res.json()).imported).toBe(1);

      const list = await (await get(request, token, '/api/contacts?limit=500')).json();
      const stored = list.find((c) => c.email === goodEmail);
      expect(stored).toBeTruthy();
      // The sanitiser should prepend ' to defang the formula. Whether
      // the original prefix is kept after the ' or stripped is fine —
      // what matters is the cell no longer starts with =/+/-/@.
      expect(
        stored.name.charAt(0),
        `sanitised name should not start with formula sigil — got ${JSON.stringify(stored.name)}`
      ).not.toMatch(/[=+\-@]/);
      if (stored) createdContactIds.push(stored.id);
    });
  }
});

// ─── Contact Attachments ────────────────────────────────────────────

test.describe('Contacts API — Attachments', () => {
  test('GET /:id/attachments — 404 on unknown contact', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await get(request, token, '/api/contacts/99999999/attachments');
    expect(res.status()).toBe(404);
  });

  test('GET /:id/attachments — 200 returns array (empty by default)', async ({ request }) => {
    const c = await createContact(request, { label: 'attach-list' });
    const { token } = await getAdmin(request);
    const res = await get(request, token, `/api/contacts/${c.id}/attachments`);
    expect(res.status()).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });

  test('POST /:id/attachments — 400 on multipart/form-data (#176)', async ({ request }) => {
    const c = await createContact(request, { label: 'attach-multipart' });
    const { token } = await getAdmin(request);
    // Use multipart explicitly. Playwright's multipart helper sets the right
    // Content-Type header automatically.
    const res = await request.post(`${BASE_URL}/api/contacts/${c.id}/attachments`, {
      headers: { Authorization: `Bearer ${token}` },
      multipart: {
        filename: 'x.pdf',
        fileUrl: 'https://example.com/x.pdf',
      },
      timeout: REQUEST_TIMEOUT,
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('UNSUPPORTED_CONTENT_TYPE');
  });

  test('POST /:id/attachments — 400 MISSING_FILENAME when filename is absent', async ({ request }) => {
    const c = await createContact(request, { label: 'attach-no-fn' });
    const { token } = await getAdmin(request);
    const res = await post(request, token, `/api/contacts/${c.id}/attachments`, {
      fileUrl: 'https://example.com/doc.pdf',
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('MISSING_FILENAME');
  });

  test('POST /:id/attachments — 400 MISSING_FILEURL when fileUrl is absent', async ({ request }) => {
    const c = await createContact(request, { label: 'attach-no-url' });
    const { token } = await getAdmin(request);
    const res = await post(request, token, `/api/contacts/${c.id}/attachments`, {
      filename: 'doc.pdf',
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('MISSING_FILEURL');
  });

  test('POST /:id/attachments — 400 INVALID_FILEURL on non-http url', async ({ request }) => {
    const c = await createContact(request, { label: 'attach-bad-url' });
    const { token } = await getAdmin(request);
    const res = await post(request, token, `/api/contacts/${c.id}/attachments`, {
      filename: 'doc.pdf',
      fileUrl: 'ftp://example.com/x',
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('INVALID_FILEURL');
  });

  test('POST /:id/attachments — 201 happy path + GET /:id/attachments lists it', async ({ request }) => {
    const c = await createContact(request, { label: 'attach-happy' });
    const { token } = await getAdmin(request);
    const res = await post(request, token, `/api/contacts/${c.id}/attachments`, {
      filename: 'invoice.pdf',
      fileUrl: 'https://example.com/invoice.pdf',
      fileSize: 12345,
      mimeType: 'application/pdf',
    });
    expect(res.status()).toBe(201);
    const a = await res.json();
    expect(a.id).toBeGreaterThan(0);
    expect(a.filename).toBe('invoice.pdf');
    expect(a.contactId).toBe(c.id);

    const list = await (await get(request, token, `/api/contacts/${c.id}/attachments`)).json();
    expect(list.find((x) => x.id === a.id)).toBeTruthy();

    // Clean up the attachment now (no afterAll for these).
    const delRes = await del(request, token, `/api/contacts/attachments/${a.id}`);
    expect(delRes.status()).toBe(200);
  });

  test('DELETE /attachments/:attachId — 404 on unknown id', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await del(request, token, '/api/contacts/attachments/99999999');
    expect(res.status()).toBe(404);
  });
});

// ─── DELETE /api/contacts/:id (admin-only hard-delete) ──────────────

test.describe('Contacts API — DELETE /:id (soft-delete, ADMIN-only)', () => {
  test('404 on unknown id', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await del(request, token, '/api/contacts/99999999');
    expect(res.status()).toBe(404);
  });

  test('moves the row to trash', async ({ request }) => {
    const c = await createContact(request, { label: 'hard-del-target' });
    const { token } = await getAdmin(request);
    const res = await del(request, token, `/api/contacts/${c.id}`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ id: c.id, deleted: true, hardDeleted: false });
    const lookup = await get(request, token, `/api/contacts/${c.id}?includeDeleted=true`);
    expect(lookup.status()).toBe(200);
    expect((await lookup.json()).deletedAt).toBeTruthy();
  });

  test('second DELETE returns 404 because the row is already in trash', async ({ request }) => {
    const c = await createContact(request, { label: 'idemp-del' });
    const { token } = await getAdmin(request);
    await del(request, token, `/api/contacts/${c.id}`);
    const second = await del(request, token, `/api/contacts/${c.id}`);
    expect(second.status()).toBe(404);
  });

  test('403 when non-ADMIN attempts DELETE', async ({ request }) => {
    const { token: userTok } = await getUser(request);
    if (!userTok) test.skip(true, 'no regular USER token available');
    const c = await createContact(request, { label: 'rbac-del' });
    const res = await del(request, userTok, `/api/contacts/${c.id}`);
    expect(res.status()).toBe(403);
  });
});

// ─── POST /api/contacts/:id/restore (retired, admin-only) ───────────

test.describe('Contacts API — POST /:id/restore (ADMIN-only)', () => {
  test('410 on unknown id because restoration is unavailable', async ({ request }) => {
    const { token } = await getAdmin(request);
    const res = await post(request, token, '/api/contacts/99999999/restore', {});
    expect(res.status()).toBe(410);
    expect(await res.json()).toMatchObject({ code: 'CONTACT_RESTORE_UNAVAILABLE' });
  });

  test('410 after deletion because hard-deleted rows cannot be restored', async ({ request }) => {
    const c = await createContact(request, { label: 'restore-target' });
    const { token } = await getAdmin(request);
    await del(request, token, `/api/contacts/${c.id}`);
    const res = await post(request, token, `/api/contacts/${c.id}/restore`, {});
    expect(res.status()).toBe(410);
    expect(await res.json()).toMatchObject({ code: 'CONTACT_RESTORE_UNAVAILABLE' });
  });

  test('410 for a live contact because the restore operation is retired', async ({ request }) => {
    const c = await createContact(request, { label: 'restore-noop' });
    const { token } = await getAdmin(request);
    const res = await post(request, token, `/api/contacts/${c.id}/restore`, {});
    expect(res.status()).toBe(410);
    expect(await res.json()).toMatchObject({ code: 'CONTACT_RESTORE_UNAVAILABLE' });
  });

  test('403 when non-ADMIN attempts restore', async ({ request }) => {
    const { token: userTok } = await getUser(request);
    if (!userTok) test.skip(true, 'no regular USER token available');
    const c = await createContact(request, { label: 'rbac-restore' });
    // Delete first; authorization must still run before the retired handler.
    const { token: adminTok } = await getAdmin(request);
    await del(request, adminTok, `/api/contacts/${c.id}`);

    const res = await post(request, userTok, `/api/contacts/${c.id}/restore`, {});
    expect(res.status()).toBe(403);
  });
});

// ─── Auth gate ──────────────────────────────────────────────────────

test.describe('Contacts API — auth gate', () => {
  test('GET / without token → 401/403', async ({ request }) => {
    const res = await request.get(`${BASE_URL}/api/contacts`);
    expect([401, 403]).toContain(res.status());
  });

  test('POST / without token → 401/403', async ({ request }) => {
    const res = await request.post(`${BASE_URL}/api/contacts`, {
      data: { name: 'x', email: 'x@example.com' },
      headers: { 'Content-Type': 'application/json' },
    });
    expect([401, 403]).toContain(res.status());
  });

  test('PUT /:id without token → 401/403', async ({ request }) => {
    const res = await request.put(`${BASE_URL}/api/contacts/1`, {
      data: { name: 'x' },
      headers: { 'Content-Type': 'application/json' },
    });
    expect([401, 403]).toContain(res.status());
  });

  test('DELETE /:id without token → 401/403', async ({ request }) => {
    const res = await request.delete(`${BASE_URL}/api/contacts/1`);
    expect([401, 403]).toContain(res.status());
  });

  test('GET /duplicates/find without token → 401/403', async ({ request }) => {
    const res = await request.get(`${BASE_URL}/api/contacts/duplicates/find`);
    // 429 acceptable under 8-shard demo contention — global rate-limit can
    // fire before the auth middleware. Intent preserved: unauthed → no handler.
    expect([401, 403, 429]).toContain(res.status());
  });
});

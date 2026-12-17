// @ts-check
/**
 * Unit tests for backend/routes/auth.js — pins the MAIN-flow auth contract
 * (login, signup, register, /me, logout, password change/reset, session
 * revocation, tenant-switch). Complements the three sibling slice tests:
 *
 *   - auth-2fa.test.js         — 2FA setup/enable/disable/verify
 *   - auth-cookie-set.test.js  — #914 slice 1 Set-Cookie emission
 *   - auth-stepup.test.js      — #654 step-up auth gate
 *
 * What THIS file pins
 * ───────────────────
 *   POST /api/auth/login
 *     - 200 happy path: returns { token, user, tenant } envelope, JWT
 *       carries userId + tenantId + role + wellnessRole + vertical claims,
 *       writeAudit('Auth','LOGIN', …) emitted
 *     - 401 wrong password (Invalid credentials)
 *     - 401 unknown email — SAME envelope as wrong-password (anti-
 *       enumeration; the route runs a dummy bcrypt.compare to equalise
 *       wall-clock timing per #192)
 *     - 400 missing body (empty {}) — defensive 400, not a Prisma 500
 *     - 200 with `requires2FA:true + tempToken` when user.twoFactorEnabled
 *       (no full JWT issued)
 *   POST /api/auth/signup
 *     - 201 happy path: creates Tenant + User, returns { token, user, tenant }
 *     - 400 duplicate email
 *     - 400 weak password (no digit, <8 chars, etc.)
 *   POST /api/auth/register
 *     - 201 happy path mirrors /signup
 *     - 400 duplicate email
 *   GET  /api/auth/me
 *     - 401 without Authorization header (verifyToken gate)
 *     - 200 with valid Bearer: returns profile + features.smsConfigured
 *     - 404 when token user no longer exists
 *   POST /api/auth/logout
 *     - 200 happy path: upserts RevokedToken keyed on jti, clears the
 *       auth_token cookie (path=/api), writes audit 'User' 'LOGOUT' per #569
 *     - 200 legacy token (no jti claim): returns { ok:true, revoked:false }
 *   PUT  /api/auth/me — password change
 *     - 400 wrong current password (Current password is incorrect)
 *     - 400 missing current password when newPassword supplied
 *     - 400 weak new password (WEAK_PASSWORD code)
 *     - 400 newPassword > 72 chars (PASSWORD_TOO_LONG code — bcrypt-truncation guard)
 *   POST /api/auth/forgot-password
 *     - 200 ack identical envelope for known + unknown emails (anti-enumeration #531)
 *   POST /api/auth/reset-password
 *     - 400 weak new password (WEAK_PASSWORD)
 *     - 400 invalid/expired token
 *   POST /api/auth/tenant-switch
 *     - 410 GONE with code TENANT_SWITCH_DISABLED (#555 lock-per-session)
 *
 * Test pattern: prisma singleton monkey-patch + supertest. Mirrors
 * auth-cookie-set.test.js exactly — the prisma singleton is captured at
 * route-load time, so we must patch the singleton BEFORE requiring the router.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import prisma from '../../lib/prisma.js';

// ── prisma singleton patch (BEFORE the router is required) ───────────
prisma.user = {
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  findMany: vi.fn().mockResolvedValue([]),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  count: vi.fn(),
};
prisma.tenant = {
  findUnique: vi.fn().mockResolvedValue(null),
  findFirst: vi.fn().mockResolvedValue(null),
  findMany: vi.fn().mockResolvedValue([]),
  create: vi.fn(),
};
prisma.contact = {
  findFirst: vi.fn().mockResolvedValue(null),
  findMany: vi.fn().mockResolvedValue([]),
  findUnique: vi.fn().mockResolvedValue(null),
  create: vi.fn(),
  update: vi.fn(),
  upsert: vi.fn(),
};
prisma.patient = {
  findFirst: vi.fn().mockResolvedValue(null),
  create: vi.fn(),
  update: vi.fn(),
};
prisma.auditLog = {
  findFirst: vi.fn().mockResolvedValue(null),
  create: vi.fn().mockResolvedValue({}),
};
prisma.revokedToken = {
  findUnique: vi.fn().mockResolvedValue(null),
  upsert: vi.fn().mockResolvedValue({}),
  findMany: vi.fn().mockResolvedValue([]),
};
prisma.smsConfig = {
  findFirst: vi.fn().mockResolvedValue(null),
};
prisma.webForm = {
  upsert: vi.fn(),
};
prisma.webFormSubmission = {
  create: vi.fn(),
};
prisma.emailVerificationOtp = {
  findFirst: vi.fn().mockResolvedValue(null),
  create: vi.fn(),
  update: vi.fn(),
};
// T37 / Class B6 — RBAC self-heal seam. /login (inline self-heal block
// at routes/auth.js:521-535) AND /signup + /register (call
// provisionRbacForFreshTenant unconditionally at lines 260 + 323) reach
// into prisma.userRole / prisma.role / prisma.rolePermission /
// prisma.roleWidget via scripts/ensureRbacOnBoot.js. Without these the
// real Prisma client tries to reach demo MySQL — errors are caught as
// non-fatal but each socket retry burns 5s and the test timeout fires.
// Permissive stubs: userRole.count=1 short-circuits the /login self-heal
// before it calls the provisioner; role.findFirst returns an "existing"
// row so ensureRole skips create + permissions + widget seeding for
// signup/register paths.
prisma.userRole = {
  count: vi.fn().mockResolvedValue(1),
  findUnique: vi.fn().mockResolvedValue(null),
  findFirst: vi.fn().mockResolvedValue(null),
  findMany: vi.fn().mockResolvedValue([]),
  create: vi.fn().mockResolvedValue({}),
};
prisma.role = {
  findFirst: vi.fn().mockResolvedValue({ id: 999 }),
  create: vi.fn().mockResolvedValue({ id: 999 }),
};
prisma.rolePermission = {
  findFirst: vi.fn().mockResolvedValue({ id: 999 }),
  create: vi.fn().mockResolvedValue({}),
};
prisma.roleWidget = {
  create: vi.fn().mockResolvedValue({}),
};

import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { createRequire } from 'node:module';
const requireCJS = createRequire(import.meta.url);

// Patch email/phone OTP helpers so public signup/register tests bypass the
// email-verification gate without changing the route's behavior. The route
// resolves these through the module object, so property changes are visible
// at call time.
const emailOtp = requireCJS('../../lib/emailOtp');
emailOtp.enforceRegistrationOtp = vi.fn().mockReturnValue({ ok: true, emailVerifiedAt: new Date() });
emailOtp.sendOtpEmail = vi.fn().mockResolvedValue({ sent: true });
const emailSender = requireCJS('../../lib/emailSender');
emailSender.sendEmail = vi.fn().mockResolvedValue({ sent: true, source: 'tenant' });
const portalResetTokens = requireCJS('../../lib/portalResetTokens');
const phoneOtp = requireCJS('../../lib/phoneOtp');
phoneOtp.isValidPhone = vi.fn().mockReturnValue(false);
phoneOtp.checkVerifiedPhoneToken = vi.fn().mockReturnValue(false);
const eventBus = requireCJS('../../lib/eventBus');
eventBus.emitEvent = vi.fn().mockResolvedValue(undefined);

const authRouter = requireCJS('../../routes/auth');

const JWT_SECRET = process.env.JWT_SECRET || 'enterprise_super_secret_key_2026';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRouter);
  return app;
}

function bearer({ userId = 7, tenantId = 1, role = 'ADMIN', jti } = {}) {
  const payload = { userId, tenantId, role, userType: 'STAFF', isOwner: false };
  if (jti) payload.jti = jti;
  return 'Bearer ' + jwt.sign(payload, JWT_SECRET, { expiresIn: '5m' });
}

function findAuthCookie(res) {
  const cookies = res.headers['set-cookie'];
  if (!Array.isArray(cookies)) return undefined;
  return cookies.find((c) => c.startsWith('auth_token='));
}

beforeEach(() => {
  prisma.user.findUnique.mockReset();
  prisma.user.findFirst.mockReset();
  prisma.user.findMany.mockReset();
  prisma.user.count.mockReset();
  prisma.user.create.mockReset();
  prisma.user.update.mockReset();
  prisma.tenant.findUnique.mockReset().mockResolvedValue(null);
  prisma.tenant.findFirst.mockReset().mockResolvedValue(null);
  prisma.tenant.findMany.mockReset().mockResolvedValue([]);
  prisma.tenant.create.mockReset();
  prisma.contact.findFirst.mockReset().mockResolvedValue(null);
  prisma.contact.findMany.mockReset().mockResolvedValue([]);
  prisma.contact.findUnique.mockReset().mockResolvedValue(null);
  prisma.contact.create.mockReset();
  prisma.contact.update.mockReset();
  prisma.contact.upsert.mockReset();
  prisma.patient.findFirst.mockReset().mockResolvedValue(null);
  prisma.patient.create.mockReset();
  prisma.patient.update.mockReset();
  prisma.auditLog.findFirst.mockReset().mockResolvedValue(null);
  prisma.auditLog.create.mockReset().mockResolvedValue({});
  prisma.revokedToken.findUnique.mockReset().mockResolvedValue(null);
  prisma.revokedToken.upsert.mockReset().mockResolvedValue({});
  prisma.smsConfig.findFirst.mockReset().mockResolvedValue(null);
  prisma.webForm.upsert.mockReset();
  prisma.webFormSubmission.create.mockReset();
  prisma.emailVerificationOtp.findFirst.mockReset().mockResolvedValue(null);
  prisma.emailVerificationOtp.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.emailVerificationOtp.update.mockReset();
  delete process.env.PUBLIC_LEAD_TENANT_SLUG;
  delete process.env.SENDGRID_API_KEY;
  delete process.env.FRONTEND_URL;
  emailOtp.enforceRegistrationOtp.mockReset().mockReturnValue({ ok: true, emailVerifiedAt: new Date() });
  emailOtp.sendOtpEmail.mockReset().mockResolvedValue({ sent: true });
  emailSender.sendEmail.mockReset().mockResolvedValue({ sent: true, source: 'tenant' });
  eventBus.emitEvent.mockReset().mockResolvedValue(undefined);
  portalResetTokens.resetTokens.clear();
  // T37 / Class B6 — keep self-heal seam permissive across tests.
  prisma.userRole.count.mockReset().mockResolvedValue(1);
  prisma.userRole.findUnique.mockReset().mockResolvedValue(null);
  prisma.userRole.findFirst.mockReset().mockResolvedValue(null);
  prisma.userRole.findMany.mockReset().mockResolvedValue([]);
  prisma.userRole.create.mockReset().mockResolvedValue({});
  prisma.role.findFirst.mockReset().mockResolvedValue({ id: 999 });
  prisma.role.create.mockReset().mockResolvedValue({ id: 999 });
  prisma.rolePermission.findFirst.mockReset().mockResolvedValue({ id: 999 });
  prisma.rolePermission.create.mockReset().mockResolvedValue({});
  prisma.roleWidget.create.mockReset().mockResolvedValue({});
  delete process.env.NODE_ENV;

  // Schema-drift compat shim: User.email is now composite-unique with
  // tenantId (@@unique([email, tenantId])), so login + signup + register +
  // duplicate-email checks use findFirst not findUnique. The existing
  // tests in this file pre-date the migration and mock findUnique. Have
  // findFirst delegate so every existing `prisma.user.findUnique.mockResolvedValue(...)`
  // assertion keeps working without per-test edits.
  prisma.user.findFirst.mockImplementation((...args) => prisma.user.findUnique(...args));
  prisma.user.findMany.mockImplementation(async (...args) => {
    const user = await prisma.user.findUnique(...args);
    return user ? [user] : [];
  });
});

// ── POST /api/auth/public/lead-inquiry ──────────────────────────────

describe('POST /api/auth/public/lead-inquiry', () => {
  const payload = {
    name: 'Public Prospect',
    email: 'prospect@example.com',
    phone: '+91 98765 43210',
    company: 'Prospect Ltd',
    companySize: '50',
  };

  test('503 when no destination tenant is explicitly configured', async () => {
    const res = await request(makeApp())
      .post('/api/auth/public/lead-inquiry')
      .send(payload);

    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/not configured/i);
    expect(prisma.tenant.findFirst).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
  });

  test('routes the inquiry only to the configured active generic tenant', async () => {
    process.env.PUBLIC_LEAD_TENANT_SLUG = 'default-org';
    prisma.tenant.findFirst.mockResolvedValue({ id: 42 });
    prisma.webForm.upsert.mockResolvedValue({ id: 70, tenantId: 42 });
    prisma.contact.create.mockResolvedValue({ id: 80 });
    prisma.webFormSubmission.create.mockResolvedValue({ id: 90 });

    const res = await request(makeApp())
      .post('/api/auth/public/lead-inquiry')
      .send(payload);

    expect(res.status).toBe(201);
    expect(prisma.tenant.findFirst).toHaveBeenCalledWith({
      where: { slug: 'default-org', vertical: 'generic', isActive: true },
      select: { id: true },
    });
    expect(prisma.webForm.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { slug: 'globus-crm-landing-42' },
      create: expect.objectContaining({
        slug: 'globus-crm-landing-42',
        tenantId: 42,
      }),
    }));
    expect(prisma.contact.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ tenantId: 42, email: payload.email }),
    });
    expect(prisma.webFormSubmission.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ webFormId: 70, contactId: 80, tenantId: 42 }),
    });
  });

  test('503 when PUBLIC_LEAD_TENANT_SLUG does not resolve to an active generic tenant', async () => {
    process.env.PUBLIC_LEAD_TENANT_SLUG = 'missing-tenant';

    const res = await request(makeApp())
      .post('/api/auth/public/lead-inquiry')
      .send(payload);

    expect(res.status).toBe(503);
    expect(prisma.tenant.findFirst).toHaveBeenCalledWith({
      where: { slug: 'missing-tenant', vertical: 'generic', isActive: true },
      select: { id: true },
    });
    expect(prisma.webForm.upsert).not.toHaveBeenCalled();
  });

  test('fails closed if the resolved landing form belongs to another tenant', async () => {
    process.env.PUBLIC_LEAD_TENANT_SLUG = 'default-org';
    prisma.tenant.findFirst.mockResolvedValue({ id: 42 });
    prisma.webForm.upsert.mockResolvedValue({ id: 70, tenantId: 99 });

    const res = await request(makeApp())
      .post('/api/auth/public/lead-inquiry')
      .send(payload);

    expect(res.status).toBe(503);
    expect(prisma.contact.findFirst).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.webFormSubmission.create).not.toHaveBeenCalled();
  });
});

// ── POST /api/auth/login ─────────────────────────────────────────────

describe('POST /api/auth/email-otp/request', () => {
  test('routes customer-registration OTP through the selected Travel tenant sender', async () => {
    prisma.tenant.findFirst.mockResolvedValue({ id: 73, vertical: 'travel' });

    const res = await request(makeApp())
      .post('/api/auth/email-otp/request')
      .send({
        email: 'traveller@example.com',
        purpose: 'customer-register',
        registrationTenantId: 73,
      });

    expect(res.status).toBe(201);
    expect(prisma.tenant.findFirst).toHaveBeenCalledWith({
      where: { id: 73, isActive: true },
      select: { id: true, vertical: true },
    });
    expect(emailOtp.sendOtpEmail).toHaveBeenCalledWith(
      'traveller@example.com',
      expect.stringMatching(/^\d{6}$/),
      'customer-register',
      { tenantId: 73 },
    );
  });

  test('keeps non-Travel customer-registration OTP on the backend sender', async () => {
    prisma.tenant.findFirst.mockResolvedValue({ id: 1, vertical: 'wellness' });

    const res = await request(makeApp())
      .post('/api/auth/email-otp/request')
      .send({
        email: 'patient@example.com',
        purpose: 'customer-register',
        registrationTenantId: 1,
      });

    expect(res.status).toBe(201);
    expect(emailOtp.sendOtpEmail).toHaveBeenCalledWith(
      'patient@example.com',
      expect.stringMatching(/^\d{6}$/),
      'customer-register',
      { tenantId: null },
    );
  });
});

describe('POST /api/auth/login', () => {
  test('happy path: returns { token, user, tenant } and writes LOGIN audit', async () => {
    const hashed = await bcrypt.hash('password123', 10);
    prisma.user.findUnique.mockResolvedValue({
      id: 7,
      email: 'admin@globussoft.com',
      name: 'Admin',
      password: hashed,
      role: 'ADMIN',
      wellnessRole: null,
      themePreference: 'dark',
      twoFactorEnabled: false,
      tenantId: 1,
      tenant: { id: 1, name: 'Globussoft', slug: 'globussoft', plan: 'PRO', vertical: 'generic', country: 'US', defaultCurrency: 'USD', locale: 'en-US', logoUrl: null, brandColor: null, themeColor: '#C9A063' },
    });

    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({ email: 'admin@globussoft.com', password: 'password123' });

    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^eyJ/);
    expect(res.body.user).toMatchObject({ id: 7, email: 'admin@globussoft.com', role: 'ADMIN' });
    expect(res.body.user.themePreference).toBe('dark');
    expect(res.body.tenant).toMatchObject({ id: 1, slug: 'globussoft', plan: 'PRO' });
    expect(res.body.tenant.themeColor).toBe('#C9A063');

    // JWT carries the expected claims (userId, tenantId, role, vertical, jti).
    const decoded = jwt.verify(res.body.token, JWT_SECRET);
    expect(decoded.userId).toBe(7);
    expect(decoded.tenantId).toBe(1);
    expect(decoded.role).toBe('ADMIN');
    expect(decoded.vertical).toBe('generic');
    expect(typeof decoded.jti).toBe('string');
    expect(decoded.jti.length).toBe(32); // crypto.randomBytes(16).toString('hex')

    // #555: LOGIN audit row emitted.
    const loginAudit = prisma.auditLog.create.mock.calls.find(
      (c) => c[0] && c[0].data && c[0].data.action === 'LOGIN',
    );
    expect(loginAudit).toBeDefined();
    expect(loginAudit[0].data.entity).toBe('Auth');
  });

  test('wellness CUSTOMER login creates the missing Patient profile', async () => {
    const hashed = await bcrypt.hash('password123', 10);
    prisma.user.findUnique.mockResolvedValue({
      id: 88,
      email: 'mickey@example.com',
      name: 'Mickey',
      password: hashed,
      role: 'CUSTOMER',
      userType: 'CUSTOMER',
      wellnessRole: null,
      twoFactorEnabled: false,
      tenantId: 45,
      tenant: {
        id: 45,
        name: 'Enhanced Wellness',
        slug: 'enhanced-wellness',
        isActive: true,
        vertical: 'wellness',
      },
    });
    prisma.patient.create.mockResolvedValue({
      id: 501,
      userId: 88,
      name: 'Mickey',
      email: 'mickey@example.com',
      phone: null,
    });
    prisma.contact.create.mockResolvedValue({ id: 601 });

    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({ email: 'mickey@example.com', password: 'password123', loginTenantId: 45 });

    expect(res.status).toBe(200);
    expect(prisma.patient.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        name: 'Mickey',
        email: 'mickey@example.com',
        source: 'self-booking',
        tenant: { connect: { id: 45 } },
        user: { connect: { id: 88 } },
      }),
    }));
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        name: 'Mickey',
        email: 'mickey@example.com',
        status: 'Lead',
        tenantId: 45,
      }),
    }));
  });

  test('wrong password → 401 Invalid credentials (no body token)', async () => {
    const hashed = await bcrypt.hash('password123', 10);
    prisma.user.findUnique.mockResolvedValue({
      id: 7,
      email: 'admin@globussoft.com',
      password: hashed,
      role: 'ADMIN',
      wellnessRole: null,
      twoFactorEnabled: false,
      tenantId: 1,
      tenant: { id: 1, name: 'Globussoft', vertical: 'generic' },
    });

    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({ email: 'admin@globussoft.com', password: 'wrong-password' });

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/invalid credentials/i);
    expect(res.body.token).toBeUndefined();
  });

  test('normalizes email and selects the exact composite identity when loginTenantId is supplied', async () => {
    const hashed = await bcrypt.hash('password123', 10);
    prisma.user.findUnique.mockResolvedValue({
      id: 17,
      email: 'admin@example.com',
      name: 'Tenant Admin',
      password: hashed,
      role: 'ADMIN',
      twoFactorEnabled: false,
      tenantId: 9,
      tenant: { id: 9, name: 'Tenant Nine', slug: 'tenant-nine', isActive: true, vertical: 'generic' },
    });

    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({ email: '  ADMIN@Example.COM  ', password: 'password123', loginTenantId: 9 });

    expect(res.status).toBe(200);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email_tenantId: { email: 'admin@example.com', tenantId: 9 } },
      include: { tenant: true },
    });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(res.body.tenant.id).toBe(9);
  });

  test('unscoped login checks every tenant candidate and accepts the unique password match', async () => {
    const wrongHash = await bcrypt.hash('other-password123', 10);
    const correctHash = await bcrypt.hash('password123', 10);
    prisma.user.findMany.mockResolvedValue([
      {
        id: 10, email: 'shared@example.com', name: 'Wrong Tenant', password: wrongHash,
        role: 'ADMIN', twoFactorEnabled: false, tenantId: 1,
        tenant: { id: 1, name: 'Tenant One', slug: 'tenant-one', isActive: true, vertical: 'generic' },
      },
      {
        id: 20, email: 'shared@example.com', name: 'Right Tenant', password: correctHash,
        role: 'ADMIN', twoFactorEnabled: false, tenantId: 2,
        tenant: { id: 2, name: 'Tenant Two', slug: 'tenant-two', isActive: true, vertical: 'generic' },
      },
    ]);

    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({ email: 'shared@example.com', password: 'password123' });

    expect(res.status).toBe(200);
    expect(res.body.tenant.id).toBe(2);
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ email: 'shared@example.com', deactivatedAt: null }),
      orderBy: { id: 'asc' },
    }));
  });

  test('returns tenant choices only after the password matches multiple tenant accounts', async () => {
    const sharedHash = await bcrypt.hash('password123', 10);
    prisma.user.findMany.mockResolvedValue([
      {
        id: 10, email: 'shared@example.com', password: sharedHash, tenantId: 1,
        tenant: { id: 1, name: 'Tenant One', slug: 'tenant-one', isActive: true },
      },
      {
        id: 20, email: 'shared@example.com', password: sharedHash, tenantId: 2,
        tenant: { id: 2, name: 'Tenant Two', slug: 'tenant-two', isActive: true },
      },
    ]);

    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({ email: 'shared@example.com', password: 'password123' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('TENANT_SELECTION_REQUIRED');
    expect(res.body.tenants).toEqual([
      { id: 1, name: 'Tenant One', slug: 'tenant-one' },
      { id: 2, name: 'Tenant Two', slug: 'tenant-two' },
    ]);
    expect(res.body.token).toBeUndefined();
  });

  test('does not expose tenant choices when the submitted password matches none of them', async () => {
    const hashed = await bcrypt.hash('real-password123', 10);
    prisma.user.findMany.mockResolvedValue([
      { id: 10, email: 'shared@example.com', password: hashed, tenantId: 1, tenant: { id: 1, isActive: true } },
      { id: 20, email: 'shared@example.com', password: hashed, tenantId: 2, tenant: { id: 2, isActive: true } },
    ]);

    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({ email: 'shared@example.com', password: 'wrong-password' });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid credentials' });
  });

  test('unknown email → 401 same envelope as wrong-password (anti-enumeration #192)', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({ email: 'ghost@nowhere.example', password: 'whatever' });

    // Critical: identical 401 body to the wrong-password case — never disclose
    // "user not found" vs "wrong password". The route also runs a dummy
    // bcrypt.compare on the absent-user path to equalise timing.
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/invalid credentials/i);
  });

  test('empty body → 400 (defensive, not a Prisma 500)', async () => {
    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/email and password are required/i);
    // Critical: validation runs BEFORE the DB call — no findUnique with
    // email:undefined (which would crash Prisma).
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  test('user.twoFactorEnabled → returns { requires2FA:true, tempToken } not full JWT', async () => {
    const hashed = await bcrypt.hash('password123', 10);
    prisma.user.findUnique.mockResolvedValue({
      id: 7,
      email: 'admin@globussoft.com',
      password: hashed,
      role: 'ADMIN',
      wellnessRole: null,
      twoFactorEnabled: true, // gate the 2FA branch
      tenantId: 1,
      tenant: { id: 1, name: 'Globussoft', vertical: 'generic' },
    });

    const res = await request(makeApp())
      .post('/api/auth/login')
      .send({ email: 'admin@globussoft.com', password: 'password123' });

    expect(res.status).toBe(200);
    expect(res.body.requires2FA).toBe(true);
    expect(res.body.tempToken).toMatch(/^eyJ/);
    expect(res.body.token).toBeUndefined();
    expect(res.body.user).toBeUndefined();

    // The tempToken carries awaiting2FA:true and a 5-min expiry.
    const decoded = jwt.verify(res.body.tempToken, JWT_SECRET);
    expect(decoded.awaiting2FA).toBe(true);
    expect(decoded.userId).toBe(7);
    expect(decoded.exp - decoded.iat).toBeLessThanOrEqual(300);
  });
});

// ── POST /api/auth/signup ────────────────────────────────────────────

describe('POST /api/auth/signup', () => {
  test('happy path → 201 with { token, user, tenant }, creates User + Tenant', async () => {
    prisma.user.findUnique.mockResolvedValue(null); // email is free
    prisma.tenant.create.mockResolvedValue({
      id: 42, name: 'Acme', slug: 'acme', plan: 'TRIAL', vertical: 'generic',
      country: 'US', defaultCurrency: 'USD', locale: 'en-US', logoUrl: null, brandColor: null, themeColor: '#C9A063',
    });
    prisma.user.create.mockResolvedValue({
      id: 100, email: 'new@user.com', name: 'New User', role: 'ADMIN', wellnessRole: null,
    });

    const res = await request(makeApp())
      .post('/api/auth/signup')
      .send({ email: 'new@user.com', password: 'password123', name: 'New User', organizationName: 'Acme' });

    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^eyJ/);
    expect(res.body.user).toMatchObject({ id: 100, email: 'new@user.com', role: 'ADMIN' });
    expect(res.body.tenant).toMatchObject({ id: 42, slug: 'acme', plan: 'TRIAL' });
    expect(res.body.tenant.themeColor).toBe('#C9A063');

    // bcrypt.hash was applied (password field on the create payload is NOT the plaintext).
    expect(prisma.user.create).toHaveBeenCalled();
    const createArg = prisma.user.create.mock.calls[0][0];
    expect(createArg.data.password).not.toBe('password123');
    expect(createArg.data.password).toMatch(/^\$2[ab]\$/); // bcrypt prefix
  });

  // DRIFT: User.email is now composite-unique with tenantId, so the
  // signup route INTENTIONALLY no longer pre-checks for duplicate email
  // (see routes/auth.js:217-220 comment — "same email is allowed to own
  // multiple orgs"). The old "already exists" contract is gone. If a
  // future migration restores a global email uniqueness the test below
  // can be revived.
  test.skip('duplicate email → 400 "User already exists" (SUT no longer dup-checks)', () => {});

  test('weak password (no digit) → 400 with complexity-error message', async () => {
    const res = await request(makeApp())
      .post('/api/auth/signup')
      .send({ email: 'new@user.com', password: 'onlyletters', name: 'New' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at least one number/i);
    // Critical: password validation runs FIRST so we never even look up the email.
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  test('weak password (< 8 chars) → 400', async () => {
    const res = await request(makeApp())
      .post('/api/auth/signup')
      .send({ email: 'new@user.com', password: 'a1b2', name: 'New' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at least 8 characters/i);
  });

  test('duplicate email is rejected only within the selected CRM vertical', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 77 });

    const res = await request(makeApp())
      .post('/api/auth/signup')
      .send({
        email: 'existing@example.com',
        password: 'password123',
        name: 'Existing User',
        organizationName: 'New Travel Org',
        vertical: 'travel',
      });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EMAIL_ALREADY_EXISTS_IN_VERTICAL');
    expect(prisma.user.findFirst.mock.calls[0][0].where).toMatchObject({
      email: 'existing@example.com',
      tenant: { vertical: 'travel' },
    });
    expect(prisma.tenant.create).not.toHaveBeenCalled();
  });

  test('organization-name uniqueness is global across CRM verticals', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.tenant.findFirst.mockResolvedValue({ id: 88 });

    const res = await request(makeApp())
      .post('/api/auth/signup')
      .send({
        email: 'new@example.com',
        password: 'password123',
        name: 'New User',
        organizationName: 'Shared Brand',
        vertical: 'wellness',
      });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ORGANIZATION_NAME_ALREADY_EXISTS');
    expect(prisma.tenant.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [
          { organizationNameKey: 'shared brand' },
          { name: 'Shared Brand' },
        ],
      },
      select: { id: true },
    });
  });

  test('returns 409 when concurrent signup loses the organization-name unique race', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.tenant.findFirst.mockResolvedValue(null);
    prisma.tenant.create.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['organizationNameKey'] },
    });

    const res = await request(makeApp())
      .post('/api/auth/signup')
      .send({
        email: 'race@example.com',
        password: 'password123',
        name: 'Race User',
        organizationName: '  Shared   Brand  ',
        vertical: 'generic',
      });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ORGANIZATION_NAME_ALREADY_EXISTS');
    expect(prisma.tenant.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        name: 'Shared Brand',
        organizationNameKey: 'shared brand',
      }),
    }));
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  test('returns 409 when a concurrent same-name signup reports the slug unique key first', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.tenant.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 89 });
    prisma.tenant.create.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['slug'] },
    });

    const res = await request(makeApp())
      .post('/api/auth/signup')
      .send({
        email: 'slug-race@example.com',
        password: 'password123',
        name: 'Slug Race User',
        organizationName: 'Shared Brand',
        vertical: 'generic',
      });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ORGANIZATION_NAME_ALREADY_EXISTS');
    expect(prisma.tenant.findFirst).toHaveBeenCalledTimes(2);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });
});

// ── POST /api/auth/register ──────────────────────────────────────────

describe('POST /api/auth/register', () => {
  test('happy path → 201 with { token, user, tenant } (mirrors /signup)', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.tenant.create.mockResolvedValue({
      id: 43, name: 'Beta Inc', slug: 'beta-inc', plan: 'TRIAL', vertical: 'generic',
      country: 'US', defaultCurrency: 'USD', locale: 'en-US', logoUrl: null, brandColor: null, themeColor: '#C9A063',
    });
    prisma.user.create.mockResolvedValue({
      id: 101, email: 'reg@user.com', name: 'Reg User', role: 'ADMIN', wellnessRole: null,
    });

    const res = await request(makeApp())
      .post('/api/auth/register')
      .send({ email: 'reg@user.com', password: 'password123', name: 'Reg User', organizationName: 'Beta Inc' });

    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^eyJ/);
    expect(res.body.tenant.slug).toBe('beta-inc');
    expect(res.body.tenant.themeColor).toBe('#C9A063');
  });

  // DRIFT: same as /signup — the register route no longer pre-checks
  // duplicate email (see routes/auth.js:217-220). Composite-unique
  // [email, tenantId] makes the same email valid across orgs.
  test.skip('duplicate email → 400 "User already exists" (SUT no longer dup-checks)', () => {});

  test('persists themePreference when supplied', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.tenant.create.mockResolvedValue({
      id: 44, name: 'Theme Inc', slug: 'theme-inc', plan: 'TRIAL', vertical: 'generic',
      country: 'US', defaultCurrency: 'USD', locale: 'en-US', logoUrl: null, brandColor: null,
    });
    prisma.user.create.mockResolvedValue({
      id: 102, email: 'theme@user.com', name: 'Theme User', role: 'ADMIN', wellnessRole: null, themePreference: 'dark',
    });

    const res = await request(makeApp())
      .post('/api/auth/register')
      .send({ email: 'theme@user.com', password: 'password123', name: 'Theme User', organizationName: 'Theme Inc', themePreference: 'dark' });

    expect(res.status).toBe(201);
    expect(res.body.user.themePreference).toBe('dark');
    const createArg = prisma.user.create.mock.calls[0][0];
    expect(createArg.data.themePreference).toBe('dark');
  });
});

// ── POST /api/auth/customer/register ─────────────────────────────────

describe('POST /api/auth/customer/register', () => {
  test('generic registration adds the customer to the tenant contact directory', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 45, vertical: 'generic', name: 'NovaCrest', slug: 'novacrest' });
    prisma.user.count.mockResolvedValue(0);
    prisma.contact.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    prisma.patient.findFirst.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue({
      id: 101,
      email: 'customer@example.com',
      name: 'Priya Sharma',
      phone: '+919000066666',
      tenantId: 45,
      userType: 'CUSTOMER',
      role: 'CUSTOMER',
      sessionVersion: 0,
      tenant: { id: 45, name: 'NovaCrest', slug: 'novacrest', vertical: 'generic' },
    });
    prisma.contact.create.mockResolvedValue({ id: 501 });

    const res = await request(makeApp())
      .post('/api/auth/customer/register')
      .send({
        email: 'customer@example.com',
        phone: '9000066666',
        password: 'Secret123',
        name: 'Priya Sharma',
        registrationTenantId: 45,
      });

    expect(res.status).toBe(201);
    expect(prisma.contact.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'Priya Sharma',
        email: 'customer@example.com',
        status: 'Customer',
        source: 'Customer Registration',
        tenantId: 45,
      }),
    });
  });

  test('existing non-lead contact email in the selected tenant → 409 before OTP or create', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 45, vertical: 'wellness' });
    prisma.user.count.mockResolvedValue(0);
    prisma.contact.findFirst.mockResolvedValue({ id: 77, status: 'Customer', portalPasswordHash: null });
    prisma.patient.findFirst.mockResolvedValue(null);

    const res = await request(makeApp())
      .post('/api/auth/customer/register')
      .send({
        email: 'dupe@example.com',
        password: 'Secret123',
        name: 'Dupe Person',
        registrationTenantId: 45,
      });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      error: 'This email already exists. Sign in to your account.',
      code: 'EMAIL_ALREADY_EXISTS',
    });
    expect(emailOtp.enforceRegistrationOtp).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(prisma.user.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          email: 'dupe@example.com',
          tenantId: 45,
          deactivatedAt: null,
        }),
      }),
    );
    expect(prisma.contact.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          email: 'dupe@example.com',
          tenantId: 45,
          deletedAt: null,
        }),
      }),
    );
  });

  test('lead contact without portal credentials → creates customer profile and preserves the lead', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ id: 45, vertical: 'wellness', name: 'Wellness', slug: 'wellness' });
    prisma.user.count.mockResolvedValue(0);
    prisma.contact.findFirst.mockResolvedValue({
      id: 77,
      name: 'Lead Person',
      email: 'lead@example.com',
      phone: null,
      status: 'Lead',
      portalPasswordHash: null,
    });
    prisma.patient.findFirst.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue({
      id: 101,
      email: 'lead@example.com',
      name: 'Lead Person',
      tenantId: 45,
      userType: 'CUSTOMER',
      role: 'CUSTOMER',
      sessionVersion: 0,
      tenant: { id: 45, name: 'Wellness', slug: 'wellness', vertical: 'wellness' },
    });
    prisma.user.findUnique.mockResolvedValue({
      name: 'Lead Person',
      email: 'lead@example.com',
      phone: null,
      deactivatedAt: null,
    });
    prisma.patient.create.mockResolvedValue({
      id: 501,
      userId: 101,
      name: 'Lead Person',
      email: 'lead@example.com',
      phone: null,
    });

    const res = await request(makeApp())
      .post('/api/auth/customer/register')
      .send({ email: 'lead@example.com', password: 'Secret123', name: 'Lead Person', registrationTenantId: 45 });

    expect(res.status).toBe(201);
    expect(prisma.user.create).toHaveBeenCalled();
    expect(prisma.contact.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ email: 'lead@example.com', tenantId: 45 }),
    }));
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(prisma.patient.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        name: 'Lead Person',
        email: 'lead@example.com',
        source: 'self-booking',
        tenant: { connect: { id: 45 } },
        user: { connect: { id: 101 } },
      }),
    }));
    expect(prisma.patient.update).toHaveBeenCalledWith({
      where: { id: 501 },
      data: { contactId: 77 },
    });
  });

  test('travel bridge never replaces a portal password selected by a teacher or parent', async () => {
    const existingPortalHash = await bcrypt.hash('portal-selected-password', 10);
    prisma.tenant.findUnique.mockResolvedValue({ id: 3, vertical: 'travel', name: 'Travel', slug: 'travel' });
    prisma.user.count.mockResolvedValue(0);
    prisma.contact.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 89, portalPasswordHash: existingPortalHash });
    prisma.patient.findFirst.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue({
      id: 102,
      email: 'portal-user@example.com',
      name: 'Portal User',
      tenantId: 3,
      userType: 'CUSTOMER',
      role: 'CUSTOMER',
      sessionVersion: 0,
      tenant: { id: 3, name: 'Travel', slug: 'travel', vertical: 'travel' },
    });
    const res = await request(makeApp())
      .post('/api/auth/customer/register')
      .send({ email: 'portal-user@example.com', password: 'BridgePassword123', name: 'Portal User', registrationTenantId: 3 });

    expect(res.status).toBe(201);
    expect(prisma.contact.findFirst).toHaveBeenCalledWith({
      where: { email: 'portal-user@example.com', tenantId: 3, deletedAt: null },
    });
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(await bcrypt.compare('portal-selected-password', existingPortalHash)).toBe(true);
    expect(eventBus.emitEvent).toHaveBeenCalledWith(
      'account.created',
      expect.objectContaining({
        contactId: 89,
        recipientEmail: 'portal-user@example.com',
        recipientName: 'Portal User',
        signInLink: expect.stringMatching(/\/travel\/portal$/),
      }),
      3,
      undefined,
    );
  });
});

// ── POST /api/auth/check-email ───────────────────────────────────────

describe('POST /api/auth/check-email', () => {
  test('travel portal signup accepts an existing prospect without portal credentials', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel' });
    prisma.user.count.mockResolvedValue(0);
    prisma.contact.findFirst.mockResolvedValue({ id: 115, status: 'Prospect', portalPasswordHash: null });

    const res = await request(makeApp())
      .post('/api/auth/check-email')
      .send({ email: 'deepak@replyloop.com', registrationTenantId: 3 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: false });
  });

  test('travel portal signup still blocks a contact with a portal password', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel' });
    prisma.user.count.mockResolvedValue(0);
    prisma.contact.findFirst.mockResolvedValue({ id: 115, status: 'Prospect', portalPasswordHash: 'hash' });

    const res = await request(makeApp())
      .post('/api/auth/check-email')
      .send({ email: 'deepak@replyloop.com', registrationTenantId: 3 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: true });
  });

  test('other customer registration still blocks an existing prospect', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });
    prisma.user.count.mockResolvedValue(0);
    prisma.contact.findFirst.mockResolvedValue({ id: 115, status: 'Prospect', portalPasswordHash: null });

    const res = await request(makeApp())
      .post('/api/auth/check-email')
      .send({ email: 'person@example.com', registrationTenantId: 2 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: true });
  });

  test('registrationVertical scopes duplicate lookup to that CRM theme', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 501 });

    const res = await request(makeApp())
      .post('/api/auth/check-email')
      .send({ email: 'owner@example.com', registrationVertical: 'generic' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: true });
    expect(prisma.user.findFirst.mock.calls[0][0].where).toEqual({
      email: 'owner@example.com',
      deactivatedAt: null,
      tenant: { vertical: 'generic' },
    });
  });

  test('known active email → 200 { exists: true }', async () => {
    prisma.user.count.mockResolvedValue(1);

    const res = await request(makeApp())
      .post('/api/auth/check-email')
      .send({ email: 'known@example.com' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: true });
    expect(prisma.user.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ email: 'known@example.com', deactivatedAt: null }) })
    );
  });

  test('known active email within a tenant → 200 { exists: true } scoped by registrationTenantId', async () => {
    prisma.user.count.mockResolvedValue(1);

    const res = await request(makeApp())
      .post('/api/auth/check-email')
      .send({ email: 'known@example.com', registrationTenantId: 42 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: true });
    expect(prisma.user.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          email: 'known@example.com',
          tenantId: 42,
          deactivatedAt: null,
        })
      })
    );
  });

  test('known patient email within a tenant → 200 { exists: true } scoped by registrationTenantId', async () => {
    prisma.user.count.mockResolvedValue(0);
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.patient.findFirst.mockResolvedValue({ id: 501 });

    const res = await request(makeApp())
      .post('/api/auth/check-email')
      .send({ email: 'duke@tafmail.com', registrationTenantId: 42 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: true });
    expect(prisma.user.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          email: 'duke@tafmail.com',
          tenantId: 42,
          deactivatedAt: null,
        })
      })
    );
    expect(prisma.contact.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          email: 'duke@tafmail.com',
          tenantId: 42,
          deletedAt: null,
        })
      })
    );
    expect(prisma.patient.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          email: 'duke@tafmail.com',
          tenantId: 42,
          deletedAt: null,
        })
      })
    );
  });

  test('unknown email → 200 { exists: false }', async () => {
    prisma.user.count.mockResolvedValue(0);

    const res = await request(makeApp())
      .post('/api/auth/check-email')
      .send({ email: 'unknown@example.com' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: false });
  });

  test('malformed email → 200 { exists: false }', async () => {
    const res = await request(makeApp())
      .post('/api/auth/check-email')
      .send({ email: 'not-an-email' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: false });
    expect(prisma.user.count).not.toHaveBeenCalled();
  });
});

describe('POST /api/auth/check-organization-name', () => {
  test('checks the normalized organization name globally', async () => {
    prisma.tenant.findFirst.mockResolvedValue({ id: 15 });

    const res = await request(makeApp())
      .post('/api/auth/check-organization-name')
      .send({ name: 'Shared Brand', registrationVertical: 'travel' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ exists: true });
    expect(prisma.tenant.findFirst).toHaveBeenCalledWith({
      where: {
        OR: [
          { organizationNameKey: 'shared brand' },
          { name: 'Shared Brand' },
        ],
      },
      select: { id: true },
    });
  });
});

// ── GET /api/auth/me ─────────────────────────────────────────────────

describe('GET /api/auth/me', () => {
  test('without Authorization header → 401 (verifyToken gate)', async () => {
    const res = await request(makeApp()).get('/api/auth/me');
    expect(res.status).toBe(401);
    // Critical: we must never even reach the route handler.
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  test('happy path → 200 with profile + features.smsConfigured + tenant.themeColor', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 7, name: 'Admin', email: 'admin@globussoft.com', role: 'ADMIN',
      wellnessRole: null, createdAt: new Date('2026-01-01T00:00:00Z'),
      themePreference: 'dark',
      tenant: { id: 1, name: 'Globussoft', slug: 'globussoft', plan: 'PRO', vertical: 'generic', country: 'US', defaultCurrency: 'USD', locale: 'en-US', logoUrl: null, brandColor: null },
    });
    prisma.tenant.findUnique.mockResolvedValue({ themeColor: '#C9A063' });

    const res = await request(makeApp())
      .get('/api/auth/me')
      .set('Authorization', bearer());

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(7);
    expect(res.body.email).toBe('admin@globussoft.com');
    expect(res.body.themePreference).toBe('dark');
    expect(res.body.tenant.slug).toBe('globussoft');
    expect(res.body.tenant.themeColor).toBe('#C9A063');
    // T1.2 feature flag — features.smsConfigured surfaced for the FE to gate
    // the patient-portal OTP UI. The value depends on tenant SmsConfig +
    // MSG91/TWILIO/FAST2SMS env fallbacks (resolveProviderConfig), so we
    // pin the SHAPE (boolean present) rather than the value.
    expect(res.body.features).toBeDefined();
    expect(typeof res.body.features.smsConfigured).toBe('boolean');
  });

  test('token user no longer exists → 404 (not 500)', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    const res = await request(makeApp())
      .get('/api/auth/me')
      .set('Authorization', bearer());

    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/user not found/i);
  });
});

// ── POST /api/auth/logout (#180 + #569 + #914 slice 1) ───────────────

describe('POST /api/auth/logout', () => {
  test('happy path: upserts RevokedToken on jti, clears auth_token cookie, writes LOGOUT audit', async () => {
    const jti = 'a'.repeat(32);
    const res = await request(makeApp())
      .post('/api/auth/logout')
      .set('Authorization', bearer({ jti }))
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    // #180: RevokedToken row upserted keyed on the JWT's jti.
    expect(prisma.revokedToken.upsert).toHaveBeenCalled();
    const upsertArg = prisma.revokedToken.upsert.mock.calls[0][0];
    expect(upsertArg.where.jti).toBe(jti);
    expect(upsertArg.create.reason).toBe('user_logout');
    expect(upsertArg.create.userId).toBe(7);

    // #914 slice 1: auth_token cookie cleared (Path=/api, Max-Age=0 or Expires=1970).
    const cookie = findAuthCookie(res);
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/Path=\/api/i);
    expect(cookie).toMatch(/(Max-Age=0|Expires=Thu, 01 Jan 1970)/i);

    // #569: LOGOUT audit row written.
    const logoutAudit = prisma.auditLog.create.mock.calls.find(
      (c) => c[0] && c[0].data && c[0].data.action === 'LOGOUT',
    );
    expect(logoutAudit).toBeDefined();
    expect(logoutAudit[0].data.entity).toBe('User');
    expect(logoutAudit[0].data.userId).toBe(7);
  });

  test('legacy token (no jti) → 200 { ok:true, revoked:false } (no RevokedToken row)', async () => {
    // Bearer without jti claim — represents the migration-window case.
    const res = await request(makeApp())
      .post('/api/auth/logout')
      .set('Authorization', bearer()) // no jti
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.revoked).toBe(false);
    expect(res.body.reason).toBe('legacy_token_no_jti');
    // Critical: no jti means no stable identifier — we must NOT insert
    // a blank row, otherwise the cleanup job has nothing to key on.
    expect(prisma.revokedToken.upsert).not.toHaveBeenCalled();
  });
});

// ── PUT /api/auth/me — password change (#711) ────────────────────────

describe('PUT /api/auth/me — password change', () => {
  test('wrong current password → 400 "Current password is incorrect"', async () => {
    const hashed = await bcrypt.hash('actual-password', 10);
    prisma.user.findUnique.mockResolvedValue({ id: 7, password: hashed });

    const res = await request(makeApp())
      .put('/api/auth/me')
      .set('Authorization', bearer())
      .send({ currentPassword: 'wrong-current', newPassword: 'newpass123' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/current password is incorrect/i);
    // Critical: wrong old-password aborts BEFORE bcrypt.hash on the new one.
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  test('newPassword without currentPassword → 400', async () => {
    const res = await request(makeApp())
      .put('/api/auth/me')
      .set('Authorization', bearer())
      .send({ newPassword: 'newpass123' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/current password is required/i);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  test('weak newPassword → 400 with code WEAK_PASSWORD (#711)', async () => {
    const res = await request(makeApp())
      .put('/api/auth/me')
      .set('Authorization', bearer())
      .send({ currentPassword: 'anything', newPassword: 'short' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('WEAK_PASSWORD');
    // Complexity check happens before bcrypt.compare on current — we never
    // hit the DB on a malformed new password.
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  test('newPassword > 72 chars → 400 PASSWORD_TOO_LONG (bcrypt truncation guard #711)', async () => {
    // bcrypt silently truncates inputs > 72 bytes — any 100-char password
    // would forever match its first-72-bytes prefix. Reject before hashing.
    const tooLong = 'a1' + 'X'.repeat(72); // 74 chars, satisfies complexity, exceeds length cap
    const res = await request(makeApp())
      .put('/api/auth/me')
      .set('Authorization', bearer())
      .send({ currentPassword: 'anything', newPassword: tooLong });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PASSWORD_TOO_LONG');
  });
});

// ── POST /api/auth/forgot-password (#531 anti-enumeration) ───────────

describe('POST /api/auth/forgot-password', () => {
  test('known email → 200 { status:"ack", code:"RESET_LINK_REQUESTED" }, no token in body', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 7, email: 'admin@globussoft.com' });

    const res = await request(makeApp())
      .post('/api/auth/forgot-password')
      .send({ email: 'admin@globussoft.com' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ack');
    expect(res.body.code).toBe('RESET_LINK_REQUESTED');
    // CRITICAL (#526 / HI-02): the reset token must NEVER ship in the response.
    expect(res.body.resetToken).toBeUndefined();
    expect(res.body.token).toBeUndefined();
  });

  test('unknown email → identical 200 envelope (anti-enumeration #531)', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    const res = await request(makeApp())
      .post('/api/auth/forgot-password')
      .send({ email: 'ghost@nowhere.example' });

    // CRITICAL: known + unknown must return THE SAME shape. If this test
    // ever sees a code/status diff between known + unknown, we've regressed
    // the user-enumeration oracle fix.
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ack');
    expect(res.body.code).toBe('RESET_LINK_REQUESTED');
  });

  test('normalizes email and scopes reset lookup to the selected tenant', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: 7,
      email: 'admin@example.com',
      tenantId: 9,
      tenant: { id: 9, isActive: true },
    });

    const res = await request(makeApp())
      .post('/api/auth/forgot-password')
      .send({ email: ' ADMIN@Example.com ', resetTenantId: 9 });

    expect(res.status).toBe(200);
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email_tenantId: { email: 'admin@example.com', tenantId: 9 } },
      include: { tenant: true },
    });
  });

  test('sends a Travel tenant password reset through its configured sender', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel' });
    prisma.user.findUnique.mockResolvedValue({
      id: 7,
      email: 'advisor@travel.example',
      tenantId: 73,
      tenant: { id: 73, isActive: true, vertical: 'travel' },
    });

    const res = await request(makeApp())
      .post('/api/auth/forgot-password')
      .send({ email: 'advisor@travel.example', resetTenantId: 73 });

    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(emailSender.sendEmail).toHaveBeenCalledOnce());
    expect(emailSender.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 73,
      to: 'advisor@travel.example',
      subject: 'Reset your Globussoft CRM password',
    }));
  });

  test('sends a Travel portal customer reset through the tenant sender', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel' });
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.contact.findFirst.mockResolvedValue({
      id: 81,
      email: 'customer@travel.example',
      tenantId: 73,
      portalPasswordHash: 'existing-hash',
      tenant: { id: 73, isActive: true, vertical: 'travel' },
    });

    const res = await request(makeApp())
      .post('/api/auth/forgot-password')
      .send({ email: 'customer@travel.example', resetTenantId: 73 });

    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(emailSender.sendEmail).toHaveBeenCalledOnce());
    expect(prisma.contact.findFirst).toHaveBeenCalledWith({
      where: {
        email: 'customer@travel.example',
        tenantId: 73,
        deletedAt: null,
        portalPasswordHash: { not: null },
        tenant: { isActive: true, vertical: 'travel' },
      },
      include: { tenant: true },
    });
    expect(emailSender.sendEmail).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 73,
      to: 'customer@travel.example',
      subject: 'Reset your Globussoft CRM password',
      html: expect.stringContaining('&portal=1'),
    }));
    expect(portalResetTokens.resetTokens.size).toBe(1);
  });

  test('does not choose an arbitrary account when an unscoped reset email is duplicated', async () => {
    prisma.user.findMany.mockResolvedValue([
      { id: 7, email: 'shared@example.com', tenantId: 1 },
      { id: 8, email: 'shared@example.com', tenantId: 2 },
    ]);

    const res = await request(makeApp())
      .post('/api/auth/forgot-password')
      .send({ email: 'shared@example.com' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ack', code: 'RESET_LINK_REQUESTED' });
  });

  test('TMC origin sends a TMC-branded reset link back to the dedicated host', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 7, email: 'teacher@themodernclassroom.in' });
    process.env.SENDGRID_API_KEY = 'test-sendgrid-key';
    const originalFetch = globalThis.fetch;
    const sendgridFetch = vi.fn().mockResolvedValue({ ok: true });
    globalThis.fetch = sendgridFetch;

    try {
      const res = await request(makeApp())
        .post('/api/auth/forgot-password')
        .set('Origin', 'https://app.themodernclassroom.in')
        .send({ email: 'teacher@themodernclassroom.in' });

      expect(res.status).toBe(200);
      await vi.waitFor(() => expect(sendgridFetch).toHaveBeenCalledOnce());
      const [url, options] = sendgridFetch.mock.calls[0];
      const payload = JSON.parse(options.body);
      const content = payload.content.map((entry) => entry.value).join('\n');

      expect(url).toBe('https://api.sendgrid.com/v3/mail/send');
      expect(payload.subject).toBe('Reset your The Modern Classroom password');
      expect(content).toContain('https://app.themodernclassroom.in/reset-password?token=');
      expect(content).not.toContain('crm.globusdemos.com/reset-password');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('unapproved origin cannot control the reset link or branding', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 7, email: 'admin@globussoft.com' });
    process.env.SENDGRID_API_KEY = 'test-sendgrid-key';
    process.env.FRONTEND_URL = 'https://crm.globusdemos.com/api/';
    const originalFetch = globalThis.fetch;
    const sendgridFetch = vi.fn().mockResolvedValue({ ok: true });
    globalThis.fetch = sendgridFetch;

    try {
      const res = await request(makeApp())
        .post('/api/auth/forgot-password')
        .set('Origin', 'https://attacker.example')
        .send({ email: 'admin@globussoft.com' });

      expect(res.status).toBe(200);
      await vi.waitFor(() => expect(sendgridFetch).toHaveBeenCalledOnce());
      const payload = JSON.parse(sendgridFetch.mock.calls[0][1].body);
      const content = payload.content.map((entry) => entry.value).join('\n');

      expect(payload.subject).toBe('Reset your Globussoft CRM password');
      expect(content).toContain('https://crm.globusdemos.com/reset-password?token=');
      expect(content).not.toContain('attacker.example');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// ── POST /api/auth/reset-password ────────────────────────────────────

describe('POST /api/auth/reset-password', () => {
  test('weak new password → 400 WEAK_PASSWORD (#711)', async () => {
    const res = await request(makeApp())
      .post('/api/auth/reset-password')
      .send({ token: 'some-token', newPassword: 'short' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('WEAK_PASSWORD');
    // Complexity check happens before the reset-token lookup. The route
    // must enforce the same policy /register and PUT /me enforce per #711.
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  test('invalid/expired reset token → 400 with "Invalid or expired" message', async () => {
    const res = await request(makeApp())
      .post('/api/auth/reset-password')
      .send({ token: 'no-such-token', newPassword: 'newpass123' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/invalid or expired reset token/i);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

// ── POST /api/auth/tenant-switch (#555 lock-per-session) ─────────────

describe('POST /api/auth/tenant-switch', () => {
  test('always returns 410 GONE with code TENANT_SWITCH_DISABLED (#555)', async () => {
    const res = await request(makeApp())
      .post('/api/auth/tenant-switch')
      .set('Authorization', bearer())
      .send({ tenantId: 99 });

    // POLICY (v3.7.3): lock-per-session — picking a tenant requires logout
    // + re-login. Any in-session switcher is a privilege-confusion surface.
    expect(res.status).toBe(410);
    expect(res.body.code).toBe('TENANT_SWITCH_DISABLED');
    expect(res.body.error).toMatch(/log out and log in again/i);
    expect(res.body.hint).toMatch(/logout/i);
  });
});

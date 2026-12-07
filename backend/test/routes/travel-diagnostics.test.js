// @ts-check
/**
 * Travel CRM — diagnostic engine route (backend/routes/travel_diagnostics.js)
 * contract pin (Phase 1 MVP, ~884 LOC).
 *
 * What's pinned
 * -------------
 *   - Question banks (3 routes):
 *       GET    /diagnostic-banks                    all-roles, tenant+sub-brand scoped
 *       GET    /diagnostic-banks/:id                INVALID_ID + NOT_FOUND
 *                                                   + SUB_BRAND_DENIED for non-admins
 *       POST   /diagnostic-banks                    ADMIN-only, MISSING_FIELDS,
 *                                                   INVALID_JSON, EMPTY_QUESTIONS,
 *                                                   EMPTY_BANDS, version auto-increment
 *   - Diagnostic submissions (4 routes):
 *       POST   /diagnostics                         MISSING_FIELDS, BANK_NOT_FOUND,
 *                                                   BANK_INACTIVE, scores + persists
 *       GET    /diagnostics                         pagination + filter scoping
 *       GET    /diagnostics/:id                     INVALID_ID + NOT_FOUND
 *       POST   /diagnostics/:id/talking-points/regen ADMIN/MANAGER-gated, persists
 *                                                   talkingPointsJson envelope
 *       POST   /diagnostics/:id/form-vs-call/compare ADMIN/MANAGER-gated, requires
 *                                                   callAnswers OR callTranscript
 *       POST   /diagnostics/banks/:id/request-change any travel role; files a GS
 *                                                   change-request Ticket (PRD §4.2
 *                                                   Phase-1 view-only scoring);
 *                                                   sanitizes summary/details
 *   - Public endpoints (no auth — Phase 2 Travel Stall wizard):
 *       GET    /diagnostics/public/banks            tenant resolved by ?tenantSlug,
 *                                                   scoringRulesJson STRIPPED
 *       POST   /diagnostics/public/submit           dedup-aware contact create,
 *                                                   raw score NOT in response
 *
 * Pinned guards: verifyToken → [requirePermission?] → requireTravelTenant → handler.
 * Public routes bypass auth (allowlisted in server.js openPaths).
 *
 * Failure-path codes pinned by the route source as of this commit:
 *   400 INVALID_ID / INVALID_BANK_ID / MISSING_FIELDS / INVALID_JSON /
 *       EMPTY_QUESTIONS / EMPTY_BANDS / INVALID_SUB_BRAND
 *   401 — verifyToken (missing Bearer)
 *   403 WRONG_VERTICAL / SUB_BRAND_DENIED — guard stack
 *   404 NOT_FOUND / BANK_NOT_FOUND / TENANT_NOT_FOUND
 *   409 BANK_INACTIVE — submission against deactivated bank
 *   500 BANK_CORRUPTED — bank JSON unparseable at submit time
 *
 * Test pattern mirrors backend/test/routes/travel-visa-analytics.test.js
 * (commit 84593764) — patch the prisma singleton + mock the LLM router +
 * mock the PDF renderer BEFORE requiring the route, then drive supertest
 * with real HS256 JWTs signed with the dev-fallback secret. verifyToken +
 * requirePermission + requireTravelTenant all stay in the chain.
 *
 * Scope note: this file is large (884 LOC, 9 endpoints). We pin the
 * high-value contracts — auth/vertical/role gates, the bank-create JSON
 * validation chain, the diagnostic-submit happy + BANK_INACTIVE paths,
 * and the public-quiz scoring-strip + customer-facing payload. We do NOT
 * exhaustively cover every error branch (PDF best-effort failures,
 * llmRouter network errors, dedup-result-attach branches) — those land
 * in the e2e gate spec at e2e/tests/travel-diagnostics-api.spec.js.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const JWT_SECRET = process.env.JWT_SECRET || 'enterprise_super_secret_key_2026';

// ─── CJS self-mocking — patch on the SAME require() path the route uses ───
// vi.mock() cannot reliably intercept the SUT's `require()` of a CJS module
// when the SUT is itself loaded via createRequire. The proven pattern
// (callified.test.js + ratehawk.test.js + booking_expedia.test.js) is to
// require the module here + overwrite its `module.exports.fn` properties.
// The router then sees the patched fns in its closure when it require()s
// these modules — same singleton instance.

const llmRouter = requireCJS('../../lib/llmRouter');
llmRouter.routeRequest = vi.fn();

const pdfRenderer = requireCJS('../../services/pdfRenderer');
pdfRenderer.renderTravelDiagnosticPdf = vi.fn();

const dedup = requireCJS('../../utils/deduplication');
dedup.findDuplicateContactFull = vi.fn();

// Stub fs.promises.writeFile + mkdirSync so the route's PDF best-effort
// write doesn't touch disk. We patch on the cached module — same node
// global fs across both the test file and the route.
const fs = requireCJS('fs');
const originalWriteFile = fs.promises.writeFile;
const originalMkdirSync = fs.mkdirSync;
fs.promises.writeFile = vi.fn().mockResolvedValue(undefined);
fs.mkdirSync = vi.fn();

// Patch prisma singleton.
prisma.travelDiagnosticQuestionBank = {
  ...(prisma.travelDiagnosticQuestionBank || {}),
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
};
prisma.travelKnowledgeBaseFile = {
  ...(prisma.travelKnowledgeBaseFile || {}),
  findMany: vi.fn(),
};
prisma.travelDiagnostic = {
  ...(prisma.travelDiagnostic || {}),
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  deleteMany: vi.fn(),
  count: vi.fn(),
};
prisma.tmcTeacherCatalogueResponse = {
  ...(prisma.tmcTeacherCatalogueResponse || {}),
  findMany: vi.fn(),
  count: vi.fn(),
};
// FR-5 curriculum-fit lookup delegate.
prisma.travelCurriculumMapping = {
  ...(prisma.travelCurriculumMapping || {}),
  findMany: vi.fn(),
};
// RAG knowledge-base sidecar lookup (2026-08-04).
prisma.travelDiagnosticRagResult = {
  ...(prisma.travelDiagnosticRagResult || {}),
  findUnique: vi.fn(),
  findMany: vi.fn(),
};
prisma.contact = {
  ...(prisma.contact || {}),
  findMany: vi.fn(),
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
};
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn().mockResolvedValue({
  id: 1, vertical: 'travel', name: 'Test Travel', slug: 'test-travel',
});
prisma.tenant.findFirst = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findUnique = vi.fn().mockResolvedValue({ role: 'ADMIN', subBrandAccess: null });
prisma.user.findMany = vi.fn();
prisma.revokedToken = prisma.revokedToken || {};
prisma.revokedToken.findUnique = vi.fn().mockResolvedValue(null);
prisma.auditLog = {
  ...(prisma.auditLog || {}),
  create: vi.fn().mockResolvedValue({ id: 1 }),
  findFirst: vi.fn().mockResolvedValue(null),
};
// PRD §4.2 request-change → Ticket write.
prisma.ticket = {
  ...(prisma.ticket || {}),
  create: vi.fn(),
};
// Recommendation top-K + chosen-interests settings (2026-08-27) — both
// zero-migration TenantSetting-backed (see diagnosticRecommendationSettings.js
// / diagnosticChosenInterests.js).
prisma.tenantSetting = {
  ...(prisma.tenantSetting || {}),
  findUnique: vi.fn(),
  upsert: vi.fn(),
};
// Notification-settings routes (2026-08-28) — WhatsApp connection status
// feeds the GET response's channelAvailability, and sendTestNotification is
// self-mocked directly here so this file tests the ROUTE's plumbing (auth,
// validation, response shape), not diagnosticNotifications.js's own send
// logic (that's covered in test/lib/diagnosticNotifications.test.js).
const whatsappWebClient = requireCJS('../../services/whatsappWebClient');
whatsappWebClient.isConnected = vi.fn().mockReturnValue(false);
const diagnosticNotifications = requireCJS('../../lib/diagnosticNotifications');
diagnosticNotifications.sendTestNotification = vi.fn();

const router = requireCJS('../../routes/travel_diagnostics');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/travel', router);
  return app;
}

function tokenFor(role = 'ADMIN', { userId = 7, tenantId = 1 } = {}) {
  return jwt.sign(
    { userId, tenantId, role, email: `${role.toLowerCase()}@test.local` },
    JWT_SECRET,
    { expiresIn: '1h' },
  );
}

// Bank scoring fixture — single-question, two-band, weighted-sum.
const QUESTIONS_JSON = JSON.stringify({
  method: 'weighted-sum',
  questions: [
    {
      id: 'budget',
      text: 'What is your budget?',
      type: 'single',
      options: [
        { value: 'low', label: 'Low', weight: 1 },
        { value: 'high', label: 'High', weight: 5 },
      ],
    },
  ],
});
const SCORING_JSON = JSON.stringify({
  bands: [
    { minScore: 0, maxScore: 2, classification: 'level_1', label: 'Budget', recommendedTier: 'entry' },
    { minScore: 3, maxScore: 10, classification: 'level_2', label: 'Premium', recommendedTier: 'premium' },
  ],
});

function bankRow(overrides = {}) {
  return {
    id: 100,
    tenantId: 1,
    subBrand: 'tmc',
    version: 1,
    questionsJson: QUESTIONS_JSON,
    scoringRulesJson: SCORING_JSON,
    isActive: true,
    ...overrides,
  };
}

beforeEach(() => {
  prisma.travelDiagnosticQuestionBank.findMany.mockReset().mockResolvedValue([]);
  prisma.travelDiagnosticQuestionBank.findFirst.mockReset().mockResolvedValue(null);
  prisma.travelDiagnosticQuestionBank.create.mockReset().mockResolvedValue(bankRow());
  prisma.travelDiagnosticQuestionBank.update.mockReset().mockResolvedValue(bankRow());
  prisma.travelKnowledgeBaseFile.findMany.mockReset().mockResolvedValue([]);
  prisma.travelDiagnostic.findMany.mockReset().mockResolvedValue([]);
  prisma.travelDiagnostic.findFirst.mockReset().mockResolvedValue(null);
  prisma.travelDiagnostic.create.mockReset().mockResolvedValue({
    id: 500, tenantId: 1, subBrand: 'tmc', contactId: null, leadId: null,
    questionBankId: 100, answersJson: '{}', score: 5,
    classification: 'level_2', classificationLabel: 'Premium', recommendedTier: 'premium',
    reportPdfUrl: null, talkingPointsJson: null, formVsCallJson: null,
  });
  prisma.travelDiagnostic.update.mockReset().mockResolvedValue({ id: 500 });
  prisma.travelDiagnostic.deleteMany.mockReset().mockResolvedValue({ count: 0 });
  prisma.travelDiagnostic.count.mockReset().mockResolvedValue(0);
  prisma.tmcTeacherCatalogueResponse.findMany.mockReset().mockResolvedValue([]);
  prisma.tmcTeacherCatalogueResponse.count.mockReset().mockResolvedValue(0);
  prisma.travelCurriculumMapping.findMany.mockReset().mockResolvedValue([]);
  prisma.travelDiagnosticRagResult.findUnique.mockReset().mockResolvedValue(null);
  prisma.travelDiagnosticRagResult.findMany.mockReset().mockResolvedValue([]);
  prisma.contact.findMany.mockReset().mockResolvedValue([]);
  prisma.contact.findUnique.mockReset().mockResolvedValue(null);
  prisma.contact.findFirst.mockReset().mockResolvedValue(null);
  prisma.contact.create.mockReset().mockResolvedValue({ id: 900, tenantId: 1 });
  prisma.tenant.findUnique.mockReset().mockResolvedValue({
    id: 1, vertical: 'travel', name: 'Test Travel', slug: 'test-travel',
  });
  prisma.tenant.findFirst.mockReset().mockResolvedValue(null);
  prisma.user.findUnique.mockReset().mockResolvedValue({ role: 'ADMIN', subBrandAccess: null });
  prisma.revokedToken.findUnique.mockReset().mockResolvedValue(null);
  prisma.auditLog.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.auditLog.findFirst.mockReset().mockResolvedValue(null);
  // Echo the create payload back so subject/status assertions read the row
  // the route actually wrote.
  prisma.ticket.create.mockReset().mockImplementation(async ({ data }) => ({ id: 321, ...data }));
  llmRouter.routeRequest.mockReset().mockResolvedValue({
    text: '[STUB-TALKING-POINTS] 85% match (synthetic)',
    model: 'stub-claude-opus',
    stub: true,
  });
  pdfRenderer.renderTravelDiagnosticPdf.mockReset().mockResolvedValue(Buffer.from('stub-pdf'));
  dedup.findDuplicateContactFull.mockReset().mockResolvedValue(null);
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.tenantSetting.upsert.mockReset().mockResolvedValue({});
  prisma.user.findMany.mockReset().mockResolvedValue([]);
  whatsappWebClient.isConnected.mockReset().mockReturnValue(false);
  diagnosticNotifications.sendTestNotification.mockReset();
});

// ─── Auth + vertical gates ────────────────────────────────────────────

describe('travel-diagnostics — auth + vertical gates', () => {
  test('missing Bearer on GET /diagnostic-banks → 401', async () => {
    const res = await request(makeApp()).get('/api/travel/diagnostic-banks');
    expect(res.status).toBe(401);
    expect(prisma.travelDiagnosticQuestionBank.findMany).not.toHaveBeenCalled();
  });

  test('non-travel tenant → 403 WRONG_VERTICAL (GET /diagnostic-banks)', async () => {
    prisma.tenant.findUnique.mockResolvedValue({
      id: 1, vertical: 'generic', name: 'Generic Co', slug: 'generic',
    });
    const res = await request(makeApp())
      .get('/api/travel/diagnostic-banks')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'WRONG_VERTICAL' });
    expect(prisma.travelDiagnosticQuestionBank.findMany).not.toHaveBeenCalled();
  });

  test('USER role rejected by verifyRole on POST /diagnostic-banks (ADMIN-only)', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'USER', subBrandAccess: null });
    const res = await request(makeApp())
      .post('/api/travel/diagnostic-banks')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ subBrand: 'tmc', questionsJson: QUESTIONS_JSON, scoringRulesJson: SCORING_JSON });
    expect(res.status).toBe(403);
    // the RBAC gate rejects before the route handler — no DB write attempted.
    expect(prisma.travelDiagnosticQuestionBank.create).not.toHaveBeenCalled();
  });
});

// ─── GET /diagnostic-banks ────────────────────────────────────────────

describe('GET /tmc-catalogue-responses (ADMIN)', () => {
  test('returns tenant-scoped teacher selections with parsed catalogue snapshots', async () => {
    const selectedCatalogues = [{ driveFileId: 'tmc-pdf-1', fileName: 'Nepal School Trip.pdf' }];
    prisma.tmcTeacherCatalogueResponse.findMany.mockResolvedValue([{
      id: 61,
      selectedFilesJson: JSON.stringify(selectedCatalogues),
      submittedAt: new Date('2026-11-10T10:00:00.000Z'),
      teacher: { id: 55, name: 'Asha Teacher', email: 'asha@example.test' },
    }]);
    prisma.tmcTeacherCatalogueResponse.count.mockResolvedValue(1);

    const res = await request(makeApp())
      .get('/api/travel/tmc-catalogue-responses?limit=10&offset=0')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      total: 1,
      limit: 10,
      offset: 0,
      responses: [{
        id: 61,
        teacher: { id: 55, name: 'Asha Teacher', email: 'asha@example.test' },
        selectedCatalogues,
      }],
    });
    expect(prisma.tmcTeacherCatalogueResponse.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1 },
      take: 10,
      skip: 0,
    }));
    expect(prisma.tmcTeacherCatalogueResponse.count).toHaveBeenCalledWith({ where: { tenantId: 1 } });
  });

  test('returns public-form respondent details in the same admin response list', async () => {
    prisma.tmcTeacherCatalogueResponse.findMany.mockResolvedValue([{
      id: 62,
      teacherContactId: null,
      respondentName: 'Asha Public Teacher',
      respondentEmail: 'asha@example.test',
      respondentPhone: '+91 99999 12345',
      selectedFilesJson: JSON.stringify([{ driveFileId: 'tmc-pdf-2', fileName: 'Rajasthan Schools.pdf' }]),
      submittedAt: new Date('2026-11-12T10:00:00.000Z'),
      teacher: null,
    }]);
    prisma.tmcTeacherCatalogueResponse.count.mockResolvedValue(1);

    const res = await request(makeApp())
      .get('/api/travel/tmc-catalogue-responses?limit=10&offset=0')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);

    expect(res.status).toBe(200);
    expect(res.body.responses[0]).toMatchObject({
      id: 62,
      teacher: { id: null, name: 'Asha Public Teacher', email: 'asha@example.test', phone: '+91 99999 12345' },
      source: 'public_form',
      selectedCatalogues: [{ driveFileId: 'tmc-pdf-2', fileName: 'Rajasthan Schools.pdf' }],
    });
  });

  test('filters the response list to a teacher for notification deep links', async () => {
    prisma.tmcTeacherCatalogueResponse.findMany.mockResolvedValue([{
      id: 61,
      selectedFilesJson: '[]',
      submittedAt: new Date('2026-11-10T10:00:00.000Z'),
      teacher: { id: 55, name: 'Asha Teacher', email: 'asha@example.test' },
    }]);
    prisma.tmcTeacherCatalogueResponse.count.mockResolvedValue(1);

    const res = await request(makeApp())
      .get('/api/travel/tmc-catalogue-responses?teacherId=55')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);

    expect(res.status).toBe(200);
    expect(res.body.responses).toHaveLength(1);
    expect(prisma.tmcTeacherCatalogueResponse.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, teacherContactId: 55 },
    }));
    expect(prisma.tmcTeacherCatalogueResponse.count).toHaveBeenCalledWith({
      where: { tenantId: 1, teacherContactId: 55 },
    });
  });

  test('rejects invalid teacher ids in response deep links', async () => {
    const res = await request(makeApp())
      .get('/api/travel/tmc-catalogue-responses?teacherId=abc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_TEACHER_ID');
    expect(prisma.tmcTeacherCatalogueResponse.findMany).not.toHaveBeenCalled();
  });

  test('rejects non-admin travel roles before reading teacher responses', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'MANAGER', subBrandAccess: null });

    const res = await request(makeApp())
      .get('/api/travel/tmc-catalogue-responses')
      .set('Authorization', `Bearer ${tokenFor('MANAGER')}`);

    expect(res.status).toBe(403);
    expect(prisma.tmcTeacherCatalogueResponse.findMany).not.toHaveBeenCalled();
  });
});

describe('GET /diagnostic-banks', () => {
  test('happy: lists banks scoped to tenant, active filter applied', async () => {
    prisma.travelDiagnosticQuestionBank.findMany.mockResolvedValue([
      bankRow({ id: 100, subBrand: 'tmc', version: 2, isActive: true }),
      bankRow({ id: 99, subBrand: 'tmc', version: 1, isActive: false }),
    ]);
    const res = await request(makeApp())
      .get('/api/travel/diagnostic-banks?subBrand=tmc&active=true')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body.banks).toHaveLength(2);
    expect(prisma.travelDiagnosticQuestionBank.findMany.mock.calls[0][0]).toMatchObject({
      where: { tenantId: 1, subBrand: 'tmc', isActive: true },
      orderBy: [{ subBrand: 'asc' }, { version: 'desc' }],
      take: 100,
    });
  });

  test('invalid subBrand → 400 INVALID_SUB_BRAND from assertValidSubBrand', async () => {
    const res = await request(makeApp())
      .get('/api/travel/diagnostic-banks?subBrand=NOPE')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_SUB_BRAND' });
  });
});

// ─── GET /diagnostic-banks/:id ────────────────────────────────────────

describe('GET /diagnostic-banks/:id', () => {
  test('non-numeric id → 400 INVALID_ID', async () => {
    const res = await request(makeApp())
      .get('/api/travel/diagnostic-banks/not-a-number')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_ID' });
    expect(prisma.travelDiagnosticQuestionBank.findFirst).not.toHaveBeenCalled();
  });

  test('row missing → 404 NOT_FOUND', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .get('/api/travel/diagnostic-banks/100')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
  });

  test('sub-brand-restricted user denied → 403 SUB_BRAND_DENIED', async () => {
    prisma.user.findUnique.mockResolvedValue({
      role: 'MANAGER',
      subBrandAccess: JSON.stringify(['rfu']),
    });
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow({ subBrand: 'tmc' }));
    const res = await request(makeApp())
      .get('/api/travel/diagnostic-banks/100')
      .set('Authorization', `Bearer ${tokenFor('MANAGER')}`);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'SUB_BRAND_DENIED' });
  });
});

// ─── POST /diagnostic-banks (ADMIN) ────────────────────────────────────

describe('POST /diagnostic-banks (ADMIN)', () => {
  test('missing fields → 400 MISSING_FIELDS', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostic-banks')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ subBrand: 'tmc' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_FIELDS' });
    expect(prisma.travelDiagnosticQuestionBank.create).not.toHaveBeenCalled();
  });

  test('unparseable questionsJson → 400 INVALID_JSON', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostic-banks')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({
        subBrand: 'tmc',
        questionsJson: '{not valid json',
        scoringRulesJson: SCORING_JSON,
      });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_JSON' });
  });

  test('empty questions array → 400 EMPTY_QUESTIONS', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostic-banks')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({
        subBrand: 'tmc',
        questionsJson: JSON.stringify({ questions: [], method: 'weighted-sum' }),
        scoringRulesJson: SCORING_JSON,
      });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'EMPTY_QUESTIONS' });
  });

  test('empty bands array → 400 EMPTY_BANDS', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostic-banks')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({
        subBrand: 'tmc',
        questionsJson: QUESTIONS_JSON,
        scoringRulesJson: JSON.stringify({ bands: [] }),
      });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'EMPTY_BANDS' });
  });

  test('happy: creates with auto-incremented version per (tenantId, subBrand)', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue({ version: 3 });
    prisma.travelDiagnosticQuestionBank.create.mockResolvedValue(bankRow({ version: 4 }));
    const res = await request(makeApp())
      .post('/api/travel/diagnostic-banks')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({
        subBrand: 'tmc',
        questionsJson: QUESTIONS_JSON,
        scoringRulesJson: SCORING_JSON,
      });
    expect(res.status).toBe(201);
    // Confirm next-version computation found existing max + 1.
    expect(prisma.travelDiagnosticQuestionBank.findFirst.mock.calls[0][0]).toMatchObject({
      where: { tenantId: 1, subBrand: 'tmc' },
      orderBy: { version: 'desc' },
    });
    const createCall = prisma.travelDiagnosticQuestionBank.create.mock.calls[0][0];
    expect(createCall.data).toMatchObject({
      tenantId: 1,
      subBrand: 'tmc',
      version: 4,
      isActive: true,
    });
  });
});

// ─── POST /diagnostics (submit) ───────────────────────────────────────

describe('POST /diagnostics (submit)', () => {
  test('missing bankId or answers → 400 MISSING_FIELDS', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ bankId: 100 });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_FIELDS' });
    expect(prisma.travelDiagnostic.create).not.toHaveBeenCalled();
  });

  test('bank not found → 404 BANK_NOT_FOUND', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/travel/diagnostics')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ bankId: 100, answers: { budget: 'high', preferred_trip_types: ['domestic'] } });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'BANK_NOT_FOUND' });
  });

  test('inactive bank → 409 BANK_INACTIVE', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow({ isActive: false }));
    const res = await request(makeApp())
      .post('/api/travel/diagnostics')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ bankId: 100, answers: { budget: 'high' } });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'BANK_INACTIVE' });
    expect(prisma.travelDiagnostic.create).not.toHaveBeenCalled();
  });

  test('happy: scores via weighted-sum + persists snapshot + surfaces classification', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow());
    // budget=high (weight 5) → score 5 → band level_2 / Premium / premium.
    const res = await request(makeApp())
      .post('/api/travel/diagnostics')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ bankId: 100, answers: { budget: 'high', preferred_trip_types: ['domestic'] } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      score: 5,
      classification: 'level_2',
      classificationLabel: 'Premium',
      recommendedTier: 'premium',
    });
    // Persist call captured the snapshot + correct tenantId/subBrand.
    const createCall = prisma.travelDiagnostic.create.mock.calls[0][0];
    expect(createCall.data).toMatchObject({
      tenantId: 1,
      subBrand: 'tmc',
      questionBankId: 100,
      score: 5,
      classification: 'level_2',
    });
    // The questionsJson column holds a JSON-stringified snapshot envelope.
    const snapshot = JSON.parse(createCall.data.questionsJson);
    expect(snapshot).toMatchObject({
      bankId: 100,
      bankVersion: 1,
      questionsJson: expect.any(String),
    });
    expect(JSON.parse(snapshot.questionsJson).questions[0]).toMatchObject({
      id: 'preferred_trip_types',
      required: true,
      type: 'multi-select',
    });
  });

  test('TMC API submit rejects a missing required trip-type preference', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow());
    const res = await request(makeApp())
      .post('/api/travel/diagnostics')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ bankId: 100, answers: { budget: 'high' } });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'REQUIRED_QUESTION_MISSING',
      questionId: 'preferred_trip_types',
    });
    expect(prisma.travelDiagnostic.create).not.toHaveBeenCalled();
  });
});

// ─── POST /diagnostics — FR-5 curriculum-fit recommendations (TMC) ─────

describe('POST /diagnostics — curriculum-fit recommendations (FR-5)', () => {
  const MAPPING_ROWS = [
    { id: 1, subject: 'Geography', learningOutcome: 'Glacial landforms', fitRationale: 'Alps glaciation', destinationLabel: 'Switzerland + Austria', destinationId: null, fitScore: 80 },
    { id: 3, subject: 'Geography', learningOutcome: 'River systems', fitRationale: 'Rhine basin', destinationLabel: 'Switzerland + Austria', destinationId: null, fitScore: 90 },
    { id: 2, subject: 'Geography', learningOutcome: 'Plate tectonics', fitRationale: 'Iceland rifts', destinationLabel: 'Italy + Iceland', destinationId: null, fitScore: 70 },
  ];

  test('TMC submit WITH curriculum/grade/subject → ranked recommendations + cached on the row', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow()); // subBrand tmc
    prisma.travelCurriculumMapping.findMany.mockResolvedValue(MAPPING_ROWS);
    const res = await request(makeApp())
      .post('/api/travel/diagnostics')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ bankId: 100, answers: { budget: 'high', preferred_trip_types: ['international'] }, curriculum: 'CBSE', grade: 'Class 9', subject: 'Geography' });
    expect(res.status).toBe(201);
    // Aggregated by destination, ranked by AVG fitScore desc.
    // Switzerland avg(80,90)=85 ranks above Italy avg(70)=70.
    expect(res.body.recommendations[0]).toMatchObject({ destination: 'Switzerland + Austria', fitScore: 85 });
    expect(res.body.recommendations[0].reasons.length).toBe(2);
    expect(res.body.recommendations[1]).toMatchObject({ destination: 'Italy + Iceland', fitScore: 70 });
    // Lookup scoped to tenant + active + curriculum context.
    const fbArgs = prisma.travelCurriculumMapping.findMany.mock.calls[0][0];
    expect(fbArgs.where).toMatchObject({ tenantId: 1, isActive: true, curriculum: 'CBSE', grade: 'Class 9', subject: 'Geography' });
    // Snapshot cached on the diagnostic row (FR-6).
    const createData = prisma.travelDiagnostic.create.mock.calls[0][0].data;
    expect(typeof createData.curriculumFitJson).toBe('string');
    expect(JSON.parse(createData.curriculumFitJson).recommendations[0].destination).toBe('Switzerland + Austria');
  });

  test('TMC submit WITHOUT curriculum context → no recommendations, no lookup, null cache', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow());
    const res = await request(makeApp())
      .post('/api/travel/diagnostics')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ bankId: 100, answers: { budget: 'high', preferred_trip_types: ['domestic'] } });
    expect(res.status).toBe(201);
    expect(res.body.recommendations).toEqual([]);
    expect(prisma.travelCurriculumMapping.findMany).not.toHaveBeenCalled();
    expect(prisma.travelDiagnostic.create.mock.calls[0][0].data.curriculumFitJson).toBeNull();
  });

  test('non-TMC sub-brand with curriculum fields → curriculum lookup is skipped', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow({ subBrand: 'rfu' }));
    const res = await request(makeApp())
      .post('/api/travel/diagnostics')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ bankId: 100, answers: { budget: 'high' }, curriculum: 'CBSE', grade: 'Class 9' });
    expect(res.status).toBe(201);
    expect(res.body.recommendations).toEqual([]);
    expect(prisma.travelCurriculumMapping.findMany).not.toHaveBeenCalled();
  });
});

// ─── POST /diagnostics/:id/report-pdf/regen ───────────────────────────

describe('POST /diagnostics/:id/report-pdf/regen', () => {
  test('regenerates the branded PDF + returns a fresh reportPdfUrl', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue({
      id: 500,
      tenantId: 1,
      subBrand: 'tmc',
      contactId: null,
      questionsJson: JSON.stringify({ bankId: 100, bankVersion: 1, questionsJson: QUESTIONS_JSON }),
    });
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/500/report-pdf/regen')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.reportPdfUrl).toMatch(/^\/api\/uploads\/diagnostics\/diag-500-/);
    expect(pdfRenderer.renderTravelDiagnosticPdf).toHaveBeenCalledTimes(1);
  });

  test('404 when the diagnostic does not exist', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/999/report-pdf/regen')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({});
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(pdfRenderer.renderTravelDiagnosticPdf).not.toHaveBeenCalled();
  });

  test('400 on a non-numeric id', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/abc/report-pdf/regen')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_ID');
  });
});

// ─── GET /diagnostics + GET /diagnostics/:id ──────────────────────────

describe('GET /diagnostics (list)', () => {
  test('happy: paginated with default limit, filters narrow where clause', async () => {
    prisma.travelDiagnostic.findMany.mockResolvedValue([{ id: 500 }, { id: 501 }]);
    prisma.travelDiagnostic.count.mockResolvedValue(2);
    const res = await request(makeApp())
      .get('/api/travel/diagnostics?subBrand=tmc&classification=level_2&contactId=42&limit=25&offset=10')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      total: 2,
      limit: 25,
      offset: 10,
    });
    expect(prisma.travelDiagnostic.findMany.mock.calls[0][0]).toMatchObject({
      where: { tenantId: 1, subBrand: 'tmc', classification: 'level_2', contactId: 42 },
    });
    expect(res.body).toMatchObject({ sortBy: 'submitted', sortOrder: 'desc' });
  });

  test('sorts the full dataset before applying offset/limit', async () => {
    prisma.travelDiagnostic.findMany.mockResolvedValue([
      { id: 1, tenantId: 1, subBrand: 'tmc', contactId: null, score: 1, classification: 'level_1', classificationLabel: 'One', recommendedTier: 'premium', createdAt: '2026-06-03T10:00:00.000Z' },
      { id: 2, tenantId: 1, subBrand: 'tmc', contactId: null, score: 2, classification: 'level_1', classificationLabel: 'Two', recommendedTier: 'entry', createdAt: '2026-06-01T10:00:00.000Z' },
      { id: 3, tenantId: 1, subBrand: 'tmc', contactId: null, score: 3, classification: 'level_1', classificationLabel: 'Three', recommendedTier: 'primary', createdAt: '2026-06-02T10:00:00.000Z' },
    ]);
    prisma.travelDiagnostic.count.mockResolvedValue(3);

    const res = await request(makeApp())
      .get('/api/travel/diagnostics?sortBy=submitted&sortOrder=asc&limit=1&offset=1')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 3, limit: 1, offset: 1, sortBy: 'submitted', sortOrder: 'asc' });
    expect(res.body.diagnostics).toHaveLength(1);
    expect(res.body.diagnostics[0].id).toBe(3);
  });

  test('accepts fromDate + toDate and narrows createdAt inclusively', async () => {
    prisma.travelDiagnostic.findMany.mockResolvedValue([{ id: 500, createdAt: '2026-06-23T15:37:15.000Z' }]);
    prisma.travelDiagnostic.count.mockResolvedValue(1);
    const res = await request(makeApp())
      .get('/api/travel/diagnostics?fromDate=2026-06-20&toDate=2026-06-23')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(prisma.travelDiagnostic.findMany.mock.calls[0][0].where).toMatchObject({
      tenantId: 1,
      createdAt: {
        gte: new Date('2026-06-20T00:00:00.000Z'),
        lte: new Date('2026-06-23T23:59:59.999Z'),
      },
    });
  });

  test('invalid fromDate yields 400 INVALID_DATE', async () => {
    const res = await request(makeApp())
      .get('/api/travel/diagnostics?fromDate=not-a-date')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_DATE' });
    expect(prisma.travelDiagnostic.findMany).not.toHaveBeenCalled();
  });

  test('non-numeric :id on GET /diagnostics/:id → 400 INVALID_ID', async () => {
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/abc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_ID' });
  });
});

// ─── GET /diagnostics/:id — chosenInterests (2026-08-27) ──────────────

describe('GET /diagnostics/:id — chosenInterests', () => {
  test('includes null chosenInterests when the school never submitted any', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue({
      id: 500, tenantId: 1, subBrand: 'tmc', contactId: null,
    });
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/500')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body.chosenInterests).toBeNull();
  });

  test('includes the submitted interests when present', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue({
      id: 500, tenantId: 1, subBrand: 'tmc', contactId: null,
    });
    prisma.tenantSetting.findUnique.mockResolvedValue({
      value: JSON.stringify({
        interests: [{ name: 'Hampi Heritage Trail', driveLink: 'https://drive.example/hampi' }],
        submittedAt: '2026-08-27T10:00:00.000Z',
      }),
    });
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/500')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body.chosenInterests).toEqual({
      interests: [{ name: 'Hampi Heritage Trail', driveLink: 'https://drive.example/hampi' }],
      submittedAt: '2026-08-27T10:00:00.000Z',
    });
    expect(prisma.tenantSetting.findUnique).toHaveBeenCalledWith({
      where: { tenantId_key: { tenantId: 1, key: 'travel.diagnostic.interests.500' } },
    });
  });
});

// ─── GET/PUT /diagnostics/recommendation-settings (2026-08-27) ────────

describe('GET /diagnostics/recommendation-settings', () => {
  test('happy: returns the default topK when unset', async () => {
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/recommendation-settings?subBrand=tmc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ topK: 10, min: 3, max: 20, default: 10 });
  });

  test('happy: returns a previously-saved custom topK', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: JSON.stringify({ topK: 15 }) });
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/recommendation-settings?subBrand=tmc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body.topK).toBe(15);
  });

  test('invalid subBrand → 400 INVALID_SUB_BRAND', async () => {
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/recommendation-settings?subBrand=NOPE')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_SUB_BRAND' });
  });

  test('missing Bearer → 401', async () => {
    const res = await request(makeApp()).get('/api/travel/diagnostics/recommendation-settings?subBrand=tmc');
    expect(res.status).toBe(401);
  });
});

describe('PUT /diagnostics/recommendation-settings', () => {
  test('happy: ADMIN saves a new topK', async () => {
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/recommendation-settings')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ subBrand: 'tmc', topK: 12 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ topK: 12 });
    expect(prisma.tenantSetting.upsert.mock.calls[0][0]).toMatchObject({
      where: { tenantId_key: { tenantId: 1, key: 'travel.diagnostics.topK.tmc' } },
    });
  });

  test('out-of-range numeric topK is clamped, not rejected', async () => {
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/recommendation-settings')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ subBrand: 'tmc', topK: 500 });
    expect(res.status).toBe(200);
    expect(res.body.topK).toBe(20);
  });

  test('non-numeric topK → 400 INVALID_TOP_K', async () => {
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/recommendation-settings')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ subBrand: 'tmc', topK: 'lots' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_TOP_K' });
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test('USER role rejected (ADMIN-only write)', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'USER', subBrandAccess: null });
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/recommendation-settings')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ subBrand: 'tmc', topK: 12 });
    expect(res.status).toBe(403);
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });
});

// ─── GET/PUT/POST /diagnostics/notification-settings (2026-08-28) ─────

describe('GET /diagnostics/notification-settings', () => {
  test('happy: hydrates saved recipients with name/email + reports channel availability', async () => {
    // Pin SENDGRID_API_KEY explicitly — the route reads it directly from
    // process.env, so the assertion must not depend on the ambient
    // environment's actual value.
    const priorKey = process.env.SENDGRID_API_KEY;
    delete process.env.SENDGRID_API_KEY;
    prisma.tenantSetting.findUnique.mockImplementation(({ where }) => (
      ['generic.email.sendgrid', 'travel.email.sendgrid'].includes(where?.tenantId_key?.key)
        ? null
        : { value: JSON.stringify({ recipients: [{ userId: 7, channels: ['db', 'email'] }] }) }
    ));
    prisma.user.findMany.mockResolvedValue([{ id: 7, name: 'Priya', email: 'priya@example.com', phone: null }]);
    whatsappWebClient.isConnected.mockReturnValue(true);

    const res = await request(makeApp())
      .get('/api/travel/diagnostics/notification-settings?subBrand=tmc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);

    expect(res.status).toBe(200);
    expect(res.body.recipients).toEqual([
      { userId: 7, name: 'Priya', email: 'priya@example.com', hasPhone: false, channels: ['db', 'email'] },
    ]);
    expect(res.body.channelAvailability).toEqual({ db: true, email: false, whatsapp: true });
    if (priorKey === undefined) delete process.env.SENDGRID_API_KEY;
    else process.env.SENDGRID_API_KEY = priorKey;
  });

  test('drops a saved recipient whose user no longer exists in the tenant', async () => {
    prisma.tenantSetting.findUnique.mockImplementation(({ where }) => (
      ['generic.email.sendgrid', 'travel.email.sendgrid'].includes(where?.tenantId_key?.key)
        ? null
        : { value: JSON.stringify({ recipients: [{ userId: 999, channels: ['db'] }] }) }
    ));
    prisma.user.findMany.mockResolvedValue([]); // stale id — not found
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/notification-settings?subBrand=tmc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body.recipients).toEqual([]);
  });

  test('email availability reflects SENDGRID_API_KEY', async () => {
    const prior = process.env.SENDGRID_API_KEY;
    process.env.SENDGRID_API_KEY = 'test-key';
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/notification-settings?subBrand=tmc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.body.channelAvailability.email).toBe(true);
    if (prior === undefined) delete process.env.SENDGRID_API_KEY;
    else process.env.SENDGRID_API_KEY = prior;
  });

  test('email availability reflects tenant SendGrid without a backend key', async () => {
    const prior = process.env.SENDGRID_API_KEY;
    delete process.env.SENDGRID_API_KEY;
    prisma.tenantSetting.findUnique.mockImplementation(({ where }) => (
      where?.tenantId_key?.key === 'travel.email.sendgrid' ? { id: 88 } : null
    ));
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/notification-settings?subBrand=tmc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.body.channelAvailability.email).toBe(true);
    if (prior === undefined) delete process.env.SENDGRID_API_KEY;
    else process.env.SENDGRID_API_KEY = prior;
  });

  test('missing Bearer → 401', async () => {
    const res = await request(makeApp()).get('/api/travel/diagnostics/notification-settings?subBrand=tmc');
    expect(res.status).toBe(401);
  });
});

describe('PUT /diagnostics/notification-settings', () => {
  test('happy: ADMIN saves a recipient list', async () => {
    prisma.user.findMany.mockResolvedValue([{ id: 7 }]);
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/notification-settings')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ subBrand: 'tmc', recipients: [{ userId: 7, channels: ['db', 'whatsapp'] }] });
    expect(res.status).toBe(200);
    expect(res.body.recipients).toEqual([{ userId: 7, channels: ['db', 'whatsapp'] }]);
    expect(prisma.tenantSetting.upsert.mock.calls[0][0]).toMatchObject({
      where: { tenantId_key: { tenantId: 1, key: 'travel.diagnostics.notifyConfig.tmc' } },
    });
  });

  test('a userId that does not belong to this tenant → 400 UNKNOWN_USER_ID', async () => {
    prisma.user.findMany.mockResolvedValue([]); // requested id not found for this tenant
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/notification-settings')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ subBrand: 'tmc', recipients: [{ userId: 999, channels: ['db'] }] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('UNKNOWN_USER_ID');
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test('saving an empty list is allowed (falls back to default ADMIN/MANAGER behavior)', async () => {
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/notification-settings')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ subBrand: 'tmc', recipients: [] });
    expect(res.status).toBe(200);
    expect(res.body.recipients).toEqual([]);
  });

  test('USER role rejected (ADMIN-only write)', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'USER', subBrandAccess: null });
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/notification-settings')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ subBrand: 'tmc', recipients: [] });
    expect(res.status).toBe(403);
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });
});

describe('POST /diagnostics/notification-settings/test', () => {
  test('happy: sends a test ping to the calling admin and returns the per-channel result', async () => {
    diagnosticNotifications.sendTestNotification.mockResolvedValue({ db: 'sent', email: 'unavailable', whatsapp: 'unavailable' });
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/notification-settings/test')
      .set('Authorization', `Bearer ${tokenFor('ADMIN', { userId: 42 })}`)
      .send({ subBrand: 'tmc' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ db: 'sent', email: 'unavailable', whatsapp: 'unavailable' });
    expect(diagnosticNotifications.sendTestNotification).toHaveBeenCalledWith({
      tenantId: 1, subBrand: 'tmc', userId: 42,
    });
  });

  test('USER role rejected (ADMIN-only)', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'USER', subBrandAccess: null });
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/notification-settings/test')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ subBrand: 'tmc' });
    expect(res.status).toBe(403);
    expect(diagnosticNotifications.sendTestNotification).not.toHaveBeenCalled();
  });
});

// ─── GET/PUT /diagnostics/embed-settings (2026-09-08) — third-party
// embeddable-widget styling, TenantSetting-backed (diagnosticEmbedSettings.js) ─

describe('GET /diagnostics/embed-settings', () => {
  test('happy: returns the saved config', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({
      value: JSON.stringify({ primary: '#4f46e5', title: 'TMC diagnostic' }),
    });
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/embed-settings?subBrand=tmc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body.config).toEqual({ primary: '#4f46e5', title: 'TMC diagnostic' });
  });

  test('never configured yet → {}', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue(null);
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/embed-settings?subBrand=tmc')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`);
    expect(res.status).toBe(200);
    expect(res.body.config).toEqual({});
  });

  test('missing Bearer → 401', async () => {
    const res = await request(makeApp()).get('/api/travel/diagnostics/embed-settings?subBrand=tmc');
    expect(res.status).toBe(401);
  });
});

describe('PUT /diagnostics/embed-settings', () => {
  test('happy: ADMIN saves a config', async () => {
    prisma.tenantSetting.upsert.mockResolvedValue({});
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/embed-settings')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ subBrand: 'tmc', config: { primary: '#111111', maxWidth: 900 } });
    expect(res.status).toBe(200);
    expect(res.body.config).toEqual({ primary: '#111111', maxWidth: 900 });
    expect(prisma.tenantSetting.upsert.mock.calls[0][0]).toMatchObject({
      where: { tenantId_key: { tenantId: 1, key: 'travel.diagnostics.embedConfig.tmc' } },
    });
  });

  test('a non-object config → 400 INVALID_CONFIG', async () => {
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/embed-settings')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ subBrand: 'tmc', config: 'not-an-object' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_CONFIG');
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });

  test('USER role rejected (ADMIN-only write)', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'USER', subBrandAccess: null });
    const res = await request(makeApp())
      .put('/api/travel/diagnostics/embed-settings')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ subBrand: 'tmc', config: {} });
    expect(res.status).toBe(403);
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });
});

// ─── POST /diagnostics/:id/talking-points/regen ───────────────────────

describe('DELETE /diagnostics/bulk', () => {
  test('USER role rejected by diagnostics.delete gate', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'USER', subBrandAccess: null });
    const res = await request(makeApp())
      .delete('/api/travel/diagnostics/bulk')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ ids: [500, 501] });
    expect(res.status).toBe(403);
    expect(prisma.travelDiagnostic.deleteMany).not.toHaveBeenCalled();
  });

  test('missing ids yields 400 MISSING_IDS', async () => {
    const res = await request(makeApp())
      .delete('/api/travel/diagnostics/bulk')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ ids: [] });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_IDS' });
    expect(prisma.travelDiagnostic.deleteMany).not.toHaveBeenCalled();
  });

  test('happy: deletes matching tenant-scoped diagnostics and returns deleted ids', async () => {
    prisma.travelDiagnostic.findMany.mockResolvedValue([
      { id: 500, subBrand: 'tmc' },
      { id: 501, subBrand: 'rfu' },
    ]);
    prisma.travelDiagnostic.deleteMany.mockResolvedValue({ count: 2 });

    const res = await request(makeApp())
      .delete('/api/travel/diagnostics/bulk')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({ ids: [500, 501, 501] });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      deletedCount: 2,
      deletedIds: [500, 501],
    });
    expect(prisma.travelDiagnostic.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        tenantId: 1,
        id: { in: [500, 501] },
      },
      select: { id: true, subBrand: true },
    });
    expect(prisma.travelDiagnostic.deleteMany.mock.calls[0][0]).toMatchObject({
      where: {
        tenantId: 1,
        id: { in: [500, 501] },
      },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(2);
  });
});

describe('POST /diagnostics/:id/talking-points/regen', () => {
  test('USER role rejected (ADMIN/MANAGER only)', async () => {
    prisma.user.findUnique.mockResolvedValue({ role: 'USER', subBrandAccess: null });
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/500/talking-points/regen')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({});
    expect(res.status).toBe(403);
    expect(llmRouter.routeRequest).not.toHaveBeenCalled();
  });

  test('diagnostic not found → 404 NOT_FOUND', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/500/talking-points/regen')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({});
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    expect(llmRouter.routeRequest).not.toHaveBeenCalled();
  });

  test('happy: calls llmRouter with task=talking-points, persists envelope', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue({
      id: 500, tenantId: 1, subBrand: 'tmc', contactId: 42,
      classification: 'level_2', classificationLabel: 'Premium', recommendedTier: 'premium',
      answersJson: '{"budget":"high"}',
    });
    prisma.contact.findFirst.mockResolvedValue({ name: 'Test Lead', company: 'Test Co' });
    prisma.travelDiagnostic.update.mockResolvedValue({
      id: 500, talkingPointsJson: 'snapshot',
    });

    const res = await request(makeApp())
      .post('/api/travel/diagnostics/500/talking-points/regen')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({});
    expect(res.status).toBe(201);
    expect(res.body.talkingPoints).toMatchObject({
      text: '[STUB-TALKING-POINTS] 85% match (synthetic)',
      model: 'stub-claude-opus',
      stub: true,
    });
    expect(res.body.talkingPoints.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(llmRouter.routeRequest).toHaveBeenCalledWith(expect.objectContaining({
      task: 'talking-points',
      tenantId: 1,
      payload: expect.objectContaining({
        classification: 'level_2',
        recommendedTier: 'premium',
        subBrand: 'tmc',
        answers: { budget: 'high' },
        contact: { name: 'Test Lead', company: 'Test Co' },
      }),
    }));
    // Envelope persisted via update().
    const updateCall = prisma.travelDiagnostic.update.mock.calls[0][0];
    const persistedEnvelope = JSON.parse(updateCall.data.talkingPointsJson);
    expect(persistedEnvelope).toMatchObject({
      text: '[STUB-TALKING-POINTS] 85% match (synthetic)',
      stub: true,
    });
  });
});

// ─── POST /diagnostics/:id/form-vs-call/compare ───────────────────────

describe('POST /diagnostics/:id/form-vs-call/compare', () => {
  test('neither callAnswers nor callTranscript → 400 MISSING_FIELDS', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/500/form-vs-call/compare')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_FIELDS' });
    expect(prisma.travelDiagnostic.findFirst).not.toHaveBeenCalled();
  });

  test('happy: parses LLM percentage + classifies match/review/mismatch (85% → match)', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue({
      id: 500, tenantId: 1, subBrand: 'tmc',
      classification: 'level_2', classificationLabel: 'Premium',
      answersJson: '{"budget":"high"}',
    });
    // Stub returns "85% match" → ≥80 → classification=match.
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/500/form-vs-call/compare')
      .set('Authorization', `Bearer ${tokenFor('MANAGER')}`)
      .send({ callAnswers: { budget: 'high' } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      diagnosticId: 500,
      classification: 'match',
      scorePercent: 85,
      stub: true,
    });
    // perFieldDiff includes the matching form key.
    expect(res.body.perFieldDiff).toEqual([
      expect.objectContaining({
        question: 'budget',
        formValue: 'high',
        callValue: 'high',
        matched: true,
      }),
    ]);
    // LLM router was invoked with task=form-vs-call.
    expect(llmRouter.routeRequest).toHaveBeenCalledWith(expect.objectContaining({
      task: 'form-vs-call',
      tenantId: 1,
    }));
  });

  test('multi-select answers match by value regardless of selection order', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue({
      id: 500, tenantId: 1, subBrand: 'tmc',
      classification: 'level_2', classificationLabel: 'Premium',
      answersJson: JSON.stringify({ preferred_trip_types: ['day_trips', 'domestic'] }),
    });

    const res = await request(makeApp())
      .post('/api/travel/diagnostics/500/form-vs-call/compare')
      .set('Authorization', `Bearer ${tokenFor('MANAGER')}`)
      .send({ callAnswers: { preferred_trip_types: ['domestic', 'day_trips'] } });

    expect(res.status).toBe(200);
    expect(res.body.perFieldDiff).toEqual([
      expect.objectContaining({
        question: 'preferred_trip_types',
        formValue: ['day_trips', 'domestic'],
        callValue: ['domestic', 'day_trips'],
        matched: true,
      }),
    ]);
  });

  test('LLM text without a percentage → scorePercent null + classification unknown', async () => {
    prisma.travelDiagnostic.findFirst.mockResolvedValue({
      id: 500, tenantId: 1, subBrand: 'tmc',
      classification: 'level_2', answersJson: '{}',
    });
    llmRouter.routeRequest.mockResolvedValue({
      text: 'Advisor should call to clarify — no clear match signal.',
      model: 'stub',
      stub: true,
    });
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/500/form-vs-call/compare')
      .set('Authorization', `Bearer ${tokenFor('MANAGER')}`)
      .send({ callTranscript: 'transcript text' });
    expect(res.status).toBe(200);
    expect(res.body.scorePercent).toBeNull();
    expect(res.body.classification).toBe('unknown');
  });
});

// ─── POST /diagnostics/banks/:id/request-change (PRD §4.2) ────────────
//
// Phase-1 scoring is view-only — the endpoint routes a change request to
// GS as a tenant-scoped Ticket (status Open, priority Medium) and writes
// a best-effort DIAGNOSTIC_BANK_CHANGE_REQUESTED audit row. Any travel
// role may request (no RBAC gate); sub-brand access still enforced.

describe('POST /diagnostics/banks/:id/request-change', () => {
  test('missing Bearer → 401, no Ticket written', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/banks/100/request-change')
      .send({ summary: 'Band 2 threshold too low' });
    expect(res.status).toBe(401);
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  test('missing summary → 400 MISSING_FIELDS', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/banks/100/request-change')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ details: 'no summary supplied' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_FIELDS' });
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  test('markup-only summary sanitizes to empty → 400 MISSING_FIELDS', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/banks/100/request-change')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ summary: '<script>alert(1)</script>' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_FIELDS' });
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  test('non-numeric id → 400 INVALID_ID', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/banks/abc/request-change')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ summary: 'Band 2 threshold too low' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'INVALID_ID' });
  });

  test('bank not found → 404 NOT_FOUND', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/banks/100/request-change')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({ summary: 'Band 2 threshold too low' });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });

  test('happy: USER role files a ticket — 201 {ticket:{id,subject,status}} + audit row', async () => {
    // Any travel role may request — USER is enough (no RBAC gate).
    prisma.user.findUnique.mockResolvedValue({ role: 'USER', subBrandAccess: null });
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow());
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/banks/100/request-change')
      .set('Authorization', `Bearer ${tokenFor('USER')}`)
      .send({
        summary: 'Band 2 threshold too low',
        details: 'Repeat organisers keep landing in level_1.',
        proposedChangesJson: { bands: [{ minScore: 0, maxScore: 3 }] },
      });
    expect(res.status).toBe(201);
    expect(res.body.ticket).toMatchObject({
      id: 321,
      status: 'Open',
      subject: '[Diagnostic change request] tmc bank v1: Band 2 threshold too low',
    });

    // Ticket row: tenant-scoped, Open status, Medium ("normal") priority.
    const createCall = prisma.ticket.create.mock.calls[0][0];
    expect(createCall.data).toMatchObject({
      tenantId: 1,
      status: 'Open',
      priority: 'Medium',
    });
    // Description carries requester + bank id/version + details + proposal.
    expect(createCall.data.description).toContain('Requested by: user #7');
    expect(createCall.data.description).toContain('Question bank: #100 — tmc v1');
    expect(createCall.data.description).toContain('Details: Repeat organisers keep landing in level_1.');
    expect(createCall.data.description).toContain('"minScore":0');

    // Best-effort audit row (writeAudit → prisma.auditLog.create).
    const auditCall = prisma.auditLog.create.mock.calls[0][0];
    expect(auditCall.data).toMatchObject({
      entity: 'TravelDiagnosticQuestionBank',
      action: 'DIAGNOSTIC_BANK_CHANGE_REQUESTED',
      entityId: 100,
      userId: 7,
      tenantId: 1,
    });
  });

  test('script tags stripped from summary + details before the Ticket write', async () => {
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow());
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/banks/100/request-change')
      .set('Authorization', `Bearer ${tokenFor('ADMIN')}`)
      .send({
        summary: 'Fix <script>alert(1)</script>weights',
        details: '<img src=x onerror=alert(2)>raise band 2',
      });
    expect(res.status).toBe(201);
    const data = prisma.ticket.create.mock.calls[0][0].data;
    expect(data.subject).not.toMatch(/<script|alert\(1\)/);
    expect(data.subject).toContain('Fix');
    expect(data.subject).toContain('weights');
    expect(data.description).not.toMatch(/<img|onerror|alert\(2\)/);
    expect(data.description).toContain('raise band 2');
    // Sanitized subject also echoes back in the response envelope.
    expect(res.body.ticket.subject).not.toMatch(/<script/);
  });

  test('sub-brand-restricted user denied → 403 SUB_BRAND_DENIED, no Ticket written', async () => {
    prisma.user.findUnique.mockResolvedValue({
      role: 'MANAGER',
      subBrandAccess: JSON.stringify(['rfu']),
    });
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow({ subBrand: 'tmc' }));
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/banks/100/request-change')
      .set('Authorization', `Bearer ${tokenFor('MANAGER')}`)
      .send({ summary: 'Band 2 threshold too low' });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'SUB_BRAND_DENIED' });
    expect(prisma.ticket.create).not.toHaveBeenCalled();
  });
});

// ─── Public: GET /diagnostics/public/banks ────────────────────────────

describe('GET /diagnostics/public/banks (no auth)', () => {
  test('missing tenantSlug or subBrand → 400 MISSING_FIELDS', async () => {
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/public/banks?tenantSlug=travelstall');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_FIELDS' });
  });

  test('tenant slug resolves but no active bank → 404 BANK_NOT_FOUND', async () => {
    prisma.tenant.findFirst.mockResolvedValue({
      id: 1, slug: 'travelstall', name: 'Travel Stall', vertical: 'travel',
    });
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/public/banks?tenantSlug=travelstall&subBrand=travelstall');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'BANK_NOT_FOUND' });
  });

  test('happy: strips per-option weights so scoring rules cannot be reverse-engineered', async () => {
    prisma.tenant.findFirst.mockResolvedValue({
      id: 1, slug: 'travelstall', name: 'Travel Stall', vertical: 'travel',
    });
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(
      bankRow({ subBrand: 'travelstall', version: 3 }),
    );
    const res = await request(makeApp())
      .get('/api/travel/diagnostics/public/banks?tenantSlug=travelstall&subBrand=travelstall');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      tenantSlug: 'travelstall',
      subBrand: 'travelstall',
      bankId: 100,
      version: 3,
    });
    // Critical: every option exposes ONLY value + label — NO weight field.
    for (const q of res.body.questions) {
      for (const opt of q.options) {
        expect(opt).toHaveProperty('value');
        expect(opt).toHaveProperty('label');
        expect(opt).not.toHaveProperty('weight');
      }
    }
    // scoringRulesJson is not in the response envelope.
    expect(res.body.scoringRulesJson).toBeUndefined();
  });
});

// ─── Public: POST /diagnostics/public/submit ──────────────────────────

describe('POST /diagnostics/public/submit (no auth)', () => {
  test('missing required fields → 400 MISSING_FIELDS', async () => {
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/public/submit')
      .send({ tenantSlug: 'travelstall', subBrand: 'travelstall' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'MISSING_FIELDS' });
    expect(prisma.travelDiagnostic.create).not.toHaveBeenCalled();
  });

  test('tenant slug not found → 404 TENANT_NOT_FOUND', async () => {
    prisma.tenant.findFirst.mockResolvedValue(null);
    const res = await request(makeApp())
      .post('/api/travel/diagnostics/public/submit')
      .send({
        tenantSlug: 'nope',
        subBrand: 'travelstall',
        bankId: 100,
        answers: { budget: 'high' },
        name: 'Jane Doe',
        phone: '+919876543210',
      });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'TENANT_NOT_FOUND' });
  });

  test('rejects an incomplete TMC submission before creating a Contact', async () => {
    prisma.tenant.findFirst.mockResolvedValue({
      id: 1, slug: 'travelstall', name: 'Travel Stall', vertical: 'travel',
    });
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(bankRow());

    const res = await request(makeApp())
      .post('/api/travel/diagnostics/public/submit')
      .send({
        tenantSlug: 'travelstall',
        subBrand: 'tmc',
        bankId: 100,
        answers: { budget: 'high' },
        name: 'Jane Doe',
        phone: '+919876543210',
      });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'REQUIRED_QUESTION_MISSING',
      questionId: 'preferred_trip_types',
    });
    expect(dedup.findDuplicateContactFull).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.travelDiagnostic.create).not.toHaveBeenCalled();
  });

  test('happy: customer-facing payload omits raw score + contactId + diagnosticId', async () => {
    prisma.tenant.findFirst.mockResolvedValue({
      id: 1, slug: 'travelstall', name: 'Travel Stall', vertical: 'travel',
    });
    prisma.travelDiagnosticQuestionBank.findFirst.mockResolvedValue(
      bankRow({ subBrand: 'travelstall' }),
    );
    // No existing contact → dedup returns null → create new Contact.
    dedup.findDuplicateContactFull.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 900, tenantId: 1 });
    prisma.travelDiagnostic.create.mockResolvedValue({
      id: 700, tenantId: 1, subBrand: 'travelstall',
      score: 5, classification: 'level_2',
      classificationLabel: 'Premium', recommendedTier: 'premium',
    });

    const res = await request(makeApp())
      .post('/api/travel/diagnostics/public/submit')
      .send({
        tenantSlug: 'travelstall',
        subBrand: 'travelstall',
        bankId: 100,
        answers: { budget: 'high' },
        name: 'Jane Doe',
        phone: '+919876543210',
      });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      tenantSlug: 'travelstall',
      subBrand: 'travelstall',
      classification: 'level_2',
      classificationLabel: 'Premium',
      recommendedTier: 'premium',
    });
    expect(res.body.message).toMatch(/Jane/);
    // PII discipline — raw score + internal IDs MUST NOT leak.
    expect(res.body.score).toBeUndefined();
    expect(res.body.contactId).toBeUndefined();
    expect(res.body.diagnosticId).toBeUndefined();
    // Contact created with subBrand stamp + Lead status + correct tenantId.
    expect(prisma.contact.create.mock.calls[0][0].data).toMatchObject({
      tenantId: 1,
      subBrand: 'travelstall',
      status: 'Lead',
      source: 'Travel Stall public quiz',
      name: 'Jane Doe',
      phone: '+919876543210',
    });
  });
});

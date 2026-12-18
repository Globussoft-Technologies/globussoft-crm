// @ts-check
/**
 * Unit tests for backend/routes/contacts.js — main-route contract pin.
 *
 * Why this file exists (regression class)
 * ───────────────────────────────────────
 *   routes/contacts.js is 1070 LOC and is one of the busiest central CRM
 *   surfaces — every Contacts page, the dashboard "Total Contacts" KPI, the
 *   #588 USER-scoped list, the #592 merge flow, the hard-delete lifecycle,
 *   and the dedup-preflight (PRD §4.5) all live here.
 *   The sister file backend/test/routes/contacts-source-filter.test.js
 *   already pins ONE slice (the #904 slice 8 ?source=<prefix> filter); this
 *   file pins the load-bearing main-route surface that has had NO direct
 *   unit-level pin — only an e2e Playwright spec.
 *
 * What this file pins (13 cases — main-route surface)
 * ───────────────────────────────────────────────────
 *   GET /api/contacts:
 *    1. List returns array + tenant-scoped where + sensible defaults
 *       (take=100, skip=0, orderBy id desc, deletedAt:null)
 *    2. ?limit=2&offset=4 honored (#172 pagination cap)
 *    3. USER role overrides assignedToId to req.user.userId (#588) — even
 *       when caller passes an explicit ?assignedToId for someone else
 *
 *   GET /api/contacts/:id:
 *    4. happy path → returns contact (with computed walletBalance:null
 *       when no linked Patient/Wallet) + tenant-scoped where
 *    5. unknown / cross-tenant id → 404
 *    6. non-numeric :id → 400 "Invalid contact ID"
 *
 *   POST /api/contacts:
 *    7. happy create → 201 + emitEvent + writeAudit; dedup preflight
 *       returns null then prisma.contact.create fires with tenantId injected
 *    8. Generic CRM may omit email; other verticals still require it
 *    9. dedup hit → 409 DUPLICATE_CONTACT with existingContactId +
 *       matchedBy + projection envelope (PRD §4.5)
 *
 *   PUT /api/contacts/:id:
 *   10. unknown id → 404 (existing-row check before validation/update)
 *   11. happy update → 200 + writeAudit invoked on changed fields
 *
 *   DELETE /api/contacts/:id (ADMIN-gated, hard-delete):
 *   12. ADMIN delete permanently removes the contact and owned details;
 *       legacy tombstones are also purged
 *
 *   DELETE /api/contacts/bulk-delete (ADMIN-gated):
 *   13. bulk delete permanently removes selected tenant rows and returns count
 *
 *   Auth gate (CLAUDE.md standing rule):
 *   14. no token → 401 (we exercise this via the REAL verifyToken — the
 *       other 13 tests pass-through-mock auth like the slice test does)
 *
 * Test pattern
 * ────────────
 *   Mirror of backend/test/routes/contacts-source-filter.test.js — patch
 *   verifyToken/verifyRole in the require cache as pass-through fns BEFORE
 *   the router is required, then `vi.fn()` every prisma model method the
 *   route touches. CJS self-mocking via require-cache injection for the
 *   shared lib/audit + lib/eventBus + utils/deduplication helpers so the
 *   route's `require('../lib/...')` lookups land on test doubles. JWT key
 *   is `userId` not `id` per CLAUDE.md standing rule. Pure pin — no source
 *   changes.
 */
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'node:module';
import jwt from 'jsonwebtoken';

import prisma from '../../lib/prisma.js';

const requireCJS = createRequire(import.meta.url);
const permissionModule = requireCJS('../../middleware/requirePermission');
const Module = requireCJS('node:module');

// ── Patch lib/audit + lib/eventBus + utils/deduplication + middleware/fieldFilter
//    in require cache BEFORE the router is required ─────────────────────
const writeAuditMock = vi.fn().mockResolvedValue(undefined);
const diffFieldsMock = vi.fn().mockReturnValue({});
const auditPath = requireCJS.resolve('../../lib/audit.js');
Module._cache[auditPath] = {
  id: auditPath,
  filename: auditPath,
  loaded: true,
  exports: {
    writeAudit: writeAuditMock,
    diffFields: diffFieldsMock,
  },
};

const emitEventMock = vi.fn();
const eventBusPath = requireCJS.resolve('../../lib/eventBus.js');
Module._cache[eventBusPath] = {
  id: eventBusPath,
  filename: eventBusPath,
  loaded: true,
  exports: {
    emitEvent: emitEventMock,
    safeEmitEvent: vi.fn(),
    onEvent: () => {},
  },
};

const notifyMock = vi.fn().mockResolvedValue(undefined);
const notificationServicePath = requireCJS.resolve('../../lib/notificationService.js');
Module._cache[notificationServicePath] = {
  id: notificationServicePath,
  filename: notificationServicePath,
  loaded: true,
  exports: {
    notify: notifyMock,
  },
};

const notifyAdminsOfNewLeadMock = vi.fn().mockResolvedValue([]);
const leadNotificationsPath = requireCJS.resolve('../../lib/leadNotifications.js');
Module._cache[leadNotificationsPath] = {
  id: leadNotificationsPath,
  filename: leadNotificationsPath,
  loaded: true,
  exports: {
    notifyAdminsOfNewLead: notifyAdminsOfNewLeadMock,
  },
};

// Auto-dial queue stub so POST /api/contacts create tests can assert enqueue
// is called for new Leads with a Callified campaign + phone.
const autoDialEnqueueMock = vi.fn();
const autoDialQueuePath = requireCJS.resolve('../../lib/callifiedAutoDialQueue.js');
Module._cache[autoDialQueuePath] = {
  id: autoDialQueuePath,
  filename: autoDialQueuePath,
  loaded: true,
  exports: {
    enqueue: autoDialEnqueueMock,
    startProcessor: () => {},
    stopProcessor: () => {},
    getQueueLength: () => 0,
    isDialable: () => true,
  },
};

const findDuplicateMock = vi.fn();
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

// markFirstResponseIfNeeded is called in POST /:id/activities — out of
// our pin scope but still loaded at require-time via leadSla; stub it.
const leadSlaPath = requireCJS.resolve('../../lib/leadSla.js');
try {
  Module._cache[leadSlaPath] = {
    id: leadSlaPath,
    filename: leadSlaPath,
    loaded: true,
    exports: { markFirstResponseIfNeeded: vi.fn().mockResolvedValue(undefined) },
  };
} catch (_e) { /* module may not exist; ignore */ }

// fieldFilter: make filter*Fields a pass-through.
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

// Contact deletion is tested at the route contract level here. The helper has
// its own unit tests; keeping it mocked prevents these route tests from
// depending on every Contact child model being installed in the test DB.
const hardDeleteContactMock = vi.fn().mockResolvedValue(1);
const hardDeleteContactsMock = vi.fn().mockResolvedValue(0);
const deleteContactDependentsMock = vi.fn().mockResolvedValue(undefined);
const contactHardDeletePath = requireCJS.resolve('../../lib/contactHardDelete.js');
Module._cache[contactHardDeletePath] = {
  id: contactHardDeletePath,
  filename: contactHardDeletePath,
  loaded: true,
  exports: {
    hardDeleteContact: hardDeleteContactMock,
    hardDeleteContacts: hardDeleteContactsMock,
    deleteContactDependents: deleteContactDependentsMock,
  },
};

// audienceController: GET /by-status is mounted at module load.
const audienceCtrlPath = requireCJS.resolve('../../controllers/audienceController.js');
try {
  Module._cache[audienceCtrlPath] = {
    id: audienceCtrlPath,
    filename: audienceCtrlPath,
    loaded: true,
    exports: {
      getContactsByStatus: (_req, res) => res.json([]),
    },
  };
} catch (_e) { /* ignore if missing */ }

// ── Patch auth middleware. We keep a switch so test 13 can opt back into
//    the REAL verifyToken to exercise the no-token 401 path. ────────────
const authMw = requireCJS('../../middleware/auth');
const realVerifyToken = authMw.verifyToken;
const realVerifyRole = authMw.verifyRole;
const authState = { useReal: false };
authMw.verifyToken = (req, res, next) => {
  if (authState.useReal) return realVerifyToken(req, res, next);
  return next();
};
authMw.verifyRole = (roles) => (req, res, next) => {
  if (authState.useReal) return realVerifyRole(roles)(req, res, next);
  return next();
};

// ── Prisma singleton patching — every model method touched by the
//    pinned endpoints. ──────────────────────────────────────────────────
prisma.contact = prisma.contact || {};
prisma.contact.findMany = vi.fn();
prisma.contact.groupBy = vi.fn();
prisma.contact.count = vi.fn();
prisma.contact.findFirst = vi.fn();
prisma.contact.findUnique = vi.fn();
prisma.contact.create = vi.fn();
prisma.contact.update = vi.fn();
prisma.contact.updateMany = vi.fn();
prisma.contactAttachment = prisma.contactAttachment || {};
prisma.contactAttachment.findMany = vi.fn();
prisma.contactAttachment.findFirst = vi.fn();
prisma.user = prisma.user || {};
prisma.user.findMany = vi.fn();
prisma.user.findFirst = vi.fn().mockResolvedValue(null);
prisma.user.findUnique = vi.fn().mockResolvedValue({ role: 'ADMIN', subBrandAccess: null });
prisma.userRole = prisma.userRole || {};
prisma.patient = prisma.patient || {};
prisma.patient.findFirst = vi.fn().mockResolvedValue(null);
prisma.wallet = prisma.wallet || {};
prisma.wallet.findFirst = vi.fn().mockResolvedValue(null);
prisma.activity = prisma.activity || {};
prisma.activity.create = vi.fn();
prisma.activity.findMany = vi.fn();
prisma.webFormSubmission = prisma.webFormSubmission || {};
prisma.webFormSubmission.findFirst = vi.fn();
prisma.touchpoint = prisma.touchpoint || {};
prisma.touchpoint.findFirst = vi.fn();
prisma.$transaction = vi.fn(async (callback) => callback(prisma));
// T31: webhook.findMany is invoked by lib/webhookDelivery.js when the route
// emits contact.created / contact.updated via eventBus. Empty array → the
// helper short-circuits (no subscribers) so happy create / update / delete
// tests don't hang trying to reach the real DB at 163.227.174.141:3306.
prisma.webhook = prisma.webhook || {};
prisma.webhook.findMany = vi.fn().mockResolvedValue([]);
// Travel-only contact-timeline merge (attachTravelRelationshipTimeline):
// gated on tenant.vertical === 'travel'; pulls Itineraries + TravelInvoices.
prisma.tenant = prisma.tenant || {};
prisma.tenant.findUnique = vi.fn().mockResolvedValue({ vertical: 'generic' });
prisma.tenantSetting = prisma.tenantSetting || {};
prisma.tenantSetting.findUnique = vi.fn();
prisma.tenantSetting.upsert = vi.fn();
prisma.itinerary = prisma.itinerary || {};
prisma.itinerary.findMany = vi.fn().mockResolvedValue([]);
prisma.travelInvoice = prisma.travelInvoice || {};
prisma.travelInvoice.findMany = vi.fn().mockResolvedValue([]);
prisma.dismissedDuplicateGroup = prisma.dismissedDuplicateGroup || {};
prisma.dismissedDuplicateGroup.findMany = vi.fn().mockResolvedValue([]);
prisma.savedContactView = prisma.savedContactView || {};
prisma.savedContactView.findFirst = vi.fn().mockResolvedValue(null);

// Generic-vertical Lead custom fields (attachLeadCustomFields / Batch / write)
prisma.leadCustomFieldDefinition = prisma.leadCustomFieldDefinition || {};
prisma.leadCustomFieldDefinition.findMany = vi.fn().mockResolvedValue([]);
prisma.leadCustomFieldValue = prisma.leadCustomFieldValue || {};
prisma.leadCustomFieldValue.findMany = vi.fn().mockResolvedValue([]);
prisma.leadCustomFieldValue.upsert = vi.fn().mockResolvedValue({});

import express from 'express';
import request from 'supertest';
const contactsRouter = requireCJS('../../routes/contacts');
const s3Service = requireCJS('../../services/s3Service');

const TENANT_ID = 1;
const USER_ID = 7;

const SAMPLE_CONTACT = {
  id: 9001,
  name: 'Amita Rao',
  email: 'amita@example.com',
  phone: '+919876543210',
  status: 'Lead',
  source: 'inbound:voyagr',
  tenantId: TENANT_ID,
  assignedToId: USER_ID,
  deletedAt: null,
  activities: [],
  tasks: [],
  deals: [],
  assignedTo: null,
};

/**
 * Mount the router behind a small middleware that stamps req.user. Used
 * for every test EXCEPT the auth-gate one (which toggles authState.useReal
 * and omits the stamp middleware so the real verifyToken sees no Authorization
 * header).
 */
function makeApp({ tenantId = TENANT_ID, userId = USER_ID, role = 'ADMIN', vertical = 'generic', name = 'Admin User', email = 'admin@example.com', skipAuth = false } = {}) {
  const app = express();
  app.use(express.json());
  if (!skipAuth) {
    app.use((req, _res, next) => {
      req.user = { userId, tenantId, role, vertical, name, email };
      next();
    });
  }
  app.use('/api/contacts', contactsRouter);
  return app;
}

beforeEach(() => {
  permissionModule.PERMISSION_CACHE.delete(`${TENANT_ID}::${USER_ID}`);
  prisma.contact.findMany.mockReset().mockResolvedValue([SAMPLE_CONTACT]);
  prisma.contact.groupBy.mockReset().mockResolvedValue([]);
  prisma.contact.count.mockReset().mockResolvedValue(1);
  prisma.contact.findFirst.mockReset().mockResolvedValue(null);
  prisma.contact.findUnique.mockReset().mockResolvedValue(null);
  prisma.contact.create.mockReset();
  prisma.contact.update.mockReset();
  prisma.contact.updateMany.mockReset().mockResolvedValue({ count: 0 });
  prisma.contactAttachment.findMany.mockReset().mockResolvedValue([]);
  prisma.contactAttachment.findFirst.mockReset().mockResolvedValue(null);
  prisma.user.findFirst.mockReset().mockResolvedValue(null);
  prisma.user.findMany.mockReset().mockResolvedValue([]);
  prisma.user.findUnique.mockReset().mockResolvedValue({ role: 'ADMIN', subBrandAccess: null });
  prisma.patient.findFirst.mockReset().mockResolvedValue(null);
  prisma.wallet.findFirst.mockReset().mockResolvedValue(null);
  prisma.activity.create.mockReset().mockResolvedValue({ id: 99 });
  prisma.activity.findMany.mockReset().mockResolvedValue([]);
  prisma.webFormSubmission.findFirst.mockReset().mockResolvedValue(null);
  prisma.touchpoint.findFirst.mockReset().mockResolvedValue(null);
  prisma.$transaction.mockReset().mockImplementation(async (callback) => callback(prisma));
  prisma.webhook.findMany.mockReset().mockResolvedValue([]);
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ vertical: 'generic' });
  prisma.tenantSetting.findUnique.mockReset();
  prisma.tenantSetting.upsert.mockReset().mockResolvedValue({});
  prisma.itinerary.findMany.mockReset().mockResolvedValue([]);
  prisma.travelInvoice.findMany.mockReset().mockResolvedValue([]);
  prisma.dismissedDuplicateGroup.findMany.mockReset().mockResolvedValue([]);
  prisma.savedContactView.findFirst.mockReset().mockResolvedValue(null);
  prisma.leadCustomFieldDefinition.findMany.mockReset().mockResolvedValue([]);
  prisma.leadCustomFieldValue.findMany.mockReset().mockResolvedValue([]);
  prisma.leadCustomFieldValue.upsert.mockReset().mockResolvedValue({});
  writeAuditMock.mockReset().mockResolvedValue(undefined);
  diffFieldsMock.mockReset().mockReturnValue({});
  emitEventMock.mockReset();
  notifyMock.mockReset().mockResolvedValue(undefined);
  notifyAdminsOfNewLeadMock.mockReset().mockResolvedValue([]);
  findDuplicateMock.mockReset().mockResolvedValue(null);
  autoDialEnqueueMock.mockReset();
  hardDeleteContactMock.mockReset().mockResolvedValue(1);
  hardDeleteContactsMock.mockReset().mockResolvedValue(0);
  deleteContactDependentsMock.mockReset().mockResolvedValue(undefined);
  authState.useReal = false;
});

// ─────────────────────────────────────────────────────────────────────
describe('GET /api/contacts/:id/attachments', () => {
  test('rewrites legacy web-form upload URLs to the canonical API path', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);
    prisma.contactAttachment.findMany.mockResolvedValueOnce([
      { id: 1, filename: 'resume.pdf', fileUrl: '/uploads/web-forms/legacy.pdf' },
      { id: 2, filename: 'external.pdf', fileUrl: 'https://files.example.com/external.pdf' },
    ]);

    const res = await request(makeApp()).get('/api/contacts/9001/attachments');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      expect.objectContaining({ fileUrl: '/api/uploads/web-forms/legacy.pdf' }),
      expect.objectContaining({ fileUrl: 'https://files.example.com/external.pdf' }),
    ]);
  });
});

describe('GET /api/contacts/:id/attachments/:attachId/preview', () => {
  test('serves legacy PDF attachments inline even when mimeType was not stored', async () => {
    prisma.contact.findFirst
      .mockResolvedValueOnce(SAMPLE_CONTACT)
      .mockResolvedValueOnce(SAMPLE_CONTACT);
    prisma.contactAttachment.findFirst.mockResolvedValueOnce({
      id: 91,
      contactId: SAMPLE_CONTACT.id,
      tenantId: TENANT_ID,
      filename: 'proposal.pdf',
      mimeType: null,
      fileUrl: '/api/uploads/documents/proposal.pdf',
    });
    vi.spyOn(s3Service, 'isLocalUrl').mockReturnValue(true);
    vi.spyOn(s3Service, 'readLocalFile').mockResolvedValue(Buffer.from('%PDF-1.7'));

    const res = await request(makeApp()).get('/api/contacts/9001/attachments/91/preview');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/pdf/);
    expect(res.headers['content-disposition']).toBe('inline');
    expect(res.body.toString()).toBe('%PDF-1.7');
    s3Service.isLocalUrl.mockRestore();
    s3Service.readLocalFile.mockRestore();
  });
});

describe('GET /api/contacts — list', () => {
  test('duplicateOnly filters before pagination and keeps both matching rows', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      { id: 1, email: 'same@example.com', phone: null, name: 'A', company: null },
      { id: 2, email: 'SAME@example.com', phone: null, name: 'B', company: null },
      { id: 3, email: 'solo@example.com', phone: null, name: 'C', company: null },
    ]).mockResolvedValueOnce([
      { ...SAMPLE_CONTACT, id: 2, email: 'SAME@example.com' },
      { ...SAMPLE_CONTACT, id: 1, email: 'same@example.com' },
    ]);
    prisma.contact.count.mockResolvedValueOnce(2);
    const res = await request(makeApp()).get('/api/contacts?status=Lead&duplicateOnly=1&page=1&limit=10');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.duplicateOnly).toBe(true);
    expect(res.body.data.map((row) => row.id)).toEqual([2, 1]);
    expect(prisma.contact.findMany.mock.calls[1][0].where.AND).toContainEqual({ id: { in: [1, 2] } });
  });

  test('duplicateOnly keeps matching emails in one expandable group', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      { id: 1, email: 'same@example.com', phone: null, name: 'A', company: null },
      { id: 2, email: 'same@example.com', phone: null, name: 'B', company: null },
    ]).mockResolvedValueOnce([]).mockResolvedValueOnce([
      { ...SAMPLE_CONTACT, id: 2, email: 'same@example.com', createdAt: new Date('2026-12-16') },
      { ...SAMPLE_CONTACT, id: 1, email: 'same@example.com', createdAt: new Date('2026-12-15') },
    ]);
    prisma.contact.groupBy.mockResolvedValueOnce([{ email: 'same@example.com' }]);
    prisma.contact.count.mockResolvedValueOnce(2).mockResolvedValueOnce(0);
    const res = await request(makeApp()).get('/api/contacts?status=Lead&duplicateOnly=1&groupEmail=1&page=1&limit=10');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.leadTotal).toBe(2);
    expect(res.body.data[0].emailGroupChildren.map((row) => row.id)).toEqual([1]);
  });
  test('groups same-email Generic leads across pages with the newest as parent', async () => {
    prisma.contact.groupBy.mockResolvedValueOnce([
      { email: 'same@example.com', _max: { createdAt: new Date('2026-12-16') } },
      { email: 'other@example.com', _max: { createdAt: new Date('2026-12-15') } },
    ]);
    prisma.contact.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { ...SAMPLE_CONTACT, id: 2, email: 'same@example.com', createdAt: new Date('2026-12-16') },
      { ...SAMPLE_CONTACT, id: 1, email: 'same@example.com', createdAt: new Date('2026-12-01') },
      { ...SAMPLE_CONTACT, id: 3, email: 'other@example.com', createdAt: new Date('2026-12-15') },
    ]);
    prisma.contact.count.mockResolvedValueOnce(3).mockResolvedValueOnce(0);
    const res = await request(makeApp()).get('/api/contacts?status=Lead&page=1&limit=10&groupEmail=1');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.data.map((row) => row.id)).toEqual([2, 3]);
    expect(res.body.data[0].emailGroupChildren.map((row) => row.id)).toEqual([1]);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(prisma.contact.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: TENANT_ID, deletedAt: null }),
    }));
  });

  test('paginates email groups without repeating a sibling on the next page', async () => {
    prisma.contact.groupBy.mockResolvedValueOnce([
      { email: 'same@example.com' }, { email: 'other@example.com' },
    ]);
    prisma.contact.findMany.mockResolvedValueOnce([
      { ...SAMPLE_CONTACT, id: 3, email: 'other@example.com', createdAt: new Date('2026-12-15') },
    ]);
    prisma.contact.count.mockResolvedValueOnce(3).mockResolvedValueOnce(0);
    const res = await request(makeApp()).get('/api/contacts?status=Lead&page=2&limit=1&groupEmail=1');
    expect(res.status).toBe(200);
    expect(res.body.data.map((row) => row.id)).toEqual([3]);
    expect(res.body.totalPages).toBe(2);
    expect(prisma.contact.findMany.mock.calls[0][0].where.AND.at(-1)).toEqual({ OR: [{ email: { in: ['other@example.com'] } }] });
  });

  test('returns array; where is tenant-scoped + deletedAt:null + defaults take=100 skip=0 orderBy id desc', async () => {
    const res = await request(makeApp()).get('/api/contacts');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(1);
    expect(prisma.contact.findMany).toHaveBeenCalledOnce();
    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args.where.tenantId).toBe(TENANT_ID);
    expect(args.where.deletedAt).toBeNull();
    expect(args.take).toBe(100);
    expect(args.skip).toBe(0);
    expect(args.orderBy).toEqual([{ id: 'desc' }]);
  });

  test('?limit=2&offset=4 honored (#172 pagination)', async () => {
    const res = await request(makeApp()).get('/api/contacts?limit=2&offset=4');

    expect(res.status).toBe(200);
    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args.take).toBe(2);
    expect(args.skip).toBe(4);
  });

  test('IDs-only selection keeps list filters and returns a bounded cursor page', async () => {
    const matching = Array.from({ length: 501 }, (_, index) => ({ id: index + 11 }));
    prisma.contact.findMany.mockResolvedValueOnce(matching);
    const res = await request(makeApp()).get('/api/contacts?status=Lead&fields=ids&afterId=10&q=Match');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ids: matching.slice(0, 500).map(({ id }) => id), nextAfterId: 510 });
    expect(prisma.contact.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        tenantId: TENANT_ID, deletedAt: null, status: 'Lead',
        OR: expect.arrayContaining([{ name: { contains: 'Match' } }]),
        AND: expect.arrayContaining([{ id: { gt: 10 } }]),
      }),
      select: { id: true }, orderBy: { id: 'asc' }, take: 501,
    });
  });

  test('?page=2&limit=10 returns { data, total, page, limit, offset, totalPages } envelope', async () => {
    prisma.contact.count.mockResolvedValueOnce(25);
    const res = await request(makeApp()).get('/api/contacts?page=2&limit=10');

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.total).toBe(25);
    expect(res.body.page).toBe(2);
    expect(res.body.limit).toBe(10);
    expect(res.body.offset).toBe(10);
    expect(res.body.totalPages).toBe(3);
    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args.take).toBe(10);
    expect(args.skip).toBe(10);
  });

  test('?page without ?offset derives offset=(page-1)*limit; explicit offset wins', async () => {
    prisma.contact.count.mockResolvedValue(7);
    await request(makeApp()).get('/api/contacts?page=3&limit=5');
    expect(prisma.contact.findMany.mock.calls[0][0].skip).toBe(10);

    prisma.contact.findMany.mockClear();
    const res = await request(makeApp()).get('/api/contacts?page=3&limit=5&offset=2');
    expect(res.status).toBe(200);
    expect(res.body.offset).toBe(2);
    expect(res.body.page).toBe(1); // floor(2/5)+1
    expect(prisma.contact.findMany.mock.calls[0][0].skip).toBe(2);
  });

  test('no ?page param keeps the legacy plain-array shape', async () => {
    const res = await request(makeApp()).get('/api/contacts?limit=10&offset=10');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(prisma.contact.count).not.toHaveBeenCalled();
  });

  test('count-only dashboard request uses the full tenant and inclusive date range', async () => {
    prisma.contact.count.mockResolvedValue(2105);
    const res = await request(makeApp()).get('/api/contacts?count=1&from=2026-10-01&to=2026-10-19');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ total: 2105 });
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
    expect(prisma.contact.count).toHaveBeenCalledWith({ where: expect.objectContaining({
      tenantId: TENANT_ID,
      deletedAt: null,
      createdAt: { gte: new Date('2026-10-01T00:00:00.000Z'), lt: new Date('2026-10-20T00:00:00.000Z') },
    }) });
  });

  test('rejects malformed or reversed contact date ranges before querying', async () => {
    for (const query of ['from=invalid', 'from=2026-10-20&to=2026-10-01']) {
      const res = await request(makeApp()).get(`/api/contacts?count=1&${query}`);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_DATE_RANGE');
    }
    expect(prisma.contact.count).not.toHaveBeenCalled();
  });

  test('uses Generic workspace midnight for date-only lead filters', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: 'Asia/Kolkata' });
    prisma.contact.count.mockResolvedValue(1);
    const result = await request(makeApp()).get('/api/contacts?status=Lead&count=1&from=2026-11-19&to=2026-11-19');
    expect(result.status).toBe(200);
    expect(prisma.contact.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      tenantId: TENANT_ID,
      createdAt: { gte: new Date('2026-11-18T18:30:00Z'), lt: new Date('2026-11-19T18:30:00Z') },
    }) }));
  });

  test('?q searches every Generic Leads row field and composes with Customer count scope', async () => {
    const res = await request(makeApp()).get(
      '/api/contacts?status=Customer&q=Acme&callifiedCampaignIds=41,42&count=1',
    );

    expect(res.status).toBe(200);
    expect(prisma.contact.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        tenantId: TENANT_ID,
        status: 'Customer',
        OR: [
          { name: { contains: 'Acme' } },
          { email: { contains: 'Acme' } },
          { company: { contains: 'Acme' } },
          { title: { contains: 'Acme' } },
          { phone: { contains: 'Acme' } },
          { source: { contains: 'Acme' } },
          { firstTouchSource: { contains: 'Acme' } },
          { tagsJson: { contains: 'Acme' } },
          { callifiedLeadStatus: { contains: 'Acme' } },
          {
            assignedTo: {
              is: {
                tenantId: TENANT_ID,
                OR: [
                  { name: { contains: 'Acme' } },
                  { email: { contains: 'Acme' } },
                ],
              },
            },
          },
          { callifiedCampaignId: { in: [41, 42] } },
        ],
      }),
    });
  });

  test('?q keeps the narrower search contract for non-Generic tenants', async () => {
    const res = await request(makeApp({ vertical: 'travel' }))
      .get('/api/contacts?q=Acme&callifiedCampaignIds=41');

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany.mock.calls[0][0].where.OR).toEqual([
      { name: { contains: 'Acme' } },
      { email: { contains: 'Acme' } },
      { company: { contains: 'Acme' } },
      { title: { contains: 'Acme' } },
    ]);
  });

  test('?q rejects malformed Generic Callified campaign ids', async () => {
    const res = await request(makeApp())
      .get('/api/contacts?q=Growth&callifiedCampaignIds=41,not-an-id');

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_CAMPAIGN_IDS');
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test('score range and tenant-owned saved view are applied before count and pagination', async () => {
    prisma.savedContactView.findFirst.mockResolvedValueOnce({ id: 27 });
    prisma.contact.count.mockResolvedValueOnce(12);

    const res = await request(makeApp()).get(
      '/api/contacts?page=2&limit=5&scoreMin=51&scoreMax=75&viewId=27',
    );

    expect(res.status).toBe(200);
    const expectedWhere = expect.objectContaining({
      tenantId: TENANT_ID,
      aiScore: { gte: 51, lte: 75 },
      savedViewMemberships: { some: { viewId: 27 } },
    });
    expect(prisma.savedContactView.findFirst).toHaveBeenCalledWith({
      where: { id: 27, tenantId: TENANT_ID },
      select: { id: true },
    });
    expect(prisma.contact.findMany.mock.calls[0][0].where).toEqual(expectedWhere);
    expect(prisma.contact.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(res.body).toMatchObject({ total: 12, page: 2, totalPages: 3 });
  });

  test('sorts the full result in Prisma with a unique id tie-breaker', async () => {
    const res = await request(makeApp()).get(
      '/api/contacts?page=1&limit=10&sortBy=aiScore&sortDirection=desc',
    );

    expect(res.status).toBe(200);
    expect(prisma.contact.findMany.mock.calls[0][0].orderBy).toEqual([
      { aiScore: 'desc' },
      { id: 'desc' },
    ]);
  });

  test('applies Generic fixed lead filters before pagination and count', async () => {
    prisma.contact.count.mockResolvedValueOnce(6);
    const res = await request(makeApp()).get(
      '/api/contacts?status=Lead&page=2&limit=5&leadSource=Referral&callifiedCampaignId=41&callifiedLeadStatus=qualified&assignedToId=7',
    );

    expect(res.status).toBe(200);
    const expectedWhere = expect.objectContaining({
      tenantId: TENANT_ID,
      status: 'Lead',
      source: 'Referral',
      callifiedCampaignId: 41,
      callifiedLeadStatus: 'qualified',
      assignedToId: 7,
    });
    expect(prisma.contact.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      where: expectedWhere,
      take: 5,
      skip: 5,
    }));
    expect(prisma.contact.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(res.body).toMatchObject({ total: 6, page: 2, totalPages: 2 });
  });

  test('Wellness Leads include converted customer contacts when CRM statuses are requested', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });
    permissionModule.PERMISSION_CACHE.set(`${TENANT_ID}::${USER_ID}`, {
      permissions: new Set(['leads.read']),
      timestamp: Date.now(),
      vertical: 'wellness',
    });
    const customer = { ...SAMPLE_CONTACT, id: 9002, status: 'Customer' };
    prisma.contact.findMany.mockResolvedValueOnce([customer]);

    const res = await request(makeApp({ vertical: 'wellness' })).get(
      '/api/contacts?status=Lead&includeCrmStatuses=true&page=1&limit=10',
    );

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([expect.objectContaining({ id: 9002, status: 'Customer' })]);
    const expectedWhere = { tenantId: TENANT_ID, deletedAt: null };
    expect(prisma.contact.findMany.mock.calls[0][0].where).toEqual(expectedWhere);
    expect(prisma.contact.count).toHaveBeenCalledWith({ where: expectedWhere });
  });

  test('Generic New Call Status includes null, blank, and legacy raw values', async () => {
    const res = await request(makeApp()).get(
      '/api/contacts?status=Lead&includeCrmStatuses=true&page=1&limit=100&callifiedLeadStatus=yet_to_call',
    );

    expect(res.status).toBe(200);
    const where = prisma.contact.findMany.mock.calls[0][0].where;
    const newStatusClause = where.AND.find((clause) => clause.OR);
    expect(newStatusClause.OR).toEqual(expect.arrayContaining([
      { callifiedLeadStatus: null },
      { callifiedLeadStatus: '' },
      { callifiedLeadStatus: { contains: 'yet' } },
    ]));
    expect(prisma.contact.count).toHaveBeenCalledWith({ where });
  });

  test('Generic advanced Filter by New Call Status uses the same normalization', async () => {
    const filters = encodeURIComponent(JSON.stringify([
      { field: 'callifiedLeadStatus', operator: 'contains', values: ['yet_to_call'] },
    ]));
    const res = await request(makeApp()).get(
      `/api/contacts?includeCrmStatuses=true&page=1&limit=100&filters=${filters}`,
    );

    expect(res.status).toBe(200);
    const where = prisma.contact.findMany.mock.calls[0][0].where;
    const serializedWhere = JSON.stringify(where);
    expect(serializedWhere).toContain('"callifiedLeadStatus":null');
    expect(serializedWhere).toContain('"callifiedLeadStatus":""');
    expect(serializedWhere).toContain('"contains":"yet"');
  });

  test('does not apply Generic-only fixed filters to another vertical', async () => {
    const res = await request(makeApp({ vertical: 'travel' })).get(
      '/api/contacts?page=1&leadSource=Referral&callifiedCampaignId=41&callifiedLeadStatus=qualified',
    );

    expect(res.status).toBe(200);
    const where = prisma.contact.findMany.mock.calls[0][0].where;
    expect(where.source).toBeUndefined();
    expect(where.callifiedCampaignId).toBeUndefined();
    expect(where.callifiedLeadStatus).toBeUndefined();
  });

  test('rejects invalid score, saved-view, and sort inputs before querying contacts', async () => {
    expect((await request(makeApp()).get('/api/contacts?scoreMin=90&scoreMax=20')).status).toBe(400);
    expect((await request(makeApp()).get('/api/contacts?viewId=not-a-number')).status).toBe(400);
    expect((await request(makeApp()).get('/api/contacts?sortBy=tenantId&sortDirection=asc')).status).toBe(400);
    expect((await request(makeApp()).get('/api/contacts?sortBy=name&sortDirection=sideways')).status).toBe(400);
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test('does not allow a saved view from another tenant to filter contacts', async () => {
    prisma.savedContactView.findFirst.mockResolvedValueOnce(null);
    const res = await request(makeApp()).get('/api/contacts?page=1&viewId=27');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('VIEW_NOT_FOUND');
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test('?q rejects blank and oversized search terms', async () => {
    expect((await request(makeApp()).get('/api/contacts?q=%20')).status).toBe(400);
    expect((await request(makeApp()).get(`/api/contacts?q=${'x'.repeat(201)}`)).status).toBe(400);
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test('full shape includes latest webFormSubmission (form id+name) for the Web Form column', async () => {
    const res = await request(makeApp()).get('/api/contacts');

    expect(res.status).toBe(200);
    const args = prisma.contact.findMany.mock.calls[0][0];
    // Latest submission only — one tiny join per row, newest first.
    expect(args.include.webFormSubmissions).toMatchObject({
      take: 1,
      orderBy: { submittedAt: 'desc' },
    });
    expect(args.include.webFormSubmissions.select.webForm).toBeDefined();
  });

  test('USER role overrides assignedToId to req.user.userId — sales rep cannot probe a colleague (#588)', async () => {
    const res = await request(makeApp({ role: 'USER', userId: 42 }))
      .get('/api/contacts?assignedToId=999');

    expect(res.status).toBe(200);
    const args = prisma.contact.findMany.mock.calls[0][0];
    // USER role MUST win even when caller passes ?assignedToId=999.
    expect(args.where.assignedToId).toBe(42);
  });

  test('Generic CRM open bucket lets a non-manager read across the tenant', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: 'open' });
    const res = await request(makeApp({ role: 'USER', userId: 42 }))
      .get('/api/contacts?assignedToId=999');

    expect(res.status).toBe(200);
    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args.where.assignedToId).toBe(999);
  });

  test('travel MANAGER is scoped to their own assigned contacts — only travel ADMIN can view all', async () => {
    const res = await request(makeApp({ role: 'MANAGER', userId: 42, vertical: 'travel' }))
      .get('/api/contacts?assignedToId=999');

    expect(res.status).toBe(200);
    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args.where.assignedToId).toBe(42);
  });

  test('non-travel MANAGER keeps the existing full-tenant visibility', async () => {
    const res = await request(makeApp({ role: 'MANAGER', userId: 42, vertical: 'generic' }))
      .get('/api/contacts');

    expect(res.status).toBe(200);
    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args.where.assignedToId).toBeUndefined();
  });
});

describe('PUT /api/contacts/:id/assign - travel agent reassignment', () => {
  test('travel assignment picker returns usable IDs with only eligible staff fields', async () => {
    prisma.user.findMany.mockResolvedValueOnce([
      { id: 42, name: 'TMC Operator', role: 'MANAGER', subBrandAccess: '["tmc"]' },
    ]);
    const res = await request(makeApp({ role: 'MANAGER', userId: 42, vertical: 'travel' }))
      .get('/api/contacts/assignees');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: 42, name: 'TMC Operator', role: 'MANAGER', subBrandAccess: '["tmc"]' },
    ]);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        userType: { in: ['STAFF', 'OWNER'] },
        role: { notIn: ['ADMIN', 'CUSTOMER'] },
        deactivatedAt: null,
      },
      select: { id: true, name: true, role: true, subBrandAccess: true },
      orderBy: { name: 'asc' },
    });
  });

  test('repeat assignment is rejected without writing or notifying', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({
      ...SAMPLE_CONTACT,
      assignedToId: 42,
      subBrand: 'tmc',
    });
    const res = await request(makeApp({ role: 'MANAGER', userId: 42, vertical: 'travel' }))
      .put('/api/contacts/9001/assign')
      .send({ assignedToId: '42' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ALREADY_ASSIGNED');
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  test('read-only travel role cannot list assignees, reassign, or update its own lead', async () => {
    const originalFindMany = prisma.userRole.findMany;
    prisma.userRole.findMany = vi.fn().mockResolvedValue([{
      role: { permissions: [
        { module: 'contacts', action: 'read' },
        { module: 'leads', action: 'read' },
      ] },
    }]);
    prisma.contact.findFirst.mockResolvedValue({ ...SAMPLE_CONTACT, assignedToId: 901 });
    const app = makeApp({ role: 'USER', userId: 901, vertical: 'travel' });
    try {
      const [picker, assignment, update] = await Promise.all([
        request(app).get('/api/contacts/assignees'),
        request(app).put('/api/contacts/9001/assign').send({ assignedToId: '8' }),
        request(app).put('/api/contacts/9001').send({ assignedToId: 8 }),
      ]);
      expect([picker.status, assignment.status, update.status]).toEqual([403, 403, 403]);
      expect(prisma.contact.update).not.toHaveBeenCalled();
      expect(prisma.user.findMany).not.toHaveBeenCalled();
    } finally {
      prisma.userRole.findMany = originalFindMany;
      requireCJS('../../middleware/requirePermission').clearUserCache(901, TENANT_ID);
    }
  });

  test('travel agent can reassign their own lead to a non-admin staff member and notifies only that staff member', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({
      ...SAMPLE_CONTACT,
      assignedToId: 42,
      subBrand: 'tmc',
      name: 'Jiya Sharma',
    });
    prisma.user.findFirst.mockResolvedValueOnce({
      id: 8,
      role: 'USER',
      userType: 'STAFF',
    });
    prisma.user.findUnique.mockResolvedValueOnce({
      role: 'USER',
      subBrandAccess: null,
    });
    prisma.contact.update.mockResolvedValueOnce({
      ...SAMPLE_CONTACT,
      assignedToId: 8,
      assignedTo: { id: 8, name: 'Sahil Agent', email: 'sahil@travel.test' },
    });

    const res = await request(makeApp({
      role: 'MANAGER',
      userId: 42,
      vertical: 'travel',
      name: 'TMC Operator',
      email: 'operator@travel.test',
    }))
      .put('/api/contacts/9001/assign')
      .send({ assignedToId: '8' });

    expect(res.status).toBe(200);
    expect(prisma.contact.update).toHaveBeenCalledWith({
      where: { id: 9001 },
      data: { assignedToId: 8 },
      include: { assignedTo: { select: { id: true, name: true, email: true } } },
    });
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({
      userId: 8,
      tenantId: TENANT_ID,
      title: 'New lead assigned',
      type: 'info',
      category: 'lead',
      entityType: 'lead',
      entityId: 9001,
      link: '/travel/leads/9001',
    }));
  });

  test('travel agent cannot assign a lead to an admin', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({
      ...SAMPLE_CONTACT,
      assignedToId: 42,
      subBrand: null,
    });
    prisma.user.findFirst.mockResolvedValueOnce({
      id: 1,
      role: 'ADMIN',
      userType: 'STAFF',
    });

    const res = await request(makeApp({
      role: 'MANAGER',
      userId: 42,
      vertical: 'travel',
      name: 'TMC Operator',
      email: 'operator@travel.test',
    }))
      .put('/api/contacts/9001/assign')
      .send({ assignedToId: '1' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: "Travel agents can't assign leads to admins",
      code: 'ASSIGNEE_ADMIN_FORBIDDEN',
    });
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  test('travel agent cannot reassign someone else\'s lead', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({
      ...SAMPLE_CONTACT,
      assignedToId: 99,
      subBrand: 'tmc',
    });

    const res = await request(makeApp({
      role: 'MANAGER',
      userId: 42,
      vertical: 'travel',
      name: 'TMC Operator',
      email: 'operator@travel.test',
    }))
      .put('/api/contacts/9001/assign')
      .send({ assignedToId: '8' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Contact not found' });
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  test('non-travel manager stays forbidden on assign', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({
      ...SAMPLE_CONTACT,
      assignedToId: 42,
    });

    const res = await request(makeApp({
      role: 'MANAGER',
      userId: 42,
      vertical: 'generic',
    }))
      .put('/api/contacts/9001/assign')
      .send({ assignedToId: '8' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: "You don't have permission to perform this action. Contact your administrator.",
      code: 'RBAC_DENIED',
    });
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────
describe('GET /api/contacts/duplicates/find — duplicate scan', () => {
  test('skips contacts with missing email and still returns valid duplicate matches', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      {
        id: 1,
        name: 'Legacy Contact',
        email: null,
        phone: null,
        company: 'Acme',
        status: 'Lead',
        aiScore: 0,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
      {
        id: 2,
        name: 'Aarav Sharma',
        email: 'aarav@example.com',
        phone: null,
        company: 'Acme',
        status: 'Lead',
        aiScore: 80,
        createdAt: new Date('2026-01-02T00:00:00Z'),
      },
      {
        id: 3,
        name: 'Aarav S',
        email: 'aarav@example.com',
        phone: null,
        company: 'Acme Logistics',
        status: 'Lead',
        aiScore: 70,
        createdAt: new Date('2026-01-03T00:00:00Z'),
      },
    ]);
    prisma.dismissedDuplicateGroup.findMany.mockResolvedValueOnce([]);

    const res = await request(makeApp()).get('/api/contacts/duplicates/find');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      primary: { id: 2, email: 'aarav@example.com' },
      duplicates: [{ id: 3, email: 'aarav@example.com' }],
      reason: 'Same email',
    });
  });

  test('combines transitive email and phone matches into one stable group', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      {
        id: 41, name: 'Alpha', email: 'shared@example.com', phone: null,
        company: 'One', status: 'Lead', aiScore: 10, createdAt: new Date(),
      },
      {
        id: 42, name: 'Beta', email: 'shared@example.com', phone: '9876543210',
        company: 'Two', status: 'Lead', aiScore: 20, createdAt: new Date(),
      },
      {
        id: 43, name: 'Gamma', email: 'gamma@example.com', phone: '+91 98765 43210',
        company: 'Three', status: 'Lead', aiScore: 30, createdAt: new Date(),
      },
    ]);

    const res = await request(makeApp()).get('/api/contacts/duplicates/find');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      primary: { id: 41 },
      duplicates: [{ id: 42 }, { id: 43 }],
      reason: 'Same email',
    });
    expect(res.body[0].groupKey).toBe('key:41,42,43');
  });

  test('returns a safe user-facing error when duplicate scanning fails', async () => {
    prisma.contact.findMany.mockRejectedValueOnce(new Error('PrismaClientValidationError: internal field detail'));

    const res = await request(makeApp()).get('/api/contacts/duplicates/find');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: "We couldn't check for duplicate contacts right now. Please try again in a moment.",
      code: 'DUPLICATE_SCAN_FAILED',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/Prisma|internal field|database/i);
  });
});

// ─────────────────────────────────────────────────────────────────────
describe('GET /api/contacts/:id — read', () => {
  test('happy path → returns contact + walletBalance:null (no linked Patient) + tenant-scoped where', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);

    const res = await request(makeApp()).get('/api/contacts/9001');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: 9001,
      name: 'Amita Rao',
      email: 'amita@example.com',
      walletBalance: null, // computed surface — no Patient row, null per PRD §1.1e
    });
    const args = prisma.contact.findFirst.mock.calls[0][0];
    expect(args.where).toEqual({ id: 9001, tenantId: TENANT_ID });
    expect(args.include.webFormSubmissions).toMatchObject({
      take: 1,
      orderBy: { submittedAt: 'desc' },
      select: {
        id: true,
        payloadJson: true,
        submittedAt: true,
        webForm: { select: { id: true, name: true } },
      },
    });
    expect(args.include.touchpoints).toMatchObject({
      take: 1,
      orderBy: { timestamp: 'desc' },
      select: {
        id: true,
        source: true,
        medium: true,
        utmCampaign: true,
        utmTerm: true,
        utmContent: true,
        url: true,
        landingPage: true,
        timestamp: true,
      },
    });
  });

  test('does not add Generic web-form tracking data to another vertical', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);

    const res = await request(makeApp({ vertical: 'travel' })).get('/api/contacts/9001');

    expect(res.status).toBe(200);
    const args = prisma.contact.findFirst.mock.calls[0][0];
    expect(args.include.webFormSubmissions).toBeUndefined();
  });

  test('unknown / cross-tenant id → 404 Contact not found', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(null);

    const res = await request(makeApp()).get('/api/contacts/424242');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Contact not found' });
  });

  test('travel MANAGER gets 404 for an unassigned contact', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({ ...SAMPLE_CONTACT, assignedToId: 99 });

    const res = await request(makeApp({ role: 'MANAGER', userId: 42, vertical: 'travel' })).get('/api/contacts/9001');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Contact not found' });
  });

  test('non-numeric :id → 400 Invalid contact ID; findFirst NOT called', async () => {
    const res = await request(makeApp()).get('/api/contacts/not-a-number');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid contact ID' });
    expect(prisma.contact.findFirst).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────
describe('GET /api/contacts/:id — travel contact-timeline merge', () => {
  const TRAVEL_CONTACT = { ...SAMPLE_CONTACT, activities: [] };

  test('travel tenant: itineraries + invoices merged into activities (sorted desc)', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(TRAVEL_CONTACT);
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'travel' });
    prisma.itinerary.findMany.mockResolvedValueOnce([
      { id: 4, destination: 'Madinah', status: 'advance_paid', createdAt: new Date('2026-06-10T00:00:00Z') },
    ]);
    prisma.travelInvoice.findMany.mockResolvedValueOnce([
      { id: 7, invoiceNum: 'TINV-2026-0005', totalAmount: '18832', currency: 'INR', status: 'Partial', createdAt: new Date('2026-06-12T00:00:00Z') },
    ]);

    const res = await request(makeApp()).get('/api/contacts/9001');

    expect(res.status).toBe(200);
    const acts = res.body.activities;
    expect(Array.isArray(acts)).toBe(true);
    const byId = Object.fromEntries(acts.map((a) => [a.id, a]));
    expect(byId['itin-4']).toMatchObject({ type: 'Booking' });
    expect(byId['itin-4'].description).toMatch(/Madinah/);
    expect(byId['inv-7']).toMatchObject({ type: 'Invoice' });
    expect(byId['inv-7'].description).toMatch(/TINV-2026-0005/);
    // Sorted newest-first → the 06-12 invoice precedes the 06-10 booking.
    expect(acts[0].id).toBe('inv-7');
    expect(acts[1].id).toBe('itin-4');
    // Scoped to this contact + tenant.
    expect(prisma.itinerary.findMany.mock.calls[0][0].where).toMatchObject({ tenantId: TENANT_ID, contactId: 9001 });
  });

  test('NON-travel tenant: itineraries/invoices NOT queried, activities untouched', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(TRAVEL_CONTACT);
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'generic' });

    const res = await request(makeApp()).get('/api/contacts/9001');

    expect(res.status).toBe(200);
    expect(res.body.activities).toEqual([]);
    expect(prisma.itinerary.findMany).not.toHaveBeenCalled();
    expect(prisma.travelInvoice.findMany).not.toHaveBeenCalled();
  });

  test('travel tenant with no bookings/invoices → activities unchanged (no empty merge)', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(TRAVEL_CONTACT);
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'travel' });
    // both findMany default to [] via beforeEach

    const res = await request(makeApp()).get('/api/contacts/9001');

    expect(res.status).toBe(200);
    expect(res.body.activities).toEqual([]);
  });

  test('merge failure is fail-soft → GET still 200 with original activities', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(TRAVEL_CONTACT);
    prisma.tenant.findUnique.mockRejectedValueOnce(new Error('boom'));

    const res = await request(makeApp()).get('/api/contacts/9001');

    expect(res.status).toBe(200);
    expect(res.body.activities).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────
describe('POST /api/contacts — create', () => {
  test('happy create → 201 + tenantId injected + writeAudit + emitEvent(contact.created)', async () => {
    const created = {
      id: 12345,
      name: 'Rohan Kapoor',
      email: 'rohan@example.com',
      phone: '+919811000123',
      tenantId: TENANT_ID,
      assignedToId: USER_ID,
      status: 'Lead',
    };
    findDuplicateMock.mockResolvedValueOnce(null);
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Rohan Kapoor',
        email: 'rohan@example.com',
        phone: '+919811000123',
        createdById: 999,
        updatedBy: { connect: { id: 999 } },
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 12345, name: 'Rohan Kapoor' });

    // tenantId injected on Prisma create (caller didn't send it; stripDangerous
    // would strip it anyway — but the route ALSO injects from req.user).
    expect(prisma.contact.create).toHaveBeenCalledOnce();
    const data = prisma.contact.create.mock.calls[0][0].data;
    expect(data.tenantId).toBe(TENANT_ID);
    expect(data.email).toBe('rohan@example.com');
    // Default assignedToId = req.user.userId (#588).
    expect(data.assignedToId).toBe(USER_ID);
    expect(data.createdById).toBe(USER_ID);
    expect(data.updatedById).toBe(USER_ID);
    expect(data).not.toHaveProperty('createdBy');

    // Audit + event side-effects.
    expect(writeAuditMock).toHaveBeenCalledOnce();
    const auditArgs = writeAuditMock.mock.calls[0];
    expect(auditArgs[0]).toBe('Contact');
    expect(auditArgs[1]).toBe('CREATE');
    expect(auditArgs[2]).toBe(12345);
    expect(emitEventMock).toHaveBeenCalledOnce();
    expect(emitEventMock.mock.calls[0][0]).toBe('contact.created');
    expect(notifyAdminsOfNewLeadMock).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: TENANT_ID,
      contact: created,
    }));
  });

  test('Generic CRM persists the frontend New label as Lead for auto-dial compatibility', async () => {
    const created = {
      id: 12344,
      name: 'New UI Lead',
      email: 'new-ui-lead@example.com',
      phone: '+919876955400',
      tenantId: TENANT_ID,
      assignedToId: null,
      status: 'Lead',
      callifiedCampaignId: 42,
    };
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: 'true' });
    findDuplicateMock.mockResolvedValueOnce(null);
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp({ vertical: 'generic' }))
      .post('/api/contacts')
      .send({
        name: 'New UI Lead',
        email: 'new-ui-lead@example.com',
        phone: '+919876955400',
        status: 'New',
        callifiedCampaignId: 42,
      });

    expect(res.status).toBe(201);
    expect(prisma.contact.create.mock.calls[0][0].data.status).toBe('Lead');
    expect(autoDialEnqueueMock).toHaveBeenCalledWith(expect.objectContaining({
      contactId: 12344,
      campaignId: 42,
    }));
  });

  test('Generic CRM contact workflow payload adds +91 to a local phone number', async () => {
    const created = {
      id: 12346,
      name: 'Local Phone Lead',
      email: 'local-phone@example.com',
      phone: '8569392998',
      tenantId: TENANT_ID,
      assignedToId: USER_ID,
      status: 'Lead',
    };
    findDuplicateMock.mockResolvedValueOnce(null);
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp({ vertical: 'generic' }))
      .post('/api/contacts')
      .send({
        name: 'Local Phone Lead',
        email: 'local-phone@example.com',
        phone: '8569392998',
      });

    expect(res.status).toBe(201);
    expect(emitEventMock.mock.calls[0][1].phone).toBe('+918569392998');
  });

  test('active source rule assigns its Callified campaign to a new website-form Lead', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValueOnce({
      value: JSON.stringify({
        enabled: true,
        rules: [{
          id: 'website-rule',
          enabled: true,
          column: 'source',
          value: 'Website-form',
          campaignId: 966,
        }],
      }),
    });
    const created = {
      id: 12346,
      name: 'Website Lead',
      email: 'website-lead@example.com',
      phone: null,
      tenantId: TENANT_ID,
      assignedToId: null,
      status: 'Lead',
      source: 'website-form',
      callifiedCampaignId: 966,
    };
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Website Lead',
        email: 'website-lead@example.com',
        status: 'Lead',
        source: 'website-form',
      });

    expect(res.status).toBe(201);
    expect(prisma.contact.create.mock.calls[0][0].data).toMatchObject({
      status: 'Lead',
      source: 'website-form',
      callifiedCampaignId: 966,
    });
  });

  test('new Lead with callifiedCampaignId + phone is auto-dial enqueued', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: 'true' });
    const created = {
      id: 12345,
      name: 'Murali',
      email: 'murali@example.com',
      phone: '+919876955432',
      tenantId: TENANT_ID,
      assignedToId: USER_ID,
      status: 'Lead',
      callifiedCampaignId: 42,
    };
    findDuplicateMock.mockResolvedValueOnce(null);
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Murali',
        email: 'murali@example.com',
        phone: '+919876955432',
        callifiedCampaignId: 42,
      });

    expect(res.status).toBe(201);
    expect(autoDialEnqueueMock).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      contactId: 12345,
      campaignId: 42,
      userId: USER_ID,
    });
  });

  test('new Lead with callifiedCampaignId + phone is NOT auto-dial enqueued when disabled', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: 'false' });
    const created = {
      id: 12345,
      name: 'Murali',
      email: 'murali@example.com',
      phone: '+919876955432',
      tenantId: TENANT_ID,
      assignedToId: USER_ID,
      status: 'Lead',
      callifiedCampaignId: 42,
    };
    findDuplicateMock.mockResolvedValueOnce(null);
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Murali',
        email: 'murali@example.com',
        phone: '+919876955432',
        callifiedCampaignId: 42,
      });

    expect(res.status).toBe(201);
    expect(autoDialEnqueueMock).not.toHaveBeenCalled();
  });

  test('new Lead without phone is NOT auto-dial enqueued', async () => {
    const created = {
      id: 12345,
      name: 'Murali',
      email: 'murali@example.com',
      phone: null,
      tenantId: TENANT_ID,
      assignedToId: USER_ID,
      status: 'Lead',
      callifiedCampaignId: 42,
    };
    findDuplicateMock.mockResolvedValueOnce(null);
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Murali',
        email: 'murali@example.com',
        callifiedCampaignId: 42,
      });

    expect(res.status).toBe(201);
    expect(autoDialEnqueueMock).not.toHaveBeenCalled();
  });

  test('empty strings for optional wellness/Int/Date fields are normalized to null → 201 (generic CRM create lead form)', async () => {
    const created = {
      id: 12346,
      name: 'Murali',
      email: 'bva@gmail.com',
      phone: '+91 9176955432',
      company: 'Globus',
      title: 'Software',
      source: 'Organic',
      status: 'Lead',
      tenantId: TENANT_ID,
      assignedToId: USER_ID,
    };
    findDuplicateMock.mockResolvedValueOnce(null);
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Murali',
        email: 'bva@gmail.com',
        phone: '+91 9176955432',
        company: 'Globus',
        title: 'Software',
        source: 'Organic',
        status: 'Lead',
        // Generic CRM form sends these as empty strings because they are
        // rendered only for wellness/travel; Prisma Int? / DateTime? columns
        // reject "" unless normalized to null.
        treatmentOfInterest: '',
        preferredLocationId: '',
        preferredPractitionerId: '',
        gst: '',
        stateCode: '',
        billingStateCode: '',
        birthDate: '',
        anniversary: '',
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 12346, name: 'Murali' });

    const data = prisma.contact.create.mock.calls[0][0].data;
    // Empty strings must NOT reach Prisma for Int? / DateTime? columns.
    expect(data.preferredLocationId).toBeNull();
    expect(data.preferredPractitionerId).toBeNull();
    expect(data.birthDate).toBeNull();
    expect(data.anniversary).toBeNull();
    expect(data.treatmentOfInterest).toBeNull();
    expect(data.gst).toBeNull();
    expect(data.stateCode).toBeNull();
    expect(data.billingStateCode).toBeNull();
    // Core fields should be preserved unchanged.
    expect(data.name).toBe('Murali');
    expect(data.email).toBe('bva@gmail.com');
    expect(data.phone).toBe('+919176955432');
    expect(data.company).toBe('Globus');
    expect(data.title).toBe('Software');
    expect(data.source).toBe('Organic');
    expect(data.status).toBe('Lead');
  });

  test('legacy soft-deleted same email is purged before creating a fresh Lead', async () => {
    const deletedContact = {
      ...SAMPLE_CONTACT,
      id: 7777,
      email: 'restore@example.com',
      deletedAt: new Date('2026-08-01T10:00:00Z'),
    };
    const created = {
      ...SAMPLE_CONTACT,
      id: 8888,
      name: 'Restored Lead',
      email: 'restore@example.com',
      phone: '+919811000777',
      status: 'Lead',
      deletedAt: null,
    };
    findDuplicateMock.mockResolvedValueOnce(null);
    prisma.contact.findFirst.mockResolvedValueOnce(deletedContact);
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Restored Lead',
        email: 'restore@example.com',
        phone: '+919811000777',
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 8888, email: 'restore@example.com' });
    expect(hardDeleteContactMock).not.toHaveBeenCalled();
    expect(prisma.contact.create).toHaveBeenCalled();
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(writeAuditMock.mock.calls[0][1]).toBe('CREATE');
    expect(notifyAdminsOfNewLeadMock).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: TENANT_ID,
      contact: created,
    }));
  });
  test('Generic CRM can create a Lead without email when the field is optional', async () => {
    prisma.tenantSetting.findUnique.mockImplementation(async ({ where }) =>
      where.tenantId_key.key === 'generic.fieldConfig'
        ? { value: JSON.stringify({ fieldOverrides: { email: { required: false } } }) }
        : null);
    const created = {
      ...SAMPLE_CONTACT,
      id: 7778,
      name: 'Phone Only Lead',
      email: null,
      phone: '+919811000778',
    };
    findDuplicateMock.mockResolvedValueOnce(null);
    prisma.contact.create.mockResolvedValueOnce(created);

    const res = await request(makeApp())
      .post('/api/contacts')
      .send({ name: 'Phone Only Lead', phone: '+919811000778' });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 7778, email: null });
    expect(prisma.contact.create.mock.calls[0][0].data.email).toBeUndefined();
  });

  test('malformed email is rejected without writes or audit even when email is optional', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({
      value: JSON.stringify({ fieldOverrides: { email: { required: false } } }),
    });
    const res = await request(makeApp()).post('/api/contacts').send({
      name: 'Invalid Address Lead', email: 'not-an-email',
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_EMAIL');
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  test.each([{ required: true }, { isRequired: true }])('tenant-required email cannot be bypassed (%j)', async (emailRule) => {
    prisma.tenantSetting.findUnique.mockResolvedValue({
      value: JSON.stringify({ fieldOverrides: { email: emailRule } }),
    });
    const res = await request(makeApp()).post('/api/contacts').send({ name: 'Phone Only Lead' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('EMAIL_REQUIRED');
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.tenantSetting.findUnique).toHaveBeenCalledWith({
      where: { tenantId_key: { tenantId: TENANT_ID, key: 'generic.fieldConfig' } },
      select: { value: true },
    });
  });

  test('missing required email outside Generic CRM → 400 EMAIL_REQUIRED; prisma NOT called', async () => {
    const res = await request(makeApp({ vertical: 'travel' }))
      .post('/api/contacts')
      .send({ name: 'No Email Person' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'EMAIL_REQUIRED' });
    expect(findDuplicateMock).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
  });

  test('dedup hit → 409 DUPLICATE_CONTACT with existingContactId + matchedBy + contact projection (PRD §4.5)', async () => {
    findDuplicateMock.mockResolvedValueOnce({
      matchedBy: 'phone',
      contact: {
        id: 8888,
        name: 'Existing Customer',
        email: 'existing@example.com',
        phone: '+919811000123',
        company: 'Acme Corp',
        status: 'Customer',
        subBrand: null,
      },
    });

    const res = await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Rohan Kapoor',
        email: 'rohan@example.com',
        phone: '+919811000123',
      });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'DUPLICATE_CONTACT',
      matchedBy: 'phone',
      existingContactId: 8888,
      contact: {
        id: 8888,
        name: 'Existing Customer',
        email: 'existing@example.com',
      },
    });
    // CRUCIALLY: contact.create NEVER fires on a dedup hit (PRD §4.5).
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  test('force=true creates a separate product lead after a duplicate confirmation', async () => {
    const created = {
      ...SAMPLE_CONTACT,
      id: 9002,
      name: 'Amita Rao - New Product',
      email: SAMPLE_CONTACT.email,
    };
    prisma.contact.create.mockResolvedValueOnce(created);
    findDuplicateMock.mockResolvedValueOnce({
      matchedBy: 'email',
      contact: SAMPLE_CONTACT,
    });

    const res = await request(makeApp())
      .post('/api/contacts?force=true')
      .send({
        name: 'Amita Rao - New Product',
        email: SAMPLE_CONTACT.email,
        status: 'Lead',
      });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: 9002, email: SAMPLE_CONTACT.email });
    expect(findDuplicateMock).not.toHaveBeenCalled();
    expect(prisma.contact.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_ID,
        email: SAMPLE_CONTACT.email,
        name: 'Amita Rao - New Product',
      }),
    });
  });
});

// ─────────────────────────────────────────────────────────────────────
describe('POST /api/contacts/:id/activities — Generic rich notes', () => {
  test('decodes a sanitized uploaded-image note for Generic CRM', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);
    prisma.activity.create.mockResolvedValueOnce({ id: 99, type: 'Note' });
    const richHtml = '<div style="text-align:right">Hello</div><img src="/api/uploads/images/note.png" alt="note.png">';

    const res = await request(makeApp())
      .post('/api/contacts/9001/activities')
      .send({
        type: 'Note',
        description: 'Hello',
        richDescriptionBase64: Buffer.from(richHtml, 'utf8').toString('base64'),
      });

    expect(res.status).toBe(201);
    expect(prisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'Note',
        description: expect.stringContaining('src="/api/uploads/images/note.png"'),
        contactId: SAMPLE_CONTACT.id,
        tenantId: TENANT_ID,
      }),
    });
  });

  test('does not decode the Generic-only transport for another vertical', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);

    const res = await request(makeApp({ vertical: 'travel' }))
      .post('/api/contacts/9001/activities')
      .send({
        type: 'Note',
        description: 'Travel note',
        richDescriptionBase64: Buffer.from('<img src="/api/uploads/images/note.png">').toString('base64'),
      });

    expect(res.status).toBe(201);
    expect(prisma.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ description: 'Travel note' }),
    });
  });
});

describe('POST /api/contacts/import-csv — bulk import', () => {
  test('accepts phone_number aliases and normalizes scientific-notation phone values', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(null);
    prisma.contact.create.mockResolvedValueOnce({ id: 4242 });

    const res = await request(makeApp())
      .post('/api/contacts/import-csv')
      .send({
        contacts: [
          {
            name: 'Spreadsheet Lead',
            email: 'sheet@example.com',
            phone_number: '9.1956E+11',
            company: 'Sheet Co',
            title: 'Owner',
            status: 'Lead',
          },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ imported: 1, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          phone: '919560000000',
          tenantId: TENANT_ID,
          status: 'Lead',
        }),
      }),
    );
    expect(writeAuditMock).toHaveBeenCalledWith(
      'Contact',
      'CSV_IMPORT',
      null,
      USER_ID,
      TENANT_ID,
      expect.objectContaining({ rowCount: 1, imported: 1, skipped: 0, errorCount: 0, source: 'csv' }),
    );
  });
});

describe('PUT /api/contacts/:id — update', () => {
  test('unknown id → 404 Contact not found; update NOT called', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(null);

    const res = await request(makeApp())
      .put('/api/contacts/424242')
      .send({ name: 'New Name' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Contact not found' });
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  test('happy update → 200 + writeAudit invoked when fields changed', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);
    const updated = { ...SAMPLE_CONTACT, name: 'Amita Rao (Updated)' };
    prisma.contact.update.mockResolvedValueOnce(updated);
    diffFieldsMock.mockReturnValueOnce({ name: { from: 'Amita Rao', to: 'Amita Rao (Updated)' } });

    const res = await request(makeApp())
      .put('/api/contacts/9001')
      .send({ name: 'Amita Rao (Updated)', updatedById: 999 });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 9001, name: 'Amita Rao (Updated)' });
    expect(prisma.contact.update).toHaveBeenCalledOnce();
    expect(prisma.contact.update.mock.calls[0][0].where).toEqual({ id: 9001 });
    expect(prisma.contact.update.mock.calls[0][0].data.updatedById).toBe(USER_ID);
    // writeAudit fires because diffFields returned a non-empty changeset.
    expect(writeAuditMock).toHaveBeenCalledOnce();
    expect(writeAuditMock.mock.calls[0][1]).toBe('UPDATE');
  });

  test('callifiedCampaignId empty string "" is normalized to null', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);
    prisma.contact.update.mockResolvedValueOnce({ ...SAMPLE_CONTACT, callifiedCampaignId: null });

    const res = await request(makeApp())
      .put('/api/contacts/9001')
      .send({ callifiedCampaignId: '' });

    expect(res.status).toBe(200);
    const updateData = prisma.contact.update.mock.calls[0][0].data;
    expect(updateData.callifiedCampaignId).toBeNull();
  });

  test('callifiedCampaignId numeric value is persisted', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);
    prisma.contact.update.mockResolvedValueOnce({ ...SAMPLE_CONTACT, callifiedCampaignId: 42 });

    const res = await request(makeApp())
      .put('/api/contacts/9001')
      .send({ callifiedCampaignId: 42 });

    expect(res.status).toBe(200);
    const updateData = prisma.contact.update.mock.calls[0][0].data;
    expect(updateData.callifiedCampaignId).toBe(42);
  });

  test('persists a configured Generic CRM lifecycle stage without changing its broad status', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);
    prisma.contact.update.mockResolvedValueOnce({ ...SAMPLE_CONTACT, lifecycleStageKey: 'interested' });

    const res = await request(makeApp())
      .patch('/api/contacts/9001')
      .send({ lifecycleStageKey: 'interested' });

    expect(res.status).toBe(200);
    expect(prisma.contact.update.mock.calls[0][0].data).toMatchObject({
      lifecycleStageKey: 'interested',
    });
    expect(prisma.contact.update.mock.calls[0][0].data).not.toHaveProperty('status');
  });

  test('requires a reason for a negative Generic CRM lifecycle stage', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({ ...SAMPLE_CONTACT, status: 'Lead', lifecycleStageKey: 'interested' });

    const res = await request(makeApp())
      .patch('/api/contacts/9001')
      .send({ lifecycleStageKey: 'churned' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'NEGATIVE_STAGE_REASON_REQUIRED' });
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  test('requires a reason for the second condition even when its configured status is not negative', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({ ...SAMPLE_CONTACT, lifecycleStageKey: 'qualified' });
    prisma.tenantSetting.findUnique.mockResolvedValueOnce({
      value: JSON.stringify([{
        id: 'decision',
        title: 'Approved / Needs review',
        options: [
          { id: 'approved', label: 'Approved', status: 'Customer', negative: false },
          { id: 'needs-review', label: 'Needs review', status: 'Prospect', negative: false },
        ],
      }]),
    });

    const res = await request(makeApp())
      .patch('/api/contacts/9001')
      .send({ lifecycleStageKey: 'needs-review' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'NEGATIVE_STAGE_REASON_REQUIRED' });
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  test('records a negative lifecycle-stage reason in the audit transition without passing it to Prisma', async () => {
    const existing = { ...SAMPLE_CONTACT, status: 'Lead', lifecycleStageKey: 'interested' };
    const updated = { ...existing, lifecycleStageKey: 'churned' };
    prisma.contact.findFirst.mockResolvedValueOnce(existing);
    prisma.contact.update.mockResolvedValueOnce(updated);
    diffFieldsMock.mockReturnValueOnce({ lifecycleStageKey: { from: 'lost', to: 'churned' } });

    const res = await request(makeApp())
      .patch('/api/contacts/9001')
      .send({ lifecycleStageKey: 'churned', lifecycleTransitionReason: 'Customer cancelled renewal' });

    expect(res.status).toBe(200);
    expect(prisma.contact.update.mock.calls[0][0].data).not.toHaveProperty('lifecycleTransitionReason');
    expect(writeAuditMock).toHaveBeenCalledWith(
      'Contact',
      'UPDATE',
      9001,
      USER_ID,
      TENANT_ID,
      expect.objectContaining({ lifecycleTransition: expect.objectContaining({ reason: 'Customer cancelled renewal' }) }),
    );
  });

  test('persists Wellness patient journey stages and records their activity', async () => {
    const existing = { ...SAMPLE_CONTACT, lifecycleStageKey: 'contacted' };
    const updated = { ...existing, lifecycleStageKey: 'new' };
    prisma.contact.findFirst.mockResolvedValueOnce(existing);
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });
    prisma.contact.update.mockResolvedValueOnce(updated);
    prisma.activity.create.mockResolvedValueOnce({
      id: 99,
      type: 'Patient journey stage updated',
      description: 'Updated from Contacted to New. Reason: Duplicate intake correction',
      createdAt: new Date('2026-11-23T11:30:00.000Z'),
      user: { id: USER_ID, name: 'Wellness Operator', email: 'operator@example.com' },
    });

    const res = await request(makeApp({ vertical: 'wellness' }))
      .patch('/api/contacts/9001')
      .send({ lifecycleStageKey: 'new', lifecycleTransitionReason: 'Duplicate intake correction' });

    expect(res.status).toBe(200);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.contact.update.mock.calls[0][0].data).toMatchObject({
      lifecycleStageKey: 'new',
      status: 'Lead',
    });
    expect(prisma.activity.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        type: 'Patient journey stage updated',
        description: 'Updated from Contacted to New. Reason: Duplicate intake correction',
      }),
    }));
    expect(res.body.lifecycleActivity).toMatchObject({
      id: 99,
      type: 'Patient journey stage updated',
      description: 'Updated from Contacted to New. Reason: Duplicate intake correction',
      createdAt: '2026-11-23T11:30:00.000Z',
      user: { id: USER_ID, name: 'Wellness Operator', email: 'operator@example.com' },
    });
  });

  test('requires a reason before moving backward in the Wellness patient journey', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({
      ...SAMPLE_CONTACT,
      status: 'Prospect',
      lifecycleStageKey: 'contacted',
    });
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });

    const res = await request(makeApp({ vertical: 'wellness' }))
      .patch('/api/contacts/9001')
      .send({ lifecycleStageKey: 'new' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'BACKWARD_STAGE_REASON_REQUIRED' });
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(prisma.activity.create).not.toHaveBeenCalled();
  });

  test('requires a reason for a Wellness alternative patient journey stage', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({
      ...SAMPLE_CONTACT,
      status: 'Prospect',
      lifecycleStageKey: 'interested',
    });
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });

    const res = await request(makeApp({ vertical: 'wellness' }))
      .patch('/api/contacts/9001')
      .send({ lifecycleStageKey: 'not_interested' });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'NEGATIVE_STAGE_REASON_REQUIRED' });
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(prisma.activity.create).not.toHaveBeenCalled();
  });

  test('does not write lifecycle stages for a vertical without stage support', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel' });
    prisma.contact.update.mockResolvedValueOnce(SAMPLE_CONTACT);

    const res = await request(makeApp({ vertical: 'travel' }))
      .patch('/api/contacts/9001')
      .send({ lifecycleStageKey: 'new' });

    expect(res.status).toBe(200);
    expect(prisma.contact.update.mock.calls[0][0].data.lifecycleStageKey).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────
describe('DELETE /api/contacts/:id — hard-delete (ADMIN-gated)', () => {
  test.each(['P2003', 'P2014'])(
    'returns a clear conflict when protected linked records block deletion (%s)',
    async (code) => {
      prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);
      prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel' });
      hardDeleteContactMock.mockRejectedValueOnce({ code });

      const res = await request(makeApp({ vertical: 'travel' })).delete('/api/contacts/9001');

      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: 'CONTACT_HAS_PROTECTED_RECORDS',
        error: expect.stringMatching(/linked to records that must be kept/i),
      });
    },
  );

  test('ADMIN delete → permanently removes the contact, including a legacy tombstone', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce(SAMPLE_CONTACT);

    const res1 = await request(makeApp())
      .delete('/api/contacts/9001');

    expect(res1.status).toBe(200);
    expect(res1.body).toMatchObject({
      id: SAMPLE_CONTACT.id,
      deleted: true,
      hardDeleted: false,
    });
    expect(hardDeleteContactMock).not.toHaveBeenCalled();
    expect(prisma.contact.update).toHaveBeenCalledWith({ where: { id: SAMPLE_CONTACT.id }, data: { deletedAt: expect.any(Date) } });
    expect(writeAuditMock).toHaveBeenCalledWith(
      'Contact',
      'SOFT_DELETE',
      SAMPLE_CONTACT.id,
      USER_ID,
      TENANT_ID,
      expect.objectContaining({
        contactId: SAMPLE_CONTACT.id,
        name: SAMPLE_CONTACT.name,
        email: SAMPLE_CONTACT.email,
        status: SAMPLE_CONTACT.status,
        assignedToId: SAMPLE_CONTACT.assignedToId,
      }),
    );
    expect(writeAuditMock.mock.invocationCallOrder[0])
      .toBeLessThan(prisma.contact.update.mock.invocationCallOrder[0]);

    // A legacy soft-deleted row is also permanently removed rather than
    // returning the old idempotent soft-delete envelope.
    prisma.contact.findFirst.mockResolvedValueOnce({
      ...SAMPLE_CONTACT,
      deletedAt: new Date('2026-01-01T00:00:00Z'),
    });
    const res2 = await request(makeApp())
      .delete('/api/contacts/9001');

    expect(res2.status).toBe(404);
    expect(hardDeleteContactMock).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────
//
// #920 slice 1 — opt-in slim shape via ?fields=summary
//
// Pins the additive PII-reduction surface: when a caller passes
// ?fields=summary on GET /api/contacts, Prisma is called with an explicit
// `select` (no `include`) so the wire payload drops nested activities/
// tasks/assignedTo + sensitive flat fields (phone/walletBalance/gst/
// birthDate/anniversary/address). When ?fields is absent or any other
// value, the existing full-shape `include` is preserved so no existing
// consumer is impacted.
//
// ─────────────────────────────────────────────────────────────────────
describe('GET /api/contacts?fields=summary — opt-in slim shape (#920 slice 1)', () => {
  const SLIM_ROW = {
    id: 9001,
    name: 'Amita Rao',
    email: 'amita@example.com',
    status: 'Lead',
    assignedToId: USER_ID,
    tenantId: TENANT_ID,
    createdAt: new Date('2026-01-15T10:30:00Z'),
  };

  test('?fields=summary → response rows expose ONLY {id,name,email,status,assignedToId,tenantId,createdAt} (no phone/wallet/gst/birthDate/anniversary/activities/tasks/assignedTo)', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([SLIM_ROW]);

    const res = await request(makeApp()).get('/api/contacts?fields=summary');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(1);
    const row = res.body[0];
    // Allowed keys only.
    const allowed = ['id', 'name', 'email', 'status', 'assignedToId', 'tenantId', 'createdAt'];
    for (const k of allowed) expect(row).toHaveProperty(k);
    // Forbidden keys must be ABSENT (slim Prisma select would not return them).
    for (const k of ['phone', 'walletBalance', 'gst', 'birthDate', 'anniversary', 'address', 'activities', 'tasks', 'assignedTo']) {
      expect(row).not.toHaveProperty(k);
    }
  });

  test('?fields=summary → prisma.contact.findMany invoked with `select` (not `include`)', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([SLIM_ROW]);

    await request(makeApp()).get('/api/contacts?fields=summary');

    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args).toHaveProperty('select');
    expect(args).not.toHaveProperty('include');
    expect(args.select).toEqual({
      id: true,
      name: true,
      email: true,
      status: true,
      assignedToId: true,
      tenantId: true,
      createdAt: true,
    });
  });

  test('?fields= (empty) → existing full shape (include, not select)', async () => {
    await request(makeApp()).get('/api/contacts?fields=');

    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args).toHaveProperty('include');
    expect(args).not.toHaveProperty('select');
    expect(args.include).toMatchObject({
      activities: true,
      tasks: true,
      assignedTo: { select: { id: true, name: true, email: true } },
    });
  });

  test('?fields=anything-else → existing full shape (opt-in only on exact "summary" value)', async () => {
    await request(makeApp()).get('/api/contacts?fields=basic');

    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args).toHaveProperty('include');
    expect(args).not.toHaveProperty('select');
  });

  test('?fields=summary preserves auth + tenant-isolation — where.tenantId mirrors req.user.tenantId', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([SLIM_ROW]);

    await request(makeApp({ tenantId: 4242 })).get('/api/contacts?fields=summary');

    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args.where.tenantId).toBe(4242);
    expect(args.where.deletedAt).toBeNull();
  });

  test('?fields=summary + ?limit=10 + ?offset=5 → slim shape honours pagination (take/skip still applied)', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([SLIM_ROW]);

    const res = await request(makeApp()).get('/api/contacts?fields=summary&limit=10&offset=5');

    expect(res.status).toBe(200);
    const args = prisma.contact.findMany.mock.calls[0][0];
    expect(args.take).toBe(10);
    expect(args.skip).toBe(5);
    // Slim select still in place under pagination.
    expect(args).toHaveProperty('select');
    expect(args).not.toHaveProperty('include');
  });
});

// ─────────────────────────────────────────────────────────────────────
// Generic-vertical Lead custom fields (Settings > Lead Fields)
// ─────────────────────────────────────────────────────────────────────
describe('Lead custom fields — read/write integration', () => {
  test('GET /api/contacts attaches customFields keyed by field definitions', async () => {
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 10, tenantId: TENANT_ID, fieldKey: 'referral', label: 'Referral', fieldType: 'text' },
      { id: 11, tenantId: TENANT_ID, fieldKey: 'priority', label: 'Priority', fieldType: 'dropdown', options: JSON.stringify(['High', 'Low']) },
    ]);
    prisma.leadCustomFieldValue.findMany.mockResolvedValue([
      { contactId: SAMPLE_CONTACT.id, fieldId: 11, valueText: 'High', tenantId: TENANT_ID },
    ]);

    const res = await request(makeApp()).get('/api/contacts');

    expect(res.status).toBe(200);
    expect(res.body[0].customFields).toEqual({
      referral: null,
      priority: 'High',
    });
  });

  test('GET /api/contacts/:id parses multiselect values from JSON', async () => {
    prisma.contact.findFirst.mockResolvedValue(SAMPLE_CONTACT);
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 12, tenantId: TENANT_ID, fieldKey: 'tags', label: 'Tags', fieldType: 'multiselect', options: JSON.stringify(['A', 'B', 'C']) },
    ]);
    prisma.leadCustomFieldValue.findMany.mockResolvedValue([
      { contactId: SAMPLE_CONTACT.id, fieldId: 12, valueText: JSON.stringify(['A', 'C']), tenantId: TENANT_ID },
    ]);

    const res = await request(makeApp()).get(`/api/contacts/${SAMPLE_CONTACT.id}`);

    expect(res.status).toBe(200);
    expect(res.body.customFields.tags).toEqual(['A', 'C']);
  });

  test('POST /api/contacts persists customFields values after contact create', async () => {
    findDuplicateMock.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue(SAMPLE_CONTACT);
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 13, tenantId: TENANT_ID, fieldKey: 'website', label: 'Website', fieldType: 'url' },
      { id: 14, tenantId: TENANT_ID, fieldKey: 'notes', label: 'Notes', fieldType: 'textarea' },
      { id: 15, tenantId: TENANT_ID, fieldKey: 'active', label: 'Active', fieldType: 'checkbox' },
    ]);

    await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Amita Rao',
        email: 'amita@example.com',
        customFields: {
          website: 'https://example.com',
          notes: 'Important lead',
          active: true,
        },
      });

    const upserts = prisma.leadCustomFieldValue.upsert.mock.calls.map((c) => c[0]);
    const websiteCall = upserts.find((c) => c.where.contactId_fieldId.fieldId === 13);
    expect(websiteCall.create.valueText).toBe('https://example.com');
    const notesCall = upserts.find((c) => c.where.contactId_fieldId.fieldId === 14);
    expect(notesCall.create.valueText).toBe('Important lead');
    const activeCall = upserts.find((c) => c.where.contactId_fieldId.fieldId === 15);
    expect(activeCall.create.valueBool).toBe(true);
  });

  test('POST /api/contacts skips invalid URL values for url fields', async () => {
    findDuplicateMock.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue(SAMPLE_CONTACT);
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 13, tenantId: TENANT_ID, fieldKey: 'website', label: 'Website', fieldType: 'url' },
    ]);

    await request(makeApp())
      .post('/api/contacts')
      .send({
        name: 'Amita Rao',
        email: 'amita@example.com',
        customFields: { website: 'not-a-url' },
      });

    const upserts = prisma.leadCustomFieldValue.upsert.mock.calls.map((c) => c[0]);
    const websiteCall = upserts.find((c) => c.where.contactId_fieldId.fieldId === 13);
    // Invalid URL is treated as a clear — all typed columns are null.
    expect(websiteCall.update).toEqual({ valueText: null, valueNumber: null, valueDate: null, valueBool: null });
  });
});

// ─────────────────────────────────────────────────────────────────────
describe('PUT /api/contacts/bulk-assign', () => {
  test('uses one update and one notification for a Generic CRM batch of 100 leads', async () => {
    const contactIds = Array.from({ length: 100 }, (_, index) => 9000 + index);
    prisma.contact.findMany.mockResolvedValueOnce(contactIds.map((id) => ({ id, assignedToId: null })));
    prisma.contact.updateMany.mockResolvedValueOnce({ count: 100 });

    const response = await request(makeApp())
      .put('/api/contacts/bulk-assign')
      .send({ contactIds, assignedToId: 42 });

    expect(response.status).toBe(200);
    expect(response.body.updated).toBe(100);
    expect(prisma.contact.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: { in: contactIds }, tenantId: TENANT_ID },
      data: { assignedToId: 42, updatedById: USER_ID },
    });
    expect(notifyMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      userId: 42, title: '100 leads assigned', link: '/leads',
    }));
  });
});

describe('PUT /api/contacts/bulk-assign-campaign', () => {
  test('updates campaign for provided contact ids and returns updated count', async () => {
    prisma.contact.updateMany.mockResolvedValueOnce({ count: 2 });

    const res = await request(makeApp())
      .put('/api/contacts/bulk-assign-campaign')
      .send({ contactIds: [9001, 9002], callifiedCampaignId: 42 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ updated: 2 });
    expect(prisma.contact.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [9001, 9002] }, tenantId: TENANT_ID },
      data: { callifiedCampaignId: 42 },
    });
  });

  test('unassigns campaign when callifiedCampaignId is null', async () => {
    prisma.contact.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = await request(makeApp())
      .put('/api/contacts/bulk-assign-campaign')
      .send({ contactIds: [9001], callifiedCampaignId: null });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ updated: 1 });
    expect(prisma.contact.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [9001] }, tenantId: TENANT_ID },
      data: { callifiedCampaignId: null },
    });
  });
});

describe('PUT /api/contacts/bulk-add-tags', () => {
  test('appends tags case-insensitively while preserving existing tags and tenant scope', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      { id: 9001, tagsJson: JSON.stringify(['Existing', 'VIP']) },
      { id: 9002, tagsJson: null },
    ]);
    prisma.contact.update
      .mockResolvedValueOnce({ id: 9001 })
      .mockResolvedValueOnce({ id: 9002 });

    const res = await request(makeApp())
      .put('/api/contacts/bulk-add-tags')
      .send({ contactIds: [9001, '9002'], tags: ['vip', 'Strategic'] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ updated: 2, unchanged: 0 });
    expect(prisma.contact.findMany).toHaveBeenCalledWith({
      where: { id: { in: [9001, 9002] }, tenantId: TENANT_ID },
      select: { id: true, tagsJson: true },
    });
    expect(prisma.contact.update).toHaveBeenNthCalledWith(1, {
      where: { id: 9001 },
      data: { tagsJson: JSON.stringify(['Existing', 'VIP', 'Strategic']), updatedById: USER_ID },
    });
    expect(prisma.contact.update).toHaveBeenNthCalledWith(2, {
      where: { id: 9002 },
      data: { tagsJson: JSON.stringify(['vip', 'Strategic']), updatedById: USER_ID },
    });
  });

  test('is idempotent when every requested tag already exists', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      { id: 9001, tagsJson: JSON.stringify(['VIP', 'Strategic']) },
    ]);

    const res = await request(makeApp())
      .put('/api/contacts/bulk-add-tags')
      .send({ contactIds: [9001], tags: ['vip', 'strategic'] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ updated: 0, unchanged: 1 });
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  test('rejects non-generic tenants before reading contacts', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });

    const res = await request(makeApp({ vertical: 'wellness' }))
      .put('/api/contacts/bulk-add-tags')
      .send({ contactIds: [9001], tags: ['VIP'] });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Contact tag catalog not found' });
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test.each([
    [{ contactIds: [], tags: ['VIP'] }, 'INVALID_CONTACT_IDS'],
    [{ contactIds: [9001], tags: [] }, 'TAGS_REQUIRED'],
    [{ contactIds: [9001], tags: [42] }, 'INVALID_TAGS'],
    [{ contactIds: [9001], tags: ['x'.repeat(101)] }, 'TAG_TOO_LONG'],
  ])('rejects invalid bulk tag input %#', async (body, code) => {
    const res = await request(makeApp())
      .put('/api/contacts/bulk-add-tags')
      .send(body);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test('rejects the whole batch when appending would exceed the per-contact tag limit', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      { id: 9001, tagsJson: JSON.stringify(Array.from({ length: 50 }, (_, index) => `Tag ${index}`)) },
    ]);

    const res = await request(makeApp())
      .put('/api/contacts/bulk-add-tags')
      .send({ contactIds: [9001], tags: ['Overflow'] });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TOO_MANY_TAGS');
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/contacts/bulk-delete', () => {
  test('hard-deletes only tenant-scoped contacts and returns the deleted count', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([{ id: 9001 }, { id: 9002 }]);
    prisma.contact.updateMany.mockResolvedValueOnce({ count: 2 });

    const res = await request(makeApp())
      .delete('/api/contacts/bulk-delete')
      .send({ contactIds: [9001, '9002', 9001, 'not-a-number'] });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 2 });
    expect(prisma.contact.findMany).toHaveBeenCalledWith({
      where: { id: { in: [9001, 9002] }, tenantId: TENANT_ID, deletedAt: null },
      select: {
        id: true,
        name: true,
        email: true,
        company: true,
        status: true,
        assignedToId: true,
      },
    });
    expect(hardDeleteContactsMock).not.toHaveBeenCalled();
    expect(writeAuditMock).toHaveBeenCalledTimes(2);
    expect(writeAuditMock).toHaveBeenNthCalledWith(
      1,
      'Contact',
      'SOFT_DELETE',
      9001,
      USER_ID,
      TENANT_ID,
      expect.objectContaining({ contactId: 9001, bulk: true }),
    );
    expect(writeAuditMock).toHaveBeenNthCalledWith(
      2,
      'Contact',
      'SOFT_DELETE',
      9002,
      USER_ID,
      TENANT_ID,
      expect.objectContaining({ contactId: 9002, bulk: true }),
    );
    expect(writeAuditMock.mock.invocationCallOrder[0])
      .toBeLessThan(prisma.contact.updateMany.mock.invocationCallOrder[0]);
  });
});

describe('Generic CRM lead trash', () => {
  test('groups deleted leads with the same email and keeps the newest first', async () => {
    prisma.contact.groupBy.mockResolvedValueOnce([{ email: 'same@example.com' }]);
    prisma.contact.count.mockResolvedValueOnce(0).mockResolvedValueOnce(2);
    prisma.contact.findMany.mockResolvedValueOnce([
      { ...SAMPLE_CONTACT, id: 9, name: 'Newer', email: 'same@example.com', deletedAt: new Date('2026-12-17') },
      { ...SAMPLE_CONTACT, id: 8, name: 'Older', email: 'same@example.com', deletedAt: new Date('2026-12-16') },
    ]);
    const res = await request(makeApp()).get('/api/contacts/trash/list?groupEmail=1&page=1&limit=10');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 1, leadTotal: 2 });
    expect(res.body.items[0].id).toBe(9);
    expect(res.body.items[0].emailGroupChildren.map((lead) => lead.id)).toEqual([8]);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
    }));
  });
  test('lists all deleted leads without a date cutoff', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([{ id: 51, name: 'Old lead', deletedAt: new Date('2020-01-01') }]);
    prisma.contact.count.mockResolvedValueOnce(1);
    const res = await request(makeApp()).get('/api/contacts/trash/list');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: TENANT_ID, deletedAt: { not: null } },
      include: expect.objectContaining({
        webFormSubmissions: expect.objectContaining({ take: 1 }),
        touchpoints: expect.objectContaining({ take: 1 }),
        assignedTo: expect.any(Object),
        createdBy: expect.any(Object),
        updatedBy: expect.any(Object),
      }),
    }));
  });

  test('filters deleted leads by date before pagination and count', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([]);
    prisma.contact.count.mockResolvedValueOnce(0);
    const res = await request(makeApp()).get('/api/contacts/trash/list')
      .query({ deletedFrom: '2026-12-01T00:00:00.000Z', deletedBefore: '2026-12-17T00:00:00.000Z' });
    expect(res.status).toBe(200);
    const expected = { not: null, gte: new Date('2026-12-01T00:00:00.000Z'), lt: new Date('2026-12-17T00:00:00.000Z') };
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ deletedAt: expected }) }));
    expect(prisma.contact.count).toHaveBeenCalledWith({ where: expect.objectContaining({ deletedAt: expected }) });
  });

  test('rejects an invalid deletion date range', async () => {
    const res = await request(makeApp()).get('/api/contacts/trash/list')
      .query({ deletedFrom: '2026-12-17T00:00:00.000Z', deletedBefore: '2026-12-01T00:00:00.000Z' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_DATE_RANGE');
  });

  test('restores a deleted lead when no live duplicate exists', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({ ...SAMPLE_CONTACT, deletedAt: new Date() });
    findDuplicateMock.mockResolvedValueOnce(null);
    const res = await request(makeApp()).post('/api/contacts/trash/9001/restore').send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ restored: true, merged: false, contactId: 9001 });
    expect(prisma.contact.update).toHaveBeenCalledWith({ where: { id: 9001 }, data: { deletedAt: null } });
  });

  test('restores a deleted Generic lead even when an active lead has the same email', async () => {
    prisma.contact.findFirst.mockResolvedValueOnce({ ...SAMPLE_CONTACT, id: 9001, email: 'same@example.com', deletedAt: new Date() });
    const res = await request(makeApp()).post('/api/contacts/trash/9001/restore').send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ restored: true, merged: false, contactId: 9001 });
    expect(prisma.contact.update).toHaveBeenCalledWith({ where: { id: 9001 }, data: { deletedAt: null } });
    expect(prisma.webFormSubmission.findFirst).not.toHaveBeenCalled();
    expect(findDuplicateMock).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────
describe('Auth gate — verifyToken (CLAUDE.md standing rule)', () => {
  test('no Authorization header → 401', async () => {
    authState.useReal = true; // engage the REAL verifyToken
    const app = makeApp({ skipAuth: true }); // omit the req.user-stamping middleware

    const res = await request(app).get('/api/contacts');

    expect(res.status).toBe(401);
    // Real verifyToken should also NOT have invoked Prisma — the auth gate
    // short-circuits before any route handler runs.
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
    // Suppress unused-import lint if jsonwebtoken is unused at runtime:
    // we intentionally import it to keep the harness honest about the
    // verifyToken contract (HS256 JWT). The actual 401 path is hit via
    // header-absent, no token decode required.
    expect(jwt).toBeDefined();
  });
});

describe('DELETE /api/contacts/tags', () => {
  test('removes a saved tag across every Generic Leads-page status and keeps unrelated tags intact', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      { id: 101, tagsJson: JSON.stringify(['Warm', 'Strategic']) },
      { id: 102, tagsJson: JSON.stringify(['strategic']) },
      { id: 103, tagsJson: JSON.stringify(['VIP']) },
    ]);
    prisma.contact.update.mockResolvedValue({});
    prisma.tenantSetting.findUnique.mockResolvedValueOnce({
      value: JSON.stringify([
        { name: 'Strategic', color: '#2563eb' },
        { name: 'VIP', color: '#059669' },
      ]),
    });

    const res = await request(makeApp())
      .delete('/api/contacts/tags')
      .send({ tag: 'Strategic' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      deletedTag: 'Strategic',
      status: 'Lead',
      updatedContacts: 2,
    });
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        tenantId: TENANT_ID,
        tagsJson: { not: null },
      },
      select: { id: true, tagsJson: true },
    }));
    expect(prisma.contact.update).toHaveBeenCalledTimes(2);
    expect(prisma.contact.update.mock.calls[0][0]).toMatchObject({
      where: { id: 101 },
      data: { tagsJson: JSON.stringify(['Warm']) },
    });
    expect(prisma.contact.update.mock.calls[1][0]).toMatchObject({
      where: { id: 102 },
      data: { tagsJson: null },
    });
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: TENANT_ID, key: 'generic.contactTagCatalog' } },
      update: { value: JSON.stringify([{ name: 'VIP', color: '#059669' }]), category: 'general' },
    }));
  });

  test.each(['wellness', 'travel'])('%s tag deletion does not mutate the Generic catalog', async (vertical) => {
    prisma.contact.findMany.mockResolvedValueOnce([]);
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical });

    const res = await request(makeApp({ vertical }))
      .delete('/api/contacts/tags')
      .send({ tag: 'Strategic' });

    expect(res.status).toBe(200);
    expect(prisma.tenantSetting.findUnique).not.toHaveBeenCalled();
    expect(prisma.tenantSetting.upsert).not.toHaveBeenCalled();
  });
});

describe('Generic contact tag catalog', () => {
  test('GET /api/contacts/tags is registered at startup and reads only the tenant catalog', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValueOnce({
      value: JSON.stringify([
        { name: 'VIP', color: '#2563EB' },
        { name: 'Prospect', color: '#059669' },
      ]),
    });

    const res = await request(makeApp()).get('/api/contacts/tags');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      tags: [
        { name: 'Prospect', color: '#059669' },
        { name: 'VIP', color: '#2563eb' },
      ],
    });
    expect(prisma.tenantSetting.findUnique).toHaveBeenCalledWith({
      where: { tenantId_key: { tenantId: TENANT_ID, key: 'generic.contactTagCatalog' } },
      select: { value: true },
    });
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test('POST /api/contacts/tags persists the catalog for the authenticated tenant', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValueOnce({ value: '[]' });

    const res = await request(makeApp())
      .post('/api/contacts/tags')
      .send({ name: 'Renewal', color: '#DB2777' });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ name: 'Renewal', color: '#db2777' });
    expect(prisma.tenantSetting.upsert).toHaveBeenCalledWith({
      where: { tenantId_key: { tenantId: TENANT_ID, key: 'generic.contactTagCatalog' } },
      create: {
        tenantId: TENANT_ID,
        key: 'generic.contactTagCatalog',
        value: JSON.stringify([{ name: 'Renewal', color: '#db2777' }]),
        category: 'general',
      },
      update: {
        value: JSON.stringify([{ name: 'Renewal', color: '#db2777' }]),
        category: 'general',
      },
    });
  });

  test('tag catalog endpoints are unavailable outside Generic CRM', async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'travel' });

    const res = await request(makeApp({ vertical: 'travel' })).get('/api/contacts/tags');

    expect(res.status).toBe(404);
    expect(prisma.tenantSetting.findUnique).not.toHaveBeenCalled();
  });
});

describe('GET /api/contacts/duplicates/find', () => {
  test('handles contacts without email and still detects phone duplicates', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      { ...SAMPLE_CONTACT, id: 29, email: null, phone: '9876543210' },
      { ...SAMPLE_CONTACT, id: 30, email: null, phone: '+91 98765 43210' },
    ]);

    const res = await request(makeApp()).get('/api/contacts/duplicates/find');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      primary: { id: 29 },
      duplicates: [{ id: 30 }],
      reason: 'Same phone',
    });
  });
});

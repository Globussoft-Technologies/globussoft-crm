// @ts-check
/**
 * Unit tests for backend/routes/csv_io.js — generic CSV import/export contract.
 *
 * What's pinned
 * -------------
 * Seven endpoints mounted at /api/csv covering four resource families:
 *
 *   GET  /services/export.csv          ADMIN | MANAGER
 *   POST /services/import.csv          ADMIN | MANAGER (upsert by name)
 *   GET  /products/export.csv          ADMIN | MANAGER
 *   POST /products/import.csv          ADMIN | MANAGER (upsert by sku || name)
 *   GET  /membership-plans/export.csv  ADMIN | MANAGER
 *   POST /membership-plans/import.csv  ADMIN | MANAGER (upsert by name)
 *   GET  /bookings/export.csv          ADMIN | MANAGER (read-only export)
 *
 * Contract surfaces this file pins:
 *   - Happy export: 200, text/csv, Content-Disposition attachment with the
 *     resource-specific filename, body is BOM-prefixed (0xEF 0xBB 0xBF) CSV
 *     with the expected header row + serialised data row.
 *   - Tenant scoping: findMany / findFirst calls always carry tenantId from
 *     req.user.tenantId — never a body-supplied value.
 *   - Happy import: new-row inserts vs. existing-name upserts; idempotency
 *     key behaviour returns { imported, updated, skipped, errors }.
 *   - Per-row error reporting: bad fields (missing name, invalid price, bad
 *     entitlements JSON) surface in errors[] with rowNumber 2-based offset.
 *   - The request itself still returns 200 — per-row failures are NOT 4xx.
 *   - Validation: empty CSV → 400 EMPTY_CSV; no body → 400 NO_CSV; too many
 *     rows → 413 TOO_MANY_ROWS.
 *   - Products: sku collision across tenants is rejected per-row.
 *   - errorReport=csv query flag flips the response to a CSV body when there
 *     are errors (Content-Disposition: attachment).
 *
 * Pattern reference
 * -----------------
 * Mirrors backend/test/routes/billing.test.js (auth-middleware monkey-patch
 * to bypass verifyToken/verifyRole + inject req.user via express middleware)
 * and backend/test/routes/travel-csv-io.test.js (bufferParser for binary
 * CSV bodies, BOM byte assertion). Prisma singleton is patched BEFORE the
 * router is required so findFirst/create/update probes land on the stubs.
 * Audit-log create is mocked pass-through; the audit helper contract
 * is covered by backend/test/lib/audit.test.js.
 *
 * Not covered here (intentional, out of scope for ≥10 cases):
 *   - Multipart/form-data upload path (multer's req.file branch). The
 *     text/csv body path is tested; the multipart path is the same
 *     readUploadedCsv() helper with a different upstream.
 *   - The audit-log writeAudit details payload — covered by backend/test/lib/audit.test.js.
 *   - Booking export (read-only, structurally identical to services export
 *     which IS tested; not enough delta to justify a sibling test).
 */
import { describe, test, expect, beforeEach, vi } from 'vitest';

import prisma from '../../lib/prisma.js';
import { createRequire } from 'node:module';
const requireCJS = createRequire(import.meta.url);
const { toXlsxBuffer } = requireCJS('../../lib/csvIO');
const XLSX = requireCJS('xlsx');
const hardDeleteContactMock = vi.fn().mockResolvedValue(1);
const contactHardDeletePath = requireCJS.resolve('../../lib/contactHardDelete.js');
const Module = requireCJS('node:module');
Module._cache[contactHardDeletePath] = {
  id: contactHardDeletePath,
  filename: contactHardDeletePath,
  loaded: true,
  exports: { hardDeleteContact: hardDeleteContactMock },
};

// Patch auth middleware BEFORE the router is required. The route's
// destructured `verifyToken` / `verifyRole` references capture whatever
// `authMw.{verifyToken,verifyRole}` points to at module-load. RBAC denial
// is tested by overriding verifyRole at app-build time per-test.
const authMw = requireCJS('../../middleware/auth');
authMw.verifyToken = (req, _res, next) => {
  // Allow per-app override; default to ADMIN tenant 1.
  if (!req.user) req.user = { userId: 7, tenantId: 1, role: 'ADMIN' };
  next();
};
authMw.verifyRole = (roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ error: 'RBAC_DENIED', code: 'RBAC_DENIED' });
  }
  next();
};

// Prisma singleton patching — replace lazy delegates with vi.fn() stubs.
prisma.contact = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  upsert: vi.fn(),
};
prisma.callLog = {
  findMany: vi.fn(),
  groupBy: vi.fn(),
};
prisma.activity = {
  findFirst: vi.fn(),
  create: vi.fn(),
};
prisma.service = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
};
prisma.product = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
};
prisma.membershipPlan = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
};
prisma.booking = {
  findMany: vi.fn(),
};
prisma.plotBooking = {
  findMany: vi.fn(),
};
prisma.plotSite = {
  findMany: vi.fn(),
};
prisma.leadCustomFieldDefinition = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
};
prisma.leadCustomFieldValue = {
  findMany: vi.fn(),
  upsert: vi.fn(),
};
prisma.touchpoint = {
  create: vi.fn(),
};
prisma.webForm = {
  findFirst: vi.fn(),
};
prisma.webFormSubmission = {
  create: vi.fn(),
};
prisma.genericImportHistory = {
  findMany: vi.fn(),
  findFirst: vi.fn(),
  create: vi.fn(),
};
prisma.user = prisma.user || {};
prisma.user.findFirst = vi.fn();
prisma.user.findMany = vi.fn();
prisma.tenantSetting = {
  findUnique: vi.fn(),
};
prisma.auditLog = {
  ...(prisma.auditLog || {}),
  findFirst: vi.fn().mockResolvedValue(null),
  create: vi.fn().mockResolvedValue({ id: 1 }),
};

import express from 'express';
import request from 'supertest';
const csvIoRouter = requireCJS('../../routes/csv_io');

function makeApp({ tenantId = 1, userId = 7, role = 'ADMIN', vertical = 'generic' } = {}) {
  const app = express();
  // JSON body parser is mounted for completeness. The route mounts its
  // own express.text({ type: ['text/csv','text/plain'] }) parser internally
  // so text/csv bodies are read by readUploadedCsv() correctly.
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId, tenantId, role, vertical };
    next();
  });
  app.use('/api/csv', csvIoRouter);
  return app;
}

// CSV downloads are text/csv but the BOM prefix + CRLF endings can be
// mangled by supertest's default string coercion. Parsing as Buffer lets
// us assert the BOM byte sequence (EF BB BF) is present.
function bufferParser(r, cb) {
  const chunks = [];
  r.on('data', (c) => chunks.push(typeof c === 'string' ? Buffer.from(c) : c));
  r.on('end', () => cb(null, Buffer.concat(chunks)));
}

beforeEach(() => {
  prisma.contact.findMany.mockReset().mockResolvedValue([]);
  prisma.contact.findFirst.mockReset();
  prisma.contact.create.mockReset();
  prisma.contact.update.mockReset();
  prisma.contact.upsert.mockReset();
  prisma.callLog.findMany.mockReset().mockResolvedValue([]);
  prisma.callLog.groupBy.mockReset().mockResolvedValue([]);
  prisma.activity.findFirst.mockReset().mockResolvedValue(null);
  prisma.activity.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.service.findMany.mockReset();
  prisma.service.findFirst.mockReset();
  prisma.service.create.mockReset();
  prisma.service.update.mockReset();
  prisma.product.findMany.mockReset();
  prisma.product.findFirst.mockReset();
  prisma.product.create.mockReset();
  prisma.product.update.mockReset();
  prisma.membershipPlan.findMany.mockReset();
  prisma.membershipPlan.findFirst.mockReset();
  prisma.membershipPlan.create.mockReset();
  prisma.membershipPlan.update.mockReset();
  prisma.booking.findMany.mockReset();
  prisma.plotBooking.findMany.mockReset().mockResolvedValue([]);
  prisma.plotSite.findMany.mockReset().mockResolvedValue([]);
  prisma.leadCustomFieldDefinition.findMany.mockReset().mockResolvedValue([]);
  prisma.leadCustomFieldDefinition.findFirst.mockReset().mockResolvedValue(null);
  prisma.leadCustomFieldDefinition.create.mockReset().mockImplementation(async ({ data }) => ({ id: 99, ...data }));
  prisma.leadCustomFieldValue.findMany.mockReset().mockResolvedValue([]);
  prisma.leadCustomFieldValue.upsert.mockReset();
  prisma.touchpoint.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.webForm.findFirst.mockReset().mockResolvedValue(null);
  prisma.webFormSubmission.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.genericImportHistory.findMany.mockReset().mockResolvedValue([]);
  prisma.genericImportHistory.findFirst.mockReset().mockResolvedValue(null);
  prisma.genericImportHistory.create.mockReset().mockResolvedValue({ id: 1 });
  prisma.user.findFirst.mockReset();
  prisma.user.findMany.mockReset().mockResolvedValue([]);
  prisma.tenantSetting.findUnique.mockReset().mockResolvedValue(null);
  prisma.auditLog.findFirst.mockReset().mockResolvedValue(null);
  prisma.auditLog.create.mockReset().mockResolvedValue({ id: 1 });
  hardDeleteContactMock.mockReset().mockResolvedValue(1);
});

// Contacts export

describe('GET /api/csv/contacts/import-history', () => {
  test('returns only the authenticated Generic tenant history in deterministic order', async () => {
    prisma.genericImportHistory.findMany.mockResolvedValue([
      {
        id: 12,
        tenantId: 1,
        fileName: 'contacts.xlsx',
        inserted: 2,
        updated: 1,
        skipped: 0,
        errors: 0,
        contacts: [],
        completedAt: new Date('2026-09-22T08:00:00.000Z'),
      },
    ]);

    const res = await request(makeApp()).get('/api/csv/contacts/import-history');

    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ id: 12, tenantId: 1, status: 'Completed' });
    expect(prisma.genericImportHistory.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1 },
      orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
      take: 20,
      select: {
        id: true,
        tenantId: true,
        fileName: true,
        inserted: true,
        updated: true,
        skipped: true,
        errors: true,
        columns: true,
        contacts: true,
        errorRows: true,
        completedAt: true,
      },
    });
  });

  test('does not expose Generic import history to another CRM vertical', async () => {
    const res = await request(makeApp({ vertical: 'wellness' }))
      .get('/api/csv/contacts/import-history');

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('IMPORT_HISTORY_NOT_AVAILABLE');
    expect(prisma.genericImportHistory.findMany).not.toHaveBeenCalled();
  });

  test('falls back when the deployed database has not added the optional columns column yet', async () => {
    prisma.genericImportHistory.findMany
      .mockRejectedValueOnce(new Error('The column `globussoft_crm.GenericImportHistory.columns` does not exist in the current database.'))
      .mockResolvedValueOnce([{ id: 13, tenantId: 1, fileName: 'legacy.csv', errors: 0, contacts: [], errorRows: [] }]);

    const res = await request(makeApp()).get('/api/csv/contacts/import-history');

    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ id: 13, status: 'Completed' });
    expect(prisma.genericImportHistory.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.genericImportHistory.findMany.mock.calls[1][0].select).not.toHaveProperty('columns');
  });
});

describe('GET /api/csv/contacts/import-history/:id/report?format=json&scope=leads', () => {
  test('returns original columns with deleted and exact-duplicate lead states for Generic CRM', async () => {
    prisma.genericImportHistory.findFirst.mockResolvedValue({
      fileName: 'leads.csv',
      errors: 0,
      columns: ['name', 'email', 'department'],
      contacts: [
        { id: 101, action: 'created', importData: { name: 'Asha Patel', email: 'asha@example.com', department: 'Sales' } },
        { id: 102, action: 'updated', importData: { name: 'Arjun Mehta', email: 'arjun@example.com', department: 'Support' } },
        { id: 103, action: 'created', importData: { name: 'Asha Patel', email: 'asha@example.com', department: 'Sales' } },
        { id: 104, action: 'created', importData: { name: 'Priya Sharma', email: 'priya@example.com', department: 'Finance' } },
      ],
      errorRows: [],
    });
    prisma.contact.findMany.mockResolvedValue([
      { id: 101, deletedAt: null, createdAt: new Date('2026-03-04T23:59:05.000Z'), updatedAt: new Date('2026-12-15T07:28:00.000Z') },
      { id: 102, deletedAt: null },
      { id: 103, deletedAt: null },
    ]);

    const res = await request(makeApp())
      .get('/api/csv/contacts/import-history/7/report?format=json&scope=leads');

    expect(res.status).toBe(200);
    expect(res.body.columns).toEqual(['name', 'email', 'department']);
    expect(res.body.rows).toMatchObject([
      { values: { name: 'Asha Patel', email: 'asha@example.com', department: 'Sales' }, leadState: 'active', duplicate: true },
      { values: { name: 'Arjun Mehta', email: 'arjun@example.com', department: 'Support' }, leadState: 'active', duplicate: true },
      { values: { name: 'Asha Patel', email: 'asha@example.com', department: 'Sales' }, leadState: 'active', duplicate: true },
      { values: { name: 'Priya Sharma', email: 'priya@example.com', department: 'Finance' }, leadState: 'unavailable', duplicate: false },
    ]);
    expect(res.body.rows[0]).toMatchObject({
      currentCreatedAt: '2026-03-04T23:59:05.000Z',
      currentUpdatedAt: '2026-12-15T07:28:00.000Z',
    });
    expect(prisma.contact.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, id: { in: [101, 102, 103, 104] } },
      select: { id: true, deletedAt: true, createdAt: true, updatedAt: true },
    });
  });

  test('derives columns and returns every lead from legacy history without action metadata', async () => {
    prisma.genericImportHistory.findFirst.mockResolvedValue({
      fileName: 'legacy-leads.csv',
      errors: 0,
      contacts: [
        { id: 201, name: 'Asha Patel', email: 'asha@example.com', department: 'Sales' },
        { id: 202, name: 'Asha Patel', email: 'asha@example.com', department: 'Sales' },
        { id: 203, name: 'Priya Sharma', email: 'priya@example.com', department: 'Finance' },
      ],
      errorRows: [],
    });
    prisma.contact.findMany.mockResolvedValue([
      { id: 201, deletedAt: null },
      { id: 202, deletedAt: null },
    ]);

    const res = await request(makeApp())
      .get('/api/csv/contacts/import-history/8/report?format=json&scope=leads');

    expect(res.status).toBe(200);
    expect(res.body.columns).toEqual(['id', 'name', 'email', 'department']);
    expect(res.body.rows).toHaveLength(3);
    expect(res.body.rows[0]).toMatchObject({ leadState: 'active', duplicate: true });
    expect(res.body.rows[1]).toMatchObject({ leadState: 'active', duplicate: true });
    expect(res.body.rows[2]).toMatchObject({ leadState: 'unavailable', duplicate: false });
  });

  test('exports legacy Generic CRM history rows to a populated XLSX workbook', async () => {
    prisma.genericImportHistory.findFirst.mockResolvedValue({
      fileName: 'legacy-leads.csv',
      errors: 0,
      columns: ['id', 'name', 'email', 'Created at'],
      contacts: [
        { id: 301, name: 'Asha Patel', email: 'asha@example.com', 'Created at': '2026-03-04 23:59:05 UTC' },
        { id: 302, name: 'Arjun Mehta', email: 'arjun@example.com', 'Created at': '2026-03-04 23:59:05 UTC' },
      ],
      errorRows: [],
    });

    const res = await request(makeApp())
      .get('/api/csv/contacts/import-history/9/report?format=xlsx&scope=successful')
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const workbook = XLSX.read(res.body, { type: 'buffer' });
    const sheet = workbook.Sheets['Created and updated'];
    expect(XLSX.utils.sheet_to_json(sheet, { header: 1 })).toEqual([
      ['id', 'name', 'email', 'Created at'],
      [301, 'Asha Patel', 'asha@example.com', '05 Mar 2026, 5:29 AM'],
      [302, 'Arjun Mehta', 'arjun@example.com', '05 Mar 2026, 5:29 AM'],
    ]);

    const csv = await request(makeApp()).get('/api/csv/contacts/import-history/9/report?format=csv&scope=successful');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('id,name,email,Created at');
    expect(csv.text).toContain('05 Mar 2026, 5:29 AM');
    expect(csv.text).not.toContain('action,');
  });
});

describe('GET /api/csv/contacts/export.csv', () => {
  test('generic export includes assigned plot name and plot number in Plot Assign', async () => {
    prisma.contact.findMany.mockResolvedValue([
      {
        id: 10,
        name: 'Assigned Lead',
        email: 'assigned@example.com',
        createdAt: new Date('2026-07-23T08:00:00.000Z'),
      },
    ]);
    prisma.plotBooking.findMany.mockResolvedValue([
      {
        contactId: 10,
        plotSiteId: 20,
      },
    ]);
    prisma.plotSite.findMany.mockResolvedValue([
      { id: 20, name: 'area2', plotNumber: '7855' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/export.csv')
      .send({
        leadIds: [10],
        columns: [{ key: 'plotAssign', label: 'Plot Assign' }],
      })
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.body.toString('utf8')).toContain('Plot Assign');
    expect(res.body.toString('utf8')).toContain('area2 (Plot 7855)');
  });

  test('generic ADMIN exports tenant-scoped contacts via the generic CSV route', async () => {
    prisma.contact.findMany.mockResolvedValue([
      {
        id: 10,
        name: 'Rajesh Sharma',
        email: 'rajesh@example.com',
        phone: '+919876543210',
        company: 'NovaCrest Technologies',
        title: 'Owner',
        status: 'Lead',
        source: 'website',
        createdAt: new Date('2026-07-23T08:00:00.000Z'),
      },
    ]);

    const res = await request(makeApp())
      .get('/api/csv/contacts/export.csv')
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/leads-export-\d{4}-\d{2}-\d{2}\.csv/);
    const body = res.body.toString('utf8');
    expect(body).toMatch(/id,name,email,phone,company,title,status,source,createdAt/);
    expect(body).toMatch(/Rajesh Sharma/);
    expect(body).toMatch(/NovaCrest Technologies/);
    expect(body).toContain(',Owner,New,website,');
    expect(body).toContain('23 Jul 2026, 8:00 AM');
    expect(prisma.contact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: 1, deletedAt: null }),
        orderBy: { id: 'desc' },
      }),
    );
  });

  test('generic CSV export uses the status labels shown in the Leads table', async () => {
    prisma.contact.findMany.mockResolvedValue(
      ['Lead', 'Prospect', 'Customer', 'Junk', 'Unqualified'].map((status, index) => ({
        id: index + 1, name: `Contact ${index}`, status,
      })),
    );

    const res = await request(makeApp()).get('/api/csv/contacts/export.csv').buffer(true).parse(bufferParser);
    const body = res.body.toString('utf8');
    expect(body).toContain(',New,');
    expect(body).toContain(',Contacted,');
    expect(body).toContain(',Won,');
    expect(body).toContain(',Unqualified,');
    expect(body).not.toContain(',Prospect,');
    expect(body).not.toContain(',Customer,');
  });

  test('exports only the submitted lead IDs and selected tenant custom columns', async () => {
    prisma.contact.findMany.mockResolvedValue([
      {
        id: 12,
        name: 'Selected Lead',
        email: 'selected@example.com',
        status: 'Lead',
        createdAt: new Date('2026-07-23T08:00:00.000Z'),
      },
    ]);
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 9, fieldKey: 'referral_source', label: 'Referral Source', fieldType: 'text' },
    ]);
    prisma.leadCustomFieldValue.findMany.mockResolvedValue([
      { contactId: 12, fieldId: 9, valueText: 'Trade show' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/export.csv?format=csv')
      .send({
        leadIds: [12],
        columns: [
          { key: 'name', label: 'Name' },
          { key: 'cf_referral_source', label: 'Referral Source' },
        ],
      })
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.body.toString('utf8')).toContain('Name,Referral Source');
    expect(res.body.toString('utf8')).toContain('Selected Lead,Trade show');
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, deletedAt: null, id: { in: [12] } },
    }));
    expect(prisma.leadCustomFieldDefinition.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, fieldKey: { in: ['referral_source'] } },
    });
    expect(prisma.leadCustomFieldValue.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, contactId: { in: [12] }, fieldId: { in: [9] } },
    });
  });

  test('writes selected built-in and custom values into XLSX cells', async () => {
    prisma.contact.findMany.mockResolvedValue([
      { id: 12, name: 'Selected Lead', email: 'selected@example.com', createdAt: new Date('2026-07-23T08:00:00.000Z') },
    ]);
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 9, fieldKey: 'referral_source', label: 'Referral Source', fieldType: 'text' },
    ]);
    prisma.leadCustomFieldValue.findMany.mockResolvedValue([
      { contactId: 12, fieldId: 9, valueText: 'Trade show' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/export.csv?format=xlsx')
      .send({
        leadIds: [12],
        columns: [
          { key: 'name', label: 'Name' },
          { key: 'email', label: 'Email' },
          { key: 'cf_referral_source', label: 'Referral Source' },
        ],
      })
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    const workbook = XLSX.read(res.body, { type: 'buffer' });
    expect(XLSX.utils.sheet_to_json(workbook.Sheets['Contacts Export'], { header: 1 })).toEqual([
      ['Name', 'Email', 'Referral Source'],
      ['Selected Lead', 'selected@example.com', 'Trade show'],
    ]);
  });

  test('rejects malformed lead ID export scopes', async () => {
    const res = await request(makeApp())
      .post('/api/csv/contacts/export.csv')
      .send({ leadIds: ['not-an-id'], columns: [{ key: 'name', label: 'Name' }] });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_EXPORT_LEAD_IDS');
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test('does not export a custom column that is not defined for the tenant', async () => {
    const res = await request(makeApp())
      .post('/api/csv/contacts/export.csv')
      .send({
        leadIds: [12],
        columns: [{ key: 'cf_other_tenant_field', label: 'Other tenant field' }],
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_EXPORT_COLUMNS');
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

  test('includes Callified call counts and the latest score when those columns are selected', async () => {
    prisma.contact.findMany.mockResolvedValue([
      { id: 12, name: 'Selected Lead', createdAt: new Date('2026-07-23T08:00:00.000Z') },
    ]);
    prisma.callLog.groupBy.mockResolvedValue([
      { contactId: 12, _count: { contactId: 3 } },
    ]);
    prisma.callLog.findMany.mockResolvedValue([
      { contactId: 12, notes: JSON.stringify({ reviews: [{ quality_score: 5 }] }) },
      { contactId: 12, notes: JSON.stringify({ reviews: [{ quality_score: 2 }] }) },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/export.csv')
      .send({
        leadIds: [12],
        columns: [
          { key: 'callifiedAi', label: 'Callified AI call' },
          { key: 'callifiedScore', label: 'Callified Score' },
        ],
      })
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.body.toString('utf8')).toContain('Callified AI call,Callified Score');
    expect(res.body.toString('utf8')).toContain('3,5');
    expect(prisma.callLog.groupBy).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, contactId: { in: [12] }, provider: 'callified' },
    }));
  });

  test('generic USER is still rejected by the standard ADMIN/MANAGER CSV gate', async () => {
    const res = await request(makeApp({ role: 'USER' })).get('/api/csv/contacts/export.csv');
    expect(res.status).toBe(403);
    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });

});

describe('GET /api/csv/contacts', () => {
  test('advertises every template header as optional for Generic CRM', async () => {
    const res = await request(makeApp()).get('/api/csv/contacts');

    expect(res.status).toBe(200);
    expect(res.body.optionalHeaders).toEqual([
      'name',
      'email',
      'phone',
      'company',
      'title',
      'status',
      'source',
    ]);
  });

  test('keeps email required for the shared Wellness contact importer', async () => {
    const res = await request(makeApp({ vertical: 'wellness' })).get('/api/csv/contacts');

    expect(res.status).toBe(200);
    expect(res.body.optionalHeaders).not.toContain('email');
    expect(res.body.optionalHeaders).toContain('phone');
  });
});

describe('GET /api/csv/contacts/export.csv?format=xlsx', () => {
  test('exports contacts as XLSX with spreadsheet content headers', async () => {
    prisma.contact.findMany.mockResolvedValue([
      {
        id: 10,
        name: 'Rajesh Sharma',
        email: 'rajesh@example.com',
        phone: '+919876543210',
        company: 'NovaCrest Technologies',
        title: 'Owner',
        status: 'Lead',
        source: 'website',
        createdAt: new Date('2026-07-23T08:00:00.000Z'),
      },
    ]);

    const res = await request(makeApp())
      .get('/api/csv/contacts/export.csv?format=xlsx')
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/spreadsheetml/);
    expect(res.headers['content-disposition']).toMatch(/leads-export-.*\.xlsx/);
    expect(res.body.slice(0, 2).toString('utf8')).toBe('PK');
    expect(prisma.contact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tenantId: 1, deletedAt: null }) }),
    );
  });
});

describe('GET /api/csv/contacts/template.csv?format=xlsx', () => {
  test('returns the XLSX template variant', async () => {
    const res = await request(makeApp())
      .get('/api/csv/contacts/template.csv?format=xlsx')
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/spreadsheetml/);
    expect(res.headers['content-disposition']).toMatch(/contacts-template\.xlsx/);
    expect(res.body.slice(0, 2).toString('utf8')).toBe('PK');
  });
});

describe('POST /api/csv/contacts/import.csv with XLSX', () => {
  test('rejects a Generic CRM mapping to the system-managed Actions field before importing', async () => {
    const file = Buffer.from('action,name\nupdated,Protected Lead\n');

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ action: 'action', name: 'name' }))
      .attach('file', file, { filename: 'protected-action.csv', contentType: 'text/csv' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'Actions is a system-managed CRM field and cannot be updated by import. Map this column to a differently named custom field.',
      code: 'PROTECTED_IMPORT_FIELD',
    });
    expect(prisma.leadCustomFieldDefinition.create).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  test('rejects ambiguous phone matches without updating or deleting either contact', async () => {
    prisma.contact.findMany.mockResolvedValue([{ id: 1, deletedAt: null }, { id: 2, deletedAt: new Date() }]);
    const res = await request(makeApp()).post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv').send('name,phone\nShared Number,+919876543210\n');
    expect(res.body).toMatchObject({ imported: 0, updated: 0, skipped: 1 });
    expect(res.body.errors[0]).toMatchObject({
      rowNumber: 2,
      field: 'phone',
      value: '+919876543210',
      reason: expect.stringMatching(/ambiguous phone/),
      data: { name: 'Shared Number', phone: '+919876543210' },
    });
    expect(prisma.genericImportHistory.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        errorRows: [expect.objectContaining({
          rowNumber: 2,
          field: 'phone',
          action: 'error',
          reason: expect.stringMatching(/ambiguous phone/),
          value: '+919876543210',
          data: { name: 'Shared Number', phone: '+919876543210' },
        })],
      }),
    }));
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(hardDeleteContactMock).not.toHaveBeenCalled();
  });
  test('updates a single tenant-scoped phone match', async () => {
    prisma.contact.findMany.mockResolvedValue([{ id: 103, deletedAt: null }]);
    prisma.contact.update.mockResolvedValue({ id: 103 });
    const res = await request(makeApp()).post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv').send('name,phone,department\nUpdated Name,+919876543210,Sales\n');
    expect(res.body).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
    expect(res.body.importedContacts[0]).toMatchObject({
      action: 'updated',
      reason: 'Existing contact matched and updated',
      department: 'Sales',
    });
    expect(prisma.contact.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 103 } }));
  });
  test('imports a lead with a name and phone but no email', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 103 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,phone\nPhone Only Lead,+919876543210\n');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(res.body.importedContacts[0]).toMatchObject({
      action: 'created',
      reason: 'New contact created',
    });
    expect(prisma.contact.findMany).toHaveBeenCalledWith({
      where: { phone: '+919876543210', tenantId: 1 },
      select: { id: true, deletedAt: true, updatedAt: true },
      orderBy: { id: 'asc' },
      take: 2,
    });
    expect(prisma.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Phone Only Lead',
          email: null,
          phone: '+919876543210',
          tenantId: 1,
        }),
      }),
    );
  });

  test('imports a Generic row without a name and derives a database-safe display name', async () => {
    prisma.contact.findMany.mockResolvedValue([]);
    prisma.contact.create.mockResolvedValue({ id: 104 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('phone\n+919876543210\n');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        name: 'Lead +919876543210',
        phone: '+919876543210',
        tenantId: 1,
      }),
    }));
  });

  test('combines first-name and last-name columns when Generic name is absent', async () => {
    prisma.contact.create.mockResolvedValue({ id: 105 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('First name,Last name,email\nAsha,Patel,asha@example.com\n');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ name: 'Asha Patel' }),
    }));
  });

  test('maps and persists Generic lead custom fields using cf_ field keys', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 99 });
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 12, fieldKey: 'industry', fieldType: 'text' },
    ]);

    const workbook = toXlsxBuffer(
      ['Customer Name', 'Customer Email', 'Industry'],
      [{ 'Customer Name': 'Mapped Lead', 'Customer Email': 'mapped@example.com', Industry: 'Technology' }],
      'Contacts Import',
    );

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({
        'Customer Name': 'name',
        'Customer Email': 'email',
        Industry: 'cf_industry',
      }))
      .attach('file', workbook, {
        filename: 'mapped-contacts.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0 });
    expect(prisma.leadCustomFieldDefinition.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1 },
    });
    expect(prisma.leadCustomFieldValue.upsert).toHaveBeenCalledWith({
      where: { contactId_fieldId: { contactId: 99, fieldId: 12 } },
      create: {
        contactId: 99,
        fieldId: 12,
        tenantId: 1,
        valueText: 'Technology',
        valueNumber: null,
        valueDate: null,
        valueBool: null,
      },
      update: {
        valueText: 'Technology',
        valueNumber: null,
        valueDate: null,
        valueBool: null,
      },
    });
    expect(prisma.genericImportHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: 1,
        fileName: 'mapped-contacts.xlsx',
        inserted: 1,
        updated: 0,
        skipped: 0,
        errors: 0,
      }),
    });
  });

  test('persists mapped native fields beyond the core contact columns', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 106 });
    const csv = 'Id,Email,WhatsApp,Medium,Tags,Score,Website,State\n'
      + 'LEAD-106,lead106@example.com,9999999999,Google,"warm,priority",88,example.com,IN-KA\n';
    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({
        Id: 'id', Email: 'email', WhatsApp: 'whatsappPhone', Medium: 'medium',
        Tags: 'tags', Score: 'aiScore', Website: 'website', State: 'stateCode',
      }))
      .attach('file', Buffer.from(csv), { filename: 'native-fields.csv', contentType: 'text/csv' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        whatsappPhone: '9999999999',
        medium: 'Google',
        tagsJson: JSON.stringify(['warm', 'priority']),
        aiScore: 88,
        website: 'example.com',
        stateCode: 'IN-KA',
      }),
    }));
    expect(prisma.contact.create.mock.calls[0][0].data).not.toHaveProperty('externalId');
    expect(prisma.leadCustomFieldValue.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ contactId: 106, valueText: 'LEAD-106' }),
    }));
  });

  test('turns Recent note and activity history columns into contact activities', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 107 });
    const csv = 'name,email,Recent note,Last activity type,Last activity date,Last contacted mode\n'
      + 'Activity Lead,activity@example.com,Called about pricing,Call,2026-03-09T07:45:05Z,Phone\n';
    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .attach('file', Buffer.from(csv), { filename: 'activity-fields.csv', contentType: 'text/csv' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ note: 'Called about pricing' }),
    }));
    expect(prisma.activity.create).toHaveBeenCalledTimes(2);
    expect(prisma.activity.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        contactId: 107,
        type: 'Note',
        description: 'Called about pricing',
        createdAt: expect.any(Date),
      }),
    }));
    expect(prisma.activity.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        contactId: 107,
        type: 'Call',
        description: expect.stringContaining('Last contacted mode: Phone'),
      }),
    }));
  });

  test('stores Generic Web Form attribution without creating a duplicate custom field', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 108 });
    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ name: 'name', 'Web Form': 'webForm' }))
      .field('mappingFieldTypes', JSON.stringify({ 'Web Form': 'text' }))
      .attach('file', Buffer.from('name,Web Form\nMapped Lead,Landing Page API\n'), {
        filename: 'fallback-field.csv',
        contentType: 'text/csv',
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.leadCustomFieldDefinition.create).not.toHaveBeenCalled();
    expect(prisma.touchpoint.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ contactId: 108, tenantId: 1 }),
    }));
    expect(prisma.webForm.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId: 1, name: 'Landing Page API' },
    }));
  });

  test('writes Generic screenshot attribution fields to native storage', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 109 });
    prisma.webForm.findFirst.mockResolvedValue({ id: 7 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({
        Name: 'name',
        Campaign: 'campaign',
        'Utm Source': 'utm_source',
        'Utm Medium': 'utm_medium',
        'Utm Campaign': 'utm_campaign',
        'Utm Id': 'utm_id',
        'Utm Term': 'utm_term',
        'Utm Content': 'utm_content',
        Fbp: 'fbp',
        Fbc: 'fbc',
        FormName: 'formName',
        WebForm: 'webForm',
        LastUpdated: 'lastUpdated',
        'Billing State Code': 'billingStateCode',
      }))
      .attach('file', Buffer.from([
        'Name,Campaign,Utm Source,Utm Medium,Utm Campaign,Utm Id,Utm Term,Utm Content,Fbp,Fbc,FormName,WebForm,LastUpdated,Billing State Code',
        'Mapped Lead,12,google,cpc,spring,utm-1,crm,hero,fbp-1,fbc-1,Lead Form,Lead Form,2026-11-01T00:00:00.000Z,IN-KA',
      ].join('\n')), {
        filename: 'generic-attribution.csv',
        contentType: 'text/csv',
      });

    expect(res.status).toBe(200);
    expect(prisma.leadCustomFieldDefinition.create).not.toHaveBeenCalled();
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        callifiedCampaignId: 12,
        billingStateCode: 'IN-KA',
        updatedAt: expect.any(Date),
        genericImportDataJson: expect.stringContaining('utm_source'),
      }),
    }));
    expect(prisma.touchpoint.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        source: 'google',
        medium: 'cpc',
        utmCampaign: 'spring',
        utmTerm: 'crm',
        utmContent: 'hero',
      }),
    }));
    expect(prisma.webFormSubmission.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ webFormId: 7, contactId: 109, tenantId: 1 }),
    }));
  });

  test('maps Generic lifecycle-stage labels to lifecycleStageKey instead of creating a custom field', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 100 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ name: 'name', 'Lifecycle stage': 'lifecycleStageKey' }))
      .attach('file', Buffer.from('name,Lifecycle stage\nAsha Patel,Lead\n'), {
        filename: 'contacts.csv',
        contentType: 'text/csv',
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        name: 'Asha Patel',
        status: 'Lead',
        lifecycleStageKey: 'new',
      }),
    }));
    expect(prisma.leadCustomFieldDefinition.findMany).toHaveBeenCalledWith({ where: { tenantId: 1 } });
  });

  test('stores Generic CRM New as Lead while preserving other spreadsheet statuses', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 101 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,status\nNew Lead,New\nQualified Lead,Qualified\nLost Lead,Lost\n');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 3, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create.mock.calls.map(([call]) => call.data.status)).toEqual([
      'Lead',
      'Qualified',
      'Lost',
    ]);
  });

  test.each(['csv', 'xlsx'])('blocks the entire Generic %s import for an unconfigured lead status before any writes', async (format) => {
    const headers = ['name', 'Status', 'Department'];
    const rows = [['Priya Sharma', 'New', 'Sales'], ['Arjun Patel', 'Awaiting review', 'Sales']];
    const file = format === 'xlsx' ? toXlsxBuffer(headers, rows)
      : Buffer.from([headers, ...rows].map((row) => row.join(',')).join('\n'));
    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ name: 'name', Status: 'status', Department: 'cf_department' }))
      .attach('file', file, { filename: `leads.${format}` });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'UNKNOWN_LEAD_STATUSES',
      error: expect.stringMatching(/Awaiting review.*manage your lead statuses first/),
    });
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(prisma.leadCustomFieldDefinition.create).not.toHaveBeenCalled();
    expect(prisma.genericImportHistory.create).not.toHaveBeenCalled();
  });

  test('allows a mapped custom status after it is configured for the importing tenant', async () => {
    const app = makeApp({ tenantId: 12 });
    const importFile = () => request(app).post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ name: 'name', Stage: 'status' }))
      .attach('file', Buffer.from('name,Stage\nPriya Sharma,Awaiting review\n'), { filename: 'leads.csv' });
    expect((await importFile()).status).toBe(400);
    prisma.tenantSetting.findUnique.mockImplementation(async ({ where }) => (
      where.tenantId_key.key === 'generic.leadStatusStages' && where.tenantId_key.tenantId === 12
        ? { value: JSON.stringify([{ id: 'review', title: 'Review', options: [{ id: 'review', label: 'Awaiting review', status: 'Awaiting review', negative: false }] }]) }
        : null
    ));
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 103 });
    const res = await importFile();
    expect(res.status).toBe(200);
    expect(res.body.imported).toBe(1);
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ tenantId: 12, status: 'Awaiting review' }),
    }));
  });

  test('does not accept a status configured only for another tenant', async () => {
    prisma.tenantSetting.findUnique.mockImplementation(async ({ where }) => (
      where.tenantId_key.key === 'generic.leadStatusStages' && where.tenantId_key.tenantId === 12
        ? { value: JSON.stringify([{ id: 'review', title: 'Review', options: [{ id: 'review', label: 'Awaiting review', status: 'Awaiting review', negative: false }] }]) }
        : null
    ));
    const res = await request(makeApp({ tenantId: 13 })).post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,status\nPriya Sharma,Awaiting review\n');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('UNKNOWN_LEAD_STATUSES');
    expect(prisma.tenantSetting.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { tenantId_key: { tenantId: 13, key: 'generic.leadStatusStages' } },
    }));
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.contact.update).not.toHaveBeenCalled();
    expect(prisma.genericImportHistory.create).not.toHaveBeenCalled();
  });

  test('reports each unknown status once regardless of capitalization and whitespace', async () => {
    const res = await request(makeApp()).post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,status\nPriya Sharma,Awaiting review\nArjun Patel, AWAITING REVIEW \nVikram Mehta,Needs approval\n');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: 'UNKNOWN_LEAD_STATUSES',
      error: 'Unknown lead status(es): AWAITING REVIEW, Needs approval. Please manage your lead statuses first, then import again.',
    });
    expect(prisma.contact.create).not.toHaveBeenCalled();
  });

  test('keeps blank statuses and legacy Generic status values importable', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 104 });
    const res = await request(makeApp()).post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,status\nPriya Sharma,\nArjun Patel,Lead\nVikram Mehta,Prospect\nAsha Patel,Customer\nRiya Sharma,Junk\n');
    expect(res.status).toBe(200);
    expect(res.body.imported).toBe(5);
  });

  test.each(['csv', 'xlsx'])('accepts configured custom status names with any capitalization in Generic %s imports', async (format) => {
    const stages = ['Lord', 'Not required', 'Bad'].map((label, index) => ({
      id: `custom-${index}`, title: label,
      options: [{ id: `custom-${index}`, label, status: `saved-${index}`, negative: false }],
    }));
    prisma.tenantSetting.findUnique.mockImplementation(async ({ where }) => (
      where.tenantId_key.key === 'generic.leadStatusStages' ? { value: JSON.stringify(stages) } : null
    ));
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 105 });
    const headers = ['name', 'Status'];
    const rows = ['Lord', 'lord', 'LORD', 'not required', 'NOT REQUIRED', 'bad', 'BAD']
      .map((status) => ['Priya Sharma', status]);
    const file = format === 'xlsx' ? toXlsxBuffer(headers, rows)
      : Buffer.from([headers, ...rows].map((row) => row.join(',')).join('\n'));
    const res = await request(makeApp()).post('/api/csv/contacts/import.csv')
      .attach('file', file, { filename: `leads.${format}` });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 7, skipped: 0, errors: [] });
  });

  test.each(['wellness', 'travel'])('keeps the existing contact status validation for %s imports', async (vertical) => {
    const res = await request(makeApp({ vertical })).post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,email,status\nPriya Sharma,priya@example.com,Awaiting review\n');
    expect(res.status).toBe(200);
    expect(res.body.errors[0].reason).toMatch(/invalid status/);
    expect(prisma.tenantSetting.findUnique).not.toHaveBeenCalled();
  });

  test('keeps a stale Status mapping independent from lifecycle stage', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 102 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ name: 'name', Status: 'lifecycleStageKey' }))
      .attach('file', Buffer.from('name,Status\nMapped Lead,New\n'), {
        filename: 'contacts.csv',
        contentType: 'text/csv',
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ name: 'Mapped Lead', status: 'Lead' }),
    }));
  });

  test('imports a workbook uploaded as .xlsx and normalizes phone_number values', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 99 });

    const workbook = toXlsxBuffer(
      ['name', 'email', 'phone_number', 'company', 'title', 'status', 'source'],
      [
        {
          name: 'Jane Doe',
          email: 'jane@example.com',
          phone_number: '9.1956E+11',
          company: 'Acme Health',
          title: 'Owner',
          status: 'Lead',
          source: 'website',
        },
      ],
      'Contacts Import',
    );

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .attach('file', workbook, {
        filename: 'contacts.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0 });
    expect(res.body.errors).toEqual([]);
    expect(prisma.contact.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Jane Doe',
          email: 'jane@example.com',
          phone: '919560000000',
          status: 'Lead',
          source: 'website',
          tenantId: 1,
        }),
      }),
    );
    expect(prisma.contact.update).not.toHaveBeenCalled();
  });

  test('re-importing the same external Id updates the existing Generic lead instead of duplicating it', async () => {
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
      { id: 15, fieldKey: 'id', fieldType: 'text' },
    ]);
    prisma.leadCustomFieldValue.findMany.mockResolvedValue([
      { contact: { id: 77, deletedAt: null } },
    ]);
    prisma.contact.update.mockResolvedValue({ id: 77 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({
        'External Id': 'id',
        'First name': 'first_name',
        Mobile: 'phone',
      }))
      .attach(
        'file',
        Buffer.from('External Id,First name,Mobile\nLEAD-1001,Asha,+919876543210\n'),
        { filename: 'repeat-leads.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 0, updated: 1, skipped: 0, errors: [] });
    expect(prisma.leadCustomFieldValue.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1, fieldId: 15, valueText: 'LEAD-1001' },
      select: { contact: { select: { id: true, deletedAt: true, updatedAt: true } } },
      orderBy: { id: 'asc' },
      take: 2,
    });
    expect(prisma.contact.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 77 },
      data: expect.objectContaining({ phone: '+919876543210' }),
    }));
    expect(prisma.contact.create).not.toHaveBeenCalled();
  });

  test.each(['blank first ID', 'unmatched first ID', 'same contact', 'conflicting contacts', 'ambiguous secondary ID'])(
    'checks every populated external identifier: %s', async (scenario) => {
      prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
        { id: 14, fieldKey: 'id', fieldType: 'number' },
        { id: 15, fieldKey: 'external_id', fieldType: 'text' },
      ]);
      prisma.leadCustomFieldValue.findMany.mockImplementation(async ({ where }) => {
        if (where.fieldId === 14) {
          return scenario === 'unmatched first ID' ? [] : [{ contact: { id: 77, deletedAt: null } }];
        }
        return scenario === 'ambiguous secondary ID'
          ? [{ contact: { id: 77, deletedAt: null } }, { contact: { id: 78, deletedAt: null } }]
          : [{ contact: { id: scenario === 'conflicting contacts' ? 78 : 77, deletedAt: null } }];
      });
      prisma.contact.update.mockResolvedValue({ id: 77 });
      const response = await request(makeApp())
        .post('/api/csv/contacts/import.csv')
        .field('mapping', JSON.stringify({ Id: 'id', 'External Id': 'external_id' }))
        .attach('file', Buffer.from(`Id,External Id\n${scenario === 'blank first ID' ? '' : '100'},LEAD-1001\n`),
          { filename: 'external-ids.csv', contentType: 'text/csv' });
      const ambiguous = ['conflicting contacts', 'ambiguous secondary ID'].includes(scenario);
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ imported: 0, updated: ambiguous ? 0 : 1, skipped: ambiguous ? 1 : 0 });
      expect(prisma.leadCustomFieldValue.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { tenantId: 1, fieldId: 15, valueText: 'LEAD-1001' },
      }));
      expect(prisma.contact.create).not.toHaveBeenCalled();
      if (ambiguous) {
        expect(response.body.errors[0].reason).toMatch(/ambiguous imported id/);
        expect(prisma.contact.update).not.toHaveBeenCalled();
        expect(prisma.leadCustomFieldValue.upsert).not.toHaveBeenCalled();
      } else {
        expect(prisma.contact.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 77 } }));
      }
    },
  );

  test('updates an existing email instead of hitting the tenant email unique constraint', async () => {
    prisma.contact.findFirst.mockResolvedValue({ id: 77 });
    prisma.contact.update.mockResolvedValue({ id: 77 });

    const workbook = toXlsxBuffer(
      ['name', 'email', 'phone_number', 'status'],
      [
        {
          name: 'Shashank bankar',
          email: 'shashankbankar23@gmail.com',
          phone_number: '+919535148570',
          status: 'Lead',
        },
      ],
      'Contacts Import',
    );

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .attach('file', workbook, {
        filename: 'test customer (2).xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
    expect(res.body.errors).toEqual([]);
    expect(prisma.contact.findFirst).toHaveBeenCalledWith({
      where: { email: 'shashankbankar23@gmail.com', tenantId: 1 },
      select: { id: true, deletedAt: true, updatedAt: true },
    });
    expect(prisma.contact.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 77 },
        data: expect.objectContaining({
            name: 'Shashank bankar',
            email: 'shashankbankar23@gmail.com',
            phone: '+919535148570',
          }),
      }),
    );
    expect(prisma.contact.create).not.toHaveBeenCalled();
  });

  test('preserves the source creation date for a new Generic lead', async () => {
    const sourceCreatedAt = new Date('2026-02-14T10:30:00.000Z');
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 109 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,email,createdAt\nHistorical Lead,historical@example.com,2026-02-14T10:30:00.000Z\n');

    expect(res.status).toBe(200);
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        createdAt: sourceCreatedAt,
        updatedAt: sourceCreatedAt,
      }),
    }));
  });

  test('maps Created By and Updated By to same-tenant CRM users', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 111 });
    prisma.user.findMany.mockImplementation(async ({ where, select }) => {
      if (select.name) {
        return [
          { id: 21, name: 'Creator User', email: 'creator@example.com' },
          { id: 22, name: 'Updater User', email: 'updater@example.com' },
        ];
      }
      const name = where.OR.find((candidate) => candidate.name)?.name;
      if (name === 'Creator User') return [{ id: 21 }];
      if (name === 'Updater User') return [{ id: 22 }];
      return [];
    });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({
        'Created By': 'createdById',
        'Updated By': 'updatedById',
      }))
      .attach(
        'file',
        Buffer.from('name,email,Created By,Updated By\nHistorical Owner,owner-history@example.com,Creator User,Updater User\n'),
        { filename: 'audit-owners.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.user.findMany).toHaveBeenNthCalledWith(1, {
      where: {
        tenantId: 1,
        OR: [{ email: 'Creator User' }, { name: 'Creator User' }],
      },
      select: { id: true },
    });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ createdById: 21, updatedById: 22 }),
    }));
  });

  test('matches imported audit users when spreadsheet names contain invisible whitespace', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 112 });
    prisma.user.findMany.mockImplementation(async ({ select }) => (
      select.name
        ? [{ id: 21, name: 'Sumit Ghosh', email: 'sumit@example.com' }]
        : [{ id: 21 }]
    ));

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({
        'Created By': 'createdById',
        'Updated By': 'updatedById',
      }))
      .attach(
        'file',
        Buffer.from('name,email,Created By,Updated By\nImported Lead,imported@example.com,Sumit\u00a0Ghosh,Sumit\u200b Ghosh\n'),
        { filename: 'audit-owner-whitespace.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ createdById: 21, updatedById: 21 }),
    }));
  });

  test('matches Created By and Updated By after normalizing stored and imported spacing and case', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 120 });
    prisma.user.findMany.mockResolvedValue([
      { id: 332, name: 'Sumit  Ghosh', email: 'sumit@example.com' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({
        'Created By': 'createdById',
        'Updated By': 'updatedById',
      }))
      .attach(
        'file',
        Buffer.from('name,email,Created By,Updated By\nAudit owner lead,audit-owner@example.com,SUMIT GHOSH,sumit   ghosh\n'),
        { filename: 'audit-owner-case-spacing.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ createdById: 332, updatedById: 332 }),
    }));
  });

  test('allows Generic CRM imports to retain an inactive assigned staff member', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 112 });
    prisma.user.findMany.mockResolvedValue([
      { id: 23, name: 'Tejeshwini S', email: 'tejeshwini@example.com' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ 'Sales owner': 'assignedTo' }))
      .attach(
        'file',
        Buffer.from('name,email,Sales owner\nInactive owner lead,inactive-owner@example.com,Tejeshwini S\n'),
        { filename: 'inactive-owner.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1 },
      select: { id: true, name: true, email: true },
    });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ assignedToId: 23 }),
    }));
  });

  test('matches a Sales Owner after collapsing repeated spaces in the imported name', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 113 });
    prisma.user.findMany.mockResolvedValue([
      { id: 332, name: 'Sumit Ghosh', email: 'sumit@example.com' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ 'Sales owner': 'assignedTo' }))
      .attach(
        'file',
        Buffer.from('name,email,Sales owner\nWhitespace owner lead,whitespace-owner@example.com,Sumit  Ghosh\n'),
        { filename: 'sales-owner-whitespace.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ assignedToId: 332 }),
    }));
  });

  test('matches a Sales Owner case-insensitively after normalizing both names', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 114 });
    prisma.user.findMany.mockResolvedValue([
      { id: 332, name: 'Sumit\u00a0\u00a0Ghosh', email: 'sumit@example.com' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ 'Sales owner': 'assignedTo' }))
      .attach(
        'file',
        Buffer.from('name,email,Sales owner\nCase owner lead,case-owner@example.com,SUMIT  GHOSH\n'),
        { filename: 'sales-owner-case.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ assignedToId: 332 }),
    }));
  });

  test('loads the normalized Sales Owner index once for multiple imported rows', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 115 });
    prisma.user.findMany.mockResolvedValue([
      { id: 332, name: 'Sumit Ghosh', email: 'sumit@example.com' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ 'Sales owner': 'assignedTo' }))
      .attach(
        'file',
        Buffer.from('name,email,Sales owner\nFirst lead,first-owner@example.com,SUMIT GHOSH\nSecond lead,second-owner@example.com,sumit  ghosh\n'),
        { filename: 'sales-owner-cache.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 2, updated: 0, skipped: 0, errors: [] });
    expect(prisma.user.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.user.findMany).toHaveBeenCalledWith({
      where: { tenantId: 1 },
      select: { id: true, name: true, email: true },
    });
  });

  test('rejects an ambiguous normalized Sales Owner instead of assigning an arbitrary user', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.user.findMany.mockResolvedValue([
      { id: 332, name: 'Sumit Ghosh', email: 'sumit.one@example.com' },
      { id: 333, name: 'SUMIT  GHOSH', email: 'sumit.two@example.com' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ 'Sales owner': 'assignedTo' }))
      .attach(
        'file',
        Buffer.from('name,email,Sales owner\nAmbiguous owner lead,ambiguous-owner@example.com,sumit ghosh\n'),
        { filename: 'sales-owner-ambiguous.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      imported: 0,
      updated: 0,
      skipped: 1,
      errors: [expect.objectContaining({
        field: 'assignedTo',
        reason: 'sales owner is ambiguous after normalizing spaces and letter case: sumit ghosh',
      })],
    });
    expect(prisma.contact.create).not.toHaveBeenCalled();
  });

  test.each([
    ['numeric ID', '332'],
    ['email address', 'SUMIT@EXAMPLE.COM'],
  ])('preserves Sales Owner matching by %s', async (_label, importedOwner) => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 116 });
    prisma.user.findMany.mockResolvedValue([
      { id: 332, name: 'Sumit Ghosh', email: 'sumit@example.com' },
    ]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ 'Sales owner': 'assignedTo' }))
      .attach(
        'file',
        Buffer.from(`name,email,Sales owner\nCompatible owner lead,compatible-owner@example.com,${importedOwner}\n`),
        { filename: 'sales-owner-compatible.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ assignedToId: 332 }),
    }));
  });

  test.each([
    ['digit-only name', '007', { id: 332, name: '007', email: 'agent007@example.com' }],
    ['email-like name', 'alias@example.com', { id: 332, name: 'alias@example.com', email: 'owner@example.com' }],
  ])('preserves Sales Owner matching for a %s', async (_label, importedOwner, staff) => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 117 });
    prisma.user.findMany.mockResolvedValue([staff]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ 'Sales owner': 'assignedTo' }))
      .attach(
        'file',
        Buffer.from(`name,email,Sales owner\nCross namespace lead,cross-namespace@example.com,${importedOwner}\n`),
        { filename: 'sales-owner-cross-namespace.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.contact.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ assignedToId: 332 }),
    }));
  });

  test('preserves the database collation match before normalized Sales Owner fallback', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 118 });
    prisma.user.findMany
      .mockResolvedValueOnce([{ id: 332 }])
      .mockResolvedValueOnce([{ id: 332, name: 'Jos\u00e9 Alvarez', email: 'jose@example.com' }]);

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ 'Sales owner': 'assignedTo' }))
      .attach(
        'file',
        Buffer.from('name,email,Sales owner\nCollation owner lead,collation-owner@example.com,Jose Alvarez\n'),
        { filename: 'sales-owner-collation.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(prisma.user.findMany).toHaveBeenNthCalledWith(1, {
      where: {
        tenantId: 1,
        OR: [{ email: 'Jose Alvarez' }, { name: 'Jose Alvarez' }],
      },
      select: { id: true },
    });
  });

  test('uses the same normalized Sales Owner value for collation lookup and row caching', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 119 });
    prisma.user.findMany.mockImplementation(async ({ where, select }) => {
      if (select.name) return [{ id: 332, name: 'Jos\u00e9 Alvarez', email: 'jose@example.com' }];
      return where.OR.some((candidate) => candidate.name === 'Jose Alvarez') ? [{ id: 332 }] : [];
    });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .field('mapping', JSON.stringify({ 'Sales owner': 'assignedTo' }))
      .attach(
        'file',
        Buffer.from('name,email,Sales owner\nFirst collation lead,first-collation@example.com,Jose  Alvarez\nSecond collation lead,second-collation@example.com,Jose Alvarez\n'),
        { filename: 'sales-owner-collation-cache.csv', contentType: 'text/csv' },
      );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 2, updated: 0, skipped: 0, errors: [] });
    expect(prisma.user.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.user.findMany).toHaveBeenNthCalledWith(1, {
      where: {
        tenantId: 1,
        OR: [{ email: 'Jose Alvarez' }, { name: 'Jose Alvarez' }],
      },
      select: { id: true },
    });
  });

  test('does not change Generic lead timestamps during re-import', async () => {
    const existingUpdatedAt = new Date('2026-04-20T12:00:00.000Z');
    prisma.contact.findFirst.mockResolvedValue({ id: 110, deletedAt: null, updatedAt: existingUpdatedAt });
    prisma.contact.update.mockResolvedValue({ id: 110 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,email,createdAt,updatedAt\nReimported Lead,reimported@example.com,2025-01-01T00:00:00.000Z,2025-02-01T00:00:00.000Z\n');

    expect(res.status).toBe(200);
    const update = prisma.contact.update.mock.calls[0][0];
    expect(update.data).toMatchObject({ updatedAt: existingUpdatedAt });
    expect(update.data).not.toHaveProperty('createdAt');
  });

  test('returns the completed import when supplemental history persistence fails', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 101 });
    prisma.genericImportHistory.create.mockRejectedValue(new Error('history unavailable'));

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,email\nHistory Safe,history-safe@example.com\n');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0 });
    expect(prisma.genericImportHistory.create).toHaveBeenCalledOnce();
  });

  test('completes the import when the history table is missing the optional columns column', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 103 });
    prisma.genericImportHistory.create
      .mockRejectedValueOnce(new Error('The column `globussoft_crm.GenericImportHistory.columns` does not exist in the current database.'))
      .mockResolvedValueOnce({ id: 2 });

    const res = await request(makeApp())
      .post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,email\nLegacy Schema,legacy-schema@example.com\n');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0 });
    expect(prisma.genericImportHistory.create).toHaveBeenCalledTimes(2);
    expect(prisma.genericImportHistory.create.mock.calls[1][0].data).not.toHaveProperty('columns');
  });

  test('does not write Generic import history for a Wellness import', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    prisma.contact.create.mockResolvedValue({ id: 102 });

    const res = await request(makeApp({ vertical: 'wellness' }))
      .post('/api/csv/contacts/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,email\nWellness Lead,wellness-lead@example.com\n');

    expect(res.status).toBe(200);
    expect(prisma.genericImportHistory.create).not.toHaveBeenCalled();
  });
});
// ─── Services export ───────────────────────────────────────────────

describe('GET /api/csv/services/export.csv', () => {
  test('happy export: 200 text/csv with BOM + header row + data row + tenant-scoped findMany', async () => {
    prisma.service.findMany.mockResolvedValue([
      {
        id: 1,
        name: 'Hair Cut',
        category: 'Salon',
        categoryId: 12,
        ticketTier: 'medium',
        basePrice: 500,
        durationMin: 30,
        description: 'Standard cut',
        isActive: true,
      },
    ]);

    const res = await request(makeApp())
      .get('/api/csv/services/export.csv')
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/services-export\.csv/);
    // UTF-8 BOM (EF BB BF) must be first 3 bytes — Excel-on-Windows needs it.
    expect(res.body.slice(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    const body = res.body.toString('utf8');
    expect(body).toMatch(/id,name,category,categoryId,ticketTier,basePrice,durationMin,description,isActive/);
    expect(body).toMatch(/Hair Cut/);
    expect(body).toMatch(/Salon/);
    // tenant scoping — findMany must be called with tenantId from req.user.
    expect(prisma.service.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tenantId: 1 }) }),
    );
  });
});

// ─── Services import ───────────────────────────────────────────────

describe('POST /api/csv/services/import.csv', () => {
  test('happy import: inserts new service and returns imported:1', async () => {
    prisma.service.findFirst.mockResolvedValue(null);
    prisma.service.create.mockResolvedValue({ id: 42 });

    const csv = [
      'name,category,ticketTier,basePrice,durationMin,description,isActive',
      'Hair Cut,Salon,medium,500,30,Standard cut,true',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/services/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0 });
    expect(res.body.errors).toEqual([]);
    expect(prisma.service.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 1,
          name: 'Hair Cut',
          category: 'Salon',
          ticketTier: 'medium',
          basePrice: 500,
          durationMin: 30,
        }),
      }),
    );
  });

  test('existing service by name is UPDATED not duplicated (idempotent upsert)', async () => {
    prisma.service.findFirst.mockResolvedValue({ id: 99, name: 'Hair Cut' });
    prisma.service.update.mockResolvedValue({ id: 99 });

    const csv = [
      'name,category,basePrice',
      'Hair Cut,Salon,750',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/services/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
    expect(prisma.service.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 99 } }),
    );
    expect(prisma.service.create).not.toHaveBeenCalled();
  });

  test('missing name surfaces per-row error (rowNumber 2) — request stays 200', async () => {
    const csv = [
      'name,category,basePrice',
      ',Salon,500',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/services/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 0, updated: 0, skipped: 1 });
    expect(res.body.errors).toHaveLength(1);
    expect(res.body.errors[0]).toMatchObject({
      rowNumber: 2,
      reason: expect.stringMatching(/missing name/i),
    });
    expect(prisma.service.create).not.toHaveBeenCalled();
  });

  test('empty CSV (no body) returns 400 NO_CSV', async () => {
    const res = await request(makeApp())
      .post('/api/csv/services/import.csv')
      .set('Content-Type', 'text/csv')
      .send('');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'NO_CSV' });
    expect(prisma.service.create).not.toHaveBeenCalled();
  });

  test('header-only CSV returns 400 EMPTY_CSV', async () => {
    const res = await request(makeApp())
      .post('/api/csv/services/import.csv')
      .set('Content-Type', 'text/csv')
      .send('name,category,basePrice');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'EMPTY_CSV' });
    expect(prisma.service.create).not.toHaveBeenCalled();
  });
});

// ─── Products import ───────────────────────────────────────────────

describe('POST /api/csv/products/import.csv', () => {
  test('happy import: inserts new product, SKU set, tenant-scoped create', async () => {
    prisma.product.findFirst.mockResolvedValue(null);
    prisma.product.create.mockResolvedValue({ id: 100 });

    const csv = [
      'name,sku,price,isRecurring,currentStock,threshold',
      'Vitamin C,VITC-001,12.50,false,50,10',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/products/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0 });
    expect(prisma.product.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 1,
          name: 'Vitamin C',
          sku: 'VITC-001',
          price: 12.5,
          isRecurring: false,
          currentStock: 50,
          threshold: 10,
        }),
      }),
    );
  });

  test('product with sku owned by ANOTHER tenant is rejected per-row (cross-tenant guard)', async () => {
    // sku-lookup hits a row whose tenantId is different — must be rejected.
    prisma.product.findFirst.mockResolvedValueOnce({
      id: 555,
      sku: 'GLOBAL-1',
      tenantId: 2, // foreign
    });

    const csv = [
      'name,sku,price',
      'Foo,GLOBAL-1,100',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/products/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 0, updated: 0, skipped: 1 });
    expect(res.body.errors).toHaveLength(1);
    expect(res.body.errors[0].reason).toMatch(/already exists in another tenant/i);
    expect(prisma.product.create).not.toHaveBeenCalled();
    expect(prisma.product.update).not.toHaveBeenCalled();
  });

  test('invalid price surfaces per-row error', async () => {
    const csv = [
      'name,sku,price',
      'Foo,FOO-1,not-a-number',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/products/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 0, skipped: 1 });
    expect(res.body.errors).toHaveLength(1);
    expect(res.body.errors[0].reason).toMatch(/invalid price/i);
    expect(prisma.product.create).not.toHaveBeenCalled();
  });
});

// ─── Membership plans import ───────────────────────────────────────

describe('POST /api/csv/membership-plans/import.csv', () => {
  test('happy import: parses entitlements JSON and inserts plan', async () => {
    prisma.membershipPlan.findFirst.mockResolvedValue(null);
    prisma.membershipPlan.create.mockResolvedValue({ id: 7 });

    const csv = [
      'name,description,durationDays,price,currency,entitlements,isActive',
      '"Gold","Premium",365,9999,INR,"[""free-haircut"",""free-consultation""]",true',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/membership-plans/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1, updated: 0, skipped: 0 });
    const data = prisma.membershipPlan.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      tenantId: 1,
      name: 'Gold',
      durationDays: 365,
      price: 9999,
      currency: 'INR',
    });
    // entitlements is normalised to a JSON string of an array.
    expect(JSON.parse(data.entitlements)).toEqual(['free-haircut', 'free-consultation']);
  });

  test('non-JSON entitlements surfaces per-row error (request stays 200)', async () => {
    const csv = [
      'name,durationDays,price,entitlements',
      'Bronze,30,499,not-valid-json',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/membership-plans/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body.errors).toHaveLength(1);
    expect(res.body.errors[0].reason).toMatch(/invalid entitlements JSON/i);
    expect(prisma.membershipPlan.create).not.toHaveBeenCalled();
  });

  test('invalid durationDays (zero or negative) surfaces per-row error', async () => {
    const csv = [
      'name,durationDays,price',
      'Bronze,0,499',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/membership-plans/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 0, skipped: 1 });
    expect(res.body.errors[0].reason).toMatch(/invalid durationDays/i);
    expect(prisma.membershipPlan.create).not.toHaveBeenCalled();
  });
});

// ─── Bookings export ───────────────────────────────────────────────

describe('GET /api/csv/bookings/export.csv', () => {
  test('happy export with date rendering: ISO-formatted scheduledAt + createdAt in body', async () => {
    prisma.booking.findMany.mockResolvedValue([
      {
        id: 1,
        bookingPageId: 5,
        contactName: 'Asha Mehra',
        contactEmail: 'asha@example.com',
        contactPhone: '+91-98xxxxxx',
        scheduledAt: new Date('2026-06-15T10:30:00.000Z'),
        durationMins: 30,
        meetingUrl: 'https://meet.example/abc',
        notes: 'follow-up',
        status: 'BOOKED',
        createdAt: new Date('2026-05-01T08:00:00.000Z'),
      },
    ]);

    const res = await request(makeApp())
      .get('/api/csv/bookings/export.csv')
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/bookings-export\.csv/);
    const body = res.body.toString('utf8');
    expect(body).toMatch(/Asha Mehra/);
    // ISO-rendered timestamps must be present.
    expect(body).toMatch(/2026-06-15T10:30:00\.000Z/);
    expect(body).toMatch(/2026-05-01T08:00:00\.000Z/);
    // tenant scoping
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tenantId: 1 }) }),
    );
  });
});

// ─── RBAC + error-report ───────────────────────────────────────────

describe('RBAC + errorReport query flag', () => {
  test('USER role is rejected with 403 (ADMIN+MANAGER gate)', async () => {
    const csv = 'name,category,basePrice\r\nHair Cut,Salon,500';
    const res = await request(makeApp({ role: 'USER' }))
      .post('/api/csv/services/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);
    expect(res.status).toBe(403);
    expect(prisma.service.create).not.toHaveBeenCalled();
  });

  test('MANAGER role IS allowed for services import (ADMIN+MANAGER gate)', async () => {
    prisma.service.findFirst.mockResolvedValue(null);
    prisma.service.create.mockResolvedValue({ id: 200 });
    const csv = 'name,category,basePrice\r\nFacial,Spa,1200';
    const res = await request(makeApp({ role: 'MANAGER' }))
      .post('/api/csv/services/import.csv')
      .set('Content-Type', 'text/csv')
      .send(csv);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ imported: 1 });
  });

  test('errorReport=csv returns CSV body (text/csv attachment) when errors are present', async () => {
    // Row missing name → goes into errors[] → with the query flag the
    // route returns the error report as a CSV download instead of JSON.
    const csv = [
      'name,category,basePrice',
      ',Salon,500',
    ].join('\r\n');

    const res = await request(makeApp())
      .post('/api/csv/services/import.csv?errorReport=csv')
      .set('Content-Type', 'text/csv')
      .send(csv)
      .buffer(true)
      .parse(bufferParser);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/services-errors\.csv/);
    const body = res.body.toString('utf8');
    expect(body).toMatch(/rowNumber,reason/);
    expect(body).toMatch(/2,/);
    expect(body).toMatch(/missing name/i);
  });
});

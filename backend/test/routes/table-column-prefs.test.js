// @ts-check

import { beforeEach, describe, expect, test, vi } from 'vitest';

import { createRequire } from 'node:module';

import express from 'express';

import request from 'supertest';

import prisma from '../../lib/prisma.js';

const requireCJS = createRequire(import.meta.url);

const authMw = requireCJS('../../middleware/auth');

/**
 * @param {import('express').Request} _req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
authMw.verifyToken = (_req, _res, next) => next();

prisma.tenant = prisma.tenant || {};
prisma.leadCustomFieldDefinition =
  prisma.leadCustomFieldDefinition || {};
prisma.tableColumnPreference = prisma.tableColumnPreference || {};

prisma.tenant.findUnique = vi.fn();
prisma.leadCustomFieldDefinition.findMany = vi.fn();
prisma.tableColumnPreference.findUnique = vi.fn();
prisma.tableColumnPreference.upsert = vi.fn();

const prefsRouter = requireCJS('../../routes/table_column_preferences');

const TENANT_ID = 11;

const USER_ID = 22;

function makeApp() {
  const app = express();

  app.use(express.json());

  app.use((/** @type {any} */ req, /** @type {import('express').Response} */ _res, /** @type {import('express').NextFunction} */ next) => {
    req.user = { userId: USER_ID, tenantId: TENANT_ID, role: 'ADMIN' };

    next();
  });

  app.use('/api/table-column-prefs', prefsRouter);

  return app;
}

beforeEach(() => {
  prisma.tenant.findUnique.mockReset().mockResolvedValue({ vertical: 'generic' });
  prisma.leadCustomFieldDefinition.findMany.mockReset().mockResolvedValue([]);
  prisma.tableColumnPreference.findUnique.mockReset().mockResolvedValue(null);
  prisma.tableColumnPreference.upsert.mockReset().mockResolvedValue({ id: 1 });
});

test('Generic Lead Trash offers the lead catalog and persists its own layout', async () => {
  const initial = await request(makeApp()).get('/api/table-column-prefs/leadTrash');
  expect(initial.status).toBe(200);
  expect(initial.body.availableColumns.map((column) => column.key)).toContain('webForm');
  expect(initial.body.availableColumns.map((column) => column.key)).toContain('deletedAt');
  expect(initial.body.availableColumns.map((column) => column.key)).not.toContain('actions');
  expect(initial.body.visible).toEqual(['name', 'phone', 'email', 'company', 'status', 'deletedAt']);

  const saved = await request(makeApp()).put('/api/table-column-prefs/leadTrash')
    .send({ visible: ['name', 'source', 'deletedAt'] });
  expect(saved.status).toBe(200);
  expect(saved.body.visible).toEqual(['name', 'source', 'deletedAt']);
  expect(prisma.tableColumnPreference.upsert).toHaveBeenCalledWith(expect.objectContaining({
    where: { userId_tableKey: { userId: USER_ID, tableKey: 'leadTrash' } },
  }));
});

describe('GET /api/table-column-prefs/:tableKey — leads catalog', () => {
  test('generic Leads defaults to Status in fourth position after Email', async () => {
    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(200);
    expect(res.body.visible.slice(0, 5)).toEqual([
      'name', 'phone', 'email', 'status', 'campaign',
    ]);
    expect(res.body.availableColumns.find((column) => column.key === 'status').label).toBe('Status');
  });

  test('upgrades only the previous generic Leads default layout', async () => {
    const oldDefault = [
      'name', 'phone', 'email', 'campaign', 'callStatus', 'callifiedAi',
      'callifiedScore', 'source', 'webForm', 'createdAt', 'lastUpdated', 'actions',
    ];
    prisma.tableColumnPreference.findUnique.mockResolvedValueOnce({ visibleJson: JSON.stringify(oldDefault) });
    const upgraded = await request(makeApp()).get('/api/table-column-prefs/leads');
    expect(upgraded.body.visible.slice(0, 5)).toEqual(['name', 'phone', 'email', 'status', 'campaign']);

    const customized = [...oldDefault];
    customized.splice(3, 1);
    prisma.tableColumnPreference.findUnique.mockResolvedValueOnce({ visibleJson: JSON.stringify(customized) });
    const preserved = await request(makeApp()).get('/api/table-column-prefs/leads');
    expect(preserved.body.visible).toEqual(customized);
  });

  test('leads availableColumns contains the Web Form column right after Source', async () => {
    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(200);
    const keys = res.body.availableColumns.map((c) => c.key);
    expect(keys).toContain('webForm');
    expect(res.body.availableColumns.find((c) => c.key === 'webForm')).toMatchObject({
      label: 'Web Form',
    });
    // Sensible default adjacency: form attribution sits next to Source.
    expect(keys.indexOf('webForm')).toBe(keys.indexOf('source') + 1);
    expect(keys.at(-1)).toBe('actions');
  });

  test('generic Leads exposes Lead ID for filtering and workflow payloads only', async () => {
    const generic = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(generic.status).toBe(200);
    expect(generic.body.availableColumns.find((column) => column.key === 'id')).toMatchObject({
      label: 'Lead ID',
      webhookField: 'contactId',
      filterField: 'id',
      filterKind: 'number',
    });
    expect(generic.body.visible).not.toContain('id');

    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'travel' });
    const travel = await request(makeApp()).get('/api/table-column-prefs/leads');
    expect(travel.body.availableColumns.map((column) => column.key)).not.toContain('id');

    const contacts = await request(makeApp()).get('/api/table-column-prefs/contacts');
    expect(contacts.body.availableColumns.map((column) => column.key)).not.toContain('id');
  });

  test('uses the Sales owner label only for Generic CRM leads', async () => {
    const generic = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(generic.status).toBe(200);
    expect(generic.body.availableColumns.find((column) => column.key === 'assignedTo')).toMatchObject({
      label: 'Sales owner',
    });

    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'travel' });
    const travel = await request(makeApp()).get('/api/table-column-prefs/leads');
    expect(travel.body.availableColumns.find((column) => column.key === 'assignedTo')).toMatchObject({
      label: 'Assigned To',
    });
  });

  test('first-ever generic Leads load uses the compact calling-focused default', async () => {
    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(200);
    expect(res.body.visible).toEqual([
      'name', 'phone', 'email', 'status', 'campaign', 'callStatus', 'callifiedAi',
      'callifiedScore', 'source', 'webForm', 'createdAt', 'lastUpdated',
      'actions',
    ]);
    expect(res.body.availableColumns.find((c) => c.key === 'location')).toMatchObject({
      label: 'Location',
    });
    expect(res.body.availableColumns.find((c) => c.key === 'pickupLocation')).toMatchObject({
      label: 'Pickup Location',
    });
    expect(res.body.availableColumns.find((c) => c.key === 'plotAssign')).toMatchObject({
      label: 'Plot Assign',
    });
    expect(res.body.availableColumns.find((c) => c.key === 'overallPickupStatus')).toMatchObject({
      label: 'Overall Status',
    });
    const keys = res.body.availableColumns.map((c) => c.key);
    expect(keys).not.toContain('lifecycleStage');
    expect(res.body.availableColumns.find((c) => c.key === 'pickupLocation')).not.toHaveProperty('lockedVisible');
    expect(res.body.availableColumns.find((c) => c.key === 'plotAssign')).not.toHaveProperty('lockedVisible');
    expect(res.body.availableColumns.find((c) => c.key === 'overallPickupStatus')).not.toHaveProperty('lockedVisible');
  });

  test('generic Leads exposes canonical creator/updater columns and hides legacy custom aliases', async () => {
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValueOnce([
      { id: 91, fieldKey: 'created_by', label: 'created by', fieldType: 'text' },
      { id: 92, fieldKey: 'updated_by', label: 'updated by', fieldType: 'text' },
    ]);

    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(200);
    expect(res.body.availableColumns).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'createdBy', label: 'Created By', webhookField: 'createdBy' }),
      expect.objectContaining({ key: 'updatedBy', label: 'Updated By', webhookField: 'updatedBy' }),
    ]));
    expect(res.body.availableColumns.map((column) => column.key)).not.toEqual(expect.arrayContaining([
      'cf_created_by', 'cf_updated_by',
    ]));
  });

  test('an existing preference can intentionally keep Tags hidden', async () => {
    prisma.tableColumnPreference.findUnique.mockResolvedValueOnce({
      visibleJson: JSON.stringify(['name', 'email', 'actions']),
    });

    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(200);
    expect(res.body.visible).toEqual(['name', 'email', 'actions']);
    expect(res.body.visible).not.toContain('tags');
  });

  test('normalizes legacy preferences so Actions remains the last column', async () => {
    prisma.tableColumnPreference.findUnique.mockResolvedValueOnce({
      visibleJson: JSON.stringify(['name', 'actions', 'utm_source', 'email']),
    });

    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(200);
    expect(res.body.visible).toEqual(['name', 'utm_source', 'email', 'actions']);
  });

  test('leads catalog exposes Medium right after Web Form, separate from Source', async () => {
    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(200);
    const keys = res.body.availableColumns.map((c) => c.key);
    expect(keys).toContain('medium');
    expect(res.body.availableColumns.find((c) => c.key === 'medium')).toMatchObject({
      label: 'Medium',
    });
    // Lifecycle Stage now sits between Web Form and Medium without
    // disturbing the Source → Web Form adjacency pinned above.
    expect(keys.indexOf('medium')).toBe(keys.indexOf('webForm') + 1);
    expect(keys.indexOf('medium')).not.toBe(keys.indexOf('source') + 1);
    // Medium stays available but is opt-in under the compact default.
    expect(res.body.visible).not.toContain('medium');
  });

  test('contacts catalog is unchanged (no Web Form column there)', async () => {
    const res = await request(makeApp()).get('/api/table-column-prefs/contacts');

    expect(res.status).toBe(200);
    const keys = res.body.availableColumns.map((c) => c.key);
    expect(keys).not.toContain('webForm');
  });

  test('generic Leads catalog exposes the missing ad attribution columns only', async () => {
    const generic = await request(makeApp()).get('/api/table-column-prefs/leads');
    const genericKeys = generic.body.availableColumns.map((column) => column.key);

    expect(generic.status).toBe(200);
    expect(genericKeys).toEqual(expect.arrayContaining([
      'gbraid', 'wbraid', 'utm_id', 'campaign_id', 'adset_id', 'ad_id',
      'campaign_name', 'adset_name', 'ad_name', 'placement', 'site_source_name',
    ]));

    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'travel' });
    const travel = await request(makeApp()).get('/api/table-column-prefs/leads');
    const travelKeys = travel.body.availableColumns.map((column) => column.key);
    expect(travelKeys).not.toContain('campaign_id');
    expect(travelKeys).not.toContain('site_source_name');
  });

  test('leads catalog carries the data-backed Freshsales-parity set with labels', async () => {
    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(200);
    const byKey = new Map(res.body.availableColumns.map((c) => [c.key, c.label]));
    expect(byKey.get('status')).toBe('Status');
    expect(byKey.has('lifecycleStage')).toBe(false);
    expect(byKey.get('title')).toBe('Job Title');
    expect(byKey.get('firstName')).toBe('First Name');
    expect(byKey.get('lastName')).toBe('Last Name');
    expect(byKey.get('website')).toBe('Website URL');
    expect(byKey.get('linkedin')).toBe('LinkedIn');
    expect(byKey.get('industry')).toBe('Service Type');
    expect(byKey.get('companySize')).toBe('No Of Employee');
    expect(byKey.get('medium')).toBe('Medium');
    expect(byKey.get('subBrand')).toBe('Sub-brand');
    expect(byKey.get('note')).toBe('Note');
    expect(byKey.get('stateCode')).toBe('State');
    expect(byKey.get('firstTouchSource')).toBe('First Touch Source');
    expect(byKey.get('lastTouchSource')).toBe('Last Touch Source');
    expect(byKey.get('treatmentOfInterest')).toBe('Treatment Of Interest');
    expect(byKey.get('birthDate')).toBe('Birth Date');
    expect(byKey.get('anniversary')).toBe('Anniversary');
    expect(byKey.get('gst')).toBe('GSTIN');
    expect(byKey.get('billingStateCode')).toBe('Billing State Code');
    expect(res.body.availableColumns.find((c) => c.key === 'actions')).toMatchObject({
      label: 'Actions',
      lockedVisible: true,
    });
  });

  test('new leads-only keys do not leak into the contacts catalog', async () => {
    const res = await request(makeApp()).get('/api/table-column-prefs/contacts');

    expect(res.status).toBe(200);
    const keys = res.body.availableColumns.map((c) => c.key);
    for (const k of ['status', 'title', 'firstName', 'lastName', 'website', 'linkedin', 'industry', 'companySize', 'note', 'stateCode', 'firstTouchSource', 'lastTouchSource', 'treatmentOfInterest', 'birthDate', 'anniversary', 'gst', 'billingStateCode', 'actions']) {
      // NOTE: contacts already ships `status` — everything else must stay out.
      if (k === 'status') {
        expect(keys).toContain(k);
      } else {
        expect(keys).not.toContain(k);
      }
    }
  });

  test('PUT accepts visible lists containing the new keys (unknown keys still dropped)', async () => {
    const res = await request(makeApp())
      .put('/api/table-column-prefs/leads')
      .send({ visible: ['name', 'status', 'title', 'website', 'nope-not-a-column'] });

    expect(res.status).toBe(200);
    // Locked columns restored (name first, actions appended), known keys kept, unknown dropped.
    expect(res.body.visible).toEqual(['name', 'status', 'title', 'website', 'actions']);
    expect(prisma.tableColumnPreference.upsert).toHaveBeenCalled();
  });

  test('travel catalog excludes generic-only columns and includes tenant custom fields', async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'travel' });
    prisma.leadCustomFieldDefinition.findMany.mockResolvedValueOnce([
      { fieldKey: 'school', label: 'School', displayOrder: 1, id: 91 },
    ]);
    prisma.tableColumnPreference.findUnique.mockResolvedValueOnce({
      visibleJson: JSON.stringify([
        'name', 'email', 'lastUpdated', 'firstTouchSource', 'cf_school', 'actions',
      ]),
    });

    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(200);
    const keys = res.body.availableColumns.map((c) => c.key);
    expect(keys).toContain('cf_school');
    expect(res.body.availableColumns.find((c) => c.key === 'cf_school')).toMatchObject({
      label: 'School',
      filterField: 'custom_91',
      filterKind: 'text',
    });
    expect(keys).toContain('email');
    for (const genericOnlyKey of [
      'webForm',
      'plotAssign',
      'overallPickupStatus',
      'medium',
      'campaign',
      'callStatus',
      'callifiedAi',
      'callifiedScore',
      'pageUrl',
      'utm_source',
      'treatmentOfInterest',
      'title',
      'firstName',
      'lastName',
      'website',
      'linkedin',
      'industry',
      'companySize',
      'note',
      'stateCode',
      'lastUpdated',
      'firstTouchSource',
      'lastTouchSource',
      'billingStateCode',
    ]) {
      expect(keys).not.toContain(genericOnlyKey);
    }
    expect(res.body.visible).toContain('name');
    expect(res.body.visible).toContain('cf_school');
    expect(res.body.visible).toContain('actions');
    expect(res.body.visible).not.toContain('lastUpdated');
    expect(res.body.visible).not.toContain('firstTouchSource');
    expect(res.body.visible).not.toContain('webForm');
    expect(prisma.leadCustomFieldDefinition.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID },
      orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
    });
  });

  test('wellness tenants remain blocked from column customization', async () => {
    prisma.tenant.findUnique.mockResolvedValueOnce({ vertical: 'wellness' });

    const res = await request(makeApp()).get('/api/table-column-prefs/leads');

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('GENERIC_VERTICAL_ONLY');
    expect(prisma.leadCustomFieldDefinition.findMany).not.toHaveBeenCalled();
  });
});

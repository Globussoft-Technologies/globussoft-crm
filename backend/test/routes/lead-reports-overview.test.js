import { beforeEach, describe, expect, test, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import prisma from '../../lib/prisma.js';

const require = createRequire(import.meta.url);
const settings = require('../../lib/tenantSettings');
settings.getSetting = vi.fn().mockResolvedValue('[]');
for (const model of ['user', 'contact', 'activity', 'task', 'emailMessage', 'smsMessage', 'whatsAppMessage']) {
  prisma[model].findMany = vi.fn();
}
prisma.webForm.findMany = vi.fn();
for (const model of ['emailMessage', 'smsMessage', 'whatsAppMessage']) prisma[model].count = vi.fn();
const router = require('../../routes/lead_reports');

beforeEach(() => {
  prisma.tenantSetting.findUnique = vi.fn().mockResolvedValue(null);
  for (const model of ['user', 'contact', 'activity', 'task', 'emailMessage', 'smsMessage', 'whatsAppMessage']) prisma[model].findMany.mockReset().mockResolvedValue([]);
  prisma.webForm.findMany.mockReset().mockResolvedValue([]);
  for (const model of ['emailMessage', 'smsMessage', 'whatsAppMessage']) prisma[model].count.mockReset().mockResolvedValue(0);
});

describe('lead overview', () => {
  test('scopes the Generic CRM lead-created population to the Leads page status scope', async () => {
    const app = express();
    app.use((req, _res, next) => { req.user = { userId: 3, tenantId: 7, role: 'ADMIN' }; next(); });
    app.use('/api/lead-reports', router);
    const res = await request(app).get('/api/lead-reports/overview?range=last_7_days');
    expect(res.status).toBe(200);
    const contactQuery = prisma.contact.findMany.mock.calls.find(([query]) => query?.select?.id);
    expect(contactQuery?.[0]?.where).toEqual(expect.objectContaining({
      tenantId: 7,
      deletedAt: null,
    }));
    expect(contactQuery?.[0]?.where).not.toHaveProperty('status');
  });

  test('keeps the exact Lead status scope for non-Generic verticals', async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.user = { userId: 3, tenantId: 7, role: 'ADMIN', vertical: 'travel' };
      next();
    });
    app.use('/api/lead-reports', router);
    const res = await request(app).get('/api/lead-reports/overview?range=last_7_days');
    expect(res.status).toBe(200);
    expect(prisma.contact.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 7, status: 'Lead', deletedAt: null }),
    }));
  });

  test('groups Generic CRM leads by submitted web form', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      {
        id: 1,
        createdAt: new Date(),
        source: 'Organic',
        medium: 'Google Ads',
        status: 'Lead',
        lifecycleStageKey: null,
        webFormSubmissions: [{ webForm: { name: 'Demo Form' } }],
      },
      {
        id: 2,
        createdAt: new Date(),
        source: 'Organic',
        medium: 'Google Ads',
        status: 'Lead',
        lifecycleStageKey: null,
        webFormSubmissions: [{ webForm: { name: 'Demo Form' } }],
      },
    ]);
    const app = express();
    app.use((req, _res, next) => { req.user = { userId: 3, tenantId: 7, role: 'ADMIN', vertical: 'generic' }; next(); });
    app.use('/api/lead-reports', router);

    const result = await request(app).get('/api/lead-reports/overview?range=last_7_days');

    expect(result.status).toBe(200);
    expect(result.body.byWebForm).toEqual([{ label: 'Demo Form', value: 2 }]);
  });

  test('returns sales-owner totals with Lead/New counted as left', async () => {
    prisma.user.findMany.mockResolvedValueOnce([
      { id: 7, name: '', email: 'owner@example.com' },
    ]);
    prisma.contact.findMany.mockResolvedValueOnce([
      { id: 1, createdAt: new Date(), status: 'Lead', assignedToId: 7 },
      { id: 2, createdAt: new Date(), status: 'contacted', assignedToId: 7 },
      { id: 3, createdAt: new Date(), status: 'New', assignedToId: null },
    ]);
    const app = express();
    app.use((req, _res, next) => { req.user = { userId: 3, tenantId: 7, role: 'ADMIN', vertical: 'generic' }; next(); });
    app.use('/api/lead-reports', router);

    const result = await request(app).get('/api/lead-reports/overview?range=all_time');

    expect(result.status).toBe(200);
    expect(result.body.bySalesOwner).toEqual([
      { ownerId: 7, total: 2, connected: 1, left: 1, name: 'owner@example.com', email: 'owner@example.com' },
      { ownerId: null, total: 1, connected: 0, left: 1, name: 'Unassigned', email: null },
    ]);
    expect(prisma.contact.findMany.mock.calls[0][0].select).toEqual(expect.objectContaining({ assignedToId: true }));
  });

  test('returns the newest Generic CRM leads for the dashboard list', async () => {
    prisma.contact.findMany.mockResolvedValueOnce([
      {
        id: 7,
        name: 'Recent Lead',
        email: 'recent@example.com',
        createdAt: new Date('2026-12-09T10:00:00.000Z'),
        status: 'Lead',
      },
    ]);
    const app = express();
    app.use((req, _res, next) => { req.user = { userId: 3, tenantId: 7, role: 'ADMIN', vertical: 'generic' }; next(); });
    app.use('/api/lead-reports', router);

    const result = await request(app).get('/api/lead-reports/overview?range=all_time');

    expect(result.status).toBe(200);
    expect(result.body.recentLeads).toEqual([
      { id: 7, name: 'Recent Lead', email: 'recent@example.com', status: 'Lead', createdAt: '2026-12-09T10:00:00.000Z' },
    ]);
  });

  test('includes the Generic form catalog and legacy imported form-name keys', async () => {
    prisma.webForm.findMany.mockResolvedValueOnce([
      { id: 1, name: 'Published Form' },
      { id: 2, name: 'Legacy Form' },
    ]);
    prisma.contact.findMany.mockResolvedValueOnce([
      {
        id: 1,
        createdAt: new Date(),
        status: 'Lead',
        genericImportDataJson: JSON.stringify({ 'Web Form': 'Legacy Form' }),
      },
    ]);
    const app = express();
    app.use((req, _res, next) => { req.user = { userId: 3, tenantId: 7, role: 'ADMIN', vertical: 'generic' }; next(); });
    app.use('/api/lead-reports', router);

    const result = await request(app).get('/api/lead-reports/overview?range=last_7_days');

    expect(result.status).toBe(200);
    expect(result.body.byWebForm).toEqual([
      { label: 'Legacy Form', value: 1 },
      { label: 'Published Form', value: 0 },
    ]);
  });

  test('buckets incoming leads on their workspace day across UTC midnight', async () => {
    prisma.tenantSetting.findUnique.mockResolvedValue({ value: 'Asia/Kolkata' });
    prisma.contact.findMany.mockResolvedValue([{ id: 1, createdAt: new Date('2026-11-18T20:00:00Z') }]);
    const app = express();
    app.use((req, _res, next) => { req.user = { userId: 3, tenantId: 7, role: 'ADMIN' }; next(); });
    app.use('/api/lead-reports', router);
    const result = await request(app).get('/api/lead-reports/overview?range=custom&from=2026-11-19&to=2026-11-19');
    expect(result.status).toBe(200);
    expect(result.body.series).toEqual([expect.objectContaining({ key: '2026-11-19', leadsCreated: 1 })]);
  });

  test('uses only actual lead statuses for the Generic CRM status chart', async () => {
    prisma.contact.findMany
      .mockResolvedValueOnce([
        { id: 1, createdAt: new Date(), status: 'Lead', lifecycleStageKey: 's1' },
      ])
      .mockResolvedValueOnce([
        { status: 'Lead' },
        { status: 'Contacted' },
        { status: 'not-a-status' },
      ]);
    const app = express();
    app.use((req, _res, next) => {
      req.user = { userId: 3, tenantId: 7, role: 'ADMIN', vertical: 'generic' };
      next();
    });
    app.use('/api/lead-reports', router);

    const result = await request(app).get('/api/lead-reports/overview?range=last_7_days');

    expect(result.status).toBe(200);
    expect(result.body.byStatus).toEqual([
      { key: 'new', label: 'New', value: 1 },
      { key: 'contacted', label: 'Contacted', value: 1 },
      { key: 'interested', label: 'Interested', value: 0 },
      { key: 'unqualified', label: 'Unqualified', value: 0 },
      { key: 'qualified', label: 'Qualified', value: 0 },
      { key: 'lost', label: 'Lost', value: 0 },
      { key: 'won', label: 'Won', value: 0 },
      { key: 'churned', label: 'Churned', value: 0 },
    ]);
    expect(result.body.byStatus).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 's1' }),
    ]));
    expect(prisma.contact.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: expect.not.objectContaining({ status: expect.anything() }),
      select: { status: true, createdAt: true },
    }));
  });
});

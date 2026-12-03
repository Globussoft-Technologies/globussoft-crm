import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import prisma from '../../lib/prisma.js';
import router from '../../routes/telegram_alerts.js';
import alerts from '../../lib/telegramAlerts.js';

const body = { name: 'Sales', chatId: '-10012345', botToken: '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456', enabled: false, events: ['contact.created'], filters: [], matchMode: 'all', template: '{{name}}' };
let rows;
function app(role = 'ADMIN', tenantId = 1) {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => { req.user = { role, tenantId, userId: 7 }; next(); });
  server.use('/api/telegram-alerts', router);
  return server;
}
beforeEach(() => {
  vi.stubEnv('JWT_SECRET', 'test-telegram-key');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }));
  rows = [{ tenantId: 1, key: `${alerts.PREFIX}abc`, value: JSON.stringify(alerts.normalize(body)) }];
  prisma.systemSetting = { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null), deleteMany: vi.fn().mockResolvedValue({ count: 0 }) };
  prisma.$transaction = vi.fn(callback => callback(prisma));
  prisma.tenant = { findUnique: vi.fn().mockResolvedValue({ vertical: 'generic' }) };
  prisma.leadCustomFieldDefinition = { findMany: vi.fn().mockResolvedValue([]) };
  prisma.tableColumnPreference = { findUnique: vi.fn().mockResolvedValue(null) };
  prisma.tenantSetting = {
    findMany: vi.fn(async ({ where }) => rows.filter(r => r.tenantId === where.tenantId)),
    create: vi.fn(async ({ data }) => { rows.push(data); return data; }),
    findUnique: vi.fn(async ({ where }) => rows.find(r => r.tenantId === where.tenantId_key.tenantId && r.key === where.tenantId_key.key) || null),
    update: vi.fn(async ({ where, data }) => { const row = rows.find(r => r.key === where.tenantId_key.key && r.tenantId === where.tenantId_key.tenantId); Object.assign(row, data); return row; }),
    deleteMany: vi.fn(async ({ where }) => { const before = rows.length; rows = rows.filter(r => !(r.tenantId === where.tenantId && r.key === where.key)); return { count: before - rows.length }; }),
  };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

test('admin manages connected channels without changing their destination or credentials', async () => {
  const server = app();
  const id = 'abc';
  const encrypted = JSON.parse(rows[0].value).encryptedToken;
  await request(server).put(`/api/telegram-alerts/${id}`).send({ ...body, name: 'Updated', chatId: '-999', botToken: '123456789:DIFFERENT_ABCDEFGHIJKLMNOPQRSTUVWXYZ' }).expect(200);
  expect(JSON.parse(rows[0].value).encryptedToken).toBe(encrypted);
  expect(JSON.parse(rows[0].value).chatId).toBe(body.chatId);
  const listed = await request(server).get('/api/telegram-alerts').expect(200);
  expect(listed.body.channels[0].name).toBe('Updated');
  expect(listed.text).not.toContain(encrypted);
  await request(server).delete(`/api/telegram-alerts/${id}`).expect(200);
  await request(server).put(`/api/telegram-alerts/${id}`).send(body).expect(404);
});
test('configuration is admin-only and generic-only', async () => {
  for (const method of ['get', 'post', 'put', 'delete']) {
    const path = ['get', 'post'].includes(method) ? '/api/telegram-alerts' : '/api/telegram-alerts/x';
    await request(app('USER'))[method](path).send(body).expect(403);
  }
  for (const vertical of ['wellness', 'travel']) {
    prisma.tenant.findUnique.mockResolvedValue({ vertical });
    await request(app()).get('/api/telegram-alerts').expect(403);
  }
  expect(prisma.tenantSetting.findMany).not.toHaveBeenCalled();
});
test('another generic tenant cannot read, update, delete or test a destination', async () => {
  const path = '/api/telegram-alerts/abc';
  expect((await request(app('ADMIN', 2)).get('/api/telegram-alerts')).body.channels).toEqual([]);
  await request(app('ADMIN', 2)).put(path).send(body).expect(404);
  await request(app('ADMIN', 2)).delete(path).expect(404);
  await request(app('ADMIN', 2)).post(`${path}/test`).expect(404);
  expect(rows).toHaveLength(1);
});
test('test delivery sends only the fixed test text and returns safe provider failures', async () => {
  const path = '/api/telegram-alerts/abc/test';
  await request(app()).post(path).expect(200);
  expect(JSON.parse(fetch.mock.calls[0][1].body).text).toContain('Telegram test alert');
  fetch.mockRejectedValueOnce(new Error(body.botToken));
  const failed = await request(app()).post(path).expect(502);
  expect(failed.text).not.toContain(body.botToken);
});
test('manual channel creation is replaced by linking and invalid conditions are rejected', async () => {
  await request(app()).post('/api/telegram-alerts').send(body).expect(409);
  await request(app()).post('/api/telegram-alerts/link').expect(409);
  await request(app()).put('/api/telegram-alerts/abc').send({ ...body, events: [] }).expect(400);
  expect(rows).toHaveLength(1);
});
test('field choices follow the current user Leads View order, labels and custom columns', async () => {
  prisma.leadCustomFieldDefinition.findMany.mockResolvedValue([
    { id: 10, fieldKey: 'industry', label: 'Industry', fieldType: 'text' },
    { id: 11, fieldKey: 'job_roles', label: 'Job Roles', fieldType: 'text' },
    { id: 12, fieldKey: 'hidden', label: 'Hidden field', fieldType: 'text' },
  ]);
  prisma.tableColumnPreference.findUnique.mockResolvedValue({ visibleJson: JSON.stringify(['name', 'source', 'assignedTo', 'createdAt', 'cf_industry', 'cf_job_roles', 'webForm', 'actions']) });
  const response = await request(app()).get('/api/telegram-alerts').expect(200);
  expect(response.body.fields).toEqual([
    { key: 'name', label: 'Name' }, { key: 'source', label: 'Source' },
    { key: 'assignedTo', label: 'Sales owner' }, { key: 'createdAt', label: 'Created' },
    { key: 'customFields.industry', label: 'Industry' }, { key: 'customFields.job_roles', label: 'Job Roles' },
    { key: 'webForm', label: 'Web Form' },
  ]);
  expect(prisma.tableColumnPreference.findUnique).toHaveBeenCalledWith({ where: { userId_tableKey: { userId: 7, tableKey: 'leads' } } });
});

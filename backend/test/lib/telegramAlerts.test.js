import { beforeEach, afterEach, describe, expect, test, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import alerts from '../../lib/telegramAlerts.js';

const token = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ_123456';
const config = () => ({ name: 'Sales', chatId: '-100123456', botToken: token, enabled: true, events: ['contact.created'], filters: [], matchMode: 'all', template: '{{name}}: {{customFields.product}} {{phone}}' });
beforeEach(() => {
  vi.stubEnv('JWT_SECRET', 'test-secret');
  prisma.tenant = { findUnique: vi.fn().mockResolvedValue({ vertical: 'generic' }) };
  prisma.tenantSetting = { findMany: vi.fn().mockResolvedValue([]) };
  prisma.contact = { findFirst: vi.fn().mockResolvedValue({ name: 'Alice', phone: '123', source: 'Website', leadCustomFieldValues: [{ field: { tenantId: 1, fieldKey: 'product' }, valueText: 'CRM' }] }) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Telegram channel configuration and delivery', () => {
  test('encrypts credentials, redacts responses and preserves a saved token on edit', () => {
    const saved = alerts.normalize(config());
    expect(saved.encryptedToken).not.toContain(token);
    expect(alerts.decrypt(saved.encryptedToken)).toBe(token);
    const updated = alerts.normalize({ ...config(), botToken: '' }, saved);
    expect(updated.encryptedToken).toBe(saved.encryptedToken);
    const response = alerts.publicChannel({ key: `${alerts.PREFIX}abc`, value: JSON.stringify(saved) });
    expect(response.hasBotToken).toBe(true);
    expect(JSON.stringify(response)).not.toContain(saved.encryptedToken);
  });
  test('rejects invalid filters, events, credentials and sensitive template fields', () => {
    for (const patch of [{ events: [] }, { events: ['invoice.paid'] }, { botToken: 'bad' }, { chatId: 'https://evil.test' }, { filters: [{ field: 'portalPasswordHash', op: 'exists' }] }, { template: '{{portalPasswordHash}}' }, { filters: [{ field: 'name', op: 'bogus', value: 'a' }] }]) {
      expect(() => alerts.normalize({ ...config(), ...patch })).toThrow();
    }
  });
  test('matches AND/OR, custom fields, presence, false and zero correctly', () => {
    const filters = [{ field: 'source', op: 'eq', value: 'website' }, { field: 'customFields.product', op: 'contains', value: 'crm' }];
    expect(alerts.matches({ filters, matchMode: 'all' }, { source: 'Website', customFields: { product: 'CRM Pro' } })).toBe(true);
    expect(alerts.matches({ filters, matchMode: 'all' }, { source: 'Phone' })).toBe(false);
    expect(alerts.matches({ filters, matchMode: 'any' }, { source: 'Website' })).toBe(true);
    for (const value of [false, 0]) expect(alerts.matches({ filters: [{ field: 'customFields.flag', op: 'exists' }] }, { customFields: { flag: value } })).toBe(true);
    expect(alerts.matches({ filters: [{ field: 'email', op: 'missing' }] }, {})).toBe(true);
  });
  test('renders plain text with length bounds and no sensitive values', () => {
    expect(alerts.render('{{name}} {{customFields.product}} {{portalPasswordHash}}', { name: '<Alice>', customFields: { product: 'CRM' }, portalPasswordHash: 'secret' })).toBe('<Alice> CRM ');
    expect(alerts.render('{{name}}', { name: 'a'.repeat(5000) })).toHaveLength(4096);
  });
  test('never processes other verticals', async () => {
    prisma.tenant.findUnique.mockResolvedValue({ vertical: 'travel' });
    await alerts.processEvent('contact.created', { contactId: 7 }, 1);
    expect(prisma.tenantSetting.findMany).not.toHaveBeenCalled();
  });
  test('hydrates tenant-scoped custom values, filters destinations, isolates failures', async () => {
    const saved = alerts.normalize(config());
    prisma.tenantSetting.findMany.mockResolvedValue([
      saved, { ...saved, name: 'Second' }, { ...saved, enabled: false },
      { ...saved, filters: [{ field: 'source', op: 'eq', value: 'Phone' }] },
      { ...saved, events: ['contact.updated'] },
    ].map(value => ({ value: JSON.stringify(value) })));
    const spy = vi.spyOn(alerts, 'send').mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await alerts.processEvent('contact.created', { contactId: 7 }, 1);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1][1]).toBe('Alice: CRM 123');
    expect(prisma.contact.findFirst.mock.calls[0][0].where).toEqual({ id: 7, tenantId: 1, deletedAt: null });
    expect(prisma.tenantSetting.findMany.mock.calls[0][0].where.tenantId).toBe(1);
  });
  test('uses Telegram API with a timeout and never exposes credentials in errors', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    vi.stubGlobal('fetch', fetchMock);
    const channel = alerts.normalize(config());
    await alerts.send(channel, 'hello');
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.telegram.org/bot${token}/sendMessage`);
    expect(JSON.parse(options.body)).toMatchObject({ chat_id: channel.chatId, text: 'hello' });
    fetchMock.mockRejectedValue(new Error(`request failed ${token}`));
    await expect(alerts.send(channel, 'hello')).rejects.toThrow('Telegram delivery failed');
    await alerts.send(channel, 'hello').catch(e => expect(e.message).not.toContain(token));
  });
  test('visible relation fields supply sales owner names and submitted web form names', async () => {
    prisma.contact.findFirst.mockResolvedValue({ id: 7, name: 'Alice', source: 'Website', createdAt: new Date('2026-12-03T00:00:00Z'), assignedTo: { name: 'Sales Admin', tenantId: 1 }, leadCustomFieldValues: [] });
    prisma.webFormSubmission = { findFirst: vi.fn().mockResolvedValue({ webForm: { id: 8, name: 'Quiry form' } }) };
    const saved = alerts.normalize({ name: 'Sales', chatId: '-100123456', botToken: token, enabled: true, events: ['contact.created'], filters: [{ field: 'webForm', op: 'eq', value: 'Quiry form' }], matchMode: 'all', template: '{{assignedTo}} | {{webForm}} | {{createdAt}}' });
    prisma.tenantSetting.findMany.mockResolvedValue([{ value: JSON.stringify(saved) }]);
    const spy = vi.spyOn(alerts, 'send').mockResolvedValue();
    await alerts.processEvent('contact.created', { contactId: 7 }, 1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toContain('Sales Admin | Quiry form |');
    expect(spy.mock.calls[0][1]).toContain('2026');
  });
});

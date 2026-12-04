import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import prisma from '../../lib/prisma.js';
import bot from '../../lib/telegramBot.js';
import alerts from '../../lib/telegramAlerts.js';
const token = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
let systemRows;
let tenantRows;
let config;
function matches(row, where) {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return value.some(clause => matches(row, clause));
    if (value && typeof value === 'object') {
      if ('startsWith' in value) return String(row[key] || '').startsWith(value.startsWith);
      if ('in' in value) return value.in.includes(row[key]);
      if ('lt' in value) return new Date(row[key] || Date.now()) < value.lt;
    }
    return row[key] === value;
  });
}
beforeEach(() => {
  vi.stubEnv('JWT_SECRET', 'telegram-test');
  config = { botId: 123456789, username: 'CrmBot', encryptedToken: alerts.encrypt(token), webhookSecret: 'secret', webhookUrl: 'https://crm.example.com/api/telegram-alerts/webhook' };
  systemRows = [{ key: bot.CONFIG_KEY, value: JSON.stringify(config) }];
  tenantRows = [];
  prisma.$transaction = vi.fn(async callback => {
    const before = structuredClone([systemRows, tenantRows]);
    try { return await callback(prisma); }
    catch (error) { [systemRows, tenantRows] = before; throw error; }
  });
  prisma.tenant = { findUnique: vi.fn().mockResolvedValue({ vertical: 'generic' }) };
  prisma.systemSetting = {
    findMany: vi.fn(async ({ where }) => systemRows.filter(row => matches(row, where))),
    findUnique: vi.fn(async ({ where }) => systemRows.find(r => r.key === where.key) || null),
    create: vi.fn(async ({ data }) => { if (systemRows.some(r => r.key === data.key)) throw Object.assign(new Error('duplicate'), { code: 'P2002' }); systemRows.push(data); return data; }),
    upsert: vi.fn(async ({ where, create, update }) => { const row = systemRows.find(r => r.key === where.key); if (row) { Object.assign(row, update); return row; } systemRows.push(create); return create; }),
    update: vi.fn(async ({ where, data }) => Object.assign(systemRows.find(r => r.key === where.key), data)),
    deleteMany: vi.fn(async ({ where }) => { const before = systemRows.length; systemRows = systemRows.filter(r => !matches(r, where)); return { count: before - systemRows.length }; }),
  };
  prisma.tenantSetting = {
    findMany: vi.fn(async ({ where }) => tenantRows.filter(row => matches(row, where))),
    findUnique: vi.fn(async ({ where }) => tenantRows.find(r => matches(r, where.tenantId_key)) || null),
    upsert: vi.fn(async ({ where, create, update }) => { const row = tenantRows.find(r => matches(r, where.tenantId_key)); if (row) { Object.assign(row, update); return row; } tenantRows.push(create); return create; }),
    deleteMany: vi.fn(async ({ where }) => { const before = tenantRows.length; tenantRows = tenantRows.filter(r => !matches(r, where)); return { count: before - tenantRows.length }; }),
  };
  vi.stubGlobal('fetch', vi.fn(async url => ({ ok: true, json: async () => ({ ok: true, result: url.endsWith('getMe') ? { id: config.botId, username: config.username, is_bot: true } : url.endsWith('getChatMember') ? { status: 'administrator', can_post_messages: true } : true }) })));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const updateFor = (code, id = -100123456) => ({ channel_post: { text: code, chat: { id, type: 'channel', title: 'Sales team' } } });

test('Super Admin saves a verified bot, registers secret-protected updates and redacts credentials', async () => {
  const result = await bot.saveConfig({ botToken: token, webhookUrl: config.webhookUrl }, 'superadmin');
  expect(result).toMatchObject({ configured: true, username: 'CrmBot' });
  expect(JSON.stringify(result)).not.toContain('encryptedToken');
  expect(JSON.stringify(result)).not.toContain('webhookSecret');
  const stored = JSON.parse(systemRows.find(row => row.key === `${bot.CONFIG_KEY}.${config.botId}`).value);
  expect(alerts.decrypt(stored.encryptedToken)).toBe(token);
  const call = fetch.mock.calls.find(([url]) => url.endsWith('setWebhook'));
  expect(JSON.parse(call[1].body)).toMatchObject({ secret_token: 'secret', allowed_updates: ['channel_post'] });
  expect(stored.webhookUrl).toBe(`${config.webhookUrl}/${config.botId}`);
});
test('failed registration restores prior configuration and never exposes a token', async () => {
  const prior = systemRows[0].value;
  fetch.mockImplementation(async url => {
    if (url.endsWith('setWebhook')) throw new Error(token);
    return { ok: true, json: async () => ({ ok: true, result: { id: config.botId, username: 'CrmBot', is_bot: true } }) };
  });
  await expect(bot.saveConfig({ botToken: token, webhookUrl: config.webhookUrl }, 'admin')).rejects.toThrow('Telegram could not');
  expect(systemRows[0].value).toBe(prior);
});
test('validates webhook addresses and authenticates incoming updates', async () => {
  await expect(bot.saveConfig({ botToken: token, webhookUrl: 'http://localhost:5000/api/telegram-alerts/webhook' }, 'a')).rejects.toThrow('public HTTPS');
  expect(bot.validSecret(config, 'secret')).toBe(true);
  expect(bot.validSecret(config, undefined)).toBe(false);
  expect(bot.validSecret(config, 'wrong')).toBe(false);
});
test('generates expiring tenant-owned codes, rotates them and consumes them exactly once', async () => {
  const old = await bot.createLink(1);
  const link = await bot.createLink(1);
  expect(await bot.handleUpdate(updateFor(old.code), config)).toEqual({ matched: false });
  expect((await bot.linkStatus(1)).code).toBe(link.code);
  expect((await bot.linkStatus(2)).code).toBe(null);
  expect(await bot.handleUpdate(updateFor(link.code), config)).toEqual({ matched: true });
  expect(await bot.handleUpdate(updateFor(link.code), config)).toEqual({ matched: false });
  const row = tenantRows.find(r => r.key.startsWith(alerts.PREFIX));
  const channel = JSON.parse(row.value);
  expect(row.tenantId).toBe(1);
  expect(channel).toMatchObject({ platformBot: true, name: 'Sales team', enabled: false, chatId: '-100123456' });
  expect(channel).not.toHaveProperty('encryptedToken');
  expect((await bot.linkStatus(1)).code).toBe(null);
});
test('ignores expired codes, private messages, edited posts and other verticals', async () => {
  const link = await bot.createLink(1);
  expect(await bot.handleUpdate({ message: updateFor(link.code).channel_post }, config)).toEqual({ matched: false });
  expect(await bot.handleUpdate({ edited_channel_post: updateFor(link.code).channel_post }, config)).toEqual({ matched: false });
  prisma.tenant.findUnique.mockResolvedValue({ vertical: 'wellness' });
  expect(await bot.handleUpdate(updateFor(link.code), config)).toEqual({ matched: false });
  prisma.tenant.findUnique.mockResolvedValue({ vertical: 'generic' });
  const row = systemRows.find(r => r.key === bot.codeKey(link.code));
  row.value = JSON.stringify({ ...JSON.parse(row.value), expiresAt: '2000-01-01T00:00:00.000Z' });
  expect(await bot.handleUpdate(updateFor(link.code), config)).toEqual({ matched: false });
});
test('requires bot posting permissions without consuming the code', async () => {
  const link = await bot.createLink(1);
  fetch.mockResolvedValue({ ok: true, json: async () => ({ ok: true, result: { status: 'member' } }) });
  expect(await bot.handleUpdate(updateFor(link.code), config)).toEqual({ matched: false });
  expect((await bot.linkStatus(1)).code).toBe(link.code);
});
test('prevents a second tenant claiming a connected channel and preserves conditions on relinking', async () => {
  const link = await bot.createLink(1);
  await bot.handleUpdate(updateFor(link.code), config);
  const channelRow = tenantRows.find(r => r.key.startsWith(alerts.PREFIX));
  channelRow.value = JSON.stringify({ ...JSON.parse(channelRow.value), template: 'Existing template', enabled: true });
  const second = await bot.createLink(2);
  expect(await bot.handleUpdate(updateFor(second.code), config)).toEqual({ matched: false });
  const again = await bot.createLink(1);
  expect(await bot.handleUpdate(updateFor(again.code), config)).toEqual({ matched: true });
  expect(JSON.parse(channelRow.value).template).toBe('Existing template');
  expect(await bot.disconnect(2, channelRow.key)).toBe(false);
  expect(await bot.disconnect(1, channelRow.key)).toBe(true);
  expect(await bot.handleUpdate(updateFor(second.code), config)).toEqual({ matched: true });
});
test('platform channels send using the shared bot and tenant edits cannot change destinations', async () => {
  const previous = { platformBot: true, botId: config.botId, chatId: '-100123456', linkedAt: 'today' };
  const channel = alerts.normalize({ name: 'Sales', chatId: '-999', botToken: token, template: '{{name}}', events: ['contact.created'], filters: [], matchMode: 'all', enabled: true }, previous);
  expect(channel.chatId).toBe(previous.chatId);
  expect(channel).not.toHaveProperty('encryptedToken');
  await alerts.send(channel, 'Hello');
  expect(fetch.mock.calls[0][0]).toContain(`/bot${token}/sendMessage`);
});
test('multiple saved bots get separate webhook paths and codes cannot cross bot identities', async () => {
  const second = { ...config, botId: 987654321, username: 'SecondBot', encryptedToken: alerts.encrypt('987654321:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456'), webhookSecret: 'second-secret' };
  systemRows.push({ key: `${bot.CONFIG_KEY}.${second.botId}`, value: JSON.stringify(second) });
  expect((await bot.listConfigs()).map(c => c.username)).toEqual(['CrmBot', 'SecondBot']);
  const firstLink = await bot.createLink(1, config.botId);
  const secondLink = await bot.createLink(1, second.botId);
  expect((await bot.createLink(1, second.botId, true)).code).toBe(secondLink.code);
  expect((await bot.linkStatus(1, config.botId)).code).toBe(firstLink.code);
  expect(await bot.handleUpdate(updateFor(firstLink.code), second)).toEqual({ matched: false });
  expect(await bot.handleUpdate(updateFor(firstLink.code), config)).toEqual({ matched: true });
  expect(await bot.handleUpdate(updateFor(secondLink.code, -100987654), second)).toEqual({ matched: true });
  expect(tenantRows.filter(row => row.key.startsWith(alerts.PREFIX))).toHaveLength(2);
  expect(bot.validSecret(second, config.webhookSecret)).toBe(false);
});
test('adding another bot preserves the existing bot and uses its own token and webhook', async () => {
  const secondId = 987654321;
  fetch.mockImplementation(async url => ({ ok: true, json: async () => ({ ok: true, result: url.endsWith('getMe') ? { id: secondId, username: 'SecondBot', is_bot: true } : true }) }));
  await bot.saveConfig({ botToken: '987654321:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456', webhookUrl: config.webhookUrl }, 'admin');
  expect((await bot.getConfig(config.botId)).username).toBe('CrmBot');
  const second = await bot.getConfig(secondId);
  expect(second.username).toBe('SecondBot');
  expect(second.webhookUrl).toBe(`${config.webhookUrl}/${secondId}`);
  expect(second.webhookSecret).not.toBe(config.webhookSecret);
});
test('deleting a bot removes its webhook, tenant channels, pending links and bindings only', async () => {
  const botId = config.botId;
  const otherBotId = 987654321;
  const otherConfig = { ...config, botId: otherBotId, username: 'SecondBot', encryptedToken: alerts.encrypt('987654321:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456') };
  systemRows = [
    { key: `${bot.CONFIG_KEY}.${botId}`, value: JSON.stringify(config) },
    { key: `${bot.CONFIG_KEY}.${otherBotId}`, value: JSON.stringify(otherConfig) },
  ];
  const linkedCode = `CRM-${'A'.repeat(24)}`;
  const linkedChannelKey = `${alerts.PREFIX}linked-${botId}--100123456`;
  const otherChannelKey = `${alerts.PREFIX}linked-${otherBotId}--100987654`;
  const pendingLink = { tenantId: 1, botId, code: linkedCode, expiresAt: new Date(Date.now() + 60000).toISOString() };
  tenantRows = [
    { tenantId: 1, key: linkedChannelKey, value: JSON.stringify({ platformBot: true, botId, chatId: '-100123456' }) },
    { tenantId: 1, key: otherChannelKey, value: JSON.stringify({ platformBot: true, botId: otherBotId, chatId: '-100987654' }) },
    { tenantId: 1, key: `${bot.LINK_KEY}.${botId}`, value: JSON.stringify(pendingLink) },
  ];
  systemRows.push(
    { key: bot.codeKey(linkedCode), value: JSON.stringify(pendingLink), category: 'telegram-link' },
    { key: `telegram.chat.${botId}.-100123456`, value: '1', category: 'telegram-binding' },
  );

  const result = await bot.deleteConfig(botId);

  expect(result).toMatchObject({ deleted: true, botId, username: 'CrmBot', webhookRemoved: true, disconnectedChannels: 1 });
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining(`/bot${token}/deleteWebhook`), expect.objectContaining({ method: 'POST' }));
  expect(systemRows.some(row => row.key === `${bot.CONFIG_KEY}.${botId}`)).toBe(false);
  expect(systemRows.some(row => row.key === bot.codeKey(linkedCode))).toBe(false);
  expect(systemRows.some(row => row.key.startsWith(`telegram.chat.${botId}.`))).toBe(false);
  expect(systemRows.some(row => row.key === `${bot.CONFIG_KEY}.${otherBotId}`)).toBe(true);
  expect(tenantRows.some(row => row.key === linkedChannelKey || row.key === `${bot.LINK_KEY}.${botId}`)).toBe(false);
  expect(tenantRows.some(row => row.key === otherChannelKey)).toBe(true);
});
test('bot deletion keeps local configuration when Telegram cannot remove its webhook', async () => {
  fetch.mockResolvedValue({ ok: false, json: async () => ({ ok: false }) });
  await expect(bot.deleteConfig(config.botId)).rejects.toThrow('could not remove this bot webhook');
  expect(systemRows.some(row => row.key === bot.CONFIG_KEY)).toBe(true);
});
test('bot deletion returns not found for an unknown bot', async () => {
  await expect(bot.deleteConfig(999999999)).rejects.toMatchObject({ status: 404, code: 'TELEGRAM_LINK_ERROR' });
});
test('acknowledges successful channel linking once, using the selected bot', async () => {
  const link = await bot.createLink(1, config.botId);
  const update = updateFor(link.code);
  await bot.handleUpdate(update, config);
  await bot.handleUpdate(update, config);
  const sends = fetch.mock.calls.filter(([url]) => url.endsWith('/sendMessage'));
  expect(sends).toHaveLength(1);
  expect(sends[0][0]).toContain(`/bot${token}/sendMessage`);
  const message = JSON.parse(sends[0][1].body);
  expect(message.chat_id).toBe('-100123456');
  expect(message.text).toContain('Channel connected successfully');
  expect(message.text).toContain('Alerts are currently paused');
  expect(message.text).not.toContain(link.code);
});
test('relink acknowledgement reflects existing enabled alerts without changing conditions', async () => {
  const link = await bot.createLink(1);
  await bot.handleUpdate(updateFor(link.code), config);
  const row = tenantRows.find(row => row.key.startsWith(alerts.PREFIX));
  row.value = JSON.stringify({ ...JSON.parse(row.value), enabled: true, template: 'Saved template' });
  const again = await bot.createLink(1);
  await bot.handleUpdate(updateFor(again.code), config);
  const sends = fetch.mock.calls.filter(([url]) => url.endsWith('/sendMessage'));
  expect(JSON.parse(sends[1][1].body).text).toContain('Lead alerts are enabled');
  expect(JSON.parse(row.value).template).toBe('Saved template');
});
test('acknowledgement failure preserves the committed connection and consumed code', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const link = await bot.createLink(1);
  fetch.mockImplementation(async url => {
    if (url.endsWith('/sendMessage')) throw new Error('unavailable');
    return { ok: true, json: async () => ({ ok: true, result: { status: 'administrator', can_post_messages: true } }) };
  });
  expect(await bot.handleUpdate(updateFor(link.code), config)).toEqual({ matched: true });
  expect(tenantRows.some(row => row.key.startsWith(alerts.PREFIX))).toBe(true);
  expect(await bot.handleUpdate(updateFor(link.code), config)).toEqual({ matched: false });
});

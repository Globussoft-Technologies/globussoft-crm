const crypto = require('crypto');
const prisma = require('./prisma');
const alerts = require('./telegramAlerts');
const { sanitizeText } = require('./sanitizeJson');
const CONFIG_KEY = 'generic.telegram.bot';
const LINK_KEY = 'generic.telegram.link';
const WEBHOOK_PATH = '/api/telegram-alerts/webhook';
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const codeKey = code => `telegram.link.${digest(code)}`;
const bindingKey = (botId, chatId) => `telegram.chat.${botId}.${chatId}`;
const configKey = botId => `${CONFIG_KEY}.${botId}`;
const linkKey = botId => `${LINK_KEY}.${botId}`;
function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  error.code = 'TELEGRAM_LINK_ERROR';
  throw error;
}
async function listConfigs() {
  const [legacy, rows] = await Promise.all([
    prisma.systemSetting.findUnique({ where: { key: CONFIG_KEY } }),
    prisma.systemSetting.findMany({ where: { key: { startsWith: `${CONFIG_KEY}.` } }, orderBy: { createdAt: 'asc' } }),
  ]);
  const configs = new Map();
  for (const row of [legacy, ...rows].filter(Boolean)) {
    const config = JSON.parse(row.value);
    configs.set(config.botId, config);
  }
  return [...configs.values()];
}
async function getConfig(botId) {
  if (botId) {
    const row = await prisma.systemSetting.findUnique({ where: { key: configKey(botId) } });
    if (row) return JSON.parse(row.value);
  }
  const legacy = await prisma.systemSetting.findUnique({ where: { key: CONFIG_KEY } });
  if (legacy) {
    const config = JSON.parse(legacy.value);
    if (!botId || config.botId === Number(botId)) return config;
  }
  return botId ? null : (await listConfigs())[0] || null;
}
function publicConfig(config) {
  return { configured: Boolean(config?.encryptedToken), username: config?.username || '', botId: config?.botId || null, webhookUrl: config?.webhookUrl || '' };
}
async function api(token, method, body = {}, failureMessage) {
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error('rejected');
    return data.result;
  } catch { fail(failureMessage || 'Telegram could not complete the request. Check the bot token, channel permissions and public HTTPS webhook address.', 502); }
}
async function saveConfig(body, username) {
  const selected = body.botId ? await getConfig(body.botId) : null;
  const token = body.botToken ? String(body.botToken).trim() : selected?.encryptedToken ? alerts.decrypt(selected.encryptedToken) : '';
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,200}$/.test(token)) fail('Enter a valid Telegram bot token');
  let url;
  try { url = new URL(body.webhookUrl); } catch { fail('Enter the public HTTPS webhook URL'); }
  if (url.protocol !== 'https:' || !new RegExp(`^${WEBHOOK_PATH}(?:/\\d+)?/?$`).test(url.pathname) || url.username || url.password || url.search || url.hash || /^(localhost|127\.|\[?::1\]?)/i.test(url.hostname)) fail(`Webhook URL must be public HTTPS and end with ${WEBHOOK_PATH}`);
  const bot = await module.exports.api(token, 'getMe');
  if (!bot?.id || !bot?.username || !bot.is_bot) fail('The token must belong to a Telegram bot');
  if (body.botId && Number(body.botId) !== bot.id) fail('This token belongs to a different bot. Use Add bot to save it separately.');
  const previous = await getConfig(bot.id);
  const key = configKey(bot.id);
  const storedPrevious = await prisma.systemSetting.findUnique({ where: { key } });
  url.pathname = `${WEBHOOK_PATH}/${bot.id}`;
  const webhookSecret = previous?.webhookSecret || crypto.randomBytes(32).toString('hex');
  const config = { botId: bot.id, username: bot.username, encryptedToken: alerts.encrypt(token), webhookUrl: url.toString(), webhookSecret };
  // Persist before registration: Telegram can deliver updates as soon as setWebhook succeeds.
  await prisma.systemSetting.upsert({ where: { key }, create: { key, value: JSON.stringify(config), category: 'telegram', updatedBy: username }, update: { value: JSON.stringify(config), updatedBy: username } });
  try {
    await module.exports.api(token, 'setWebhook', { url: config.webhookUrl, secret_token: webhookSecret, allowed_updates: ['channel_post'], drop_pending_updates: false });
  } catch (error) {
    if (storedPrevious) await prisma.systemSetting.update({ where: { key }, data: { value: storedPrevious.value } });
    else await prisma.systemSetting.deleteMany({ where: { key } });
    throw error;
  }
  return publicConfig(config);
}
function parseSettingValue(row) {
  try { return JSON.parse(row.value); } catch { return null; }
}
async function deleteConfig(botId) {
  const idText = String(botId);
  const id = Number(idText);
  if (!/^\d{5,20}$/.test(idText) || !Number.isSafeInteger(id)) fail('Enter a valid Telegram bot ID');

  const dedicatedRow = await prisma.systemSetting.findUnique({ where: { key: configKey(id) } });
  const legacyRow = dedicatedRow ? null : await prisma.systemSetting.findUnique({ where: { key: CONFIG_KEY } });
  const storedRow = dedicatedRow || (legacyRow && Number(parseSettingValue(legacyRow)?.botId) === id ? legacyRow : null);
  const config = storedRow ? parseSettingValue(storedRow) : null;
  if (!config?.encryptedToken || Number(config.botId) !== id) fail('Telegram bot configuration was not found', 404);

  const token = alerts.decrypt(config.encryptedToken);
  await module.exports.api(token, 'deleteWebhook', { drop_pending_updates: false }, 'Telegram could not remove this bot webhook. Check the bot token and try again.');

  let cleanup;
  try {
    cleanup = await prisma.$transaction(async tx => {
      const removedConfig = await tx.systemSetting.deleteMany({ where: { key: storedRow.key, value: storedRow.value } });
      if (!removedConfig.count) fail('Telegram bot configuration changed during deletion. Refresh and try again.', 409);

      const [tenantLinks, tenantChannels, pendingCodes, bindings] = await Promise.all([
        tx.tenantSetting.findMany({ where: { OR: [{ key: LINK_KEY }, { key: { startsWith: `${LINK_KEY}.` } }] } }),
        tx.tenantSetting.findMany({ where: { key: { startsWith: alerts.PREFIX } } }),
        tx.systemSetting.findMany({ where: { category: 'telegram-link' } }),
        tx.systemSetting.findMany({ where: { key: { startsWith: `telegram.chat.${id}.` } } }),
      ]);

      const linksToRemove = tenantLinks.filter(row => Number(parseSettingValue(row)?.botId) === id);
      const channelsToRemove = tenantChannels.filter(row => {
        const channel = parseSettingValue(row);
        return channel?.platformBot === true && Number(channel.botId) === id;
      });
      const codesToRemove = pendingCodes.filter(row => Number(parseSettingValue(row)?.botId) === id);

      const tenantRecordsToRemove = [...linksToRemove, ...channelsToRemove];
      const tenantDelete = tenantRecordsToRemove.length
        ? await tx.tenantSetting.deleteMany({
          where: { OR: tenantRecordsToRemove.map(row => ({ tenantId: row.tenantId, key: row.key })) },
        })
        : { count: 0 };
      const codeDelete = codesToRemove.length
        ? await tx.systemSetting.deleteMany({ where: { key: { in: codesToRemove.map(row => row.key) } } })
        : { count: 0 };
      const bindingDelete = bindings.length
        ? await tx.systemSetting.deleteMany({ where: { key: { startsWith: `telegram.chat.${id}.` } } })
        : { count: 0 };

      return {
        disconnectedChannels: channelsToRemove.length,
        deletedRowCount: removedConfig.count + tenantDelete.count + codeDelete.count + bindingDelete.count,
      };
    });
  } catch (error) {
    await module.exports.api(token, 'setWebhook', {
      url: config.webhookUrl,
      secret_token: config.webhookSecret,
      allowed_updates: ['channel_post'],
      drop_pending_updates: false,
    }, 'Telegram could not restore the webhook after deletion failed.')
      .catch(restoreError => console.error('[TelegramBot] webhook restore failed after delete error:', restoreError.message));
    throw error;
  }

  return { deleted: true, botId: id, username: config.username, webhookRemoved: true, ...cleanup };
}
async function linkStatus(tenantId, botId) {
  const configs = await listConfigs();
  const config = botId ? configs.find(c => c.botId === Number(botId)) : configs[0];
  let row = config ? await prisma.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: linkKey(config.botId) } } }) : null;
  // Existing shared-bot codes and connections remain valid during migration.
  if (!row) row = await prisma.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key: LINK_KEY } } });
  const link = row ? JSON.parse(row.value) : null;
  return { configured: Boolean(config?.encryptedToken), botId: config?.botId || null, username: config?.username || '', bots: configs.map(c => ({ botId: c.botId, username: c.username })), code: link && link.botId === config?.botId && new Date(link.expiresAt) > new Date() ? link.code : null, expiresAt: link?.expiresAt || null };
}
async function createLink(tenantId, botId, reuse = false) {
  const config = await getConfig(botId);
  if (!config?.encryptedToken) fail('Ask Super Admin to configure the Telegram bot first', 409);
  if (reuse) {
    const status = await linkStatus(tenantId, config.botId);
    if (status.code) return status;
  }
  const key = linkKey(config.botId);
  const code = `CRM-${crypto.randomBytes(12).toString('hex').toUpperCase()}`;
  const link = { code, tenantId, botId: config.botId, expiresAt: new Date(Date.now() + 30 * 60000).toISOString() };
  await prisma.$transaction(async tx => {
    const previous = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key } } });
    if (previous) await tx.systemSetting.deleteMany({ where: { key: codeKey(JSON.parse(previous.value).code) } });
    // Expired codes have no useful history and should not accumulate indefinitely.
    await tx.systemSetting.deleteMany({ where: { category: 'telegram-link', updatedAt: { lt: new Date(Date.now() - 30 * 60000) } } });
    await tx.systemSetting.create({ data: { key: codeKey(code), value: JSON.stringify(link), category: 'telegram-link' } });
    await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId, key } }, create: { tenantId, key, value: JSON.stringify(link), category: 'telegram' }, update: { value: JSON.stringify(link) } });
  });
  return { configured: true, botId: config.botId, username: config.username, code, expiresAt: link.expiresAt };
}
function validSecret(config, supplied) {
  if (typeof supplied !== 'string' || !config?.webhookSecret) return false;
  const a = Buffer.from(config.webhookSecret);
  const b = Buffer.from(supplied);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function handleUpdate(update, config) {
  // A channel post proves the code was posted by someone allowed to publish there.
  // Private messages, group-member messages and edited posts never bind channels.
  const post = update?.channel_post;
  const code = String(post?.text || post?.caption || '').trim().toUpperCase();
  if (!/^CRM-[A-F0-9]{24}$/.test(code) || post?.chat?.type !== 'channel' || !Number.isSafeInteger(post.chat.id)) return { matched: false };
  const row = await prisma.systemSetting.findUnique({ where: { key: codeKey(code) } });
  if (!row) return { matched: false };
  const link = JSON.parse(row.value);
  if (link.botId !== config.botId || new Date(link.expiresAt) <= new Date()) return { matched: false };
  const tenant = await prisma.tenant.findUnique({ where: { id: link.tenantId }, select: { vertical: true } });
  if (tenant?.vertical !== 'generic') return { matched: false };
  const chatId = String(post.chat.id);
  const member = await module.exports.api(alerts.decrypt(config.encryptedToken), 'getChatMember', { chat_id: chatId, user_id: config.botId });
  if (member.status !== 'administrator' || member.can_post_messages !== true) return { matched: false };
  const channelId = `linked-${config.botId}-${chatId}`;
  const key = `${alerts.PREFIX}${channelId}`;
  const configValue = { name: sanitizeText(post.chat.title || 'Telegram channel').slice(0, 100), chatId, platformBot: true, botId: config.botId, botUsername: config.username, linkedAt: new Date().toISOString(), enabled: false, filters: [], matchMode: 'all', events: ['contact.created'], template: alerts.DEFAULT_TEMPLATE };
  let matched = false;
  let alertsEnabled = false;
  try {
    matched = await prisma.$transaction(async tx => {
      const binding = await tx.systemSetting.findUnique({ where: { key: bindingKey(config.botId, chatId) } });
      if (binding && Number(binding.value) !== link.tenantId) return false;
      const consumed = await tx.systemSetting.deleteMany({ where: { key: row.key, value: row.value } });
      if (!consumed.count) return false;
      if (!binding) await tx.systemSetting.create({ data: { key: bindingKey(config.botId, chatId), value: String(link.tenantId), category: 'telegram-binding' } });
      const saved = await tx.tenantSetting.upsert({ where: { tenantId_key: { tenantId: link.tenantId, key } }, create: { tenantId: link.tenantId, key, value: JSON.stringify(configValue), category: 'telegram' }, update: {} });
      alertsEnabled = JSON.parse(saved.value).enabled === true;
      await tx.tenantSetting.deleteMany({ where: { tenantId: link.tenantId, key: LINK_KEY, value: row.value } });
      await tx.tenantSetting.deleteMany({ where: { tenantId: link.tenantId, key: linkKey(config.botId), value: row.value } });
      return true;
    });
  } catch (error) {
    if (['P2002', 'P2034'].includes(error.code)) return { matched: false };
    throw error;
  }
  // Confirm only after the binding commits. Consumed codes cannot send the
  // acknowledgement again when Telegram retries or the code is reposted.
  if (matched) {
    const text = 'Channel connected successfully to Globussoft CRM.\n\n' + (alertsEnabled
      ? 'Lead alerts are enabled and will follow this channel\'s saved conditions and message template.'
      : 'Alerts are currently paused. Open CRM > Marketing & Automation > Telegram Alerts, edit this channel\'s conditions and message template, then enable alerts.');
    try {
      await module.exports.api(alerts.decrypt(config.encryptedToken), 'sendMessage', { chat_id: chatId, text });
    } catch {
      // A confirmation failure must not roll back a valid channel connection.
      console.warn('[TelegramAlerts] Channel linked, but its acknowledgement could not be delivered');
    }
  }
  return { matched };
}
async function disconnect(tenantId, key) {
  return prisma.$transaction(async tx => {
    const row = await tx.tenantSetting.findUnique({ where: { tenantId_key: { tenantId, key } } });
    if (!row) return false;
    const channel = JSON.parse(row.value);
    await tx.tenantSetting.deleteMany({ where: { tenantId, key } });
    if (channel.platformBot) await tx.systemSetting.deleteMany({ where: { key: bindingKey(channel.botId, channel.chatId), value: String(tenantId) } });
    return true;
  });
}
module.exports = { CONFIG_KEY, LINK_KEY, WEBHOOK_PATH, codeKey, listConfigs, getConfig, publicConfig, api, saveConfig, deleteConfig, linkStatus, createLink, validSecret, handleUpdate, disconnect };

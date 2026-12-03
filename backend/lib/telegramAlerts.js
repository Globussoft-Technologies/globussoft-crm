const crypto = require('crypto');
const prisma = require('./prisma');
const { sanitizeText } = require('./sanitizeJson');

const PREFIX = 'generic.telegram.channel.';
const CONTACT_FIELDS = ['id', 'name', 'email', 'phone', 'whatsappPhone', 'company', 'title', 'status', 'source', 'medium', 'industry', 'companySize', 'aiScore', 'lifecycleStageKey', 'interestedPlotArea', 'assignedToId', 'createdAt', 'updatedAt', 'website', 'linkedin', 'subBrand', 'note', 'stateCode', 'firstTouchSource', 'lastTouchSource', 'treatmentOfInterest', 'birthDate', 'anniversary', 'gst', 'billingStateCode', 'callifiedCampaignId', 'callifiedLeadStatus', 'tagsJson'];
const FIELDS = [...CONTACT_FIELDS.filter(key => key !== 'tagsJson'), 'assignedTo', 'createdBy', 'updatedBy', 'webForm', 'lastUpdated', 'firstName', 'lastName', 'tags', 'campaign', 'callStatus', 'callifiedAi', 'callifiedScore', 'location', 'pickupLocation', 'plotAssign', 'overallPickupStatus', 'pageUrl', 'pageTitle', 'pageSource', 'referrerUrl', 'landingPageUrl', 'currentDomain', 'formName', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_id', 'utm_term', 'utm_content', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'fbc', 'fbp', 'campaign_id', 'adset_id', 'ad_id', 'campaign_name', 'adset_name', 'ad_name', 'placement', 'site_source_name', 'submittedAt', 'browser', 'operatingSystem', 'deviceType'];
const OPS = ['eq', 'neq', 'contains', 'in', 'exists', 'missing', 'gt', 'lt'];
const EVENTS = ['contact.created', 'contact.updated'];
const DEFAULT_TEMPLATE = 'Lead alert: {{name}}\nPhone: {{phone}}\nEmail: {{email}}\nSource: {{source}}\nStatus: {{status}}';

function credentialKey() {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is required for Telegram credential encryption');
  return crypto.createHash('sha256').update(`generic-telegram:${process.env.JWT_SECRET}`).digest();
}
function encrypt(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', credentialKey(), iv);
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(v => v.toString('hex')).join(':');
}
function decrypt(token) {
  const [iv, tag, data] = token.split(':').map(v => Buffer.from(v, 'hex'));
  const cipher = crypto.createDecipheriv('aes-256-gcm', credentialKey(), iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
}
function fieldValue(lead, field) {
  if (field.startsWith('customFields.')) return lead.customFields?.[field.slice(13)];
  if (field === 'lastUpdated') return lead.updatedAt;
  if (field === 'campaign') return lead.callifiedCampaignId;
  if (field === 'callStatus') return lead.callifiedLeadStatus;
  return FIELDS.includes(field) ? lead[field] : undefined;
}
function display(value) {
  if (value instanceof Date) return value.toISOString();
  return Array.isArray(value) ? value.join(', ') : String(value ?? '');
}
function matches(channel, lead) {
  const results = channel.filters.map(({ field, op, value }) => {
    const actual = fieldValue(lead, field);
    const present = actual !== null && actual !== undefined && display(actual).trim() !== '';
    const a = display(actual).toLowerCase();
    const b = display(value).toLowerCase();
    switch (op) {
      case 'exists': return present;
      case 'missing': return !present;
      case 'eq': return present && a === b;
      case 'neq': return present && a !== b;
      case 'contains': return present && a.includes(b);
      case 'in': return present && b.split(',').map(v => v.trim()).includes(a);
      case 'gt': return present && Number.isFinite(Number(actual)) && Number(actual) > Number(value);
      case 'lt': return present && Number.isFinite(Number(actual)) && Number(actual) < Number(value);
      default: return false;
    }
  });
  return !results.length || (channel.matchMode === 'any' ? results.some(Boolean) : results.every(Boolean));
}
function render(template, lead) {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, field) => display(fieldValue(lead, field))).slice(0, 4096) || 'Lead alert';
}
function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  error.code = 'INVALID_TELEGRAM_CONFIG';
  throw error;
}
function normalize(body, previous = {}) {
  const name = sanitizeText(String(body.name || '')).trim();
  const chatId = String(previous.platformBot ? previous.chatId : body.chatId || previous.chatId || '').trim();
  const template = sanitizeText(String(body.template || '')).trim();
  if (!name || name.length > 100) invalid('Channel name is required (maximum 100 characters)');
  if (!/^(?:-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/.test(chatId)) invalid('Enter a numeric chat ID or @channel_username');
  if (!template || template.length > 4096) invalid('Template must contain 1–4096 characters');
  if (!Array.isArray(body.events) || !body.events.length || body.events.some(v => !EVENTS.includes(v))) invalid('Select lead created or lead updated');
  if (!['all', 'any'].includes(body.matchMode)) invalid('Invalid filter match mode');
  if (typeof body.enabled !== 'boolean') invalid('Enabled must be boolean');
  if (!Array.isArray(body.filters) || body.filters.length > 50) invalid('Maximum 50 filters per channel');
  const filters = body.filters.map(f => {
    if (!f || typeof f.field !== 'string' || !(FIELDS.includes(f.field) || /^customFields\.[a-zA-Z0-9_-]{1,100}$/.test(f.field)) || !OPS.includes(f.op)) invalid('Invalid filter field or operator');
    const value = sanitizeText(String(f.value ?? '')).trim();
    if (!['exists', 'missing'].includes(f.op) && !value) invalid('Filter value is required');
    if (value.length > 1000 || (['gt', 'lt'].includes(f.op) && !Number.isFinite(Number(value)))) invalid('Invalid filter value');
    return { field: f.field, op: f.op, value };
  });
  for (const tag of template.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) {
    if (!FIELDS.includes(tag[1]) && !/^customFields\.[a-zA-Z0-9_-]{1,100}$/.test(tag[1])) invalid(`Unsupported template field: ${tag[1]}`);
  }
  let encryptedToken = previous.encryptedToken;
  if (body.botToken && !previous.platformBot) {
    if (typeof body.botToken !== 'string' || !/^\d{5,20}:[A-Za-z0-9_-]{20,200}$/.test(body.botToken.trim())) invalid('Invalid Telegram bot token');
    encryptedToken = encrypt(body.botToken.trim());
  }
  if (!encryptedToken && !previous.platformBot) invalid('Bot token is required');
  const config = { name, chatId, template, events: [...new Set(body.events)], matchMode: body.matchMode, enabled: body.enabled, filters,
    ...(previous.platformBot ? { platformBot: true, botId: previous.botId, botUsername: previous.botUsername, linkedAt: previous.linkedAt } : { encryptedToken }) };
  if (Buffer.byteLength(JSON.stringify(config), 'utf8') > 60000) invalid('Channel configuration is too large; shorten the filters or template');
  return config;
}
function publicChannel(row) {
  const { encryptedToken, ...config } = JSON.parse(row.value);
  return { ...config, channelId: row.key.slice(PREFIX.length), hasBotToken: Boolean(encryptedToken) };
}
async function send(channel, text) {
  let response;
  try {
    let encryptedToken = channel.encryptedToken;
    if (channel.platformBot) {
      const platform = await require('./telegramBot').getConfig(channel.botId);
      if (!platform || platform.botId !== channel.botId) throw new Error('Bot unavailable');
      encryptedToken = platform.encryptedToken;
    }
    response = await fetch(`https://api.telegram.org/bot${decrypt(encryptedToken)}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: channel.chatId, text, link_preview_options: { is_disabled: true } }),
      signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error('rejected');
  } catch {
    throw new Error(`Telegram delivery failed${response ? ` (HTTP ${response.status})` : ''}. Check the bot token, chat ID and bot posting permissions.`);
  }
}
async function processEvent(eventName, payload, tenantId) {
  if (!EVENTS.includes(eventName) || !tenantId || !payload?.contactId) return;
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { vertical: true } });
  if (tenant?.vertical !== 'generic') return;
  const rows = await prisma.tenantSetting.findMany({ where: { tenantId, key: { startsWith: PREFIX } } });
  const channels = rows.map(row => JSON.parse(row.value)).filter(c => c.enabled && c.events.includes(eventName));
  if (!channels.length) return;
  const lead = await prisma.contact.findFirst({
    where: { id: Number(payload.contactId), tenantId, deletedAt: null },
    select: { ...Object.fromEntries(CONTACT_FIELDS.map(field => [field, true])), assignedTo: { select: { name: true, tenantId: true } }, leadCustomFieldValues: { where: { tenantId }, include: { field: true } } },
  });
  if (!lead) return;
  lead.customFields = Object.fromEntries(lead.leadCustomFieldValues.filter(v => v.field.tenantId === tenantId).map(v => {
    let value = v.valueText ?? v.valueNumber ?? v.valueBool ?? v.valueDate;
    if (v.field.fieldType === 'multiselect' && typeof value === 'string') {
      try { value = JSON.parse(value); } catch { /* Preserve legacy text values. */ }
    }
    return [v.field.fieldKey, value];
  }));
  // Reuse the existing Generic Leads hydration for form names, tracking,
  // audit names, call scores and other table-derived values.
  const customFields = lead.customFields;
  // Custom fields also have flat aliases in workflow payloads. Keep native
  // values separate so a custom field named "source" cannot replace Source.
  const nativeValues = Object.fromEntries(CONTACT_FIELDS.filter(field => !['createdAt', 'updatedAt'].includes(field)).map(field => [field, lead[field]]));
  const ownerName = lead.assignedTo?.tenantId === tenantId ? lead.assignedTo.name : '';
  const { hydrateGenericWebhookPayload } = require('./genericWebhookPayload');
  const hydrated = await hydrateGenericWebhookPayload({ contactId: lead.id || Number(payload.contactId) }, tenantId);
  Object.assign(lead, hydrated, nativeValues);
  lead.assignedTo = ownerName;
  lead.customFields = customFields;
  if (!lead.webForm && ['website-form', 'Landing Page'].includes(lead.source)) lead.webForm = 'Landing Page';
  // Each destination is isolated: one unavailable channel cannot block the others.
  for (const channel of channels) {
    if (!matches(channel, lead)) continue;
    try { await module.exports.send(channel, render(channel.template, lead)); }
    catch (error) { console.warn('[TelegramAlerts]', error.message); }
  }
}
module.exports = { PREFIX, FIELDS, OPS, EVENTS, DEFAULT_TEMPLATE, encrypt, decrypt, normalize, publicChannel, matches, render, send, processEvent };

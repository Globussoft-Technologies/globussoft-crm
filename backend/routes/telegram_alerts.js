const express = require('express');
const prisma = require('../lib/prisma');
const alerts = require('../lib/telegramAlerts');
const bot = require('../lib/telegramBot');
const { getAvailableColumns, getDefaultVisibleColumns, normalizeVisibleColumnsForTable } = require('./table_column_preferences');
const router = express.Router();

router.use(async (req, res, next) => {
  if (req.user?.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required', code: 'FORBIDDEN' });
  try {
    const tenant = await prisma.tenant.findUnique({ where: { id: req.user.tenantId }, select: { vertical: true } });
    if (tenant?.vertical !== 'generic') return res.status(403).json({ error: 'Telegram alerts are available only in generic CRM', code: 'GENERIC_ONLY' });
    next();
  } catch (error) { next(error); }
});
const keyFor = id => `${alerts.PREFIX}${id}`;
async function getRow(req) {
  return prisma.tenantSetting.findUnique({ where: { tenantId_key: { tenantId: req.user.tenantId, key: keyFor(req.params.channelId) } } });
}
function failure(res, error) {
  return res.status(error.status || 500).json({ error: error.status ? error.message : 'Unable to process Telegram configuration', code: error.code || 'TELEGRAM_ERROR' });
}
router.get('/', async (req, res) => {
  try {
    const [rows, columns, connection, preference] = await Promise.all([
      prisma.tenantSetting.findMany({ where: { tenantId: req.user.tenantId, key: { startsWith: alerts.PREFIX } }, orderBy: { createdAt: 'asc' } }),
      getAvailableColumns('leads', req.user.tenantId, 'generic'),
      bot.linkStatus(req.user.tenantId, req.query.botId),
      prisma.tableColumnPreference.findUnique({ where: { userId_tableKey: { userId: req.user.userId, tableKey: 'leads' } } }),
    ]);
    let visible = getDefaultVisibleColumns('leads', 'generic');
    if (preference) {
      try { visible = JSON.parse(preference.visibleJson); } catch { visible = []; }
    }
    const byKey = new Map(columns.map(column => [column.key, column]));
    const fields = normalizeVisibleColumnsForTable(visible, columns).filter(key => key !== 'actions').map(key => {
      const column = byKey.get(key);
      return { key: key.startsWith('cf_') ? `customFields.${key.slice(3)}` : key, label: column.label };
    }).filter(field => field.key.startsWith('customFields.') || alerts.FIELDS.includes(field.key));
    res.json({ channels: rows.map(alerts.publicChannel), fields, defaultTemplate: alerts.DEFAULT_TEMPLATE, connection });
  } catch (error) { failure(res, error); }
});
router.post('/link', async (req, res) => {
  try {
    res.json(await bot.createLink(req.user.tenantId, req.body?.botId, req.body?.reuse === true));
  } catch (error) { failure(res, error); }
});
router.post('/', (_req, res) => res.status(409).json({ error: 'Connect your channel by posting a generated linking code in Telegram', code: 'TELEGRAM_LINK_REQUIRED' }));
router.put('/:channelId', async (req, res) => {
  try {
    const row = await getRow(req);
    if (!row) return res.status(404).json({ error: 'Channel not found', code: 'NOT_FOUND' });
    const previous = JSON.parse(row.value);
    // Destination and credentials are integration-owned, never tenant-editable.
    const config = alerts.normalize({ ...req.body, chatId: previous.chatId, botToken: '' }, previous);
    const saved = await prisma.tenantSetting.update({ where: { tenantId_key: { tenantId: req.user.tenantId, key: row.key } }, data: { value: JSON.stringify(config) } });
    res.json(alerts.publicChannel(saved));
  } catch (error) { failure(res, error); }
});
router.delete('/:channelId', async (req, res) => {
  try {
    const removed = await bot.disconnect(req.user.tenantId, keyFor(req.params.channelId));
    if (!removed) return res.status(404).json({ error: 'Channel not found', code: 'NOT_FOUND' });
    res.json({ success: true });
  } catch (error) { failure(res, error); }
});
router.post('/:channelId/test', async (req, res) => {
  try {
    const row = await getRow(req);
    if (!row) return res.status(404).json({ error: 'Channel not found', code: 'NOT_FOUND' });
    await alerts.send(JSON.parse(row.value), 'Globussoft CRM: Telegram test alert. Your channel is connected.');
    res.json({ success: true });
  } catch { res.status(502).json({ error: 'Telegram test failed. Check the bot token, chat ID and bot posting permissions.', code: 'TELEGRAM_DELIVERY_FAILED' }); }
});
module.exports = router;

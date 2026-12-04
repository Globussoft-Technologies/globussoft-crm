const router = require('express').Router();
const bot = require('../lib/telegramBot');
const prisma = require('../lib/prisma');
router.get('/', async (_req, res) => {
  try {
    const configs = await bot.listConfigs();
    res.json({ ...bot.publicConfig(configs[0]), bots: configs.map(bot.publicConfig) });
  }
  catch { res.status(500).json({ error: 'Unable to load Telegram configuration', code: 'TELEGRAM_CONFIG_ERROR' }); }
});
router.put('/', async (req, res) => {
  try { res.json(await bot.saveConfig(req.body, req.superAdmin.username)); }
  catch (error) { res.status(error.status || 500).json({ error: error.status ? error.message : 'Unable to save Telegram configuration', code: error.code || 'TELEGRAM_CONFIG_ERROR' }); }
});
router.delete('/:botId', async (req, res) => {
  const botIdText = String(req.params.botId || '');
  const botId = Number(botIdText);
  if (!/^\d{5,20}$/.test(botIdText) || !Number.isSafeInteger(botId)) {
    return res.status(400).json({ error: 'Invalid Telegram bot ID', code: 'INVALID_TELEGRAM_BOT_ID' });
  }

  let auditEntry;
  try {
    const config = await bot.getConfig(botId);
    if (!config) return res.status(404).json({ error: 'Telegram bot configuration was not found', code: 'TELEGRAM_CONFIG_NOT_FOUND' });
    auditEntry = await prisma.superAdminAuditLog.create({
      data: {
        actor: req.superAdmin.username,
        action: 'TELEGRAM_BOT_DELETE',
        status: 'IN_PROGRESS',
        organizationName: `Telegram bot @${config.username || botId}`,
        reason: 'Super Admin requested removal of the Telegram bot and its connected CRM channel configurations.',
      },
    });

    const result = await bot.deleteConfig(botId);
    await prisma.superAdminAuditLog.update({
      where: { id: auditEntry.id },
      data: { status: 'SUCCEEDED', deletedRowCount: result.deletedRowCount, completedAt: new Date() },
    });
    return res.json({ ...result, auditId: auditEntry.id });
  } catch (error) {
    if (auditEntry) {
      await prisma.superAdminAuditLog.update({
        where: { id: auditEntry.id },
        data: {
          status: 'FAILED',
          errorMessage: String(error.message || 'Telegram bot deletion failed').slice(0, 2000),
          completedAt: new Date(),
        },
      }).catch(auditError => console.error('[super-admin-telegram] could not update deletion audit log:', auditError.message));
    }
    return res.status(error.status || 500).json({
      error: error.status ? error.message : 'Unable to delete Telegram bot',
      code: error.code || 'TELEGRAM_DELETE_ERROR',
    });
  }
});
module.exports = router;

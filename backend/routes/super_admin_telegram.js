const router = require('express').Router();
const bot = require('../lib/telegramBot');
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
module.exports = router;

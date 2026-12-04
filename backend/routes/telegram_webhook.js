const router = require('express').Router();
const bot = require('../lib/telegramBot');
router.post(['/', '/:botId'], async (req, res) => {
  try {
    const config = await bot.getConfig(req.params.botId);
    if (!bot.validSecret(config, req.get('X-Telegram-Bot-Api-Secret-Token'))) return res.status(403).json({ error: 'Invalid Telegram webhook secret', code: 'FORBIDDEN' });
    await bot.handleUpdate(req.body, config);
    res.json({ ok: true });
  } catch { res.status(503).json({ error: 'Unable to process Telegram update', code: 'TELEGRAM_UPDATE_ERROR' }); }
});
module.exports = router;

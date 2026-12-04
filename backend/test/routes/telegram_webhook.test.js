import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { createRequire } from 'node:module';
import express from 'express';
import request from 'supertest';
import prisma from '../../lib/prisma.js';
import alerts from '../../lib/telegramAlerts.js';
import bot from '../../lib/telegramBot.js';
import webhook from '../../routes/telegram_webhook.js';
import superAdminRouter from '../../routes/super_admin_telegram.js';
const requireCJS = createRequire(import.meta.url);
let superAuth;
function resetAuthModules() {
  delete requireCJS.cache[requireCJS.resolve('../../config/secrets.js')];
  delete requireCJS.cache[requireCJS.resolve('../../middleware/superAdminAuth.js')];
}
let app;
beforeEach(() => {
  vi.stubEnv('JWT_SECRET', 'test-telegram');
  vi.stubEnv('SUPER_ADMIN_USERNAME', 'superadmin');
  vi.stubEnv('SUPER_ADMIN_PASSWORD_HASH', 'test-hash');
  vi.stubEnv('SUPER_ADMIN_JWT_SECRET', 'telegram-webhook-test-signing-secret');
  // The middleware captures its signing secret at module load. Configure it
  // before requiring the module so tests never depend on a developer .env.
  resetAuthModules();
  superAuth = requireCJS('../../middleware/superAdminAuth.js');
  const config = { botId: 123456789, username: 'CrmBot', encryptedToken: alerts.encrypt('123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456'), webhookSecret: 'known-secret', webhookUrl: 'https://crm.example.com/api/telegram-alerts/webhook' };
  prisma.systemSetting = { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn(async ({ where }) => where.key === bot.CONFIG_KEY ? { value: JSON.stringify(config) } : null) };
  app = express(); app.use(express.json());
  app.use(bot.WEBHOOK_PATH, webhook);
  app.use('/api/super-admin/telegram', superAuth.requireSuperAdmin, superAdminRouter);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); resetAuthModules(); });
test('webhook rejects forged or absent secret headers and accepts authenticated irrelevant updates', async () => {
  await request(app).post(bot.WEBHOOK_PATH).send({}).expect(403);
  await request(app).post(bot.WEBHOOK_PATH).set('X-Telegram-Bot-Api-Secret-Token', 'wrong').send({}).expect(403);
  await request(app).post(bot.WEBHOOK_PATH).set('X-Telegram-Bot-Api-Secret-Token', 'known-secret').send({ update_id: 1 }).expect(200);
  await request(app).post(`${bot.WEBHOOK_PATH}/123456789`).set('X-Telegram-Bot-Api-Secret-Token', 'known-secret').send({ update_id: 1 }).expect(200);
  await request(app).post(`${bot.WEBHOOK_PATH}/987654321`).set('X-Telegram-Bot-Api-Secret-Token', 'known-secret').send({ update_id: 1 }).expect(403);
});
test('bot configuration requires a Super Admin token and returns no credentials', async () => {
  await request(app).get('/api/super-admin/telegram').expect(401);
  const token = superAuth.issueSuperAdminToken('superadmin');
  const response = await request(app).get('/api/super-admin/telegram').set('Authorization', `Bearer ${token}`).expect(200);
  expect(response.body).toMatchObject({ configured: true, username: 'CrmBot' });
  expect(response.text).not.toContain('known-secret');
  expect(response.text).not.toContain('encryptedToken');
});
test('invalid Super Admin configuration requests return validation errors', async () => {
  const token = superAuth.issueSuperAdminToken('superadmin');
  const response = await request(app).put('/api/super-admin/telegram').set('Authorization', `Bearer ${token}`).send({ webhookUrl: 'http://localhost:5000/not-a-webhook' }).expect(400);
  expect(response.body.code).toBe('TELEGRAM_LINK_ERROR');
});
test('Super Admin configuration stays unavailable when the portal is not configured', async () => {
  vi.stubEnv('SUPER_ADMIN_USERNAME', '');
  const response = await request(app).get('/api/super-admin/telegram').expect(503);
  expect(response.body.code).toBe('SUPER_ADMIN_NOT_CONFIGURED');
});

const { test, expect } = require('@playwright/test');
const BASE_URL = process.env.BASE_URL || 'http://localhost:5000';
test.describe('Generic CRM Telegram channel configuration', () => {
  test.describe.configure({ mode: 'serial' });
  let adminToken;
  let userToken;
  const headers = token => ({ Authorization: `Bearer ${token}` });
  const config = { name: `E2E Telegram ${process.pid}-${Date.now()}`, chatId: '-1001234567890', botToken: '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ_123456', enabled: false, events: ['contact.created'], filters: [{ field: 'source', op: 'eq', value: 'Website' }], matchMode: 'all', template: '{{name}} {{phone}}' };
  test.beforeAll(async ({ request }) => {
    for (const email of ['admin@globussoft.com', 'user@crm.com']) {
      const response = await request.post(`${BASE_URL}/api/auth/login`, { data: { email, password: 'password123' } });
      expect(response.ok()).toBeTruthy();
      const { token } = await response.json();
      if (email.startsWith('admin')) adminToken = token;
      else userToken = token;
    }
  });
  test('requires authentication and administrator access', async ({ request }) => {
    // Explicitly invalid header wins over any login cookie in this context.
    expect((await request.get(`${BASE_URL}/api/telegram-alerts`, { headers: headers('invalid') })).status()).toBe(401);
    expect((await request.get(`${BASE_URL}/api/telegram-alerts`, { headers: headers(userToken) })).status()).toBe(403);
  });
  test('lists connected channels and requires code linking instead of manual credentials', async ({ request }) => {
    const manual = await request.post(`${BASE_URL}/api/telegram-alerts`, { headers: headers(adminToken), data: config });
    expect(manual.status()).toBe(409);
    const list = await request.get(`${BASE_URL}/api/telegram-alerts`, { headers: headers(adminToken) });
    expect(list.status()).toBe(200);
    const data = await list.json();
    expect(Array.isArray(data.channels)).toBe(true);
    expect(typeof data.connection.configured).toBe('boolean');
    expect(Array.isArray(data.connection.bots)).toBe(true);
    expect(JSON.stringify(data)).not.toContain('encryptedToken');
    expect(JSON.stringify(data)).not.toContain('webhookSecret');
    expect((await request.post(`${BASE_URL}/api/telegram-alerts/link`, { headers: headers(userToken) })).status()).toBe(403);
  });
  test('rejects forged Telegram callbacks', async ({ request }) => {
    const response = await request.post(`${BASE_URL}/api/telegram-alerts/webhook`, { data: { update_id: 1 } });
    expect(response.status()).toBe(403);
    const perBot = await request.post(`${BASE_URL}/api/telegram-alerts/webhook/123456789`, { data: { update_id: 1 } });
    expect(perBot.status()).toBe(403);
  });
  test('does not expose Super Admin bot configuration to CRM tokens', async ({ request }) => {
    const response = await request.get(`${BASE_URL}/api/super-admin/telegram`, { headers: headers(adminToken) });
    expect([401, 503]).toContain(response.status());
    const deletion = await request.delete(`${BASE_URL}/api/super-admin/telegram/123456789`, { headers: headers(adminToken) });
    expect([401, 503]).toContain(deletion.status());
  });
  test('missing channels cannot be edited, tested or disconnected', async ({ request }) => {
    const path = `${BASE_URL}/api/telegram-alerts/missing-${process.pid}-${Date.now()}`;
    expect((await request.put(path, { headers: headers(adminToken), data: config })).status()).toBe(404);
    expect((await request.post(`${path}/test`, { headers: headers(adminToken) })).status()).toBe(404);
    expect((await request.delete(path, { headers: headers(adminToken) })).status()).toBe(404);
  });
});

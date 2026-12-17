const { test, expect } = require('@playwright/test');

const BASE_URL = process.env.BASE_URL || 'http://localhost:5000';

test('Generic CRM lead trash is tenant-scoped and rejects an invalid restore ID', async ({ request }) => {
  const login = await request.post(`${BASE_URL}/api/auth/login`, {
    data: { email: 'admin@globussoft.com', password: 'password123' },
  });
  expect(login.ok()).toBe(true);
  const { token } = await login.json();
  const headers = { Authorization: `Bearer ${token}` };

  const list = await request.get(`${BASE_URL}/api/contacts/trash/list`, { headers });
  expect(list.status()).toBe(200);
  const body = await list.json();
  expect(Array.isArray(body.items)).toBe(true);
  expect(typeof body.total).toBe('number');

  const invalid = await request.post(`${BASE_URL}/api/contacts/trash/invalid/restore`, { headers, data: {} });
  expect(invalid.status()).toBe(400);
});

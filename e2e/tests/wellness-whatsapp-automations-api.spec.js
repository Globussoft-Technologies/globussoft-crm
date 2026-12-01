// Wellness WhatsApp automation settings are tenant-scoped, limited to clinic
// admins/managers, and only allow enabled messages with valid timing/template
// details. Tests only read the current settings or submit rejected payloads.
const { test, expect } = require('@playwright/test');

test.describe.configure({ mode: 'serial' });

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:5000';
const API = `${BASE_URL}/api`;
const FIXTURES = {
  admin: { email: 'admin@wellness.demo', password: 'password123' },
  manager: { email: 'manager@enhancedwellness.in', password: 'password123' },
  doctor: { email: 'drharsh@enhancedwellness.in', password: 'password123' },
  generic: { email: 'admin@globussoft.com', password: 'password123' },
};
const tokenCache = {};

async function token(request, persona) {
  if (tokenCache[persona]) return tokenCache[persona];
  const response = await request.post(`${API}/auth/login`, { data: FIXTURES[persona] });
  if (!response.ok()) return null;
  tokenCache[persona] = (await response.json()).token;
  return tokenCache[persona];
}

async function authHeaders(request, persona = 'admin') {
  return { Authorization: `Bearer ${await token(request, persona)}`, 'Content-Type': 'application/json' };
}

test('GET returns the seven tenant automation settings', async ({ request }) => {
  const response = await request.get(`${API}/wellness/whatsapp-automations`, { headers: await authHeaders(request) });
  expect(response.status()).toBe(200);
  const { settings } = await response.json();
  expect(Object.keys(settings).sort()).toEqual([
    'bookingCompleted', 'bookingConfirmation', 'cancellation', 'membershipExpiry',
    'packageExpiry', 'productReminder', 'serviceReminder',
  ]);
  expect(settings.bookingConfirmation).toHaveProperty('customer.enabled');
  expect(settings.bookingConfirmation).toHaveProperty('owner.recipientPhone');
  expect(settings.bookingCompleted).toHaveProperty('owner.templateId');
});

test('PUT rejects invalid reminder delays and enabled owner messages without a phone', async ({ request }) => {
  const headers = await authHeaders(request);
  const invalidDelay = await request.put(`${API}/wellness/whatsapp-automations`, {
    headers,
    data: { settings: { serviceReminder: { enabled: false, daysAfterService: 0 } } },
  });
  expect(invalidDelay.status()).toBe(400);
  expect((await invalidDelay.json()).code).toBe('INVALID_REMINDER_DAYS');

  const missingOwnerPhone = await request.put(`${API}/wellness/whatsapp-automations`, {
    headers,
    data: { settings: { bookingConfirmation: { owner: { enabled: true, recipientPhone: '', templateId: 1 } } } },
  });
  expect(missingOwnerPhone.status()).toBe(400);
  expect((await missingOwnerPhone.json()).code).toBe('OWNER_PHONE_REQUIRED');
});

test('admin and manager may read settings, while clinical and generic users are denied', async ({ request }) => {
  const managerResponse = await request.get(`${API}/wellness/whatsapp-automations`, { headers: await authHeaders(request, 'manager') });
  expect(managerResponse.status()).toBe(200);

  const doctorResponse = await request.get(`${API}/wellness/whatsapp-automations`, { headers: await authHeaders(request, 'doctor') });
  expect(doctorResponse.status()).toBe(403);

  const genericResponse = await request.get(`${API}/wellness/whatsapp-automations`, { headers: await authHeaders(request, 'generic') });
  expect(genericResponse.status()).toBe(403);
});

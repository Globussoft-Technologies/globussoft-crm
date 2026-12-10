// Wellness WhatsApp automation settings are tenant-scoped and require the
// dedicated automation permission. The seeded manager has read access; the
// default clinical role has only shared WhatsApp access. Tests only read the
// current settings or submit rejected payloads.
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

test('GET returns the tenant automation settings including both patient occasions', async ({ request }) => {
  const response = await request.get(`${API}/wellness/whatsapp-automations`, { headers: await authHeaders(request) });
  expect(response.status()).toBe(200);
  const { settings } = await response.json();
  expect(Object.keys(settings).sort()).toEqual([
    'anniversary', 'birthday', 'bookingCompleted', 'bookingConfirmation', 'bookingReminder', 'cancellation', 'membershipExpiry',
    'packageExpiry', 'productReminder', 'serviceReminder',
  ]);
  expect(settings.bookingConfirmation).toHaveProperty('customer.enabled');
  expect(settings.bookingConfirmation).toHaveProperty('owner.recipientPhone');
  expect(settings.bookingCompleted).toHaveProperty('owner.templateId');
});

test('occasion lists expose paginated patient summaries to automation administrators', async ({ request }) => {
  const headers = await authHeaders(request);
  const base = API + '/wellness/whatsapp-automations/occasions/';
  for (const kind of ['birthday', 'anniversary']) {
    const url = base + kind + '/patients';
    const response = await request.get(url + '?page=1&limit=1', { headers });
    expect(response.status()).toBe(200);
    const { patients, total } = await response.json();
    expect(Number.isInteger(total)).toBe(true);
    expect(patients).toHaveLength(Math.min(total, 1));
    for (const patient of patients) {
      expect(Object.keys(patient).sort()).toEqual(['date', 'id', 'name']);
      expect(Number.isNaN(Date.parse(patient.date))).toBe(false);
    }
    expect((await request.get(url + '?limit=101', { headers })).status()).toBe(400);
    expect((await request.get(url, { headers: await authHeaders(request, 'doctor') })).status()).toBe(403);
    const unapproved = await request.put(API + '/wellness/whatsapp-automations', {
      headers, data: { settings: { [kind]: { enabled: true, templateId: 2147483647 } } },
    });
    expect(unapproved.status()).toBe(400);
    expect((await unapproved.json()).code).toBe('TEMPLATE_NOT_APPROVED');
  }
  expect((await request.get(base + 'other/patients', { headers })).status()).toBe(400);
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

test('the seeded manager may read settings, while ungranted clinical and generic users are denied', async ({ request }) => {
  const managerResponse = await request.get(`${API}/wellness/whatsapp-automations`, { headers: await authHeaders(request, 'manager') });
  expect(managerResponse.status()).toBe(200);

  const doctorResponse = await request.get(`${API}/wellness/whatsapp-automations`, { headers: await authHeaders(request, 'doctor') });
  expect(doctorResponse.status()).toBe(403);

  const genericResponse = await request.get(`${API}/wellness/whatsapp-automations`, { headers: await authHeaders(request, 'generic') });
  expect(genericResponse.status()).toBe(403);
});

test('reminder pickers read the four clinic catalogues and enforce the automation role', async ({ request }) => {
  const headers = await authHeaders(request);
  for (const key of ['serviceReminder', 'productReminder', 'packageExpiry', 'membershipExpiry']) {
    const url = API + '/wellness/whatsapp-automations/catalogue/' + key;
    const result = await request.get(url, { headers });
    expect(result.status()).toBe(200);
    expect(Array.isArray(await result.json())).toBe(true);
  }
  const url = API + '/wellness/whatsapp-automations/catalogue/serviceReminder';
  expect((await request.get(url, { headers: await authHeaders(request, 'generic') })).status()).toBe(403);
});

// @ts-check
const { test, expect } = require('@playwright/test');

test.describe.configure({ mode: 'serial' });

const BASE_URL = process.env.BASE_URL || 'https://crm.globusdemos.com';
const REQUEST_TIMEOUT = 60000;
const RUN_TAG = `E2E_BULK_TAGS_${Date.now()}_${process.pid}`;

const headers = (token) => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
});

async function login(request, email, password = 'password123') {
  const response = await request.post(`${BASE_URL}/api/auth/login`, {
    data: { email, password },
    headers: { 'Content-Type': 'application/json' },
    timeout: REQUEST_TIMEOUT,
  });
  if (!response.ok()) return null;
  return (await response.json()).token;
}

async function createContact(request, token, suffix, tags = []) {
  const response = await request.post(`${BASE_URL}/api/contacts`, {
    headers: headers(token),
    data: {
      name: `${RUN_TAG} ${suffix}`,
      email: `${RUN_TAG.toLowerCase()}.${suffix}@example.com`,
      status: 'Lead',
      tags,
    },
    timeout: REQUEST_TIMEOUT,
  });
  expect(response.status(), await response.text()).toBe(201);
  return response.json();
}

async function getContact(request, token, id) {
  const response = await request.get(`${BASE_URL}/api/contacts/${id}`, {
    headers: headers(token),
    timeout: REQUEST_TIMEOUT,
  });
  expect(response.status()).toBe(200);
  return response.json();
}

test.describe('Generic CRM bulk lead tags API', () => {
  let adminToken;
  let catalogTag;
  /** @type {number[]} */
  const contactIds = [];

  test.beforeAll(async ({ request }) => {
    adminToken = await login(request, 'admin@globussoft.com');
  });

  test.afterAll(async ({ request }) => {
    if (!adminToken) return;
    if (catalogTag) {
      await request.delete(`${BASE_URL}/api/contacts/tags`, {
        headers: headers(adminToken),
        data: { tag: catalogTag, status: 'Lead' },
        timeout: REQUEST_TIMEOUT,
      }).catch(() => {});
    }
    for (const id of contactIds) {
      await request.delete(`${BASE_URL}/api/contacts/${id}`, {
        headers: headers(adminToken),
        timeout: REQUEST_TIMEOUT,
      }).catch(() => {});
    }
  });

  test('requires authentication', async ({ request }) => {
    const response = await request.put(`${BASE_URL}/api/contacts/bulk-add-tags`, {
      data: { contactIds: [1], tags: ['VIP'] },
      timeout: REQUEST_TIMEOUT,
    });
    expect([401, 403]).toContain(response.status());
  });

  test('appends tags, preserves existing tags, and is idempotent', async ({ request }) => {
    test.skip(!adminToken, 'generic admin token unavailable');
    const first = await createContact(request, adminToken, 'first', ['Existing']);
    const second = await createContact(request, adminToken, 'second');
    contactIds.push(first.id, second.id);

    const add = await request.put(`${BASE_URL}/api/contacts/bulk-add-tags`, {
      headers: headers(adminToken),
      data: { contactIds: [first.id, second.id], tags: ['VIP', 'vip', 'Strategic'] },
      timeout: REQUEST_TIMEOUT,
    });
    expect(add.status(), await add.text()).toBe(200);
    expect(await add.json()).toEqual({ updated: 2, unchanged: 0 });
    expect((await getContact(request, adminToken, first.id)).tags).toEqual([
      'Existing',
      'VIP',
      'Strategic',
    ]);
    expect((await getContact(request, adminToken, second.id)).tags).toEqual([
      'VIP',
      'Strategic',
    ]);

    const repeat = await request.put(`${BASE_URL}/api/contacts/bulk-add-tags`, {
      headers: headers(adminToken),
      data: { contactIds: [first.id, second.id], tags: ['vip'] },
      timeout: REQUEST_TIMEOUT,
    });
    expect(repeat.status()).toBe(200);
    expect(await repeat.json()).toEqual({ updated: 0, unchanged: 2 });
  });

  test('deleting a saved tag removes it from the catalog and every lead', async ({ request }) => {
    test.skip(!adminToken, 'generic admin token unavailable');
    const tag = `${RUN_TAG}_shared`;
    catalogTag = tag;
    const rows = await Promise.all([
      createContact(request, adminToken, 'delete-a'),
      createContact(request, adminToken, 'delete-b'),
    ]);
    contactIds.push(...rows.map(({ id }) => id));

    const created = await request.post(`${BASE_URL}/api/contacts/tags`, {
      headers: headers(adminToken),
      data: { name: tag, color: '#6366f1' },
      timeout: REQUEST_TIMEOUT,
    });
    expect([200, 201]).toContain(created.status());

    const added = await request.put(`${BASE_URL}/api/contacts/bulk-add-tags`, {
      headers: headers(adminToken),
      data: { contactIds: rows.map(({ id }) => id), tags: [tag] },
      timeout: REQUEST_TIMEOUT,
    });
    expect(added.status()).toBe(200);

    const deleted = await request.delete(`${BASE_URL}/api/contacts/tags`, {
      headers: headers(adminToken),
      data: { tag, status: 'Lead' },
      timeout: REQUEST_TIMEOUT,
    });
    expect(deleted.status(), await deleted.text()).toBe(200);
    expect((await deleted.json()).updatedContacts).toBeGreaterThanOrEqual(2);

    for (const { id } of rows) {
      expect((await getContact(request, adminToken, id)).tags).not.toContain(tag);
    }
    const catalog = await request.get(`${BASE_URL}/api/contacts/tags`, {
      headers: headers(adminToken),
      timeout: REQUEST_TIMEOUT,
    });
    expect((await catalog.json()).tags).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: tag }),
    ]));
  });

  test('rejects empty tags and stays unavailable to non-Generic tenants', async ({ request }) => {
    test.skip(!adminToken, 'generic admin token unavailable');
    const invalid = await request.put(`${BASE_URL}/api/contacts/bulk-add-tags`, {
      headers: headers(adminToken),
      data: { contactIds: [1], tags: [] },
      timeout: REQUEST_TIMEOUT,
    });
    expect(invalid.status()).toBe(400);
    expect((await invalid.json()).code).toBe('TAGS_REQUIRED');

    const wellnessToken = await login(request, 'admin@wellness.demo');
    test.skip(!wellnessToken, 'wellness admin token unavailable');
    const wellness = await request.put(`${BASE_URL}/api/contacts/bulk-add-tags`, {
      headers: headers(wellnessToken),
      data: { contactIds: [1], tags: ['Should not apply'] },
      timeout: REQUEST_TIMEOUT,
    });
    expect(wellness.status()).toBe(404);
  });
});

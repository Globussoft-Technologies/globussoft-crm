// @ts-check
const { test, expect, request: apiRequest } = require('@playwright/test');

test.describe.configure({ mode: 'serial' });

const BASE_URL = process.env.BASE_URL || 'https://crm.globusdemos.com';
const IS_LOCAL_STACK = /localhost|127\.0\.0\.1/.test(BASE_URL);
const API = `${BASE_URL}/api/travel/email-automation`;
const RUN_TAG = `E2E_TRAVEL_EMAIL_${Date.now()}`;
let token;
let cleanupTemplateId;

const auth = () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

test.beforeAll(async ({ request }) => {
  // Keep the login cookie out of the shared request fixture. Several tests
  // intentionally make anonymous calls and authenticate only via the
  // explicit Authorization header; sharing the login context makes those
  // calls silently authenticated through the HttpOnly cookie fallback.
  const loginRequest = await apiRequest.newContext();
  try {
    const response = await loginRequest.post(`${BASE_URL}/api/auth/login`, {
      data: { email: 'yasin@travelstall.in', password: 'password123' },
    });
    expect(response.ok()).toBeTruthy();
    token = (await response.json()).token;
  } finally {
    await loginRequest.dispose();
  }
});

test.afterAll(async ({ request }) => {
  if (cleanupTemplateId && token) {
    await request.delete(`${API}/templates/${cleanupTemplateId}`, { headers: auth() }).catch(() => {});
  }
});

test('DELETE /templates/:id requires authentication', async ({ request }) => {
  const response = await request.delete(`${API}/templates/99999999`);
  expect([401, 403]).toContain(response.status());
});

test('draft preview renders only sanitized template HTML with sample merge values', async ({ request }) => {
  const catalogResponse = await request.get(`${API}/catalog`, { headers: auth() });
  expect(catalogResponse.ok()).toBeTruthy();
  const catalog = await catalogResponse.json();
  const starter = catalog.essential[0].body;
  expect(starter).toContain('src="{{branding.logoUrl}}"');
  expect(starter).toContain('You received this email from {{tenant.name}}');

  const body = '<html><body style="background-color:#123456"><img src="{{branding.logoUrl}}" alt="{{tenant.name}}" onerror="alert(1)"><header>Hi {{recipient.name}}</header><footer>Our own footer</footer><script>alert(1)</script></body></html>';
  const anonymousRequest = await apiRequest.newContext({ storageState: { cookies: [], origins: [] } });
  let unauthenticated;
  try {
    unauthenticated = await anonymousRequest.post(`${API}/templates/preview-draft`, {
      data: { subject: 'Hello {{recipient.name}}', body, subBrand: 'tmc' },
    });
  } finally {
    await anonymousRequest.dispose();
  }
  expect([401, 403]).toContain(unauthenticated.status());

  const response = await request.post(`${API}/templates/preview-draft`, {
    headers: auth(),
    data: { subject: 'Hello {{recipient.name}}', body, subBrand: 'tmc' },
  });
  expect(response.ok()).toBeTruthy();
  const preview = await response.json();
  expect(preview.subject).toBe('Hello Travel Customer');
  expect(preview.body).toContain('<header>Hi Travel Customer</header>');
  expect(preview.body).toContain('<footer>Our own footer</footer>');
  expect(preview.body).toContain('background-color:#123456');
  expect(preview.body).toContain(`src="${preview.sampleLogoUrl}"`);
  expect(preview.body).not.toContain('onerror');
  expect(preview.body).not.toContain('GlobusCRM');
  expect(preview.body).not.toContain('<script>');
});

test('delivery history is paginated and exposes tenant-scoped message details', async ({ request }) => {
  const response = await request.get(`${API}/delivery-logs?page=1&limit=5`, { headers: auth() });
  expect(response.ok()).toBeTruthy();
  const body = await response.json();
  expect(Array.isArray(body.logs)).toBeTruthy();
  expect(body.logs.length).toBeLessThanOrEqual(5);
  expect(body.pagination).toEqual(expect.objectContaining({ page: 1, limit: 5 }));
  expect(typeof body.pagination.total).toBe('number');
  expect(typeof body.pagination.totalPages).toBe('number');

  if (body.logs.length) {
    const detail = await request.get(`${API}/delivery-logs/${body.logs[0].id}`, { headers: auth() });
    expect(detail.ok()).toBeTruthy();
    expect(await detail.json()).toEqual(expect.objectContaining({
      id: body.logs[0].id,
      recipientEmail: body.logs[0].recipientEmail,
      subject: body.logs[0].subject,
    }));
  }
});

test('bulk delivery-history deletion validates selected IDs', async ({ request }) => {
  const unauthenticated = await request.post(`${API}/delivery-logs/bulk-delete`, { data: { ids: [1] } });
  expect([401, 403]).toContain(unauthenticated.status());

  const invalid = await request.post(`${API}/delivery-logs/bulk-delete`, {
    headers: auth(),
    data: { ids: [] },
  });
  expect(invalid.status()).toBe(400);
  expect((await invalid.json()).code).toBe('INVALID_LOG_IDS');
});

test('deleting a default template archives it and moves its event to optional', async ({ request }) => {
  test.skip(!IS_LOCAL_STACK, 'Archiving a seeded default is destructive and must only run on the disposable local stack.');
  const catalogBefore = await request.get(`${API}/catalog`, { headers: auth() });
  expect(catalogBefore.ok()).toBeTruthy();
  const essentialKeys = new Set((await catalogBefore.json()).essential.map((item) => item.value));
  const list = await request.get(`${API}/templates`, { headers: auth() });
  expect(list.ok()).toBeTruthy();
  const defaultTemplate = (await list.json()).find((item) => item.isDefault && essentialKeys.has(item.eventKey));
  expect(defaultTemplate).toBeTruthy();

  const response = await request.delete(`${API}/templates/${defaultTemplate.id}`, { headers: auth() });
  expect(response.status()).toBe(204);

  const catalogAfter = await request.get(`${API}/catalog`, { headers: auth() });
  expect(catalogAfter.ok()).toBeTruthy();
  const catalog = await catalogAfter.json();
  expect(catalog.essential.map((item) => item.value)).not.toContain(defaultTemplate.eventKey);
  expect(catalog.optional.map((item) => item.value)).toContain(defaultTemplate.eventKey);

  const listAfter = await request.get(`${API}/templates`, { headers: auth() });
  expect(listAfter.ok()).toBeTruthy();
  expect((await listAfter.json()).some((item) => item.id === defaultTemplate.id)).toBe(false);
});

test('user-created template can be deleted', async ({ request }) => {
  const catalogResponse = await request.get(`${API}/catalog`, { headers: auth() });
  expect(catalogResponse.ok()).toBeTruthy();
  const catalog = await catalogResponse.json();
  const eventKeys = catalog.optional.map((item) => item.value);
  const subBrands = [...catalog.subBrands, 'all'];
  let created;

  for (const eventKey of eventKeys) {
    for (const subBrand of subBrands) {
      const response = await request.post(`${API}/templates`, {
        headers: auth(),
        data: {
          eventKey,
          subBrand,
          name: `${RUN_TAG}_${eventKey}_${subBrand}`,
          subject: `${RUN_TAG} subject`,
          body: `<html><body style="background-color:#123456"><img src="{{branding.logoUrl}}" alt="Brand logo" onerror="alert(1)"><header>${RUN_TAG} body</header></body></html>`,
        },
      });
      if (response.status() === 201) {
        created = await response.json();
        break;
      }
      expect(response.status()).toBe(409);
    }
    if (created) break;
  }

  expect(created, 'an unused optional-event/subbrand slot must be available').toBeTruthy();
  expect(created.isDefault).toBe(false);
  expect(created.body).toContain('<html><body style="background-color:#123456">');
  expect(created.body).toContain('src="{{branding.logoUrl}}"');
  expect(created.body).not.toContain('onerror');
  cleanupTemplateId = created.id;

  const preview = await request.get(`${API}/templates/${created.id}/preview`, { headers: auth() });
  expect(preview.ok()).toBeTruthy();
  const renderedPreview = await preview.json();
  expect(renderedPreview.body).toContain(`<header>${RUN_TAG} body</header>`);
  expect(renderedPreview.body).toContain(`src="${renderedPreview.sampleLogoUrl}"`);

  const response = await request.delete(`${API}/templates/${created.id}`, { headers: auth() });
  expect(response.status()).toBe(204);
  cleanupTemplateId = null;

  const list = await request.get(`${API}/templates`, { headers: auth() });
  expect(list.ok()).toBeTruthy();
  expect((await list.json()).some((item) => item.id === created.id)).toBe(false);
});

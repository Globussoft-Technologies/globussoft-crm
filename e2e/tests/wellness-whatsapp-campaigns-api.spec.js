const { test, expect } = require('@playwright/test');

const api = (process.env.BASE_URL || 'http://127.0.0.1:5000') + '/api';
test('wellness campaign audience and reports require an authorized wellness session', async ({ request }) => {
  const path = api + '/marketing/wellness-whatsapp';
  expect((await request.get(path + '/audience')).status()).toBe(401);
  const login = await request.post(api + '/auth/login', { data: { email: 'admin@globussoft.com', password: 'password123' } });
  expect(login.ok()).toBeTruthy();
  const headers = { Authorization: 'Bearer ' + (await login.json()).token };
  for (const suffix of ['/audience', '/campaigns', '/campaigns/1']) {
    expect((await request.get(path + suffix, { headers })).status()).toBe(403);
  }
});

test('wellness audience uses the same filtered set for paging and bulk selection', async ({ request }) => {
  const login = await request.post(api + '/auth/login', {
    data: { email: 'rishu@enhancedwellness.in', password: 'password123' },
  });
  expect(login.ok()).toBeTruthy();
  const headers = { Authorization: 'Bearer ' + (await login.json()).token };
  const url = api + '/marketing/wellness-whatsapp/audience';
  const get = params => request.get(url, { headers, params });
  const first = await get({ sort: 'name', direction: 'asc' });
  expect(first.ok()).toBeTruthy();
  const { items, total, filterOptions } = await first.json();
  expect(items).toHaveLength(Math.min(50, total));
  expect(filterOptions).toEqual(expect.objectContaining({ tags: expect.any(Array), staff: expect.any(Array) }));
  const q = items[0]?.phone || 'no-such-recipient-wellness-audience';
  const normal = await get({ q });
  const bulk = await get({ q, all: '1' });
  expect(normal.ok()).toBeTruthy();
  expect(bulk.ok()).toBeTruthy();
  const filtered = await normal.json();
  expect((await bulk.json()).items).toEqual(filtered.items);
  expect(filtered.total).toBe(items.length ? 1 : 0);
  if (items.length) expect(filtered.items[0].phone).toBe(q);
  for (const params of [{ group: 'staff' }, { group: 'unknown' }, { from: '2025-02-30' }]) {
    expect((await get(params)).status()).toBe(400);
  }
});

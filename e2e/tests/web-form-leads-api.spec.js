const { test, expect } = require('@playwright/test');
const BASE_URL = process.env.BASE_URL || 'http://localhost:5000';
test.describe.configure({ mode: 'serial' });
test('web form leads stay scoped during search and pagination', async ({ request }) => {
  const login = await request.post(`${BASE_URL}/api/auth/login`, { data: { email: 'admin@globussoft.com', password: 'password123' } });
  expect(login.ok()).toBeTruthy();
  const { token } = await login.json();
  const headers = { Authorization: `Bearer ${token}` };
  const ids = [];
  const slugs = [];
  const tag = `E2E_FORM_LEADS_${Date.now()}_${process.pid}_${test.info().workerIndex}`;
  const leadNames = ['Priya Sharma Alpha', 'Priya Sharma Beta'];
  try {
    for (let i = 0; i < 2; i++) {
      const created = await request.post(`${BASE_URL}/api/forms`, { headers, data: { name: `${tag}_${i}`, fields: [
        { sourceKind: 'contact', sourceKey: 'name', label: 'Name', fieldType: 'text' },
        { sourceKind: 'contact', sourceKey: 'email', label: 'Email', fieldType: 'text' },
        { sourceKind: 'custom', sourceKey: 'spreadsheetValue', label: 'Spreadsheet Value', fieldType: 'text' },
        { sourceKind: 'custom', sourceKey: 'internalToken', label: 'Internal Token', fieldType: 'text', hidden: true },
      ] } });
      expect(created.status()).toBe(201);
      const form = await created.json();
      ids.push(form.id);
      slugs.push(form.slug);
      const submitted = await request.post(`${BASE_URL}/api/forms/public/${form.slug}/submit`, { data: { name: leadNames[i], email: `${tag}_${i}@example.com` } });
      expect(submitted.status(), await submitted.text()).toBe(201);
    }
    const formulaSubmission = await request.post(`${BASE_URL}/api/forms/public/${slugs[0]}/submit`, {
      data: { name: 'Formula Safe Lead', email: `${tag}_0_formula@example.com`, spreadsheetValue: '=2+2' },
    });
    expect(formulaSubmission.status(), await formulaSubmission.text()).toBe(201);
    const response = await request.get(`${BASE_URL}/api/forms/${ids[0]}/leads?limit=1&search=${tag}`, { headers });
    expect(response.ok()).toBeTruthy();
    const data = await response.json();
    expect(data.total).toBe(2);
    expect(['Formula Safe Lead', leadNames[0]]).toContain(data.leads[0].values[0]);
    expect(data.leads[0].createdAt).toBeTruthy();
    expect(data.leads[0].updatedAt).toBeTruthy();
    const excluded = await request.get(`${BASE_URL}/api/forms/${ids[0]}/leads?search=${tag}_1`, { headers });
    expect((await excluded.json()).total).toBe(0);
    const next = await request.get(`${BASE_URL}/api/forms/${ids[0]}/leads?limit=1&page=2`, { headers });
    expect((await next.json()).leads).toHaveLength(1);

    const exported = await request.get(`${BASE_URL}/api/forms/${ids[0]}/leads/export.csv`, { headers });
    expect(exported.status(), await exported.text()).toBe(200);
    expect(exported.headers()['content-type']).toContain('text/csv');
    expect(exported.headers()['content-disposition']).toContain('attachment');
    const csv = await exported.text();
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('Name,Email,Spreadsheet Value,Internal Token,Created,Last Updated');
    expect(csv).toContain(leadNames[0]);
    expect(csv).toContain("'=2+2");
    expect(csv).not.toContain(leadNames[1]);
    expect(csv).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);

    const selectedExport = await request.get(
      `${BASE_URL}/api/forms/${ids[0]}/leads/export.csv?columns=webForm%2CcreatedAt%2ClastUpdated%2Cname%2Csource`,
      { headers },
    );
    expect(selectedExport.status(), await selectedExport.text()).toBe(200);
    const selectedCsv = await selectedExport.text();
    expect(selectedCsv).toContain(`Web Form,Created,Last Updated,Name,Source`);
    expect(selectedCsv).toContain(`${tag}_0`);
    expect(selectedCsv).not.toContain('Email');
    expect(selectedCsv).toContain('website-form');

    const invalidExport = await request.get(
      `${BASE_URL}/api/forms/${ids[0]}/leads/export.csv?columns=notAFieldConfigColumn`,
      { headers },
    );
    expect(invalidExport.status()).toBe(400);
    expect(await invalidExport.json()).toMatchObject({ code: 'INVALID_EXPORT_COLUMNS' });

    const exportedExcel = await request.get(`${BASE_URL}/api/forms/${ids[0]}/leads/export.xlsx`, { headers });
    expect(exportedExcel.status(), await exportedExcel.text()).toBe(200);
    expect(exportedExcel.headers()['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(exportedExcel.headers()['content-disposition']).toContain('.xlsx');
    expect((await exportedExcel.body()).length).toBeGreaterThan(100);
  } finally {
    for (const id of ids) await request.delete(`${BASE_URL}/api/forms/${id}`, { headers });
  }
});

test('travel Web Forms logo selection has a real multipart upload endpoint', async ({ request }) => {
  const login = await request.post(`${BASE_URL}/api/auth/login`, {
    data: { email: 'yasin@travelstall.in', password: 'password123' },
  });
  expect(login.ok()).toBeTruthy();
  const { token } = await login.json();

  const response = await request.post(`${BASE_URL}/api/forms/logo-upload?scope=travel`, {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      image: {
        name: `E2E_WEB_FORM_LOGO_${Date.now()}_${process.pid}_${test.info().workerIndex}.png`,
        mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
      },
    },
  });

  expect(response.status(), await response.text()).toBe(201);
  const body = await response.json();
  expect(body.url).toBeTruthy();
  expect(['ocs', 's3', 'local']).toContain(body.storage);
  expect(body).toMatchObject({ mimeType: 'image/png' });
});

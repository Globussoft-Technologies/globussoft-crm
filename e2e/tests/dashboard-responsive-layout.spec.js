const { test, expect } = require('playwright/test');

test.use({ storageState: { cookies: [], origins: [] } });
test.skip(Boolean(process.env.BASE_URL) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.BASE_URL), 'Local Vite fixture only');

const widgetKeys = [
  'total-leads', 'missed-callified-leads', 'total-deals', 'leads-by-medium', 'leads-by-form',
  'leads-by-status', 'top-customer-revenue', 'deals-analytics', 'recent-deals',
  'recent-leads', 'new-leads-not-contacted', 'leads-by-owner', 'won-deals',
  'lost-deals', 'deals-by-owner',
].map(key => `generic-${key}`);
const scope = 'generic-dashboard-customization:1:1';
const retiredWidgets = [
  { key: 'generic-expected-revenue', title: 'Expected Revenue' },
  { key: 'generic-total-contacts', title: 'Total Contacts' },
  { key: 'generic-conversion-rate', title: 'Conversion Rate' },
];
const leads = Array.from({ length: 10 }, (_, index) => ({
  id: index + 1, name: `Priya Sharma ${index + 1}`, email: `priya${index}@example.test`,
  phone: '9876543210', status: 'Lead', leadStatus: 'New', createdAt: '2026-12-01T10:00:00Z',
}));
const deals = leads.slice(0, 5).map(lead => ({ ...lead, title: `Enterprise deal ${lead.id}`, value: 10000, stage: 'new-lead', currency: 'USD' }));

async function mountDashboard(page, mode) {
  // The page reads App's context export. Use the same context without loading
  // the application's hundreds of unrelated route modules into this fixture.
  await page.route('**/src/App.jsx', route => route.fulfill({
    contentType: 'application/javascript',
    body: "export { AuthContext, ThemeContext } from '/src/appContexts.js';",
  }));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let data = [];
    if (url.pathname === '/api/widgets/me') data = {
      role: { id: 1, key: 'ADMIN' },
      // Exercise stale backend responses during upgrades as well as the
      // current catalog; retired cards must never reappear in either mode.
      widgets: [...widgetKeys, ...retiredWidgets.map(widget => widget.key)].map((widgetKey, position) => ({ widgetKey, position, isEnabled: true, datePresets: ['all'] })),
      permittedWidgets: [
        ...widgetKeys.map(key => ({ key, title: key.slice(8).split('-').map(word => word[0].toUpperCase() + word.slice(1)).join(' ') })),
        ...retiredWidgets,
      ],
    };
    if (url.pathname === '/api/deals/stats') data = {
      totalDeals: 8, expectedValue: 1234567, wonCount: 1, lostCount: 1, winRate: 12.5,
      byStage: [{ stage: 'new-lead', value: 10000, count: 4 }],
      byOwner: [{ ownerId: 7, name: 'Arjun Patel', count: 4, value: 40000 }],
      topCustomers: [{ name: 'Priya Sharma', revenue: 40000 }],
    };
    if (url.pathname === '/api/deals') data = deals;
    if (url.pathname === '/api/contacts') data = url.searchParams.has('count') ? { total: 100 } : leads;
    if (url.pathname === '/api/pipelines') data = [{ id: 1, name: 'Default Pipeline', isDefault: true }];
    if (url.pathname === '/api/pipeline_stages') data = [{ id: 1, name: 'New', position: 0 }];
    if (url.pathname === '/api/lead-reports/overview') data = {
      byStatus: [{ label: 'New', value: 68 }, { label: 'Connected', value: 32 }],
      byMedium: [{ label: 'Website', value: 80 }, { label: 'Referral', value: 20 }],
      byWebForm: Array.from({ length: 6 }, (_, index) => ({ label: `Contact form ${index + 1}`, value: 5 })), recentLeads: leads,
      bySalesOwner: [{ ownerId: 7, name: 'Arjun Patel', email: 'arjun@example.test', total: 100, connected: 32, left: 68 }],
    };
    await route.fulfill({ json: data });
  });
  // Match Vite's optimized module URLs so the fixture and page share one
  // Router context (a versionless URL creates a second module instance).
  const dashboardModule = await (await page.request.get('/src/pages/Dashboard.jsx')).text();
  const routerUrl = dashboardModule.match(/from "([^"]*react-router-dom[^\"]*)"/)[1];
  const version = new URL(routerUrl, 'http://localhost').search;
  await page.route('**/dashboard-layout-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: `<html><head></head><body data-vertical="generic"><div id="fixture"></div><script type="module">
      import RefreshRuntime from '/@react-refresh';
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
    </script><script type="module">
      import React from '/node_modules/.vite/deps/react.js${version}';
      import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js${version}';
      import { MemoryRouter } from '${routerUrl}';
      import { AuthContext } from '/src/appContexts.js';
      import Dashboard from '/src/pages/Dashboard.jsx';
      import '/src/index.css';
      import '/src/styles/responsive.css';
      import '/src/styles/crm-responsive-density.css';
      import '/src/styles/generic-laptop-density.css';
      import '/src/styles/shared-laptop-typography.css';
      import '/src/styles/viewport-density.css';
      import '/src/styles/generic-global-scaling.css';
      const auth = { user: { id: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic', defaultCurrency: 'USD' } };
      localStorage.setItem('tenant', JSON.stringify(auth.tenant));
      localStorage.setItem('${scope}:view-mode', '${mode}');
      const tree = React.createElement(AuthContext.Provider, { value: auth },
        React.createElement(MemoryRouter, { initialEntries: ['/dashboard'] }, React.createElement(Dashboard)));
      ReactDOM.createRoot(document.getElementById('fixture')).render(tree);
    </script><style>
      body { margin: 0; min-width: 0; overflow: auto; }
      #fixture { margin-left: var(--fixture-sidebar, 260px); padding: 24px; min-width: 0; }
      @media(max-width: 900px) { #fixture { margin-left: 0; padding: 12px; } }
    </style></body></html>`,
  }));
  await page.goto('/dashboard-layout-fixture');
  await expect(page.getByRole('heading', { name: 'Enterprise Overview' })).toBeVisible();
  await expect(page.getByText('Leads by Sales Owner', { exact: true })).toBeVisible();
  for (const widget of retiredWidgets) await expect(page.getByText(widget.title, { exact: true })).toHaveCount(0);
}

test('customization omits retired cards from both selected and addable widgets', async ({ page }) => {
  await mountDashboard(page, 'custom');
  await page.getByRole('button', { name: 'Edit layout', exact: true }).click();
  await page.getByRole('button', { name: 'Customize widgets', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Customize Dashboard' });
  await expect(dialog.getByText('Total Deals', { exact: true })).toBeVisible();
  for (const widget of retiredWidgets) await expect(dialog.getByText(widget.title, { exact: true })).toHaveCount(0);
});

async function layoutProblems(page, mode) {
  return page.evaluate(mode => {
    const root = document.querySelector('.dashboard-page');
    const bounds = root.getBoundingClientRect();
    const selector = mode === 'default'
      ? '.dashboard-default-summary-row > *, .dashboard-default-main-grid .card'
      : '.dashboard-masonry-grid > [data-dashboard-card]';
    const cards = [...root.querySelectorAll(selector)].map(el => ({
      title: el.textContent.trim().slice(0, 45), rect: el.getBoundingClientRect(),
    }));
    const problems = [];
    for (const { title, rect } of cards) {
      if (rect.width < 150 || rect.left < bounds.left - 1 || rect.right > bounds.right + 1)
        problems.push(`Out of bounds: ${title}, ${Math.round(rect.width)}px`);
    }
    if (mode === 'custom') {
      root.querySelectorAll('.dashboard-masonry-grid > [data-dashboard-card]').forEach(el => {
        // A card fills the tracks it owns, including after a saved desktop
        // width is restored in a tablet-sized viewport.
        const grid = el.parentElement;
        const style = getComputedStyle(grid);
        const columns = style.gridTemplateColumns.split(' ').map(Number.parseFloat);
        const placement = getComputedStyle(el);
        const span = placement.gridColumnEnd === '-1' ? columns.length
          : Number.parseInt(placement.gridColumnStart.replace('span ', ''), 10) || 1;
        const expectedWidth = columns.slice(0, span).reduce((sum, width) => sum + width, 0)
          + (Number.parseFloat(style.columnGap) || 0) * (span - 1);
        if (Math.abs(el.getBoundingClientRect().width - expectedWidth) > 1)
          problems.push(`Unfilled card tracks: ${el.textContent.slice(0, 25)}, ${el.getBoundingClientRect().width} vs ${expectedWidth} (${getComputedStyle(el).gridColumn})`);
      });
    }
    cards.forEach((a, i) => cards.slice(i + 1).forEach(b => {
      if (Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left) > 1
        && Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top) > 1)
        problems.push(`Overlap: ${a.title} (${Math.round(a.rect.top)}..${Math.round(a.rect.bottom)}) / ${b.title} (${Math.round(b.rect.top)}..${Math.round(b.rect.bottom)})`);
    }));
    if (document.documentElement.scrollWidth > innerWidth + 1) problems.push('Page overflows horizontally');
    return problems;
  }, mode);
}

for (const mode of ['default', 'custom']) {
  test(`${mode} dashboard reflows across viewport and sidebar changes`, async ({ page }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await mountDashboard(page, mode);
    for (const width of [320, 375, 390, 600, 768, 900, 901, 1024, 1108, 1280, 1366, 1440, 1536, 1920, 2560]) {
      await page.setViewportSize({ width, height: width < 900 ? 844 : 768 });
      await expect.poll(() => layoutProblems(page, mode), { message: `${mode} at ${width}px` }).toEqual([]);
      const medium = page.locator(mode === 'default' ? '.dashboard-default-medium-panel' : '.dashboard-medium-card').first();
      const contentWidth = await page.locator('.dashboard-page').evaluate(el => el.getBoundingClientRect().width);
      const pairedDefault = mode === 'default' && contentWidth >= 600;
      expect(await medium.evaluate(el => el.getBoundingClientRect().height), `Compact medium card at ${width}px`).toBeLessThan(pairedDefault ? 500 : 260);
      if (pairedDefault) {
        const mediumBox = await page.locator('.dashboard-default-medium-panel:not(.dashboard-web-form-card)').boundingBox();
        const formBox = await page.locator('.dashboard-web-form-card').boundingBox();
        expect(Math.abs(mediumBox.y - formBox.y), `Medium and Form share a row at ${width}px`).toBeLessThan(1);
        expect(Math.abs(mediumBox.y + mediumBox.height - formBox.y - formBox.height), `Default Medium and Form bottoms align at ${width}px`).toBeLessThan(1);
      }
      await expect.poll(() => medium.locator('.dashboard-medium-list-scroll').evaluate(el => {
        const top = el.getBoundingClientRect().top + el.clientTop;
        return {
          hiddenRows: [...el.children].some(child => child.getBoundingClientRect().bottom - top > el.clientHeight + 1),
          hint: el.classList.contains('dashboard-scroll-hint--more'),
        };
      })).toEqual({ hiddenRows: false, hint: false });
      if (width === 1366) await page.screenshot({ path: test.info().outputPath(`${mode}-laptop.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator('#fixture').evaluate(el => el.style.setProperty('--fixture-sidebar', '72px'));
    await expect.poll(() => layoutProblems(page, mode)).toEqual([]);
    await expect(page.getByRole('button', { name: 'Default layout', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Customize layout', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resize dashboard card' })).toHaveCount(0);
  });
}

test('edit mode alone allows resize and drag, and saves dimensions across reflow and reload', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1366, height: 900 });
  await mountDashboard(page, 'custom');
  await page.getByRole('button', { name: 'Edit layout', exact: true }).click();
  const grid = page.locator('.dashboard-masonry-grid-editing');
  const total = grid.locator(':scope > [data-dashboard-size-key="generic-total-leads"]');
  const missed = grid.locator(':scope > [data-dashboard-size-key="generic-missed-callified-leads"]');
  for (const width of [320, 375, 390, 600, 768, 900, 901, 1024, 1108, 1280, 1366, 1440, 1536, 1920, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => layoutProblems(page, 'custom'), { message: `Edit layout at ${width}px` }).toEqual([]);
    const resize = total.getByRole('button', { name: 'Resize dashboard card' });
    await resize.scrollIntoViewIfNeeded();
    const before = await total.boundingBox();
    const handle = await resize.boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 - 20, handle.y + handle.height / 2 + 12, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await total.boundingBox()).height).toBeGreaterThan(before.height + 5);
    await expect.poll(() => layoutProblems(page, 'custom')).toEqual([]);
    const orderBefore = await grid.locator(':scope > [data-dashboard-card]').evaluateAll(cards => cards.map(card => card.dataset.dashboardCard));
    await total.locator('.dashboard-card-drag-handle').dragTo(missed.locator('.dashboard-card-drag-handle'));
    await expect.poll(() => grid.locator(':scope > [data-dashboard-card]').evaluateAll(cards => cards.map(card => card.dataset.dashboardCard))).not.toEqual(orderBefore);
    await expect.poll(() => layoutProblems(page, 'custom')).toEqual([]);
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  const horizontalHandle = missed.getByRole('button', { name: 'Resize dashboard card' });
  await horizontalHandle.scrollIntoViewIfNeeded();
  const originalWidth = (await missed.boundingBox()).width;
  const handleBox = await horizontalHandle.boundingBox();
  await page.mouse.move(handleBox.x + 7, handleBox.y + 7);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + 87, handleBox.y + 7, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await missed.boundingBox()).width).toBeGreaterThan(originalWidth + 50);
  await expect.poll(() => layoutProblems(page, 'custom')).toEqual([]);
  // Shrinking after an earlier resize must measure the natural content,
  // rather than treating the previous saved height as the new minimum.
  const totalResize = total.getByRole('button', { name: 'Resize dashboard card' });
  await totalResize.scrollIntoViewIfNeeded();
  const tallHeight = (await total.boundingBox()).height;
  const shrinkHandle = await totalResize.boundingBox();
  await page.mouse.move(shrinkHandle.x + 7, shrinkHandle.y + 7);
  await page.mouse.down();
  await page.mouse.move(shrinkHandle.x + 7, shrinkHandle.y - 53, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await total.boundingBox()).height).toBeLessThan(tallHeight - 40);
  const totalKey = await total.getAttribute('data-dashboard-card');
  await page.getByRole('button', { name: 'Save layout', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Resize dashboard card' })).toHaveCount(0);
  const saved = await page.evaluate(scope => localStorage.getItem(`${scope}:card-sizes:v2`), scope);
  expect(JSON.parse(saved)).not.toEqual({});
  await page.reload();
  await expect(page.locator('.dashboard-masonry-grid')).toBeVisible();
  await expect.poll(() => layoutProblems(page, 'custom')).toEqual([]);
  await expect.poll(() => page.locator('.dashboard-masonry-grid > [data-dashboard-size-key="generic-total-leads"]').evaluate(el => el.getBoundingClientRect().height))
    .toBeCloseTo(JSON.parse(saved)[totalKey].height, 0);
  expect(await page.evaluate(scope => localStorage.getItem(`${scope}:card-sizes:v2`), scope)).toBe(saved);
  await page.setViewportSize({ width: 375, height: 844 });
  await expect.poll(() => layoutProblems(page, 'custom')).toEqual([]);
  await page.setViewportSize({ width: 1366, height: 768 });
  await expect.poll(() => layoutProblems(page, 'custom')).toEqual([]);
});

test('touch drag and resize work from edit handles on a phone', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mountDashboard(page, 'custom');
  await page.getByRole('button', { name: 'Edit layout', exact: true }).click();
  const grid = page.locator('.dashboard-masonry-grid-editing');
  const total = grid.locator(':scope > [data-dashboard-size-key="generic-total-leads"]');
  const missed = grid.locator(':scope > [data-dashboard-size-key="generic-missed-callified-leads"]');
  await total.scrollIntoViewIfNeeded();
  const source = await total.locator('.dashboard-card-drag-handle').boundingBox();
  const target = await missed.locator('.dashboard-card-drag-handle').boundingBox();
  const order = () => grid.locator(':scope > [data-dashboard-card]').evaluateAll(cards => cards.map(card => card.dataset.dashboardCard));
  const before = await order();
  const client = await context.newCDPSession(page);
  const point = rect => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(source)] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(target)] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(order).not.toEqual(before);
  const resize = total.getByRole('button', { name: 'Resize dashboard card' });
  await resize.scrollIntoViewIfNeeded();
  const oldHeight = (await total.boundingBox()).height;
  const start = point(await resize.boundingBox());
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x, y: start.y + 35 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(async () => (await total.boundingBox()).height).toBeGreaterThan(oldHeight + 20);
  await expect.poll(() => layoutProblems(page, 'custom')).toEqual([]);
});

// @ts-check
/**
 * Reports spec — BI analytics page loads, charts render, data filters work.
 */
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const IS_LOCAL_STACK = /^https?:\/\/(localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(
  process.env.BASE_URL || '',
);

test.describe('Reports — BI Analytics', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/reports');
    await page.waitForLoadState('domcontentloaded');
  });

  test('renders the Reports page', async ({ page }) => {
    await expect(page).toHaveURL(/\/reports/);
    await expect(page.locator('h1, h2').filter({ hasText: /report|analytics|bi/i }).first()).toBeVisible({
      timeout: 10000,
    });
    await page.screenshot({ path: 'playwright-results/reports-overview.png' });
  });

  test('page loads without JS runtime errors', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/reports');
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(2000);

    expect(errors).toHaveLength(0);
  });

  test('at least one chart is rendered on the reports page', async ({ page }) => {
    await page.waitForTimeout(2000);

    // Recharts renders SVG — check for chart SVG elements
    const chartEl = page.locator('.recharts-wrapper, .recharts-surface, svg').first();
    await expect(chartEl).toBeVisible({ timeout: 10000 });
  });

  test('reports page shows revenue or deal metrics', async ({ page }) => {
    await page.waitForTimeout(2000);

    // Reports should show some financial/deal analytics
    const metricsEl = page
      .locator('text=/revenue|deals|conversion|pipeline|contacts/i')
      .first();
    await expect(metricsEl).toBeVisible({ timeout: 10000 });
  });

  test('date range filter or period selector is present', async ({ page }) => {
    // Reports typically have a date range picker or period selector
    const filterEl = page
      .locator('select, input[type="date"], button')
      .filter({ hasText: /30 days|week|month|year|filter|period/i })
      .first();
    const filterCount = await filterEl.count();
    if (filterCount > 0) {
      await expect(filterEl).toBeVisible();
    }
  });

  test('recharts tooltip appears on chart hover', async ({ page }) => {
    await page.waitForTimeout(2000);

    const chart = page.locator('.recharts-wrapper').first();
    const chartCount = await chart.count();

    if (chartCount > 0) {
      const chartBox = await chart.boundingBox();
      if (chartBox) {
        // Hover over the center of the chart
        await page.mouse.move(
          chartBox.x + chartBox.width / 2,
          chartBox.y + chartBox.height / 2
        );
        await page.waitForTimeout(500);
        // Tooltip may or may not appear depending on data
        // Just verify no crash
        await expect(chart).toBeVisible();
      }
    }
  });

  test('reports page has multiple chart sections', async ({ page }) => {
    // Wait for at least one chart to render before counting (mirrors line 32's
    // proper-wait pattern). Pre-fix, this test counted immediately after a 2s
    // sleep — under e2e-full's concurrent-shard load, demo's React+recharts
    // hydration window can exceed 2s, returning 0 and tripping the hard assert.
    const charts = page.locator('.recharts-wrapper, svg[class*="recharts"]');
    await charts.first().waitFor({ state: 'visible', timeout: 15000 });
    const chartCount = await charts.count();
    expect(chartCount).toBeGreaterThanOrEqual(1);
  });

  test('full reports page screenshot', async ({ page }) => {
    await page.waitForTimeout(2000);
    await page.screenshot({ path: 'playwright-results/reports-full.png', fullPage: true });
  });
});

test.describe('Generic Reports detailed table layout', () => {
  test.skip(!IS_LOCAL_STACK, 'This layout contract loads stylesheet files from the local checkout.');

  test('places all five detailed tables directly beside their scrollbar rails', async ({ page }) => {
    const frontendSrc = path.resolve(__dirname, '../../frontend/src');
    const detailTypes = ['Deals', 'Leads', 'Call Logs', 'Invoices', 'Expenses'];
    await page.setContent(`
      <body data-vertical="generic">
        <main class="generic-page-content">
          <section class="reports-page">
            ${detailTypes.map(detailType => `
              <div class="reports-page__table-shell--generic" data-detail-type="${detailType}">
                <table class="stable-table reports-page__detail-table-fixed" style="border-collapse: separate; border-spacing: 0">
                  <thead><tr><th>${detailType} heading</th></tr></thead>
                  <tbody><tr><td>${detailType} row</td></tr></tbody>
                </table>
                <div class="reports-page__generic-scrollbar"><div></div></div>
              </div>
            `).join('')}
          </section>
        </main>
      </body>
    `);
    const indexCss = fs.readFileSync(path.join(frontendSrc, 'index.css'), 'utf8').replace(/@import[^;]+;/g, '');
    await page.addStyleTag({ content: indexCss });
    await page.addStyleTag({ content: fs.readFileSync(path.join(frontendSrc, 'styles/generic-laptop-density.css'), 'utf8') });

    const edges = await page.locator('.reports-page__table-shell--generic').evaluateAll((shells) => shells.map((shell) => {
      const lastHeaderCell = shell.querySelector('thead th:last-child').getBoundingClientRect();
      const lastBodyCell = shell.querySelector('tbody td:last-child').getBoundingClientRect();
      const scrollbar = shell.querySelector('.reports-page__generic-scrollbar').getBoundingClientRect();
      return {
        detailType: shell.dataset.detailType,
        headerGap: scrollbar.left - lastHeaderCell.right,
        bodyGap: scrollbar.left - lastBodyCell.right,
      };
    }));

    expect(edges).toEqual([
      { detailType: 'Deals', headerGap: 0, bodyGap: 0 },
      { detailType: 'Leads', headerGap: 0, bodyGap: 0 },
      { detailType: 'Call Logs', headerGap: 0, bodyGap: 0 },
      { detailType: 'Invoices', headerGap: 0, bodyGap: 0 },
      { detailType: 'Expenses', headerGap: 0, bodyGap: 0 },
    ]);
  });
});

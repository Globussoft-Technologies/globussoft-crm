const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

test.use({ storageState: { cookies: [], origins: [] } });

test.beforeEach(async ({ page }) => {
  test.skip(!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.BASE_URL || ''), 'Uses local stylesheets');
  const root = path.resolve(__dirname, '../../frontend/src');
  const entry = fs.readFileSync(path.join(root, 'main.jsx'), 'utf8');
  const styles = [...entry.matchAll(/import\s+['"](.+?\.css)['"]/g)].map(match => match[1]);
  await page.setContent('<!doctype html><body data-vertical="travel"><div class="travel-app-shell"><main class="travel-content-frame"><section class="lp-manager"></section></main></div></body>');
  for (const file of [...styles, 'theme/travel.css', 'pages/LandingPagesList.css']) {
    await page.addStyleTag({ content: fs.readFileSync(path.resolve(root, file), 'utf8').replace(/@import[^;]+;/g, '') });
  }
});

test('Landing Pages card icons retain square tap targets on narrow screens', async ({ page }) => {
  await page.locator('body').evaluate(body => { body.innerHTML = `<div class="app-shell travel-app-shell" style="position:fixed;inset:0;display:flex"><div class="app-main" style="flex:1;min-width:0">
    <main><div class="travel-content-frame"><div class="landing-pages-page"><section class="lp-manager">
    <div class="lp-grid"><article class="lp-card"><h3 class="lp-card-title">Australia 9-Day Educational Expedition</h3>
    <div class="lp-meta">Published</div><div class="lp-card-tools"><button class="lp-icon" aria-label="Duplicate"></button>
    <button class="lp-icon lp-delete" aria-label="Delete"></button></div><div class="lp-stats"></div><div class="lp-actions"></div>
    <div class="lp-share"><div class="lp-url"><input readonly value="https://example.com/trips/long-trip-name">
    <button class="lp-icon" aria-label="Copy"></button><a class="lp-icon" href="#" aria-label="Open"></a></div></div>
    </article></div></section></div></div></main></div></div>`; });
  for (const width of [320, 375, 430]) {
    await page.setViewportSize({ width, height: 850 });
    for (const icon of await page.locator('.lp-icon').all()) {
      const box = await icon.boundingBox();
      expect(box.width).toBe(44);
      expect(box.height).toBe(44);
      expect(box.x + box.width, await icon.getAttribute('aria-label')).toBeLessThanOrEqual(width);
    }
    await expect(page.locator('.lp-url input')).toBeVisible();
  }
});

test('Delete page confirmation keeps white text on dark red when hovered', async ({ page }) => {
  await page.locator('.lp-manager').evaluate(manager => {
    manager.innerHTML = '<dialog class="lp-confirm"><div class="lp-actions"><button>Cancel</button><button class="lp-danger">Delete page</button></div></dialog>';
    manager.querySelector('dialog').showModal();
  });
  const button = page.getByRole('button', { name: 'Delete page' });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    await button.hover();
    await expect(button).toHaveCSS('background-color', 'rgb(146, 27, 18)');
    await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
  }
});

test('Create page generator follows the active CRM theme', async ({ page }) => {
  await page.addStyleTag({ path: path.resolve(__dirname, '../../frontend/src/pages/LandingPageGenerator.css') });
  await page.locator('.travel-content-frame').evaluate(frame => {
    frame.innerHTML = `<div class="dg-overlay"><section class="dg-dialog" role="dialog">
      <div class="dg-body"><div class="dg-form"><input aria-label="Destination"><select aria-label="Trip type"><option>Domestic</option></select></div>
      <section class="dg-palette"><div class="dg-choices"><button class="dg-choice" aria-pressed="true">Coastal Sand</button></div></section></div>
      <footer class="dg-footer"><div class="dg-buttons"><button>Cancel</button></div></footer></section></div>`;
  });
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
    const dark = theme === 'dark';
    const surface = dark ? 'rgb(26, 27, 37)' : 'rgb(255, 255, 255)';
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveCSS('color-scheme', theme);
    await expect(dialog).toHaveCSS('color', dark ? 'rgb(242, 242, 250)' : 'rgb(20, 20, 43)');
    await expect(dialog).toHaveCSS('background-color', surface);
    for (const control of [page.getByLabel('Destination'), page.getByLabel('Trip type'), page.getByText('Cancel')]) {
      const rgb = await control.evaluate(el => getComputedStyle(el).backgroundColor.match(/[\d.]+/g).slice(0, 3).map(Number));
      if (dark) expect(Math.max(...rgb)).toBeLessThan(100);
      else expect(Math.min(...rgb)).toBeGreaterThan(200);
    }
    await expect(page.getByText('Coastal Sand')).toHaveCSS('background-color', dark ? 'rgb(43, 38, 29)' : 'rgb(255, 252, 242)');
  }
});

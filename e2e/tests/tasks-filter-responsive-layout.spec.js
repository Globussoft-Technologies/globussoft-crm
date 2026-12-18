const { test, expect } = require('@playwright/test');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

test.use({ storageState: { cookies: [], origins: [] } });
const IS_LOCAL_STACK = /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.BASE_URL || '');
test.skip(!IS_LOCAL_STACK, 'Local Vite fixture only');

const widths = [320, 375, 390, 430, 600, 700, 768, 899, 900, 1024, 1150, 1280, 1366, 1440, 1536, 1800, 1919, 1920, 2560, 3840];
const mainSource = readFileSync(resolve(__dirname, '../../frontend/src/main.jsx'), 'utf8');
const styleImports = [...mainSource.matchAll(/import\s+['"]\.\/([^'"]+\.css)['"]/g)]
  .map(([, path]) => `import '/src/${path}';`).join('\n');

async function mountTasks(page, theme) {
  await page.route('**/src/App.jsx', route => route.fulfill({
    contentType: 'application/javascript',
    body: "export { AuthContext, ThemeContext } from '/src/appContexts.js';",
  }));
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const data = path === '/api/tasks' ? [
      { id: 1, title: 'Renewal follow up', priority: 'High', status: 'Pending', userId: 1, user: { id: 1, name: 'Priya Sharma' } },
      { id: 2, title: 'Confirm appointment', priority: 'Low', status: 'Pending', userId: 2, user: { id: 2, name: 'Arjun Patel' } },
    ] : path === '/api/staff' ? [] : {};
    return route.fulfill({ json: data });
  });
  const source = await (await page.request.get('/src/pages/Tasks.jsx')).text();
  const routerUrl = source.match(/from "([^"]*react-router-dom[^\"]*)"/)[1];
  const version = new URL(routerUrl, 'http://localhost').search;
  await page.route('**/tasks-filter-layout-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: `<html data-theme="${theme}"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
      <body data-vertical="generic"><div id="fixture"></div><script type="module">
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
      import { NotifyProvider } from '/src/utils/notify.jsx';
      import Tasks from '/src/pages/Tasks.jsx';
      ${styleImports}
      const tree = React.createElement(AuthContext.Provider, { value: {
        user: { userId: 1, role: 'ADMIN' }, tenant: { id: 1, vertical: 'generic' },
      } }, React.createElement(NotifyProvider, null,
        React.createElement(MemoryRouter, { initialEntries: ['/tasks'] },
          React.createElement('div', { className: 'app-shell' },
            React.createElement('div', { className: 'app-main' },
              React.createElement('main', { className: 'generic-page-content' }, React.createElement(Tasks)))))));
      ReactDOM.createRoot(document.getElementById('fixture')).render(tree);
      </script></body></html>`,
  }));
  await page.goto('/tasks-filter-layout-fixture');
  await expect(page.getByLabel('Filter by assignee')).toBeVisible();
  // Compare settled layouts rather than sampling controls mid-transition.
  await page.addStyleTag({ content: '*,*::before,*::after { transition:none!important; animation:none!important; }' });
}

for (const theme of ['dark', 'light']) {
  test(`task filter heights match at responsive breakpoints (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await mountTasks(page, theme);
    for (const sidebar of [0, 240]) {
      for (const width of widths) {
        await page.setViewportSize({ width, height: 1000 });
        await page.locator('.app-main').evaluate((element, sidebarWidth) => {
          element.style.marginLeft = innerWidth >= 900 ? `${sidebarWidth}px` : '0px';
        }, sidebar);
        for (const priority of ['Any priority', 'High', 'Critical', 'Medium', 'Low']) {
          await page.getByLabel('Filter by priority', { exact: true }).click();
          await page.getByRole('button', { name: priority, exact: true }).click();
          const controls = await page.locator('.tasks-filterbar [aria-label^="Filter by"]').evaluateAll(elements => elements.map(element => ({
            name: element.getAttribute('aria-label'), height: element.getBoundingClientRect().height,
          })));
          const heights = controls.map(control => control.height);
          expect(Math.max(...heights) - Math.min(...heights), JSON.stringify({ width, sidebar, priority, controls })).toBeLessThanOrEqual(0.1);
        }
      }
    }
  });
}

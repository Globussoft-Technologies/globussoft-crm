const { defineConfig } = require('playwright/test');

// Render the real dashboard with local fixtures; no database or login needed.
module.exports = defineConfig({
  testDir: './tests',
  testMatch: 'dashboard-responsive-layout.spec.js',
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:5173',
    browserName: 'chromium',
    headless: true,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {},
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1',
    cwd: '../frontend',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
  },
});

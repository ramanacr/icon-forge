import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.pw.ts',
  globalSetup: './tests/playwright-global-setup.ts',
  testIgnore: '**/devserver/**', // run by playwright.devserver.config.ts (needs ng serve)
  fullyParallel: true,
  // The shipped app registers a service worker (WU-35); only tests/pwa opts in so other suites see uncached network behaviour.
  // In CI, keep a screenshot of each failed test next to its page snapshot (error-context.md) so intermittent failures can be
  // diagnosed. No trace: recording one fetches blob: resources from inside the page, which the CSP checks report as violations.
  use: { serviceWorkers: 'block', ...(process.env.CI ? { screenshot: 'only-on-failure' as const } : {}) },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', launchOptions: process.env.ICONFORGE_CHROMIUM_EXECUTABLE ? { executablePath: process.env.ICONFORGE_CHROMIUM_EXECUTABLE } : {} } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});

import { defineConfig } from '@playwright/test';

/** Dev-server smoke check (`pnpm test:devserver`): runs `ng serve` and loads it; kept out of the main config so the parity run stays on the production build. */
export default defineConfig({
  testDir: './tests/devserver',
  testMatch: '**/*.pw.ts',
  workers: 1,
  webServer: {
    command: 'pnpm --filter @iconforge/web start --port 4200',
    url: 'http://127.0.0.1:4200/',
    reuseExistingServer: false,
    // Angular turns the persistent cache (and with it Vite prebundling and package externalisation) off when CI is set, which hides
    // exactly the resolution failures developers hit locally; run the server the way a developer does, whatever runs this config.
    env: { CI: '0' },
    timeout: 180_000,
  },
  use: { baseURL: 'http://127.0.0.1:4200', serviceWorkers: 'block' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', launchOptions: process.env.ICONFORGE_CHROMIUM_EXECUTABLE ? { executablePath: process.env.ICONFORGE_CHROMIUM_EXECUTABLE } : {} } },
  ],
});

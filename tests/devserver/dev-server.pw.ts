import { expect, test } from '@playwright/test';

// Guards the pnpm isolated layout against `ng serve` failing with a Vite "Failed to resolve import" overlay: Angular roots Vite at
// <repo>/.angular/vite-root, which only finds runtime deps hoisted to <repo>/node_modules (see publicHoistPattern in pnpm-workspace.yaml).
test('dev server serves the app shell with no Vite error overlay', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Create project' })).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByLabel('Open project file')).toBeEnabled();
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

import { expect, test } from '@playwright/test';

// Guards the pnpm isolated layout against `ng serve` failing with a Vite "Failed to resolve import" error: Angular bundles what tsconfig
// `paths` resolves and leaves other bare specifiers to Vite, which resolves from <repo>/.angular/vite-root (so third-party runtime deps
// are hoisted via publicHoistPattern in pnpm-workspace.yaml and every @iconforge/* export needs a tsconfig.base.json `paths` entry).
test('dev server serves the app shell with no Vite error overlay', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Create project' })).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByLabel('Open project file')).toBeEnabled();
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

// Lazy chunks and workers (editor-core, the compiler worker, outline WASM) are only requested on demand, so the shell alone cannot show
// an unresolved import inside them; Vite resolves imports when it serves a module, so request every module reachable from main.js.
test('every module reachable from the entry point is served without a resolve error', async ({ request }) => {
  // Root-relative references only: Vite's pre-bundled dependencies carry their own relative chunk imports, served from another prefix.
  const reference = /["'`]\/((?:chunk|worker)-[A-Z0-9]+\.js)/g;
  const pending = ['main.js'];
  const seen = new Set<string>();
  const failures: string[] = [];
  while (pending.length > 0) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const response = await request.get(`/${file}`);
    const body = await response.text();
    if (!response.ok() || !(response.headers()['content-type'] ?? '').includes('javascript') || body.includes('Failed to resolve import')) {
      failures.push(`${file}: HTTP ${response.status()} ${body.match(/Failed to resolve import[^\n]*/)?.[0] ?? ''}`);
      continue;
    }
    for (const match of body.matchAll(reference)) pending.push(match[1]!);
  }
  expect(failures).toEqual([]);
  expect(seen.size).toBeGreaterThan(5);
});

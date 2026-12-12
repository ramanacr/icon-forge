import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { SECURITY_HEADERS, contentSecurityPolicy } from '../../deploy/web/headers.mjs';
import { createStaticServer } from '../../deploy/web/static-server.mjs';

/**
 * WU-35: shipped headers, offline PWA and the update flow. By default the Node static server (same headers module as
 * nginx.conf) serves dist/web/browser; set ICONFORGE_BASE_URL to run the header and offline checks against the built
 * container (CI "web-container" job). The update test always uses its own mutable copy of the build.
 */
test.use({ serviceWorkers: 'allow' });
const build = resolve('dist/web/browser');
const external = process.env.ICONFORGE_BASE_URL;
const servers: Server[] = [];

async function serve(root: string): Promise<{ url: string; server: Server }> {
  // The production header set minus upgrade-insecure-requests: WebKit upgrades loopback subresources to https (TLS errors),
  // so only plain-HTTP Node servers omit it. The container run (ICONFORGE_BASE_URL) is checked against the full header.
  const server = createStaticServer(root, { upgradeInsecureRequests: false });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}
const close = (server: Server): Promise<void> => new Promise(done => { server.close(() => done()); server.closeAllConnections(); });
test.afterAll(async () => { await Promise.all(servers.map(server => server.listening ? close(server) : undefined)); });

/** Navigate again to the same document (what a reload does) without waiting on lifecycle events Firefox may not emit. */
const reopen = async (page: Page, url = page.url()): Promise<void> => { await page.goto(url, { waitUntil: 'commit' }); };

/** Wait for the service worker to control the page with the full manifest installed. */
async function waitForInstalled(page: Page, base: string): Promise<void> {
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(async () => page.evaluate(async () => (await (await fetch('/ngsw/state')).text())), { timeout: 60_000 })
    .toMatch(/Driver state: NORMAL/);
  await reopen(page, base);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
}

test('served headers match the specification and cache policy', async ({ request }) => {
  const { url } = external ? { url: external } : await serve(build);
  const responses = await Promise.all(['/', '/manifest.webmanifest', '/ngsw.json', '/ngsw-worker.js'].map(path => request.get(url + path)));
  const index = external ? await responses[0]!.text() : await readFile(join(build, 'index.html'), 'utf8');
  const hashed = /(?:src|href)="((?:main|styles)-[A-Za-z0-9_]{8}\.(?:js|css))"/.exec(index)![1]!;
  const wasm = await request.get(`${url}/assets/outline/iconforge_outline_wasm_bg.wasm`);
  const asset = await request.get(`${url}/${hashed}`);
  const health = await request.get(`${url}/healthz`);
  const expectedCsp = external ? contentSecurityPolicy() : contentSecurityPolicy({ upgradeInsecureRequests: false });
  for (const response of [...responses, wasm, asset, health]) {
    expect(response.status(), response.url()).toBe(200);
    const headers = response.headers();
    expect(headers['content-security-policy'], response.url()).toBe(expectedCsp);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (name !== 'Content-Security-Policy') expect(headers[name.toLowerCase()], `${name} ${response.url()}`).toBe(value);
    }
  }
  expect(expectedCsp).toContain("'wasm-unsafe-eval'");
  expect(wasm.headers()['content-type']).toBe('application/wasm');
  expect(new Uint8Array(await wasm.body()).slice(0, 4)).toEqual(new Uint8Array([0, 0x61, 0x73, 0x6d]));
  expect(asset.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
  for (const response of responses) expect(response.headers()['cache-control'], response.url()).toBe('no-cache');
  expect(responses[1]!.headers()['content-type']).toContain('manifest+json');
  expect((await health.text()).trim()).toBe('ok');
});

test('B-12: no default Trusted Types policy; script URLs outside the named allowlist are refused; the editor and service worker still start', async ({ page, browserName }) => {
  const local = external ? null : await serve(build);
  const url = external ?? local!.url;
  const violations: string[] = [];
  page.on('console', message => { if (/trusted ?type|Refused to/i.test(message.text())) violations.push(message.text()); });
  // In Firefox this first navigation now and then never commits (no response within the test timeout). Record what the
  // browser sent and what the server received, so a failure says which side stalled.
  const seen: string[] = [];
  local?.server.on('request', request => seen.push(`server received ${request.method} ${request.url}`));
  page.on('request', request => seen.push(`browser sent ${request.method()} ${request.url()}`));
  page.on('response', response => seen.push(`browser got ${response.status()} ${response.url()}`));
  page.on('requestfailed', request => seen.push(`browser failed ${request.url()}: ${request.failure()?.errorText}`));
  try {
    await page.goto(url, { waitUntil: 'commit', timeout: 20_000 });
  } catch (error) {
    console.log(`B-12 first navigation did not commit (${browserName}):\n${seen.join('\n') || '(no request seen on either side)'}`);
    throw error;
  }
  await page.waitForSelector('[data-testid="app-ready"], main, app-root');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const startupViolations = violations.filter(text => /trusted ?type/i.test(text));
  const probe = await page.evaluate(async () => {
    const api = (window as unknown as { trustedTypes?: { createPolicy(name: string, rules: object): unknown } }).trustedTypes;
    const outcome = async (action: () => unknown): Promise<string> => { try { await action(); return 'allowed'; } catch (error) { return (error as Error).name; } };
    return { supported: Boolean(api),
      defaultPolicy: api ? await outcome(() => api.createPolicy('default', { createScriptURL: (value: string) => value })) : 'n/a',
      stringWorker: api ? await outcome(() => new Worker('/capability-worker.js', { type: 'module' })) : 'n/a',
      blobWorker: api ? await outcome(() => new Worker(URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' })))) : 'n/a' };
  });
  if (browserName !== 'firefox') {
    expect(probe.supported).toBe(true);
    expect(probe).toMatchObject({ defaultPolicy: 'TypeError', stringWorker: 'TypeError', blobWorker: 'TypeError' });
  }
  expect(startupViolations).toEqual([]);
});

test('the web manifest is installable and its precache covers app and WASM', async ({ request }) => {
  const { url } = external ? { url: external } : await serve(build);
  const manifest = await (await request.get(`${url}/manifest.webmanifest`)).json();
  expect(manifest).toMatchObject({ name: 'IconForge', display: 'standalone', start_url: '/', scope: '/' });
  expect(manifest.icons.map((icon: { sizes: string }) => icon.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  for (const icon of manifest.icons) expect((await request.get(`${url}/${icon.src}`)).status(), icon.src).toBe(200);
  const ngsw = await (await request.get(`${url}/ngsw.json`)).json();
  const urls = Object.keys(ngsw.hashTable) as string[];
  expect(urls).toEqual(expect.arrayContaining(['/index.html', '/manifest.webmanifest', '/assets/outline/iconforge_outline_wasm_bg.wasm',
    '/assets/resvg/index_bg.wasm', '/assets/woff2/encoder.wasm']));
  expect(urls.filter(path => /^\/(?:main|chunk|worker|styles)-/.test(path)).length).toBeGreaterThan(10);
});

test('the app reloads and works offline after the first visit', async ({ page, context, browserName }) => {
  test.setTimeout(120_000);
  const local = external ? null : await serve(build);
  const base = external ?? local!.url;
  await page.goto(base);
  await waitForInstalled(page, base);
  // Truly offline: the origin stops listening (connection refused). Network emulation (`setOffline`) is only used against an
  // external container and only in Chromium: Firefox and WebKit apply it before the service worker sees the navigation.
  if (local) await close(local.server);
  else { test.skip(browserName !== 'chromium', 'cannot stop an external origin; offline emulation breaks SW navigations here'); await context.setOffline(true); }

  // Firefox never settles lifecycle events for reloads under a service worker; the rendered shell is what is asserted.
  await reopen(page);
  // Only errors of the offline document count: navigating away cancels the previous document's in-flight chunk imports,
  // which WebKit reports as 'Importing a module script failed' (a load-dependent flake when listened to from the start).
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('button', { name: 'Create project' })).toBeVisible();
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('button', { name: 'Add icon' }).click();
  await page.getByRole('button', { name: 'Add rectangle' }).click();
  await expect(page.locator('svg [data-node-id]')).toHaveCount(1);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export SVG' }).click();
  expect((await downloadPromise).suggestedFilename()).toBe('icon-1.svg');
  // Precached WASM (compiled with streaming from the worker's cache) is available without the network.
  const magic = await page.evaluate(async () => {
    const response = await fetch('/assets/outline/iconforge_outline_wasm_bg.wasm');
    return { status: response.status, type: response.headers.get('content-type'), bytes: Array.from(new Uint8Array(await response.arrayBuffer()).slice(0, 4)) };
  });
  expect(magic).toMatchObject({ status: 200, bytes: [0, 0x61, 0x73, 0x6d] });
  expect(errors).toEqual([]);
});

test('a new release prompts for reload and respects unsaved-to-file work', async ({ page }) => {
  test.skip(Boolean(external), 'needs a mutable copy of the build');
  test.setTimeout(150_000);
  const copy = await mkdtemp(join(tmpdir(), 'iconforge-pwa-'));
  try {
    await cp(build, copy, { recursive: true });
    const { url } = await serve(copy);
    await page.goto(url);
    await waitForInstalled(page, url);
    await page.getByRole('button', { name: 'Create project' }).click();
    await expect(page.getByRole('button', { name: 'Add icon' })).toBeEnabled();

    // Publish a release: change the shell document and regenerate ngsw.json exactly as the Angular build does.
    const publish = async (marker: string): Promise<void> => {
      const index = join(copy, 'index.html');
      await writeFile(index, (await readFile(index, 'utf8')).replace('<head>', `<head><!-- ${marker} -->`));
      execFileSync(process.execPath, [resolve('apps/web/node_modules/@angular/service-worker/ngsw-config.js'), relative(process.cwd(), copy),
        'apps/web/ngsw-config.json']);
    };
    // A reload in flight destroys the execution context; treat that as "not yet".
    const runs = (marker: string): Promise<boolean> => page.evaluate(value => document.head.innerHTML.includes(value), marker).catch(() => false);
    const banner = page.getByRole('region', { name: 'App update' });

    await publish('iconforge-release-2');
    await reopen(page);
    await expect(banner).toBeVisible({ timeout: 90_000 });
    await expect(banner).toContainText('A new version of IconForge is ready');
    // The project exists only in the browser, so reloading needs explicit confirmation.
    await banner.getByRole('button', { name: 'Reload now' }).click();
    await expect(banner.getByRole('alert')).toContainText('not saved to a file');
    await banner.getByRole('button', { name: 'Not now' }).click();
    await expect(banner.getByRole('button', { name: 'Reload now' })).toBeVisible();
    expect(await runs('iconforge-release-2')).toBe(false);
    await banner.getByRole('button', { name: 'Reload now' }).click();
    await banner.getByRole('button', { name: 'Reload anyway' }).click();
    await expect.poll(() => runs('iconforge-release-2'), { timeout: 30_000 }).toBe(true);
    await expect(banner).toBeHidden();

    // "Later" dismisses the prompt without reloading.
    await publish('iconforge-release-3');
    await reopen(page);
    await expect(banner).toBeVisible({ timeout: 90_000 });
    await banner.getByRole('button', { name: 'Later' }).click();
    await expect(banner).toBeHidden();
    expect(await runs('iconforge-release-3')).toBe(false);
  } finally { await rm(copy, { recursive: true, force: true }); }
});

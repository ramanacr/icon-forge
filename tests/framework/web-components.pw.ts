import type { Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { generateFrameworkPackages } from '../../packages/export-framework/src/generate.js';
import { startStaticServer } from '../helpers/static-server.js';

/**
 * Generated custom elements (framework packages) run under the production CSP with Trusted Types enforced, on all
 * three engines: the SVG is built with DOM calls, labels set the accessible name, an empty label hides the icon, and
 * `size` changes width and height.
 */
const home = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" role="img"><title>Home</title>'
  + '<g><path d="M3 10L12 3L21 10Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" stroke-miterlimit="4" fill-rule="nonzero"/></g>'
  + '<rect x="9" y="14" width="6" height="7" rx="0" ry="0" fill="currentColor"/></svg>\n';
const dot = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true"><ellipse cx="8" cy="8" rx="4" ry="4" fill="currentColor"/></svg>\n';

let server: Server;
let baseUrl: string;
const root = mkdtempSync(join(tmpdir(), 'iconforge-elements-'));

test.beforeAll(async () => {
  const files = generateFrameworkPackages([
    { name: 'home', svg: home, accessibility: { kind: 'informative', label: 'Home' } },
    { name: 'dot', svg: dot, accessibility: { kind: 'decorative' } },
  ], { frameworks: ['web-component'], packageName: '@acme/icons', version: '1.0.0', elementPrefix: 'acme' });
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  writeFileSync(join(root, 'main.js'), "import { defineAllIcons } from './web-component/index.js';\ndefineAllIcons();\ndocument.body.dataset.ready = 'true';\n");
  writeFileSync(join(root, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Icons</title>
<script type="module" src="./main.js"></script></head><body style="color: rgb(200, 0, 0)">
<acme-icon-home id="named"></acme-icon-home>
<acme-icon-home id="hidden" label="" size="32"></acme-icon-home>
<acme-icon-dot id="decorative"></acme-icon-dot>
<button type="button" aria-label="Close"><acme-icon-dot id="in-button"></acme-icon-dot></button>
</body></html>`);
  ({ server, baseUrl } = await startStaticServer(root));
});
test.afterAll(async () => {
  await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); });
  rmSync(root, { recursive: true, force: true });
});

test('generated custom elements render accessible SVG under CSP and Trusted Types', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
  page.on('console', message => { if (message.type() === 'error') problems.push(`console: ${message.text()}`); });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      (window as unknown as { __violations: string[] }).__violations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
    (window as unknown as { __violations: string[] }).__violations = [];
  });
  const response = await page.goto(`${baseUrl}/index.html`);
  expect(response?.headers()['content-security-policy']).toContain("require-trusted-types-for 'script'");
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');

  const read = (id: string): Promise<Record<string, string | null>> => page.evaluate(selector => {
    const svg = document.getElementById(selector)!.shadowRoot!.querySelector('svg')!;
    return {
      ns: svg.namespaceURI, role: svg.getAttribute('role'), label: svg.getAttribute('aria-label'), hidden: svg.getAttribute('aria-hidden'),
      width: svg.getAttribute('width'), children: String(svg.children.length), path: svg.querySelector('path')?.getAttribute('stroke-width') ?? null,
      box: String(Math.round(svg.getBoundingClientRect().width)),
    };
  }, id);
  expect(await read('named')).toMatchObject({ ns: 'http://www.w3.org/2000/svg', role: 'img', label: 'Home', hidden: null, width: '1em', children: '2', path: '2' });
  expect(await read('hidden')).toMatchObject({ role: null, label: null, hidden: 'true', width: '32', box: '32' });
  expect(await read('decorative')).toMatchObject({ role: null, hidden: 'true' });
  await expect(page.getByRole('img', { name: 'Home' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Close' })).toBeVisible();

  await page.evaluate(() => document.getElementById('decorative')!.setAttribute('label', 'Online'));
  expect(await read('decorative')).toMatchObject({ role: 'img', label: 'Online', hidden: null });
  await page.evaluate(() => document.getElementById('named')!.setAttribute('size', '48'));
  expect(await read('named')).toMatchObject({ width: '48', box: '48' });

  expect(await page.evaluate(() => (window as unknown as { __violations: string[] }).__violations)).toEqual([]);
  expect(problems).toEqual([]);
});

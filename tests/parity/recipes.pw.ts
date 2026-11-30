import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, test } from '@playwright/test';
import { canonicalJson } from '../../packages/project-model/src/index.js';
import { evaluateRecipe } from '../../packages/recipes/src/index.js';

/**
 * WU-40 parity (ADR-007, ADR-018): every recipe fixture, at its defaults and at varied arguments, evaluates in Chromium,
 * Firefox and WebKit to canonical JSON byte-identical to Node and to the committed golden hashes.
 */
const fixtureDir = resolve('tests/fixtures/recipes');
const NS = '0198e09b-a810-7000-8000-000000000001';
let outputDir: string;
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-recipes-'));
  await build({ entryPoints: { recipes: resolve('packages/recipes/src/index.ts'), model: resolve('packages/project-model/src/index.ts') },
    outdir: outputDir, bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
  server = createServer(async (request, response) => {
    const name = request.url?.slice(1);
    if (name !== 'recipes.js' && name !== 'model.js') { response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>'); return; }
    response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, name)));
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  await new Promise<void>(done => { server?.close(() => done()); server?.closeAllConnections(); });
  if (outputDir) await rm(outputDir, { recursive: true, force: true });
});

test('recipe evaluation is byte-identical in Node and the browser', async ({ page }) => {
  const golden = JSON.parse(await readFile(join(fixtureDir, 'golden.json'), 'utf8')) as Record<string, string>;
  const cases: { name: string; recipe: unknown; args: Record<string, number | boolean> }[] = [];
  for (const file of (await readdir(fixtureDir)).filter(file => file.endsWith('.json') && file !== 'golden.json').sort()) {
    const recipe = JSON.parse(await readFile(join(fixtureDir, file), 'utf8'));
    const name = file.replace(/\.json$/, '');
    cases.push({ name, recipe, args: {} });
    for (const [param, declared] of Object.entries((recipe.parameters ?? {}) as Record<string, any>)) {
      const value = typeof declared === 'object' ? declared.default : declared;
      // Off-grid values exercise half-quantum rounding and the deterministic trig away from multiples of 90 degrees.
      cases.push({ name: `${name}:${param}`, recipe, args: { [param]: typeof value === 'boolean' ? !value
        : declared.max !== undefined && value + 0.3337 > declared.max ? value - 0.3337 : Number.isInteger(value) && param === 'sides' ? value + 2 : value + 0.3337 } });
    }
  }
  const node = cases.map(({ recipe, args }) => canonicalJson(evaluateRecipe(recipe, { idNamespace: NS, arguments: args })));
  for (const name of Object.keys(golden)) {
    expect(createHash('sha256').update(node[cases.findIndex(item => item.name === name)]!).digest('hex'), name).toBe(golden[name]);
  }
  await page.goto(baseUrl);
  const browser = await page.evaluate(async ({ cases, ns, base }) => {
    const { evaluateRecipe: evaluate } = await import(`${base}/recipes.js`);
    const { canonicalJson: canonical } = await import(`${base}/model.js`);
    return cases.map(({ recipe, args }: { recipe: unknown; args: Record<string, number | boolean> }) =>
      canonical(evaluate(recipe, { idNamespace: ns, arguments: args })) as string);
  }, { cases, ns: NS, base: baseUrl });
  expect(cases.length).toBeGreaterThan(10);
  cases.forEach(({ name }, index) => expect(browser[index], name).toBe(node[index]));
});

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, test, type Page } from '@playwright/test';
import { encodeProjectArchive } from '@iconforge/persistence';
import type { IconV1, ProjectV1, SceneNodeV1 } from '@iconforge/project-model';
import { createStaticServer } from '../../deploy/web/static-server.mjs';
import { GOLDEN_CASES } from '../fixtures/compiler/golden.js';
import { BUDGET, gate } from './budgets.js';

/**
 * WU-36: budget rows that had no automated check. Chromium enforces BUDGET (+10 % tolerance, BB); Firefox and WebKit run
 * the same scenarios and assert only correctness. Run in isolation (`pnpm test:perf`, --workers=1): timings under a
 * parallel suite are load measurements, not budget measurements.
 */
const dist = resolve('dist/web/browser');
const servers: Server[] = [];
let outputDir: string;
let tools: Server;
let toolsUrl: string;
let appUrl: string;

const fixtureId = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;

/** `count` icons cloned from the golden outline set with unique ids and names. */
function iconSet(count: number): IconV1[] {
  const templates = GOLDEN_CASES['outline-24']!.project.icons;
  let next = 0x10_0000;
  const remap = (node: SceneNodeV1): SceneNodeV1 => ({ ...node, id: fixtureId(next++),
    ...(node.type === 'group' ? { children: node.children.map(remap) } : {}) } as SceneNodeV1);
  return Array.from({ length: count }, (_, index) => { const template = templates[index % templates.length]!;
    return { ...template, id: fixtureId(next++), name: `icon-${String(index).padStart(3, '0')}`, nodes: template.nodes.map(remap) }; });
}
const projectOf = (count: number): ProjectV1 => ({ ...GOLDEN_CASES['outline-24']!.project, name: `Budget ${count}`, icons: iconSet(count) });

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-budgets-'));
  await writeFile(join(outputDir, 'package.json'), '{"type":"module"}');
  await build({ entryPoints: { application: resolve('packages/application/src/index.ts'), persistence: resolve('packages/persistence/src/index.ts') },
    outdir: outputDir, bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
  await build({ entryPoints: [resolve('apps/web/src/compiler.worker.ts')], outfile: join(outputDir, 'compiler.worker.js'), bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022', tsconfig: resolve('tsconfig.json') });
  const { createServer } = await import('node:http');
  tools = createServer(async (request, response) => {
    const name = (request.url ?? '/').slice(1);
    if (/^(application|persistence|compiler\.worker)\.js$/.test(name)) {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, name))); return;
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta charset="utf-8">');
  });
  await new Promise<void>(done => tools.listen(0, '127.0.0.1', done));
  toolsUrl = `http://127.0.0.1:${(tools.address() as AddressInfo).port}`;
  const app = createStaticServer(dist, { upgradeInsecureRequests: false });
  servers.push(app);
  await new Promise<void>(done => app.listen(0, '127.0.0.1', done));
  appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await Promise.all([tools, ...servers].map(server => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); })));
  await rm(outputDir, { recursive: true, force: true });
});

/** Measured 53 ms for 500 icons in Chromium (assertProject + checkpoint validation + structured clone). */
const COMPACTION_STALL_CEILING_MS = 100;
function metric(description: string): void {
  test.info().annotations.push({ type: 'metric', description });
  console.info(`metric: ${description}`);
}
const worst = (samples: number[]): number => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]!;

test('@perf cold shell becomes interactive within 2.5 s', async ({ browser, browserName }) => {
  const samples: number[] = [];
  for (let run = 0; run < 5; run++) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    try {
      const page = await context.newPage();
      await page.goto(appUrl, { waitUntil: 'commit' });
      const start = page.getByRole('button', { name: 'Create project' });
      await start.waitFor({ state: 'visible' });
      await expect(start).toBeEnabled();
      samples.push(await page.evaluate(() => performance.now()));
    } finally { await context.close(); }
  }
  metric(`cold shell interactive p95 ${worst(samples).toFixed(0)} ms`);
  if (browserName === 'chromium') expect(worst(samples)).toBeLessThanOrEqual(gate(BUDGET.coldShellMs));
});

/** Longest main-thread stall: a MessageChannel ping-pong yields to every other task, so the largest gap between turns is the block. */
const MONITOR = `(() => { let last = performance.now(); let max = 0; let on = true; const channel = new MessageChannel();
  channel.port1.onmessage = () => { const now = performance.now(); if (now - last > max) max = now - last; last = now; if (on) channel.port2.postMessage(0); };
  channel.port2.postMessage(0); return { stop() { on = false; channel.port1.close(); return max; } }; })()`;

test('@perf autosave flush blocks the main thread for at most 30 ms', async ({ page, browserName }) => {
  const project = projectOf(500);
  await page.goto(toolsUrl);
  const result = await page.evaluate(async ({ project, monitor }) => {
    const { ProjectDispatcher } = await import(new URL('/application.js', location.origin).href);
    const { DexieProjectRepository } = await import(new URL('/persistence.js', location.origin).href);
    const id = project.id;
    const base = { commandVersion: '1.0', projectId: id, issuedAt: '2026-10-02T00:00:00Z', actor: { kind: 'user' } };
    const created = new ProjectDispatcher();
    created.dispatch({ ...base, commandId: '0198e09b-a810-7000-8000-00000000f001', type: 'project.create', payload: { id, name: 'Autosave' } });
    const seeded = created.project;
    seeded.icons = project.icons;
    const repository = new DexieProjectRepository('iconforge-perf-autosave');
    await repository.append(id, 0, 1, created.journal[0]);
    await repository.compact(id, 1, seeded);
    const dispatcher = new ProjectDispatcher(seeded);
    const flush: number[] = [];
    for (let index = 0; index < 20; index++) {
      const before = dispatcher.revision;
      dispatcher.dispatch({ ...base, commandId: `0198e09b-a810-7000-8000-${(0x5000 + index).toString(16).padStart(12, '0')}`,
        type: 'icon.rename', payload: { iconId: project.icons[index]!.id, name: `renamed-${index}` } });
      const monitorHandle = (0, eval)(monitor);
      await repository.append(id, before, dispatcher.revision, dispatcher.journal.at(-1));
      await new Promise(done => setTimeout(done, 0));
      flush.push(monitorHandle.stop());
    }
    const checkpoint = dispatcher.checkpoint();
    // Warm-up compaction (unmeasured): the first compact() pays one-off JIT/IndexedDB-store setup cost that a user's long-lived session
    // has long since paid; the measured stall is the steady-state one.
    await repository.compact(id, dispatcher.revision, dispatcher.project, checkpoint);
    await new Promise(done => setTimeout(done, 0));
    const compactMonitor = (0, eval)(monitor);
    await repository.compact(id, dispatcher.revision, dispatcher.project, checkpoint);
    await new Promise(done => setTimeout(done, 0));
    const compactStall = compactMonitor.stop();
    const reloaded = await repository.load(id);
    repository.close();
    return { flush, compactStall, revision: reloaded.revision, expected: dispatcher.revision };
  }, { project, monitor: MONITOR });
  expect(result.revision).toBe(result.expected);
  const p95 = worst(result.flush);
  metric(`journal flush stall p95 ${p95.toFixed(1)} ms, compaction stall ${result.compactStall.toFixed(1)} ms (500 icons)`);
  if (browserName === 'chromium') {
    expect(p95).toBeLessThanOrEqual(gate(BUDGET.autosaveFlushMs));
    // Idle-time compaction (snapshot validation + clone, 30 s after the last edit or every 200 commands) is not the autosave
    // flush the budget names; it is held to a regression ceiling of two 60 fps frames' worth of budget instead of being unchecked.
    expect(result.compactStall).toBeLessThanOrEqual(COMPACTION_STALL_CEILING_MS);
  }
});

async function openProject(page: Page, project: ProjectV1): Promise<void> {
  await page.goto(appUrl);
  // The file input is disabled while the app boots ("Loading project…"); setting files on it earlier is silently dropped.
  await expect(page.getByRole('button', { name: 'Create project' })).toBeEnabled();
  await expect(page.getByLabel('Open project file')).toBeEnabled();
  await page.getByLabel('Open project file').setInputFiles({ name: 'budget.iconproj', mimeType: 'application/zip',
    buffer: Buffer.from(await encodeProjectArchive(project)) });
  // Readiness wait, not a measurement: opening 500 icons encodes and journals the project before the status settles.
  await expect(page.locator('.status')).toHaveText(/Saved/, { timeout: 30_000 });
}

test('@perf memory with 500 icons stays under 350 MB and validation answers within 2 s', async ({ page, browserName }) => {
  test.setTimeout(120_000);
  await openProject(page, projectOf(500));
  await page.getByRole('button', { name: 'Set overview' }).click();
  const overview = page.getByRole('region', { name: 'Set overview' });
  await expect(overview.getByRole('status').first()).toContainText('500 icons');
  await expect(overview.getByRole('status').first()).toContainText('with warnings', { timeout: 10_000 }).catch(() => undefined);
  const measures = await page.evaluate(() => performance.getEntriesByName('iconforge.validate-set', 'measure').map(entry => entry.duration));
  expect(measures.length, 'the overview validated the set').toBeGreaterThan(0);
  expect(await overview.getByRole('img').count()).toBeLessThanOrEqual(BUDGET.liveThumbnails);
  // WU-17: the spec value itself, not the +10 % tolerance (BB: 500 icons validate in <= 2 s in a worker).
  if (browserName === 'chromium') expect(Math.max(...measures)).toBeLessThanOrEqual(BUDGET.validate500Ms);
  if (browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    await cdp.send('HeapProfiler.enable');
    await cdp.send('HeapProfiler.collectGarbage');
    const { metrics } = await cdp.send('Performance.getMetrics');
    const heap = metrics.find(metric => metric.name === 'JSHeapUsedSize')!.value;
    metric(`JS heap after GC ${(heap / 1048576).toFixed(0)} MB, validate round trip ${Math.max(...measures).toFixed(0)} ms`);
    expect(heap).toBeLessThanOrEqual(BUDGET.memory500Bytes);
  }
});

test('@perf compiles 100 simple icons to SVG within 2 s in the compiler worker', async ({ page, browserName }) => {
  const project = projectOf(100);
  await page.goto(toolsUrl);
  const samples: number[] = [];
  for (let run = 0; run < 3; run++) {
    const reply = await page.evaluate(({ project }) => new Promise<{ ok: boolean; error?: string; artifacts?: Record<string, Uint8Array>; ms: number }>((done, reject) => {
      const started = performance.now();
      const worker = new Worker('/compiler.worker.js', { type: 'module' });
      worker.onmessage = event => { worker.terminate(); done({ ...event.data, ms: performance.now() - started }); };
      worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
      worker.postMessage({ id: 1, project, profileName: 'web-svg', wasmUrl: '/assets/resvg/index_bg.wasm' });
    }), { project });
    expect(reply.error).toBeUndefined();
    expect(reply.ok).toBe(true);
    expect(Object.keys(reply.artifacts!).filter(path => path.endsWith('.svg'))).toHaveLength(100);
    samples.push(reply.ms);
  }
  metric(`compile 100 SVGs p95 ${worst(samples).toFixed(0)} ms`);
  if (browserName === 'chromium') expect(worst(samples)).toBeLessThanOrEqual(gate(BUDGET.compile100Ms));
});

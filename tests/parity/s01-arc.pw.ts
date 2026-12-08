import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { expect, test } from '@playwright/test';

/**
 * S-01 import-stage arc conversion parity. SVG `A`/`a` commands are converted to cubic Béziers at import
 * (svgpath `unarc`, which uses transcendental math) and quantized to 0.001. The quantized canonical
 * icon must be byte-identical in Node, Chromium, Firefox and WebKit.
 */
let outputDir: string;
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-s01-arc-'));
  await build({
    stdin: { resolveDir: resolve('.'), sourcefile: 'arc-entry.ts', loader: 'ts', contents: `
      export { parseSvgAst } from './packages/import-svg/src/safe-ast.ts';
      export { canonicalizeSvgAst } from './packages/import-svg/src/canonicalize.ts';
      export { canonicalizePathData } from './packages/import-svg/src/path-data.ts';
      export { canonicalJson } from './packages/project-model/src/index.ts';` },
    outfile: join(outputDir, 'arc.mjs'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  });
  server = createServer(async (request, response) => {
    if (request.url === '/arc.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, 'arc.mjs')));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>(done => server.close(() => done()));
  await rm(outputDir, { recursive: true, force: true });
});

const stroke = 'fill="none" stroke="currentColor" stroke-width="2"';
const ARC_FIXTURES: Record<string, string> = {
  'quarter-circle': `<path d="M0 12A12 12 0 0 1 12 0" ${stroke}/>`,
  'full-circle-two-arcs': `<path d="M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0z"/>`,
  'large-arc-sweep-combinations': `<path d="M4 12A8 6 0 0 0 20 12M4 12A8 6 0 1 0 20 12M4 12A8 6 0 0 1 20 12M4 12A8 6 0 1 1 20 12" ${stroke}/>`,
  'rotated-ellipse-30deg': `<path d="M3 9A9 4.5 30 0 1 21 15" ${stroke}/>`,
  'rotated-ellipse-arbitrary': `<path d="M5.5 3.25A7.125 3.375 -47.5 1 0 18.75 20.5" ${stroke}/>`,
  'radii-scaled-up': `<path d="M2 12A1 1 0 0 1 22 12" ${stroke}/>`,
  'relative-chain': `<path d="M6 18a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v1a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1z"/>`,
  'compact-flags': `<path d="M4 4a4 4 0 104 4a4 4 0 01-4-4" ${stroke}/>`,
  'tiny-arc': `<path d="M12 12a0.0004 0.0004 0 0 1 0.0008 0" ${stroke}/>`,
  'near-half-quantum': `<path d="M1.0005 1.0005A10.0015 10.0015 0 0 1 21.0035 11.0025" ${stroke}/>`,
  'transformed-group': `<g transform="rotate(15 12 12) scale(1.25 0.75)"><path d="M4 12a8 8 0 0 1 16 0" ${stroke}/></g>`,
  'zero-radius-is-line': `<path d="M2 2A0 5 0 0 1 22 22" ${stroke}/>`,
};

function svg(body: string): string { return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`; }

/** Deterministic sweep of arc parameters (LCG, no Math.random). */
function sweep(count: number): string[] {
  let seed = 0x2f6b_1d3c;
  const next = (): number => { seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0; return seed / 2 ** 32; };
  const value = (min: number, max: number): string => (min + next() * (max - min)).toFixed(4);
  return Array.from({ length: count }, () => `M${value(0, 24)} ${value(0, 24)}A${value(0.01, 18)} ${value(0.01, 18)} `
    + `${value(-180, 180)} ${next() < 0.5 ? 0 : 1} ${next() < 0.5 ? 0 : 1} ${value(0, 24)} ${value(0, 24)}`);
}

const PINNED: Record<string, string> = {
  'quarter-circle': '62f39d46185f0bb2a25c5ff18148f995e83212da112ff35d5038d52d5f94adf9',
  'full-circle-two-arcs': '0a8cf25892f4edbd6b65fa288edc6f0a9a09ba24ceeb0befd75e86f46fac32ee',
  'large-arc-sweep-combinations': 'b4a77c5e955064bffeb49e699c93f77e0218826fbcbffd5cc3c971e30ec9d366',
  'rotated-ellipse-30deg': 'b16cd3dda87a0670fefc06bf4d732ef670c9e779d14e79c32955c6851bf07e59',
  'rotated-ellipse-arbitrary': 'abec501976037303797b480dec882045ff2d347dd06001d419953af08589599b',
  'radii-scaled-up': '0cba5f65ef316fbc99eb56c7a633ae44e36d6fbda3a390786c7d15814925a0ce',
  'relative-chain': '48f7d31769e574d0e684a5ccf8e7897dc1cb2b73fe4a7a67c8364e022e678899',
  'compact-flags': '8e2b71dd73490699a6ce537e373ebfdee78e9dd310e5dc5e9f64fa334977b38d',
  'tiny-arc': '629878d892e245a7bf8572a749299c5ab2e9f584bb7f6c72a26e73967fef609c',
  'near-half-quantum': '48eeb837657051403cffa2b485e6292ec5d47c6fc7abcea8ea172e424dd1f421',
  'transformed-group': '1a8c3a349025e0c79584b264be9d63ae8581e5c39749790f4be9b2965a18b332',
  'zero-radius-is-line': 'f8315f3cc83996a7c794d61dea0022415b33e34b9a4069243729fb54a6c09cb0',
};
const PINNED_SWEEP = '800a50d110c6766f16f8fe0e6958955ec5962f2a7610351f9369368c1c12aab6';

/** The pinned S-01 evidence covers the icon and its diagnostics; the ADR-028 `conversions` list (empty here) is not hashed. */
function pinned({ icon, diagnostics }: { icon: unknown; diagnostics: unknown }): unknown { return { icon, diagnostics }; }

function nodeHashes(arc: Record<string, (...args: never[]) => unknown> & { canonicalJson(value: unknown): string }): Record<string, string> {
  const options = (name: string) => {
    let index = 0;
    return { iconId: '0198e09b-a810-7000-8000-000000000101', provenanceId: '0198e09b-a810-7000-8000-000000000102', name,
      nextNodeId: () => `0198e09b-a810-7000-8000-${(++index).toString(16).padStart(12, '0')}` };
  };
  const parse = arc.parseSvgAst as unknown as (source: string) => unknown;
  const canonicalize = arc.canonicalizeSvgAst as unknown as (ast: unknown, options: unknown) => unknown;
  return Object.fromEntries(Object.entries(ARC_FIXTURES).map(([name, body]) => [name,
    createHash('sha256').update(arc.canonicalJson(pinned(canonicalize(parse(svg(body)), options(name)) as never))).digest('hex')]));
}

test('S-01 import-stage arc conversion is byte-identical in Node and the browser', async ({ page }) => {
  const arc = await import(pathToFileURL(join(outputDir, 'arc.mjs')).href);
  const node = nodeHashes(arc);
  expect(node).toEqual(PINNED);
  const paths = sweep(2_000);
  const nodeSweep = createHash('sha256').update(arc.canonicalJson(paths.map(d => arc.canonicalizePathData(d)))).digest('hex');
  expect(nodeSweep).toBe(PINNED_SWEEP);
  // Every named fixture actually exercised arc conversion.
  for (const body of Object.values(ARC_FIXTURES)) {
    const { arcConverted } = arc.canonicalizePathData(/ d="([^"]+)"/.exec(body)![1]);
    expect(arcConverted).toBe(true);
  }

  await page.goto(baseUrl);
  const browser = await page.evaluate(async ({ fixtures, paths }) => {
    const arc = await import(new URL('/arc.js', location.origin).href);
    const sha = async (value: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
    const svg = (body: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`;
    const hashes: Record<string, string> = {};
    for (const [name, body] of Object.entries(fixtures)) {
      let index = 0;
      const options = { iconId: '0198e09b-a810-7000-8000-000000000101', provenanceId: '0198e09b-a810-7000-8000-000000000102', name,
        nextNodeId: () => `0198e09b-a810-7000-8000-${(++index).toString(16).padStart(12, '0')}` };
      const { icon, diagnostics } = arc.canonicalizeSvgAst(arc.parseSvgAst(svg(body)), options);
      hashes[name] = await sha(arc.canonicalJson({ icon, diagnostics }));
    }
    return { hashes, sweep: await sha(arc.canonicalJson(paths.map((d: string) => arc.canonicalizePathData(d)))) };
  }, { fixtures: ARC_FIXTURES, paths });
  expect(browser.hashes).toEqual(node);
  expect(browser.sweep).toBe(nodeSweep);
  test.info().annotations.push({ type: 'arc-hashes', description: JSON.stringify({ ...node, sweep: nodeSweep }) });
});

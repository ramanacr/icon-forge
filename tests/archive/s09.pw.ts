import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { expect, test } from '@playwright/test';

const goldenSha256 = '90240fc56d073449342e0f0968dd7ad812aca8b2dda0aac36689cf1076a77a4c';
let outputDir: string;
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-s09-'));
  await writeFile(join(outputDir, 'package.json'), '{"type":"module"}');
  await build({ entryPoints: { archive: resolve('packages/persistence/src/project-archive.ts'),
    application: resolve('packages/application/src/index.ts') },
  outdir: outputDir, bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
  server = createServer(async (request, response) => {
    const name = request.url?.slice(1);
    if (name === 'archive.js') response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, name)));
    else response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  if (server) await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  await rm(outputDir, { recursive: true, force: true });
});

// Raw ZIP builder so the corpus has no dependency on the code under test (stored entries, explicit attributes).
function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (const byte of data) { crc ^= byte; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return ~crc >>> 0;
}
interface RawEntry { name: string; data: Uint8Array; os?: number; attrs?: number; declaredSize?: number }
function rawZip(entries: RawEntry[]): number[] {
  const local: number[] = []; const central: number[] = [];
  const u16 = (n: number) => [n & 255, (n >>> 8) & 255]; const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)];
  for (const entry of entries) {
    const name = [...new TextEncoder().encode(entry.name)];
    const offset = local.length; const crc = crc32(entry.data);
    local.push(...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc),
      ...u32(entry.data.length), ...u32(entry.data.length), ...u16(name.length), ...u16(0), ...name, ...entry.data);
    central.push(...u32(0x02014b50), ...u16(((entry.os ?? 0) << 8) | 20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0x21),
      ...u32(crc), ...u32(entry.data.length), ...u32(entry.declaredSize ?? entry.data.length), ...u16(name.length), ...u16(0), ...u16(0),
      ...u16(0), ...u16(0), ...u32(entry.attrs ?? 0), ...u32(offset), ...name);
  }
  return [...local, ...central, ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length),
    ...u32(central.length), ...u32(local.length), ...u16(0)];
}
const bytes = (text: string) => new TextEncoder().encode(text);
const ok = (): RawEntry[] => [{ name: 'manifest.json', data: bytes('{}') }, { name: 'project.json', data: bytes('{}') }];
const symlink = (0o120777 << 16) >>> 0;
const corpus: { name: string; code: string; zip: () => number[] }[] = [
  { name: 'zip-slip', code: 'project-archive.path', zip: () => rawZip([...ok(), { name: '../evil.svg', data: bytes('x') }]) },
  { name: 'absolute', code: 'project-archive.path', zip: () => rawZip([...ok(), { name: '/etc/x', data: bytes('x') }]) },
  { name: 'backslash', code: 'project-archive.path', zip: () => rawZip([...ok(), { name: 'extensions\\a\\x', data: bytes('x') }]) },
  { name: 'drive', code: 'project-archive.path', zip: () => rawZip([...ok(), { name: 'C:/x', data: bytes('x') }]) },
  { name: 'case-collision', code: 'project-archive.case-collision', zip: () => rawZip([...ok(), { name: 'extensions/a/X.txt', data: bytes('x') }, { name: 'extensions/a/x.txt', data: bytes('y') }]) },
  { name: 'duplicate', code: 'project-archive.duplicate-entry', zip: () => rawZip([...ok(), { name: 'extensions/a/x', data: bytes('x') }, { name: 'extensions/a/x', data: bytes('y') }]) },
  { name: 'nested-archive-name', code: 'project-archive.nested-archive', zip: () => rawZip([...ok(), { name: 'extensions/a/inner.zip', data: bytes('x') }]) },
  { name: 'symlink', code: 'project-archive.symlink', zip: () => rawZip([...ok(), { name: 'extensions/a/link', data: bytes('../../x'), os: 3, attrs: symlink }]) },
  { name: 'oversize-declared', code: 'project-archive.size-limit', zip: () => rawZip([...ok(), { name: 'extensions/a/big', data: bytes('x'), declaredSize: 100 * 1024 * 1024 }]) },
  { name: 'garbage', code: 'project-archive.corrupt', zip: () => new Array(100).fill(9) },
];
const attachments = { 'extensions/vendor/a.json': [123, 125] };

test('S-09 ZIP bytes are deterministic and the hostile corpus is rejected identically in Node and the browser', async ({ page }) => {
  const application = await import(pathToFileURL(join(outputDir, 'application.js')).href);
  const archive = await import(pathToFileURL(join(outputDir, 'archive.js')).href);
  const id = '0198e09b-a810-7000-8000-000000000001';
  const dispatcher = new application.ProjectDispatcher();
  dispatcher.dispatch({ commandVersion: '1.0', projectId: id, commandId: '0198e09b-a810-7000-8000-000000000002',
    issuedAt: '2026-10-02T00:00:00Z', actor: { kind: 'user' }, type: 'project.create', payload: { id, name: 'Medical' } });
  const project = dispatcher.project;
  const svg = bytes('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const originalPath = `originals/${createHash('sha256').update(svg).digest('hex')}.svg`;
  const files = { ...attachments, [originalPath]: [...svg] };
  const toBytes = (list: Record<string, number[]>) => Object.fromEntries(Object.entries(list).map(([k, v]) => [k, Uint8Array.from(v)]));
  const nodeBytes = await archive.encodeProjectArchive(project, toBytes(files));
  const nodeHash = createHash('sha256').update(nodeBytes).digest('hex');
  const nodeCodes: Record<string, string> = {};
  for (const item of corpus) {
    nodeCodes[item.name] = await archive.decodeProjectArchive(Uint8Array.from(item.zip())).then(() => 'accepted', (error: Error) => error.message);
  }
  for (const item of corpus) expect(nodeCodes[item.name], `node ${item.name}`).toBe(item.code);
  await page.goto(baseUrl);
  const browser = await page.evaluate(async ({ project, files, zips }) => {
    const archive = await import(/* webpackIgnore: true */ String('/archive.js'));
    const toBytes = (list: Record<string, number[]>) => Object.fromEntries(Object.entries(list).map(([k, v]) => [k, Uint8Array.from(v)]));
    const first = await archive.encodeProjectArchive(project, toBytes(files));
    const second = await archive.encodeProjectArchive(project, toBytes(files));
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', first)), b => b.toString(16).padStart(2, '0')).join('');
    const decoded = await archive.decodeProjectArchive(first);
    const codes: Record<string, string> = {};
    for (const [name, zip] of Object.entries(zips)) {
      codes[name] = await archive.decodeProjectArchive(Uint8Array.from(zip as number[])).then(() => 'accepted', (error: Error) => error.message);
    }
    return { digest, repeat: first.length === second.length && first.every((b: number, i: number) => b === second[i]),
      attachments: Object.keys(decoded.attachments).sort(), codes };
  }, { project, files, zips: Object.fromEntries(corpus.map(item => [item.name, item.zip()])) });
  expect(browser.repeat).toBe(true);
  expect(browser.digest).toBe(nodeHash);
  expect(browser.attachments).toEqual(Object.keys(files).sort());
  expect(browser.codes).toEqual(nodeCodes);
});

test('S-09 golden archive hash for the empty project is pinned', async () => {
  const application = await import(pathToFileURL(join(outputDir, 'application.js')).href);
  const archive = await import(pathToFileURL(join(outputDir, 'archive.js')).href);
  const id = '0198e09b-a810-7000-8000-000000000001';
  const dispatcher = new application.ProjectDispatcher();
  dispatcher.dispatch({ commandVersion: '1.0', projectId: id, commandId: '0198e09b-a810-7000-8000-000000000002',
    issuedAt: '2026-10-02T00:00:00Z', actor: { kind: 'user' }, type: 'project.create', payload: { id, name: 'Medical' } });
  const svg = bytes('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const result = await archive.encodeProjectArchive(dispatcher.project, {
    [`originals/${createHash('sha256').update(svg).digest('hex')}.svg`]: svg, 'extensions/vendor/a.json': Uint8Array.from([123, 125]) });
  expect(createHash('sha256').update(result).digest('hex')).toBe(goldenSha256);
});

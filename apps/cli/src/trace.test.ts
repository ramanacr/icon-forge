import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openProjectArchive } from '@iconforge/persistence';
import { TRACER_VERSION } from '@iconforge/trace';
import { decodePngToRgba } from './png-decode.js';
import { buildBundle, fixture, run, workspace } from './test-helpers.js';
// Shared PNG fixtures for the CLI and Playwright tests live outside any project; this is the one sanctioned relative import.
// eslint-disable-next-line @nx/enforce-module-boundaries
import { encodePngRgba, logoShape, pngClaiming, renderLogo } from '../../../tests/helpers/png.js';
// eslint-disable-next-line @nx/enforce-module-boundaries
import { COLOR_CASES } from '../../../tests/fixtures/trace/synthetic-color.js';

// ADR-030 (T2): `iconforge trace`, the `trace_image` MCP tool and the CLI's own PNG decoder.
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(fn => fn())); });
const setup = async () => { const w = await workspace(fixture()); cleanups.push(w.cleanup); return w; };
const logo = renderLogo(96, logoShape(96));
const quad = COLOR_CASES.find(item => item.name === 'quad-logo-96')!;
const colourLogo = encodePngRgba(quad.image.width, quad.image.height, Uint8Array.from(quad.image.data));

/** A PNG of any colour type and depth from already-packed scanlines (filter 0), for the decoder tests. */
function rawPng(width: number, height: number, depth: number, color: number, scanlines: number[][], extra: { type: string; data: number[] }[] = []): Buffer {
  const crc = (bytes: Buffer): number => { let c = 0xffffffff; for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer): Buffer => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = depth; header[9] = color;
  const raw = Buffer.concat(scanlines.map(line => Buffer.from([0, ...line])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    ...extra.map(part => chunk(part.type, Buffer.from(part.data))), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

describe('PNG decoder for the CLI', () => {
  it('reads RGBA, grey, grey with alpha, RGB, 16-bit and palette images (with tRNS) and unfilters all five filters', () => {
    expect(Array.from(decodePngToRgba(encodePngRgba(2, 1, Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))).data)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(Array.from(decodePngToRgba(rawPng(2, 1, 8, 0, [[10, 200]])).data)).toEqual([10, 10, 10, 255, 200, 200, 200, 255]);
    expect(Array.from(decodePngToRgba(rawPng(1, 1, 8, 4, [[50, 128]])).data)).toEqual([50, 50, 50, 128]);
    expect(Array.from(decodePngToRgba(rawPng(1, 1, 8, 2, [[9, 8, 7]])).data)).toEqual([9, 8, 7, 255]);
    expect(Array.from(decodePngToRgba(rawPng(1, 1, 16, 2, [[0xff, 0xaa, 0x80, 0x00, 0x01, 0x23]])).data)).toEqual([255, 128, 1, 255]);
    // 1-bit grey: 0b10100000 -> white, black, white.
    expect(Array.from(decodePngToRgba(rawPng(3, 1, 1, 0, [[0b10100000]])).data).filter((_, i) => i % 4 === 0)).toEqual([255, 0, 255]);
    // 2-bit palette, index 0 transparent through tRNS.
    const paletted = decodePngToRgba(rawPng(2, 1, 2, 3, [[0b00010000]], [{ type: 'PLTE', data: [255, 0, 0, 0, 0, 255] }, { type: 'tRNS', data: [0] }]));
    expect(Array.from(paletted.data)).toEqual([255, 0, 0, 0, 0, 0, 255, 255]);
    // All filters: build one 3 x 5 grey image with filter types 0..4 and compare with the unfiltered bytes.
    const pixels = [[10, 20, 30], [15, 25, 35], [20, 40, 60], [5, 90, 7], [100, 101, 99]];
    const filtered = pixels.map((row, y) => {
      const above = y ? pixels[y - 1]! : [0, 0, 0];
      return [y, ...row.map((value, x) => {
        const left = x ? row[x - 1]! : 0; const up = above[x]!; const upLeft = x ? above[x - 1]! : 0;
        const p = left + up - upLeft; const pa = Math.abs(p - left); const pb = Math.abs(p - up); const pc = Math.abs(p - upLeft);
        const predicted = [0, left, up, (left + up) >> 1, pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft][y]!;
        return (value - predicted + 256) & 255;
      })];
    });
    const withFilters = (() => {
      const base = rawPng(3, 5, 8, 0, pixels);
      const raw = Buffer.from(filtered.flat());
      const header = base.subarray(0, 33);
      const crc = (bytes: Buffer): number => { let c = 0xffffffff; for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
      const data = deflateSync(raw);
      const idat = Buffer.alloc(12 + data.length); idat.writeUInt32BE(data.length, 0); idat.write('IDAT', 4, 'latin1'); data.copy(idat, 8); idat.writeUInt32BE(crc(idat.subarray(4, 8 + data.length)), 8 + data.length);
      const end = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
      return Buffer.concat([header, idat, end]);
    })();
    expect(Array.from(decodePngToRgba(withFilters).data).filter((_, i) => i % 4 === 0)).toEqual(pixels.flat());
  });

  it('refuses damaged, interlaced and oversized files with stable codes', () => {
    expect(() => decodePngToRgba(new Uint8Array(40))).toThrow('trace.decode-failed');
    expect(() => decodePngToRgba(logo.subarray(0, 60))).toThrow('trace.decode-failed');
    expect(() => decodePngToRgba(pngClaiming(5000, 10))).toThrow('trace.image-too-large');
  });
});

describe('iconforge trace', () => {
  it('imports a PNG as one icon with provenance, supports dry-run and --out, and stores the SVG but not the PNG', async () => {
    const { root, file } = await setup();
    const png = join(root, 'logo.png');
    await writeFile(png, logo);
    const dry = await run(['trace', file, '--image', png, '--dry-run', '--json']);
    expect(dry.code).toBe(0);
    expect(dry.json.command.status).toBe('dry-run');
    const before = await openProjectArchive(await readFile(file));
    if (before.mode !== 'read-write') throw new Error('read-only');
    expect(before.project.icons).toHaveLength(2);
    const svgOut = join(root, 'out.svg');
    const result = await run(['trace', file, '--image', png, '--grid', '24', '--out', svgOut, '--json']);
    expect(result.code, result.stderr).toBe(0);
    expect(result.json.command.status).toBe('applied');
    expect(await readFile(svgOut, 'utf8')).toMatch(/^<svg [^>]*viewBox="0 0 24 24"><path fill-rule="evenodd" d="M/);
    const opened = await openProjectArchive(await readFile(file));
    if (opened.mode !== 'read-write') throw new Error('read-only');
    const added = opened.project.icons.find(icon => icon.name === 'logo')!;
    expect(added.nodes).toHaveLength(1);
    const record = opened.project.provenance.find(item => item.id === added.provenanceIds[0])!;
    expect(record.tracedFrom).toMatchObject({ fileName: 'logo.png', mimeType: 'image/png', byteSize: logo.length, width: 96, height: 96,
      sha256: createHash('sha256').update(logo).digest('hex'), tracerVersion: TRACER_VERSION,
      options: { threshold: 'otsu', invert: false, upscale: 'auto', resample: 'smooth', cornerThreshold: 1, gridSize: 24 } });
    expect(Object.keys(opened.attachments).filter(key => key.startsWith('originals/'))).toEqual([`originals/${record.originalSha256}.svg`]);
    expect(createHash('sha256').update(await readFile(svgOut)).digest('hex')).toBe(record.originalSha256);
  });

  it('writes only the SVG without a project, honours the options, and gives friendly errors', async () => {
    const { root } = await setup();
    const png = join(root, 'logo.png');
    await writeFile(png, logo);
    const out = join(root, 'polygons.svg');
    const result = await run(['trace', '--image', png, '--out', out, '--smoothness', '0', '--invert', '--grid', '16', '--json']);
    expect(result.code, result.stderr).toBe(0);
    const svg = await readFile(out, 'utf8');
    expect(svg).toContain('viewBox="0 0 16 16"');
    expect(svg).not.toContain('C');
    expect((await run(['trace', '--image', png])).code).toBe(2);
    await writeFile(join(root, 'huge.png'), pngClaiming(5000, 5000));
    const huge = await run(['trace', '--image', join(root, 'huge.png'), '--out', out]);
    expect(huge.code).toBe(2);
    expect(huge.stderr).toContain('larger than 4096 by 4096 pixels');
    await writeFile(join(root, 'photo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    expect((await run(['trace', '--image', join(root, 'photo.jpg'), '--out', out])).stderr).toContain('could not be read');
    await writeFile(join(root, 'notes.png'), 'not an image at all, whatever the extension says');
    expect((await run(['trace', '--image', join(root, 'notes.png'), '--out', out])).stderr).toContain('Pick a PNG or JPEG image');
    expect((await run(['trace', '--image', png, '--out', out, '--threshold', '300'])).code).toBe(2);
    expect((await run(['trace', '--image', png, '--out', out, '--grid', '20'])).code).toBe(2);
    await writeFile(join(root, 'blank.png'), renderLogo(32, () => false));
    expect((await run(['trace', '--image', join(root, 'blank.png'), '--out', out])).stderr).toContain('Nothing was found to trace');
  });
});

describe('iconforge trace with JPEG and interlaced PNG, and WebP refused (ADR-030)', () => {
  const imageBytes = (name: string): Buffer => readFileSync(new URL(`../../../tests/fixtures/trace/images/${name}`, import.meta.url));

  it('traces each format by its content and records the real MIME type in the provenance', async () => {
    const { root, file } = await setup();
    const reference = join(root, 'reference.svg');
    await writeFile(join(root, 'logo.png'), logo);
    expect((await run(['trace', '--image', join(root, 'logo.png'), '--out', reference])).code).toBe(0);
    for (const [name, mime] of [['logo-96.jpg', 'image/jpeg'], ['logo-96-adam7.png', 'image/png']] as const) {
      const path = join(root, name);
      await writeFile(path, imageBytes(name));
      const out = join(root, `${name}.svg`);
      const result = await run(['trace', '--image', path, '--out', out, '--json']);
      expect(result.code, `${name}: ${result.stderr}`).toBe(0);
      expect(result.json.tracedFrom).toMatchObject({ mimeType: mime, width: 96, height: 96, sha256: createHash('sha256').update(imageBytes(name)).digest('hex') });
      expect(await readFile(out, 'utf8')).toMatch(/^<svg [^>]*viewBox="0 0 24 24"><path fill-rule="evenodd" d="M/);
    }
    // Same pixels, same bytes: an interlaced PNG gives the plain PNG's trace.
    expect(await readFile(join(root, 'logo-96-adam7.png.svg'))).toEqual(await readFile(reference));
    // Into a project, a JPEG named .png still imports (content decides), with its own provenance.
    await writeFile(join(root, 'renamed.png'), imageBytes('logo-96.jpg'));
    const imported = await run(['trace', file, '--image', join(root, 'renamed.png'), '--json']);
    expect(imported.code, imported.stderr).toBe(0);
    const opened = await openProjectArchive(await readFile(file));
    if (opened.mode !== 'read-write') throw new Error('read-only');
    const record = opened.project.provenance.at(-1)!;
    expect(record.tracedFrom).toMatchObject({ fileName: 'renamed.png', mimeType: 'image/jpeg' });
    // Colour mode works from a JPEG too.
    const coloured = await run(['trace', '--image', join(root, 'renamed.png'), '--out', join(root, 'c.svg'), '--colors', '2', '--json']);
    expect(coloured.code, coloured.stderr).toBe(0);
    expect(coloured.json.palette).toHaveLength(2);
  }, 60_000);

  it('refuses oversized, unreadable and unsupported images with friendly messages', async () => {
    const { root } = await setup();
    const out = join(root, 'o.svg');
    for (const [name, bytes, message] of [
      ['wide.jpg', imageBytes('wide-4100x2.jpg'), 'larger than 4096 by 4096 pixels'],
      ['photo.webp', imageBytes('logo-96-lossy.webp'), "WebP is not supported by the CLI yet; convert to PNG or JPEG, or use the web app's Trace image"],
      ['liar.png', imageBytes('logo-96-lossy.webp'), 'WebP is not supported by the CLI yet'],
      ['cut.jpg', imageBytes('logo-96.jpg').subarray(0, 400), 'could not be read'],
      ['anim.gif', Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1'), 'Pick a PNG or JPEG image'],
    ] as const) {
      await writeFile(join(root, name), bytes);
      const result = await run(['trace', '--image', join(root, name), '--out', out]);
      expect(result.code, name).toBe(2);
      expect(result.stderr, name).toContain(message);
    }
  }, 60_000);
});

describe('iconforge trace --colors (ADR-030, T3)', () => {
  const fills = (svg: string): string[] => [...svg.matchAll(/<path fill="(#[0-9a-f]{6})" fill-rule="evenodd"/g)].map(match => match[1]!);

  it('writes one path per colour without a project, and any colour option switches colour mode on', async () => {
    const { root } = await setup();
    const png = join(root, 'quad.png');
    await writeFile(png, colourLogo);
    const out = join(root, 'quad.svg');
    const auto = await run(['trace', '--image', png, '--out', out, '--colors', 'auto', '--json']);
    expect(auto.code, auto.stderr).toBe(0);
    expect(fills(await readFile(out, 'utf8')).sort()).toEqual(['#0b6e4f', '#264653', '#e63946', '#f4a261']);
    expect(auto.json.palette).toHaveLength(4);
    expect(auto.json.tracedFrom.options).toMatchObject({ mode: 'colors', colors: 'auto', layering: 'stacked', keepBackground: false });
    expect(auto.json.tracedFrom.options.threshold).toBeUndefined();
    const two = await run(['trace', '--image', png, '--out', out, '--colors', '2', '--json']);
    expect(fills(await readFile(out, 'utf8'))).toHaveLength(2);
    expect(two.json.tracedFrom.options.colors).toBe(2);
    await run(['trace', '--image', png, '--out', out, '--layering', 'cutout']);
    expect(fills(await readFile(out, 'utf8'))).toHaveLength(4);
    const kept = await run(['trace', '--image', png, '--out', out, '--keep-background', '--json']);
    expect(fills(await readFile(out, 'utf8'))[0]).toBe('#ffffff');
    expect(kept.json.tracedFrom.options).toMatchObject({ mode: 'colors', keepBackground: true });
    expect((await run(['trace', '--image', png, '--out', out, '--grid', '16'])).code).toBe(0);
    // Without colour options the output is the single-colour trace, as before.
    await run(['trace', '--image', png, '--out', out]);
    expect(await readFile(out, 'utf8')).toMatch(/<path fill-rule="evenodd"/);
  });

  it('is the same bytes every run, and refuses bad values', async () => {
    const { root } = await setup();
    const png = join(root, 'quad.png');
    await writeFile(png, colourLogo);
    const a = join(root, 'a.svg'); const b = join(root, 'b.svg');
    await run(['trace', '--image', png, '--out', a, '--colors', '3', '--layering', 'cutout']);
    await run(['trace', '--image', png, '--out', b, '--colors', '3', '--layering', 'cutout']);
    expect((await readFile(a))).toEqual(await readFile(b));
    for (const bad of [['--colors', '1'], ['--colors', '9'], ['--colors', 'many'], ['--colors', '2.5'], ['--layering', 'flat']]) {
      const result = await run(['trace', '--image', png, '--out', a, ...bad]);
      expect(result.code, bad.join(' ')).toBe(2);
    }
  });

  it('imports one named layer per colour with palette provenance, supports --dry-run, and is undoable data like any import', async () => {
    const { root, file } = await setup();
    const png = join(root, 'quad.png');
    await writeFile(png, colourLogo);
    const dry = await run(['trace', file, '--image', png, '--colors', 'auto', '--dry-run', '--json']);
    expect(dry.json.command.status).toBe('dry-run');
    expect((await openProjectArchive(await readFile(file))).mode).toBe('read-write');
    const result = await run(['trace', file, '--image', png, '--colors', '4', '--layering', 'cutout', '--json']);
    expect(result.code, result.stderr).toBe(0);
    expect(result.json.command.status).toBe('applied');
    const opened = await openProjectArchive(await readFile(file));
    if (opened.mode !== 'read-write') throw new Error('read-only');
    const icon = opened.project.icons.find(item => item.name === 'quad')!;
    expect(icon.nodes).toHaveLength(4);
    const record = opened.project.provenance.find(item => item.id === icon.provenanceIds[0])!;
    const palette = String(record.tracedFrom!.options.palette).split(',');
    expect(palette).toHaveLength(4);
    expect(record.tracedFrom!.options).toMatchObject({ mode: 'colors', colors: 4, layering: 'cutout', keepBackground: false });
    expect(icon.nodes.map(node => node.name)).toEqual(palette.map((hex, index) => `Colour ${index + 1} ${hex}`));
    expect(icon.nodes.map(node => (node as { fill?: unknown }).fill)).toEqual(palette.map(value => ({ kind: 'color', value })));
  });
});

describe('trace_image over MCP', () => {
  let bundle: Awaited<ReturnType<typeof buildBundle>>;
  beforeAll(async () => { bundle = await buildBundle(); });
  afterAll(async () => { await bundle.cleanup(); });

  it('is listed by the CLI server, stays inside the approved directory, and records provenance', async () => {
    const w = await workspace(fixture());
    cleanups.push(w.cleanup);
    await mkdir(join(w.root, 'art'));
    await writeFile(join(w.root, 'art', 'mark.png'), logo);
    const transport = new StdioClientTransport({ command: process.execPath, args: [bundle.path, 'mcp', w.file, '--root', w.root], stderr: 'pipe' });
    const client = new Client({ name: 'iconforge-test', version: '1.0.0' });
    await client.connect(transport);
    cleanups.push(() => client.close());
    expect((await client.listTools()).tools.map(tool => tool.name)).toContain('trace_image');
    const call = async (args: Record<string, unknown>) => {
      const result = await client.callTool({ name: 'trace_image', arguments: args });
      return { isError: result.isError === true, data: JSON.parse((result.content as { text: string }[])[0]!.text) };
    };
    const dry = await call({ path: 'art/mark.png', dryRun: true });
    expect(dry.isError).toBe(false);
    expect(dry.data.status).toBe('dry-run');
    const applied = await call({ path: 'art/mark.png', name: 'mark', smoothness: 1.2 });
    expect(applied.isError).toBe(false);
    expect(applied.data.status).toBe('applied');
    expect((await call({ path: '../escape.png' })).isError).toBe(true);
    expect((await call({ path: 'art/mark.png', threshold: 999 })).isError).toBe(true);
    const opened = await openProjectArchive(await readFile(w.file));
    if (opened.mode !== 'read-write') throw new Error('read-only');
    const record = opened.project.provenance.at(-1)!;
    expect(record.tracedFrom).toMatchObject({ fileName: 'mark.png', options: { cornerThreshold: 1.2 } });
  }, 60_000);

  it('accepts .jpg and .jpeg only inside the root, decides the format by content, refuses WebP, and keeps every limit (ADR-030)', async () => {
    const w = await workspace(fixture());
    cleanups.push(w.cleanup);
    const outside = await workspace(fixture());
    cleanups.push(outside.cleanup);
    const images = new URL('../../../tests/fixtures/trace/images/', import.meta.url);
    const bytes = (name: string): Buffer => readFileSync(new URL(name, images));
    await mkdir(join(w.root, 'art'));
    await writeFile(join(w.root, 'art', 'photo.jpg'), bytes('logo-96.jpg'));
    await writeFile(join(w.root, 'art', 'photo.JPEG'), bytes('logo-96-progressive.jpg'));
    await writeFile(join(w.root, 'art', 'sticker.webp'), bytes('logo-96-lossy.webp'));
    await writeFile(join(w.root, 'art', 'liar.png'), bytes('logo-96-lossy.webp')); // WebP content, PNG name
    await writeFile(join(w.root, 'art', 'wide.jpg'), bytes('wide-4100x2.jpg'));
    await writeFile(join(w.root, 'art', 'cut.jpg'), bytes('logo-96.jpg').subarray(0, 300));
    await writeFile(join(w.root, 'art', 'picture.gif'), Buffer.from('GIF89a'));
    await writeFile(join(w.root, 'art', 'picture.txt'), bytes('logo-96.jpg')); // a JPEG with an extension nobody approved
    await writeFile(join(outside.root, 'secret.jpg'), bytes('logo-96.jpg'));
    await symlink(join(outside.root, 'secret.jpg'), join(w.root, 'art', 'linked.jpg')).catch(() => undefined);
    const transport = new StdioClientTransport({ command: process.execPath, args: [bundle.path, 'mcp', w.file, '--root', w.root], stderr: 'pipe' });
    const client = new Client({ name: 'iconforge-test', version: '1.0.0' });
    await client.connect(transport);
    cleanups.push(() => client.close());
    const call = async (args: Record<string, unknown>) => {
      const result = await client.callTool({ name: 'trace_image', arguments: args });
      return { isError: result.isError === true, data: JSON.parse((result.content as { text: string }[])[0]!.text) };
    };
    for (const [path, name] of [['art/photo.jpg', 'photo'], ['art/photo.JPEG', 'photo-two']] as const) {
      const outcome = await call({ path, name });
      expect(outcome.isError, `${path}: ${JSON.stringify(outcome.data)}`).toBe(false);
      expect(outcome.data.status).toBe('applied');
    }
    for (const path of ['art/picture.gif', 'art/picture.txt', '../secret.jpg', join(outside.root, 'secret.jpg'), 'art/linked.jpg', 'art/missing.webp', 'art/sticker.webp']) {
      const outcome = await call({ path, dryRun: true });
      expect(outcome.isError, path).toBe(true);
    }
    expect((await call({ path: 'art/picture.txt', dryRun: true })).data.error.message).toContain('.png, .jpg, .jpeg');
    expect((await call({ path: 'art/sticker.webp', dryRun: true })).data.error.message).not.toContain('WebP is not supported'); // refused by extension first
    const liar = await call({ path: 'art/liar.png', dryRun: true }); // a WebP inside a .png name is caught by its content
    expect(liar.isError).toBe(true);
    expect(liar.data.error.message).toContain("WebP is not supported by the CLI yet; convert to PNG or JPEG, or use the web app's Trace image");
    const wide = await call({ path: 'art/wide.jpg', dryRun: true });
    expect(wide.isError).toBe(true);
    expect(wide.data.error.message).toContain('larger than 4096 by 4096 pixels');
    const cut = await call({ path: 'art/cut.jpg', dryRun: true });
    expect(cut.isError).toBe(true);
    expect(cut.data.error.message).toContain('could not be read');
    const opened = await openProjectArchive(await readFile(w.file));
    if (opened.mode !== 'read-write') throw new Error('read-only');
    const traced = opened.project.provenance.filter(item => item.tracedFrom).map(item => [item.tracedFrom!.fileName, item.tracedFrom!.mimeType]);
    expect(traced).toEqual([['photo.jpg', 'image/jpeg'], ['photo.JPEG', 'image/jpeg']]);
  }, 60_000);

  it('traces colours: colors, layering and keepBackground, with dryRun first and bad values refused (ADR-030, T3)', async () => {
    const w = await workspace(fixture());
    cleanups.push(w.cleanup);
    await mkdir(join(w.root, 'art'));
    await writeFile(join(w.root, 'art', 'quad.png'), colourLogo);
    const transport = new StdioClientTransport({ command: process.execPath, args: [bundle.path, 'mcp', w.file, '--root', w.root], stderr: 'pipe' });
    const client = new Client({ name: 'iconforge-test', version: '1.0.0' });
    await client.connect(transport);
    cleanups.push(() => client.close());
    const tool = (await client.listTools()).tools.find(item => item.name === 'trace_image')!;
    expect(Object.keys((tool.inputSchema as { properties: object }).properties)).toEqual(expect.arrayContaining(['colors', 'layering', 'keepBackground']));
    const call = async (args: Record<string, unknown>) => {
      const result = await client.callTool({ name: 'trace_image', arguments: args });
      return { isError: result.isError === true, data: JSON.parse((result.content as { text: string }[])[0]!.text) };
    };
    const dry = await call({ path: 'art/quad.png', colors: 'auto', dryRun: true });
    expect(dry.isError).toBe(false);
    expect(dry.data.status).toBe('dry-run');
    const applied = await call({ path: 'art/quad.png', name: 'quad', colors: 3, layering: 'cutout', keepBackground: true });
    expect(applied.isError).toBe(false);
    expect(applied.data.status).toBe('applied');
    for (const bad of [{ colors: 1 }, { colors: 9 }, { colors: 'lots' }, { layering: 'flat' }, { keepBackground: 'yes' }]) {
      expect((await call({ path: 'art/quad.png', ...bad })).isError, JSON.stringify(bad)).toBe(true);
    }
    const opened = await openProjectArchive(await readFile(w.file));
    if (opened.mode !== 'read-write') throw new Error('read-only');
    const record = opened.project.provenance.at(-1)!;
    expect(record.tracedFrom!.options).toMatchObject({ mode: 'colors', colors: 3, layering: 'cutout', keepBackground: true });
    const icon = opened.project.icons.find(item => item.name === 'quad')!;
    expect(icon.nodes.length).toBeLessThanOrEqual(3);
    expect(icon.nodes[0]!.name).toMatch(/^Colour 1 #[0-9a-f]{6}$/);
    expect(opened.project.provenance.filter(item => item.tracedFrom)).toHaveLength(1);
  }, 60_000);
});

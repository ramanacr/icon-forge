import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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

// ADR-030 (T2): `iconforge trace`, the `trace_image` MCP tool and the CLI's own PNG decoder.
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(fn => fn())); });
const setup = async () => { const w = await workspace(fixture()); cleanups.push(w.cleanup); return w; };
const logo = renderLogo(96, logoShape(96));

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
    expect((await run(['trace', '--image', join(root, 'photo.jpg'), '--out', out])).stderr).toContain('PNG only');
    expect((await run(['trace', '--image', png, '--out', out, '--threshold', '300'])).code).toBe(2);
    expect((await run(['trace', '--image', png, '--out', out, '--grid', '20'])).code).toBe(2);
    await writeFile(join(root, 'blank.png'), renderLogo(32, () => false));
    expect((await run(['trace', '--image', join(root, 'blank.png'), '--out', out])).stderr).toContain('Nothing was found to trace');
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
});

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createResvgRasterizer, type IRasterizer } from '@iconforge/export-raster';
import { decodeIco, encodeIco } from './index.js';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="#2468ac" fill-opacity="0.5"/><rect x="2" y="2" width="6" height="6" fill="#f04a31"/></svg>';
const SIZES = [16, 24, 32, 48, 64, 128, 256];
let rasterizer: IRasterizer;
const pngs = new Map<number, Uint8Array>();

/** Test-local readers written from the PNG/ICO/BMP specs; they share no code with the encoder or `decodePng`. */
function readPng(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const width = view.getUint32(16); const height = view.getUint32(20);
  const data: Buffer[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = view.getUint32(at); const type = Buffer.from(bytes.subarray(at + 4, at + 8)).toString('latin1');
    if (type === 'IDAT') data.push(Buffer.from(bytes.subarray(at + 8, at + 8 + length)));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data)); const stride = width * 4; const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? out[y * stride + x - 4]! : 0; const b = y ? out[(y - 1) * stride + x]! : 0; const c = x >= 4 && y ? out[(y - 1) * stride + x - 4]! : 0;
      const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
      const predictor = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]!;
      out[y * stride + x] = (raw[y * (stride + 1) + 1 + x]! + predictor) & 255;
    }
  }
  return { width, height, rgba: out };
}

function readIco(bytes: Uint8Array): { size: number; bytes: Uint8Array; planes: number; bpp: number }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  expect([view.getUint16(0, true), view.getUint16(2, true)]).toEqual([0, 1]);
  return Array.from({ length: view.getUint16(4, true) }, (_, index) => {
    const at = 6 + index * 16;
    const offset = view.getUint32(at + 12, true); const length = view.getUint32(at + 8, true);
    return { size: bytes[at] || 256, planes: view.getUint16(at + 4, true), bpp: view.getUint16(at + 6, true), bytes: bytes.subarray(offset, offset + length) };
  });
}

describe('ICO encoder', () => {
  it('renders frames', async () => {
    rasterizer = await createResvgRasterizer(await readFile(resolve('packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')));
    for (const size of SIZES) pngs.set(size, rasterizer.render(svg, size).png);
    expect(pngs.size).toBe(7);
  });

  it('writes DIB frames up to 48 px and PNG frames above, each matching the PNG golden', () => {
    const ico = encodeIco(SIZES.map(size => ({ size, png: pngs.get(size)! })));
    const entries = readIco(ico);
    expect(entries.map(entry => entry.size)).toEqual(SIZES);
    for (const entry of entries) {
      expect([entry.planes, entry.bpp]).toEqual([1, 32]);
      const golden = readPng(pngs.get(entry.size)!);
      if (entry.size > 48) { expect(Buffer.from(entry.bytes).equals(Buffer.from(pngs.get(entry.size)!))).toBe(true); continue; }
      const view = new DataView(entry.bytes.buffer, entry.bytes.byteOffset);
      const size = entry.size;
      expect([view.getUint32(0, true), view.getInt32(4, true), view.getInt32(8, true), view.getUint16(14, true), view.getUint32(16, true)]).toEqual([40, size, size * 2, 32, 0]);
      const maskStride = Math.ceil(size / 32) * 4;
      expect(entry.bytes.length).toBe(40 + size * size * 4 + maskStride * size);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const bgra = 40 + ((size - 1 - y) * size + x) * 4; const g = (y * size + x) * 4;
        expect([entry.bytes[bgra + 2], entry.bytes[bgra + 1], entry.bytes[bgra], entry.bytes[bgra + 3]]).toEqual(Array.from(golden.rgba.slice(g, g + 4)));
        const masked = (entry.bytes[40 + size * size * 4 + (size - 1 - y) * maskStride + (x >> 3)]! >> (7 - (x & 7))) & 1;
        expect(masked).toBe(golden.rgba[g + 3] === 0 ? 1 : 0);
      }
    }
    expect(decodeIco(ico).map(frame => frame.size)).toEqual(SIZES);
  });

  it('is deterministic and independent of input order', () => {
    const forward = encodeIco(SIZES.map(size => ({ size, png: pngs.get(size)! })));
    const reversed = encodeIco([...SIZES].reverse().map(size => ({ size, png: pngs.get(size)! })));
    expect(Buffer.from(reversed).equals(Buffer.from(forward))).toBe(true);
  });

  it('rejects invalid input and corrupted files', () => {
    expect(() => encodeIco([])).toThrow(/ico\.frames\.empty/);
    expect(() => encodeIco([{ size: 20, png: pngs.get(16)! }])).toThrow(/ico\.size\.invalid/);
    expect(() => encodeIco([{ size: 32, png: pngs.get(16)! }])).toThrow(/ico\.frame\.dimensions/);
    expect(() => encodeIco([{ size: 16, png: pngs.get(16)! }, { size: 16, png: pngs.get(16)! }])).toThrow(/ico\.size\.duplicate/);
    const ico = encodeIco([16, 64].map(size => ({ size, png: pngs.get(size)! })));
    expect(() => decodeIco(ico.subarray(0, ico.length - 1))).toThrow(/ico\./);
    const bad = Uint8Array.from(ico); bad[6 + 12] = 0xff;
    expect(() => decodeIco(bad)).toThrow(/ico\.directory/);
    const header = Uint8Array.from(ico); header[2] = 2;
    expect(() => decodeIco(header)).toThrow(/ico\.header/);
  });
});

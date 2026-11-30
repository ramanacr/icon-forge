import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RESVG_WASM_SHA256, createResvgRasterizer } from './index.js';
import { decodePng } from './png.js';
import { createHash } from 'node:crypto';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="0" y="0" width="12" height="24" fill="#ff0000"/></svg>';
const wasmPath = resolve('packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm');

describe('raster pinning and PNG reader', () => {
  it('pins the installed resvg WASM by hash and refuses any other binary', async () => {
    const wasm = await readFile(wasmPath);
    expect(createHash('sha256').update(wasm).digest('hex')).toBe(RESVG_WASM_SHA256);
    await expect(createResvgRasterizer(new Uint8Array([0, 1, 2]))).rejects.toThrow(/raster.wasm-unavailable/);
  });

  it('decodes rasterizer output strictly and rejects corruption', async () => {
    const rasterizer = await createResvgRasterizer(await readFile(wasmPath));
    const { png, width, height } = rasterizer.render(svg, 32);
    const decoded = decodePng(png);
    expect([decoded.width, decoded.height, width, height]).toEqual([32, 32, 32, 32]);
    expect(decoded.chunks).not.toContain('tIME');
    expect(Array.from(decoded.rgba.slice(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(decoded.rgba.slice(31 * 4, 31 * 4 + 4))).toEqual([0, 0, 0, 0]);
    expect(rasterizer.render(svg, 32).png).toEqual(png);
    const flipped = Uint8Array.from(png); flipped[40] = flipped[40]! ^ 1;
    expect(() => decodePng(flipped)).toThrow(/png\.crc/);
    expect(() => decodePng(png.subarray(0, png.length - 5))).toThrow(/png\./);
    expect(() => decodePng(new Uint8Array(40))).toThrow(/png\.signature/);
  });
});

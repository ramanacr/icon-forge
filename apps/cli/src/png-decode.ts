import { inflateSync } from 'node:zlib';

/**
 * General PNG reader for the CLI's `trace` command (ADR-030): grey, grey with alpha, RGB, RGB with alpha and palette images, 1 to 16
 * bits, with `tRNS` transparency, plain or Adam7 interlaced. It inflates with `node:zlib` and does
 * its own unfiltering; the web app decodes in the browser instead. JPEG is decoded by `bitmap-decode.ts` (WebP is refused there). Failures are
 * `TypeError('trace.decode-failed')` or `TypeError('trace.image-too-large')`, with the same friendly sentences as the web dialog.
 */
import { MAX_BITMAP_PIXELS, MAX_BITMAP_SIDE } from '@iconforge/trace';

export interface DecodedBitmap { width: number; height: number; data: Uint8Array }

const fail = (code = 'trace.decode-failed'): never => { throw new TypeError(code); };
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Adam7 passes as [first column, first row, column step, row step] (PNG specification, section 8.2). */
const ADAM7: readonly (readonly [number, number, number, number])[] = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const dLeft = Math.abs(estimate - left); const dUp = Math.abs(estimate - up); const dUpLeft = Math.abs(estimate - upLeft);
  return dLeft <= dUp && dLeft <= dUpLeft ? left : dUp <= dUpLeft ? up : upLeft;
}

export function decodePngToRgba(bytes: Uint8Array): DecodedBitmap {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 33 || signature.some((value, index) => bytes[index] !== value)) fail();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0; let height = 0; let depth = 0; let color = 0; let interlace = 0;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const parts: Uint8Array[] = [];
  let offset = 8;
  let ended = false;
  while (offset + 12 <= bytes.length && !ended) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(bytes[offset + 4]!, bytes[offset + 5]!, bytes[offset + 6]!, bytes[offset + 7]!);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (offset + 12 + length > bytes.length) fail();
    if (type === 'IHDR') {
      if (length !== 13) fail();
      width = view.getUint32(offset + 8); height = view.getUint32(offset + 12);
      depth = data[8]!; color = data[9]!; interlace = data[12]!;
      if (data[10] !== 0 || data[11] !== 0) fail();
      if (width > MAX_BITMAP_SIDE || height > MAX_BITMAP_SIDE || width * height > MAX_BITMAP_PIXELS) fail('trace.image-too-large');
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') transparency = data;
    else if (type === 'IDAT') parts.push(data);
    else if (type === 'IEND') ended = true;
    offset += 12 + length;
  }
  const channels = CHANNELS[color];
  if (!width || !height || !channels || ![1, 2, 4, 8, 16].includes(depth) || !parts.length || !ended) fail();
  if (interlace !== 0 && interlace !== 1) fail();
  if (color === 3 && !palette) fail();
  const bitsPerPixel = channels! * depth;
  const step = Math.max(1, bitsPerPixel >> 3); // bytes per pixel for filtering (at least 1)
  // Adam7 (interlace 1) stores seven smaller images in turn; a plain image is one pass over the whole picture. A pass with no pixels
  // has no bytes at all (not even filter bytes).
  const passes = (interlace === 1 ? ADAM7 : [[0, 0, 1, 1] as const]).map(([x0, y0, dx, dy]) => {
    const w = width > x0 ? Math.ceil((width - x0) / dx) : 0;
    const h = height > y0 ? Math.ceil((height - y0) / dy) : 0;
    return { x0, y0, dx, dy, w, h, stride: Math.ceil((w * bitsPerPixel) / 8) };
  }).filter(pass => pass.w > 0 && pass.h > 0);
  const expected = passes.reduce((sum, pass) => sum + pass.h * (pass.stride + 1), 0);
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { joined.set(part, at); at += part.length; }
  let raw: Uint8Array;
  // The stream must inflate to exactly the size the (already limit-checked) header implies; `maxOutputLength` stops a small file that
  // inflates to far more (a zip bomb) as soon as it passes that size, instead of after allocating or spending time on all of it.
  try { raw = inflateSync(joined, { maxOutputLength: expected + 1 }); } catch { return fail(); }
  if (raw.length !== expected) fail();
  const out = new Uint8Array(width * height * 4);
  let cursor = 0;
  for (const pass of passes) {
    const { stride } = pass;
    const lines = new Uint8Array(pass.h * stride);
    for (let y = 0; y < pass.h; y++) {
      const filter = raw[cursor + y * (stride + 1)]!;
      const row = y * stride;
      for (let x = 0; x < stride; x++) {
        const value = raw[cursor + y * (stride + 1) + 1 + x]!;
        const left = x >= step ? lines[row + x - step]! : 0;
        const up = y ? lines[row - stride + x]! : 0;
        const upLeft = y && x >= step ? lines[row - stride + x - step]! : 0;
        let predicted: number;
        if (filter === 0) predicted = 0; else if (filter === 1) predicted = left; else if (filter === 2) predicted = up;
        else if (filter === 3) predicted = (left + up) >> 1; else if (filter === 4) predicted = paeth(left, up, upLeft); else return fail();
        lines[row + x] = (value + predicted) & 0xff;
      }
    }
    cursor += pass.h * (stride + 1);
    const sample = (row: number, index: number): number => { // sample `index` of a scanline, scaled to 0..255 where the depth is below 8
      if (depth === 8) return lines[row + index]!;
      if (depth === 16) return lines[row + index * 2]!;
      const perByte = 8 / depth;
      const byte = lines[row + (index / perByte | 0)]!;
      const shift = 8 - depth * (index % perByte + 1);
      return (byte >> shift) & ((1 << depth) - 1);
    };
    const raw16 = (row: number, index: number): number => (depth === 16 ? lines[row + index * 2]! * 256 + lines[row + index * 2 + 1]! : sample(row, index));
    const scale = depth < 8 ? 255 / ((1 << depth) - 1) : 1;
    for (let y = 0; y < pass.h; y++) {
      const row = y * stride;
      for (let x = 0; x < pass.w; x++) {
        const target = ((pass.y0 + y * pass.dy) * width + pass.x0 + x * pass.dx) * 4;
        let r: number; let g: number; let b: number; let a = 255;
        if (color === 3) {
          const index = sample(row, x);
          r = palette![index * 3] ?? 0; g = palette![index * 3 + 1] ?? 0; b = palette![index * 3 + 2] ?? 0;
          a = transparency && index < transparency.length ? transparency[index]! : 255;
        } else if (color === 0 || color === 4) {
          const grey = sample(row, x * channels!);
          r = g = b = Math.round(grey * scale);
          if (color === 4) a = sample(row, x * 2 + 1);
          else if (transparency && transparency.length >= 2 && raw16(row, x) === transparency[0]! * 256 + transparency[1]!) a = 0;
        } else {
          r = sample(row, x * channels!); g = sample(row, x * channels! + 1); b = sample(row, x * channels! + 2);
          if (color === 6) a = sample(row, x * 4 + 3);
          else if (transparency && transparency.length >= 6 && raw16(row, x * 3) === transparency[0]! * 256 + transparency[1]!
            && raw16(row, x * 3 + 1) === transparency[2]! * 256 + transparency[3]! && raw16(row, x * 3 + 2) === transparency[4]! * 256 + transparency[5]!) a = 0;
        }
        out[target] = r; out[target + 1] = g; out[target + 2] = b; out[target + 3] = a;
      }
    }
  }
  return { width, height, data: out };
}

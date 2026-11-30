import { decodePng } from '@iconforge/export-raster/png';

/**
 * ICO encoder (COMPILER_EXPORTS "ICO"): sizes from {16, 24, 32, 48, 64, 128, 256}; entries up to 48 px are
 * 32-bit BMP/DIB (BGRA XOR bitmap plus 1-bit AND mask) for maximum compatibility, 64 to 256 px embed the PNG
 * unchanged. Pure arithmetic over bytes, entries in ascending size order, no environment data.
 */
export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;
export const ICO_DIB_MAX = 48;
export interface IcoFrameInput { size: number; png: Uint8Array }
export interface IcoFrame { size: number; kind: 'dib' | 'png'; rgba: Uint8Array }

const fail = (reason: string): never => { throw new TypeError(`ico.${reason}`); };
const DIR_ENTRY = 16;

function dib(size: number, rgba: Uint8Array): Uint8Array {
  const maskStride = ((size + 31) >> 5) << 2;
  const xorBytes = size * size * 4;
  const out = new Uint8Array(40 + xorBytes + maskStride * size);
  const view = new DataView(out.buffer);
  view.setUint32(0, 40, true);
  view.setInt32(4, size, true);
  view.setInt32(8, size * 2, true);
  view.setUint16(12, 1, true);
  view.setUint16(14, 32, true);
  view.setUint32(20, xorBytes + maskStride * size, true);
  for (let y = 0; y < size; y++) {
    const row = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const source = (y * size + x) * 4;
      const target = 40 + (row * size + x) * 4;
      out[target] = rgba[source + 2]!;
      out[target + 1] = rgba[source + 1]!;
      out[target + 2] = rgba[source]!;
      out[target + 3] = rgba[source + 3]!;
      if (rgba[source + 3] === 0) out[40 + xorBytes + row * maskStride + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  }
  return out;
}

export function encodeIco(frames: readonly IcoFrameInput[]): Uint8Array {
  if (!frames.length) fail('frames.empty');
  const sorted = [...frames].sort((a, b) => a.size - b.size);
  const payloads = sorted.map((frame, index) => {
    if (!(ICO_SIZES as readonly number[]).includes(frame.size)) fail('size.invalid');
    if (index && sorted[index - 1]!.size === frame.size) fail('size.duplicate');
    const decoded = decodePng(frame.png);
    if (decoded.width !== frame.size || decoded.height !== frame.size) fail('frame.dimensions');
    return frame.size <= ICO_DIB_MAX ? dib(frame.size, decoded.rgba) : frame.png;
  });
  let offset = 6 + DIR_ENTRY * sorted.length;
  const out = new Uint8Array(offset + payloads.reduce((sum, part) => sum + part.length, 0));
  const view = new DataView(out.buffer);
  view.setUint16(2, 1, true);
  view.setUint16(4, sorted.length, true);
  sorted.forEach((frame, index) => {
    const entry = 6 + index * DIR_ENTRY;
    out[entry] = frame.size === 256 ? 0 : frame.size;
    out[entry + 1] = frame.size === 256 ? 0 : frame.size;
    view.setUint16(entry + 4, 1, true);
    view.setUint16(entry + 6, 32, true);
    view.setUint32(entry + 8, payloads[index]!.length, true);
    view.setUint32(entry + 12, offset, true);
    out.set(payloads[index]!, offset);
    offset += payloads[index]!.length;
  });
  return out;
}

/** Validating decoder used as the compiler's target check; throws `ico.*` TypeErrors. */
export function decodeIco(bytes: Uint8Array): IcoFrame[] {
  if (bytes.length < 22) fail('truncated');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0, true) !== 0 || view.getUint16(2, true) !== 1) fail('header');
  const count = view.getUint16(4, true);
  if (!count || count > ICO_SIZES.length || 6 + count * DIR_ENTRY > bytes.length) fail('directory');
  const frames: IcoFrame[] = [];
  let expected = 6 + count * DIR_ENTRY;
  let previous = 0;
  for (let index = 0; index < count; index++) {
    const entry = 6 + index * DIR_ENTRY;
    const size = bytes[entry] || 256;
    if (!(ICO_SIZES as readonly number[]).includes(size) || bytes[entry + 1]! !== bytes[entry] || size <= previous) fail('directory.size');
    previous = size;
    if (bytes[entry + 2] !== 0 || bytes[entry + 3] !== 0 || view.getUint16(entry + 4, true) !== 1
      || view.getUint16(entry + 6, true) !== 32) fail('directory.format');
    const length = view.getUint32(entry + 8, true);
    const offset = view.getUint32(entry + 12, true);
    if (offset !== expected || offset + length > bytes.length) fail('directory.range');
    expected = offset + length;
    const body = bytes.subarray(offset, offset + length);
    if (size > ICO_DIB_MAX) {
      const decoded = decodePng(body);
      if (decoded.width !== size || decoded.height !== size) fail('frame.dimensions');
      frames.push({ size, kind: 'png', rgba: decoded.rgba });
      continue;
    }
    const maskStride = ((size + 31) >> 5) << 2;
    const bodyView = new DataView(body.buffer, body.byteOffset, body.byteLength);
    if (length !== 40 + size * size * 4 + maskStride * size || bodyView.getUint32(0, true) !== 40
      || bodyView.getInt32(4, true) !== size || bodyView.getInt32(8, true) !== size * 2
      || bodyView.getUint16(12, true) !== 1 || bodyView.getUint16(14, true) !== 32 || bodyView.getUint32(16, true) !== 0) fail('dib.header');
    const rgba = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const source = 40 + ((size - 1 - y) * size + x) * 4;
        const target = (y * size + x) * 4;
        rgba[target] = body[source + 2]!;
        rgba[target + 1] = body[source + 1]!;
        rgba[target + 2] = body[source]!;
        rgba[target + 3] = body[source + 3]!;
        const masked = (body[40 + size * size * 4 + (size - 1 - y) * maskStride + (x >> 3)]! >> (7 - (x & 7))) & 1;
        if (masked !== (rgba[target + 3] === 0 ? 1 : 0)) fail('dib.mask');
      }
    }
    frames.push({ size, kind: 'dib', rgba });
  }
  if (expected !== bytes.length) fail('trailing-bytes');
  return frames;
}

import { unzlibSync } from 'fflate';

/**
 * Minimal strict PNG reader for the rasterizer's own output (COMPILER_EXPORTS "validate target"):
 * 8-bit RGBA, non-interlaced, CRC-checked, no `tIME` chunk. Independent of the resvg encoder.
 */
export interface DecodedPng { width: number; height: number; rgba: Uint8Array; chunks: string[] }

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_PIXELS = 512 * 512;
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const fail = (reason: string): never => { throw new TypeError(`png.${reason}`); };

export function decodePng(bytes: Uint8Array): DecodedPng {
  if (bytes.length < 33 || SIGNATURE.some((value, index) => bytes[index] !== value)) fail('signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: string[] = [];
  const idat: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  let offset = 8;
  let ended = false;
  while (offset < bytes.length) {
    if (ended || offset + 12 > bytes.length) fail('truncated');
    const length = view.getUint32(offset);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length) fail('truncated');
    const type = String.fromCharCode(bytes[offset + 4]!, bytes[offset + 5]!, bytes[offset + 6]!, bytes[offset + 7]!);
    if (crc32(bytes, offset + 4, end) !== view.getUint32(end)) fail('crc');
    if (!chunks.length && type !== 'IHDR') fail('ihdr-first');
    chunks.push(type);
    if (type === 'IHDR') {
      if (length !== 13) fail('ihdr');
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      const [depth, color, compression, filter, interlace] = [16, 17, 18, 19, 20].map(index => bytes[offset + index]!);
      if (depth !== 8 || color !== 6 || compression !== 0 || filter !== 0 || interlace !== 0) fail('format-unsupported');
      if (!width || !height || width * height > MAX_PIXELS) fail('dimensions');
    } else if (type === 'IDAT') idat.push(bytes.subarray(offset + 8, end));
    else if (type === 'IEND') ended = true;
    offset = end + 4;
  }
  if (!ended || !idat.length) fail('truncated');
  const joined = new Uint8Array(idat.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of idat) { joined.set(part, at); at += part.length; }
  const stride = width * 4;
  let raw: Uint8Array;
  try { raw = unzlibSync(joined, { out: new Uint8Array(height * (stride + 1)) }); }
  catch { return fail('inflate'); }
  if (raw.length !== height * (stride + 1)) fail('size');
  const rgba = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = y * stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x]!;
      const left = x >= 4 ? rgba[line + x - 4]! : 0;
      const up = y ? rgba[line - stride + x]! : 0;
      const upLeft = y && x >= 4 ? rgba[line - stride + x - 4]! : 0;
      let predicted: number;
      if (filter === 0) predicted = 0;
      else if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const dLeft = estimate > left ? estimate - left : left - estimate;
        const dUp = estimate > up ? estimate - up : up - estimate;
        const dUpLeft = estimate > upLeft ? estimate - upLeft : upLeft - estimate;
        predicted = dLeft <= dUp && dLeft <= dUpLeft ? left : dUp <= dUpLeft ? up : upLeft;
      } else { return fail('filter'); }
      rgba[line + x] = (value + predicted) & 0xff;
    }
  }
  return { width, height, rgba, chunks };
}

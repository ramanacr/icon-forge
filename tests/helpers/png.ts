import { deflateSync } from 'node:zlib';

/** Test-only RGBA PNG writer (8-bit, non-interlaced, filter 0) and anti-aliased shape rasteriser, so fixtures are built at run time. */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePngRgba(width: number, height: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) Buffer.from(rgba.subarray(y * width * 4, (y + 1) * width * 4)).copy(raw, y * (width * 4 + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array(0))]);
}

/** A PNG header that claims a size (no pixel data): enough for the size check, which reads the header before decoding. */
export function pngClaiming(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IEND', new Uint8Array(0))]);
}

export type Inside = (x: number, y: number) => boolean;

/** Black ink on opaque white, coverage from `samples` x `samples` points per pixel; `inside` is in pixel units. */
export function renderLogo(size: number, inside: Inside, samples = 3): Buffer {
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let hits = 0;
    for (let sy = 0; sy < samples; sy++) for (let sx = 0; sx < samples; sx++) if (inside(x + (sx + 0.5) / samples, y + (sy + 0.5) / samples)) hits++;
    const level = Math.round(255 - (255 * hits) / (samples * samples));
    rgba.set([level, level, level, 255], (y * size + x) * 4);
  }
  return encodePngRgba(size, size, rgba);
}

/** The standard test logo on a `size` canvas: a ring with a bar through its lower half, both dark on white. */
export function logoShape(size: number): Inside {
  const u = size / 96;
  return (x, y) => {
    const dx = x / u - 48; const dy = y / u - 40;
    const d = dx * dx + dy * dy;
    const ring = d <= 34 * 34 && d >= 20 * 20;
    const bar = x / u >= 14 && x / u <= 82 && y / u >= 74 && y / u <= 86;
    return ring || bar;
  };
}

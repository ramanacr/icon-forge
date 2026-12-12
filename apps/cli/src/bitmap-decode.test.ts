import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { MAX_BITMAP_FILE_BYTES } from '@iconforge/trace';
import { decodeBitmap } from './bitmap-decode.js';
import { decodePngToRgba } from './png-decode.js';
import { traceBytes } from './trace.js';
// Shared test helpers live outside any project; this is the one sanctioned relative import (as in trace.test.ts).
// eslint-disable-next-line @nx/enforce-module-boundaries
import { logoShape, pngClaiming, renderLogo } from '../../../tests/helpers/png.js';

// ADR-030: the CLI/MCP bitmap decoders (PNG incl. Adam7, JPEG and WebP). Fixtures are tiny files from independent encoders (Pillow, ImageMagick),
// documented in tests/fixtures/trace/images/README.md.
const image = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`../../../tests/fixtures/trace/images/${name}`, import.meta.url)));
const logoPng = renderLogo(96, logoShape(96));
const logo = decodePngToRgba(logoPng);

/** Mean absolute difference of the red channel between two equally sized pictures, composited over white like the tracer does. */
function meanRedDifference(a: { data: Uint8Array }, b: { data: Uint8Array }): number {
  let sum = 0;
  const pixels = a.data.length / 4;
  const over = (data: Uint8Array, i: number): number => (data[i * 4]! * data[i * 4 + 3]! + 255 * (255 - data[i * 4 + 3]!)) / 255;
  for (let i = 0; i < pixels; i++) sum += Math.abs(over(a.data, i) - over(b.data, i));
  return sum / pixels;
}

// Minimal PNG writer for the corrupt and synthetic cases below (the fixtures cover real encoders).
function crc(bytes: Uint8Array): number { let c = 0xffffffff; for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); Buffer.from(data).copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(width: number, height: number, depth: number, color: number, interlace: number, raw: Uint8Array): Buffer {
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = depth; header[9] = color; header[12] = interlace;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array(0))]);
}

/** Forward Adam7 for 8-bit grey: the reference the decoder is checked against, with every filter type used in turn. */
function adam7Grey(width: number, height: number, pixel: (x: number, y: number) => number): { file: Buffer; plain: Buffer } {
  const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;
  const parts: number[] = [];
  let line = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const rows: number[][] = [];
    for (let y = y0; y < height; y += dy) { const row: number[] = []; for (let x = x0; x < width; x += dx) row.push(pixel(x, y)); if (row.length) rows.push(row); }
    rows.forEach((row, index) => {
      const above = index ? rows[index - 1]! : row.map(() => 0);
      const filter = line++ % 5;
      parts.push(filter, ...row.map((value, x) => {
        const left = x ? row[x - 1]! : 0; const up = above[x]!; const upLeft = x ? above[x - 1]! : 0;
        const p = left + up - upLeft; const pa = Math.abs(p - left); const pb = Math.abs(p - up); const pc = Math.abs(p - upLeft);
        const predicted = [0, left, up, (left + up) >> 1, pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft][filter]!;
        return (value - predicted + 256) & 255;
      }));
    });
  }
  const plainRaw: number[] = [];
  for (let y = 0; y < height; y++) { plainRaw.push(0); for (let x = 0; x < width; x++) plainRaw.push(pixel(x, y)); }
  return { file: png(width, height, 8, 0, 1, Uint8Array.from(parts)), plain: png(width, height, 8, 0, 0, Uint8Array.from(plainRaw)) };
}

describe('interlaced PNG (Adam7)', () => {
  it('decodes real encoder output to exactly the pixels of its non-interlaced twin', () => {
    for (const stem of ['gray1-13x11', 'pal4-11x10', 'rgb8-5x3', 'rgba16-7x9']) {
      const plain = decodePngToRgba(image(`${stem}.png`));
      const adam7 = decodePngToRgba(image(`${stem}-adam7.png`));
      expect(adam7.width, stem).toBe(plain.width);
      expect(adam7.height, stem).toBe(plain.height);
      expect(Array.from(adam7.data), stem).toEqual(Array.from(plain.data));
    }
    // The palette image really has transparency, so tRNS is exercised through the interlaced path too.
    expect(Array.from(decodePngToRgba(image('pal4-11x10-adam7.png')).data).some((value, index) => index % 4 === 3 && value < 255)).toBe(true);
  });

  it('decodes the 96 px logo to the same picture as the plain PNG', () => {
    const adam7 = decodePngToRgba(image('logo-96-adam7.png'));
    expect([adam7.width, adam7.height]).toEqual([96, 96]);
    expect(Array.from(adam7.data)).toEqual(Array.from(logo.data));
  });

  it('decodes every size from 1 to 18 pixels with all five filter types, including passes with no pixels', () => {
    for (const [w, h] of [[1, 1], [2, 2], [3, 5], [5, 3], [8, 8], [9, 9], [1, 17], [17, 1], [13, 11], [18, 7]] as const) {
      const pixel = (x: number, y: number): number => (x * 37 + y * 91 + (x * y) % 7 * 13) & 255;
      const { file, plain } = adam7Grey(w, h, pixel);
      const adam7 = decodePngToRgba(file);
      expect(Array.from(adam7.data), `${w}x${h}`).toEqual(Array.from(decodePngToRgba(plain).data));
      expect(adam7.data[0 * 4]).toBe(pixel(0, 0));
    }
  });

  it('refuses a damaged interlaced file, an unknown interlace method and a data stream of the wrong length', () => {
    const real = image('logo-96-adam7.png');
    expect(() => decodePngToRgba(real.subarray(0, real.length - 400))).toThrow('trace.decode-failed');
    const unknown = Buffer.from(real); unknown[28] = 2; // IHDR interlace byte; the CRC is not checked, the value is
    expect(() => decodePngToRgba(unknown)).toThrow('trace.decode-failed');
    const { file } = adam7Grey(9, 9, () => 7);
    const short = png(9, 9, 8, 0, 1, new Uint8Array(40)); // far fewer bytes than the seven passes need
    expect(() => decodePngToRgba(short)).toThrow('trace.decode-failed');
    expect(() => decodePngToRgba(file)).not.toThrow();
  });

  it('refuses an interlaced file that claims a huge size before inflating, and a stream that inflates to more than the header allows', () => {
    const claim = Buffer.from(pngClaiming(5000, 5000)); claim[28] = 1;
    expect(() => decodePngToRgba(claim)).toThrow('trace.image-too-large');
    // 10 x 10 grey claims 110 bytes; the deflate stream holds 8 MiB of zeros. The output buffer is sized from the header, so it cannot grow.
    expect(() => decodePngToRgba(png(10, 10, 8, 0, 1, new Uint8Array(8 * 1024 * 1024)))).toThrow('trace.decode-failed');
    expect(() => decodePngToRgba(png(10, 10, 8, 0, 0, new Uint8Array(8 * 1024 * 1024)))).toThrow('trace.decode-failed');
  });
});

describe('JPEG', () => {
  it('decodes baseline, progressive and one-component files close to the source picture', async () => {
    for (const name of ['logo-96.jpg', 'logo-96-progressive.jpg', 'logo-96-gray.jpg']) {
      const decoded = await decodeBitmap(image(name));
      expect(decoded.type).toBe('image/jpeg');
      expect([decoded.width, decoded.height], name).toEqual([96, 96]);
      expect(decoded.data.length).toBe(96 * 96 * 4);
      expect(meanRedDifference(decoded, logo), name).toBeLessThan(4);
      expect(decoded.data[3]).toBe(255);
    }
  });

  it('applies the EXIF orientation like a browser (96 x 64 stored, 64 x 96 shown)', async () => {
    const decoded = await decodeBitmap(image('logo-96x64-exif6.jpg'));
    expect([decoded.width, decoded.height]).toEqual([64, 96]);
    // Orientation 6 turns the picture a quarter turn clockwise: shown(x, y) = stored(y, storedHeight - 1 - x).
    const turned = new Uint8Array(64 * 96 * 4);
    for (let y = 0; y < 96; y++) for (let x = 0; x < 64; x++) turned.set(logo.data.subarray((((63 - x) * 96 + y) * 4), ((63 - x) * 96 + y) * 4 + 4), (y * 64 + x) * 4);
    expect(meanRedDifference(decoded, { data: turned })).toBeLessThan(4);
  });

  it('refuses truncated, unreadable and CMYK-free garbage with a decode failure', async () => {
    const jpeg = image('logo-96.jpg');
    await expect(decodeBitmap(jpeg.subarray(0, 300))).rejects.toThrow('trace.decode-failed');
    await expect(decodeBitmap(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xd9]))).rejects.toThrow('trace.decode-failed'); // no frame header
    await expect(decodeBitmap(Uint8Array.from([0xff, 0xd8, 0xff]))).rejects.toThrow('trace.decode-failed');
    const noise = new Uint8Array(jpeg); for (let i = 600; i < noise.length; i++) noise[i] = (i * 31) & 255;
    await decodeBitmap(noise).catch(error => expect((error as Error).message).toBe('trace.decode-failed')); // may decode as garbage pixels, never throws anything else
  });

  it('refuses an oversized picture from its header, without a decoder ever seeing it', async () => {
    await expect(decodeBitmap(image('wide-4100x2.jpg'))).rejects.toThrow('trace.image-too-large');
    // SOI + a frame header that claims 60000 x 60000 and no data at all: a decoder would fail ("decode-failed"), so "too large" proves the header check came first.
    const bomb = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0xea, 0x60, 0xea, 0x60, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    await expect(decodeBitmap(bomb)).rejects.toThrow('trace.image-too-large');
    const pixels = Uint8Array.from([0xff, 0xd8, 0xff, 0xc2, 0, 17, 8, 0x10, 0x01, 0x10, 0x01, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]); // 4097 x 4097: side and pixel limits
    await expect(decodeBitmap(pixels)).rejects.toThrow('trace.image-too-large');
  });
});

describe('WebP (pure-Rust image-webp in pinned WASM, ADR-030)', () => {
  /** Largest per-channel difference between two RGBA pictures of the same size. */
  const maxDifference = (a: Uint8Array, b: Uint8Array): number => { let max = 0; for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]! - b[i]!)); return max; };

  it('decodes lossless WebP to exactly the source pixels', async () => {
    const source = decodePngToRgba(image('logo-96-adam7.png'));
    const decoded = await decodeBitmap(image('logo-96-lossless.webp'));
    expect(decoded).toMatchObject({ type: 'image/webp', width: 96, height: 96 });
    expect(Buffer.from(decoded.data).equals(Buffer.from(source.data))).toBe(true);
  });

  it('decodes lossy WebP, with and without alpha, like libwebp', async () => {
    for (const [file, reference] of [['logo-96-lossy.webp', 'logo-96-lossy.libwebp.png'], ['logo-96-alpha-lossy.webp', 'logo-96-alpha-lossy.libwebp.png']] as const) {
      const decoded = await decodeBitmap(image(file));
      const expected = decodePngToRgba(image(reference));
      expect(decoded).toMatchObject({ type: 'image/webp', width: 96, height: 96 });
      expect(maxDifference(decoded.data, expected.data), file).toBeLessThanOrEqual(8);
      expect(meanRedDifference(decoded, expected), file).toBeLessThan(1);
    }
    const alpha = await decodeBitmap(image('logo-96-alpha-lossy.webp'));
    expect(alpha.data[3]).toBe(0); // the white corner became transparent
    expect(meanRedDifference(alpha, logo)).toBeLessThan(40); // over white it is still the logo, recoloured
  });

  it('refuses animated, oversized, truncated and damaged files without crashing, and recovers for the next file', async () => {
    await expect(decodeBitmap(image('anim-16-2frames.webp'))).rejects.toThrow('trace.webp-animated');
    const riff = (chunkId: string, body: number[]): Uint8Array =>
      Uint8Array.from([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP'), ...Buffer.from(chunkId), body.length, 0, 0, 0, ...body, ...new Array(8).fill(0)]);
    // A header that claims the format's maximum canvas is refused from the header, before the decoder allocates.
    await expect(decodeBitmap(riff('VP8X', [0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]))).rejects.toThrow('trace.image-too-large');
    const lossy = image('logo-96-lossy.webp');
    await expect(decodeBitmap(lossy.subarray(0, 12))).rejects.toThrow('trace.decode-failed');
    await expect(decodeBitmap(lossy.subarray(0, 60))).rejects.toThrow('trace.decode-failed');
    const damaged = lossy.slice();
    for (let i = 40; i < damaged.length; i += 7) damaged[i] = damaged[i]! ^ 0x5a;
    await decodeBitmap(damaged).then(result => expect(result.width).toBe(96), error => expect(String(error)).toContain('trace.decode-failed'));
    expect((await decodeBitmap(image('logo-96-lossless.webp'))).width).toBe(96);
  });

  it('traces a WebP whatever the file is called, and names animated WebP in the error', async () => {
    for (const name of ['photo.webp', 'photo.png', 'photo']) {
      const traced = await traceBytes(image('logo-96-lossless.webp'), name, {});
      expect(traced.tracedFrom).toMatchObject({ mimeType: 'image/webp', width: 96, height: 96 });
    }
    await expect(traceBytes(image('anim-16-2frames.webp'), 'a.webp', {}))
      .rejects.toMatchObject({ code: 'trace.webp-animated', message: 'Animated WebP cannot be traced; save one frame as PNG, JPEG or WebP.' });
  });
});

describe('format detection and limits through traceBytes', () => {
  const options = {};
  it('goes by the first bytes, not the name: a JPEG named .png and a PNG named .jpg both trace', async () => {
    const jpeg = await traceBytes(image('logo-96.jpg'), '/somewhere/photo.png', options);
    expect(jpeg.tracedFrom).toMatchObject({ mimeType: 'image/jpeg', width: 96, height: 96, fileName: 'photo.png' });
    const asJpg = await traceBytes(logoPng, '/somewhere/logo.jpg', options);
    expect(asJpg.tracedFrom).toMatchObject({ mimeType: 'image/png', fileName: 'logo.jpg' });
    const adam7 = await traceBytes(image('logo-96-adam7.png'), 'logo', options);
    expect(adam7.svgText).toBe(asJpg.svgText); // the interlaced PNG and the plain PNG hold the same pixels, so the traces are the same bytes
  });

  it('traces every format to a similar shape', async () => {
    const reference = (await traceBytes(logoPng, 'logo.png', options)).job.stats.nodeCount;
    for (const name of ['logo-96.jpg', 'logo-96-progressive.jpg', 'logo-96-adam7.png']) {
      const traced = await traceBytes(image(name), name, options);
      expect(Math.abs(traced.job.stats.nodeCount - reference), name).toBeLessThanOrEqual(6);
    }
  });

  it('refuses unknown types, damaged files, oversized files and oversized pictures with friendly codes', async () => {
    await expect(traceBytes(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0]), 'a.gif', options)).rejects.toMatchObject({ code: 'trace.type-unsupported' });
    await expect(traceBytes(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'a.png', options)).rejects.toMatchObject({ code: 'trace.type-unsupported' });
    await expect(traceBytes(image('logo-96.jpg').subarray(0, 200), 'cut.jpg', options)).rejects.toMatchObject({ code: 'trace.decode-failed' });
    await expect(traceBytes(image('wide-4100x2.jpg'), 'wide.jpg', options)).rejects.toMatchObject({ code: 'trace.image-too-large' });
    const big = new Uint8Array(MAX_BITMAP_FILE_BYTES + 1); big.set([0xff, 0xd8, 0xff]);
    await expect(traceBytes(big, 'big.jpg', options)).rejects.toMatchObject({ code: 'trace.file-too-large' });
    const atLimit = new Uint8Array(MAX_BITMAP_FILE_BYTES); atLimit.set([0xff, 0xd8, 0xff]); // exactly 20 MiB passes the file check and then fails as unreadable
    await expect(traceBytes(atLimit, 'edge.jpg', options)).rejects.toMatchObject({ code: 'trace.decode-failed' });
  });
});

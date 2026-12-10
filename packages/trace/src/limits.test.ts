import { describe, expect, it } from 'vitest';
import { MAX_BITMAP_SIDE, checkBitmapSize, describeTraceFailure, readBitmapSize, sniffBitmapType } from './limits.js';

const png = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
};

describe('bitmap limits', () => {
  it('sniffs the type from the first bytes, not the name', () => {
    expect(sniffBitmapType(png(1, 1))).toBe('image/png');
    expect(sniffBitmapType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg');
    expect(sniffBitmapType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('image/webp');
    expect(sniffBitmapType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffBitmapType(new Uint8Array(0))).toBeNull();
  });

  it('reads the pixel size from PNG, JPEG and WebP headers', () => {
    expect(readBitmapSize(png(30000, 20000), 'image/png')).toEqual({ width: 30000, height: 20000 });
    // JPEG: SOI, an APP0 segment, then SOF0 (height 300, width 500).
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0x01, 0x2c, 0x01, 0xf4, 3, 0, 0, 0, 0]);
    expect(readBitmapSize(jpeg, 'image/jpeg')).toEqual({ width: 500, height: 300 });
    const webp = new Uint8Array(30);
    webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]); // VP8X, canvas 1000 x 200
    webp.set([0xe7, 0x03, 0], 24); webp.set([199, 0, 0], 27);
    expect(readBitmapSize(webp, 'image/webp')).toEqual({ width: 1000, height: 200 });
    expect(readBitmapSize(new Uint8Array(10), 'image/png')).toBeNull();
  });

  it('refuses sizes beyond the cap with a friendly sentence that names it', () => {
    expect(checkBitmapSize(MAX_BITMAP_SIDE, MAX_BITMAP_SIDE)).toBeNull();
    expect(checkBitmapSize(MAX_BITMAP_SIDE + 1, 10)).toBe('trace.image-too-large');
    expect(checkBitmapSize(10, MAX_BITMAP_SIDE + 1)).toBe('trace.image-too-large');
    expect(describeTraceFailure('trace.image-too-large')).toContain('4096 by 4096 pixels');
    expect(describeTraceFailure('trace.decode-failed')).toMatch(/could not be read/);
  });
});

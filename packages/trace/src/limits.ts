// Input limits and friendly messages shared by every host (web worker, CLI, MCP). Decoding is the host's job; the tracer itself only
// sees RGBA, so these rules are applied by the hosts before and after decoding, with the same numbers and wording.

/** Longest accepted side of a bitmap, in pixels. */
export const MAX_BITMAP_SIDE = 4096;
/** Largest accepted bitmap, in pixels (4096 x 4096, 16.8 megapixels). */
export const MAX_BITMAP_PIXELS = 4096 * 4096;
/** Largest accepted file, in bytes (20 MiB). */
export const MAX_BITMAP_FILE_BYTES = 20 * 1024 * 1024;
/** Accepted image types for the picker, the web worker and the CLI (the CLI decodes all three, see `apps/cli/src/bitmap-decode.ts`). */
export const BITMAP_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type BitmapType = (typeof BITMAP_TYPES)[number];

/** Stable codes the hosts throw as `TypeError(code)` or report in a reply. */
export type TraceFailureCode =
  | 'trace.file-too-large' | 'trace.image-too-large' | 'trace.type-unsupported' | 'trace.decode-failed' | 'trace.empty-result'
  | 'trace.cancelled' | 'trace.timeout' | 'trace.worker-failed';

/** The bitmap type named by the file's own first bytes (never its name or declared type), or null. */
export function sniffBitmapType(bytes: Uint8Array): BitmapType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

/**
 * Pixel size read from the file header without decoding the picture, so an oversized image (a decompression bomb) is refused
 * before any decoder allocates for it. Null when the header is unreadable; the decoder then decides.
 */
export function readBitmapSize(bytes: Uint8Array, type: BitmapType): { width: number; height: number } | null {
  const u16be = (at: number): number => (bytes[at]! << 8) | bytes[at + 1]!;
  const u24le = (at: number): number => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
  if (type === 'image/png') {
    if (bytes.length < 24 || bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null; // IHDR first
    const u32 = (at: number): number => bytes[at]! * 16777216 + ((bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!);
    return { width: u32(16), height: u32(20) };
  }
  if (type === 'image/jpeg') {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) { at++; continue; }
      const marker = bytes[at + 1]!;
      if (marker === 0xff) { at++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
      // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: u16be(at + 5), width: u16be(at + 7) };
      at += 2 + u16be(at + 2);
    }
    return null;
  }
  if (bytes.length < 30) return null;
  const fourcc = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (fourcc === 'VP8X') return { width: u24le(24) + 1, height: u24le(27) + 1 };
  if (fourcc === 'VP8 ') return { width: (bytes[26]! | (bytes[27]! << 8)) & 0x3fff, height: (bytes[28]! | (bytes[29]! << 8)) & 0x3fff };
  if (fourcc === 'VP8L' && bytes[20] === 0x2f) {
    const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! * 16777216);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  return null;
}

/** Null when the size is acceptable, else the failure code. */
export function checkBitmapSize(width: number, height: number): TraceFailureCode | null {
  return width > MAX_BITMAP_SIDE || height > MAX_BITMAP_SIDE || width * height > MAX_BITMAP_PIXELS ? 'trace.image-too-large' : null;
}

/** One friendly sentence per failure, for people (the code stays available for tests and tools). */
export function describeTraceFailure(code: string): string {
  switch (code) {
    case 'trace.file-too-large': return `That file is larger than ${MAX_BITMAP_FILE_BYTES / 1024 / 1024} MB. Pick a smaller image.`;
    case 'trace.image-too-large': return `That image is larger than ${MAX_BITMAP_SIDE} by ${MAX_BITMAP_SIDE} pixels. Shrink it first, or pick a smaller one.`;
    case 'trace.type-unsupported': return 'Pick a PNG, JPEG or WebP image.';
    case 'trace.decode-failed': return 'This image could not be read. It may be damaged or in an unsupported format.';
    case 'trace.empty-result': return 'Nothing was found to trace with these settings. Try another threshold, or turn on Invert.';
    case 'trace.timeout': return 'Tracing took too long. Try a smaller image or a higher Remove specks value.';
    case 'trace.worker-failed': return 'Tracing could not start in this browser.';
    case 'trace.cancelled': return 'Tracing was cancelled.';
    default: return 'This image could not be traced.';
  }
}

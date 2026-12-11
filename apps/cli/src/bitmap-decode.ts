/**
 * Bitmap decoding for the CLI's `trace` command and the MCP `trace_image` tool (ADR-030). The format comes from the file's first
 * bytes, never its name. PNG goes through our own decoder (plain and Adam7), JPEG through mozjpeg and WebP through libwebp, both as
 * pinned WASM (`@jsquash/jpeg`, `@jsquash/webp`, see `codec-wasm.ts`). Every format is checked against the same limits before any
 * pixel is decoded: the pixel size is read from the header (PNG IHDR, JPEG SOF, WebP VP8/VP8L/VP8X) and an unreadable header is a
 * refusal, so a small file that claims a huge picture (a decompression bomb) is never handed to a decoder. The size the decoder then
 * reports must agree with the header.
 * Failures are `TypeError('trace.decode-failed' | 'trace.image-too-large' | 'trace.type-unsupported')`.
 */
import { checkBitmapSize, readBitmapSize, sniffBitmapType, type BitmapType } from '@iconforge/trace';
import jpegDecode, { init as jpegInit } from '@jsquash/jpeg/decode.js';
import webpDecode, { init as webpInit } from '@jsquash/webp/decode.js';
import { loadCodecWasm } from './codec-wasm.js';
import { decodePngToRgba, type DecodedBitmap } from './png-decode.js';

export type { DecodedBitmap } from './png-decode.js';

const fail = (code = 'trace.decode-failed'): never => { throw new TypeError(code); };

// The packages type `init` with the Emscripten options only; at runtime the first argument may be a compiled module.
const initWithModule = (init: unknown) => init as (module: WebAssembly.Module) => Promise<void>;
let jpegReady: Promise<void> | undefined;
let webpReady: Promise<void> | undefined;
const readyJpeg = (): Promise<void> => (jpegReady ??= loadCodecWasm('jpeg').then(initWithModule(jpegInit)));
const readyWebp = (): Promise<void> => (webpReady ??= loadCodecWasm('webp').then(initWithModule(webpInit)));

/** Copy into a fresh buffer: the decoders take an ArrayBuffer and must never see (or keep) more than the file's own bytes. */
const standalone = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer;

export async function decodeBitmap(bytes: Uint8Array): Promise<DecodedBitmap & { type: BitmapType }> {
  const type = sniffBitmapType(bytes);
  if (type === null) return fail('trace.type-unsupported');
  if (type === 'image/png') return { ...decodePngToRgba(bytes), type }; // checks the IHDR size before inflating
  const size = readBitmapSize(bytes, type);
  if (size === null || size.width < 1 || size.height < 1) return fail();
  const tooLarge = checkBitmapSize(size.width, size.height);
  if (tooLarge !== null) return fail(tooLarge);
  let decoded: { width: number; height: number; data: Uint8ClampedArray };
  try {
    if (type === 'image/jpeg') { await readyJpeg(); decoded = await jpegDecode(standalone(bytes), { preserveOrientation: true }); } // as the browser does: apply EXIF orientation
    else { await readyWebp(); decoded = await webpDecode(standalone(bytes)); }
  } catch { return fail(); }
  const { width, height } = decoded;
  const sameSize = width === size.width && height === size.height;
  const turned = type === 'image/jpeg' && width === size.height && height === size.width; // EXIF orientation 5 to 8 swaps the sides
  if ((!sameSize && !turned) || decoded.data.length !== width * height * 4) return fail();
  return { width, height, data: new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength), type };
}

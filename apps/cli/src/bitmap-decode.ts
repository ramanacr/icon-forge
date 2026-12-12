/**
 * Bitmap decoding for the CLI's `trace` command and the MCP `trace_image` tool (ADR-030). The format comes from the file's first
 * bytes, never its name. PNG goes through our own decoder (plain and Adam7), JPEG through mozjpeg as pinned WASM (`@jsquash/jpeg`)
 * and WebP through our pinned WASM build of the pure-Rust `image-webp` decoder (`packages/webp-wasm`; no libwebp, see ADR-030), both
 * loaded by `codec-wasm.ts`. Every decoded format is checked against the same
 * limits before any pixel is decoded: the pixel size is read from the header (PNG IHDR, JPEG SOF, WebP VP8/VP8L/VP8X) and an unreadable header is a
 * refusal, so a small file that claims a huge picture (a decompression bomb) is never handed to a decoder. The size the decoder then
 * reports must agree with the header.
 * Failures are `TypeError('trace.decode-failed' | 'trace.image-too-large' | 'trace.type-unsupported' | 'trace.webp-animated')`.
 */
import { checkBitmapSize, MAX_BITMAP_PIXELS, MAX_BITMAP_SIDE, readBitmapSize, sniffBitmapType, type BitmapType } from '@iconforge/trace';
import jpegDecode, { init as jpegInit } from '@jsquash/jpeg/decode.js';
import { loadCodecWasm } from './codec-wasm.js';
import { decodePngToRgba, type DecodedBitmap } from './png-decode.js';

export type { DecodedBitmap } from './png-decode.js';

const fail = (code = 'trace.decode-failed'): never => { throw new TypeError(code); };

// The packages type `init` with the Emscripten options only; at runtime the first argument may be a compiled module.
const initWithModule = (init: unknown) => init as (module: WebAssembly.Module) => Promise<void>;
let jpegReady: Promise<void> | undefined;
const readyJpeg = (): Promise<void> => (jpegReady ??= loadCodecWasm('jpeg').then(initWithModule(jpegInit)));

interface WebpExports {
  memory: WebAssembly.Memory;
  input(len: number): number;
  decode(maxSide: number, maxPixels: number): number;
  width(): number;
  height(): number;
  output(): number;
  output_len(): number;
  release(): void;
}
let webpReady: Promise<WebpExports> | undefined;
const readyWebp = (): Promise<WebpExports> =>
  (webpReady ??= loadCodecWasm('webp').then(async module => (await WebAssembly.instantiate(module, {})).exports as unknown as WebpExports));

/** Status codes of `packages/webp-wasm` (`decode`): 0 ok, 1 unreadable, 2 over the limits, 3 animated. */
async function decodeWebp(bytes: Uint8Array): Promise<DecodedBitmap> {
  const wasm = await readyWebp();
  try {
    const at = wasm.input(bytes.length); // may grow (and so replace) the memory buffer: read `memory.buffer` only after it
    new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
    const status = wasm.decode(MAX_BITMAP_SIDE, MAX_BITMAP_PIXELS);
    if (status === 2) return fail('trace.image-too-large');
    if (status === 3) return fail('trace.webp-animated');
    if (status !== 0) return fail();
    const width = wasm.width();
    const height = wasm.height();
    const length = wasm.output_len();
    if (length !== width * height * 4) return fail();
    // Copy out: the module's memory is reused by the next call.
    return { width, height, data: new Uint8Array(wasm.memory.buffer, wasm.output(), length).slice() };
  } finally { wasm.release(); }
}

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
  if (type === 'image/webp') {
    const webp = await decodeWebp(bytes);
    if (webp.width !== size.width || webp.height !== size.height) return fail();
    return { ...webp, type };
  }
  let decoded: { width: number; height: number; data: Uint8ClampedArray };
  try {
    await readyJpeg();
    decoded = await jpegDecode(standalone(bytes), { preserveOrientation: true }); // as the browser does: apply EXIF orientation
  } catch { return fail(); }
  const { width, height } = decoded;
  const sameSize = width === size.width && height === size.height;
  const turned = width === size.height && height === size.width; // EXIF orientation 5 to 8 swaps the sides
  if ((!sameSize && !turned) || decoded.data.length !== width * height * 4) return fail();
  return { width, height, data: new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength), type };
}

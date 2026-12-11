import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { sha256Hex } from './fs-util.js';

/** Replaced by `build.mjs` with the pinned decoder WASM (base64) in the bundled CLI; absent when run from source. */
declare const __JPEG_DEC_WASM_BASE64__: string | undefined;
declare const __WEBP_DEC_WASM_BASE64__: string | undefined;

/**
 * The two decoder modules of ADR-030 (trace image formats), repackaged from Squoosh by `@jsquash/jpeg` 1.6.0 (mozjpeg) and
 * `@jsquash/webp` 1.5.0 (libwebp 1.0.2). Their SHA-256 is pinned here, so a changed package or a damaged embed is refused rather than run.
 */
export const CODEC_WASM = {
  jpeg: { sha256: 'a7c4b12169817e779ff4af137981393ae924944e167ad1bd95747c9199162d3e', file: '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm' },
  webp: { sha256: '30fb52fa2a80166d25ba7debf902218904ba1f05ccce9f959f722beff9e2f344', file: '@jsquash/webp/codec/dec/webp_dec.wasm' },
} as const;

export async function loadCodecWasm(kind: keyof typeof CODEC_WASM): Promise<WebAssembly.Module> {
  const embedded = kind === 'jpeg' ? (typeof __JPEG_DEC_WASM_BASE64__ === 'string' ? __JPEG_DEC_WASM_BASE64__ : undefined)
    : typeof __WEBP_DEC_WASM_BASE64__ === 'string' ? __WEBP_DEC_WASM_BASE64__ : undefined;
  const bytes = embedded !== undefined ? Buffer.from(embedded, 'base64') : await readFile(createRequire(import.meta.url).resolve(CODEC_WASM[kind].file));
  if (sha256Hex(bytes) !== CODEC_WASM[kind].sha256) throw new Error(`The ${kind} decoder module does not match its pinned hash`);
  return WebAssembly.compile(bytes);
}

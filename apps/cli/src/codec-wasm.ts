import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { sha256Hex } from './fs-util.js';

/** Replaced by `build.mjs` with the pinned decoder WASM (base64) in the bundled CLI; absent when run from source. */
declare const __JPEG_DEC_WASM_BASE64__: string | undefined;

/**
 * The decoder module of ADR-030 (trace image formats), repackaged from Squoosh by `@jsquash/jpeg` 1.6.0 (mozjpeg). Its SHA-256 is
 * pinned here, so a changed package or a damaged embed is refused rather than run. There is no WebP module on purpose (see `bitmap-decode.ts`).
 */
export const CODEC_WASM = {
  jpeg: { sha256: 'a7c4b12169817e779ff4af137981393ae924944e167ad1bd95747c9199162d3e', file: '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm' },
} as const;

export async function loadCodecWasm(kind: keyof typeof CODEC_WASM): Promise<WebAssembly.Module> {
  const embedded = typeof __JPEG_DEC_WASM_BASE64__ === 'string' ? __JPEG_DEC_WASM_BASE64__ : undefined;
  const bytes = embedded !== undefined ? Buffer.from(embedded, 'base64') : await readFile(createRequire(import.meta.url).resolve(CODEC_WASM[kind].file));
  if (sha256Hex(bytes) !== CODEC_WASM[kind].sha256) throw new Error(`The ${kind} decoder module does not match its pinned hash`);
  return WebAssembly.compile(bytes);
}

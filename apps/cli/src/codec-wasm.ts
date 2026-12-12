import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { sha256Hex } from './fs-util.js';

/** Replaced by `build.mjs` with the pinned decoder WASM (base64) in the bundled CLI; absent when run from source. */
declare const __JPEG_DEC_WASM_BASE64__: string | undefined;
declare const __WEBP_DEC_WASM_BASE64__: string | undefined;

/**
 * The decoder modules of ADR-030 (trace image formats). JPEG is mozjpeg, repackaged from Squoosh by `@jsquash/jpeg` 1.6.0. WebP is
 * our own `packages/webp-wasm` build of the pure-Rust `image-webp` 0.2.5 (no libwebp; rebuilt and compared in CI). Each SHA-256 is
 * pinned here, so a changed package, a stale build or a damaged embed is refused rather than run.
 */
export const CODEC_WASM = {
  jpeg: { sha256: 'a7c4b12169817e779ff4af137981393ae924944e167ad1bd95747c9199162d3e' },
  webp: { sha256: 'd7487a620c38c136ab9dff496c7185a9f0fcf0deb4e48ea5a47e982647a63a91' },
} as const;

const embedded = (kind: keyof typeof CODEC_WASM): string | undefined => kind === 'jpeg'
  ? (typeof __JPEG_DEC_WASM_BASE64__ === 'string' ? __JPEG_DEC_WASM_BASE64__ : undefined)
  : (typeof __WEBP_DEC_WASM_BASE64__ === 'string' ? __WEBP_DEC_WASM_BASE64__ : undefined);

const sourcePath = (kind: keyof typeof CODEC_WASM): string | URL => kind === 'jpeg'
  ? createRequire(import.meta.url).resolve('@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')
  : new URL('../../../packages/webp-wasm/pkg/iconforge_webp_dec.wasm', import.meta.url);

export async function loadCodecWasm(kind: keyof typeof CODEC_WASM): Promise<WebAssembly.Module> {
  const base64 = embedded(kind);
  const bytes = base64 !== undefined ? Buffer.from(base64, 'base64') : await readFile(sourcePath(kind));
  if (sha256Hex(bytes) !== CODEC_WASM[kind].sha256) throw new Error(`The ${kind} decoder module does not match its pinned hash`);
  return WebAssembly.compile(bytes);
}

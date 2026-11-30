import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

/** Replaced by `build.mjs` with the pinned WASM (base64) in the bundled CLI; absent when run from source. */
declare const __RESVG_WASM_BASE64__: string | undefined;

export async function loadResvgWasm(): Promise<Uint8Array> {
  if (typeof __RESVG_WASM_BASE64__ === 'string') return Buffer.from(__RESVG_WASM_BASE64__, 'base64');
  // From source, resolve the dependency the way export-raster itself does (pnpm keeps it package-local).
  const raster = createRequire(import.meta.url).resolve('@iconforge/export-raster/png');
  return readFile(createRequire(raster).resolve('@resvg/resvg-wasm/index_bg.wasm'));
}

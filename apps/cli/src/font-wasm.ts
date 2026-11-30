import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** Replaced by `build.mjs` with the pinned WASM modules (base64) in the bundled CLI; absent when run from source. */
declare const __OUTLINE_WASM_BASE64__: string | undefined;
declare const __WOFF2_WASM_BASE64__: string | undefined;

/** Pinned outline (ADR-022) and WOFF2 encoder (S-08) modules; the compiler checks both hashes. */
export async function loadFontWasm(): Promise<{ outline: Uint8Array; woff2: Uint8Array }> {
  if (typeof __OUTLINE_WASM_BASE64__ === 'string' && typeof __WOFF2_WASM_BASE64__ === 'string') {
    return { outline: Buffer.from(__OUTLINE_WASM_BASE64__, 'base64'), woff2: Buffer.from(__WOFF2_WASM_BASE64__, 'base64') };
  }
  const require = createRequire(import.meta.url);
  const glue = createRequire(require.resolve('@iconforge/outline')).resolve('@iconforge/outline-wasm');
  const font = createRequire(require.resolve('@iconforge/compiler-core')).resolve('@iconforge/export-font');
  const [outline, woff2] = await Promise.all([readFile(join(dirname(glue), 'iconforge_outline_wasm_bg.wasm')),
    readFile(createRequire(font).resolve('woff2-encode-wasm/encoder.wasm'))]);
  return { outline, woff2 };
}

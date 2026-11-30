import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';

const here = fileURLToPath(new URL('.', import.meta.url));
await build({
  entryPoints: [resolve(here, 'src/main.ts')],
  outfile: process.argv[2] ? resolve(process.argv[2]) : resolve(here, 'dist/iconforge.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // The pinned resvg WASM is embedded so the single-file CLI needs no sidecar asset; src/resvg-wasm.ts verifies its hash.
  define: {
    __RESVG_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')).toString('base64')),
    __OUTLINE_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/outline-wasm/pkg/iconforge_outline_wasm_bg.wasm')).toString('base64')),
    __WOFF2_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/export-font/node_modules/woff2-encode-wasm/dist/encoder.wasm')).toString('base64')),
  },
});

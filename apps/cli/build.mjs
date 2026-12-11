import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { isPaperDistImporter } from './path-util.mjs';

/**
 * Paper.js's Node entry points load jsdom, node-canvas, PaperScript hooks and `source-map-support`. The CLI uses only the
 * DOM-free geometry kernel (the same call path as the browser worker), so the two Node-only helper modules are replaced
 * by what they reduce to without jsdom: a bare `self` with a Node user agent, and no PaperScript/canvas extension.
 */
const paperNodeStubs = {
  name: 'paper-node-stubs',
  setup(b) {
    b.onResolve({ filter: /\/node\/(self|extend)\.js$/ }, args =>
      isPaperDistImporter(args.importer) ? { path: args.path, namespace: 'paper-stub' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'paper-stub' }, args => ({ loader: 'js', contents: args.path.endsWith('self.js')
      ? "module.exports = { navigator: { userAgent: 'Node.js (' + process.platform + '; U; rv:' + process.version + ')' } };"
      : 'module.exports = function () {};' }));
  },
};

const here = fileURLToPath(new URL('.', import.meta.url));
await build({
  entryPoints: [resolve(here, 'src/main.ts')],
  outfile: process.argv[2] ? resolve(process.argv[2]) : resolve(here, 'dist/iconforge.mjs'),
  bundle: true,
  plugins: [paperNodeStubs],
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // The pinned resvg WASM is embedded so the single-file CLI needs no sidecar asset; src/resvg-wasm.ts verifies its hash.
  define: {
    __RESVG_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')).toString('base64')),
    __OUTLINE_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/outline-wasm/pkg/iconforge_outline_wasm_bg.wasm')).toString('base64')),
    __JPEG_DEC_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, 'node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')).toString('base64')),
    __WEBP_DEC_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, 'node_modules/@jsquash/webp/codec/dec/webp_dec.wasm')).toString('base64')),
    __WOFF2_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/export-font/node_modules/woff2-encode-wasm/dist/encoder.wasm')).toString('base64')),
  },
});

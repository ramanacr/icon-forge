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

/**
 * Without the tracer, the CLI's tracer adapter (`src/trace.ts`, which pulls in the bitmap decoders) and `@iconforge/trace` resolve
 * to a module that only throws. The trace command and the MCP `trace_image` tool are not registered then (both behind
 * `__ICONFORGE_TRACER__`) and reach the tracer only through dynamic imports, so nothing calls the stub; it makes sure no
 * tracer code is bundled even where esbuild would otherwise keep an unused import.
 */
const tracerStub = {
  name: 'tracer-stub',
  setup(b) {
    b.onResolve({ filter: /^(\.\/trace\.js|@iconforge\/trace)$/ }, args =>
      args.path === '@iconforge/trace' || resolve(args.resolveDir) === resolve(here, 'src') ? { path: args.path, namespace: 'tracer-stub' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'tracer-stub' }, () => ({ loader: 'js',
      contents: "throw new Error('The image tracer is not in this build of IconForge');" }));
  },
};

const here = fileURLToPath(new URL('.', import.meta.url));
// types/build-flags.d.ts. ICONFORGE_TRACER=off leaves the clean-room tracer (ADR-030) out of the bundle; the release workflow sets
// it until the tracer's legal review is recorded. Anything else, or unset, keeps it in.
const tracer = process.env.ICONFORGE_TRACER !== 'off';
await build({
  entryPoints: [resolve(here, 'src/main.ts')],
  outfile: process.argv[2] ? resolve(process.argv[2]) : resolve(here, 'dist/iconforge.mjs'),
  bundle: true,
  plugins: tracer ? [paperNodeStubs] : [paperNodeStubs, tracerStub],
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // The pinned resvg WASM is embedded so the single-file CLI needs no sidecar asset; src/resvg-wasm.ts verifies its hash.
  define: {
    __ICONFORGE_TRACER__: JSON.stringify(tracer),
    __RESVG_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')).toString('base64')),
    // The plugin sandbox (QuickJS); src/plugin-sandbox.ts verifies its hash.
    __QUICKJS_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, 'node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm')).toString('base64')),
    __OUTLINE_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/outline-wasm/pkg/iconforge_outline_wasm_bg.wasm')).toString('base64')),
    // Only the tracer's JPEG and WebP decoders use these, so a build without the tracer neither reads nor embeds them.
    ...(tracer ? {
      __JPEG_DEC_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, 'node_modules/@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm')).toString('base64')),
      __WEBP_DEC_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/webp-wasm/pkg/iconforge_webp_dec.wasm')).toString('base64')),
    } : {}),
    __WOFF2_WASM_BASE64__: JSON.stringify(readFileSync(resolve(here, '../../packages/export-font/node_modules/woff2-encode-wasm/dist/encoder.wasm')).toString('base64')),
  },
});

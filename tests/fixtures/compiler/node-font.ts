import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { WasmOutlineEngine } from '../../../packages/outline/src/index.js';
import type { FontCompilePorts } from '../../../packages/compiler-core/src/font-profile.js';

let cached: Promise<FontCompilePorts> | undefined;
/** Node ports for font compiles: the pinned outline WASM and the pinned WOFF2 encoder (one init per process). */
export function nodeFontPorts(): Promise<FontCompilePorts> {
  cached ??= Promise.all([
    readFile(resolve('packages/outline-wasm/pkg/iconforge_outline_wasm_bg.wasm')).then(WasmOutlineEngine.create),
    readFile(resolve('packages/export-font/node_modules/woff2-encode-wasm/dist/encoder.wasm')),
  ]).then(([outline, woff2Wasm]) => ({ outline, woff2Wasm: new Uint8Array(woff2Wasm) }));
  return cached;
}

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createResvgRasterizer, type IRasterizer } from '../../../packages/export-raster/src/index.js';

let cached: Promise<IRasterizer> | undefined;
/** Shared Node rasterizer over the pinned resvg WASM (one init per process). */
export function nodeRasterizer(): Promise<IRasterizer> {
  cached ??= readFile(resolve('packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')).then(createResvgRasterizer);
  return cached;
}

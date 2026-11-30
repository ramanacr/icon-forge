import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

let initialization: Promise<void> | undefined;
let ready = false;

/** Initialize once per worker or Node process with a pinned local WASM asset. */
export function initializeRasterizer(wasm: ArrayBuffer | Uint8Array): Promise<void> {
  if (!initialization) {
    initialization = initWasm(wasm).then(() => { ready = true; }, error => {
      initialization = undefined;
      throw error;
    });
  }
  return initialization;
}

export interface RasterResult {
  png: Uint8Array;
  pixels: Uint8Array;
  width: number;
  height: number;
}

export function renderSvgToPng(svg: string, size: number): RasterResult {
  if (!ready) throw new TypeError('rasterizer.not-initialized');
  if (!Number.isInteger(size) || size < 16 || size > 512) throw new TypeError('rasterizer.size.invalid');
  const renderer = new Resvg(svg, { fitTo: { mode: 'width', value: size }, font: { loadSystemFonts: false } });
  try {
    const rendered = renderer.render();
    try {
      return { png: new Uint8Array(rendered.asPng()), pixels: new Uint8Array(rendered.pixels),
        width: rendered.width, height: rendered.height };
    } finally { rendered.free(); }
  } finally { renderer.free(); }
}

/** SHA-256 of the pinned `@resvg/resvg-wasm@2.6.2` binary; part of `compilerVersion` (ADR-018). */
export const RESVG_WASM_SHA256 = '22bf6e9f9a100d972da0411a69c5ba504367fc1fa87b3b64e3f35e53926d2d70';

/** The `IRasterizer` port (COMPILER_EXPORTS pipeline): deterministic SVG text to straight-alpha PNG. */
export interface IRasterizer {
  readonly id: 'resvg';
  readonly wasmSha256: string;
  /** Render `svg` scaled to `size` pixels wide; height follows the viewBox aspect ratio. */
  render(svg: string, size: number): { png: Uint8Array; width: number; height: number };
}

export class RasterizerUnavailableError extends TypeError {
  constructor(reason: string) { super(`raster.wasm-unavailable: ${reason}`); this.name = 'RasterizerUnavailableError'; }
}

/** Verify the WASM against the pinned hash, initialize it, and return the rasterizer. Failure disables raster export only. */
export async function createResvgRasterizer(wasm: ArrayBuffer | Uint8Array): Promise<IRasterizer> {
  const bytes = wasm instanceof Uint8Array ? wasm : new Uint8Array(wasm);
  const wasmSha256 = bytesToHex(sha256(bytes));
  if (wasmSha256 !== RESVG_WASM_SHA256) throw new RasterizerUnavailableError('wasm hash mismatch');
  try { await initializeRasterizer(bytes); }
  catch (error) { throw new RasterizerUnavailableError(error instanceof Error ? error.message : String(error)); }
  return { id: 'resvg', wasmSha256, render: (svg, size) => {
    const { png, width, height } = renderSvgToPng(svg, size);
    return { png, width, height };
  } };
}

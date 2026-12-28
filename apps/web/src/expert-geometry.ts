import type { BooleanOp, FillRule } from '@iconforge/geometry';
import type { ReshapeOpV1 } from '@iconforge/commands';
import type { PathDataV1, StrokeV1 } from '@iconforge/project-model';
import type { Region, RegionChange, RegionMode, RegionShape } from './draw-regions.js';
import { Worker } from '@iconforge/trusted-worker';

/**
 * Expert geometry workers (WU-25, WU-26). Each request runs in its own short-lived module worker, so the Paper.js
 * Boolean engine and the Rust outline WASM load only when an Expert user asks for them, never touch the page, and
 * a hung engine is terminated by the timeout instead of blocking edits.
 */
export interface GeometryDiagnostic { code: string; severity: 'error' | 'info' }
export interface BooleanRequest { operands: { path: PathDataV1; fillRule: FillRule }[]; op: BooleanOp; shapes?: undefined }
/** The Draw screen's shape builder (ADR-037), run by the Boolean worker: without `gesture`, the regions of the shapes. */
export interface RegionsRequest { shapes: RegionShape[]; gesture?: { regions: Region[]; touched: number[]; mode: RegionMode } }
export interface OutlineRequest { items: { path: PathDataV1; stroke: Omit<StrokeV1, 'paint'> }[]; wasmUrl: string; reshape?: undefined }
/** Offset or corner rounding of one filled shape, run by the outline worker with the same pinned WASM. */
export interface ReshapeRequest { reshape: { path: PathDataV1; fillRule: FillRule; op: ReshapeOpV1 }; wasmUrl: string }
export type GeometryReply<T> = { ok: true; result: T; diagnostics: GeometryDiagnostic[] } | { ok: false; code: string };
export interface BooleanOutcome { path: PathDataV1 | null; diagnostics: GeometryDiagnostic[] }
export interface OutlineOutcome { paths: (PathDataV1 | null)[]; diagnostics: GeometryDiagnostic[] }

const TIMEOUT_MS = 15_000;

function runWorker<T>(worker: Worker, request: unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (action: () => void): void => { clearTimeout(timer); worker.terminate(); action(); };
    timer = setTimeout(() => finish(() => reject(new TypeError('geometry.timeout'))), TIMEOUT_MS);
    worker.onmessage = (event: MessageEvent<GeometryReply<T>>) => finish(() => event.data.ok
      ? resolve({ result: event.data.result, diagnostics: event.data.diagnostics } as T)
      : reject(new TypeError(event.data.code)));
    worker.onerror = () => finish(() => reject(new TypeError('geometry.worker-error')));
    worker.onmessageerror = () => finish(() => reject(new TypeError('geometry.worker-message-error')));
    try { worker.postMessage(request); } catch (error) { finish(() => reject(error)); }
  });
}

const booleanWorker = (): Worker => new Worker(new URL('./boolean.worker.js', import.meta.url), { type: 'module' });

export async function runBoolean(request: BooleanRequest): Promise<BooleanOutcome> {
  const reply = await runWorker<{ result: PathDataV1 | null; diagnostics: GeometryDiagnostic[] }>(booleanWorker(), request);
  return { path: reply.result, diagnostics: reply.diagnostics };
}

export async function runRegions<T extends Region[] | RegionChange | null>(request: RegionsRequest): Promise<T> {
  const reply = await runWorker<{ result: T; diagnostics: GeometryDiagnostic[] }>(booleanWorker(), request);
  return reply.result;
}

export async function runOutline(items: OutlineRequest['items']): Promise<OutlineOutcome> {
  const request: OutlineRequest = { items, wasmUrl: new URL('assets/outline/iconforge_outline_wasm_bg.wasm', document.baseURI).href };
  const reply = await runWorker<{ result: (PathDataV1 | null)[]; diagnostics: GeometryDiagnostic[] }>(
    new Worker(new URL('./outline.worker.js', import.meta.url), { type: 'module' }), request);
  return { paths: reply.result, diagnostics: reply.diagnostics };
}

export async function runReshape(reshape: ReshapeRequest['reshape']): Promise<BooleanOutcome> {
  const request: ReshapeRequest = { reshape, wasmUrl: new URL('assets/outline/iconforge_outline_wasm_bg.wasm', document.baseURI).href };
  const reply = await runWorker<{ result: PathDataV1 | null; diagnostics: GeometryDiagnostic[] }>(
    new Worker(new URL('./outline.worker.js', import.meta.url), { type: 'module' }), request);
  return { path: reply.result, diagnostics: reply.diagnostics };
}

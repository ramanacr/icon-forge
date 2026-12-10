// One traced icon, end to end: RGBA in, the SVG text for the import pipeline out. Shared by the web worker, the CLI and the MCP tool so
// that every host produces the same bytes for the same picture and settings.
import { toSvg } from './svg.js';
import { traceBitmap } from './trace.js';
import type { RgbaImage, TraceResult } from './types.js';
import { TRACER_VERSION } from './version.js';

/** The user-facing settings of a trace, as recorded in provenance. */
export interface TraceJobOptions {
  readonly threshold: number | 'otsu';
  readonly invert: boolean;
  readonly upscale: number | 'auto';
  readonly resample: 'smooth' | 'nearest';
  /** Source pixels. */
  readonly minSpeckleArea: number;
  readonly cornerThreshold: number;
  readonly curveTolerance: number;
  /** Icon grid the art is written at (viewBox 0 0 N N). */
  readonly gridSize: 16 | 24 | 32;
}

export const DEFAULT_TRACE_JOB: TraceJobOptions = Object.freeze({
  threshold: 'otsu', invert: false, upscale: 'auto', resample: 'smooth', minSpeckleArea: 2, cornerThreshold: 1, curveTolerance: 0.2, gridSize: 24,
});

export interface TraceJobResult {
  readonly svg: string;
  readonly result: TraceResult;
  readonly svgBytes: number;
  readonly tracerVersion: string;
}

/** Fill in defaults. Validation of ranges happens in `traceBitmap`; an unknown grid falls back to 24. */
export function resolveTraceJob(options: Partial<TraceJobOptions> = {}): TraceJobOptions {
  const merged = { ...DEFAULT_TRACE_JOB, ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) } as TraceJobOptions;
  return { ...merged, gridSize: merged.gridSize === 16 || merged.gridSize === 32 ? merged.gridSize : 24 };
}

export function runTraceJob(image: RgbaImage, options: Partial<TraceJobOptions> = {}): TraceJobResult {
  const job = resolveTraceJob(options);
  const result = traceBitmap(image, { threshold: job.threshold, invert: job.invert, upscale: job.upscale, resample: job.resample,
    minSpeckleArea: job.minSpeckleArea, cornerThreshold: job.cornerThreshold, curveTolerance: job.curveTolerance });
  const svg = toSvg(result, { gridSize: job.gridSize });
  return { svg, result, svgBytes: new TextEncoder().encode(svg).length, tracerVersion: TRACER_VERSION };
}

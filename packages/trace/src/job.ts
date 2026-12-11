// One traced icon, end to end: RGBA in, the SVG text for the import pipeline out. Shared by the web worker, the CLI and the MCP tool so
// that every host produces the same bytes for the same picture and settings.
import { traceColors } from './colors.js';
import { pathData, toSvg } from './svg.js';
import { traceBitmap } from './trace.js';
import type { ColorTraceResult, Layering, PaletteEntry, RgbaImage, TraceResult, TraceStats } from './types.js';
import { TRACER_VERSION } from './version.js';

/** The user-facing settings of a trace, as recorded in provenance. */
export interface TraceJobOptions {
  /** `single` (default): one threshold, one path. `colors`: a palette, one layer per colour (`threshold` and `invert` are then unused). */
  readonly mode?: 'single' | 'colors';
  readonly threshold: number | 'otsu';
  readonly invert: boolean;
  /** Colour mode: most colours to keep, 2..8, or `'auto'` (default). */
  readonly colors?: number | 'auto';
  /** Colour mode: `stacked` (default) or `cutout`. */
  readonly layering?: Layering;
  /** Colour mode: keep the background colour as the bottom layer (default false). */
  readonly keepBackground?: boolean;
  /** Colour mode: fitted colours (`#rrggbb`) to leave out, see `ColorTraceOptions.exclude`. */
  readonly excludeColors?: readonly string[];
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

/** One drawn path of the result, for previews: path data on the icon grid, and its fill (`null` in single-colour mode). */
export interface TraceJobPath {
  readonly color: string | null;
  readonly d: string;
  readonly nodeCount: number;
}

export interface TraceJobResult {
  readonly svg: string;
  readonly result: TraceResult | ColorTraceResult;
  readonly svgBytes: number;
  readonly tracerVersion: string;
  /** Totals over the whole result. */
  readonly stats: TraceStats;
  /** Bottom first: one entry in single-colour mode, one per colour layer otherwise. */
  readonly paths: readonly TraceJobPath[];
  /** Hex colours of the layers that were traced, bottom first (empty in single-colour mode). */
  readonly palette: readonly string[];
  /** Every fitted colour with its area and whether it is in the result (empty in single-colour mode). */
  readonly swatches: readonly PaletteEntry[];
}

/** Fill in defaults. Validation of ranges happens in the tracer; an unknown grid falls back to 24. Colour settings exist only in colour mode. */
export function resolveTraceJob(options: Partial<TraceJobOptions> = {}): TraceJobOptions {
  const merged = { ...DEFAULT_TRACE_JOB, ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) } as TraceJobOptions;
  const { mode, colors, layering, keepBackground, excludeColors, ...rest } = merged;
  const gridSize = rest.gridSize === 16 || rest.gridSize === 32 ? rest.gridSize : 24;
  if (mode === 'colors') return { ...rest, gridSize, mode, colors: colors ?? 'auto', layering: layering ?? 'stacked', keepBackground: keepBackground ?? false,
    excludeColors: excludeColors ?? [] };
  return { ...rest, gridSize };
}

export function runTraceJob(image: RgbaImage, options: Partial<TraceJobOptions> = {}): TraceJobResult {
  const job = resolveTraceJob(options);
  const shared = { upscale: job.upscale, resample: job.resample, minSpeckleArea: job.minSpeckleArea, cornerThreshold: job.cornerThreshold,
    curveTolerance: job.curveTolerance };
  if (job.mode === 'colors') {
    const result = traceColors(image, { ...shared, colors: job.colors!, layering: job.layering!, keepBackground: job.keepBackground!,
      exclude: job.excludeColors ?? [] });
    const svg = toSvg(result, { gridSize: job.gridSize });
    const paths = result.layers.map(layer => ({ color: layer.color,
      d: pathData({ width: result.width, height: result.height, paths: layer.paths }, { gridSize: job.gridSize }), nodeCount: layer.stats.nodeCount }));
    return { svg, result, svgBytes: new TextEncoder().encode(svg).length, tracerVersion: TRACER_VERSION, stats: result.stats,
      paths: paths.filter(path => path.d !== ''), palette: result.layers.map(layer => layer.color), swatches: result.palette };
  }
  const result = traceBitmap(image, { threshold: job.threshold, invert: job.invert, ...shared });
  const svg = toSvg(result, { gridSize: job.gridSize });
  return { svg, result, svgBytes: new TextEncoder().encode(svg).length, tracerVersion: TRACER_VERSION, stats: result.stats,
    paths: [{ color: null, d: pathData(result, { gridSize: job.gridSize }), nodeCount: result.stats.nodeCount }], palette: [], swatches: [] };
}

/**
 * The flat settings record stored in `tracedFrom.options`. Single-colour jobs keep the T2 keys exactly; colour jobs record `mode`, the
 * colour count asked for (`'auto'` or 2..8), the layering, whether the background was kept and the palette actually used (hex codes,
 * bottom layer first, comma separated), and leave out the threshold and invert settings that do not apply.
 */
export function tracedOptionsRecord(job: TraceJobOptions, palette: readonly string[] = []): Record<string, string | number | boolean> {
  const common = { upscale: job.upscale, resample: job.resample, minSpeckleArea: job.minSpeckleArea, cornerThreshold: job.cornerThreshold,
    curveTolerance: job.curveTolerance, gridSize: job.gridSize };
  if (job.mode === 'colors') {
    return { mode: 'colors', colors: job.colors ?? 'auto', layering: job.layering ?? 'stacked', keepBackground: job.keepBackground ?? false,
      palette: palette.join(','), ...common };
  }
  return { threshold: job.threshold, invert: job.invert, ...common };
}

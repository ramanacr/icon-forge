// @iconforge/trace: clean-room bitmap tracer after Selinger, "Potrace: a polygon-based tracing algorithm" (2003).
// Provenance and process: docs/adr/ADR-030-clean-room-tracer.md.
export { traceBitmap } from './trace.js';
export { traceColors } from './colors.js';
export { detectBackground, fitPalette, MAX_COLORS, ALPHA_CUTOFF, type Background, type PaletteFit } from './palette.js';
export { hexOf, type Rgb } from './color.js';
export { toSvg, pathData, formatCoordinate, DEFAULT_QUANTUM } from './svg.js';
export { DEFAULT_TRACE_OPTIONS, resolveTraceOptions, resolveColorOptions, type ResolvedTraceOptions, type ResolvedColorOptions } from './options.js';
export { thresholdImage, upscaleMask, smoothUpscaleMask, prepareMask, autoUpscaleFactor, otsuLevel, MAX_TRACE_PIXELS, AUTO_UPSCALE_MAX_SIDE, AUTO_UPSCALE_TARGET,
  type BinaryMask } from './mask.js';
export { TRACER_VERSION } from './version.js';
export type {
  AmbiguityRule, ColorLayer, ColorTraceOptions, ColorTraceResult, Layering, PaletteEntry, Point, RgbaImage, SvgOptions, TraceOptions, TraceResult, TraceSegment, TraceStats, TracedPath,
} from './types.js';
export {
  BITMAP_TYPES, MAX_BITMAP_FILE_BYTES, MAX_BITMAP_PIXELS, MAX_BITMAP_SIDE, checkBitmapSize, describeTraceFailure, readBitmapSize, sniffBitmapType,
  type BitmapType, type TraceFailureCode,
} from './limits.js';
export { DEFAULT_TRACE_JOB, resolveTraceJob, runTraceJob, tracedOptionsRecord, type TraceJobOptions, type TraceJobPath, type TraceJobResult } from './job.js';

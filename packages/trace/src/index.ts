// @iconforge/trace: clean-room bitmap tracer after Selinger, "Potrace: a polygon-based tracing algorithm" (2003).
// Provenance and process: docs/adr/ADR-030-clean-room-tracer.md.
export { traceBitmap } from './trace.js';
export { toSvg, pathData, formatCoordinate, DEFAULT_QUANTUM } from './svg.js';
export { DEFAULT_TRACE_OPTIONS, resolveTraceOptions, type ResolvedTraceOptions } from './options.js';
export { thresholdImage, upscaleMask, otsuLevel, MAX_TRACE_PIXELS, type BinaryMask } from './mask.js';
export type {
  AmbiguityRule, Point, RgbaImage, SvgOptions, TraceOptions, TraceResult, TraceSegment, TraceStats, TracedPath,
} from './types.js';

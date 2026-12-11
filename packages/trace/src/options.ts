import type { AmbiguityRule, ColorTraceOptions, Layering, TraceOptions } from './types.js';

export interface ResolvedTraceOptions {
  readonly threshold: number | 'otsu';
  readonly invert: boolean;
  readonly upscale: number | 'auto';
  readonly resample: 'smooth' | 'nearest';
  readonly ambiguity: AmbiguityRule;
  readonly minSpeckleArea: number;
  readonly cornerThreshold: number;
  readonly mergeCurves: boolean;
  readonly curveTolerance: number;
}

export const DEFAULT_TRACE_OPTIONS: ResolvedTraceOptions = Object.freeze({
  threshold: 'otsu', invert: false, upscale: 'auto', resample: 'smooth', ambiguity: 'minority', minSpeckleArea: 2,
  cornerThreshold: 1, mergeCurves: true, curveTolerance: 0.2,
});

const RULES: readonly AmbiguityRule[] = ['minority', 'majority', 'foreground', 'background', 'left', 'right'];

function invalid(name: string): TypeError {
  return new TypeError(`trace.option-invalid: ${name}`);
}

/** Fill defaults and reject out-of-range values with a stable `trace.option-invalid: <name>` code. */
export function resolveTraceOptions(options: TraceOptions = {}): ResolvedTraceOptions {
  const merged = { ...DEFAULT_TRACE_OPTIONS, ...stripUndefined(options) };
  const { threshold, invert, upscale, resample, ambiguity, minSpeckleArea, cornerThreshold, mergeCurves, curveTolerance } = merged;
  if (threshold !== 'otsu' && !(Number.isInteger(threshold) && threshold >= 0 && threshold <= 255)) throw invalid('threshold');
  if (typeof invert !== 'boolean') throw invalid('invert');
  if (upscale !== 'auto' && !(Number.isInteger(upscale) && upscale >= 1 && upscale <= 16)) throw invalid('upscale');
  if (resample !== 'smooth' && resample !== 'nearest') throw invalid('resample');
  if (!RULES.includes(ambiguity)) throw invalid('ambiguity');
  if (!Number.isFinite(minSpeckleArea) || minSpeckleArea < 0) throw invalid('minSpeckleArea');
  if (!Number.isFinite(cornerThreshold) || cornerThreshold < 0 || cornerThreshold > 2) throw invalid('cornerThreshold');
  if (typeof mergeCurves !== 'boolean') throw invalid('mergeCurves');
  if (!Number.isFinite(curveTolerance) || curveTolerance < 0 || curveTolerance > 10) throw invalid('curveTolerance');
  return { threshold, invert, upscale, resample, ambiguity, minSpeckleArea, cornerThreshold, mergeCurves, curveTolerance };
}

function stripUndefined(options: TraceOptions): Partial<ResolvedTraceOptions> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(options).sort()) {
    const value = (options as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  return out as Partial<ResolvedTraceOptions>;
}

export interface ResolvedColorOptions extends ResolvedTraceOptions {
  readonly colors: number | 'auto';
  readonly layering: Layering;
  readonly keepBackground: boolean;
  readonly exclude: readonly string[];
}

/** Defaults and validation for `traceColors`; the shared options are checked by `resolveTraceOptions`. */
export function resolveColorOptions(options: ColorTraceOptions = {}): ResolvedColorOptions {
  const { colors = 'auto', layering = 'stacked', keepBackground = false, exclude = [], ...shared } = options;
  if (colors !== 'auto' && !(Number.isInteger(colors) && colors >= 2 && colors <= 8)) throw invalid('colors');
  if (layering !== 'stacked' && layering !== 'cutout') throw invalid('layering');
  if (typeof keepBackground !== 'boolean') throw invalid('keepBackground');
  if (!Array.isArray(exclude) || exclude.length > 8 || exclude.some(item => typeof item !== 'string' || !/^#[0-9a-f]{6}$/.test(item))) throw invalid('exclude');
  return { ...resolveTraceOptions(shared), colors, layering, keepBackground, exclude };
}

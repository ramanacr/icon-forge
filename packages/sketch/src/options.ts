import type { DesignSystemV1, PaintV1 } from '@iconforge/project-model';
import { SHAPE_KINDS, type ResolvedSketchOptions, type SketchOptions, type SketchStyle } from './types.js';

/** The default set style: the project's default 24-unit design system (outline, 1.75 round stroke, roundness 2). */
export const DEFAULT_SKETCH_STYLE: SketchStyle = {
  grid: { width: 24, height: 24 },
  safeArea: { top: 2, right: 2, bottom: 2, left: 2 },
  visualLanguage: 'outline',
  stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 },
  cornerRadius: 2,
  paint: { kind: 'token', token: 'currentColor' },
};

/** The sketch style of a project's design system; the paint is the default paint token unless given. */
export function sketchStyleFromDesignSystem(designSystem: DesignSystemV1, paint?: PaintV1): SketchStyle {
  return {
    grid: { width: designSystem.grid.width, height: designSystem.grid.height },
    safeArea: { ...designSystem.safeArea },
    visualLanguage: designSystem.style,
    stroke: { ...designSystem.stroke },
    cornerRadius: designSystem.cornerRadius,
    paint: paint ?? { kind: 'token', token: designSystem.defaultPaintToken },
  };
}

const positive = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
const unitInterval = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;

/** Fill every default. Unit defaults scale with the grid (grid size / 24); the snap grid step does not (0.5 units). */
export function resolveSketchOptions(options: SketchOptions = {}): ResolvedSketchOptions {
  const given = options.style ?? {};
  const style: SketchStyle = {
    grid: given.grid ? { width: positive(given.grid.width, 24), height: positive(given.grid.height, 24) } : { ...DEFAULT_SKETCH_STYLE.grid },
    safeArea: given.safeArea ? { ...given.safeArea } : given.grid ? defaultSafeArea(Math.min(positive(given.grid.width, 24), positive(given.grid.height, 24)))
      : { ...DEFAULT_SKETCH_STYLE.safeArea },
    visualLanguage: given.visualLanguage ?? DEFAULT_SKETCH_STYLE.visualLanguage,
    stroke: given.stroke ? { ...given.stroke } : { ...DEFAULT_SKETCH_STYLE.stroke },
    cornerRadius: given.cornerRadius !== undefined && Number.isFinite(given.cornerRadius) && given.cornerRadius >= 0 ? given.cornerRadius : DEFAULT_SKETCH_STYLE.cornerRadius,
    paint: given.paint ?? DEFAULT_SKETCH_STYLE.paint,
  };
  const unit = Math.min(style.grid.width, style.grid.height) / 24;
  const smoothing = options.smoothing !== undefined && [0, 1, 2, 3].includes(options.smoothing) ? options.smoothing : 2;
  const snap = options.snap ?? {};
  return {
    style,
    smoothing,
    tolerance: positive(options.tolerance, 0.12 * unit),
    cornerCos: options.cornerCos !== undefined && Number.isFinite(options.cornerCos) ? Math.min(0.99, Math.max(-0.99, options.cornerCos)) : 0.85,
    closeDistance: positive(options.closeDistance, 1.5 * unit),
    closedStrokes: options.closedStrokes ?? (style.visualLanguage === 'filled' ? 'fill' : 'stroke'),
    straighten: {
      enabled: options.straighten?.enabled ?? true,
      threshold: unitInterval(options.straighten?.threshold, 0.5),
      angleSnap: options.straighten?.angleSnap ?? true,
      angleTolerance: unitInterval(options.straighten?.angleTolerance, 0.14),
    },
    shapes: {
      enabled: options.shapes?.enabled ?? true,
      threshold: unitInterval(options.shapes?.threshold, 0.6),
      kinds: options.shapes?.kinds ? SHAPE_KINDS.filter(kind => options.shapes!.kinds!.includes(kind)) : SHAPE_KINDS,
    },
    snap: {
      grid: { enabled: snap.grid?.enabled ?? true, step: positive(snap.grid?.step, 0.5) },
      endpoints: { enabled: snap.endpoints?.enabled ?? true, radius: positive(snap.endpoints?.radius, 1 * unit), points: snap.endpoints?.points ?? [] },
      guides: { enabled: snap.guides?.enabled ?? true, radius: positive(snap.guides?.radius, 0.6 * unit) },
    },
    unit,
  };
}

/** The project's safe-area margin for a grid size: 1 for 16, 2 for 24, 3 for 32 (a twelfth of the grid, at least 1). */
export function defaultSafeArea(size: number): SketchStyle['safeArea'] {
  const margin = Math.max(1, Math.round(size / 12));
  return { top: margin, right: margin, bottom: margin, left: margin };
}

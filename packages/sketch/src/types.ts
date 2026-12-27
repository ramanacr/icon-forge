import type { LineCap, LineJoin, PaintV1, SceneNodeV1 } from '@iconforge/project-model';

/** A point in icon-grid units (the icon's viewBox units, y down). */
export interface Point { x: number; y: number }

/** One raw pointer sample in icon-grid units. `t` is a timestamp in milliseconds; `pressure` (0..1) is accepted and ignored. */
export interface SketchSample { x: number; y: number; t: number; pressure?: number }

export type VisualLanguage = 'outline' | 'filled' | 'duotone' | 'custom';

/** The set's style, as the design system stores it. `sketchStyleFromDesignSystem` builds one from a `DesignSystemV1`. */
export interface SketchStyle {
  grid: { width: number; height: number };
  safeArea: { top: number; right: number; bottom: number; left: number };
  visualLanguage: VisualLanguage;
  stroke: { width: number; cap: LineCap; join: LineJoin; miterLimit: number };
  /** The set's roundness; recognised rounded rectangles snap their corner radius to it. */
  cornerRadius: number;
  paint: PaintV1;
}

/** How a closed stroke is written: as a stroked outline or as a filled shape without a stroke. */
export type ClosedStrokeMode = 'stroke' | 'fill';

export type ShapeKind = 'line' | 'arc' | 'polyline' | 'circle' | 'ellipse' | 'rect' | 'roundedRect' | 'triangle' | 'polygon';
export const SHAPE_KINDS: readonly ShapeKind[] = ['line', 'arc', 'polyline', 'circle', 'ellipse', 'rect', 'roundedRect', 'triangle', 'polygon'];

export interface StraightenOptions {
  enabled: boolean;
  /** Minimum confidence (0..1) to turn the stroke into a line. */
  threshold: number;
  /** Snap a straightened line to horizontal, vertical or 45° when within `angleTolerance`. */
  angleSnap: boolean;
  /** Sine of the largest angle (to the nearest of 0°, 45°, 90°, 135°) that still snaps; default 0.14 (about 8°). */
  angleTolerance: number;
}

export interface ShapeOptions {
  enabled: boolean;
  /** Minimum confidence (0..1) to replace the freehand fit by the recognised primitive. */
  threshold: number;
  /** Kinds that may be recognised. `line` here is the same detector the straighten assist uses. */
  kinds: readonly ShapeKind[];
}

export interface SnapOptions {
  /** Snap free ends and shape geometry to multiples of `step` units. */
  grid: { enabled: boolean; step: number };
  /** Snap free ends to existing stroke ends within `radius` (joins strokes). */
  endpoints: { enabled: boolean; radius: number; points: readonly Point[] };
  /** Snap to keyline and safe-area guides within `radius`. */
  guides: { enabled: boolean; radius: number };
}

/** Everything is optional; `resolveSketchOptions` fills defaults scaled to the grid. */
export interface SketchOptions {
  style?: Partial<SketchStyle>;
  /** 0 none, 1 light, 2 medium (default), 3 strong. */
  smoothing?: 0 | 1 | 2 | 3;
  /** Largest distance (units) between the fitted curve and the smoothed stroke; default 0.12 per 24 units of grid. */
  tolerance?: number;
  /** A turn whose cosine is below this is a corner; default 0.85 (about 32°). */
  cornerCos?: number;
  /** End-to-start distance (units) below which a stroke closes; default 1.5 per 24 units of grid. */
  closeDistance?: number;
  /** Closed strokes as outlines or as filled shapes. Default: `fill` for the filled visual language, else `stroke`. */
  closedStrokes?: ClosedStrokeMode;
  straighten?: Partial<StraightenOptions>;
  shapes?: Partial<ShapeOptions>;
  snap?: { grid?: Partial<SnapOptions['grid']>; endpoints?: Partial<SnapOptions['endpoints']>; guides?: Partial<SnapOptions['guides']> };
}

export interface ResolvedSketchOptions {
  style: SketchStyle;
  smoothing: 0 | 1 | 2 | 3;
  tolerance: number;
  cornerCos: number;
  closeDistance: number;
  closedStrokes: ClosedStrokeMode;
  straighten: StraightenOptions;
  shapes: ShapeOptions;
  snap: SnapOptions;
  /** Grid size divided by 24: the scale of every unit default. */
  unit: number;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type DrawableNode = Extract<SceneNodeV1, { type: 'path' | 'rect' | 'ellipse' | 'line' | 'polyline' }>;
/** Node data ready for `node.add`: the caller adds an `id` (UUID v7). */
export type SketchNode = DistributiveOmit<DrawableNode, 'id'>;

export interface SketchRecognition {
  kind: ShapeKind;
  /** 0..1; 1 is a perfect fit. */
  confidence: number;
  /** Root-mean-square distance (units) from the stroke to the primitive. */
  error: number;
  node: SketchNode;
}

export type SnapTarget = 'grid' | 'endpoint' | 'guide' | 'angle';
export interface SketchSnap {
  /** Which part moved: a free end, a shape's geometry, or a line's direction. */
  at: 'start' | 'end' | 'shape' | 'direction';
  target: SnapTarget;
  /** Guide id, for guide snaps. */
  guide?: string;
  /** Index into `snap.endpoints.points`, for endpoint snaps (the strokes join there). */
  endpoint?: number;
  from: Point;
  to: Point;
}

export interface SketchStats {
  /** Valid input samples after sorting and dropping non-finite ones. */
  samples: number;
  /** Points after dedupe and resampling (and the closing trim). */
  points: number;
  corners: number;
  segments: number;
  /** On-curve nodes of the freehand path. */
  nodes: number;
  /** Largest distance (units) from a resampled input point to the freehand fit. */
  maxDeviation: number;
}

export interface SketchResult {
  /** The node to insert: the recognised primitive when one passed its threshold, else the freehand fit. */
  node: SketchNode;
  /** The freehand fit (a path, or a dot for a tap), always present so the UI can offer "undo snap". */
  freehand: SketchNode;
  recognized: SketchRecognition | null;
  /** Every candidate that was scored, best first (for UI hints and tests). */
  candidates: { kind: ShapeKind; confidence: number; error: number }[];
  closed: boolean;
  /** Snaps applied to `node`. */
  snaps: SketchSnap[];
  /** Snaps applied to `freehand` (its free ends). */
  freehandSnaps: SketchSnap[];
  stats: SketchStats;
}

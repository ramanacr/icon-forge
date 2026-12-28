// @iconforge/sketch: freehand strokes to clean vector strokes in the set's style (Phase 10, D1). Pure, deterministic, no DOM.
// Algorithms and decisions: docs/adr/ADR-037-sketch-strokes.md.
export { fitStroke } from './sketch.js';
export { DEFAULT_SKETCH_STYLE, defaultSafeArea, resolveSketchOptions, sketchStyleFromDesignSystem } from './options.js';
export { keylineGuides, nearestGuide, KEYLINE_PROPORTIONS, type GuideCircle, type GuideDirection, type GuideLine, type GuidePoint, type GuideRect,
  type KeylineGuides } from './guides.js';
export { snapPoint, snapToGrid, snapValue, strokeEndpoints } from './snap.js';
export { mirrorNode, mirrorPoint, symmetryNodes, SYMMETRIES, type Axis, type Symmetry } from './mirror.js';
export { SKETCH_VERSION } from './version.js';
export { SHAPE_KINDS } from './types.js';
export type {
  ClosedStrokeMode, Point, ResolvedSketchOptions, ShapeKind, ShapeOptions, SketchNode, SketchOptions, SketchRecognition, SketchResult, SketchSample,
  SketchSnap, SketchStats, SketchStyle, SnapOptions, SnapTarget, StraightenOptions, VisualLanguage,
} from './types.js';

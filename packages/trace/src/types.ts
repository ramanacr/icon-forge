/** RGBA input, row-major, 4 bytes per pixel, straight (not premultiplied) alpha. */
export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

/**
 * What to do at a vertex where two foreground pixels touch only diagonally (Selinger 2003, section 2.1.2 calls this the
 * "turn policy"). `foreground` keeps diagonal foreground pixels in one outline, `background` separates them, `minority` and
 * `majority` connect the colour that is rarer or more common around the vertex, `left` and `right` always turn that way.
 */
export type AmbiguityRule = 'minority' | 'majority' | 'foreground' | 'background' | 'left' | 'right';

export interface TraceOptions {
  /** Luminance cut-off 0..255 (pixels at or below it are foreground) or `'otsu'` (default) to choose it from the histogram. */
  readonly threshold?: number | 'otsu';
  /** Swap foreground and background after thresholding (trace light shapes on a dark background). */
  readonly invert?: boolean;
  /**
   * Integer upscale factor (1..16) applied before tracing, or `'auto'` (default): 1 when the longest side is above 64 pixels, otherwise
   * the smallest factor that reaches 160 pixels (16 px gives 10, 24 px gives 7, 48 px gives 4). Helps tiny inputs, which the method
   * needs at a larger size.
   */
  readonly upscale?: number | 'auto';
  /**
   * How the upscale is done. `'smooth'` (default) interpolates the anti-aliased luminance with a cubic before thresholding, so tiny
   * icons lose their pixel staircase; `'nearest'` repeats the thresholded pixels (faithful pixel art). Ignored when the factor is 1.
   */
  readonly resample?: 'smooth' | 'nearest';
  /** Diagonal-ambiguity rule. Default `'minority'`. */
  readonly ambiguity?: AmbiguityRule;
  /** Outlines enclosing fewer source pixels than this are dropped with everything inside them. Default 2. */
  readonly minSpeckleArea?: number;
  /** Corner threshold on the smoothing parameter: vertices at or above it stay sharp. 0 gives a polygon. Default 1. */
  readonly cornerThreshold?: number;
  /** Join runs of adjacent curves into single cubics where the error stays within `curveTolerance`. Default true. */
  readonly mergeCurves?: boolean;
  /** Maximum deviation (in traced pixels) allowed when joining curves. Default 0.2. */
  readonly curveTolerance?: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export type TraceSegment =
  | { readonly kind: 'line'; readonly to: Point }
  | { readonly kind: 'cubic'; readonly c1: Point; readonly c2: Point; readonly to: Point };

/** One closed outline. Coordinates are in source pixels, y down, origin at the top-left corner of the image. */
export interface TracedPath {
  /** True for a hole (background inside foreground). Holes run counter-clockwise on screen, outer outlines clockwise. */
  readonly hole: boolean;
  /** Enclosed area in source pixels (always positive). */
  readonly area: number;
  readonly start: Point;
  /** Closed: the last segment ends at `start`, or a closing straight edge back to `start` is implied. */
  readonly segments: readonly TraceSegment[];
}

export interface TraceStats {
  readonly pathCount: number;
  readonly holeCount: number;
  readonly lineCount: number;
  readonly cubicCount: number;
  /** On-curve nodes: one per segment plus one per path whose closing edge is implied. */
  readonly nodeCount: number;
}

export interface TraceResult {
  /** Source image size; the SVG viewBox unless a grid size is requested. */
  readonly width: number;
  readonly height: number;
  /** Luminance threshold actually used (after Otsu, if requested). */
  readonly threshold: number;
  /** Upscale factor actually used (`'auto'` resolved). */
  readonly upscale: number;
  /** Outlines in a stable order: raster order of their top-left pixel. */
  readonly paths: readonly TracedPath[];
  readonly stats: TraceStats;
}

export interface SvgOptions {
  /** Coordinate rounding step; a power of ten from 1 down to 1e-6. Default 0.001 (the project quantum). */
  readonly quantum?: number;
  /** Scale uniformly into a square viewBox of this size (centred), e.g. an icon grid. Default: the image size. */
  readonly gridSize?: 16 | 24 | 32;
}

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

/**
 * How colour layers are stacked. `stacked` (default): each layer covers its own region plus the regions of all layers above it, so layers
 * overlap and no hairline gap can open between two colours. `cutout`: each layer covers exactly its own region, no overlap.
 */
export type Layering = 'stacked' | 'cutout';

/** Options of `traceColors`: the shared tracing options (threshold and invert do not apply to colour) plus the colour settings. */
export interface ColorTraceOptions extends Omit<TraceOptions, 'threshold' | 'invert'> {
  /** Most colours in the result, 2..8 (the background is not counted when it is dropped), or `'auto'` (default): as many as the picture has, up to 8. */
  readonly colors?: number | 'auto';
  /** `'stacked'` (default) or `'cutout'`. */
  readonly layering?: Layering;
  /** Keep the dominant border colour as the bottom layer instead of dropping it. Default false. Transparent pixels are never a colour. */
  readonly keepBackground?: boolean;
  /**
   * Palette colours (`#rrggbb`, as listed in the result's `palette`) to leave out. The palette is fitted first, then these colours are
   * treated as transparent, so the other layers are traced exactly as if the colour had been background; colours not in the palette are ignored.
   */
  readonly exclude?: readonly string[];
}

/** One fitted colour: all of them are listed in the result whether or not they were excluded from the layers. */
export interface PaletteEntry {
  readonly color: string;
  /** Source pixels the colour covers on its own (after speckle removal). */
  readonly area: number;
  /** False when the colour was in `exclude`. */
  readonly included: boolean;
}

/** One colour of a multi-colour trace. */
export interface ColorLayer {
  /** `#rrggbb`, lower case. */
  readonly color: string;
  /** Source pixels the colour covers on its own (after speckle removal), whatever the layering. */
  readonly area: number;
  readonly paths: readonly TracedPath[];
  readonly stats: TraceStats;
}

export interface ColorTraceResult {
  readonly width: number;
  readonly height: number;
  readonly upscale: number;
  readonly layering: Layering;
  /** What was found around the picture: `transparent`, a colour (`color`, `#rrggbb`) or `none`; `dropped` tells whether it was left out. */
  readonly background: { readonly kind: 'none' | 'transparent' | 'color'; readonly color?: string; readonly dropped: boolean };
  /** Every fitted colour, bottom first: largest area at the bottom, ties by hex code. */
  readonly palette: readonly PaletteEntry[];
  /** The traced layers in the same order, without excluded colours and without layers that traced to nothing. */
  readonly layers: readonly ColorLayer[];
  /** Totals over all layers. */
  readonly stats: TraceStats;
}

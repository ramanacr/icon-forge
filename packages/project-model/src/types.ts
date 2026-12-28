/** Persisted v1 document types (schema 1.1). SCHEMAS.md is the normative contract. */
export type UUID = string;
export type Slug = string;
export type Coord = number;
export type RuleCode = string;
export type LineCap = 'butt' | 'round' | 'square';
export type LineJoin = 'miter' | 'round' | 'bevel';
export type Severity = 'off' | 'info' | 'warning' | 'error';
export type MatrixV1 = [number, number, number, number, Coord, Coord];

export interface ProjectV1 {
  schemaVersion: '1.1';
  id: UUID;
  name: string;
  revision: number;
  designSystem: DesignSystemV1;
  tokens: ColorTokenV1[];
  components: ComponentV1[];
  icons: IconV1[];
  exportProfiles: ExportProfileV1[];
  provenance: ProvenanceRecordV1[];
  extensions?: Record<string, unknown>;
}

export interface DesignSystemV1 {
  grid: { width: number; height: number };
  safeArea: { top: number; right: number; bottom: number; left: number };
  style: 'outline' | 'filled' | 'duotone' | 'custom';
  stroke: { width: number; cap: LineCap; join: LineJoin; miterLimit: number };
  cornerRadius: number;
  defaultPaintToken: string;
  naming: { pattern: 'kebab'; reserved: string[] };
  severities: Record<RuleCode, Severity>;
}

export interface ColorTokenV1 {
  name: string;
  light: string;
  dark?: string;
}

export interface IconV1 {
  id: UUID;
  name: Slug;
  aliases: Slug[];
  tags: string[];
  category?: string;
  viewBox: [Coord, Coord, Coord, Coord];
  nodes: SceneNodeV1[];
  variants: VariantV1[];
  accessibility: IconAccessibilityV1;
  font?: { codepoint?: number; glyphName?: string; ligature?: string; advance?: number; lsb?: number };
  /** Schema 1.1: a ready-made motion, exported as CSS (`motion.css`). Raster and font exports stay still. */
  motion?: IconMotionV1;
  /** Schema 1.1: the author marked this icon as finished (Draw screen tiles). Workflow state only: no export reads it. */
  done?: true;
  recipeRef?: UUID;
  provenanceIds: UUID[];
  ruleOverrides?: Partial<Record<RuleCode, Severity>>;
}

/**
 * How an icon is announced. `decorative` is hidden from assistive technology; `informative` is a standalone image named by
 * `label` (the icon name when absent). `interactive` (schema 1.1) sits inside a control that owns the accessible name: the
 * graphic is hidden and `label` is the name the host control should carry, so it is required.
 */
export type IconAccessibilityV1 =
  | { kind: 'decorative' | 'informative'; label?: string }
  | { kind: 'interactive'; label: string };

/**
 * Schema 1.1: one ready-made motion for the whole icon. `spin`, `pulse` and `bounce` move the icon's element; `draw-on`
 * traces its strokes (inline SVG or sprite `use` only). `durationMs` is a whole number from 200 to 10000; `once` plays one time and
 * keeps the last frame.
 */
export interface IconMotionV1 { preset: MotionPresetV1; durationMs: number; repeat: 'infinite' | 'once' }
export type MotionPresetV1 = 'spin' | 'pulse' | 'bounce' | 'draw-on';

export interface NodeBaseV1 {
  id: UUID;
  name?: string;
  transform?: MatrixV1;
  visible: boolean;
  locked: boolean;
  opacity?: number;
  role?: 'primary' | 'secondary';
}

export type PaintV1 = { kind: 'none' } | { kind: 'token'; token: string } | { kind: 'color'; value: string };
export interface StrokeV1 { paint: PaintV1; width: Coord; cap: LineCap; join: LineJoin; miterLimit: number; dash?: Coord[] }
export type SegmentV1 =
  | { k: 'L'; to: [Coord, Coord] }
  | { k: 'Q'; c: [Coord, Coord]; to: [Coord, Coord] }
  | { k: 'C'; c1: [Coord, Coord]; c2: [Coord, Coord]; to: [Coord, Coord] };
export interface SubpathV1 { start: [Coord, Coord]; segments: SegmentV1[]; closed: boolean }
export type PathDataV1 = SubpathV1[];
export type ParamValueV1 = number | string | boolean;

export type SceneNodeV1 = NodeBaseV1 & (
  | { type: 'path'; path: PathDataV1; fill?: PaintV1; fillRule: 'nonzero' | 'evenodd'; stroke?: StrokeV1 }
  | { type: 'group'; children: SceneNodeV1[] }
  | { type: 'rect'; x: Coord; y: Coord; width: Coord; height: Coord; rx: Coord; ry: Coord; fill?: PaintV1; stroke?: StrokeV1 }
  | { type: 'ellipse'; cx: Coord; cy: Coord; rx: Coord; ry: Coord; fill?: PaintV1; stroke?: StrokeV1 }
  | { type: 'line'; x1: Coord; y1: Coord; x2: Coord; y2: Coord; stroke: StrokeV1 }
  | { type: 'polyline'; points: Coord[]; closed: boolean; fill?: PaintV1; stroke?: StrokeV1 }
  | { type: 'instance'; componentId: UUID; arguments: Record<string, ParamValueV1> }
);

export interface VariantV1 {
  id: UUID;
  name: Slug;
  dimensions: { style?: 'outline' | 'filled' | 'duotone'; size?: number; state?: string; [custom: `x-${string}`]: string | number | undefined };
  overrides: VariantOverrideV1[];
  /**
   * Schema 1.1: this variant is the icon's optical-size master for `dimensions.size` pixels (its only dimension). PNG and ICO
   * exports of the icon draw the master nearest each requested pixel size instead of the base, and do not export the master
   * as a separate image. Other exports list it like any variant.
   */
  opticalMaster?: true;
}
export type VariantOverrideV1 =
  | { op: 'hide'; nodeId: UUID }
  | { op: 'replaceNode'; nodeId: UUID; node: SceneNodeV1 }
  | { op: 'setStroke'; nodeId: UUID; stroke: StrokeV1 | null }
  | { op: 'setFill'; nodeId: UUID; fill: PaintV1 | null }
  | { op: 'setTransform'; nodeId: UUID; transform: MatrixV1 };

export interface ComponentV1 {
  id: UUID;
  name: Slug;
  parameters: { name: string; type: 'number' | 'string' | 'boolean'; default: ParamValueV1; min?: number; max?: number }[];
  bindings?: { parameter: string; nodeId: UUID; field: 'stroke.width' | 'rx' | 'ry' | 'visible' }[];
  nodes: SceneNodeV1[];
}

export type ExportProfileV1 =
  | { id: UUID; name: Slug; target: 'svg'; options: { precision: 0 | 1 | 2 | 3; sizeAttrs: boolean; paintMode: 'currentColor' | 'tokens' | 'resolved'; metadata: boolean } }
  | { id: UUID; name: Slug; target: 'sprite'; options: { idPrefix: string; precision: 0 | 1 | 2 | 3 } }
  | { id: UUID; name: Slug; target: 'png'; options: { sizes: number[]; theme: 'light' | 'dark'; padding: number } }
  | { id: UUID; name: Slug; target: 'ico'; options: { sizes: (16 | 24 | 32 | 48 | 64 | 128 | 256)[]; theme: 'light' | 'dark' } }
  | { id: UUID; name: Slug; target: 'font'; options: { family: string; formats: ('otf' | 'ttf' | 'woff2')[]; unitsPerEm: 1000 | 1024 | 2048; puaStart: number; ligatures: boolean; cssPrefix: string; mergeLayers?: boolean } }
  | { id: UUID; name: Slug; target: 'project'; options: Record<string, never> };

export interface ProvenanceRecordV1 {
  id: UUID;
  source?: string;
  author?: string;
  license?: string;
  attribution?: string;
  originalSha256?: string;
  importedAt?: string;
  modified: boolean;
  /**
   * ADR-028: lossy conversions made when the original was imported (for example `import.converted.gradient-to-flat`).
   * Drives the dismissible `rule.import-converted` finding; the original bytes stay in `originals/<sha256>.svg`.
   */
  conversions?: string[];
  /**
   * ADR-030 (T2): the icon was traced from a bitmap. `originalSha256` and `originals/<sha256>.svg` describe the SVG that the
   * tracer produced (the object the import pipeline preserves); this block describes the raster it came from. The raster itself is
   * not stored, only its name, size and hash.
   */
  tracedFrom?: TracedFromV1;
}

export interface TracedFromV1 {
  /** Base name of the picked file, at most 255 characters. */
  fileName: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  /** Size of the source file in bytes. */
  byteSize: number;
  /** SHA-256 (lowercase hex) of the source file's bytes. */
  sha256: string;
  /** Decoded size in pixels. */
  width: number;
  height: number;
  /** `TRACER_VERSION` of `@iconforge/trace` that produced the SVG. */
  tracerVersion: string;
  /** The tracer options as used (resolved from the dialog; `'otsu'` or a level, `'auto'` or a factor). */
  options: TracedOptionsV1;
}

/**
 * The tracer settings as used, by name: `threshold` (a level or `'otsu'`), `invert`, `upscale` (a factor or `'auto'`), `resample`
 * (`'smooth'` or `'nearest'`), `minSpeckleArea`, `cornerThreshold`, `curveTolerance` and `gridSize`. A multi-colour trace (T3) records
 * `mode: 'colors'`, `colors` (`'auto'` or 2 to 8, as asked), `layering` (`'stacked'` or `'cutout'`), `keepBackground` and `palette` (the
 * `#rrggbb` colours of the layers actually traced, bottom first, comma separated) instead of `threshold` and `invert`. Kept as a plain record so the
 * schema (and the validators bundled into several workers) stay small; `@iconforge/trace` owns the meaning of each key.
 */
export type TracedOptionsV1 = Record<string, string | number | boolean>;

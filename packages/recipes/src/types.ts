/**
 * Icon Recipe v1 (specs/ICON_RECIPE.md, ADR-007). Declarative data only: no string is ever evaluated as code. The only
 * strings with meaning are `$parameter` references, paint names and component argument values, each matched by a fixed
 * pattern. Numbers may be bounded expressions built from a closed set of operators. The generated JSON Schema
 * (`recipe.schema.json`) and validator come from these types (`schema:check`).
 */

/**
 * Reference to a declared parameter.
 * @pattern ^\$[a-z][a-zA-Z0-9]{0,31}$
 */
export type RecipeParamRef = string;

/**
 * Recipe node id: unique within the recipe, stable across edits (scene node ids derive from it).
 * @pattern ^[a-z][a-z0-9-]{0,47}$
 */
export type RecipeNodeId = string;

/**
 * Parameter name.
 * @pattern ^[a-z][a-zA-Z0-9]{0,31}$
 */
export type RecipeParamName = string;

/**
 * @minimum -4096
 * @maximum 4096
 */
export type RecipeLiteral = number;

/** A number: literal, parameter reference, bounded expression, or an anchor on an earlier node's bounds. */
export type RecipeNumber = RecipeLiteral | RecipeParamRef | RecipeExpression | RecipeAnchor;

/** Closed operator set; nesting depth is bounded by the evaluator (8). */
export interface RecipeExpression {
  op: 'add' | 'sub' | 'mul' | 'div' | 'min' | 'max';
  args: [RecipeNumber, RecipeNumber];
}

/** Relative placement: a measurement of an earlier node's untransformed bounds, plus an optional offset. */
export interface RecipeAnchor {
  anchor: RecipeNodeId;
  at: 'left' | 'right' | 'top' | 'bottom' | 'centerX' | 'centerY' | 'width' | 'height';
  offset?: RecipeNumber;
}

export type RecipeBoolean = boolean | RecipeParamRef;

export type RecipeParameterV1 =
  | RecipeLiteral
  | boolean
  | { type: 'number'; default: RecipeLiteral; min?: RecipeLiteral; max?: RecipeLiteral }
  | { type: 'boolean'; default: boolean };

/**
 * `none`, `currentColor`, a design token name, or `#rrggbb[aa]`.
 * @pattern ^(?:none|#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?|[a-zA-Z][a-zA-Z0-9.-]{0,63})$
 */
export type RecipePaintName = string;

export interface RecipePaintV1 {
  stroke?: RecipePaintName;
  fill?: RecipePaintName;
  strokeWidth?: RecipeNumber;
  lineCap?: 'butt' | 'round' | 'square';
  lineJoin?: 'miter' | 'round' | 'bevel';
  miterLimit?: RecipeNumber;
}

export interface RecipeNodeBaseV1 {
  id: RecipeNodeId;
  visible?: RecipeBoolean;
  role?: 'primary' | 'secondary';
  /** Degrees, about the centre of the node's untransformed bounds. */
  rotate?: RecipeNumber;
  paint?: RecipePaintV1;
}

/**
 * UUID of a project component.
 * @pattern ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$
 */
export type RecipeComponentId = string;

/** @pattern ^[\s\S]{0,256}$ */
export type RecipeArgumentString = string;

export type RecipeNodeV1 = RecipeNodeBaseV1 & (
  | { type: 'rect'; x: RecipeNumber; y: RecipeNumber; width: RecipeNumber; height: RecipeNumber; radius?: RecipeNumber }
  | { type: 'document'; x: RecipeNumber; y: RecipeNumber; width: RecipeNumber; height: RecipeNumber; radius?: RecipeNumber; fold?: RecipeNumber }
  | { type: 'circle'; cx: RecipeNumber; cy: RecipeNumber; r: RecipeNumber }
  | { type: 'ellipse'; cx: RecipeNumber; cy: RecipeNumber; rx: RecipeNumber; ry: RecipeNumber }
  | { type: 'line'; x1: RecipeNumber; y1: RecipeNumber; x2: RecipeNumber; y2: RecipeNumber }
  | {
    type: 'polyline';
    /**
     * @minItems 4
     * @maxItems 256
     */
    points: RecipeNumber[];
    closed: boolean;
  }
  | { type: 'regularPolygon'; cx: RecipeNumber; cy: RecipeNumber; r: RecipeNumber; sides: RecipeNumber; rotation?: RecipeNumber }
  | { type: 'arc'; cx: RecipeNumber; cy: RecipeNumber; r: RecipeNumber; start: RecipeNumber; end: RecipeNumber }
  | { type: 'medicalCross'; cx: RecipeNumber; cy: RecipeNumber; size: RecipeNumber; thickness?: RecipeNumber }
  | { type: 'component'; componentId: RecipeComponentId; x?: RecipeNumber; y?: RecipeNumber;
    arguments?: Record<RecipeParamName, RecipeLiteral | boolean | RecipeArgumentString> }
);

export interface IconRecipeV1 {
  version: 1;
  canvas: {
    /**
     * @minimum 1
     * @maximum 4096
     */
    width: number;
    /**
     * @minimum 1
     * @maximum 4096
     */
    height: number;
  };
  style: 'outline' | 'filled' | 'duotone';
  parameters?: Record<RecipeParamName, RecipeParameterV1>;
  /**
   * @minItems 1
   * @maxItems 256
   */
  nodes: RecipeNodeV1[];
  paint?: RecipePaintV1;
}

import type { PathDataV1 } from '@iconforge/project-model';
export { iconGeometryBounds, nodeGeometryBounds, type Bounds } from './bounds.js';
export { booleanOperand, fillPath, strokePathOf, transformPath } from './operand.js';
export { gridGuides, snapPointToGrid, type GridGuides, type GridSnap } from './grid.js';

export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude';
export interface GeometryDiagnostic { code: 'boolean.invalid-input' | 'boolean.unsupported-geometry'; severity: 'error' }
export interface BooleanResult { path: PathDataV1 | null; diagnostics: GeometryDiagnostic[] }
export type FillRule = 'nonzero' | 'evenodd';
/** Operand fill rules (default nonzero). Output is non-overlapping and renders identically under either rule. */
export interface BooleanOptions { leftFillRule?: FillRule | undefined; rightFillRule?: FillRule | undefined }
export interface IGeometryEngine { boolean(left: PathDataV1, right: PathDataV1, op: BooleanOp, options?: BooleanOptions): BooleanResult }

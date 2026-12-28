// The smooth drawing tools' engine (ADR-037, D4), a separate entry so the curvature fit and the smooth brush load with the tools'
// lazy chunk and not with the Draw screen.
export { curvatureNode, curvatureSubpath, type CurvaturePoint } from './curvature.js';
export { relaxPath, type RelaxOptions } from './relax.js';

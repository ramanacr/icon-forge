import { dAcos, dSinCos, dSinCosDegrees, DPI } from '@iconforge/project-model';

const TAU = 2 * DPI;

function unitVectorAngle(ux: number, uy: number, vx: number, vy: number): number {
  const sign = ux * vy - uy * vx < 0 ? -1 : 1;
  return sign * dAcos(ux * vx + uy * vy);
}

/**
 * SVG endpoint arc → cubic Béziers (SVG 2 §B.2.4/F.6), engine-deterministic: same algorithm as svgpath's
 * a2c but with `@iconforge/project-model` deterministic trigonometry, and the final point pinned to the
 * exact arc endpoint. Returns null for a degenerate arc (same endpoints or a zero radius → straight line).
 */
export function arcToCubics(x1: number, y1: number, x2: number, y2: number, largeArc: number, sweep: number,
  rxIn: number, ryIn: number, phiDegrees: number): [number, number, number, number, number, number][] | null {
  const [sinPhi, cosPhi] = dSinCosDegrees(phiDegrees);
  const x1p = cosPhi * (x1 - x2) / 2 + sinPhi * (y1 - y2) / 2;
  const y1p = -sinPhi * (x1 - x2) / 2 + cosPhi * (y1 - y2) / 2;
  if ((x1p === 0 && y1p === 0) || rxIn === 0 || ryIn === 0) return null;
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
  const rxSq = rx * rx;
  const rySq = ry * ry;
  let radicant = rxSq * rySq - rxSq * y1p * y1p - rySq * x1p * x1p;
  if (radicant < 0) radicant = 0;
  radicant /= rxSq * y1p * y1p + rySq * x1p * x1p;
  radicant = Math.sqrt(radicant) * (largeArc === sweep ? -1 : 1);
  const cxp = radicant * rx / ry * y1p;
  const cyp = radicant * -ry / rx * x1p;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const v1x = (x1p - cxp) / rx;
  const v1y = (y1p - cyp) / ry;
  const v2x = (-x1p - cxp) / rx;
  const v2y = (-y1p - cyp) / ry;
  let theta = unitVectorAngle(1, 0, v1x, v1y);
  let delta = unitVectorAngle(v1x, v1y, v2x, v2y);
  if (sweep === 0 && delta > 0) delta -= TAU;
  if (sweep === 1 && delta < 0) delta += TAU;
  const segments = Math.max(Math.ceil(Math.abs(delta) / (TAU / 4)), 1);
  delta /= segments;
  const [sinQuarter, cosQuarter] = dSinCos(delta / 4);
  const alpha = 4 / 3 * (sinQuarter / cosQuarter);
  const map = (x: number, y: number): [number, number] => {
    const sx = x * rx;
    const sy = y * ry;
    return [cosPhi * sx - sinPhi * sy + cx, sinPhi * sx + cosPhi * sy + cy];
  };
  const curves: [number, number, number, number, number, number][] = [];
  for (let index = 0; index < segments; index++) {
    const [sinA, cosA] = dSinCos(theta);
    const [sinB, cosB] = dSinCos(theta + delta);
    const c1 = map(cosA - sinA * alpha, sinA + cosA * alpha);
    const c2 = map(cosB + sinB * alpha, sinB - cosB * alpha);
    const end = index === segments - 1 ? [x2, y2] : map(cosB, sinB);
    curves.push([c1[0], c1[1], c2[0], c2[1], end[0]!, end[1]!]);
    theta += delta;
  }
  return curves;
}

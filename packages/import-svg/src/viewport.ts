import { nodeGeometryBounds, type Bounds } from '@iconforge/geometry';
import type { MatrixV1, ProjectV1, SceneNodeV1 } from '@iconforge/project-model';

export const IDENTITY: MatrixV1 = [1, 0, 0, 1, 0, 0];

export function multiply(a: MatrixV1, b: MatrixV1): MatrixV1 {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
}

/** SVG viewBox-to-viewport mapping (SVG 2 §8.2, `preserveAspectRatio` default `xMidYMid meet`). */
export function viewBoxMatrix(viewBox: readonly number[], x: number, y: number, width: number, height: number,
  preserveAspectRatio = 'xMidYMid meet'): MatrixV1 {
  const [vx, vy, vw, vh] = viewBox as [number, number, number, number];
  const [align = 'xMidYMid', mode = 'meet'] = preserveAspectRatio.trim().split(/\s+/);
  let sx = width / vw;
  let sy = height / vh;
  let ax = 0;
  let ay = 0;
  if (align !== 'none') {
    sx = sy = mode === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
    const factor = (part: string): number => part === 'Min' ? 0 : part === 'Mid' ? 0.5 : 1;
    ax = factor(align.slice(1, 4));
    ay = factor(align.slice(5, 8));
  }
  return [sx, 0, 0, sy, x - vx * sx + ax * (width - vw * sx), y - vy * sy + ay * (height - vh * sy)];
}

// Imported nodes never contain component instances, so bounds never read the project.
const NO_PROJECT = {} as ProjectV1;

/** Conservative painted extent: geometry bounds plus the largest possible stroke outset. */
export function paintedExtent(node: SceneNodeV1, outer: MatrixV1 = IDENTITY): Bounds | null {
  const matrix = node.transform ? multiply(outer, node.transform) : outer;
  if (node.type === 'group') {
    return node.children.reduce<Bounds | null>((bounds, child) => {
      const next = paintedExtent(child, matrix);
      return !bounds ? next : !next ? bounds : { minX: Math.min(bounds.minX, next.minX), minY: Math.min(bounds.minY, next.minY),
        maxX: Math.max(bounds.maxX, next.maxX), maxY: Math.max(bounds.maxY, next.maxY) };
    }, null);
  }
  const bounds = nodeGeometryBounds(NO_PROJECT, { ...node, transform: matrix } as SceneNodeV1);
  const stroke = 'stroke' in node ? node.stroke : undefined;
  if (!bounds || !stroke || stroke.paint.kind === 'none') return bounds;
  const factor = Math.max(1, stroke.cap === 'square' ? Math.SQRT2 : 1, stroke.join === 'miter' ? stroke.miterLimit : 1);
  const scale = Math.sqrt(matrix[0] ** 2 + matrix[1] ** 2 + matrix[2] ** 2 + matrix[3] ** 2);
  const pad = stroke.width / 2 * factor * scale;
  return { minX: bounds.minX - pad, minY: bounds.minY - pad, maxX: bounds.maxX + pad, maxY: bounds.maxY + pad };
}

import type { SceneNodeV1 } from '@iconforge/project-model';

/**
 * Beginner control capability matrix (PRD §5, UX "Capability-aware controls").
 * A control that cannot apply to the selection is disabled with a one-line reason and is never
 * applied approximately. This module is the single source of those decisions for the UI.
 */
export interface ControlState { enabled: boolean; reason: string }
export interface BeginnerCapabilities {
  weight: ControlState; roundness: ControlState; size: ControlState;
  align: ControlState; colour: ControlState; style: ControlState;
  /**
   * How Weight and Roundness apply: to the stroke width and the rectangle radius, or, on a closed filled shape with no
   * stroke, by thickening (offsetting) its outline and rounding its corners (`node.reshapeFill`).
   */
  weightMode: 'stroke' | 'fill'; roundnessMode: 'radius' | 'fill';
}

const ok: ControlState = { enabled: true, reason: '' };
const no = (reason: string): ControlState => ({ enabled: false, reason });

/** Outline and filled are different geometry, so Beginner never offers a conversion between them (I-12). */
export const STYLE_CONVERSION_REASON =
  'Outline and filled shapes are not convertible. Add a new shape in the style you want instead.';

/**
 * A closed shape whose only paint is its fill, mirroring `booleanOperand` from `@iconforge/geometry` (not imported here,
 * because this module is in the initial bundle and the geometry package is not).
 */
function closedFill(node: SceneNodeV1): boolean {
  if (node.type !== 'rect' && node.type !== 'ellipse' && node.type !== 'path' && node.type !== 'polyline') return false;
  if (node.stroke && node.stroke.paint.kind !== 'none') return false;
  if (node.type === 'polyline') return node.closed && node.points.length >= 6;
  if (node.type === 'path') return node.path.length > 0 && node.path.every(subpath => subpath.closed && subpath.segments.length > 0);
  return true;
}

function hasStroke(node: SceneNodeV1): boolean {
  return 'stroke' in node && node.stroke !== undefined && node.stroke !== null;
}

export function beginnerCapabilities(node: SceneNodeV1 | null, selectionCount: number,
  canLayout: boolean): BeginnerCapabilities {
  const align = canLayout ? ok : no('Select two or more unlocked shapes to align or distribute them.');
  const style = no(STYLE_CONVERSION_REASON);
  if (!node) {
    const reason = selectionCount > 1 ? 'Select a single shape to use this control.' : 'Select a shape to use this control.';
    return { weight: no(reason), roundness: no(reason), size: no(reason), align, colour: no(reason), style,
      weightMode: 'stroke', roundnessMode: 'radius' };
  }
  if (node.locked) {
    const reason = 'This layer is locked. Unlock it to edit.';
    return { weight: no(reason), roundness: no(reason), size: no(reason), align, colour: no(reason), style,
      weightMode: 'stroke', roundnessMode: 'radius' };
  }
  const stroked = hasStroke(node);
  // A closed shape whose only paint is its fill (the Boolean operand test) is thickened and rounded as a filled region.
  const filled = closedFill(node);
  let weight: ControlState;
  let roundness: ControlState;
  let colour: ControlState = ok;
  let roundnessMode: BeginnerCapabilities['roundnessMode'] = 'radius';
  switch (node.type) {
    case 'rect':
      weight = ok;
      roundness = ok;
      break;
    case 'ellipse':
      weight = ok;
      roundness = no('Ellipses are already round.');
      break;
    case 'polyline':
    case 'path':
      weight = stroked || filled ? ok : no('Open filled paths cannot be thickened. Close the path first.');
      if (filled) { roundness = ok; roundnessMode = 'fill'; }
      else if (stroked) roundness = no('Caps and joins follow the set style; per-shape caps and joins are not available yet.');
      else roundness = no('Open filled paths cannot be rounded. Close the path first.');
      break;
    case 'line':
      weight = ok;
      roundness = no('Caps and joins follow the set style; per-shape caps and joins are not available yet.');
      colour = no('Line colour follows the set colour token; stroke colour editing is not available yet.');
      break;
    default: {
      const reason = 'Select a shape inside this group or component to use this control.';
      weight = no(reason); roundness = no(reason); colour = no(reason);
    }
  }
  return { weight, roundness, size: ok, align, colour, style, weightMode: filled ? 'fill' : 'stroke', roundnessMode };
}

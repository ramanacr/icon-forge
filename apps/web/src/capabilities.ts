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
}

const ok: ControlState = { enabled: true, reason: '' };
const no = (reason: string): ControlState => ({ enabled: false, reason });

/** Outline and filled are different geometry, so Beginner never offers a conversion between them (I-12). */
export const STYLE_CONVERSION_REASON =
  'Outline and filled shapes are not convertible. Add a new shape in the style you want instead.';

function hasStroke(node: SceneNodeV1): boolean {
  return 'stroke' in node && node.stroke !== undefined && node.stroke !== null;
}

export function beginnerCapabilities(node: SceneNodeV1 | null, selectionCount: number,
  canLayout: boolean): BeginnerCapabilities {
  const align = canLayout ? ok : no('Select two or more unlocked shapes to align or distribute them.');
  const style = no(STYLE_CONVERSION_REASON);
  if (!node) {
    const reason = selectionCount > 1 ? 'Select a single shape to use this control.' : 'Select a shape to use this control.';
    return { weight: no(reason), roundness: no(reason), size: no(reason), align, colour: no(reason), style };
  }
  if (node.locked) {
    const reason = 'This layer is locked. Unlock it to edit.';
    return { weight: no(reason), roundness: no(reason), size: no(reason), align, colour: no(reason), style };
  }
  const stroked = hasStroke(node);
  let weight: ControlState;
  let roundness: ControlState;
  let colour: ControlState = ok;
  switch (node.type) {
    case 'rect':
      weight = stroked ? ok : no('Filled shape has no stroke to adjust. Add an outlined shape, or use Expert › Offset (post-V1).');
      roundness = ok;
      break;
    case 'ellipse':
      weight = stroked ? ok : no('Filled shape has no stroke to adjust. Add an outlined shape, or use Expert › Offset (post-V1).');
      roundness = no('Ellipses are already round.');
      break;
    case 'polyline':
      weight = stroked ? ok : no('Filled shape has no stroke to adjust. Add an outlined shape, or use Expert › Offset (post-V1).');
      roundness = no('Caps and joins follow the set style; per-shape caps and joins are not available yet.');
      break;
    case 'line':
      weight = ok;
      roundness = no('Caps and joins follow the set style; per-shape caps and joins are not available yet.');
      colour = no('Line colour follows the set colour token; stroke colour editing is not available yet.');
      break;
    case 'path':
      weight = stroked ? ok : no('Filled shape — use Expert › Offset (post-V1).');
      roundness = stroked
        ? no('Caps and joins follow the set style; per-shape caps and joins are not available yet.')
        : no('Filled shape — corner rounding (fillet) is post-V1.');
      break;
    default: {
      const reason = 'Select a shape inside this group or component to use this control.';
      weight = no(reason); roundness = no(reason); colour = no(reason);
    }
  }
  return { weight, roundness, size: ok, align, colour, style };
}

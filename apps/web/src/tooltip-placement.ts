/** Where the shared tooltip goes: centred above its control, below it when there is no room above, kept inside the viewport. */
export interface Box { left: number; top: number; width: number; height: number }

export const TOOLTIP_GAP = 8;
export const TOOLTIP_MARGIN = 8;

export function placeTooltip(anchor: Box, tooltip: { width: number; height: number }, viewport: { width: number; height: number }): { left: number; top: number; side: 'top' | 'bottom' } {
  const centred = anchor.left + anchor.width / 2 - tooltip.width / 2;
  const left = Math.max(TOOLTIP_MARGIN, Math.min(centred, viewport.width - tooltip.width - TOOLTIP_MARGIN));
  const above = anchor.top - TOOLTIP_GAP - tooltip.height;
  if (above >= TOOLTIP_MARGIN) return { left, top: above, side: 'top' };
  const below = anchor.top + anchor.height + TOOLTIP_GAP;
  return { left, top: Math.min(below, Math.max(TOOLTIP_MARGIN, viewport.height - tooltip.height - TOOLTIP_MARGIN)), side: 'bottom' };
}

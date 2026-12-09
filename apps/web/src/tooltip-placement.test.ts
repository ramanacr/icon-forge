import { describe, expect, it } from 'vitest';
import { placeTooltip } from './tooltip-placement.js';

const viewport = { width: 800, height: 600 };
const tip = { width: 100, height: 30 };

describe('placeTooltip', () => {
  it('centres the tooltip above the control with an 8 px gap', () => {
    expect(placeTooltip({ left: 300, top: 200, width: 40, height: 40 }, tip, viewport)).toEqual({ left: 270, top: 162, side: 'top' });
  });
  it('flips below when there is no room above', () => {
    expect(placeTooltip({ left: 300, top: 20, width: 40, height: 40 }, tip, viewport)).toEqual({ left: 270, top: 68, side: 'bottom' });
  });
  it('keeps the tooltip inside the viewport horizontally', () => {
    expect(placeTooltip({ left: 0, top: 200, width: 20, height: 20 }, tip, viewport).left).toBe(8);
    expect(placeTooltip({ left: 790, top: 200, width: 10, height: 20 }, tip, viewport).left).toBe(692);
  });
  it('stays on screen when the control is at the very bottom of a short viewport', () => {
    const placed = placeTooltip({ left: 10, top: 5, width: 20, height: 580 }, tip, viewport);
    expect(placed.top).toBeLessThanOrEqual(600 - 30 - 8);
  });
});

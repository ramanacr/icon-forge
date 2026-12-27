import { describe, expect, it } from 'vitest';
import { keylineGuides, nearestGuide } from './guides.js';

describe('keyline guides', () => {
  const size = (grid: number) => {
    const g = keylineGuides(grid);
    const rect = (id: string) => g.rects.find(r => r.id === id)!;
    return { safe: [g.safeArea.x, g.safeArea.width], circle: g.circles[0]!.r * 2, square: rect('keyline-square').width,
      portrait: [rect('keyline-portrait').width, rect('keyline-portrait').height], landscape: [rect('keyline-landscape').width, rect('keyline-landscape').height] };
  };

  it('uses our proportions on the three grid presets', () => {
    expect(size(16)).toEqual({ safe: [1, 14], circle: 14, square: 12, portrait: [10, 14], landscape: [14, 10] });
    expect(size(24)).toEqual({ safe: [2, 20], circle: 20, square: 18, portrait: [16, 20], landscape: [20, 16] });
    expect(size(32)).toEqual({ safe: [3, 26], circle: 26, square: 22, portrait: [20, 26], landscape: [26, 20] });
  });

  it('centres the shapes, lands their edges on whole units and lists centre lines and diagonals', () => {
    const g = keylineGuides(24, undefined, 2);
    expect(g.centre).toEqual({ x: 12, y: 12 });
    for (const r of g.rects) for (const v of [r.x, r.y, r.width, r.height]) expect(Number.isInteger(v)).toBe(true);
    expect(g.rects[1]!.rx).toBe(2);
    expect(g.lines.map(l => l.id)).toEqual(['centre-vertical', 'centre-horizontal', 'diagonal-down', 'diagonal-up']);
  });

  it('follows a custom safe area and a non-square grid', () => {
    const g = keylineGuides({ width: 32, height: 24 }, { top: 2, right: 4, bottom: 2, left: 4 });
    expect(g.safeArea).toMatchObject({ x: 4, y: 2, width: 24, height: 20 });
    expect(g.circles[0]).toMatchObject({ cx: 16, cy: 12, r: 10 });
  });

  it('prefers a guide point, then the nearest line or circle, within the radius', () => {
    const g = keylineGuides(24);
    expect(nearestGuide({ x: 12.3, y: 11.8 }, g, 0.6)).toMatchObject({ id: 'centre', direction: 'point' });
    expect(nearestGuide({ x: 12.2, y: 8 }, g, 0.6)).toMatchObject({ id: 'centre-vertical', point: { x: 12, y: 8 }, direction: 'vertical' });
    expect(nearestGuide({ x: 19.5, y: 5.4 }, g, 0.6, true)).toMatchObject({ id: 'keyline-circle', direction: 'other' });
    expect(nearestGuide({ x: 19.5, y: 5.4 }, g, 0.6, false)).toMatchObject({ id: 'keyline-portrait', point: { x: 20, y: 5.4 }, direction: 'vertical' });
    expect(nearestGuide({ x: 9, y: 7 }, g, 0.6)).toBeNull();
  });
});

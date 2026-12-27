import { describe, expect, it } from 'vitest';
import { keylineGuides } from './guides.js';
import { resolveSketchOptions } from './options.js';
import { snapPoint, snapValue, strokeEndpoints } from './snap.js';

describe('endpoint snapping', () => {
  const guides = keylineGuides(24);

  it('rounds to the grid step', () => {
    expect([snapValue(3.26, 0.5), snapValue(3.24, 0.5), snapValue(-0.2, 0.5), snapValue(7.4, 1)]).toEqual([3.5, 3, 0, 7]);
  });

  it('an existing stroke end within the radius wins over guides and the grid', () => {
    const options = resolveSketchOptions({ snap: { endpoints: { points: [{ x: 7.13, y: 9.71 }, { x: 7.6, y: 9.9 }] } } });
    const { point, snap } = snapPoint({ x: 7.4, y: 9.4 }, 'start', options, guides);
    expect(point).toEqual({ x: 7.13, y: 9.71 });
    expect(snap).toMatchObject({ target: 'endpoint', endpoint: 0 });
  });

  it('a guide wins only when it is nearer than the nearest grid point', () => {
    const options = resolveSketchOptions();
    // On the keyline circle (r 10 about 12,12) but between grid points.
    expect(snapPoint({ x: 19.5, y: 5.4 }, 'end', options, guides)).toMatchObject({ snap: { target: 'guide', guide: 'keyline-circle' } });
    expect(snapPoint({ x: 6.95, y: 9.02 }, 'end', options, guides)).toMatchObject({ point: { x: 7, y: 9 }, snap: { target: 'grid' } });
    // On a diagonal guide: the x is rounded to the grid and y follows the guide.
    expect(snapPoint({ x: 6.62, y: 6.48 }, 'end', options, guides)).toMatchObject({ point: { x: 6.5, y: 6.5 }, snap: { target: 'guide', guide: 'diagonal-down' } });
  });

  it('a shape vertex never joins stroke ends or snaps to the keyline circle', () => {
    const options = resolveSketchOptions({ snap: { endpoints: { points: [{ x: 19.4, y: 5.3 }] } } });
    expect(snapPoint({ x: 19.5, y: 5.4 }, 'shape', options, guides, 'vertex')).toMatchObject({ point: { x: 19.5, y: 5.5 }, snap: { target: 'grid' } });
  });

  it('does nothing with every snap off', () => {
    const options = resolveSketchOptions({ snap: { grid: { enabled: false }, guides: { enabled: false }, endpoints: { enabled: false } } });
    expect(snapPoint({ x: 1.23, y: 4.56 }, 'start', options, guides)).toEqual({ point: { x: 1.23, y: 4.56 }, snap: null });
  });

  it('lists the free ends of open paths, lines and open polylines', () => {
    const stroke = { paint: { kind: 'none' as const }, width: 1, cap: 'round' as const, join: 'round' as const, miterLimit: 4 };
    expect(strokeEndpoints([
      { type: 'line', visible: true, locked: false, x1: 1, y1: 2, x2: 3, y2: 4, stroke },
      { type: 'polyline', visible: true, locked: false, points: [0, 0, 5, 5, 9, 1], closed: false, stroke },
      { type: 'polyline', visible: true, locked: false, points: [0, 0, 5, 5, 9, 1], closed: true, stroke },
      { type: 'path', visible: true, locked: false, fillRule: 'nonzero', path: [{ start: [2, 2], closed: false, segments: [{ k: 'L', to: [6, 2] }] }] },
      { type: 'ellipse', visible: true, locked: false, cx: 1, cy: 1, rx: 1, ry: 1 },
    ])).toEqual([{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 0, y: 0 }, { x: 9, y: 1 }, { x: 2, y: 2 }, { x: 6, y: 2 }]);
  });
});

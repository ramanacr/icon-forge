import { describe, expect, it } from 'vitest';
import type { SceneNodeV1 } from '@iconforge/project-model';
import { composeTransform, decomposeTransform, evaluateNumber, fieldOps, inspectorGroups } from './expert-inspector.js';

const rect: SceneNodeV1 = { id: 'r', type: 'rect', visible: true, locked: false, x: 2, y: 2, width: 10, height: 8, rx: 3, ry: 3 };

describe('expert inspector', () => {
  it('evaluates safe arithmetic only', () => {
    expect(evaluateNumber('2 + 3 * (4 - 1)')).toBe(11);
    expect(evaluateNumber('-1.5')).toBe(-1.5);
    expect(evaluateNumber('12/4')).toBe(3);
    for (const bad of ['', 'alert(1)', '1/0', '2 +', '(1', '1e999']) expect(evaluateNumber(bad)).toBeNull();
  });

  it('round-trips rotation and scale and flags skew', () => {
    const matrix = composeTransform({ tx: 1, ty: 2, rotation: 90, scaleX: 2, scaleY: 1 });
    expect(matrix).toEqual([0, 2, -1, 0, 1, 2]);
    expect(decomposeTransform(matrix)).toMatchObject({ tx: 1, ty: 2, rotation: 90, scaleX: 2, scaleY: 1, skewed: false });
    expect(decomposeTransform([1, 0, 0.5, 1, 0, 0]).skewed).toBe(true);
  });

  it('builds exact typed ops for geometry, transform and stroke', () => {
    expect(inspectorGroups(rect).map(group => group.title)).toEqual(['Transform', 'Geometry', 'Paint and stroke']);
    expect(fieldOps(rect, 'width', 12)).toEqual([{ op: 'setGeometry', geometry: { type: 'rect', x: 2, y: 2, width: 12, height: 8 } }]);
    expect(fieldOps(rect, 'height', 4)).toEqual([{ op: 'setGeometry', geometry: { type: 'rect', x: 2, y: 2, width: 10, height: 4 } },
      { op: 'setCornerRadius', radius: 2 }]);
    expect(fieldOps(rect, 'tx', 3)).toEqual([{ op: 'setTransform', transform: [1, 0, 0, 1, 3, 0] }]);
    expect(fieldOps({ ...rect, transform: [1, 0, 0, 1, 3, 0] }, 'tx', 0)).toEqual([{ op: 'setTransform', transform: null }]);
    expect(fieldOps(rect, 'opacity', 0.5)).toEqual([{ op: 'setOpacity', opacity: 0.5 }]);
    expect(() => fieldOps(rect, 'radius', 9)).toThrow('Corner radius');
    expect(() => fieldOps({ ...rect, transform: [1, 0, 0.5, 1, 0, 0] }, 'rotation', 10)).toThrow('skewed');
    expect(() => fieldOps(rect, 'strokeWidth', 2)).toThrow('no stroke');
  });
});

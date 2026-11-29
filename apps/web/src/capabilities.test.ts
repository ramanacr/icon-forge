import { describe, expect, it } from 'vitest';
import type { SceneNodeV1 } from '@iconforge/project-model';
import { beginnerCapabilities, STYLE_CONVERSION_REASON } from './capabilities.js';

const paint = { kind: 'token', token: 'currentColor' } as const;
const stroke = { paint, width: 1.75, cap: 'round', join: 'round', miterLimit: 4 } as unknown as NonNullable<Extract<SceneNodeV1, { type: 'line' }>['stroke']>;
const base = { id: '0198e09b-a810-7000-8000-000000000001', visible: true, locked: false };
const rectFilled = { ...base, type: 'rect', x: 0, y: 0, width: 4, height: 4, rx: 0, ry: 0, fill: paint } as SceneNodeV1;
const rectStroked = { ...rectFilled, fill: { kind: 'none' }, stroke } as SceneNodeV1;
const pathFilled = { ...base, type: 'path', d: 'M0 0L1 1Z', fill: paint } as unknown as SceneNodeV1;
const line = { ...base, type: 'line', x1: 0, y1: 0, x2: 1, y2: 1, stroke } as SceneNodeV1;

describe('beginner capability matrix', () => {
  it('never offers outline/filled conversion for any selection', () => {
    for (const node of [null, rectFilled, rectStroked, pathFilled, line]) {
      const state = beginnerCapabilities(node, node ? 1 : 0, false).style;
      expect(state).toEqual({ enabled: false, reason: STYLE_CONVERSION_REASON });
    }
  });
  it('requires a selection and gives one-line reasons', () => {
    const none = beginnerCapabilities(null, 0, false);
    for (const key of ['weight', 'roundness', 'size', 'colour'] as const) {
      expect(none[key].enabled).toBe(false);
      expect(none[key].reason).not.toContain('\n');
    }
  });
  it('enables weight for strokes and disables it for filled shapes per the matrix', () => {
    expect(beginnerCapabilities(rectStroked, 1, false).weight.enabled).toBe(true);
    expect(beginnerCapabilities(line, 1, false).weight.enabled).toBe(true);
    expect(beginnerCapabilities(rectFilled, 1, false).weight.enabled).toBe(false);
    expect(beginnerCapabilities(pathFilled, 1, false).weight.reason).toBe('Filled shape — use Expert › Offset (post-V1).');
    expect(beginnerCapabilities(pathFilled, 1, false).roundness.enabled).toBe(false);
  });
  it('allows roundness only for rectangles and size/colour for unlocked shapes', () => {
    expect(beginnerCapabilities(rectFilled, 1, false).roundness.enabled).toBe(true);
    expect(beginnerCapabilities(rectFilled, 1, false).size.enabled).toBe(true);
    expect(beginnerCapabilities(rectFilled, 1, false).colour.enabled).toBe(true);
    expect(beginnerCapabilities(line, 1, false).roundness.enabled).toBe(false);
    expect(beginnerCapabilities({ ...rectFilled, locked: true } as SceneNodeV1, 1, false).size.enabled).toBe(false);
  });
  it('reports align state from the multi-selection check', () => {
    expect(beginnerCapabilities(null, 2, true).align.enabled).toBe(true);
    expect(beginnerCapabilities(rectFilled, 1, false).align.enabled).toBe(false);
  });
});

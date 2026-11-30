import { describe, expect, it } from 'vitest';
import type { IconV1, SceneNodeV1 } from '@iconforge/project-model';
import { nodeIdList, reconcileNodes, sourceOffset, sourceUnavailableReason } from './svg-source.js';

const rect = (id: string, extra: Partial<SceneNodeV1> = {}): SceneNodeV1 =>
  ({ id, type: 'rect', visible: true, locked: false, x: 0, y: 0, width: 1, height: 1, rx: 0, ry: 0, ...extra }) as SceneNodeV1;
const icon = (nodes: SceneNodeV1[], variants: IconV1['variants'] = []): IconV1 => ({ id: 'i', name: 'n', aliases: [], tags: [],
  viewBox: [0, 0, 24, 24], nodes, variants, accessibility: { kind: 'decorative' }, provenanceIds: [] });

describe('SVG source helpers', () => {
  it('refuses icons the text cannot represent', () => {
    expect(sourceUnavailableReason(icon([rect('a')]))).toBeNull();
    expect(sourceUnavailableReason(icon([rect('a', { visible: false })]))).toContain('hidden');
    expect(sourceUnavailableReason(icon([{ id: 'g', type: 'group', visible: true, locked: false, children: [rect('b', { visible: false })] }]))).toContain('hidden');
    expect(sourceUnavailableReason(icon([{ id: 'c', type: 'instance', visible: true, locked: false, componentId: 'x', arguments: {} }]))).toContain('components');
    expect(sourceUnavailableReason(icon([rect('a')], [{ id: 'v', name: 'v', dimensions: {}, overrides: [] }]))).toContain('variants');
  });

  it('keeps names, locks and roles of hinted nodes, including inside groups', () => {
    const previous = [{ id: 'g', type: 'group', visible: true, locked: true, name: 'Body', children: [rect('a', { name: 'Box', role: 'primary' })] } as SceneNodeV1];
    const next = [{ id: 'g', type: 'group', visible: true, locked: false, children: [rect('a'), rect('new')] } as SceneNodeV1];
    const merged = reconcileNodes(previous, next);
    expect(merged[0]).toMatchObject({ locked: true, name: 'Body' });
    expect(nodeIdList(merged)).toEqual(['g', 'a', 'new']);
    expect((merged[0] as { children: SceneNodeV1[] }).children[0]).toMatchObject({ name: 'Box', role: 'primary' });
    expect((merged[0] as { children: SceneNodeV1[] }).children[1]).toMatchObject({ locked: false });
  });

  it('maps line and column to a text offset', () => {
    expect(sourceOffset('ab\ncde\nf', 2, 3)).toBe(5);
    expect(sourceOffset('ab\ncde\nf', 9, 1)).toBe(8);
  });
});

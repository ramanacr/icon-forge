import { describe, expect, it } from 'vitest';
import type { IconV1, PathDataV1, ProjectV1, SceneNodeV1 } from '@iconforge/project-model';
import { applyProjectCommand, type ProjectCommand } from './project.js';
import { assertCommandEnvelope } from './validation.js';

const uid = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const envelope = { commandVersion: '1.0' as const, commandId: uid(2), projectId: uid(1),
  issuedAt: '2026-11-30T00:00:00Z', actor: { kind: 'user' as const } };
const ink = { kind: 'color' as const, value: '#112233' };
const stroke = { paint: ink, width: 2, cap: 'round' as const, join: 'round' as const, miterLimit: 4 };
const nodes: SceneNodeV1[] = [
  { id: uid(10), type: 'rect', visible: true, locked: false, x: 2, y: 2, width: 10, height: 10, rx: 0, ry: 0, fill: ink },
  { id: uid(11), type: 'ellipse', visible: true, locked: false, cx: 12, cy: 12, rx: 5, ry: 5, fill: ink },
  { id: uid(12), type: 'line', visible: true, locked: false, x1: 2, y1: 2, x2: 20, y2: 2, stroke },
  { id: uid(13), type: 'path', visible: true, locked: false, fillRule: 'nonzero', stroke, fill: ink, path: [{ start: [4, 4],
    segments: [{ k: 'L', to: [20, 4] }, { k: 'L', to: [20, 20] }], closed: false }] },
  { id: uid(14), type: 'rect', visible: true, locked: false, x: 1, y: 1, width: 4, height: 4, rx: 0, ry: 0, fill: ink, stroke },
  { id: uid(15), type: 'line', visible: true, locked: false, x1: 2, y1: 8, x2: 20, y2: 8, stroke: { ...stroke, dash: [2, 2] } },
];
const icon: IconV1 = { id: uid(4), name: 'ops', aliases: [], tags: [], viewBox: [0, 0, 24, 24], nodes,
  variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] };
const square: PathDataV1 = [{ start: [2, 2], closed: true, segments: [{ k: 'L', to: [12, 2] }, { k: 'L', to: [12, 12] }, { k: 'L', to: [2, 12] }] }];

function project(): ProjectV1 {
  const created = applyProjectCommand(null, { ...envelope, type: 'project.create', payload: { id: uid(1), name: 'P' } });
  return applyProjectCommand(created.project, { ...envelope, type: 'icon.add', payload: { icon } }).project;
}
const run = (state: ProjectV1, command: Record<string, unknown>) =>
  applyProjectCommand(state, { ...envelope, ...command } as ProjectCommand);
const boolean = (nodeIds: string[], result: unknown = square): Record<string, unknown> => ({ type: 'node.boolean', payload: { iconId: icon.id, nodeIds,
  op: 'union', resultId: uid(90), result } });

describe('node.boolean', () => {
  it('replaces the operands with one path at the back-most position and inverts exactly', () => {
    const start = project();
    const command = { ...envelope, ...boolean([uid(11), uid(10)]) } as unknown as ProjectCommand;
    expect(assertCommandEnvelope(command)).toBe(command);
    const done = applyProjectCommand(start, command);
    const after = done.project.icons[0]!.nodes;
    expect(after.map(node => node.id)).toEqual([uid(90), uid(12), uid(13), uid(14), uid(15)]);
    expect(after[0]).toMatchObject({ type: 'path', fill: ink, fillRule: 'nonzero' });
    expect(done.result.patchSummary).toEqual({ added: 1, updated: 0, removed: 2, iconsAffected: [icon.id] });
    expect(done.inversePatches.length).toBe(done.patches.length);
  });

  it('rejects open, stroked, non-shape and single operands with the stable diagnostic', () => {
    const start = project();
    for (const ids of [[uid(10), uid(12)], [uid(10), uid(13)], [uid(10), uid(14)]]) {
      expect(() => run(start, boolean(ids))).toThrow('boolean.invalid-input');
    }
    expect(() => run(start, boolean([uid(10)]))).toThrow('node.boolean.invalid-targets');
    expect(() => run(start, boolean([uid(10), uid(11)], []))).toThrow('boolean.unsupported-geometry');
    expect(() => run(start, boolean([uid(10), uid(11)], [{ ...square[0], closed: false }]))).toThrow('boolean.unsupported-geometry');
    expect(() => run(start, boolean([uid(10), uid(11)], [{ start: [1.0004, 1], closed: true, segments: [{ k: 'L', to: [2, 2] }] }]))).toThrow();
  });
});

describe('node.outlineStroke', () => {
  const outline = (nodeIds: string[], resultIds: string[], results: unknown[] = nodeIds.map(() => square)): Record<string, unknown> =>
    ({ type: 'node.outlineStroke', payload: { iconId: icon.id, nodeIds, resultIds, results } });

  it('replaces a stroke-only node and keeps the fill as its own layer otherwise', () => {
    const start = project();
    const done = run(start, outline([uid(12), uid(13)], [uid(91), uid(92)]));
    const after = done.project.icons[0]!.nodes;
    expect(after.map(node => node.id)).toEqual([uid(10), uid(11), uid(91), uid(13), uid(92), uid(14), uid(15)]);
    expect(after[2]).toMatchObject({ type: 'path', fill: ink });
    expect(after[3]).not.toHaveProperty('stroke');
    expect(after[3]).toMatchObject({ fill: ink });
    expect(done.inversePatches.length).toBe(done.patches.length);
  });

  it('rejects dashed, unstroked and invalid targets atomically', () => {
    const start = project();
    expect(() => run(start, outline([uid(15)], [uid(91)]))).toThrow('node.outlineStroke.dash-unsupported');
    expect(() => run(start, outline([uid(10)], [uid(91)]))).toThrow('node.outlineStroke.no-stroke');
    expect(() => run(start, outline([uid(12), uid(10)], [uid(91), uid(92)]))).toThrow('node.outlineStroke.no-stroke');
    expect(() => run(start, outline([uid(12)], [uid(91)], []))).toThrow('node.outlineStroke.invalid-targets');
    expect(() => run(start, outline([uid(12)], [uid(91)], [[]]))).toThrow('node.outlineStroke.result-invalid');
  });
});

describe('node.reshapeFill', () => {
  const reshape = (nodeIds: string[], op: unknown = { kind: 'offset', distance: 1, join: 'miter' },
    results: unknown[] = nodeIds.map(() => square)): Record<string, unknown> =>
    ({ type: 'node.reshapeFill', payload: { iconId: icon.id, nodeIds, op, results } });

  it('replaces filled shapes in place with the same id and layer position, and the inverse restores them', () => {
    const start = project();
    const command = { ...envelope, ...reshape([uid(10), uid(11)], { kind: 'round', radius: 1 }) } as unknown as ProjectCommand;
    expect(assertCommandEnvelope(command)).toBe(command);
    const done = applyProjectCommand(start, command);
    const after = done.project.icons[0]!.nodes;
    expect(after.map(node => node.id)).toEqual(start.icons[0]!.nodes.map(node => node.id));
    expect(after[0]).toEqual({ id: uid(10), type: 'path', visible: true, locked: false, path: square, fillRule: 'nonzero', fill: ink });
    expect(after[1]).toMatchObject({ id: uid(11), type: 'path', fill: ink });
    expect(done.result.patchSummary).toEqual({ added: 0, updated: 2, removed: 0, iconsAffected: [icon.id] });
    expect(done.inversePatches).toEqual(done.patches.map(patch => patch.op === 'replace'
      ? { op: 'replace', path: patch.path, before: patch.after, after: patch.before } : patch).reverse());
  });

  it('rejects stroked, open, invalid ops and invalid results atomically', () => {
    const start = project();
    expect(() => run(start, reshape([uid(14)]))).toThrow('node.reshapeFill.invalid-input');
    expect(() => run(start, reshape([uid(12)]))).toThrow('node.reshapeFill.invalid-input');
    expect(() => run(start, reshape([uid(10), uid(13)]))).toThrow('node.reshapeFill.invalid-input');
    for (const op of [{ kind: 'offset', distance: 0, join: 'miter' }, { kind: 'offset', distance: 2000, join: 'miter' },
      { kind: 'round', radius: -1 }, { kind: 'round', radius: 0 }]) {
      expect(() => run(start, reshape([uid(10)], op))).toThrow('node.reshapeFill.invalid-op');
    }
    expect(() => run(start, reshape([uid(10)], undefined, []))).toThrow('node.reshapeFill.invalid-targets');
    expect(() => run(start, reshape([uid(10), uid(10)]))).toThrow('node.reshapeFill.invalid-targets');
    expect(() => run(start, reshape([uid(10)], undefined, [[{ ...square[0], closed: false }]]))).toThrow('node.reshapeFill.result-invalid');
    const command = { ...envelope, ...reshape([uid(10)], { kind: 'offset', distance: 1, join: 'square' }) };
    expect(() => assertCommandEnvelope(command)).toThrow();
  });
});

describe('source.replaceIcon', () => {
  const replace = (patch: Record<string, unknown>): Record<string, unknown> => ({ type: 'source.replaceIcon', payload: { iconId: icon.id,
    source: '<svg/>', idHints: [uid(10)], viewBox: [0, 0, 24, 24], nodes: [nodes[0]], ...patch } });

  it('replaces nodes and viewBox in one command and inverts to the original icon', () => {
    const start = project();
    const rect = { ...nodes[0]!, x: 3 } as SceneNodeV1;
    const done = run(start, replace({ viewBox: [0, 0, 32, 32], nodes: [rect, { ...nodes[1]!, id: uid(95) }] }));
    expect(done.project.icons[0]!.viewBox).toEqual([0, 0, 32, 32]);
    expect(done.project.icons[0]!.nodes.map(node => node.id)).toEqual([uid(10), uid(95)]);
    expect(done.result.patchSummary.removed).toBe(nodes.length);
  });

  it('requires every kept id to be a declared hint and every hint to exist on both sides', () => {
    const start = project();
    expect(() => run(start, replace({ idHints: [] }))).toThrow('source.replaceIcon.hint-mismatch');
    expect(() => run(start, replace({ idHints: [uid(10), uid(77)] }))).toThrow('source.replaceIcon.hint-mismatch');
    expect(() => run(start, replace({ nodes: [{ ...nodes[0]!, id: uid(96) }] }))).toThrow('source.replaceIcon.hint-mismatch');
    expect(() => run(start, replace({ source: 'x'.repeat(256 * 1024 + 1) }))).toThrow('source.replaceIcon.source-invalid');
  });
});

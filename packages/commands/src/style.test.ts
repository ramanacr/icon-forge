import { describe, expect, it } from 'vitest';
import type { IconV1, ProjectV1, SceneNodeV1 } from '@iconforge/project-model';
import { evaluateIconRules } from '@iconforge/rules';
import { applyProjectCommand, type ProjectCommand } from './project.js';
import { assertCommandEnvelope } from './validation.js';

const uuid = (n: number): string => `0198e09b-a810-7000-8000-${n.toString(16).padStart(12, '0')}`;
const base = { commandVersion: '1.0' as const, projectId: uuid(1), issuedAt: '2026-10-02T00:00:00Z',
  actor: { kind: 'user' as const } };
const cmd = (n: number, rest: Record<string, unknown>): ProjectCommand =>
  ({ ...base, commandId: uuid(900 + n), ...rest }) as ProjectCommand;
const token = { kind: 'token' as const, token: 'currentColor' };
const stroke = (width: number) => ({ paint: { kind: 'color' as const, value: '#112233' }, width,
  cap: 'butt' as const, join: 'miter' as const, miterLimit: 8 });
const rect = (n: number, extra: Partial<SceneNodeV1> = {}): SceneNodeV1 => ({ id: uuid(n), type: 'rect', visible: true,
  locked: false, x: 4, y: 4, width: 10, height: 10, rx: 1, ry: 1, fill: { kind: 'color', value: '#ff0000' },
  stroke: stroke(3), ...extra } as SceneNodeV1);
const icon = (n: number, name: string, nodes: SceneNodeV1[]): IconV1 => ({ id: uuid(n), name, aliases: [], tags: [],
  viewBox: [0, 0, 24, 24], nodes, variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] });

function setup(icons: IconV1[]): ProjectV1 {
  let project = applyProjectCommand(null, cmd(0, { type: 'project.create', payload: { id: uuid(1), name: 'Set' } })).project;
  icons.forEach((item, index) => {
    project = applyProjectCommand(project, cmd(index + 1, { type: 'icon.add', payload: { icon: item } })).project;
  });
  return project;
}

describe('set.applyStyle breadth', () => {
  it('combines stroke, corner and paint policy into one reversible, atomic replacement per node', () => {
    const project = setup([icon(10, 'one', [rect(11)]), icon(20, 'two', [rect(21, { fill: token } as never)])]);
    const command = cmd(50, { type: 'set.applyStyle', payload: { iconIds: [uuid(10), uuid(20)],
      changes: [{ op: 'setStrokePolicy' }, { op: 'setCornerPolicy' }, { op: 'setPaintPolicy' }] } });
    expect(assertCommandEnvelope(command)).toBe(command);
    const result = applyProjectCommand(project, command);
    expect(result.patches).toHaveLength(2);
    const [after] = result.project.icons[0]!.nodes as Extract<SceneNodeV1, { type: 'rect' }>[];
    expect(after).toMatchObject({ rx: 2, ry: 2, fill: token,
      stroke: { paint: token, width: 1.75, cap: 'round', join: 'round', miterLimit: 4 } });
    // Every rule the batch addresses now passes.
    const fixed = ['rule.stroke-width-mismatch', 'rule.corner-radius-mismatch', 'rule.default-paint-token'];
    for (const item of result.project.icons) {
      expect(evaluateIconRules(result.project, item).map(r => r.diagnostic.code).filter(code => fixed.includes(code))).toEqual([]);
    }
    let reverted = result.project;
    for (const patch of result.inversePatches) {
      if (patch.op !== 'replace') throw new Error('unexpected patch');
      const [, iconIndex, , nodeIndex] = patch.path;
      reverted = { ...reverted, icons: reverted.icons.map((item, index) => index === Number(iconIndex)
        ? { ...item, nodes: item.nodes.map((node, at) => at === Number(nodeIndex) ? patch.after as SceneNodeV1 : node) } : item) };
    }
    expect(reverted.icons).toEqual(project.icons);
  });

  it('clamps corner radius to the shape, spares secondary layers and leaves compliant nodes untouched', () => {
    const project = setup([icon(10, 'one', [rect(11, { width: 2, height: 2, rx: 0.5, ry: 0.5 }), rect(14, { rx: 0, ry: 0 }), rect(12, { role: 'secondary' }),
      rect(13, { rx: 2, ry: 2, fill: token, stroke: { ...stroke(1.75), paint: token, cap: 'round', join: 'round', miterLimit: 4 } } as never)])]);
    const result = applyProjectCommand(project, cmd(50, { type: 'set.applyStyle', payload: { iconIds: [uuid(10)],
      changes: [{ op: 'setCornerPolicy' }, { op: 'setPaintPolicy' }] } }));
    const nodes = result.project.icons[0]!.nodes as Extract<SceneNodeV1, { type: 'rect' }>[];
    expect(nodes[0]).toMatchObject({ rx: 1, ry: 1, fill: token });
    expect(nodes[1]).toMatchObject({ rx: 0, ry: 0, fill: token });
    expect(nodes[2]).toMatchObject({ rx: 2, fill: { kind: 'color', value: '#ff0000' } });
    expect(nodes[3]).toMatchObject({ rx: 2 });
    expect(result.patches.map(patch => patch.path.at(-1))).toEqual(['0', '1', '2']);
  });

  it('rejects the whole batch for a locked mismatch, duplicate or unknown operations and empty targets', () => {
    const project = setup([icon(10, 'one', [rect(11)]), icon(20, 'two', [rect(21, { locked: true })])]);
    const run = (iconIds: string[], changes: unknown[]) => () => applyProjectCommand(project,
      cmd(50, { type: 'set.applyStyle', payload: { iconIds, changes } }));
    expect(run([uuid(10), uuid(20)], [{ op: 'setCornerPolicy' }])).toThrow('set.applyStyle.locked');
    expect(run([uuid(10)], [{ op: 'setCornerPolicy' }, { op: 'setCornerPolicy' }])).toThrow('set.applyStyle.invalid-targets');
    expect(run([uuid(10)], [{ op: 'setNothing' }])).toThrow('set.applyStyle.invalid-targets');
    expect(run([uuid(10)], [])).toThrow('set.applyStyle.invalid-targets');
    expect(() => run([uuid(10)], [{ op: 'setCornerPolicy' }])()).not.toThrow();
  });
});

describe('rule.applyFix breadth', () => {
  const fixCommand = (project: ProjectV1, pick: (code: string) => boolean) => {
    const found = evaluateIconRules(project, project.icons[0]!).find(item => pick(item.diagnostic.code))!;
    const fix = { ...base, commandId: uuid(960), expectedRevision: project.revision, dryRun: true, ...found.fix! };
    return cmd(961, { type: 'rule.applyFix', payload: { diagnostic: { ...found.diagnostic, fix } } });
  };

  it('applies safe-area translate/scale and corner radius fixes through the typed proposal', () => {
    const project = setup([icon(10, 'one', [rect(11, { x: -4, y: 3, width: 30, height: 8, rx: 2, ry: 2 })])]);
    const safe = applyProjectCommand(project, fixCommand(project, code => code === 'rule.safe-area'));
    expect(evaluateIconRules(safe.project, safe.project.icons[0]!).filter(r => r.diagnostic.code === 'rule.safe-area')).toEqual([]);
    const sloppy = setup([icon(10, 'one', [rect(11)])]);
    const radius = applyProjectCommand(sloppy, fixCommand(sloppy, code => code === 'rule.corner-radius-mismatch'));
    expect(radius.project.icons[0]!.nodes[0]).toMatchObject({ rx: 2, ry: 2 });
    const stale = fixCommand(sloppy, code => code === 'rule.corner-radius-mismatch');
    expect(() => applyProjectCommand(radius.project, stale)).toThrow('rule.fix.stale-or-unsupported');
  });

  it('renames a reserved icon through a rule fix and rejects unknown severity codes', () => {
    let project = setup([icon(10, 'close', [])]);
    project = applyProjectCommand(project, cmd(70, { type: 'project.updateDesignSystem', payload: { patch: {
      naming: { pattern: 'kebab', reserved: ['close'] }, severities: { 'rule.naming-pattern': 'error' } } } })).project;
    const renamed = applyProjectCommand(project, fixCommand(project, code => code === 'rule.naming-pattern'));
    expect(renamed.project.icons[0]!.name).toBe('close-icon');
    expect(() => applyProjectCommand(project, cmd(71, { type: 'project.updateDesignSystem',
      payload: { patch: { severities: { 'rule.unknown': 'error' } } } }))).toThrow('rule.code.unknown');
  });
});

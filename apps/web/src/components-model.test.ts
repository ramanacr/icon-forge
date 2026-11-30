import { describe, expect, it } from 'vitest';
import { applyProjectCommand } from '@iconforge/commands';
import { assertProject, type ComponentV1, type IconV1, type ProjectV1, type SceneNodeV1 } from '@iconforge/project-model';
import { addBinding, addParameter, assertComponentRenders, bindableNodes, cloneWithFreshIds, freeFields, overridesForEdit, parseArgument,
  removeBinding, removeParameter, slugName, unboundParameters, variantScene } from './components-model.js';

let counter = 0x100;
const id = (): string => `0198e09b-a810-7000-8000-${(counter++).toString(16).padStart(12, '0')}`;
const stroke = { paint: { kind: 'token' as const, token: 'currentColor' }, width: 2, cap: 'round' as const, join: 'round' as const, miterLimit: 4 };
const rect = (extra: Partial<SceneNodeV1> = {}): SceneNodeV1 =>
  ({ id: id(), type: 'rect', visible: true, locked: false, x: 2, y: 2, width: 10, height: 8, rx: 0, ry: 0, stroke, ...extra }) as SceneNodeV1;
const component = (): ComponentV1 => ({ id: id(), name: 'badge', parameters: [], bindings: [], nodes: [rect(), { id: id(), type: 'group', visible: true, locked: false,
  children: [{ id: id(), type: 'ellipse', visible: true, locked: false, cx: 5, cy: 5, rx: 2, ry: 2 }] }] });

function base(): { project: ProjectV1; icon: IconV1 } {
  const envelope = { commandVersion: '1.0' as const, commandId: id(), projectId: id(), issuedAt: '2026-11-30T00:00:00Z', actor: { kind: 'user' as const } };
  const created = applyProjectCommand(null, { ...envelope, type: 'project.create', payload: { id: envelope.projectId, name: 'P' } });
  const icon: IconV1 = { id: id(), name: 'one', aliases: [], tags: [], viewBox: [0, 0, 24, 24], nodes: [rect(), rect({ visible: false })],
    variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] };
  const project = applyProjectCommand(created.project, { ...envelope, type: 'icon.add', payload: { icon } }).project;
  return { project, icon: project.icons[0]! };
}

describe('component editing helpers', () => {
  it('normalizes names and arguments', () => {
    expect(slugName(' Badge Shape ')).toBe('badge-shape');
    expect(() => slugName('!!')).toThrow('letters, numbers and hyphens');
    const param = { name: 'w', type: 'number' as const, default: 2, min: 1, max: 4 };
    expect(parseArgument(param, '3.0004')).toBe(3);
    expect(() => parseArgument(param, '5')).toThrow('at most 4');
    expect(() => parseArgument(param, '')).toThrow('enter a number');
    expect(parseArgument({ name: 'v', type: 'boolean', default: true }, true)).toBe(true);
  });

  it('only offers fields the target supports and binds each field once', () => {
    const c = component();
    const [target, group, child] = bindableNodes(c);
    expect(freeFields(c, target!.id, target!.node, 'number')).toEqual(['stroke.width', 'rx', 'ry']);
    expect(freeFields(c, child!.id, child!.node, 'number')).toEqual(['rx', 'ry']);
    expect(freeFields(c, group!.id, group!.node, 'number')).toEqual([]);
    expect(freeFields(c, group!.id, group!.node, 'boolean')).toEqual(['visible']);
    const withParam = addParameter(c, { name: 'weight', type: 'number', default: 2 }, { nodeId: target!.id, field: 'stroke.width' });
    expect(unboundParameters(withParam)).toEqual([]);
    expect(() => addParameter(withParam, { name: 'weight', type: 'number', default: 1 }, { nodeId: target!.id, field: 'rx' })).toThrow('already exists');
    expect(() => addParameter(withParam, { name: 'other', type: 'number', default: 1 }, { nodeId: target!.id, field: 'stroke.width' })).toThrow('cannot take');
    expect(() => addBinding(withParam, { parameter: 'weight', nodeId: group!.id, field: 'rx' })).toThrow('cannot take');
    const two = addBinding(withParam, { parameter: 'weight', nodeId: child!.id, field: 'rx' });
    expect(removeBinding(two, two.bindings![1]!).bindings).toHaveLength(1);
    expect(() => removeBinding(withParam, withParam.bindings![0]!)).toThrow('at least one binding');
    expect(removeParameter(two, 'weight')).toMatchObject({ parameters: [], bindings: [] });
  });

  it('clones with fresh ids and refuses edits that would break an instance', () => {
    const c = component();
    const copy = cloneWithFreshIds(c.nodes, id);
    expect(JSON.stringify(copy).includes(c.nodes[0]!.id)).toBe(false);
    const { project } = base();
    const bound = addParameter(c, { name: 'radius', type: 'number', default: 1, min: 0 }, { nodeId: c.nodes[0]!.id, field: 'rx' });
    const inUse = assertProject({ ...project, components: [bound], icons: [{ ...project.icons[0]!, nodes: [{ id: id(), type: 'instance', componentId: bound.id,
      visible: true, locked: false, arguments: {} }] }] } as ProjectV1);
    expect(() => assertComponentRenders(inUse, bound)).not.toThrow();
    expect(() => assertComponentRenders(inUse, { ...bound, parameters: [{ ...bound.parameters[0]!, default: 20 }] })).toThrow('invalid-geometry');
  });
});

describe('variant geometry overrides', () => {
  it('folds each edit into one replaceNode with fresh ids and restores ids for display', () => {
    const { project, icon } = base();
    const target = icon.nodes[0]!;
    const widened = { ...target, width: 14 } as SceneNodeV1;
    const overrides = overridesForEdit(icon, [], target.id, widened, id);
    expect(overrides).toHaveLength(1);
    expect(overrides[0]).toMatchObject({ op: 'replaceNode', nodeId: target.id, node: { width: 14 } });
    expect((overrides[0] as { node: SceneNodeV1 }).node.id).not.toBe(target.id);
    const variant = { id: id(), name: 'wide', dimensions: {}, overrides };
    const withVariant: IconV1 = { ...icon, variants: [variant] };
    assertProject({ ...project, icons: [withVariant] } as ProjectV1);
    const scene = variantScene(withVariant, variant.id);
    expect(scene[0]).toMatchObject({ id: target.id, width: 14 });
    expect(scene[1]).toEqual(icon.nodes[1]);
    // A second edit replaces the first override; restoring the base geometry removes it.
    const again = overridesForEdit(withVariant, overrides, target.id, { ...target, width: 12 } as SceneNodeV1, id);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ node: { width: 12 } });
    expect(overridesForEdit(withVariant, again, target.id, structuredClone(target), id)).toEqual([]);
    expect(variantScene(withVariant, null)).toEqual(icon.nodes);
  });
});

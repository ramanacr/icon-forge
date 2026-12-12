import { describe, expect, it } from 'vitest';
import type { ComponentV1, IconV1 } from '@iconforge/project-model';
import { compileSvgProfile } from '@iconforge/compiler-core';
import { ProjectDispatcher } from './dispatcher.js';
import { QUERY_TYPES, runQuery } from './queries.js';
import './command-schemas.js';

const pid = '0198e09b-a810-7000-8000-000000000001';
let counter = 0x500;
const nextId = (): string => `0198e09b-a810-7000-8000-${(counter++).toString(16).padStart(12, '0')}`;
const env = () => ({ commandVersion: '1.0' as const, commandId: nextId(), projectId: pid,
  issuedAt: '2026-11-29T00:00:00Z', actor: { kind: 'user' as const } });

function fixture() {
  const dispatcher = new ProjectDispatcher();
  dispatcher.dispatch({ ...env(), type: 'project.create', payload: { id: pid, name: 'Medical' } });
  const wide: IconV1 = { id: nextId(), name: 'pulse', aliases: ['heartbeat'], tags: ['health'], viewBox: [0, 0, 24, 24], variants: [],
    accessibility: { kind: 'decorative' }, provenanceIds: [], nodes: [{ id: nextId(), type: 'group', visible: true, locked: false,
      children: [{ id: nextId(), type: 'line', visible: true, locked: false, x1: 4, y1: 12, x2: 20, y2: 12,
        stroke: { paint: { kind: 'token', token: 'currentColor' }, width: 3, cap: 'round', join: 'round', miterLimit: 4 } }] }] };
  const plain: IconV1 = { ...structuredClone(wide), id: nextId(), name: 'plus', aliases: [], tags: [], nodes: [] };
  dispatcher.dispatch({ ...env(), type: 'icon.add', payload: { icon: wide } });
  dispatcher.dispatch({ ...env(), type: 'icon.add', payload: { icon: plain } });
  dispatcher.dispatch({ ...env(), type: 'exportProfile.upsert', payload: { profile: { id: nextId(), name: 'web-svg', target: 'svg',
    options: { precision: 3, sizeAttrs: true, paintMode: 'currentColor', metadata: false } } } });
  dispatcher.dispatch({ ...env(), type: 'exportProfile.upsert', payload: { profile: { id: nextId(), name: 'app-png', target: 'png',
    options: { sizes: [32], theme: 'light', padding: 0 } } } });
  return { dispatcher, project: dispatcher.project!, wide, plain };
}

describe('query layer (SC §7 Queries)', () => {
  it('summarizes and lists without changing revision or journal', () => {
    const { dispatcher, project, wide } = fixture();
    const before = { revision: dispatcher.revision, journal: dispatcher.journalLength };
    expect(runQuery(project, { type: 'project.summary' })).toMatchObject({ id: pid, name: 'Medical', revision: 5,
      counts: { icons: 2, exportProfiles: 2, components: 0 } });
    expect(runQuery(project, { type: 'icon.list' }).map(item => [item.name, item.nodeCount])).toEqual([['pulse', 2], ['plus', 0]]);
    expect(runQuery(project, { type: 'icon.list', params: { tag: 'health' } }).map(item => item.id)).toEqual([wide.id]);
    expect(runQuery(project, { type: 'icon.list', params: { nameContains: 'PL' } }).map(item => item.name)).toEqual(['plus']);
    expect(runQuery(project, { type: 'icon.get', params: { iconId: wide.id } })).toEqual(wide);
    expect(() => runQuery(project, { type: 'icon.get', params: { iconId: nextId() } })).toThrow('icon.not-found');
    expect(runQuery(project, { type: 'exportProfile.list' }).map(item => item.name)).toEqual(['web-svg', 'app-png']);
    expect({ revision: dispatcher.revision, journal: dispatcher.journalLength }).toEqual(before);
  });

  it('validates rules with stable codes and dry-runnable fix envelopes that the dispatcher accepts', () => {
    const { dispatcher, project, wide } = fixture();
    expect(runQuery(project, { type: 'rule.validate' }).every(diagnostic => diagnostic.fix === undefined)).toBe(true);
    const diagnostics = runQuery(project, { type: 'rule.validate', params: { iconIds: [wide.id] } },
      { newId: nextId, issuedAt: '2026-11-29T00:00:00Z', actor: { kind: 'mcp' } });
    const width = diagnostics.find(diagnostic => diagnostic.code === 'rule.stroke-width-mismatch')!;
    expect(width).toMatchObject({ severity: 'warning', location: { iconId: wide.id }, fix: { dryRun: true, expectedRevision: 5 } });
    expect(dispatcher.dispatch(width.fix!).status).toBe('dry-run');
    expect(() => runQuery(project, { type: 'rule.validate', params: { iconIds: [nextId()] } })).toThrow('icon.not-found');
  });

  it('compile.run delegates to compiler-core and reports unsupported targets as diagnostics', () => {
    const { project } = fixture();
    const run = runQuery(project, { type: 'compile.run', params: { profileName: 'web-svg' } });
    const direct = compileSvgProfile(project, 'web-svg');
    expect(run.status).toBe('compiled');
    expect(run.files['manifest.json']).toEqual(direct.manifestBytes);
    expect(run.artifacts.map(artifact => artifact.path)).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'manifest.json', 'plus.svg', 'pulse.svg']);
    expect(run.artifacts.find(artifact => artifact.path === 'pulse.svg')?.sha256)
      .toBe(direct.manifest.artifacts.find(artifact => artifact.path === 'pulse.svg')?.sha256);
    expect(runQuery(project, { type: 'compile.run', params: { profileName: 'app-png' } }).diagnostics[0]?.code).toBe('compile.profile.unsupported');
    expect(runQuery(project, { type: 'compile.run', params: { profileName: 'nope' } }).diagnostics[0]?.code).toBe('compile.profile.not-found');
    expect(runQuery(project, { type: 'compile.capabilities' }).targets.filter(target => target.available).map(target => target.target))
      .toEqual(['svg', 'sprite']);
  });

  it('exposes the generated command schemas, including component.instantiate', () => {
    const { project } = fixture();
    const schemas = runQuery(project, { type: 'command.schemas' });
    expect(schemas.types).toContain('component.instantiate');
    expect(schemas.types).toContain('set.applyStyle');
    expect(schemas.schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(runQuery(project, { type: 'command.schemas', params: { type: 'icon.add' } }).types).toEqual(['icon.add']);
    expect(QUERY_TYPES).toHaveLength(8);
  });

  it('component.instantiate inserts a validated instance node as one undoable command', () => {
    const { dispatcher, plain } = fixture();
    const component: ComponentV1 = { id: nextId(), name: 'dot', parameters: [{ name: 'size', type: 'number', default: 2, min: 1, max: 4 }],
      nodes: [{ id: nextId(), type: 'ellipse', visible: true, locked: false, cx: 12, cy: 12, rx: 2, ry: 2, fill: { kind: 'token', token: 'currentColor' } }] };
    dispatcher.dispatch({ ...env(), type: 'component.add', payload: { component } });
    const nodeId = nextId();
    const instantiate = { ...env(), type: 'component.instantiate' as const,
      payload: { iconId: plain.id, index: 0, nodeId, componentId: component.id, arguments: { size: 3 }, transform: [1, 0, 0, 1, 2, 0] as [number, number, number, number, number, number] } };
    dispatcher.dispatch(instantiate);
    expect(dispatcher.project!.icons[1]!.nodes[0]).toMatchObject({ id: nodeId, type: 'instance', componentId: component.id, arguments: { size: 3 } });
    expect(() => dispatcher.dispatch({ ...instantiate, commandId: nextId(),
      payload: { ...instantiate.payload, nodeId: nextId(), arguments: { colour: 1 } } })).toThrow('component.instantiate.unknown-argument');
    expect(() => dispatcher.dispatch({ ...instantiate, commandId: nextId(),
      payload: { ...instantiate.payload, nodeId: nextId(), componentId: nextId() } })).toThrow('component.not-found');
    dispatcher.dispatch({ ...env(), type: 'history.undo', payload: {} });
    expect(dispatcher.project!.icons[1]!.nodes).toEqual([]);
  });
});

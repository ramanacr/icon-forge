import { describe, expect, it } from 'vitest';
import { applyProjectCommand } from '../../../packages/commands/src/project.js';
import { serializeIconSource, serializeIconSvg } from '../../../packages/export-svg/src/index.js';
import { ImportError } from '../../../packages/import-svg/src/errors.js';
import { canonicalizeSvgAst } from '../../../packages/import-svg/src/canonicalize.js';
import { parseSvgAst } from '../../../packages/import-svg/src/safe-ast.js';
import type { IconV1, ProjectV1, SceneNodeV1 } from '../../../packages/project-model/src/types.js';

const uid = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const envelope = { commandVersion: '1.0' as const, commandId: uid(2), projectId: uid(1), issuedAt: '2026-11-30T00:00:00Z', actor: { kind: 'user' as const } };
const stroke = { paint: { kind: 'token' as const, token: 'currentColor' }, width: 1.75, cap: 'round' as const, join: 'round' as const, miterLimit: 4 };
const nodes: SceneNodeV1[] = [
  { id: uid(10), type: 'rect', visible: true, locked: false, x: 2, y: 2, width: 10, height: 8, rx: 1, ry: 1, stroke, fill: { kind: 'none' } },
  { id: uid(11), type: 'group', visible: true, locked: false, transform: [1, 0, 0, 1, 2, 3], children: [
    { id: uid(12), type: 'ellipse', visible: true, locked: false, cx: 12, cy: 12, rx: 4, ry: 3, fill: { kind: 'color', value: '#112233' } },
    { id: uid(13), type: 'path', visible: true, locked: false, fillRule: 'evenodd', fill: { kind: 'token', token: 'accent' },
      path: [{ start: [3, 3], closed: true, segments: [{ k: 'C', c1: [5, 1], c2: [7, 1], to: [9, 3] }, { k: 'L', to: [3, 9] }] }] }] },
];
const icon: IconV1 = { id: uid(4), name: 'source', aliases: [], tags: [], viewBox: [0, 0, 24, 24], nodes, variants: [],
  accessibility: { kind: 'informative', label: 'Source' }, provenanceIds: [] };
const created = applyProjectCommand(null, { ...envelope, type: 'project.create', payload: { id: uid(1), name: 'P' } });
const withToken = applyProjectCommand(created.project, { ...envelope, type: 'token.upsert', payload: { token: { name: 'accent', light: '#112233' } } });
const project: ProjectV1 = applyProjectCommand(withToken.project, { ...envelope, type: 'icon.add', payload: { icon } }).project;
const options = { precision: 3 as const, sizeAttrs: false, paintMode: 'tokens' as const, metadata: false };

function reimport(source: string, hintIds: ReadonlySet<string>) {
  let index = 0;
  return canonicalizeSvgAst(parseSvgAst(source), { iconId: icon.id, provenanceId: icon.id, name: 'source', tokenPaint: true, hintIds,
    nextNodeId: () => `0198e09b-a810-7000-8000-${(0x900 + ++index).toString(16).padStart(12, '0')}` });
}
const ids = (list: SceneNodeV1[]): string[] => list.flatMap(node => [node.id, ...(node.type === 'group' ? ids(node.children) : [])]);

describe('live SVG editor source round trip', () => {
  it('never writes hints in export output and writes one per node in editor text', () => {
    expect(serializeIconSvg(project, project.icons[0]!, options)).not.toContain('data-if-id');
    const text = serializeIconSource(project, project.icons[0]!);
    expect(text).not.toMatch(/title|role=|aria-/);
    expect(text.match(/data-if-id="/g)).toHaveLength(4);
  });

  it('reconciles ids through hints and keeps the geometry identical', () => {
    const text = serializeIconSource(project, project.icons[0]!);
    const known = new Set(ids(nodes));
    const result = reimport(text, known);
    expect(ids(result.icon.nodes)).toEqual(ids(nodes));
    expect(result.icon.nodes[1]).toMatchObject({ type: 'group', transform: [1, 0, 0, 1, 2, 3] });
    const group = result.icon.nodes[1]!;
    if (group.type !== 'group') throw new Error('group');
    expect(group.children[1]).toMatchObject({ type: 'path', fillRule: 'evenodd', fill: { kind: 'token', token: 'accent' }, path: (nodes[1] as { children: { path: unknown }[] }).children[1]!.path });
  });

  it('keeps ids across edits, gives new elements fresh ids and ignores unknown, copied or foreign hints', () => {
    const known = new Set(ids(nodes));
    const edited = `<svg viewBox="0 0 32 32"><rect data-if-id="${uid(10)}" width="4" height="4"/>`
      + `<rect data-if-id="${uid(10)}" width="5" height="5"/><circle data-if-id="${uid(99)}" cx="5" cy="5" r="2"/><path d="M1 1L5 5"/></svg>`;
    const result = reimport(edited, known);
    expect(result.icon.viewBox).toEqual([0, 0, 32, 32]);
    expect(result.icon.nodes.map(node => node.id)).toEqual([uid(10), '0198e09b-a810-7000-8000-000000000901',
      '0198e09b-a810-7000-8000-000000000902', '0198e09b-a810-7000-8000-000000000903']);
    // The reconciled result is a valid source.replaceIcon.
    const applied = applyProjectCommand(project, { ...envelope, type: 'source.replaceIcon', payload: { iconId: icon.id, source: edited,
      idHints: [uid(10)], viewBox: result.icon.viewBox, nodes: result.icon.nodes } });
    expect(applied.project.icons[0]!.nodes).toHaveLength(4);
    expect(applied.project.icons[0]!.viewBox).toEqual([0, 0, 32, 32]);
  });

  it('rejects malformed hints and reports the source position of invalid edits', () => {
    expect(() => parseSvgAst('<svg viewBox="0 0 8 8"><rect data-if-id="x" width="1" height="1"/></svg>')).toThrow('import.id-hint-invalid');
    let failure: unknown;
    try { parseSvgAst('<svg viewBox="0 0 8 8">\n  <rect width="1" height="1" onclick="alert(1)"/>\n</svg>'); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(ImportError);
    expect(failure).toMatchObject({ message: 'import.attribute-unsupported', line: 2 });
  });
});

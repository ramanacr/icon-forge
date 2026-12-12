import { describe, expect, it } from 'vitest';
import type { ProjectV1, SceneNodeV1 } from '@iconforge/project-model';
import { CORNER_RADIUS_RULE, DEFAULT_PAINT_RULE, DUPLICATE_NAME_RULE, GRID_ALIGNMENT_RULE, IMPORT_CONVERTED_RULE, NAMING_RULE,
  OPEN_PATH_FILL_RULE, RULES, SAFE_AREA_RULE, STROKE_CAP_RULE, STROKE_JOIN_RULE, STROKE_MITER_LIMIT_RULE,
  STROKE_WIDTH_RULE, proposeRuleFix,
  isRuleCode, validateIconRules } from './index.js';

const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const stroke = { paint: { kind: 'token' as const, token: 'currentColor' }, width: 2.5,
  cap: 'round' as const, join: 'round' as const, miterLimit: 4 };
const line: SceneNodeV1 = { id: id(3), type: 'line', visible: true, locked: false,
  x1: 2, y1: 2, x2: 18, y2: 18, stroke };
const project: ProjectV1 = {
  schemaVersion: '1.1', id: id(1), name: 'Set', revision: 0,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 },
    style: 'outline', stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 },
    cornerRadius: 2, defaultPaintToken: 'currentColor', naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [], icons: [{ id: id(2), name: 'sample', aliases: [], tags: [],
    viewBox: [0, 0, 24, 24], nodes: [line], variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] }],
  exportProfiles: [], provenance: [],
};

describe('rule registry', () => {
  it('returns located, deterministic diagnostics without editing the project', () => {
    const before = structuredClone(project);
    expect(validateIconRules(project, project.icons[0]!)).toEqual([{
      code: STROKE_WIDTH_RULE, severity: 'warning', iconId: id(2), nodeId: id(3),
      message: 'Stroke width 2.5 differs from set width 1.75', remediation: 'Set the stroke width to 1.75.',
    }]);
    expect(project).toEqual(before);
  });

  it('respects per-icon severity and ignores hidden or unpainted strokes', () => {
    const icon = { ...project.icons[0]!, ruleOverrides: { [STROKE_WIDTH_RULE]: 'error' as const } };
    expect(validateIconRules(project, icon)[0]?.severity).toBe('error');
    expect(validateIconRules(project, { ...icon,
      ruleOverrides: { [STROKE_WIDTH_RULE]: 'off' } })).toEqual([]);
    expect(validateIconRules(project, { ...icon, nodes: [{ ...line, visible: false }] })).toEqual([]);
    expect(validateIconRules(project, { ...icon, nodes: [{ ...line,
      stroke: { ...stroke, paint: { kind: 'none' } } }] })).toEqual([]);
  });

  it('locates safe area violations, respects overrides, and ignores hidden geometry', () => {
    const outside = { ...line, x1: 1, stroke: { ...stroke,
      width: 1.75 } };
    const icon = { ...project.icons[0]!, nodes: [outside] };
    expect(validateIconRules(project, icon)).toEqual([{
      code: SAFE_AREA_RULE, severity: 'warning', iconId: id(2), nodeId: id(3),
      message: 'Visible geometry crosses the set safe area', remediation: 'Move the shape inside the safe area.',
    }]);
    expect(validateIconRules(project, { ...icon,
      ruleOverrides: { [SAFE_AREA_RULE]: 'off' } })).toEqual([]);
    expect(validateIconRules(project, { ...icon, nodes: [{ ...outside, visible: false }] })).toEqual([]);
    expect(validateIconRules(project, { ...icon, nodes: [{ ...outside, x1: 2 }] })).toEqual([]);
  });

  it('finds mismatched stroke caps and joins at the offending scene node', () => {
    const icon = { ...project.icons[0]!, nodes: [{ ...line,
      stroke: { ...stroke, width: 1.75, cap: 'square' as const, join: 'bevel' as const } }] };
    expect(validateIconRules(project, icon)).toEqual([
      { code: STROKE_CAP_RULE, severity: 'warning', iconId: id(2), nodeId: id(3),
        message: 'Stroke cap square differs from set cap round', remediation: 'Set the stroke cap to round.' },
      { code: STROKE_JOIN_RULE, severity: 'warning', iconId: id(2), nodeId: id(3),
        message: 'Stroke join bevel differs from set join round', remediation: 'Set the stroke join to round.' },
    ]);
    expect(validateIconRules(project, { ...icon,
      ruleOverrides: { [STROKE_CAP_RULE]: 'off', [STROKE_JOIN_RULE]: 'error' } })).toEqual([
      { code: STROKE_JOIN_RULE, severity: 'error', iconId: id(2), nodeId: id(3),
        message: 'Stroke join bevel differs from set join round', remediation: 'Set the stroke join to round.' },
    ]);
  });

  it('reports and fixes a miter limit only where the stroke uses a miter join', () => {
    const miter = { ...line, stroke: { ...stroke, width: 1.75, join: 'miter' as const, miterLimit: 8 } };
    const icon = { ...project.icons[0]!, nodes: [miter],
      ruleOverrides: { [STROKE_JOIN_RULE]: 'off' as const } };
    const diagnostic = validateIconRules(project, icon);
    expect(diagnostic).toEqual([{ code: STROKE_MITER_LIMIT_RULE, severity: 'warning',
      iconId: id(2), nodeId: id(3), message: 'Stroke miter limit 8 differs from set miter limit 4', remediation: 'Set the stroke miter limit to 4.' }]);
    const current = { ...project, icons: [icon] };
    expect(proposeRuleFix(current, diagnostic[0]!)).toEqual({ type: 'node.update', payload: {
      iconId: id(2), nodeId: id(3), ops: [{ op: 'setStroke', stroke: { ...miter.stroke, miterLimit: 4 } }],
    } });
    expect(validateIconRules(project, { ...icon, nodes: [{ ...miter,
      stroke: { ...miter.stroke, join: 'round' } }] })).toEqual([]);
    expect(validateIconRules(project, { ...icon,
      ruleOverrides: { ...icon.ruleOverrides, [STROKE_MITER_LIMIT_RULE]: 'off' },
    })).toEqual([]);
  });

  it('proposes a current stroke update without changing the source and rejects stale or unsafe targets', () => {
    const before = structuredClone(project);
    const diagnostic = validateIconRules(project, project.icons[0]!)[0]!;
    expect(proposeRuleFix(project, diagnostic)).toEqual({ type: 'node.update', payload: {
      iconId: id(2), nodeId: id(3), ops: [{ op: 'setStroke', stroke: { ...stroke, width: 1.75 } }],
    } });
    expect(project).toEqual(before);
    const changed = structuredClone(project);
    (changed.icons[0]!.nodes[0] as typeof line).stroke = { ...stroke, width: 1.75 };
    expect(proposeRuleFix(changed, diagnostic)).toBeNull();
    const locked = structuredClone(project);
    locked.icons[0]!.nodes[0]!.locked = true;
    expect(proposeRuleFix(locked, diagnostic)).toBeNull();
    const grouped = structuredClone(project);
    grouped.icons[0]!.nodes = [{ id: id(4), type: 'group', visible: true, locked: true,
      children: [line] }];
    expect(proposeRuleFix(grouped, diagnostic)).toBeNull();
    expect(proposeRuleFix(project, { ...diagnostic, code: SAFE_AREA_RULE })).toBeNull();
  });

  const rect: SceneNodeV1 = { id: id(10), type: 'rect', visible: true, locked: false, x: 4, y: 4, width: 8, height: 8,
    rx: 2, ry: 2, fill: { kind: 'token', token: 'currentColor' } };
  const withNodes = (...nodes: SceneNodeV1[]): { project: ProjectV1; icon: ProjectV1['icons'][number] } => {
    const icon = { ...project.icons[0]!, nodes };
    return { project: { ...project, icons: [icon] }, icon };
  };

  it('registers every V1 rule with a stable code and a description', () => {
    expect(RULES.map(rule => rule.code)).toEqual([STROKE_WIDTH_RULE, STROKE_CAP_RULE, STROKE_JOIN_RULE,
      STROKE_MITER_LIMIT_RULE, SAFE_AREA_RULE, GRID_ALIGNMENT_RULE, CORNER_RADIUS_RULE, DEFAULT_PAINT_RULE,
      NAMING_RULE, DUPLICATE_NAME_RULE, OPEN_PATH_FILL_RULE, IMPORT_CONVERTED_RULE]);
    expect(RULES.every(rule => rule.description.length > 10)).toBe(true);
    expect(isRuleCode(GRID_ALIGNMENT_RULE)).toBe(true);
    expect(isRuleCode('rule.nope')).toBe(false);
  });

  it('flags off-grid anchors with the first offending anchor index and remediation, and proposes a snap', () => {
    const path: SceneNodeV1 = { id: id(11), type: 'path', visible: true, locked: false, fillRule: 'nonzero',
      path: [{ start: [2, 2], closed: false, segments: [{ k: 'L', to: [5.3, 4] }, { k: 'L', to: [9, 9] }] }], stroke };
    const { project: current, icon } = withNodes(path);
    const only = (code: string, c: ProjectV1 = current, i = icon) => validateIconRules(c, i).filter(item => item.code === code);
    expect(only(GRID_ALIGNMENT_RULE)).toEqual([{ code: GRID_ALIGNMENT_RULE, severity: 'info', iconId: id(2),
      nodeId: id(11), segmentIndex: 1, message: '1 point is off the 0.5-unit grid, first at (5.3, 4)',
      remediation: 'Move the point to (5.5, 4) or the nearest grid line.' }]);
    expect(proposeRuleFix(current, only(GRID_ALIGNMENT_RULE)[0]!)).toEqual({ type: 'path.editSegments', payload: {
      iconId: id(2), nodeId: id(11), edits: [{ op: 'replaceSegment', subpath: 0, segment: 0, with: { k: 'L', to: [5.5, 4] } }] } });
    const moved = withNodes({ ...path, transform: [1, 0, 0, 1, 0.2, 0] });
    expect(only(GRID_ALIGNMENT_RULE, moved.project, moved.icon)[0]).toMatchObject({ segmentIndex: 0 });
    const wide = { ...icon, viewBox: [0, 0, 500, 500] as [number, number, number, number] };
    expect(only(GRID_ALIGNMENT_RULE, { ...current, icons: [wide] }, wide)[0]!.message)
      .toBe("1 point is off the 0.5-unit grid, first at (5.3, 4), in this icon's own 500 \u00d7 500 canvas");
    const rotated = withNodes({ ...path, transform: [0, 1, -1, 0, 0, 0] });
    expect(only(GRID_ALIGNMENT_RULE, rotated.project, rotated.icon)).toEqual([]);
  });

  it('flags and fixes corner radius mismatches, clamping to the rectangle size', () => {
    const { project: current, icon } = withNodes({ ...rect, rx: 1, ry: 1 } as SceneNodeV1);
    const [diagnostic] = validateIconRules(current, icon);
    expect(diagnostic).toMatchObject({ code: CORNER_RADIUS_RULE, message: 'Corner radius 1 differs from set corner radius 2' });
    expect(proposeRuleFix(current, diagnostic!)).toEqual({ type: 'node.update', payload: {
      iconId: id(2), nodeId: id(10), ops: [{ op: 'setCornerRadius', radius: 2 }] } });
    const square = withNodes({ ...rect, rx: 0, ry: 0 } as SceneNodeV1);
    expect(validateIconRules(square.project, square.icon)).toEqual([]);
    const tiny = withNodes({ ...rect, width: 2, height: 2, rx: 2, ry: 2 } as SceneNodeV1);
    expect(validateIconRules(tiny.project, tiny.icon)).toEqual([expect.objectContaining({ code: CORNER_RADIUS_RULE,
      message: 'Corner radius 2 differs from set corner radius 1' })]);
    expect(validateIconRules(withNodes(rect).project, withNodes(rect).icon)).toEqual([]);
  });

  it('flags literal and foreign paints, exempts secondary layers, and fixes by token', () => {
    const coloured = { ...rect, fill: { kind: 'color' as const, value: '#ff0000' }, stroke: { ...stroke,
      width: 1.75, paint: { kind: 'token' as const, token: 'accent' } } } as SceneNodeV1;
    const { project: base, icon } = withNodes(coloured);
    const current = { ...base, tokens: [{ name: 'accent', light: '#00ff00' }] };
    const found = validateIconRules(current, icon);
    expect(found.map(item => item.message)).toEqual([
      'Fill uses colour #ff0000 instead of the default token currentColor',
      'Stroke uses token accent instead of the default token currentColor']);
    expect(proposeRuleFix(current, found[0]!)).toEqual({ type: 'node.update', payload: { iconId: id(2), nodeId: id(10),
      ops: [{ op: 'setFill', fill: { kind: 'token', token: 'currentColor' } }] } });
    expect(proposeRuleFix(current, found[1]!)).toMatchObject({ payload: { ops: [{ op: 'setStroke',
      stroke: { paint: { kind: 'token', token: 'currentColor' } } }] } });
    const secondary = withNodes({ ...coloured, role: 'secondary' } as SceneNodeV1);
    expect(validateIconRules({ ...secondary.project, tokens: current.tokens }, secondary.icon)).toEqual([]);
  });

  it('reports a filled open path or polyline and never proposes a fix', () => {
    const open: SceneNodeV1 = { id: id(12), type: 'polyline', visible: true, locked: false, points: [4, 4, 8, 4, 8, 8],
      closed: false, fill: { kind: 'token', token: 'currentColor' } };
    const { project: current, icon } = withNodes(open);
    const [diagnostic] = validateIconRules(current, icon).filter(item => item.code === OPEN_PATH_FILL_RULE);
    expect(diagnostic).toMatchObject({ code: OPEN_PATH_FILL_RULE, nodeId: id(12),
      remediation: 'Close the path, or remove its fill and keep only the stroke.' });
    expect(proposeRuleFix(current, diagnostic!)).toBeNull();
    const closed = withNodes({ ...open, closed: true } as SceneNodeV1);
    expect(validateIconRules(closed.project, closed.icon).filter(item => item.code === OPEN_PATH_FILL_RULE)).toEqual([]);
  });

  it('checks names against the pattern, reserved list and other icons, with an icon-level location', () => {
    const second = { ...project.icons[0]!, id: id(20), name: 'other', aliases: ['sample'] };
    const reserved = { ...project, designSystem: { ...project.designSystem, naming: { pattern: 'kebab' as const,
      reserved: ['sample'] } }, icons: [project.icons[0]!, second] };
    const first = validateIconRules(reserved, reserved.icons[0]!).filter(item => item.code !== STROKE_WIDTH_RULE);
    expect(first.map(item => [item.code, item.message])).toEqual([
      [NAMING_RULE, 'Icon name "sample" is a reserved name'],
      [DUPLICATE_NAME_RULE, '"sample" is also used by icon "other"']]);
    expect(first[0]).not.toHaveProperty('nodeId');
    expect(first[1]!.severity).toBe('error');
    expect(proposeRuleFix(reserved, first[0]!)).toEqual({ type: 'icon.rename', payload: { iconId: id(2), name: 'sample-icon' } });
    expect(proposeRuleFix(reserved, first[1]!)).toBeNull();
    const bad = { ...project, icons: [{ ...project.icons[0]!, name: 'Bad Name' }] };
    const badNaming = validateIconRules(bad, bad.icons[0]!).filter(item => item.code === NAMING_RULE);
    expect(badNaming).toHaveLength(1);
    expect(proposeRuleFix(bad, badNaming[0]!)).toEqual({ type: 'icon.rename',
      payload: { iconId: id(2), name: 'bad-name' } });
  });

  it('proposes safe-area translate or scale fixes that actually land inside the area', () => {
    const area = { minX: 2, maxX: 22, minY: 2, maxY: 22 };
    for (const geometry of [{ x: -3, y: 5, width: 10, height: 10 }, { x: 0, y: 0, width: 30, height: 12 },
      { x: 18, y: 16, width: 6, height: 7 }]) {
      const { project: current, icon } = withNodes({ ...rect, ...geometry, rx: 2, ry: 2 } as SceneNodeV1);
      const [diagnostic] = validateIconRules(current, icon).filter(item => item.code === SAFE_AREA_RULE);
      const proposal = proposeRuleFix(current, diagnostic!);
      expect(proposal?.type).toBe('selection.transform');
      const matrix = (proposal as { payload: { matrix: number[] } }).payload.matrix;
      const [a, , , d, e, f] = matrix as [number, number, number, number, number, number];
      const minX = a * geometry.x + e;
      const maxX = a * (geometry.x + geometry.width) + e;
      const minY = d * geometry.y + f;
      const maxY = d * (geometry.y + geometry.height) + f;
      expect(minX).toBeGreaterThanOrEqual(area.minX - 1e-9);
      expect(maxX).toBeLessThanOrEqual(area.maxX + 1e-9);
      expect(minY).toBeGreaterThanOrEqual(area.minY - 1e-9);
      expect(maxY).toBeLessThanOrEqual(area.maxY + 1e-9);
      expect(a).toBe(d);
    }
    const locked = withNodes({ ...rect, x: -3, locked: true } as SceneNodeV1);
    const lockedDiagnostic = validateIconRules(locked.project, locked.icon).find(item => item.code === SAFE_AREA_RULE)!;
    expect(proposeRuleFix(locked.project, lockedDiagnostic)).toBeNull();
  });
});

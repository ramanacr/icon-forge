import type { ExportProfileV1, IconV1, PaintV1, ProjectV1, SceneNodeV1, StrokeV1 } from '../../../packages/project-model/src/types.js';

/**
 * FIXTURE_CORPUS "Compiler" golden projects. Built programmatically with fixed IDs so Node, the CLI and every
 * browser engine compile exactly the same project; `golden-hashes.json` pins the resulting artifact bytes.
 */
const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
let next = 0x1000;
const nid = (): string => id(next++);

const design = (style: ProjectV1['designSystem']['style']): ProjectV1['designSystem'] => ({
  grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 }, style,
  stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2,
  defaultPaintToken: 'currentColor', naming: { pattern: 'kebab', reserved: [] }, severities: {},
});

const current: PaintV1 = { kind: 'token', token: 'currentColor' };
const stroke = (paint: PaintV1 = current, width = 1.75): StrokeV1 =>
  ({ paint, width, cap: 'round', join: 'round', miterLimit: 4 });
const base = { visible: true, locked: false } as const;

function icon(name: string, nodes: SceneNodeV1[], extra: Partial<IconV1> = {}): IconV1 {
  return { id: nid(), name, aliases: [], tags: [], viewBox: [0, 0, 24, 24], variants: [],
    accessibility: { kind: 'decorative' }, provenanceIds: [], nodes, ...extra };
}

/** Deterministic outline shapes cycling through every primitive type. */
function outlineShapes(index: number): SceneNodeV1[] {
  const o = (index % 5) * 0.5;
  const kinds: SceneNodeV1[] = [
    { ...base, id: nid(), type: 'rect', x: 3 + o, y: 3, width: 18 - o, height: 18, rx: 2, ry: 2, stroke: stroke() },
    { ...base, id: nid(), type: 'ellipse', cx: 12, cy: 12, rx: 9 - o, ry: 8, stroke: stroke() },
    { ...base, id: nid(), type: 'line', x1: 4, y1: 4 + o, x2: 20, y2: 20, stroke: stroke() },
    { ...base, id: nid(), type: 'polyline', points: [4, 18, 9 + o, 8, 14, 15, 20, 5], closed: false, stroke: stroke() },
    { ...base, id: nid(), type: 'path', fillRule: 'nonzero', stroke: stroke(),
      path: [{ start: [4, 12], closed: false, segments: [
        { k: 'Q', c: [8, 4 + o], to: [12, 12] }, { k: 'C', c1: [14, 18], c2: [18, 18], to: [20, 10 + o] }] }] },
  ];
  return [kinds[index % kinds.length]!, kinds[(index + 2) % kinds.length]!];
}

function project(name: string, style: ProjectV1['designSystem']['style'], icons: IconV1[],
  profiles: ExportProfileV1[], extra: Partial<ProjectV1> = {}): ProjectV1 {
  return { schemaVersion: '1.1', id: id(1), name, revision: 1, designSystem: design(style),
    tokens: [], components: [], provenance: [], exportProfiles: profiles, icons, ...extra };
}

const svgProfile = (name: string, options: Partial<Extract<ExportProfileV1, { target: 'svg' }>['options']> = {}): ExportProfileV1 =>
  ({ id: nid(), name, target: 'svg', options: { precision: 3, sizeAttrs: false, paintMode: 'currentColor', metadata: false, ...options } });
const spriteProfile = (name: string, idPrefix = 'if-', precision: 0 | 1 | 2 | 3 = 3): ExportProfileV1 =>
  ({ id: nid(), name, target: 'sprite', options: { idPrefix, precision } });

export interface GoldenCase { project: ProjectV1; profiles: string[] }

function build(): Record<string, GoldenCase> {
  const minimal = project('Minimal', 'outline',
    [icon('box', [{ ...base, id: nid(), type: 'rect', x: 2, y: 2, width: 20, height: 20, rx: 0, ry: 0,
      fill: current }])], [svgProfile('web-svg'), spriteProfile('web-sprite')]);

  const names = Array.from({ length: 24 }, (_, index) => `icon-${String(index).padStart(2, '0')}`);
  // Shuffled insertion order: output ordering must come from names, not from project order.
  const shuffled = [...names].sort((a, b) => ((a.charCodeAt(6)! * 7 + a.charCodeAt(7)! * 3) % 24) - ((b.charCodeAt(6)! * 7 + b.charCodeAt(7)! * 3) % 24));
  const outline = project('Outline 24', 'outline',
    shuffled.map(name => icon(name, outlineShapes(Number(name.slice(5))))),
    [svgProfile('web-svg'), svgProfile('web-svg-2', { precision: 1, sizeAttrs: true }), spriteProfile('web-sprite')]);

  const filled = project('Filled', 'filled', [
    icon('badge', [{ ...base, id: nid(), type: 'ellipse', cx: 12, cy: 12, rx: 10, ry: 10, fill: current },
      { ...base, id: nid(), type: 'path', fillRule: 'evenodd', fill: { kind: 'color', value: '#ffffff' },
        path: [{ start: [7, 7], closed: true, segments: [{ k: 'L', to: [17, 7] }, { k: 'L', to: [17, 17] }, { k: 'L', to: [7, 17] }] },
          { start: [10, 10], closed: true, segments: [{ k: 'L', to: [14, 10] }, { k: 'L', to: [14, 14] }, { k: 'L', to: [10, 14] }] }] }]),
    icon('heart', [{ ...base, id: nid(), type: 'path', fillRule: 'nonzero', fill: current, opacity: 0.75,
      path: [{ start: [12, 20], closed: true, segments: [
        { k: 'C', c1: [4, 14], c2: [3, 8], to: [7, 6] }, { k: 'C', c1: [9.5, 5], c2: [11, 6.5], to: [12, 8] },
        { k: 'C', c1: [13, 6.5], c2: [14.5, 5], to: [17, 6] }, { k: 'C', c1: [21, 8], c2: [20, 14], to: [12, 20] }] }] }]),
    icon('square', [{ ...base, id: nid(), type: 'polyline', points: [4, 4, 20, 4, 20, 20, 4, 20], closed: true, fill: current,
      transform: [1, 0, 0, 1, 0.5, 0.25] }]),
  ], [svgProfile('web-svg'), svgProfile('web-svg-p0', { precision: 0 }), spriteProfile('web-sprite', 'filled-', 2)]);

  const duotone = project('Duotone', 'duotone', [
    icon('layers', [
      { ...base, id: nid(), type: 'rect', role: 'secondary', x: 3, y: 5, width: 18, height: 14, rx: 3, ry: 3,
        fill: { kind: 'color', value: '#3b82f680' } },
      { ...base, id: nid(), type: 'group', role: 'primary', children: [
        { ...base, id: nid(), type: 'line', x1: 6, y1: 12, x2: 18, y2: 12, stroke: stroke() },
        { ...base, id: nid(), type: 'ellipse', cx: 12, cy: 12, rx: 4, ry: 4, stroke: stroke(), opacity: 0.5 }],
      transform: [0.96, 0, 0, 0.96, 0.5, 0.5] },
    ]),
  ], [svgProfile('web-svg', { metadata: true }), spriteProfile('web-sprite')]);

  const tokenized = project('Tokens', 'outline', [
    icon('palette', [
      { ...base, id: nid(), type: 'ellipse', cx: 12, cy: 12, rx: 9, ry: 9, stroke: stroke({ kind: 'token', token: 'brand' }), fill: { kind: 'token', token: 'surface' } },
      { ...base, id: nid(), type: 'rect', x: 8, y: 8, width: 8, height: 8, rx: 1, ry: 1, fill: { kind: 'token', token: 'brand' } },
    ], { accessibility: { kind: 'informative', label: 'Palette' } }),
  ], [svgProfile('web-svg'), svgProfile('web-svg-tokens', { paintMode: 'tokens' }),
    svgProfile('web-svg-resolved', { paintMode: 'resolved' }), spriteProfile('web-sprite')],
  { tokens: [{ name: 'brand', light: '#0057b8', dark: '#6cb2ff' }, { name: 'surface', light: '#f4f6f8' }] });

  const unicodeProvenance = { id: id(0x900), originalSha256: 'a'.repeat(64), license: 'CC0-1.0', modified: false };
  const unicode = project('Café ☕ 日本語 \u{1F600}', 'outline', [
    icon('zeta', outlineShapes(1), { accessibility: { kind: 'informative', label: 'Zeta & <Ω> "quotes" \'apos\'' }, provenanceIds: [unicodeProvenance.id] }),
    icon('cafe', outlineShapes(2), { accessibility: { kind: 'informative', label: 'Café ☕' } }),
    icon('nihongo', outlineShapes(3), { accessibility: { kind: 'informative', label: '日本語のアイコン \u{1F600}' } }),
    icon('a1', outlineShapes(4)), icon('a-b', outlineShapes(0)), icon('ab', outlineShapes(1)), icon('a-1', outlineShapes(2)),
  ], [svgProfile('web-svg', { metadata: true }), spriteProfile('web-sprite', 'uni_')],
  { provenance: [{ ...unicodeProvenance, source: 'Café ☕ 日本語' }] });

  return {
    'minimal-1-icon': { project: minimal, profiles: ['web-svg', 'web-sprite'] },
    'outline-24': { project: outline, profiles: ['web-svg', 'web-svg-2', 'web-sprite'] },
    filled: { project: filled, profiles: ['web-svg', 'web-svg-p0', 'web-sprite'] },
    duotone: { project: duotone, profiles: ['web-svg', 'web-sprite'] },
    'tokenized-colors': { project: tokenized, profiles: ['web-svg', 'web-svg-tokens', 'web-svg-resolved', 'web-sprite'] },
    'unicode-names-ordering': { project: unicode, profiles: ['web-svg', 'web-sprite'] },
  };
}

export const GOLDEN_CASES: Record<string, GoldenCase> = build();

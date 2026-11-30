import type { ExportProfileV1, ProjectV1 } from '../../../packages/project-model/src/types.js';
import { GOLDEN_CASES, type GoldenCase } from './golden.js';

/**
 * WU-31 font goldens: SVG golden projects with font profiles (fixed ids, so Node, the CLI and every browser engine
 * compile identical bytes). `font-golden-hashes.json` pins the artifacts.
 */
const pid = (n: number): string => `0198e09b-a810-7000-8000-${(0x6000 + n).toString(16).padStart(12, '0')}`;
type FontOptions = Extract<ExportProfileV1, { target: 'font' }>['options'];
const font = (n: number, name: string, options: Partial<FontOptions> = {}): ExportProfileV1 => ({ id: pid(n), name, target: 'font',
  options: { family: 'IconForge Golden', formats: ['otf', 'ttf', 'woff2'], unitsPerEm: 1000, puaStart: 0xe000,
    ligatures: true, cssPrefix: 'if', ...options } });

function withProfiles(name: string, profiles: ExportProfileV1[], mutate: (project: ProjectV1) => void = () => {}): GoldenCase {
  const project = structuredClone(GOLDEN_CASES[name]!.project);
  project.exportProfiles = profiles;
  mutate(project);
  return { project, profiles: profiles.map(profile => profile.name) };
}

export const FONT_GOLDEN_CASES: Record<string, GoldenCase> = {
  'outline-24': withProfiles('outline-24', [font(1, 'web-font'),
    font(2, 'otf-2048', { formats: ['otf'], unitsPerEm: 2048, ligatures: false, cssPrefix: 'icon', family: 'Outline 2048!' })]),
  filled: withProfiles('filled', [font(3, 'web-font', { mergeLayers: true, formats: ['woff2', 'ttf'] })]),
  duotone: withProfiles('duotone', [font(4, 'merged', { mergeLayers: true, unitsPerEm: 1024 })]),
  'unicode-names-ordering': withProfiles('unicode-names-ordering', [font(5, 'web-font', { puaStart: 0xe100 })], project => {
    const cafe = project.icons.find(icon => icon.name === 'cafe')!;
    cafe.font = { codepoint: 0xe100, ligature: 'coffee', advance: 900, lsb: 50 };
    project.icons.find(icon => icon.name === 'zeta')!.font = { glyphName: 'zeta_glyph' };
  }),
  variants: withProfiles('minimal-1-icon', [font(6, 'web-font', { formats: ['otf', 'woff2'] })], project => {
    const icon = project.icons[0]!;
    icon.viewBox = [0, 0, 24, 16];
    icon.variants = [{ id: pid(0x20), name: 'small', dimensions: {}, overrides: [{ op: 'replaceNode', nodeId: icon.nodes[0]!.id,
      node: { ...icon.nodes[0]!, id: pid(0x21), type: 'rect', x: 6, y: 4, width: 12, height: 8, rx: 2, ry: 2 } as ProjectV1['icons'][number]['nodes'][number] }] }];
  }),
};

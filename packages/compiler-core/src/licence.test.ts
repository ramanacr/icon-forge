import { describe, expect, it } from 'vitest';
import type { ProjectV1 } from '@iconforge/project-model';
import { analyseLicences, buildAttributionsMarkdown, buildLicencesText, licenceArtifacts } from './licence.js';
import { compileSpriteProfile } from './sprite-profile.js';
import { compileSvgProfile } from './svg-profile.js';

const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const icon = (part: number, name: string, provenanceIds: string[]): ProjectV1['icons'][number] => ({
  id: id(part), name, aliases: [], tags: [], viewBox: [0, 0, 24, 24], variants: [],
  accessibility: { kind: 'decorative' }, provenanceIds,
  nodes: [{ id: id(part + 50), type: 'rect', visible: true, locked: false, x: 1, y: 1, width: 8, height: 8, rx: 0, ry: 0 }],
});
const project: ProjectV1 = {
  schemaVersion: '1.1', id: id(1), name: 'Mixed | set', revision: 1,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 1, right: 1, bottom: 1, left: 1 },
    style: 'filled', stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2,
    defaultPaintToken: 'currentColor', naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [],
  provenance: [
    { id: id(20), source: 'IconForge starter library/star.svg', license: 'MIT', attribution: 'IconForge contributors', originalSha256: 'ab'.repeat(32), modified: false },
    { id: id(21), source: 'https://example.test/x.svg', author: 'Someone', modified: true },
  ],
  exportProfiles: [
    { id: id(4), name: 'web-svg', target: 'svg', options: { precision: 3, sizeAttrs: false, paintMode: 'currentColor', metadata: false } },
    { id: id(5), name: 'web-sprite', target: 'sprite', options: { idPrefix: 'if-', precision: 3 } },
  ],
  icons: [icon(2, 'zeta', [id(21)]), icon(3, 'alpha', [id(20)]), icon(6, 'mine', [])],
};

describe('licence artifacts', () => {
  it('groups by SPDX id, flags UNKNOWN, and separates authored icons', () => {
    const impact = analyseLicences(project);
    expect(impact.byLicence).toEqual([['MIT', ['alpha']], ['UNKNOWN', ['zeta']]]);
    expect(impact.unknownIcons).toEqual(['zeta']);
    expect(impact.authoredIcons).toEqual(['mine']);
    expect(impact.attributionRequired).toEqual(['alpha']);
  });

  it('renders deterministic text and escaped markdown without timestamps', () => {
    const text = buildLicencesText(project);
    expect(text).toContain('SPDX-License-Identifier: MIT');
    expect(text).toContain('WARNING: no licence is recorded');
    expect(text.endsWith('\n') && !text.endsWith('\n\n')).toBe(true);
    const markdown = buildAttributionsMarkdown(project);
    expect(markdown).toContain('| alpha | MIT | IconForge starter library/star.svg | - | IconForge contributors | no |');
    expect(markdown).toContain('| zeta | UNKNOWN | https://example.test/x.svg | Someone | - | yes | - |');
    expect(markdown).toContain('# Attributions for Mixed \\| set');
    expect(licenceArtifacts(project)).toEqual(licenceArtifacts(structuredClone(project)));
    expect(`${text}${markdown}`).not.toMatch(/20\d\d-\d\d-\d\d/);
  });

  it('ships in SVG and sprite packages and in the manifest, in code-point order', () => {
    for (const build of [compileSvgProfile(project, 'web-svg'), compileSpriteProfile(project, 'web-sprite')]) {
      expect(Object.keys(build.artifacts)).toEqual([...Object.keys(build.artifacts)].sort());
      expect(Object.keys(build.artifacts)).toEqual(expect.arrayContaining(['LICENSES.txt', 'ATTRIBUTIONS.md']));
      expect(build.manifest.artifacts.map(artifact => artifact.path)).toEqual(Object.keys(build.artifacts));
    }
  });

  it('adds motion.css to SVG and sprite packages only when an icon moves', () => {
    expect(Object.keys(compileSvgProfile(project, 'web-svg').artifacts)).not.toContain('motion.css');
    const moving: ProjectV1 = { ...project, icons: project.icons.map(item => item.name === 'alpha'
      ? { ...item, motion: { preset: 'pulse', durationMs: 900, repeat: 'infinite' } } : item) };
    for (const build of [compileSvgProfile(moving, 'web-svg'), compileSpriteProfile(moving, 'web-sprite')]) {
      const css = new TextDecoder().decode(build.artifacts['motion.css']);
      expect(css).toContain('.iconforge-motion-alpha{animation:iconforge-pulse 900ms ease-in-out infinite both');
      expect(build.manifest.artifacts.map(artifact => artifact.path)).toContain('motion.css');
    }
  });
});

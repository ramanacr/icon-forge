import { describe, expect, it } from 'vitest';
import { canonicalJson, type ProjectV1 } from '@iconforge/project-model';
import { compileFrameworkPackages } from './framework-profile.js';

const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const project: ProjectV1 = {
  schemaVersion: '1.1', id: id(1), name: 'Medical', revision: 1,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 },
    style: 'filled', stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2,
    defaultPaintToken: 'currentColor', naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [], provenance: [],
  exportProfiles: [
    { id: id(4), name: 'web-svg', target: 'svg', options: { precision: 3, sizeAttrs: true, paintMode: 'resolved', metadata: true } },
    { id: id(9), name: 'web-sprite', target: 'sprite', options: { idPrefix: 'if-', precision: 3 } },
  ],
  icons: [{ id: id(2), name: 'star', aliases: [], tags: [], viewBox: [0, 0, 24, 24],
    accessibility: { kind: 'informative', label: 'Favourite' }, provenanceIds: [],
    nodes: [{ id: id(5), type: 'rect', visible: true, locked: false, x: 1, y: 2, width: 8, height: 8, rx: 0, ry: 0 }],
    variants: [{ id: id(6), name: 'filled', dimensions: { style: 'filled' },
      overrides: [{ op: 'setFill', nodeId: id(5), fill: { kind: 'color', value: '#ff0000' } }] }],
  }],
};
const options = { frameworks: ['vue', 'react'] as const, packageName: '@acme/icons', version: '1.0.0', elementPrefix: 'acme' };
const text = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);

describe('framework package compiler', () => {
  it('builds packages for icons and variants from an SVG profile, token paint as currentColor and a hashed manifest', () => {
    const before = canonicalJson(project);
    const build = compileFrameworkPackages(project, 'web-svg', { ...options, frameworks: [...options.frameworks] });
    const paths = Object.keys(build.artifacts);
    expect(paths.some(path => path.startsWith('angular/'))).toBe(false);
    expect(paths).toContain('react/icons/star.js');
    expect(paths).toContain('react/icons/star-filled.js');
    expect(paths).toContain('vue/LICENSES.txt');
    const star = text(build.artifacts['react/icons/star.js']);
    expect(star).toContain('IconStar');
    expect(star).toContain('"Favourite"');
    expect(text(build.artifacts['react/icons/star-filled.js'])).toContain('"fill":"#ff0000"');
    expect(build.manifest.compilerVersion).toMatch(/\+framework-/);
    expect(build.manifest.artifacts.map(item => item.path)).toEqual(paths);
    expect(text(build.manifestBytes)).toBe(canonicalJson(build.manifest));
    expect(compileFrameworkPackages(project, 'web-svg', { ...options, frameworks: ['react', 'vue'] })).toEqual(build);
    expect(canonicalJson(project)).toBe(before);
  });

  it('hashes the per-build options and rejects unknown or non-SVG profiles', () => {
    const one = compileFrameworkPackages(project, 'web-svg', { ...options, frameworks: ['react'] });
    const two = compileFrameworkPackages(project, 'web-svg', { ...options, frameworks: ['react'], version: '1.0.1' });
    expect(one.manifest.profile.optionsSha256).not.toBe(two.manifest.profile.optionsSha256);
    expect(() => compileFrameworkPackages(project, 'missing', { ...options, frameworks: ['react'] })).toThrow('compile.profile.not-found');
    expect(() => compileFrameworkPackages(project, 'web-sprite', { ...options, frameworks: ['react'] })).toThrow('compile.profile.unsupported');
  });
});

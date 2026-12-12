import { describe, expect, it, vi } from 'vitest';
import type { ProjectV1 } from '@iconforge/project-model';

const tamper = vi.hoisted(() => ({ transform: null as ((svg: string) => string) | null }));
vi.mock('@iconforge/export-svg', async importOriginal => {
  const original = await importOriginal<typeof import('@iconforge/export-svg')>();
  let calls = 0;
  return { ...original, serializeIconSvg: (...args: Parameters<typeof original.serializeIconSvg>): string => {
    const svg = original.serializeIconSvg(...args);
    // Odd calls are the compiler's own output, even calls are the self-check's re-serialization.
    return tamper.transform && ++calls % 2 === 1 ? tamper.transform(svg) : svg;
  } };
});

const { compileSpriteProfile } = await import('./sprite-profile.js');
const { compileSvgProfile } = await import('./svg-profile.js');
const { CompileSelfCheckError, selfCheckIconSvg } = await import('./self-check.js');
const { serializeIconSvg } = await import('@iconforge/export-svg');

const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const project: ProjectV1 = {
  schemaVersion: '1.1', id: id(1), name: 'Self check', revision: 1,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 },
    style: 'filled', stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2,
    defaultPaintToken: 'currentColor', naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [{ name: 'brand', light: '#0057b8' }], components: [], provenance: [],
  exportProfiles: [
    { id: id(4), name: 'web-svg', target: 'svg', options: { precision: 3, sizeAttrs: false, paintMode: 'tokens', metadata: false } },
    { id: id(5), name: 'web-sprite', target: 'sprite', options: { idPrefix: 'if-', precision: 3 } }],
  icons: [{ id: id(2), name: 'box', aliases: [], tags: [], viewBox: [0, 0, 24, 24], variants: [],
    accessibility: { kind: 'informative', label: 'Box' }, provenanceIds: [],
    nodes: [{ id: id(3), type: 'rect', visible: true, locked: false, x: 2, y: 2, width: 20, height: 20, rx: 1, ry: 1,
      fill: { kind: 'token', token: 'brand' } }] }],
};
const options = { precision: 3, sizeAttrs: false, paintMode: 'tokens', metadata: false } as const;

describe('SVG export self-check (COMPILER_EXPORTS: re-parse through the importer)', () => {
  const svg = serializeIconSvg(project, project.icons[0]!, options);

  it('accepts the compiler output, including title, role and token paints', () => {
    expect(svg).toContain('var(--if-brand)');
    expect(selfCheckIconSvg(project, project.icons[0]!, options, svg, 'box.svg')).toEqual([]);
  });

  it('reports a mismatch when re-imported output does not reproduce the emitted bytes (non-canonical number)', () => {
    const diagnostics = selfCheckIconSvg(project, project.icons[0]!, options, svg.replace('width="20"', 'width="20.0"'), 'box.svg');
    expect(diagnostics).toEqual([expect.objectContaining({ code: 'compile.selfcheck.mismatch', path: 'box.svg', severity: 'error' })]);
  });

  it('reports importer rejections (scripts, external references) as reparse failures', () => {
    for (const bad of [svg.replace('<rect', '<script></script><rect'), svg.replace('<rect', '<rect onclick="x()"'),
      svg.replace('fill="var(--if-brand)"', 'fill="url(#x)"')]) {
      expect(selfCheckIconSvg(project, project.icons[0]!, options, bad, 'box.svg'))
        .toEqual([expect.objectContaining({ code: 'compile.selfcheck.reparse-failed' })]);
    }
  });

  it('aborts SVG and sprite compiles without a partial package when the check fails', () => {
    tamper.transform = text => text.replace('width="20"', 'width="20.0"');
    try {
      for (const compile of [() => compileSvgProfile(project, 'web-svg'), () => compileSpriteProfile(project, 'web-sprite')]) {
        let error: unknown;
        try { compile(); } catch (caught) { error = caught; }
        expect(error).toBeInstanceOf(CompileSelfCheckError);
        expect((error as InstanceType<typeof CompileSelfCheckError>).diagnostics[0]!.code).toBe('compile.selfcheck.mismatch');
        expect((error as Error).message).toMatch(/^compile\.selfcheck\.failed: compile\.selfcheck\.mismatch /);
      }
    } finally { tamper.transform = null; }
    expect(compileSvgProfile(project, 'web-svg').artifacts['box.svg']).toBeDefined();
  });
});

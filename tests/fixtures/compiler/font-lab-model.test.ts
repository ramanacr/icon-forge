import { describe, expect, it } from 'vitest';
import { compileFontProfile } from '../../../packages/compiler-core/src/font-profile.js';
import { fontDiagnostics, fontOptionsOf, fontProfileOf, pendingCodepoints, plannedCodepoints } from '../../../apps/web/src/font-lab-model.js';
import { FONT_GOLDEN_CASES } from './font-golden.js';
import { nodeFontPorts } from './node-font.js';

// WU-32: the Font Lab model must agree with the compiler it previews (same codepoints, same conflicts).
describe('Font Lab model agrees with compileFontProfile', () => {
  it('plans the same codepoints the compiler assigns and persists', async () => {
    const ports = await nodeFontPorts();
    for (const [name, golden] of Object.entries(FONT_GOLDEN_CASES)) {
      const project = golden.project;
      const profile = fontProfileOf(project)!;
      const build = await compileFontProfile(project, profile.name, ports);
      const planned = plannedCodepoints(project, fontOptionsOf(project));
      for (const entry of build.glyphs) expect(planned.get(entry.name), `${name}/${entry.name}`).toBe(entry.codepoint);
      expect(pendingCodepoints(project, fontOptionsOf(project)), name).toEqual(build.assignedCodepoints);
    }
  });

  it('flags the conflicts the compiler rejects, before compiling', async () => {
    const ports = await nodeFontPorts();
    const golden = FONT_GOLDEN_CASES['outline-24']!;
    const project = structuredClone(golden.project);
    project.icons[0]!.font = { codepoint: 0xe000, ligature: 'dup-name', glyphName: 'same' };
    project.icons[1]!.font = { codepoint: 0xe000, ligature: 'dup-name', glyphName: 'same' };
    const codes = fontDiagnostics(project, fontOptionsOf(project)).map(item => item.code).sort();
    expect(codes).toEqual(['font.codepoint.duplicate', 'font.glyph-name.duplicate', 'font.ligature.duplicate']);
    await expect(compileFontProfile(project, fontProfileOf(project)!.name, ports)).rejects.toMatchObject({ diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: 'font.codepoint.duplicate' })]) });
  });

  it('flags dashes and duotone layers (unless merged) before compile', () => {
    const project = structuredClone(FONT_GOLDEN_CASES['outline-24']!.project);
    const node = project.icons[0]!.nodes.find(candidate => 'stroke' in candidate && candidate.stroke)!;
    (node as { stroke: { dash?: number[] } }).stroke.dash = [2, 2];
    expect(fontDiagnostics(project, fontOptionsOf(project)).map(item => item.code)).toContain('font.dash-unsupported');
    delete (node as { stroke: { dash?: number[] } }).stroke.dash;
    node.role = 'secondary';
    expect(fontDiagnostics(project, { ...fontOptionsOf(project), mergeLayers: false }).map(item => item.code)).toContain('font.duotone-unsupported');
    expect(fontDiagnostics(project, { ...fontOptionsOf(project), mergeLayers: true }).map(item => item.code)).toEqual(['font.layers-merged']);
  });
});

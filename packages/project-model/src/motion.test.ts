import { describe, expect, it } from 'vitest';
import { MOTION_PRESETS, motionClass, motionCss, motionTiming, strokeLengthBound } from './motion.js';
import type { IconV1, ProjectV1, SceneNodeV1 } from './types.js';
import { assertProject } from './validation.js';

const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const line: SceneNodeV1 = { id: id(50), type: 'line', visible: true, locked: false, x1: 2, y1: 2, x2: 22, y2: 2,
  stroke: { paint: { kind: 'token', token: 'currentColor' }, width: 2, cap: 'round', join: 'round', miterLimit: 4 } };
const icon = (part: number, name: string, nodes: SceneNodeV1[], motion?: IconV1['motion']): IconV1 => ({
  id: id(part), name, aliases: [], tags: [], viewBox: [0, 0, 24, 24], variants: [], nodes,
  accessibility: { kind: 'decorative' }, provenanceIds: [], ...(motion ? { motion } : {}),
});
const project = (icons: IconV1[]): ProjectV1 => ({
  schemaVersion: '1.1', id: id(1), name: 'Motion', revision: 1,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 },
    style: 'outline', stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2,
    defaultPaintToken: 'currentColor', naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [], exportProfiles: [], provenance: [], icons,
});

describe('icon motion', () => {
  it('writes no CSS when no icon moves', () => {
    expect(motionCss(project([icon(2, 'still', [line])]))).toBeNull();
  });

  it('writes keyframes only for presets in use, one rule per icon in name order, and a reduced-motion rule', () => {
    const css = motionCss(project([
      icon(2, 'zeta', [line], { preset: 'spin', durationMs: 1000, repeat: 'infinite' }),
      icon(3, 'alpha', [line], { preset: 'draw-on', durationMs: 600, repeat: 'once' }),
      icon(4, 'still', [line]),
    ]))!;
    expect(css).toContain('@keyframes iconforge-spin{0%{transform:rotate(0deg)}100%{transform:rotate(360deg)}}');
    expect(css).toContain('@keyframes iconforge-draw-on{');
    expect(css).not.toContain('iconforge-pulse');
    expect(css.indexOf('.iconforge-motion-alpha{')).toBeLessThan(css.indexOf('.iconforge-motion-zeta{'));
    expect(css).toContain('.iconforge-motion-alpha{--iconforge-stroke-length:20;stroke-dasharray:20;animation:iconforge-draw-on 600ms ease-in-out 1 both}');
    expect(css).toContain('.iconforge-motion-zeta{animation:iconforge-spin 1000ms linear infinite both;transform-origin:50% 50%}');
    expect(css).toContain('@media (prefers-reduced-motion:reduce){.iconforge-motion-alpha,.iconforge-motion-zeta{animation:none;stroke-dasharray:none}}');
    expect(css).not.toContain('iconforge-motion-still');
    expect(motionCss(project([icon(3, 'alpha', [line], { preset: 'draw-on', durationMs: 600, repeat: 'once' }),
      icon(2, 'zeta', [line], { preset: 'spin', durationMs: 1000, repeat: 'infinite' })]))).toBe(css);
  });

  it('bounds the stroke length from above for every node kind', () => {
    const rect: SceneNodeV1 = { id: id(51), type: 'rect', visible: true, locked: false, x: 0, y: 0, width: 4, height: 3, rx: 0, ry: 0 };
    const path: SceneNodeV1 = { id: id(52), type: 'path', visible: true, locked: false, fillRule: 'nonzero',
      path: [{ start: [0, 0], segments: [{ k: 'L', to: [3, 4] }, { k: 'C', c1: [3, 4], c2: [3, 4], to: [3, 10] }], closed: true }] };
    expect(strokeLengthBound(project([]), icon(2, 'a', [rect]))).toBe(14);
    expect(strokeLengthBound(project([]), icon(2, 'a', [path]))).toBe(5 + 6 + Math.ceil(Math.hypot(3, 10)));
    expect(strokeLengthBound(project([]), icon(2, 'a', []))).toBe(1);
  });

  it('shares its timing with the preview and never loops a one-shot motion', () => {
    expect(motionTiming({ preset: 'pulse', durationMs: 900, repeat: 'once' })).toEqual({ duration: 900, iterations: 1, easing: MOTION_PRESETS.pulse.easing });
    expect(motionTiming({ preset: 'spin', durationMs: 900, repeat: 'infinite' }).iterations).toBe(Number.POSITIVE_INFINITY);
    expect(motionClass('heart-pulse')).toBe('iconforge-motion-heart-pulse');
  });

  it('rejects unknown presets, out-of-range durations and unknown repeats', () => {
    const check = (motion: unknown) => () => assertProject(project([icon(2, 'a', [line], motion as IconV1['motion'])]));
    expect(check({ preset: 'spin', durationMs: 1000, repeat: 'infinite' })).not.toThrow();
    expect(check({ preset: 'wobble', durationMs: 1000, repeat: 'infinite' })).toThrow();
    expect(check({ preset: 'spin', durationMs: 100, repeat: 'infinite' })).toThrow();
    expect(check({ preset: 'spin', durationMs: 1000.5, repeat: 'infinite' })).toThrow();
    expect(check({ preset: 'spin', durationMs: 1000, repeat: 'twice' })).toThrow();
  });
});

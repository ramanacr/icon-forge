import { resolveVariantNodes, instantiateComponentNodes } from './scene-resolve.js';
import type { IconMotionV1, IconV1, MotionPresetV1, ProjectV1, SceneNodeV1 } from './types.js';

/**
 * Ready-made icon motions (schema 1.1). One table drives both the exported `motion.css` and the editor preview, so they
 * cannot drift. Motions are plain CSS: `spin`, `pulse` and `bounce` move the element that carries the class; `draw-on`
 * animates the inherited stroke dash, so it traces strokes in inline SVG and in sprite `use` instances.
 */
export interface MotionKeyframe { offset: number; transform?: string; opacity?: number; strokeDashoffset?: string }
export interface MotionPreset { easing: string; frames: readonly MotionKeyframe[]; transforms: boolean }

export const MOTION_PRESETS: Readonly<Record<MotionPresetV1, MotionPreset>> = {
  spin: { easing: 'linear', transforms: true, frames: [{ offset: 0, transform: 'rotate(0deg)' }, { offset: 1, transform: 'rotate(360deg)' }] },
  pulse: { easing: 'ease-in-out', transforms: true, frames: [
    { offset: 0, transform: 'scale(1)', opacity: 1 }, { offset: 0.5, transform: 'scale(0.85)', opacity: 0.6 }, { offset: 1, transform: 'scale(1)', opacity: 1 }] },
  bounce: { easing: 'ease-in-out', transforms: true, frames: [
    { offset: 0, transform: 'translateY(0)' }, { offset: 0.5, transform: 'translateY(-12%)' }, { offset: 1, transform: 'translateY(0)' }] },
  'draw-on': { easing: 'ease-in-out', transforms: false, frames: [
    { offset: 0, strokeDashoffset: 'var(--iconforge-stroke-length)' }, { offset: 1, strokeDashoffset: '0' }] },
};

const hypot = (ax: number, ay: number, bx: number, by: number): number => Math.hypot(bx - ax, by - ay);

/**
 * An upper bound, in the node's own user units, of the longest stroke an icon draws: a path's control polygon is never
 * shorter than its curve, an ellipse is bounded by its bounding box perimeter, and transforms do not matter because a
 * dash pattern is measured in the element's own coordinates. Rounded up to a whole unit.
 */
export function strokeLengthBound(project: ProjectV1, icon: IconV1): number {
  let longest = 0;
  const visit = (nodes: readonly SceneNodeV1[], depth: number): void => {
    for (const node of nodes) {
      let length = 0;
      if (node.type === 'group') { visit(node.children, depth); continue; }
      if (node.type === 'instance') { if (depth < 8) visit(instantiateComponentNodes(project, node), depth + 1); continue; }
      if (node.type === 'line') length = hypot(node.x1, node.y1, node.x2, node.y2);
      else if (node.type === 'rect') length = 2 * (node.width + node.height);
      else if (node.type === 'ellipse') length = 4 * (node.rx + node.ry);
      else if (node.type === 'polyline') {
        for (let index = 2; index + 1 < node.points.length; index += 2) length += hypot(node.points[index - 2]!, node.points[index - 1]!, node.points[index]!, node.points[index + 1]!);
        if (node.closed && node.points.length >= 4) length += hypot(node.points.at(-2)!, node.points.at(-1)!, node.points[0]!, node.points[1]!);
      } else {
        for (const subpath of node.path) {
          let [x, y] = subpath.start;
          let sub = 0;
          for (const segment of subpath.segments) {
            const points = segment.k === 'L' ? [segment.to] : segment.k === 'Q' ? [segment.c, segment.to] : [segment.c1, segment.c2, segment.to];
            for (const [px, py] of points) { sub += hypot(x, y, px, py); [x, y] = [px, py]; }
          }
          if (subpath.closed) sub += hypot(x, y, subpath.start[0], subpath.start[1]);
          length = Math.max(length, sub);
        }
      }
      longest = Math.max(longest, length);
    }
  };
  visit(icon.nodes, 0);
  for (const variant of icon.variants) visit(resolveVariantNodes(icon, variant.id), 0);
  return Math.max(1, Math.ceil(longest));
}

/** The CSS class an icon's motion is attached to in every export. */
export const motionClass = (iconName: string): string => `iconforge-motion-${iconName}`;

const keyframesName = (preset: MotionPresetV1): string => `iconforge-${preset}`;

function frameCss(frame: MotionKeyframe): string {
  const parts: string[] = [];
  if (frame.transform !== undefined) parts.push(`transform:${frame.transform}`);
  if (frame.opacity !== undefined) parts.push(`opacity:${frame.opacity}`);
  if (frame.strokeDashoffset !== undefined) parts.push(`stroke-dashoffset:${frame.strokeDashoffset}`);
  return `${Number((frame.offset * 100).toFixed(3))}%{${parts.join(';')}}`;
}

/** The `animation` shorthand for a motion, shared by the CSS and the editor preview. */
export function motionTiming(motion: IconMotionV1): { duration: number; iterations: number; easing: string } {
  return { duration: motion.durationMs, iterations: motion.repeat === 'once' ? 1 : Number.POSITIVE_INFINITY, easing: MOTION_PRESETS[motion.preset].easing };
}

/**
 * `motion.css` for every icon with a motion, sorted by icon name, or null when no icon moves. Deterministic text: keyframes
 * only for presets in use, one rule per icon, and a reduced-motion rule that turns every motion off.
 */
export function motionCss(project: ProjectV1): string | null {
  const moving = project.icons.filter(icon => icon.motion).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (!moving.length) return null;
  const presets = [...new Set(moving.map(icon => icon.motion!.preset))].sort();
  const lines = [
    '/* IconForge motion. Add the class to the element that shows the icon: <svg>, <img> or the <svg> around a sprite <use>.',
    '   draw-on traces strokes only in inline SVG and sprite <use>; in <img> it shows the icon still. */',
    ...presets.map(preset => `@keyframes ${keyframesName(preset)}{${MOTION_PRESETS[preset].frames.map(frameCss).join('')}}`),
  ];
  for (const icon of moving) {
    const motion = icon.motion!;
    const preset = MOTION_PRESETS[motion.preset];
    const count = motion.repeat === 'once' ? '1' : 'infinite';
    const declarations = [`animation:${keyframesName(motion.preset)} ${motion.durationMs}ms ${preset.easing} ${count} both`];
    if (preset.transforms) declarations.push('transform-origin:50% 50%');
    else {
      const length = strokeLengthBound(project, icon);
      declarations.unshift(`--iconforge-stroke-length:${length}`, `stroke-dasharray:${length}`);
    }
    lines.push(`.${motionClass(icon.name)}{${declarations.join(';')}}`);
  }
  lines.push(`@media (prefers-reduced-motion:reduce){${moving.map(icon => `.${motionClass(icon.name)}`).join(',')}{animation:none;stroke-dasharray:none}}`);
  return `${lines.join('\n')}\n`;
}

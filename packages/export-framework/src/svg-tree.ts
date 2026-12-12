/**
 * Strict reader for the compiler's own canonical SVG (COMPILER_EXPORTS "Framework packages": generators consume compiled
 * SVG output, never editor internals). It accepts only what `@iconforge/export-svg` writes: one root `svg`, the drawing
 * elements below, double-quoted attributes with the five XML entities, an optional `<title>` and no other text. Anything
 * else is an error, so a generator can never pass unexpected markup on to a component.
 */
export interface SvgNode {
  tag: string;
  attrs: [name: string, value: string][];
  children: SvgNode[];
}

export interface SvgRoot {
  viewBox: string;
  children: SvgNode[];
}

const DRAWING = new Set(['g', 'path', 'rect', 'ellipse', 'circle', 'line', 'polyline', 'polygon']);
const ROOT_ATTRS = new Set(['xmlns', 'viewBox', 'width', 'height', 'aria-hidden', 'role']);
const ATTR = new Set([
  'd', 'x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2', 'points', 'transform', 'opacity',
  'fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-dasharray', 'stroke-opacity',
]);
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(value: string): string {
  return value.replace(/&([a-z]+);/g, (whole, name: string) => {
    const character = ENTITY[name];
    if (character === undefined) throw new TypeError('framework.svg-invalid');
    return character;
  });
}

export function parseCanonicalSvg(source: string): SvgRoot {
  const text = source.endsWith('\n') ? source.slice(0, -1) : source;
  let index = 0;
  const fail = (): never => { throw new TypeError('framework.svg-invalid'); };
  const tag = (): { name: string; attrs: [string, string][]; selfClosing: boolean } => {
    const match = /^<([a-zA-Z]+)((?: [a-zA-Z][a-zA-Z0-9:-]*="[^"<]*")*)(\/?)>/.exec(text.slice(index));
    if (!match) return fail();
    index += match[0].length;
    const attrs: [string, string][] = [];
    for (const part of match[2]!.matchAll(/ ([a-zA-Z][a-zA-Z0-9:-]*)="([^"<]*)"/g)) {
      if (attrs.some(([name]) => name === part[1])) fail();
      attrs.push([part[1]!, decode(part[2]!)]);
    }
    return { name: match[1]!, attrs, selfClosing: match[3] === '/' };
  };
  const close = (name: string): void => {
    const end = `</${name}>`;
    if (!text.startsWith(end, index)) fail();
    index += end.length;
  };
  const children = (parent: string): SvgNode[] => {
    const nodes: SvgNode[] = [];
    while (!text.startsWith(`</${parent}>`, index)) {
      if (index >= text.length) fail();
      const open = tag();
      if (!DRAWING.has(open.name)) fail();
      for (const [name] of open.attrs) if (!ATTR.has(name)) fail();
      if (open.name === 'g') {
        if (open.selfClosing) fail();
        nodes.push({ tag: 'g', attrs: open.attrs, children: children('g') });
        close('g');
      } else {
        if (!open.selfClosing) fail();
        nodes.push({ tag: open.name, attrs: open.attrs, children: [] });
      }
    }
    return nodes;
  };
  const root = tag();
  if (root.name !== 'svg' || root.selfClosing) fail();
  for (const [name] of root.attrs) if (!ROOT_ATTRS.has(name)) fail();
  const xmlns = root.attrs.find(([name]) => name === 'xmlns')?.[1];
  const viewBox = root.attrs.find(([name]) => name === 'viewBox')?.[1];
  if (xmlns !== 'http://www.w3.org/2000/svg' || !viewBox || !/^-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+$/.test(viewBox)) fail();
  if (text.startsWith('<title>', index)) {
    const end = text.indexOf('</title>', index);
    if (end < 0 || text.slice(index + 7, end).includes('<')) fail();
    index = end + 8;
  }
  const nodes = children('svg');
  close('svg');
  if (index !== text.length) fail();
  return { viewBox: viewBox!, children: nodes };
}

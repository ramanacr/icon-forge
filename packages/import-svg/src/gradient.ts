import { namedError, safeReferenceId } from './errors.js';
import { linearToHex, parseColor } from './color.js';
import type { ImportConversion } from './conversions.js';
import { atElement, elementPositions, type SvgElement } from './xml-reader.js';

/**
 * Gradient flattening (ADR-028). A `fill`/`stroke` of `url(#id)` that resolves to an in-document `linearGradient` or
 * `radialGradient` becomes one flat colour: the offset-span-weighted average of the stops in linear-light sRGB
 * (premultiplied by stop alpha), quantized back to 8-bit sRGB. Gradient geometry (x1…fr, units, transform, spread) is
 * not used: the result is a single colour by design. Gradients never render on their own, so they are removed after.
 */

export const GRADIENTS = new Set(['linearGradient', 'radialGradient']);
/** Per gradient, after `href` inheritance. Above this the file is rejected (`import.gradient-stop-limit`). */
export const MAX_GRADIENT_STOPS = 256;
/** A local paint reference: `url(#id)`, optionally quoted. Anything else in a paint `url()` stays rejected. */
export const PAINT_REFERENCE = /^\s*url\(\s*(['"]?)#([^\s#()'"]+)\1\s*\)\s*$/;

interface Stop { offset: number; linear: [number, number, number]; alpha: number }

function href(node: SvgElement): string | undefined {
  return node.attributes.href ?? node.attributes['xlink:href'];
}

/** The stops a gradient uses: its own, else those inherited through `href` (in-document only, cycles rejected). */
function inheritedStops(gradient: SvgElement, ids: ReadonlyMap<string, SvgElement>): SvgElement[] {
  const seen = new Set<SvgElement>();
  let current = gradient;
  for (;;) {
    seen.add(current);
    const stops = current.children.filter(child => child.name === 'stop');
    if (stops.length) return stops;
    const reference = href(current);
    if (reference === undefined) return [];
    const target = /^#([^\s#]+)$/.exec(reference)?.[1];
    const next = target === undefined ? undefined : ids.get(target);
    if (!next || !GRADIENTS.has(next.name) || seen.has(next)) {
      const from = current;
      return atElement(from, () => {
        throw namedError('import.gradient-reference-invalid', from.name, 'href', target === undefined ? {} : { ref: target });
      });
    }
    current = next;
  }
}

function stopNumber(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  const number = trimmed.endsWith('%') ? Number(trimmed.slice(0, -1)) / 100 : Number(trimmed);
  if (!Number.isFinite(number)) throw new TypeError('import.number-invalid');
  return number < 0 ? 0 : number > 1 ? 1 : number;
}

function readStops(elements: readonly SvgElement[]): Stop[] {
  if (elements.length > MAX_GRADIENT_STOPS) throw new TypeError('import.gradient-stop-limit');
  let previous = 0;
  return elements.map(element => atElement(element, () => {
    // SVG: each offset is clamped to [0, 1] and to at least the previous stop's offset.
    const offset = Math.max(previous, stopNumber(element.attributes.offset, 0));
    previous = offset;
    const colorValue = element.attributes['stop-color'] ?? 'black';
    const color = parseColor(colorValue);
    if (!color) throw namedError('import.paint-unsupported', 'stop', 'stop-color', { value: 'colour-syntax' });
    return { offset, linear: color.linear, alpha: color.alpha * stopNumber(element.attributes['stop-opacity'], 1) };
  }));
}

/**
 * Average of the piecewise-linear gradient over [0, 1]: each stop weighs half of each neighbouring span, plus the
 * padded span before the first or after the last stop. Colour is averaged premultiplied by alpha.
 */
export function averageStops(stops: readonly Stop[]): string {
  let alpha = 0;
  const premultiplied: [number, number, number] = [0, 0, 0];
  const straight: [number, number, number] = [0, 0, 0];
  const last = stops.length - 1;
  for (const [index, stop] of stops.entries()) {
    const before = index === 0 ? stop.offset : (stop.offset - stops[index - 1]!.offset) / 2;
    const after = index === last ? 1 - stop.offset : (stops[index + 1]!.offset - stop.offset) / 2;
    const weight = before + after;
    alpha += weight * stop.alpha;
    for (let channel = 0; channel < 3; channel++) {
      premultiplied[channel] = premultiplied[channel]! + weight * stop.alpha * stop.linear[channel]!;
      straight[channel] = straight[channel]! + weight * stop.linear[channel]!;
    }
  }
  const linear = alpha > 0 ? premultiplied.map(channel => channel / alpha) as [number, number, number] : straight;
  return linearToHex(linear, alpha > 1 ? 1 : alpha);
}

/**
 * Replace every gradient paint reference with its flat colour, record each replacement, and remove gradient elements.
 * A reference to a missing id or to a non-gradient element is rejected with a value-level `import.url-unsupported`.
 */
export function flattenGradients(root: SvgElement, ids: ReadonlyMap<string, SvgElement>, conversions: ImportConversion[]): void {
  const resolved = new Map<SvgElement, string>();
  const colourOf = (gradient: SvgElement): string => {
    const cached = resolved.get(gradient);
    if (cached !== undefined) return cached;
    const stops = readStops(inheritedStops(gradient, ids));
    const colour = stops.length ? averageStops(stops) : 'none';
    resolved.set(gradient, colour);
    return colour;
  };
  const visit = (node: SvgElement): void => {
    atElement(node, () => {
      for (const attribute of ['fill', 'stroke'] as const) {
        const value = node.attributes[attribute];
        const id = value === undefined ? undefined : PAINT_REFERENCE.exec(value)?.[2];
        if (id === undefined) continue;
        const target = ids.get(id);
        const ref = safeReferenceId(id);
        if (!target) {
          throw namedError('import.url-unsupported', node.name, attribute, { value: 'paint-reference-missing', ...(ref ? { ref } : {}) });
        }
        if (!GRADIENTS.has(target.name)) {
          throw namedError('import.url-unsupported', node.name, attribute,
            { value: 'paint-reference-target', target: target.name, ...(ref ? { ref } : {}) });
        }
        const colour = colourOf(target);
        node.attributes[attribute] = colour;
        const position = elementPositions.get(node);
        conversions.push({ code: 'import.converted.gradient-to-flat', element: node.name, attribute,
          ...(position ? { line: position.line, column: position.column } : {}),
          from: ref ? `url(#${ref})` : 'url(…)', to: colour });
      }
    });
    node.children = node.children.filter(child => !GRADIENTS.has(child.name));
    node.children.forEach(visit);
  };
  visit(root);
}

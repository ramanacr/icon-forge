import { ImportError, locateError, namedError, safeReferenceId, type ImportItem, type ImportValueClass } from './errors.js';
import { atElement, elementPositions, readSvgXml, resolveImportLimits, type ImportLimits, type SvgElement } from './xml-reader.js';
import type { ImportConversion } from './conversions.js';
import { flattenGradients, GRADIENTS, PAINT_REFERENCE } from './gradient.js';

export interface ImportPolicy {
  /**
   * Strict import (CLI `--strict`, MCP `strict: true`): the pre-ADR-028 behaviour. Gradients and render-neutral
   * attributes are rejected instead of converted or dropped.
   */
  strict?: boolean;
}

/** The gradient pass, passed in by `parseSvgAst` only, so the export self-check bundles do not carry it. */
type Flatten = typeof flattenGradients;

/** The conversions recorded for an expanded AST (kept outside the data-only AST, like source positions). */
export const astConversions = new WeakMap<SvgElement, ImportConversion[]>();

/**
 * Render-neutral presentation attributes (ADR-028): they do not change the painted pixels of a static icon, so a lenient
 * import drops them and reports each one. Anything not listed keeps its current treatment.
 */
export const RENDER_NEUTRAL_ATTRIBUTES: ReadonlySet<string> = new Set(['pointer-events', 'cursor', 'color-interpolation',
  'color-rendering', 'text-rendering', 'image-rendering', 'enable-background']);
/** Attributes read only on gradient and stop elements (removed after flattening). */
const gradientAttributes = new Set(['gradientUnits', 'gradientTransform', 'spreadMethod', 'fx', 'fy', 'fr', 'offset',
  'stop-color', 'stop-opacity']);

const elements = new Set(['svg', 'g', 'defs', 'symbol', 'use', 'clipPath', 'rect', 'circle', 'ellipse',
  'line', 'polyline', 'polygon', 'path']);
const attributes = new Set(['id', 'viewBox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'points', 'd', 'transform', 'fill', 'fill-rule', 'fill-opacity',
  'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-opacity', 'stroke-dasharray', 'opacity', 'href', 'xlink:href', 'preserveAspectRatio',
  'clip-path', 'clip-rule', 'clipPathUnits', 'data-if-id']);
/** Live SVG editor ID hint: only a v7 UUID is accepted, and the canonicalizer honors it only for ids the caller allows. */
const hintPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Only a local fragment reference; any other `url()` stays forbidden. */
const clipReference = /^\s*(?:none|url\(#[^\s#()'"]+\))\s*$/;
/** Reported explicitly (SECURITY_AND_LICENSING: mask/filter are rejected and the original is preserved). */
const reported: Record<string, string> = { mask: 'import.mask-unsupported', filter: 'import.filter-unsupported' };
const aspectPattern = /^\s*(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max))(?:\s+(?:meet|slice))?\s*$/;
const singleNumbers = new Set(['width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy',
  'r', 'rx', 'ry', 'stroke-width', 'stroke-miterlimit', 'fill-opacity', 'stroke-opacity', 'opacity', 'fx', 'fy', 'fr',
  'offset', 'stop-opacity']);
const percentageLengths = new Set(['width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'stroke-width', 'fx', 'fy', 'fr', 'offset']);
const numberPattern = /[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/g;
const commandPattern = /^[MLHVCSQTAZmlhvcsqtaz,\s]*$/;
const styleProperties = new Set(['fill', 'stroke', 'fill-rule', 'fill-opacity', 'stroke-opacity',
  'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'opacity', 'clip-rule']);

function inlineStyle(value: string, lenient: boolean): Record<string, string> {
  const declarations: Record<string, string> = {};
  if (/[\\{}]|\/\*|\*\/|url\s*\(|var\s*\(|@import|javascript\s*:|data\s*:/i.test(value)) {
    throw new TypeError('import.style-unsupported');
  }
  for (const declaration of value.split(';')) {
    if (!declaration.trim()) continue;
    const separator = declaration.indexOf(':');
    if (separator < 0) throw new TypeError('import.style-unsupported');
    const name = declaration.slice(0, separator).trim();
    const setting = declaration.slice(separator + 1).trim();
    const allowed = styleProperties.has(name)
      || lenient && (RENDER_NEUTRAL_ATTRIBUTES.has(name) || name === 'stop-color' || name === 'stop-opacity');
    if (!allowed || !setting || Object.hasOwn(declarations, name)) {
      throw new TypeError('import.style-unsupported');
    }
    declarations[name] = setting;
  }
  return declarations;
}

function checkNumbers(value: string, kind: 'single' | 'list' | 'path', maxCoordinate: number): void {
  if (kind === 'path') {
    if (/,\s*,/.test(value) || /,\s*$/.test(value)) throw new TypeError('import.number-invalid');
    // A local regex: a shared global one would leak `lastIndex` into later `matchAll` calls after a throw.
    const pattern = new RegExp(numberPattern.source, 'g');
    let end = 0;
    let found = false;
    for (let match = pattern.exec(value); match !== null; match = pattern.exec(value)) {
      const gap = value.slice(end, match.index);
      if (!commandPattern.test(gap)) throw new TypeError('import.number-invalid');
      const number = Number(match[0]);
      if (!Number.isFinite(number) || Math.abs(number) > maxCoordinate) throw new TypeError('import.coordinate-limit');
      end = pattern.lastIndex;
      found = true;
    }
    const tail = value.slice(end);
    if (!found || !commandPattern.test(tail)) throw new TypeError('import.number-invalid');
    return;
  }
  const numbers = [...value.matchAll(numberPattern)];
  const remaining = value.replace(numberPattern, '');
  if ((kind === 'single' && (numbers.length !== 1 || remaining.trim()))
    || (kind === 'list' && (!numbers.length || !/^[,\s]*$/.test(remaining)))) {
    throw new TypeError('import.number-invalid');
  }
  if (kind === 'list') {
    let end = 0;
    for (const [index, match] of numbers.entries()) {
      const gap = value.slice(end, match.index);
      if (index === 0 ? !/^\s*$/.test(gap)
        : gap === '' ? !/^[+-]/.test(match[0]) : !/^(?:\s+|\s*,\s*)$/.test(gap)) {
        throw new TypeError('import.number-invalid');
      }
      end = match.index! + match[0].length;
    }
    if (!/^\s*$/.test(value.slice(end))) throw new TypeError('import.number-invalid');
  }
  for (const match of numbers) {
    const number = Number(match[0]);
    if (!Number.isFinite(number) || Math.abs(number) > maxCoordinate) throw new TypeError('import.coordinate-limit');
  }
}

function checkTransform(value: string, maxCoordinate: number): void {
  const counts: Record<string, readonly number[]> = {
    matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1],
  };
  const operation = /([A-Za-z]+)\s*\(([^()]*)\)/g;
  let end = 0;
  let found = false;
  for (const match of value.matchAll(operation)) {
    if (!/^[,\s]*$/.test(value.slice(end, match.index))) throw new TypeError('import.transform-invalid');
    const args = match[2]!;
    checkNumbers(args, 'list', maxCoordinate);
    if (!counts[match[1]!]?.includes([...args.matchAll(numberPattern)].length)) {
      throw new TypeError('import.transform-invalid');
    }
    end = match.index! + match[0].length;
    found = true;
  }
  if (!found || !/^[,\s]*$/.test(value.slice(end))) throw new TypeError('import.transform-invalid');
}

/** Unsupported elements and attributes are collected (in document order) so one failure reports them all. */
const MAX_COLLECTED = 50;

type Report = (error: ImportError) => void;

interface Walk { ids: Map<string, SvgElement>; limits: ImportLimits; soft: ImportError[]; strict: boolean; dropped: ImportConversion[] }

function validate(node: SvgElement, walk: Walk, parent?: SvgElement): void {
  const report: Report = error => { if (walk.soft.length < MAX_COLLECTED) walk.soft.push(locateError(error, elementPositions.get(node)) as ImportError); };
  const descend = atElement(node, () => validateElement(node, walk, report, parent));
  if (descend) for (const child of node.children) validate(child, walk, node);
}

/** The class of a rejected `url()`, script-scheme or `data:` value, so the message names it without echoing the value. */
function urlValueClass(name: string, value: string, strict: boolean): { value: ImportValueClass; ref?: string } {
  if (/javascript\s*:/i.test(value)) return { value: 'javascript-url' };
  if (/data\s*:/i.test(value)) return { value: 'data-url' };
  const local = PAINT_REFERENCE.exec(value)?.[2];
  if (local !== undefined && strict && (name === 'fill' || name === 'stroke')) {
    const ref = safeReferenceId(local);
    return { value: 'paint-reference', ...(ref ? { ref } : {}) };
  }
  const target = /url\(\s*(['"]?)([^'")]*)\1\s*\)/i.exec(value)?.[2]?.trim();
  return { value: target && !target.startsWith('#') ? 'external-url' : 'url' };
}

/** Validate one element; false when the element itself is unsupported, so its subtree is not walked (reported once). */
function validateElement(node: SvgElement, walk: Walk, report: Report, parent?: SvgElement): boolean {
  const { ids, limits, strict } = walk;
  if (Object.hasOwn(reported, node.name)) { report(namedError(reported[node.name]!, node.name)); return false; }
  const gradientElement = !strict && (GRADIENTS.has(node.name) || node.name === 'stop' && parent !== undefined && GRADIENTS.has(parent.name));
  if (!elements.has(node.name) && !gradientElement) { report(namedError('import.element-unsupported', node.name)); return false; }
  if (node.attributes.style !== undefined) {
    const { style, ...presentation } = node.attributes;
    node.attributes = { ...presentation, ...inlineStyle(style, !strict) };
  }
  for (const [name, value] of Object.entries(node.attributes)) {
    if (Object.hasOwn(reported, name)) { report(namedError(reported[name]!, node.name, name)); continue; }
    if (!strict && RENDER_NEUTRAL_ATTRIBUTES.has(name)) {
      delete node.attributes[name];
      const position = elementPositions.get(node);
      walk.dropped.push({ code: 'import.dropped.attribute', element: node.name, attribute: name,
        ...(position ? { line: position.line, column: position.column } : {}) });
      continue;
    }
    if (name.toLowerCase().startsWith('on') || !(attributes.has(name) || gradientElement && gradientAttributes.has(name))) {
      report(namedError('import.attribute-unsupported', node.name, name));
      continue;
    }
    if (name === 'data-if-id') {
      if (!hintPattern.test(value)) throw new TypeError('import.id-hint-invalid');
    } else if (name === 'clip-path') {
      if (!clipReference.test(value)) throw new TypeError('import.clip-reference-invalid');
    } else if (!strict && (name === 'fill' || name === 'stroke') && PAINT_REFERENCE.test(value)) {
      // A local paint reference: resolved (gradient) or rejected with a value-level reason by `flattenGradients`.
    } else if (/url\s*\(|javascript\s*:|data\s*:|@import/i.test(value)) {
      report(namedError('import.url-unsupported', node.name, name, urlValueClass(name, value, strict)));
      continue;
    }
    if (name === 'href' || name === 'xlink:href') {
      if ((node.name !== 'use' && !(gradientElement && node.name !== 'stop')) || !/^#[^\s#]+$/.test(value)) {
        throw new TypeError('import.reference-invalid');
      }
    }
    if (name === 'gradientUnits' && value !== 'userSpaceOnUse' && value !== 'objectBoundingBox'
      || name === 'spreadMethod' && value !== 'pad' && value !== 'reflect' && value !== 'repeat') {
      throw new TypeError('import.number-invalid');
    }
    if (name === 'gradientTransform') checkTransform(value, limits.coordinates);
    if (singleNumbers.has(name)) {
      if (value.endsWith('%') && percentageLengths.has(name)
        && !(node.name === 'svg' && (name === 'width' || name === 'height'))) {
        checkNumbers(value.slice(0, -1), 'single', limits.coordinates);
      } else if (node.name === 'svg' && (name === 'width' || name === 'height') && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?px$/.test(value)) {
        checkNumbers(value.slice(0, -2), 'single', limits.coordinates);
      } else checkNumbers(value, 'single', limits.coordinates);
    }
    if (name === 'viewBox' || name === 'points' || name === 'stroke-dasharray' && value.trim() !== 'none') {
      checkNumbers(value, 'list', limits.coordinates);
      if (name === 'viewBox' && [...value.matchAll(numberPattern)].length !== 4) throw new TypeError('import.number-invalid');
      if (name === 'points' && [...value.matchAll(numberPattern)].length % 2) throw new TypeError('import.number-invalid');
    }
    if (name === 'preserveAspectRatio' && !aspectPattern.test(value)) throw new TypeError('import.aspect-unsupported');
    if (name === 'd') checkNumbers(value, 'path', limits.coordinates);
    if (name === 'transform') checkTransform(value, limits.coordinates);
  }
  const id = node.attributes.id;
  if (id !== undefined) {
    if (!id || /\s/.test(id) || ids.has(id)) throw new TypeError('import.id-invalid');
    ids.set(id, node);
  }
  if (node.name === 'use') {
    const href = node.attributes.href ?? node.attributes['xlink:href'];
    if (!href || (node.attributes.href && node.attributes['xlink:href']
      && node.attributes.href !== node.attributes['xlink:href'])) throw new TypeError('import.reference-invalid');
    if (node.children.length) throw new TypeError('import.use-children');
  }
  if (gradientElement && node.name !== 'stop') {
    for (const child of node.children) {
      // Unknown names are reported when the walk reaches them; known shapes would otherwise pass silently.
      if (child.name !== 'stop' && elements.has(child.name)) report(locateError(namedError('import.element-unsupported', child.name), elementPositions.get(child)) as ImportError);
    }
  }
  return true;
}

function withItems(soft: readonly ImportError[]): ImportError {
  const first = soft[0]!;
  const items = soft.map((error): ImportItem => ({
    code: error.message, kind: error.detail.attribute === undefined ? 'element' : 'attribute',
    name: error.detail.attribute ?? error.detail.element ?? '',
    ...(error.detail.attribute === undefined || error.detail.element === undefined ? {} : { element: error.detail.element }),
    ...(error.line === undefined ? {} : { line: error.line }), ...(error.column === undefined ? {} : { column: error.column }),
  }));
  return new ImportError(first.message, first.line, first.column, { ...first.detail, items, total: soft.length });
}

function cloneWithPositions(node: SvgElement): SvgElement {
  const copy = { name: node.name, attributes: { ...node.attributes }, children: node.children.map(cloneWithPositions) };
  const position = elementPositions.get(node);
  if (position) elementPositions.set(copy, position);
  return copy;
}

/**
 * Data-only import AST. `use-instance` retains placement attributes for later canonical conversion. Conversions made on
 * the way (gradients flattened, render-neutral attributes dropped) are available from `astConversions`.
 */
export function parseSvgAst(source: string, requestedLimits: Partial<ImportLimits> = {}, policy: ImportPolicy = {}): SvgElement {
  const limits = resolveImportLimits(requestedLimits);
  return validateSvgAst(readSvgXml(source, limits), limits, policy, policy.strict ? undefined : flattenGradients);
}

/**
 * Allowlist validation, gradient flattening (when `flatten` is given) and `use` expansion for an already-read XML tree.
 * Without `flatten` a gradient paint reference is left in place and the canonicalizer rejects it.
 */
export function validateSvgAst(root: SvgElement, limits: ImportLimits, policy: ImportPolicy = {}, flatten?: Flatten): SvgElement {
  const ids = new Map<string, SvgElement>();
  const soft: ImportError[] = [];
  const dropped: ImportConversion[] = [];
  const strict = policy.strict === true;
  // A hard failure after an unsupported item would hide it; the unsupported item came first in the document.
  try { validate(root, { ids, limits, soft, strict, dropped }); } catch (error) { if (!soft.length) throw error; }
  if (soft.length) throw withItems(soft);
  const conversions: ImportConversion[] = [];
  if (!strict) flatten?.(root, ids, conversions);
  conversions.push(...dropped);
  let expandedCount = 0;
  const expand = (node: SvgElement, chain: readonly string[], depth: number): SvgElement => {
    const expanded = atElement(node, () => expandElement(node, chain, depth));
    const position = elementPositions.get(node);
    if (position) elementPositions.set(expanded, position);
    return expanded;
  };
  const expandElement = (node: SvgElement, chain: readonly string[], depth: number): SvgElement => {
    if (node.name === 'use') {
      const href = node.attributes.href ?? node.attributes['xlink:href']!;
      const id = href.slice(1);
      if (chain.includes(id)) throw new TypeError('import.use-cycle');
      if (depth >= limits.useDepth) throw new TypeError('import.use-depth');
      const target = ids.get(id);
      if (!target) throw new TypeError('import.use-missing');
      if (target.name === 'clipPath' || GRADIENTS.has(target.name) || target.name === 'stop') throw new TypeError('import.reference-invalid');
      const { href: _href, 'xlink:href': _xlinkHref, ...placement } = node.attributes;
      if (++expandedCount > limits.expandedNodes) throw new TypeError('import.use-limit');
      return { name: 'use-instance', attributes: placement,
        children: [expand(target, [...chain, id], depth + 1)] };
    }
    if (chain.length && ++expandedCount > limits.expandedNodes) throw new TypeError('import.use-limit');
    return { name: node.name, attributes: { ...node.attributes },
      children: node.name === 'defs' && chain.length === 0
        ? node.children.map(cloneWithPositions) : node.children.map(child => expand(child, chain, depth)) };
  };
  const expanded = expand(root, [], 0);
  astConversions.set(expanded, conversions);
  return expanded;
}

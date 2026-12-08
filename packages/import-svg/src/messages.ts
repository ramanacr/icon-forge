import { ImportError, sanitizeDetail, sanitizeName, type ImportDetail, type ImportItem } from './errors.js';

/**
 * One friendly message table for every `import.*` code, shared by every import surface: the picker (Import SVG and
 * Import existing set), the live SVG source editor, the CLI and the MCP/WebMCP tools. UX_FLOWS "Live SVG editor": no
 * opaque "invalid SVG"; show the unsupported construct, why, and a safe remediation. Text is plain text only.
 */

const CONVERTIBLE_GRADIENTS = new Set(['linearGradient', 'radialGradient']);
const GRADIENT_ELEMENTS = new Set([...CONVERTIBLE_GRADIENTS, 'meshgradient', 'meshGradient']);
const FLAT_COLOUR = 'icons use flat colours — replace it with a single fill colour';
const STRICT_GRADIENT = 'Strict import rejects gradients; without strict mode IconForge replaces it with a flat colour and tells you.';

const ELEMENT_HINTS: Record<string, string> = {
  pattern: `A <pattern> fill is not supported; ${FLAT_COLOUR}.`,
  script: 'Scripts are never imported. Remove the <script> element.',
  foreignObject: 'Embedded HTML (<foreignObject>) is never imported. Remove it.',
  image: 'Embedded or linked images are not supported. Icons are vector shapes only; trace the image into paths first.',
  text: 'Text is not supported. Convert the text to outlines (paths) in your vector editor first.',
  tspan: 'Text is not supported. Convert the text to outlines (paths) in your vector editor first.',
  style: 'Style sheets are not supported. Use plain fill and stroke attributes instead.',
  title: 'Remove the <title> element; IconForge keeps names and accessibility text separately.',
  desc: 'Remove the <desc> element; IconForge keeps names and accessibility text separately.',
  metadata: 'Remove the <metadata> element; it carries no drawing.',
  animate: 'Animation is not supported. Export a static frame.',
  animateTransform: 'Animation is not supported. Export a static frame.',
  animateMotion: 'Animation is not supported. Export a static frame.',
  set: 'Animation is not supported. Export a static frame.',
  a: 'Links are not supported. Remove the <a> element and keep its shapes.',
  switch: 'Conditional content (<switch>) is not supported. Keep only the shapes you want.',
  marker: 'Markers are not supported. Draw the marker shapes as part of the path.',
};

const ATTRIBUTE_HINTS: Record<string, string> = {
  class: 'Class names need a style sheet, which is not supported. Use fill and stroke attributes instead.',
  style: 'Only fill, stroke and a few related properties are allowed in a style attribute.',
  mask: 'Masks are not supported.',
  filter: 'Filters are not supported.',
};

/** Where an unsupported construct is, for example `<path> fill`. */
function nameOf(item: ImportItem): string {
  return item.kind === 'element' ? `<${item.name}>` : `"${item.name}"${item.element ? ` on <${item.element}>` : ''}`;
}

type Message = string | ((detail: ImportDetail) => string);

function elementUnsupported(detail: ImportDetail): string {
  const name = detail.element ? sanitizeName(detail.element) : '';
  if (!name) return 'This element is not allowed in icons. Remove it, or replace it with plain shapes and paths.';
  if (GRADIENT_ELEMENTS.has(name)) {
    return `<${name}> is a gradient: ${FLAT_COLOUR}.${CONVERTIBLE_GRADIENTS.has(name) ? ` ${STRICT_GRADIENT}` : ''}`;
  }
  if (name === 'stop') return 'A <stop> belongs inside a <linearGradient> or <radialGradient>. Remove it, or move it into the gradient.';
  return ELEMENT_HINTS[name] ?? `<${name}> is not allowed in icons. Remove it, or replace it with plain shapes and paths.`;
}

function attributeUnsupported(detail: ImportDetail): string {
  const attribute = detail.attribute ? sanitizeName(detail.attribute) : '';
  const element = detail.element ? sanitizeName(detail.element) : '';
  if (!attribute) return 'This attribute is not allowed in icons. Remove it.';
  const where = element ? ` on <${element}>` : '';
  if (/^on/i.test(attribute)) return `The "${attribute}" event handler${where} is never imported. Remove it.`;
  return `The "${attribute}" attribute${where} is not supported in icons. ${ATTRIBUTE_HINTS[attribute] ?? 'Remove it.'}`;
}

/** `fill="url(…)"`, naming the attribute and the value class but never the value itself (a safe id at most). */
function valueOf(detail: ImportDetail, attribute: string): string {
  const name = attribute || 'value';
  if (detail.value === 'data-url') return `${name}="data:…"`;
  if (detail.value === 'javascript-url') return `${name}="…"`;
  if (detail.ref) return `${name}="url(#${detail.ref})"`;
  return `${name}="url(…)"`;
}

function urlUnsupported(detail: ImportDetail): string {
  const attribute = detail.attribute ? sanitizeName(detail.attribute) : '';
  const element = detail.element ? sanitizeName(detail.element) : '';
  const where = element ? ` on <${element}>` : '';
  const subject = attribute ? `The "${attribute}" attribute${where} is allowed, but its value ${valueOf(detail, attribute)}` : 'This value';
  const ref = detail.ref ? `"#${detail.ref}"` : 'its target';
  switch (detail.value) {
    case 'paint-reference-missing':
      return `${subject} points to ${ref}, which does not exist in this file. Point it at a gradient in the file, or use a flat colour.`;
    case 'paint-reference-target':
      return `${subject} points to ${detail.target ? `a <${sanitizeName(detail.target)}>` : 'an element'}, not a gradient; only <linearGradient> and <radialGradient> can be converted. ${FLAT_COLOUR[0]!.toUpperCase()}${FLAT_COLOUR.slice(1)}.`;
    case 'paint-reference':
      return `${subject} points to a gradient. ${STRICT_GRADIENT}`;
    case 'external-url':
      return `${subject} refers to another file or a web address, which is never imported. Remove the reference.`;
    case 'data-url':
      return `${subject} is a data: URL, which is never imported. Remove it.`;
    case 'javascript-url':
      return `${subject} is a JavaScript URL, which is never imported. Remove it.`;
    default:
      break;
  }
  if (attribute === 'fill' || attribute === 'stroke') {
    return `${subject} is not a plain gradient reference (patterns, fallbacks and other resources are not supported); ${FLAT_COLOUR}.`;
  }
  return `${attribute ? `${subject}` : 'This attribute'} refers to another resource (a url() or @import), which is never imported. Remove the reference.`;
}

function paintUnsupported(detail: ImportDetail): string {
  const attribute = detail.attribute ? sanitizeName(detail.attribute) : '';
  const element = detail.element ? ` on <${sanitizeName(detail.element)}>` : '';
  const subject = attribute ? `The "${attribute}" attribute${element} is allowed, but its value uses a colour syntax IconForge does not read`
    : 'This colour or paint is not supported';
  return `${subject}. Use a hex colour, a named colour, rgb()/hsl(), color(srgb …), color(srgb-linear …) or currentColor${
    attribute === 'stop-color' ? ' (currentColor cannot be used in a gradient stop)' : ''}.`;
}

function maskOrFilter(kind: 'mask' | 'filter'): (detail: ImportDetail) => string {
  return detail => {
    const subject = detail.attribute ? `The "${detail.attribute}" attribute${detail.element ? ` on <${sanitizeName(detail.element)}>` : ''}`
      : detail.element ? `<${sanitizeName(detail.element)}>` : `This ${kind}`;
    return `${subject} uses a ${kind}, which is not supported. Apply the effect in your vector editor and export plain shapes; the original file is kept.`;
  };
}

function namespaceUnsupported(detail: ImportDetail): string {
  const name = detail.attribute ? `The "${sanitizeName(detail.attribute)}" attribute` : detail.element ? `<${sanitizeName(detail.element)}>` : 'Markup';
  return `${name} comes from another XML namespace (for example Inkscape or Sketch extras). Export as plain SVG, or remove it.`;
}

const MESSAGES: Record<string, Message> = {
  'import.element-unsupported': elementUnsupported,
  'import.attribute-unsupported': attributeUnsupported,
  'import.url-unsupported': urlUnsupported,
  'import.mask-unsupported': maskOrFilter('mask'),
  'import.filter-unsupported': maskOrFilter('filter'),
  'import.namespace': namespaceUnsupported,
  'import.element-children': detail => `${detail.element ? `<${sanitizeName(detail.element)}>` : 'This shape'} cannot contain other elements. Remove its children.`,
  'import.paint-unsupported': paintUnsupported,
  'import.gradient-reference-invalid': 'A gradient\'s href must point at another <linearGradient> or <radialGradient> in the same file, without a loop.',
  'import.gradient-stop-limit': 'A gradient has too many colour stops (limit 256).',
  'import.invalid-root': 'The file must have an <svg> root element.',
  'import.multiple-roots': 'The file must have exactly one <svg> root element.',
  'import.xml-invalid': 'The file is not well-formed XML. Check for unclosed tags or stray characters.',
  'import.doctype': 'A DOCTYPE or entity declaration is never imported. Remove it.',
  'import.processing-instruction': 'XML processing instructions are never imported. Remove them (the XML declaration is fine).',
  'import.cdata': 'CDATA sections are not supported. Remove them.',
  'import.text-unsupported': 'Text content is not supported inside an icon (for example a <style> or <script> body). Remove it.',
  'import.viewbox-invalid': 'The root needs a valid viewBox such as "0 0 24 24" with a positive width and height.',
  'import.viewport-aspect-unsupported': 'The width and height do not match the viewBox proportions. Make them proportional or remove them.',
  'import.viewport-overflow': 'A nested viewport clips its content, which cannot be kept. Move the content inside the viewport or flatten it.',
  'import.root-transform-unsupported': 'A transform or opacity on the root <svg> is not supported. Move it onto a group.',
  'import.aspect-unsupported': 'This preserveAspectRatio value is not supported.',
  'import.number-invalid': 'A number or path list is malformed. Check the coordinates.',
  'import.path-invalid': 'The path data is malformed.',
  'import.path-limit': 'The path data is too long to import.',
  'import.coordinate-limit': 'A coordinate is out of range (limit: 1,000,000).',
  'import.transform-invalid': 'A transform is malformed or not supported.',
  'import.stroke-unsupported': 'This stroke setting (cap, join, width, miter limit or dash) is not supported.',
  'import.opacity-unsupported': 'This opacity setting cannot be represented. Opacity on a colour fill or stroke is supported.',
  'import.fill-rule-unsupported': 'The fill rule must be nonzero or evenodd.',
  'import.geometry-invalid': 'A shape has invalid geometry (for example a negative size or too few points).',
  'import.style-unsupported': 'The style attribute may only set simple presentation properties such as fill, stroke and opacity, with no url(), var() or comments.',
  'import.id-invalid': 'An id is empty, contains spaces or is used more than once.',
  'import.id-hint-invalid': 'A data-if-id value is not valid.',
  'import.reference-invalid': 'A reference could not be resolved. Only <use> elements pointing at an element in the same file are supported.',
  'import.clip-reference-invalid': 'A clip-path must point at a <clipPath> in the same file.',
  'import.clip-unsupported': 'This clip path is not supported. Only a simple clipPath of basic shapes on filled shapes can be flattened; apply the clip in your vector editor (Boolean intersect) and export again.',
  'import.use-children': 'A <use> element cannot contain other elements.',
  'import.use-missing': 'A <use> element refers to an id that does not exist in the file.',
  'import.use-cycle': 'A <use> element refers back to itself, directly or indirectly.',
  'import.use-depth': 'Nested <use> elements are too deep (limit 8).',
  'import.use-limit': 'The <use> elements expand to too many shapes (limit 2,000).',
  'import.element-limit': 'The file has too many elements (limit 5,000).',
  'import.depth-limit': 'Elements are nested too deeply (limit 32).',
  'import.source-limit': 'The SVG is too large to import (the limit is 2 MB, or 256 KB in the SVG source editor).',
  'import.source-invalid': 'The file is not valid UTF-8 SVG text.',
  'import.limit-invalid': 'The import limits are invalid.',
  'import.timeout': 'Parsing took too long and was stopped.',
  'import.timeout-invalid': 'The import timeout is invalid.',
  'import.worker-error': 'The import worker failed. Try again.',
  'import.worker-message-error': 'The import worker sent an unreadable reply. Try again.',
  'import.parse-failed': 'The SVG could not be imported.',
  'import.original-required': 'The original SVG must be kept with the import.',
};

/** The friendly text for one import failure code and its (sanitized) detail. */
export function importMessage(code: string, detail?: ImportDetail): string {
  const message = MESSAGES[code];
  if (message === undefined) return `The SVG could not be imported (${sanitizeName(code)}).`;
  return typeof message === 'function' ? message(sanitizeDetail(detail)) : message;
}

const IMPORT_CODE = /^import\.[a-z0-9-]+$/;

/** Is this one of the importer's stable failures? Both `ImportError` and plain `TypeError('import.*')`. */
export function isImportFailure(error: unknown): error is Error {
  return error instanceof Error && IMPORT_CODE.test(error.message);
}

export interface DescribeOptions {
  /** Append the 1-based line and column. Off for the live editor, which shows the position as a link. */
  position?: boolean;
  /** Append the other unsupported items found in the same file. */
  others?: boolean;
}

/**
 * The friendly one-line description of an import failure, or `undefined` when `error` is not an import failure (a
 * caller then falls back to its own message). Never contains an attribute value.
 */
export function describeImportError(error: unknown, options: DescribeOptions = {}): string | undefined {
  if (!isImportFailure(error)) return undefined;
  const detail = error instanceof ImportError ? error.detail : {};
  let text = importMessage(error.message, detail);
  const { position = true, others = true } = options;
  if (position && error instanceof ImportError && error.line !== undefined) {
    text += ` (line ${error.line}, column ${error.column ?? 1})`;
  }
  const items = detail.items ?? [];
  if (others && items.length > 1) {
    const total = detail.total ?? items.length;
    const shown = items.slice(1, 6).map(item => `${nameOf(item)}${item.line === undefined ? '' : ` (line ${item.line})`}`);
    const more = total - 1 - shown.length;
    text += ` Also unsupported: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`;
  }
  return text;
}

/**
 * Turn an import failure into an error whose `message` is the friendly text and whose `code` is the stable code, which
 * the automation layer reports as the tool error code. Other errors pass through unchanged.
 */
export function importFailure(error: unknown): unknown {
  const message = describeImportError(error);
  if (message === undefined || !(error instanceof Error)) return error;
  return Object.assign(new Error(message), { code: error.message });
}

export { conversionDiagnostics, type ImportConversion, type ImportConversionCode } from './conversions.js';

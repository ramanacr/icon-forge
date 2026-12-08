import { createHash, randomBytes } from 'node:crypto';
import type { IconV1, ProvenanceRecordV1 } from '@iconforge/project-model';
import { parseSvgAst } from './safe-ast.js';
import type { SvgElement } from './xml-reader.js';
import { canonicalizeSvgAst, type CanonicalSvgImport } from './canonicalize.js';
import { lossyConversionCodes, withConversionNotes } from './conversions.js';
import type { CanvasFit } from './fit-canvas.js';

export interface NodeSvgImport extends CanonicalSvgImport { provenance: ProvenanceRecordV1; originalSvg: Uint8Array }

function uuidV7(): string {
  const bytes = randomBytes(16);
  let timestamp = Date.now();
  for (let index = 5; index >= 0; index--) {
    bytes[index] = timestamp & 0xff;
    timestamp = Math.floor(timestamp / 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** True when any element carries a `clip-path` reference, i.e. the Boolean engine is needed to flatten it. */
export function referencesClip(node: SvgElement): boolean {
  return (node.attributes['clip-path'] ?? 'none').trim() !== 'none' || node.children.some(referencesClip);
}

export interface NodeImportOptions { iconId: string; provenanceId: string; name: string; nextNodeId?: () => string; fit?: CanvasFit;
  /** Reject gradients and render-neutral attributes instead of converting them (ADR-028 strict mode). */
  strict?: boolean }

function finish(originalSvg: Uint8Array, converted: CanonicalSvgImport, options: NodeImportOptions): NodeSvgImport {
  const canonical = withConversionNotes(converted);
  const icon: IconV1 = canonical.icon;
  const conversions = lossyConversionCodes(canonical.conversions);
  return { ...canonical, icon, originalSvg: new Uint8Array(originalSvg), provenance: { id: options.provenanceId,
    originalSha256: createHash('sha256').update(originalSvg).digest('hex'), license: 'UNKNOWN', modified: false,
    ...(conversions.length ? { conversions } : {}) } };
}

function parseSource(originalSvg: Uint8Array, strict = false): ReturnType<typeof parseSvgAst> {
  if (!(originalSvg instanceof Uint8Array)) throw new TypeError('import.source-invalid');
  if (originalSvg.length > 2 * 1024 * 1024) throw new TypeError('import.source-limit');
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(originalSvg); }
  catch { throw new TypeError('import.source-invalid'); }
  return parseSvgAst(source, {}, { strict });
}

/**
 * In-process import for Node adapters (CLI, MCP): the same hardened parse and canonicalization as the browser worker
 * (`prepareSvgImportInWorker`), including `clipPath` flattening. Paper.js runs DOM- and canvas-free (S-02), so the same
 * `PaperGeometryEngine` the worker lazily loads is loaded here only when the SVG references a clip.
 */
export async function prepareSvgImport(originalSvg: Uint8Array, options: NodeImportOptions): Promise<NodeSvgImport> {
  const { strict, ...rest } = options;
  const ast = parseSource(originalSvg, strict);
  const geometry = referencesClip(ast) ? new (await import('@iconforge/geometry-paper')).PaperGeometryEngine() : undefined;
  return finish(originalSvg, canonicalizeSvgAst(ast, { ...rest, nextNodeId: options.nextNodeId ?? uuidV7, geometry }), options);
}

/** Synchronous variant without a Boolean engine: a `clipPath` reference is rejected with `import.clip-unsupported`. */
export function prepareSvgImportSync(originalSvg: Uint8Array, options: NodeImportOptions): NodeSvgImport {
  const { strict, ...rest } = options;
  const ast = parseSource(originalSvg, strict);
  return finish(originalSvg, canonicalizeSvgAst(ast, { ...rest, nextNodeId: options.nextNodeId ?? uuidV7 }), options);
}

export { uuidV7 };
export { describeImportError, importFailure, importMessage, isImportFailure } from './messages.js';

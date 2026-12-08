import { parseSvgAst } from './safe-ast.js';
import { canonicalizeSvgAst } from './canonicalize.js';
import type { ImportLimits, SvgElement } from './xml-reader.js';
import { ImportError } from './errors.js';
import type { CanvasFit } from './fit-canvas.js';
import { lossyConversionCodes, withConversionNotes } from './conversions.js';

function uuidV7(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let timestamp = Date.now();
  for (let index = 5; index >= 0; index--) {
    bytes[index] = timestamp & 0xff;
    timestamp = Math.floor(timestamp / 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function referencesClip(node: SvgElement): boolean {
  return (node.attributes['clip-path'] ?? 'none').trim() !== 'none' || node.children.some(referencesClip);
}

/** The project canvas for an import, or undefined; a malformed value is rejected rather than ignored. */
function canvasFit(value: unknown): CanvasFit | undefined {
  if (value === undefined) return undefined;
  const fit = value as Partial<CanvasFit> | null;
  const area = fit?.safeArea;
  const positive = (number: unknown): number is number => typeof number === 'number' && Number.isFinite(number) && number > 0 && number <= 1e4;
  const margin = (number: unknown): number is number => typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= 1e4;
  if (!fit || !positive(fit.width) || !positive(fit.height) || !area || !margin(area.top) || !margin(area.right)
    || !margin(area.bottom) || !margin(area.left)) throw new TypeError('import.source-invalid');
  return { width: fit.width, height: fit.height, safeArea: { top: area.top, right: area.right, bottom: area.bottom, left: area.left } };
}

/** Live SVG editor source limit: the journalled `source.replaceIcon` text is capped (see commands `MAX_SOURCE_BYTES`). */
const MAX_EDITOR_SOURCE = 256 * 1024;

self.addEventListener('message', async (event: MessageEvent<{ kind?: string; source?: unknown;
  limits?: Partial<ImportLimits>; bytes?: unknown; iconId?: string; provenanceId?: string; name?: string; hintIds?: unknown; fit?: unknown; strict?: unknown }>) => {
  const start = performance.now();
  try {
    if (event.data?.kind === 'source') {
      // Live SVG editor: same hardened pipeline as import; text is data only and never reaches the DOM.
      const { source, hintIds, iconId, provenanceId } = event.data;
      if (typeof source !== 'string' || source.length > MAX_EDITOR_SOURCE || typeof iconId !== 'string'
        || typeof provenanceId !== 'string' || !Array.isArray(hintIds)
        || hintIds.some(id => typeof id !== 'string')) throw new TypeError('import.source-invalid');
      const ast = parseSvgAst(source);
      const geometry = referencesClip(ast)
        ? new (await import('@iconforge/geometry-paper')).PaperGeometryEngine() : undefined;
      const known = new Set<string>(hintIds as string[]);
      const canonical = withConversionNotes(canonicalizeSvgAst(ast, { iconId, provenanceId, name: 'source', nextNodeId: uuidV7,
        tokenPaint: true, hintIds: known, geometry }));
      const kept: string[] = [];
      const walk = (nodes: typeof canonical.icon.nodes): void => {
        for (const node of nodes) {
          if (known.has(node.id)) kept.push(node.id);
          if (node.type === 'group') walk(node.children);
        }
      };
      walk(canonical.icon.nodes);
      self.postMessage({ ok: true, result: { viewBox: canonical.icon.viewBox, nodes: canonical.icon.nodes,
        diagnostics: canonical.diagnostics, idHints: kept }, parseMs: performance.now() - start });
      return;
    }
    if (event.data?.kind === 'prepare') {
      if (!(event.data.bytes instanceof Uint8Array) || event.data.bytes.length > 2 * 1024 * 1024
        || typeof event.data.iconId !== 'string' || typeof event.data.provenanceId !== 'string'
        || typeof event.data.name !== 'string') throw new TypeError('import.source-invalid');
      const fit = canvasFit(event.data.fit);
      const source = new TextDecoder('utf-8', { fatal: true }).decode(event.data.bytes);
      const ast = parseSvgAst(source, {}, { strict: event.data.strict === true });
      // The Paper.js Boolean engine (S-02) is a lazy chunk, fetched only when the SVG references a clip path.
      const geometry = referencesClip(ast)
        ? new (await import('@iconforge/geometry-paper')).PaperGeometryEngine() : undefined;
      const canonical = withConversionNotes(canonicalizeSvgAst(ast, { iconId: event.data.iconId,
        provenanceId: event.data.provenanceId, name: event.data.name, nextNodeId: uuidV7, geometry,
        ...(fit ? { fit } : {}) }));
      const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(event.data.bytes));
      const originalSha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      const conversions = lossyConversionCodes(canonical.conversions);
      self.postMessage({ ok: true, result: { ...canonical, provenance: {
        id: event.data.provenanceId, originalSha256, license: 'UNKNOWN', modified: false,
        ...(conversions.length ? { conversions } : {}),
      } } });
    } else {
      if (typeof event.data?.source !== 'string') throw new TypeError('import.source-invalid');
      const ast = parseSvgAst(event.data.source, event.data.limits);
      self.postMessage({ ok: true, result: ast, parseMs: performance.now() - start,
        ast });
    }
  } catch (error) {
    const position = error instanceof ImportError && error.line !== undefined ? { line: error.line, column: error.column } : {};
    const detail = error instanceof ImportError && Object.keys(error.detail).length ? { detail: error.detail } : {};
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : 'import.parse-failed', ...position, ...detail });
  }
});

import type { IconV1, UUID } from '@iconforge/project-model';
import { canonicalizeSvgAst, type CanonicalSvgImport } from './canonicalize.js';
import { validateSvgAst } from './safe-ast.js';
import { readSvgXml, resolveImportLimits, type SvgElement } from './xml-reader.js';

/**
 * Re-parse compiler SVG output through the importer pipeline (COMPILER_EXPORTS "SVG": every output is
 * re-parsed as a self-check). The compiler emits accessibility markup the importer deliberately rejects
 * as content (`<title>`, `<metadata>`, `role`, `aria-hidden`); only those exact, text-only forms are
 * removed here. Everything else goes through the unchanged allowlist, limits and canonicalizer.
 */
const NON_GEOMETRIC = /<(title|metadata)>[^<]*<\/\1>/g;

function stripAccessibilityAttributes(node: SvgElement): void {
  delete node.attributes.role;
  delete node.attributes['aria-hidden'];
  for (const child of node.children) stripAccessibilityAttributes(child);
}

function readExported(source: string): SvgElement {
  const limits = resolveImportLimits();
  const root = readSvgXml(source.replace(NON_GEOMETRIC, ''), limits);
  stripAccessibilityAttributes(root);
  // Compiler output never carries gradients or render-neutral attributes: the self-check is strict.
  return validateSvgAst(root, limits, { strict: true });
}

/** Validate a whole exported document (for example a sprite sheet) without building a scene. */
export function checkExportedSvgMarkup(source: string): void {
  readExported(source);
}

export interface ReparsedExport extends CanonicalSvgImport { icon: IconV1 }

/** Import a standalone exported icon with deterministic node IDs and `var(--if-token)` paints. */
export function reparseExportedSvg(source: string, options: { iconId: UUID; name: string; provenanceId: UUID }): ReparsedExport {
  let counter = 0;
  const nextNodeId = (): UUID => `ffffffff-ffff-7fff-bfff-${(++counter).toString(16).padStart(12, '0')}`;
  return canonicalizeSvgAst(readExported(source), { ...options, nextNodeId, tokenPaint: true });
}

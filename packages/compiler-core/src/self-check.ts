import { reparseExportedSvg, checkExportedSvgMarkup } from '@iconforge/import-svg/export-reparse';
import { serializeIconSvg, type SvgSerializeOptions } from '@iconforge/export-svg';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';

export interface CompileDiagnostic {
  code: 'compile.selfcheck.reparse-failed' | 'compile.selfcheck.mismatch' | 'compile.raster.render-failed'
    | 'compile.raster.invalid-png' | 'compile.raster.invalid-ico' | 'compile.font.invalid' | `font.${string}`;
  severity: 'error';
  /** Artifact path (or sprite symbol id) the diagnostic applies to. */
  path: string;
  message: string;
}

/** A failed self-check aborts the whole compile: no artifacts or manifest are returned. */
export class CompileSelfCheckError extends TypeError {
  readonly diagnostics: readonly CompileDiagnostic[];
  constructor(diagnostics: readonly CompileDiagnostic[]) {
    super(`compile.selfcheck.failed: ${diagnostics.map(item => `${item.code} ${item.path}: ${item.message}`).join('; ')}`);
    this.name = 'CompileSelfCheckError';
    this.diagnostics = diagnostics;
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * COMPILER_EXPORTS "SVG": re-import emitted markup through the importer and require that serializing
 * the re-imported icon reproduces the emitted bytes exactly (geometry, paint, stroke, transforms and
 * precision survive the round trip). Returns diagnostics instead of throwing.
 */
export function selfCheckIconSvg(project: ProjectV1, icon: IconV1, options: SvgSerializeOptions,
  svg: string, path: string): CompileDiagnostic[] {
  let reserialized: string;
  try {
    const imported = reparseExportedSvg(svg, { iconId: icon.id, name: icon.name, provenanceId: icon.id });
    const reimported: IconV1 = { ...imported.icon, accessibility: icon.accessibility, provenanceIds: icon.provenanceIds };
    const { variantId: _variant, ...flat } = options;
    reserialized = serializeIconSvg({ ...project, icons: [reimported] }, reimported, flat);
  } catch (error) {
    return [{ code: 'compile.selfcheck.reparse-failed', severity: 'error', path, message: reason(error) }];
  }
  if (reserialized === svg) return [];
  let offset = 0;
  while (offset < svg.length && svg[offset] === reserialized[offset]) offset++;
  return [{ code: 'compile.selfcheck.mismatch', severity: 'error', path,
    message: `re-imported output differs at offset ${offset}` }];
}

/** Structural check of a multi-symbol sprite sheet through the importer allowlist. */
export function selfCheckSvgDocument(svg: string, path: string): CompileDiagnostic[] {
  try { checkExportedSvgMarkup(svg); return []; }
  catch (error) {
    return [{ code: 'compile.selfcheck.reparse-failed', severity: 'error', path, message: reason(error) }];
  }
}

export function assertSelfCheck(diagnostics: readonly CompileDiagnostic[]): void {
  if (diagnostics.length) throw new CompileSelfCheckError(diagnostics);
}

import { sanitizeName } from './errors.js';
import type { CanonicalSvgImport } from './canonicalize.js';
export { safeReferenceId } from './errors.js';

/**
 * Explicit, reported import conversions (ADR-028): a construct IconForge cannot keep as-is but can represent without
 * changing the icon's shape is converted (gradient to flat colour) or dropped (render-neutral attribute), and every
 * change is listed here. Values are never copied from the source except the computed colour and a safe reference id.
 */
export type ImportConversionCode = 'import.converted.gradient-to-flat' | 'import.dropped.attribute';

export interface ImportConversion {
  code: ImportConversionCode;
  /** The element that carried the converted or dropped attribute. */
  element: string;
  attribute: string;
  line?: number;
  column?: number;
  /** What was there: `url(#id)` (id shown only when safe) for gradients; omitted for dropped attributes. */
  from?: string;
  /** What it became: the flat `#rrggbb` / `#rrggbbaa` colour, or `none` for a gradient without stops. */
  to?: string;
}

/** Lossy conversion codes recorded on the provenance record so the icon carries a dismissible finding. */
export const LOSSY_CONVERSIONS: readonly ImportConversionCode[] = ['import.converted.gradient-to-flat'];

/** The distinct lossy conversion codes of an import, for `ProvenanceRecordV1.conversions` (empty: none). */
export function lossyConversionCodes(conversions: readonly ImportConversion[]): ImportConversionCode[] {
  return LOSSY_CONVERSIONS.filter(code => conversions.some(conversion => conversion.code === code));
}

export interface ConversionDiagnostic {
  code: ImportConversionCode;
  severity: 'info' | 'warning';
  message: string;
}

const MAX_LINES = 8;

function lines(items: readonly ImportConversion[]): string {
  const numbers = [...new Set(items.map(item => item.line).filter((line): line is number => line !== undefined))];
  if (!numbers.length) return '';
  const shown = numbers.slice(0, MAX_LINES).join(', ');
  return ` (line${numbers.length > 1 ? 's' : ''} ${shown}${numbers.length > MAX_LINES ? ` and ${numbers.length - MAX_LINES} more` : ''})`;
}

const NOUNS: Record<string, string> = { path: 'path', rect: 'rectangle', circle: 'circle', ellipse: 'ellipse', line: 'line',
  polyline: 'polyline', polygon: 'polygon', g: 'group', svg: 'svg element', symbol: 'symbol', use: 'use element' };

function targets(items: readonly ImportConversion[], noun: string): string {
  const elements = [...new Set(items.map(item => item.element))];
  const count = items.length;
  const name = elements.length === 1 && Object.hasOwn(NOUNS, elements[0]!) ? NOUNS[elements[0]!]! : noun;
  return `${count} ${name}${count === 1 ? '' : 's'}`;
}

function colour(to: string | undefined): string {
  if (to === 'none' || to === undefined) return 'no paint (the gradient has no colour stops)';
  const opaque = to.slice(0, 7).toUpperCase();
  if (to.length !== 9) return `flat colour ${opaque}`;
  const percent = Math.round(Number.parseInt(to.slice(7), 16) * 100 / 255);
  return `flat colour ${opaque} at ${percent}% opacity`;
}

/**
 * One plain-text diagnostic per distinct outcome (same flat colour, or same dropped attribute), collapsing duplicates.
 * Shared by every import surface: picker, Import existing set, SVG source editor, CLI and MCP.
 */
export function conversionDiagnostics(conversions: readonly ImportConversion[]): ConversionDiagnostic[] {
  const groups = new Map<string, ImportConversion[]>();
  for (const conversion of conversions) {
    const key = conversion.code === 'import.converted.gradient-to-flat'
      ? `${conversion.code}\u0000${conversion.to ?? ''}` : `${conversion.code}\u0000${conversion.attribute}`;
    const group = groups.get(key);
    if (group) group.push(conversion); else groups.set(key, [conversion]);
  }
  return [...groups.values()].map(items => {
    const first = items[0]!;
    if (first.code === 'import.converted.gradient-to-flat') {
      return { code: first.code, severity: 'warning' as const,
        message: `Gradient replaced with ${colour(first.to)} on ${targets(items, 'shape')}${lines(items)}: icons use flat colours. `
          + 'The original file is kept in the project.' };
    }
    return { code: first.code, severity: 'info' as const,
      message: `Removed the "${sanitizeName(first.attribute)}" attribute from ${targets(items, 'element')}${lines(items)}: `
        + 'it does not change how the icon looks.' };
  });
}

/** Put the collapsed conversion notes ahead of the canonicalizer's own diagnostics (import surfaces, not the self-check). */
export function withConversionNotes<T extends CanonicalSvgImport>(canonical: T): T {
  return { ...canonical, diagnostics: [...conversionDiagnostics(canonical.conversions), ...canonical.diagnostics] };
}

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * FIXTURE_CORPUS "SVG import/security" corpus. Every committed fixture is listed here with its expected outcome.
 * Oversized and exhaustion inputs are generated (`generatedRejects`) instead of committed.
 */
export interface ValidImportFixture { file: string; diagnostics: string[] }
export interface RejectImportFixture { file: string; error: string; line?: number; column?: number }

/** Resolved from the repository root, the working directory of both Vitest and Playwright. */
export const IMPORT_FIXTURE_ROOT = resolve('tests/fixtures/import');

export const VALID_IMPORT_FIXTURES: ValidImportFixture[] = [
  { file: 'primitives.svg', diagnostics: [] },
  { file: 'paths.svg', diagnostics: [] },
  { file: 'groups-transforms.svg', diagnostics: [] },
  { file: 'current-color.svg', diagnostics: [] },
  { file: 'viewbox-offset.svg', diagnostics: [] },
  { file: 'use-symbol.svg', diagnostics: [] },
  { file: 'symbol-viewbox.svg', diagnostics: [] },
  { file: 'symbol-aspect.svg', diagnostics: [] },
  { file: 'nested-svg.svg', diagnostics: [] },
  { file: 'arcs.svg', diagnostics: ['import.arc-converted'] },
  { file: 'styles.svg', diagnostics: [] },
  { file: 'evenodd.svg', diagnostics: [] },
  { file: 'strokes.svg', diagnostics: [] },
  { file: 'clip-simple.svg', diagnostics: ['import.clip-flattened'] },
  { file: 'clip-group.svg', diagnostics: ['import.clip-flattened'] },
  { file: 'clip-transformed.svg', diagnostics: ['import.clip-flattened'] },
  { file: 'clip-curved.svg', diagnostics: ['import.arc-converted', 'import.clip-flattened'] },
  // ADR-028: gradients become one flat colour (byte-identical in every engine); render-neutral attributes are dropped.
  { file: 'gradient-linear.svg', diagnostics: ['import.converted.gradient-to-flat'] },
  { file: 'gradient-radial-href.svg', diagnostics: ['import.converted.gradient-to-flat'] },
  { file: 'gradient-stroke.svg', diagnostics: ['import.converted.gradient-to-flat', 'import.dropped.attribute', 'import.dropped.attribute'] },
];

export const REJECT_IMPORT_FIXTURES: RejectImportFixture[] = [
  { file: 'clip-external.svg', error: 'import.clip-reference-invalid', line: 2, column: 3 },
  { file: 'clip-missing.svg', error: 'import.clip-reference-invalid', line: 2, column: 3 },
  { file: 'clip-nested-clip.svg', error: 'import.clip-unsupported', line: 3, column: 3 },
  { file: 'clip-nested-viewport.svg', error: 'import.clip-unsupported', line: 3, column: 3 },
  { file: 'clip-object-bounding-box.svg', error: 'import.clip-unsupported', line: 2, column: 3 },
  { file: 'clip-root.svg', error: 'import.clip-unsupported', line: 1, column: 1 },
  { file: 'clip-stroked.svg', error: 'import.clip-unsupported', line: 4, column: 3 },
  { file: 'clip-use-child.svg', error: 'import.clip-unsupported', line: 2, column: 63 },
  { file: 'animation.svg', error: 'import.element-unsupported', line: 2, column: 32 },
  { file: 'billion-laughs.svg', error: 'import.doctype', line: 5, column: 3 },
  { file: 'data-url.svg', error: 'import.url-unsupported', line: 2, column: 3 },
  { file: 'event-attribute.svg', error: 'import.attribute-unsupported', line: 2, column: 3 },
  { file: 'external-entity.svg', error: 'import.doctype', line: 2, column: 59 },
  { file: 'external-reference.svg', error: 'import.reference-invalid', line: 2, column: 3 },
  { file: 'extreme-coordinate.svg', error: 'import.coordinate-limit', line: 2, column: 3 },
  { file: 'filter-attribute.svg', error: 'import.filter-unsupported', line: 2, column: 3 },
  { file: 'filter.svg', error: 'import.filter-unsupported', line: 2, column: 3 },
  { file: 'foreign-object.svg', error: 'import.element-unsupported', line: 2, column: 3 },
  { file: 'image.svg', error: 'import.element-unsupported', line: 2, column: 3 },
  { file: 'javascript-url.svg', error: 'import.url-unsupported', line: 2, column: 3 },
  { file: 'malformed-number.svg', error: 'import.number-invalid', line: 2, column: 3 },
  { file: 'malformed-path.svg', error: 'import.number-invalid', line: 2, column: 3 },
  { file: 'mask-attribute.svg', error: 'import.mask-unsupported', line: 2, column: 3 },
  { file: 'mask.svg', error: 'import.mask-unsupported', line: 2, column: 3 },
  { file: 'namespace.svg', error: 'import.namespace', line: 2, column: 3 },
  { file: 'nested-viewport-overflow.svg', error: 'import.viewport-overflow', line: 2, column: 3 },
  { file: 'script-empty.svg', error: 'import.element-unsupported', line: 3, column: 3 },
  { file: 'script.svg', error: 'import.text-unsupported', line: 2, column: 20 },
  { file: 'style-attribute-import.svg', error: 'import.style-unsupported', line: 2, column: 3 },
  { file: 'style-attribute-url.svg', error: 'import.style-unsupported', line: 2, column: 3 },
  { file: 'style-element-import.svg', error: 'import.text-unsupported', line: 2, column: 50 },
  { file: 'symbol-viewport-overflow.svg', error: 'import.viewport-overflow', line: 2, column: 9 },
  { file: 'use-cycle.svg', error: 'import.use-cycle', line: 4, column: 15 },
  { file: 'use-fanout.svg', error: 'import.use-limit', line: 4, column: 169 },
  { file: 'gradient-cycle.svg', error: 'import.gradient-reference-invalid', line: 3, column: 3 },
  { file: 'gradient-target.svg', error: 'import.url-unsupported', line: 3, column: 3 },
  { file: 'gradient-external-href.svg', error: 'import.reference-invalid', line: 2, column: 3 },
  { file: 'gradient-stop-colour.svg', error: 'import.paint-unsupported', line: 3, column: 5 },
];

export function importFixtureSource(kind: 'valid' | 'reject', file: string): string {
  return readFileSync(join(IMPORT_FIXTURE_ROOT, kind, file), 'utf8');
}

/** Inputs too large to commit, plus the parse-time exhaustion case (expects the worker timeout). */
export function generatedRejects(): Array<{ name: string; source: string; error: string }> {
  const svg = (body: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`;
  return [
    { name: 'element count', source: svg('<g/>'.repeat(5_000)), error: 'import.element-limit' },
    { name: 'nesting depth', source: svg(`${'<g>'.repeat(40)}${'</g>'.repeat(40)}`), error: 'import.depth-limit' },
    { name: 'path data length', source: svg(`<path d="M0 0${' L1 1'.repeat(40_001)}"/>`), error: 'import.path-limit' },
    { name: 'source bytes', source: svg(`<!--${'x'.repeat(2 * 1024 * 1024)}-->`), error: 'import.source-limit' },
    { name: 'coordinate magnitude', source: svg('<path d="M0 0 L1e300 0 Z"/>'), error: 'import.coordinate-limit' },
  ];
}

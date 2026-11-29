import { canonicalJson } from './canonical.js';
import { openProjectDocument, type MigrationStep } from './migrations.js';

/** Same bound as one `.iconproj` archive entry (S-09); larger project JSON is refused before parsing. */
export const PROJECT_JSON_MAX_BYTES = 16 * 1024 * 1024;

export type ProjectDocumentCode =
  | 'project.too-large' | 'project.json-invalid' | 'project.unknown-field' | 'project.schema-invalid'
  | 'project.unquantized-number' | 'project.duplicate-or-invalid-id' | 'project.missing-reference'
  | 'project.instance-cycle' | 'project.extension-invalid' | 'project.invalid'
  | 'migration.unavailable' | 'migration.version.invalid' | 'migration.document.invalid' | 'migration.step.invalid'
  | 'migration.output-version.invalid' | 'migration.chain.too-long' | 'migration.duplicate-step';

export type ProjectDocumentInspection =
  | { outcome: 'read-write'; migratedFrom: string | null; canonical: string }
  | { outcome: 'read-only'; reason: 'future-major' | 'unsupported-version' }
  | { outcome: 'rejected'; code: ProjectDocumentCode; message: string };

/** Maps validator and migration errors to stable, documented diagnostic codes (messages stay human-only). */
export function classifyProjectError(error: unknown): ProjectDocumentCode {
  const message = error instanceof Error ? error.message : String(error);
  if (/^migration\.[a-z.-]+$/.test(message)) return message as ProjectDocumentCode;
  if (message.startsWith('Invalid project:')) {
    return message.includes('must NOT have additional properties') ? 'project.unknown-field' : 'project.schema-invalid';
  }
  if (message.startsWith('Unquantized number')) return 'project.unquantized-number';
  if (message.startsWith('Invalid or duplicate id')) return 'project.duplicate-or-invalid-id';
  if (/^Missing (component|variant target|paint token|default paint token|provenance)/.test(message)) return 'project.missing-reference';
  if (message === 'Component cycle') return 'project.instance-cycle';
  if (message.startsWith('Extension keys')) return 'project.extension-invalid';
  return 'project.invalid';
}

/** Size check → JSON parse → migrate/open, returning a stable outcome usable as a cross-engine parity artifact. */
export function inspectProjectJson(text: string, steps: readonly MigrationStep[] = []): ProjectDocumentInspection {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > PROJECT_JSON_MAX_BYTES) {
    return { outcome: 'rejected', code: 'project.too-large', message: `Project JSON is ${bytes} bytes; limit ${PROJECT_JSON_MAX_BYTES}` };
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch {
    return { outcome: 'rejected', code: 'project.json-invalid', message: 'Project file is not valid JSON' };
  }
  try {
    const opened = openProjectDocument(parsed, steps);
    return opened.mode === 'read-only' ? { outcome: 'read-only', reason: opened.reason }
      : { outcome: 'read-write', migratedFrom: opened.migratedFrom, canonical: canonicalJson(opened.project) };
  } catch (error) {
    return { outcome: 'rejected', code: classifyProjectError(error), message: error instanceof Error ? error.message : String(error) };
  }
}

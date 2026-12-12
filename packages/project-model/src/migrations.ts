import type { ProjectV1 } from './types.js';
import { assertProject } from './validation.js';

export interface MigrationStep {
  from: string;
  to: string;
  migrate(input: Record<string, unknown>): Record<string, unknown>;
}

export type ProjectOpenResult =
  | { mode: 'read-write'; project: ProjectV1; migratedFrom: string | null }
  | { mode: 'read-only'; reason: 'future-major' | 'unsupported-version'; original: unknown };

/** Schema version this build writes. Older versions open through `PROJECT_MIGRATIONS`; newer ones open read-only. */
export const CURRENT_SCHEMA_VERSION = '1.1';

/**
 * Built-in historical steps, applied before any extra steps a caller passes. 1.1 only adds optional values
 * (the `interactive` accessibility kind), so a 1.0 document is already a valid 1.1 document apart from its version.
 */
export const PROJECT_MIGRATIONS: readonly MigrationStep[] = Object.freeze([
  Object.freeze({ from: '1.0', to: '1.1', migrate: (input: Record<string, unknown>) => ({ ...input, schemaVersion: '1.1' }) }),
]);

function versionParts(version: unknown): [number, number] {
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new TypeError('migration.version.invalid');
  }
  const [major, minor] = version.split('.').map(Number);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) throw new TypeError('migration.version.invalid');
  return [major!, minor!];
}

/** Positive when `a` is a later version than `b`. */
function compareVersions(a: [number, number], b: [number, number]): number {
  return a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1];
}

/**
 * Opens a current project or migrates an older version without mutating caller data. `steps` are extra steps (for
 * versions before 1.0, or tests); the built-in `PROJECT_MIGRATIONS` always apply.
 */
export function openProjectDocument(input: unknown, steps: readonly MigrationStep[] = []): ProjectOpenResult {
  if (typeof input !== 'object' || input === null || Array.isArray(input) || !('schemaVersion' in input)) {
    throw new TypeError('migration.document.invalid');
  }
  let document = structuredClone(input) as Record<string, unknown>;
  const originalVersion = document.schemaVersion;
  const current = versionParts(CURRENT_SCHEMA_VERSION);
  const [major, minor] = versionParts(originalVersion);
  if (compareVersions([major, minor], current) > 0) {
    return { mode: 'read-only', reason: major > current[0] ? 'future-major' : 'unsupported-version', original: document };
  }
  const byFrom = new Map<string, MigrationStep>();
  for (const step of [...PROJECT_MIGRATIONS, ...steps]) {
    if (byFrom.has(step.from)) throw new TypeError('migration.duplicate-step');
    byFrom.set(step.from, step);
  }
  let version = originalVersion as string;
  let count = 0;
  while (version !== CURRENT_SCHEMA_VERSION) {
    if (++count > 32) throw new TypeError('migration.chain.too-long');
    const step = byFrom.get(version);
    if (!step) throw new TypeError('migration.unavailable');
    const to = versionParts(step.to);
    if (compareVersions(to, versionParts(step.from)) <= 0 || compareVersions(to, current) > 0) throw new TypeError('migration.step.invalid');
    document = step.migrate(structuredClone(document));
    if (document.schemaVersion !== step.to) throw new TypeError('migration.output-version.invalid');
    version = step.to;
  }
  return { mode: 'read-write', project: assertProject(document), migratedFrom: originalVersion === CURRENT_SCHEMA_VERSION ? null : originalVersion as string };
}

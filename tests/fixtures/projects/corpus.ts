import type { MigrationStep } from '../../../packages/project-model/src/migrations.js';

/**
 * FIXTURE_CORPUS "Project/migrations" corpus. Each JSON file beside this module is opened with
 * `inspectProjectJson` in Node and in Chromium, Firefox and WebKit; outcomes, codes and the canonical
 * bytes of opened projects must match `expected` (pinned SHA-256) and each other.
 */
export interface ProjectFixtureExpectation {
  outcome: 'read-write' | 'read-only' | 'rejected';
  code?: string;
  migratedFrom?: string | null;
  canonicalSha256?: string;
  reason?: 'future-major' | 'unsupported-version';
  /** Add the synthetic 0.9 → 1.0 step (the built-in 1.0 → 1.1 step always applies). */
  migrations?: boolean;
}

/**
 * Synthetic previous-minor step (pure, quantizing): 0.9 used `title` instead of `name`
 * and allowed unquantized design-system radii.
 */
export const SYNTHETIC_MIGRATIONS: MigrationStep[] = [{ from: '0.9', to: '1.0', migrate: input => {
  const { title, ...rest } = input as Record<string, unknown> & { title?: unknown; designSystem: Record<string, unknown> };
  const radius = Math.round(Number(rest.designSystem.cornerRadius) * 1000) / 1000;
  return { ...rest, schemaVersion: '1.0', name: title, designSystem: { ...rest.designSystem, cornerRadius: radius } };
} }];

const REPRESENTATIVE = 'b81e51ff45a1a29c1c32599bbd0aaa865b86da859ad0e8d84f512edf454fb925';

export const PROJECT_FIXTURES: Record<string, ProjectFixtureExpectation> = {
  // The `-v1` files are schema 1.0 documents (historical fixtures): they open through the built-in 1.0 → 1.1 step.
  'empty-v1': { outcome: 'read-write', migratedFrom: '1.0',
    canonicalSha256: '4c8ef084b6e5d18be2725170cb53669609cdd36fd98653e7e15707dc4a502e21' },
  'representative-v1': { outcome: 'read-write', migratedFrom: '1.0', canonicalSha256: REPRESENTATIVE },
  // The same document saved as 1.1 opens unchanged, byte-for-byte equal to the upgraded 1.0 copy.
  'representative-1.1': { outcome: 'read-write', migratedFrom: null, canonicalSha256: REPRESENTATIVE },
  'interactive-1.1': { outcome: 'read-write', migratedFrom: null,
    canonicalSha256: '5b4df2089984118d8af323429f0c59bd56252e3434465d55e7d8aceffd0b6298' },
  'interactive-blank-label': { outcome: 'rejected', code: 'project.invalid' },
  'later-minor-1.2': { outcome: 'read-only', reason: 'unsupported-version' },
  // Migrating the 0.9 copy (0.9 → 1.0 → 1.1) reproduces the representative document byte-for-byte.
  'previous-minor-0.9': { outcome: 'read-write', migratedFrom: '0.9', migrations: true, canonicalSha256: REPRESENTATIVE },
  'previous-minor-0.9-without-step': { outcome: 'rejected', code: 'migration.unavailable' },
  'unknown-extension-preserved': { outcome: 'read-write', migratedFrom: '1.0',
    canonicalSha256: '442efddeaef665a782e91f81e7afca64662cc2afe2cf369451e923ba3d2339ac' },
  'unknown-field-rejected': { outcome: 'rejected', code: 'project.unknown-field' },
  'duplicate-ids': { outcome: 'rejected', code: 'project.duplicate-or-invalid-id' },
  'missing-reference': { outcome: 'rejected', code: 'project.missing-reference' },
  'instance-cycle': { outcome: 'rejected', code: 'project.instance-cycle' },
  'unquantized-coordinate': { outcome: 'rejected', code: 'project.unquantized-number' },
  'future-major': { outcome: 'read-only', reason: 'future-major' },
  'corrupt-json': { outcome: 'rejected', code: 'project.json-invalid' },
  oversized: { outcome: 'rejected', code: 'project.too-large' },
};

/** Fixture file for a corpus entry (some entries reuse a file with different options). */
export function fixtureFile(name: string): string | null {
  if (name === 'oversized') return null;
  return name === 'previous-minor-0.9-without-step' ? 'previous-minor-0.9' : name;
}

/** Generated, not committed: a valid empty project padded past 16 MiB inside a namespaced extension. */
export function oversizedProjectText(): string {
  return JSON.stringify({ schemaVersion: '1.0', id: '0198e09b-a810-7000-8000-000000000001', name: 'Oversized', revision: 1,
    designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 }, style: 'outline',
      stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2, defaultPaintToken: 'currentColor',
      naming: { pattern: 'kebab', reserved: [] }, severities: {} },
    tokens: [], components: [], icons: [], exportProfiles: [], provenance: [],
    extensions: { 'com.example.padding': 'x'.repeat(16 * 1024 * 1024) } });
}

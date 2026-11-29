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
  /** Use the synthetic 0.9 → 1.0 migration registry. */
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

const REPRESENTATIVE = 'a23bd50674ec66971ffebd009e0f946a05f5ffb13dc958fb52d8f16b2ab174c7';

export const PROJECT_FIXTURES: Record<string, ProjectFixtureExpectation> = {
  'empty-v1': { outcome: 'read-write', migratedFrom: null,
    canonicalSha256: '4eb419efa85c64ecabde347d8407867ce94a2a68695bd81bd2450231e2f07d83' },
  'representative-v1': { outcome: 'read-write', migratedFrom: null, canonicalSha256: REPRESENTATIVE },
  // Migrating the 0.9 copy reproduces the representative v1 document byte-for-byte.
  'previous-minor-0.9': { outcome: 'read-write', migratedFrom: '0.9', migrations: true, canonicalSha256: REPRESENTATIVE },
  'previous-minor-0.9-without-step': { outcome: 'rejected', code: 'migration.unavailable' },
  'unknown-extension-preserved': { outcome: 'read-write', migratedFrom: null,
    canonicalSha256: '7944160b1c1899e25204e283c6a28151172aef5cf832cec56474aa6d4552ce0e' },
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

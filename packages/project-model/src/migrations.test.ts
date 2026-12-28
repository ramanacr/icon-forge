import { describe, expect, it } from 'vitest';
import type { ProjectV1 } from './types.js';
import { CURRENT_SCHEMA_VERSION, openProjectDocument, PROJECT_MIGRATIONS, type MigrationStep } from './migrations.js';

const current: ProjectV1 = {
  schemaVersion: '1.1', id: '0198e09b-a810-7000-8000-000000000001', name: 'Medical', revision: 1,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 },
    style: 'outline', stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2,
    defaultPaintToken: 'currentColor', naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [], icons: [], exportProfiles: [], provenance: [],
};

describe('project migrations', () => {
  it('loads current documents as defensive copies', () => {
    const opened = openProjectDocument(current);
    expect(opened).toEqual({ mode: 'read-write', project: current, migratedFrom: null });
    if (opened.mode !== 'read-write') throw new Error('Expected current document');
    opened.project.name = 'Changed';
    expect(current.name).toBe('Medical');
  });

  it('upgrades a 1.0 document to 1.1 without changing anything else', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe('1.1');
    const older = { ...structuredClone(current), schemaVersion: '1.0' };
    const opened = openProjectDocument(older);
    expect(opened).toEqual({ mode: 'read-write', project: current, migratedFrom: '1.0' });
    expect(older.schemaVersion).toBe('1.0');
    expect(PROJECT_MIGRATIONS.map(step => `${step.from}->${step.to}`)).toEqual(['1.0->1.1']);
  });

  it('opens 1.1 interactive icons and rejects an interactive icon without a label', () => {
    const icon = { id: '0198e09b-a810-7000-8000-000000000002', name: 'close', aliases: [], tags: [], viewBox: [0, 0, 24, 24],
      nodes: [], variants: [], accessibility: { kind: 'interactive', label: 'Close' }, provenanceIds: [] };
    const opened = openProjectDocument({ ...current, icons: [icon] });
    expect(opened.mode).toBe('read-write');
    expect(() => openProjectDocument({ ...current, icons: [{ ...icon, accessibility: { kind: 'interactive' } }] })).toThrow();
    expect(() => openProjectDocument({ ...current, icons: [{ ...icon, accessibility: { kind: 'interactive', label: '  ' } }] }))
      .toThrow('Interactive icon needs a label');
    // The upgrade changes only the version, so even a hand-written 1.0 file that already uses the 1.1 kind opens.
    expect(openProjectDocument({ ...current, schemaVersion: '1.0', icons: [icon] }).mode).toBe('read-write');
  });

  it('keeps a done mark, needs no new version for it and accepts no other value', () => {
    const icon = { id: '0198e09b-a810-7000-8000-000000000002', name: 'home', aliases: [], tags: [], viewBox: [0, 0, 24, 24],
      nodes: [], variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] };
    for (const schemaVersion of ['1.0', '1.1']) {
      const opened = openProjectDocument({ ...current, schemaVersion, icons: [{ ...icon, done: true }] });
      if (opened.mode !== 'read-write') throw new Error('Expected a writable document');
      expect(opened.project).toEqual({ ...current, icons: [{ ...icon, done: true }] });
    }
    expect(() => openProjectDocument({ ...current, icons: [{ ...icon, done: false }] })).toThrow();
    expect(() => openProjectDocument({ ...current, icons: [{ ...icon, done: 'yes' }] })).toThrow();
  });

  it('applies ordered pure steps and validates the final quantized document', () => {
    const older = { ...current, schemaVersion: '0.9', designSystem: { ...current.designSystem, cornerRadius: 1.2345 } };
    const before = structuredClone(older);
    const steps: MigrationStep[] = [{ from: '0.9', to: '1.0', migrate: input => ({ ...input, schemaVersion: '1.0',
      designSystem: { ...(input.designSystem as object), cornerRadius: 1.234 } }) }];
    const opened = openProjectDocument(older, steps);
    expect(older).toEqual(before);
    expect(opened.mode).toBe('read-write');
    if (opened.mode !== 'read-write') throw new Error('Expected migrated document');
    expect(opened.migratedFrom).toBe('0.9');
    expect(opened.project.schemaVersion).toBe('1.1');
    expect(opened.project.designSystem.cornerRadius).toBe(1.234);
    expect(() => openProjectDocument(older, [{ ...steps[0]!, migrate: input => ({ ...input, schemaVersion: '1.0',
      designSystem: { ...(input.designSystem as object), cornerRadius: 1.2345 } }) }])).toThrow();
  });

  it('keeps a later minor version read-only', () => {
    expect(openProjectDocument({ ...current, schemaVersion: '1.2' })).toMatchObject({ mode: 'read-only', reason: 'unsupported-version' });
  });

  it('refuses an extra step that duplicates or overtakes the built-in chain', () => {
    expect(() => openProjectDocument({ ...current, schemaVersion: '1.0' }, [{ from: '1.0', to: '1.1', migrate: input => input }]))
      .toThrow('migration.duplicate-step');
    expect(() => openProjectDocument({ ...current, schemaVersion: '0.9' }, [{ from: '0.9', to: '1.2', migrate: input => input }]))
      .toThrow('migration.step.invalid');
  });

  it('keeps future major documents read-only and preserves their original data', () => {
    const future = { ...current, schemaVersion: '2.0', futureField: { value: 7 } };
    const opened = openProjectDocument(future);
    expect(opened).toEqual({ mode: 'read-only', reason: 'future-major', original: future });
    if (opened.mode !== 'read-only') throw new Error('Expected read-only document');
    (opened.original as typeof future).futureField.value = 9;
    expect(future.futureField.value).toBe(7);
  });

  it('rejects an older version without a registered migration', () => {
    expect(() => openProjectDocument({ ...current, schemaVersion: '0.9' })).toThrow('migration.unavailable');
  });
});

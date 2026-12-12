import { describe, expect, it } from 'vitest';
import { canonicalJson, type ProjectV1 } from '@iconforge/project-model';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { ProjectDispatcher, upgradeStoredProject, type DispatcherCheckpoint, type JournalEntry } from './dispatcher.js';

const id = '0198e09b-a810-7000-8000-000000000001';
const base = { commandVersion: '1.0' as const, projectId: id, issuedAt: '2026-10-02T00:00:00Z', actor: { kind: 'user' as const } };
const create = { ...base, commandId: '0198e09b-a810-7000-8000-000000000002', type: 'project.create' as const, payload: { id, name: 'Medical' } };
const rename = { ...base, commandId: '0198e09b-a810-7000-8000-000000000003', type: 'project.rename' as const, payload: { name: 'Clinical' }, expectedRevision: 1 };
const hash = (value: unknown): string => bytesToHex(sha256(new TextEncoder().encode(canonicalJson(value))));

/** What a schema 1.0 build stored: the same data with the old version in every whole-project value, hashes matching. */
function asStoredByOldBuild(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asStoredByOldBuild);
  if (typeof value !== 'object' || value === null) return value;
  const out = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, asStoredByOldBuild(item)]));
  return 'schemaVersion' in out ? { ...out, schemaVersion: '1.0' } : out;
}
function oldEntry(entry: JournalEntry): JournalEntry {
  const { checksum: _old, ...payload } = entry;
  const next = asStoredByOldBuild(payload) as Omit<JournalEntry, 'checksum'>;
  return { ...next, checksum: hash(next) };
}

describe('upgradeStoredProject', () => {
  it('replays a journal written by a 1.0 build without truncating it', () => {
    const live = new ProjectDispatcher();
    live.dispatch(create);
    live.dispatch(rename);
    const journal = live.journal.map(oldEntry);
    expect(canonicalJson(journal)).toContain('"schemaVersion":"1.0"');
    // Without the upgrade the regenerated 1.1 patch no longer matches the stored one and replay stops at entry 0.
    expect(ProjectDispatcher.replay(null, journal).recoveryDiagnostics).toHaveLength(1);
    const upgraded = upgradeStoredProject({ snapshot: null, journal });
    const replayed = ProjectDispatcher.replay(upgraded.snapshot, upgraded.journal);
    expect(replayed.recoveryDiagnostics).toEqual([]);
    expect(replayed.project).toEqual(live.project);
    expect(replayed.project?.schemaVersion).toBe('1.1');
    expect(upgradeStoredProject(upgraded)).toBe(upgraded);
  });

  it('upgrades a 1.0 snapshot and re-signs a valid checkpoint so undo history survives', () => {
    const live = new ProjectDispatcher();
    live.dispatch(create);
    live.dispatch(rename);
    const snapshot = { ...live.project!, schemaVersion: '1.0' } as unknown as ProjectV1;
    const { checksum: _c, ...payload } = live.checkpoint();
    const signed = { ...payload, projectHash: hash(snapshot) };
    const checkpoint: DispatcherCheckpoint = { ...signed, checksum: hash(signed) };
    const upgraded = upgradeStoredProject({ snapshot, journal: [], checkpoint });
    expect(upgraded.snapshot?.schemaVersion).toBe('1.1');
    const replayed = ProjectDispatcher.replay(upgraded.snapshot, upgraded.journal, upgraded.checkpoint);
    expect(replayed.project).toEqual(live.project);
    replayed.dispatch({ ...base, commandId: '0198e09b-a810-7000-8000-000000000004', type: 'history.undo', payload: {},
      expectedRevision: replayed.revision });
    expect(replayed.project?.name).toBe('Medical');
  });

  it('leaves damaged entries and checkpoints for replay to report', () => {
    const live = new ProjectDispatcher();
    live.dispatch(create);
    const [entry] = live.journal.map(oldEntry);
    const damaged = { ...entry!, checksum: '0'.repeat(64) };
    expect(upgradeStoredProject({ snapshot: null, journal: [damaged] }).journal[0]).toBe(damaged);
    const snapshot = { ...live.project!, schemaVersion: '1.0' } as unknown as ProjectV1;
    const checkpoint = { ...live.checkpoint(), checksum: '0'.repeat(64) };
    expect(upgradeStoredProject({ snapshot, journal: [], checkpoint }).checkpoint).toBe(checkpoint);
  });
});

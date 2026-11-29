import { describe, expect, it } from 'vitest';
import type { CommandEnvelopeV1 } from '@iconforge/commands';
import type { IconV1 } from '@iconforge/project-model';
import { DRY_RUN_CONFIRMATION_WINDOW_MS, ProjectDispatcher } from './dispatcher.js';

const pid = '0198e09b-a810-7000-8000-000000000001';
let counter = 0x100;
const nextId = (): string => `0198e09b-a810-7000-8000-${(counter++).toString(16).padStart(12, '0')}`;
const env = (kind: CommandEnvelopeV1['actor']['kind'] = 'user') => ({ commandVersion: '1.0' as const, commandId: nextId(),
  projectId: pid, issuedAt: '2026-11-29T00:00:00Z', actor: { kind } });
const profile = (name: string) => ({ id: nextId(), name, target: 'sprite' as const, options: { idPrefix: 'if-', precision: 3 as const } });
const icon = (): IconV1 => ({ id: nextId(), name: 'heart', aliases: [], tags: [], viewBox: [0, 0, 24, 24], variants: [],
  accessibility: { kind: 'decorative' }, provenanceIds: [], nodes: [{ id: nextId(), type: 'line', visible: true, locked: false,
    x1: 2, y1: 2, x2: 20, y2: 2, stroke: { paint: { kind: 'token', token: 'currentColor' }, width: 3, cap: 'butt', join: 'miter', miterLimit: 4 } }] });

function creationGesture(): CommandEnvelopeV1[] {
  return [{ ...env(), type: 'project.create', payload: { id: pid, name: 'Untitled project' } },
    { ...env(), expectedRevision: 1, type: 'exportProfile.upsert', payload: { profile: profile('web-svg') } },
    { ...env(), expectedRevision: 2, type: 'exportProfile.upsert', payload: { profile: profile('web-sprite') } }];
}

describe('multi-command transactions (I-9)', () => {
  it('journals each command but undoes and redoes project creation as one unit, also after replay', () => {
    const dispatcher = new ProjectDispatcher();
    const results = dispatcher.dispatchTransaction(creationGesture());
    expect(results.map(result => result.revision)).toEqual([1, 2, 3]);
    expect(dispatcher.journal.map(entry => entry.joinsPrevious ?? false)).toEqual([false, true, true]);
    const created = dispatcher.project;
    for (const target of [dispatcher, ProjectDispatcher.replay(null, dispatcher.journal)]) {
      expect(target.project).toEqual(created);
      target.dispatch({ ...env(), type: 'history.undo', payload: {} });
      expect(target.project).toBeNull();
      expect(() => target.dispatch({ ...env(), type: 'history.undo', payload: {} })).toThrow('history.empty');
      target.dispatch({ ...env(), type: 'history.redo', payload: {} });
      expect(target.project?.exportProfiles.map(item => item.name)).toEqual(['web-svg', 'web-sprite']);
      expect(ProjectDispatcher.replay(null, target.journal).project).toEqual(target.project);
    }
  });

  it('is atomic: a failing later command leaves no state, journal or history behind', () => {
    const dispatcher = new ProjectDispatcher();
    const gesture = creationGesture();
    gesture[2] = { ...gesture[2]!, expectedRevision: 7 } as CommandEnvelopeV1;
    expect(() => dispatcher.dispatchTransaction(gesture)).toThrow('revision.conflict');
    expect(dispatcher.project).toBeNull();
    expect(dispatcher.journalLength).toBe(0);
    expect(() => dispatcher.dispatch({ ...env(), type: 'history.undo', payload: {} })).toThrow('history.empty');
  });

  it('is idempotent per gesture and rejects partial replays, mixed dry-runs and history commands', () => {
    const dispatcher = new ProjectDispatcher();
    const gesture = creationGesture();
    const first = dispatcher.dispatchTransaction(gesture);
    expect(dispatcher.dispatchTransaction(gesture)).toEqual(first);
    expect(dispatcher.journalLength).toBe(3);
    expect(() => dispatcher.dispatchTransaction([gesture[0]!, { ...env(), expectedRevision: 3, type: 'project.rename',
      payload: { name: 'x' } }])).toThrow('transaction.partially-applied');
    expect(() => dispatcher.dispatchTransaction([{ ...env(), type: 'project.rename', payload: { name: 'a' } },
      { ...env(), dryRun: true, type: 'project.rename', payload: { name: 'b' } }])).toThrow('transaction.mixed-dry-run');
    expect(() => dispatcher.dispatchTransaction([{ ...env(), type: 'history.undo', payload: {} }])).toThrow('transaction.history-unsupported');
    expect(() => dispatcher.dispatchTransaction([])).toThrow('transaction.empty');
  });

  it('previews a transaction as a dry-run without committing', () => {
    const dispatcher = new ProjectDispatcher();
    const results = dispatcher.dispatchTransaction(creationGesture().map(command => ({ ...command, dryRun: true })));
    expect(results.map(result => result.status)).toEqual(['dry-run', 'dry-run', 'dry-run']);
    expect(dispatcher.project).toBeNull();
    expect(dispatcher.journalLength).toBe(0);
  });
});

describe('dry-run confirmation policy (I-10, AC principle 4)', () => {
  function setup() {
    let now = 1_000_000;
    const dispatcher = new ProjectDispatcher(null, undefined, { now: () => now });
    dispatcher.dispatchTransaction(creationGesture());
    const target = icon();
    dispatcher.dispatch({ ...env(), type: 'icon.add', payload: { icon: target } });
    const batch = (kind: CommandEnvelopeV1['actor']['kind'], extra: Partial<CommandEnvelopeV1> = {}) => ({ ...env(kind),
      expectedRevision: dispatcher.revision, type: 'set.applyStyle' as const,
      payload: { iconIds: [target.id], changes: [{ op: 'setStrokePolicy' as const }] }, ...extra }) as CommandEnvelopeV1;
    return { dispatcher, target, batch, advance: (ms: number) => { now += ms; } };
  }

  it('lets interactive users apply batch and destructive commands directly', () => {
    const { dispatcher, batch } = setup();
    expect(dispatcher.dispatch(batch('user')).status).toBe('applied');
  });

  for (const kind of ['cli', 'mcp', 'webmcp', 'ai-proposal'] as const) {
    it(`requires a matching dry-run for ${kind} batch applies`, () => {
      const { dispatcher, batch } = setup();
      expect(() => dispatcher.dispatch(batch(kind))).toThrow('confirmation.required');
      const dry = batch(kind, { dryRun: true });
      expect(dispatcher.dispatch(dry).status).toBe('dry-run');
      expect(dispatcher.dispatch(batch(kind, { confirmsDryRun: dry.commandId })).status).toBe('applied');
    });
  }

  it('rejects unknown, expired, stale-revision and altered confirmations', () => {
    const { dispatcher, batch, advance, target } = setup();
    expect(() => dispatcher.dispatch(batch('mcp', { confirmsDryRun: nextId() }))).toThrow('confirmation.unknown-dry-run');
    const dry = batch('mcp', { dryRun: true });
    dispatcher.dispatch(dry);
    expect(() => dispatcher.dispatch({ ...batch('mcp', { confirmsDryRun: dry.commandId }),
      payload: { iconIds: [target.id, nextId()], changes: [{ op: 'setStrokePolicy' }] } } as CommandEnvelopeV1))
      .toThrow('confirmation.command-mismatch');
    expect(() => dispatcher.dispatch(batch('cli', { confirmsDryRun: dry.commandId }))).toThrow('confirmation.command-mismatch');
    const { expectedRevision: _omit, ...noRevision } = batch('mcp', { confirmsDryRun: dry.commandId });
    expect(() => dispatcher.dispatch(noRevision as CommandEnvelopeV1)).toThrow('confirmation.revision-mismatch');
    advance(DRY_RUN_CONFIRMATION_WINDOW_MS + 1);
    expect(() => dispatcher.dispatch(batch('mcp', { confirmsDryRun: dry.commandId }))).toThrow('confirmation.expired');
    const fresh = batch('mcp', { dryRun: true });
    dispatcher.dispatch(fresh);
    dispatcher.dispatch({ ...env(), expectedRevision: dispatcher.revision, type: 'project.rename', payload: { name: 'Moved on' } });
    expect(() => dispatcher.dispatch(batch('mcp', { confirmsDryRun: fresh.commandId, expectedRevision: dispatcher.revision })))
      .toThrow('confirmation.revision-mismatch');
  });

  it('accepts a confirmation exactly at the 10-minute boundary and covers destructive commands', () => {
    const { dispatcher, advance, target } = setup();
    const remove = { ...env('ai-proposal'), expectedRevision: dispatcher.revision, type: 'icon.remove' as const,
      payload: { iconId: target.id } };
    expect(() => dispatcher.dispatch(remove)).toThrow('confirmation.required');
    const dry = { ...remove, commandId: nextId(), dryRun: true };
    dispatcher.dispatch(dry);
    advance(DRY_RUN_CONFIRMATION_WINDOW_MS);
    expect(dispatcher.dispatch({ ...remove, confirmsDryRun: dry.commandId }).status).toBe('applied');
    // Non-batch, non-destructive commands from automation are not gated.
    expect(dispatcher.dispatch({ ...env('cli'), type: 'project.rename', payload: { name: 'Scripted' } }).status).toBe('applied');
  });

  it('does not re-check confirmations when replaying a journal', () => {
    const { dispatcher, batch } = setup();
    const dry = batch('mcp', { dryRun: true });
    dispatcher.dispatch(dry);
    dispatcher.dispatch(batch('mcp', { confirmsDryRun: dry.commandId }));
    expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(dispatcher.project);
  });
});

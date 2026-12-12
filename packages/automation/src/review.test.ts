import { describe, expect, it } from 'vitest';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { addComment, emptyReview, parseReview, recordDecision, resolveThread, ReviewError, reviewStatus } from './index.js';

const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const icon = (n: number, name: string): IconV1 => ({ id: id(n), name, aliases: [], tags: [], viewBox: [0, 0, 24, 24], variants: [],
  accessibility: { kind: 'decorative' }, provenanceIds: [], nodes: [] });
const project = (revision = 1): ProjectV1 => ({
  schemaVersion: '1.1', id: id(1), name: 'Review fixture', revision,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 }, style: 'outline',
    stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2, defaultPaintToken: 'currentColor',
    naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [], provenance: [], icons: [icon(10, 'home')], exportProfiles: [],
});
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
let counter = 0;
const context = (author: string) => ({ author, at: '2026-12-12T10:00:00.000Z', newId: () => `id-${++counter}` });

describe('review sidecar', () => {
  it('starts, replies to, resolves and reopens threads', () => {
    const p = project();
    const first = addComment(emptyReview(p), p, { text: '  Stroke looks heavy  ', iconId: id(10) }, context('Asha'));
    expect(first.thread).toMatchObject({ iconId: id(10), status: 'open', comments: [{ author: 'Asha', text: 'Stroke looks heavy' }] });
    const resolved = resolveThread(first.review, first.thread.id, context('Ben'));
    expect(resolved.threads[0]).toMatchObject({ status: 'resolved', resolvedBy: 'Ben' });
    expect(resolveThread(resolved, first.thread.id, context('Ben'))).toBe(resolved);
    const reopened = addComment(resolved, p, { text: 'Still heavy at 16px', threadId: first.thread.id }, context('Asha'));
    expect(reopened.thread.status).toBe('open');
    expect(reopened.thread).not.toHaveProperty('resolvedBy');
    expect(reopened.thread.comments).toHaveLength(2);
    const setWide = addComment(reopened.review, p, { text: 'Ship after the font build' }, context('Ben'));
    expect(setWide.thread).not.toHaveProperty('iconId');
    expect(parseReview(JSON.parse(JSON.stringify(setWide.review)), p)).toEqual(setWide.review);
  });

  it('refuses bad input with stable codes', () => {
    const p = project();
    const code = (fn: () => unknown) => { try { fn(); } catch (error) { return (error as ReviewError).code; } return 'none'; };
    expect(code(() => addComment(emptyReview(p), p, { text: '   ' }, context('A')))).toBe('review.text');
    expect(code(() => addComment(emptyReview(p), p, { text: 'x' }, context(' ')))).toBe('review.author');
    expect(code(() => addComment(emptyReview(p), p, { text: 'x', iconId: id(99) }, context('A')))).toBe('review.icon.unknown');
    expect(code(() => addComment(emptyReview(p), p, { text: 'x', threadId: 'nope' }, context('A')))).toBe('review.thread.unknown');
    expect(code(() => resolveThread(emptyReview(p), 'nope', context('A')))).toBe('review.thread.unknown');
    expect(code(() => parseReview({ ...emptyReview(p), projectId: id(2) }, p))).toBe('review.project-mismatch');
    expect(code(() => parseReview({ ...emptyReview(p), extra: 1 }, p))).toBe('review.invalid');
    expect(code(() => parseReview({ ...emptyReview(p), threads: [{ id: 't', status: 'open', comments: [] }] }, p))).toBe('review.invalid');
    expect(code(() => parseReview({ ...emptyReview(p), decisions: [{ author: 'A', at: 'yesterday', decision: 'approved', revision: 1,
      projectSha256: HASH_A }] }, p))).toBe('review.invalid');
  });

  it('approves only the exact project version, with no open thread and no current change request', () => {
    const p = project(3);
    let review = recordDecision(emptyReview(p), p, HASH_A, { decision: 'approved', note: 'Looks good' }, context('Asha'));
    expect(reviewStatus(review, HASH_A)).toMatchObject({ approved: true, stale: 0, openThreads: 0 });
    expect(reviewStatus(review, HASH_B)).toMatchObject({ approved: false, stale: 1, current: [] });
    review = recordDecision(review, p, HASH_A, { decision: 'changes-requested' }, context('Ben'));
    expect(reviewStatus(review, HASH_A).approved).toBe(false);
    review = recordDecision(review, p, HASH_A, { decision: 'approved' }, context('Ben'));
    expect(reviewStatus(review, HASH_A)).toMatchObject({ approved: true, current: [{ author: 'Asha' }, { author: 'Ben', decision: 'approved' }] });
    const open = addComment(review, p, { text: 'One more thing' }, context('Cara'));
    expect(reviewStatus(open.review, HASH_A)).toMatchObject({ approved: false, openThreads: 1 });
    expect(review.decisions[0]).toMatchObject({ revision: 3, projectSha256: HASH_A, note: 'Looks good' });
  });
});

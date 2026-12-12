import type { ProjectV1 } from '@iconforge/project-model';

/**
 * Review comments and approvals (ADR-033). They live in a sidecar file next to the project (`<project>.review.json`), not in the
 * project, so reviewing never changes the icons, the project hash or the format. Teams share the sidecar the way they share the
 * project (a repository, a shared folder). Every function here is pure; the CLI reads and writes the file.
 */
export const REVIEW_VERSION = '1' as const;
export const MAX_REVIEW_BYTES = 4 * 1024 * 1024;
export const REVIEW_LIMITS = { threads: 5000, commentsPerThread: 500, text: 4000, author: 80, note: 1000 } as const;

export interface ReviewCommentV1 { id: string; author: string; at: string; text: string }
export interface ReviewThreadV1 {
  id: string;
  /** The icon the thread is about; absent for a comment on the whole set. */
  iconId?: string;
  status: 'open' | 'resolved';
  comments: ReviewCommentV1[];
  resolvedBy?: string;
  resolvedAt?: string;
}
export interface ReviewDecisionV1 {
  author: string;
  at: string;
  decision: 'approved' | 'changes-requested';
  /** The project revision and the SHA-256 of its canonical JSON when the decision was made. */
  revision: number;
  projectSha256: string;
  note?: string;
}
export interface ReviewFileV1 {
  reviewVersion: typeof REVIEW_VERSION;
  projectId: string;
  threads: ReviewThreadV1[];
  decisions: ReviewDecisionV1[];
}

export class ReviewError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const ID = /^[a-z0-9-]{1,64}$/;
const SHA = /^[0-9a-f]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

function keys(value: unknown, path: string, allowed: readonly string[], required: readonly string[]): Json {
  if (!isObject(value)) throw new ReviewError('review.invalid', `${path} must be an object`);
  const extra = Object.keys(value).find(key => !allowed.includes(key));
  if (extra !== undefined) throw new ReviewError('review.invalid', `${path} has an unknown key: ${extra}`);
  const missing = required.find(key => !(key in value));
  if (missing !== undefined) throw new ReviewError('review.invalid', `${path} is missing ${missing}`);
  return value;
}

function text(value: unknown, path: string, max: number, pattern?: RegExp): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max || (pattern && !pattern.test(value))) {
    throw new ReviewError('review.invalid', `${path} is not valid`);
  }
  return value;
}

export function emptyReview(project: ProjectV1): ReviewFileV1 {
  return { reviewVersion: REVIEW_VERSION, projectId: project.id, threads: [], decisions: [] };
}

/** Strict parse of a sidecar. It must belong to this project (same project id). */
export function parseReview(value: unknown, project: ProjectV1): ReviewFileV1 {
  const root = keys(value, 'review', ['reviewVersion', 'projectId', 'threads', 'decisions'], ['reviewVersion', 'projectId', 'threads', 'decisions']);
  if (root['reviewVersion'] !== REVIEW_VERSION) throw new ReviewError('review.invalid', `reviewVersion must be "${REVIEW_VERSION}"`);
  if (root['projectId'] !== project.id) throw new ReviewError('review.project-mismatch', 'The review file belongs to another project');
  const threads = root['threads'];
  const decisions = root['decisions'];
  if (!Array.isArray(threads) || threads.length > REVIEW_LIMITS.threads) throw new ReviewError('review.invalid', 'threads must be a list');
  if (!Array.isArray(decisions) || decisions.length > REVIEW_LIMITS.threads) throw new ReviewError('review.invalid', 'decisions must be a list');
  const seen = new Set<string>();
  return {
    reviewVersion: REVIEW_VERSION,
    projectId: project.id,
    threads: threads.map((raw, index) => {
      const path = `threads[${index}]`;
      const thread = keys(raw, path, ['id', 'iconId', 'status', 'comments', 'resolvedBy', 'resolvedAt'], ['id', 'status', 'comments']);
      const id = text(thread['id'], `${path}.id`, 64, ID);
      if (seen.has(id)) throw new ReviewError('review.invalid', `${path}.id is used twice`);
      seen.add(id);
      if (thread['status'] !== 'open' && thread['status'] !== 'resolved') throw new ReviewError('review.invalid', `${path}.status is not valid`);
      const comments = thread['comments'];
      if (!Array.isArray(comments) || comments.length === 0 || comments.length > REVIEW_LIMITS.commentsPerThread) {
        throw new ReviewError('review.invalid', `${path}.comments must be a non-empty list`);
      }
      return {
        id,
        ...(thread['iconId'] === undefined ? {} : { iconId: text(thread['iconId'], `${path}.iconId`, 64) }),
        status: thread['status'],
        comments: comments.map((rawComment, n) => {
          const cpath = `${path}.comments[${n}]`;
          const comment = keys(rawComment, cpath, ['id', 'author', 'at', 'text'], ['id', 'author', 'at', 'text']);
          const commentId = text(comment['id'], `${cpath}.id`, 64, ID);
          if (seen.has(commentId)) throw new ReviewError('review.invalid', `${cpath}.id is used twice`);
          seen.add(commentId);
          return { id: commentId, author: text(comment['author'], `${cpath}.author`, REVIEW_LIMITS.author),
            at: text(comment['at'], `${cpath}.at`, 30, ISO), text: text(comment['text'], `${cpath}.text`, REVIEW_LIMITS.text) };
        }),
        ...(thread['resolvedBy'] === undefined ? {} : { resolvedBy: text(thread['resolvedBy'], `${path}.resolvedBy`, REVIEW_LIMITS.author) }),
        ...(thread['resolvedAt'] === undefined ? {} : { resolvedAt: text(thread['resolvedAt'], `${path}.resolvedAt`, 30, ISO) }),
      };
    }),
    decisions: decisions.map((raw, index) => {
      const path = `decisions[${index}]`;
      const decision = keys(raw, path, ['author', 'at', 'decision', 'revision', 'projectSha256', 'note'], ['author', 'at', 'decision', 'revision', 'projectSha256']);
      if (decision['decision'] !== 'approved' && decision['decision'] !== 'changes-requested') {
        throw new ReviewError('review.invalid', `${path}.decision is not valid`);
      }
      if (!Number.isInteger(decision['revision']) || (decision['revision'] as number) < 0) throw new ReviewError('review.invalid', `${path}.revision is not valid`);
      return {
        author: text(decision['author'], `${path}.author`, REVIEW_LIMITS.author), at: text(decision['at'], `${path}.at`, 30, ISO),
        decision: decision['decision'], revision: decision['revision'] as number,
        projectSha256: text(decision['projectSha256'], `${path}.projectSha256`, 64, SHA),
        ...(decision['note'] === undefined ? {} : { note: text(decision['note'], `${path}.note`, REVIEW_LIMITS.note) }),
      };
    }),
  };
}

export interface ReviewContext { author: string; at: string; newId: () => string }

function checkAuthor(author: string): string {
  const value = author.trim();
  if (!value || value.length > REVIEW_LIMITS.author) throw new ReviewError('review.author', `Give an author name of 1 to ${REVIEW_LIMITS.author} characters`);
  return value;
}

function checkText(value: string, max: number, what: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) throw new ReviewError('review.text', `${what} must be 1 to ${max} characters`);
  return trimmed;
}

/** Start a thread (on an icon or the whole set) or reply to one. Replying to a resolved thread reopens it. */
export function addComment(review: ReviewFileV1, project: ProjectV1, input: { text: string; iconId?: string; threadId?: string },
  context: ReviewContext): { review: ReviewFileV1; thread: ReviewThreadV1 } {
  const comment: ReviewCommentV1 = { id: context.newId(), author: checkAuthor(context.author), at: context.at,
    text: checkText(input.text, REVIEW_LIMITS.text, 'A comment') };
  if (input.threadId !== undefined) {
    if (input.iconId !== undefined) throw new ReviewError('review.argument', 'Reply to a thread or name an icon, not both');
    const existing = review.threads.find(thread => thread.id === input.threadId);
    if (!existing) throw new ReviewError('review.thread.unknown', `No thread ${input.threadId}`);
    if (existing.comments.length >= REVIEW_LIMITS.commentsPerThread) throw new ReviewError('review.limit', 'This thread is full');
    const { resolvedBy: _by, resolvedAt: _at, ...rest } = existing;
    const thread: ReviewThreadV1 = { ...rest, status: 'open', comments: [...existing.comments, comment] };
    return { review: { ...review, threads: review.threads.map(item => item.id === thread.id ? thread : item) }, thread };
  }
  if (input.iconId !== undefined && !project.icons.some(icon => icon.id === input.iconId)) {
    throw new ReviewError('review.icon.unknown', `No icon ${input.iconId}`);
  }
  if (review.threads.length >= REVIEW_LIMITS.threads) throw new ReviewError('review.limit', 'The review has too many threads');
  const thread: ReviewThreadV1 = { id: context.newId(), ...(input.iconId === undefined ? {} : { iconId: input.iconId }), status: 'open', comments: [comment] };
  return { review: { ...review, threads: [...review.threads, thread] }, thread };
}

export function resolveThread(review: ReviewFileV1, threadId: string, context: Omit<ReviewContext, 'newId'>): ReviewFileV1 {
  const existing = review.threads.find(thread => thread.id === threadId);
  if (!existing) throw new ReviewError('review.thread.unknown', `No thread ${threadId}`);
  if (existing.status === 'resolved') return review;
  const thread: ReviewThreadV1 = { ...existing, status: 'resolved', resolvedBy: checkAuthor(context.author), resolvedAt: context.at };
  return { ...review, threads: review.threads.map(item => item.id === threadId ? thread : item) };
}

/** Record an approval or a request for changes against the project exactly as it is now (revision and hash). */
export function recordDecision(review: ReviewFileV1, project: ProjectV1, projectSha256: string,
  input: { decision: ReviewDecisionV1['decision']; note?: string }, context: Omit<ReviewContext, 'newId'>): ReviewFileV1 {
  if (!SHA.test(projectSha256)) throw new ReviewError('review.invalid', 'projectSha256 must be a SHA-256 hex digest');
  if (review.decisions.length >= REVIEW_LIMITS.threads) throw new ReviewError('review.limit', 'The review has too many decisions');
  const decision: ReviewDecisionV1 = { author: checkAuthor(context.author), at: context.at, decision: input.decision,
    revision: project.revision, projectSha256, ...(input.note === undefined ? {} : { note: checkText(input.note, REVIEW_LIMITS.note, 'A note') }) };
  return { ...review, decisions: [...review.decisions, decision] };
}

export interface ReviewStatus {
  openThreads: number;
  resolvedThreads: number;
  /** Each reviewer's latest decision on the project as it is now; older decisions are stale. */
  current: ReviewDecisionV1[];
  /** Reviewers whose latest decision was on an earlier version of the project. */
  stale: number;
  /** Approved: at least one current approval, no current request for changes and no open thread. */
  approved: boolean;
}

export function reviewStatus(review: ReviewFileV1, projectSha256: string): ReviewStatus {
  const latest = new Map<string, ReviewDecisionV1>();
  for (const decision of review.decisions) latest.set(decision.author, decision);
  const current = [...latest.values()].filter(decision => decision.projectSha256 === projectSha256);
  const openThreads = review.threads.filter(thread => thread.status === 'open').length;
  return {
    openThreads,
    resolvedThreads: review.threads.length - openThreads,
    current,
    stale: latest.size - current.length,
    approved: openThreads === 0 && current.some(item => item.decision === 'approved') && !current.some(item => item.decision === 'changes-requested'),
  };
}

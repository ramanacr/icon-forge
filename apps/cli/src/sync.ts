import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openProjectArchive } from '@iconforge/persistence';
import type { ParsedArgs } from './args.js';
import { CliError } from './errors.js';
import { exists, sha256Hex, writeFileAtomic } from './fs-util.js';
import { ProjectFile } from './project-file.js';

/**
 * `iconforge sync`: push and pull a project to a self-run IconForge sync server (apps/sync-server, ADR-035).
 * The link to the server lives in `<project>.sync.json`: server, project id and the SHA-256 and revision last synced.
 * The token is read from an environment variable and is never written anywhere.
 */

export const SYNC_ACTIONS = ['status', 'push', 'pull', 'share', 'shares', 'unshare'] as const;
type SyncAction = typeof SYNC_ACTIONS[number];
type Result = { exitCode: 0 | 1; data: Record<string, unknown>; text?: string };

const MAX_PROJECT_BYTES = 64 * 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const TIMEOUT_MS = 120_000;
const DEFAULT_TOKEN_ENV = 'ICONFORGE_SYNC_TOKEN';
const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface SyncLink { format: 'iconforge-sync'; version: 1; server: string; projectId: string; sha256: string; revision: number }

const flag = (args: ParsedArgs, name: string): string | undefined => {
  const value = args.flags[name];
  return typeof value === 'string' ? value : undefined;
};

/** An https URL (http only for this computer), with no user, query or fragment; returned without a trailing slash. */
export function serverUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new CliError('sync.server.invalid', 2, `--server ${JSON.stringify(value.slice(0, 200))} is not a URL`); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new CliError('sync.server.insecure', 2, 'The sync server must use https (plain http is allowed only for localhost)');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new CliError('sync.server.invalid', 2, 'The server URL cannot carry a user name, password, query or fragment');
  }
  return url.href.replace(/\/+$/, '');
}

function token(args: ParsedArgs): string {
  const name = flag(args, 'token-env') ?? DEFAULT_TOKEN_ENV;
  if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(name)) throw new CliError('cli.argument.invalid', 2, '--token-env must name an environment variable such as ICONFORGE_SYNC_TOKEN');
  const value = process.env[name]?.trim();
  if (!value) throw new CliError('sync.token.missing', 2, `Set ${name} to your sync token (the server's admin makes one with hash-token --new)`);
  return value;
}

const linkPath = (projectPath: string): string => `${resolve(projectPath)}.sync.json`;

async function readLink(path: string): Promise<{ link: SyncLink; sha256: string } | null> {
  let bytes: Buffer;
  try {
    if ((await stat(path)).size > MAX_JSON_BYTES) throw new CliError('sync.link.invalid', 2, `${path} is not a sync link file`);
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let parsed: Partial<SyncLink>;
  try { parsed = JSON.parse(bytes.toString('utf8')) as Partial<SyncLink>; }
  catch { throw new CliError('sync.link.invalid', 2, `${path} is not valid JSON`); }
  if (parsed?.format !== 'iconforge-sync' || parsed.version !== 1 || typeof parsed.server !== 'string' || typeof parsed.projectId !== 'string'
    || !UUID.test(parsed.projectId) || typeof parsed.sha256 !== 'string' || !SHA256.test(parsed.sha256)
    || typeof parsed.revision !== 'number' || !Number.isSafeInteger(parsed.revision) || parsed.revision < 1) {
    throw new CliError('sync.link.invalid', 2, `${path} is not a sync link file`);
  }
  return { link: { ...parsed, server: serverUrl(parsed.server) } as SyncLink, sha256: sha256Hex(bytes) };
}

async function writeLink(path: string, link: SyncLink, previousSha256: string | null): Promise<void> {
  await writeFileAtomic(path, new TextEncoder().encode(`${JSON.stringify(link, null, 2)}\n`), previousSha256);
}

interface Reply { status: number; headers: Headers; body: Uint8Array }

async function readCapped(response: Response, max: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > max) throw new CliError('sync.response.too-large', 3, 'The server sent more than a project can hold');
  if (!response.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    total += chunk.length;
    if (total > max) throw new CliError('sync.response.too-large', 3, 'The server sent more than a project can hold');
    chunks.push(chunk);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

async function call(server: string, auth: string, method: string, path: string,
  options: { headers?: Record<string, string>; body?: Uint8Array; max?: number } = {}): Promise<Reply> {
  let response: Response;
  try {
    response = await fetch(`${server}${path}`, {
      method,
      // Never follow a redirect: it could carry the token to another host.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Bearer ${auth}`, ...(options.body ? { 'content-type': 'application/vnd.iconforge.project+zip' } : {}), ...options.headers },
      ...(options.body ? { body: new Blob([new Uint8Array(options.body)]) } : {}),
    });
  } catch (error) {
    const reason = error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error);
    throw new CliError('sync.unreachable', 3, `Could not reach ${server}: ${reason}`);
  }
  const body = method === 'HEAD' ? new Uint8Array() : await readCapped(response, options.max ?? MAX_JSON_BYTES);
  if (response.status === 401) throw new CliError('sync.unauthorized', 2, 'The server did not accept the sync token');
  if (response.status === 429) throw new CliError('sync.rate-limited', 3, 'The server asked to slow down; try again in a minute');
  if (response.status >= 500) throw new CliError('sync.server-error', 3, `The server failed (${response.status})`);
  return { status: response.status, headers: response.headers, body };
}

function serverError(reply: Reply): { code: string; message: string } {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(reply.body)) as { code?: unknown; message?: unknown };
    if (typeof parsed.code === 'string' && typeof parsed.message === 'string') return { code: parsed.code.slice(0, 80), message: parsed.message.slice(0, 500) };
  } catch { /* fall through */ }
  return { code: 'sync.unexpected', message: `The server answered ${reply.status}` };
}

function fail(reply: Reply): never {
  const { code, message } = serverError(reply);
  throw new CliError(code, reply.status === 412 || reply.status === 404 ? 1 : 2, message);
}

function json<T>(reply: Reply): T {
  try { return JSON.parse(new TextDecoder().decode(reply.body)) as T; }
  catch { throw new CliError('sync.unexpected', 3, 'The server sent an answer this CLI cannot read'); }
}

const etagSha = (reply: Reply): string | null => /^"([0-9a-f]{64})"$/.exec(reply.headers.get('etag') ?? '')?.[1] ?? null;
const revisionOf = (reply: Reply): number => Number(reply.headers.get('x-iconforge-revision') ?? '0');

/** Checks downloaded bytes before they replace anything: a project archive this CLI can edit, with the expected id. */
async function checkDownload(bytes: Uint8Array, projectId: string): Promise<void> {
  let opened: Awaited<ReturnType<typeof openProjectArchive>>;
  try { opened = await openProjectArchive(bytes); }
  catch (error) { throw new CliError('sync.download.invalid', 3, `The server sent a project that does not open: ${error instanceof Error ? error.message : String(error)}`); }
  if (opened.mode !== 'read-write') throw new CliError('sync.download.read-only', 1, 'The server copy was saved by a newer IconForge; update this CLI to pull it');
  if (opened.project.id.toLowerCase() !== projectId.toLowerCase()) throw new CliError('sync.download.invalid', 3, 'The server sent another project');
}

async function localBytes(path: string): Promise<{ bytes: Uint8Array; sha256: string; projectId: string }> {
  const file = await new ProjectFile(path).load();
  const bytes = new Uint8Array(await readFile(path));
  return { bytes, sha256: sha256Hex(bytes), projectId: file.project.id.toLowerCase() };
}

function requireLink(found: { link: SyncLink; sha256: string } | null, projectPath: string): { link: SyncLink; sha256: string } {
  if (!found) throw new CliError('sync.not-linked', 2, `${projectPath} is not linked to a sync server yet; run iconforge sync push ${projectPath} --server <url>`);
  return found;
}

function serverFor(args: ParsedArgs, link: SyncLink | null): string {
  const given = flag(args, 'server');
  if (given !== undefined) {
    const url = serverUrl(given);
    if (link && url !== link.server) throw new CliError('sync.server.mismatch', 2, `This project is linked to ${link.server}; remove its .sync.json to link it to another server`);
    return url;
  }
  if (link) return link.server;
  throw new CliError('cli.argument.required', 2, 'Missing --server');
}

export async function sync(args: ParsedArgs): Promise<Result> {
  const action = args.positionals[0] as SyncAction;
  if (!(SYNC_ACTIONS as readonly string[]).includes(action)) throw new CliError('cli.argument.invalid', 2, `--action must be one of ${SYNC_ACTIONS.join(', ')}`);
  const projectPath = resolve(args.positionals[1]!);
  const linkFile = linkPath(projectPath);
  const found = await readLink(linkFile);

  if (action === 'pull') return pull(args, projectPath, linkFile, found);

  if (action === 'push') {
    const local = await localBytes(projectPath);
    if (found && found.link.projectId !== local.projectId) throw new CliError('sync.link.invalid', 2, `${linkFile} belongs to another project`);
    const server = serverFor(args, found?.link ?? null);
    const auth = token(args);
    if (found && found.link.sha256 === local.sha256) {
      return { exitCode: 0, data: { ok: true, changed: false, revision: found.link.revision, server }, text: `nothing to push; ${server} has revision ${found.link.revision} from your last sync` };
    }
    const precondition: Record<string, string> = found ? { 'if-match': `"${found.link.sha256}"` } : { 'if-none-match': '*' };
    const reply = await call(server, auth, 'PUT', `/api/v1/projects/${local.projectId}`, { headers: precondition, body: local.bytes });
    if (reply.status === 412) {
      throw new CliError('sync.conflict', 1, found
        ? 'Someone pushed a newer version since your last sync, so nothing was pushed. Keep your copy with "sync pull --out <other file>", compare, then push from the version you keep after pulling'
        : 'This project is already on the server, so nothing was pushed. Pull it into another file with "sync pull <file> --server <url> --id <id>" and compare');
    }
    if (reply.status === 404) throw new CliError('sync.not-found', 1, `The project was deleted on the server; remove ${linkFile} to push it again as new`);
    if (reply.status !== 200 && reply.status !== 201) fail(reply);
    const body = json<{ revision: number; sha256: string }>(reply);
    if (body.sha256 !== local.sha256) throw new CliError('sync.unexpected', 3, 'The server stored different bytes than were sent');
    await writeLink(linkFile, { format: 'iconforge-sync', version: 1, server, projectId: local.projectId, sha256: local.sha256, revision: body.revision }, found?.sha256 ?? null);
    return { exitCode: 0, data: { ok: true, changed: true, created: reply.status === 201, revision: body.revision, server, projectId: local.projectId },
      text: `pushed revision ${body.revision} to ${server}` };
  }

  const { link } = requireLink(found, projectPath);
  const server = serverFor(args, link);
  const auth = token(args);
  const base = `/api/v1/projects/${link.projectId}`;

  if (action === 'status') {
    const local = await localBytes(projectPath);
    const localChanged = local.sha256 !== link.sha256;
    const reply = await call(server, auth, 'HEAD', base);
    if (reply.status === 404) {
      return { exitCode: 0, data: { ok: true, state: 'deleted-on-server', localChanges: localChanged, server },
        text: `the project is no longer on ${server}${localChanged ? '; you have local changes' : ''}` };
    }
    if (reply.status !== 200) fail(reply);
    const serverChanged = etagSha(reply) !== link.sha256;
    const state = localChanged && serverChanged ? 'diverged' : localChanged ? 'local-changes' : serverChanged ? 'server-changes' : 'up-to-date';
    const text = {
      'up-to-date': `up to date with revision ${link.revision} on ${server}`,
      'local-changes': `local changes not pushed yet (server is at revision ${link.revision})`,
      'server-changes': `the server has a newer revision (${revisionOf(reply)}); pull to get it`,
      diverged: `both changed since revision ${link.revision}: the server is at ${revisionOf(reply)} and you have local changes`,
    }[state];
    return { exitCode: 0, data: { ok: true, state, localChanges: localChanged, serverRevision: revisionOf(reply), syncedRevision: link.revision, server }, text };
  }

  if (action === 'share') {
    const reply = await call(server, auth, 'POST', `${base}/shares`);
    if (reply.status !== 201) fail(reply);
    const body = json<{ id: string; path: string }>(reply);
    const url = `${server}${body.path}`;
    return { exitCode: 0, data: { ok: true, id: body.id, url },
      text: `${url}\nAnyone with this link can download the latest version until you run: iconforge sync unshare ${args.positionals[1]} --share ${body.id}\nThe link is shown only now.` };
  }

  if (action === 'shares') {
    const reply = await call(server, auth, 'GET', `${base}/shares`);
    if (reply.status !== 200) fail(reply);
    const shares = json<{ id: string; createdAt: string; createdBy: string }[]>(reply);
    return { exitCode: 0, data: { ok: true, shares },
      text: shares.length ? shares.map(share => `${share.id} made by ${share.createdBy} at ${share.createdAt}`).join('\n') : 'no share links' };
  }

  const shareId = flag(args, 'share');
  if (shareId === undefined || !/^[0-9a-f]{16}$/.test(shareId)) throw new CliError('cli.argument.required', 2, 'Give --share with the 16-character id that "sync shares" lists');
  const reply = await call(server, auth, 'DELETE', `/api/v1/shares/${shareId}`);
  if (reply.status !== 204) fail(reply);
  return { exitCode: 0, data: { ok: true, id: shareId }, text: `share link ${shareId} no longer works` };
}

async function pull(args: ParsedArgs, projectPath: string, linkFile: string, found: { link: SyncLink; sha256: string } | null): Promise<Result> {
  const out = flag(args, 'out');
  const idFlag = flag(args, 'id');
  if (idFlag !== undefined && !UUID.test(idFlag)) throw new CliError('cli.argument.invalid', 2, '--id must be a project id (a UUID)');
  const present = await exists(projectPath);

  // A copy into another file: the link and the local project stay as they are.
  if (out !== undefined) {
    const target = resolve(out);
    if (await exists(target)) throw new CliError('cli.output.exists', 2, `${out} already exists`);
    const projectId = (idFlag ?? found?.link.projectId)?.toLowerCase();
    if (!projectId) throw new CliError('cli.argument.required', 2, 'Missing --id');
    const server = serverFor(args, found?.link ?? null);
    const reply = await call(server, token(args), 'GET', `/api/v1/projects/${projectId}`, { max: MAX_PROJECT_BYTES });
    if (reply.status !== 200) fail(reply);
    await checkDownload(reply.body, projectId);
    await writeFileAtomic(target, reply.body, null);
    return { exitCode: 0, data: { ok: true, out: target, revision: revisionOf(reply) }, text: `saved revision ${revisionOf(reply)} to ${target}` };
  }

  if (!present) {
    if (found) throw new CliError('sync.link.invalid', 2, `${linkFile} exists but the project does not; remove it or restore the project`);
    if (idFlag === undefined) throw new CliError('cli.argument.required', 2, 'Missing --id: name the project to download');
    const projectId = idFlag.toLowerCase();
    const server = serverFor(args, null);
    const reply = await call(server, token(args), 'GET', `/api/v1/projects/${projectId}`, { max: MAX_PROJECT_BYTES });
    if (reply.status !== 200) fail(reply);
    await checkDownload(reply.body, projectId);
    const sha = sha256Hex(reply.body);
    if (etagSha(reply) !== sha) throw new CliError('sync.unexpected', 3, 'The download does not match the server\'s ETag');
    await writeFileAtomic(projectPath, reply.body, null);
    await writeLink(linkFile, { format: 'iconforge-sync', version: 1, server, projectId, sha256: sha, revision: revisionOf(reply) }, null);
    return { exitCode: 0, data: { ok: true, changed: true, revision: revisionOf(reply), server }, text: `downloaded revision ${revisionOf(reply)} from ${server}` };
  }

  const { link, sha256: linkSha } = requireLink(found, projectPath);
  if (idFlag !== undefined && idFlag.toLowerCase() !== link.projectId) throw new CliError('sync.link.invalid', 2, `${projectPath} is linked to another project id`);
  const server = serverFor(args, link);
  const local = await localBytes(projectPath);
  if (local.sha256 !== link.sha256) {
    throw new CliError('sync.local-changes', 1, 'You have changes that are not pushed, so nothing was pulled. Push them first, or keep the server copy apart with --out <other file>');
  }
  const reply = await call(server, token(args), 'GET', `/api/v1/projects/${link.projectId}`, { headers: { 'if-none-match': `"${link.sha256}"` }, max: MAX_PROJECT_BYTES });
  if (reply.status === 304) {
    return { exitCode: 0, data: { ok: true, changed: false, revision: link.revision, server }, text: `already up to date with revision ${link.revision}` };
  }
  if (reply.status === 404) throw new CliError('sync.not-found', 1, `The project was deleted on the server; your copy is unchanged`);
  if (reply.status !== 200) fail(reply);
  await checkDownload(reply.body, link.projectId);
  const sha = sha256Hex(reply.body);
  if (etagSha(reply) !== sha) throw new CliError('sync.unexpected', 3, 'The download does not match the server\'s ETag');
  // Compare-and-swap on the bytes read above: a save in between makes this fail instead of being overwritten.
  await writeFileAtomic(projectPath, reply.body, local.sha256);
  await writeLink(linkFile, { ...link, server, sha256: sha, revision: revisionOf(reply) }, linkSha);
  return { exitCode: 0, data: { ok: true, changed: true, revision: revisionOf(reply), server }, text: `pulled revision ${revisionOf(reply)} from ${server}` };
}

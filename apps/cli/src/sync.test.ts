import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, id, run, workspace } from './test-helpers.js';
import { serverUrl } from './sync.js';

/**
 * A small stand-in for apps/sync-server, following the same protocol: strong SHA-256 ETags, If-None-Match: * to create,
 * If-Match to update, 412 with the current ETag on a conflict, and share links. The real server is tested by its own
 * self-test (apps/sync-server/tests).
 */
const TOKEN = randomBytes(24).toString('base64url');
const projects = new Map<string, { bytes: Buffer; sha: string; revision: number }>();
const shares = new Map<string, string>();
let server: Server;
let base = '';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const send = (res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) });
  res.end(body === undefined ? undefined : JSON.stringify(body));
};
const readBody = (req: IncomingMessage) => new Promise<Buffer>(done => { const parts: Buffer[] = []; req.on('data', part => parts.push(part)); req.on('end', () => done(Buffer.concat(parts))); });

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = req.url ?? '';
  if (url === '/redirect/api/v1/projects/' + id(1)) { res.writeHead(302, { location: 'http://127.0.0.1:9/elsewhere' }); res.end(); return; }
  const shared = /^\/api\/v1\/shared\/(.+)$/.exec(url);
  if (shared) {
    const project = projects.get(shares.get(shared[1]!) ?? '');
    if (!project) { send(res, 404, { code: 'sync.not-found', message: 'This share link does not work' }); return; }
    res.writeHead(200, { 'content-disposition': 'attachment' }); res.end(project.bytes); return;
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) { send(res, 401, { code: 'sync.unauthorized', message: 'A valid sync token is needed' }); return; }
  const unshare = /^\/api\/v1\/shares\/([0-9a-f]{16})$/.exec(url);
  if (unshare && req.method === 'DELETE') {
    const key = [...shares.keys()].find(token => sha(Buffer.from(token)).startsWith(unshare[1]!));
    if (!key) { send(res, 404, { code: 'sync.not-found', message: 'There is no such share link' }); return; }
    shares.delete(key); send(res, 204); return;
  }
  const match = /^\/api\/v1\/projects\/([0-9a-f-]{36})(\/shares)?$/.exec(url);
  if (!match) { send(res, 404, { code: 'sync.not-found', message: 'nothing here' }); return; }
  const projectId = match[1]!;
  const current = projects.get(projectId);
  if (match[2]) {
    if (!current) { send(res, 404, { code: 'sync.not-found', message: 'There is no such project on this server' }); return; }
    if (req.method === 'POST') {
      const token = randomBytes(32).toString('base64url');
      shares.set(token, projectId);
      send(res, 201, { id: sha(Buffer.from(token)).slice(0, 16), projectId, token, path: `/api/v1/shared/${token}`, createdAt: '2026-12-12T00:00:00Z', createdBy: 'alice' });
      return;
    }
    send(res, 200, [...shares].filter(([, project]) => project === projectId)
      .map(([token]) => ({ id: sha(Buffer.from(token)).slice(0, 16), projectId, createdAt: '2026-12-12T00:00:00Z', createdBy: 'alice' })));
    return;
  }
  const etag = current ? `"${current.sha}"` : '';
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!current) { send(res, 404, { code: 'sync.not-found', message: 'There is no such project on this server' }); return; }
    const headers = { etag, 'x-iconforge-revision': String(current.revision) };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
    res.writeHead(200, { ...headers, 'content-length': String(current.bytes.length) });
    res.end(req.method === 'HEAD' ? undefined : current.bytes);
    return;
  }
  if (req.method === 'PUT') {
    const body = await readBody(req);
    const ifMatch = req.headers['if-match'];
    const create = req.headers['if-none-match'] === '*';
    if (!ifMatch && !create) { send(res, 428, { code: 'sync.precondition-required', message: 'precondition' }); return; }
    if (create ? current !== undefined : current === undefined) {
      if (!current) { send(res, 404, { code: 'sync.not-found', message: 'There is no such project on this server' }); return; }
    }
    if ((create && current) || (!create && ifMatch !== etag)) { send(res, 412, { code: 'sync.conflict', message: 'conflict' }, current ? { etag } : {}); return; }
    const next = { bytes: body, sha: sha(body), revision: (current?.revision ?? 0) + 1 };
    if (current?.sha === next.sha) { send(res, 200, { id: projectId, revision: current.revision, sha256: current.sha, changed: false }, { etag }); return; }
    projects.set(projectId, next);
    send(res, current ? 200 : 201, { id: projectId, revision: next.revision, sha256: next.sha, changed: true }, { etag: `"${next.sha}"` });
    return;
  }
  send(res, 405, { code: 'sync.method', message: 'no' });
}

beforeAll(async () => {
  server = createServer((req, res) => { void handle(req, res); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
afterAll(async () => { await new Promise(done => server.close(done)); });

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(fn => fn()));
  projects.clear(); shares.clear();
  delete process.env['ICONFORGE_SYNC_TOKEN']; delete process.env['OTHER_SYNC_TOKEN'];
});
const setup = async () => { const w = await workspace(fixture()); cleanups.push(w.cleanup); return w; };
const rename = async (root: string, file: string, name: string) => {
  const command = join(root, `${name}.json`);
  await writeFile(command, JSON.stringify({ type: 'icon.rename', payload: { iconId: id(10), name } }));
  expect((await run(['exec', file, '--command', command])).code).toBe(0);
};

describe('sync', () => {
  it('accepts https, and plain http only for this computer', () => {
    expect(serverUrl('https://sync.example.com/iconforge/')).toBe('https://sync.example.com/iconforge');
    expect(serverUrl('http://localhost:5199')).toBe('http://localhost:5199');
    expect(() => serverUrl('http://sync.example.com')).toThrow(/https/);
    expect(() => serverUrl('https://user:pw@sync.example.com')).toThrow(/user name/);
    expect(() => serverUrl('https://sync.example.com/?a=1')).toThrow(/query/);
  });

  it('refuses to start without a server or a token', async () => {
    const { file } = await setup();
    process.env['ICONFORGE_SYNC_TOKEN'] = TOKEN;
    const noServer = await run(['sync', 'push', file, '--json']);
    expect([noServer.code, noServer.json.error.code]).toEqual([2, 'cli.argument.required']);
    delete process.env['ICONFORGE_SYNC_TOKEN'];
    const noToken = await run(['sync', 'push', file, '--server', base, '--json']);
    expect([noToken.code, noToken.json.error.code]).toEqual([2, 'sync.token.missing']);
    const insecure = await run(['sync', 'push', file, '--server', 'http://sync.example.com', '--json']);
    expect([insecure.code, insecure.json.error.code]).toEqual([2, 'sync.server.insecure']);
    const notLinked = await run(['sync', 'status', file, '--json']);
    expect([notLinked.code, notLinked.json.error.code]).toEqual([2, 'sync.not-linked']);
    process.env['ICONFORGE_SYNC_TOKEN'] = 'wrong-token-of-enough-length';
    const wrong = await run(['sync', 'push', file, '--server', base, '--json']);
    expect([wrong.code, wrong.json.error.code]).toEqual([2, 'sync.unauthorized']);
  });

  it('pushes, links, pulls into a second copy and keeps both in step', async () => {
    process.env['OTHER_SYNC_TOKEN'] = TOKEN;
    const a = await setup();
    const pushed = await run(['sync', 'push', a.file, '--server', base, '--token-env', 'OTHER_SYNC_TOKEN', '--json']);
    expect(pushed.json).toMatchObject({ ok: true, created: true, revision: 1 });
    const link = await readFile(`${a.file}.sync.json`, 'utf8');
    expect(JSON.parse(link)).toEqual({ format: 'iconforge-sync', version: 1, server: base, projectId: id(1), sha256: sha(await readFile(a.file)), revision: 1 });
    expect(link).not.toContain(TOKEN);
    process.env['ICONFORGE_SYNC_TOKEN'] = TOKEN;
    expect((await run(['sync', 'push', a.file, '--json'])).json).toMatchObject({ ok: true, changed: false });
    expect((await run(['sync', 'status', a.file, '--json'])).json).toMatchObject({ state: 'up-to-date' });

    const b = await setup();
    const copy = join(b.root, 'copy.iconproj');
    const pulled = await run(['sync', 'pull', copy, '--server', base, '--id', id(1), '--json']);
    expect(pulled.json).toMatchObject({ ok: true, changed: true, revision: 1 });
    expect((await readFile(copy)).equals(await readFile(a.file))).toBe(true);

    await rename(b.root, copy, 'renamed-in-b');
    expect((await run(['sync', 'status', copy, '--json'])).json).toMatchObject({ state: 'local-changes' });
    expect((await run(['sync', 'push', copy, '--json'])).json).toMatchObject({ revision: 2, changed: true });
    expect((await run(['sync', 'status', a.file, '--json'])).json).toMatchObject({ state: 'server-changes', serverRevision: 2 });
    expect((await run(['sync', 'pull', a.file, '--json'])).json).toMatchObject({ changed: true, revision: 2 });
    expect((await readFile(a.file)).equals(await readFile(copy))).toBe(true);
    expect((await run(['sync', 'pull', a.file, '--json'])).json).toMatchObject({ changed: false, revision: 2 });
  });

  it('never overwrites work on either side when both changed', async () => {
    process.env['ICONFORGE_SYNC_TOKEN'] = TOKEN;
    const a = await setup();
    await run(['sync', 'push', a.file, '--server', base]);
    const b = await setup();
    const copy = join(b.root, 'copy.iconproj');
    await run(['sync', 'pull', copy, '--server', base, '--id', id(1)]);
    await rename(b.root, copy, 'from-b');
    await run(['sync', 'push', copy]);
    await rename(a.root, a.file, 'from-a');
    const mine = await readFile(a.file);

    expect((await run(['sync', 'status', a.file, '--json'])).json).toMatchObject({ state: 'diverged' });
    const push = await run(['sync', 'push', a.file, '--json']);
    expect([push.code, push.json.error.code]).toEqual([1, 'sync.conflict']);
    const pull = await run(['sync', 'pull', a.file, '--json']);
    expect([pull.code, pull.json.error.code]).toEqual([1, 'sync.local-changes']);
    expect((await readFile(a.file)).equals(mine)).toBe(true);

    const theirs = join(a.root, 'theirs.iconproj');
    expect((await run(['sync', 'pull', a.file, '--out', theirs, '--json'])).json).toMatchObject({ ok: true, revision: 2 });
    expect((await readFile(theirs)).equals(await readFile(copy))).toBe(true);
    expect((await run(['sync', 'pull', a.file, '--out', theirs, '--json'])).json.error.code).toBe('cli.output.exists');

    const second = await setup();
    const fresh = await run(['sync', 'push', second.file, '--server', base, '--json']);
    expect([fresh.code, fresh.json.error.code]).toEqual([1, 'sync.conflict']);
  });

  it('makes, lists and revokes share links', async () => {
    process.env['ICONFORGE_SYNC_TOKEN'] = TOKEN;
    const { file } = await setup();
    await run(['sync', 'push', file, '--server', base]);
    const share = await run(['sync', 'share', file, '--json']);
    expect(share.json.url).toMatch(new RegExp(`^${base}/api/v1/shared/[A-Za-z0-9_-]{43}$`));
    const download = await fetch(share.json.url);
    expect(Buffer.from(await download.arrayBuffer()).equals(await readFile(file))).toBe(true);
    expect((await run(['sync', 'shares', file, '--json'])).json.shares).toEqual([expect.objectContaining({ id: share.json.id })]);
    expect((await run(['sync', 'unshare', file, '--share', share.json.id, '--json'])).json).toMatchObject({ ok: true });
    expect((await fetch(share.json.url)).status).toBe(404);
    expect((await run(['sync', 'unshare', file, '--json'])).code).toBe(2);
  });

  it('does not follow redirects, so the token stays with the server it was given for', async () => {
    process.env['ICONFORGE_SYNC_TOKEN'] = TOKEN;
    const { file } = await setup();
    const result = await run(['sync', 'push', file, '--server', `${base}/redirect`, '--json']);
    expect([result.code, result.json.error.code]).toEqual([3, 'sync.unreachable']);
  });
});

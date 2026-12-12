import { afterEach, describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, id, run, workspace } from './test-helpers.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(fn => fn())); });
const setup = async () => { const w = await workspace(fixture()); cleanups.push(w.cleanup); return w; };

describe('review', () => {
  it('keeps comments and approvals in a sidecar and leaves the project untouched', async () => {
    const { file } = await setup();
    const before = await readFile(file);
    expect((await run(['review', 'status', file, '--require-approval'])).code).toBe(1);

    const started = await run(['review', 'comment', file, '--author', 'Asha', '--text', 'Stroke looks heavy', '--icon', 'good', '--json']);
    expect(started.code).toBe(0);
    const sidecar = JSON.parse(await readFile(`${file}.review.json`, 'utf8'));
    const thread = sidecar.threads[0];
    expect(thread).toMatchObject({ iconId: id(10), status: 'open', comments: [{ author: 'Asha', text: 'Stroke looks heavy' }] });

    const list = await run(['review', 'list', file]);
    expect(list.stdout).toContain(`open     ${thread.id} good: Asha: Stroke looks heavy`);
    expect((await run(['review', 'approve', file, '--author', 'Ben'])).code).toBe(0);
    expect((await run(['review', 'status', file, '--require-approval', '--json'])).json).toMatchObject({ approved: false, openThreads: 1 });

    expect((await run(['review', 'resolve', file, '--author', 'Ben', '--thread', thread.id])).code).toBe(0);
    const status = await run(['review', 'status', file, '--require-approval', '--json']);
    expect(status.code).toBe(0);
    expect(status.json).toMatchObject({ approved: true, openThreads: 0, resolvedThreads: 1, current: [{ author: 'Ben', decision: 'approved', revision: 1 }] });
    expect(Buffer.from(await readFile(file)).equals(before)).toBe(true);
  });

  it('marks an approval stale once the project changes', async () => {
    const { root, file } = await setup();
    await run(['review', 'approve', file, '--author', 'Ben', '--note', 'Ship it']);
    expect((await run(['review', 'status', file, '--require-approval'])).code).toBe(0);
    const command = join(root, 'rename.json');
    await writeFile(command, JSON.stringify({ type: 'icon.rename', payload: { iconId: id(10), name: 'better' } }));
    expect((await run(['exec', file, '--command', command])).code).toBe(0);
    const status = await run(['review', 'status', file, '--require-approval', '--json']);
    expect(status.code).toBe(1);
    expect(status.json).toMatchObject({ approved: false, stale: 1, current: [], revision: 2 });
  });

  it('refuses bad input with exit 2', async () => {
    const { file } = await setup();
    const missingAuthor = await run(['review', 'approve', file, '--json']);
    expect([missingAuthor.code, missingAuthor.json.error.code]).toEqual([2, 'cli.argument.required']);
    const unknownIcon = await run(['review', 'comment', file, '--author', 'A', '--text', 'x', '--icon', 'nope', '--json']);
    expect([unknownIcon.code, unknownIcon.json.error.code]).toEqual([2, 'review.icon.unknown']);
    const unknownThread = await run(['review', 'resolve', file, '--author', 'A', '--thread', 'nope', '--json']);
    expect([unknownThread.code, unknownThread.json.error.code]).toEqual([2, 'review.thread.unknown']);
    expect((await run(['review', 'delete', file])).code).toBe(2);
    await writeFile(`${file}.review.json`, '{ broken');
    const broken = await run(['review', 'status', file, '--json']);
    expect([broken.code, broken.json.error.code]).toEqual([2, 'review.invalid']);
    await writeFile(`${file}.review.json`, JSON.stringify({ reviewVersion: '1', projectId: id(2), threads: [], decisions: [] }));
    const other = await run(['review', 'status', file, '--json']);
    expect([other.code, other.json.error.code]).toEqual([2, 'review.project-mismatch']);
  });
});

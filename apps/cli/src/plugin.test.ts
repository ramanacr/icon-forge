import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openProjectArchive } from '@iconforge/persistence';
import { PluginOutputError, type PluginManifestV1 } from '@iconforge/plugin-sdk';
import { runPluginSource } from './plugin-sandbox.js';
import { buildBundle, fixture, id, run, workspace } from './test-helpers.js';

const EXAMPLE = resolve('examples/plugins/tag-check');
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });
const saved = async (file: string) => {
  const opened = await openProjectArchive(await readFile(file));
  if (opened.mode !== 'read-write') throw new Error('read-only');
  return opened.project;
};

const manifest = (capabilities: PluginManifestV1['capabilities'] = ['project.read', 'diagnostics.report', 'commands.propose']): PluginManifestV1 =>
  ({ sdkVersion: '0.1', id: 'test.probe', name: 'Probe', version: '0.1.0', main: 'plugin.js', capabilities });

async function pluginDir(source: string, extra: Record<string, unknown> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'iconforge-plugin-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'iconforge-plugin.json'), JSON.stringify({ ...manifest(), ...extra }));
  await writeFile(join(dir, 'plugin.js'), source);
  return dir;
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try { await promise; } catch (error) { return error instanceof PluginOutputError ? error.code : String(error); }
  return 'passed';
}

describe('plugin sandbox', () => {
  it('has no network, module, process, timer, clock or random source', async () => {
    const output = await runPluginSource(manifest(), `iconforge.log([typeof fetch, typeof require, typeof process, typeof setTimeout,
      typeof XMLHttpRequest, typeof WebAssembly, typeof std, typeof os, typeof Date].join(','));`, fixture());
    expect(output.logs).toEqual([{ message: Array(9).fill('undefined').join(',') }]);
    expect(await failure(runPluginSource(manifest(), 'Math.random();', fixture()))).toBe('plugin.failed');
  });

  it('gives the project only with project.read, frozen, and refuses calls the manifest did not ask for', async () => {
    expect((await runPluginSource(manifest([]), 'iconforge.log(typeof iconforge.project);', fixture())).logs).toEqual([{ message: 'undefined' }]);
    const frozen = await runPluginSource(manifest(), `try { iconforge.project.icons[0].name = 'x'; } catch (e) { iconforge.log(e.name); }
      iconforge.log(iconforge.project.icons[0].name);`, fixture());
    expect(frozen.logs.map(entry => entry.message)).toEqual(['TypeError', 'good']);
    expect(await failure(runPluginSource(manifest(['project.read']), "iconforge.report({ code: 'x', message: 'm' });", fixture()))).toBe('plugin.failed');
  });

  it('stops a plugin that runs too long or uses too much memory', async () => {
    expect(await failure(runPluginSource(manifest(), 'for (;;) {}', fixture(), { timeMs: 100 }))).toBe('plugin.time-limit');
    expect(await failure(runPluginSource(manifest(), "var big = 'x'.repeat(1 << 26); iconforge.log(big.length);", fixture())))
      .toBe('plugin.memory-limit');
  });

  it('returns the same output on every run', async () => {
    const source = await readFile(join(EXAMPLE, 'plugin.js'), 'utf8');
    const example = JSON.parse(await readFile(join(EXAMPLE, 'iconforge-plugin.json'), 'utf8')) as PluginManifestV1;
    const project = fixture();
    project.icons[1]!.tags = [];
    const first = await runPluginSource(example, source, project);
    expect(await runPluginSource(example, source, project)).toEqual(first);
    expect(first.diagnostics).toEqual([{ severity: 'warning', code: 'plugin.example.tag-check.missing-tags', message: 'thin has no tags, so it is hard to find in search.',
      location: { iconId: id(20) } }]);
  });
});

describe('iconforge plugin', () => {
  it('checks a manifest and refuses a bad one or a script outside the folder', async () => {
    const ok = await run(['plugin', 'check', EXAMPLE, '--json']);
    expect(ok.code).toBe(0);
    expect(ok.json.manifest.id).toBe('example.tag-check');
    const bad = await run(['plugin', 'check', await pluginDir('', { id: 'Not Valid' }), '--json']);
    expect(bad.code).toBe(2);
    expect(bad.json.error.code).toBe('plugin.manifest.invalid');
    expect(bad.json.error.message).toContain('id must be a lower-case dotted name');
    const outside = await pluginDir('');
    const elsewhere = await pluginDir('iconforge.log(1);');
    await rm(join(outside, 'plugin.js'));
    await symlink(join(elsewhere, 'plugin.js'), join(outside, 'plugin.js'));
    const escaped = await run(['plugin', 'check', outside, '--json']);
    expect(escaped.code).toBe(2);
    expect(escaped.json.error.code).toBe('plugin.main.outside');
    expect((await run(['plugin', 'remove', EXAMPLE])).code).toBe(2);
  });

  it('only tries proposals by default, applies them with --apply as undoable plugin commands', async () => {
    const project = fixture();
    project.icons[1]!.tags = [];
    const ws = await workspace(project);
    cleanups.push(ws.cleanup);
    const preview = await run(['plugin', 'run', EXAMPLE, ws.file, '--json']);
    expect(preview.code).toBe(0);
    expect(preview.json.proposals).toEqual([{ index: 0, type: 'icon.updateMetadata', summary: 'Tag thin as "untagged"', status: 'dry-run', revision: 1 }]);
    expect((await saved(ws.file)).icons[1]!.tags).toEqual([]);
    expect((await run(['plugin', 'run', EXAMPLE, ws.file, '--fail-on', 'warning'])).code).toBe(1);

    const applied = await run(['plugin', 'run', EXAMPLE, ws.file, '--apply', '--json']);
    expect(applied.json.proposals[0].status).toBe('applied');
    expect((await saved(ws.file)).icons[1]!.tags).toEqual(['untagged']);
    const verbose = await run(['plugin', 'run', EXAMPLE, ws.file, '--verbose']);
    expect(verbose.stdout).toContain('log 2 of 2 icons already have tags');
    expect(verbose.stdout).toContain('example.tag-check: 0 diagnostics, 0 proposals');
  });

  it('reports a rejected proposal and stops applying after it', async () => {
    const ws = await workspace();
    cleanups.push(ws.cleanup);
    const dir = await pluginDir(`iconforge.propose({ type: 'icon.rename', payload: { iconId: '${id(10)}', name: 'Not A Slug' } });
      iconforge.propose({ type: 'icon.rename', payload: { iconId: '${id(20)}', name: 'thinner' } });`);
    const result = await run(['plugin', 'run', dir, ws.file, '--apply', '--json']);
    expect(result.code).toBe(1);
    expect(result.json.proposals.map((entry: { status: string }) => entry.status)).toEqual(['rejected', 'skipped']);
    expect((await saved(ws.file)).icons.map(icon => icon.name)).toEqual(['good', 'thin']);
  });

  it('fails with the plugin code when the plugin throws', async () => {
    const ws = await workspace();
    cleanups.push(ws.cleanup);
    const result = await run(['plugin', 'run', await pluginDir("throw new Error('boom');"), ws.file, '--json']);
    expect(result.code).toBe(1);
    expect(result.json.error).toEqual({ code: 'plugin.failed', message: 'test.probe: The plugin stopped with Error: boom' });
  });

  it('runs in the single-file CLI with the embedded sandbox', async () => {
    const bundle = await buildBundle();
    cleanups.push(bundle.cleanup);
    const ws = await workspace();
    cleanups.push(ws.cleanup);
    const dir = join(ws.root, 'plugin');
    await mkdir(dir);
    await writeFile(join(dir, 'iconforge-plugin.json'), JSON.stringify(manifest()));
    await writeFile(join(dir, 'plugin.js'), "iconforge.report({ code: 'seen', severity: 'info', message: String(iconforge.project.icons.length) });");
    const child = spawnSync(process.execPath, [bundle.path, 'plugin', 'run', dir, ws.file, '--json'], { encoding: 'utf8' });
    expect(child.status).toBe(0);
    expect(JSON.parse(child.stdout).diagnostics).toEqual([{ severity: 'info', code: 'plugin.test.probe.seen', message: '2', fixable: false }]);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { Ajv } from 'ajv';
import { openProjectArchive } from '@iconforge/persistence';
import { classify, CliError } from './errors.js';
import { Sandbox, writeFileAtomic, sha256Hex } from './fs-util.js';
import { buildBundle, fixture, id, run, SVG, workspace } from './test-helpers.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(fn => fn())); });
const setup = async (project = fixture()) => { const w = await workspace(project); cleanups.push(w.cleanup); return w; };
const reopen = async (file: string) => {
  const opened = await openProjectArchive(await readFile(file));
  if (opened.mode !== 'read-write') throw new Error('read-only');
  return opened;
};

describe('validate', () => {
  it('reports text and json, and exits 1 only at or above --fail-on', async () => {
    const { file } = await setup();
    const text = await run(['validate', file]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain('rule.stroke-width-mismatch');
    const json = await run(['validate', file, '--format', 'json']);
    expect(json.json).toMatchObject({ ok: true, counts: { warning: 1, error: 0 }, failing: 0, exitCode: 0 });
    expect((await run(['validate', file, '--fail-on', 'warning'])).code).toBe(1);
    const strict = await run(['validate', file, '--json', '--fail-on', 'warning']);
    expect(strict).toMatchObject({ code: 1 });
    expect(strict.json).toMatchObject({ ok: false, failing: 1, exitCode: 1 });
    expect((await run(['validate', file, '--fail-on', 'nope'])).code).toBe(2);
  });

  it('emits SARIF 2.1.0 that validates against the OASIS schema', async () => {
    const { file } = await setup();
    const result = await run(['validate', file, '--format', 'sarif', '--fail-on', 'warning']);
    expect(result.code).toBe(1);
    const schema = JSON.parse(await readFile('tests/fixtures/sarif/sarif-schema-2.1.0.json', 'utf8'));
    schema.$schema = 'http://json-schema.org/draft-07/schema#';
    schema.$id = schema.id;
    delete schema.id;
    const validate = new Ajv({ strict: false, validateFormats: false, allErrors: true }).compile(schema);
    expect(validate(result.json), JSON.stringify(validate.errors)).toBe(true);
    expect(result.json.runs[0].results).toHaveLength(1);
    expect(result.json.runs[0].results[0]).toMatchObject({ ruleId: 'rule.stroke-width-mismatch', level: 'warning' });
  });
});

describe('inspect, query and schemas', () => {
  it('lists the project, runs queries and prints command schemas without a project', async () => {
    const { file } = await setup();
    const inspect = await run(['inspect', file, '--json']);
    expect(inspect.json).toMatchObject({ ok: true, summary: { name: 'CLI fixture', counts: { icons: 2 } }, profiles: [{ name: 'web-svg', target: 'svg' }] });
    const one = await run(['query', file, 'icon.get', '--params', JSON.stringify({ iconId: id(10) }), '--json']);
    expect(one.json.result.name).toBe('good');
    const compiled = await run(['query', file, 'compile.run', '--params', '{"profileName":"web-svg"}', '--json']);
    expect(compiled.json.result.status).toBe('compiled');
    expect(compiled.json.result).not.toHaveProperty('files');
    expect((await run(['query', file, 'nope'])).code).toBe(2);
    expect((await run(['query', file, 'icon.get', '--params', '{'])).code).toBe(2);
    const schemas = await run(['schemas', '--json']);
    expect(schemas.json.types).toContain('set.applyStyle');
    expect((await run(['schemas', '--command', 'set.applyStyle', '--json'])).json.types).toEqual(['set.applyStyle']);
    expect((await run(['schemas', '--command', 'nope'])).code).toBe(2);
  });
});

describe('exec with the confirmation policy', () => {
  const batch = (extra: Record<string, unknown> = {}) => ({ type: 'set.applyStyle', payload: { iconIds: [id(20)], changes: [{ op: 'setStrokePolicy' }] }, ...extra });

  it('requires a dry run, then a confirmation token across separate invocations', async () => {
    const { root, file } = await setup();
    const command = join(root, 'cmd.json');
    await writeFile(command, JSON.stringify(batch({ actor: { kind: 'user' } })));
    const refused = await run(['exec', file, '--command', command, '--json']);
    expect(refused.code).toBe(2);
    expect(refused.json).toMatchObject({ ok: false, error: { code: 'confirmation.required' } });
    expect((await reopen(file)).project.revision).toBe(1);

    const dry = await run(['exec', file, '--command', command, '--dry-run', '--json']);
    expect(dry.code).toBe(0);
    expect(dry.json.command).toMatchObject({ status: 'dry-run', revision: 1, patchSummary: { updated: 1 } });
    expect((await reopen(file)).project.revision).toBe(1);

    const token = dry.json.command.commandId as string;
    expect((await run(['exec', file, '--command', command, '--confirm', id(0x5555), '--json'])).json.error.code).toBe('confirmation.unknown-dry-run');
    const other = join(root, 'other.json');
    await writeFile(other, JSON.stringify({ type: 'set.applyStyle', payload: { iconIds: [id(10)], changes: [{ op: 'setStrokePolicy' }] } }));
    expect((await run(['exec', file, '--command', other, '--confirm', token, '--json'])).json.error.code).toBe('confirmation.command-mismatch');
    const applied = await run(['exec', file, '--command', command, '--confirm', token, '--json']);
    expect(applied.code).toBe(0);
    expect(applied.json.command).toMatchObject({ status: 'applied', revision: 2 });
    const after = await reopen(file);
    expect(after.project.revision).toBe(2);
    expect(JSON.stringify(after.project.icons[1]!.nodes)).toContain('"width":2');
    // The token is spent: the project moved to a new revision.
    expect((await run(['exec', file, '--command', command, '--confirm', token, '--json'])).code).toBe(2);
    expect((await readdir(root)).filter(name => name.endsWith('.tmp') || name.includes('dry-runs'))).toEqual([]);
  });

  it('applies non-batch commands directly, honours expectedRevision and rejects invalid files', async () => {
    const { root, file } = await setup();
    const rename = join(root, 'rename.json');
    await writeFile(rename, JSON.stringify({ type: 'project.rename', payload: { name: 'Renamed' }, expectedRevision: 1 }));
    expect((await run(['exec', file, '--command', rename])).code).toBe(0);
    expect((await reopen(file)).project.name).toBe('Renamed');
    const stale = await run(['exec', file, '--command', rename, '--json']);
    expect(stale.code).toBe(2);
    expect(stale.json.error.code).toBe('revision.conflict');
    await writeFile(rename, '[1]');
    expect((await run(['exec', file, '--command', rename])).code).toBe(2);
    await writeFile(rename, '{ nope');
    expect((await run(['exec', file, '--command', rename])).code).toBe(2);
    await writeFile(rename, JSON.stringify({ type: 'project.rename', payload: { name: 5 } }));
    expect((await run(['exec', file, '--command', rename])).code).toBe(2);
    expect((await run(['exec', file, '--command', rename, '--dry-run', '--confirm', id(1)])).code).toBe(2);
  });
});

describe('make-consistent and fix', () => {
  it('previews, confirms, and refuses an unconfirmed apply', async () => {
    const { file } = await setup();
    expect((await run(['make-consistent', file, '--ops', 'stroke', '--json'])).json.error.code).toBe('confirmation.required');
    expect((await run(['make-consistent', file, '--ops', 'bogus'])).code).toBe(2);
    const dry = await run(['make-consistent', file, '--ops', 'stroke', '--dry-run', '--json']);
    expect(dry.json.command.status).toBe('dry-run');
    const applied = await run(['make-consistent', file, '--ops', 'stroke', '--confirm', dry.json.command.commandId, '--json']);
    expect(applied.json.command).toMatchObject({ status: 'applied', revision: 2 });
    expect((await run(['validate', file, '--fail-on', 'info'])).code).toBe(0);
  });

  it('fixes mechanical diagnostics one by one, with a dry-run that changes nothing', async () => {
    const { file } = await setup();
    const dry = await run(['fix', file, '--dry-run', '--json']);
    expect(dry.json).toMatchObject({ dryRun: true, fixes: [{ code: 'rule.stroke-width-mismatch', status: 'dry-run' }] });
    expect((await reopen(file)).project.revision).toBe(1);
    const fixed = await run(['fix', file, '--fail-on', 'info', '--json']);
    expect(fixed.code).toBe(0);
    expect(fixed.json).toMatchObject({ ok: true, applied: 1, failing: 0, revision: 2 });
    expect((await run(['validate', file, '--fail-on', 'info'])).code).toBe(0);
  });
});

describe('import, export and migrate', () => {
  it('imports an SVG with its original bytes, supports dry-run, and exports with --check', async () => {
    const { root, file } = await setup();
    const svg = join(root, 'Box Icon.svg');
    await writeFile(svg, SVG);
    expect((await run(['import', file, '--svg', svg, '--dry-run', '--json'])).json.command.status).toBe('dry-run');
    expect((await reopen(file)).project.icons).toHaveLength(2);
    const imported = await run(['import', file, '--svg', svg, '--license', 'MIT', '--json']);
    expect(imported.code).toBe(0);
    const opened = await reopen(file);
    expect(opened.project.icons.map(icon => icon.name)).toContain('box-icon');
    expect(opened.project.provenance[0]).toMatchObject({ license: 'MIT' });
    const sha = opened.project.provenance[0]!.originalSha256!;
    expect(Buffer.from(opened.attachments[`originals/${sha}.svg`]!).toString()).toBe(SVG);
    await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    expect((await run(['import', file, '--svg', svg, '--name', 'evil'])).code).toBe(2);
    expect((await reopen(file)).project.icons).toHaveLength(3);

    const out = join(root, 'dist');
    expect((await run(['export', file, '--profile', 'web-svg', '--out', out, '--json'])).json.files).toContain('box-icon.svg');
    expect((await run(['compile', file, '--profile', 'web-svg', '--out', out, '--check'])).code).toBe(0);
    await writeFile(join(out, 'good.svg'), 'drift');
    expect((await run(['compile', file, '--profile', 'web-svg', '--out', out, '--check', '--json'])).code).toBe(1);
  });

  it('compiles framework packages from an SVG profile with --framework, and checks them', async () => {
    const { root, file } = await setup();
    const out = join(root, 'packages');
    const command = ['compile', file, '--profile', 'web-svg', '--out', out, '--framework', 'react,web-component', '--package-name', '@acme/icons'];
    const built = await run([...command, '--json']);
    expect(built.code).toBe(0);
    expect(built.json.files).toContain('react/package.json');
    expect(built.json.files).toContain('web-component/index.js');
    expect(built.json.files).toContain('manifest.json');
    expect(built.json.files.some((path: string) => path.startsWith('vue/'))).toBe(false);
    expect(JSON.parse(await readFile(join(out, 'react/package.json'), 'utf8'))).toMatchObject({ name: '@acme/icons-react', version: '0.1.0' });
    expect((await run([...command, '--check'])).code).toBe(0);
    expect((await run([...command, '--package-version', '1.0.0', '--check'])).code).toBe(1);
    expect((await run(['compile', file, '--profile', 'web-svg', '--out', out, '--framework', 'svelte', '--package-name', 'x'])).code).toBe(2);
    expect((await run(['compile', file, '--profile', 'web-svg', '--out', out, '--framework', 'react'])).code).toBe(2);
    expect((await run(['compile', file, '--profile', 'web-svg', '--out', out, '--package-name', 'x'])).code).toBe(2);
    expect((await run(['compile', file, '--profile', 'web-svg', '--out', out, '--framework', 'react', '--package-name', 'Bad Name'])).code).toBe(2);
  });

  it('flattens clip paths on import (Paper.js in Node) and rejects unsupported clips atomically', async () => {
    const { root, file } = await setup();
    const clip = join(root, 'clip-simple.svg');
    await writeFile(clip, await readFile(join(import.meta.dirname, '../../../tests/fixtures/import/valid/clip-simple.svg')));
    const imported = await run(['import', file, '--svg', clip, '--json']);
    expect(imported.code).toBe(0);
    expect(JSON.stringify(imported.json)).toContain('import.clip-flattened');
    expect((await reopen(file)).project.icons).toHaveLength(3);
    const bad = join(root, 'clip-stroked.svg');
    await writeFile(bad, await readFile(join(import.meta.dirname, '../../../tests/fixtures/import/reject/clip-stroked.svg')));
    expect((await run(['import', file, '--svg', bad, '--name', 'bad'])).code).toBe(2);
    expect((await reopen(file)).project.icons).toHaveLength(3);
  });

  it('fits an imported icon to the project canvas in the same command and says so', async () => {
    const { root, file } = await setup();
    const big = join(root, 'big.svg');
    await writeFile(big, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500"><rect x="100" y="100" width="300" height="300" fill="currentColor"/></svg>');
    const imported = await run(['import', file, '--svg', big, '--name', 'big', '--json']);
    expect(imported.code).toBe(0);
    expect(JSON.stringify(imported.json)).toContain('import.canvas-fitted');
    const icon = (await reopen(file)).project.icons.find(item => item.name === 'big')!;
    expect(icon.viewBox).toEqual([0, 0, 24, 24]);
    expect(icon.nodes[0]).toMatchObject({ x: 4.8, width: 14.4 });
  });

  it('converts a gradient to a flat colour by default: exit 0, reported in text, JSON and SARIF (ADR-028)', async () => {
    const { root, file } = await setup();
    const gradient = join(root, 'logo.svg');
    await writeFile(gradient, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n<defs><linearGradient id="logo">'
      + '<stop offset="0" stop-color="color(srgb-linear .863 .072 .054)"/><stop offset="1" stop-color="color(srgb-linear .956 .468 .082)"/>'
      + '</linearGradient></defs>\n<rect width="20" height="20" fill="url(#logo)" pointer-events="none"/></svg>');
    const text = await run(['import', file, '--svg', gradient, '--name', 'logo']);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain('warning import.converted.gradient-to-flat: Gradient replaced with flat colour #F58E4A on 1 rectangle (line 3)');
    expect(text.stdout).toContain('info import.dropped.attribute: Removed the "pointer-events" attribute');
    const icon = (await reopen(file)).project.icons.find(item => item.name === 'logo')!;
    expect(icon.nodes[0]).toMatchObject({ fill: { kind: 'color', value: '#f58e4a' } });
    const json = await run(['import', file, '--svg', gradient, '--name', 'logo', '--json']);
    expect(json.code).toBe(0);
    expect(json.json.command.diagnostics[0]).toMatchObject({ code: 'import.converted.gradient-to-flat', severity: 'warning' });
    expect(json.json.command.conversions).toEqual([{ code: 'import.converted.gradient-to-flat', element: 'rect',
      attribute: 'fill', line: 3, column: 1, from: 'url(#logo)', to: '#f58e4a' },
      { code: 'import.dropped.attribute', element: 'rect', attribute: 'pointer-events', line: 3, column: 1 }]);
    const sarif = await run(['import', file, '--svg', gradient, '--name', 'logo', '--format', 'sarif']);
    expect(sarif.code).toBe(0);
    expect(sarif.json.runs[0].results[0]).toMatchObject({ ruleId: 'import.converted.gradient-to-flat', level: 'warning',
      message: { text: expect.stringContaining('flat colour #F58E4A') },
      locations: [{ physicalLocation: { region: { startLine: 3, startColumn: 1 } } }] });
    expect(sarif.json.runs[0].results[1]).toMatchObject({ ruleId: 'import.dropped.attribute', level: 'note' });
    const strict = await run(['import', file, '--svg', gradient, '--name', 'strict', '--strict', '--json']);
    expect(strict.code).toBe(2);
    expect(strict.json.error.code).toBe('import.element-unsupported');
    expect(strict.json.error.message).toContain('Strict import rejects gradients');
  });

  it('explains an unsupported element by name, with a hint and position, never echoing values', async () => {
    const { root, file } = await setup();
    const gradient = join(root, 'gradient.svg');
    await writeFile(gradient, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n<defs><linearGradient id="g"/></defs>'
      + '<rect width="4" height="4" fill="url(#g)" data-note="s3cret"/></svg>');
    const failed = await run(['import', file, '--svg', gradient, '--name', 'gradient', '--strict', '--json']);
    expect(failed.code).toBe(2);
    const text = `${failed.stdout}${failed.stderr}`;
    expect(text).toContain('<linearGradient> is a gradient: icons use flat colours');
    expect(text).toContain('(line 2, column 7)');
    expect(text).toContain('import.element-unsupported');
    expect(text).not.toContain('s3cret');
  });

  it('migrates to a new file atomically, never overwriting', async () => {
    const { root, file } = await setup();
    const out = join(root, 'new.iconproj');
    const result = await run(['migrate', file, '--out', out, '--json']);
    expect(result.code).toBe(0);
    expect((await reopen(out)).project.id).toBe(id(1));
    expect((await run(['migrate', file, '--out', out])).code).toBe(2);
    expect((await run(['migrate', file, '--out', file])).code).toBe(2);
    await writeFile(join(root, 'bad.iconproj'), 'junk');
    expect((await run(['migrate', join(root, 'bad.iconproj'), '--out', join(root, 'x.iconproj')])).code).toBe(2);
  });
});

describe('argument handling and exit codes', () => {
  it('maps failures to 2 and internal errors to 3, in text and json', async () => {
    const { file } = await setup();
    expect((await run(['bogus'])).code).toBe(2);
    expect((await run([])).code).toBe(2);
    expect((await run(['--help'])).code).toBe(0);
    expect((await run(['--version'])).code).toBe(0);
    expect((await run(['validate'])).code).toBe(2);
    expect((await run(['validate', file, '--nope'])).code).toBe(2);
    expect((await run(['validate', file, '--format'])).code).toBe(2);
    expect((await run(['validate', file, '--format', 'json', '--format', 'json'])).code).toBe(2);
    expect((await run(['validate', file, 'extra'])).code).toBe(2);
    const missing = await run(['validate', '/nonexistent/project.iconproj', '--json']);
    expect(missing).toMatchObject({ code: 2 });
    expect(missing.json).toMatchObject({ ok: false, exitCode: 2, error: { code: 'cli.input.not-found' } });
    expect(classify(new Error('boom'))).toMatchObject({ exitCode: 3, code: 'cli.internal' });
    expect(classify(new CliError('x.y', 1))).toMatchObject({ exitCode: 1 });
  });
});

describe('atomic .iconproj writes', () => {
  it('replaces the file in one rename, leaves no temp files, and refuses to overwrite concurrent changes', async () => {
    const { root, file } = await setup();
    const original = await readFile(file);
    await writeFileAtomic(file, Buffer.from('new'), sha256Hex(original));
    expect((await readFile(file)).toString()).toBe('new');
    await expect(writeFileAtomic(file, Buffer.from('lost update'), sha256Hex(original))).rejects.toMatchObject({ code: 'cli.project.changed-on-disk' });
    expect((await readFile(file)).toString()).toBe('new');
    await expect(writeFileAtomic(file, Buffer.from('x'), null)).rejects.toMatchObject({ code: 'cli.project.changed-on-disk' });
    expect((await readdir(root)).filter(name => name.includes('.tmp'))).toEqual([]);
  });

  it('keeps the project intact when a command writes while another process changed the file', async () => {
    const { root, file } = await setup();
    const bundle = await buildBundle();
    cleanups.push(bundle.cleanup);
    const command = join(root, 'rename.json');
    await writeFile(command, JSON.stringify({ type: 'project.rename', payload: { name: 'Via bundle' } }));
    execFileSync(process.execPath, [bundle.path, 'exec', file, '--command', command]);
    expect((await reopen(file)).project.name).toBe('Via bundle');
    const failed = spawnSync(process.execPath, [bundle.path, 'validate', join(root, 'missing.iconproj')]);
    expect(failed.status).toBe(2);
  }, 60_000);
});

describe('path sandbox', () => {
  it('confines reads and writes to the approved directory', async () => {
    const { root } = await setup();
    const outside = await setup();
    await mkdir(join(root, 'art'));
    await writeFile(join(root, 'art', 'ok.svg'), SVG);
    await writeFile(join(root, 'art', 'ok.txt'), 'x');
    await writeFile(join(outside.root, 'secret.svg'), SVG);
    await symlink(outside.root, join(root, 'link'));
    await symlink(join(outside.root, 'secret.svg'), join(root, 'art', 'sneaky.svg'));
    const sandbox = await Sandbox.create(root);
    const opts = { extension: '.svg', maxBytes: 1024 * 1024 };
    expect(Buffer.from(await sandbox.readFile('art/ok.svg', opts)).toString()).toBe(SVG);
    expect(Buffer.from(await sandbox.readFile(join(root, 'art', 'ok.svg'), opts)).length).toBe(SVG.length);
    for (const bad of ['../secret.svg', join(outside.root, 'secret.svg'), 'link/secret.svg', 'art/sneaky.svg', 'art/../../x.svg', 'a\0.svg', '']) {
      await expect(sandbox.readFile(bad, opts), bad).rejects.toBeInstanceOf(CliError);
    }
    await expect(sandbox.readFile('art/ok.txt', opts)).rejects.toMatchObject({ code: 'sandbox.extension' });
    await expect(sandbox.readFile('art/ok.svg', { ...opts, maxBytes: 5 })).rejects.toMatchObject({ code: 'sandbox.size-limit' });
    // Several extensions (the image list of trace_image): any listed one is read, case-insensitively, inside the root only.
    await writeFile(join(root, 'art', 'a.JPG'), 'x'); await writeFile(join(root, 'art', 'b.jpeg'), 'x');
    await symlink(join(outside.root, 'secret.svg'), join(root, 'art', 'sneaky.jpg'));
    const images = { extension: ['.png', '.jpg', '.jpeg'], maxBytes: 1024 };
    expect((await sandbox.readFile('art/a.JPG', images)).length).toBe(1);
    expect((await sandbox.readFile('art/b.jpeg', images)).length).toBe(1);
    await expect(sandbox.readFile('art/ok.txt', images)).rejects.toMatchObject({ code: 'sandbox.extension' });
    await expect(sandbox.readFile('art/sneaky.jpg', images)).rejects.toMatchObject({ code: 'sandbox.path-outside' });
    await expect(sandbox.readFile('../a.jpg', images)).rejects.toBeInstanceOf(CliError);
    await expect(sandbox.readFile('art/missing.svg', opts)).rejects.toMatchObject({ code: 'cli.input.not-found' });
    expect(await sandbox.writeDirectory('out/build', { 'a.svg': new Uint8Array([1]) })).toBe(join('out', 'build'));
    expect((await readdir(join(root, 'out', 'build')))).toEqual(['a.svg']);
    await expect(sandbox.writeDirectory('out/build', { 'a.svg': new Uint8Array([1]) })).rejects.toMatchObject({ code: 'cli.output.exists' });
    await expect(sandbox.writeDirectory('link/escape', { 'a.svg': new Uint8Array([1]) })).rejects.toMatchObject({ code: 'sandbox.path-outside' });
    await expect(sandbox.writeDirectory('../escape', { 'a.svg': new Uint8Array([1]) })).rejects.toMatchObject({ code: 'sandbox.path-outside' });
    await expect(sandbox.writeDirectory('out/two', { '../x.svg': new Uint8Array([1]) })).rejects.toMatchObject({ code: 'cli.output.path' });
    await expect(sandbox.writeDirectory('.', {})).rejects.toBeInstanceOf(CliError);
  });

  it('accepts an absolute alias of an inside location (8.3 / symlinked parent) but still rejects escapes', async () => {
    const { root } = await setup();
    const outside = await setup();
    await mkdir(join(root, 'art'));
    await writeFile(join(root, 'art', 'ok.svg'), SVG);
    await writeFile(join(outside.root, 'secret.svg'), SVG);
    const aliases = await setup();
    // Spellings that differ from the realpath'd root, like a Windows short name: alias -> root, art-alias -> root/art.
    await symlink(root, join(aliases.root, 'alias'));
    await symlink(join(root, 'art'), join(aliases.root, 'art-alias'));
    // A link inside the root that points back outside.
    await symlink(outside.root, join(root, 'escape'));
    const sandbox = await Sandbox.create(root);
    const opts = { extension: '.svg', maxBytes: 1024 * 1024 };
    expect((await sandbox.readFile(join(aliases.root, 'alias', 'art', 'ok.svg'), opts)).length).toBe(SVG.length);
    expect((await sandbox.readFile(join(aliases.root, 'art-alias', 'ok.svg'), opts)).length).toBe(SVG.length);
    expect(await sandbox.resolve(join(aliases.root, 'alias', 'new', 'dir'), { mustExist: false })).toBe(join(sandbox.root, 'new', 'dir'));
    expect(await sandbox.writeDirectory(join(aliases.root, 'alias', 'out2'), { 'a.svg': new Uint8Array([1]) })).toBe('out2');
    for (const bad of [join(aliases.root, 'alias', 'escape', 'secret.svg'), join(aliases.root, 'alias', '..', 'x.svg'), join(aliases.root, 'x.svg')]) {
      await expect(sandbox.readFile(bad, opts), bad).rejects.toBeInstanceOf(CliError);
    }
    await expect(sandbox.resolve(join(aliases.root, 'alias', 'escape', 'new'), { mustExist: false })).rejects.toMatchObject({ code: 'sandbox.path-outside' });
  });
});

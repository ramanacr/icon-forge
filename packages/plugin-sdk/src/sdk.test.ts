import { describe, expect, it } from 'vitest';
import type { ProjectV1 } from '@iconforge/project-model';
import { PLUGIN_LIMITS, PluginOutputError, checkPluginOutput, parsePluginManifest, sandboxPrelude, type PluginManifestV1 } from './index.js';

const manifest = (extra: Partial<PluginManifestV1> = {}): PluginManifestV1 => ({ sdkVersion: '0.1', id: 'acme.naming', name: 'Naming',
  version: '1.0.0', main: 'plugin.js', capabilities: ['project.read', 'diagnostics.report', 'commands.propose'], ...extra });

const project = {
  icons: [{ id: 'icon-1', nodes: [{ id: 'node-1', type: 'group', children: [{ id: 'node-2', type: 'rect' }] }] }],
} as unknown as ProjectV1;

describe('parsePluginManifest', () => {
  it('accepts a complete manifest and copies only known fields', () => {
    const result = parsePluginManifest({ ...manifest(), description: 'Checks names' });
    expect(result).toEqual({ ok: true, manifest: { ...manifest(), description: 'Checks names' } });
  });

  it('names every problem', () => {
    const result = parsePluginManifest({ sdkVersion: '0.2', id: 'Acme', name: '', version: '1', main: '../x.js',
      capabilities: ['network', 'project.read', 'project.read'], extra: true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map(issue => issue.path)).toEqual(['extra', 'sdkVersion', 'id', 'name', 'version', 'main', 'capabilities/0', 'capabilities']);
  });

  it.each(['/abs.js', 'C:/x.js', 'a\\b.js', 'dir/./x.js', 'x.mjs', 'dir//x.js'])('refuses main %s', main => {
    expect(parsePluginManifest(manifest({ main })).ok).toBe(false);
  });

  it('accepts a script in a sub-folder and an empty capability list', () => {
    expect(parsePluginManifest(manifest({ main: 'dist/plugin.js', capabilities: [] })).ok).toBe(true);
  });
});

describe('checkPluginOutput', () => {
  it('prefixes codes, keeps known locations and defaults severity to warning', () => {
    const output = checkPluginOutput(manifest(), project, {
      diagnostics: [{ code: 'bad-name', message: 'Rename it', iconId: 'icon-1', nodeId: 'node-2' }, { code: 'set.info', severity: 'info', message: 'Fine' }],
      proposals: [{ type: 'icon.rename', payload: { iconId: 'icon-1', name: 'home' }, summary: 'Rename' }],
      logs: [{ message: 'done' }],
    });
    expect(output.diagnostics).toEqual([
      { severity: 'warning', code: 'plugin.acme.naming.bad-name', message: 'Rename it', location: { iconId: 'icon-1', nodeId: 'node-2' } },
      { severity: 'info', code: 'plugin.acme.naming.set.info', message: 'Fine' },
    ]);
    expect(output.proposals).toEqual([{ type: 'icon.rename', payload: { iconId: 'icon-1', name: 'home' }, summary: 'Rename' }]);
    expect(output.logs).toEqual([{ message: 'done' }]);
  });

  const failure = (raw: unknown, own = manifest()): string => {
    try { checkPluginOutput(own, project, raw); } catch (error) { return (error as PluginOutputError).code; }
    return 'passed';
  };

  it('refuses unknown locations, bad codes, removals and missing capabilities', () => {
    expect(failure({ diagnostics: [{ code: 'x', message: 'm', iconId: 'nope' }] })).toBe('plugin.output.location');
    expect(failure({ diagnostics: [{ code: 'x', message: 'm', iconId: 'icon-1', nodeId: 'nope' }] })).toBe('plugin.output.location');
    expect(failure({ diagnostics: [{ code: 'x', message: 'm', nodeId: 'node-1' }] })).toBe('plugin.output.location');
    expect(failure({ diagnostics: [{ code: 'Bad Code', message: 'm' }] })).toBe('plugin.output.invalid');
    expect(failure({ diagnostics: [{ code: 'x', message: 'm', severity: 'fatal' }] })).toBe('plugin.output.invalid');
    expect(failure({ diagnostics: [{ code: 'x', message: 'x'.repeat(PLUGIN_LIMITS.messageLength + 1) }] })).toBe('plugin.output.invalid');
    expect(failure({ proposals: [{ type: 'icon.remove', payload: { iconId: 'icon-1' } }] })).toBe('plugin.proposal.type');
    expect(failure({ proposals: [{ type: 'icon.rename', payload: [] }] })).toBe('plugin.output.invalid');
    expect(failure({ diagnostics: [{ code: 'x', message: 'm' }] }, manifest({ capabilities: ['project.read'] }))).toBe('plugin.capability.missing');
    expect(failure({ proposals: [{ type: 'icon.rename', payload: {} }] }, manifest({ capabilities: [] }))).toBe('plugin.capability.missing');
    expect(failure({ diagnostics: Array.from({ length: PLUGIN_LIMITS.diagnostics + 1 }, () => ({ code: 'x', message: 'm' })) })).toBe('plugin.diagnostics.limit');
    expect(failure([])).toBe('plugin.output.invalid');
  });
});

describe('sandboxPrelude', () => {
  it('passes the project and capabilities as JSON literals', () => {
    const prelude = sandboxPrelude(manifest({ capabilities: ['project.read'] }), '{"a":"</script>\\u2028"}');
    expect(prelude).toContain(JSON.stringify('{"a":"</script>\\u2028"}'));
    expect(prelude).toContain('["project.read"]');
    expect(prelude).toContain('"acme.naming"');
  });
});

import { describe, expect, it } from 'vitest';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { checkPolicy, parsePolicy, PolicyError, toSarif } from './index.js';

const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const stroke = (width: number) => ({ paint: { kind: 'token' as const, token: 'currentColor' }, width, cap: 'round' as const,
  join: 'round' as const, miterLimit: 4 });
const icon = (n: number, name: string, width: number, extra: Partial<IconV1> = {}): IconV1 => ({ id: id(n), name, aliases: [], tags: ['ui'],
  viewBox: [0, 0, 24, 24], variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [],
  nodes: [{ id: id(n + 100), type: 'rect', visible: true, locked: false, x: 4, y: 4, width: 16, height: 16, rx: 0, ry: 0,
    fill: { kind: 'none' }, stroke: stroke(width) }], ...extra });
const project = (patch: Partial<ProjectV1> = {}): ProjectV1 => ({
  schemaVersion: '1.1', id: id(1), name: 'Policy fixture', revision: 1,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 }, style: 'outline',
    stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2, defaultPaintToken: 'currentColor',
    naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [], provenance: [], icons: [icon(10, 'good', 2)],
  exportProfiles: [{ id: id(4), name: 'web-svg', target: 'svg', options: { precision: 3, sizeAttrs: false, paintMode: 'currentColor', metadata: false } }],
  ...patch,
});
const codes = (p: ProjectV1, policy: unknown) => checkPolicy(p, parsePolicy(policy)).diagnostics.map(item => item.code);

describe('parsePolicy', () => {
  it('accepts a full policy and drops absent keys', () => {
    const policy = parsePolicy({ policyVersion: '1', name: 'Acme', failOn: 'warning', rules: { 'rule.stroke-width-mismatch': 'error' },
      licenses: { allow: ['MIT', 'MIT', 'CC0-1.0'], requireForImports: true }, metadata: { requireTags: true },
      naming: { maxLength: 32, forbiddenWords: ['temp'] }, limits: { maxIcons: 500 }, exports: { requiredTargets: ['svg', 'font'] },
      tracedIcons: 'warn' });
    expect(policy.licenses).toEqual({ allow: ['MIT', 'CC0-1.0'], requireForImports: true });
    expect(policy.metadata).toEqual({ requireTags: true });
    expect(policy).not.toHaveProperty('naming.forbiddenWords.1');
  });

  it.each([
    [{}, /policyVersion/],
    [{ policyVersion: '2' }, /policyVersion/],
    [{ policyVersion: '1', extra: true }, /unknown key: extra/],
    [{ policyVersion: '1', rules: { 'rule.made-up': 'error' } }, /unknown key: rule\.made-up/],
    [{ policyVersion: '1', rules: { 'rule.stroke-width-mismatch': 'off' } }, /rules\.rule\.stroke-width-mismatch/],
    [{ policyVersion: '1', naming: { maxLength: 0 } }, /naming\.maxLength/],
    [{ policyVersion: '1', naming: { forbiddenWords: ['Bad Word'] } }, /forbiddenWords/],
    [{ policyVersion: '1', licenses: { allow: ['MIT', 'not a licence!'] } }, /licenses\.allow/],
    [{ policyVersion: '1', exports: { requiredTargets: ['pdf'] } }, /requiredTargets/],
    [[], /policy must be an object/],
  ])('refuses %j', (value, message) => {
    expect(() => parsePolicy(value)).toThrow(PolicyError);
    expect(() => parsePolicy(value)).toThrow(message);
  });
});

describe('checkPolicy', () => {
  it('passes a clean project with an empty policy', () => {
    expect(checkPolicy(project(), parsePolicy({ policyVersion: '1' }))).toEqual({ diagnostics: [], failOn: 'error' });
  });

  it('raises rule severities that the set or an icon turned down, and says where', () => {
    const p = project({ icons: [icon(10, 'good', 2), icon(20, 'thin', 1, { ruleOverrides: { 'rule.stroke-width-mismatch': 'off' } })] });
    p.designSystem.severities['rule.stroke-width-mismatch'] = 'info';
    expect(checkPolicy(p, parsePolicy({ policyVersion: '1' })).diagnostics).toEqual([]);
    const result = checkPolicy(p, parsePolicy({ policyVersion: '1', rules: { 'rule.stroke-width-mismatch': 'error' } }));
    expect(result.diagnostics.map(item => [item.code, item.severity, item.location?.iconId])).toEqual([
      ['policy.rule-lowered', 'info', undefined],
      ['policy.rule-lowered', 'info', id(20)],
      ['rule.stroke-width-mismatch', 'error', id(20)],
    ]);
    expect(p.designSystem.severities['rule.stroke-width-mismatch']).toBe('info');
  });

  it('leaves a stricter project setting alone', () => {
    const p = project({ icons: [icon(20, 'thin', 1)] });
    p.designSystem.severities['rule.stroke-width-mismatch'] = 'error';
    const result = checkPolicy(p, parsePolicy({ policyVersion: '1', rules: { 'rule.stroke-width-mismatch': 'warning' } }));
    expect(result.diagnostics.map(item => [item.code, item.severity])).toEqual([['rule.stroke-width-mismatch', 'error']]);
  });

  it('checks licences, imports and traced icons', () => {
    const p = project({
      icons: [icon(10, 'gpl', 2, { provenanceIds: [id(50)] }), icon(20, 'nolicence', 2, { provenanceIds: [id(51)] }),
        icon(30, 'traced', 2, { provenanceIds: [id(52)] }), icon(40, 'drawn', 2)],
      provenance: [{ id: id(50), source: 'x.svg', license: 'GPL-3.0', modified: false },
        { id: id(51), originalSha256: 'a'.repeat(64), modified: false },
        { id: id(52), license: 'MIT', modified: false, tracedFrom: { fileName: 'a.png', mimeType: 'image/png', byteSize: 10,
          sha256: 'b'.repeat(64), width: 8, height: 8, tracerVersion: '1', options: {} } }],
    });
    const policy = { policyVersion: '1', licenses: { allow: ['MIT'], requireForImports: true } };
    expect(codes(p, policy)).toEqual(['policy.license.not-allowed', 'policy.license.missing']);
    const traced = checkPolicy(p, parsePolicy({ policyVersion: '1', tracedIcons: 'forbid' })).diagnostics;
    expect(traced.map(item => [item.code, item.severity, item.location?.iconId])).toEqual([['policy.traced-icon', 'error', id(30)]]);
    expect(codes(p, { policyVersion: '1', tracedIcons: 'warn' })).toEqual(['policy.traced-icon']);
  });

  it('checks metadata, naming, limits and exports', () => {
    const p = project({ icons: [icon(10, 'temp-arrow', 2, { tags: [], accessibility: { kind: 'informative' } }),
      icon(20, 'a-very-long-icon-name', 2, { category: 'nav' })] });
    expect(codes(p, { policyVersion: '1', metadata: { requireTags: true, requireCategory: true, requireLabel: true },
      naming: { maxLength: 12, forbiddenWords: ['temp'] }, limits: { maxIcons: 1, maxNodesPerIcon: 1 },
      exports: { requiredTargets: ['svg', 'font'] } })).toEqual([
      'policy.limits.icons', 'policy.exports.missing-target',
      'policy.metadata.tags', 'policy.metadata.category', 'policy.metadata.label', 'policy.naming.forbidden-word',
      'policy.naming.length',
    ]);
  });

  it('counts nested layers against the layer limit', () => {
    const nested = icon(10, 'nested', 2);
    nested.nodes = [{ id: id(300), type: 'group', visible: true, locked: false, children: nested.nodes } as never];
    expect(codes(project({ icons: [nested] }), { policyVersion: '1', limits: { maxNodesPerIcon: 1 } })).toEqual(['policy.limits.nodes']);
    expect(codes(project({ icons: [nested] }), { policyVersion: '1', limits: { maxNodesPerIcon: 2 } })).toEqual([]);
  });

  it('feeds code scanning through the existing SARIF writer', () => {
    const p = project({ icons: [icon(10, 'temp', 2)] });
    const { diagnostics } = checkPolicy(p, parsePolicy({ policyVersion: '1', naming: { forbiddenWords: ['temp'] } }));
    const sarif = toSarif(p, diagnostics, { artifactUri: 'icons.iconforge', toolVersion: '0' }) as any;
    expect(sarif.runs[0].results[0]).toMatchObject({ ruleId: 'policy.naming.forbidden-word', level: 'error',
      locations: [{ logicalLocations: [{ name: 'temp' }] }] });
  });
});

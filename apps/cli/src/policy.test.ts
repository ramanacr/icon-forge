import { afterEach, describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Ajv } from 'ajv';
import { fixture, run, workspace } from './test-helpers.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(fn => fn())); });

async function setup(policy: unknown) {
  const w = await workspace(fixture());
  cleanups.push(w.cleanup);
  const policyFile = join(w.root, 'iconforge-policy.json');
  await writeFile(policyFile, typeof policy === 'string' ? policy : JSON.stringify(policy));
  return { ...w, policyFile };
}

describe('policy check', () => {
  it('passes with the rules as the project sets them, and fails once the policy raises one', async () => {
    const { file, policyFile } = await setup({ policyVersion: '1', name: 'Acme icons' });
    const loose = await run(['policy', 'check', file, '--policy', policyFile]);
    expect(loose.code).toBe(0);
    expect(loose.stdout).toContain('policy Acme icons: passed (0 errors, 1 warnings, 0 info; fails on error)');

    await writeFile(policyFile, JSON.stringify({ policyVersion: '1', rules: { 'rule.stroke-width-mismatch': 'error' } }));
    const strict = await run(['policy', 'check', file, '--policy', policyFile, '--json']);
    expect(strict.code).toBe(1);
    expect(strict.json).toMatchObject({ ok: false, failOn: 'error', failing: 1, counts: { error: 1, warning: 0 },
      diagnostics: [{ code: 'rule.stroke-width-mismatch', severity: 'error' }] });
  });

  it('takes failOn from the policy unless --fail-on is given', async () => {
    const { file, policyFile } = await setup({ policyVersion: '1', failOn: 'warning' });
    expect((await run(['policy', 'check', file, '--policy', policyFile])).code).toBe(1);
    expect((await run(['policy', 'check', file, '--policy', policyFile, '--fail-on', 'error'])).code).toBe(0);
  });

  it('reports policy findings as SARIF for code scanning', async () => {
    const { file, policyFile } = await setup({ policyVersion: '1', exports: { requiredTargets: ['font'] } });
    const result = await run(['policy', 'check', file, '--policy', policyFile, '--format', 'sarif']);
    expect(result.code).toBe(1);
    const schema = JSON.parse(await readFile('tests/fixtures/sarif/sarif-schema-2.1.0.json', 'utf8'));
    schema.$schema = 'http://json-schema.org/draft-07/schema#';
    schema.$id = schema.id;
    delete schema.id;
    const validate = new Ajv({ strict: false, validateFormats: false, allErrors: true }).compile(schema);
    expect(validate(result.json), JSON.stringify(validate.errors)).toBe(true);
    expect(result.json.runs[0].results.map((item: { ruleId: string }) => item.ruleId))
      .toEqual(['policy.exports.missing-target', 'rule.stroke-width-mismatch']);
  });

  it.each([
    ['{ not json', 'policy.invalid'],
    [JSON.stringify({ policyVersion: '1', rules: { 'rule.typo': 'error' } }), 'policy.invalid'],
    [JSON.stringify({ policyVersion: '1', naming: { maxLength: -1 } }), 'policy.invalid'],
  ])('refuses an invalid policy with exit 2 (%s)', async (policy, code) => {
    const { file, policyFile } = await setup(policy);
    const result = await run(['policy', 'check', file, '--policy', policyFile, '--json']);
    expect(result.code).toBe(2);
    expect(result.json.error.code).toBe(code);
  });

  it('refuses a missing policy file, an oversized one and an unknown action', async () => {
    const { root, file, policyFile } = await setup({ policyVersion: '1' });
    const missing = await run(['policy', 'check', file, '--policy', join(root, 'nope.json'), '--json']);
    expect([missing.code, missing.json.error.code]).toEqual([2, 'policy.not-found']);
    await writeFile(policyFile, ' '.repeat(256 * 1024 + 1));
    const big = await run(['policy', 'check', file, '--policy', policyFile, '--json']);
    expect([big.code, big.json.error.code]).toEqual([2, 'policy.invalid']);
    expect((await run(['policy', 'apply', file, '--policy', policyFile])).code).toBe(2);
  });

  it('accepts the example policy shipped in the repository', async () => {
    const { file } = await setup({ policyVersion: '1' });
    const result = await run(['policy', 'check', file, '--policy', 'examples/policy/iconforge-policy.json', '--json']);
    expect(result.json.policy).toBe('Example organization policy');
    expect([0, 1]).toContain(result.code);
  });
});

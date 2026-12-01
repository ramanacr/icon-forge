import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { scanText } from '../../scripts/scan-secrets.mjs';

/** WU-37: the secret scanner flags real credential shapes, ignores look-alikes, and the repository is clean. */
describe('secret scan', () => {
  const planted: [string, string][] = [
    ['private key', '-----BEGIN RSA PRIVATE KEY-----'],
    ['AWS', 'const k = "AKIAIOSFODNN7EXAMPLE";'],
    ['GitHub', `token: ghp_${'a1B2'.repeat(9)}`],
    ['npm', `//registry.npmjs.org/:_authToken=npm_${'x9Y8'.repeat(9)}`],
    ['Slack', 'SLACK=xoxb-1234567890-abcdefghij'],
    ['Google', `key=AIza${'A'.repeat(35)}`],
    ['Anthropic', `ANTHROPIC=sk-ant-${'b'.repeat(40)}`],
    ['JWT', `Authorization: Bearer eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(12)}`],
    ['URL credential', 'https://deploy:hunter2hunter@registry.example.org/x'],
    ['assignment', 'const apiKey = "abcdefghijklmnopqrstuvwxyz0123";'],
  ];
  it.each(planted)('flags a planted %s', (_label, line) => {
    expect(scanText('src/x.ts', line)).toHaveLength(1);
  });

  it('ignores hashes, UUIDs, loopback URLs and the allow-listed lockfile', () => {
    for (const line of ['sha256: 0198e09b-a810-7000-8000-000000000001', `integrity "${'f'.repeat(64)}"`, 'http://user:pw@localhost:8080/x',
      'const apiKey = process.env.API_KEY;', 'password: "short"']) expect(scanText('src/x.ts', line), line).toEqual([]);
    expect(scanText('pnpm-lock.yaml', 'AKIAIOSFODNN7EXAMPLE')).toEqual([]);
  });

  it('finds nothing in the tracked tree', () => {
    expect(execFileSync(process.execPath, ['scripts/scan-secrets.mjs'], { encoding: 'utf8' })).toContain('No secrets found');
  }, 60_000);
});

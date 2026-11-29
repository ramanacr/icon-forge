import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inspectProjectJson } from '../../../packages/project-model/src/index.js';
import { fixtureFile, oversizedProjectText, PROJECT_FIXTURES, SYNTHETIC_MIGRATIONS } from './corpus.js';

function runFixture(name: string): Record<string, unknown> {
  const file = fixtureFile(name);
  const text = file === null ? oversizedProjectText() : readFileSync(resolve('tests/fixtures/projects', `${file}.json`), 'utf8');
  const result = inspectProjectJson(text, PROJECT_FIXTURES[name]!.migrations ? SYNTHETIC_MIGRATIONS : []);
  if (result.outcome === 'read-write') {
    const { canonical, ...rest } = result;
    return { ...rest, canonicalSha256: createHash('sha256').update(canonical).digest('hex') };
  }
  if (result.outcome === 'rejected') return { outcome: result.outcome, code: result.code };
  return result;
}

describe('project/migration fixture corpus (Node)', () => {
  for (const [name, expected] of Object.entries(PROJECT_FIXTURES)) {
    it(`${name} → ${expected.outcome}${expected.code ? ` (${expected.code})` : ''}`, () => {
      const { migrations: _flag, ...expectation } = expected;
      expect(runFixture(name)).toEqual(expectation);
    });
  }

  it('preserves the unknown extension namespace byte-for-byte through canonical serialization', () => {
    const text = readFileSync(resolve('tests/fixtures/projects', 'unknown-extension-preserved.json'), 'utf8');
    const result = inspectProjectJson(text);
    if (result.outcome !== 'read-write') throw new Error('expected open');
    expect(JSON.parse(result.canonical).extensions).toEqual(JSON.parse(text).extensions);
  });
});

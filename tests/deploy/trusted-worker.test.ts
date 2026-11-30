import { describe, expect, it } from 'vitest';
import { assertAllowedScriptUrl } from '../../packages/trusted-worker/src/index.js';

const base = { origin: 'https://forge.example', baseUri: 'https://forge.example/' };
const ok = (value: string): string => assertAllowedScriptUrl(value, base);

/** B-12 / ADR-027: the named Trusted Types policy mints script URLs only for same-origin, allowlisted bundler outputs. */
describe('trusted script URL allowlist', () => {
  it('admits bundler worker chunks, the Angular service worker and the capability probe', () => {
    expect(ok('worker-ABCD1234.js')).toBe('https://forge.example/worker-ABCD1234.js');
    expect(ok('https://forge.example/worker-Z9y8X7w6.js')).toBe('https://forge.example/worker-Z9y8X7w6.js');
    expect(ok('ngsw-worker.js')).toBe('https://forge.example/ngsw-worker.js');
    expect(ok('/capability-worker.js')).toBe('https://forge.example/capability-worker.js');
  });

  it('rejects every other origin, scheme, path, query, credential and file name', () => {
    for (const value of ['https://evil.example/worker-ABCD1234.js', 'http://forge.example/worker-ABCD1234.js',
      'blob:https://forge.example/1234', 'data:text/javascript,alert(1)', 'javascript:alert(1)',
      '/other.js', '/assets/worker-ABCD1234.js', '/worker-ABCD1234.js?x=1', '/worker-ABCD1234.js#x',
      '/worker-ABC.js', '/worker-ABCD1234.mjs', '/xworker-ABCD1234.js', '//evil.example/ngsw-worker.js',
      'https://user:pw@forge.example/ngsw-worker.js', '/worker-ABCD1234.js/../x.js', '']) {
      expect(() => ok(value), value).toThrow('worker.url.invalid');
    }
  });

  it('honours a sub-path document base without admitting siblings', () => {
    const sub = { origin: 'https://forge.example', baseUri: 'https://forge.example/app/' };
    expect(assertAllowedScriptUrl('worker-ABCD1234.js', sub)).toBe('https://forge.example/app/worker-ABCD1234.js');
    expect(() => assertAllowedScriptUrl('/worker-ABCD1234.js', sub)).toThrow('worker.url.invalid');
  });
});

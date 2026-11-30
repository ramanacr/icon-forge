import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CSP_DIRECTIVES, SECURITY_HEADERS, TRUSTED_TYPES_DEVIATION, cacheControlFor, contentSecurityPolicy } from '../../deploy/web/headers.mjs';
import { renderNginxConf } from '../../deploy/web/generate-nginx.mjs';

/** WU-35 / I-4: the shipped headers equal the normative text in SEC, and nginx.conf is generated from the same module. */
const spec = readFileSync(resolve('icon-platform-engineering/security/SECURITY_AND_LICENSING.md'), 'utf8');
const normative = spec.slice(spec.indexOf('## Content Security Policy (normative)')).match(/```text\n([\s\S]*?)```/)![1]!;
const directives = (policy: string): string[] => policy.replace(/\{[^}]*\}/g, '').split(';').map(part => part.trim().replace(/\s+/g, ' ')).filter(Boolean);

describe('web deployment headers', () => {
  it('serves the normative CSP, directive for directive, with only the documented Trusted Types deviation (B-12)', () => {
    expect(TRUSTED_TYPES_DEVIATION).toBe('default');
    const shipped = directives(contentSecurityPolicy()).map(directive => directive.startsWith('trusted-types ')
      ? directive.replace(` ${TRUSTED_TYPES_DEVIATION}`, '') : directive);
    expect(shipped).toEqual(directives(normative));
    expect(CSP_DIRECTIVES.map(([name]) => name)).toContain('upgrade-insecure-requests');
  });

  it("allows 'wasm-unsafe-eval' but never 'unsafe-eval' or inline script, and enforces Trusted Types", () => {
    const csp = contentSecurityPolicy();
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/'unsafe-eval'|script-src[^;]*'unsafe-inline'/);
    expect(csp).toContain("require-trusted-types-for 'script'");
    expect(csp).toContain('trusted-types angular angular#bundler iconforge-preview');
    expect(contentSecurityPolicy({ upgradeInsecureRequests: false })).not.toContain('upgrade-insecure-requests');
  });

  it('sends the additional SEC headers and no COEP', () => {
    expect(SECURITY_HEADERS).toMatchObject({ 'Cross-Origin-Opener-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' });
    expect(SECURITY_HEADERS['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=()');
    expect(SECURITY_HEADERS['Strict-Transport-Security']).toMatch(/^max-age=\d+/);
    expect(SECURITY_HEADERS).not.toHaveProperty('Cross-Origin-Embedder-Policy');
  });

  it('caches hashed assets immutably and revalidates the shell, service worker and manifests', () => {
    expect(cacheControlFor('/main-ERSM7NIK.js')).toBe('public, max-age=31536000, immutable');
    expect(cacheControlFor('/styles-LBJMXGSZ.css')).toBe('public, max-age=31536000, immutable');
    for (const path of ['/', '/index.html', '/ngsw.json', '/ngsw-worker.js', '/manifest.webmanifest', '/capability-worker.js',
      '/assets/outline/iconforge_outline_wasm_bg.wasm']) expect(cacheControlFor(path), path).toBe('no-cache');
  });

  it('keeps the committed nginx.conf in step with headers.mjs', () => {
    const committed = readFileSync(resolve('deploy/web/nginx.conf'), 'utf8');
    expect(committed).toBe(renderNginxConf());
    expect(committed).toContain(contentSecurityPolicy());
    expect(committed).toContain('application/wasm');
    expect(committed).toContain('location = /healthz');
  });

  it('builds the container non-root with digest-pinned bases and a healthcheck', () => {
    const dockerfile = readFileSync(resolve('deploy/web/Dockerfile'), 'utf8');
    const from = dockerfile.split('\n').filter(line => line.startsWith('FROM '));
    expect(from).toHaveLength(2);
    for (const line of from) expect(line, line).toMatch(/@sha256:[0-9a-f]{64}/);
    expect(dockerfile).toContain('nginx-unprivileged');
    expect(dockerfile).toContain('USER 101');
    expect(dockerfile).toContain('/healthz');
  });
});

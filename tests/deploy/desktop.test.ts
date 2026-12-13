import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from '../../deploy/web/headers.mjs';

/** Desktop shell (ADR-036): the Tauri window shows the web build under the same policy and gains no native powers. */
const shell = resolve('apps/desktop/src-tauri');
const config = JSON.parse(readFileSync(join(shell, 'tauri.conf.json'), 'utf8')) as {
  identifier: string;
  build: { frontendDist: string; beforeBuildCommand: string };
  app: { withGlobalTauri: boolean; security: { csp: string } };
  bundle: { active: boolean; icon: string[] };
  plugins?: unknown;
};

describe('desktop shell', () => {
  it('uses the web CSP, minus upgrade-insecure-requests (the Windows webview serves the app from http://tauri.localhost)', () => {
    expect(config.app.security.csp).toBe(contentSecurityPolicy({ upgradeInsecureRequests: false }));
    expect(config.app.security.csp).toContain("require-trusted-types-for 'script'");
  });

  it('embeds the web build and builds it without the tracer unless ICONFORGE_TRACER=on', () => {
    expect(resolve(shell, config.build.frontendDist)).toBe(resolve('dist/web/browser'));
    expect(config.build.beforeBuildCommand).toBe('node build-web.mjs');
    const script = readFileSync(resolve('apps/desktop/build-web.mjs'), 'utf8');
    expect(script).toContain("'production,no-tracer'");
    expect(script).toContain('scripts/check-tracer-excluded.mjs');
  });

  it('gives the page no Tauri API, plugin, command or capability, and makes no installer', () => {
    expect(config.app.withGlobalTauri).toBe(false);
    expect(config.plugins).toBeUndefined();
    expect(existsSync(join(shell, 'capabilities'))).toBe(false);
    const cargo = readFileSync(join(shell, 'Cargo.toml'), 'utf8');
    const dependencies = cargo.slice(cargo.indexOf('[dependencies]')).split(/\n\[/)[0]!.split('\n')
      .filter(line => /^[a-z]/.test(line)).map(line => line.split(/\s*=/)[0]);
    expect(dependencies).toEqual(['tauri']);
    expect(readFileSync(join(shell, 'src/main.rs'), 'utf8')).not.toMatch(/invoke_handler|\.plugin\(/);
    expect(config.bundle.active).toBe(false);
    for (const icon of config.bundle.icon) expect(existsSync(join(shell, icon)), icon).toBe(true);
  });

  it('refuses a crate whose licence is not allowed or listed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'iconforge-crates-'));
    const check = (packages: object[]) => {
      writeFileSync(join(dir, 'metadata.json'), JSON.stringify({ packages: [{ name: 'iconforge-desktop', version: '0.1.0', source: null, license: 'MIT' }, ...packages] }));
      return spawnSync(process.execPath, ['scripts/check-desktop-licenses.mjs', join(dir, 'metadata.json')], { encoding: 'utf8' });
    };
    const crate = (name: string, license: string | null) => ({ name, version: '1.0.0', source: 'registry+https://github.com/rust-lang/crates.io-index', license });
    expect(check([crate('serde', 'MIT OR Apache-2.0'), crate('old-style', 'MIT/Apache-2.0'), crate('selectors', 'MPL-2.0'),
      crate('zerovec', 'Unicode-3.0'), crate('target-lexicon', 'Apache-2.0 WITH LLVM-exception')]).status).toBe(0);
    const refused = check([crate('copyleft', 'GPL-3.0-only'), crate('unlisted-mpl', 'MPL-2.0'), crate('nameless', null)]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('copyleft 1.0.0: GPL-3.0-only');
    expect(refused.stderr).toContain('unlisted-mpl 1.0.0: MPL-2.0');
    expect(refused.stderr).toContain('nameless 1.0.0: no SPDX licence');
  });
});

import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { generateFrameworkPackages } from './generate.js';

/**
 * The generated Angular library must compile with the Angular compiler in strict template mode (AOT, partial
 * compilation as ng-packagr uses). This uses the workspace's own @angular/compiler-cli and @angular/core.
 */
const home = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" role="img"><title>Home</title>'
  + '<g transform="matrix(1 0 0 1 2 0)"><path d="M3 10L12 3L21 10Z" fill="none" stroke="currentColor" stroke-width="1.75" fill-rule="nonzero"/></g>'
  + '<rect x="9" y="14" width="6" height="7" rx="0" ry="0" fill="currentColor"/><polyline points="1 1 2 2" fill="none" stroke="currentColor"/></svg>\n';
const dot = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true"><ellipse cx="8" cy="8" rx="3" ry="3" fill="currentColor"/></svg>\n';

const scratch = mkdtempSync(join(tmpdir(), 'iconforge-angular-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('generated Angular library', () => {
  it('compiles with ngc in strict template mode and emits partial declarations', async () => {
    const out = generateFrameworkPackages([
      { name: 'home', svg: home, accessibility: { kind: 'informative', label: 'Home' } },
      { name: 'dot', svg: dot, accessibility: { kind: 'decorative' } },
    ], { frameworks: ['angular'], packageName: '@acme/icons', version: '1.0.0', elementPrefix: 'acme' });
    for (const [path, content] of Object.entries(out)) {
      const file = join(scratch, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    // A consumer component that uses both icons with bindings, so the strict template checker sees the inputs.
    writeFileSync(join(scratch, 'angular/src/consumer.ts'), `import { Component } from '@angular/core';
import { IconDot, IconHome } from './public-api';
@Component({ selector: 'acme-consumer', imports: [IconHome, IconDot], template: '<acme-icon-home size="24" /><acme-icon-dot [label]="name" [size]="16" />' })
export class Consumer { name: string | null = 'Status'; }
`);
    // The package's typings do not resolve under this repo's module settings, so the one entry point used is typed here.
    type Diagnostic = { messageText: string | { messageText: string } };
    type Compile = (config: { rootNames: string[]; options: Record<string, unknown> }) => { diagnostics: readonly Diagnostic[] };
    const { performCompilation } = await import('@angular/compiler-cli') as unknown as { performCompilation: Compile };
    const root = resolve(join(scratch, 'angular'));
    const result = performCompilation({
      rootNames: [join(root, 'src/public-api.ts'), join(root, 'src/consumer.ts')],
      options: {
        target: 9 /* ES2022 */, module: 99 /* ESNext */, moduleResolution: 100 /* Bundler */, strict: true, declaration: true,
        outDir: join(root, 'dist'), rootDir: join(root, 'src'), skipLibCheck: true, lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
        typeRoots: [], types: [], paths: { '@angular/*': [resolve('node_modules/@angular/*')] },
        compilationMode: 'partial', strictTemplates: true, strictInjectionParameters: true,
      },
    });
    const messages = result.diagnostics.map(item => typeof item.messageText === 'string' ? item.messageText : item.messageText.messageText);
    expect(messages).toEqual([]);
    const emitted = readFileSync(join(root, 'dist/lib/icons/home.component.js'), 'utf8');
    expect(emitted).toContain('ɵɵngDeclareComponent');
    expect(emitted).toContain('acme-icon-home');
  }, 120_000);
});

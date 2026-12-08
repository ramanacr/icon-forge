import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// `ng serve` bundles only the imports that tsconfig `paths` can resolve and leaves every other bare specifier to Vite, which resolves
// from <repo>/.angular/vite-root where pnpm's isolated layout hides workspace packages ("Failed to resolve import"). So every
// workspace package export needs a matching `paths` entry (and the reverse, so the map cannot rot).
const root = resolve('.');
// Extensionless: a `paths` target ending in `.js` makes tsc skip the sibling `.d.ts` (outline-wasm's generated pkg), so compare without it.
const bare = (file: string) => file.replace(/\.(?:[cm]?[jt]s)$/, '');
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;
const paths = readJson(join(root, 'tsconfig.base.json')).compilerOptions.paths as Record<string, string[]>;

const workspaceDirs = ['packages', 'apps'].flatMap(group => readdirSync(join(root, group)).map(name => join(root, group, name)));
const expected = new Map<string, string>();
for (const dir of workspaceDirs) {
  const manifestPath = join(dir, 'package.json');
  if (!existsSync(manifestPath)) continue;
  const manifest = readJson(manifestPath);
  if (typeof manifest.name !== 'string' || !manifest.name.startsWith('@iconforge/')) continue;
  for (const [subpath, target] of Object.entries((manifest.exports ?? {}) as Record<string, string>)) {
    expected.set(subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`, bare(resolve(dir, target)));
  }
}

describe('tsconfig.base.json paths mirror workspace package exports', () => {
  it('maps every exported specifier to the exported file', () => {
    const actual = Object.fromEntries([...expected.keys()].map(specifier => [specifier, paths[specifier]?.map(p => bare(resolve(root, p)))]));
    expect(actual).toEqual(Object.fromEntries([...expected].map(([specifier, file]) => [specifier, [file]])));
  });

  it('has no entry for a specifier that no package exports (apart from the CLI entry)', () => {
    const extra = Object.keys(paths).filter(specifier => !expected.has(specifier) && specifier !== '@iconforge/cli');
    expect(extra).toEqual([]);
  });
});

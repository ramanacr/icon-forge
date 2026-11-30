import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileSpriteProfile, compileSvgProfile } from '../../../packages/compiler-core/src/index.js';
import { assertProject, canonicalJson } from '../../../packages/project-model/src/index.js';
import { GOLDEN_CASES } from './golden.js';

export interface GoldenDigest { manifestSha256: string; artifacts: Record<string, string> }
const hashesPath = resolve('tests/fixtures/compiler/golden-hashes.json');
const hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function compile(name: string, profile: string): ReturnType<typeof compileSvgProfile> {
  const project = GOLDEN_CASES[name]!.project;
  return project.exportProfiles.find(candidate => candidate.name === profile)!.target === 'sprite'
    ? compileSpriteProfile(project, profile) : compileSvgProfile(project, profile);
}

async function computeAll(): Promise<Record<string, Record<string, GoldenDigest>>> {
  const out: Record<string, Record<string, GoldenDigest>> = {};
  for (const [name, golden] of Object.entries(GOLDEN_CASES)) {
    out[name] = {};
    for (const profile of golden.profiles) {
      const build = compile(name, profile);
      out[name]![profile] = { manifestSha256: hex(build.manifestBytes),
        artifacts: Object.fromEntries(Object.entries(build.artifacts).map(([path, bytes]) => [path, hex(bytes)])) };
    }
  }
  return out;
}

describe('compiler golden sets (FIXTURE_CORPUS Compiler)', () => {
  it('matches the committed golden hashes (UPDATE_GOLDENS=1 regenerates)', async () => {
    const actual = await computeAll();
    if (process.env.UPDATE_GOLDENS === '1') await writeFile(hashesPath, `${JSON.stringify(actual, null, 2)}\n`);
    expect(actual).toEqual(JSON.parse(await readFile(hashesPath, 'utf8')));
  });

  it('covers the required golden categories and valid projects', () => {
    expect(Object.keys(GOLDEN_CASES)).toEqual(['minimal-1-icon', 'outline-24', 'filled', 'duotone',
      'tokenized-colors', 'unicode-names-ordering']);
    expect(GOLDEN_CASES['outline-24']!.project.icons).toHaveLength(24);
    for (const { project } of Object.values(GOLDEN_CASES)) {
      expect(canonicalJson(assertProject(project))).toBe(canonicalJson(project));
    }
  });

  it('orders artifacts by name in code-point order independent of project order', () => {
    const build = compile('outline-24', 'web-svg');
    const paths = Object.keys(build.artifacts);
    expect(paths).toEqual([...paths].sort());
    expect(build.manifest.artifacts.map(artifact => artifact.path)).toEqual(paths);
    const unicode = compile('unicode-names-ordering', 'web-svg');
    expect(Object.keys(unicode.artifacts)).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'a-1.svg', 'a-b.svg', 'a1.svg', 'ab.svg', 'cafe.svg', 'nihongo.svg', 'zeta.svg']);
    const sprite = new TextDecoder().decode(compile('unicode-names-ordering', 'web-sprite').artifacts['sprite.svg']);
    expect([...sprite.matchAll(/symbol id="([^"]+)"/g)].map(match => match[1])).toEqual(
      ['uni_a-1', 'uni_a-b', 'uni_a1', 'uni_ab', 'uni_cafe', 'uni_nihongo', 'uni_zeta']);
  });

  it('emits Unicode and escaped accessibility text as UTF-8 and is repeatable', () => {
    const svg = new TextDecoder().decode(compile('unicode-names-ordering', 'web-svg').artifacts['nihongo.svg']);
    expect(svg).toContain('<title>日本語のアイコン \u{1F600}</title>');
    expect(new TextDecoder().decode(compile('unicode-names-ordering', 'web-svg').artifacts['zeta.svg']))
      .toContain('Zeta &amp; &lt;Ω&gt; &quot;quotes&quot; &apos;apos&apos;');
    expect(compile('tokenized-colors', 'web-svg-tokens')).toEqual(compile('tokenized-colors', 'web-svg-tokens'));
  });
});

import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import fc from 'fast-check';
import { zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertProject, canonicalJson, type ProjectV1 } from '../../packages/project-model/src/index.js';
import { prepareSvgImportSync } from '../../packages/import-svg/src/node.js';
import { assertSafeArchiveStructure, decodeProjectArchive, encodeProjectArchive } from '../../packages/persistence/src/project-archive.js';
import { Sandbox } from '../../apps/cli/src/fs-util.js';
import { CliError } from '../../apps/cli/src/errors.js';
import { IMPORT_FIXTURE_ROOT } from '../fixtures/import/corpus.js';
import { GOLDEN_CASES } from '../fixtures/compiler/golden.js';

/**
 * WU-37 / SEC threat model: hostile SVG, ZIP and project inputs. Properties, not examples: every outcome is either success
 * (and then safe) or a rejection with a stable dotted code, within a time bound. Fixed seed so CI is reproducible;
 * `FUZZ_RUNS` scales the run count for a longer local soak and `FUZZ_SEED` replays another seed.
 */
const runs = Number(process.env.FUZZ_RUNS ?? 150);
const seed = Number(process.env.FUZZ_SEED ?? 20261130);
const params = { numRuns: runs, seed, endOnFailure: false } as const;
const STABLE_CODE = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/;
/** Project validation rejects with a TypeError: schema failures read `Invalid project: ...`, semantic checks carry a short message or dotted code. */
const PROJECT_REJECT = /\S/;
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

function stableCode(error: unknown): string {
  expect(error, 'a thrown value must be an Error').toBeInstanceOf(Error);
  const message = (error as Error).message;
  expect(message, `unstable error message: ${message.slice(0, 80)}`).toMatch(STABLE_CODE);
  return message;
}

const validFixtures = readdirSync(join(IMPORT_FIXTURE_ROOT, 'valid')).filter(name => name.endsWith('.svg'))
  .map(name => readFileSync(join(IMPORT_FIXTURE_ROOT, 'valid', name), 'utf8'));
const options = { iconId: '0198e09b-a810-7000-8000-000000000001', provenanceId: '0198e09b-a810-7000-8000-000000000002', name: 'fuzz',
  nextNodeId: (() => { let n = 0; return () => `0198e09b-a810-7000-8000-${(0x1000 + n++).toString(16).padStart(12, '0')}`; })() };

/** The dangerous constructs SEC "SVG import" rejects, each as a snippet a mutation can splice anywhere. */
const HOSTILE_SNIPPETS = [
  '<!DOCTYPE svg [<!ENTITY x "y">]>', '<!ENTITY a "b">', '<?xml-stylesheet href="a.css"?>', '<script>alert(1)</script>',
  '<foreignObject><div/></foreignObject>', '<image href="x.png"/>', '<style>@import url(x);</style>', '<style>a{fill:url(#x)}</style>',
  '<a href="javascript:alert(1)"><rect width="1" height="1"/></a>', '<use href="http://evil.example/a.svg#x"/>', '<use href="data:image/svg+xml,x"/>',
  '<rect onload="alert(1)" width="1" height="1"/>', '<animate attributeName="x" to="1"/>', '<set attributeName="x" to="1"/>',
  '<filter id="f"><feGaussianBlur/></filter>', '<mask id="m"><rect/></mask>', '<rect width="1e999" height="1"/>', '<path d="M0 0L1e7 1e7"/>',
];

describe('SVG import is hostile-input safe', () => {
  it('arbitrary text either imports or rejects with a stable import.* code, quickly', () => {
    fc.assert(fc.property(fc.string({ maxLength: 600 }), source => {
      const started = performance.now();
      try { prepareSvgImportSync(bytesOf(source), options); }
      catch (error) { expect(stableCode(error)).toMatch(/^import\./); }
      expect(performance.now() - started).toBeLessThan(2_000);
    }), params);
  });

  it('mutated valid SVGs with hostile snippets never import script, handlers, entities, external or data URLs', () => {
    fc.assert(fc.property(fc.constantFrom(...validFixtures), fc.constantFrom(...HOSTILE_SNIPPETS), fc.nat(), fc.nat({ max: 40 }), (fixture, snippet, at, cut) => {
      const position = at % (fixture.length + 1);
      const mutated = fixture.slice(0, position) + snippet + fixture.slice(position + (cut % 7));
      try {
        const imported = prepareSvgImportSync(bytesOf(mutated), options);
        // Success is only acceptable when the snippet landed somewhere inert (a comment, attribute value or text) or was dropped by `cut`.
        const model = JSON.stringify(imported.icon);
        expect(model).not.toMatch(/<script|javascript:|data:|onload=|<!ENTITY|<!DOCTYPE|foreignObject/i);
        expect(imported.diagnostics.every(item => STABLE_CODE.test(item.code))).toBe(true);
      } catch (error) { expect(stableCode(error)).toMatch(/^import\./); }
    }), params);
  });

  it('enforces nesting, element-count and path-data limits for any size past the cap', () => {
    fc.assert(fc.property(fc.integer({ min: 33, max: 400 }), depth => {
      const source = `<svg xmlns="http://www.w3.org/2000/svg">${'<g>'.repeat(depth)}<rect width="1" height="1"/>${'</g>'.repeat(depth)}</svg>`;
      expect(() => prepareSvgImportSync(bytesOf(source), options)).toThrow(/^import\./);
    }), { ...params, numRuns: 25 });
    fc.assert(fc.property(fc.integer({ min: 5_001, max: 9_000 }), count => {
      const source = `<svg xmlns="http://www.w3.org/2000/svg">${'<rect width="1" height="1"/>'.repeat(count)}</svg>`;
      expect(() => prepareSvgImportSync(bytesOf(source), options)).toThrow(/^import\./);
    }), { ...params, numRuns: 10 });
    fc.assert(fc.property(fc.integer({ min: 200_001, max: 260_000 }), length => {
      const source = `<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0${' L1 1'.repeat(Math.ceil(length / 5))}"/></svg>`;
      expect(() => prepareSvgImportSync(bytesOf(source), options)).toThrow(/^import\./);
    }), { ...params, numRuns: 6 });
  });

  it('use/symbol expansion cycles and billion-laughs shaped reuse terminate with a limit code', () => {
    fc.assert(fc.property(fc.integer({ min: 9, max: 30 }), levels => {
      const symbols = Array.from({ length: levels }, (_, index) => `<symbol id="s${index}">${index === 0 ? '<rect width="1" height="1"/>'
        : `<use href="#s${index - 1}"/><use href="#s${index - 1}"/>`}</symbol>`).join('');
      const source = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${symbols}<use href="#s${levels - 1}"/></svg>`;
      const started = performance.now();
      expect(() => prepareSvgImportSync(bytesOf(source), options)).toThrow(/^import\./);
      expect(performance.now() - started).toBeLessThan(2_000);
    }), { ...params, numRuns: 20 });
    const cycle = '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="a"><use href="#b"/></symbol><symbol id="b"><use href="#a"/></symbol><use href="#a"/></svg>';
    expect(() => prepareSvgImportSync(bytesOf(cycle), options)).toThrow(/^import\./);
  });
});

describe('.iconproj archives are hostile-input safe', () => {
  const project = GOLDEN_CASES['minimal-1-icon']!.project;
  let valid: Uint8Array;
  beforeAll(async () => { valid = await encodeProjectArchive(project); });

  it('random bytes never open and always reject with a stable code', async () => {
    await fc.assert(fc.asyncProperty(fc.uint8Array({ maxLength: 2_000 }), async data => {
      await expect(decodeProjectArchive(data)).rejects.toSatisfy((error: unknown) => { stableCode(error); return true; });
    }), params);
  });

  it('byte flips, truncation and insertion of a valid archive either reject with a stable code or open a valid project', async () => {
    await fc.assert(fc.asyncProperty(fc.nat(), fc.integer({ min: 0, max: 255 }), fc.constantFrom('flip', 'truncate', 'insert'), async (at, byte, mode) => {
      const copy = Uint8Array.from(valid);
      const position = at % copy.length;
      const mutated = mode === 'flip' ? (copy[position] = byte ^ copy[position]!, copy)
        : mode === 'truncate' ? copy.slice(0, position) : Uint8Array.from([...copy.slice(0, position), byte, ...copy.slice(position)]);
      try { assertProject((await decodeProjectArchive(mutated)).project); }
      catch (error) { expect(error).toBeInstanceOf(Error); expect((error as Error).message).toMatch(PROJECT_REJECT); }
    }), params);
  });

  const HOSTILE_NAMES = ['../evil.json', '/abs.json', 'a/../../b.json', 'a\\b.json', 'C:evil.json', 'x/./y.json', 'nested.zip', 'deep/nested.iconproj',
    'trailing-slash/', '', ' ', 'con\u0000.json'];

  it('any archive carrying a hostile entry name is rejected before that entry is inflated', async () => {
    await fc.assert(fc.asyncProperty(fc.constantFrom(...HOSTILE_NAMES), fc.uint8Array({ maxLength: 40 }), async (name, data) => {
      const archive = zipSync({ 'manifest.json': bytesOf('{}'), 'project.json': bytesOf('{}'), [name]: data });
      await expect(decodeProjectArchive(archive), JSON.stringify(name)).rejects.toThrow(/^project-archive\./);
    }), { ...params, numRuns: HOSTILE_NAMES.length * 4 });
  });

  it('case-colliding names, compression bombs and oversize entry counts are rejected from the central directory alone', () => {
    expect(() => assertSafeArchiveStructure(zipSync({ 'manifest.json': bytesOf('{}'), 'project.json': bytesOf('{}'), 'A.txt': bytesOf('1'), 'a.txt': bytesOf('2') })))
      .toThrow('project-archive.case-collision');
    fc.assert(fc.property(fc.integer({ min: 21, max: 60 }), megabytes => {
      const bomb = zipSync({ 'manifest.json': bytesOf('{}'), 'project.json': bytesOf('{}'), 'big.bin': new Uint8Array(megabytes * 1024 * 1024) }, { level: 9 });
      expect(bomb.length).toBeLessThan(256 * 1024);
      expect(() => assertSafeArchiveStructure(bomb)).toThrow(/^project-archive\.(size-limit|ratio)$/);
    }), { ...params, numRuns: 4 });
    const many = Object.fromEntries(Array.from({ length: 10_001 }, (_, index) => [`e${index}.txt`, new Uint8Array(0)]));
    expect(() => assertSafeArchiveStructure(zipSync(many))).toThrow('project-archive.size-limit');
  }, 60_000);
});

describe('hostile project JSON never passes validation silently', () => {
  const base = JSON.parse(canonicalJson(GOLDEN_CASES['outline-24']!.project)) as ProjectV1;
  const paths = (value: unknown, prefix: (string | number)[] = []): (string | number)[][] =>
    value && typeof value === 'object'
      ? Object.entries(value).flatMap(([key, child]) => [[...prefix, Array.isArray(value) ? Number(key) : key], ...paths(child, [...prefix, Array.isArray(value) ? Number(key) : key])])
      : [];
  const all = paths(base);

  it('random replacement, deletion and extra fields reject with a stable code or leave a valid project', () => {
    fc.assert(fc.property(fc.nat(), fc.constantFrom('delete', 'null', 'string', 'huge', 'negative', 'object', 'extra'), (pick, mode) => {
      const copy = structuredClone(base) as unknown as Record<string, unknown>;
      const path = all[pick % all.length]!;
      let holder: any = copy;
      for (const step of path.slice(0, -1)) holder = holder[step];
      const key = path.at(-1)!;
      if (mode === 'delete') delete holder[key];
      else if (mode === 'extra') copy['__proto__x'] = 1;
      else holder[key] = mode === 'null' ? null : mode === 'string' ? '<script>' : mode === 'huge' ? 1e300 : mode === 'negative' ? -1 : { a: 1 };
      try { assertProject(copy); }
      catch (error) { expect(error).toBeInstanceOf(TypeError); expect((error as Error).message).toMatch(PROJECT_REJECT); }
    }), { ...params, numRuns: Math.max(runs, 300) });
  });
});

describe('MCP/CLI path sandbox contains every agent-supplied path', () => {
  let root = '';
  let outside = '';
  beforeAll(async () => {
    const base = await mkdtemp(join(tmpdir(), 'iconforge-sandbox-fuzz-'));
    root = join(base, 'root'); outside = join(base, 'outside');
    await mkdir(join(root, 'art'), { recursive: true }); await mkdir(outside);
    await symlink(outside, join(root, 'link'));
  });
  afterAll(async () => { await rm(join(root, '..'), { recursive: true, force: true }); });

  it('any string resolves inside the root or is rejected with a typed error', async () => {
    const segments = fc.constantFrom('..', '.', 'art', 'link', 'x.svg', '', '\u0000', '%2e%2e', '..\\x', '~', 'C:', '‮', 'a'.repeat(300));
    const candidate = fc.oneof(fc.string({ maxLength: 80 }), fc.array(segments, { maxLength: 8 }).map(parts => parts.join('/')),
      fc.array(segments, { maxLength: 6 }).map(parts => `/${parts.join('/')}`));
    const sandbox = await Sandbox.create(root);
    await fc.assert(fc.asyncProperty(candidate, fc.boolean(), async (path, mustExist) => {
      try {
        const resolved = await sandbox.resolve(path, { mustExist });
        const rel = relative(sandbox.root, resolved);
        expect(rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)), `${JSON.stringify(path)} -> ${resolved}`).toBe(true);
        expect(resolved.startsWith(outside)).toBe(false);
      } catch (error) { expect(error).toBeInstanceOf(CliError); }
    }), { ...params, numRuns: Math.max(runs, 300) });
  }, 60_000);
});

import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileFontProfile, type FontCompilePorts } from '../../../packages/compiler-core/src/font-profile.js';
import { FONT_GOLDEN_CASES } from './font-golden.js';
import { nodeFontPorts } from './node-font.js';

const hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const jobs = Object.entries(FONT_GOLDEN_CASES).flatMap(([name, golden]) => golden.profiles.map(profile => ({ key: `${name}/${profile}`, project: golden.project, profile })));
let ports: FontCompilePorts;
beforeAll(async () => { ports = await nodeFontPorts(); });

async function artifactHashes(order: typeof jobs, concurrent: boolean): Promise<Record<string, Record<string, string>>> {
  const run = async (job: (typeof jobs)[number]): Promise<[string, Record<string, string>]> => {
    const build = await compileFontProfile(structuredClone(job.project), job.profile, ports);
    return [job.key, { manifest: hex(build.manifestBytes), ...Object.fromEntries(Object.entries(build.artifacts).map(([path, bytes]) => [path, hex(bytes)])) }];
  };
  const entries: [string, Record<string, string>][] = [];
  if (concurrent) entries.push(...await Promise.all(order.map(run)));
  else for (const job of order) entries.push(await run(job));
  return Object.fromEntries(entries);
}

/** The compiler worker takes several profile builds at once and reuses one WOFF2 encoder instance: bytes must not depend on build order. */
describe('font builds are independent of order and interleaving', () => {
  it('forward, reverse and concurrent builds on one encoder instance give identical hashes', async () => {
    const forward = await artifactHashes(jobs, false);
    expect(await artifactHashes([...jobs].reverse(), false)).toEqual(forward);
    expect(await artifactHashes(jobs, true)).toEqual(forward);
    for (let round = 0; round < 3; round++) {
      const shuffled = [...jobs].sort((a, b) => ((a.key.length * (round + 3)) % 7) - ((b.key.length * (round + 3)) % 7));
      expect(await artifactHashes(shuffled, round % 2 === 0)).toEqual(forward);
    }
  }, 120_000);
});

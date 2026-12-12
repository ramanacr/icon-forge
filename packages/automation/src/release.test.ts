import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { changelogEntry, checkVersion, compareVersions, diffRelease, nextVersion, parseReleaseIndex, releaseIndex, ReleaseError } from './index.js';

const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const icon = (n: number, name: string, extra: Partial<IconV1> = {}): IconV1 => ({ id: id(n), name, aliases: [], tags: [], viewBox: [0, 0, 24, 24],
  variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [], nodes: [], ...extra });
const project = (icons: IconV1[], revision = 1): ProjectV1 => ({
  schemaVersion: '1.1', id: id(1), name: 'Release fixture', revision,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 }, style: 'outline',
    stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2, defaultPaintToken: 'currentColor',
    naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [], provenance: [], icons, exportProfiles: [],
});
const index = (icons: IconV1[], version = '1.0.0', revision = 1) => releaseIndex(project(icons, revision), version, sha(`${revision}`), ['web-svg'], sha);
const code = (fn: () => unknown) => { try { fn(); } catch (error) { return (error as ReleaseError).code; } return 'none'; };

describe('release versions', () => {
  it('compares and bumps plain versions, with 0.x shifted down one level', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(nextVersion(null, 'major')).toBe('0.1.0');
    expect([nextVersion('1.2.3', 'major'), nextVersion('1.2.3', 'minor'), nextVersion('1.2.3', 'patch')]).toEqual(['2.0.0', '1.3.0', '1.2.4']);
    expect([nextVersion('0.2.3', 'major'), nextVersion('0.2.3', 'minor'), nextVersion('0.2.3', 'patch')]).toEqual(['0.3.0', '0.2.4', '0.2.4']);
    expect(code(() => nextVersion('1.0', 'patch'))).toBe('release.version.invalid');
    expect(code(() => nextVersion('1.0.0-beta.1', 'patch'))).toBe('release.version.invalid');
  });
});

describe('diffRelease', () => {
  const base = [icon(10, 'home'), icon(20, 'search'), icon(30, 'trash')];

  it('treats the first release as a plain list of additions', () => {
    expect(diffRelease(null, index(base))).toMatchObject({ added: ['home', 'search', 'trash'], bump: 'minor' });
  });

  it('finds additions, removals, renames and drawing changes by icon id', () => {
    const next = [icon(10, 'house', { aliases: ['home'] }), icon(20, 'search', { tags: ['find'] }), icon(40, 'star')];
    const diff = diffRelease(index(base), index(next, '1.0.0', 2));
    expect(diff).toEqual({ added: ['star'], removed: ['trash'], renamed: [{ from: 'home', to: 'house', aliased: true }], changed: ['search'], bump: 'major' });
  });

  it('picks the smallest honest bump', () => {
    const before = index(base);
    expect(diffRelease(before, index([...base, icon(40, 'star')], '1.0.0', 2)).bump).toBe('minor');
    expect(diffRelease(before, index([icon(10, 'house', { aliases: ['home'] }), base[1]!, base[2]!], '1.0.0', 2)).bump).toBe('minor');
    expect(diffRelease(before, index([icon(10, 'house'), base[1]!, base[2]!], '1.0.0', 2)).bump).toBe('major');
    expect(diffRelease(before, index([icon(10, 'home', { category: 'nav' }), base[1]!, base[2]!], '1.0.0', 2)).bump).toBe('patch');
    expect(diffRelease(before, index(base, '1.0.0', 2)).bump).toBe('patch');
    expect(diffRelease(before, index(base)).bump).toBe('none');
    const aliased = index([icon(10, 'home', { aliases: ['house'] }), base[1]!, base[2]!]);
    expect(diffRelease(aliased, index(base, '1.0.0', 2)).bump).toBe('major');
  });

  it('refuses versions that are not newer or too small for the changes', () => {
    const before = index(base, '1.2.0');
    const removal = diffRelease(before, index(base.slice(0, 2), '1.2.0', 2));
    expect(code(() => checkVersion(before, '1.2.0', removal))).toBe('release.version.not-newer');
    expect(code(() => checkVersion(before, '1.3.0', removal))).toBe('release.version.too-small');
    expect(code(() => checkVersion(before, '2.0.0', removal))).toBe('none');
    const early = index(base, '0.4.1');
    expect(code(() => checkVersion(early, '0.4.2', diffRelease(early, index(base.slice(0, 2), '0.4.1', 2))))).toBe('release.version.too-small');
    expect(code(() => checkVersion(early, '0.5.0', diffRelease(early, index(base.slice(0, 2), '0.4.1', 2))))).toBe('none');
  });

  it('round-trips release.json and refuses a damaged one', () => {
    const value = index(base);
    expect(parseReleaseIndex(JSON.parse(JSON.stringify(value)))).toEqual(value);
    expect(code(() => parseReleaseIndex({ ...value, version: 'one' }))).toBe('release.previous.invalid');
    expect(code(() => parseReleaseIndex({ ...value, icons: [{ id: 'x' }] }))).toBe('release.previous.invalid');
  });

  it('writes a changelog section', () => {
    const diff = diffRelease(index(base), index([icon(10, 'house'), base[1]!, icon(40, 'star')], '1.0.0', 2));
    expect(changelogEntry('2.0.0', '2026-12-12', diff, false)).toBe([
      '## 2.0.0 (2026-12-12)', '', '### Removed (breaking)', '', '- trash', '', '### Renamed', '',
      '- home → house (breaking: old name no longer works)', '', '### Added', '', '- star', ''].join('\n'));
    expect(changelogEntry('0.1.0', '2026-12-12', diff, true)).toContain('First release.');
  });
});

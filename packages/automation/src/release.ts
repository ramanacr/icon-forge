import { canonicalJson, type IconV1, type ProjectV1 } from '@iconforge/project-model';

/**
 * Release bundles (ADR-034): a versioned folder of built icons plus `release.json` and `CHANGELOG.md`, ready for the owner to
 * publish wherever they publish (npm, a CDN, a release page). IconForge never publishes; it works out what changed since the
 * previous bundle and the smallest semantic version that says so honestly.
 */
export const RELEASE_INDEX_VERSION = '1' as const;
export const RELEASE_INDEX_FILE = 'release.json';
export const RELEASE_CHANGELOG_FILE = 'CHANGELOG.md';

export interface ReleaseIconV1 { id: string; name: string; aliases: string[]; sha256: string }
export interface ReleaseIndexV1 {
  releaseIndexVersion: typeof RELEASE_INDEX_VERSION;
  projectId: string;
  version: string;
  revision: number;
  projectSha256: string;
  profiles: string[];
  icons: ReleaseIconV1[];
}

export type ReleaseBump = 'major' | 'minor' | 'patch' | 'none';
export interface ReleaseDiff {
  added: string[];
  removed: string[];
  /** Renamed icons; `aliased` is true when the old name is kept as an alias, so code using it keeps working. */
  renamed: { from: string; to: string; aliased: boolean }[];
  changed: string[];
  bump: ReleaseBump;
}

export class ReleaseError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const SEMVER = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const SHA = /^[0-9a-f]{64}$/;
const RANK: Record<ReleaseBump, number> = { none: 0, patch: 1, minor: 2, major: 3 };

/** What an icon looks like to someone using the release: everything but its id and project bookkeeping. */
function iconContent(icon: IconV1): string {
  const { id: _id, provenanceIds: _provenance, ruleOverrides: _rules, ...content } = icon;
  return canonicalJson(content);
}

export function releaseIndex(project: ProjectV1, version: string, projectSha256: string, profiles: readonly string[],
  sha256: (text: string) => string): ReleaseIndexV1 {
  parseVersion(version);
  return {
    releaseIndexVersion: RELEASE_INDEX_VERSION, projectId: project.id, version, revision: project.revision, projectSha256,
    profiles: [...profiles],
    icons: project.icons.map(icon => ({ id: icon.id, name: icon.name, aliases: [...icon.aliases].sort(), sha256: sha256(iconContent(icon)) }))
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  };
}

export function parseVersion(version: string): [number, number, number] {
  const match = SEMVER.exec(version);
  if (!match) throw new ReleaseError('release.version.invalid', `Version ${version} is not a plain major.minor.patch version`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersions(a: string, b: string): number {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/** The bump a version change makes; before 1.0.0 a minor bump counts as major and a patch bump as minor, as semver allows. */
function bumpBetween(previous: string, next: string): ReleaseBump {
  const [a, b] = [parseVersion(previous), parseVersion(next)];
  if (b[0] !== a[0]) return 'major';
  if (a[0] === 0) return b[1] !== a[1] ? 'major' : b[2] !== a[2] ? 'minor' : 'none';
  return b[1] !== a[1] ? 'minor' : b[2] !== a[2] ? 'patch' : 'none';
}

export function nextVersion(previous: string | null, bump: ReleaseBump): string {
  if (previous === null) return '0.1.0';
  const [major, minor, patch] = parseVersion(previous);
  if (bump === 'none') return previous;
  if (major === 0) return bump === 'major' ? `0.${minor + 1}.0` : `0.${minor}.${patch + 1}`;
  return bump === 'major' ? `${major + 1}.0.0` : bump === 'minor' ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

export function diffRelease(previous: ReleaseIndexV1 | null, current: ReleaseIndexV1): ReleaseDiff {
  const before = new Map((previous?.icons ?? []).map(icon => [icon.id, icon]));
  const after = new Map(current.icons.map(icon => [icon.id, icon]));
  const diff: ReleaseDiff = { added: [], removed: [], renamed: [], changed: [], bump: 'none' };
  for (const icon of current.icons) {
    const old = before.get(icon.id);
    if (!old) { diff.added.push(icon.name); continue; }
    if (old.name !== icon.name) diff.renamed.push({ from: old.name, to: icon.name, aliased: icon.aliases.includes(old.name) });
    else if (old.sha256 !== icon.sha256) diff.changed.push(icon.name);
  }
  for (const icon of previous?.icons ?? []) if (!after.has(icon.id)) diff.removed.push(icon.name);
  const lostAlias = (previous?.icons ?? []).some(icon => {
    const now = after.get(icon.id);
    return now !== undefined && icon.aliases.some(alias => !now.aliases.includes(alias) && alias !== now.name);
  });
  diff.bump = diff.removed.length || lostAlias || diff.renamed.some(item => !item.aliased) ? 'major'
    : diff.added.length || diff.renamed.length ? 'minor'
      : diff.changed.length || (previous !== null && previous.projectSha256 !== current.projectSha256) ? 'patch' : 'none';
  return diff;
}

/** Check a chosen version against the previous release: it must be newer and bump at least as much as the changes need. */
export function checkVersion(previous: ReleaseIndexV1 | null, version: string, diff: ReleaseDiff): void {
  parseVersion(version);
  if (previous === null) return;
  if (compareVersions(version, previous.version) <= 0) {
    throw new ReleaseError('release.version.not-newer', `Version ${version} is not newer than the previous release ${previous.version}`);
  }
  if (RANK[bumpBetween(previous.version, version)] < RANK[diff.bump]) {
    throw new ReleaseError('release.version.too-small',
      `These changes need a ${diff.bump} release (at least ${nextVersion(previous.version, diff.bump)}); ${version} is too small`);
  }
}

export function parseReleaseIndex(value: unknown): ReleaseIndexV1 {
  const fail = (what: string): never => { throw new ReleaseError('release.previous.invalid', `The previous release.json is not valid: ${what}`); };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail('not an object');
  const root = value as Record<string, unknown>;
  if (root['releaseIndexVersion'] !== RELEASE_INDEX_VERSION) fail('releaseIndexVersion');
  if (typeof root['projectId'] !== 'string') fail('projectId');
  if (typeof root['version'] !== 'string' || !SEMVER.test(root['version'])) fail('version');
  if (!Number.isInteger(root['revision'])) fail('revision');
  if (typeof root['projectSha256'] !== 'string' || !SHA.test(root['projectSha256'])) fail('projectSha256');
  if (!Array.isArray(root['profiles']) || !root['profiles'].every(item => typeof item === 'string')) fail('profiles');
  if (!Array.isArray(root['icons'])) fail('icons');
  const icons = (root['icons'] as unknown[]).map((raw, index): ReleaseIconV1 => {
    const icon = raw as Record<string, unknown> | null;
    if (!icon || typeof icon['id'] !== 'string' || typeof icon['name'] !== 'string' || typeof icon['sha256'] !== 'string'
      || !SHA.test(icon['sha256']) || !Array.isArray(icon['aliases']) || !icon['aliases'].every(item => typeof item === 'string')) {
      return fail(`icons[${index}]`);
    }
    return { id: icon['id'], name: icon['name'], aliases: icon['aliases'] as string[], sha256: icon['sha256'] };
  });
  return { releaseIndexVersion: RELEASE_INDEX_VERSION, projectId: root['projectId'] as string, version: root['version'] as string,
    revision: root['revision'] as number, projectSha256: root['projectSha256'] as string, profiles: root['profiles'] as string[], icons };
}

/** One Markdown changelog section, newest release first in the file. */
export function changelogEntry(version: string, date: string, diff: ReleaseDiff, first: boolean): string {
  const lines = [`## ${version} (${date})`, ''];
  const list = (title: string, items: string[]) => { if (items.length) lines.push(`### ${title}`, '', ...items.map(item => `- ${item}`), ''); };
  if (first) lines.push('First release.', '');
  else {
    list('Removed (breaking)', diff.removed);
    list('Renamed', diff.renamed.map(item => `${item.from} → ${item.to}${item.aliased ? ' (old name kept as an alias)' : ' (breaking: old name no longer works)'}`));
    list('Added', diff.added);
    list('Changed', diff.changed);
    if (lines.length === 2) lines.push('No icon changes.', '');
  }
  return lines.join('\n');
}

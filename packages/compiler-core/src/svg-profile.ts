import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { assertProject, canonicalJson, type ProjectV1 } from '@iconforge/project-model';
import { serializeIconSvg } from '@iconforge/export-svg';
import { licenceArtifacts, motionArtifacts } from './licence.js';
import { assertSelfCheck, selfCheckIconSvg, type CompileDiagnostic } from './self-check.js';

export const SVG_COMPILER_VERSION = '0.2.0';
const encoder = new TextEncoder();

export interface BuildManifestV1 {
  format: 'iconforge-build';
  formatVersion: 1;
  projectContentSha256: string;
  compilerVersion: string;
  profile: { name: string; optionsSha256: string };
  artifacts: { path: string; sha256: string; bytes: number }[];
  /** Font builds only: name ↔ codepoint ↔ glyph map (CE font outputs). */
  glyphs?: { name: string; glyph: string; codepoint: number; ligature?: string }[];
  /**
   * Schema 1.1: the accessible name each interactive icon's host control should carry, by icon name in code-point order.
   * The exported graphics stay hidden. Absent when the project has no interactive icons, so older builds are unchanged.
   */
  controlLabels?: { icon: string; label: string }[];
}

/** `controlLabels` for a build manifest, or nothing when no icon is interactive. */
export function controlLabels(project: ProjectV1): Pick<BuildManifestV1, 'controlLabels'> {
  const rows = project.icons.flatMap(icon => icon.accessibility.kind === 'interactive' ? [{ icon: icon.name, label: icon.accessibility.label }] : [])
    .sort((a, b) => (a.icon < b.icon ? -1 : a.icon > b.icon ? 1 : 0));
  return rows.length ? { controlLabels: rows } : {};
}

export interface SvgProfileBuild {
  artifacts: Record<string, Uint8Array>;
  manifest: BuildManifestV1;
  manifestBytes: Uint8Array;
}

function hash(bytes: Uint8Array): string { return bytesToHex(sha256(bytes)); }

/** Manifest rows in code-point path order (COMPILER_EXPORTS determinism rules). */
export function describeArtifacts(artifacts: Record<string, Uint8Array>): BuildManifestV1['artifacts'] {
  return Object.keys(artifacts).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map(path => ({ path, sha256: hash(artifacts[path]!), bytes: artifacts[path]!.length }));
}

/** Artifacts with keys in the same code-point order as the manifest. */
export function sortArtifacts(artifacts: Record<string, Uint8Array>): Record<string, Uint8Array> {
  return Object.fromEntries(Object.keys(artifacts).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map(path => [path, artifacts[path]!]));
}

/** Pure compile query. All paths derive from validated unique icon slugs. */
export function compileSvgProfile(input: ProjectV1, profileName: string): SvgProfileBuild {
  const project = assertProject(input);
  const matching = project.exportProfiles.filter(candidate => candidate.name === profileName);
  if (matching.length > 1) throw new TypeError('compile.profile.ambiguous');
  const profile = matching[0];
  if (!profile) throw new TypeError('compile.profile.not-found');
  if (profile.target !== 'svg') throw new TypeError('compile.profile.unsupported');
  const artifacts: Record<string, Uint8Array> = {};
  const diagnostics: CompileDiagnostic[] = [];
  for (const icon of [...project.icons].sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) {
    const path = `${icon.name}.svg`;
    const svg = serializeIconSvg(project, icon, profile.options);
    diagnostics.push(...selfCheckIconSvg(project, icon, profile.options, svg, path));
    const bytes = encoder.encode(svg);
    artifacts[path] = bytes;
  }
  assertSelfCheck(diagnostics);
  Object.assign(artifacts, licenceArtifacts(project), motionArtifacts(project));
  const descriptors = describeArtifacts(artifacts);
  const manifest: BuildManifestV1 = {
    format: 'iconforge-build', formatVersion: 1,
    projectContentSha256: hash(encoder.encode(canonicalJson(project))),
    compilerVersion: SVG_COMPILER_VERSION,
    profile: { name: profile.name, optionsSha256: hash(encoder.encode(canonicalJson(profile.options))) },
    artifacts: descriptors,
    ...controlLabels(project),
  };
  return { artifacts: sortArtifacts(artifacts), manifest, manifestBytes: encoder.encode(canonicalJson(manifest)) };
}

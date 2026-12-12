import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { assertProject, canonicalJson, type ProjectV1 } from '@iconforge/project-model';
import { serializeIconSvg } from '@iconforge/export-svg';
import {
  FRAMEWORK_GENERATOR_VERSION, generateFrameworkPackages, type FrameworkIconInput, type FrameworkPackageOptions,
} from '@iconforge/export-framework';
import { licenceArtifacts, motionArtifacts } from './licence.js';
import { assertSelfCheck, selfCheckIconSvg, type CompileDiagnostic } from './self-check.js';
import { SVG_COMPILER_VERSION, describeArtifacts, sortArtifacts, controlLabels, type BuildManifestV1, type SvgProfileBuild } from './svg-profile.js';

const encoder = new TextEncoder();
const hash = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));
const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export type { FrameworkPackageOptions } from '@iconforge/export-framework';
export { FRAMEWORKS, type Framework } from '@iconforge/export-framework';

/**
 * Framework packages from an SVG profile (COMPILER_EXPORTS "Framework packages"): each icon and variant is compiled
 * with the profile's precision and token paint written as `currentColor` (explicit colours stay), self-checked like any SVG artifact, then handed to the
 * generators as text. The options are per build and are not stored in the project; they are hashed into the manifest.
 */
export function compileFrameworkPackages(input: ProjectV1, svgProfileName: string, options: FrameworkPackageOptions): SvgProfileBuild {
  const project = assertProject(input);
  const matching = project.exportProfiles.filter(candidate => candidate.name === svgProfileName);
  if (matching.length > 1) throw new TypeError('compile.profile.ambiguous');
  const profile = matching[0];
  if (!profile) throw new TypeError('compile.profile.not-found');
  if (profile.target !== 'svg') throw new TypeError('compile.profile.unsupported');
  const svgOptions = { precision: profile.options.precision, sizeAttrs: false, paintMode: 'currentColor', metadata: false } as const;
  const inputs: FrameworkIconInput[] = [];
  const diagnostics: CompileDiagnostic[] = [];
  for (const icon of [...project.icons].sort(byName)) {
    const add = (name: string, variantId?: string): void => {
      const options = variantId ? { ...svgOptions, variantId } : svgOptions;
      const svg = serializeIconSvg(project, icon, options);
      diagnostics.push(...selfCheckIconSvg(project, icon, options, svg, name));
      inputs.push({ name, svg, accessibility: icon.accessibility });
    };
    add(icon.name);
    for (const variant of [...icon.variants].sort(byName)) add(`${icon.name}-${variant.name}`, variant.id);
  }
  assertSelfCheck(diagnostics);
  const shared = Object.fromEntries(Object.entries({ ...licenceArtifacts(project), ...motionArtifacts(project) }));
  const files = generateFrameworkPackages(inputs, options, shared);
  const artifacts: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) artifacts[path] = typeof content === 'string' ? encoder.encode(content) : content;
  const optionsHashed = { svgProfile: profile.name, svgOptions: profile.options, ...options, frameworks: [...options.frameworks].sort() };
  const manifest: BuildManifestV1 = {
    format: 'iconforge-build', formatVersion: 1,
    projectContentSha256: hash(encoder.encode(canonicalJson(project))),
    compilerVersion: `${SVG_COMPILER_VERSION}+framework-${FRAMEWORK_GENERATOR_VERSION}`,
    profile: { name: profile.name, optionsSha256: hash(encoder.encode(canonicalJson(optionsHashed))) },
    artifacts: describeArtifacts(artifacts),
    ...controlLabels(project),
  };
  return { artifacts: sortArtifacts(artifacts), manifest, manifestBytes: encoder.encode(canonicalJson(manifest)) };
}

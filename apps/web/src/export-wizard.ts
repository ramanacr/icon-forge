import { analyseLicences, compileSpriteProfile, compileSvgProfile, CompileSelfCheckError, type LicenceImpact } from '@iconforge/compiler-core';
import { canonicalJson, type ExportProfileV1, type ProjectV1 } from '@iconforge/project-model';

/** Export wizard model (UX_FLOWS step 8; WIREFRAMES "Export dialog"). Pure: the UI renders what this returns. */
export type ExportTarget = 'svg' | 'sprite' | 'png' | 'ico' | 'font' | 'project';

export interface ExportTargetCard { target: ExportTarget; label: string; blurb: string; unavailable?: string }

export const EXPORT_TARGETS: readonly ExportTargetCard[] = [
  { target: 'svg', label: 'SVG files', blurb: 'One clean SVG per icon in a ZIP.' },
  { target: 'sprite', label: 'SVG sprite', blurb: 'One sprite sheet with a usage page.' },
  { target: 'project', label: 'Project file', blurb: 'The whole editable project as an .iconproj file.' },
  { target: 'png', label: 'PNG images', blurb: 'Bitmaps at chosen sizes.', unavailable: 'PNG export arrives with the raster compiler (Phase 5).' },
  { target: 'ico', label: 'ICO', blurb: 'Windows icon files.', unavailable: 'ICO export arrives with the raster compiler (Phase 5).' },
  { target: 'font', label: 'Icon font', blurb: 'OTF and WOFF2 fonts with CSS.', unavailable: 'Font export arrives with Font Lab (Phase 7).' },
];

export interface ExportAdvanced { precision: 0 | 1 | 2 | 3; idPrefix: string }
export const DEFAULT_ADVANCED: ExportAdvanced = { precision: 3, idPrefix: 'if-' };

export interface ExportPlan {
  target: ExportTarget;
  filename: string;
  files: { path: string; bytes: number }[];
  totalBytes: number;
  /** `exact` for compiled targets; `upper-bound` for the project file, which is compressed on save. */
  sizeKind: 'exact' | 'upper-bound';
  warnings: string[];
  licence: LicenceImpact;
  /** Present when the compiler refused to build; nothing can be downloaded. */
  error: string | null;
  artifacts: Record<string, Uint8Array> | null;
  manifestBytes: Uint8Array | null;
}

const safeName = (name: string): string => name.replace(/[^A-Za-z0-9 _.-]/g, '_').slice(0, 110) || 'project';

function profileFor(project: ProjectV1, target: 'svg' | 'sprite', advanced: ExportAdvanced): ExportProfileV1 {
  const existing = project.exportProfiles.find(profile => profile.target === target);
  const id = existing?.id ?? project.id;
  return target === 'svg'
    ? { id, name: 'wizard', target, options: { precision: advanced.precision, sizeAttrs: true, paintMode: 'currentColor', metadata: false } }
    : { id, name: 'wizard', target, options: { idPrefix: advanced.idPrefix, precision: advanced.precision } };
}

function licenceWarnings(impact: LicenceImpact): string[] {
  const warnings: string[] = [];
  if (impact.unknownIcons.length) {
    warnings.push(`Licence unknown for ${impact.unknownIcons.length} ${impact.unknownIcons.length === 1 ? 'icon' : 'icons'} (${
      impact.unknownIcons.slice(0, 5).join(', ')}${impact.unknownIcons.length > 5 ? ', …' : ''}). Confirm the licence before sharing.`);
  }
  return warnings;
}

export function licenceImpactSummary(impact: LicenceImpact): string {
  if (!impact.entries.length) return 'No third-party licences recorded. LICENSES.txt and ATTRIBUTIONS.md are still included.';
  const parts = impact.byLicence.map(([licence, icons]) => `${licence}: ${icons.length}`);
  const attribution = impact.attributionRequired.length
    ? ` ${impact.attributionRequired.length} ${impact.attributionRequired.length === 1 ? 'icon needs' : 'icons need'} attribution; it is written to ATTRIBUTIONS.md.`
    : '';
  return `${parts.join(', ')}.${attribution}`;
}

export function planExport(project: ProjectV1, target: ExportTarget, advanced: ExportAdvanced = DEFAULT_ADVANCED,
  attachmentBytes = 0): ExportPlan {
  const licence = analyseLicences(project);
  const base = { target, licence, artifacts: null, manifestBytes: null, error: null, sizeKind: 'exact' as const };
  const card = EXPORT_TARGETS.find(item => item.target === target);
  if (!card || card.unavailable) {
    return { ...base, filename: '', files: [], totalBytes: 0, warnings: [], error: card?.unavailable ?? 'Unknown export target.' };
  }
  const warnings = licenceWarnings(licence);
  if (!project.icons.length) {
    return { ...base, filename: '', files: [], totalBytes: 0, warnings, error: 'Add at least one icon before exporting.' };
  }
  if (target === 'project') {
    const bytes = new TextEncoder().encode(canonicalJson(project)).length + attachmentBytes;
    const filename = `${safeName(project.name)}.iconproj`;
    return { ...base, filename, files: [{ path: filename, bytes }], totalBytes: bytes, sizeKind: 'upper-bound', warnings };
  }
  if (target !== 'svg' && target !== 'sprite') {
    return { ...base, filename: '', files: [], totalBytes: 0, warnings, error: 'Unknown export target.' };
  }
  try {
    const profile = profileFor(project, target, advanced);
    const scoped: ProjectV1 = { ...project, exportProfiles: [profile] };
    const build = target === 'svg' ? compileSvgProfile(scoped, 'wizard') : compileSpriteProfile(scoped, 'wizard');
    const files = [...Object.entries(build.artifacts).map(([path, bytes]) => ({ path, bytes: bytes.length })),
      { path: 'manifest.json', bytes: build.manifestBytes.length }].sort((a, b) => (a.path < b.path ? -1 : 1));
    return { ...base, filename: `${safeName(project.name)}-${target === 'svg' ? 'svg' : 'sprite'}.zip`, files,
      totalBytes: files.reduce((sum, file) => sum + file.bytes, 0), warnings,
      artifacts: build.artifacts, manifestBytes: build.manifestBytes };
  } catch (error) {
    const message = error instanceof CompileSelfCheckError
      ? `The export check failed for ${error.diagnostics.map(item => item.path).join(', ')}. Nothing was packaged.`
      : error instanceof Error ? error.message : String(error);
    return { ...base, filename: '', files: [], totalBytes: 0, warnings, error: message };
  }
}

export function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;
}

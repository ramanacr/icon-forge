import { analyseLicences, compileProfile, packageBuild, type LicenceImpact, type ProfileBuild } from '@iconforge/compiler-core';
import { canonicalJson, type ExportProfileV1, type ProjectV1 } from '@iconforge/project-model';

/** Export wizard model (UX_FLOWS step 8; WIREFRAMES "Export dialog"). Pure: the UI renders what this returns. */
export type ExportTarget = 'svg' | 'sprite' | 'png' | 'ico' | 'font' | 'project';

export interface ExportTargetCard { target: ExportTarget; label: string; blurb: string; unavailable?: string }

export const EXPORT_TARGETS: readonly ExportTargetCard[] = [
  { target: 'svg', label: 'SVG files', blurb: 'One clean SVG per icon in a ZIP.' },
  { target: 'sprite', label: 'SVG sprite', blurb: 'One sprite sheet with a usage page.' },
  { target: 'project', label: 'Project file', blurb: 'The whole editable project as an .iconproj file.' },
  { target: 'png', label: 'PNG images', blurb: 'Transparent bitmaps at chosen sizes.' },
  { target: 'ico', label: 'ICO', blurb: 'Windows icon files with several sizes each.' },
  { target: 'font', label: 'Icon font', blurb: 'OTF and WOFF2 fonts with CSS.', unavailable: 'Font export arrives with Font Lab (Phase 7).' },
];

export interface ExportAdvanced {
  precision: 0 | 1 | 2 | 3; idPrefix: string;
  pngSizes: number[]; icoSizes: number[]; theme: 'light' | 'dark';
  /** Percent of the output width left empty on every side of a PNG. */
  padding: number;
}
export const PNG_SIZE_CHOICES: readonly number[] = [16, 24, 32, 48, 64, 96, 128, 192, 256, 512];
export const ICO_SIZE_CHOICES: readonly number[] = [16, 24, 32, 48, 64, 128, 256];
export const DEFAULT_ADVANCED: ExportAdvanced = { precision: 3, idPrefix: 'if-', pngSizes: [16, 32, 48, 64, 128, 256],
  icoSizes: [16, 32, 48, 256], theme: 'light', padding: 0 };
export const RASTER_UNAVAILABLE_REASON = 'The raster engine could not be loaded, so PNG and ICO export are turned off. Editing and the other exports still work.';

/** Cards for the dialog; PNG and ICO are disabled with a reason once the raster engine has failed to load. */
export function exportCards(rasterFailure: boolean): ExportTargetCard[] {
  return EXPORT_TARGETS.map(card => rasterFailure && (card.target === 'png' || card.target === 'ico')
    ? { ...card, unavailable: RASTER_UNAVAILABLE_REASON } : card);
}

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
  /** The deterministic ZIP, ready to download; null unless the whole compile and verification succeeded. */
  archive: Uint8Array | null;
  /** True when the failure is the raster engine itself (WASM missing or failed), not the project. */
  rasterUnavailable?: boolean;
}

/** A finished compiler run as the plan needs it (worker reply or in-process build). */
export interface CompiledExport { artifacts: Record<string, Uint8Array>; manifestBytes: Uint8Array; archive: Uint8Array }
export class ExportCompileError extends Error {
  constructor(message: string, readonly paths: readonly string[] = []) { super(message); this.name = 'ExportCompileError'; }
}

const safeName = (name: string): string => name.replace(/[^A-Za-z0-9 _.-]/g, '_').slice(0, 110) || 'project';

type CompiledTarget = 'svg' | 'sprite' | 'png' | 'ico';

function profileFor(project: ProjectV1, target: CompiledTarget, advanced: ExportAdvanced): ExportProfileV1 {
  // Fixed ids keep wizard builds deterministic when the project has no profile of this target.
  const id = project.exportProfiles.find(profile => profile.target === target)?.id
    ?? `0198e09b-a810-7000-8000-00000000e00${['svg', 'sprite', 'png', 'ico'].indexOf(target)}`;
  if (target === 'svg') return { id, name: 'wizard', target, options: { precision: advanced.precision, sizeAttrs: true, paintMode: 'currentColor', metadata: false } };
  if (target === 'sprite') return { id, name: 'wizard', target, options: { idPrefix: advanced.idPrefix, precision: advanced.precision } };
  if (target === 'png') return { id, name: 'wizard', target, options: { sizes: [...advanced.pngSizes], theme: advanced.theme, padding: advanced.padding } };
  return { id, name: 'wizard', target, options: { sizes: [...advanced.icoSizes] as never, theme: advanced.theme } };
}

/** The project with exactly the wizard profile, which is what the compiler worker receives. */
export function scopeForExport(project: ProjectV1, target: CompiledTarget, advanced: ExportAdvanced): ProjectV1 {
  return { ...project, exportProfiles: [profileFor(project, target, advanced)] };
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

const failure = (base: Omit<ExportPlan, 'filename' | 'files' | 'totalBytes' | 'warnings' | 'error'>, warnings: string[], error: string,
  extra: Partial<ExportPlan> = {}): ExportPlan => ({ ...base, filename: '', files: [], totalBytes: 0, warnings, error, ...extra });

const isCompiled = (target: ExportTarget): target is CompiledTarget => target === 'svg' || target === 'sprite' || target === 'png' || target === 'ico';

function diagnosticPaths(error: unknown): string[] {
  const diagnostics = (error as { diagnostics?: { path: string }[] } | null)?.diagnostics;
  return Array.isArray(diagnostics) ? diagnostics.map(item => item.path) : [];
}

function describeFailure(error: unknown): { message: string; rasterUnavailable: boolean } {
  const raw = error instanceof Error ? error.message : String(error);
  if (/^(png|ico)\.sizes\.invalid/.test(raw)) return { message: 'Choose at least one size.', rasterUnavailable: false };
  if (/^png\.padding\.invalid/.test(raw)) return { message: 'Padding must be between 0 and 40 percent.', rasterUnavailable: false };
  if (raw.includes('raster.wasm-unavailable')) return { message: RASTER_UNAVAILABLE_REASON, rasterUnavailable: true };
  const paths = error instanceof ExportCompileError ? error.paths : diagnosticPaths(error);
  if (paths.length) {
    return { message: `The export check failed for ${paths.join(', ')}. Nothing was packaged.`, rasterUnavailable: false };
  }
  return { message: raw, rasterUnavailable: false };
}

export function planFromBuild(project: ProjectV1, target: CompiledTarget, build: CompiledExport, warnings: string[], licence: LicenceImpact): ExportPlan {
  const files = [...Object.entries(build.artifacts).map(([path, bytes]) => ({ path, bytes: bytes.length })),
    { path: 'manifest.json', bytes: build.manifestBytes.length }].sort((a, b) => (a.path < b.path ? -1 : 1));
  return { target, licence, error: null, sizeKind: 'exact', filename: `${safeName(project.name)}-${target}.zip`, files,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0), warnings,
    artifacts: build.artifacts, manifestBytes: build.manifestBytes, archive: build.archive };
}

type Prepared = { done: ExportPlan } | { scoped: ProjectV1; target: CompiledTarget; warnings: string[]; base: PlanBase; licence: LicenceImpact };
type PlanBase = Omit<ExportPlan, 'filename' | 'files' | 'totalBytes' | 'warnings' | 'error'>;

function prepare(project: ProjectV1, target: ExportTarget, advanced: ExportAdvanced, attachmentBytes: number): Prepared {
  const licence = analyseLicences(project);
  const base: PlanBase = { target, licence, artifacts: null, manifestBytes: null, archive: null, sizeKind: 'exact' };
  const card = EXPORT_TARGETS.find(item => item.target === target);
  if (!card || card.unavailable) return { done: failure(base, [], card?.unavailable ?? 'Unknown export target.') };
  const warnings = licenceWarnings(licence);
  if (!project.icons.length) return { done: failure(base, warnings, 'Add at least one icon before exporting.') };
  if (target === 'project') {
    const bytes = new TextEncoder().encode(canonicalJson(project)).length + attachmentBytes;
    const filename = `${safeName(project.name)}.iconproj`;
    return { done: { ...base, error: null, filename, files: [{ path: filename, bytes }], totalBytes: bytes, sizeKind: 'upper-bound', warnings } };
  }
  if (!isCompiled(target)) return { done: failure(base, warnings, 'Unknown export target.') };
  return { scoped: scopeForExport(project, target, advanced), target, warnings, base, licence };
}

function settled(project: ProjectV1, prepared: Exclude<Prepared, { done: ExportPlan }>, build: CompiledExport): ExportPlan {
  return planFromBuild(project, prepared.target, build, prepared.warnings, prepared.licence);
}

function failed(prepared: Exclude<Prepared, { done: ExportPlan }>, error: unknown): ExportPlan {
  const { message, rasterUnavailable } = describeFailure(error);
  return failure(prepared.base, prepared.warnings, message, rasterUnavailable ? { rasterUnavailable } : {});
}

/**
 * Plan an export through `compile` (the compiler worker in the app). A thrown error becomes the plan's error and
 * nothing is offered for download, so a failed stage never leaves a partial package.
 */
export async function planExportWith(project: ProjectV1, target: ExportTarget, advanced: ExportAdvanced, attachmentBytes: number,
  compile: (scoped: ProjectV1, profileName: string) => Promise<CompiledExport>): Promise<ExportPlan> {
  const prepared = prepare(project, target, advanced, attachmentBytes);
  if ('done' in prepared) return prepared.done;
  try { return settled(project, prepared, await compile(prepared.scoped, 'wizard')); }
  catch (error) { return failed(prepared, error); }
}

/** Synchronous in-process variant for vector targets (tests and tools); raster targets need the worker. */
export function planExport(project: ProjectV1, target: ExportTarget, advanced: ExportAdvanced = DEFAULT_ADVANCED,
  attachmentBytes = 0): ExportPlan {
  const prepared = prepare(project, target, advanced, attachmentBytes);
  if ('done' in prepared) return prepared.done;
  try {
    if (prepared.target === 'png' || prepared.target === 'ico') throw new ExportCompileError('raster.wasm-unavailable: use the compiler worker');
    const build: ProfileBuild = compileProfile(prepared.scoped, 'wizard');
    return settled(project, prepared, { artifacts: build.artifacts, manifestBytes: build.manifestBytes, archive: packageBuild(build) });
  } catch (error) { return failed(prepared, error); }
}

export function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;
}

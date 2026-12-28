import { analyseLicences, compileFrameworkPackages, compileProfile, packageBuild, type FrameworkPackageOptions, type LicenceImpact, type ProfileBuild } from '@iconforge/compiler-core';
import { canonicalJson, type ExportProfileV1, type ProjectV1 } from '@iconforge/project-model';

/** Export wizard model (UX_FLOWS step 8; WIREFRAMES "Export dialog"). Pure: the UI renders what this returns. */
import { fontExportWarnings, fontOptionsOf, fontProfileFor } from './font-lab-model.js';
import { isEmptyIcon } from './icon-actions.js';
import { DEFAULT_ADVANCED, EXPORT_TARGETS, RASTER_UNAVAILABLE_REASON, defaultPackageName, type ExportAdvanced, type ExportTarget } from './export-cards.js';
export * from './export-cards.js';

export interface ExportPlan {
  target: ExportTarget;
  filename: string;
  files: { path: string; bytes: number }[];
  totalBytes: number;
  /** `exact` for compiled targets; `upper-bound` for the project file, which is compressed on save. */
  sizeKind: 'exact' | 'upper-bound';
  warnings: string[];
  /** Icons with no shapes: left out of a compiled export unless `includeEmpty` (ADR-037). */
  emptyIcons?: number;
  licence: LicenceImpact;
  /** Present when the compiler refused to build; nothing can be downloaded. */
  error: string | null;
  artifacts: Record<string, Uint8Array> | null;
  manifestBytes: Uint8Array | null;
  /** The deterministic ZIP, ready to download; null unless the whole compile and verification succeeded. */
  archive: Uint8Array | null;
  /** True when the failure is the raster engine itself (WASM missing or failed), not the project. */
  rasterUnavailable?: boolean;
  /** Font target: codepoints the build auto-assigned to icons without one; the app persists them before download (WU-32). */
  assignedCodepoints?: Record<string, number>;
}

/** A finished compiler run as the plan needs it (worker reply or in-process build). */
export interface CompiledExport {
  artifacts: Record<string, Uint8Array>; manifestBytes: Uint8Array; archive: Uint8Array;
  font?: { assignedCodepoints: Record<string, number> };
}
export class ExportCompileError extends Error {
  constructor(message: string, readonly paths: readonly string[] = [], readonly details: readonly string[] = []) { super(message); this.name = 'ExportCompileError'; }
}

const safeName = (name: string): string => name.replace(/[^A-Za-z0-9 _.-]/g, '_').slice(0, 110) || 'project';

type CompiledTarget = 'svg' | 'sprite' | 'png' | 'ico' | 'font' | 'framework';

/** The per-build options of the Framework packages target (not stored in the project). */
export function frameworkOptionsFor(project: ProjectV1, advanced: ExportAdvanced): FrameworkPackageOptions {
  return { frameworks: [...advanced.frameworks], packageName: advanced.packageName.trim() || defaultPackageName(project.name),
    version: advanced.packageVersion.trim(), elementPrefix: advanced.elementPrefix.trim() };
}

function profileFor(project: ProjectV1, target: CompiledTarget, advanced: ExportAdvanced): ExportProfileV1 {
  // Fixed ids keep wizard builds deterministic when the project has no profile of this target.
  if (target === 'font') return { ...fontProfileFor(project, fontOptionsOf(project)), name: 'wizard' };
  const id = project.exportProfiles.find(profile => profile.target === target)?.id
    ?? `0198e09b-a810-7000-8000-00000000e00${['svg', 'sprite', 'png', 'ico'].indexOf(target)}`;
  // Framework packages compile from an SVG profile; the wizard's own one carries the chosen precision.
  if (target === 'framework') {
    return { id: project.exportProfiles.find(profile => profile.target === 'svg')?.id ?? '0198e09b-a810-7000-8000-00000000e005', name: 'wizard', target: 'svg',
      options: { precision: advanced.precision, sizeAttrs: false, paintMode: 'currentColor', metadata: false } };
  }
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


const failure = (base: Omit<ExportPlan, 'filename' | 'files' | 'totalBytes' | 'warnings' | 'error'>, warnings: string[], error: string,
  extra: Partial<ExportPlan> = {}): ExportPlan => ({ ...base, filename: '', files: [], totalBytes: 0, warnings, error, ...extra });

const isCompiled = (target: ExportTarget): target is CompiledTarget => target === 'svg' || target === 'sprite' || target === 'png' || target === 'ico' || target === 'font' || target === 'framework';

function diagnosticPaths(error: unknown): string[] {
  const diagnostics = (error as { diagnostics?: { path: string }[] } | null)?.diagnostics;
  return Array.isArray(diagnostics) ? diagnostics.map(item => item.path) : [];
}

const FRAMEWORK_MESSAGES: Record<string, string> = {
  'framework.options-invalid': 'Choose at least one framework.',
  'framework.package-name-invalid': 'The package name must be a lower-case npm name, such as acme-icons or @acme/icons.',
  'framework.version-invalid': 'The version must look like 1.2.3.',
  'framework.prefix-invalid': 'The element prefix must start with a letter and use only lower-case letters and digits.',
  'framework.name-collision': 'Two icons turn into the same component name. Rename one of them.',
};

function describeFailure(error: unknown): { message: string; rasterUnavailable: boolean } {
  const raw = error instanceof Error ? error.message : String(error);
  if (/^(png|ico)\.sizes\.invalid/.test(raw)) return { message: 'Choose at least one size.', rasterUnavailable: false };
  if (/^png\.padding\.invalid/.test(raw)) return { message: 'Padding must be between 0 and 40 percent.', rasterUnavailable: false };
  const framework = FRAMEWORK_MESSAGES[raw.split(':')[0]!];
  if (framework) return { message: framework, rasterUnavailable: false };
  if (raw.includes('raster.wasm-unavailable')) return { message: RASTER_UNAVAILABLE_REASON, rasterUnavailable: true };
  const paths = error instanceof ExportCompileError ? error.paths : diagnosticPaths(error);
  if (error instanceof ExportCompileError && error.details.length) {
    return { message: `The font could not be built: ${error.details.slice(0, 3).join('; ')}${error.details.length > 3 ? `; and ${error.details.length - 3} more` : ''}. Nothing was packaged.`,
      rasterUnavailable: false };
  }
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
    artifacts: build.artifacts, manifestBytes: build.manifestBytes, archive: build.archive,
    ...(build.font && Object.keys(build.font.assignedCodepoints).length ? { assignedCodepoints: build.font.assignedCodepoints } : {}) };
}

type Prepared = { done: ExportPlan } | { scoped: ProjectV1; target: CompiledTarget; warnings: string[]; base: PlanBase; licence: LicenceImpact;
  framework?: FrameworkPackageOptions };
type PlanBase = Omit<ExportPlan, 'filename' | 'files' | 'totalBytes' | 'warnings' | 'error'>;

function prepare(input: ProjectV1, target: ExportTarget, advanced: ExportAdvanced, attachmentBytes: number): Prepared {
  // The project file is the whole project; every other target is a build, which skips empty icons unless asked.
  const emptyIcons = target === 'project' ? 0 : input.icons.filter(isEmptyIcon).length;
  const project = emptyIcons && !advanced.includeEmpty ? { ...input, icons: input.icons.filter(icon => !isEmptyIcon(icon)) } : input;
  const licence = analyseLicences(project);
  const base: PlanBase = { target, licence, ...(emptyIcons ? { emptyIcons } : {}), artifacts: null, manifestBytes: null, archive: null, sizeKind: 'exact' };
  const card = EXPORT_TARGETS.find(item => item.target === target);
  if (!card || card.unavailable) return { done: failure(base, [], card?.unavailable ?? 'Unknown export target.') };
  const warnings = [...licenceWarnings(licence), ...(target === 'font' ? fontExportWarnings(project) : [])];
  if (!project.icons.length) {
    return { done: failure(base, warnings, emptyIcons ? 'Every icon is empty. Draw something, or include empty icons.' : 'Add at least one icon before exporting.') };
  }
  if (target === 'project') {
    const bytes = new TextEncoder().encode(canonicalJson(project)).length + attachmentBytes;
    const filename = `${safeName(project.name)}.iconproj`;
    return { done: { ...base, error: null, filename, files: [{ path: filename, bytes }], totalBytes: bytes, sizeKind: 'upper-bound', warnings } };
  }
  if (!isCompiled(target)) return { done: failure(base, warnings, 'Unknown export target.') };
  return { scoped: scopeForExport(project, target, advanced), target, warnings, base, licence,
    ...(target === 'framework' ? { framework: frameworkOptionsFor(project, advanced) } : {}) };
}

function settled(project: ProjectV1, prepared: Exclude<Prepared, { done: ExportPlan }>, build: CompiledExport): ExportPlan {
  const plan = planFromBuild(project, prepared.target, build, prepared.warnings, prepared.licence);
  return prepared.base.emptyIcons ? { ...plan, emptyIcons: prepared.base.emptyIcons } : plan;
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
  compile: (scoped: ProjectV1, profileName: string, framework?: FrameworkPackageOptions) => Promise<CompiledExport>): Promise<ExportPlan> {
  const prepared = prepare(project, target, advanced, attachmentBytes);
  if ('done' in prepared) return prepared.done;
  try { return settled(project, prepared, await (prepared.framework ? compile(prepared.scoped, 'wizard', prepared.framework) : compile(prepared.scoped, 'wizard'))); }
  catch (error) { return failed(prepared, error); }
}

/** Synchronous in-process variant for vector targets (tests and tools); raster targets need the worker. */
export function planExport(project: ProjectV1, target: ExportTarget, advanced: ExportAdvanced = DEFAULT_ADVANCED,
  attachmentBytes = 0): ExportPlan {
  const prepared = prepare(project, target, advanced, attachmentBytes);
  if ('done' in prepared) return prepared.done;
  try {
    if (prepared.target === 'font') throw new ExportCompileError('font.compiler-async: use the compiler worker');
    if (prepared.target === 'png' || prepared.target === 'ico') throw new ExportCompileError('raster.wasm-unavailable: use the compiler worker');
    const build: ProfileBuild = prepared.framework ? compileFrameworkPackages(prepared.scoped, 'wizard', prepared.framework) : compileProfile(prepared.scoped, 'wizard');
    return settled(project, prepared, { artifacts: build.artifacts, manifestBytes: build.manifestBytes, archive: packageBuild(build) });
  } catch (error) { return failed(prepared, error); }
}


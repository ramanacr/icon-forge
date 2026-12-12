import {
  compileFrameworkPackages, compileProfile, FRAMEWORKS, profileTarget, RASTER_TARGETS, type Framework, type ProfileBuild,
} from '@iconforge/compiler-core';
import { compileFontProfile } from '@iconforge/compiler-core/font';
import { createResvgRasterizer } from '@iconforge/export-raster';
import { WasmOutlineEngine } from '@iconforge/outline';
import type { CompileRunResultV1 } from '@iconforge/application/queries';
import type { FrameworkPackageRequest } from '@iconforge/automation';
import type { ProjectV1 } from '@iconforge/project-model';
import { loadResvgWasm } from './resvg-wasm.js';
import { loadFontWasm } from './font-wasm.js';
import { sha256Hex } from './fs-util.js';
import { classify, CliError } from './errors.js';

/** Every compile target, with the pinned WASM modules loaded only for the targets that need them. */
export async function buildProfile(project: ProjectV1, profileName: string): Promise<ProfileBuild> {
  const target = profileTarget(project, profileName);
  if (target === 'font') {
    const wasm = await loadFontWasm();
    return compileFontProfile(project, profileName, { outline: await WasmOutlineEngine.create(wasm.outline), woff2Wasm: wasm.woff2 });
  }
  const rasterizer = target && (RASTER_TARGETS as readonly string[]).includes(target)
    ? await createResvgRasterizer(await loadResvgWasm()) : undefined;
  return compileProfile(project, profileName, rasterizer);
}

/** Options for `compile --framework`: generated React/Vue/Angular/Web Component packages from an SVG profile. */
export interface FrameworkFlags { frameworks: string; packageName?: string | undefined; version?: string | undefined; elementPrefix?: string | undefined }

export function buildFrameworkFiles(project: ProjectV1, profileName: string, flags: FrameworkFlags): ProfileBuild {
  const frameworks = flags.frameworks.split(',').map(item => item.trim()).filter(Boolean);
  const unknown = frameworks.filter(item => !(FRAMEWORKS as readonly string[]).includes(item));
  if (!frameworks.length || unknown.length) {
    throw new CliError('cli.argument.invalid', 2, `--framework takes a comma-separated list of ${FRAMEWORKS.join(', ')}`);
  }
  if (!flags.packageName) throw new CliError('cli.argument.required', 2, 'Missing --package-name (needed with --framework)');
  return compileFrameworkPackages(project, profileName, {
    frameworks: frameworks as Framework[], packageName: flags.packageName, version: flags.version ?? '0.1.0', elementPrefix: flags.elementPrefix ?? 'if',
  });
}

export function buildFiles(build: ProfileBuild): Record<string, Uint8Array> {
  return { ...build.artifacts, 'manifest.json': build.manifestBytes };
}

const MEDIA_TYPES: Record<string, string> = { json: 'application/json', svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon',
  css: 'text/css', html: 'text/html', txt: 'text/plain', md: 'text/markdown', woff2: 'font/woff2', otf: 'font/otf', ttf: 'font/ttf' };

/** Query-shaped compile result (`compile.run`) for every target, used by the automation host. */
export async function compileResult(project: ProjectV1, profileName: string, framework?: FrameworkPackageRequest): Promise<CompileRunResultV1> {
  try {
    const files = buildFiles(framework ? compileFrameworkPackages(project, profileName, framework) : await buildProfile(project, profileName));
    const artifacts = Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, bytes]) => ({
      path, bytes: bytes.length, sha256: sha256Hex(bytes), mediaType: MEDIA_TYPES[path.split('.').pop()!] ?? 'application/octet-stream' }));
    return { status: 'compiled', revision: project.revision, artifacts, files, diagnostics: [] };
  } catch (error) {
    const { code, message } = classify(error);
    return { status: 'rejected', revision: project.revision, artifacts: [], files: {},
      diagnostics: [{ severity: 'error', code: error instanceof TypeError ? (message.split(':')[0]!.includes('.') ? message.split(':')[0]!.trim() : 'compile.failed') : code, message }] };
  }
}

import { zipSync, type Zippable } from 'fflate';
import type { ProjectV1 } from '@iconforge/project-model';
import { compileSpriteProfile } from './sprite-profile.js';
import { compileSvgProfile, type SvgProfileBuild } from './svg-profile.js';
import { compileIcoProfile, compilePngProfile, type RasterizerPort } from './raster-profile.js';

export type ProfileBuild = SvgProfileBuild;
export const RASTER_TARGETS = ['png', 'ico'] as const;

export function profileTarget(project: ProjectV1, profileName: string): ProjectV1['exportProfiles'][number]['target'] | undefined {
  return project.exportProfiles.find(profile => profile.name === profileName)?.target;
}

/**
 * Single entry point for every compile target (COMPILER_EXPORTS pipeline). Raster targets need a rasterizer;
 * without one they fail with `raster.wasm-unavailable` and nothing else is affected.
 */
export function compileProfile(project: ProjectV1, profileName: string, rasterizer?: RasterizerPort): ProfileBuild {
  const target = profileTarget(project, profileName);
  // Font builds are async (WASM instantiation) and live in the lazy `@iconforge/compiler-core/font` entry point.
  if (target === 'font') throw new TypeError('font.compiler-async: use compileFontProfile');
  if (target === 'sprite') return compileSpriteProfile(project, profileName);
  if (target === 'png' || target === 'ico') {
    if (!rasterizer) throw new TypeError('raster.wasm-unavailable: no rasterizer');
    return target === 'png' ? compilePngProfile(project, profileName, rasterizer) : compileIcoProfile(project, profileName, rasterizer);
  }
  return compileSvgProfile(project, profileName);
}

/**
 * Deterministic package (S-09): entries in code-point path order, fixed DOS time 1980-01-01, level 9, no extra
 * fields. A path outside the safe set, or a clash with `manifest.json`, aborts the package.
 */
export function packageBuild(build: ProfileBuild): Uint8Array {
  if ('manifest.json' in build.artifacts) throw new TypeError('build-archive.path');
  const all: Record<string, Uint8Array> = { ...build.artifacts, 'manifest.json': build.manifestBytes };
  const files: Zippable = {};
  for (const path of Object.keys(all).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(path)
      || path.split('/').some(part => part === '.' || part === '..' || !part)) throw new TypeError('build-archive.path');
    files[path] = all[path]!;
  }
  return zipSync(files, { mtime: new Date('1980-01-01T00:00:00Z'), level: 9 });
}

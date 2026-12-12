import { RASTER_TARGETS, compileFrameworkPackages, compileProfile, packageBuild, profileTarget, type FrameworkPackageOptions, type ProfileBuild } from '@iconforge/compiler-core';
import { createResvgRasterizer, type IRasterizer } from '@iconforge/export-raster';
import type { ProjectV1 } from '@iconforge/project-model';

/**
 * The single compiler worker (COMPILER_EXPORTS: stages run in a compiler worker). Every target compiles here; the
 * resvg WASM is fetched and hash-verified on the first raster request only. A failed compile replies with an error
 * and no artifacts, so a partial package can never reach the page.
 */
export interface CompileRequest {
  id: number; project: ProjectV1; profileName: string; wasmUrl: string;
  /**
   * Font targets only (WU-31): pinned outline WASM and WOFF2 encoder, both hash-checked before use. Default to the
   * sibling `assets/outline` and `assets/woff2` directories of the resvg `wasmUrl`.
   */
  outlineWasmUrl?: string; woff2WasmUrl?: string;
  /** Present for framework packages: the SVG profile `profileName` is compiled into React, Angular, Vue and web component packages. */
  framework?: FrameworkPackageOptions;
}
export type CompileReply =
  | { id: number; ok: true; artifacts: Record<string, Uint8Array>; manifestBytes: Uint8Array; archive: Uint8Array; compilerVersion: string;
    /** Font builds only: the glyph map, info diagnostics and the codepoints the build auto-assigned (WU-32 persists them). */
    font?: FontBuildInfo }
  | { id: number; ok: false; error: string; paths: string[]; details?: string[] };
export interface FontBuildInfo {
  glyphs: { name: string; glyph: string; codepoint: number; ligature?: string; icon: string; variant?: string }[];
  diagnostics: { code: string; severity: string; path: string; nodeId?: string; message: string }[];
  assignedCodepoints: Record<string, number>;
}

let rasterizer: Promise<IRasterizer> | undefined;
function loadRasterizer(wasmUrl: string): Promise<IRasterizer> {
  rasterizer ??= fetch(wasmUrl).then(response => {
    if (!response.ok) throw new TypeError(`raster.wasm-unavailable: HTTP ${response.status}`);
    return response.arrayBuffer();
  }).then(createResvgRasterizer).catch((error: unknown) => {
    rasterizer = undefined;
    throw error instanceof Error && error.message.startsWith('raster.wasm-unavailable') ? error
      : new TypeError(`raster.wasm-unavailable: ${error instanceof Error ? error.message : String(error)}`);
  });
  return rasterizer;
}

async function pinned(url: string | undefined, sha256: string, code: string): Promise<Uint8Array> {
  if (!url) throw new TypeError(`${code}: no URL`);
  const response = await fetch(url);
  if (!response.ok) throw new TypeError(`${code}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== sha256) throw new TypeError(`${code}: hash mismatch`);
  return bytes;
}

/**
 * Font builds load lazily: opentype.js, the font compiler and the WOFF2/outline glue are a separate chunk fetched on
 * the first font compile only (budget: font compiler + encoder WASM <= 700 KB gzip).
 */
async function compileFont(request: CompileRequest): Promise<ProfileBuild & Partial<FontBuildInfo>> {
  const [{ compileFontProfile, WOFF2_WASM_SHA256 }, { WasmOutlineEngine, OUTLINE_WASM_SHA256 }] = await Promise.all([
    import('@iconforge/compiler-core/font'), import('@iconforge/outline')]);
  const base = new URL(request.wasmUrl, self.location.href);
  const [outline, woff2Wasm] = await Promise.all([
    pinned(request.outlineWasmUrl ?? new URL('../outline/iconforge_outline_wasm_bg.wasm', base).href, OUTLINE_WASM_SHA256, 'outline.wasm-unavailable'),
    pinned(request.woff2WasmUrl ?? new URL('../woff2/encoder.wasm', base).href, WOFF2_WASM_SHA256, 'font.woff2-unavailable')]);
  return compileFontProfile(request.project, request.profileName, { outline: await WasmOutlineEngine.create(outline), woff2Wasm });
}

self.addEventListener('message', (event: MessageEvent<CompileRequest>) => {
  void (async () => {
    const { id, project, profileName, wasmUrl } = event.data;
    let reply: CompileReply;
    try {
      const target = profileTarget(project, profileName);
      let build: ProfileBuild & Partial<FontBuildInfo>;
      if (event.data.framework) build = compileFrameworkPackages(project, profileName, event.data.framework);
      else if (target === 'font') build = await compileFont(event.data);
      else {
        const engine = target && (RASTER_TARGETS as readonly string[]).includes(target) ? await loadRasterizer(wasmUrl) : undefined;
        build = compileProfile(project, profileName, engine);
      }
      const archive = packageBuild(build);
      reply = { id, ok: true, artifacts: build.artifacts, manifestBytes: build.manifestBytes, archive, compilerVersion: build.manifest.compilerVersion,
        ...(build.glyphs ? { font: { glyphs: build.glyphs, diagnostics: build.diagnostics ?? [], assignedCodepoints: build.assignedCodepoints ?? {} } } : {}) };
    } catch (error) {
      const diagnostics = (error as { diagnostics?: { path: string; message?: string }[] }).diagnostics;
      reply = { id, ok: false, error: error instanceof Error ? error.message : String(error),
        paths: Array.isArray(diagnostics) ? diagnostics.map(item => item.path) : [],
        ...(Array.isArray(diagnostics) ? { details: diagnostics.map(item => `${item.path}: ${item.message ?? ''}`.trim()) } : {}) };
    }
    (self as unknown as Worker).postMessage(reply);
  })();
});

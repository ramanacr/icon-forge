import { RASTER_TARGETS, compileProfile, packageBuild, profileTarget } from '@iconforge/compiler-core';
import { createResvgRasterizer, type IRasterizer } from '@iconforge/export-raster';
import type { ProjectV1 } from '@iconforge/project-model';

/**
 * The single compiler worker (COMPILER_EXPORTS: stages run in a compiler worker). Every target compiles here; the
 * resvg WASM is fetched and hash-verified on the first raster request only. A failed compile replies with an error
 * and no artifacts, so a partial package can never reach the page.
 */
export interface CompileRequest { id: number; project: ProjectV1; profileName: string; wasmUrl: string }
export type CompileReply =
  | { id: number; ok: true; artifacts: Record<string, Uint8Array>; manifestBytes: Uint8Array; archive: Uint8Array; compilerVersion: string }
  | { id: number; ok: false; error: string; paths: string[] };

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

self.addEventListener('message', (event: MessageEvent<CompileRequest>) => {
  void (async () => {
    const { id, project, profileName, wasmUrl } = event.data;
    let reply: CompileReply;
    try {
      const target = profileTarget(project, profileName);
      const engine = target && (RASTER_TARGETS as readonly string[]).includes(target) ? await loadRasterizer(wasmUrl) : undefined;
      const build = compileProfile(project, profileName, engine);
      const archive = packageBuild(build);
      reply = { id, ok: true, artifacts: build.artifacts, manifestBytes: build.manifestBytes, archive, compilerVersion: build.manifest.compilerVersion };
    } catch (error) {
      const diagnostics = (error as { diagnostics?: { path: string }[] }).diagnostics;
      reply = { id, ok: false, error: error instanceof Error ? error.message : String(error),
        paths: Array.isArray(diagnostics) ? diagnostics.map(item => item.path) : [] };
    }
    (self as unknown as Worker).postMessage(reply);
  })();
});

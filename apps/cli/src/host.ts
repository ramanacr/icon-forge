import { importFailure, prepareSvgImport, uuidV7 } from '@iconforge/import-svg/node';
import type { AutomationHost, TraceImageOptions } from '@iconforge/automation';
import type { ProjectFile } from './project-file.js';
import { compileResult } from './build.js';
import type { Sandbox } from './fs-util.js';

/** Extensions the MCP sandbox lets `trace_image` read inside the root; the decoder still goes by the file's first bytes, not the name. */
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'] as const;

export const SVG_LIMIT = 2 * 1024 * 1024;

export function createHost(file: ProjectFile, actor: 'cli' | 'mcp', sandbox?: Sandbox): AutomationHost {
  return {
    actor,
    newId: uuidV7,
    now: () => Date.now(),
    prepareImport: async (bytes, options) => {
      const prepared = await prepareSvgImport(bytes, options).catch((error: unknown) => { throw importFailure(error); });
      return { icon: prepared.icon, provenance: prepared.provenance, diagnostics: prepared.diagnostics, conversions: prepared.conversions,
        originalSvg: prepared.originalSvg };
    },
    // Without the tracer (release builds until its legal review, types/build-flags.d.ts) the host has no traceImage, so the
    // MCP session does not list `trace_image`; the tracer is loaded only here, on first use.
    ...(__ICONFORGE_TRACER__ ? {
      traceImage: async (path: string, options: TraceImageOptions) => {
        const [{ traceFile }, { MAX_BITMAP_FILE_BYTES }] = await Promise.all([import('./trace.js'), import('@iconforge/trace')]);
        const traced = await traceFile(path, options, sandbox ? p => sandbox.readFile(p, { extension: IMAGE_EXTENSIONS, maxBytes: MAX_BITMAP_FILE_BYTES }) : undefined);
        return { svg: traced.svg, tracedFrom: traced.tracedFrom, fileName: traced.fileName };
      },
    } : {}),
    compile: (project, profileName) => compileResult(project, profileName),
    compileFramework: (project, profileName, options) => compileResult(project, profileName, options),
    save: (project, attachments) => file.save(project, attachments),
    ...(sandbox ? {
      readSvg: path => sandbox.readFile(path, { extension: '.svg', maxBytes: SVG_LIMIT }),
      writeArtifacts: (dir, files) => sandbox.writeDirectory(dir, files),
    } : {}),
  };
}

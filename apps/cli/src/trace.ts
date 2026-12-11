import { stat } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { TraceImageOptions } from '@iconforge/automation';
import type { TracedFromV1 } from '@iconforge/project-model';
import { MAX_BITMAP_FILE_BYTES, describeTraceFailure, resolveTraceJob, runTraceJob, tracedOptionsRecord, type TraceJobOptions, type TraceJobResult } from '@iconforge/trace';
import { CliError } from './errors.js';
import { sha256Hex } from './fs-util.js';
import { decodeBitmap } from './bitmap-decode.js';

/**
 * Option names of the CLI and the MCP tool (`smoothness`, `removeSpecks`, `simplify`, `smoothUpscale`, `grid`, `colors`, `layering`, `keepBackground`)
 * mapped onto the tracer's. Giving any colour option switches to colour mode (`colors` defaults to `auto`).
 */
export function jobOptions(options: TraceImageOptions): Partial<TraceJobOptions> {
  return {
    ...(options.threshold !== undefined ? { threshold: options.threshold } : {}),
    ...(options.invert !== undefined ? { invert: options.invert } : {}),
    ...(options.smoothness !== undefined ? { cornerThreshold: options.smoothness } : {}),
    ...(options.removeSpecks !== undefined ? { minSpeckleArea: options.removeSpecks } : {}),
    ...(options.simplify !== undefined ? { curveTolerance: options.simplify } : {}),
    ...(options.smoothUpscale !== undefined ? { resample: options.smoothUpscale ? 'smooth' as const : 'nearest' as const } : {}),
    ...(options.grid !== undefined ? { gridSize: options.grid } : {}),
    ...(options.colors !== undefined || options.layering !== undefined || options.keepBackground !== undefined
      ? { mode: 'colors' as const, colors: options.colors ?? 'auto', layering: options.layering ?? 'stacked', keepBackground: options.keepBackground ?? false } : {}),
  };
}

export interface TracedFile { svg: Uint8Array; svgText: string; tracedFrom: TracedFromV1; fileName: string; job: TraceJobResult }

/** WebP is recognised but not decoded here (ADR-030: the available WASM libwebp predates the CVE-2023-4863 fix); the web dialog still takes it. */
export const WEBP_UNSUPPORTED_MESSAGE = "WebP is not supported by the CLI yet; convert to PNG or JPEG, or use the web app's Trace image.";
const cliMessage = (code: string): string => code === 'trace.webp-unsupported' ? WEBP_UNSUPPORTED_MESSAGE : code === 'trace.type-unsupported' ? 'Pick a PNG or JPEG image.' : describeTraceFailure(code);
const fail = (code: string): never => { throw new CliError(code, 2, cliMessage(code)); };

/** Decode a PNG or JPEG (found by its first bytes, not its name) and trace it; the same limits, wording and tracer as the web dialog. */
export async function traceBytes(bytes: Uint8Array, filePath: string, options: TraceImageOptions): Promise<TracedFile> {
  if (bytes.length > MAX_BITMAP_FILE_BYTES) fail('trace.file-too-large');
  let image;
  try { image = await decodeBitmap(bytes); }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    return fail(message === 'trace.image-too-large' || message === 'trace.type-unsupported' || message === 'trace.webp-unsupported' ? message : 'trace.decode-failed');
  }
  const resolved = resolveTraceJob(jobOptions(options));
  let job: TraceJobResult;
  try { job = runTraceJob(image, resolved); }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.startsWith('trace.option-invalid')) throw new CliError('trace.option-invalid', 2, `Invalid option: ${message.split(': ')[1] ?? ''}`);
    throw error;
  }
  if (job.stats.pathCount === 0) fail('trace.empty-result');
  const fileName = basename(filePath);
  const tracedFrom: TracedFromV1 = { fileName: fileName.slice(0, 255), mimeType: image.type, byteSize: bytes.length, sha256: sha256Hex(bytes),
    width: image.width, height: image.height, tracerVersion: job.tracerVersion, options: tracedOptionsRecord(resolved, job.palette) };
  return { svg: new TextEncoder().encode(job.svg), svgText: job.svg, tracedFrom, fileName, job };
}

/** Read an image from disk (the CLI's own path, or inside the MCP sandbox via `read`) and trace it. */
export async function traceFile(path: string, options: TraceImageOptions, read?: (path: string) => Promise<Uint8Array>): Promise<TracedFile> {
  if (!read) {
    const info = await stat(path);
    if (!info.isFile()) throw new CliError('cli.input.invalid', 2, 'Not a regular file');
    if (info.size > MAX_BITMAP_FILE_BYTES) fail('trace.file-too-large');
  }
  const bytes = read ? await read(path) : new Uint8Array(await readFile(path));
  return traceBytes(bytes, path, options);
}

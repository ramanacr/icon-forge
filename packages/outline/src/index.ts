import { quantize, type PathDataV1, type StrokeV1 } from '@iconforge/project-model';

/** SHA-256 of the committed `outline-wasm/pkg` binary (S-03); hosts refuse any other module. */
export const OUTLINE_WASM_SHA256 = '51934bc275bf58b15b9d7dee47c4ee696a2c44b5d7b23fe5bd0047280c808288';

export type OutlineStroke = Omit<StrokeV1, 'paint'>;
export interface OutlineDiagnostic { code: string; severity: 'error' | 'info' }
export interface OutlineResult { path: PathDataV1 | null; diagnostics: OutlineDiagnostic[] }
/**
 * A change to a filled region: `offset` grows (positive) or shrinks (negative) it by `distance` icon units;
 * `round` rounds every corner, convex and concave, to `radius`.
 */
export type ReshapeOp =
  | { kind: 'offset'; distance: number; join: 'miter' | 'round' | 'bevel' }
  | { kind: 'round'; radius: number };

export interface IOutlineEngine {
  outline(path: PathDataV1, stroke: OutlineStroke, fills?: PathDataV1,
    fillRule?: 'nonzero' | 'evenodd'): OutlineResult;
  reshape(fills: PathDataV1, fillRule: 'nonzero' | 'evenodd', op: ReshapeOp): OutlineResult;
}

type EngineReply = { error?: string; path?: Array<Array<[number, number]>>; diagnostics?: OutlineDiagnostic[] };

/** Quantized closed polygons; repeated points left by quantization are dropped, and so are contours that collapse. */
function toPath(reply: EngineReply): OutlineResult {
  if (reply.error) return { path: null, diagnostics: [{ code: reply.error, severity: 'error' }] };
  if (!reply.path) return { path: null, diagnostics: [{ code: 'outline.invalid-output', severity: 'error' }] };
  const contours: PathDataV1 = [];
  for (const contour of reply.path) {
    const points: [number, number][] = [];
    for (const point of contour) {
      const next: [number, number] = [quantize(point[0]), quantize(point[1])];
      const last = points.at(-1);
      if (!last || last[0] !== next[0] || last[1] !== next[1]) points.push(next);
    }
    while (points.length > 1 && points[0]![0] === points.at(-1)![0] && points[0]![1] === points.at(-1)![1]) points.pop();
    if (points.length < 3) continue;
    contours.push({ start: points[0]!, segments: points.slice(1).map(to => ({ k: 'L' as const, to })), closed: true });
  }
  return { path: contours, diagnostics: reply.diagnostics ?? [] };
}

/** Browser and Node adapter for the pinned Rust outline WASM. */
export class WasmOutlineEngine implements IOutlineEngine {
  readonly wasmSha256 = OUTLINE_WASM_SHA256;
  private constructor(private readonly outlineJson: (request: string) => string,
    private readonly reshapeJson: (request: string) => string) {}

  static async create(wasmSource: Uint8Array): Promise<WasmOutlineEngine> {
    const { default: initWasm, outline_json, reshape_json } = await import('@iconforge/outline-wasm');
    await initWasm({ module_or_path: new Uint8Array(wasmSource) });
    return new WasmOutlineEngine(outline_json, reshape_json);
  }

  outline(path: PathDataV1, stroke: OutlineStroke, fills: PathDataV1 = [],
    fillRule: 'nonzero' | 'evenodd' = 'nonzero'): OutlineResult {
    const result = JSON.parse(this.outlineJson(JSON.stringify({ paths: path, fills, fill_rule: fillRule, stroke: {
      width: stroke.width, cap: stroke.cap, join: stroke.join,
      miter_limit: stroke.miterLimit, dash: stroke.dash ?? [],
    } }))) as { error?: string; path?: Array<Array<[number, number]>>; diagnostics?: OutlineDiagnostic[] };
    if (result.error) return { path: null, diagnostics: [{ code: result.error, severity: 'error' }] };
    if (!result.path) return { path: null, diagnostics: [{ code: 'outline.invalid-output', severity: 'error' }] };
    const contours: PathDataV1 = result.path.filter(contour => contour.length >= 3).map(contour => ({
      start: [quantize(contour[0]![0]), quantize(contour[0]![1])],
      segments: contour.slice(1).map(point => ({ k: 'L' as const,
        to: [quantize(point[0]), quantize(point[1])] as [number, number] })),
      closed: true,
    }));
    return { path: contours, diagnostics: result.diagnostics ?? [] };
  }

  /** Offset or round a closed filled path (in icon coordinates); the result is closed polygons, fill rule nonzero. */
  reshape(fills: PathDataV1, fillRule: 'nonzero' | 'evenodd', op: ReshapeOp): OutlineResult {
    const wireOp = op.kind === 'offset' ? { kind: 'offset', distance: op.distance, join: op.join, miter_limit: 4 } : op;
    return toPath(JSON.parse(this.reshapeJson(JSON.stringify({ fills, fill_rule: fillRule, op: wireOp }))) as EngineReply);
  }
}

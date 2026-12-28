import { PaperGeometryEngine } from '@iconforge/geometry-paper';
import { changeRegions, findRegions } from './draw-regions.js';
import type { BooleanRequest, GeometryReply, RegionsRequest } from './expert-geometry.js';
import type { PathDataV1 } from '@iconforge/project-model';

/** Boolean worker (ADR-015): folds the operands in scene order through the Paper.js adapter; no DOM, no canvas. */
self.addEventListener('message', (event: MessageEvent<BooleanRequest | RegionsRequest>) => {
  let reply: GeometryReply<unknown>;
  try {
    if (event.data.shapes) {
      // The shape builder (ADR-037, D4): the regions of a few shapes, or what a gesture over them does.
      const { shapes, gesture } = event.data;
      const engine = new PaperGeometryEngine();
      const result = gesture ? changeRegions(shapes, gesture.regions, gesture.touched, gesture.mode, engine) : findRegions(shapes, engine);
      (self as unknown as Worker).postMessage({ ok: true, result, diagnostics: [] } satisfies GeometryReply<unknown>);
      return;
    }
    const { operands, op } = event.data;
    if (!Array.isArray(operands) || operands.length < 2) throw new TypeError('boolean.invalid-input');
    const engine = new PaperGeometryEngine();
    let path = operands[0]!.path;
    let fillRule = operands[0]!.fillRule;
    reply = { ok: true, result: null, diagnostics: [] };
    for (const operand of operands.slice(1)) {
      const step = engine.boolean(path, operand.path, op, { leftFillRule: fillRule, rightFillRule: operand.fillRule });
      if (!step.path) { reply = { ok: true, result: null, diagnostics: step.diagnostics }; break; }
      if (!step.path.length) {
        reply = { ok: true, result: null, diagnostics: [{ code: 'boolean.empty-result', severity: 'error' }] };
        break;
      }
      path = step.path;
      fillRule = 'nonzero';
      reply = { ok: true, result: path, diagnostics: [] };
    }
  } catch (error) {
    reply = { ok: false, code: error instanceof Error ? error.message : 'boolean.worker-error' };
  }
  (self as unknown as Worker).postMessage(reply);
});

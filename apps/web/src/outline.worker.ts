import { OUTLINE_WASM_SHA256, WasmOutlineEngine } from '@iconforge/outline';
import type { GeometryDiagnostic, GeometryReply, OutlineRequest, ReshapeRequest } from './expert-geometry.js';
import type { PathDataV1 } from '@iconforge/project-model';

/** Outline worker (ADR-022): the pinned Rust/WASM engine is fetched, hash-checked and instantiated per request. */
self.addEventListener('message', (event: MessageEvent<OutlineRequest | ReshapeRequest>) => {
  void (async () => {
    let reply: GeometryReply<(PathDataV1 | null)[] | PathDataV1 | null>;
    try {
      const response = await fetch(event.data.wasmUrl);
      if (!response.ok) throw new TypeError(`outline.wasm-unavailable: HTTP ${response.status}`);
      const wasm = new Uint8Array(await response.arrayBuffer());
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', wasm));
      if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== OUTLINE_WASM_SHA256) {
        throw new TypeError('outline.wasm-unavailable: hash mismatch');
      }
      const engine = await WasmOutlineEngine.create(wasm);
      const request = event.data;
      if (request.reshape) {
        const reshaped = engine.reshape(request.reshape.path, request.reshape.fillRule, request.reshape.op);
        reply = { ok: true, result: reshaped.path && reshaped.path.length ? reshaped.path : null, diagnostics: reshaped.diagnostics };
        (self as unknown as Worker).postMessage(reply);
        return;
      }
      const diagnostics: GeometryDiagnostic[] = [];
      const result = request.items.map(item => {
        const outline = engine.outline(item.path, item.stroke);
        diagnostics.push(...outline.diagnostics);
        return outline.path && outline.path.length ? outline.path : null;
      });
      reply = { ok: true, result, diagnostics };
    } catch (error) {
      reply = { ok: false, code: error instanceof Error ? error.message : 'outline.worker-error' };
    }
    (self as unknown as Worker).postMessage(reply);
  })();
});

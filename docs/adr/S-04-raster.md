# S-04 — Raster: accept resvg WASM

Status: Accepted (WU-05).

**Decision.** resvg WASM is the PNG/ICO raster engine; Canvas is never the export path.

**Evidence.** `docs/S04_S09_GATES.md`, `tests/raster/s04*.pw.ts`: PNG bytes identical in Node and Chromium/Firefox/WebKit workers for 9 sizes and 17 fixtures with pinned goldens; 512 px < 250 ms; < 1.5 MB gzip; fidelity ≥ 0.98 IoU at ≥ 96 px.

**Limitation.** Coarse anti-aliasing on 1-device-pixel diagonal strokes (recorded).

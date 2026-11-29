# S-02 — Boolean geometry: accept Paper.js (bootstrap adapter)

Status: Accepted with one recorded limitation (WU-03). Relates to ADR-015.

**Decision.** Paper.js stays the bootstrap `IGeometryEngine` behind the adapter in `packages/geometry-paper`, running DOM-free in a worker. No swap.

**Evidence.** `docs/S02_BOOLEAN_GATE.md`, `tests/geometry/s02.pw.ts`: 39 fixtures × 4 operations in 3 engines; 135/136 raster checks ≥ 0.999 IoU; stable `boolean.invalid-input` / `boolean.unsupported-geometry` codes; 89.8 KB gzip (budget 120 KB).

**Limitation.** A 0.2-unit curved lens intersection measures 0.9982 (boundary within 6.6×10⁻⁵ units); recorded as a measurement limitation, not counted as a pass.

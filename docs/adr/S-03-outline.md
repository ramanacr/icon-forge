# S-03 — Stroke outline: accept Rust/WASM adapter

Status: Accepted (WU-04, B-06 closed). Relates to ADR-014, ADR-022.

**Decision.** Keep the tiny-skia + i_overlay Rust/WASM `IOutlineEngine` adapter (`packages/outline-wasm`, `packages/outline`) with curve-preserving offsets at 256× and adaptive flattening to 0.0005 units. No swap.

**Evidence.** `docs/S03_CURVE_DIAGNOSIS.md`, `tests/outline/s03.pw.ts`, 20 native Rust fixtures: all cap/join, curve, cusp, miter-boundary and tiny-segment fixtures ≥ 0.995 IoU at 96 px in 3 engines; Node/browser outlines byte-identical; typical p95 ≤ 15 ms; 118 KB gzip (budget 250 KB). WASM is reproducible with Rust 1.99.0 and remapped paths.

**Open (not gating).** Font compiler integration (WU-30).

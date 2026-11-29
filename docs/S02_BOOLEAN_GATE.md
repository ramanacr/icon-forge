# S-02 Boolean gate decision (ADR-015 note, 2026-11-29)

**Decision: accept Paper.js 0.12.18 as the bootstrap `IGeometryEngine`, with one recorded measurement limitation.** No adapter swap. Rust candidates are not needed for V1. ADR-015 stays as written: a later engine can still replace this one without a model change.

## Evidence

- **Corpus:** `packages/geometry-paper/src/corpus.ts` has 39 fixtures covering every family in `testing/FIXTURE_CORPUS.md` (Geometry):
  - rect/circle and circle/circle overlaps, including a shallow crossing
  - nested holes, including hole-in-hole
  - touching edges, a touching vertex, external and internal tangent circles
  - coincident and reversed rectangles, partially collinear edges, coincident circles with shifted parametrization
  - compound paths
  - self-intersecting bowtie and figure-eight
  - star and same-direction overlaps under both `nonzero` and `evenodd`
  - tiny segments: 0.002-unit sawtooth, 0.001-unit lines next to curves, 0.1- and 0.001-unit slivers
  - large coordinates: 5×10⁴ offset, 2×10⁴ span, 0.25-unit detail at 10⁵
  - transformed groups: rotate/scale/skew and mirroring, baked before the Boolean
  - rejected inputs: open paths, empty operands, empty subpaths, non-finite coordinates

  The sub-quantum intersection is a separate fixture.
- **Raster gate:** `tests/geometry/s02.pw.ts` runs every fixture through all four operations in a DOM-free, canvas-free module worker. It passes in Chromium, Firefox and WebKit (Playwright 1.55.1 pinned browsers). The per-engine numbers are:
  - 136 raster checks
  - minimum IoU 0.99902, with 135 checks at or above 0.999
  - zero gross pixel errors, rendering the output under both `nonzero` and `evenodd`
  - about 340 ms of Boolean time for the whole corpus
- **Raster method:** each operand is rasterized alone at 2048 px, and the Boolean is applied per pixel to the operands' alpha > 127 occupancy. Canvas `source-in` compositing multiplies edge coverage, so it under-reports coincident-edge intersections. The method keeps three more safeguards:
  - Each check is framed on a box that provably contains both the exact result and the output.
  - Each axis is scaled independently. This affine map commutes with Booleans.
  - A sub-pixel offset keeps axis-aligned and 45° edges off pixel centers, so edges never land exactly on the 127/128 threshold.

  The 0.999 threshold is unchanged.
- **Diagnostics are stable.** Open, empty or non-finite input returns `boolean.invalid-input`. Engine exceptions, non-finite output, and output that collapses below the 0.001 quantum return `boolean.unsupported-geometry`. A failed operation always has `path: null`.
- **Other properties:** inputs are not mutated. Output is quantized and byte-deterministic. Operand fill rules are honored through `BooleanOptions`, and the output is non-overlapping.
- **Bundle:** the minified adapter is 89.8 KB gzip (93 KB with the spike worker and corpus), within the 120 KB budget. It is lazy-loaded in a worker.

## Recorded limitation

`shallow-circle-crossing/intersect` is a lens 0.2 units wide between two r = 10 circles. It scores raster IoU 0.9982 in all three engines. The vector check in `corpus.test.ts` puts the output boundary within 6.6×10⁻⁵ units of the input curves, which is below half the quantum. The raster gap therefore comes from two sources:

1. **Measurement scale.** To make the lens many pixels wide, the frame must magnify the 0.001 quantum and the cubic re-parameterization to sub-pixel or pixel scale.
2. **Rasterizer noise.** Different curves trace the same boundary, so anti-aliasing differs at the edges.

The adapter is not producing wrong geometry. The test lists this one check in `RECORDED_RASTER_LIMITATIONS` with a 0.998 floor, and it does **not** count as meeting 0.999. Results thinner than about 0.5 units therefore rely on the vector-deviation check, not on raster IoU. Any new entry in that list needs a vector check and an update to this note.

## Consequences

- B-10 (clip-path flattening) is unblocked. WU-12 may use `IGeometryEngine.boolean(..., 'intersect')` and must still pass its own raster IoU gate of at least 0.995.
- WU-25 (`node.boolean`) can rely on the diagnostics above. It passes the node's `fillRule` through `BooleanOptions`.

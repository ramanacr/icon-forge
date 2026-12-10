# ADR-030: clean-room bitmap tracer (`@iconforge/trace`), T1 core package and T2 integration

Status: accepted for T1 (core package, tests, evaluation, docs) and T2 (web dialog, smooth upscale for tiny inputs, limits, CLI and MCP), 2026-12-10. A human patent and legal check is recommended before any commercial release (see the end of this note).

## Context
People want to turn a raster logo or a pixel icon into vector paths. The best-known algorithm for this is Potrace (Peter Selinger). Its reference implementation and its ports are GPL, which IconForge cannot ship (strict MIT/BSD/Apache allowlist, `scripts/license-policy.json`). The user **explicitly authorised** building our own implementation from the published algorithm, under clean-room rules: work only from the paper, never open or search Potrace's source or any port, and use our own architecture and names.

## Decision
`packages/trace` (`@iconforge/trace`, tag `layer:trace`, a leaf that may import nothing) implements the algorithm described in

> Peter Selinger, *Potrace: a polygon-based tracing algorithm*, 20 September 2003. Fetched from `https://potrace.sourceforge.net/potrace.pdf` (16 pages, SHA-256 `a057763ad1c8d8433c605b8e63a1f91e8f43aed99ad5696fb790276e451735e2`).

It is pure TypeScript with no dependencies, no DOM and no `any`. `traceBitmap(image, options)` takes `{ width, height, data }` (RGBA) and returns closed paths of `line` and `cubic` segments plus statistics; `toSvg(result, { quantum, gridSize })` writes one `<path fill-rule="evenodd">` in a viewBox, absolute commands, no transforms, coordinates rounded to the quantum (default 0.001, the project quantum) and printed from integers. Holes are also wound opposite to outer outlines, so nonzero filling is correct too. Paths come out in raster order of their first pixel. `gridSize` 16, 24 or 32 scales uniformly into a centred square viewBox.

Options (our names; the paper's command-line names are deliberately not reused): `threshold` (0..255 or `'otsu'`, default Otsu), `invert`, `upscale` (nearest neighbour, 1..16), `ambiguity` (`minority` default, `majority`, `foreground`, `background`, `left`, `right`), `minSpeckleArea` (source pixels, default 2), `cornerThreshold` (default 1, 0 gives polygons), `mergeCurves` (default on) and `curveTolerance` (default 0.2 traced pixels).

## Determinism
Identical input and options give byte-identical output in every engine. Only `+ - * /`, `Math.sqrt`, `Math.abs`, `Math.floor/round/min/max` and comparisons are used; ESLint applies the same transcendental-`Math` ban as `compiler-*`, `rules`, `export-*` and `recipes` (plus a `**` ban) to `packages/trace`. No angles are computed: turning is measured with dot and cross products, and the 179 degree limit of section 2.4 uses the literal sin(1°). All iteration is over arrays in index order; there is no `Map` or `Set` iteration. Path decomposition and straightness use exact integer arithmetic. Luminance is integer (Rec. 601 weights in thousandths, alpha composited over white), and Otsu's level breaks ties towards the lower level. `trace.test.ts` traces seven inputs, then repeats them in a shuffled order with fresh copies and compares bytes.

## Provenance: module to paper section

| Module (`packages/trace/src`) | Implements | Own design decisions (the paper is silent or only sketches) |
| --- | --- | --- |
| `mask.ts` | Not in the paper (it starts from a bilevel bitmap) | Rec. 601 integer luminance composited over white; Otsu (1979) threshold with lowest-level ties and 127 for a flat histogram; nearest-neighbour upscale; size limit 4096². **T2:** smooth upscale (below) |
| `boundary.ts` | 2.1.1 path decomposition, 2.1.2 turn policies, 2.1.3 despeckling | Walk with foreground on the right (y down); interior inversion row by row from each vertical edge to the loop's right bound; nesting recorded in an owner grid so a speckle drop takes everything inside it; minority/majority judged on the original colours in 4×4, 6×6, then 8×8 windows, ties connect foreground |
| `moments.ts` | 2.2.3 (prefix sums) and 2.3.1 (line fits) | Sums over the loop walked twice, relative to the first vertex |
| `straightness.ts` | 2.2.1 straight paths | O(n·m) algorithm derived from the paper's triple property: runs computed backwards (`reach(s) ≤ reach(s+1)`), the triples with i = s kept as one integer cone of two edge vectors |
| `polygon.ts` | 2.2.2 possible segments, 2.2.3 penalties, 2.2.4 optimal polygon | Penalty formula re-derived (central second moments about the chord midpoint); optimal cycle by choosing the cut crossed by the fewest possible segments and running a forward shortest path from each candidate; strict-improvement ties |
| `refine.ts` | 2.3.1 vertex adjustment | Principal axis from the better-conditioned eigenvector row; constrained minimum on the square's sides when the unconstrained one is outside; small pull to the lattice vertex for parallel lines |
| `corners.ts` | 2.3.2 Bézier family, 2.3.3 smoothing and corner analysis | alpha from gamma = 1 − s/h written without normalisation; negative alpha reported as 0, so threshold 0 always gives corners |
| `merge.ts` | 2.4 curve optimisation | Sequence starts after the first corner (else at the first change of turning direction) so no run wraps; tangent points from a quadratic in t with the matching orientation; area of the run from the midpoint polygon plus 3/10(4α − α²) of each control triangle |
| `outline.ts` | Output of 2.3.3 | Midpoints between two corners are skipped; outlines start at the lowest-numbered corner; holes reversed |
| `svg.ts` | 2.5.1 scaling, 2.5.3 quantization (2.5.2 PostScript coding does not apply) | Quantum 10⁻ᵏ printed from integers; segments that collapse below the quantum are dropped |
| `limits.ts`, `job.ts`, `version.ts` (T2) | Not in the paper (application glue) | Size and file caps with a pre-decode header check (PNG IHDR, JPEG SOF, WebP VP8/VP8L/VP8X), friendly failure sentences, one `runTraceJob` shared by worker, CLI and tests, `TRACER_VERSION` 0.2.0 |
| `trace.ts`, `options.ts`, `types.ts` | Section 2 overview (pipeline order) | Public API, option names and validation codes (`trace.option-invalid: <name>`, `trace.image-invalid: <reason>`) |

The O(n·m) straightness scan and the optimal-polygon search are checked against brute-force references written straight from the paper's definitions (`straightness.test.ts`: every triple; `polygon.test.ts`: every start vertex, penalties from the definition) on random blobs.

## Clean-room process and log
- **Sources used:** only the paper above, downloaded with `curl` to a scratch directory and converted with `pdftotext`. No web search was run. No other page of the Potrace site was opened.
- **Sources not used:** Potrace's C sources, potrace-js, ts-potrace, esm-potrace-wasm, jspotrace, the npm `potrace` package, Inkscape's trace code, and blog posts with code listings. None was opened, fetched, searched for or installed. `pnpm-lock.yaml` gains only the empty `packages/trace` importer.
- **Incidents:** none. No search result or page showing code from those projects was seen during this work.
- **Naming:** no identifier mirrors the reference implementation; the paper's option names (turnpolicy, turdsize, alphamax, opttolerance, longcurve) are not used as identifiers either.
- **Author and training data.** The author of this code is an AI model (Claude, Anthropic). Its training data may have included public Potrace source code and derived ports, so a pure human-style clean room (separate specification and implementation teams) cannot be claimed. Mitigations: the implementation was written from the paper's text in this session, with every step tied to a section in the table above; the parts the paper leaves open were designed and documented here as our own choices (they may coincide with the reference implementation by chance, as there are few natural ways to do some of them); the architecture (module split, data layout, typed arrays, emission and SVG writer) and all names are our own; correctness is established by tests against brute-force versions of the paper's definitions rather than by comparison with any other implementation's output. The default speckle area of 2 is the only default not stated in the paper; it is a common choice and the value the author recalls from Potrace's public documentation, not from its code.
- **Authorisation:** the user explicitly authorised a clean-room implementation from the published algorithm for this repository.

## Verification (T1)
- Unit tests per stage (`packages/trace/src/*.test.ts`), including determinism, option validation and random-blob properties (finite output, outer outlines clockwise and holes counter-clockwise).
- `tests/fixtures/trace/trace-golden.test.ts` on eleven synthetic bitmaps (square, circle, ring with a hole, letters L, T, A with a hole, C and S, a butt-ended and a round-capped diagonal stroke, a 16 px icon traced at 8×): golden SVGs (`UPDATE_GOLDENS=1` regenerates), a strict-mode round trip through `@iconforge/import-svg` with no diagnostics or conversions (image size and 24 grid), and IoU against the source bitmap at the traced resolution through the pinned resvg rasterizer: at least 0.98 for every case except the round-capped stroke (floor 0.97, measured 0.974; see weaknesses).
- Evaluation (report only, `node scripts/trace-eval.mjs <out-dir>`): 18 bundled starter icons. Traced from 192 px: mean IoU 0.983 (min 0.966), 31 nodes on average, about 1 KB of SVG, about 5 ms per icon. Traced from 24 px with an 8× upscale: mean IoU 0.9985 (min 0.981) against the upscaled source, 69 nodes on average (the result keeps the pixel staircase, see weaknesses). The package is 15.4 KB minified, 6.8 KB gzip (esbuild, measured only).

## T2: integration decisions
**Smooth upscale (`mask.ts`, own design, T2).** Sources of at most 64 px on the longest side (default `upscale: 'auto'`, `resample: 'smooth'`) are enlarged by an integer factor `ceil(160 / longest side)`, capped at 16 (16 px: 10x, 24 px: 7x, 32 px: 5x, 48 px: 4x, 64 px: 3x). The anti-aliased luminance, not the thresholded mask, is interpolated separably with cubic convolution (Catmull-Rom, a = -1/2: weights `-t/2 + t² - t³/2`, `1 - 5t²/2 + 3t³/2`, `t/2 + 2t² - 3t³/2`, `-t²/2 + t³/2` over the four nearest source samples, border replicated; sample centres at pixel centres), then the Otsu level found at the source resolution is applied (a pixel is foreground when its value is at most level + 0.5). Only `+ - * /` are used, so output is deterministic. Cubic convolution is textbook interpolation (Keys 1981), not taken from Potrace or any tracer, and the factor target was chosen by measurement on the starter icons (64 to 192 tried; 160 gave the best IoU for acceptable node counts). `resample: 'nearest'` with an explicit `upscale` keeps the T1 behaviour (pixel art).

**Provenance of a trace.** The traced SVG is the original (`originals/<sha>.svg`, hash in `originalSha256`). `ProvenanceRecordV1.tracedFrom` adds the raster's file name, MIME type, byte size, SHA-256, size in pixels, the tracer version and a flat record of the options. The raster is not stored: the originals mechanism is SVG-only and capped at 2 MiB, archives stay small, and the user's source picture stays private. The hash lets a user confirm a file later. Entry is the unchanged `icon.importSvg` command (undoable, journalled, strict hardened importer); no new command or schema family.

**Limits.** 20 MiB per file, 4096 by 4096 pixels (headers are read before decoding, so a small file claiming a huge size is refused without allocating). Failures are named codes (`trace.file-too-large`, `trace.image-too-large`, `trace.decode-failed`, `trace.empty-result`, ...) with plain sentences in `describeTraceFailure`. A 1024 px image traces in the worker within the time budget asserted in `tests/web/trace.pw.ts`. Tracing is one synchronous call, so a superseded or cancelled request terminates the worker; the preview is debounced by 250 ms.

**CLI and MCP.** The CLI decodes non-interlaced PNG only, with a small decoder over `fflate` (MIT, already a production dependency of the web app, so no new licence). The `trace_image` MCP tool follows the existing confirmation policy as an additive tool with `dryRun`; JPEG and WebP stay web-only.

**Evaluation (T2, report only, `node scripts/trace-eval.mjs <out-dir>`).** IoU against the designer's 192 px shape, mean over 18 starter icons, nearest (T1, 8x) to smooth (automatic factor):

| Source | nearest IoU / nodes | smooth IoU / nodes |
| --- | --- | --- |
| 16 px | 0.663 / 49 | 0.772 / 47 |
| 24 px | 0.798 / 69 | 0.908 / 41 |
| 32 px | 0.812 / 97 | 0.919 / 46 |
| 48 px | 0.877 / 149 | 0.958 / 45 |

A 192 px source traced directly scores 0.983 with 31 nodes. The package is 17.0 KB minified, 7.5 KB gzip. `tests/fixtures/trace/trace-golden.test.ts` gains three anti-aliased cases (`aa-ring-24`, `aa-stroke-24`, `aa-letter-a-32`; IoU floor 0.95 against the ideal shape, and smooth must beat nearest on IoU and node count); the T1 pixel-art case keeps `resample: 'nearest'` and its golden. Clean-room log for T2: no new outside source was consulted; the paper and textbook interpolation only.

## Known weaknesses
- **Small features round off.** As the paper warns, the method needs resolution: a square must be about 8 traced pixels wide to keep its corners, and a straight side next to a small rounded end bows inward because the end's cubic starts at the far midpoint of that side (round-capped stroke IoU 0.974 at 192 px).
- **Nearest-neighbour upscaling preserves staircases** (T1 mode, still available for pixel art). T2's smooth upscale is the default for tiny inputs and raises the 24 px mean IoU from 0.80 to 0.91, but very small sources (16 px) still lose detail (0.77): interpolation cannot invent information that is not in the picture.
- **Curve merging never wraps** around a closed convex outline without corners or inflections, so a circle may keep one more cubic than necessary.
- Single colour only (one threshold); no colour layers.

## Suggested next steps
Per-colour layering on quantized palettes; JPEG and WebP decoding and interlaced PNG in the CLI; an optional stored-raster attachment if a use case appears; a human legal review (below) before release.

## Legal note
The user authorised this implementation, and it was written under the process above. It is not a legal opinion. Before any commercial release, a human should (1) check for patents covering the method or its parts in the target markets, and (2) review the clean-room record above, in particular the training-data caveat, and decide whether it is sufficient.

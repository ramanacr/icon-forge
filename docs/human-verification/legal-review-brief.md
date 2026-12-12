# Legal review brief: the clean-room bitmap tracer

For a lawyer (intellectual-property or open-source licensing counsel) who is asked to review `@iconforge/trace`, the "Trace image" feature that turns a PNG, JPEG or WebP picture into vector icon paths. It is written to be handed over as is, with the repository or a source archive. It is a brief, not a legal opinion: nothing here says the tracer is or is not free of third-party rights. Internal owner: fill in the placeholders marked `<<...>>` before sending.

Closes [BLOCKERS.md](../BLOCKERS.md) item H-06 (see section 8). The technical record behind this brief is [ADR-030](../adr/ADR-030-clean-room-tracer.md); where this brief and the ADR differ, the ADR (and the code) win, and the difference is a finding to report.

## 1. Why a review is needed

IconForge ships under permissive licences only (MIT, ISC, BSD, Apache-2.0, 0BSD, CC0, enforced for the whole dependency tree by `scripts/license-policy.json`, `pnpm licenses:prod` and `pnpm licenses:all`). The best-known algorithm for bitmap tracing is Potrace by Peter Selinger. Its reference implementation (C) and the widely used ports of it are licensed under the GNU GPL, which IconForge cannot ship. The project owner explicitly authorised building IconForge's own implementation from the published algorithm, under clean-room rules, so that the feature can exist under the project's licence.

The difficulty is the author. The implementation was written by an AI model (Claude, made by Anthropic), working in a coding session with the repository owner's instruction. A model's training data may include public Potrace source code and derivatives, so the usual meaning of "clean room" (one team writes a specification from the original, a separate team that never saw the original implements it) cannot be claimed. What can be shown is a documented process, a paper-only source list, our own architecture and names, and tests written against the paper's definitions. Whether that is enough to ship under MIT is a legal question, which is why this review is requested before any commercial release.

## 2. What to review (scope)

1. **Copyright and licence contamination.** Is `packages/trace` a work derived from Potrace's code or from its ports, such that GPL terms could attach? The model is the same kind of system that may have seen the original; the output is original text in our repository. Counsel is asked about the standard that applies (substantial similarity, access plus similarity, idea/expression and merger doctrine for an algorithm with few natural expressions) and what evidence would be sufficient.
2. **Patents.** Whether any patent covers the method as implemented (section 5), in the markets where IconForge will be distributed.
3. **The paper and its use.** We read the paper only for its published description. Confirm that implementing a published algorithm from its text, and citing it, raises no copyright or licence issue (the paper is fetched from the author's site, SHA-256 in the ADR).
4. **Other references.** The colour mode uses published textbook methods (section 4): confirm that no licence condition applies to using them (they are cited, not copied).
5. **Name and attribution.** The code and documentation do not use the Potrace name as a product name or claim affiliation. It is named only in one source comment (`packages/trace/src/index.ts`) and in the documentation, as the origin of the algorithm (Selinger's published paper). Confirm that is acceptable and whether an attribution or notice should ship (for example in the third-party licences file).
6. **Disclosure.** Whether the AI authorship and the training-exposure caveat must or should be disclosed to users or downstream licensees, and where (README, licence file, release notes).
7. **The process record itself** (sections 4 and 6): is it sufficient evidence, and what additional steps would counsel require?

Not in scope: the rest of IconForge; the dependency licence audit ([DEPENDENCY_LICENSE_AUDIT.md](../DEPENDENCY_LICENSE_AUDIT.md)); the starter icons (original, MIT, [STARTER_ASSETS.md](../../apps/web/src/STARTER_ASSETS.md)).

## 3. Where the work is

| What | Where |
| --- | --- |
| The tracer | `packages/trace/src` (about 3,200 lines of TypeScript in 22 modules, 930 lines of unit tests alongside, plus `tests/fixtures/trace/` goldens and evaluation code). No dependencies, no DOM |
| Integration | `apps/web/src/trace-dialog.ts`, `trace-image.worker.ts`, `trace-image-client.ts` (web); `apps/cli/src/trace.ts` (CLI and MCP); `packages/project-model/src/traced-layers.ts` |
| Process and design record | [adr/ADR-030-clean-room-tracer.md](../adr/ADR-030-clean-room-tracer.md) |
| History | `git log --follow -- packages/trace`: `e51cbc4` (T1, core, 2026-12-10), `5c41f78` (T2, integration, 2026-12-10), `e80ab9e` (T3, colour layers, 2026-12-11), then later changes; `git log` shows every change to the package |
| The source paper | Peter Selinger, "Potrace: a polygon-based tracing algorithm", 20 September 2003, from the author's site (`potrace.sourceforge.net/potrace.pdf`), 16 pages, SHA-256 `a057763ad1c8d8433c605b8e63a1f91e8f43aed99ad5696fb790276e451735e2` |

## 4. Provenance: module to source

The ADR carries the full table (module, what it implements, our own decisions where the source is silent). In summary:

| Modules | Implements | Basis |
| --- | --- | --- |
| `boundary`, `moments`, `straightness`, `polygon`, `refine`, `corners`, `merge`, `outline`, `svg` | The stages of Selinger's paper: path decomposition and turn policies, despeckling, straight paths, optimal polygon, vertex adjustment, Bézier smoothing and corner analysis, curve merging, output scaling and quantisation | The paper, section by section (2.1 to 2.5). Where the paper leaves a step open, a documented own design (for example the O(n·m) straightness scan, the penalty formula re-derived from central second moments, cut selection for the optimal cycle, tangent-point quadratic in merging) |
| `mask`, `limits`, `job`, `version`, `options`, `types`, `trace` | Luminance and Otsu threshold, upscaling, input limits and messages, the shared job and API | Not in the paper. Otsu (1979); Catmull-Rom cubic convolution (Keys 1981, textbook interpolation). Application glue is our own |
| `color`, `palette`, `labels`, `layer-masks`, `colors`, `traced-layers` | Colour mode: OKLab distance, median-cut and k-means quantisation, blend-aware classification, layer masks | Not in the paper. Ottosson, "A perceptual color space for image processing" (2020, published matrices); Heckbert, "Color image quantization for frame buffer display" (1982); Lloyd's k-means (published 1982); own design for the blend model, layer order and stacking |

Names are our own: the paper's command-line option names (turnpolicy, turdsize, alphamax, opttolerance, longcurve) are deliberately not used as identifiers, and no module mirrors the reference implementation's layout.

## 5. Patents: pointers (nothing here is a finding)

We did **not** run a patent search and we are not patent counsel. Pointers for whoever does:

- The algorithm is Selinger's polygon-based tracing method (optimal polygon from "straight" paths, then Bézier fitting and curve merging) as published on 20 September 2003. Search by inventor name (Selinger), by the method's concepts (polygon-based tracing of bitmaps, optimal polygon with penalty from straight subpaths, curve optimisation for outlines) and by the CPC classes for image vectorisation and contour tracing (for example G06T 7/12, G06T 11/20, G06V 10/44; counsel's searcher will know the right ones).
- Dates matter: a patent term is generally 20 years from the earliest filing. The methods in the colour mode (Otsu 1979, median cut 1982, k-means 1957/1982, cubic convolution 1981) are decades old and their documents are prior art; OKLab is a 2020 colour space published with its matrices for free use (confirm the licence of the post and of the matrices). Anything based on the 2003 paper would, if it exists, have been filed from 2003 onwards: counsel to confirm expiry, or live status, per jurisdiction.
- Also search for patents on **applications** around the algorithm that the feature could infringe independently of Potrace (for example vectorising raster logos into layered colour paths, per-colour layers from quantised palettes, "image trace" products from large design-software vendors), since a clean implementation of a free algorithm does not protect against those.
- Markets: record where IconForge will be distributed (`<<list>>`); patents are national.
- The project has no patent grant from anyone for this feature. If counsel finds a live patent, section 7 options B to D apply.

## 6. The process and its limits (read this before the code)

What was done, from the ADR's clean-room log:

- **Sources used:** only the paper above, downloaded to a scratch directory and converted to text. No web search was run. No other page of the Potrace site was opened.
- **Sources not used:** Potrace's C sources, potrace-js, ts-potrace, esm-potrace-wasm, jspotrace, the npm `potrace` package, Inkscape's trace code, VTracer, imagetracerjs and blog posts with code listings. None was opened, fetched, searched for or installed.
- **Incidents:** none recorded. No search result or page showing code from those projects was seen.
- **Design decisions:** each step ties to a paper section (ADR table); parts the paper leaves open are our own documented designs; the architecture, data layout and names are our own.
- **Verification:** correctness was checked against brute-force implementations of the paper's definitions (every triple for straight paths, every start vertex for the optimal polygon), golden outputs, a round trip through the strict SVG importer, rasterised IoU against the source shapes, and an evaluation on 18 starter icons plus colour test pictures. No comparison with any other tracer's output was made.
- **Authorisation:** the repository owner explicitly authorised the clean-room implementation in the session (recorded in the ADR).

Limits you should weigh:

1. **The author is an AI model with possible training exposure.** We cannot establish, and the model cannot reliably report, what Potrace-derived material was in its training data, nor prove that no expression was reproduced from memory. The sentence in the ADR is: "a pure human-style clean room (separate specification and implementation teams) cannot be claimed".
2. **The log is self-reported** by the same system that wrote the code and the session records. It is consistent with the commits, but it is not independent evidence. No third party witnessed the work.
3. **One default value** (minimum speckle area 2) is not in the paper: it is a common choice and, by the author's account, recalled from Potrace's public documentation rather than its code. It is a number, not expression.
4. **Coincidence is possible.** Where the paper leaves little freedom (for example the order of the pipeline stages, the use of the same cost terms, the direction of the boundary walk) another implementation will resemble ours by necessity. The ADR marks those parts.
5. **No similarity scan has been run**, because running one requires opening the reference code, which the clean-room rule forbids to the implementing session. A scan needs a third party (section 7, option B).
6. **The tracer is not Potrace.** Output differs from the reference tool (own corner and merge decisions, smooth upscale, colour mode); we make no claim of byte or visual equivalence.

## 7. Decision options

For the owner, with counsel's advice. The default if nothing is decided is to keep the feature in the development builds only.

| Option | What it means | When it fits |
| --- | --- | --- |
| A. Accept as is | Ship with the ADR as the record; add a short provenance notice (paper citation, AI authorship statement) to the licence file | Counsel is satisfied that the process and the paper-only sources suffice, and finds no live patent in the markets |
| B. Accept after an independent similarity check | A person outside the process (not the AI session) runs a code-similarity and clone-detection scan (a tool such as ScanCode, FOSSology, JPlag or MOSS style comparison; token and AST based) between `packages/trace/src` and Potrace's C source and the main ports, and reports. If nothing significant is found, option A. If something is, rewrite the affected module from the paper again, by a different author, and rescan | Counsel wants evidence beyond a self-reported log. Needs a person who may open the reference code |
| C. Re-implement with a human in the loop | A human engineer, who has not read the code, reads the paper and `docs/adr/ADR-030` only for the interfaces, and writes the stages; the AI-written tracer is used only as a test oracle for behaviour | Counsel will not accept AI authorship with possible exposure |
| D. Obtain a licence | Ask the author for a permissive or commercial licence for the reference implementation, or replace the tracer with a third-party library under MIT, ISC, BSD or Apache-2.0 (verify each candidate's licence and its own provenance; some tracers are GPL-derived) | A live patent or licence risk that a rewrite does not remove |
| E. Do not ship the tracer | Keep `packages/trace` out of release artifacts: hide the **Trace image** command and drop the CLI `trace` command and MCP `trace_image` tool behind a build flag (the package is a leaf with a small surface: web dialog and worker, CLI trace, one MCP tool), and keep the work in the repository. **In place since 2026-12-12** as the release default (ADR-030, "Release builds without the tracer"); the source itself stays in the public repository | Counsel advises against, or the review is not done by the release date |

Whichever is chosen, record it in ADR-030 (a "Legal review" section with date, reviewer's role and decision), in `docs/IMPLEMENTATION_STATUS.md` and in [BLOCKERS.md](../BLOCKERS.md), and keep counsel's written advice outside the public repository if it is privileged.

## 8. Questions for counsel

1. On the facts in sections 4 and 6, does the AI authorship with possible training exposure create a material risk of derivation from GPL-licensed code? What additional evidence would you require?
2. Is the paper-only process described adequate as a clean-room defence, or does the exposure caveat make it unusable as one? Which of options A to E do you recommend?
3. Are there patents in `<<markets>>` that cover the method or its colour-mode parts? (Please commission or run the search; section 5 has starting points.)
4. Do the paper, the cited textbook methods and the OKLab matrices raise any licence or attribution obligation?
5. What notices (licence file, README, in-app text), disclosures about AI authorship and warranty language do you recommend?
6. Does any use of the Potrace name in the repository's text (one source comment and the documentation, as the origin of the algorithm) need a change?

## 9. What the project will give you

On request: the full repository and history, the session transcripts for the three commits (the AI's working record, with the usual caveat about self-reporting), the source paper and its hash, the golden outputs, and a build for trying the feature (`pnpm --filter @iconforge/web build`, then `node deploy/web/serve.mjs dist/web/browser 4200`; Trace image is in the left rail). Contact: `<<owner name and address>>`.

## 10. Recording the result

1. Save counsel's conclusion (or a summary if privileged), the search reports and the chosen option in `docs/human-verification/results/legal-review-<date>.md`, with the commit reviewed (`git rev-parse HEAD`).
2. Add a "Legal review (YYYY-MM-DD)" section to ADR-030: decision, conditions (notices, flags, rewrites), reviewer role.
3. In `docs/IMPLEMENTATION_STATUS.md` add a dated section with the same facts and update the summary paragraph; in `docs/BLOCKERS.md` mark H-06 closed (or record the open conditions).
4. If the decision is B, C, D or E, open the follow-up work as normal tracked items (similarity scan, rewrite, licence, build flag) and keep H-06 open until they are done.

H-06 closes when a documented decision exists (A or B with the scan clean, C or D completed, or E implemented) and no condition from counsel is outstanding.

# Remaining work plan

Assessment date: 2026-11-29, branch `claude/clever-dirac-99emk8` at `9997f54`. Design authority: `icon-platform-engineering/`. This plan supersedes nothing; `IMPLEMENTATION_STATUS.md` and `BLOCKERS.md` remain the progress log.

Spec abbreviations: `RM` = `implementation/ROADMAP.md`, `TS` = `implementation/TECHNOLOGY_SPIKES.md`, `SC` = `specs/SCHEMAS.md`, `CE` = `specs/COMPILER_EXPORTS.md`, `AC` = `specs/AUTOMATION_CONTRACT.md`, `FC` = `testing/FIXTURE_CORPUS.md`, `UX` = `ux/UX_FLOWS.md`, `WF` = `ux/WIREFRAMES_AND_DESIGN_SYSTEM.md`, `BB` = `implementation/BROWSER_AND_PERFORMANCE_BUDGETS.md`, `SEC` = `security/SECURITY_AND_LICENSING.md`, `CAI` = `implementation/CODING_AGENT_INSTRUCTIONS.md`, `RS` = `implementation/REPOSITORY_STRUCTURE.md`, `DO` = `implementation/DEPLOYMENT_AND_OPERATIONS.md`.

## 1. Environment setup (verified in this Linux container)

```bash
# Node 24 (container ships Node 22.23; engines requires >=24 <25)
V=$(curl -sS https://nodejs.org/dist/index.json | python3 -c "import json,sys;print([x['version'] for x in json.load(sys.stdin) if x['version'].startswith('v24.')][0])")
mkdir -p /opt/node24 && curl -sS https://nodejs.org/dist/$V/node-$V-linux-x64.tar.xz | tar -xJ -C /opt/node24 --strip-components=1
export PATH=/opt/node24/bin:$PATH          # node v24.22.3; preinstalled pnpm 11.19.0 runs on it
pnpm install --frozen-lockfile             # ~9 s

# Playwright-pinned browsers (@playwright/test 1.55.1 → chromium-1193, firefox-1490, webkit-2203).
# The preinstalled /opt/pw-browsers has chromium-1243 only; it causes false raster failures (see §3).
export PLAYWRIGHT_BROWSERS_PATH=/root/.cache/iconforge-pw
pnpm exec playwright install chromium firefox webkit
pnpm exec playwright install-deps firefox webkit   # apt, runs as root; needed for WebKit
# Fallback only: ICONFORGE_CHROMIUM_EXECUTABLE=/opt/pw-browsers/chromium (newer Chromium, see §3)

# Rust / WASM (rustc 1.97 preinstalled; CI pins 1.99.0)
rustup toolchain install 1.99.0 --profile minimal --target wasm32-unknown-unknown -c rustfmt
cargo install wasm-pack --version 0.15.0 --locked   # ~4 min
```

Firefox and WebKit downloads **work here** (B-01's 403 no longer reproduces). Cross-engine verification is therefore in-container work, not a deferral.

Full local CI equivalent:

```bash
pnpm licenses:prod && pnpm schema:check && pnpm typecheck
pnpm nx show projects >/dev/null && pnpm lint:boundaries   # graph must exist first, see issue I-1
pnpm --filter @iconforge/cli build && pnpm test
pnpm --filter @iconforge/web build && pnpm budget:web
pnpm exec playwright test --grep-invert @perf   # functional suite; budget tests run isolated: pnpm test:perf (or --project=chromium)
cargo fmt --manifest-path packages/outline-wasm/Cargo.toml --check && cargo test --locked --manifest-path packages/outline-wasm/Cargo.toml
```

## 2. Baseline results (2026-11-29)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` (Node 24.22.3) | pass |
| `licenses:prod` / `schema:check` / `typecheck` | pass (24 prod packages) |
| `lint:boundaries` as CI runs it | exit 0, but rule **skipped** ("No cached ProjectGraph") — see I-1 |
| `lint:boundaries` after `nx show projects` | **5 errors** |
| Vitest | 26 files, 216/216 pass |
| Web build + budgets | pass: shell 71.5 KiB, CSS 2.5 KiB, editor lazy 191.7 KiB gzip |
| Rust fmt + tests | pass (16 native tests) |
| WASM rebuild vs committed `pkg` | differs with plain rebuild; **byte-identical** with Rust 1.99.0 + `RUSTFLAGS=--remap-path-prefix=$CARGO_HOME=/workspace/.cache/cargo` — see I-3 |
| Playwright Chromium-1193 (pinned), non-perf | 96 pass, 2 fail (both stale tests: I-2) |
| Playwright Chromium-1243 (preinstalled) | 94 pass, 4 fail (2 stale + 2 engine-version raster: I-6) |
| Playwright Firefox + WebKit, non-perf | 181 pass, 13 fail, 2 skipped — triaged in WU-02; after WU-02 all three engines: 292 pass, 2 skipped, 0 unexpected failures |

Firefox/WebKit failures: stale tests (I-2) on both; S-03 curve fixture is `test.fail` only for Chromium (I-7) on both; Firefox `S-06 file-save adapters` times out in `navigator.storage.persist()` (I-5); WebKit S-05 glyph IoU 0.958 (three tests) and S-03 `dot` IoU 0 (I-6); WebKit Phase 2 import raster IoU 0.9940 < 0.995; WebKit `second tab takeover` flaked once, passed in isolation.

## 3. Issues in existing work (fix before or inside WU-01/WU-02)

| ID | Issue | Evidence | Fix |
| --- | --- | --- | --- |
| I-1 | Nx boundary lint is a silent no-op in CI; real violations hidden. Status doc claims enforcement. | No project graph → rule skipped. With graph: `layer:import-svg` has no depConstraint (3 errors); `layer:web` may not import `@iconforge/export-svg` or `@iconforge/import-svg` (`apps/web/src/batch-preview.worker.ts:2`, `workspace.ts:6`). | Run `nx show projects` (or lint through an Nx target) before ESLint in CI; add constraints matching `RS` dependency direction; add a CI probe that fails on a forbidden import. |
| I-2 | Two deterministic E2E failures on every engine; CI parity job would be red. | `tests/web/m1.pw.ts:588` expects "0 shape changes" but `9997f54` now batches the eligible subset (1 change). `tests/durability/s06.pw.ts:42` expects revision 200 but `b6c7b1c` added a third creation command (sprite profile). | Update expectations; for s06 derive the expected revision from the creation command count. |
| I-3 | Committed `outline-wasm/pkg` is not reproducible in CI. | WASM embeds `/workspace/.cache/cargo/registry/...` panic paths from the authoring sandbox; CI's cargo home differs, so `git diff --exit-code -- packages/outline-wasm/pkg` fails. Local rebuild with 1.97 and 1.99 both differ; 1.99 with the cargo-home prefix remapped to `/workspace/.cache/cargo` matches byte-for-byte, so paths are the only cause. | Add `--remap-path-prefix` for `$CARGO_HOME` and the workspace (or `trim-paths`) in `.cargo/config.toml`/`Cargo.toml`, rebuild with 1.99.0, commit, and record the new SHA-256. |
| I-4 (FIXED, WU-35: `deploy/web/headers.mjs` is the single source for nginx.conf, the Node static server and the test servers; one documented Trusted Types deviation, B-12) | Normative CSP and security headers ship nowhere. | CSP strings exist only in Playwright test servers; no `deploy/`, no `nginx.conf`, no CSP in `apps/web/src/index.html` (`SEC` CSP, `DO` Web container). | WU-35. Until then, keep the test CSP as the single source of truth (shared constant). |
| I-5 (FIXED, WU-02) | Firefox `navigator.storage.persist()` can hang; awaited without timeout. | `s06.pw.ts:341` times out in Firefox (reproducible in isolation). | Race `requestPersistentStorage()` with a timeout → `best-effort`; the editor must never block on it. |
| I-6 (FIXED, WU-02: integer-baseline 60 px font references, filled-disc dot reference, 768 px import comparison; gates unchanged) | Raster conformance tests depend on the browser build. | On Chromium-1243 and WebKit: S-05 glyph IoU 0.958 (identical across fixtures), S-03 `dot` IoU 0 (Canvas reference renders nothing for a zero-length round-cap stroke). Both pass on pinned Chromium-1193. | Make references engine-robust (draw the dot reference as a filled circle; check font raster at 48 px with antialias-tolerant comparison or per-engine documented tolerance via ADR); never relax gates silently. |
| I-7 (FIXED, WU-04: B-06 resolved, expected-failure marker removed) | B-06 expected-failure annotated for Chromium only. | `tests/outline/s03.pw.ts:100` `test.fail(project === 'chromium')`; Firefox 0.981 and WebKit 0.982 report as failures. | Annotate for all engines until B-06 is resolved. |
| I-8 | Required transcendental-math lint rule does not exist. | `CAI` rule 6 says a lint rule enforces no `sin/cos/atan2/pow` in `compiler-*`, `rules`, `export-*`; `eslint.config.mjs` has only the boundary rule. (No violations found today.) | Add `no-restricted-properties` for `Math.*` transcendental members on those paths. |
| I-9 (FIXED, WU-07) | Project creation is three journalled commands, not one transaction. | `apps/web/src/workspace.ts:332-341`: `project.create` + two `exportProfile.upsert`; undo can remove default profiles one by one. | Add multi-command transactions in `application` (open Phase 0 item) or seed profiles in `project.create` payload. |
| I-10 (FIXED, WU-07) | Confirmation policy not enforced. | `confirmsDryRun` is carried but `ProjectDispatcher` never checks it (10-minute window, same `expectedRevision`, non-user actors) — `AC` principle 4, `SC` §6. | WU-07. |
| I-11 (DECIDED, WU-07: whole-set preview is rejected per `SC` §7; eligible subset only as an explicit, separately dry-run proposal) | Spec tension on batch locked mismatches. | `SC` §7 says "locked mismatches reject the whole batch"; UI now silently narrows `iconIds` to the eligible subset (matches `UX` Batch workflow "not applicable" list). The pure command still rejects. | Record the interpretation in `SC`/status (UI narrows selection; command semantics unchanged) — per `CAI` "stop and report conflicts". |
| I-12 (DECIDED, WU-14: Beginner does not convert; shapes are created outlined or filled) | Outline↔filled toggle contradicts the capability matrix. | `PRD` §5 matrix: "Style outline↔filled — (reported as not convertible)" for all columns; `workspace.ts:597 setSelectedAppearance` converts primitives. | Product decision: either document it as a paint toggle (not a geometry style conversion) in PRD/status, or replace with the disabled-with-reason control. |
| I-13 (FIXED, WU-11) | SVG compiler output is not re-parsed through the importer. | `CE` SVG: "Every output is re-parsed through the importer as a self-check." Not present in `compiler-core`. | WU-11. |
| I-14 | Structure drift (low). | `packages/import-svg` vs `RS` `svg-import`; archive lives in `persistence` not `archive`; no `security`, `workers`, `test-fixtures`, `automation` packages; Rust crate under `packages/` not `crates/`. | Accept and note in an ADR, or move when touched. Do not block. |
| I-15 (DONE) | Starter library had 5 icons; PRD requires ≥ 300. Fixed by WU-13: 448 original icons. | `apps/web/src/starter-library.ts`; `PRD` §6. | WU-12. |

## 4. Work units (phase-ordered, each ≈ one focused session)

Legend: **Dep** = must land first. All units must keep Node/Chromium/Firefox/WebKit parity green for model/compiler changes (`CAI` Definition of done) and update `IMPLEMENTATION_STATUS.md`.

### Phase 0 — gates and hygiene

| ID | Title | Spec refs | Acceptance criteria | Key files | Dep |
| --- | --- | --- | --- | --- | --- |
| WU-01 (DONE) | CI hygiene: boundary lint, stale tests, lint rules, WASM reproducibility | `RS` Workspace rules; `CAI` rule 6; `DO` CI/CD 2 | I-1, I-2, I-3, I-7, I-8 fixed; `lint:boundaries` fails on a forbidden-import probe in CI; rebuilt `pkg` byte-identical from a clean checkout with Rust 1.99.0; all non-perf Chromium tests green | `eslint.config.mjs`, `.github/workflows/ci.yml`, `packages/*/project.json`, `packages/outline-wasm/{Cargo.toml,.cargo}`, `tests/web/m1.pw.ts`, `tests/durability/s06.pw.ts`, `tests/outline/s03.pw.ts` | — |
| WU-02 (DONE) | Cross-engine triage (B-01 now unblocked) | `TS` S-01, S-04–S-06; `BB` Browser matrix; `FC` Determinism | Full suite run on Firefox and WebKit with pinned builds; I-5, I-6 fixed or each residual failure recorded with ADR/tolerance decision; WebKit import IoU 0.994 diagnosed; golden hashes recorded; B-01 rewritten in `BLOCKERS.md` | `tests/**`, `packages/persistence/src/storage-status.ts`, `docs/BLOCKERS.md` | WU-01 |
| WU-03 (DONE) | S-02 Boolean corpus completion and gate decision — accepted with one recorded limitation, see `docs/S02_BOOLEAN_GATE.md` | `TS` S-02; `FC` Geometry; ADR-015 | All `FC` geometry fixtures (touching/coincident edges, compound, open-path-rejected, self-intersection, tiny segments, large coordinates, transformed groups, evenodd vs nonzero) either IoU ≥ 0.999 or diagnosed with stable codes; 3 engines; bundle ≤ 120 KB gz; ADR note accept/swap | `packages/geometry-paper`, `packages/geometry`, `tests/geometry/s02.pw.ts` | WU-02 |
| WU-04 (DONE) | S-03 curve-preserving outline (B-06) — passed, adapter kept, see `docs/S03_CURVE_DIAGNOSIS.md` | `TS` S-03; `CE` Outline stage; `docs/S03_CURVE_DIAGNOSIS.md` | Quadratic and cubic fixtures ≥ 0.995 at 96 px on 3 engines without relaxing the gate, existing cap/join/hole fixtures still pass, p95 ≤ 15 ms, ≤ 250 KB gz; plus cusp, miter-limit boundary, tiny-segment fixtures; ADR note. May need 2 sessions; if infeasible, record adapter decision. | `packages/outline-wasm/src`, `packages/outline`, `tests/outline/s03.pw.ts` | WU-01 |
| WU-05 (DONE) | S-04 / S-09 closure (raster + ZIP) — both passed, see `docs/S04_S09_GATES.md` | `TS` S-04, S-09; `SEC` Archives | resvg goldens byte-identical in 3 engines + Node; fflate deterministic bytes; zip-slip/bomb/case-collision/nested-archive/symlink corpus rejected before decompression; ADR notes | `packages/export-raster`, `packages/persistence/src/project-archive.ts`, `tests/raster/s04.pw.ts` | WU-02 |
| WU-06 (DONE) | S-05 breadth + TTF decision — passed, TTF GO, see `docs/S05_FONT_GATE.md` | `TS` S-05; `CE` Font compilation; ADR-023; `FC` Font | Extreme bearings, compound contour, stable renumbering, long-name sanitization fixtures; FontFace load in 3 engines; cu2qu/TTF go/no-go recorded (ADR-023) | `packages/export-font`, `tests/font/s05.pw.ts` | WU-02 |
| WU-07 (DONE) | Application: transactions, confirmation policy, query layer (I-9, I-10 fixed; I-11 decided) | `SC` §6–7 (Queries); `AC` principle 4; I-9, I-10 | Multi-command transaction (one undo) used by project creation; non-user actors' batch/destructive commands require a matching dry-run `commandId` within 10 min at the same revision; queries `project.summary`, `icon.list`, `icon.get`, `rule.validate`, `compile.capabilities`, `exportProfile.list`, `command.schemas` (+ `compile.run` stub delegating to compiler-core) with tests; `component.instantiate` command | `packages/application`, `packages/commands`, `apps/web/src/workspace.ts` | WU-01 |
| WU-08 (DONE) | Phase 0 exit paperwork + project/migration corpus — ADR notes in `docs/adr/` | `RM` Phase 0 exit; `FC` Project/migrations; `SC` §8 | Spike ADR notes S-01…S-06 in `docs/adr/`; fixtures: empty/representative v1, synthetic previous-minor migration, unknown extension preserved, unknown field rejected, duplicate IDs, missing refs, instance cycle, unquantized coordinate, oversized project — all with expected diagnostics, parity in 3 engines | `packages/project-model`, `tests/parity`, `docs/` | WU-02..WU-06 for ADR verdicts |

### Phase 1 — walking skeleton closure

| ID | Title | Spec refs | Acceptance criteria | Key files | Dep |
| --- | --- | --- | --- | --- | --- |
| WU-09 (DONE) | Compiler golden sets + CLI/browser manifest parity | `FC` Compiler, Parity scenario; `CE` Determinism; `AC` Parity gate | Golden projects: 1-icon minimal, 24-icon outline, filled, duotone, tokenized colours, Unicode names, ordering; SVG + sprite hashes identical in Node and 3 engines; `iconforge compile --check` against a browser-produced build | `packages/compiler-core`, `tests/parity`, `apps/cli` | WU-02 |

### Phase 2 — import and security

| ID | Title | Spec refs | Acceptance criteria | Key files | Dep |
| --- | --- | --- | --- | --- | --- |
| WU-10 (DONE) | Import corpus + nested viewports | `FC` SVG import/security; `SEC` SVG import | Every listed valid/reject case is a committed fixture with expected diagnostics; nested `svg`/`symbol` viewBox mapping; mask/filter rejected with original preserved; source line/column on diagnostics (needed by WU-26) | `packages/import-svg`, `tests/import` | WU-01 |
| WU-11 (DONE) | Export self-check re-parse | `CE` SVG; I-13 | Every SVG/sprite artifact re-imported in compiler; mismatch → compile error, no partial package; covered by goldens | `packages/compiler-core`, `packages/import-svg` | WU-10 |
| WU-12 (DONE) | Clip-path flattening (B-10) | `SEC` SVG import; `FC` simple clip-path | Simple `clipPath` children intersected via `IGeometryEngine` with `import.clip-flattened`; unsupported clips rejected atomically; raster IoU ≥ 0.995; 3 engines | `packages/import-svg`, `packages/geometry-paper` | WU-03 |

### Phase 3 — beginner product

| ID | Title | Spec refs | Acceptance criteria | Key files | Dep |
| --- | --- | --- | --- | --- | --- |
| WU-13 (DONE) | Starter library ≥ 300 icons with provenance + search | `PRD` §6; `SEC` Licensing and provenance | ≥ 300 MIT/ISC/Apache/CC0 or first-party icons imported through the importer, SPDX + attribution + original hash; lazy-loaded (budget-neutral shell); search by name/tag; licence audit doc. Likely 2 sessions (pipeline, then curation/UI) | `apps/web/src/starter-library.ts`, new `packages/test-fixtures` or asset dir, `scripts/` | WU-10 |
| WU-14 (DONE) | Beginner home, visual-language choice and capability matrix | `UX` Beginner home, Beginner set flow 1–2, Capability-aware controls; `PRD` §5 matrix; `WF` Beginner mode | Three starts (Describe disabled with reason until Phase 9), multi-file "Import existing set"; outline/filled/duotone + roundness + weight; Weight/Roundness/Size/Padding/Align/Colour controls disabled with one-line reasons per matrix; resolve I-12 | `apps/web/src/app.ts`, `workspace.ts` | WU-07 |
| WU-15 (DONE) | Durability UX completion | `UX` Saving and durability; ADR-021 | Exact chip states (`Saved to file`/`Saved in browser only`/`Saving…`/`Read-only`); "Recovered N changes" with inspect after crash; open `.iconproj` via picker; storage-cleared → restore-from-file scenario test (`FC` Durability) | `apps/web/src`, `packages/persistence` | WU-02 |
| WU-16 (DONE) | Licence artifacts + export wizard (SVG/sprite/project) | `CE` Outputs; `WF` Export dialog; `UX` step 8; `SEC` Licensing | Compiler emits `LICENSES.txt` + `ATTRIBUTIONS.md` deterministically; wizard with target cards, file-list preview, warnings, licence impact (UNKNOWN = warning), estimated size; unavailable targets disabled with reason | `packages/compiler-core`, `apps/web/src` | WU-09 |
| WU-17 (DONE) | Set overview at scale | `BB` Thumbnail grid, Validate 500 icons; `UX` step 5 | Virtualized grid, ≤ 300 live SVG thumbnails rest cached bitmaps; `rule.validate` in worker ≤ 2 s for 500 icons with perf test | `apps/web/src`, `packages/rules` | WU-07 |

### Phase 4 — rules and batch

| ID | Title | Spec refs | Acceptance criteria | Key files | Dep |
| --- | --- | --- | --- | --- | --- |
| WU-18 (DONE) | Rule registry breadth | `RM` Phase 4; `PRD` §6 shared rules, §9 "explains the rule"; `SC` §6 DiagnosticV1 | Rules for grid alignment/off-grid points, corner policy, default colour token, naming pattern, duplicate names, open paths with fill; each with location, remediation text and fix where safe; severities/overrides; safe-area fix proposal (translate/scale into area) | `packages/rules`, `packages/commands` | WU-07 |
| WU-19 (DONE) | `set.applyStyle` breadth + Make Consistent + Phase 4 exit | `SC` §7 StyleChange; `UX` Batch workflow, step 6; `RM` Phase 4 exit | Additional StyleChanges (corner radius, paint token); "Make Consistent" from overview opens preview; icon selection; resolve I-11 in spec; exit fixture: mixed set normalized with explainable results and byte-identical undo in 3 engines | `packages/commands`, `apps/web/src/batch-preview*.ts` | WU-18 |

### Phase 5 — raster compiler

| ID | Title | Spec refs | Acceptance criteria | Key files | Dep |
| --- | --- | --- | --- | --- | --- |
| WU-20 (DONE) | PNG profile compiler | `CE` PNG; `RM` Phase 5 | PNG profile (size list, theme tokens, transparent, no time chunk, fixed compression) through `IRasterizer` in a compiler worker; manifest; CLI compile; decode verification; Node + 3 engines byte-identical | `packages/export-raster`, `packages/compiler-core`, `apps/cli` | WU-05, WU-09 |
| WU-21 (DONE) | ICO encoder (`export-ico`) | `CE` ICO; `RS` export-ico | Sizes {16…256}; ≤ 48 px 32-bit DIB + AND mask, 64–256 PNG; directory validated; decoder test compares each frame to PNG golden; CLI + parity | new `packages/export-ico` | WU-20 |
| WU-22 (DONE) | Compiler worker, packaging, export dialog PNG/ICO | `CE` Pipeline, Build manifest; `WF` Export dialog | All targets run in one compiler worker; deterministic ZIP package; `compilerVersion` includes WASM hashes; stage failure → no partial package; dialog shows PNG/ICO with WASM-failure disabled state | `packages/compiler-core`, `apps/web/src` | WU-20, WU-21, WU-16 |

### Phase 6 — Expert playground

| ID | Title | Spec refs | Acceptance criteria | Key files | Dep |
| --- | --- | --- | --- | --- | --- |
| WU-23 (DONE) | Expert mode shell + numeric inspector | `UX` Expert switch/workspace/Contextual inspector; `WF` Expert mode; ADR-002 | Persistent project-level mode preference; instantaneous switch; Beginner→Expert→Beginner byte-identical project; bottom dock scaffold; per-node geometry fields with keyboard increment | `apps/web/src` | WU-14 |
| WU-24 (DONE) | `path.editSegments` + node editing + path tool | `SC` §7; ADR-019; `PRD` §6 path primitive | Pure command with schema, inverse, replay, malformed tests; node handles drag as one transaction; add/delete/convert segment; pen/path creation | `packages/commands`, `packages/editor-core`, `apps/web` | WU-23 |
| WU-25 (DONE) | `node.boolean` command + UI | `SC` §7; ADR-015; `RM` Phase 6 exit | Worker-run Boolean via `IGeometryEngine`; `boolean.invalid-input` for open/stroked; diagnosed failures never corrupt; corpus passes or diagnoses | `packages/geometry-paper`, `packages/commands`, `apps/web` | WU-03, WU-23 |
| WU-26 (DONE) | `node.outlineStroke` command + UI | `SC` §7; ADR-022 | Outline via `IOutlineEngine` with result IDs; dashed → diagnostic; undo/replay | `packages/outline`, `packages/commands`, `apps/web` | WU-04, WU-23 |
| WU-27 (DONE) | Live SVG editor (`source.replaceIcon`) | `UX` Live SVG editor; `SEC` Live SVG source editor | 300 ms debounced worker parse; `data-if-id` ID-preserving reconciliation; hints stripped in export; inline line/column diagnostics; invalid edits never touch canvas; one transaction per apply | `packages/import-svg`, `packages/commands`, `apps/web` | WU-10, WU-23 |
| WU-28 (DONE) | Command palette, shortcuts, validation dock | `UX` Command palette; `WF` Expert mode | Searchable palette dispatching through the same command layer; shortcut map; validation dock lists diagnostics with select-on-click and fixes | `apps/web` | WU-18, WU-23 |
| WU-29 (DONE) | Components/variants editing UI | `SC` §4; `WF` Expert Left rail | Create/instantiate/edit components and variants via existing commands + `component.instantiate`; renderer + export parity | `apps/web`, `packages/commands` | WU-07, WU-23 |

### Phase 7 — Font Lab

| ID | Title | Spec refs | Acceptance criteria | Key files | Dep |
| --- | --- | --- | --- | --- | --- |
| WU-30 (DONE) | Font outline stage in compiler | `CE` Outline stage 1–5; ADR-022 | Stroke expand, union, winding normalize, degenerate drop, viewBox→font-unit mapping; `font.dash-unsupported`, `font.duotone-unsupported` unless `mergeLayers` | `packages/compiler-core`, `packages/outline` | WU-04 |
| WU-31 (DONE) | Font profile compiler + CLI | `CE` Font compilation, Outputs; `FC` Font | PUA auto-assign persisted via `icon.updateMetadata` (no renumbering); ligatures with input glyphs; OTF + WOFF2 (+TTF if WU-06 go); `icons.css`, `demo.html`, `manifest.json`, licences; Node + 3 engines byte-identical | `packages/export-font`, `packages/compiler-core`, `apps/cli` | WU-30, WU-06 |
| WU-32 (DONE) | Font Lab UI + verification harness | `UX` Font Lab; `WF` Font Lab; `RM` Phase 7 exit | Glyph table, codepoint/ligature/bearings/advance editing, outlined preview beside source, pre-compile flags; harness: independent reader + FontFace IoU ≥ 0.98 at 48 px in 3 engines | `apps/web`, `tests/font` | WU-31 |

### Phase 8 — automation and hardening

| ID | Title | Spec refs | Acceptance criteria | Key files | Dep |
| --- | --- | --- | --- | --- | --- |
| WU-33 (DONE) | CLI command set | `AC` CLI | `validate` (json/sarif, `--fail-on`), `exec` (`--dry-run`, confirmation), `migrate`, `schemas`, `compile` all targets; exit codes 0/1/2/3; SARIF validated against schema | `apps/cli` | WU-07, WU-22 |
| WU-34 (DONE) | MCP stdio server | `AC` MCP tools; ADR-024; `SEC` AI and agent surfaces | `iconforge mcp <file>` with V1 tool set, `--read-only`, static descriptions, dry-run→confirm for batch, results as data; protocol tests; licence check for SDK | `apps/cli`, new `packages/automation` | WU-33 |
| WU-35 (DONE) | Deployment + PWA | `DO` Web container, Release; `SEC` CSP; I-4 | `deploy/web` Dockerfile (pinned digests, non-root, read-only FS, `/healthz`) and `nginx.conf` with normative CSP/headers and wasm MIME; Angular service worker precaching shell; update prompt respecting unsaved-to-file; Playwright smoke against built container if Docker available | `deploy/web`, `apps/web`, `angular.json` | WU-01 |
| WU-36 (DONE) | Performance budgets completion | `BB` Performance budgets | Harness covers every budget row (open 100, validate 500, compile 100, raster 512, font 200, autosave flush, memory 500, cold shell) in Chromium with ±10 % gates; Firefox/WebKit smoke | `tests/performance` | WU-17, WU-22, WU-31 |
| WU-37 (DONE) | Security hardening + automated a11y sweep | `RM` Phase 8; `SEC`; `WF` Accessibility; `DO` CI/CD 5 | fast-check fuzzing of import/archive limits; OSV/secret scanning in CI; axe on every screen/dialog in 3 engines; keyboard-path E2E for each new UI | `tests/`, `.github/workflows` | WU-23..WU-32 |
| WU-38 (DONE) | Dev-tree licence policy (B-07) | `SEC` Supply chain | ADR scoping policy to shipped artifacts or replacing disallowed dev packages; CI reflects decision | `docs/`, `scripts/check-prod-licenses.mjs` | — |
| WU-39 (DONE) | WebMCP behind flag (S-10, optional) | `TS` S-10; `AC` WebMCP | Capability-detected registration; same results as MCP adapter; absent-API graceful | `packages/automation`, `apps/web` | WU-34 |

### Phase 9 — recipes and AI (post-V1)

| ID | Title | Spec refs | Acceptance criteria | Dep |
| --- | --- | --- | --- | --- |
| WU-40 (DONE) | Recipe schema + quantized evaluator | `specs/ICON_RECIPE.md` Requirements; ADR-007 | Declarative, non-executable schema; deterministic quantized output; parameter changes affect intended geometry only | WU-29 |
| WU-41 (DONE) | Recipe editor + AI proposal gateway | `ICON_RECIPE.md` AI contract; `ARCHITECTURE.md` AI | Schema-validated proposals, dry-run preview, `ai-proposal` actor, confirmation, undoable | WU-40, WU-07 |

## 5. Documented deferrals (not work units)

| Item | Why blocked here | Gate affected |
| --- | --- | --- |
| Real native file picker on Windows 11 (B-04) | No Windows host | S-06, M2 |
| M2 usability study (5 of 6 participants, median ≤ 15 min) | Requires human participants | Phase 3 exit, `PRD` §9 |
| Reference-laptop performance confirmation | Container is not reference hardware | `BB` |
| Manual assistive-technology audit / human pen-test | Requires people and AT software | Phase 8 |
| ~~First remote CI run on GitHub Actions~~ | DONE: green at 34cbe60 (run 46408867558) | CI evidence for all gates |
| Safari device testing | Out of plan per `BB` | — |

Firefox and WebKit are **not** deferred any more: they run in this container after `playwright install-deps` (§1).

## 6. Suggested order

WU-01 → WU-02 → (WU-07, WU-03, WU-04, WU-05, WU-06 in parallel) → WU-08 → WU-09 → WU-10 → WU-11/WU-12 → Phase 3 (WU-13…WU-17) → Phase 4 (WU-18, WU-19) → Phase 5 (WU-20…WU-22) → Phase 6 (WU-23…WU-29) → Phase 7 (WU-30…WU-32) → Phase 8 (WU-33…WU-39) → post-V1 WU-40/41. WU-04 is the highest technical risk (blocks font export via WU-30); start it early.

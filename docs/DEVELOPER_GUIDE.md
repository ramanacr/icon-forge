# Developer Guide

Design authority: [`icon-platform-engineering/`](../icon-platform-engineering/) (PRD, specs, ADRs, security, UX). Do not rewrite it to match the code; progress and decisions are recorded in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md), [BLOCKERS.md](BLOCKERS.md) and [adr/](adr/README.md).

## Setup

Prerequisites: Node 24 (`engines` is `>=24 <25`) and pnpm 11.19.0 (`packageManager`). Rust 1.99.0 with the `wasm32-unknown-unknown` target, `rustfmt`, `wasm-pack` 0.15.0 and `wasm-bindgen-cli` 0.2.105 are needed only to rebuild the outline WASM.

```bash
export PATH=/opt/node24/bin:$PATH      # if Node 24 lives there
pnpm install --frozen-lockfile
pnpm --filter @iconforge/web start     # ng serve web --host 127.0.0.1 (port 4200)
pnpm --filter @iconforge/web build     # ng build web -> dist/web/browser
pnpm --filter @iconforge/cli build     # apps/cli/dist/iconforge.mjs
```

Browsers for Playwright: `pnpm exec playwright install --with-deps chromium firefox webkit` (Playwright is pinned to 1.55.1). If you keep a separate browser cache, set `PLAYWRIGHT_BROWSERS_PATH`; `ICONFORGE_CHROMIUM_EXECUTABLE` points Chromium projects at another build (a fallback only; a newer Chromium can cause false raster failures).

## Root scripts

| Script | What it does |
| --- | --- |
| `pnpm test` | `vitest run` (unit, property, fuzz, conformance, timezone) |
| `pnpm test:parity` | `playwright test --grep-invert @perf` on Chromium, Firefox, WebKit |
| `pnpm test:perf` | `playwright test --grep @perf --workers=1` (budget timings) |
| `pnpm perf:report` | Same suite via `scripts/run-perf-report.mjs`; writes `perf-results/perf-<time>.json` and `.md` (machine, commit, budgets, per-test results) for [reference-hardware timings](human-verification/reference-hardware-timings.md) |
| `pnpm test:devserver` | Starts `ng serve` and checks the app loads (no Vite error overlay) |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm lint:boundaries` | Builds the Nx graph, then ESLint over `packages/**` and `apps/**` (module boundaries, deterministic-math rule) |
| `pnpm schema:generate` / `schema:check` | Regenerate / verify generated JSON Schemas and validators |
| `pnpm budget:web` | Compressed-size budgets over the built app (`scripts/check-web-budgets.mjs`) |
| `pnpm licenses:prod` / `licenses:all` | Licence gate for the production tree / the full tree |
| `pnpm sbom:prod` | CycloneDX SBOM of production dependencies to `iconforge.cdx.json` |

Package scripts: `@iconforge/web` has `build` and `start`; `@iconforge/cli` has `build`. Nx (`pnpm nx`) provides project tags and the graph used by the boundary lint.

## Architecture

### Layers and boundaries

Simplified dependency picture (the authoritative rules are the `depConstraints` in `eslint.config.mjs`):

```text
apps/web (Angular) ─┐                         apps/cli (CLI + MCP) ─┐
                    ├─ application ─ commands ─ project-model       ├─ automation ─ application
editor-core ────────┘        │            └── geometry, rules      └─ compiler-core, import-svg, ...
persistence (IndexedDB, .iconproj)   compiler-core ─ export-svg / export-raster / export-ico / export-font
```

- `project-model`: schema types, canonical JSON, quantization (0.001), migrations, deterministic trigonometry. Depends on nothing.
- `commands`: the typed command catalogue (`src/project.ts`, type `CommandEnvelopeV1`), reversible patches and validation.
- `application`: `ProjectDispatcher` (journal, undo/redo, transactions, confirmation policy) and the pure query layer (`@iconforge/application/queries`, a separate entry so the UI bundle does not pull the command schema).
- `rules`: validation rules and fix proposals. `geometry` is the engine interface; `geometry-paper` is the Paper.js adapter (lazy chunk, used in workers). `outline`/`outline-wasm` wrap the Rust stroker.
- `import-svg`: hardened importer (XML reader, allowlisted AST, canonicaliser, canvas fitting, worker entry points). `recipes`: recipe schema, evaluator and proposal gateway.
- `compiler-core` composes the exporters (`export-svg`, `export-raster` with resvg WASM, `export-ico`, `export-font`) into profile builds with manifests and ZIP packaging. `automation` implements the tool session shared by CLI, MCP and WebMCP, plus SARIF.
- `persistence`: Dexie repository, Web Lock single-writer, `.iconproj` archive encode/open with zip-bomb and path checks.
- Allowed dependencies are declared per `layer:*` tag in `eslint.config.mjs` and tags in each `project.json`; `pnpm lint:boundaries` fails on a forbidden import.

### Command and journal model

Every state change is a `CommandEnvelopeV1` (`commandVersion`, `commandId`, `projectId`, `type`, `payload`, `expectedRevision`, `issuedAt`, `actor`, optional `dryRun` and `confirmsDryRun`). The dispatcher validates, applies a pure patch, bumps the revision and journals a checksummed entry (IndexedDB in the browser; the CLI saves the archive). Undo/redo replays inverse patches. Multi-command transactions journal one entry per command (later ones `joinsPrevious`) and form one undo step. Actors `cli`, `mcp`, `webmcp` and `ai-proposal` need a confirmed dry run (within 10 minutes, same payload and revision) for batch/destructive commands. The UI, CLI, MCP and recipes all go through this path; the UI never mutates the document directly.

### Determinism rules

Output must be byte-identical across Node, Chromium, Firefox and WebKit and across time zones.

- Numbers are quantized to 0.001 on the way into the model; canonical JSON has a fixed key order.
- No transcendental `Math` (`sin`, `cos`, `tan`, `atan2`, `pow`, `exp`, `log`, `cbrt`, `hypot`, ...) in `compiler-*`, `rules`, `export-*` or `recipes`: ESLint `no-restricted-properties` fails the build. Use `project-model`'s `deterministic-math` (IEEE `+ - * /` and `Math.sqrt` only). Recipes also ban `eval`, `new Function` and implied eval; they are declarative.
- ZIP output uses fixed timestamps (a TZ-sensitivity bug was fixed); `tests/portability/timezone.test.ts` re-runs the archive and compiler golden suites under `Asia/Kolkata`, `America/Los_Angeles` and `Pacific/Auckland`.
- Golden fixtures live in `tests/fixtures/compiler` and `tests/raster`; raster and font output are compared against pinned hashes.
- Pinned WASM (`OUTLINE_WASM_SHA256`, `WOFF2_WASM_SHA256`, resvg) is hash-checked before use.

### Workers

Heavy or untrusted work runs off the main thread, created through the `Worker` shim in `@iconforge/trusted-worker` (policy `iconforge-preview`): `compiler.worker` (exports, raster, font), `outline.worker`, `boolean.worker`, `batch-preview.worker`, `validate-set.worker`, and the import worker (one-shot, 2 s timeout). The service worker URL is minted through the same policy.

### CSP and Trusted Types

Headers are defined once in `deploy/web/headers.mjs`: `default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `require-trusted-types-for 'script'`, `trusted-types angular angular#bundler iconforge-preview` (no `default` policy), plus COOP/CORP same-origin, nosniff, no-referrer, a restrictive Permissions-Policy and HSTS. `tests/deploy/headers.test.ts` checks equality with the normative block in `icon-platform-engineering/security/SECURITY_AND_LICENSING.md`. `tests/security/sinks.test.ts` forbids `innerHTML`, `eval`, `DOMParser`, string timers, remote origins and similar sinks anywhere in product code. Imported SVG is never inserted into the live DOM.

## Testing

- **Vitest** (`pnpm test`): colocated `*.test.ts` plus `tests/**/*.test.ts` (fixtures, licences, security fuzz, timezone, deploy headers). A global setup builds the CLI bundle once per run (`ICONFORGE_TEST_BUNDLE`). Run one file: `pnpm exec vitest run packages/rules`.
- **Playwright** (`*.pw.ts` under `tests/`): `pnpm test:parity` runs every spec on Chromium, Firefox and WebKit with the production build (build the CLI and web app first; the config builds a missing or stale CLI bundle itself). Service workers are blocked except in `tests/pwa`. One project: `pnpm exec playwright test tests/web --project=firefox`. Specs include editor flows, a11y sweeps with axe-core (WCAG 2.2 AA), import corpus, font and raster goldens, durability, archive safety, PWA/offline, and WebMCP.
- **Performance** (`@perf` tests, `tests/performance`): budgets from `BROWSER_AND_PERFORMANCE_BUDGETS` (for example cold shell 2.5 s, command apply+undo 50 ms, validate 500 icons 2 s, compile 100 icons 2 s, outline 15 ms, font of 200 icons 3 s) are gated at value plus 10 percent in Chromium only; Firefox and WebKit run them as smoke checks. Run with one worker and nothing else running; they never share a runner with the functional suite. `coverage.test.ts` fails if a budget row loses its check.
- **Dev-server smoke** (`pnpm test:devserver`): `ng serve` must load with no Vite error overlay.
- **Rust**: `cargo test --locked --manifest-path packages/outline-wasm/Cargo.toml` and `cargo fmt ... --check`.
- Web size budgets: `pnpm budget:web` (after building). Gzip limits include: initial JS shell 500 KiB, CSS 60 KiB, editor lazy JS 350 KiB, compiler worker 100 KiB, Paper.js adapter 120 KiB, outline worker plus WASM 250 KiB, font compiler plus WOFF2 WASM 700 KiB, resvg WASM 1536 KiB, SVG source editor 40 KiB, command palette 24 KiB, WebMCP adapter 30 KiB, service worker 30 KiB.

## CI

`.github/workflows/ci.yml` runs on push, pull request and as a reusable workflow (called by the release workflow).

| Job | What it checks |
| --- | --- |
| `foundations` | `licenses:prod`, `licenses:all`, SBOM, `pnpm audit`, OSV scan, secret scan of the tree and history, `schema:check`, nginx.conf generated from the single source, `typecheck`, `lint:boundaries` plus a probe proving forbidden imports and `Math.pow` fail, CLI build, `pnpm test` |
| `parity` | Browsers installed, CLI and web built, `budget:web`, Playwright without `@perf` on three engines |
| `devserver` | `pnpm test:devserver` |
| `perf` | `@perf` tests, enforced on Chromium, smoke on Firefox and WebKit |
| `outline` | Rust fmt and tests, rebuild of the WASM with `build-wasm.sh`, committed `pkg/` must equal the rebuild |
| `web-container` | Docker build, read-only/non-root/cap-dropped run, header, manifest and offline checks against the container on all engines, Trivy scan (CRITICAL/HIGH) |

`parity`, `devserver`, `perf` and `web-container` need `foundations`. All jobs must be green before merging.

## WASM rebuild

`packages/outline-wasm` holds the Rust stroker; its built `pkg/` is committed and must be reproducible.

```bash
rustup toolchain install 1.99.0 --profile minimal --target wasm32-unknown-unknown -c rustfmt
cargo install wasm-pack --version 0.15.0 --locked
cargo install wasm-bindgen-cli --version 0.2.105 --locked    # build from source: the prebuilt CLI writes a different producers section
cargo test --locked --manifest-path packages/outline-wasm/Cargo.toml
packages/outline-wasm/build-wasm.sh                          # wasm-pack build --target web --release --out-dir pkg
```

The script remaps machine-specific paths for reproducibility. Commit the updated `pkg/`, then update `OUTLINE_WASM_SHA256` in `packages/outline/src/index.ts`. CI fails if the committed `pkg/` differs from the rebuild.

## Schema generation

JSON Schemas and standalone validators are generated from TypeScript types (`ts-json-schema-generator` plus `ajv`):

| Source | Generator |
| --- | --- |
| Project model | `packages/project-model/generate-schema.mjs` |
| Command envelope | `packages/commands/generate-schema.mjs` |
| Automation tool inputs | `packages/automation/generate-validators.mjs` |
| Recipes | `packages/recipes/generate-schema.mjs` |

After changing a type, run `pnpm schema:generate` and commit the results; `pnpm schema:check` (CI) fails on drift.

## UI kit and icons

The whole app uses StarNG (top bar, left rail, home screen, inspector, Set overview, docks, palette, notices, export dialog; the Expert switch and dock tabs stay native) (`@star-ng/ui`, exact pin; decision and rollout plan in [adr/ADR-029-star-ng-ui-kit-trial.md](adr/ADR-029-star-ng-ui-kit-trial.md)). Import controls from their own entry points (`@star-ng/ui/button`, `/dialog`, `/field`, `/input-number`, `/checkbox`, `/message`), never from the package root, and list a control in the component's `imports`. Styles are `apps/web/src/star-ui.scss`, which `@use`s only the partials of the controls in use, not `star-ng.css` (about 54 KiB gzip); add the partial there when you adopt a control. `@angular/router`, transloco and `@phosphor-icons/web` are deliberately not installed; a control that needs one (menu, tabs, breadcrumb) must be checked against the bundle first.

- **Initial budget.** `angular.json` caps the initial bundle (JS plus CSS) at 500 kB raw and it was at 498.15 kB after R3 and is at 482.32 kB after R4, so anything not on a returning user's first screen stays out of it. Lazy components and their stylesheets (`@defer`, `styleUrl`, `ViewEncapsulation.None`): the Expert docks and palette (R3), and in R4 the home screen (`home.ts`), starter picker, Set overview, notices and banners and the export dialog's Advanced settings. A lazy component that uses `star-checkbox` or `star-radio` puts `<iconforge-choice-styles />` in its template (one shared copy of those styles, plus the CSS tick that replaces the web-font glyph). A `@defer (when x())` block is a one-shot latch: use it for a component that should stay once shown; use `@if (x()) { @defer (on immediate) {...} }` for one that comes and goes. Also: component styles of lazy components go in a `styleUrl` with `ViewEncapsulation.None` (`expert-panels.scss`, `command-palette.scss`), lazy-only icons use `LAZY_ICON_NAMES`, and shell template repetition is data (`toolGroups` in `app.ts`). Check the `Initial total` line of `pnpm --filter @iconforge/web build`.
- **Cascade.** `styles.css` declares `@layer iconforge-base, starng;`. The global `button` element rules are in `iconforge-base`, the library is in `starng`, and everything else is unlayered and therefore wins over both.
- **Tokens.** Never set a `--star-*` value to a literal. The mapping block at the end of `styles.css` points them at the semantic tokens, so a new token goes in `:root` once, as `light-dark(<light>, <dark>)`, and both libraries and both themes follow. The app follows `prefers-color-scheme`; the topbar System, Light and Dark buttons (`apps/web/src/theme.ts`) pin `data-theme` on `<html>` and store it in `localStorage` (System removes both). Check a new surface in both themes (the a11y sweep runs axe in light and dark). Colours that must not invert (the size-preview tiles) are literals on purpose.
- **Icons.** Icons are Phosphor SVGs inlined at build time, not the font. Add a name to `ICON_NAMES` in `scripts/generate-icons.mjs`, run `node scripts/generate-icons.mjs` (needs the dev dependency `@phosphor-icons/core`), commit `apps/web/src/icons.generated.ts` and `icons-lazy.generated.ts`, and use `<if-icon name="export" />`. A name ending `-fill` is read from the `fill` weight. An icon that only lazy components (the Expert docks, the palette, `expert-tools.ts`) draw goes in `LAZY_ICON_NAMES` instead and is used as `<if-lazy-icon name="wrench" />`: it is bundled with those chunks, and the shell must never use it. Prefer light icons for the shell (each is about 0.4 kB of the initial bundle). In a star button, project it with `<ng-template starIcon="icon"><if-icon name="export" /></ng-template>`. The output is static template markup, so it needs no CSP or Trusted Types allowance; `tests/web/icons.test.ts` fails when the generated file is stale or contains anything other than static shapes. `star-dialog` hard-codes Phosphor font classes for its header icons, so do not use its `icon`, `draggable`, `maximizable` inputs or the built-in close button without a replacement (see the ADR).
- **Icon and label rule.** Beginner toolbar and primary actions: icon plus visible label. Expert dense toolbars (align, distribute, Boolean, node tools): icon only, with a tooltip on hover and keyboard focus (also reachable on touch), an `aria-label` equal to the tooltip text, and the shortcut in the tooltip. Universal actions (close, undo, redo, delete): icon only with an `aria-label`. Dialog footers: primary action icon plus label, secondary label only. Icons are always `aria-hidden` when a label is visible, and the accessible name must contain the visible label (WCAG 2.5.3). Use `[ifTooltip]="label"` (`apps/web/src/tooltip.ts`) for that tooltip: it covers hover, keyboard focus, touch long press and Escape (WCAG 1.4.13), so do not add a `title` as well, and keep the shortcut in `aria-keyshortcuts` (and `ifTooltipKeys` for display).
- **Toolbars, checkboxes, dialogs.** An icon-only tool is `<star-button iconOnly [ariaLabel]="x" [ifTooltip]="x">`, with the shortcut in `ifTooltipKeys` and `aria-keyshortcuts` through `[pt]="{ nativeButton: { attrs: { ... } } }"`; the toolbar renders from data. A checkbox is `<star-checkbox size="sm">` (pass `data-*` hooks to the inner input with `[pt]="{ input: { attrs: { 'data-x': y } } }"`, read `ref.checked()` on a template ref); a choice among a few options is `star-radio-group` with `star-radio`. `starInput` owns `aria-describedby` and `aria-invalid` on its host, so use `ariaDescribedBy`, `invalid` and `touched` instead of the attributes. A dialog that is created per open (the palette) must key each open (see `rounds` in `command-palette.ts`) and close the native `<dialog>` itself when focus has to move at once.
- **Messages and file pickers.** Notices and banners are `<star-message severity="info|success|error">` with the Phosphor icon in `<ng-template starIcon="icon">` (the default icon and the close button are web-font glyphs, so do not use `closable`), `role="none"` when the content carries its own live role, and star buttons for actions (`notices.ts`). A file picker is `<label class="file-pick star-btn star-btn--secondary star-btn--md"><if-icon name="upload-simple" />Label<input type="file"></label>`: the native input stays the click target and accessible name, so tests use `getByLabel('...').setInputFiles(...)`; wait for it to be enabled after load.
- **Form fields.** Wrap a control in `<star-field label="...">`: `<input starInput size="sm">` for text, `<star-input-number size="sm" [maxFractionDigits]="6" [useGrouping]="false">` for numbers (read `ref.value()`; it commits on blur or Enter), and a native `<select class="star-input star-input--sm" id="x">` with `<star-field for="x">` for choices (not `star-select`, which is a custom combobox). Pass hint ids through `[ariaDescribedBy]` on the star controls.
- **Focus return.** `<star-button (pressed)="open($event)">` hands the native click event to the handler, so `FocusReturn.invokerOf` records the inner button as before. A `star-dialog` is a native modal `<dialog>`; bind `(visibleChange)` to the same close handler and keep the deferred `restore`.
- **Dev server.** `pnpm-workspace.yaml` `publicHoistPattern` lists `@star-ng/ui`, `@angular/cdk` and `@angular/forms`, like the other runtime dependencies, so `ng serve` resolves them.

## Bitmap tracer

`packages/trace` (`@iconforge/trace`, tag `layer:trace`, imports nothing) is a clean-room implementation of Selinger's 2003 Potrace paper; the process, the module-to-section provenance table and the known weaknesses are in [adr/ADR-030-clean-room-tracer.md](adr/ADR-030-clean-room-tracer.md). `traceBitmap({ width, height, data }, options)` returns closed line and cubic paths; `toSvg(result, { quantum, gridSize })` writes one even-odd path. Since T2 the app uses it through `runTraceJob(image, options)` (`packages/trace/src/job.ts`: option resolution, tracing, SVG writing in one call, shared by the worker, the CLI and the tests), `TRACER_VERSION` (recorded in provenance; bump it whenever output can change) and `limits.ts` (`readBitmapSize` reads PNG/JPEG/WebP headers so a decompression bomb is refused before decoding; `describeTraceFailure` holds the user-facing sentences).

- **Clean-room rule.** Do not open, search for or install Potrace's source or any port (potrace-js, ts-potrace, esm-potrace-wasm, jspotrace, the npm `potrace` package, Inkscape's tracer). Change the algorithm only from the paper, and record new provenance in ADR-030.
- **Determinism.** The package is under the same transcendental-`Math` and `**` lint ban as the compilers; use dot and cross products instead of angles.
- **Tests.** Stage tests are colocated (`packages/trace/src/*.test.ts`; straightness and the optimal polygon are checked against brute-force versions of the paper's definitions). `tests/fixtures/trace/trace-golden.test.ts` holds the golden SVGs (`UPDATE_GOLDENS=1` regenerates), the strict import round trip and the resvg IoU floor. `node scripts/trace-eval.mjs <out-dir>` writes a report-only evaluation on starter icons (tables, comparison grids, bundle size).

**Colour layers (T3).** `traceColors(image, options)` (`colors.ts`) returns `{ palette, layers: [{ color, paths }], background, stats }`; `toSvg` writes one `<path fill="#rrggbb" fill-rule="evenodd">` per layer, bottom first. The stages: `color.ts` (OKLab, sRGB table, no `pow`), `palette.ts` (background detection, histogram, median cut, Lloyd refinement, blend dropping, merging), `labels.ts` (blend-aware classification, speckle relabelling, layer order by area), `layer-masks.ts` (stacked nested masks or disjoint cutout masks, smooth coverage upscale reusing `cubicTaps`), `colors.ts` (one `tracePaths` per layer). All decisions and weaknesses are in ADR-030 (T3). `runTraceJob` takes `mode: 'colors'` and returns `paths`, `palette` and `swatches` for the dialog; `tracedOptionsRecord(job, palette)` builds the flat provenance record (single mode keeps its T2 keys exactly). `packages/project-model/src/traced-layers.ts` (`nameTracedLayers`) names the imported nodes "Colour N #rrggbb"; it is called by `Workspace.importSvg` and the automation session after the unchanged `icon.importSvg`. Rules for changes: bump `TRACER_VERSION` when output can change, keep mono goldens byte-identical, regenerate colour goldens with `UPDATE_GOLDENS=1 vitest run tests/fixtures/trace/trace-color.test.ts` and review the diff, keep layer order and ties deterministic (no `Map` iteration order dependence, no transcendental `Math`), and add a provenance row to ADR-030 for every new module. `tests/fixtures/trace/synthetic-color.ts` renders the test pictures (4×4 supersampling, exact shapes as truth) and `color-metrics.ts` computes per-colour IoU. The evaluation script also reports a colour set and writes `comparison-colors.png`.

**App integration (T2).**
- `apps/web/src/trace-image.worker.ts` is a module worker minted through `@iconforge/trusted-worker`. It sniffs the type, checks the header size, decodes with `createImageBitmap` and `OffscreenCanvas`, hashes the bytes (SHA-256) and calls `runTraceJob`. It keeps the decoded image between requests so option changes do not decode again. `trace-image-client.ts` (`TraceSession`) cancels a superseded request by terminating the worker and starting a fresh one (the trace is one synchronous call, so termination is the only way to stop it); `dispose()` runs when the dialog closes.
- (T3) The worker reply carries `paths` (one per layer with its fill), `palette` and `swatches`; the dialog keeps `mode`, `colorCount`, `keepBackground`, `layering` and `excluded` as signals, passes the excluded swatches as `exclude`, resets them when mode, count or background changes, and renders layers with `@for` over `<path [attr.fill]>` (no `innerHTML`). Swatches are `star-checkbox` controls with a visually hidden "Colour N" prefix plus the hex code; the last included swatch is disabled. Mode and Layering are `star-radio-group` controls.
- `apps/web/src/trace-dialog.ts` is a lazy `star-dialog` created like the command palette (`ViewContainerRef.createComponent` after a dynamic `import()`, host `<ng-container #traceHost />` in `app.ts`). Previews are debounced by 250 ms; the preview is an `<svg><path [attr.d]>` plus an `<img>` from a blob URL (no `innerHTML`; the sinks test lists the one URL binding). The dialog talks to the app through the small `TraceHost` interface (`gridSize`, `canEdit`, `addTracedIcon`).
- The result enters through `Workspace.importTracedSvg`, which calls the existing `importSvg` (worker importer, `icon.importSvg` command, undo, journal) with provenance `{ source: 'Traced from bitmap <file>', tracedFrom }`. There is no new command.
- **Provenance data.** `ProvenanceRecordV1.tracedFrom` (optional, `TracedFromV1` in `project-model`): file name, MIME type, byte size, SHA-256 of the raster, width, height, tracer version and a flat option record. `originalSha256` and `originals/<sha>.svg` still describe the traced SVG, which is the preserved original; the raster is deliberately not stored (the originals mechanism is SVG-only with a 2 MiB cap, and projects stay small and private). Schemas are generated: run `pnpm schema:generate` after editing the type and `schema:check` in CI.
- **Budgets.** `scripts/check-web-budgets.mjs` has a separate "Trace image" bucket (dialog chunk marker `Traced result preview`, worker chunk marker `trace.option-invalid`; 40 KiB gzip together), excluded from the editor-lazy catch-all, with checks that the tracer is not in the shell or the dialog chunk. Angular budgets are unchanged.
- **CLI and MCP.** `apps/cli/src/bitmap-decode.ts` (magic-byte sniff, header size check before any decode, then `png-decode.ts` for PNG incl. Adam7 with `node:zlib` bounded inflate, or the `@jsquash/jpeg` WASM decoder loaded through `codec-wasm.ts`, which embeds the `.wasm` as base64 in the bundle and verifies its SHA-256 pin; bump a pin only with the package version and re-run `pnpm licenses:prod`; WebP goes to `packages/webp-wasm`, a Rust crate around the pure-Rust `image-webp` with a plain exported interface (`input`, `decode`, `width`, `height`, `output`, `output_len`, `release`; no wasm-bindgen). After changing it run `packages/webp-wasm/build-wasm.sh` with Rust 1.99.0 and the `wasm32-unknown-unknown` target, commit `pkg/iconforge_webp_dec.wasm` and update the pin in `codec-wasm.ts`; CI rebuilds and compares it), `trace.ts`, the `trace` command and the `trace_image` tool (`ToolDefinition.needs: 'trace'`; hosts without `AutomationHost.traceImage`, such as WebMCP, neither list nor register it).
- **Tests.** `tests/fixtures/trace/traced-import.test.ts` (strict importer, command, undo/redo, replay, validators), `apps/cli/src/trace.test.ts`, and `tests/fixtures/trace/trace-color.test.ts` (T3: goldens, palette recovery, IoU, strict import), `tests/web/trace.pw.ts` (all three engines: flow, errors, drop and palette, colour mode swatches/exclude/Add/undo/export, 1024 px time budget, axe in both schemes, CSP/Trusted Types listener). `tests/helpers/png.ts` encodes the PNG fixtures.

## Sketch stroke engine

`packages/sketch` (`@iconforge/sketch`, tag `layer:sketch`, Phase 10, D1) turns a freehand stroke into node data in the set's style; decisions, sources, defaults and weaknesses are in [adr/ADR-037-sketch-strokes.md](adr/ADR-037-sketch-strokes.md). `fitStroke(samples, options)` takes pointer samples `{ x, y, t, pressure? }` in icon-grid units and returns `node` (recognised primitive or freehand fit, without `id`), `freehand` (for "undo snap"), `recognized`, `candidates`, `closed`, `snaps` and `stats`. Build options with `sketchStyleFromDesignSystem(designSystem)`, pass `guides: keylineGuides(grid, safeArea, cornerRadius)` and `endpoints: strokeEndpoints(existingNodes)`; each assist (`straighten`, `shapes`, `snap.grid|endpoints|guides`) has `enabled` and a threshold or radius. Insert the result with the `node.add` command (`{ id: uuidV7(), ...result.node }`), one command per stroke.

- **Pure and deterministic.** No dependencies, no DOM, project-model types only (`import type`). The package is under the transcendental-`Math` and `**` lint bans; use dot and cross products, half-angle identities and `Math.sqrt`. Output is quantised to 0.001 and byte-identical for the same samples in any order.
- **Tests.** Stage tests are colocated (`packages/sketch/src/*.test.ts`). `packages/sketch/src/test-recordings.ts` holds the synthetic recordings (fixed-seed PRNG, polynomial sine). `tests/fixtures/sketch/sketch-recordings.test.ts` checks recognition, deviation, node counts, snapping, determinism, golden SVGs (`UPDATE_GOLDENS=1` regenerates; review the diff), strict import of the goldens, `node.add` plus `assertProject` and timing. `node scripts/sketch-eval.mjs <out-dir>` writes `grid.png` (raw grey, fitted black, keylines blue), `evaluation.md` and the bundle size.
- **Changing it.** Bump `SKETCH_VERSION` when output can change, keep every recording's expected kind, and record new sources or departures in ADR-037.

**The Draw screen (D2)** is `apps/web/src/draw-screen.ts`, loaded with `import()` and created with `ViewContainerRef.createComponent` (`#drawHost` in `app.ts`); decisions are in ADR-037 (D2).

- `draw-model.ts` has no Angular or DOM: pointer collection and palm rejection (`StrokeInput`, `clientToGrid`), pen settings to engine options (`sketchOptions`), the edits (`addEdit`, `removeEdit`, `undoSnapEdits`) and eraser hit testing (`hitNodes`). Unit-test behaviour there (`draw-model.test.ts`).
- Edits go through `App.run` (the command queue) into `Workspace.applyDrawEdits`: one edit is one command, several are one transaction and so one undo step. Fit the stroke inside the queued action, against the icon as it is then, so quick strokes join the ones before them.
- `draw-background.ts` keeps the background picture outside the project: header checks from `@iconforge/trace` limits, IndexedDB database `iconforge-draw` (key `projectId/iconId`, bytes and settings in separate stores), memory only if that fails. Do not put it in `ProjectV1`, attachments or recovery data. Its object URL is a reviewed binding in `tests/security/sinks.test.ts`.
- **Budget.** `scripts/check-web-budgets.mjs` has a "Draw screen" bucket (the screen chunk, marker `data-draw-announcement`, plus the sketch engine chunk, marker `keyline-circle`; 40 KiB gzip), with a check that neither is in the shell.
- **Tests.** `draw-model.test.ts`, `draw-background.test.ts` and `tests/web/draw.pw.ts` (all three engines: drawing, undo snap, eraser, guides, background picture, export, touch and pen, axe, CSP and Trusted Types).

**Set tiles and preview (D3)** are part of the same lazy chunk; decisions are in ADR-037 (D3).

- `draw-tiles-model.ts` has no Angular: the starter kits (`STARTER_KITS`, `kitPlan`), `stepIcon`, the strip windowing (`stripWindow`, `revealTile`; `TILE_WIDTH` and `TILE_GAP` must match `draw-screen.scss`) and `iconImage`, the one picture path (renderer, serialiser, `data:` image) for tiles and previews. A kit is a list of names; add one to `STARTER_KITS` (kebab-case, names only, never another set's artwork).
- `draw-tiles.ts` (strip, actions, kit dialog) and `draw-previews.ts` only show the project and emit what was asked; `draw-screen.ts` turns that into commands. A new `[src]` binding must be added to the reviewed list in `tests/security/sinks.test.ts`.
- **Done mark.** `IconV1.done?: true` (schema 1.1), set and cleared with `icon.updateMetadata` (`patch.done: true | null`). `icon.duplicate` drops it. No compiler reads it.
- **Undo across icons.** `App.refresh` calls `DrawScreen.keepIcon()` first, so undoing a kit goes back to the last icon shown instead of leaving the screen. `draw-tiles-model.test.ts` covers kits, done marks (with the archive round trip) and the strip.

**Smooth drawing tools (D4)** are a second lazy chunk (`draw-smooth-tools.ts`, loaded on first use); decisions are in ADR-037 (D4).

- Engine: `packages/sketch/src/mirror.ts` is exported from `@iconforge/sketch`; `curvature.ts` and `relax.ts` only from `@iconforge/sketch/tools`, which keeps them out of the Draw chunk. Do not re-export them from the index.
- `draw-smooth-model.ts` (no Angular) turns gestures into edits: curve draft taps, brush edits, width choices and stroke edits, shape builder edits. `draw-regions.ts` finds and merges regions with a `PaperGeometryEngine`; it runs in `boolean.worker.ts` through `runRegions` in `expert-geometry.ts`. Keep the single `new Worker(...)` expression there, so Paper.js is not bundled twice.
- A new tool: add it to `SmoothTool`, give it a toolbar button and key in `draw-screen.ts`, handle it in `down`, `drag`, `up`, `cancel` and `key`, and draw its overlay with `createElementNS` (no `innerHTML`).
- Budget: "Smooth drawing tools" (marker `data-draw-smooth`, 16 KiB gzip), with a check that it is in neither the shell nor the Draw screen chunk.
- Tests: `packages/sketch/src/d4.test.ts`, `draw-smooth-model.test.ts` and the D4 cases in `tests/web/draw.pw.ts`.

## Licence policy

`scripts/license-policy.json` is the single source. Allowed: MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD, CC0-1.0. `pnpm licenses:prod` checks shipped dependencies (the only exception is the unmodified resvg WASM, MPL-2.0). `pnpm licenses:all` checks the full tree against a reasoned dev-tool exception list (see [adr/WU-38-dev-tree-licences.md](adr/WU-38-dev-tree-licences.md)); a new package under another licence fails CI until listed with a reason. Bundled starter icons are first-party MIT (`apps/web/src/STARTER_ASSETS.md`; regenerate with `node scripts/generate-starter-library.mjs`).

## Extending

**Add a rule.** In `packages/rules/src/index.ts` define a `RuleDefinition` (`code` starting `rule.`, `defaultSeverity`, `description`, `check(project, icon)` returning findings, optionally a fix proposal that yields a `node.update`) and add it to `RULES`. Rules must be pure and deterministic (no transcendental `Math`). Add tests in `index.test.ts`; the CLI, MCP, set overview and Validation dock pick it up through `RULE_CODES`. A fix that applies through `rule.applyFix` must be recomputed from current state.

**Add a command.** Add the payload type and union member in `packages/commands/src/project.ts` (`CommandEnvelopeV1`), implement the reversible handler (`node-ops.ts`, `path-edit.ts`, `recipe-ops.ts` or a new module), add validation, run `pnpm schema:generate`, and test apply, undo, redo and journal replay. Decide whether it needs the confirmation policy (batch/destructive commands for non-UI actors, in `packages/application`). Expose it in the UI through a workspace method and, if useful, a palette entry in `apps/web/src/palette-registry.ts`.

**Add an export profile or target.** Define the profile type in `project-model` (and its schema), write the compiler in `packages/compiler-core/src/<target>-profile.ts` returning a `ProfileBuild` (artifacts plus manifest, sorted, deterministic), dispatch it in `compile.ts` (or the async font path), add golden fixtures under `tests/fixtures/compiler`, a CLI test, and a card in `apps/web/src/export-cards.ts` / wizard. Check byte parity between Node and the browser in `tests/parity`.

**Add an MCP tool.** Add a definition to `TOOLS` in `packages/automation/src/tools.ts` (static description, JSON Schema, annotations, `mutating` flag), implement it in `session.ts`, run `pnpm schema:generate`, and add tests. CLI MCP and WebMCP share it.

## Deployment

`deploy/web` builds the container and the header single source:

- `headers.mjs`: CSP, security headers, cache policy (hashed assets `immutable`; `index.html`, service worker files and manifest `no-cache`), MIME types.
- `generate-nginx.mjs`: renders `nginx.conf` from the headers. After changing `headers.mjs` run `node deploy/web/generate-nginx.mjs` and commit; CI runs it with `--check`.
- `static-server.mjs` / `serve.mjs`: Node stand-in with the same headers: `node deploy/web/serve.mjs dist/web/browser 4200`.
- `Dockerfile`: multi-stage, base images pinned by digest. Builds the app, runs the budgets, then serves with `nginxinc/nginx-unprivileged` (uid 101, port 8080, `/healthz`).

```bash
docker build -f deploy/web/Dockerfile -t iconforge-web .
docker run --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -p 8080:8080 iconforge-web
```

Serve over HTTPS (or `localhost`): the service worker, offline mode and HSTS depend on it. The app makes no network requests beyond its own origin (`connect-src 'self'`); an AI provider would need its origin added to `connect-src`, and none ships.

## Release workflow

`.github/workflows/release.yml` runs on a SemVer tag `vX.Y.Z*`:

1. `verify` re-runs the whole CI workflow.
2. `cli` builds the CLI, assembles `dist/npm-cli` with `scripts/prepare-cli-package.mjs <version>`, and runs `npm publish --provenance` only when the repository variable `RELEASE_PUBLISH` is `true` (needs the `NPM_TOKEN` secret); otherwise a dry run.
3. `image` builds the web image with SBOM and provenance attestations; with `RELEASE_PUBLISH=true` it pushes to GHCR and signs the digest with keyless cosign, otherwise it builds and runs the Trivy scan.
4. `release` creates the GitHub release with generated notes.

No credentials live in the repository. Release signing has not been exercised yet; follow [the release runbook](human-verification/release-runbook.md) (it includes dry runs).

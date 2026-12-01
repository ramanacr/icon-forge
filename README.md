# IconForge

IconForge is a local-first icon-system platform. You design a consistent icon set in the browser (Beginner or Expert mode), validate it against set-wide rules, and compile it deterministically to SVG, sprites, PNG, ICO and icon fonts. The same engine is available from a CLI and an MCP server. Nothing is uploaded: projects live in your browser and in `.iconproj` files you save.

Stack: Angular 22 web app, TypeScript core packages, Rust/WASM stroke outlining, resvg WASM rasteriser, Node CLI.

## Features

- **Beginner and Expert modes.** Beginner offers a starter library (448 original MIT icons in 14 categories), basic shapes and a capability matrix that explains every disabled control. Expert adds paths, Boolean operations, Outline stroke, an SVG source editor, components, variants, Font Lab and recipes. Switch with the Expert mode button or Alt+Shift+E.
- **Rules and validation.** Stroke width, cap, join and miter limit, safe area, grid alignment, corner radius, default paint, naming, duplicate names and open-path fill. Mechanical fixes are previewed and undoable. Make Consistent applies the set style to many icons after a before/after preview.
- **Safe SVG import.** Worker-based XML parser with an allowlist, hard limits and friendly error messages; art is fitted to the set grid and safe area.
- **Exports.** SVG files, SVG sprite (plus usage page), PNG, ICO, icon fonts (OTF, TTF, WOFF2 with CSS and demo page) and the `.iconproj` project file. Every export carries a `manifest.json`; licences and attributions are written to `LICENSES.txt` and `ATTRIBUTIONS.md`. Output is byte-identical between the browser and the CLI.
- **Recipes and AI proposals.** Declarative JSON recipes generate parameterised icons. AI proposals are pasted (or supplied by a provider you register), schema-checked, previewed as a diff and applied only after confirmation. No provider or key ships with the app.
- **CLI.** `iconforge` validates, compiles, imports, fixes and edits `.iconproj` files; JSON and SARIF output; dry-run then confirm for batch changes.
- **MCP server.** `iconforge mcp <project>` exposes tools and resources to an MCP client over stdio, with `--read-only` and a filesystem sandbox.
- **WebMCP (experimental).** The same tools can register in the browser behind a flag (`?webmcp=1`).
- **PWA and offline.** Installable, works offline after first load, update prompt on new versions.
- **Durable saves.** Every committed command is journalled to IndexedDB; single-writer locking across tabs; crash and damaged-journal recovery; Save to file with Ctrl/Cmd+S.

## Quick start

Prerequisites: **Node 24** (`>=24 <25`) and **pnpm 11** (`11.19.0`). Rust 1.99 and wasm-pack are needed only to rebuild the committed outline WASM.

```bash
pnpm install --frozen-lockfile
pnpm --filter @iconforge/web start      # dev server on http://127.0.0.1:4200
```

Production build and local serve (with the production security headers):

```bash
pnpm --filter @iconforge/web build      # output: dist/web/browser
node deploy/web/serve.mjs dist/web/browser 4200
```

Container: `docker build -f deploy/web/Dockerfile -t iconforge-web .` (see the [Developer Guide](docs/DEVELOPER_GUIDE.md#deployment)).

## CLI quick examples

```bash
pnpm --filter @iconforge/cli build      # writes apps/cli/dist/iconforge.mjs
alias iconforge="node $PWD/apps/cli/dist/iconforge.mjs"

iconforge inspect  medical.iconproj
iconforge validate medical.iconproj --format sarif > iconforge.sarif
iconforge compile  medical.iconproj --profile web-svg --out ./dist/icons
iconforge compile  medical.iconproj --profile web-svg --out ./dist/icons --check   # CI drift check
iconforge fix      medical.iconproj --dry-run
iconforge mcp      medical.iconproj --read-only
```

All commands, flags, exit codes and MCP details: [docs/CLI_AND_MCP.md](docs/CLI_AND_MCP.md).

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/web` | Angular 22 editor (PWA, Playwright-tested) |
| `apps/cli` | `iconforge` CLI and stdio MCP server (single bundled file) |
| `packages/project-model` | Project schema, canonical JSON, quantization, migrations |
| `packages/commands` | Typed, reversible project commands |
| `packages/application` | Dispatcher, journal, confirmation policy, queries |
| `packages/editor-core` | Selection, snapping and editor logic with no UI framework |
| `packages/rules` | Validation rules and fix proposals |
| `packages/geometry`, `geometry-paper` | Geometry interface and the Paper.js Boolean adapter |
| `packages/import-svg` | Hardened SVG importer, canvas fitting, source editor parser |
| `packages/outline`, `outline-wasm` | Stroke outlining (Rust/WASM) and its TypeScript adapter |
| `packages/compiler-core` | Export profile compilers, manifests, ZIP packaging, licence analysis |
| `packages/export-svg`, `export-raster`, `export-ico`, `export-font` | Format adapters |
| `packages/recipes` | Recipe schema, evaluator, AI proposal gateway |
| `packages/automation` | CLI/MCP/WebMCP tool session, SARIF |
| `packages/persistence` | `.iconproj` archive, IndexedDB journal, file save |
| `packages/trusted-worker` | Trusted Types worker helper |
| `deploy/web` | Security headers (single source), nginx config, Dockerfile, static server |
| `scripts` | Budgets, licence checks, schema tools, starter library generator |
| `tests` | Playwright and Vitest suites, fixtures |
| `docs` | Documentation and progress records |
| `icon-platform-engineering` | Design authority (specs, ADRs, PRD) |

## Testing

```bash
pnpm typecheck
pnpm lint:boundaries                    # module boundaries + deterministic-math lint
pnpm schema:check
pnpm --filter @iconforge/cli build
pnpm test                               # Vitest (unit, property, fuzz, timezone)
pnpm exec playwright install chromium firefox webkit
pnpm --filter @iconforge/web build
pnpm test:parity                        # Playwright on Chromium, Firefox, WebKit (excludes @perf)
pnpm test:perf                          # budget timings, one worker
pnpm test:devserver                     # ng serve smoke check
```

CI jobs and details are in the [Developer Guide](docs/DEVELOPER_GUIDE.md#testing).

## Status

All roadmap work units (WU-01 to WU-41) are implemented and CI is green on GitHub Actions. What remains needs people, hardware or credentials that automation does not have:

- Native file picker verification on Windows 11 (B-04)
- Moderated usability study (5 of 6 participants, median at most 15 minutes)
- Performance timings on reference hardware
- Manual assistive-technology audit and human penetration test
- Release signing and publishing (workflow exists; needs a tag, `NPM_TOKEN` and `RELEASE_PUBLISH=true`)

Details: [IMPLEMENTATION_STATUS](docs/IMPLEMENTATION_STATUS.md), [BLOCKERS](docs/BLOCKERS.md), [REMAINING_WORK_PLAN](docs/REMAINING_WORK_PLAN.md).

## Documentation

- [docs/README.md](docs/README.md) index
- [User Guide](docs/USER_GUIDE.md)
- [CLI and MCP](docs/CLI_AND_MCP.md)
- [Developer Guide](docs/DEVELOPER_GUIDE.md)
- [Security verification](docs/SECURITY_VERIFICATION.md)
- Design authority: [icon-platform-engineering/](icon-platform-engineering/)

Released under the MIT licence ([LICENSE](LICENSE)).

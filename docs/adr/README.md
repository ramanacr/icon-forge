# Phase 0 spike ADR notes

`TECHNOLOGY_SPIKES.md` requires every Phase 0 spike to end with an ADR note (accept / swap adapter). These notes record the verdicts; the full evidence stays in the linked gate documents and in the conformance suites, which remain in the repository. The design-authority ADRs live in `icon-platform-engineering/adrs/ADR_INDEX.md`.

| Spike | Verdict (2026-11-29) | Note |
| --- | --- | --- |
| S-01 Cross-engine determinism | Accept (local); remote CI run deferred | [S-01](S-01-determinism.md) |
| S-02 Boolean geometry | Accept Paper.js, one recorded limitation | [S-02](S-02-boolean.md) |
| S-03 Stroke outline | Accept Rust/WASM adapter | [S-03](S-03-outline.md) |
| S-04 Raster | Accept resvg WASM | [S-04](S-04-raster.md) |
| S-05 Font | Accept; TTF GO (ADR-023) | [S-05](S-05-font.md) |
| S-06 Storage durability | Accept Dexie + Web Locks; Windows picker deferred | [S-06](S-06-storage.md) |

Phase 0 exit (`RM`): S-01…S-06 are accepted in this container. Two environment deferrals remain and are not adapter questions: the first remote GitHub Actions run (S-01, all gates) and native file-picker behaviour on Windows 11 (S-06, B-04).

## Other decisions

- [WU-38 development dependency licences](WU-38-dev-tree-licences.md) resolves B-07: strict allowlist for shipped code, reasoned exception list plus a full-tree CI gate for dev tools.
- [ADR-028 gradient flattening on import](ADR-028-import-gradient-flattening.md): gradients become one deterministic flat colour (linear-light, offset-weighted) and render-neutral attributes are dropped, each reported; mask/filter and all security rejections stay; `--strict` / `strict: true` keeps the old rejection.
- [ADR-029 StarNG UI kit and inline Phosphor SVG icons (trial)](ADR-029-star-ng-ui-kit-trial.md): `@star-ng/ui` 0.12.0 button and dialog on the top bar and export wizard, icons inlined at build time as static Angular template markup (no font, no runtime markup, strict CSP and Trusted Types untouched), star tokens mapped to our semantic tokens in light and dark; budgets, axe and CSP gates pass; panel-by-panel rollout recommendation.
- [ADR-030 clean-room bitmap tracer](ADR-030-clean-room-tracer.md): `@iconforge/trace` implements Selinger's 2003 Potrace paper from the paper alone, at the user's request (Potrace's code is GPL): pure TypeScript, deterministic, one even-odd SVG path; module-to-section provenance, the clean-room log and the AI training-data caveat; a human patent and legal check is recommended before commercial release. T1 only (package, tests, evaluation); UI integration is T2.
- [ADR-031 plugin SDK and QuickJS sandbox](ADR-031-plugin-sandbox.md): plugins run only in the CLI, in QuickJS compiled to WebAssembly (pinned hash) with no host functions, network, files, clock or randomness; capability manifest, checked output, proposals dry-run unless `--apply`. Supersedes ADR-009 for the CLI.
- [ADR-032 organization policy](ADR-032-organization-policy.md): `iconforge-policy.json`, parsed strictly, checked by `iconforge policy check` on the organization's own CI runner (text, JSON or SARIF); minimum rule severities plus licence, metadata, naming, limit, export and traced-icon checks; nothing hosted.
- [ADR-033 review sidecar](ADR-033-review-sidecar.md): comment threads and approvals in `<project>.review.json`, never in the project; approvals bind to the project's canonical hash and go stale on any edit; `iconforge review status --require-approval` gates CI.
- [ADR-034 release bundles](ADR-034-release-bundles.md): `iconforge release plan|build` writes a versioned folder of built icons with `release.json` and a generated `CHANGELOG.md`; changes found by icon id set the smallest honest semver bump; nothing is published.
- [ADR-035 self-run sync server](ADR-035-sync-server.md): an ASP.NET Core 8 server with no NuGet packages stores whole `.iconproj` archives with SHA-256 ETags and required preconditions (no merging), keeps earlier revisions, hashed bearer tokens and revocable read-only share links; `iconforge sync` is the client and keeps its link in `<project>.sync.json`.
- [ADR-036 desktop shell](ADR-036-desktop-shell.md): Tauri 2 in `apps/desktop` shows the web build in the system webview with no commands, plugins or capabilities; the web CSP minus `upgrade-insecure-requests`; the tracer follows the release rule; crate licences gated; CI builds without installers and checks the window starts; nothing is signed or published.
- [ADR-037 sketch stroke engine](ADR-037-sketch-strokes.md): Phase 10, D1: `@iconforge/sketch` fits freehand strokes (RDP, Schneider cubics, moving-average smoothing, dot/cross corner detection) into model node data in the set style, with straighten, shape recognition and grid/stroke-end/keyline snapping; deterministic with no transcendental `Math`; closed strokes are filled in a filled set.

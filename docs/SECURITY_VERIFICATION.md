# Security and accessibility verification (WU-37)

Status date 2026-11-30. Design authority: `icon-platform-engineering/security/SECURITY_AND_LICENSING.md` (`SEC`) and `ux/WIREFRAMES_AND_DESIGN_SYSTEM.md` (`WF`). This is the threat-model checklist: each `SEC` requirement, the automated evidence, and what only people can verify.

## Threat-model checklist

| Requirement (`SEC`) | Automated evidence | Result |
| --- | --- | --- |
| SVG parsed by a non-DOM parser in a worker; DOCTYPE, entity declaration, processing instruction rejected | `tests/fixtures/import/corpus.ts` (26 reject fixtures with pinned codes and positions), `tests/import/corpus.pw.ts` (real module worker under CSP, 3 engines), `tests/security/fuzz.test.ts` (arbitrary text and spliced hostile snippets) | pass |
| `script`, `on*`, `foreignObject`, `image`, `style` with `@import`/`url()`, external `href`, `javascript:`, `data:`, animation, `filter`, `mask` rejected | same corpus; the fuzz property proves no successful import carries any of them | pass |
| `use`/`symbol` depth 8, 2,000 expanded nodes, cycles | corpus plus fuzz (2^n reuse chains of 9 to 30 levels, cycles) end in an `import.*` code in under 2 s | pass |
| Limits: 2 MB, 5,000 elements, 200,000 path chars, coordinates 1e6, nesting 32, 2 s worker timeout | corpus, `tests/import/s07.pw.ts` (worker terminated on overrun), fuzz boundary properties | pass |
| Imported content never inserted into the live DOM | `tests/security/sinks.test.ts`: no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, string timers, `bypassSecurityTrust*`, `srcdoc`, `DOMParser`, inline handler attributes or `javascript:` anywhere in `apps/web/src` and `packages/*/src`; the five URL-valued bindings are pinned (all app-built SVG data URIs or blob URLs); the canvas is built with `setAttribute` | pass |
| Live SVG editor uses the same pipeline | `apps/web/src/svg-source.test.ts`, `tests/fixtures/import/source-editor.test.ts` | pass |
| Archives: entry count, per-entry and total size, 100:1 ratio, absolute/`..`/backslash/drive/duplicate/case-colliding names, symlinks, nested archives, checked before decompression | `packages/persistence/src/project-archive.test.ts`, `tests/archive/s09.pw.ts` (3 engines), `tests/security/fuzz.test.ts` (random bytes, byte flips, truncation, hostile names, bombs, 10,001 entries) | pass; **fixed:** damaged deflate data surfaced the raw `unexpected EOF`, now `project-archive.corrupt` |
| Hostile project JSON | `packages/project-model` conformance and migration corpus, fuzz of 300+ random deletions, type swaps and extra fields (always a `TypeError`, never a silent pass) | pass |
| Fonts: parsed only for verification, names never influence paths | `tests/font/*`, export path allowlist in `compiler-core` | pass |
| MCP and CLI path sandbox | `apps/cli/src/cli.test.ts` and `mcp.test.ts` (traversal, absolute paths, symlinks, NUL, extension, size, atomic output), plus the fuzz property: any string resolves inside the real root or is a `CliError` | pass; **fixed:** over-long or non-directory components leaked a raw errno (`ENAMETOOLONG`); every non-ENOENT/ENOTDIR error is now `sandbox.path-invalid` |
| MCP tool descriptions static; results as data; dry-run then confirm for batches; `--read-only` | `apps/cli/src/mcp.test.ts`, `packages/automation/src/session.test.ts` | pass |
| CSP: `'wasm-unsafe-eval'` only, no `'unsafe-eval'`, no inline script, Trusted Types enforced, no `default` policy | `tests/deploy/headers.test.ts` (directive-for-directive equality with the normative block), `tests/deploy/trusted-worker.test.ts`, `tests/pwa/pwa.pw.ts` (no violations at startup, `default` policy and string/blob worker URLs refused), `tests/security/sinks.test.ts` (built `index.html` has no inline script or handler) | pass (B-12 closed) |
| Additional headers (COOP, CORP, nosniff, Referrer-Policy, Permissions-Policy, HSTS) | `tests/deploy/headers.test.ts`, `tests/pwa/pwa.pw.ts` against the served build and nginx | pass |
| Local-first: nothing uploaded | `tests/security/sinks.test.ts`: no remote origins or `fetch('https://...')` in product code; CSP `connect-src 'self'` | pass |
| Supply chain: frozen lockfile, licence policy, SBOM, vulnerability and secret scanning | `licenses:prod`, `licenses:all`, `sbom:prod`, `pnpm audit --prod` (0 advisories), `pnpm audit --audit-level=high`, OSV-Scanner with `osv-scanner.toml`, `scripts/scan-secrets.mjs --history` (CI `foundations` job) | pass; **fixed:** see below |
| WASM pinned by SHA-256 | `OUTLINE_WASM_SHA256`, `WOFF2_WASM_SHA256` checked before use, resvg hash-verified in the compiler worker | pass |
| Release signing, SLSA provenance, container scan | `.github/workflows/release.yml` (cosign, attestations, Trivy); runs only on a tag with `RELEASE_PUBLISH=true` | not exercised here (needs a remote run) |

### Findings fixed in this unit

1. **Known vulnerabilities in shipped dependencies.** `pnpm audit --prod` reported 28 advisories (9 high): Angular 22.0.0 (i18n XSS via event-handler attributes, sanitisation bypass via host bindings, HttpTransferCache and service-worker redirect issues), `fflate` 0.8.2 (`unzipSync` can loop forever on a malformed ZIP, directly on the hostile-archive path), and the MCP SDK's transitive HTTP stack (`hono`, `@hono/node-server`, `body-parser`, `zod`, `qs`, `ajv`, `fast-uri`, `ip-address`; the stdio server never loads them). Angular is now 22.3.0, `fflate` 0.8.3, and `pnpm-workspace.yaml` `overrides` pin patched floors for the transitive packages. Production audit: no known vulnerabilities. Dev tooling: two moderate advisories remain (`glob` via ts-json-schema-generator, `minimatch` via nx) that need a major-version jump the tools do not accept; they are exempted in `osv-scanner.toml` until 2027-03-01 with reasons.
2. `decodeProjectArchive` leaked raw library messages for damaged data (see table).
3. `Sandbox.resolve` leaked raw errno errors (see table).
4. The licence gate rejected the SPDX expression `(Apache-2.0 AND BSD-3-Clause)` that Angular 22.3 pulled in (`@bufbuild/protobuf`, dev only); it now evaluates `AND`/`OR` expressions term by term (anything with parentheses inside is still refused).

## Accessibility (WCAG 2.2 AA)

Automated, `tests/web/a11y-sweep.pw.ts`, Chromium, Firefox and WebKit:

- **axe 4.13 with the `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` tags over 28 labelled states**: home without a project; empty project; empty icon; six shapes; a selected shape (inspector); starter library; grid toggled; batch style preview; set overview; export wizard (default plus each enabled target); command palette; Expert mode with inspector and dock; all eight dock tabs; home with a project; a 390 px narrow viewport (preview-only mode); a 320 px reflow viewport. Earlier suites (`m1`, `expert`, `font-lab`, `palette-components`) keep their own axe checks on recovery, read-only and update states.
- **Keyboard-only flow**: Tab traversal of the whole page (every stop is visible and shows a focus indicator, no trap, the cycle closes); create project, add icon, add shape, select a layer, nudge it with the arrow keys, Undo, Delete from the layer row, all without a pointer; the modal export dialog traps Tab, closes on Escape and returns focus to its opener; the command palette opens from the keyboard shortcut with focus in its combobox; the Expert dock tabs follow the WAI-ARIA tabs pattern (arrows, Home, End, roving `tabindex`); the set-overview grid is a focusable group.

What automation cannot judge (still required before claiming conformance): meaningful reading order and focus order across the whole workflow, the quality of accessible names and live-region announcements in a real screen reader, drag-only alternatives for every pointer gesture (canvas drags have keyboard equivalents for move and nudge; resize and path-node handles are exercised through the numeric inspector, which is the documented non-drag alternative), colour contrast of canvas content and states axe cannot compute, 200 % and 400 % text zoom, Windows High Contrast, and reduced-motion behaviour.

## Deferred (needs people or hosts that do not exist in this environment)

| Item | Why deferred | What it blocks |
| --- | --- | --- |
| Manual assistive-technology audit: NVDA and JAWS with Firefox/Chrome on Windows 11, VoiceOver with Safari, Switch Control or dictation spot checks; magnification and High Contrast review | Needs the software, a Windows/macOS host and a trained reviewer | A WCAG 2.2 AA conformance claim; automated checks are necessary, not sufficient |
| Independent penetration test (hostile `.iconproj`/SVG corpus beyond the fuzz seeds, CSP bypass attempts, service-worker and update-flow abuse, supply-chain review of the release pipeline) | Needs an external tester and a deployed target | Security sign-off for V1 release |
| Longer fuzz soak | `FUZZ_RUNS=100000 pnpm exec vitest run tests/security` (CI runs 150 to 300 runs per property with a fixed seed so results are reproducible) | Nothing; run before a release candidate |
| First remote CI run of the new `perf` job, OSV-Scanner action and secret-scan step | Needs a push to GitHub Actions | CI evidence only |

# WU-38 — Licence policy for the development dependency tree (resolves B-07)

Status: accepted (2026-11-30). Scope: `SEC` "Supply chain" ("allowlist: MIT, ISC, BSD-2/3, Apache-2.0, MPL-2.0 for unmodified WASM modules, 0BSD, CC0; copyleft beyond that requires an ADR").

## Finding
`pnpm licenses list` over the full installed tree (681 packages, 2026-11-30) has 17 packages outside that allowlist, all reachable only from development tooling. None is in the production report (113 packages) or in any shipped artifact (web bundle, CLI bundle, container image):

| Licence | Packages | Reached through |
| --- | --- | --- |
| MPL-2.0 | `axe-core`, `lightningcss` and its platform binaries | accessibility tests; Vite inside Angular build and Vitest |
| BlueOak-1.0.0 | `chownr`, `glob`, `isexe`, `lru-cache`, `minimatch`, `minipass`, `minipass-flush`, `path-scurry`, `tar`, `yallist` | npm/pnpm tooling, schema generation (`ts-json-schema-generator`), Nx |
| Python-2.0 | `argparse` | `js-yaml` under ESLint and Nx |
| CC-BY-4.0 / CC-BY-3.0 | `caniuse-lite`, `spdx-exceptions` | Browserslist data (Angular/Babel); SPDX data (npm packaging) |

## Options
1. Replace every package. Rejected: each sits under Angular's build, Vite/Vitest, Nx, ESLint or npm tooling; replacing them means replacing the toolchain, and `axe-core` has no equivalent engine. No single top-level swap clears more than a few entries.
2. Treat the whole dev tree as exempt. Rejected: a blanket exemption would also hide a copyleft package that later enters through a tool.
3. **Chosen: scope the strict allowlist to what ships, and gate the full tree against a reasoned exception list.**

## Decision
- Anything shipped (production report) must satisfy the strict allowlist plus the single existing exception (`@resvg/resvg-wasm`, MPL-2.0, unmodified WASM). Unchanged; CI runs `pnpm licenses:prod`.
- Non-shipped development tools may additionally use the licences listed above, only for the named packages, recorded with a reason in `scripts/license-policy.json` (`devExceptions`). Rationale: the permissive ones (BlueOak-1.0.0, Python-2.0) carry no copyleft; the CC-BY entries are data files with attribution-only terms; the MPL-2.0 ones are file-level copyleft that only applies to modified MPL files or to redistribution, and we modify and redistribute neither.
- CI runs `pnpm licenses:all` over the whole installed tree. A new package under any licence outside the allowlist, or a package under an excepted licence that is not named in the policy, fails the build until a reviewer adds a replacement or a reasoned exception. Platform binaries of `lightningcss` match by name pattern so other CI platforms do not trip it.
- Moving a package from dev to production (for example bundling a dev tool) re-applies the strict rule; the production gate has no dev exceptions (`tests/licenses/policy.test.ts`).
- Revisit when Angular/Vite drop `lightningcss` or `caniuse-lite` changes licence, and on each major toolchain upgrade.

Evidence: `docs/DEPENDENCY_LICENSE_AUDIT.md` (original audit), `scripts/check-prod-licenses.mjs`, `scripts/license-policy.json`.

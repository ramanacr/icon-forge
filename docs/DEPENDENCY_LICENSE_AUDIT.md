# Development dependency licence audit

Checked on 2026-10-06 with the pinned pnpm lockfile and `pnpm licenses list --json`. The existing CI check uses `--prod` and passes its 20 reported production packages. The complete installed tree has these entries outside the policy in `icon-platform-engineering/security/SECURITY_AND_LICENSING.md`:

| Licence | Packages and versions | Dependency path / role |
| --- | --- | --- |
| MPL-2.0 | `axe-core@4.13.0` | Direct development dependency for accessibility tests. |
| MPL-2.0 | `lightningcss@1.33.0`, `lightningcss-linux-x64-gnu@1.33.0` | Vite through Angular build and Vitest; CSS build tooling. |
| Python-2.0 | `argparse@2.0.1` | `js-yaml` through ESLint; `@zkochan/js-yaml` through Nx. |
| CC-BY-4.0 | `caniuse-lite@1.0.30001814` | Browserslist through Angular build and Babel. |
| CC-BY-3.0 | `spdx-exceptions@2.5.0` | SPDX parser through npm package tooling (`pacote`). |
| BlueOak-1.0.0 | `chownr@3.0.0`, `glob@13.0.6`, `isexe@4.0.0`, `lru-cache@11.5.3`, `minimatch@10.2.5`, `minipass@7.1.3`, `minipass-flush@1.0.7`, `path-scurry@2.0.2`, `tar@7.5.22`, `yallist@5.0.0` | Build, schema generation and npm package tooling; `glob` is directly reachable through `ts-json-schema-generator`. |

`@resvg/resvg-wasm@2.6.2` is also reported as MPL-2.0 but is the existing, explicitly permitted unmodified WASM-module exception. The entries above are development-only according to the production licence report. That distinction does not itself amend the documented allowlist, which does not exempt development tools.

The build stack currently requires Angular, Vite/Vitest, Nx, ESLint and schema generation, so changing one top-level package would not remove all of these paths. B-07 remains open. A decision must either replace each disallowed dependency with allowed-licence equivalents or record an ADR that explicitly defines how non-shipped development tools are treated, including the MPL-2.0 tools, before the full installed tree can be called compliant. Keep the production gate active in the meantime; do not represent it as a full-tree pass.

**Resolved 2026-11-30 (WU-38):** see [the ADR](adr/WU-38-dev-tree-licences.md). Replacement was not practical; the strict allowlist applies to everything that ships, development tools are covered by a reasoned exception list in `scripts/license-policy.json`, and CI (`pnpm licenses:all`) checks the full installed tree against it.

## Production additions: CLI image decoders (2026-12-11)

`apps/cli` (the `iconforge` CLI and MCP server, never the browser app) gained three production packages for `trace` and `trace_image`. All are pinned exactly, were published well before the pnpm release-age window (no `minimumReleaseAgeExclude` entry needed), and `pnpm licenses:prod` (122 packages) and `pnpm licenses:all` (634 packages) pass with no policy exception.

| Package | Version | Licence | Role |
| --- | --- | --- | --- |
| `@jsquash/jpeg` | 1.6.0 | Apache-2.0 | JPEG decode (mozjpeg/libjpeg-turbo compiled to WASM). |
| `@jsquash/webp` | 1.5.0 | Apache-2.0 | WebP decode (libwebp compiled to WASM). |
| `wasm-feature-detect` | 1.10.1 | Apache-2.0 | Transitive; used by the packages' encode paths only. |

Embedded codec licences (`codec/LICENSE.codec.md` in each package): mozjpeg and libjpeg-turbo are IJG/BSD-3-Clause/zlib, libwebp is BSD-3-Clause; all are on the allowlist.

**Supply chain.** Only the two decoder `.wasm` files are used (encoders are tree-shaken out of the bundle). `apps/cli/src/codec-wasm.ts` pins their SHA-256 (`mozjpeg_dec.wasm` `a7c4b121...62d3e`, `webp_dec.wasm` `30fb52fa...2f344`) and refuses to compile a module that does not match, whether embedded in the bundle or loaded from `node_modules`. The CLI bundle grew by about 0.5 MB.

**Known caveat.** The embedded libwebp is v1.0.2 (2019) and predates the CVE-2023-4863 heap-overflow fix. It runs inside a WebAssembly instance, so corruption cannot reach the host process; the exposure is a wrong decode or a crash of that decode, which the CLI reports as `trace.decode-failed`. The header size is checked against the 4096 by 4096 and 20 MiB limits before the decoder runs, and the decoded size must match the header. If a newer maintained WebAssembly build of libwebp appears with a permissive licence, upgrade the pin and re-run `tests/fixtures/trace/images` tests.

**Rejected alternatives.** `@stacksjs/ts-webp` (pure TypeScript; its lossless decode was wrong on a test image), `@nktkas/webp` (lossless only), `jpeg-js` (unmaintained).

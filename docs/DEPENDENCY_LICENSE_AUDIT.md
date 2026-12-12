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

## Production additions: CLI image decoder (2026-12-11)

`apps/cli` (the `iconforge` CLI and MCP server, never the browser app) gained one production package for `trace` and `trace_image`. It is pinned exactly, was published well before the pnpm release-age window (no `minimumReleaseAgeExclude` entry needed), and `pnpm licenses:prod` (120 packages) and `pnpm licenses:all` (632 packages) pass with no policy exception.

| Package | Version | Licence | Role |
| --- | --- | --- | --- |
| `@jsquash/jpeg` | 1.6.0 | Apache-2.0 | JPEG decode (mozjpeg/libjpeg-turbo compiled to WASM). No other package is added to the tree. |

Embedded codec licences (`codec/LICENSE.codec.md` in the package): mozjpeg and libjpeg-turbo are IJG/BSD-3-Clause/zlib, on the allowlist.

**Supply chain.** Only the decoder `.wasm` is used (the encoder is tree-shaken out of the bundle). `apps/cli/src/codec-wasm.ts` pins its SHA-256 (`mozjpeg_dec.wasm` `a7c4b121...62d3e`) and refuses to compile a module that does not match, whether embedded in the bundle or loaded from `node_modules`.

**WebP decoder in the CLI and MCP (2026-12-12; replaces the decision below).** `packages/webp-wasm` is our own small Rust crate, compiled to a 173 KB WebAssembly module (62 KB gzip) with no imports and no JavaScript glue, around the pure-Rust `image-webp` decoder. It contains no libwebp code, so CVE-2023-4863 and other libwebp memory-safety bugs do not apply, and `image-webp` forbids `unsafe` code. The Rust crates in `packages/webp-wasm/Cargo.lock` (pinned, `cargo build --locked`):

| Crate | Version | Licence (chosen) | Role |
| --- | --- | --- | --- |
| `image-webp` | 0.2.5 | MIT OR Apache-2.0 (MIT) | WebP decode (VP8 lossy, VP8L lossless, alpha, extended format); `#![forbid(unsafe_code)]` |
| `byteorder-lite` | 0.1.0 | Unlicense OR MIT (MIT) | Byte-order reads for `image-webp` |
| `quick-error` | 2.0.1 | MIT/Apache-2.0 (MIT) | Error types for `image-webp` |

All are on the allowlist. The module is built reproducibly by `packages/webp-wasm/build-wasm.sh` (Rust 1.99.0, paths remapped); CI rebuilds it and fails if it differs from the committed `pkg/iconforge_webp_dec.wasm`, and `apps/cli/src/codec-wasm.ts` pins its SHA-256 (`d7487a62...a63a91`). It is embedded in the CLI bundle only when the tracer is built in. Lossless WebP decodes to exactly the source pixels; lossy WebP is within 8 levels per channel of libwebp 1.6.0's output on the fixtures. Animated WebP is refused.

**Earlier decision: no WebP decoder in the CLI and MCP (2026-12-11, superseded 2026-12-12).** A first version also shipped `@jsquash/webp` 1.5.0 (Apache-2.0, with `wasm-feature-detect` 1.10.1). It was removed on the user's decision because its embedded libwebp is v1.0.2 (2019), which predates the CVE-2023-4863 heap-overflow fix. A WebAssembly instance would have confined memory corruption to itself, but the project does not want to ship a known-vulnerable image library on a path that reads untrusted files. WebP files are still recognised by their first bytes and refused with "WebP is not supported by the CLI yet; convert to PNG or JPEG, or use the web app's Trace image" (the web app uses the browser's own patched decoder). Other options were rejected: `@stacksjs/ts-webp` (pure TypeScript; its lossless decode was wrong on a test image) and `@nktkas/webp` (lossless only). The deferred item is done by the pure-Rust decoder above.

## Production additions: CLI plugin sandbox (2026-12-12)

`apps/cli` (never the browser app) gained the QuickJS sandbox that runs plugins ([ADR-031](adr/ADR-031-plugin-sandbox.md)), added at the user's request. All three packages are pinned exactly and were published on 2026-02-16, well before the pnpm release-age window.

| Package | Version | Licence | Role |
| --- | --- | --- | --- |
| `quickjs-emscripten-core` | 0.32.0 | MIT | Loads a QuickJS WebAssembly build and runs code in it |
| `@jitl/quickjs-wasmfile-release-sync` | 0.32.0 | MIT | The release QuickJS build as a separate `.wasm` file (QuickJS itself is MIT) |
| `@jitl/quickjs-ffi-types` | 0.32.0 | MIT | Types and constants shared by the two above |

**Supply chain.** Only the release module `emscripten-module.wasm` is used. It is embedded in the single-file CLI and `apps/cli/src/plugin-sandbox.ts` pins its SHA-256 (`105c3bed...72232`), refusing to compile a module that differs.

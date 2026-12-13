# ADR-036: Desktop shell with Tauri

- Status: accepted (2026-12-13)
- Context: post-V1 "Later" list, "optional desktop shell" (PRD §Later). The user chose Tauri over Electron and over leaving the item
  out (the editor already installs from the browser as an offline app). As with the rest of the Later list, nothing is released,
  signed or published.

## Decision

1. **Tauri 2, in `apps/desktop`.** The system webview shows the same editor build as the web app (`dist/web/browser`), embedded in
   one binary. Tauri over Electron: the binary is about a tenth of the size because it carries no Chromium of its own, and the
   repository already builds Rust (`packages/outline-wasm`).
2. **A window and nothing else.** No Tauri commands, plugins or capabilities, and `withGlobalTauri` is off, so the page has no API
   beyond what a browser page has: no file-system, shell, dialog or updater access. Opening and saving use the editor's existing
   browser flows (the File System Access API where the webview has it, otherwise the download and upload fallback). Adding a native
   power is a new decision with its own capability file.
3. **The web CSP, unchanged except for `upgrade-insecure-requests`.** `tauri.conf.json` carries `contentSecurityPolicy` from
   `deploy/web/headers.mjs` without that directive, because the Windows webview serves the app from `http://tauri.localhost` and the
   upgrade would break every request. Trusted Types stay required. A test keeps the two in step.
4. **The tracer follows the release rule.** The build step (`apps/desktop/build-web.mjs`) leaves the clean-room tracer out unless
   `ICONFORGE_TRACER=on`, the same switch the release workflow sets from `TRACER_RELEASE_APPROVED`, and checks that none of its code
   is bundled when it is out.
5. **Crate licences are gated like npm ones.** `scripts/check-desktop-licenses.mjs` checks every crate in `Cargo.lock` against
   `scripts/license-policy.json` (`desktopCrates`): Zlib and Unicode-3.0 are allowed, and five MPL-2.0 crates inside Tauri (Servo's
   CSS parser and a directories helper) are listed exceptions, compiled unmodified.
6. **CI builds and starts it.** The `desktop` job installs WebKitGTK, checks crate licences and formatting, runs
   `tauri build --no-bundle -- --locked` (no installers) and checks that the window stays up for 20 seconds under Xvfb.

## Consequences

- Only Linux is built in CI. Windows and macOS build from the same sources (`pnpm --filter @iconforge/desktop build`) but are not
  checked on every change.
- No installers, code signing, auto-update or store listing. Each is a release decision, and signing needs certificates.
- The service worker may not register under the custom `tauri://` scheme (Linux and macOS); the app is embedded in the binary, so offline use does not depend on it.
- The editor itself is not changed: anything that works in the system webview's browser engine works here, and nothing more.

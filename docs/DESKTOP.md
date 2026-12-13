# Desktop app (Tauri)

`apps/desktop` wraps the web editor in a native window with [Tauri 2](https://tauri.app). It shows the same build as the web app,
embedded in one binary, and gives the page no extra powers ([ADR-036](adr/ADR-036-desktop-shell.md)). Nothing is released, signed
or published: you build it yourself.

## Build

1. Install Rust (stable) and Tauri's system prerequisites for your platform
   (<https://tauri.app/start/prerequisites/>). On Ubuntu 24.04:
   `sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libxdo-dev libssl-dev`.
2. From the repository root: `pnpm install`, then `pnpm --filter @iconforge/desktop build`.
3. The binary is `apps/desktop/src-tauri/target/release/iconforge-desktop` (`.exe` on Windows).

The build step builds the editor first. The clean-room tracer is left out unless you set `ICONFORGE_TRACER=on`, the same rule as the
release workflow.

`pnpm --filter @iconforge/desktop build` makes no installers. For a `.deb`, `.msi` or `.dmg`, run
`pnpm --filter @iconforge/desktop exec tauri build` yourself; signing and notarizing are up to you.

## Develop

`pnpm --filter @iconforge/desktop dev` starts the Angular dev server and opens the window on it, with live reload.

## What it can and cannot do

- Everything the editor does in the system webview's engine (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux).
- Opening and saving files use the editor's browser flows; where the webview has no File System Access API, saving downloads a file.
- No file-system, shell, dialog or update access from the page: there are no Tauri commands, plugins or capabilities.
- Projects are kept in the webview's own storage for this app, separate from any browser's.

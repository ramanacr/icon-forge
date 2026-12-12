# ADR-031: plugin SDK 0.1, run by the CLI in a QuickJS sandbox

Status: accepted, 2026-12-12. Supersedes ADR-009 ("third-party plugin runtime deferred beyond V1") for the CLI only; the editor still runs no third-party code.

## Context
The roadmap's Later list includes a plugin SDK. The security baseline (`icon-platform-engineering/security/SECURITY_AND_LICENSING.md`, "Plugins") asks for capability-based permissions, a versioned SDK, an isolated sandbox and no implicit network or filesystem access. The user chose to build the Later items as code people run themselves, with nothing hosted, released or published, and approved adding QuickJS for the sandbox (2026-12-12).

Node's own options do not give that isolation: `node:vm` is documented as not a security boundary, a worker thread has full Node access, and the permission model (`--permission`) does not restrict the network.

## Decision
- **Where plugins run.** Only in the CLI, as `iconforge plugin run <plugin-dir> <project>`. The browser editor, the MCP server and WebMCP do not load plugins. The SDK package (`packages/plugin-sdk`, tag `layer:plugin-sdk`, depends only on the model) holds the contract; the runtime lives in `apps/cli/src/plugin-sandbox.ts`.
- **Sandbox.** QuickJS compiled to WebAssembly (`quickjs-emscripten-core` and `@jitl/quickjs-wasmfile-release-sync`, both 0.32.0, MIT), pinned exactly in the CLI only. The release build's `.wasm` is embedded in the single-file CLI and its SHA-256 is pinned in `plugin-sandbox.ts`, like the codecs (ADR-030), so a changed package or a damaged embed is refused. No host function is exposed: the project and the manifest's capabilities go in as JSON literals in a prelude script, and the plugin's output comes back as one JSON string. A plugin therefore has no network, files, modules, process, timers, clock (`Date` is removed) or random numbers (`Math.random` throws), so a run is repeatable.
- **Limits.** 32 MiB of memory, 512 KiB of stack, 2 seconds of wall time (interrupt handler), a 1 MiB script, a 4 MiB output; at most 1000 diagnostics, 100 proposals and 200 log lines.
- **Capabilities.** `project.read` (a deeply frozen copy of the project), `diagnostics.report` and `commands.propose`. Calling an API whose capability the manifest did not ask for throws inside the plugin, and the host refuses such output again.
- **Output checks.** Diagnostic codes become `plugin.<id>.<code>`; locations must name icons and layers that exist. Proposals are limited to commands that edit or add (`PROPOSABLE_COMMANDS`): no removals, source replacement, export-profile changes, history or project creation.
- **Applying.** Proposals are only tried as dry runs unless the person passes `--apply`. Applied proposals go through the ordinary command path one by one, as actor `cli` with id `plugin:<id>` (no new actor kind, so the command schema is unchanged), each its own undoable step; the first rejection stops the rest.
- **Manifest.** `iconforge-plugin.json`, SDK version `0.1`; unknown keys are refused so a later SDK version is never half-read. `main` must be a relative `.js` path inside the folder; the CLI resolves links and refuses a script outside the folder.

## Not done
No signing, no plugin registry or install command, no network capability, no UI. Signed distribution for enterprise stays future work and would need its own decision.

## Consequences
The CLI bundle grows by the QuickJS module (about 490 KB of WASM, base64 in the bundle). The editor bundle is unchanged. Dependency and licence records: [DEPENDENCY_LICENSE_AUDIT.md](../DEPENDENCY_LICENSE_AUDIT.md). Author guide: [PLUGIN_SDK.md](../PLUGIN_SDK.md).

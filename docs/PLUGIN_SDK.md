# IconForge plugin SDK 0.1

A plugin is a folder with a manifest and one JavaScript file. The `iconforge` CLI runs it against a project in a sandbox: it can read the project, report diagnostics and propose edits, and nothing else. Nothing is installed or downloaded; you run plugins from a folder on your own machine. The design is recorded in [ADR-031](adr/ADR-031-plugin-sandbox.md).

## Try the example

```sh
pnpm --filter @iconforge/cli build
node apps/cli/dist/iconforge.mjs plugin check examples/plugins/tag-check
node apps/cli/dist/iconforge.mjs plugin run examples/plugins/tag-check my-set.iconproj
node apps/cli/dist/iconforge.mjs plugin run examples/plugins/tag-check my-set.iconproj --apply
```

The example reports icons with no tags and proposes a tag for each. Without `--apply` the proposals are only tried; with it they are applied as normal, undoable commands.

## The manifest: `iconforge-plugin.json`

```json
{
  "sdkVersion": "0.1",
  "id": "acme.naming",
  "name": "Acme naming check",
  "version": "1.0.0",
  "main": "plugin.js",
  "capabilities": ["project.read", "diagnostics.report"],
  "description": "Optional, up to 500 characters."
}
```

- `id`: lower-case dotted name, up to 64 characters. Every diagnostic code is reported as `plugin.<id>.<code>`.
- `version`: semantic version.
- `main`: a relative `.js` path inside the folder (no `..`, no absolute path, no link that leads outside).
- `capabilities`: any of `project.read`, `diagnostics.report`, `commands.propose`. Ask only for what the plugin uses.
- Unknown keys are refused.

## The script

The script runs once, top to bottom, synchronously, as strict-mode JavaScript. It sees one global, `iconforge`. For completion in an editor, add `/// <reference path=".../packages/plugin-sdk/iconforge-plugin.d.ts" />`.

| API | Needs | What it does |
| --- | --- | --- |
| `iconforge.project` | `project.read` | The project document (format 1.1), deeply frozen. |
| `iconforge.report({ code, message, severity?, iconId?, nodeId? })` | `diagnostics.report` | Adds a diagnostic. `severity` is `info`, `warning` (default) or `error`. `iconId` and `nodeId` must exist in the project. |
| `iconforge.propose({ type, payload, summary? })` | `commands.propose` | Proposes one command (see below). |
| `iconforge.log(...parts)` | nothing | A log line, shown with `--verbose`. |
| `iconforge.sdkVersion`, `pluginId`, `capabilities` | nothing | Read-only facts about the run. |

Proposable commands: `icon.rename`, `icon.updateMetadata`, `node.add`, `node.update`, `node.reorder`, `path.editSegments`, `selection.transform`, `selection.transformMany`, `set.applyStyle`, `rule.applyFix`, `token.upsert`, `variant.add`, `variant.update`. `iconforge schemas --command <type>` prints each payload's schema. Every proposal is checked by the command validator; one that fails is reported as rejected and, with `--apply`, stops the ones after it.

## The sandbox

- No network, files, modules, `process`, timers or WebAssembly; `Date` is removed and `Math.random` throws, so the same plugin on the same project always gives the same result.
- 32 MiB of memory, 2 seconds, a 1 MiB script, a 4 MiB output, at most 1000 diagnostics, 100 proposals and 200 log lines. Going over any limit fails the run with a `plugin.*` code; nothing is cut silently.

## Running

```
iconforge plugin check <plugin-dir>
iconforge plugin run <plugin-dir> <project> [--apply] [--fail-on info|warning|error] [--verbose] [--json]
```

Exit codes: 0 when nothing reaches `--fail-on` (default `error`) and no proposal was rejected, 1 otherwise or when the plugin fails (`plugin.failed`, `plugin.time-limit`, `plugin.memory-limit`, `plugin.output.*`, `plugin.capability.missing`, `plugin.proposal.type`), 2 for invalid input such as a bad manifest (`plugin.manifest.invalid`) or a script outside the folder (`plugin.main.outside`).

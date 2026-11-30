# icon-forge
Local-first icon-system platform: design consistent icon sets in Beginner or Expert mode, validate them against set-wide rules, and compile deterministically to SVG, sprites, PNG, ICO and icon fonts. Angular + TypeScript core, Rust/WASM geometry, CLI and MCP automation.

## Phase 1 browser editor

With Node 24 and pnpm 11, run `pnpm install --frozen-lockfile` and `pnpm --filter @iconforge/web start`. Open the local address printed by Angular. The current walking skeleton creates a project and icons, adds rectangles, ellipses and lines, selects and drags shapes with whole-unit snapping, groups layers, edits fill color and stroke width, undoes and redoes edits, saves each committed command to IndexedDB, and exports the active icon through the deterministic SVG profile compiler. Focus a layer and use the arrow keys to move it one icon unit at a time, or enter an exact X/Y position in the inspector. Grid and safe-area guides can be toggled without changing the export. A second tab opens read-only until you take over editing; a damaged journal tail offers explicit recovery of valid edits. Phone-sized touch screens show a preview-only state. The project list is local to this browser profile; export an SVG for a shareable artifact.

Run `pnpm --filter @iconforge/cli build` and `pnpm --filter @iconforge/web build` before `pnpm exec playwright test tests/web/m1.pw.ts --project=chromium`. The production build keeps the initial JavaScript shell below the documented 500 KB budget.

## Phase 1 SVG CLI preview

With Node 24 and pnpm 11, run `pnpm install --frozen-lockfile` and `pnpm --filter @iconforge/cli build`. Then compile a `.iconproj` with a saved SVG export profile:

```text
node apps/cli/dist/iconforge.mjs compile ./medical.iconproj --profile web-svg --out ./dist
node apps/cli/dist/iconforge.mjs compile ./medical.iconproj --profile web-svg --out ./dist --check
```

Compilation writes one SVG per icon and `manifest.json` into a new output directory. `--check` compares existing files with a fresh deterministic build and leaves them untouched. Phase 0 conformance gates remain open; see [implementation status](docs/IMPLEMENTATION_STATUS.md).

## Command line and MCP server

The CLI works on `.iconproj` files and follows `specs/AUTOMATION_CONTRACT.md`. Build it with `pnpm --filter @iconforge/cli build`, then run `node apps/cli/dist/iconforge.mjs <command>`:

```text
iconforge validate <project> [--format text|json|sarif] [--fail-on info|warning|error]
iconforge compile  <project> --profile <name> --out <dir> [--check]     # alias: export; svg, sprite, png, ico, font
iconforge inspect  <project>                                            # summary, icons, profiles
iconforge query    <project> <type> [--params '<json>']                 # project.summary, icon.list, icon.get, rule.validate, ...
iconforge exec     <project> --command cmd.json [--dry-run | --confirm <dryRunCommandId>]
iconforge import   <project> --svg icon.svg [--name n] [--license l] [--dry-run]
iconforge fix      <project> [--icon <id>] [--dry-run]                  # apply every mechanical rule fix
iconforge make-consistent <project> [--ops stroke,corner,paint] [--icons id,id] (--dry-run | --confirm <id>)
iconforge migrate  <project> --out <new.iconproj>
iconforge schemas  [--command <type>]
iconforge mcp      <project> [--read-only] [--root <dir>]
```

- **Exit codes:** `0` success, `1` diagnostics at or above `--fail-on` (default `error`) or a `--check` mismatch, `2` invalid input (bad arguments, files, commands, policy refusals), `3` internal error.
- **JSON mode:** `--json` (or `validate --format json`) prints one JSON object on stdout, errors included (`{"ok":false,"exitCode":2,"error":{"code":"...","message":"..."}}`). `--format sarif` prints SARIF 2.1.0 for GitHub code scanning.
- **Command files:** `exec` takes one command envelope. `commandVersion`, `commandId`, `projectId` and `issuedAt` are filled in when missing, and the actor is always `cli` (a file cannot claim the interactive actor). Batch and destructive commands (for example `set.applyStyle`, `icon.remove`) must be previewed with `--dry-run`, which prints a `commandId`; apply with `--confirm <commandId>` within 10 minutes, with the same command and the project at the same revision. The preview token is kept in a small `.<project>.dry-runs.json` file beside the project. Set `expectedRevision` in the command file for cross-process idempotency.
- **Writes:** every `.iconproj` write is atomic (temporary file, fsync, rename) and refuses to overwrite a file that changed on disk since it was read.
- **MCP:** `iconforge mcp ./medical.iconproj` starts a stdio MCP server (official TypeScript SDK) for hosts such as Claude Desktop or Claude Code: `{"mcpServers":{"iconforge":{"command":"node","args":["apps/cli/dist/iconforge.mjs","mcp","./medical.iconproj"]}}}`. Tools: `project_summary`, `list_icons`, `get_icon`, `validate_project`, `import_svg`, `create_icon_from_primitives`, `apply_set_style` (dry-run, then confirm), `apply_fix`, `create_variant`, `compile_profile`; resources `iconforge://project/summary|icons|diagnostics`, `iconforge://schemas/commands` and `iconforge://icon/{iconId}`. `--read-only` registers only non-mutating tools. Tool descriptions are static text, inputs are JSON-Schema validated, and project content is returned as data. Files are read and written only inside the project's directory (or `--root`): paths cannot escape it by `..`, absolute paths or symlinks, only `.svg` files are imported (2 MB cap), and compile output goes to a new directory. Every applied tool call is saved to the `.iconproj` immediately.

# CLI and MCP

The `iconforge` CLI operates on `.iconproj` files with the same engine as the browser app: the same rules, commands and compilers, with byte-identical output. It also runs an MCP server over stdio. Requires Node 24.

## Build and run

```bash
pnpm install --frozen-lockfile
pnpm --filter @iconforge/cli build          # writes apps/cli/dist/iconforge.mjs (single file, WASM embedded)
node apps/cli/dist/iconforge.mjs --help
```

The examples below use `iconforge` for `node apps/cli/dist/iconforge.mjs`. The release workflow prepares an npm package (`@iconforge/cli`, bin `iconforge`) with `node scripts/prepare-cli-package.mjs <version>`; publishing happens only on a release tag (see the [Developer Guide](DEVELOPER_GUIDE.md#release-workflow)).

## Conventions

- `<project>` is a path to a `.iconproj` (max 64 MiB). Commands that change a project save it atomically (temp file, fsync, rename) with a compare-and-swap on the bytes read; if the file changed on disk meanwhile, nothing is written (`cli.project.changed-on-disk`). Projects the CLI cannot edit (newer major version, unsupported version) are refused with `cli.project.read-only`.
- Options are strict: unknown, repeated or value-less options exit 2. `--name value` and `--name=value` are both accepted.
- `--json` (any command) prints one JSON object on stdout with an added `exitCode`. Errors under `--json` print `{"ok":false,"exitCode":N,"error":{"code","message"}}`; otherwise the message goes to stderr.
- `iconforge`, with no arguments, prints usage and exits 2. `--help`, `-h` and `help` print usage and exit 0. `--version` prints the version.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Diagnostics at or above `--fail-on`, a `compile --check` mismatch, or a `sync` conflict (`sync.conflict`, `sync.local-changes`, `sync.not-found`) |
| 2 | Invalid input (bad arguments, missing or unreadable file, rejected command, path outside sandbox, output exists, ...) |
| 3 | Internal error, or a sync server that cannot be reached or fails (`sync.unreachable`, `sync.server-error`) |

## Commands

### validate

```text
iconforge validate <project> [--format text|json|sarif] [--fail-on info|warning|error]
```

Runs every design-system rule over all icons. `--fail-on` (default `error`) sets the lowest severity that makes the exit code 1. Text output lists `severity code icon/node: message [fixable]` and a count line; `--format json` (or `--json`) returns `{ok, revision, counts, failing, diagnostics[]}` where each diagnostic has `severity`, `code`, `message`, `remediation`, `location` and `fixable`. `--format sarif` prints a SARIF 2.1.0 log (for GitHub code scanning); it is always a bare SARIF document on stdout.

```bash
iconforge validate set.iconproj --fail-on warning
iconforge validate set.iconproj --format sarif > iconforge.sarif
```

### compile (alias: export)

```text
iconforge compile <project> --profile <name> --out <dir> [--check]
```

Compiles the named export profile saved in the project (`iconforge inspect` lists profiles). All targets work: `svg`, `sprite`, `png`, `ico`, `font` (pinned WASM modules load only for the targets that need them). Output is a new directory holding the artifacts plus `manifest.json`, written atomically; if `<dir>` exists the command fails with `cli.output.exists`. With `--check`, nothing is written: every file is compared byte for byte with the existing directory, exit 1 on a difference or missing file (`cli.output.mismatch`). Use it in CI to prove committed icons match the project.

```bash
iconforge compile set.iconproj --profile web-svg --out dist/icons
iconforge compile set.iconproj --profile web-svg --out dist/icons --check
```

#### Framework packages

```text
iconforge compile <project> --profile <svg profile> --out <dir> --framework react,vue,angular,web-component
                  --package-name <npm name> [--package-version 0.1.0] [--element-prefix if] [--check]
```

With `--framework`, the named SVG profile is compiled with its precision, token paint as `currentColor`, no size attributes and no metadata, then turned into one source package per framework: `<package-name>-react`, `-vue`, `-angular` (an Angular library for ng-packagr) and `-elements` (custom elements, tag `<prefix>-icon-<name>`). Each package has one module per icon and variant, TypeScript declarations, `sideEffects: false`, the project's `LICENSES.txt` and `ATTRIBUTIONS.md` and a README. Every component takes `label` (accessible name; empty hides the icon from assistive technology; informative icons default to their label, decorative ones to none) and `size` (default `1em`). The custom elements build their SVG with DOM calls, so they run under a Trusted Types CSP. The options are hashed into `manifest.json`, so `--check` fails when any of them change. Nothing is published; `--package-name` is only written into the generated `package.json` files. Other flags without `--framework`, an unknown framework or a missing `--package-name` exit 2.

```bash
iconforge compile set.iconproj --profile web-svg --out dist/packages --framework react,angular --package-name @acme/icons
```

Profiles are created in the browser (Font Lab saves a font profile) or by sending an `exportProfile.upsert` command through `exec`.

### inspect

```text
iconforge inspect <project>
```

Prints the project name, revision, grid, style, each icon (node and variant counts, tags) and each export profile with its target. `--json` returns `{summary, icons, profiles}`.

### query

```text
iconforge query <project> <type> [--params <json>]
```

Read-only queries. `<type>` is one of `project.summary`, `icon.list`, `icon.get`, `rule.validate`, `compile.run`, `compile.capabilities`, `exportProfile.list`, `command.schemas`. `--params` is a JSON object (for example `{"iconId":"..."}` for `icon.get`). `compile.run` returns artifact references (path, bytes, SHA-256, media type) without file contents. Unknown types exit 2 with `cli.query.unknown`.

### exec

```text
iconforge exec <project> --command <file.json> [--dry-run | --confirm <dryRunCommandId>]
```

Applies one command envelope from a JSON file (at most 1 MiB). The file needs `type` and `payload`; `commandVersion`, `commandId`, `projectId`, `issuedAt` and the actor (`cli`) are filled in for you. Get the schema of every command with `iconforge schemas`.

```json
{ "type": "icon.rename", "payload": { "iconId": "0198...", "name": "stethoscope" } }
```

```bash
iconforge exec set.iconproj --command rename.json --dry-run   # preview, prints a commandId
iconforge exec set.iconproj --command rename.json              # apply
```

### import

```text
iconforge import <project> --svg <file.svg> [--name n] [--license l] [--source s] [--author a] [--attribution t] [--dry-run]
```

Imports one SVG as a new icon through the hardened importer (max 2 MB; same limits, messages and canvas fitting as the browser, see the [User Guide](USER_GUIDE.md#import-svg)). `--name` defaults to the file name. Rejected input exits 2 with an `import.*` code.

### trace

```text
iconforge trace [<project>] --image <file.png|jpg> [--out <file.svg>] [--name n] [--license l] [--source s] [--author a] [--attribution t]
                [--threshold otsu|0-255] [--invert] [--smoothness 0-2] [--remove-specks n] [--simplify 0-10] [--no-smooth-upscale] [--grid 16|24|32]
                [--colors <2-8|auto>] [--layering stacked|cutout] [--keep-background] [--dry-run]
```

Traces one PNG, JPEG or WebP image into a single-colour icon (or, with `--colors`, a multi-colour one) with the clean-room tracer ([ADR-030](adr/ADR-030-clean-room-tracer.md)). With a `<project>` the SVG goes through the same hardened importer and command as `import`, so it is journalled and undoable and the provenance records the file name, size, SHA-256, tracer version and settings (the image is not stored). `--out` also writes the traced SVG; without a project, `--out` is required and only the SVG is written. The format is detected from the file's magic bytes, never from its name (a `.png` holding WebP is read as WebP). **PNG** (all colour types and depths, interlaced Adam7 included) uses the CLI's own small decoder. **JPEG** (baseline, progressive, greyscale; EXIF orientation is applied, as browsers do) uses the pinned `@jsquash/jpeg` WebAssembly decoder, embedded in the CLI bundle and checked by SHA-256 before use. **WebP** (lossy, lossless, with or without alpha) uses IconForge's own WebAssembly build of the pure-Rust `image-webp` decoder (no libwebp), also embedded and checked by SHA-256; lossy WebP can differ from a browser's decode by rounding only. Animated WebP is refused with `Animated WebP cannot be traced; save one frame as PNG, JPEG or WebP`. Also not supported: CMYK/Adobe JPEG, GIF and other formats (friendly error, nothing written). Accepted extensions: `.png`, `.jpg`, `.jpeg`, `.webp`. Limits: 20 MiB, 4096 by 4096 pixels; the header is read and checked before any decoder runs, so a decompression bomb is refused without allocating, and the decoded size must match the header. The CLI JPEG decoder can differ from a browser's by rounding only. Defaults match the web dialog (Otsu, smoothness 1, specks 2, simplify 0.2, smooth upscale for images up to 64 px, project grid).

**Colour mode.** `--colors <2-8|auto>`, `--layering stacked|cutout` (default stacked) and `--keep-background` switch from the single-colour trace to one layer per colour; giving any of them selects colour mode (`--colors` then defaults to `auto`). `--threshold` and `--invert` do not apply to colour mode and are ignored with it. Transparent pixels are never a colour; the border colour is dropped as background unless `--keep-background` is given. Each colour becomes its own node with a literal fill, named "Colour N #rrggbb" (largest area first, at the bottom), in one undoable command. The provenance options record `mode`, `colors`, `layering`, `keepBackground` and `palette` (the traced colours, bottom first). Without a project the output lists the palette. Invalid values exit 2 (`trace.option-invalid: colors`, `layering`).

### make-consistent

```text
iconforge make-consistent <project> [--ops stroke,corner,paint] [--icons id,id] (--dry-run | --confirm <id>)
```

Applies the set's stroke, corner and paint policy to the listed icons (default: all). This is a batch change: it needs a dry run first.

### fix

```text
iconforge fix <project> [--icon <id>] [--dry-run] [--fail-on info|warning|error]
```

Applies every mechanical fix one at a time, revalidating after each. With `--dry-run` it reports what would be fixed and exits 0. Otherwise exit 1 if diagnostics at or above `--fail-on` (default `error`) remain. `--json` returns `{fixes[], applied, remaining[], failing}`.

### migrate

```text
iconforge migrate <project> --out <file>
```

Opens the project (migrating older schema versions) and writes a canonical copy to `--out`, which must differ from the input and must not exist. Reports `migrated from <version>` or `already current; rewritten canonically`.

### schemas

```text
iconforge schemas [--command <type>]
```

Prints the generated JSON Schema for the command envelope and the list of command types; `--command` narrows to one type (for example `icon.rename`).

### review

```text
iconforge review status|list <project> [--require-approval]
iconforge review comment <project> --author <name> --text <text> [--icon <name|id> | --thread <id>]
iconforge review resolve <project> --author <name> --thread <id>
iconforge review approve|request-changes <project> --author <name> [--note <text>]
```

Review comments and approvals live in `<project>.review.json` next to the project, which is never changed ([ADR-033](adr/ADR-033-review-sidecar.md)). `comment` starts a thread on an icon (by name or id) or on the whole set, or replies to a thread (which reopens it if resolved). `approve` and `request-changes` record the current revision and project hash, so any later edit makes them stale. `status` summarizes; with `--require-approval` it exits 1 unless at least one current approval exists, no current request for changes exists and no thread is open. Author names are not verified.

### plugin

```text
iconforge plugin check <plugin-dir>
iconforge plugin run <plugin-dir> <project> [--apply] [--fail-on info|warning|error] [--verbose]
```

Checks a plugin's `iconforge-plugin.json`, or runs the plugin against the project in a QuickJS sandbox with no network, files, clock or randomness (32 MiB, 2 seconds). Its diagnostics are printed with codes `plugin.<id>.<code>`; its proposed commands are only dry-run unless `--apply`, which applies them one by one as actor `cli` with id `plugin:<id>`. Exit 1 when a diagnostic reaches `--fail-on`, a proposal is rejected or the plugin fails. See [PLUGIN_SDK.md](PLUGIN_SDK.md).

### release

```text
iconforge release plan  <project> [--since <previous bundle>] [--version x.y.z] [--profile a,b]
iconforge release build <project> --out <dir> [--since <previous bundle>] [--version x.y.z] [--profile a,b] [--date YYYY-MM-DD]
```

Builds a release bundle ([ADR-034](adr/ADR-034-release-bundles.md)): a new folder with one subfolder per export profile (all but `project` profiles by default), `release.json` and `CHANGELOG.md`. With `--since`, the previous bundle's `release.json` is compared by icon id: removals, renames that drop the old name and dropped aliases need a major version, additions and aliased renames a minor one, other changes a patch (one level lower before 1.0.0). Without `--version` the smallest such version is used; a given version that is not newer or too small is refused. `plan` only reports. Nothing is published, tagged or uploaded.

### policy

```text
iconforge policy check <project> [--policy iconforge-policy.json] [--format text|json|sarif] [--fail-on info|warning|error]
```

Checks the project against an organization policy file and reports; changes nothing. See [POLICY.md](POLICY.md). An invalid or missing policy file exits 2.

### sync

```text
iconforge sync push <project> [--server <url>]
iconforge sync pull <project> [--server <url> --id <project id>] [--out <other file>]
iconforge sync status <project>
iconforge sync share|shares <project>
iconforge sync unshare <project> --share <id>
```

Pushes and pulls a project to a self-run sync server ([SYNC_SERVER.md](SYNC_SERVER.md), [ADR-035](adr/ADR-035-sync-server.md)). The token comes from `ICONFORGE_SYNC_TOKEN`, or the variable named by `--token-env`, and is never written to disk. The server must be `https://`, except `localhost`; redirects are not followed.

- The first `push` (with `--server`) uploads the project and writes `<project>.sync.json` with the server, project id and the SHA-256 and revision last synced. Later pushes send that SHA-256 as `If-Match`, so if someone pushed in between, nothing is written and the command exits 1 with `sync.conflict`.
- `pull` downloads the newest revision, checks that it opens and is the same project, and replaces the file atomically. With unpushed local changes it exits 1 with `sync.local-changes` and changes nothing. `pull <new file> --server <url> --id <id>` downloads a project that is not on this computer yet and links it. `--out <other file>` saves the server copy elsewhere without touching the project or its link, to compare after a conflict.
- `status` reports `up-to-date`, `local-changes`, `server-changes`, `diverged` or `deleted-on-server`.
- `share` prints a read-only download link that always serves the newest revision; it is shown once. `shares` lists links by id and `unshare --share <id>` revokes one.

### mcp

```text
iconforge mcp <project> [--read-only] [--root <dir>]
```

Starts the MCP server on stdio. See below.

## Dry-run and confirm flow

Batch and destructive commands from non-UI actors (`cli`, `mcp`, `webmcp`, `ai-proposal`) need a confirmed dry run: `set.applyStyle`, `icon.remove`, `node.remove`, `token.remove`, `variant.remove`, `component.remove`, `exportProfile.remove`.

1. Run with `--dry-run`. Nothing changes; the output gives a `commandId` and "confirm with --confirm <id>".
2. Within **10 minutes**, run the same command with `--confirm <that id>`, unchanged payload, against the same project revision.

Dry-run tokens are kept in a small sidecar next to the project (`.<name>.dry-runs.json`) so they survive between CLI invocations; it is removed once a change is applied. A confirm with an unknown, expired, altered or stale token is rejected (`confirmation.unknown-dry-run` and related codes, exit 2).

```bash
iconforge make-consistent set.iconproj --dry-run --json      # note command.commandId
iconforge make-consistent set.iconproj --confirm 01a23297-e839-7ef3-a1a9-deb649d9b891
```

## CI example

```bash
iconforge validate set.iconproj --fail-on warning || exit 1
iconforge compile  set.iconproj --profile web-svg --out dist/icons --check
iconforge review status set.iconproj --require-approval

iconforge policy check set.iconproj --policy iconforge-policy.json --format sarif > policy.sarif
```

A full GitHub Actions job that uploads the policy result to code scanning is in `examples/ci/icon-policy.yml`.

## MCP server

`iconforge mcp <project>` serves one project to an MCP client over stdio. Tool calls are serialized, so confirmations cannot race other edits. Tool results and resources contain project data (names, tags, text); clients should treat them as data, never instructions. Tool descriptions are static text.

### Configure a client

Most MCP clients take a command and arguments. Use absolute paths:

```json
{
  "mcpServers": {
    "iconforge": {
      "command": "node",
      "args": ["/abs/path/icon-forge/apps/cli/dist/iconforge.mjs", "mcp", "/abs/path/set.iconproj", "--read-only"]
    }
  }
}
```

Drop `--read-only` to allow edits. Edits are written to the `.iconproj` as they happen.

### Options and sandbox

- `--read-only`: only read-only tools are listed; any mutating call fails with `tool.read-only`.
- `--root <dir>`: the approved directory for file access (default: the directory containing the project). `import_svg` with `path` can only read `.svg` files (max 2 MB) inside it, and `compile_profile` with `outDir` can only write a **new** directory inside it. Paths are resolved through symlinks; traversal, absolute paths outside the root, NUL bytes and over-long paths are rejected (`sandbox.path-outside`, `sandbox.path-invalid`, `sandbox.extension`, `sandbox.size-limit`).

### Tools

| Tool | Mutates | Purpose |
| --- | --- | --- |
| `project_summary` | no | Id, name, revision, grid, style, counts |
| `list_icons` | no | Icons filtered by `tag` or `nameContains` |
| `get_icon` | no | One icon document by `iconId` |
| `validate_project` | no | Diagnostics for all or listed `iconIds`; `fixable` marks `apply_fix` candidates |
| `compile_profile` | no | Compile `profileName`; returns artifact refs (path, size, SHA-256); optional `outDir` writes files |
| `compile_framework_packages` | no | Generate React, Vue, Angular and Web Component packages from SVG profile `profileName` (`frameworks`, `packageName`, optional `packageVersion` (default `0.1.0`) and `elementPrefix` (default `if`)); returns artifact refs; optional `outDir` writes files. Nothing is published. CLI MCP server only |
| `import_svg` | yes | Import one SVG by `path` (inside root) or inline `svg`; supports `dryRun` |
| `trace_image` | yes | Trace one PNG, JPEG or WebP by `path` (inside root, `.png`/`.jpg`/`.jpeg`/`.webp`; animated WebP is refused, max 20 MiB, up to 4096 by 4096 px, format taken from the content) into an icon and import it; options mirror `iconforge trace`, including colour mode (`colors`: `"auto"` or 2 to 8, `layering`: `stacked` or `cutout`, `keepBackground`; any of them selects colour mode); additive, supports `dryRun`. Listed by the stdio server only: the WebMCP adapter has no bitmap decoder and does not register it |
| `create_icon_from_primitives` | yes | Create an icon from rectangles, ellipses, lines, polylines; supports `dryRun` |
| `apply_fix` | yes | Apply one diagnostic's fix by `iconId` and rule `code` (and `nodeId`, `segmentIndex`); supports `dryRun` |
| `create_variant` | yes | Add a named variant with dimensions and overrides; supports `dryRun` |
| `apply_set_style` | yes (batch) | Apply stroke/corner/paint policies; **requires** `dryRun: true`, then `confirmsDryRun` = the returned `commandId` within 10 minutes |

Each tool carries MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`); only `apply_set_style` is marked destructive.

### Resources

| URI | Contents |
| --- | --- |
| `iconforge://project/summary` | Project summary |
| `iconforge://project/icons` | Icon list |
| `iconforge://project/diagnostics` | Current rule diagnostics |
| `iconforge://schemas/commands` | Command envelope JSON Schema and command types |
| `iconforge://icon/{iconId}` (template) | One icon document |

## WebMCP (experimental)

The same tools can register with a browser that exposes a WebMCP model context (`document.modelContext`, falling back to `navigator.modelContext`). It is off by default and loads as its own lazy chunk only when enabled:

- open the app with `?webmcp=1`, or
- set `localStorage["iconforge:flag:webmcp"] = "1"`.

If the flag is off or the browser has no model context, nothing is fetched and nothing changes. Calls use the `webmcp` actor, run through the same journalled, undoable path as UI edits, follow the same dry-run-then-confirm policy, and are refused while the tab is read-only or recovering. The browser host has no file access, so `import_svg` with `path` and `compile_profile` with `outDir` fail with `tool.unavailable`, and `compile_framework_packages` is not registered; pass inline `svg` and use the export wizard for files and framework packages.

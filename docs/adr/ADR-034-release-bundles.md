# ADR-034: Release bundles, built here and published by the owner

- Status: accepted (2026-12-12)
- Context: post-V1 "Later" list, "publishing" (PRD §Later). The user asked for the Later list to be built as self-run code with
  nothing hosted, released or published.

## Decision

1. **IconForge builds, the owner publishes.** `iconforge release build` writes a new folder: one subfolder per export profile
   (the same bytes `compile` writes), `release.json` and `CHANGELOG.md`. It never runs `npm publish`, never tags, never uploads.
   Where the bundle goes (npm, a CDN, a release page, a shared drive) is the owner's choice and step.
2. **`release.json` is the memory between releases**: format version, project id, release version, project revision and
   canonical hash, the profiles built, and each icon's id, name, aliases and a SHA-256 of its content (everything but its id and
   project bookkeeping). `--since <previous bundle>` reads it back.
3. **Changes are found by icon id**, so a rename is a rename, not a removal plus an addition. The required bump follows semver for
   people who use the icons by name: a removed icon, a rename that drops the old name, or a dropped alias is **major**; a new icon
   or a rename that keeps the old name as an alias is **minor**; any other change is **patch**. Before 1.0.0 each level shifts
   down one (minor for breaking, patch for the rest), as semver allows.
4. **Versions are checked, not trusted.** A given `--version` must be newer than the previous release and bump at least as much
   as the changes need; otherwise the command refuses (exit 2). Pre-release and build suffixes are not supported yet.
5. **The changelog is generated** with removals and breaking renames first and is prepended to the previous bundle's changelog.

## Consequences

- Framework packages are not part of the bundle yet; `compile --framework` stays the way to build them, with the bundle's
  version passed as `--package-version`.
- The repository's own release workflow (signing, provenance) is unchanged and still needs a human (H-05).

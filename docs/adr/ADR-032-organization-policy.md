# ADR-032: Organization policy as a file checked in CI

- Status: accepted (2026-12-12)
- Context: post-V1 "Later" list, "organization policies, CI service" (PRD §Later). The user asked for the Later list to be
  built as self-run code with nothing hosted.

## Decision

1. **A policy is a JSON file**, `iconforge-policy.json`, versioned by `policyVersion: "1"`, kept by the organization in its own
   repository. It is parsed strictly (`parsePolicy` in `@iconforge/automation`): unknown keys, unknown rule codes and bad values
   are refused, because a policy that silently ignores a typo is weaker than its owner believes.
2. **The "CI service" is the CLI on the organization's runner.** `iconforge policy check` reads the project and the policy and
   reports; it never writes. SARIF output reuses `toSarif`, so findings appear in GitHub code scanning like `validate`'s.
   No server, account or upload is involved.
3. **Rule floors raise, never lower.** `rules` gives a minimum severity per design rule. A set severity or icon override below
   the floor (including `off`) is raised for the check only, and each place that turned a rule down gets an info finding so the
   author can see why the result differs from the editor. A stricter project setting is left alone.
4. **Policy findings are their own codes** under `policy.*`, mostly errors; `tracedIcons: "warn"` is the one warning and
   `policy.rule-lowered` the one info. `failOn` in the policy sets the default fail level; `--fail-on` overrides it.
5. **Licences are checked on provenance records**, the place the import pipeline records them. Icons drawn in the editor have
   no provenance record and are not subject to the licence checks.

## Consequences

- The editor does not read the policy yet; authors see policy findings only from the CLI. Showing them in the editor would need
  a way to attach a policy to a project, which is a product decision left for later.
- Adding a policy key is a minor change to version 1 only if older CLIs may ignore it; because parsing is strict, a new key
  needs a new `policyVersion`.

# Organization policy checks

An organization keeps one JSON file, `iconforge-policy.json`, and checks every icon project against it in CI. The policy adds
minimum severities for the design rules and checks that the rules cannot express: licences, metadata, naming, limits, required
exports and traced icons. The check only reports; it never changes the project. Decision record: [ADR-032](adr/ADR-032-organization-policy.md).

```bash
iconforge policy check icons.iconproj --policy iconforge-policy.json
iconforge policy check icons.iconproj --format sarif > policy.sarif   # for GitHub code scanning
```

`--policy` defaults to `iconforge-policy.json` in the current folder. `--fail-on` overrides the policy's own `failOn` (default
`error`). Exit codes: 0 passed, 1 findings at or above the fail level, 2 a missing or invalid policy file or project.

A ready-to-copy GitHub Actions job is in [examples/ci/icon-policy.yml](../examples/ci/icon-policy.yml), and a sample policy in
[examples/policy/iconforge-policy.json](../examples/policy/iconforge-policy.json). Nothing is hosted: the job builds the CLI
from this repository and runs it on the organization's own runner.

## File format (`policyVersion: "1"`)

Every key except `policyVersion` is optional. Unknown keys, unknown rule codes and out-of-range numbers make the file invalid
(exit 2), so a typo can never quietly weaken a policy. The file may be at most 256 KiB.

| Key | Meaning | Finding |
| --- | --- | --- |
| `name` | Shown in the result. | |
| `failOn` | `info`, `warning` or `error`: lowest severity that fails the check. | |
| `rules` | Minimum severity per design rule (`info`, `warning`, `error`). A set or icon setting below it, `off` included, is raised for the check. | `policy.rule-lowered` (info), then the rule's own code at the raised severity |
| `licenses.allow` | SPDX-style identifiers allowed on imported icons. | `policy.license.not-allowed` (error) |
| `licenses.requireForImports` | Imported icons must record a licence. | `policy.license.missing` (error) |
| `metadata.requireTags` | Every icon has at least one tag. | `policy.metadata.tags` (error) |
| `metadata.requireCategory` | Every icon has a category. | `policy.metadata.category` (error) |
| `metadata.requireLabel` | Informative and interactive icons have their own label. | `policy.metadata.label` (error) |
| `naming.maxLength` | Longest icon name (1 to 200). | `policy.naming.length` (error) |
| `naming.forbiddenWords` | Words not allowed as a part of a kebab-case name. | `policy.naming.forbidden-word` (error) |
| `limits.maxIcons` | Most icons in one set. | `policy.limits.icons` (error) |
| `limits.maxNodesPerIcon` | Most layers in one icon, groups and their children counted. | `policy.limits.nodes` (error) |
| `exports.requiredTargets` | Export targets the set must have a profile for (`svg`, `sprite`, `png`, `ico`, `font`, `project`). | `policy.exports.missing-target` (error) |
| `tracedIcons` | `allow` (default), `warn` or `forbid` icons traced from a bitmap. | `policy.traced-icon` (warning or error) |

The output lists set-wide findings first, then each icon's rule and policy findings in icon order, in text, JSON
(`--json` or `--format json`) or SARIF 2.1.0. SARIF results name the icon as a logical location, as `validate` does.

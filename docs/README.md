# Documentation index

## Using and operating IconForge

| Document | Audience | Contents |
| --- | --- | --- |
| [USER_GUIDE.md](USER_GUIDE.md) | Designers, beginners and experts | Creating projects, importing SVG, rules and fixes, components, Font Lab, recipes, exports, saving, offline, shortcuts |
| [CLI_AND_MCP.md](CLI_AND_MCP.md) | Build engineers, agent users | Every CLI command, flags, exit codes, JSON/SARIF, dry-run flow, MCP server, WebMCP flag |
| [SYNC_SERVER.md](SYNC_SERVER.md) | People running a shared project store | Self-run sync server: setup, tokens, HTTPS, backups, API |
| [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md) | Contributors | Architecture, setup, scripts, tests, CI, WASM rebuild, schemas, budgets, extending, deployment, releases |

## Progress and decisions

| Document | Contents |
| --- | --- |
| [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) | Current-state summary, then the full chronological record |
| [BLOCKERS.md](BLOCKERS.md) | Environment blockers and their resolutions (B-01 to B-12) and the open human items (H-01 to H-06) |
| [REMAINING_WORK_PLAN.md](REMAINING_WORK_PLAN.md) | Work units WU-01 to WU-41 and documented deferrals |
| [SECURITY_VERIFICATION.md](SECURITY_VERIFICATION.md) | Threat-model checklist with automated evidence |
| [DEPENDENCY_LICENSE_AUDIT.md](DEPENDENCY_LICENSE_AUDIT.md) | Dependency licence audit |
| [adr/README.md](adr/README.md) | Spike and decision notes (S-01 to S-06, B-12, WU-38, ADR-028 to ADR-030) |
| [S02_BOOLEAN_GATE.md](S02_BOOLEAN_GATE.md), [S03_CURVE_DIAGNOSIS.md](S03_CURVE_DIAGNOSIS.md), [S04_S09_GATES.md](S04_S09_GATES.md), [S05_FONT_GATE.md](S05_FONT_GATE.md), [S08_WOFF2.md](S08_WOFF2.md) | Spike gate evidence |

## Human verification kits

The remaining V1 items need people, hardware or credentials. Each kit makes one of them turnkey and says how to record the result that closes it.

| Kit | Closes |
| --- | --- |
| [human-verification/usability-study.md](human-verification/usability-study.md) | M2 moderated usability study (5 of 6 participants, median at most 15 minutes) |
| [human-verification/reference-hardware-timings.md](human-verification/reference-hardware-timings.md) | Performance budgets on the reference laptop (`pnpm perf:report`) |
| [human-verification/at-audit.md](human-verification/at-audit.md) | Manual assistive-technology and WCAG 2.2 AA audit |
| [human-verification/pentest-brief.md](human-verification/pentest-brief.md) | External penetration test |
| [human-verification/release-runbook.md](human-verification/release-runbook.md) | First signed release, with a dry-run path |
| [human-verification/legal-review-brief.md](human-verification/legal-review-brief.md) | Legal review of the clean-room bitmap tracer (copyright, patents, AI authorship; decision options) |

## Design authority

[`../icon-platform-engineering/`](../icon-platform-engineering/) holds the product requirements, specifications, UX flows, security requirements and ADRs. It is the source of truth; the files above record how the implementation meets it. Do not rewrite it to match the code.

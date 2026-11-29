# S-01 — Cross-engine determinism: accept

Status: Accepted (local evidence, 2026-11-29). Relates to ADR-018, ADR-019.

**Decision.** Keep the quantized model (0.001 coordinates, 6-place matrix linear terms, half-even), the canonical JSON serializer and pure replayable commands. Import-stage geometry that needs trigonometry uses the deterministic `project-model` functions (`dSinCos`, `dAtan2`, `dAcos`, `dSinCosDegrees`, `dTanDegrees`, `dHypot`), never engine `Math.sin/cos/tan/atan2/acos/hypot`.

**Evidence.** `tests/parity/s01.pw.ts`, `tests/parity/s01-arc.pw.ts`, `tests/parity/projects.pw.ts`, `packages/project-model/src/*.test.ts`. Golden JSON/SVG corpus, journal replay, 12 arc-import fixtures and a 2,000-arc sweep, and the project/migration corpus are byte-identical with pinned SHA-256 in Node 24, Chromium-1193, Firefox-1490 and WebKit-2203; 2,000-run property checks pass.

**Finding that shaped the decision.** svgpath's `unarc` produced different quantized cubics in every engine for the random sweep (last-ulp transcendental differences crossing half-quantum boundaries). fdlibm-style kernels built only from IEEE `+ - * /` and `sqrt` remove the difference. Follow-up rule: any new code path that feeds trigonometry into persisted geometry must use these functions (the lint ban already covers `compiler-*`, `rules`, `export-*`).

**Open.** First run on a remote CI runner.

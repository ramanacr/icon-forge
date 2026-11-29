# S-05 — Font compilation: accept; TTF GO

Status: Accepted (WU-06). ADR-023 decision: GO for TrueType via conservative cu2qu.

**Decision.** Keep the mature-library font path (ADR-010) for OTF/CFF and WOFF2 and add `glyf` TTF output (deviation ≤ upem/1000).

**Evidence.** `docs/S05_FONT_GATE.md`, `tests/font/s05*.pw.ts`: deterministic bytes in Node and 3 engines; FontFace loads every flavour under CSP; IoU 0.996–1.000 against an 8×-supersampled reference; 200 glyphs < 3 s; overflow validation added.

**Open (not gating).** Winding normalization and duotone merge in the Font Lab compiler (WU-30/31).

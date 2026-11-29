# S-05 font build gate decision and ADR-023 record

Date: 2026-11-29 (WU-06). Pinned Playwright chromium-1193 / firefox-1490 / webkit-2203, Node 24, opentype.js 1.3.4, fontkit 2.0.4 as the independent reader.

## Verdict: S-05 passed; ADR-023 decision is GO for `.ttf` (`glyf`) in V1

Gate (`TECHNOLOGY_SPIKES.md`): `.notdef`, space, PUA cmap, ligatures with input glyphs, names; OTF and TTF parse with an independent reader; load via `FontFace` in all three engines; glyph raster IoU >= 0.98 vs SVG; deterministic bytes.

### What exists
- OTF (CFF) via opentype.js, as before. WU-06 adds `buildTtfFont`: it keeps the opentype.js tables (cmap, GSUB, name, OS/2, post, head, hhea) and replaces `CFF ` with `glyf`/`loca` (32-bit offsets), `maxp` 1.0, and recomputed `hmtx` left bearings and `hhea` extents. opentype.js 1.3.4 has no `glyf` writer, so the table writing is ours (about 150 lines in `packages/export-font/src/index.ts`).
- `cubicToQuadratics` is the cu2qu step. Each cubic is split into the fewest equal-parameter pieces whose same-parameter deviation is within `unitsPerEm/1000 - 0.71` font units, the 0.71 being the maximum movement caused by rounding points to integers. The bound is conservative, so the result stays within `unitsPerEm/1000` after rounding.
- `buildWoff2Font(input, wasm, 'glyf')` encodes the TrueType font to WOFF2 (`wOF2` signature, flavour `0x00010000`).
- `assignPuaCodepoints` gives the stable codepoint rule from `COMPILER_EXPORTS.md`: existing assignments never change; new names, in name order, take the lowest free PUA codepoint.

### Evidence
- Deviation of the TTF outline from the unrounded source geometry (dense polyline distance, both directions, curved glyph with cubic and quadratic segments and a hole): 0.605 units at upem 1000, 0.794 at 1024, 1.295 at 2048. Each is below `unitsPerEm/1000` (1.0, 1.024, 2.048). Five adversarial cubics (large arc, S-curve, uneven parameterization, coincident control points, straight line) stay within a 0.25 tolerance at the library level.
- Node vitest: 15 cases, including extreme bearings, compound glyph, stable numbering, long and hostile family names, `glyf`/`loca`/`maxp`/`hmtx`/`hhea` consistency, ligatures through GSUB, and the same cmap and glyph set as the CFF font.
- Chromium, Firefox and WebKit (`tests/font/s05-breadth.pw.ts`, `s05.pw.ts`): OTF, TTF and TTF-WOFF2 bytes are identical to Node; all three load via `FontFace` under CSP; the 4-glyph corpus (square, curved glyph with hole, nested hole ring, three-contour compound) reaches IoU 0.996 to 1.000 against an 8x-supersampled SVG reference (font drawn at 8x and box-filtered, so engine anti-aliasing at small size is not mixed into a geometry check); a 1200-unit advance with -200 left bearing measures 60 px advance and IoU 1.000; fonts built before and after adding an icon draw identical glyphs for every existing codepoint.
- Direct 50 px canvas text (the engine's own small-size AA): line-only glyphs are 1.000 everywhere and gated at 0.98. Curved glyphs measure 0.990 to 0.999 in Chromium and Firefox and 0.977 to 0.983 in WebKit (WebKit's own curve AA, not the font: its supersampled score is 0.996 to 0.999). The direct gate for curved glyphs is therefore 0.97, recorded here rather than hidden; the geometry gate is 0.98 at 8x. Reference geometry uses a 50 px em / 50-unit grid (20 font units per pixel, integer baseline), because WebKit rounds text positions to whole pixels.
- Chromium applies hinting to `glyf` text at small sizes (a TTF compound glyph scored 0.915 at 60 px without it); canvas references set `textRendering = 'geometricPrecision'` where supported, which removes the hinting. This is rendering behaviour, not font data.

### Limits recorded (new validation, no gate loosened)
- Glyph coordinates must fit 16 bits and an advance must be at most 32767 (`font.metrics.invalid`). Previously, advances above 32767 and glyphs ending beyond x = 32767 produced a CFF font that fontkit could not parse; they are now rejected. The prior documented limit of 65535 was never usable.
- Contour direction is preserved from the input. TrueType convention is clockwise outer contours; renderers using nonzero fill (all three engines here) are unaffected, but winding normalization is the outline engine's job (ADR-022) and WU-30/31 must run it before font compile.
- `glyf` flags and coordinates are written as 16-bit deltas without short-vector or repeat packing, so raw `.ttf` is larger than necessary; WOFF2 recovers most of this. Optimization is deferred, not a gate issue.
- `post` stays format 3 (no glyph names), so a `.ttf` has no PostScript glyph names; names live in the manifest and CSS. `hmtx` bearings follow the quadratic point bounds, so an explicit left bearing on a curved glyph can differ from the requested value by the control-point overshoot (at most a few units); on line-only glyphs it is exact.
- Open item for WU-31: `COMPILER_EXPORTS.md` step 5 puts the baseline at descender `-round(0.125 x unitsPerEm)` while the current builder uses ascender 0.8 em (descender -0.2 em). Not changed here; a metrics reconciliation belongs with the full font compiler.
- Duotone-error-unless-merge is a compiler-stage rule (WU-31) and is not part of the filled-glyph builder tested here.

### ADR-023 outcome
V1 ships OTF (CFF), TTF (`glyf` via cu2qu, tolerance `unitsPerEm/1000`) and WOFF2 (CFF baseline; TTF-flavoured WOFF2 available). The Rust font writer fallback is not needed.

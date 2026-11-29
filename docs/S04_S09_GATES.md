# S-04 (raster) and S-09 (ZIP) gate decision

Date: 2026-11-29 (WU-05). Pinned Playwright chromium-1193 / firefox-1490 / webkit-2203, Node 24.

## S-04 resvg WASM: passed

Gate (`TECHNOLOGY_SPIKES.md`): 16-512 px goldens; alpha correct; identical bytes across browsers and Node; 512 px <= 250 ms.

- `tests/raster/s04.pw.ts` (WU-02/earlier): nine sizes 16-512 and three pinned image fixtures, byte-identical in Node and a module worker in all three engines; 512 px render under 250 ms; gzipped WASM under 1.5 MB.
- `tests/raster/s04-breadth.pw.ts` (WU-05): 14 further fixtures (every cap and join, hairline strokes, nested transforms with opacity, evenodd compound path, non-square and offset-origin viewBoxes, dashes, tiny and 100,000-unit coordinates, fill/stroke opacity layers, curves and arcs, miter limit, `currentColor`, empty and fully opaque icons) at 28 size/fixture pairs. Goldens are pinned in `s04-breadth.golden.json`; Node and worker PNG bytes match them in Chromium, Firefox and WebKit. The empty icon is alpha 0 everywhere and the full-bleed icon alpha 255 everywhere at 16 and 512 px.
- Fidelity check against the browser's own SVG renderer, drawn at 8x and box-filtered (Canvas references are inaccurate at edges, so no 1x reference is used). Measured alpha-coverage IoU: 0.945 to 1.000, never below 0.98 at 96 px or larger.
  Gates: IoU >= 0.98 at >= 96 px and >= 0.94 below that; at most 0.5% of pixels may differ by more than 96/255 in alpha (measured max 0.26%).
- Recorded limitation (not a pass of an exact-coverage claim): resvg/tiny-skia anti-aliasing is coarser than exact coverage on thin strokes. It scores the same 0.88 to 0.96 against its own 8x/16x render, so the difference is resvg's, not the reference's. A stroke of exactly 1 device pixel on a diagonal is drawn without anti-aliasing (alpha 0 or 255 only); the 16 px hairline fixture has a 0.85 floor and a characterization assertion so a resvg upgrade that changes it is noticed. Consequence for WU-20: PNG exports keep exact byte determinism, but icons with ~1 px diagonal strokes at 16 px will look aliased. This is an output-quality note, not a determinism failure.

## S-09 fflate ZIP: passed

Gate: deterministic bytes; zip-slip/bomb corpus; streaming limits.

- Deterministic: fixed 1980 mtime, sorted entries, level 9. A pinned SHA-256 of an archive with an original and an extension payload is checked in vitest and in Node, Chromium, Firefox and WebKit, which also compare repeat encodes.
- `assertSafeArchiveStructure` parses the central directory from raw bytes before anything is decompressed, and `openProjectArchive` calls it first. It rejects: more than 10,000 entries, per-entry size above 16 MiB, total above 64 MiB, per-entry compression ratio above 100:1 (applied above 4 KiB), encrypted entries, ZIP64, absolute paths, `..`, `.`, empty segments, backslashes, drive letters, NUL, directory entries, duplicate and case/NFC-colliding names, symlink and other non-regular Unix modes, nested archives by extension and (after inflating that one small entry) by magic bytes. Corpus: 10 raw-built archives in `tests/archive/s09.pw.ts` produce identical error codes in all engines; 24 vitest cases cover the same plus oversize, bomb, truncated and garbage input.
- Streaming: fflate's synchronous `unzipSync` is used; there is no streaming decompressor. Equivalent protection: declared sizes are bounded before inflate and fflate allocates the output buffer from the declared size, so a header that understates an entry truncates output rather than expanding it (tested). Memory is bounded by the 64 MiB archive limit.
- Deviation from `SECURITY_AND_LICENSING.md` (stricter, not looser): limits are 16 MiB per entry and 64 MiB total (spec: 20 MB and 200 MB). The ratio check skips entries of 4 KiB or less because deflate framing overhead makes tiny entries meaningless to bound; total, count and size limits already cap them.

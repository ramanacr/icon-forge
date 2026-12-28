# ADR-037: sketch stroke engine (`@iconforge/sketch`), Phase 10, D1

Status: accepted for Phase 10, D1 (engine package, tests, evaluation, docs), 2026-12-27. D2 (Draw screen) and D3 (set tiles and preview) build on it.

Numbering: the Phase 10 roadmap entry first named this note ADR-031, but that number already belongs to the plugin sandbox ([ADR-031](ADR-031-plugin-sandbox.md)), so this note is ADR-037, the next free number.

## Context
Phase 10 makes drawing an icon as easy as writing a letter in a handwriting-font app: the user draws freehand on a large canvas with guides, and each stroke becomes a clean vector stroke in the set's style. D1 is the engine only: a pure package with no UI that D2 calls on every finished stroke.

## Decision
`packages/sketch` (`@iconforge/sketch`, tag `layer:sketch`) is pure TypeScript with no dependencies, no DOM and no `any`. It may import project-model **types** only (`import type`; nothing at run time), so its output is typed as the model's node data. `apps/web` (`layer:web`) may import it; nothing else may, and it may import nothing but `layer:model`.

`fitStroke(samples, options)` takes raw pointer samples `{ x, y, t, pressure? }` in icon-grid units and returns:

- `node`: the node data to insert (the recognised primitive when one passes its threshold, else the freehand fit), without an `id`;
- `freehand`: the freehand fit, always present, so the UI can offer "undo snap";
- `recognized` (`kind`, `confidence` 0..1, rms `error`, `node`) or null, and `candidates` (every scored kind, best first);
- `closed`, `snaps` and `freehandSnaps` (what moved where: grid, stroke end, guide or angle; joins carry the index of the stroke end), and `stats` (samples, points, corners, segments, on-curve nodes, largest deviation from the input).

`keylineGuides(grid, safeArea?, cornerRadius?)` returns the guide geometry; `sketchStyleFromDesignSystem(designSystem)` builds the style from a project; `strokeEndpoints(nodes)` lists the free ends of existing strokes for joining.

### Pipeline
1. **Clean**: drop samples with a non-finite coordinate, order by `t` (ties and untimed strokes keep input order), remove points closer than 0.02 units.
2. **Tap**: a stroke shorter than 0.3 units becomes a dot, a filled circle of the stroke width (useful for the dot of an "i" or a status light).
3. **Resample** at 0.2 units of arc length (at most 1200 points; long strokes get a wider spacing).
4. **Close**: when the end comes back within `closeDistance` of the start (an undershoot, or an overshoot found by searching the first and last 35 % of the stroke), the stroke is trimmed there and closed.
5. **Hooks**: a short flick at either end of an open stroke that turns sharply away is cut off.
6. **Corners**: turn measured between the chords to the points `support` (0.8 units) before and after, as a cosine (dot product over lengths). A corner turns more than `cornerCos` (0.85, about 32°), is the sharpest in its window (non-maximum suppression), and its turn is concentrated: over twice the support it turns less than 1.375 times as much (a smooth bend's turn doubles). 1.375 θ is computed from cos θ with three half-angle steps and products of unit vectors.
7. **Smooth** each piece between corners with a moving average (levels 0 to 3: half-window 0, 1, 2, 3 points, 0 to 3 passes; default 2), ends and corners pinned; a closed stroke without corners is smoothed around the seam.
8. **Snap the free ends** (open strokes): the end moves to its snap target and the stroke bends to meet it, fading linearly over min(3 units, half the stroke).
9. **Fit** each piece: a piece within 1.5 × `tolerance` of its chord becomes a line, otherwise piecewise cubic Béziers (Schneider). A closed stroke without corners is fitted once with the same tangent on both sides of the seam, so it is G1 there too.
10. **Output**: coordinates rounded to the project quantum (0.001; a transform's linear part to 6 decimals), segments that round to nothing dropped, the closing line of a closed subpath left implicit.

### Algorithms and sources
Written from the published descriptions; no code was copied from any implementation, GPL or otherwise.

| Module | Source | Our decisions |
| --- | --- | --- |
| `rdp.ts` | Ramer (1972), Douglas and Peucker (1973) | Explicit stack; closed rings anchored at point 0 and the farthest point |
| `fit.ts` | Philip J. Schneider, "An Algorithm for Automatically Fitting Digitized Curves", *Graphics Gems* (1990) | Chord-length parameters, least-squares handle lengths on fixed tangents, Newton–Raphson reparameterisation, split at the worst point with a shared centre tangent (G1). Departures: Newton rounds are also tried beyond Schneider's 4× window while each round cuts the error by a tenth (chord parameters are poor on strokes whose speed varies), up to 8 rounds; end tangents use Richardson extrapolation of two chords (2·c(h) − c(2h)); handles longer than twice the chord fall back to a third of the chord (prevents loops) |
| `smooth.ts` | Moving average (box filter) | Chaikin was considered and not used: it moves the ends and corners, which must stay where the user put them |
| `corners.ts` | Turning angle by dot products (standard) | Concentration test, hook trimming and the closure search are our own |
| `recognize.ts` | Total least squares (principal axis); Kåsa (1976) algebraic circle fit; polygon area moments by Green's theorem | See below |

### Smart assists
Each assist has a toggle and a confidence threshold. Confidence is 1 − (rms distance ÷ stroke size) ÷ 0.04, clamped to 0..1, where size is the larger side of the stroke's bounding box; a line uses its largest sideways deviation over its length ÷ 0.1. Among the candidates that pass, the one with the lowest (1 − confidence) × complexity wins (complexity from 1 for a line or circle to 1.3 for a polygon), so a simpler shape wins a near tie.

- **Straighten** (`straighten`: on, threshold 0.5, `angleSnap` on, `angleTolerance` 0.14 = sin 8°): a nearly straight stroke becomes a `line` node, turned about its midpoint to 0°, 45° or 90° when within the tolerance (compared as `|dy| < tol`, `|dx| < tol` and `||dx| − |dy|| < tol·√2` on the unit direction). The start is snapped, then the end is placed along the snapped direction with its free coordinate on the grid. A stroke end within the join radius still wins over the angle.
- **Shapes** (`shapes`: on, threshold 0.6, every kind). The model has no circle, arc or triangle node, so:
  - circle → `ellipse` with rx = ry (centre from the area centroid, radius the mean distance); an ellipse whose minor/major ratio is 0.88 or more only competes as a circle;
  - ellipse → `ellipse`, radii from the area moments (the moment along an axis is a²/4, so no π is needed); a tilted one keeps a rotation `transform`;
  - rectangle and rounded rectangle → `rect`: orientation from the RDP outline's edge directions raised to the fourth power (double-angle formulas twice, length-weighted) and halved twice; sides by nearest-side least squares; corner radius chosen among 0, the set's `cornerRadius` and the estimate from how far the stroke stays from the sharp corner (r(√2 − 1)), preferring 0, then the set radius, when they fit nearly as well. A tilted rectangle keeps a rotation `transform`;
  - triangle and polygon (up to 8 sides) → closed `polyline`: RDP vertices (tolerance max(0.4, 4 % of size)), each side refitted by total least squares and turned to 0°/45°/90° when that moves its ends by no more than the tolerance, neighbouring sides intersected. Every vertex but one must lie at a detected corner, so a smooth curve is never a polygon. A quadrilateral with right angles is left to the rectangle;
  - open polyline (a check mark, a zigzag) → open `polyline`: at least one corner and every piece straight;
  - arc → `path` of cubic pieces of at most a quarter turn each, handle length (4/3)·tan(θ/4)·r with tan(θ/4) = |a × h| / (1 + a · h) for the bisector h; the stroke must turn one way, bow by at least 8 % of its chord and have a radius under four times its size;
  - line → `line` (as for straighten).
- **Snapping** (`snap`): free ends go to, in order, an existing stroke end within `endpoints.radius` (1 unit; the strokes join and the snap names the end), a guide within `guides.radius` (0.6 units) that is nearer than the nearest grid point (guide points first; a straight guide still rounds the coordinate along it to the grid), then the grid (`grid.step` 0.5 units). Shapes: circles snap to the keyline circle, rectangles to a keyline rectangle whose four edges are all within the guide radius, else bounding-box edges to the grid; tilted shapes snap their centre; polygon vertices snap like ends but never join strokes or snap to the keyline circle. Every unit default scales with the grid (grid size ÷ 24) except the grid step.

### Filled visual language
`closedStrokes` decides how a closed stroke is written: `stroke` (no fill, the set's stroke) or `fill` (the set's paint as fill, no stroke). The default is `fill` when the set's visual language is `filled` and `stroke` otherwise (outline, duotone, custom); the UI can pass either. Open strokes are always stroked, since a fill of an open curve is not what was drawn. A filled shape is the area inside the drawn centreline, so it is half a stroke width smaller than the stroked outline would look. Taps are always filled dots.

### Output and insertion route
Nodes are `path` (one subpath; `fill: none` and the stroke when stroked, `fillRule: nonzero`), `line`, `polyline`, `rect` or `ellipse`, with `visible: true`, `locked: false`, and the stroke `{ paint, width, cap, join, miterLimit }` from the set style. Paint defaults to the design system's default paint token.

**D2 should insert with `node.add`** (the same command as the Expert pen and shape tools): `{ type: 'node.add', payload: { iconId, index, node: { id: uuidV7(), ...result.node } } }`, one command per stroke, so each stroke is one undo step and is journalled, and the command and `assertProject` validators check it. "Undo snap" is a `node.update` (or undo plus `node.add`) with `result.freehand`. The SVG import route also works (golden SVGs import in strict mode with no diagnostics) but would add a worker round trip and lose nothing the engine needs, so it is only a test.

### Keyline guides
For a grid with live area L (the smaller side of the safe area), centred on the safe area: the keyline circle has diameter L; the square side, and the portrait and landscape short side, are 0.88·L and 0.78·L rounded to the grid's parity, so their edges land on whole units: 16 (L 14): circle Ø14, square 12, portrait 10×14; 24 (L 20): Ø20, 18, 16×20; 32 (L 26): Ø26, 22, 20×26. The keyline rectangles take the set's corner radius. Lines: both centre lines and the safe area's diagonals. Points: the centre and every rectangle corner. There is no optical baseline: icons sit in a square grid and are centred, and the baseline of a glyph in text is the icon font's business (`font.advance`, `lsb`).

## Determinism
Only `+ − × ÷`, `Math.sqrt`, `abs`, `min`, `max`, `round` and `floor` are used; angles never appear (cosines, cross products, half-angle identities and unit-vector products instead). The package is under the same ESLint bans as `packages/trace` (transcendental `Math` and `**`). There is no randomness, no clock and no state between calls, and ties are broken by index, so the same samples give byte-identical output, also with the samples shuffled (they are ordered by time) and with strokes fitted in any order. The test recordings use our own polynomial sine and a fixed-seed PRNG, so they are identical in every engine too.

## Tests and evaluation
- Stage tests next to each module (`packages/sketch/src/*.test.ts`): cleaning and resampling, smoothing, corners, closure and hooks, RDP, Schneider (exact cubic recovery, tolerance, G1), each recogniser, guides, snapping, output and the pipeline (toggles, filled style, joins, determinism).
- `packages/sketch/src/test-recordings.ts`: 14 synthetic recordings (15 strokes) with wobble and jitter: a jittery line, a diagonal line, a circle, an ellipse, a rough square, a rounded rectangle, a triangle, an arc, a check mark, an S curve, a nearly closed loop, a house, a heart and a magnifier (circle plus line).
- `tests/fixtures/sketch/sketch-recordings.test.ts`: recognition, deviation from the raw input (freehand under 0.45 units, result under 0.65), node-count bounds, snapping, joins, determinism over repeated and shuffled runs, golden SVGs (`tests/fixtures/sketch/golden`, `UPDATE_GOLDENS=1` regenerates) written by the real compiler, strict import of every golden with no diagnostics, `node.add` plus `assertProject` in outline and filled sets with undo, and a timing smoke check.
- `node scripts/sketch-eval.mjs <out-dir>` writes `grid.png` (each recording as recognised result and freehand fit: raw grey under fitted black, anchors orange, keylines blue), `evaluation.md` and the bundle size.

Results on 2026-12-27: 15 of 15 strokes recognised as expected; a 2000-sample stroke fits in about 3 to 5 ms on average in Node 24; the package is about 31.5 KB minified, 12.8 KB gzip.

## Known weaknesses
- Thresholds were tuned on synthetic recordings only; real mouse, trackpad and stylus input (D2) needs a check, especially the corner threshold and the 0.04 relative error limit.
- Very small closed shapes (a few units across) turn sharply everywhere, so the corner detector can find false corners in them.
- A rough rectangle whose sides bow outwards can lose to the ellipse; a rounded rectangle with a radius near half its short side is taken for an ellipse or circle.
- Polygon vertices are rounded to the grid one by one, so a triangle drawn deliberately off-grid moves by up to a quarter unit; turn grid snapping off to keep it.
- Pressure is accepted and ignored: the set style fixes the stroke width.
- Stroke joins are reported (`snaps[].endpoint`) but not merged into one path; D2 keeps them separate (below).

## D2: the Draw screen (2026-12-28)
- **A full-window view**, not a dialog or a tool in the editor canvas: the canvas takes the free height, and the editor is hidden until **Done**. It is a lazy component with its own budget bucket.
- **One command per stroke** (`node.add`), queued with every other edit, so a stroke drawn while the last is saving is not lost. **Undo snap** is `node.remove` plus `node.add` of `result.freehand` with the same id and index, in one transaction (one undo step).
- **Eraser**: whole layers only, one `node.remove` per gesture, hit-testing the flattened geometry (filled shapes also inside). Partial erase is deferred: it needs path splitting. **Clear all** removes every unlocked shape, since the model does not record which shapes were drawn.
- **Joins are not merged.** Each stroke stays a layer, which keeps undo, the eraser and editing per stroke; round joins and caps make joined ends look continuous.
- **Input**: pointer events with capture and coalesced events; pressure ignored. Palm rejection ignores touch while a pen is down and for 700 ms after it was last seen, and a pen takes over a stroke a resting palm began.
- **Engine on the main thread.** Over 95 strokes in Chromium, `fitStroke` took 1.4 ms (median), 4.9 ms (95th percentile) and 11 ms (maximum), so a worker is not worth its round trip.
- **Background picture** (a drawing aid): persisted per icon in IndexedDB, outside the project, so it survives a reload and can never be exported or shared with a project file. The cost is that removing an icon leaves its picture behind; the user guide says so.
- **Phones can draw** (decided by the product owner on 2026-12-28, reversing for Draw only the preview-only rule D2 first shipped with). The Draw screen and its entry points and palette commands work on narrow touch screens; every other edit stays unavailable there. Below 720 px the pen, assist and picture panel is a bottom sheet. A second finger cancels the stroke in progress and no touch draws until the fingers lift. **Take over editing** also works on a phone, since a second tab would otherwise block drawing. **Trace it automatically instead** is not offered on a phone.

### Thresholds with pointer input
Strokes driven through the browser along jittered paths, three trials each, at three noise levels (wobble and jitter in icon units: mouse 0.1 and 0.05, trackpad 0.25 and 0.1, rough 0.4 and 0.18):

| Stroke | mouse | trackpad | rough |
| --- | --- | --- | --- |
| line, diagonal | line 3/3 | line 3/3 | line 3/3 |
| circle | circle 3/3 | circle 3/3 | circle 1/3 |
| square, triangle | recognised 3/3 | recognised 3/3 | recognised 3/3 |
| check mark | polyline 3/3 | polyline 3/3 | polyline 1/3 |
| house roof, house body | polyline 3/3 | polyline 3/3 and 2/3 | polyline 3/3 and 2/3 |
| door (4 × 6 units) | polyline 3/3 | freehand 3/3 | freehand 3/3 |
| heart | freehand 3/3 (correct) | freehand 3/3 | freehand 3/3 |

The misses fall back to the freehand path, which keeps what was drawn, rather than to a wrong shape, so the thresholds are unchanged. This is simulated input: a check with real trackpads and styluses is still open.

## D3: set tiles and preview (2026-12-28)
- **Tiles under the canvas** (a toolbar of buttons with one tab stop), in set order, not the Set overview's name order: a kit then reads as it was listed. The strip is windowed like the overview, so a large set costs only what is on screen; each picture validates and renders one icon and is cached by what it shows. The Set overview stays the place to search and select; it now shows done marks and counts them.
- **Previous and next** wrap around, so the button under the finger never disables. Keys `[` and `]` (by physical key, like B, E and G): Alt+arrows are the browser's Back and Forward.
- **Done mark:** `IconV1.done?: true`, set and cleared through the existing `icon.updateMetadata` (`patch.done: true | null`), so it is journalled, undoable and in the project file. It is an optional field within schema 1.1, as `opticalMaster` and `motion` were: no migration, and a file without it is unchanged. The cost, also the same, is that a build from before this change rejects a file that has a mark. An extension namespace would have avoided that, but the mark is a property of an icon, and the schema should check it. A duplicate is not done.
- **Starter kits** are lists of names (common interface concepts; no artwork, no third-party set). A kit is one transaction of ordinary `icon.add` commands, so one undo step and no new command. Names already in the set or reserved by it are skipped. The one exception to only adding: a set that holds nothing but the untouched `icon-N` made by **Draw new icon** has it replaced in the same transaction, since a phone has no other way to remove it.
- **Undo across icons:** when undo or redo removes the icon on screen, Draw goes back to the last icon shown that still exists; with none it closes, as before.
- **Preview** is drawn from the model after each command (not during a stroke) through the same `data:` image path as the overview, with fixed light and dark surfaces and token colours of each theme. The sample interfaces are single images to assistive technology: they look like controls and are not. Beside the canvas from 1100 px, above the settings below that, under the tiles on a phone.
- **Export** is the editor's own dialog, opened over the Draw screen; on phones export stays unavailable. Undrawn tiles export as empty icons, as any empty icon does.
- **Size.** The Draw bucket goes from 26.39 to 31.73 KiB gzip (limit 40); the initial bundle from 493.93 to 494.13 kB raw (limit 500), for the field, the `done` patch and the host wiring.

## Phone export and single-icon edits (2026-12-28)

Decided by the product owner after D3: a drawing must be able to leave the phone, and a single icon must be removable. This replaces "export stays unavailable" in D2 and D3 above; the rest of the phone view stays preview only.

- **Phone export.** The same Export dialog, from the Draw screen and from the preview screen, where **Save project file** also works (it is the ordinary save, which downloads where there is no file picker). Below 600 px with a coarse pointer the dialog is a full-screen sheet. **Export SVG**, **Download sprite**, recovery and every edit outside Draw stay off.
- **Share.** `Share…` appears where `navigator.canShare({files})` is true and calls `navigator.share({files})` with the file a download would get. It is built before the click, because sharing needs the click's activation; the one exception is a font with new codepoints, which are saved first. A cancelled sheet does nothing; any other failure downloads instead and says so. Chromium's share service accepts only an allowlist of file types, which has no ZIP or `.iconproj`, so on Android Chrome **Share…** is expected to end in the download; Safari shares both. Sharing loose SVG or PNG files instead was not done, as it would drop the licence files and the manifest. No markup or URL sink is involved, so the CSP and the Trusted Types policies are unchanged.
- **Empty icons** (no nodes; variants only change or hide nodes) are left out of every compiled target by default, on phone and desktop, with the count and **Include empty icons**. The project file keeps every icon. The filter is in the export wizard only: the compiler and CLI are unchanged, so `iconforge compile` of the saved project equals the browser's package when the set has no empty icons or they are included, and has the extra empty files otherwise. The sidebar's **Download sprite** has no place for the note and is unchanged.
- **Delete and rename** use the existing `icon.remove` and `icon.rename` commands (journalled, one undo step each); no new command and no schema change. They are offered on the Draw tiles (an options button under each tile, the context menu, Delete and F2) and on the Set overview cards. Delete acts at once and offers Undo in a toast that stays until the next edit, after which Undo would mean something else. Draw does not delete the only icon, since it draws on one. A background picture stays in IndexedDB, so Undo restores it with the icon.
- **Reorder** (move left or right) is deferred: there is no `icon.reorder` command, and adding one means a command schema and validator change.
- **Size.** The initial bundle goes from 494.13 to 495.59 kB raw (limit 500): the two deferred dialog parts and their wiring. The dialog's file list, licence summary and their styles moved out of the shell into a lazy chunk, so the addition stays small. The Draw bucket goes from 31.73 to 32.4 KiB gzip (limit 40).

## D4: smooth drawing tools (2026-12-28)

Four tools (curvature pen, smooth brush, select, shape builder) and a symmetry mode on the Draw screen. No new dependency, command or schema change: everything is `node.add`, `node.remove`, `node.update` and `node.outlineStroke`, one gesture to one undo step.

- **Curvature pen.** Uniform Catmull-Rom through the clicked points, written as cubic Béziers: each handle is a sixth of the chord between the neighbours, clamped to half the segment so uneven spacing does not loop. An open end and a corner take a half-way handle; two corners give a straight line. Rational arithmetic only. Alt-click or long-press (500 ms) makes a corner, tapping the last point toggles it, a double tap or Enter finishes, the first point closes. A draft of two or more points is kept when the tool or icon changes, or on **Done** and **Export…**; Esc discards it. The assists (recognition and snapping) do not apply to it.
- **Smooth brush.** Only what is under the brush moves. Segments are split where they enter and leave it (in sixteenths, de Casteljau), the covered runs are resampled, relaxed by a weighted Laplacian that falls to zero at the rim, and refitted with the D1 curve fitter, keeping the tangents at the cuts. Open ends stay put and segments outside are byte for byte as before. One `node.remove` and `node.add` (same id and place) per changed path in one transaction, because `node.update` cannot set path geometry. Lines, rectangles and ellipses are left alone.
- **Select: width, ends, corners.** Widths are 0.5, 0.75, 1, 1.25, 1.5 and 2 times the set's stroke width, so a drawing stays within the set's style; **Match set style** puts width, ends and corners back.
- **Stroke to outline** is the existing `node.outlineStroke` with the Rust outline WASM that Expert mode uses. Dashed strokes are refused.
- **Shape builder.** Regions of the chosen closed shapes (at most 6, else the selection has to narrow it) are computed with the existing Paper.js adapter in the existing boolean worker. A drag merges every region it crosses, and the other regions of those shapes are kept; Alt-drag, or **Remove**, deletes them. A shape touched in all its regions goes in whole. The result takes the place and style of the backmost shape, so stroked shapes stay stroked.
- **Symmetry** (off, left and right, top and bottom, both) mirrors pen strokes and curves about the canvas centre, previewed live, as ordinary independent layers in one transaction. A mirror image that lands on a shape already made (within 0.05 units) is dropped. It does not tie the halves together afterwards, and the brush and the shape builder ignore it.
- **Shortcuts.** C, S, V, M and Y (cycle symmetry), by physical key like B, E and G; none clashes with the command registry, which uses modifiers.
- **Size.** The tools are their own lazy chunk (10 KiB gzip, new bucket, limit 16), with the curve and brush code behind `@iconforge/sketch/tools` so it stays out of the Draw bucket, which goes from 32.43 to 34.80 KiB (limit 40). The initial bundle goes from 495.59 to 495.60 kB raw (limit 500).

### Known weaknesses of D4
- The brush and curve defaults were set on synthetic input; a person with a real pen has not tried them.
- Refitting after smoothing can change the node count, and repeated brushing flattens detail until the stroke is nearly straight between its ends.
- The curve pen cannot reopen a finished path to move its points; Expert mode's path editing can.
- The shape builder shows regions only for filled area: the stroke width is not part of a region, and very thin slivers (under 0.02 square units) are dropped.
- Selection is by tapping one shape at a time (or **Next shape**); there is no marquee.

# User Guide

IconForge runs in your browser. Projects are stored locally (IndexedDB) and can be saved as `.iconproj` files. Nothing is sent to a server. Supported browsers: current Chromium-based browsers, Firefox and Safari (WebKit). Phone-sized touch screens show a preview-only editor; you can still [draw](#draw-an-icon) and [export](#on-a-phone).

Contents: [Start a project](#start-a-project) · [Modes](#beginner-and-expert-modes) · [Starter library](#starter-library) · [Shapes](#drawing-shapes) · [Import SVG](#import-svg) · [Style and Make Consistent](#style-and-make-consistent) · [Validation](#validation-and-fixes) · [Components and variants](#components-and-variants) · [Boolean and Outline stroke](#boolean-and-outline-stroke) · [SVG source editor](#svg-source-editor) · [Recipes and AI proposals](#recipes-and-ai-proposals) · [Font Lab](#font-lab) · [Export](#export) · [Saving](#saving-and-recovery) · [Offline](#offline-and-install) · [Shortcuts](#keyboard-shortcuts)

## Start a project

With no project open (or via the **Projects** button) the home screen asks "What do you want to make?".

1. Choose the visual language for the set: **Icon grid size** (16, 24 or 32 square; 24 is the default), **Starting style** (Outline, Filled or Duotone), **Starting stroke weight** (default 1.75) and **Starting roundness** (default 2).
2. Pick a start (every start has an icon next to its name; the buttons are disabled while a project is being opened or saved):
   - **Pick & modify** creates the project and opens the starter picker.
   - **Build from shapes** creates the project with a blank icon.
   - **Import existing set** takes several SVG files (up to 500 at once) and imports each one.
   - **Open a saved .iconproj** opens a file you saved earlier.
   - **Describe** is disabled: no AI provider is built in. Expert mode's Recipe tab can take pasted proposals (see [below](#recipes-and-ai-proposals)).
3. Under **Your projects** the list of projects stored in this browser profile lets you reopen one. The list is local to this browser; to share, [export or save a file](#saving-and-recovery).

Rename the project and change the set padding (safe area) in the inspector.

## Beginner and Expert modes

- **Beginner** (default): starters, basic shapes, size and style controls, set overview, Make Consistent, export. Every disabled control shows a one-line reason, and where one exists, the Expert alternative. For example Ellipses have no Roundness, and an open filled path can be neither thickened nor rounded until it is closed. Beginner does not convert between outline and filled, because they are different geometry.
- **Expert**: switch with the **Expert mode** button or Alt+Shift+E. Adds the Expert inspector (exact geometry), path editing, Boolean, Outline stroke, and a dock with the tabs **SVG, Paths, Components, Variants, Font, Preview, Validation, Recipe**. Expert code loads only when needed, so Beginner stays light.

## Theme

IconForge follows your system's light or dark setting. The moon button (**Dark theme**) in the top bar switches the app and remembers your choice in this browser.

## Starter library

**Pick starter** (sidebar) opens a searchable picker with a category filter and paging. The library has 448 original, MIT-licensed icons in 14 categories. Choosing one adds it to the project with its source and licence recorded as provenance. Starters follow the project's grid.

## Draw an icon

Draw with a mouse, trackpad, finger or pen, much as you would write a letter. Each stroke becomes a clean vector stroke in the set's style.

1. **Draw new icon** (left rail) makes an empty icon and opens the Draw screen. To draw on the selected icon, use **Draw** above the canvas. Both are also in the command palette ("Draw icon", "Draw a new icon").

2. Draw on the large canvas. The guides show the safe area, the centre lines and the circle, square, portrait and landscape keylines; hide them with **Show guides** (or G). The choice is remembered. Shapes already in the icon are shown, so new strokes can join them.
3. When you lift the pen, the stroke is tidied: a near-straight line becomes a line, a rough circle, ellipse, rectangle or triangle becomes that shape, a tap becomes a dot, and everything else stays a smoothed freehand path. Ends snap to other strokes, guides and the grid.
4. Press **Done** to return to the editor. Every stroke is an ordinary layer, saved as you go.

On a phone, the Draw screen is the one place you can edit: the same buttons and commands work, and before there is a project, **Draw new icon** under the "Mobile preview only" line creates one. **Pen settings** opens the assists, pen and background picture as a sheet. The set tiles sit under the canvas and scroll sideways, with the preview below them. One finger draws; a second finger cancels the stroke, so a pinch never leaves a mark. Other edits still need a larger screen. Your drawings are kept in the phone's browser, which may clear its storage, so [save a project file or export](#on-a-phone) what matters.

| Control | What it does |
| --- | --- |
| Pen (B), Eraser (E) | The eraser removes whole shapes that you tap or drag across, in one undo step. Locked layers stay |
| Curvature pen (C), Smooth brush (S), Select (V), Shape builder (M) | See [Smooth drawing tools](#smooth-drawing-tools) |
| **Symmetry** (Y) | Off, left and right, top and bottom, or both: see below |
| Undo, Redo (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z) | One stroke at a time |
| **Undo snap** | After a recognised shape: replaces it with your freehand stroke. One undo brings the shape back |
| **Clear all** | Removes every unlocked shape of the icon, after asking. Undo restores them |
| **Assists** | Switch straightening, shape recognition and snapping to the grid, strokes or guides on or off, and set the smoothing |
| **Pen** | Width, line ends and corners, taken from the set style. A note tells you when yours differ; **Use the set style** puts them back |

Pen pressure is ignored. While a pen is in use, touches are ignored, so you can rest your hand on the screen.

Freehand drawing needs a pointing device. With a keyboard only, use the **Add shape** buttons in the editor, or **Add path** in Expert mode.

### Smooth drawing tools

Each action is one **Undo** step, with mouse, pen or finger.

- **Curvature pen (C).** Click or tap points and a smooth curve passes through them. **Alt-click** or press and hold for a corner; tap the last point again to switch it between smooth and corner. Tap the first point to close the shape. Double-click, **Enter** or **Finish** keeps the curve; **Backspace** removes the last point; **Esc** cancels. Changing tool or icon keeps an unfinished curve of two or more points.
- **Smooth brush (S).** Drag over part of a freehand or curved line to even it out; drag again for more. Only the part under the brush changes, and the ends stay put. Choose the **Brush size**. Lines, rectangles and ellipses are already clean and are left alone.
- **Select (V).** Tap shapes to select them (or use **Next shape**). For strokes, choose **Stroke width** (from half to twice the set's width), **Stroke ends** and **Stroke corners**; **Match set style** puts the set's values back. **Outline stroke** turns the stroke into a filled shape, which **Undo** reverses. **Delete shapes** removes the selection.
- **Shape builder (M).** Works on closed shapes: the selected ones, or all of them if none is selected (up to 6). Drag across overlapping regions to merge them; **Alt-drag**, or choose **Remove**, to cut them away. **Merge all** unites every region without dragging.
- **Symmetry (Y).** While it is on, strokes and curves are mirrored about the centre of the canvas as you draw, and the copies are added as ordinary layers that you can change one by one.

### Draw a whole set

The tiles under the canvas are your icons, in the order they were added. The one you are drawing is highlighted.

- **Move between icons:** choose a tile, or use **Previous icon** and **Next icon** (the [ and ] keys). With the keyboard the tiles are one tab stop: the arrow keys, Home and End move between them and Enter opens one.
- **Mark done** puts a check mark on the icon's tile (and on its card in the Set overview, which counts them). It is saved in the project file, can be undone, and changes nothing that is exported. Choose it again to clear it; a duplicated icon starts not done.
- **Start from a kit** adds a set of named, empty icons to draw: **App basics** (home, search, settings, user, bell, plus, close, menu, check, trash, edit, share), **Commerce** (cart, bag, tag, credit-card, receipt, gift, truck, package, store, percent, heart, star) or **Media** (play, pause, stop, skip-back, skip-forward, volume, volume-off, microphone, camera, image, video, music). Kits are names only, with no artwork. Names you already have are skipped, an untouched first `icon-1` is replaced, and one **Undo** removes the whole kit.
- **Preview** shows the icon at 16, 20, 24, 32 and 48 px and in a sample toolbar, list row and tab bar (with its neighbours in the set), on a light and a dark surface. It updates after every stroke.
- **Delete or rename an icon:** the **⋯** button under a tile (or right-click or press and hold the tile) opens **Options for …** with a name field, **Rename** and **Delete icon**. On a focused tile, Delete removes it and F2 renames it. A toast offers **Undo** until your next edit (Ctrl/Cmd+Z works too). Names use letters, numbers and hyphens and are unique in the set. The only icon cannot be deleted from Draw. The same options are on every card of the **Set overview** (the **⋯** button, right-click, Delete or F2).
- **Export…** opens the usual [export dialog](#export). Tiles you have not drawn yet are [left out](#export) unless you ask for them.

### Background picture

To draw over a photo, sketch or logo, choose **Add background picture** on the Draw screen (or drop a file on the canvas): PNG, JPEG or WebP, up to 20 MB and 4096 × 4096 pixels. It shows at 30 % opacity. Adjust **Picture opacity** and **Picture size**, turn on **Move picture** and drag it (or use the arrow keys on that button), **Fit to canvas**, untick **Show picture**, or **Remove picture**. To have IconForge trace it for you, choose **Trace it automatically instead**, which opens [Trace image](#trace-an-image) with the same file.

**Privacy.** The picture is a drawing aid only. It is never added to the icon, never exported, never written to the project file or recovery data, and never leaves your device. It is kept in this browser's storage (IndexedDB, database `iconforge-draw`), one per icon, until you choose **Remove picture** or clear the site's data. Deleting an icon or removing a project does not remove its picture (undoing a delete brings the icon back with it), so remove pictures you do not want to keep, above all on a shared computer. If the browser cannot store it, the picture lasts until you close the page, and the screen says so.

## Drawing shapes

Add shapes from the toolbar or the [command palette](#keyboard-shortcuts): rectangle, rounded rectangle (uses the set corner radius), ellipse, outlined rectangle and ellipse (stroked), line, polygon, polyline, and path (Expert only).

- Click a layer or the canvas to select; Shift-click for multiple. Drag to move (whole-unit snapping).
- With a layer focused, the arrow keys move it one icon unit; Delete or Backspace removes it. You can also type an exact X/Y in the inspector.
- Group selection (Ctrl/Cmd+G) and Ungroup (Ctrl/Cmd+Shift+G); Align and Distribute; Flip horizontal and vertical; Hide/Show and Lock/Unlock per layer.
- Fill colour, stroke weight, roundness and icon name are edited in the inspector. Icon names are normalised to slugs and must be unique.
- On a closed filled shape with no stroke, Weight becomes **Thicken by** (a negative number thins the shape) and, for paths, Roundness becomes **Round corners (radius)**, which rounds every corner, inside corners too. Both reshape the outline itself, turn the shape into a path made of short straight segments, and are one undo step each. Parts thinner than the corner diameter disappear when rounding, and the editor says so.
- Icon semantics: mark an icon decorative, informative or interactive. Informative labels become the SVG `<title>`; decorative exports are `aria-hidden`. Choose interactive for an icon that is the only content of a button or link: it exports hidden too, and its accessible name is listed under `controlLabels` in the build's `manifest.json` so you can put it on the button (`<button aria-label="Close">`).
- Project files: IconForge now saves format 1.1. Files and browser projects from format 1.0 open and upgrade automatically; older IconForge versions open 1.1 files read only.
- Toggle **Show grid / Hide grid** for grid and safe-area guides (guides never change the export). **Preview sizes** shows the icon at 16, 20, 24 and 32 px on light and dark surfaces in button, navigation and toolbar contexts.
- **Set overview** shows every icon in a searchable grid with live warnings (24 icons per page); opening a card returns to the editor.
- Undo and redo (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z) cover every edit.

## Import SVG

Use **Import SVG** in the sidebar (one file), or **Import existing set** on the home screen (several files). Imports run in a worker through a hardened parser. The original bytes are kept with the project and a provenance record stores the source hash and any licence you know.

**What is supported:** paths, basic shapes, groups, `use`/`symbol` references within the file, flat fills and strokes, simple transforms, and simple `clipPath` children (flattened by Boolean intersection, reported as `import.clip-flattened`).

**Limits:**

| Limit | Value |
| --- | --- |
| File size | 2 MB |
| Elements | 5,000 |
| Path data per attribute | 200,000 characters |
| Nesting depth | 32 |
| Coordinate magnitude | 1,000,000 |
| `use` depth / expanded nodes | 8 / 2,000 |
| Parse time | 2 s (worker is terminated on overrun) |

**Rejected with a message that names the construct and a fix:** scripts and `on*` handlers, `foreignObject`, embedded or linked images, external references and `javascript:`/`data:` URLs, DOCTYPE and entities, style sheets and `class`, text, gradients and patterns, filters, masks, animation, links, markers, `<title>`/`<desc>`/`<metadata>`, and stroked, `objectBoundingBox`, nested or non-shape clip paths. Over-limit input fails with an `import.*` code such as `import.source-limit`. A rejected file changes nothing. In a multi-file import each failure is listed and the others still import (the summary reads "Imported N of M files").

**Canvas fitting.** If the SVG's viewBox is not already your grid, art is scaled uniformly to the largest size that fits the grid, centred, with stroke widths scaled too. If painted art (including stroke) would still cross the safe area, the scale is reduced to keep it inside. You see `import.canvas-fitted` (info; a warning when the safe-area reduction applied). The original SVG is stored untouched. An icon whose canvas does not match the set grid (older projects, edited viewBox) shows a "Canvas mismatch" note; re-import to fit it.

## Trace an image

Use **Trace image** in the sidebar (next to Import SVG) or the command palette (**Trace image…**) to turn a logo, a scan or a pixel icon into one editable vector icon. PNG, JPEG and WebP files work; choose one or drop it on the dialog. Everything happens on your device in a worker, and the picture is never uploaded or kept.

The dialog shows a live preview over your picture. Change an option and the preview updates after a short pause (a trace that is still running is cancelled when you change something). The line under the preview shows the node count, the SVG size and the source size.

| Option | What it does |
| --- | --- |
| Mode | **Single colour** (default) makes one shape from dark ink on light paper. **Colours** makes one layer per colour (below) |
| Show | The traced shape, your picture, or both overlaid |
| Threshold | **Automatic (Otsu)** picks the dark/light cut-off for you; **Choose a level** shows a slider (0 to 255) |
| Invert | Trace the light shapes instead of the dark ones (white logo on a dark background) |
| Smoothness | 0 gives straight-edged polygons, 1 keeps clear corners, higher rounds more |
| Remove specks | Ignores blobs smaller than this many source pixels (dust and scanner noise) |
| Simplify | Higher values give fewer nodes and a looser fit |
| Smooth small images | Images up to 64 px are enlarged with smooth interpolation before tracing, so a 24 px picture traces to clean curves instead of pixel steps. Turn it off for deliberate pixel art |
| Target grid | 16, 24 or 32; defaults to your project grid. The trace is centred and scaled to fit |

**Colours mode.** Choose **Colours** to trace a flat-colour logo or illustration into stacked colour layers. The options change to:

| Option | What it does |
| --- | --- |
| Number of colours | **Automatic** finds as many as the picture has, up to 8; or pick 2 to 8 |
| Keep the background colour | Off by default: the colour around the edge of the picture is left out, so the icon has no background plate. Transparent areas are never a colour |
| Layering | **Stacked** (default): each colour also covers the colours above it, so no thin gaps show between colours. **Cutout**: each colour covers only its own area (for cutting or knock-out) |
| Palette | A swatch with its hex code for every colour found. Untick one to leave it out of the icon (the preview updates; the last colour cannot be unticked) |

The preview shows every layer in its colour; the line under it adds the number of colours. Smoothness, Remove specks, Simplify, Smooth small images and Target grid work as in single colour mode (Threshold and Invert belong to single colour mode only). **Add icon** creates one node per colour, named for example "Colour 1 #1f6feb" (largest area at the bottom), in one undoable step. The colours are fixed colours of the icon: they do not follow your icon colour setting, so with a single-colour style the Check panel may suggest replacing each colour with a paint token (an info note you can ignore), and an icon font made from the icon uses the combined shape without colour. Flat colours work best; photos, gradients and soft shadows become a few posterised colours, and a one-pixel line of a different colour can be lost.

**Add icon** adds the result as a normal icon through the same hardened importer as Import SVG, so it is one undoable step and the usual validation and canvas fitting apply. **Cancel** adds nothing.

**Works best on** a single dark shape on a light background (or the reverse): logos, line art, glyphs. Photos and gradients trace to a mess; use Colours mode for flat multi-colour artwork.

**Limits:** files up to 20 MB and images up to 4096 by 4096 pixels. A larger or unreadable image shows a plain message and nothing changes. Tracing a 1024 px image takes well under a second on a typical computer.

**Provenance.** The icon's record keeps the traced SVG (as with any import) and, next to it, the picture's file name, size, SHA-256, size in pixels, the tracer version and your settings (in Colours mode also the colour count, layering and the palette). The picture itself is not saved in the project, which keeps projects small and your source private; the hash lets you check later that a file is the one you traced. Check that you have the right to trace and use the picture, and set a licence on the icon.

## Style and Make Consistent

The **set style** (style, stroke weight, set padding, corner radius) lives in the project's design system and is edited in the inspector.

**Make consistent** (sidebar button; label shows the number of selected icons, else it covers the whole set) applies the set's stroke, corner and paint policies to many icons:

1. Select icons in the overview (optional), click **Make consistent**.
2. A **dry-run preview** shows per-icon before/after values (width, cap, join, miter limit) and canonical SVG thumbnails. Icons with variants or component instances are identified.
3. Apply from the current preview. The batch is one journalled command and one undo step. A stale preview cannot be applied.

## Validation and fixes

Rules (each has a severity you can override per set and per icon):

| Rule | Checks |
| --- | --- |
| `rule.stroke-width-mismatch` | Stroke width equals the set value |
| `rule.stroke-cap-mismatch`, `rule.stroke-join-mismatch`, `rule.stroke-miter-limit-mismatch` | Stroke cap, join and miter limit |
| `rule.safe-area` | Visible content inside the safe area (stroke expansion not included) |
| `rule.grid-alignment` | Anchor points and edges on the grid (uses the icon's own canvas when it mismatches the set) |
| `rule.corner-radius-mismatch` | Rounded rectangles use the set corner radius |
| `rule.default-paint-token` | Fills and strokes use the set default colour token |
| `rule.naming-pattern`, `rule.duplicate-name` | Names and aliases follow the set naming pattern; every name and alias is unique |
| `rule.open-path-fill` | Filled open paths |

Open the **Validation** dock tab (Expert, Alt+Shift+V). Selecting a finding jumps to its layer. **Fix** applies the mechanical fix for stroke findings on directly editable nodes as one undoable command; findings without a safe automatic fix say why. Fixes are recomputed from the current state, so stale or altered diagnostics are rejected. The same checks run in the [CLI](CLI_AND_MCP.md#validate).

## Motion

Select an icon and pick a **Motion** in the inspector: Spin, Pulse, Bounce or Draw on (traces the strokes). Set the duration in milliseconds (200 to 10000) and whether it loops or plays once, then **Apply motion**; *None* removes it, and Undo works as usual. **Preview motion** plays it on the canvas (a loop plays three times). SVG, sprite and framework exports then include `motion.css`: add the class `iconforge-motion-<icon name>` to the `<svg>`, `<img>` or the `<svg>` around a sprite `<use>`. Motion stops for people whose system asks for reduced motion. Draw on needs the icon inline or as a sprite; in an `<img>` it shows the icon still.

## Components and variants

Expert mode, **Components** and **Variants** dock tabs.

- **Components**: *Create from selection* makes a reusable component. *Add parameter* declares number or boolean parameters (with defaults and ranges); *Bind* ties a parameter to a node's stroke width, radius or visibility. *Insert instance* places an instance; *Apply arguments* sets its values. Rename, edit details or *Remove component* (destructive, confirmed).
- **Variants**: *Add variant* creates a named variant with style, size and state dimensions and node overrides. *Reset to base* clears overrides. Variants export as their own files, sprite symbols and font glyphs (`icon-variant`).
- **Optical-size masters**: tick *Optical-size master* on a variant that sets only a size (for example a simpler 16px drawing). PNG and ICO exports then draw each size from the nearest drawing, the base icon counting as its grid size, and make no separate raster files for the master. The variant list marks it with "master".

## Boolean and Outline stroke

Expert inspector buttons (also in the palette):

- **Boolean** Union, Subtract, Intersect, Exclude: select two or more unlocked top-level layers that are closed, unstroked shapes. If a layer is stroked or open, run Outline stroke or close the path first. The result is one undoable command; an invalid result is not applied.
- **Outline stroke** converts selected stroked, undashed layers into filled geometry using the Rust/WASM outliner (curve-preserving; dashed strokes are not supported yet and say so).

## SVG source editor

**SVG** dock tab (Expert, also via the palette). Edit the icon's SVG text directly. After 300 ms idle the text is parsed by the same importer as files; problems appear as findings with line and column links. Nothing can be applied while there are errors. **Apply to icon** commits one undoable change; **Revert to icon** reloads the current icon (needed if the icon changed elsewhere). `data-if-id` attributes keep layer identity across edits and are never exported. Source is limited to 256 KiB.

## Recipes and AI proposals

**Recipe** dock tab. A recipe is a declarative JSON document: a canvas, named parameters (number with min/max, or boolean), nodes (`rect`, `document`, `circle`, `ellipse`, `line`, `polyline`, `regularPolygon`, `arc`, `medicalCross`, `component`) that may reference `$parameters`, and paint. Nothing in it executes.

- Edit the JSON; validity and a live preview show as you type. Change parameters with the generated fields; only geometry using them regenerates.
- **Create icon from recipe** makes a new icon; **Update this icon** re-evaluates a recipe-made icon; **Revert edits** discards changes.
- **AI proposal**: paste proposal text (JSON only, up to 64 KiB) and choose **Review proposal**. The text is schema-checked and evaluated before any preview exists. You see a diff of changes (a proposal that modifies an icon must keep its canvas size and may use only components the project has). **Apply proposal** applies it as an `ai-proposal` command (one undo step); **Discard proposal** drops it.
- **Ask a provider** appears only when the app is opened with the flag `?ai=1` (or `localStorage` key `iconforge:flag:ai` = `1`) *and* a host page has registered providers on `globalThis.iconforgeProposalProviders`. IconForge bundles no provider, endpoint or key. Your request (up to 1,000 characters) is shown before anything is sent.

## Font Lab

**Font** dock tab (Expert). Turns the icon set into a font; each icon and each variant is a glyph.

- **Font settings**: family name, CSS class prefix, units per em (1000, 1024 or 2048), first private-use codepoint (hex, default E000), ligatures, merge layers, and the flavours to build (OTF, TTF, WOFF2). Save font settings stores them in an export profile.
- **Glyphs** table: glyph name, codepoint (blank = auto), ligature text, advance width, left bearing, per-row save. **Assign codepoints** persists the auto-assigned values. Conflicts (duplicates, non-private-use values, bad names) are flagged exactly as the compiler would reject them.
- **Diagnostics** list font problems. **Build preview font** compiles in a worker and shows each source icon next to its font glyph with test text rendered in the built font. **Run verification** compares rasterised glyphs against the SVG source at 48 px (gate: IoU at least 0.98).

## Export

**Export…** (header, or Ctrl/Cmd+K then "Export icons…") opens a wizard. Pick a target:

| Target | Output (ZIP unless noted) |
| --- | --- |
| SVG files | One clean SVG per icon |
| SVG sprite | `sprite.svg` with sorted `<symbol>` entries and a usage page |
| Project file | The editable project as `.iconproj` (size shown is an upper bound) |
| PNG images | Transparent bitmaps at chosen sizes (16, 24, 32, 48, 64, 96, 128, 192, 256, 512; default 16, 32, 48, 64, 128, 256); theme and padding 0 to 40 percent |
| ICO | Multi-size ICO per icon (16, 24, 32, 48, 64, 128, 256; default 16, 32, 48, 256) |
| Icon font | OTF/TTF/WOFF2, CSS and demo page; settings come from Font Lab |

Advanced options include SVG precision (0 to 3 decimals; default 3) and sprite ID prefix (default `if-`). **Empty icons** (no shapes, such as starter-kit tiles you have not drawn) are left out of every target except the project file, with a note such as "3 empty icons skipped"; tick **Include empty icons** to export them too. The project file always holds every icon. The [CLI](CLI_AND_MCP.md#compile-alias-export) compiles every icon in the project, so its output matches the browser's when the set has no empty icons or you include them.

The wizard lists every file with sizes, warnings (such as unknown licences) and a licence summary. `LICENSES.txt`, `ATTRIBUTIONS.md` and `manifest.json` are included. If compilation fails, nothing is offered for download, so you never get a partial package. If the raster engine cannot load, PNG and ICO are disabled with a reason; editing and other exports still work. For the same icons, browser output is byte-identical to the [CLI's](CLI_AND_MCP.md#compile-alias-export).

**Framework packages** builds React, Angular, Vue and web component packages in one ZIP. Tick the frameworks you want and give the npm package name (left blank, it is made from the project name, such as `medical-icons`); each framework gets its own package, such as `medical-icons-react`. *Advanced settings* hold the precision, the version (default 0.1.0) and the element prefix for web components and Angular selectors (default `if`). Nothing is published: you check and publish the packages yourself. The CLI builds the same packages (`compile --framework`, see [CLI and MCP](CLI_AND_MCP.md#framework-packages)).

The sidebar also has quick **Export SVG** and **Download sprite** buttons for the active icon and the set. **Download sprite** includes empty icons.

Where the browser can share files, **Share…** beside **Download** hands the same file to the system's share sheet. Some browsers offer sharing but refuse ZIP files (Chromium on Android does); the file is then downloaded instead, with a message.

### On a phone

**Export…** is on the Draw screen and under the "Mobile preview only" line, with the same targets and settings; the dialog fills the screen. **Save project file** under the same line saves the `.iconproj` (a download), which you can open on a computer.

## Saving and recovery

- Every committed command is saved to the browser journal automatically. The header chip shows exactly one of: **Saved to file**, **Saved in browser only**, **Saving…**, **Read-only (open in another tab)**, plus the failure states **Save failed** and **Recovery needed**.
- **Save to file** (Ctrl/Cmd+S) writes a `.iconproj`. Browsers with a native file picker reuse the chosen file for the session; others download. A reminder appears after 30 minutes of browser-only changes. Because browser storage can be cleared, save a file for anything that matters. If persistent storage is denied you see a warning with a Save to file button.
- **Open a saved .iconproj** restores a project (also into a fresh browser profile). Older files are migrated; files from a newer major or unsupported version open read-only.
- **Another tab** opens read-only; **Take over editing** moves the writer lock.
- **Crash recovery**: after an unclean exit the next load shows a "Recovered N changes" banner below the top bar with **Inspect changes** (a list) and **Dismiss**. A damaged journal tail offers **Recover valid edits**. A damaged checkpoint opens a read-only reconstruction; **Download recovery data** saves the raw stored row as JSON and **Recover as copy** creates a separate editable project (new history).
- Project files are limited to 16 MiB of project JSON and are checked on open against size, ratio and path rules (zip-bomb and path-traversal protections).

## Offline and install

IconForge is a PWA. After the first load it works offline, and your browser can install it (manifest name "IconForge"). When a new version is ready you see "A new version of IconForge is ready" with **Reload now** or **Later**; if you have unsaved browser-only work, save a file first. Offline needs a secure context (HTTPS or `localhost`).

## Keyboard shortcuts

Open the **command palette** with **Ctrl/Cmd+K** or the **Commands** button. Type to search, Arrow Up/Down to move, Enter to run, Escape to close. Commands that cannot run now stay listed with the reason.

| Shortcut | Action |
| --- | --- |
| Ctrl/Cmd+K | Command palette |
| Ctrl/Cmd+S | Save project to file |
| Ctrl/Cmd+Z | Undo |
| Ctrl/Cmd+Shift+Z | Redo |
| Ctrl/Cmd+G | Group selection |
| Ctrl/Cmd+Shift+G | Ungroup selection |
| Alt+Shift+E | Toggle Expert mode (Option on macOS) |
| Alt+Shift+V | Open Validation dock |
| Arrow keys on a focused layer | Move one unit |
| Delete / Backspace on a focused layer | Remove layer |
| Shift-click | Add to selection |
| B / E / G on the Draw screen | Pen, eraser, show or hide guides |
| C / S / V / M / Y on the Draw screen | Curvature pen, smooth brush, select, shape builder, change symmetry |
| Enter / Esc / Backspace with the curvature pen | Finish, cancel, remove the last point |
| [ / ] on the Draw screen | Previous or next icon of the set |

Palette-only commands include adding each shape, Align/Distribute, Flip, Boolean operations, Outline stroke, grid and size preview toggles, Make consistent, Export, and "Go to icon <name>".

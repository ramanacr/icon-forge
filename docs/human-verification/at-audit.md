# Manual assistive-technology and WCAG 2.2 AA audit kit

Closes the deferral "manual assistive-technology audit" (`docs/SECURITY_VERIFICATION.md`, Accessibility and Deferred sections; `docs/IMPLEMENTATION_STATUS.md` Phase 8). Automated evidence already exists and must stay green: `tests/web/a11y-sweep.pw.ts` (axe WCAG 2.2 A/AA over 28 UI states and a keyboard-only flow on Chromium, Firefox and WebKit). What automation cannot judge, and this audit covers: real screen-reader output, reading and focus order across whole workflows, name and announcement quality, magnification and reflow, forced colours, reduced motion and drag alternatives.

Effort: about one day for one trained reviewer. A conformance claim ("WCAG 2.2 AA") needs every row below to be Pass or Not applicable with a reason.

## Set-up

Test the production build, not the dev server:

```bash
pnpm --filter @iconforge/cli build && pnpm --filter @iconforge/web build
node deploy/web/serve.mjs dist/web/browser 4200        # http://localhost:4200 (secure context)
```

Record the commit (`git rev-parse HEAD`) and every software version. Use a fresh browser profile for each configuration.

| Config | Software | Notes |
| --- | --- | --- |
| A | NVDA (current release) + Firefox (current), Windows 11 | Speech viewer on (NVDA menu, Tools) to capture output. Browse and focus modes |
| B | JAWS (current, 40-minute demo mode is enough per session) or Narrator + Edge (current), Windows 11 | Do both if possible. Narrator is the baseline if JAWS is unavailable |
| C | VoiceOver + Safari, macOS (current) | Keep "Quick Nav" off; navigate with VO keys. Safari device testing is outside the automated plan, so this is the only Safari evidence |
| D | Keyboard only, Chrome or Edge, no pointer | Unplug the mouse or do not touch it |
| E | Zoom: browser at 200 % and 400 % on a 1280 px-wide window (equivalent to 640 and 320 CSS px) | Also OS text size 200 % |
| F | Forced colours: Windows "Contrast themes" (Aquatic, Desert, Dusk, Night sky) with Edge or Firefox; macOS "Increase contrast" with Safari | Note: the stylesheets contain no dedicated `forced-colors` or `prefers-contrast` rules, so check carefully that borders, focus rings, selected states and the canvas remain visible |
| G | Reduced motion: OS "Show animations" off (Windows) or "Reduce motion" (macOS) | The app has `prefers-reduced-motion` rules on buttons and dialogs |

## Flows to run in every configuration

Each flow is described by the user goal; record problems against the flow id.

| Id | Flow | Notes on what to listen and look for |
| --- | --- | --- |
| F1 | Home: read the page, choose grid size, style, stroke weight, roundness, choose **Build from shapes** | Headings and landmarks; every control named; the disabled **Describe** start gives its reason; **Projects** list reachable |
| F2 | Editor: add icon, add rectangle and ellipse, select a layer, nudge with arrow keys, change numeric Position/Size/Stroke in the inspector, undo, redo, delete from the layer row | Shape state announced (selected, hidden, locked); the canvas has an accessible group name; every pointer drag has a keyboard alternative; status changes announced |
| F3 | Save chip and notices: watch **Saving…**, **Saved in browser only**, **Saved to file**, the storage warning, the 30-minute file reminder, new-version notice | Announced politely through `role="status"` regions, without stealing focus |
| F4 | Starter library: open, search, filter by category, page, pick | Dialog or panel focus handling, result counts, page changes announced |
| F5 | Import SVG: pick one valid and one rejected file | Import result and each diagnostic reachable and announced; no focus loss |
| F6 | Set overview: browse the grid, open an icon, read stroke-width warnings | Each card has a name and state; grid navigation order; warnings are not colour-only |
| F7 | Make Consistent: preview, read the dry-run diff, apply, undo | The preview, the rejection message (`role="alert"`) and the apply result are announced |
| F8 | Export: open **Export…**, choose SVG files then SVG sprite, change options, read the file list and warnings, download; press Escape; Tab around | Modal dialog containment, focus into and back to the opener, error and warning announcements, size text |
| F9 | Save and recovery: Ctrl/Cmd+S, **Open a saved .iconproj**, simulate a crash (kill the tab, reopen) and read **Recovered N changes**, **Inspect changes**, **Dismiss** | Banner announced; the inspector list is a list; focus moves sensibly |
| F10 | Command palette: Ctrl/Cmd+K, type, arrow through results, run, Escape | Combobox/listbox pattern announced, disabled commands with reasons, focus return |
| F11 | Expert mode (Alt+Shift+E): docks and tabs, Validation dock (Alt+Shift+V), numeric and node editing, Booleans | Tab and arrow patterns, tooltips on icon-only buttons (name equals tooltip), live status text |
| F12 | Theme: System, Light, Dark toggle; reload | Pressed state announced; both themes keep contrast |
| F13 | Two tabs: open a second tab, read the read-only state, **Take over editing** | Mode change announced |
| F14 | Trace image (ADR-030): **Trace image** in the left rail or the palette. Choose an image (or drop one); read the **Show** list, **Mode** switch (Single colour, Colours), then in Single colour **Threshold**, **Threshold level**, **Invert**; in Colours **Number of colours**, **Keep the background colour**, **Layering** and the **Palette** swatches; the **Smoothness**, **Remove specks** and **Simplify** sliders, **Smooth small images**, **Target grid**; **Add icon**, **Cancel**; then undo the added icon. Use the three kit images below | Dialog opens with focus on **Choose image** and returns to the opener on close. **Mode** and **Layering** are named radio groups with the selected radio announced, and the arrow keys move and select. Each slider has its label, hint, min, max and current value announced and changes with arrow keys, Home, End and Page keys. **Palette** is a named group; every swatch is a checkbox read as "Colour N" plus the hex code (the colour chip is hidden from AT) with its checked state, and the only ticked swatch is announced as unavailable (the last colour cannot be removed). The live preview announcements below. No colour-only meaning anywhere (swatch colours always come with the hex text) |
| F15 | Draw (ADR-037): **Draw new icon** in the left rail, or **Draw** above the canvas, or the palette. Read the screen; reach **Pen**, **Eraser**, **Undo**, **Redo**, **Show guides**, **Clear all** (then **Keep**), the **Assists** and **Pen** settings; draw a circle and a line with the pointer and use **Undo snap**; **Add background picture**, change opacity and size, **Move picture** with the arrow keys, **Remove picture**; **Done**. Repeat on a phone with the screen reader on: **Draw new icon**, **Pen settings**, **Close settings** | Focus starts on **Pen** and returns to the opener on **Done**. The canvas is an image named with the icon and its shape count and described by the keyboard note. Each added, recognised, snapped or removed shape is announced once. Icon-only tools read their name, pressed state and shortcut. The keyboard note names a way to make the same icon without a pointer (**Add shape**, **Add path**): check that it works. Guides and the background picture are not the only carriers of information |
| F16 | Set tiles (ADR-037, D3), on the Draw screen: **Start from a kit** (read the choices, **Cancel**, then pick **App basics**); move along **Icons in this set** with Tab, the arrow keys, Home, End and Enter; **Previous icon**, **Next icon** and the [ and ] keys; **Mark done** and clear it; **Undo**; read **Preview**; **Export…**; then **Done** and open **Set overview**. Repeat on a phone with the screen reader on, swiping the tile strip | The kit dialog is named, each kit is described by its names, and focus returns to **Start from a kit**. The tiles are a toolbar with one tab stop; each reads its name, position, "done" when marked and "current" for the one being drawn. Switching icon, adding a kit and marking done are announced once. **Mark done** reads its pressed state. Preview images read name, size and surface; each sample interface reads as one image, with nothing in it operable. Overview cards include "done" in their name |
| F17 | Phone export and icon options (ADR-037). On a phone with the screen reader on: **Export…** from Draw and from the preview screen; read the targets, the empty-icons note and **Include empty icons**; **Download**, **Share…** where offered (cancel the share sheet once); **Close**; **Save project file**. Then on a tile and on a Set overview card (desktop): **Options for …**, rename (try a name that is taken), **Delete icon**, **Undo**, **Dismiss**; on a keyboard, Delete and F2 | The dialog is named and fills the screen; focus returns to the opener. The note and its count are announced, and again when the box changes. **Share…** opens the system sheet, or the file downloads with a message that is announced. The options dialog is named after the icon, a refused name is announced as an error, the deletion is announced once, **Undo** is reachable and focus is not lost |
| F18 | Smooth drawing tools (ADR-037, D4), on the Draw screen: **Curvature pen** (place points with the pointer, then **Remove last point**, **Close shape**, **Finish**, **Cancel curve**); **Smooth brush** and **Brush size**; **Select** with **Next shape**, **Stroke width**, **Stroke ends**, **Stroke corners**, **Match set style**, **Outline stroke**, **Delete shapes**; **Shape builder** with **Merge**, **Remove** and **Merge all**; **Symmetry**; the keys C, S, V, M, Y, Enter, Esc, Backspace. Repeat on a phone with the screen reader on | Each tool reads its name, pressed state and shortcut. Placed points, smoothing, selection count, merges, removals and outlining are announced once. Select and the shape builder's **Merge all** work without a pointer. A selected shape is marked by a dashed line as well as colour |

### F14 detail: Trace image

Use three images (any small PNG or JPEG will do; keep them in the results folder so the run can be repeated): (1) a dark logo on a white background, 128 px or larger, for Single colour; (2) a flat logo with three or four colours on white for Colours mode; (3) a file that cannot be traced, for example a 5000 by 100 pixel image or a text file renamed `.png`.

What to check, in this order, with the speech viewer or recording on:

1. **Opening and closing.** Opening announces the dialog name "Trace image". The first control is **Choose image** (a file button). **Escape**, **Cancel** and the header close button all close it and return focus to the control that opened it. A screen-reader user can pick a file through the system file dialog without the pointer. The drop area has a text alternative ("Choose image"); drag and drop is optional, never required.
2. **Preview announcements.** The line under the preview is a polite status region (`role="status"`). Each trace announces "Tracing…" while it runs, then "N nodes · X KB · source W × H px" (plus "· K colours" in Colours mode) once. Moving a slider must not produce a stream of announcements: expect one announcement per settled value (the preview is debounced 250 ms), not one per key press. The preview itself is an image with the name "Traced result preview" and the container reports `aria-busy` while tracing; the source image has the text alternative "Source image". Record exactly what is read when the mode, colour count or a swatch changes (the numbers change, so the statistics line is the only confirmation a non-visual user gets).
3. **Errors.** With image 3 the failure sentence (for example "That image is larger than 4096 by 4096 pixels" or "Pick a PNG, JPEG or WebP image") is announced immediately as an alert, focus stays where it was and the previous result is not announced as if it were new. **Add icon** is unavailable and says so.
4. **Mode switch.** **Mode** is a radio group named "Mode" with **Single colour** and **Colours**. Switching hides one set of controls and shows the other: check that focus stays on the radio, that the newly shown controls are reachable in reading order after the switch, and that the removed controls are gone from the accessibility tree (nothing stale is read).
5. **Swatches with toggles (Colours mode).** Tab reaches the **Palette** group; read each swatch: it must be "Colour 1, #rrggbb, checkbox, checked" or equivalent, never just "checkbox". Untick one colour: the preview recomputes, the statistics line changes ("N colours") and is announced, the unticked swatch stays in place and is read as not checked. Try to untick the last ticked colour: it is disabled with its state announced. The hint "Untick a colour to leave it out of the icon" is reachable. In forced colours (config F) the colour chip must still show next to the hex text.
6. **Sliders.** For **Smoothness**, **Remove specks**, **Simplify** and **Threshold level** (Single colour, **Choose a level**): the name, hint ("Higher rounds off more corners" and so on) and value are read; arrow keys change by one step; Home and End jump to the ends; the value shown (for example 1.0 for Smoothness, which is stored in tenths) is the value announced. Check the value text for **Smoothness** and **Simplify** is the decimal, not the stored integer.
7. **Result.** **Add icon** closes the dialog, and the new icon's layers appear in the layer list (Single colour: one layer; Colours: layers named "Colour N #rrggbb", read in that form). The status chip announces the save. Undo (Ctrl or Cmd+Z) removes the whole icon in one step and announces it.
8. **Zoom and contrast.** At 200 % and 400 % the dialog scrolls inside itself with no clipped control, the preview stays usable and **Add icon** and **Cancel** remain reachable; the preview has a visible boundary in light, dark and forced colours; focus rings on the radio buttons, checkboxes and sliders are visible and not hidden by the dialog edge.

Record failures against flow F14 with the criterion (usually 1.3.1, 2.1.1, 2.4.3, 2.4.7, 3.3.1, 4.1.2 or 4.1.3).

## Per-criterion results table (WCAG 2.2 AA)

Fill each cell with **P** (pass), **F** (fail, link an issue), **NA** (not applicable, say why in Notes) or **-** (not tested in this configuration). A row passes overall only if no configuration records F. Columns: A = NVDA+Firefox, B = JAWS or Narrator+Edge, C = VoiceOver+Safari, D = keyboard only, E = 200 %/400 % zoom, F = forced colours, G = reduced motion.

| SC | Criterion | What to check in IconForge | A | B | C | D | E | F | G | Notes / issue |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1.1.1 | Non-text content | Icon-only buttons have names; canvas and previews have text alternatives; decorative icons hidden; exported SVG `<title>` for informative icons | | | | | | | | |
| 1.2.x | Time-based media | No audio or video in the app | NA | NA | NA | NA | NA | NA | NA | No media |
| 1.3.1 | Info and relationships | Headings, landmarks, lists (layers, recovered changes, files, trace swatches), form labels and radio groups (Trace mode and layering), `aria-pressed` and `aria-describedby` reasons, tables if any | | | | | | | | |
| 1.3.2 | Meaningful sequence | DOM and reading order of inspector, layers, canvas, dialogs matches visual order | | | | | | | | |
| 1.3.3 | Sensory characteristics | Instructions do not rely on shape, position or colour alone | | | | | | | | |
| 1.3.4 | Orientation | Works in portrait and landscape (phone shows an explicit preview-only state; the Draw screen works there) | | | | | | | | |
| 1.3.5 | Identify input purpose | Inputs collecting personal data (none expected) | NA | NA | NA | NA | NA | NA | NA | No personal-data fields |
| 1.4.1 | Use of colour | Warnings, selection, hidden/locked, rule diagnostics not colour-only | | | | | | | | |
| 1.4.2 | Audio control | No audio | NA | NA | NA | NA | NA | NA | NA | |
| 1.4.3 | Contrast (minimum) | Text and icons in light and dark themes, disabled-reason text, status chip, tooltips | | | | | | | | |
| 1.4.4 | Resize text | 200 % with no loss of content or function | | | | | | | | |
| 1.4.5 | Images of text | None used for text | | | | | | | | |
| 1.4.10 | Reflow | 320 CSS px wide (400 % zoom): no two-dimensional scroll except the canvas; editing functions still reachable | | | | | | | | |
| 1.4.11 | Non-text contrast | Focus ring, control borders, selection outline, canvas grid and safe area, icon glyphs ≥ 3:1 | | | | | | | | |
| 1.4.12 | Text spacing | Apply the WCAG text-spacing bookmarklet: no clipped text | | | | | | | | |
| 1.4.13 | Content on hover or focus | Tooltips: dismissible with Escape, hoverable, persistent | | | | | | | | |
| 2.1.1 | Keyboard | Every function in F1 to F18 without a pointer (freehand drawing, curve points and brush and region drags are path-dependent; F15 checks the shape-tool alternative), including drag alternatives | | | | | | | | |
| 2.1.2 | No keyboard trap | Dialogs, palette, Expert docks, canvas: Tab and Escape leave | | | | | | | | |
| 2.1.4 | Character key shortcuts | Single-key shortcuts (if any) can be turned off or need a modifier. Listed shortcuts all use modifiers, arrows or Delete on a focused layer: confirm | | | | | | | | |
| 2.2.1 | Timing adjustable | No time limits; the reminder and notices do not expire the task | | | | | | | | |
| 2.2.2 | Pause, stop, hide | No moving content that lasts over 5 s | | | | | | | | |
| 2.3.1 | Three flashes | No flashing | | | | | | | | |
| 2.4.1 | Bypass blocks | Skip or landmark navigation to editor and canvas | | | | | | | | |
| 2.4.2 | Page titled | Title "IconForge" present and sensible | | | | | | | | |
| 2.4.3 | Focus order | Logical order in each flow; focus returns to the opener after dialogs and the palette | | | | | | | | |
| 2.4.4 | Link purpose (in context) | Links, if any, make sense in context | | | | | | | | |
| 2.4.5 | Multiple ways | Single-screen app: palette plus visible controls; judge and note | | | | | | | | |
| 2.4.6 | Headings and labels | Descriptive | | | | | | | | |
| 2.4.7 | Focus visible | Visible in both themes, forced colours and at 400 % | | | | | | | | |
| 2.4.11 | Focus not obscured (minimum) | Focused control is not fully hidden by sticky header, docks, tooltips, notices or banners | | | | | | | | |
| 2.5.1 | Pointer gestures | No path-based or multi-point gesture is required | | | | | | | | |
| 2.5.2 | Pointer cancellation | Drag on the canvas can be cancelled (Escape or release outside) and nothing commits on pointer-down | | | | | | | | |
| 2.5.3 | Label in name | Visible text is contained in the accessible name (for example **Add rectangle**, **Export…**) | | | | | | | | |
| 2.5.4 | Motion actuation | No device-motion functions | NA | NA | NA | NA | NA | NA | NA | |
| 2.5.7 | Dragging movements | Move, resize, rotate and node edits have a single-pointer or keyboard alternative (inspector numbers, arrow keys) | | | | | | | | |
| 2.5.8 | Target size (minimum) | At least 24 by 24 CSS px (the app uses 44 px for touch); check small icon buttons and dock tabs at 200 % | | | | | | | | |
| 3.1.1 | Language of page | `lang="en"` | | | | | | | | |
| 3.1.2 | Language of parts | Any non-English text (user icon names excepted) | | | | | | | | |
| 3.2.1 | On focus | Focus alone changes nothing | | | | | | | | |
| 3.2.2 | On input | Changing grid size, style or filters does not navigate or submit unexpectedly | | | | | | | | |
| 3.2.3 | Consistent navigation | Top bar and docks stay in the same order across modes | | | | | | | | |
| 3.2.4 | Consistent identification | Same function, same name (Undo, Export, Save) | | | | | | | | |
| 3.2.6 | Consistent help | Where help or reasons appear (disabled-control text, tooltips) they are in a consistent place | | | | | | | | |
| 3.3.1 | Error identification | Import diagnostics, export errors, name validation, numeric limits identified in text | | | | | | | | |
| 3.3.2 | Labels or instructions | Every field labelled; units and ranges stated | | | | | | | | |
| 3.3.3 | Error suggestion | Errors say how to fix (for example "Click Save to file again") | | | | | | | | |
| 3.3.4 | Error prevention (legal, financial, data) | Destructive batch changes are previewed and undoable; data deletion paths confirmable or undoable | | | | | | | | |
| 3.3.7 | Redundant entry | Nothing asks the user to re-enter information in the same session | | | | | | | | |
| 3.3.8 | Accessible authentication (minimum) | No authentication in the app | NA | NA | NA | NA | NA | NA | NA | No login |
| 4.1.2 | Name, role, value | Custom controls (canvas group, layer rows, tabs, palette, toggle groups, Trace image sliders, radios and swatch checkboxes) expose correct role, name, state and value | | | | | | | | |
| 4.1.3 | Status messages | Save chip, import and export results, validation counts, recovery banner, Trace image statistics line and error announced without focus | | | | | | | | |

(4.1.1 Parsing is obsolete in WCAG 2.2. AAA criteria and 3.3.9 are out of scope.)

## Reporting findings

For every F, file an issue with: SC number, flow id, configuration and versions, steps, what was announced or seen versus expected, severity (blocker: cannot complete a core flow; major: completes with difficulty; minor), and a screenshot, a speech-viewer capture or a short recording. Fixes go through the normal change process and must keep `tests/web/a11y-sweep.pw.ts` green. Where a finding can be automated, add the check to that spec.

## Recording the result

1. Save the filled table, the software versions, the commit and the issue list in `docs/human-verification/results/at-audit-<date>.md`.
2. In `docs/IMPLEMENTATION_STATUS.md` add a dated section "Manual accessibility audit (YYYY-MM-DD)": commit, reviewer role, configurations run, count of P, F and NA, open issue links, verdict.
3. Verdict **PASS (WCAG 2.2 AA)** needs zero F in the table and every configuration A to G run for at least flows F1, F2, F7, F8, F9, F14, F15, F16, F17 and F18. If anything is F, record "conformance not yet claimed" and list the open issues. On PASS, update `docs/SECURITY_VERIFICATION.md` (Deferred table) and the summary in `IMPLEMENTATION_STATUS.md` and `docs/BLOCKERS.md`.

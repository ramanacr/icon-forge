# ADR-029: StarNG UI kit and inline Phosphor SVG icons, trial on the toolbar and export wizard

Status: trial passed all gates, 2026-12-08. Scope: the top-bar buttons and the export dialog only. Everything else is unchanged.

## What was adopted
- `@star-ng/ui` 0.12.0 (MIT), exact pin, entry points `@star-ng/ui/button`, `/dialog`, `/core` (slot directive). Its peers `@angular/cdk` 22.3.0 and `@angular/forms` 22.3.0 are pinned to our Angular version because the bundler resolves their imports even though they are tree-shaken.
- `@phosphor-icons/core` 2.1.1 (MIT) as a root **dev** dependency only. `scripts/generate-icons.mjs` writes `apps/web/src/icons.generated.ts`: one `<if-icon name="...">` component whose template is a static `@switch` of inline `<svg>` markup (13 icons, bold weight). Angular builds it with `createElementNS`, so there is no `innerHTML`, no Trusted Types policy and no inline style. The generator accepts only a closed set of shape elements and geometry attributes. `tests/web/icons.test.ts` fails when the committed file differs from the generator output, when the template contains anything but static markup, or when the app uses an icon that is not generated.
- Not installed: `@phosphor-icons/web` (the font), `@jsverse/transloco`, `@angular/router`.

## Step 1 findings: peers and the icon font
- **Phosphor font is not required.** Both peers `@jsverse/transloco` and `@phosphor-icons/web` are optional in star-ng's metadata. `star-button` takes any icon through `<ng-template starIcon="icon">`, which is how the SVGs are projected. The star CSS only styles `i.ph-*` elements; it never loads the font.
- **Caveat: `star-dialog` hard-codes Phosphor classes** (`ph-bold ph-x` close, `ph-arrows-out-cardinal` move, `ph-corners-*` maximize, and the `icon` input is a class name) with no slot. The button's default loading spinner is `ph-spinner-gap` too. None of these render for the export dialog (no `icon`, `draggable`, `maximizable`, `loading`) except the close button, which `closable` forces on. It is hidden from first paint by CSS (`.export-dialog-host [data-star-part='closeButton']`); hiding it later would let `showModal()` focus it first. `closable` is kept because it is what makes Escape close the dialog. Our own icon-only close button (an SVG, `aria-label="Close export dialog"`) goes in the header through `starDialogHeaderActions`, next to the label-only footer Close. Upstream request: an icon slot on the dialog.
- **`@angular/router` and transloco are not needed at runtime.** Only menu, tabs, breadcrumb, sidebar, bottom-nav, list and the `transloco` entry import them. The build output contains none of `RouterLink`, transloco, `SignalFormControl`, `LiveAnnouncer`, `Clipboard` or `Directionality`. `pnpm-workspace.yaml` marks the router peer optional through `packageExtensions`, because pnpm otherwise auto-installs it (and puts it in the SBOM) for no shipped code.
- Styles: `star-ng.css` is 431 KB raw, about 54 KiB gzip, which alone nearly fills the 60 KiB CSS budget. `apps/web/src/star-ui.scss` `@use`s only the tokens, base, button and dialog partials (the package ships them under the `sass` export).

## Cascade and tokens
- `styles.css` starts with `@layer iconforge-base, starng;`. The four bare `button` element rules moved into `iconforge-base`; star-ng is in `starng`. Every other rule stays unlayered, so class rules and the token mapping keep winning, and a `.star-btn` is no longer restyled by the global `button` rule. Side effect: the hover colours of a button that is also selected or pressed (`.asset.active`, `.layer.active`, the component picker) no longer override the selected look. A 3px `--focus` outline replaces the library's 4px 18% halo, which is under 3:1.
- The mapping block in `styles.css` points `--star-primary/-hover/-soft/-fill/-text`, accent, help, success, warning, danger (plus soft and hover through `color-mix`), surface, surface-muted, border, border-strong, text, text-muted, focus rings, modal scrim, modal shadow, font, button/dialog radius, fast duration and disabled opacity at our semantic tokens, once, so one set drives both libraries. New semantic tokens: `--accent-hover`, `--on-accent`, `--elevation-dialog`, `--scrim`.
- **Dark:** `:root[data-theme='dark']` defines the full semantic set; the star tokens follow with no second mapping. It is opt-in (no toggle, no `prefers-color-scheme` switch): turning the whole app dark is a product decision, and only the toolbar and export dialog were checked in dark.
- The export dialog opens and closes without motion. The library scales it from 96% and fades it in, which moves the target radios under an early pointer (`export-dialog-layout.pw.ts`) and makes axe read half-transparent text (`a11y-sweep.pw.ts`). It is anchored with `position="top"`.

## Measurements (production build, gzip, `pnpm budget:web`)
| | before (25ab0f5) | after | budget |
| --- | --- | --- | --- |
| Initial shell JS | 75.64 KiB | 101.18 KiB (+25.54) | 500 |
| Initial shell CSS | 4.62 KiB | 10.21 KiB (+5.59) | 60 |
| Editor lazy JS | 346.04 KiB | 346.06 KiB (+0.02) | 350 |

No other budget row moved, so no code-splitting was needed and no budget was changed. The JS growth is star-ng core, button and dialog plus 13 icons; all of it is in the shell because the toolbar is on the first screen.
- CSP and Trusted Types: zero `securitypolicyviolation` events and no console errors on Chromium, Firefox and WebKit while loading, using the toolbar and opening, closing and tabbing through the dialog. No new Trusted Types policy (`createPolicy` appears only in the existing worker URL policy). The CSP header is unchanged.
- axe (WCAG 2.2 AA tags): 0 violations for the toolbar and the open export dialog on all three engines, in light and in dark. The existing `a11y-sweep` passes.
- Keyboard and focus: opening with Enter puts focus on the selected target radio (`data-autofocus`, as before the first radio), Escape and the Close button return focus to Export… on all three engines, including after a mouse open in WebKit, through the unchanged `FocusReturn` helper. The tab order stays inside the modal.
- Suites: typecheck, `lint:boundaries`, `schema:check`, nginx check, 693+4 vitest tests, the full Playwright parity suite on three engines (one Firefox S-02 failure while the kernel was killing workers for memory; it and a repeated M2 export flow pass when rerun), and the dev-server test (needs `@star-ng/ui`, `@angular/cdk`, `@angular/forms` in `publicHoistPattern`).
- Licences: `licenses:prod` (119 packages), `licenses:all` (631), `pnpm audit --prod` and `--audit-level=high` pass. star-ng, cdk and forms are MIT in the production tree; Phosphor core is MIT and dev only.

## Test-visible differences
Toolbar buttons are `<star-button>` hosts around a native `<button>`, so roles and names are unchanged. The export dialog now has two close buttons, so the one test that clicked `Close` uses `exact: true` (the header X is named `Close export dialog`). The dialog is a `<star-dialog>` whose inner `<dialog>` carries `export-dialog` through `pt`. The Export… button is now the primary variant.

## Icon and label convention (approved with the trial; the rollout rule)
- **Beginner toolbar and primary actions** (Save to file, Save as…, Download project, Export, Create project, and the rest of the top bar): icon plus visible label.
- **Expert dense toolbars** (align, distribute, Boolean, node tools): icon only, a tooltip on hover and on keyboard focus, usable on touch (tap or long-press to show), an `aria-label` equal to the tooltip text, and the keyboard shortcut in the tooltip. Not in the trial scope, so not built. `@star-ng/ui/tooltip` covers hover, focus, Escape and `aria-describedby`, but has no touch or long-press path, and WebKit does not focus a tapped button, so that path must be added before the Expert toolbar moves.
- **Universal actions** (close, undo, redo, delete): icon only with an `aria-label`. Applied: the dialog header close X.
- **Dialog footers:** the primary action has icon plus label, secondary actions a label only. Applied: Download has the icon, Close does not.
- Icons are decorative (`aria-hidden`) whenever a visible label exists, and the accessible name contains the visible label (WCAG 2.5.3). `if-icon` and the star icon slot are both `aria-hidden`; axe is clean.

## Existing bug fixed in passing
The PNG and ICO radios in the export dialog rendered as large circles: the target cards are grids, and the extra row height of the taller Icon font card stretched the radio of the shorter cards. The cards now use `align-content: start` and `justify-items: start`.

## Rollout recommendation, panel by panel
1. **Editing toolbar (`.toolbar`, 25 buttons): go, after the tooltip touch path exists.** Under the convention these become icon-only with tooltips and shortcuts; add roughly 15 icons to the generator list.
2. **Inspector and sidebar action buttons: go** after the toolbar; mind the unlayered `.inspector button` and `.sidebar > button` rules, which still win over the library.
3. **Command palette and other native dialogs (`<dialog>`): go with `star-dialog`**, but keep each dialog's focus-return capture and decide its motion; the `FocusReturn` helper still works with it.
4. **Form fields (inputs, selects, number fields): hold.** Needs `@angular/forms` wiring or Signal Forms and has the largest visual change. Revisit after 1 to 3.
5. **Expert mode switch and dock tabs: hold.** `role="switch"` and `role="tab"` cannot be set on a star-button part (`pt` allows only `aria-*`, `data-*`, `title`), so they stay native with the same tokens.
6. **Dark theme exposure: separate decision**, then verify every panel.
7. **Upstream:** icon slot on `star-dialog`; re-check at 1.0 (rc.1 was published today) before widening, and keep the exact pin.

import { Component, Injector, OnDestroy, afterNextRender, computed, inject, input, signal } from '@angular/core';
import { serializeIconSvg } from '@iconforge/export-svg';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { compileInWorker } from './compiler-client.js';
import type { FontBuildInfo } from './compiler.worker.js';
import { DEFAULT_ADVANCED, formatBytes, scopeForExport } from './export-wizard.js';
import { FONT_FORMATS, IOU_GATE, UNITS_PER_EM_CHOICES, VERIFY_SIZE, defaultTestText, fontDiagnostics, fontOptionsOf, fontRows, glyphTargets,
  glyphReferenceSvg, hexOf, maskIou, parseCodepoint, pendingCodepoints, type FontFormat, type FontOptions, type FontRow, type IconFont } from './font-lab-model.js';
import type { PanelHost } from './component-panels.js';
import { FocusReturn } from './focus-return.js';
import { StarButton } from '@star-ng/ui/button';
import { StarCheckbox } from '@star-ng/ui/checkbox';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarField, StarInput } from '@star-ng/ui/field';
import { IconForgeIcon } from './icons.generated.js';
import { LazyIcon } from './icons-lazy.generated.js';
import { IfTooltip } from './tooltip.js';

const SEVERITY_MARK = { error: '✕', warning: '▲', info: 'ℹ' } as const;
const SEVERITY_LABEL = { error: 'Error', warning: 'Warning', info: 'Info' } as const;
const SUPERSAMPLE = 8;
const FONT_FILES = ['fonts/icons.woff2', 'fonts/icons.otf', 'fonts/icons.ttf'] as const;

interface PreviewGlyph { label: string; glyph: string; codepoint: number; ligature?: string; char: string; sourceUrl: string; icon: IconV1; variantId?: string }
interface Preview { family: string; glyphs: PreviewGlyph[]; info: FontBuildInfo['diagnostics']; bytes: number; format: string }
export interface VerifyRow { label: string; codepoint: number; iou: number | null; ink: boolean; ligature: 'ok' | 'failed' | 'off'; pass: boolean }

const alphaOf = (context: CanvasRenderingContext2D, size: number): Float32Array => {
  const full = size * SUPERSAMPLE;
  const data = context.getImageData(0, 0, full, full).data;
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let sum = 0;
    for (let dy = 0; dy < SUPERSAMPLE; dy++) for (let dx = 0; dx < SUPERSAMPLE; dx++) sum += data[((y * SUPERSAMPLE + dy) * full + x * SUPERSAMPLE + dx) * 4 + 3]!;
    out[y * size + x] = sum / (SUPERSAMPLE * SUPERSAMPLE);
  }
  return out;
};

async function loadImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/**
 * Font Lab dock (UX_FLOWS "Font Lab"; WU-32): font profile, the glyph mapping table with conflict diagnostics, the glyph
 * preview rendered by the browser from the compiled font next to the source icon, and the verification harness
 * (codepoint, ligature and raster checks). Every edit is one journalled command through the host.
 *
 * Accessible names must not depend on a binding: this panel is created inside a deferred block, and Angular fills
 * interpolated text in the next change-detection pass, so a button whose whole label is an interpolation is empty for a
 * frame (long enough for a screen reader or axe to see a nameless button, notably in WebKit). Each button therefore carries
 * its label as static template text and only toggles or fills a part of it.
 */
@Component({
  selector: 'iconforge-font-lab',
  imports: [StarButton, StarCheckbox, StarIconTemplate, StarField, StarInput, IconForgeIcon, LazyIcon, IfTooltip],
  template: `
    <section class="font-lab" aria-label="Font Lab" data-font-lab>
      <fieldset class="font-settings">
        <legend>Font settings</legend>
        <star-field label="Family name"><input starInput size="sm" #family type="text" maxlength="31" autocomplete="off" [value]="options().family" [disabled]="!editable()"></star-field>
        <star-field label="Class prefix"><input starInput size="sm" #prefix type="text" maxlength="32" autocomplete="off" [value]="options().cssPrefix" [disabled]="!editable()"></star-field>
        <star-field label="Units per em" for="font-upem">
          <select id="font-upem" class="star-input star-input--sm" #upem [disabled]="!editable()">
            @for (choice of unitsChoices; track choice) { <option [value]="choice" [selected]="options().unitsPerEm === choice">{{ choice }}</option> }
          </select>
        </star-field>
        <star-field label="First private-use codepoint (hex)"><input starInput size="sm" #pua type="text" maxlength="8" autocomplete="off" [value]="hex(options().puaStart)" [disabled]="!editable()"></star-field>
        <fieldset class="inline-choices">
          <legend>Flavours</legend>
          @for (format of formatChoices; track format) {
            <star-checkbox size="sm" [pt]="{ input: { attrs: { 'data-format': format } } }" [checked]="options().formats.includes(format)" [disabled]="!editable()">{{ format.toUpperCase() }}</star-checkbox>
          }
        </fieldset>
        <star-checkbox size="sm" #ligatures [checked]="options().ligatures" [disabled]="!editable()">Ligatures (type the icon name to get the icon)</star-checkbox>
        <star-checkbox size="sm" #merge [checked]="options().mergeLayers === true" [disabled]="!editable()">Merge duotone and translucent layers into one solid glyph</star-checkbox>
        <div class="panel-row">
          <star-button variant="primary" [pt]="{ nativeButton: { attrs: { 'data-save-font': '' } } }"
            (pressed)="saveSettings(family.value, prefix.value, upem.value, pua.value, ligatures.checked(), merge.checked(), $any($event.target).closest('fieldset'))"
            [disabled]="!editable()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Save font settings</star-button>
        </div>
      </fieldset>
      @if (message()) { <p class="export-error" role="alert">{{ message() }}</p> }

      <h3>Glyphs</h3>
      <div class="panel-row">
        <star-field label="Search glyphs"><input starInput size="sm" type="search" autocomplete="off" [value]="search()" (input)="search.set($any($event.target).value)"></star-field>
        <star-button variant="secondary" [pt]="{ nativeButton: { attrs: { 'data-assign': '' } } }" (pressed)="assign()" [disabled]="!editable() || !pendingCount()"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Assign codepoints (<span>{{ pendingCount() }}</span>)</star-button>
      </div>
      <p class="hint">Codepoints are assigned once, saved with the icon and never renumbered when icons are added. Variants get a fixed codepoint at build time only (the project format stores font metadata per icon).</p>
      <div class="font-table-wrap" tabindex="0" role="region" aria-label="Glyph table">
        <table class="font-table" data-glyph-table>
          <caption class="sr-only">Glyph mapping, one row per icon</caption>
          <thead><tr><th scope="col">Icon</th><th scope="col">Glyph name</th><th scope="col">Codepoint (hex)</th><th scope="col">Ligature</th><th scope="col">Advance</th><th scope="col">Left bearing</th><th scope="col">Status</th><th scope="col">Save</th></tr></thead>
          <tbody>
            @for (row of visibleRows(); track row.iconId) {
              <tr [attr.data-row]="row.name" [attr.data-conflict]="conflicts().has(row.iconId) ? 'true' : null">
                <th scope="row">{{ row.name }}@if (row.variants) { <span class="hint"> (+{{ row.variants }} {{ row.variants === 1 ? 'variant' : 'variants' }})</span> }</th>
                <td><input starInput size="sm" #gname type="text" maxlength="63" [attr.aria-label]="'Glyph name for ' + row.name" [value]="row.glyphName" [disabled]="!editable()"></td>
                <td><input starInput size="sm" #cp type="text" maxlength="8" placeholder="auto" [attr.aria-label]="'Codepoint for ' + row.name" [value]="row.persisted && row.codepoint !== null ? hex(row.codepoint) : ''" [disabled]="!editable()"></td>
                <td><input starInput size="sm" #lig type="text" maxlength="64" [attr.aria-label]="'Ligature for ' + row.name" [value]="row.ligature" [disabled]="!editable() || !options().ligatures"></td>
                <td><input starInput size="sm" #adv type="number" step="1" min="1" [attr.aria-label]="'Advance width for ' + row.name" [value]="row.advance ?? ''" placeholder="auto" [disabled]="!editable()"></td>
                <td><input starInput size="sm" #lsb type="number" step="1" [attr.aria-label]="'Left bearing for ' + row.name" [value]="row.lsb ?? ''" placeholder="auto" [disabled]="!editable()"></td>
                <td class="font-status">
                  @if (conflicts().has(row.iconId)) { <span><span aria-hidden="true">✕</span> Conflict</span> }
                  @else if (row.persisted) { <span>Saved U+{{ hex(row.codepoint!) }}</span> }
                  @else if (row.codepoint !== null) { <span>Auto U+{{ hex(row.codepoint) }} (not saved)</span> }
                  @else { <span>No free codepoint</span> }
                </td>
                <td><star-button variant="secondary" size="sm" iconOnly [ariaLabel]="'Save glyph mapping for ' + row.name" [ifTooltip]="'Save glyph mapping for ' + row.name" [disabled]="!editable()"
                  (pressed)="saveRow(row, gname.value, cp.value, lig.value, adv.value, lsb.value)"><ng-template starIcon="icon"><if-icon name="floppy-disk" /></ng-template></star-button></td>
              </tr>
            } @empty { <tr><td colspan="8">No icons match.</td></tr> }
          </tbody>
        </table>
      </div>

      <h3>Diagnostics</h3>
      <p class="hint" role="status" aria-live="polite" data-font-summary>{{ diagnostics().length ? summary() : 'No mapping conflicts or unsupported layers.' }}</p>
      @if (diagnostics().length) {
        <ul class="rule-list" aria-label="Font diagnostics">
          @for (item of diagnostics(); track item.code + ':' + item.label + ':' + item.message) {
            <li class="rule-row" [attr.data-severity]="item.severity" [attr.data-code]="item.code">
              <span class="severity"><span aria-hidden="true">{{ mark(item.severity) }}</span> {{ severityLabel(item.severity) }}</span>
              <span class="rule-text"><code>{{ item.code }}</code> {{ item.label }}: {{ item.message }}</span>
              <span></span>
            </li>
          }
        </ul>
      }

      <h3>Preview and verification</h3>
      <div class="panel-row">
        <star-button variant="primary" [pt]="{ nativeButton: { attrs: { 'data-build-preview': '' } } }" (pressed)="buildPreview($event)" [disabled]="building() || !project()?.icons?.length"><ng-template starIcon="icon"><if-lazy-icon name="package" /></ng-template><span [hidden]="building()">Build preview font</span><span hidden [hidden]="!building()">Building…</span></star-button>
        <star-button variant="secondary" [pt]="{ nativeButton: { attrs: { 'data-verify': '' } } }" (pressed)="verify($event)" [disabled]="!preview() || verifying()"><ng-template starIcon="icon"><if-lazy-icon name="check-circle" /></ng-template><span [hidden]="verifying()">Run verification</span><span hidden [hidden]="!verifying()">Verifying…</span></star-button>
      </div>
      <p class="hint" role="status" aria-live="polite" data-font-status>{{ status() }}</p>
      @if (preview(); as built) {
        <ul class="glyph-grid" aria-label="Glyph preview, source on the left and the font glyph on the right">
          @for (glyph of built.glyphs; track glyph.label) {
            <li class="glyph-cell" [attr.data-glyph]="glyph.label">
              <span class="glyph-pair">
                <img class="glyph-source" [src]="glyph.sourceUrl" alt="" width="48" height="48">
                <span class="glyph-font" aria-hidden="true" [style.fontFamily]="quoted(built.family)">{{ glyph.char }}</span>
              </span>
              <code>{{ glyph.label }}</code>
              <span class="hint">U+{{ hex(glyph.codepoint) }}{{ glyph.ligature ? ' · ' + glyph.ligature : '' }}</span>
            </li>
          }
        </ul>
        <p class="hint">Source icon (left) and the outlined glyph the font contains (right). {{ built.format.toUpperCase() }}, {{ size(built.bytes) }}.</p>
        <star-field label="Test text (codepoints and ligature names)" for="font-test-text">
          <textarea id="font-test-text" starInput #test rows="2" data-test-text [value]="testText() ?? defaultText()" (input)="testText.set(test.value)"></textarea>
        </star-field>
        <div class="font-test-output" role="group" data-test-output aria-label="Test text rendered in the built font" [style.fontFamily]="quoted(built.family)">{{ testText() ?? defaultText() }}</div>
        @for (item of built.info; track item.code + item.path + (item.nodeId ?? '')) {
          <p class="hint" data-build-info><code>{{ item.code }}</code> {{ item.path }}: {{ item.message }}</p>
        }
      }
      @if (results().length) {
        <table class="font-table" data-verify-table>
          <caption class="sr-only">Verification results, one row per glyph</caption>
          <thead><tr><th scope="col">Glyph</th><th scope="col">Codepoint</th><th scope="col">Ink</th><th scope="col">Ligature</th><th scope="col">Raster IoU at {{ verifySize }} px</th><th scope="col">Result</th></tr></thead>
          <tbody>
            @for (row of results(); track row.label) {
              <tr [attr.data-verify]="row.label" [attr.data-pass]="row.pass">
                <th scope="row">{{ row.label }}</th><td>U+{{ hex(row.codepoint) }}</td>
                <td>{{ row.ink ? 'Drawn' : 'Blank' }}</td><td>{{ row.ligature === 'off' ? 'Not used' : row.ligature === 'ok' ? 'Resolves' : 'Does not resolve' }}</td>
                <td data-iou>{{ row.iou === null ? 'n/a' : row.iou.toFixed(4) }}</td><td>{{ row.pass ? 'Pass' : 'Fail' }}</td>
              </tr>
            }
          </tbody>
        </table>
      }
    </section>`,
})
export class FontLab implements OnDestroy {
  readonly project = input<ProjectV1 | null>(null);
  readonly editable = input(false);
  readonly host = input<PanelHost | null>(null);

  readonly formatChoices = FONT_FORMATS;
  readonly unitsChoices = UNITS_PER_EM_CHOICES;
  readonly verifySize = VERIFY_SIZE;
  readonly search = signal('');
  readonly message = signal('');
  readonly status = signal('Build the preview to see the glyphs the font will contain.');
  readonly building = signal(false);
  readonly verifying = signal(false);
  readonly preview = signal<Preview | null>(null);
  readonly results = signal<VerifyRow[]>([]);
  readonly testText = signal<string | null>(null);
  private readonly injector = inject(Injector);
  private face: FontFace | null = null;
  private sequence = 0;

  readonly options = computed<FontOptions>(() => { const project = this.project(); return project ? fontOptionsOf(project) : { family: '', formats: ['otf'], unitsPerEm: 1000, puaStart: 0xe000, ligatures: true, cssPrefix: 'if' }; });
  readonly rows = computed<FontRow[]>(() => { const project = this.project(); return project ? fontRows(project, this.options()) : []; });
  readonly visibleRows = computed(() => { const term = this.search().trim().toLowerCase(); return term ? this.rows().filter(row => row.name.includes(term) || row.glyphName.toLowerCase().includes(term)) : this.rows(); });
  readonly diagnostics = computed(() => { const project = this.project(); return project ? fontDiagnostics(project, this.options()) : []; });
  readonly conflicts = computed(() => new Set(this.diagnostics().filter(item => item.severity === 'error').map(item => item.iconId)));
  readonly pendingCount = computed(() => { const project = this.project(); return project ? Object.keys(pendingCodepoints(project, this.options())).length : 0; });
  readonly summary = computed(() => {
    const count = (severity: string): number => this.diagnostics().filter(item => item.severity === severity).length;
    return `${count('error')} errors, ${count('warning')} warnings, ${count('info')} info`;
  });
  readonly defaultText = computed(() => defaultTestText(this.preview()?.glyphs ?? []));

  hex = hexOf;
  mark(severity: 'error' | 'warning' | 'info'): string { return SEVERITY_MARK[severity]; }
  severityLabel(severity: 'error' | 'warning' | 'info'): string { return SEVERITY_LABEL[severity]; }
  size(bytes: number): string { return formatBytes(bytes); }
  quoted(family: string): string { return `"${family}"`; }

  ngOnDestroy(): void { this.release(); }

  private release(): void {
    if (this.face) document.fonts.delete(this.face);
    this.face = null;
    for (const glyph of this.preview()?.glyphs ?? []) URL.revokeObjectURL(glyph.sourceUrl);
  }

  saveSettings(family: string, prefix: string, upem: string, pua: string, ligatures: boolean, merge: boolean, scope: HTMLElement): void {
    const formats = FONT_FORMATS.filter(format => (scope.querySelector(`[data-format="${format}"]`) as HTMLInputElement | null)?.checked);
    const start = parseCodepoint(pua);
    const units = Number(upem);
    if (!formats.length) { this.message.set('Choose at least one font flavour.'); return; }
    if (!family.replace(/[^A-Za-z0-9]/g, '')) { this.message.set('Enter a family name with letters or numbers.'); return; }
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(prefix)) { this.message.set('The class prefix needs lowercase letters, numbers or hyphens and must start with a letter.'); return; }
    if (start === null || !((start >= 0xe000 && start <= 0xf8ff) || (start >= 0xf0000 && start <= 0xffffd) || (start >= 0x100000 && start <= 0x10fffd))) {
      this.message.set('The first codepoint must be in a private-use range, for example E000.'); return;
    }
    if (units !== 1000 && units !== 1024 && units !== 2048) return;
    this.message.set('');
    const options: FontOptions = { family: family.trim(), formats: [...formats] as FontFormat[], unitsPerEm: units, puaStart: start, ligatures, cssPrefix: prefix,
      ...(merge ? { mergeLayers: true } : {}) };
    this.host()?.run(workspace => workspace.saveFontProfile(options));
  }

  saveRow(row: FontRow, glyphName: string, codepoint: string, ligature: string, advance: string, lsb: string): void {
    const project = this.project();
    const icon = project?.icons.find(candidate => candidate.id === row.iconId);
    if (!project || !icon) return;
    const font: IconFont = {};
    if (codepoint.trim()) {
      const parsed = parseCodepoint(codepoint);
      if (parsed === null) { this.message.set(`Codepoint for ${row.name} must be hexadecimal, for example E012.`); return; }
      font.codepoint = parsed;
    }
    if (glyphName.trim() && glyphName.trim() !== row.name) font.glyphName = glyphName.trim();
    if (ligature.trim() && ligature.trim() !== row.name) font.ligature = ligature.trim();
    for (const [key, text] of [['advance', advance], ['lsb', lsb]] as const) {
      if (!text.trim()) continue;
      const value = Number(text);
      if (!Number.isFinite(value) || (key === 'advance' && value <= 0)) { this.message.set(`${key === 'advance' ? 'Advance width' : 'Left bearing'} for ${row.name} must be a number${key === 'advance' ? ' above zero' : ''}.`); return; }
      font[key] = Math.round(value);
    }
    this.message.set('');
    const next = Object.keys(font).length ? font : null;
    this.host()?.run(workspace => workspace.setIconFont(row.iconId, next));
  }

  assign(): void {
    const project = this.project();
    if (!project) return;
    const assigned = pendingCodepoints(project, this.options());
    this.host()?.run(async workspace => { await workspace.persistFontCodepoints(assigned); });
  }

  /** Compiles the project's font in the compiler worker and loads the bytes with FontFace: what you see is what the file contains. */
  async buildPreview(origin?: Event): Promise<void> {
    const project = this.project();
    if (!project || this.building()) return;
    this.busyFocus.capture(origin);
    this.building.set(true);
    this.results.set([]);
    this.status.set('Building the font…');
    const token = ++this.sequence;
    try {
      const build = await compileInWorker(scopeForExport(project, 'font', DEFAULT_ADVANCED), 'wizard');
      if (token !== this.sequence) return;
      const path = FONT_FILES.find(file => build.artifacts[file]);
      const bytes = path ? build.artifacts[path] : undefined;
      if (!build.font || !path || !bytes) throw new TypeError('The build contained no font file.');
      const family = `IconForgePreview${token}`;
      const face = new FontFace(family, bytes.slice().buffer as ArrayBuffer);
      await face.load();
      if (token !== this.sequence) return;
      this.release();
      document.fonts.add(face);
      this.face = face;
      const byLabel = new Map(glyphTargets(project).map(target => [target.label, target]));
      const glyphs: PreviewGlyph[] = [];
      for (const entry of build.font.glyphs) {
        const target = byLabel.get(entry.name);
        if (!target) continue;
        const svg = serializeIconSvg(project, target.icon, { precision: 3, sizeAttrs: true, paintMode: 'currentColor', metadata: false,
          ...(target.variantId ? { variantId: target.variantId } : {}) });
        glyphs.push({ label: entry.name, glyph: entry.glyph, codepoint: entry.codepoint, char: String.fromCodePoint(entry.codepoint),
          ...(entry.ligature ? { ligature: entry.ligature } : {}), sourceUrl: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })),
          icon: target.icon, ...(target.variantId ? { variantId: target.variantId } : {}) });
      }
      this.preview.set({ family, glyphs, info: build.font.diagnostics, bytes: bytes.length, format: path.split('.').pop() ?? 'font' });
      this.testText.set(null);
      this.status.set(`Built ${glyphs.length} ${glyphs.length === 1 ? 'glyph' : 'glyphs'} (${path.split('/').pop()}). Run verification to compare each glyph with its SVG.`);
    } catch (error) {
      const details = (error as { details?: string[] }).details;
      this.status.set(`The font could not be built: ${details?.length ? details.slice(0, 3).join('; ') : error instanceof Error ? error.message : String(error)}`);
    } finally { if (token === this.sequence) { this.building.set(false); this.settleFocus(); } }
  }

  /** The button that started a build or verification is disabled while it runs, which drops focus in some browsers. */
  private readonly busyFocus = new FocusReturn();
  private settleFocus(): void {
    // After the button is enabled again (next render), and only if focus was lost.
    afterNextRender(() => this.busyFocus.restore({ onlyIfLost: true }), { injector: this.injector });
  }

  /** Harness: per glyph, ink present, ligature shaping, and raster IoU of the font glyph against the SVG at 48 px (8x supersampled). */
  async verify(origin?: Event): Promise<void> {
    const built = this.preview();
    const project = this.project();
    if (!built || !project || this.verifying()) return;
    this.busyFocus.capture(origin);
    this.verifying.set(true);
    this.status.set('Verifying glyphs…');
    try {
      const options = this.options();
      const em = VERIFY_SIZE * SUPERSAMPLE;
      const gridHeight = project.designSystem.grid.height;
      const rows: VerifyRow[] = [];
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = em;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      const reference = document.createElement('canvas');
      reference.width = reference.height = em;
      const referenceContext = reference.getContext('2d', { willReadFrequently: true })!;
      const measure = document.createElement('canvas').getContext('2d')!;
      measure.font = `100px "${built.family}"`;
      for (const glyph of built.glyphs) {
        const [vx, vy, , vh] = glyph.icon.viewBox;
        const region: [number, number, number, number] = [vx, vy + vh - gridHeight, gridHeight, gridHeight];
        context.clearRect(0, 0, em, em);
        context.font = `${em}px "${built.family}"`;
        context.textBaseline = 'alphabetic';
        if ('textRendering' in context) (context as unknown as { textRendering: string }).textRendering = 'geometricPrecision';
        // The em square spans from the descender (-0.125 em) to 0.875 em above the baseline, so the baseline sits at 7/8.
        context.fillText(glyph.char, 0, em * 0.875);
        const fontMask = alphaOf(context, VERIFY_SIZE);
        const ink = fontMask.some(value => value > 8);
        const svg = serializeIconSvg(project, glyph.icon, { precision: 3, sizeAttrs: true, paintMode: 'currentColor', metadata: false,
          ...(glyph.variantId ? { variantId: glyph.variantId } : {}) });
        const image = await loadImage(URL.createObjectURL(new Blob([glyphReferenceSvg(svg, region, em)], { type: 'image/svg+xml' })));
        let shift = 0;
        const bearing = glyph.variantId ? undefined : glyph.icon.font?.lsb;
        referenceContext.clearRect(0, 0, em, em);
        referenceContext.drawImage(image, 0, 0, em, em);
        if (bearing !== undefined) {
          // An explicit left bearing moves the ink: align the reference to where the font puts its left edge.
          const data = referenceContext.getImageData(0, 0, em, em).data;
          let left = em;
          for (let x = 0; x < em && left === em; x++) for (let y = 0; y < em; y++) if (data[(y * em + x) * 4 + 3]! > 127) { left = x; break; }
          shift = Math.round(bearing / options.unitsPerEm * em) - left;
          referenceContext.clearRect(0, 0, em, em);
          referenceContext.drawImage(image, shift, 0, em, em);
        }
        URL.revokeObjectURL(image.src);
        const iou = maskIou(fontMask, alphaOf(referenceContext, VERIFY_SIZE));
        let ligature: VerifyRow['ligature'] = 'off';
        if (options.ligatures && glyph.ligature) {
          const single = measure.measureText(glyph.char).width;
          ligature = single > 0 && Math.abs(measure.measureText(glyph.ligature).width - single) < 0.5 ? 'ok' : 'failed';
        }
        rows.push({ label: glyph.label, codepoint: glyph.codepoint, iou, ink, ligature, pass: ink && iou >= IOU_GATE && ligature !== 'failed' });
      }
      this.results.set(rows);
      const failed = rows.filter(row => !row.pass);
      const lowest = rows.reduce((min, row) => Math.min(min, row.iou ?? 1), 1);
      this.status.set(failed.length
        ? `Verification failed for ${failed.length} of ${rows.length} glyphs: ${failed.slice(0, 5).map(row => row.label).join(', ')}.`
        : `Verification passed: ${rows.length} ${rows.length === 1 ? 'glyph' : 'glyphs'}, lowest IoU ${lowest.toFixed(4)} (gate ${IOU_GATE}).`);
    } catch (error) {
      this.status.set(`Verification could not run: ${error instanceof Error ? error.message : String(error)}`);
    } finally { this.verifying.set(false); this.settleFocus(); }
  }
}

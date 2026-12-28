import { Component, ElementRef, Injector, ViewChild, ViewContainerRef, ViewEncapsulation, afterNextRender, computed, inject, signal, type ComponentRef,
  type OnDestroy, type Signal } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarCheckbox } from '@star-ng/ui/checkbox';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarField } from '@star-ng/ui/field';
import { StarInputNumber } from '@star-ng/ui/input-number';
import { StarSlider } from '@star-ng/ui/slider';
import { renderIconSvg } from '@iconforge/editor-core';
import { canonicalJson, type LineCap, type LineJoin, type ProjectV1, type SceneNodeV1 } from '@iconforge/project-model';
import { SYMMETRIES, keylineGuides, symmetryNodes, type KeylineGuides, type SketchSample, type Symmetry } from '@iconforge/sketch';
import { ChoiceStyles } from './choice-styles.js';
import { BackgroundStore, clampSettings, defaultPictureSettings, indexedDbBackend, pictureKey, pictureRect, readPicture,
  type BackgroundPicture, type PictureSettings } from './draw-background.js';
import { DEFAULT_PEN, StrokeInput, addEdit, clientToGrid, describeStroke, doneEdit, erasable, fitIconStroke, guideLabels, hitNodes, penStyle,
  previewPath, removeEdit, styleDifferences, undoSnapEdits, type PenSettings, type Point, type ViewBox } from './draw-model.js';
import { DrawPreviews } from './draw-previews.js';
import { kitPlan, stepIcon, type StarterKit } from './draw-tiles-model.js';
import { DrawTiles } from './draw-tiles.js';
import type { DrawSmoothTools, SmoothTool } from './draw-smooth-tools.js';
import { UndoToast } from './icon-menu.js';
import { LazyIcon } from './icons-lazy.generated.js';
import { IconForgeIcon } from './icons.generated.js';
import { IfTooltip } from './tooltip.js';
import { uuidV7, type BrowserWorkspace } from './workspace.js';

/** What the Draw screen needs from the editor. Every edit goes through `run`, the editor's command queue. */
export interface DrawHost {
  readonly workspace: BrowserWorkspace;
  run(action: () => Promise<void>): Promise<void>;
  readonly canQueueEdit: Signal<boolean>;
  readonly status: Signal<string>;
  readonly mod: string;
  /** Opens Trace image with a file, or null when the tracer is not in this build. */
  readonly trace: ((file: File, origin: Event) => void) | null;
  /** Makes another icon of the set the one being drawn. */
  select(iconId: string): void;
  /** Opens the editor's Export dialog. */
  export(origin: Event): void;
  close(): void;
}

type Tool = 'pen' | 'eraser' | 'move' | SmoothTool;
const SMOOTH: readonly Tool[] = ['curve', 'smooth', 'select', 'builder'];
const GUIDES_KEY = 'iconforge:draw:guides';
/** Kept while the page lives, so leaving and reopening Draw keeps the pen. */
let sessionPen: PenSettings = { ...DEFAULT_PEN };
let sessionSymmetry: Symmetry = 'none';
/** One store per page: it remembers pictures also when the browser's storage is unavailable. */
let store: BackgroundStore | null = null;

const storedGuides = (): boolean => {
  try { return localStorage.getItem(GUIDES_KEY) !== 'off'; } catch { return true; }
};

/**
 * The Draw screen (ADR-037, D2), a lazy chunk with the sketch engine: a large canvas with keyline guides where every stroke becomes a
 * clean node in the set's style through one `node.add` command.
 */
@Component({
  selector: 'iconforge-draw-screen',
  styleUrl: './draw-screen.scss',
  encapsulation: ViewEncapsulation.None,
  imports: [StarButton, StarIconTemplate, StarCheckbox, StarField, StarInputNumber, StarSlider, ChoiceStyles, DrawPreviews, DrawTiles, IconForgeIcon,
    LazyIcon, IfTooltip, UndoToast],
  template: `
    <iconforge-choice-styles />
    <section class="draw-screen" data-draw-screen aria-labelledby="draw-title" (dragover)="onDragOver($event)" (drop)="onDrop($event)">
      <header class="draw-header">
        <h2 id="draw-title">Draw <span class="draw-name">{{ iconName() }}</span></h2>
        <span class="draw-status" role="status">{{ host.status() }}@if (!host.canQueueEdit()) { · Editing is unavailable: press Done to see why. }</span>
        <star-button class="draw-export" variant="secondary" [pt]="{ nativeButton: { attrs: { 'aria-haspopup': 'dialog' } } }" (pressed)="export($event)"><ng-template starIcon="icon"><if-icon name="export" /></ng-template>Export…</star-button>
        <star-button variant="primary" (pressed)="done()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Done</star-button>
      </header>
      <div class="draw-tools" role="group" aria-label="Drawing tools">
        <star-button [variant]="tool() === 'pen' ? 'primary' : 'secondary'" iconOnly ariaLabel="Pen" ifTooltip="Pen" ifTooltipKeys="B"
          [pt]="pressed(tool() === 'pen', 'B')" (pressed)="setTool('pen')"><ng-template starIcon="icon"><if-icon name="pencil-simple" /></ng-template></star-button>
        <star-button [variant]="tool() === 'curve' ? 'primary' : 'secondary'" iconOnly ariaLabel="Curvature pen" ifTooltip="Curvature pen" ifTooltipKeys="C"
          [pt]="pressed(tool() === 'curve', 'C')" (pressed)="setTool('curve')"><ng-template starIcon="icon"><if-lazy-icon name="bezier-curve" /></ng-template></star-button>
        <star-button [variant]="tool() === 'smooth' ? 'primary' : 'secondary'" iconOnly ariaLabel="Smooth brush" ifTooltip="Smooth brush" ifTooltipKeys="S"
          [pt]="pressed(tool() === 'smooth', 'S')" (pressed)="setTool('smooth')"><ng-template starIcon="icon"><if-lazy-icon name="wave-sine" /></ng-template></star-button>
        <star-button [variant]="tool() === 'select' ? 'primary' : 'secondary'" iconOnly ariaLabel="Select" ifTooltip="Select: stroke width, ends, outline" ifTooltipKeys="V"
          [pt]="pressed(tool() === 'select', 'V')" (pressed)="setTool('select')"><ng-template starIcon="icon"><if-lazy-icon name="cursor" /></ng-template></star-button>
        <star-button [variant]="tool() === 'builder' ? 'primary' : 'secondary'" iconOnly ariaLabel="Shape builder" ifTooltip="Shape builder" ifTooltipKeys="M"
          [pt]="pressed(tool() === 'builder', 'M')" (pressed)="setTool('builder')"><ng-template starIcon="icon"><if-lazy-icon name="unite" /></ng-template></star-button>
        <star-button [variant]="tool() === 'eraser' ? 'primary' : 'secondary'" iconOnly ariaLabel="Eraser" ifTooltip="Eraser" ifTooltipKeys="E"
          [pt]="pressed(tool() === 'eraser', 'E')" (pressed)="setTool('eraser')"><ng-template starIcon="icon"><if-lazy-icon name="eraser" /></ng-template></star-button>
        <star-button variant="secondary" iconOnly ariaLabel="Undo" ifTooltip="Undo" [ifTooltipKeys]="host.mod + '+Z'" [pt]="undoKeys"
          [disabled]="!host.canQueueEdit()" (pressed)="history('undo')"><ng-template starIcon="icon"><if-icon name="arrow-u-up-left" /></ng-template></star-button>
        <star-button variant="secondary" iconOnly ariaLabel="Redo" ifTooltip="Redo" [ifTooltipKeys]="host.mod + '+Shift+Z'" [pt]="redoKeys"
          [disabled]="!host.canQueueEdit()" (pressed)="history('redo')"><ng-template starIcon="icon"><if-icon name="arrow-u-up-right" /></ng-template></star-button>
        <star-button class="draw-sheet-toggle" variant="secondary" [pt]="{ nativeButton: { attrs: { 'aria-expanded': sheetOpen() ? 'true' : 'false', 'aria-controls': 'draw-panel' } } }"
          (pressed)="toggleSheet()"><ng-template starIcon="icon"><if-icon name="sliders-horizontal" /></ng-template>Pen settings</star-button>
        <star-checkbox class="draw-guides-toggle" size="sm" [checked]="showGuides()" (change)="toggleGuides()">Show guides</star-checkbox>
        <label class="draw-symmetry">Symmetry <select class="star-input star-input--sm" aria-label="Symmetry" aria-keyshortcuts="Y" (change)="setSymmetry($event)">
          @for (mode of symmetries; track mode) { <option [value]="mode" [selected]="symmetry() === mode">{{ symmetryNames[mode] }}</option> }
        </select></label>
        @if (confirmingClear()) {
          <span class="draw-confirm" role="group" aria-labelledby="draw-clear-question">
            <span id="draw-clear-question">Remove all {{ shapeCount() }} shapes? Undo brings them back.</span>
            <star-button class="draw-confirm-remove" variant="secondary" (pressed)="clear()"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template>Remove all</star-button>
            <star-button class="draw-keep" variant="secondary" (pressed)="keep()">Keep</star-button>
          </span>
        } @else {
          <star-button class="draw-clear" variant="secondary" [disabled]="!host.canQueueEdit() || !shapeCount()" (pressed)="askClear()"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template>Clear all</star-button>
        }
        @if (canUndoSnap()) {
          <star-button variant="secondary" [disabled]="!host.canQueueEdit()" (pressed)="undoSnap()"><ng-template starIcon="icon"><if-icon name="arrow-counter-clockwise" /></ng-template>Undo snap</star-button>
        }
      </div>
      <ng-container #smoothHost />
      <div class="draw-body">
        <div class="draw-stage">
          <svg #surface class="draw-surface" tabindex="-1" [attr.data-tool]="tool()" [attr.viewBox]="viewBox().join(' ')" role="img"
            [attr.aria-label]="'Drawing canvas for ' + iconName() + ', ' + shapeCount() + ' shapes'" aria-describedby="draw-keyboard-note"
            (pointerdown)="onPointerDown($event)" (pointermove)="onPointerMove($event)" (pointerup)="onPointerUp($event)"
            (pointercancel)="onPointerCancel($event)" (contextmenu)="$event.preventDefault()">
            <svg:g [attr.transform]="originShift()">
              @if (pictureBox(); as box) {
                <svg:image class="draw-picture" [attr.href]="pictureUrl()" [attr.x]="box.x" [attr.y]="box.y" [attr.width]="box.width"
                  [attr.height]="box.height" [attr.opacity]="picture()!.settings.opacity" preserveAspectRatio="none" />
              }
              <svg:g class="draw-grid">
                @for (x of gridX(); track x) { <svg:line [attr.x1]="x" y1="0" [attr.x2]="x" [attr.y2]="viewBox()[3]" /> }
                @for (y of gridY(); track y) { <svg:line x1="0" [attr.y1]="y" [attr.x2]="viewBox()[2]" [attr.y2]="y" /> }
              </svg:g>
              @if (showGuides()) {
                <svg:g class="draw-guides" [attr.stroke-width]="unit() * 0.06">
                  @for (line of guides().lines; track line.id) {
                    <svg:line [attr.data-guide]="line.id" [attr.x1]="line.x1" [attr.y1]="line.y1" [attr.x2]="line.x2" [attr.y2]="line.y2" />
                  }
                  @for (rect of guides().rects; track rect.id) {
                    <svg:rect [attr.data-guide]="rect.id" [attr.x]="rect.x" [attr.y]="rect.y" [attr.width]="rect.width" [attr.height]="rect.height" [attr.rx]="rect.rx" />
                  }
                  @for (circle of guides().circles; track circle.id) {
                    <svg:circle [attr.data-guide]="circle.id" [attr.cx]="circle.cx" [attr.cy]="circle.cy" [attr.r]="circle.r" />
                  }
                  @for (label of labels(); track label.text) {
                    <svg:text [attr.x]="label.x" [attr.y]="label.y" [attr.text-anchor]="label.anchor" [attr.font-size]="unit() * 0.55">{{ label.text }}</svg:text>
                  }
                </svg:g>
              }
              @if (symmetry() === 'vertical' || symmetry() === 'both') {
                <svg:line class="draw-axis" [attr.x1]="viewBox()[2] / 2" y1="0" [attr.x2]="viewBox()[2] / 2" [attr.y2]="viewBox()[3]" [attr.stroke-width]="unit() * 0.1" />
              }
              @if (symmetry() === 'horizontal' || symmetry() === 'both') {
                <svg:line class="draw-axis" x1="0" [attr.y1]="viewBox()[3] / 2" [attr.x2]="viewBox()[2]" [attr.y2]="viewBox()[3] / 2" [attr.stroke-width]="unit() * 0.1" />
              }
            </svg:g>
            <svg:g #content class="draw-content"></svg:g>
            <svg:g class="draw-preview" [attr.transform]="originShift()" [attr.stroke-width]="pen().width ?? setWidth()"
              [attr.stroke-linecap]="pen().cap ?? setCap()" [attr.stroke-linejoin]="pen().join ?? setJoin()">
              @for (mirror of mirrors(); track mirror) {
                <svg:g [attr.transform]="mirror">
                  @for (stroke of pending(); track stroke.id) { @if (stroke.iconId === iconId()) { <svg:path [attr.d]="stroke.d" /> } }
                  <svg:path class="draw-live-stroke" />
                </svg:g>
              }
            </svg:g>
            <svg:g #overlay class="draw-overlay"></svg:g>
          </svg>
        </div>
        <iconforge-draw-tiles class="draw-tiles" [project]="project()" [currentId]="iconId()" [canEdit]="host.canQueueEdit()"
          (choose)="select($event)" (step)="step($event)" (toggleDone)="toggleDone()" (kit)="addKit($event)"
          (rename)="renameIcon($event)" (remove)="removeIcon($event)" />
        <iconforge-draw-previews class="draw-previews" role="region" aria-labelledby="draw-preview-title" tabindex="0" [project]="project()" [currentId]="iconId()" />
        <aside id="draw-panel" class="draw-panel" [class.open]="sheetOpen()" aria-label="Pen and background picture">
          <star-button class="draw-sheet-close" variant="secondary" (pressed)="toggleSheet()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Close settings</star-button>
          <section aria-labelledby="draw-assists-title">
            <h3 id="draw-assists-title">Assists</h3>
            <div class="draw-checks">
              <star-checkbox size="sm" [checked]="pen().straighten" (change)="toggleAssist('straighten')">Straighten lines</star-checkbox>
              <star-checkbox size="sm" [checked]="pen().shapes" (change)="toggleAssist('shapes')">Recognise shapes</star-checkbox>
              <star-checkbox size="sm" [checked]="pen().snapGrid" (change)="toggleAssist('snapGrid')">Snap to grid</star-checkbox>
              <star-checkbox size="sm" [checked]="pen().snapStrokes" (change)="toggleAssist('snapStrokes')">Snap to strokes</star-checkbox>
              <star-checkbox size="sm" [checked]="pen().snapGuides" (change)="toggleAssist('snapGuides')">Snap to guides</star-checkbox>
            </div>
            <star-field label="Smoothing" for="draw-smoothing">
              <select id="draw-smoothing" class="star-input star-input--sm" (change)="setSmoothing($event)">
                @for (level of smoothingLevels; track $index) { <option [value]="$index" [selected]="pen().smoothing === $index">{{ level }}</option> }
              </select>
            </star-field>
          </section>
          <section aria-labelledby="draw-pen-title">
            <h3 id="draw-pen-title">Pen</h3>
            <star-field label="Pen width">
              <star-input-number size="sm" [value]="pen().width ?? setWidth()" [min]="0.25" [max]="8" [step]="0.25" [maxFractionDigits]="3" [useGrouping]="false" (valueChange)="setWidthValue($event)" />
            </star-field>
            <star-field label="Line ends" for="draw-cap">
              <select id="draw-cap" class="star-input star-input--sm" (change)="setCapValue($event)">
                @for (cap of caps; track cap) { <option [value]="cap" [selected]="(pen().cap ?? setCap()) === cap">{{ cap }}</option> }
              </select>
            </star-field>
            <star-field label="Corners" for="draw-join">
              <select id="draw-join" class="star-input star-input--sm" (change)="setJoinValue($event)">
                @for (join of joins; track join) { <option [value]="join" [selected]="(pen().join ?? setJoin()) === join">{{ join }}</option> }
              </select>
            </star-field>
            @if (differences().length) {
              <p class="hint draw-differs">New strokes differ from the set style: {{ differences().join(', ') }}.</p>
              <star-button variant="secondary" (pressed)="useSetStyle()">Use the set style</star-button>
            }
          </section>
          <section aria-labelledby="draw-picture-title">
            <h3 id="draw-picture-title">Background picture</h3>
            <label class="file-pick draw-pick star-btn star-btn--secondary star-btn--md"><if-icon name="image-square" />{{ picture() ? 'Replace picture' : 'Add background picture' }}
              <input type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" [disabled]="!iconId()" (change)="onPick($event)">
            </label>
            @if (pictureError()) { <p class="draw-error" role="alert">{{ pictureError() }}</p> }
            @if (picture(); as current) {
              <p class="draw-file">{{ current.file.name }}</p>
              <star-checkbox size="sm" [checked]="current.settings.visible" (change)="changePicture({ visible: !current.settings.visible })">Show picture</star-checkbox>
              <star-field label="Picture opacity (percent)" for="draw-opacity">
                <star-slider inputId="draw-opacity" [min]="5" [max]="100" [step]="5" [value]="percent(current.settings.opacity)" showValue (valueChange)="changePicture({ opacity: $event / 100 })" />
              </star-field>
              <star-field label="Picture size (percent)" for="draw-scale">
                <star-slider inputId="draw-scale" [min]="10" [max]="300" [step]="5" [value]="percent(current.settings.scale)" showValue (valueChange)="changePicture({ scale: $event / 100 })" />
              </star-field>
              <div class="draw-picture-actions">
                <star-button [variant]="tool() === 'move' ? 'primary' : 'secondary'" [pt]="pressed(tool() === 'move')" (pressed)="setTool(tool() === 'move' ? 'pen' : 'move')"
                  (keydown)="nudge($event)"><ng-template starIcon="icon"><if-lazy-icon name="arrows-out-cardinal" /></ng-template>Move picture</star-button>
                <star-button variant="secondary" (pressed)="changePicture({ x: 0, y: 0, scale: 1 })"><ng-template starIcon="icon"><if-icon name="arrow-counter-clockwise" /></ng-template>Fit to canvas</star-button>
                <star-button variant="secondary" (pressed)="removePicture()"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template>Remove picture</star-button>
                @if (host.trace) {
                  <star-button variant="secondary" [disabled]="!host.canQueueEdit()" (pressed)="traceInstead($event)"><ng-template starIcon="icon"><if-icon name="image-square" /></ng-template>Trace it automatically instead</star-button>
                }
              </div>
              @if (tool() === 'move') { <p class="hint">Drag on the canvas, or use the arrow keys on Move picture.</p> }
            }
            <p class="hint">{{ persisted() ? 'A drawing aid: never exported or saved in the project file. Kept in this browser until you remove it.'
              : 'A drawing aid: never exported or saved. This browser cannot store it, so it is gone when you reload.' }}</p>
          </section>
          <p class="hint" id="draw-keyboard-note">Drawing needs a mouse, trackpad, finger or pen. With a keyboard, press Done and use the Add shape
            buttons in the editor, or Add path in Expert mode. The [ and ] keys go to the previous and next icon. Symmetry (Y) mirrors pen and curve strokes.</p>
        </aside>
      </div>
      <p class="draw-announcement" role="status" aria-live="polite" data-draw-announcement>{{ announcement() }}</p>
      <iconforge-undo-toast [message]="removedMessage()" (undo)="undoRemove()" (dismiss)="removed.set(null)" />
    </section>`,
})
export class DrawScreen implements OnDestroy {
  @ViewChild('surface') surface?: ElementRef<SVGSVGElement>;
  @ViewChild('content') content?: ElementRef<SVGGElement>;
  @ViewChild('overlay') overlay?: ElementRef<SVGGElement>;
  @ViewChild('smoothHost', { read: ViewContainerRef }) smoothHost?: ViewContainerRef;
  host!: DrawHost;

  readonly symmetries = SYMMETRIES;
  readonly symmetryNames: Record<Symmetry, string> = { none: 'Off', vertical: 'Left and right', horizontal: 'Top and bottom', both: 'Both' };
  readonly symmetry = signal<Symmetry>(sessionSymmetry);
  /** The preview's copies of the stroke being drawn, in the canvas's own units. */
  readonly mirrors = computed(() => {
    const [, , width, height] = this.viewBox();
    const symmetry = this.symmetry();
    const across = symmetry === 'vertical' || symmetry === 'both';
    const down = symmetry === 'horizontal' || symmetry === 'both';
    return ['', ...(across ? [`matrix(-1 0 0 1 ${width} 0)`] : []), ...(down ? [`matrix(1 0 0 -1 0 ${height})`] : []),
      ...(across && down ? [`matrix(-1 0 0 -1 ${width} ${height})`] : [])];
  });
  /** The D4 tools, loaded when one of them is first chosen. */
  private smooth: ComponentRef<DrawSmoothTools> | null = null;
  private smoothLoading = false;

  readonly smoothingLevels = ['None', 'Light', 'Medium', 'Strong'] as const;
  readonly caps: readonly LineCap[] = ['round', 'butt', 'square'];
  readonly joins: readonly LineJoin[] = ['round', 'miter', 'bevel'];
  readonly undoKeys = { nativeButton: { attrs: { 'aria-keyshortcuts': 'Control+Z Meta+Z' } } };
  readonly redoKeys = { nativeButton: { attrs: { 'aria-keyshortcuts': 'Control+Shift+Z Meta+Shift+Z' } } };

  /** The project as of the last refresh, for the tiles and the preview. */
  readonly project = signal<ProjectV1 | null>(null);
  readonly iconId = signal<string | null>(null);
  readonly iconName = signal('');
  readonly viewBox = signal<ViewBox>([0, 0, 24, 24]);
  readonly shapeCount = signal(0);
  readonly guides = signal<KeylineGuides>(keylineGuides(24));
  readonly setWidth = signal(1.75);
  readonly setCap = signal<LineCap>('round');
  readonly setJoin = signal<LineJoin>('round');
  readonly differences = signal<string[]>([]);
  readonly tool = signal<Tool>('pen');
  readonly pen = signal<PenSettings>(sessionPen);
  readonly showGuides = signal(storedGuides());
  readonly confirmingClear = signal(false);
  /** Narrow screens show the panel as a bottom sheet (draw-screen.scss). */
  readonly sheetOpen = signal(false);
  readonly canUndoSnap = signal(false);
  readonly announcement = signal('');
  readonly pending = signal<{ id: number; iconId: string; d: string }[]>([]);
  readonly picture = signal<BackgroundPicture | null>(null);
  readonly pictureUrl = signal('');
  readonly pictureError = signal('');
  /** The last deleted icon and the revision its removal made: Undo is offered only while that is still the last edit. */
  readonly removed = signal<{ id: string; name: string; revision: number } | null>(null);
  readonly removedMessage = computed(() => {
    const removed = this.removed();
    return removed && removed.revision === this.project()?.revision ? `${removed.name} deleted.` : '';
  });
  @ViewChild(DrawTiles) tiles?: DrawTiles;
  readonly persisted = signal(true);

  readonly unit = computed(() => Math.min(this.viewBox()[2], this.viewBox()[3]) / 24);
  readonly originShift = computed(() => `translate(${this.viewBox()[0]} ${this.viewBox()[1]})`);
  readonly gridX = computed(() => Array.from({ length: Math.floor(this.viewBox()[2]) + 1 }, (_, i) => i));
  readonly gridY = computed(() => Array.from({ length: Math.floor(this.viewBox()[3]) + 1 }, (_, i) => i));
  readonly labels = computed(() => guideLabels(this.guides(), this.unit() * 0.55));
  readonly pictureBox = computed(() => {
    const picture = this.picture();
    return picture?.settings.visible && this.pictureUrl() ? pictureRect(this.viewBox(), picture.file, picture.settings) : null;
  });

  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly input = new StrokeInput();
  private readonly backgrounds = store ??= new BackgroundStore(typeof indexedDB === 'undefined' ? null : indexedDbBackend());
  private readonly erasing = new Set<string>();
  private eraseFrom: Point | null = null;
  private moveFrom: { x: number; y: number; settings: PictureSettings } | null = null;
  private frame: number | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private announceTimer: ReturnType<typeof setTimeout> | undefined;
  private sequence = 0;
  private key = '';
  private destroyed = false;
  /** Icons shown here, the latest last: where to go back to when undo removes the one on screen. */
  private visited: string[] = [];
  private snap: { ids: string[]; recognised: string; freehand: SceneNodeV1[] } | null = null;

  private readonly onKeydown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(SELECT|TEXTAREA)$/.test(target.tagName)
      || (target instanceof HTMLInputElement && !/^(checkbox|radio|button|range|file)$/.test(target.type)))) return;
    if (event.code === 'KeyB') this.setTool('pen');
    else if (event.code === 'KeyE') this.setTool('eraser');
    else if (event.code === 'KeyG') this.toggleGuides();
    else if (event.code === 'KeyC') this.setTool('curve');
    else if (event.code === 'KeyS') this.setTool('smooth');
    else if (event.code === 'KeyV') this.setTool('select');
    else if (event.code === 'KeyM') this.setTool('builder');
    else if (event.code === 'KeyY') this.cycleSymmetry();
    else if (event.code === 'BracketLeft') this.step(-1);
    else if (event.code === 'BracketRight') this.step(1);
    else if (event.key === 'Escape' && this.input.drawing) this.abort();
    else if (this.smooth?.instance.key(event)) { /* the current tool used the key */ }
    else if (event.key === 'Escape' && this.confirmingClear()) this.keep();
    else if (event.key === 'Escape' && this.sheetOpen()) this.toggleSheet();
    else return;
    event.preventDefault();
  };

  constructor() { window.addEventListener('keydown', this.onKeydown); }

  open(host: DrawHost): void { this.host = host; }

  ngOnDestroy(): void {
    this.destroyed = true;
    window.removeEventListener('keydown', this.onKeydown);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    clearTimeout(this.announceTimer);
    this.flushPicture();
    if (this.pictureUrl()) URL.revokeObjectURL(this.pictureUrl());
  }

  pressed(on: boolean, key?: string): { nativeButton: { attrs: Record<string, string> } } {
    return { nativeButton: { attrs: { 'aria-pressed': on ? 'true' : 'false', ...(key ? { 'aria-keyshortcuts': key } : {}) } } };
  }

  /** Re-read the project: called by the editor after every command, undo and redo. */
  refresh(): void {
    const project = this.host.workspace.project;
    const icon = this.host.workspace.icon;
    if (!project || !icon) return;
    const designSystem = project.designSystem;
    if (this.iconId() !== icon.id) { this.abort(); this.snap = null; this.confirmingClear.set(false); }
    this.visited = [...this.visited.filter(id => id !== icon.id), icon.id];
    this.project.set(project);
    this.iconId.set(icon.id);
    this.iconName.set(icon.name);
    if (this.viewBox().join() !== icon.viewBox.join()) this.viewBox.set([...icon.viewBox]);
    this.shapeCount.set(erasable(icon.nodes).length);
    const style = penStyle(designSystem, icon.viewBox, DEFAULT_PEN);
    this.guides.set(keylineGuides(style.grid, style.safeArea, style.cornerRadius));
    this.setWidth.set(style.stroke.width);
    this.setCap.set(style.stroke.cap);
    this.setJoin.set(style.stroke.join);
    this.differences.set(styleDifferences(designSystem, this.pen()));
    this.canUndoSnap.set(!!this.snap && canonicalJson(this.snap.ids.map(id => icon.nodes.find(node => node.id === id) ?? null)) === this.snap.recognised);
    if (this.content) {
      const drawing = renderIconSvg(document, project, icon);
      const [x, y, width, height] = icon.viewBox;
      for (const [name, value] of Object.entries({ x, y, width, height, overflow: 'visible' })) drawing.setAttribute(name, String(value));
      drawing.setAttribute('aria-hidden', 'true');
      this.content.nativeElement.replaceChildren(drawing);
    }
    this.smooth?.instance.refresh();
    const key = pictureKey(project.id, icon.id);
    if (key !== this.key) this.loadPicture(key);
  }

  /**
   * Called before the editor reads the current icon again. When undo or redo has removed the icon on screen (a starter kit taken back),
   * go back to the last one shown that is still there; with none, the editor leaves this screen.
   */
  keepIcon(): void {
    const workspace = this.host.workspace;
    if (workspace.icon) return;
    const icons = workspace.project?.icons ?? [];
    const back = [...this.visited].reverse().find(id => icons.some(icon => icon.id === id));
    if (back) workspace.currentIconId = back;
  }

  // -------------------------------------------------------------------------------------------------------------- tiles

  select(iconId: string): void {
    if (iconId === this.iconId()) return;
    this.host.select(iconId);
    const icons = this.project()?.icons ?? [];
    const index = icons.findIndex(icon => icon.id === iconId);
    if (index >= 0) this.announce(`${icons[index]!.name}, ${index + 1} of ${icons.length}.`);
  }

  step(direction: 1 | -1): void {
    const next = stepIcon(this.project()?.icons ?? [], this.iconId(), direction);
    if (next) this.select(next);
  }

  toggleDone(): void {
    const iconId = this.iconId();
    if (!iconId) return;
    void this.host.run(async () => {
      const icon = this.host.workspace.project?.icons.find(item => item.id === iconId);
      if (!icon) return;
      await this.host.workspace.applyDrawEdits([doneEdit(iconId, !icon.done)]);
      this.announce(icon.done ? `${icon.name} is no longer marked done.` : `${icon.name} marked done.`);
    });
  }

  /** A starter kit's empty icons, as one undo step; the first of them is opened to draw. */
  addKit(kit: StarterKit): void {
    void this.host.run(async () => {
      const workspace = this.host.workspace;
      const project = workspace.project;
      if (!project) return;
      const plan = kitPlan(project, kit, uuidV7);
      if (!plan.first) { this.announce('The set already has every icon of this kit.'); return; }
      await workspace.applyDrawEdits(plan.edits);
      workspace.currentIconId = plan.first;
      workspace.selection.clear();
      this.announce([`${plan.added} icons added from ${kit.name}.`, plan.skipped ? `${plan.skipped} were already in the set.` : '',
        plan.replaced ? `The empty ${plan.replaced} was replaced.` : ''].filter(Boolean).join(' '));
    });
  }

  renameIcon({ id, name }: { id: string; name: string }): void {
    void this.host.run(async () => {
      await this.host.workspace.renameIcon(name, id);
      this.announce(`Renamed to ${name}.`);
    });
  }

  removeIcon(id: string): void {
    void this.host.run(async () => {
      const workspace = this.host.workspace;
      const name = workspace.project?.icons.find(icon => icon.id === id)?.name;
      if (name === undefined) return;
      await workspace.removeIcon(id);
      this.removed.set({ id, name, revision: workspace.project!.revision });
      this.announcement.set('');
      this.tiles?.focusCurrent();
    });
  }

  undoRemove(): void {
    const removed = this.removed();
    if (!removed) return;
    void this.host.run(async () => {
      await this.host.workspace.undo();
      this.removed.set(null);
      this.host.select(removed.id);
      this.announce(`${removed.name} is back.`);
      this.tiles?.focusCurrent();
    });
  }

  // ----------------------------------------------------------------------------------------------------------- pointers

  onPointerDown(event: PointerEvent): void {
    const surface = this.surface?.nativeElement;
    if (!surface || !this.host.canQueueEdit()) return;
    // No text selection, image drag or focus theft while drawing.
    event.preventDefault();
    const viewBox = this.viewBox();
    const down = this.input.down(event, clientToGrid(surface.getBoundingClientRect(), viewBox));
    if (down === 'cancel') this.clearGesture();
    if (down !== 'start') return;
    // A pen that takes over from a resting palm also drops what the palm was doing.
    this.clearGesture();
    // Capture can fail for a synthetic pointer; the stroke still works while it stays on the canvas.
    try { surface.setPointerCapture(event.pointerId); } catch { /* no active pointer with this id */ }
    this.confirmingClear.set(false);
    const start = this.input.samples[0]!;
    if (this.tool() === 'pen') this.schedulePreview();
    else if (this.tool() === 'eraser') { this.eraseFrom = start; this.erase(); }
    else if (this.tool() === 'move') {
      const picture = this.picture();
      if (picture) this.moveFrom = { x: start.x, y: start.y, settings: picture.settings };
    } else {
      // So Enter, Escape and Delete reach the tool, not the button that chose it.
      surface.focus({ preventScroll: true });
      this.smooth?.instance.down(start, event);
    }
  }

  onPointerMove(event: PointerEvent): void {
    if (!this.input.move(event)) {
      const surface = this.surface?.nativeElement;
      if (surface && this.smooth && this.tool() === 'curve' && event.pointerType === 'mouse' && !this.input.drawing) {
        this.smooth.instance.hover(clientToGrid(surface.getBoundingClientRect(), this.viewBox())(event.clientX, event.clientY));
      }
      return;
    }
    if (this.tool() === 'pen') this.schedulePreview();
    else if (this.tool() === 'eraser') this.erase();
    else if (this.tool() === 'move') this.drag();
    else this.smooth?.instance.drag(this.input.samples);
  }

  onPointerUp(event: PointerEvent): void {
    const samples = this.input.up(event);
    const surface = this.surface?.nativeElement;
    if (surface?.hasPointerCapture(event.pointerId)) surface.releasePointerCapture(event.pointerId);
    if (!samples) return;
    if (this.tool() === 'pen') this.commitStroke(samples);
    else if (this.tool() === 'eraser') { this.erase(samples.at(-1)); this.commitErase(); }
    else if (this.tool() === 'move') { this.drag(samples.at(-1)); this.moveFrom = null; }
    else this.smooth?.instance.up(samples, event);
    this.clearLive();
  }

  onPointerCancel(event: PointerEvent): void {
    if (!this.input.cancel(event.pointerId)) return;
    this.clearGesture();
  }

  private abort(): void { this.input.cancel(); this.clearGesture(); }

  private clearGesture(): void {
    this.clearLive();
    this.smooth?.instance.cancel();
    this.eraseFrom = null;
    this.moveFrom = null;
    this.erasing.clear();
    this.content?.nativeElement.querySelectorAll('[data-erasing]').forEach(element => element.removeAttribute('data-erasing'));
  }

  private schedulePreview(): void {
    this.frame ??= requestAnimationFrame(() => {
      this.frame = null;
      const d = previewPath(this.input.samples);
      this.liveStrokes().forEach(path => path.setAttribute('d', d));
    });
  }

  private clearLive(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.liveStrokes().forEach(path => path.removeAttribute('d'));
  }

  private liveStrokes(): NodeListOf<Element> { return this.element.querySelectorAll('.draw-live-stroke'); }

  /** One finished stroke: fitted against the icon as it is when its turn comes, then inserted with one `node.add`. */
  private commitStroke(samples: SketchSample[]): void {
    const iconId = this.iconId();
    if (!iconId) return;
    const pen = this.pen();
    const symmetry = this.symmetry();
    const id = ++this.sequence;
    let ran = false;
    // The raw stroke stays on screen until its node is there.
    this.pending.update(list => [...list, { id, iconId, d: previewPath(samples) }]);
    void this.host.run(async () => {
      ran = true;
      const project = this.host.workspace.project;
      const icon = project?.icons.find(item => item.id === iconId);
      if (!project || !icon) return;
      const started = performance.now();
      const fitted = fitIconStroke(project, icon, samples, pen);
      performance.measure('iconforge.sketch-fit', { start: started, end: performance.now() });
      if (!fitted) return;
      const [x, y, width, height] = icon.viewBox;
      const centre = { x: x + width / 2, y: y + height / 2 };
      // With symmetry on, the stroke and its mirror images are added together: one transaction, one undo step.
      const nodes = symmetryNodes(fitted.node, symmetry, centre).map(node => ({ id: uuidV7(), ...node }) as SceneNodeV1);
      await this.host.workspace.applyDrawEdits(nodes.map((node, i) => addEdit(iconId, icon.nodes.length + i, node)));
      this.snap = fitted.result.recognized ? { ids: nodes.map(node => node.id), recognised: canonicalJson(nodes),
        freehand: symmetryNodes(fitted.freehand, symmetry, centre).map((node, i) => ({ id: nodes[i]?.id ?? uuidV7(), ...node }) as SceneNodeV1) } : null;
      this.announce([describeStroke(fitted.result), nodes.length > 1 ? `Mirrored: ${nodes.length} shapes.` : ''].filter(Boolean).join(' '));
    }).finally(() => {
      this.pending.update(list => list.filter(item => item.id !== id));
      if (!ran) this.announce('The stroke was not added: the editor was busy.');
    });
  }

  private erase(to?: Point): void {
    const project = this.host.workspace.project;
    const icon = this.host.workspace.icon;
    const next = to ?? this.input.samples.at(-1);
    if (!project || !icon || !next || !this.eraseFrom) return;
    const local = (point: Point): Point => ({ x: point.x + icon.viewBox[0], y: point.y + icon.viewBox[1] });
    for (const id of hitNodes(project, icon.nodes, local(this.eraseFrom), local(next), 0.4 * this.unit())) {
      this.erasing.add(id);
      this.content?.nativeElement.querySelector(`[data-node-id="${id}"]`)?.setAttribute('data-erasing', '');
    }
    this.eraseFrom = next;
  }

  /** Everything touched during one eraser gesture goes in one `node.remove`, so one undo brings it all back. */
  private commitErase(): void {
    const iconId = this.iconId();
    const ids = [...this.erasing];
    this.erasing.clear();
    this.eraseFrom = null;
    if (iconId && ids.length) this.remove(iconId, ids);
  }

  private remove(iconId: string, ids: string[]): void {
    void this.host.run(async () => {
      const icon = this.host.workspace.project?.icons.find(item => item.id === iconId);
      const present = ids.filter(id => icon?.nodes.some(node => node.id === id));
      if (!present.length) return;
      await this.host.workspace.applyDrawEdits([removeEdit(iconId, present)]);
      this.announce(present.length === 1 ? 'Removed 1 shape.' : `Removed ${present.length} shapes.`);
    });
  }

  // ------------------------------------------------------------------------------------------------------------ toolbar

  setTool(tool: Tool): void {
    if (tool === this.tool()) return;
    this.abort();
    this.tool.set(tool);
    this.activateSmooth();
  }

  /** Tells the D4 tools which of them is current, loading their chunk the first time one is chosen. */
  private activateSmooth(): void {
    const tool = this.tool();
    const chosen = SMOOTH.includes(tool) ? tool as SmoothTool : null;
    if (this.smooth) { this.smooth.instance.activate(chosen); return; }
    if (!chosen || this.smoothLoading) return;
    this.smoothLoading = true;
    void import('./draw-smooth-tools.js').then(({ DrawSmoothTools }) => {
      if (this.destroyed || !this.smoothHost || !this.overlay || !this.content) return;
      this.smooth = this.smoothHost.createComponent(DrawSmoothTools);
      this.smooth.instance.open({ host: this.host, overlay: this.overlay.nativeElement, content: this.content.nativeElement,
        iconId: () => this.iconId(), pen: () => this.pen(), symmetry: () => this.symmetry(), announce: text => this.announce(text) });
      this.activateSmooth();
    }).catch(() => this.announce('This tool could not be loaded. Check your connection and try again.'))
      .finally(() => { this.smoothLoading = false; });
  }

  setSymmetry(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as Symmetry;
    if (SYMMETRIES.includes(value)) this.useSymmetry(value);
  }
  cycleSymmetry(): void {
    this.useSymmetry(SYMMETRIES[(SYMMETRIES.indexOf(this.symmetry()) + 1) % SYMMETRIES.length]!);
    this.announce(`Symmetry: ${this.symmetryNames[this.symmetry()]}.`);
  }
  private useSymmetry(value: Symmetry): void { sessionSymmetry = value; this.symmetry.set(value); }

  /** A curve still being clicked out is added before the screen closes or the set is exported. */
  done(): void { this.smooth?.instance.finishDraft(); this.host.close(); }
  export(origin: Event): void { this.smooth?.instance.finishDraft(); this.host.export(origin); }

  /** The editor's own undo and redo, announced once they have happened. */
  history(direction: 'undo' | 'redo'): void {
    void this.host.run(async () => {
      await this.host.workspace[direction]();
      this.announce(direction === 'undo' ? 'Undone.' : 'Redone.');
    });
  }

  /** A control that replaces or removes itself hands the focus on, instead of dropping it to the page. */
  private focusAfterRender(selector: string): void {
    afterNextRender(() => this.element.querySelector<HTMLElement>(selector)?.focus(), { injector: this.injector });
  }

  toggleSheet(): void {
    this.sheetOpen.update(open => !open);
    this.focusAfterRender(this.sheetOpen() ? '.draw-sheet-close button' : '.draw-sheet-toggle button');
  }

  askClear(): void { this.confirmingClear.set(true); this.focusAfterRender('.draw-keep button'); }
  keep(): void { this.confirmingClear.set(false); this.focusAfterRender('.draw-clear button'); }

  clear(): void {
    this.confirmingClear.set(false);
    this.focusAfterRender('.draw-tools button');
    const icon = this.host.workspace.icon;
    if (icon) this.remove(icon.id, erasable(icon.nodes).map(node => node.id));
  }

  undoSnap(): void {
    const snap = this.snap;
    const iconId = this.iconId();
    if (!snap || !iconId) return;
    this.focusAfterRender('.draw-tools button');
    void this.host.run(async () => {
      const icon = this.host.workspace.project?.icons.find(item => item.id === iconId);
      const index = icon?.nodes.findIndex(node => node.id === snap.ids[0]) ?? -1;
      if (!icon || index < 0) return;
      await this.host.workspace.applyDrawEdits(undoSnapEdits(iconId, index, snap.ids, snap.freehand));
      this.snap = null;
      this.announce('Snap undone: your freehand stroke is back.');
    });
  }

  toggleGuides(): void {
    this.showGuides.update(value => !value);
    try { localStorage.setItem(GUIDES_KEY, this.showGuides() ? 'on' : 'off'); } catch { /* storage blocked: for this visit only */ }
  }

  // ------------------------------------------------------------------------------------------------------- pen settings

  private setPen(change: Partial<PenSettings>): void {
    sessionPen = { ...this.pen(), ...change };
    this.pen.set(sessionPen);
    const project = this.host.workspace.project;
    if (project) this.differences.set(styleDifferences(project.designSystem, sessionPen));
  }
  toggleAssist(name: 'straighten' | 'shapes' | 'snapGrid' | 'snapStrokes' | 'snapGuides'): void { this.setPen({ [name]: !this.pen()[name] }); }
  setSmoothing(event: Event): void {
    const value = Number((event.target as HTMLSelectElement).value);
    if (value === 0 || value === 1 || value === 2 || value === 3) this.setPen({ smoothing: value });
  }
  setWidthValue(value: number | null): void {
    if (value === null || !Number.isFinite(value) || value <= 0) return;
    this.setPen({ width: value === this.setWidth() ? null : Math.min(8, Math.round(value * 1000) / 1000) });
  }
  setCapValue(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as LineCap;
    if (this.caps.includes(value)) this.setPen({ cap: value === this.setCap() ? null : value });
  }
  setJoinValue(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as LineJoin;
    if (this.joins.includes(value)) this.setPen({ join: value === this.setJoin() ? null : value });
  }
  useSetStyle(): void { this.setPen({ width: null, cap: null, join: null }); }

  // ------------------------------------------------------------------------------------------------- background picture

  percent(value: number): number { return Math.round(value * 100); }

  private loadPicture(key: string): void {
    this.flushPicture();
    this.key = key;
    this.pictureError.set('');
    this.show(null);
    void this.backgrounds.load(key).then(picture => {
      if (this.destroyed || this.key !== key) return;
      this.show(picture && { file: picture.file, settings: clampSettings(picture.settings, this.viewBox()) });
    });
  }

  private show(picture: BackgroundPicture | null): void {
    if (picture?.file !== this.picture()?.file) {
      if (this.pictureUrl()) URL.revokeObjectURL(this.pictureUrl());
      this.pictureUrl.set(picture ? URL.createObjectURL(new Blob([picture.file.bytes], { type: picture.file.type })) : '');
    }
    this.picture.set(picture);
    this.persisted.set(this.backgrounds.persisted);
    if (!picture && this.tool() === 'move') this.tool.set('pen');
  }

  onPick(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.files?.length) return;
    const file = input.files[0]!;
    input.value = '';
    void this.addPicture(file);
  }
  onDragOver(event: DragEvent): void { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); }
  onDrop(event: DragEvent): void {
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    event.preventDefault();
    void this.addPicture(file);
  }

  private async addPicture(file: File): Promise<void> {
    const key = this.key;
    this.pictureError.set('');
    const read = await readPicture(file);
    if ('error' in read) { this.pictureError.set(read.error); return; }
    if (!key) return;
    const picture = await this.backgrounds.add(key, read.picture);
    if (this.destroyed || this.key !== key) return;
    this.show(picture);
    this.announce('Background picture added.');
  }

  changePicture(change: Partial<PictureSettings>): void {
    const current = this.picture();
    if (!current) return;
    const next = this.backgrounds.update(this.key, clampSettings({ ...current.settings, ...change }, this.viewBox()));
    this.picture.set(next);
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushPicture(), 200);
  }

  private flushPicture(): void {
    if (this.saveTimer === undefined) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    void this.backgrounds.flush(this.key);
  }

  private drag(to?: Point): void {
    const next = to ?? this.input.samples.at(-1);
    if (!this.moveFrom || !next) return;
    const { x, y, settings } = this.moveFrom;
    this.changePicture({ x: settings.x + next.x - x, y: settings.y + next.y - y });
  }

  /** Arrow keys on Move picture move it half a unit (a unit with Shift). */
  nudge(event: Event): void {
    const key = (event as KeyboardEvent).key;
    const settings = this.picture()?.settings ?? defaultPictureSettings();
    const step = ((event as KeyboardEvent).shiftKey ? 1 : 0.5) * this.unit();
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const move = moves[key];
    if (!move) return;
    event.preventDefault();
    this.changePicture({ x: settings.x + move[0], y: settings.y + move[1] });
  }

  removePicture(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    void this.backgrounds.remove(this.key);
    this.show(null);
    this.focusAfterRender('.draw-pick input');
    this.announce('Background picture removed.');
  }

  traceInstead(origin: Event): void {
    const picture = this.picture();
    if (picture) this.host.trace?.(new File([picture.file.bytes], picture.file.name, { type: picture.file.type }), origin);
  }

  private announce(text: string): void {
    clearTimeout(this.announceTimer);
    // Emptied first, so the same sentence is read again for the next stroke.
    this.announcement.set('');
    this.announceTimer = setTimeout(() => this.announcement.set(text), 30);
  }
}

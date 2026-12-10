import { Component, ElementRef, ViewEncapsulation, computed, inject, output, signal } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarCheckbox } from '@star-ng/ui/checkbox';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarDialog, StarDialogHeaderActions } from '@star-ng/ui/dialog';
import { StarField } from '@star-ng/ui/field';
import { StarSlider } from '@star-ng/ui/slider';
import { MAX_BITMAP_FILE_BYTES, describeTraceFailure, type TraceJobOptions } from '@iconforge/trace';
import type { TracedFromV1 } from '@iconforge/project-model';
import { ChoiceStyles } from './choice-styles.js';
import { FocusReturn } from './focus-return.js';
import { IconForgeIcon } from './icons.generated.js';
import { TraceSession, type TraceSuccess } from './trace-image-client.js';

/** What the dialog needs from the editor (the App satisfies it). `addTracedIcon` resolves with an error sentence, or null when the icon was added. */
export interface TraceHost {
  gridSize(): number;
  canEdit(): boolean;
  addTracedIcon(svg: Uint8Array, fileName: string, tracedFrom: TracedFromV1): Promise<string | null>;
}

/** Quiet time after the last option change before a preview trace starts (an earlier one still running is cancelled). */
export const PREVIEW_DEBOUNCE_MS = 250;

const size = (bytes: number): string => bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
const slug = (fileName: string): string => `${fileName.replace(/\.[A-Za-z0-9]+$/, '')}.svg`;

/**
 * "Trace image" (ADR-030, T2): a modal star-dialog, created and loaded only when it is first opened. The picked file is read and
 * decoded in a module worker, which also traces it, so neither the decoder nor the tracer touches the main thread (and neither is in
 * the initial bundle). The preview is the worker's path data bound as an attribute of an SVG element over the source image: no
 * markup is ever built from a string. Add icon hands the traced SVG to the editor, which imports it through the normal import command.
 */
@Component({
  selector: 'iconforge-trace-dialog',
  styleUrl: './trace-dialog.scss',
  encapsulation: ViewEncapsulation.None,
  imports: [StarDialog, StarDialogHeaderActions, StarButton, StarIconTemplate, StarField, StarSlider, StarCheckbox, ChoiceStyles, IconForgeIcon],
  template: `
    <iconforge-choice-styles />
    @for (round of rounds(); track round) {
      <star-dialog class="trace-host" header="Trace image" position="top" [pt]="{ frame: { class: 'trace-dialog' } }" [visible]="isOpen()"
        (visibleChange)="$event || close()">
        <ng-template starDialogHeaderActions>
          <star-button variant="ghost" iconOnly ariaLabel="Close trace image" (pressed)="close()"><ng-template starIcon="icon"><if-icon name="x" /></ng-template></star-button>
        </ng-template>
        @if (!fileName()) {
          <div class="trace-drop" [class.over]="dragging()" (dragover)="onDragOver($event)" (dragleave)="dragging.set(false)" (drop)="onDrop($event)">
            <p>Drop a PNG, JPEG or WebP image here, or choose one.</p>
            <label class="file-pick star-btn star-btn--primary star-btn--md"><if-icon name="upload-simple" />Choose image
              <input type="file" data-autofocus accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" (change)="onPick($event)">
            </label>
            <p class="hint">Works best on a single-colour logo or icon: dark shapes on a light or transparent background. Up to 4096 by 4096 pixels.</p>
          </div>
        } @else {
          <div class="trace-layout">
            <div class="trace-stage">
              <div class="trace-preview" [attr.aria-busy]="busy()">
                @if (show() !== 'traced') { <img class="trace-source" [class.faint]="show() === 'both'" [src]="fileUrl()" alt="Source image"> }
                @if (show() !== 'source' && reply(); as r) {
                  <svg class="trace-result" [attr.viewBox]="'0 0 ' + r.viewBox + ' ' + r.viewBox" role="img" aria-label="Traced result preview">
                    <path fill-rule="evenodd" [attr.d]="r.d" />
                  </svg>
                }
              </div>
              <div role="status" aria-live="polite" class="trace-stats">
                @if (busy()) { <span>Tracing…</span> }
                @else if (reply(); as r) { <span>{{ r.nodeCount }} nodes · {{ sizeText(r.svgBytes) }} · source {{ r.source.width }} × {{ r.source.height }} px</span> }
              </div>
              @if (error(); as message) { <p class="trace-error" role="alert">{{ message }}</p> }
            </div>
            <div class="trace-options">
              <p class="trace-file"><strong>{{ fileName() }}</strong>
                <label class="file-pick star-btn star-btn--secondary star-btn--sm"><if-icon name="upload-simple" />Choose another image
                  <input type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" (change)="onPick($event)">
                </label></p>
              <star-field label="Show" for="trace-show">
                <select id="trace-show" class="star-input star-input--sm" (change)="setShow($event)">
                  <option value="both" [selected]="show() === 'both'">Traced result over the source</option>
                  <option value="traced" [selected]="show() === 'traced'">Traced result only</option>
                  <option value="source" [selected]="show() === 'source'">Source image only</option>
                </select>
              </star-field>
              <star-field label="Threshold" for="trace-threshold-mode" hint="Which grey level separates ink from paper.">
                <select id="trace-threshold-mode" class="star-input star-input--sm" (change)="setThresholdMode($event)">
                  <option value="auto" [selected]="autoThreshold()">Automatic (Otsu)</option>
                  <option value="manual" [selected]="!autoThreshold()">Choose a level</option>
                </select>
              </star-field>
              @if (!autoThreshold()) {
                <star-field label="Threshold level" for="trace-level">
                  <star-slider inputId="trace-level" [min]="0" [max]="255" [step]="1" [value]="level()" showValue (valueChange)="setLevel($event)" />
                </star-field>
              }
              <star-checkbox size="sm" [checked]="invert()" (change)="setInvert()">Invert (trace light shapes on a dark background)</star-checkbox>
              <star-field label="Smoothness" for="trace-smooth" hint="Higher rounds off more corners.">
                <star-slider inputId="trace-smooth" [min]="0" [max]="20" [step]="1" [value]="smoothness()" [format]="tenths" showValue (valueChange)="setSmoothness($event)" />
              </star-field>
              <star-field label="Remove specks" for="trace-specks" hint="Ignore blobs smaller than this many pixels.">
                <star-slider inputId="trace-specks" [min]="0" [max]="100" [step]="1" [value]="specks()" showValue (valueChange)="setSpecks($event)" />
              </star-field>
              <star-field label="Simplify" for="trace-simplify" hint="Higher joins more curves into fewer nodes.">
                <star-slider inputId="trace-simplify" [min]="0" [max]="20" [step]="1" [value]="simplify()" [format]="tenths" showValue (valueChange)="setSimplify($event)" />
              </star-field>
              <star-checkbox size="sm" [checked]="smoothUpscale()" (change)="setSmoothUpscale()">Smooth small images (up to 64 px)</star-checkbox>
              <star-field label="Target grid" for="trace-grid">
                <select id="trace-grid" class="star-input star-input--sm" (change)="setGrid($event)">
                  @for (choice of grids; track choice) { <option [value]="choice" [selected]="grid() === choice">{{ choice }} px</option> }
                </select>
              </star-field>
            </div>
          </div>
        }
        <div starDialogFooter class="star-dialog__footer">
          <star-button variant="primary" (pressed)="add()" [disabled]="!canAdd()"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Add icon</star-button>
          <star-button variant="secondary" (pressed)="close()">Cancel</star-button>
        </div>
      </star-dialog>
    }`,
})
export class TraceDialog {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly closed = output<void>();
  readonly isOpen = signal(false);
  private readonly session = signal(0);
  readonly rounds = computed(() => this.isOpen() ? [this.session()] : []);
  readonly grids = [16, 24, 32] as const;
  readonly tenths = (value: number): string => (value / 10).toFixed(1);

  readonly fileName = signal('');
  readonly fileUrl = signal('');
  readonly dragging = signal(false);
  readonly show = signal<'both' | 'traced' | 'source'>('both');
  readonly autoThreshold = signal(true);
  readonly level = signal(128);
  readonly invert = signal(false);
  readonly smoothness = signal(10);
  readonly specks = signal(2);
  readonly simplify = signal(2);
  readonly smoothUpscale = signal(true);
  readonly grid = signal<16 | 24 | 32>(24);
  readonly reply = signal<TraceSuccess | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly adding = signal(false);

  /** The options the shown preview was traced with: the Add icon button is live only while they equal the controls. */
  private readonly options = computed<TraceJobOptions>(() => ({
    threshold: this.autoThreshold() ? 'otsu' : this.level(), invert: this.invert(), upscale: 'auto', resample: this.smoothUpscale() ? 'smooth' : 'nearest',
    minSpeckleArea: this.specks(), cornerThreshold: this.smoothness() / 10, curveTolerance: this.simplify() / 10, gridSize: this.grid(),
  }));
  readonly canAdd = computed(() => {
    const reply = this.reply();
    return !!reply && !this.busy() && !this.adding() && this.hostRef?.canEdit() === true && JSON.stringify(reply.options) === JSON.stringify(this.options());
  });

  private hostRef: TraceHost | null = null;
  private traceSession: TraceSession | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private loadToken = 0;
  private readonly focusReturn = new FocusReturn();

  sizeText = size;

  open(host: TraceHost, origin?: Event | HTMLElement | null): void {
    const wasOpen = this.isOpen();
    if (!wasOpen) this.focusReturn.capture(origin);
    this.hostRef = host;
    if (wasOpen) return;
    this.reset();
    const preset = host.gridSize();
    this.grid.set(preset === 16 || preset === 32 ? preset : 24);
    this.session.update(round => round + 1);
    this.isOpen.set(true);
  }

  close(): void {
    if (!this.isOpen()) return;
    this.isOpen.set(false);
    this.reset();
    const dialog = this.host.querySelector('dialog');
    if (dialog?.open) dialog.close();
    this.focusReturn.restore();
    this.closed.emit();
  }

  /** Cancel any trace, release the worker and the object URL, and forget the picture. */
  private reset(): void {
    clearTimeout(this.timer);
    this.loadToken++;
    this.traceSession?.dispose();
    this.traceSession = null;
    if (this.fileUrl()) URL.revokeObjectURL(this.fileUrl());
    this.fileUrl.set('');
    this.fileName.set('');
    this.reply.set(null);
    this.busy.set(false);
    this.error.set('');
    this.adding.set(false);
    this.dragging.set(false);
    this.autoThreshold.set(true); this.level.set(128); this.invert.set(false); this.smoothness.set(10);
    this.specks.set(2); this.simplify.set(2); this.smoothUpscale.set(true); this.show.set('both');
    this.pickedFile = null;
  }

  private pickedFile: { name: string; type: string } | null = null;

  onPick(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.files?.length) return;
    const file = input.files[0]!;
    input.value = '';
    void this.load(file);
  }

  onDragOver(event: DragEvent): void { event.preventDefault(); this.dragging.set(true); }
  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) void this.load(file);
  }

  private async load(file: File): Promise<void> {
    const token = ++this.loadToken;
    clearTimeout(this.timer);
    this.traceSession?.dispose();
    this.traceSession = null;
    if (this.fileUrl()) URL.revokeObjectURL(this.fileUrl());
    this.fileUrl.set('');
    this.reply.set(null);
    this.error.set('');
    this.fileName.set(file.name);
    this.pickedFile = { name: file.name, type: file.type };
    if (file.size > MAX_BITMAP_FILE_BYTES) { this.error.set(describeTraceFailure('trace.file-too-large')); return; }
    let buffer: ArrayBuffer;
    try { buffer = await file.arrayBuffer(); }
    catch { this.error.set(describeTraceFailure('trace.decode-failed')); return; }
    if (token !== this.loadToken) return;
    this.fileUrl.set(URL.createObjectURL(new Blob([buffer], { type: file.type })));
    this.traceSession = new TraceSession(buffer, `${file.name}:${file.size}:${file.lastModified}:${token}`);
    this.runTrace();
  }

  /** Start a trace now; an earlier one that is still running is cancelled by the session. */
  private runTrace(): void {
    const session = this.traceSession;
    if (!session) return;
    const options = this.options();
    this.busy.set(true);
    this.error.set('');
    session.trace(options).then(reply => {
      if (session !== this.traceSession) return;
      this.reply.set(reply);
      this.busy.set(false);
    }, (failure: unknown) => {
      if (session !== this.traceSession) return;
      const code = failure instanceof Error ? failure.message : 'trace.worker-failed';
      if (code === 'trace.cancelled') return; // a newer trace took over; it keeps the busy state
      this.busy.set(false);
      this.reply.set(null);
      this.error.set(describeTraceFailure(code));
    });
  }

  /** Debounced preview: each change restarts the quiet period, and starting a trace cancels the one in flight. */
  private schedule(): void {
    if (!this.traceSession) return;
    clearTimeout(this.timer);
    this.busy.set(true);
    this.timer = setTimeout(() => this.runTrace(), PREVIEW_DEBOUNCE_MS);
  }

  setShow(event: Event): void { const value = (event.target as HTMLSelectElement).value; this.show.set(value === 'traced' || value === 'source' ? value : 'both'); }
  setThresholdMode(event: Event): void { this.autoThreshold.set((event.target as HTMLSelectElement).value !== 'manual'); this.schedule(); }
  setLevel(value: number): void { this.level.set(value); this.schedule(); }
  setInvert(): void { this.invert.update(value => !value); this.schedule(); }
  setSmoothness(value: number): void { this.smoothness.set(value); this.schedule(); }
  setSpecks(value: number): void { this.specks.set(value); this.schedule(); }
  setSimplify(value: number): void { this.simplify.set(value); this.schedule(); }
  setSmoothUpscale(): void { this.smoothUpscale.update(value => !value); this.schedule(); }
  setGrid(event: Event): void {
    const value = Number((event.target as HTMLSelectElement).value);
    this.grid.set(value === 16 || value === 32 ? value : 24);
    this.schedule();
  }

  async add(): Promise<void> {
    const reply = this.reply();
    const host = this.hostRef;
    const picked = this.pickedFile;
    if (!reply || !host || !picked || !this.canAdd()) return;
    this.adding.set(true);
    const tracedFrom: TracedFromV1 = {
      fileName: picked.name.slice(0, 255), mimeType: reply.source.mimeType, byteSize: reply.source.byteSize, sha256: reply.source.sha256,
      width: reply.source.width, height: reply.source.height, tracerVersion: reply.tracerVersion,
      options: { threshold: reply.options.threshold, invert: reply.options.invert, upscale: reply.options.upscale, resample: reply.options.resample,
        minSpeckleArea: reply.options.minSpeckleArea, cornerThreshold: reply.options.cornerThreshold, curveTolerance: reply.options.curveTolerance,
        gridSize: reply.options.gridSize },
    };
    const failure = await host.addTracedIcon(new TextEncoder().encode(reply.svg), slug(picked.name), tracedFrom);
    if (!this.isOpen()) return;
    this.adding.set(false);
    if (failure) { this.error.set(failure); return; }
    this.close();
  }
}

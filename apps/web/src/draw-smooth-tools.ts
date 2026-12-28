import { Component, ViewEncapsulation, computed, signal, type OnDestroy } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { strokePathOf, transformPath } from '@iconforge/geometry';
import { canonicalJson, type IconV1, type LineCap, type LineJoin, type PathDataV1, type ProjectV1, type SceneNodeV1 } from '@iconforge/project-model';
import { keylineGuides, resolveSketchOptions, snapPoint, symmetryNodes, type SketchSample, type Symmetry } from '@iconforge/sketch';
import { curvatureNode, curvatureSubpath } from '@iconforge/sketch/tools';
import { addEdit, erasable, hitNodes, removeEdit, shift, sketchOptions, type PenSettings, type Point } from './draw-model.js';
import { MAX_REGION_SHAPES, insidePath, type Region, type RegionChange, type RegionMode, type RegionShape } from './draw-regions.js';
import type { DrawHost } from './draw-screen.js';
import { CurvatureDraft, brushEdits, closedShapes, regionEdits, strokeEdits, stroked, widthChoices, type StrokeChange,
  type StrokedNode } from './draw-smooth-model.js';
import { runOutline, runRegions } from './expert-geometry.js';
import { IconForgeIcon } from './icons.generated.js';
import { uuidV7 } from './workspace.js';

export type SmoothTool = 'curve' | 'smooth' | 'select' | 'builder';

/** What the tools need from the Draw screen, which keeps the canvas, the pointers and the pen. */
export interface ToolContext {
  readonly host: DrawHost;
  /** An empty SVG group above the drawing, in the icon's own units. */
  readonly overlay: SVGGElement;
  /** Where the screen renders the icon. */
  readonly content: SVGGElement;
  iconId(): string | null;
  pen(): PenSettings;
  symmetry(): Symmetry;
  announce(text: string): void;
}

const SVG = 'http://www.w3.org/2000/svg';
const BRUSHES = [1, 1.75, 3] as const;

function pathData(path: PathDataV1): string {
  return path.map(subpath => `M${subpath.start.join(' ')}${subpath.segments.map(segment => segment.k === 'L' ? `L${segment.to.join(' ')}`
    : segment.k === 'Q' ? `Q${segment.c.join(' ')} ${segment.to.join(' ')}` : `C${segment.c1.join(' ')} ${segment.c2.join(' ')} ${segment.to.join(' ')}`).join('')}${
    subpath.closed ? 'Z' : ''}`).join('');
}

/**
 * The smooth drawing tools (ADR-037, D4), a lazy chunk of their own: curvature pen, smooth brush, selecting shapes to change their
 * stroke or outline it, and the shape builder. Every change is one command or one transaction through the editor's queue.
 */
@Component({
  selector: 'iconforge-draw-smooth-tools',
  styleUrl: './draw-smooth-tools.scss',
  encapsulation: ViewEncapsulation.None,
  imports: [StarButton, StarIconTemplate, IconForgeIcon],
  template: `
    @switch (tool()) {
      @case ('curve') {
        <div class="draw-options" role="group" aria-label="Curvature pen" data-draw-smooth>
          <p class="hint draw-wide">Click to place points; the curve passes through them. Alt-click or long-press for a corner. Click the first point to
            close; double-click or Enter to finish; Backspace removes a point; Esc cancels.</p>
          <p class="hint draw-narrow">Tap to place points. Long-press for a corner. Tap the first point to close, or double-tap to finish.</p>
          <star-button variant="primary" [disabled]="points() < 2" [pt]="keys('Enter')" (pressed)="finish(false)"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Finish</star-button>
          <star-button variant="secondary" [disabled]="points() < 3" (pressed)="finish(true)">Close shape</star-button>
          <star-button variant="secondary" [disabled]="!points()" [pt]="keys('Backspace')" (pressed)="removeLast()">Remove last point</star-button>
          <star-button variant="secondary" [disabled]="!points()" [pt]="keys('Escape')" (pressed)="discard()"><ng-template starIcon="icon"><if-icon name="x" /></ng-template>Cancel curve</star-button>
        </div>
      }
      @case ('smooth') {
        <div class="draw-options" role="group" aria-label="Smooth brush" data-draw-smooth>
          <p class="hint">Drag over a drawn line to even it out. Drag again for more.</p>
          <label>Brush size <select class="star-input star-input--sm" aria-label="Brush size" (change)="setBrush($event)">
            @for (name of brushNames; track name) { <option [value]="$index" [selected]="brushSize() === $index">{{ name }}</option> }
          </select></label>
        </div>
      }
      @case ('select') {
        <div class="draw-options" role="group" aria-label="Selected shapes" data-draw-smooth>
          <span class="draw-count">{{ selected().length }} selected</span>
          <star-button variant="secondary" (pressed)="selectNext()">Next shape</star-button>
          <star-button variant="secondary" [disabled]="!selected().length" (pressed)="clearSelection()">Clear selection</star-button>
          @if (stroke(); as current) {
            <label>Stroke width <select class="star-input star-input--sm" aria-label="Stroke width" [disabled]="!canEdit()" (change)="setWidth($event)">
              @for (width of current.widths; track width) { <option [value]="width" [selected]="width === current.width">{{ width }}{{ width === current.setWidth ? ' (set)' : '' }}</option> }
            </select></label>
            <label>Stroke ends <select class="star-input star-input--sm" aria-label="Stroke ends" [disabled]="!canEdit()" (change)="setCap($event)">
              @for (cap of caps; track cap) { <option [value]="cap" [selected]="cap === current.cap">{{ cap }}</option> }
            </select></label>
            <label>Stroke corners <select class="star-input star-input--sm" aria-label="Stroke corners" [disabled]="!canEdit()" (change)="setJoin($event)">
              @for (join of joins; track join) { <option [value]="join" [selected]="join === current.join">{{ join }}</option> }
            </select></label>
            @if (current.differs) { <star-button variant="secondary" [disabled]="!canEdit()" (pressed)="changeStroke('set')">Match set style</star-button> }
            <star-button class="draw-outline" variant="secondary" [disabled]="!canEdit()" (pressed)="outlineStroke()">Outline stroke</star-button>
          }
          <star-button class="draw-delete" variant="secondary" [disabled]="!canEdit() || !selected().length" [pt]="keys('Delete')" (pressed)="deleteSelected()"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template>Delete shapes</star-button>
          @if (!selected().length) { <p class="hint">Tap shapes to select them.</p> }
        </div>
      }
      @case ('builder') {
        <div class="draw-options" role="group" aria-label="Shape builder" data-draw-smooth [attr.data-regions]="regionCount()">
          <star-button [variant]="mode() === 'merge' ? 'primary' : 'secondary'" [pt]="pressed(mode() === 'merge')" (pressed)="mode.set('merge')">Merge regions</star-button>
          <star-button [variant]="mode() === 'remove' ? 'primary' : 'secondary'" [pt]="pressed(mode() === 'remove')" (pressed)="mode.set('remove')">Remove regions</star-button>
          <star-button variant="secondary" [disabled]="!canEdit() || regionCount() < 2" (pressed)="mergeAll()">Merge all</star-button>
          @if (note()) { <p class="hint">{{ note() }}</p> } @else {
            <p class="hint draw-wide">Drag across the regions of overlapping closed shapes. Alt-drag removes them.</p>
            <p class="hint draw-narrow">Drag across the regions of overlapping closed shapes.</p>
          }
        </div>
      }
    }`,
})
export class DrawSmoothTools implements OnDestroy {
  readonly brushNames = ['Small', 'Medium', 'Large'] as const;
  readonly caps: readonly LineCap[] = ['butt', 'round', 'square'];
  readonly joins: readonly LineJoin[] = ['round', 'miter', 'bevel'];

  readonly tool = signal<SmoothTool | null>(null);
  readonly points = signal(0);
  readonly brushSize = signal(1);
  readonly mode = signal<RegionMode>('merge');
  readonly selected = signal<readonly string[]>([]);
  readonly stroke = signal<{ width: number; cap: LineCap; join: LineJoin; widths: number[]; setWidth: number; differs: boolean } | null>(null);
  readonly regionCount = signal(0);
  readonly note = signal('');
  readonly canEdit = computed(() => this.context?.host.canQueueEdit() ?? false);

  private context!: ToolContext;
  private readonly draft = new CurvatureDraft();
  /** The icon the curve being clicked out belongs to. */
  private draftIcon: string | null = null;
  private press: { at: number; alt: boolean; from: Point } | null = null;
  private trail: Point[] = [];
  private shownIcon: string | null = null;
  private regions: { key: string; shapes: RegionShape[]; list: Promise<Region[]>; done: Region[] } | null = null;

  open(context: ToolContext): void { this.context = context; }

  ngOnDestroy(): void {
    this.finishDraft();
    this.context.overlay.replaceChildren();
    this.mark(false);
  }

  /** Makes `tool` the current one; null when the screen goes back to the pen, the eraser or the picture. */
  activate(tool: SmoothTool | null): void {
    if (tool === this.tool()) return;
    this.finishDraft();
    this.cancel();
    this.tool.set(tool);
    // The selection is for the Select tool and narrows the shape builder; other tools start without it.
    if (tool !== 'select' && tool !== 'builder') this.selected.set([]);
    this.refresh();
  }

  /** After every command, undo and redo, and when another icon is shown. */
  refresh(): void {
    const iconId = this.context.iconId();
    if (iconId !== this.shownIcon) {
      this.finishDraft();
      this.shownIcon = iconId;
      this.selected.set([]);
      this.regions = null;
    }
    const icon = this.icon();
    this.selected.update(ids => ids.filter(id => icon?.nodes.some(node => node.id === id)));
    this.updateStroke();
    this.mark(this.tool() === 'select' || this.tool() === 'builder');
    if (this.tool() === 'builder') this.findRegions();
    this.paint();
  }

  // ------------------------------------------------------------------------------------------------------------ pointers

  down(point: Point, event: PointerEvent): void {
    this.press = { at: event.timeStamp, alt: event.altKey, from: point };
    this.trail = [point];
    this.paint();
  }

  drag(samples: readonly SketchSample[]): void {
    this.trail = samples.map(sample => ({ x: sample.x, y: sample.y }));
    this.paint();
  }

  /** The mouse moving with no button down: the curvature pen shows where the next point would take the curve. */
  hover(point: Point): void {
    if (this.tool() !== 'curve' || !this.draft.points.length || this.press) return;
    this.trail = [point];
    this.paint();
  }

  up(samples: readonly SketchSample[], event: PointerEvent): void {
    const press = this.press;
    const iconId = this.context.iconId();
    this.press = null;
    if (!press || !iconId) return;
    this.drag(samples);
    const last = this.trail.at(-1) ?? press.from;
    const moved = this.trail.some(p => this.distance(p, press.from) > 0.35 * this.unit());
    const tool = this.tool();
    if (tool === 'curve') this.tapCurve(iconId, this.snapped(last), press, event.timeStamp, moved);
    else if (tool === 'smooth') this.smooth(iconId, this.trail);
    else if (tool === 'select') this.pick(last);
    else if (tool === 'builder') this.build(iconId, this.trail, press.alt || event.altKey ? 'remove' : this.mode());
    this.trail = [];
    this.paint();
  }

  cancel(): void {
    this.press = null;
    this.trail = [];
    if (this.context) this.paint();
  }

  /** Keys of the current tool. True when it used the key. */
  key(event: KeyboardEvent): boolean {
    const tool = this.tool();
    // Enter on a button presses that button.
    if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) return false;
    if (tool === 'curve' && this.draft.points.length) {
      if (event.key === 'Enter') this.finish(false);
      else if (event.key === 'Escape') this.discard();
      else if (event.key === 'Backspace') this.removeLast();
      else return false;
      return true;
    }
    if (tool === 'select' && this.selected().length) {
      if (event.key === 'Escape') this.clearSelection();
      else if (event.key === 'Delete' || event.key === 'Backspace') this.deleteSelected();
      else return false;
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------------------------------------------- curvature pen

  private tapCurve(iconId: string, point: Point, press: { at: number; alt: boolean }, upAt: number, moved: boolean): void {
    this.draftIcon = iconId;
    const result = this.draft.tap({ point, downAt: press.at, upAt, alt: press.alt, moved }, 0.6 * this.unit());
    this.points.set(this.draft.points.length);
    if (result === 'finish') this.finish(false);
    else if (result === 'close') this.finish(true);
    else if (result === 'toggled') this.context.announce('Corner changed.');
    else this.context.announce(`${result === 'corner' ? 'Corner point' : 'Point'} ${this.draft.points.length} placed.`);
  }

  finish(closed: boolean): void {
    const iconId = this.draftIcon;
    const points = this.draft.points;
    if (!iconId || points.length < 2) { if (points.length) this.discard(); return; }
    const pen = this.context.pen();
    const symmetry = this.context.symmetry();
    this.reset();
    this.run(iconId, async (project, icon) => {
      const [x, y, width, height] = icon.viewBox;
      const node = curvatureNode(points, closed, sketchOptions(project.designSystem, icon.viewBox, icon.nodes, pen));
      if (!node) return;
      const added = symmetryNodes(node, symmetry, { x: width / 2, y: height / 2 })
        .map(next => ({ id: uuidV7(), ...shift(next, x, y) }) as SceneNodeV1);
      await this.context.host.workspace.applyDrawEdits(added.map((next, i) => addEdit(iconId, icon.nodes.length + i, next)));
      this.context.announce(added.length > 1 ? `${added.length} curves added.` : closed ? 'Closed curve added.' : 'Curve added.');
    });
  }

  /** A curve in progress is kept, not lost, when the tool, the icon or the screen changes. */
  finishDraft(): void { if (this.draft.points.length) this.finish(false); }

  removeLast(): void {
    this.draft.removeLast();
    this.points.set(this.draft.points.length);
    this.context.announce(`Point removed. ${this.draft.points.length} left.`);
    this.paint();
  }

  discard(): void {
    this.reset();
    this.context.announce('Curve cancelled.');
  }

  private reset(): void {
    this.draft.points = [];
    this.points.set(0);
    this.trail = [];
    this.paint();
  }

  /** A clicked point on the grid, or on the end of a stroke it is near (the pen's own snapping settings). */
  private snapped(point: Point): Point {
    const icon = this.icon();
    const project = this.context.host.workspace.project;
    if (!icon || !project) return point;
    const options = resolveSketchOptions(sketchOptions(project.designSystem, icon.viewBox, icon.nodes, this.context.pen()));
    const guides = keylineGuides(options.style.grid, options.style.safeArea, options.style.cornerRadius);
    return snapPoint(point, 'start', { ...options, snap: { ...options.snap, guides: { ...options.snap.guides, enabled: false } } }, guides).point;
  }

  // -------------------------------------------------------------------------------------------------------- smooth brush

  setBrush(event: Event): void { this.brushSize.set(Number((event.target as HTMLSelectElement).value) || 0); }

  private radius(): number { return BRUSHES[this.brushSize()]! * this.unit(); }

  private smooth(iconId: string, trail: readonly Point[]): void {
    const radius = this.radius();
    this.run(iconId, async (_project, icon) => {
      const edits = brushEdits(iconId, icon.nodes, trail.map(point => this.toIcon(point, icon)), radius);
      if (!edits.length) { this.context.announce('Nothing to smooth there. The brush works on freehand and curved lines.'); return; }
      await this.context.host.workspace.applyDrawEdits(edits);
      this.context.announce('Smoothed.');
    });
  }

  // ----------------------------------------------------------------------------------------------------------- selection

  private pick(point: Point): void {
    const icon = this.icon();
    const project = this.context.host.workspace.project;
    if (!icon || !project) return;
    const at = this.toIcon(point, icon);
    let id = hitNodes(project, icon.nodes, at, at, 0.5 * this.unit()).at(-1);
    // A tap inside an outlined closed shape picks it too.
    id ??= closedShapes(icon.nodes).filter(shape => insidePath(at, shape.path)).at(-1)?.id;
    if (!id) { this.clearSelection(); return; }
    this.select(this.selected().includes(id) ? this.selected().filter(other => other !== id) : [...this.selected(), id]);
  }

  private select(ids: readonly string[]): void {
    this.selected.set(ids);
    this.updateStroke();
    this.mark(true);
    this.paint();
    this.context.announce(ids.length === 1 ? '1 shape selected.' : `${ids.length} shapes selected.`);
  }

  selectNext(): void {
    const nodes = erasable(this.icon()?.nodes ?? []).filter(node => node.visible);
    if (!nodes.length) return;
    const current = nodes.findIndex(node => node.id === this.selected().at(-1));
    this.select([nodes[(current + 1) % nodes.length]!.id]);
  }

  clearSelection(): void { this.select([]); }

  deleteSelected(): void {
    const iconId = this.context.iconId();
    const ids = [...this.selected()];
    if (!iconId || !ids.length) return;
    this.run(iconId, async (_project, icon) => {
      const present = erasable(icon.nodes).filter(node => ids.includes(node.id)).map(node => node.id);
      if (!present.length) return;
      await this.context.host.workspace.applyDrawEdits([removeEdit(iconId, present)]);
      this.context.announce(present.length === 1 ? 'Removed 1 shape.' : `Removed ${present.length} shapes.`);
    });
  }

  private updateStroke(): void {
    const project = this.context.host.workspace.project;
    const node = this.icon()?.nodes.find(item => this.selected().includes(item.id) && stroked(item)) as StrokedNode | undefined;
    if (!node || !project) { this.stroke.set(null); return; }
    const set = project.designSystem.stroke;
    const { width, cap, join } = node.stroke!;
    const widths = [...new Set([...widthChoices(project.designSystem), width])].sort((a, b) => a - b);
    this.stroke.set({ width, cap, join, widths, setWidth: set.width, differs: width !== set.width || cap !== set.cap || join !== set.join });
  }

  setWidth(event: Event): void { this.changeStroke({ width: Number((event.target as HTMLSelectElement).value) }); }
  setCap(event: Event): void { this.changeStroke({ cap: (event.target as HTMLSelectElement).value as LineCap }); }
  setJoin(event: Event): void { this.changeStroke({ join: (event.target as HTMLSelectElement).value as LineJoin }); }

  changeStroke(change: StrokeChange): void {
    const iconId = this.context.iconId();
    const ids = new Set(this.selected());
    if (!iconId) return;
    this.run(iconId, async (project, icon) => {
      const edits = strokeEdits(iconId, icon.nodes, ids, change, project.designSystem);
      if (!edits.length) return;
      await this.context.host.workspace.applyDrawEdits(edits);
      this.context.announce(change === 'set' ? 'Stroke matches the set style.' : 'Stroke changed.');
    });
  }

  outlineStroke(): void {
    const iconId = this.context.iconId();
    const ids = [...this.selected()];
    if (!iconId) return;
    this.run(iconId, async (_project, icon) => {
      const layers = icon.nodes.filter(node => ids.includes(node.id) && !node.locked && stroked(node) && strokePathOf(node) !== null) as StrokedNode[];
      if (!layers.length) { this.context.announce('Select a shape with a stroke first.'); return; }
      if (layers.some(node => node.stroke!.dash?.length)) { this.context.announce('Dashed strokes cannot be outlined.'); return; }
      const outcome = await runOutline(layers.map(node => {
        const { paint: _paint, ...stroke } = node.stroke!;
        return { path: strokePathOf(node)!, stroke };
      }));
      if (outcome.paths.some(path => !path)) { this.context.announce('The stroke could not be outlined, so nothing changed.'); return; }
      const resultIds = layers.map(() => uuidV7());
      await this.context.host.workspace.applyDrawEdits([{ type: 'node.outlineStroke',
        payload: { iconId, nodeIds: layers.map(node => node.id), resultIds, results: outcome.paths as PathDataV1[] } }]);
      this.selected.set(resultIds);
      this.refresh();
      this.context.announce(layers.length === 1 ? 'Stroke outlined: it is now a filled shape.' : `${layers.length} strokes outlined.`);
    });
  }

  /** The selected layers are coloured on the canvas (draw-smooth-tools.scss); `paint` adds a dashed line, so colour is not the only cue. */
  private mark(on: boolean): void {
    this.context.content.querySelectorAll('[data-selected]').forEach(element => element.removeAttribute('data-selected'));
    if (on) for (const id of this.selected()) this.context.content.querySelector(`[data-node-id="${id}"]`)?.setAttribute('data-selected', '');
  }

  // ------------------------------------------------------------------------------------------------------- shape builder

  private shapesFor(icon: IconV1): RegionShape[] {
    const all = closedShapes(icon.nodes);
    const picked = all.filter(shape => this.selected().includes(shape.id));
    return picked.length ? picked : all;
  }

  private findRegions(): void {
    const icon = this.icon();
    const shapes = icon ? this.shapesFor(icon) : [];
    const key = canonicalJson(shapes);
    if (this.regions?.key === key) return;
    this.regions = null;
    this.regionCount.set(0);
    this.note.set(shapes.length === 0 ? 'Draw closed shapes that overlap, then drag across them.'
      : shapes.length > MAX_REGION_SHAPES ? `Select up to ${MAX_REGION_SHAPES} shapes with the Select tool first.` : '');
    if (!shapes.length || shapes.length > MAX_REGION_SHAPES) return;
    const list = runRegions<Region[]>({ shapes });
    const regions = this.regions = { key, shapes, list, done: [] as Region[] };
    void list.then(done => {
      if (this.regions !== regions) return;
      regions.done = done;
      this.regionCount.set(done.length);
      this.paint();
    }).catch(() => { if (this.regions === regions) this.note.set('These shapes could not be divided into regions.'); });
  }

  /** The regions a drag passes over, sampled along it. */
  private touched(regions: readonly Region[], trail: readonly Point[], icon: IconV1): number[] {
    const hit = new Set<number>();
    trail.forEach((point, i) => {
      const next = trail[i + 1] ?? point;
      const steps = Math.max(1, Math.ceil(this.distance(point, next) / (0.2 * this.unit())));
      for (let step = 0; step < steps; step++) {
        const at = this.toIcon({ x: point.x + (next.x - point.x) * step / steps, y: point.y + (next.y - point.y) * step / steps }, icon);
        const index = regions.findIndex((region, j) => !hit.has(j) && insidePath(at, region.path));
        if (index >= 0) hit.add(index);
      }
    });
    return [...hit].sort((a, b) => a - b);
  }

  private build(iconId: string, trail: Point[], mode: RegionMode, everything = false): void {
    const regions = this.regions;
    if (!regions) return;
    this.run(iconId, async (_project, icon) => {
      if (canonicalJson(this.shapesFor(icon)) !== regions.key) return;
      const list = await regions.list;
      const touched = everything ? list.map((_, i) => i) : this.touched(list, trail, icon);
      if (!touched.length) { this.context.announce('No region there.'); return; }
      const change = await runRegions<RegionChange | null>({ shapes: regions.shapes, gesture: { regions: list, touched, mode } });
      const edits = change ? regionEdits(iconId, icon.nodes, change, uuidV7) : [];
      if (!edits.length) { this.context.announce('Nothing to change: drag across two or more regions.'); return; }
      this.selected.set([]);
      await this.context.host.workspace.applyDrawEdits(edits);
      const count = touched.length === 1 ? '1 region' : `${touched.length} regions`;
      this.context.announce(mode === 'merge' ? `Merged ${count}.` : `Removed ${count}.`);
    });
  }

  mergeAll(): void {
    const iconId = this.context.iconId();
    if (iconId) this.build(iconId, [], 'merge', true);
  }

  // -------------------------------------------------------------------------------------------------------------- shared

  keys(name: string): { nativeButton: { attrs: Record<string, string> } } { return { nativeButton: { attrs: { 'aria-keyshortcuts': name } } }; }
  pressed(on: boolean): { nativeButton: { attrs: Record<string, string> } } { return { nativeButton: { attrs: { 'aria-pressed': on ? 'true' : 'false' } } }; }

  private icon(): IconV1 | undefined {
    const iconId = this.context.iconId();
    return this.context.host.workspace.project?.icons.find(icon => icon.id === iconId);
  }

  private unit(): number {
    const box = this.icon()?.viewBox;
    return box ? Math.min(box[2], box[3]) / 24 : 1;
  }

  private distance(a: Point, b: Point): number { return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)); }
  private toIcon(point: Point, icon: IconV1): Point { return { x: point.x + icon.viewBox[0], y: point.y + icon.viewBox[1] }; }

  private run(iconId: string, action: (project: ProjectV1, icon: IconV1) => Promise<void>): void {
    void this.context.host.run(async () => {
      const project = this.context.host.workspace.project;
      const icon = project?.icons.find(item => item.id === iconId);
      if (project && icon) await action(project, icon);
    });
  }

  // ------------------------------------------------------------------------------------------------------------- overlay

  private shape(name: string, attributes: Record<string, string | number>): SVGElement {
    const element = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    return element;
  }

  /** The tool's feedback over the drawing: the curve being placed, the brush, or the regions. */
  private paint(): void {
    const overlay = this.context.overlay;
    const icon = this.icon();
    const tool = this.tool();
    if (!icon || !tool) { overlay.replaceChildren(); return; }
    const unit = this.unit();
    const [x, y, width, height] = icon.viewBox;
    const out: SVGElement[] = [];
    if (tool === 'select') {
      for (const node of icon.nodes.filter(item => this.selected().includes(item.id))) {
        const path = strokePathOf(node);
        if (!path) continue;
        const d = pathData(node.transform ? transformPath(path, node.transform) : path);
        out.push(this.shape('path', { class: 'draw-selected-halo', d, 'stroke-width': 0.3 * unit }),
          this.shape('path', { class: 'draw-selected', d, 'stroke-width': 0.14 * unit }));
      }
    } else if (tool === 'curve') {
      const next = this.trail.at(-1);
      const points = next && this.draft.points.length ? [...this.draft.points, this.snapped(next)] : this.draft.points;
      const subpath = curvatureSubpath(points, false);
      if (subpath) {
        const node = { type: 'path' as const, visible: true, locked: false, path: [subpath], fillRule: 'nonzero' as const };
        for (const copy of symmetryNodes(node, this.context.symmetry(), { x: width / 2, y: height / 2 })) {
          if (copy.type === 'path') out.push(this.shape('path', { class: 'draw-curve', d: pathData(copy.path), transform: `translate(${x} ${y})`, 'stroke-width': 0.12 * unit }));
        }
      }
      this.draft.points.forEach((point, i) => {
        const r = (i === 0 ? 0.38 : 0.26) * unit;
        out.push(point.corner ? this.shape('rect', { class: 'draw-point', x: x + point.x - r, y: y + point.y - r, width: 2 * r, height: 2 * r, 'stroke-width': 0.08 * unit })
          : this.shape('circle', { class: 'draw-point', cx: x + point.x, cy: y + point.y, r, 'stroke-width': 0.08 * unit }));
      });
    } else if (tool === 'smooth' && this.trail.length) {
      const last = this.trail.at(-1)!;
      out.push(this.shape('path', { class: 'draw-brush-trail', transform: `translate(${x} ${y})`, 'stroke-width': 2 * this.radius(),
        d: `M${this.trail.map(point => `${point.x} ${point.y}`).join('L')}l0 0` }),
        this.shape('circle', { class: 'draw-brush', cx: x + last.x, cy: y + last.y, r: this.radius(), 'stroke-width': 0.08 * unit }));
    } else if (tool === 'builder' && this.regions) {
      const touched = this.press ? this.touched(this.regions.done, this.trail, icon) : [];
      this.regions.done.forEach((region, i) => out.push(this.shape('path', { class: 'draw-region', d: pathData(region.path), 'fill-rule': 'evenodd',
        'stroke-width': 0.08 * unit, ...(touched.includes(i) ? { 'data-touched': '' } : {}) })));
    }
    overlay.replaceChildren(...out);
  }
}

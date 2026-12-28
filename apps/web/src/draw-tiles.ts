import { Component, ElementRef, Injector, ViewEncapsulation, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild,
  type OnDestroy } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import type { ProjectV1 } from '@iconforge/project-model';
import { IconMenu } from './icon-menu.js';
import { STARTER_KITS, TILE_GAP, TILE_WIDTH, iconImage, imageKey, revealTile, stripWindow, type StarterKit } from './draw-tiles-model.js';
import { LazyIcon } from './icons-lazy.generated.js';
import { IconForgeIcon } from './icons.generated.js';
import { IfTooltip } from './tooltip.js';

interface Tile { id: string; name: string; label: string; done: boolean; src: string }

/**
 * The set as tiles under the Draw canvas (ADR-037, D3): one button per icon with its picture, name and done mark, Previous and Next,
 * Mark done and the starter kits. Only the tiles near the scroll position are in the DOM. It changes nothing itself: the Draw screen
 * turns each output into a command or a change of the current icon.
 */
@Component({
  selector: 'iconforge-draw-tiles',
  imports: [StarButton, StarIconTemplate, IconForgeIcon, LazyIcon, IfTooltip, IconMenu],
  encapsulation: ViewEncapsulation.None,
  template: `
    <div #strip class="draw-strip" role="toolbar" aria-label="Icons in this set" [style.gap.px]="gap" (scroll)="measure()" (keydown)="onStripKey($event)">
      @if (view().padStart) { <span class="draw-strip-space" [style.width.px]="view().padStart - gap"></span> }
      @for (tile of view().tiles; track tile.id) {
        <div class="draw-tile-cell" [style.width.px]="tileWidth">
          <button type="button" class="draw-tile" [class.done]="tile.done" [attr.data-icon-id]="tile.id"
            [attr.aria-current]="tile.id === currentId() ? 'true' : null" [attr.aria-label]="tile.label" [tabindex]="tile.id === view().tabStop ? 0 : -1"
            (click)="choose.emit(tile.id)" (contextmenu)="openMenu(tile, $event)">
            <img [src]="tile.src" alt="" width="40" height="40" draggable="false">
            <span class="draw-tile-name" aria-hidden="true">{{ tile.name }}</span>
            @if (tile.done) { <span class="draw-tile-done" aria-hidden="true"><if-icon name="check" /></span> }
          </button>
          <button type="button" class="draw-tile-more" [attr.data-menu-for]="tile.id" [attr.aria-label]="'Options for ' + tile.name" aria-haspopup="dialog"
            [tabindex]="tile.id === view().tabStop ? 0 : -1" [disabled]="!canEdit()" (click)="openMenu(tile, $event)"><if-lazy-icon name="dots-three" /></button>
        </div>
      }
      @if (view().padEnd) { <span class="draw-strip-space" [style.width.px]="view().padEnd - gap"></span> }
    </div>
    <div class="draw-tile-actions">
      <star-button variant="secondary" iconOnly ariaLabel="Previous icon" ifTooltip="Previous icon" ifTooltipKeys="[" [pt]="previousKeys"
        [disabled]="view().count < 2" (pressed)="step.emit(-1)"><ng-template starIcon="icon"><if-lazy-icon name="caret-left" /></ng-template></star-button>
      <star-button variant="secondary" iconOnly ariaLabel="Next icon" ifTooltip="Next icon" ifTooltipKeys="]" [pt]="nextKeys"
        [disabled]="view().count < 2" (pressed)="step.emit(1)"><ng-template starIcon="icon"><if-lazy-icon name="caret-right" /></ng-template></star-button>
      <star-button class="draw-mark-done" [variant]="view().currentDone ? 'primary' : 'secondary'"
        [pt]="{ nativeButton: { attrs: { 'aria-pressed': view().currentDone ? 'true' : 'false' } } }" [disabled]="!canEdit()"
        (pressed)="toggleDone.emit()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Mark done</star-button>
      <star-button class="draw-kit-open" variant="secondary" [pt]="{ nativeButton: { attrs: { 'aria-haspopup': 'dialog' } } }" [disabled]="!canEdit()"
        (pressed)="openKits()"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Start from a kit</star-button>
      <span class="draw-done-count">{{ view().done }} of {{ view().count }} done</span>
    </div>
    <iconforge-icon-menu [icons]="project()?.icons ?? []" [removable]="view().count > 1" (renamed)="rename.emit($event)" (removed)="remove.emit($event)" />
    <dialog #kitDialog class="draw-kits" aria-labelledby="draw-kits-title" (close)="focusKitButton()">
      <h3 id="draw-kits-title">Start from a kit</h3>
      <p>A kit adds named, empty icons to draw. Names you already have are left alone, and one Undo removes the whole kit.</p>
      <ul>
        @for (kit of kits; track kit.id) {
          <li>
            <star-button variant="secondary" [pt]="{ nativeButton: { attrs: { 'aria-describedby': 'draw-kit-' + kit.id } } }" (pressed)="pick(kit)">{{ kit.name }} ({{ kit.names.length }} icons)</star-button>
            <p class="hint" id="draw-kit-{{ kit.id }}">{{ kit.names.join(', ') }}</p>
          </li>
        }
      </ul>
      <star-button class="draw-kits-cancel" variant="secondary" (pressed)="kitDialog.close()">Cancel</star-button>
    </dialog>`,
})
export class DrawTiles implements OnDestroy {
  readonly project = input<ProjectV1 | null>(null);
  readonly currentId = input<string | null>(null);
  readonly canEdit = input(false);
  readonly choose = output<string>();
  readonly step = output<1 | -1>();
  readonly toggleDone = output<void>();
  readonly kit = output<StarterKit>();
  readonly rename = output<{ id: string; name: string }>();
  readonly remove = output<string>();
  private readonly menu = viewChild.required(IconMenu);

  readonly kits = STARTER_KITS;
  readonly gap = TILE_GAP;
  readonly tileWidth = TILE_WIDTH;
  readonly previousKeys = { nativeButton: { attrs: { 'aria-keyshortcuts': '[' } } };
  readonly nextKeys = { nativeButton: { attrs: { 'aria-keyshortcuts': ']' } } };

  private readonly strip = viewChild.required<ElementRef<HTMLElement>>('strip');
  private readonly kitDialog = viewChild.required<ElementRef<HTMLDialogElement>>('kitDialog');
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly scrolled = signal({ left: 0, width: 800 });
  private readonly pictures = new Map<string, { key: string; src: string }>();
  private readonly resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.measure());
  private shown = '';

  readonly view = computed(() => {
    const project = this.project();
    const icons = project?.icons ?? [];
    const { left, width } = this.scrolled();
    const window = stripWindow(icons.length, left, width);
    const tiles = icons.slice(window.start, window.end).map((icon, offset): Tile => {
      const key = imageKey(project!, icon);
      let picture = this.pictures.get(icon.id);
      if (picture?.key !== key) this.pictures.set(icon.id, picture = { key, src: iconImage(document, project!, icon, 'light') });
      return { id: icon.id, name: icon.name, done: icon.done === true, src: picture.src,
        label: `${icon.name}, ${window.start + offset + 1} of ${icons.length}${icon.done ? ', done' : ''}` };
    });
    const current = icons.find(icon => icon.id === this.currentId());
    // One tile is in the tab order: the current one, or the first rendered when it has been scrolled out of the window.
    const tabStop = tiles.some(tile => tile.id === current?.id) ? current!.id : tiles[0]?.id ?? '';
    return { ...window, tiles, tabStop, count: icons.length, done: icons.filter(icon => icon.done).length, currentDone: current?.done === true };
  });

  constructor() {
    afterNextRender(() => { this.resize?.observe(this.strip().nativeElement); this.measure(); });
    // The current tile is brought into view when the current icon (or its place in the set) changes, never while the user scrolls.
    effect(() => {
      const index = this.project()?.icons.findIndex(icon => icon.id === this.currentId()) ?? -1;
      const id = `${this.currentId()}:${index}`;
      if (index < 0 || id === this.shown) return;
      this.shown = id;
      untracked(() => afterNextRender(() => this.reveal(index), { injector: this.injector }));
    });
  }

  ngOnDestroy(): void { this.resize?.disconnect(); }

  measure(): void {
    const { scrollLeft: left, clientWidth: width } = this.strip().nativeElement;
    const last = this.scrolled();
    if (width && (left !== last.left || width !== last.width)) this.scrolled.set({ left, width });
  }

  private reveal(index: number): void {
    const strip = this.strip().nativeElement;
    strip.scrollLeft = revealTile(index, strip.scrollLeft, strip.clientWidth);
    this.measure();
  }

  openMenu(tile: { id: string; name: string }, event: Event, edit = false): void {
    event.preventDefault();
    if (this.canEdit()) this.menu().open(tile, event, edit);
  }

  /** Puts the focus on the current tile, once it has rendered (after a delete, whose tile had it). */
  focusCurrent(): void {
    afterNextRender(() => this.tile(this.currentId() ?? '')?.focus(), { injector: this.injector });
  }

  /** Arrow keys, Home and End move between tiles (a toolbar); Enter or Space opens one, Delete removes it and F2 renames it. */
  onStripKey(event: KeyboardEvent): void {
    const icons = this.project()?.icons ?? [];
    const id = (event.target as HTMLElement).getAttribute('data-icon-id');
    const at = icons.findIndex(icon => icon.id === id);
    if (at < 0 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'F2') { this.openMenu(icons[at]!, event, true); return; }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (this.canEdit() && icons.length > 1) this.remove.emit(icons[at]!.id);
      return;
    }
    const to = event.key === 'ArrowLeft' ? at - 1 : event.key === 'ArrowRight' ? at + 1 : event.key === 'Home' ? 0
      : event.key === 'End' ? icons.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    const next = icons[Math.min(icons.length - 1, Math.max(0, to))]!;
    const index = icons.indexOf(next);
    this.reveal(index);
    const rendered = this.tile(next.id);
    // A tile outside the window (Home or End in a large set) exists only after the strip has scrolled and rendered again.
    if (rendered) rendered.focus();
    else afterNextRender(() => this.tile(next.id)?.focus(), { injector: this.injector });
  }

  private tile(id: string): HTMLElement | null { return this.element.querySelector<HTMLElement>(`[data-icon-id="${id}"]`); }

  openKits(): void { this.kitDialog().nativeElement.showModal(); }
  pick(kit: StarterKit): void {
    this.kitDialog().nativeElement.close();
    this.kit.emit(kit);
  }
  focusKitButton(): void { this.element.querySelector<HTMLElement>('.draw-kit-open button')?.focus(); }
}

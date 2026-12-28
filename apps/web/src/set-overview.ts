import { Component, ElementRef, ViewEncapsulation, afterNextRender, input, output, viewChild } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarCheckbox } from '@star-ng/ui/checkbox';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarField, StarInput } from '@star-ng/ui/field';
import { ChoiceStyles } from './choice-styles.js';
import type { IconConsistencyWarning } from './consistency.js';
import { IconMenu, UndoToast } from './icon-menu.js';
import { LazyIcon } from './icons-lazy.generated.js';
import { IconForgeIcon } from './icons.generated.js';

export interface OverviewItem { id: string; name: string; preview: string; done?: boolean; warnings: IconConsistencyWarning[]; moreWarnings: number }

/**
 * The Set overview on star-ng (ADR-029 R4): the search field and Make consistent, the virtualised grid of icon cards (each card a star
 * button, each selection a star checkbox; its tick is a CSS tick in `choice-styles.scss`, because the library draws a web-font glyph).
 * Lazy: the shell defers it until the overview is first opened, so the checkbox, its styles (`set-overview.scss`) and the card styles are
 * not in the initial bundle (500 kB budget). The shell still owns the windowing; this component reports its scroll viewport and scrolls.
 */
@Component({
  selector: 'iconforge-set-overview',
  imports: [ChoiceStyles, StarButton, StarCheckbox, StarIconTemplate, StarField, StarInput, IconForgeIcon, LazyIcon, IconMenu, UndoToast],
  styleUrl: './set-overview.scss',
  encapsulation: ViewEncapsulation.None,
  template: `
    <iconforge-choice-styles />
    <section class="set-overview" aria-label="Set overview" [hidden]="!shown()">
      <div class="overview-heading">
        <h2>Set overview</h2>
        <star-field label="Find icons">
          <!-- aria-label too: a static attribute names the input from its first frame, before the field has bound its <label>. -->
          <input starInput size="sm" type="search" aria-label="Find icons" [value]="query()" (input)="search.emit($event)">
        </star-field>
        <star-button variant="secondary" (pressed)="makeConsistent.emit()" [disabled]="!canMakeConsistent()"><ng-template starIcon="icon"><if-icon name="sliders-horizontal" /></ng-template>Make consistent{{ selected().size ? ' (' + selected().size + ' selected)' : '' }}</star-button>
      </div>
      <p class="overview-count" role="status">{{ summary() }}</p>
      <div #viewport class="overview-viewport" tabindex="0" role="group" aria-label="Icon grid" (scroll)="scrolled.emit()" (keydown)="onKeydown($event)">
        <div class="overview-grid" [style.paddingTop.px]="padTop()" [style.paddingBottom.px]="padBottom()">
          @for (item of items(); track item.id) {
            <div class="overview-item">
              <div class="overview-select">
                <star-checkbox size="sm" [checked]="selected().has(item.id)" [ariaLabel]="'Select ' + item.name" (change)="toggle.emit(item.id)"></star-checkbox>
                @if (editable()) {
                  <button type="button" class="overview-more" [attr.aria-label]="'Options for ' + item.name" aria-haspopup="dialog" [disabled]="!canEdit()"
                    (click)="openMenu(item, $event)"><if-lazy-icon name="dots-three" /></button>
                }
              </div>
              <star-button class="overview-card" variant="secondary" [ariaLabel]="'Open ' + item.name + (item.done ? ', done' : '')" (pressed)="open.emit(item.id)"
                (keydown)="onCardKey(item, $event)" (contextmenu)="openMenu(item, $event)">
                <img [src]="item.preview" [alt]="item.name + ' preview'" decoding="async">
                <span>{{ item.name }}</span>
                @if (item.done) { <span class="overview-done"><if-icon name="check" />Done</span> }
                @for (warning of item.warnings; track warning.code) {
                  <span class="overview-warning" [class.error]="warning.severity === 'error'">{{ warning.message }}</span>
                }
                @if (item.moreWarnings) { <span class="overview-warning">+{{ item.moreWarnings }} more</span> }
              </star-button>
            </div>
          }
        </div>
      </div>
      <p class="hint">Scroll or use Page Up, Page Down, Home and End. Search to jump to an icon.@if (editable()) { On a focused icon, Delete removes it and F2 renames it.}</p>
      <iconforge-icon-menu [icons]="icons()" (renamed)="rename.emit($event)" (removed)="remove.emit($event)" />
      @if (shown()) { <iconforge-undo-toast [message]="removedName() ? removedName() + ' deleted.' : ''" (undo)="undo.emit()" (dismiss)="dismiss.emit()" /> }
    </section>`,
})
export class SetOverview {
  readonly shown = input(false);
  readonly query = input('');
  readonly summary = input('');
  readonly items = input<readonly OverviewItem[]>([]);
  readonly padTop = input(0);
  readonly padBottom = input(0);
  readonly selected = input<ReadonlySet<string>>(new Set());
  readonly canMakeConsistent = input(false);
  readonly search = output<Event>();
  readonly makeConsistent = output<void>();
  readonly scrolled = output<void>();
  readonly toggle = output<string>();
  readonly open = output<string>();
  /** The scroll viewport, once it exists: the shell reads its size and scroll position to window the grid. */
  readonly viewport = output<HTMLElement>();
  /** Delete and rename (ADR-037): offered where the editor takes edits (`editable`), off while it is busy (`canEdit`). */
  readonly editable = input(false);
  readonly canEdit = input(false);
  /** Every icon of the set (not only the rendered cards), to check a new name against. */
  readonly icons = input<readonly { id: string; name: string }[]>([]);
  readonly removedName = input('');
  readonly rename = output<{ id: string; name: string }>();
  readonly remove = output<string>();
  readonly undo = output<void>();
  readonly dismiss = output<void>();
  private readonly menu = viewChild.required(IconMenu);
  private readonly viewportRef = viewChild.required<ElementRef<HTMLElement>>('viewport');

  constructor() { afterNextRender(() => this.viewport.emit(this.viewportRef().nativeElement)); }

  protected openMenu(item: { id: string; name: string }, event: Event, edit = false): void {
    event.preventDefault();
    if (this.editable() && this.canEdit()) this.menu().open(item, event, edit);
  }

  protected onCardKey(item: { id: string; name: string }, event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'F2') this.openMenu(item, event, true);
    else if ((event.key === 'Delete' || event.key === 'Backspace') && this.editable() && this.canEdit()) {
      event.preventDefault();
      this.remove.emit(item.id);
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    const viewport = this.viewportRef().nativeElement;
    if (event.target !== viewport) return;
    const page = viewport.clientHeight * 0.9;
    const target = event.key === 'PageDown' ? viewport.scrollTop + page : event.key === 'PageUp' ? viewport.scrollTop - page
      : event.key === 'Home' ? 0 : event.key === 'End' ? viewport.scrollHeight : null;
    if (target === null) return;
    event.preventDefault();
    viewport.scrollTop = target;
  }
}

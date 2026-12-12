import { Component, ElementRef, ViewEncapsulation, computed, inject, output, signal, viewChild } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarDialog, StarDialogHeaderActions } from '@star-ng/ui/dialog';
import { StarInput } from '@star-ng/ui/field';
import { FocusReturn } from './focus-return.js';
import { IconForgeIcon } from './icons.generated.js';
import { paletteCommands, searchCommands, type PaletteCommand, type PaletteHost } from './palette-registry.js';

/**
 * Keyboard-first command palette: a modal `star-dialog` holding a combobox (search field) that controls a listbox. Focus stays
 * in the field; the active option is exposed through `aria-activedescendant`. Unavailable commands stay listed with their
 * reason (the capability matrix and host state decide), and choosing one announces the reason instead of acting.
 * The dialog exists only while open (as the export dialog does); closing shuts the native `<dialog>` synchronously, so the page
 * is no longer inert when focus returns and when the chosen command runs.
 */
@Component({
  selector: 'iconforge-command-palette',
  styleUrl: './command-palette.scss',
  encapsulation: ViewEncapsulation.None,
  imports: [StarDialog, StarDialogHeaderActions, StarButton, StarIconTemplate, StarInput, IconForgeIcon],
  template: `
    @for (round of rounds(); track round) {
      <star-dialog class="palette-host" header="Command palette" position="top" dismissableMask [pt]="{ frame: { class: 'palette' } }" [visible]="isOpen()"
        (visibleChange)="$event || closeRound(round)">
        <ng-template starDialogHeaderActions>
          <star-button variant="ghost" iconOnly ariaLabel="Close command palette" (pressed)="close()"><ng-template starIcon="icon"><if-icon name="x" /></ng-template></star-button>
        </ng-template>
        <input #field starInput data-autofocus id="palette-input" type="text" role="combobox" autocomplete="off" spellcheck="false"
          aria-label="Search commands" aria-autocomplete="list" aria-expanded="true" aria-controls="palette-list" placeholder="Search commands"
          [attr.aria-activedescendant]="results().length ? 'palette-option-' + active() : null"
          [value]="query()" (input)="onInput($event)" (keydown)="onKeydown($event)">
        <ul id="palette-list" role="listbox" aria-label="Commands">
          @for (command of results(); track command.id; let index = $index) {
            <li role="option" [id]="'palette-option-' + index" [attr.data-command]="command.id" [attr.aria-selected]="index === active()"
              [attr.aria-disabled]="command.unavailable ? 'true' : null" [class.unavailable]="!!command.unavailable"
              (click)="choose(index)">
              <span class="palette-name">{{ command.title }}</span>
              <span class="palette-group">{{ command.group }}</span>
              @if (command.shortcut) { <kbd>{{ command.shortcut.label }}</kbd> }
              @if (command.unavailable) { <span class="palette-reason">Unavailable: {{ command.unavailable }}</span> }
            </li>
          }
        </ul>
        <p class="hint" role="status" aria-live="polite">{{ message() || summary() }}</p>
        <p class="hint">Type to search. Arrow Up and Arrow Down move, Enter runs, Escape closes.</p>
      </star-dialog>
    }`,
})
export class CommandPalette {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  readonly closed = output<void>();
  readonly isOpen = signal(false);
  private readonly session = signal(0);
  /** One entry while open. Each open is a new entry, so a reopen before the render that removed the last dialog still builds a fresh one. */
  readonly rounds = computed(() => this.isOpen() ? [this.session()] : []);
  readonly query = signal('');
  readonly active = signal(0);
  readonly message = signal('');
  private readonly all = signal<PaletteCommand[]>([]);
  readonly results = computed(() => searchCommands(this.all(), this.query()));
  readonly summary = computed(() => `${this.results().length} ${this.results().length === 1 ? 'command' : 'commands'}`);

  private readonly focusReturn = new FocusReturn();

  /** `origin` is the control (or event) that opened the palette; focus returns to it on close. */
  open(host: PaletteHost, origin?: Event | HTMLElement | null): void {
    const wasOpen = this.isOpen();
    if (!wasOpen) this.focusReturn.capture(origin);
    this.all.set(paletteCommands(host));
    this.query.set('');
    this.active.set(0);
    this.message.set('');
    if (!wasOpen) this.session.update(round => round + 1);
    this.isOpen.set(true);
    const field = this.field()?.nativeElement;
    if (wasOpen && field) { field.value = ''; field.focus(); } // a second Ctrl+K: the dialog is up, so reset and refocus the search
  }

  /**
   * The dialog's own "hidden" report, tied to the round it belongs to. A closed dialog reports it from the native `close` event,
   * which arrives a task later; if the palette was reopened in between, that report is about the old round and must not close the
   * new one.
   */
  closeRound(round: number): void {
    if (round === this.session()) this.close();
  }

  /** Escape, the backdrop, the header button and a chosen command all end here. */
  close(): void {
    if (!this.isOpen()) return;
    this.isOpen.set(false);
    // The native dialog is shut synchronously (star-dialog would do it after the next render), so the page is not inert any more when
    // focus returns and when the chosen command runs next and may move focus on. WebKit has no native target to restore to.
    const dialog = this.host.querySelector('dialog');
    if (dialog?.open) dialog.close();
    this.focusReturn.restore();
    this.closed.emit();
  }

  onInput(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
    this.active.set(0);
    this.message.set('');
  }

  onKeydown(event: KeyboardEvent): void {
    const count = this.results().length;
    const move = (to: number): void => {
      event.preventDefault();
      if (!count) return;
      this.active.set((to + count) % count);
      this.message.set('');
      queueMicrotask(() => this.host.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }));
    };
    if (event.key === 'ArrowDown') move(this.active() + 1);
    else if (event.key === 'ArrowUp') move(this.active() - 1);
    else if (event.key === 'Home' && event.ctrlKey) move(0);
    else if (event.key === 'End' && event.ctrlKey) move(count - 1);
    else if (event.key === 'Enter') { event.preventDefault(); this.choose(this.active()); }
  }

  choose(index: number): void {
    const command = this.results()[index];
    if (!command) return;
    if (command.unavailable) {
      this.active.set(index);
      this.message.set(`${command.title} is unavailable: ${command.unavailable}`);
      return;
    }
    // Close first so focus returns to the editor before the command runs and may move it again.
    this.close();
    queueMicrotask(() => command.run());
  }
}

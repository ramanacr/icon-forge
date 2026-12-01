import { Component, ElementRef, ViewChild, computed, output, signal } from '@angular/core';
import { FocusReturn } from './focus-return.js';
import { paletteCommands, searchCommands, type PaletteCommand, type PaletteHost } from './palette-registry.js';

/**
 * Keyboard-first command palette: a modal dialog holding a combobox (search field) that controls a listbox. Focus stays
 * in the field; the active option is exposed through `aria-activedescendant`. Unavailable commands stay listed with their
 * reason (the capability matrix and host state decide), and choosing one announces the reason instead of acting.
 */
@Component({
  selector: 'iconforge-command-palette',
  template: `
    <dialog #dialog class="palette" aria-labelledby="palette-title" (close)="onClose()" (click)="onBackdrop($event)">
      <h2 id="palette-title" class="palette-title">Command palette</h2>
      <input #field id="palette-input" type="text" role="combobox" autocomplete="off" spellcheck="false"
        aria-label="Search commands" aria-autocomplete="list" aria-expanded="true" aria-controls="palette-list"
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
    </dialog>`,
})
export class CommandPalette {
  @ViewChild('dialog', { static: true }) dialog!: ElementRef<HTMLDialogElement>;
  @ViewChild('field', { static: true }) field!: ElementRef<HTMLInputElement>;
  readonly closed = output<void>();
  readonly query = signal('');
  readonly active = signal(0);
  readonly message = signal('');
  private readonly all = signal<PaletteCommand[]>([]);
  readonly results = computed(() => searchCommands(this.all(), this.query()));
  readonly summary = computed(() => `${this.results().length} ${this.results().length === 1 ? 'command' : 'commands'}`);

  private readonly focusReturn = new FocusReturn();

  /** `origin` is the control (or event) that opened the palette; focus returns to it on close. */
  open(host: PaletteHost, origin?: Event | HTMLElement | null): void {
    if (!this.dialog.nativeElement.open) this.focusReturn.capture(origin);
    this.all.set(paletteCommands(host));
    this.query.set('');
    this.active.set(0);
    this.message.set('');
    if (!this.dialog.nativeElement.open) this.dialog.nativeElement.showModal();
    this.field.nativeElement.value = '';
    this.field.nativeElement.focus();
  }

  close(): void {
    if (this.dialog.nativeElement.open) this.dialog.nativeElement.close();
    // Synchronous, so a command that runs next may still move focus on; WebKit has no native target to restore to.
    this.focusReturn.restore();
  }
  onClose(): void { this.focusReturn.restore(); this.closed.emit(); }
  onBackdrop(event: MouseEvent): void { if (event.target === this.dialog.nativeElement) this.close(); }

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
      queueMicrotask(() => this.dialog.nativeElement.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }));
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

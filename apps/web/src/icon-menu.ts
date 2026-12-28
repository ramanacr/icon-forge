import { Component, ElementRef, ViewEncapsulation, input, output, signal, viewChild } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { FocusReturn } from './focus-return.js';
import { normalizeIconName, renameProblem } from './icon-actions.js';
import { IconForgeIcon } from './icons.generated.js';

interface Named { id: string; name: string }

/**
 * The options of one icon (ADR-037), a modal sheet used by the Draw tiles and the Set overview: rename or delete. It changes nothing
 * itself; the owner turns each output into an undoable command and offers Undo (`iconforge-undo-toast`).
 */
@Component({
  selector: 'iconforge-icon-menu',
  imports: [StarButton, StarIconTemplate, IconForgeIcon],
  styleUrl: './icon-menu.scss',
  encapsulation: ViewEncapsulation.None,
  template: `
    <dialog #dialog class="icon-menu" aria-labelledby="icon-menu-title" (close)="closed()">
      @if (icon(); as current) {
        <h3 id="icon-menu-title">Options for {{ current.name }}</h3>
        <div class="icon-menu-rename">
          <label for="icon-menu-name">New name</label>
          <input #name id="icon-menu-name" class="star-input star-input--sm" type="text" maxlength="64" autocapitalize="off" autocomplete="off"
            spellcheck="false" [value]="current.name" [attr.aria-invalid]="problem() ? 'true' : null"
            [attr.aria-describedby]="problem() ? 'icon-menu-problem' : null" (keydown.enter)="$event.preventDefault(); rename(name.value)">
          <star-button variant="secondary" (pressed)="rename(name.value)"><ng-template starIcon="icon"><if-icon name="pencil-simple" /></ng-template>Rename</star-button>
        </div>
        @if (problem()) { <p id="icon-menu-problem" class="icon-menu-problem" role="alert">{{ problem() }}</p> }
        <div class="icon-menu-actions">
          <star-button class="icon-menu-delete" variant="secondary" [disabled]="!removable()" (pressed)="remove()"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template>Delete icon</star-button>
          <star-button class="icon-menu-cancel" variant="secondary" (pressed)="close()">Cancel</star-button>
        </div>
        @if (!removable()) { <p class="hint">Drawing needs one icon, so the only one cannot be deleted here.</p> }
      }
    </dialog>`,
})
export class IconMenu {
  /** Every icon of the set, to check a new name against. */
  readonly icons = input<readonly Named[]>([]);
  readonly removable = input(true);
  readonly renamed = output<Named>();
  readonly removed = output<string>();
  readonly icon = signal<Named | null>(null);
  readonly problem = signal('');
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly invoker = new FocusReturn();

  /** `edit` starts in the name field (F2); otherwise focus is on Cancel, so a phone does not raise its keyboard. */
  open(icon: Named, origin?: Event, edit = false): void {
    this.invoker.capture(origin);
    this.icon.set({ id: icon.id, name: icon.name });
    this.problem.set('');
    // Render the content before the dialog opens, so it can take the focus.
    requestAnimationFrame(() => {
      const dialog = this.dialog().nativeElement;
      if (dialog.open || !this.icon()) return;
      dialog.showModal();
      const field = dialog.querySelector('input');
      if (edit) field?.select();
      else dialog.querySelector<HTMLElement>('.icon-menu-cancel button')?.focus();
    });
  }

  close(): void { this.dialog().nativeElement.close(); }
  closed(): void {
    this.icon.set(null);
    this.invoker.restore({ onlyIfLost: true });
  }

  rename(requested: string): void {
    const current = this.icon();
    if (!current) return;
    const problem = renameProblem(this.icons(), current.id, requested);
    this.problem.set(problem ?? '');
    if (problem) return;
    this.close();
    const name = normalizeIconName(requested);
    if (name !== current.name) this.renamed.emit({ id: current.id, name });
  }

  remove(): void {
    const current = this.icon();
    if (!current) return;
    this.close();
    this.removed.emit(current.id);
  }
}

/** "home deleted. Undo" (ADR-037). It stays until dismissed or until the next edit, when Undo would no longer mean the delete. */
@Component({
  selector: 'iconforge-undo-toast',
  imports: [StarButton, StarIconTemplate, IconForgeIcon],
  styleUrl: './icon-menu.scss',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="undo-toast" [class.shown]="message()">
      <span role="status">{{ message() }}</span>
      @if (message()) {
        <star-button class="undo-toast-undo" variant="secondary" (pressed)="undo.emit()"><ng-template starIcon="icon"><if-icon name="arrow-u-up-left" /></ng-template>Undo</star-button>
        <star-button variant="secondary" iconOnly ariaLabel="Dismiss" (pressed)="dismiss.emit()"><ng-template starIcon="icon"><if-icon name="x" /></ng-template></star-button>
      }
    </div>`,
})
export class UndoToast {
  readonly message = input('');
  readonly undo = output<void>();
  readonly dismiss = output<void>();
}

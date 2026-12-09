import { Component, ViewEncapsulation, input, output } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarMessage } from '@star-ng/ui/message';
import { IconForgeIcon } from './icons.generated.js';
import { LazyIcon } from './icons-lazy.generated.js';

/**
 * Notices and banners on star-ng (ADR-029 R4): the update banner, the recovered-changes banner, the one-line notice and the error. They are
 * `star-message`s with a Phosphor icon in the icon slot (the library default draws a web-font glyph, and the font is not installed) and
 * star buttons for their actions. Lazy: the shell defers this component until something is shown, so none of its code or styles
 * (`notices.scss`) is in the initial bundle (500 kB budget). The `role` of every message is set explicitly where the old markup had one
 * on its own paragraph, so the live regions announce exactly what they did before.
 */
@Component({
  selector: 'iconforge-notices',
  imports: [StarButton, StarIconTemplate, StarMessage, IconForgeIcon, LazyIcon],
  styleUrl: './notices.scss',
  encapsulation: ViewEncapsulation.None,
  template: `
    @if (updateReady()) {
      <section class="update-banner" aria-label="App update">
        <star-message severity="info" role="none">
          <ng-template starIcon="icon"><if-lazy-icon name="info" /></ng-template>
          <div class="banner-body">
            @if (!confirmUpdate()) {
              <p role="status">A new version of IconForge is ready. It also works offline once loaded.</p>
              <div class="banner-actions">
                <star-button variant="primary" (pressed)="applyUpdate.emit()"><ng-template starIcon="icon"><if-lazy-icon name="arrow-clockwise" /></ng-template>Reload now</star-button>
                <star-button variant="secondary" (pressed)="dismissUpdate.emit()">Later</star-button>
              </div>
            } @else {
              <p role="alert">This project has changes that are not saved to a file. They stay in this browser, but save a project file first if you want a backup. Reload anyway?</p>
              <div class="banner-actions">
                <star-button variant="primary" (pressed)="saveProject.emit()" [disabled]="!canEdit()"><ng-template starIcon="icon"><if-icon name="floppy-disk" /></ng-template>Save project</star-button>
                <star-button variant="secondary" (pressed)="reloadAnyway.emit()">Reload anyway</star-button>
                <star-button variant="secondary" (pressed)="notNow.emit()">Not now</star-button>
              </div>
            }
          </div>
        </star-message>
      </section>
    }
    @if (recovered(); as changes) {
      <section class="recovered" aria-label="Recovered changes">
        <star-message severity="info" role="none">
          <ng-template starIcon="icon"><if-lazy-icon name="info" /></ng-template>
          <div class="banner-body">
            <p role="status">Recovered {{ changes.count }} {{ changes.count === 1 ? 'change' : 'changes' }}</p>
            <div class="banner-actions">
              <star-button variant="secondary" (pressed)="toggleRecovered.emit()" [pt]="{ nativeButton: { attrs: { 'aria-expanded': showRecovered() ? 'true' : 'false' } } }">{{ showRecovered() ? 'Hide changes' : 'Inspect changes' }}</star-button>
              <star-button variant="secondary" (pressed)="dismissRecovered.emit()">Dismiss</star-button>
            </div>
            @if (showRecovered()) {
              <ol class="recovered-list" aria-label="Recovered changes list">
                @for (item of changes.items; track $index) { <li>{{ item }}</li> }
              </ol>
            }
          </div>
        </star-message>
      </section>
    }
    @if (notice()) {
      <star-message class="notice" severity="success" size="sm"><ng-template starIcon="icon"><if-lazy-icon name="check-circle" /></ng-template>{{ notice() }}</star-message>
    }
    @if (error()) {
      <star-message class="error" severity="error" size="sm"><ng-template starIcon="icon"><if-lazy-icon name="warning-circle" /></ng-template>{{ error() }}</star-message>
    }`,
})
export class Notices {
  readonly updateReady = input(false);
  readonly confirmUpdate = input(false);
  readonly canEdit = input(false);
  readonly recovered = input<{ count: number; items: readonly string[] } | null>(null);
  readonly showRecovered = input(false);
  readonly notice = input('');
  readonly error = input('');
  readonly applyUpdate = output<void>();
  readonly dismissUpdate = output<void>();
  readonly saveProject = output<void>();
  readonly reloadAnyway = output<void>();
  readonly notNow = output<void>();
  readonly toggleRecovered = output<void>();
  readonly dismissRecovered = output<void>();
}

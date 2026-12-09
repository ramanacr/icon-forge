import { Component, ViewEncapsulation, input, output } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarField, StarInput } from '@star-ng/ui/field';
import { LazyIcon } from './icons-lazy.generated.js';
import type { StarterEntry, StarterIconName } from './starter-library.js';

/**
 * The starter picker of the left rail (ADR-029 R4): search, category, the page of starters and the pager. It is created only while the
 * picker is open and is a lazy chunk (`@defer` in the shell template), so the shell carries none of its markup or styles. The search box
 * is a star field with `starInput`; the category is a native `select.star-input` in a star field (not `star-select`, see ADR-029 R2).
 */
@Component({
  selector: 'iconforge-starter-picker',
  imports: [StarButton, StarIconTemplate, StarField, StarInput, LazyIcon],
  host: { class: 'starter-picker' },
  styleUrl: './starter-picker.scss',
  encapsulation: ViewEncapsulation.None,
  template: `
    <star-field label="Search starters">
      <input starInput size="sm" type="search" [value]="query()" (input)="search.emit($event)">
    </star-field>
    <star-field label="Starter category" for="starter-category">
      <select id="starter-category" class="star-input star-input--sm" (change)="category.emit($event)">
        <option value="">All categories</option>
        @for (name of categories(); track name) { <option [value]="name">{{ name }}</option> }
      </select>
    </star-field>
    <p role="status">{{ summary() }}</p>
    <div class="starter-list" role="group" aria-label="Starter icons">
      @for (starter of items(); track starter.name) {
        <star-button variant="secondary" fullWidth (pressed)="add.emit(starter.name)" [disabled]="!canEdit()">{{ starter.label }}</star-button>
      }
    </div>
    <div class="starter-pages">
      <star-button variant="secondary" size="sm" (pressed)="page.emit(-1)" [disabled]="!hasPrevious()"><ng-template starIcon="icon"><if-lazy-icon name="caret-left" /></ng-template>Previous starters</star-button>
      <star-button variant="secondary" size="sm" (pressed)="page.emit(1)" [disabled]="!hasNext()"><ng-template starIcon="icon"><if-lazy-icon name="caret-right" /></ng-template>Next starters</star-button>
    </div>`,
})
export class StarterPicker {
  readonly query = input('');
  readonly categories = input<readonly string[]>([]);
  readonly summary = input('');
  readonly items = input<readonly StarterEntry[]>([]);
  readonly hasPrevious = input(false);
  readonly hasNext = input(false);
  readonly canEdit = input(false);
  readonly search = output<Event>();
  readonly category = output<Event>();
  readonly page = output<number>();
  readonly add = output<StarterIconName>();
}

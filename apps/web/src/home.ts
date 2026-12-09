import { Component, ViewEncapsulation, input, output } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarField } from '@star-ng/ui/field';
import { StarInputNumber } from '@star-ng/ui/input-number';
import { IconForgeIcon } from './icons.generated.js';
import { LazyIcon } from './icons-lazy.generated.js';
import type { RecentProject } from './workspace.js';

/** The choices on the home screen, as the strings the workspace methods validate (ADR-029 R4). */
export interface StartChoices { grid: string; style: string; weight: string; roundness: string }

const text = (value: number | null): string => value === null ? '' : String(value);

/**
 * The home screen and the project list on star-ng controls (ADR-029 R4). It is a lazy component: the shell template defers it, so its
 * markup and its stylesheet (`home.scss`, no encapsulation, unlayered like styles.css) stay out of the initial bundle (500 kB budget).
 * Beginner primary actions are icon plus label. The file pickers keep a native file input under a label that wears the star button
 * classes, so the label is the accessible name and the click target on every engine.
 */
@Component({
  selector: 'iconforge-home',
  imports: [StarButton, StarIconTemplate, StarField, StarInputNumber, IconForgeIcon, LazyIcon],
  styleUrl: './home.scss',
  encapsulation: ViewEncapsulation.None,
  template: `
    <section class="home" aria-labelledby="home-title">
      <h1 id="home-title">What do you want to make?</h1>
      <fieldset class="home-style">
        <legend>Visual language for this set</legend>
        <star-field label="Icon grid size" for="home-grid">
          <select id="home-grid" class="star-input" #grid [disabled]="disabled()">
            <option value="16">16 × 16</option><option value="24" selected>24 × 24</option><option value="32">32 × 32</option>
          </select>
        </star-field>
        <star-field label="Starting style" for="home-style">
          <select id="home-style" class="star-input" #style [disabled]="disabled()">
            <option value="outline">Outline</option><option value="filled">Filled</option><option value="duotone">Duotone</option>
          </select>
        </star-field>
        <star-field label="Starting stroke weight">
          <star-input-number #weight [value]="1.75" [step]="0.001" [maxFractionDigits]="6" [useGrouping]="false" [disabled]="disabled()" />
        </star-field>
        <star-field label="Starting roundness">
          <star-input-number #round [value]="2" [step]="0.001" [maxFractionDigits]="6" [useGrouping]="false" [disabled]="disabled()" />
        </star-field>
      </fieldset>
      <div class="home-starts">
        <div class="home-card">
          <h2>Describe</h2>
          <p>Tell us what you need and get a draft set.</p>
          <star-button variant="secondary" fullWidth [disabled]="true" [pt]="{ nativeButton: { attrs: { 'aria-describedby': 'describe-reason' } } }"><ng-template starIcon="icon"><if-lazy-icon name="sparkle" /></ng-template>Describe</star-button>
          <p id="describe-reason" class="hint">Describing icons with AI is not available yet: no provider is built in or configured, and nothing is sent anywhere. In Expert mode, the Recipe tab can review a proposal you paste.</p>
        </div>
        <div class="home-card">
          <h2>Pick &amp; modify</h2>
          <p>Start from the starter library and adjust.</p>
          <star-button variant="primary" fullWidth [disabled]="disabled()" (pressed)="begin('pick', grid.value, style.value, weight.value(), round.value())"><ng-template starIcon="icon"><if-icon name="books" /></ng-template>Pick &amp; modify</star-button>
        </div>
        <div class="home-card">
          <h2>Build from shapes</h2>
          <p>Draw with rectangles, ellipses, lines and polygons.</p>
          <star-button variant="secondary" fullWidth [disabled]="disabled()" (pressed)="begin('shapes', grid.value, style.value, weight.value(), round.value())"><ng-template starIcon="icon"><if-lazy-icon name="shapes" /></ng-template>Build from shapes</star-button>
        </div>
      </div>
      <div class="home-secondary">
        <label class="file-pick star-btn star-btn--secondary star-btn--md"><if-icon name="upload-simple" />Import existing set
          <input type="file" multiple accept=".svg,image/svg+xml" [disabled]="disabled()"
            (change)="importSet.emit({ event: $event, choices: choices(grid.value, style.value, weight.value(), round.value()) })">
        </label>
        <star-button variant="secondary" [disabled]="disabled()" (pressed)="openSaved.emit()"><ng-template starIcon="icon"><if-icon name="folder-open" /></ng-template>Open a saved .iconproj</star-button>
        @if (hasProject()) { <star-button variant="secondary" (pressed)="back.emit()"><ng-template starIcon="icon"><if-lazy-icon name="arrow-left" /></ng-template>Back to editor</star-button> }
      </div>
      <h2>Your projects</h2>
      @if (recent().length) {
        <ul class="recent-projects">
          @for (item of recent(); track item.id) {
            <li><star-button variant="secondary" [disabled]="disabled()" (pressed)="openRecent.emit(item.id)"><ng-template starIcon="icon"><if-icon name="folder-open" /></ng-template>{{ item.name }} · {{ item.icons }} {{ item.icons === 1 ? 'icon' : 'icons' }}</star-button></li>
          }
        </ul>
      } @else { <p class="hint">No saved projects in this browser yet.</p> }
    </section>`,
})
export class Home {
  /** Busy or preview-only: every control is unavailable. */
  readonly disabled = input(false);
  readonly hasProject = input(false);
  readonly recent = input<readonly RecentProject[]>([]);
  readonly start = output<{ kind: 'pick' | 'shapes'; choices: StartChoices }>();
  readonly importSet = output<{ event: Event; choices: StartChoices }>();
  readonly openSaved = output<void>();
  readonly openRecent = output<string>();
  readonly back = output<void>();

  protected choices(grid: string, style: string, weight: number | null, roundness: number | null): StartChoices {
    return { grid, style, weight: text(weight), roundness: text(roundness) };
  }
  protected begin(kind: 'pick' | 'shapes', grid: string, style: string, weight: number | null, roundness: number | null): void {
    this.start.emit({ kind, choices: this.choices(grid, style, weight, roundness) });
  }
}

import { Component, ViewEncapsulation, input, output } from '@angular/core';
import { StarCheckbox } from '@star-ng/ui/checkbox';
import { StarField, StarInput } from '@star-ng/ui/field';
import { StarInputNumber } from '@star-ng/ui/input-number';
import { ChoiceStyles } from './choice-styles.js';
import type { Framework } from '@iconforge/compiler-core';
import { FRAMEWORK_CHOICES, ICO_SIZE_CHOICES, PNG_SIZE_CHOICES, defaultPackageName, type ExportAdvanced, type ExportTarget } from './export-cards.js';

/**
 * The export dialog's own fields on star-ng (ADR-029 R4): the Advanced settings of the SVG, sprite, PNG and ICO targets. Star fields with
 * native `select.star-input` for the choices, `starInput` for the symbol prefix, star checkboxes (CSS tick, see `choice-styles.scss`) for the
 * pixel sizes and a star number field for the PNG padding. Lazy: the shell defers it, so the checkbox, number field partials and this
 * markup stay out of the initial bundle (500 kB budget). Every control reports through the same events the old markup did, so the shell's
 * setters and the plan refresh are unchanged.
 */
@Component({
  selector: 'iconforge-export-options',
  imports: [StarCheckbox, StarField, StarInput, StarInputNumber, ChoiceStyles],
  styleUrl: './export-options.scss',
  encapsulation: ViewEncapsulation.None,
  template: `
    <iconforge-choice-styles />
    @if (target() === 'svg' || target() === 'sprite') {
      <details class="export-advanced">
        <summary>Advanced settings</summary>
        <p class="hint">Applies to this export only.</p>
        <star-field label="Coordinate precision" for="export-precision">
          <select id="export-precision" class="star-input star-input--sm" (change)="precision.emit($event)">
            @for (digits of [0, 1, 2, 3]; track digits) {
              <option [value]="digits" [selected]="advanced().precision === digits">{{ digits }} decimals</option>
            }
          </select>
        </star-field>
        @if (target() === 'sprite') {
          <star-field label="Symbol ID prefix">
            <input starInput size="sm" type="text" maxlength="24" [value]="advanced().idPrefix" (change)="prefix.emit($event)">
          </star-field>
        }
      </details>
    }
    @if (target() === 'png' || target() === 'ico') {
      <details class="export-advanced">
        <summary>Advanced settings</summary>
        <p class="hint">Applies to this export only.</p>
        <fieldset>
          <legend>Sizes (pixels)</legend>
          @for (size of target() === 'png' ? pngSizes : icoSizes; track size) {
            <star-checkbox size="sm" [checked]="selected().includes(size)" (change)="toggleSize.emit(size)">{{ size }}</star-checkbox>
          }
        </fieldset>
        <star-field label="Theme" for="export-theme">
          <select id="export-theme" class="star-input star-input--sm" (change)="theme.emit($event)">
            <option value="light" [selected]="advanced().theme === 'light'">Light (black icons)</option>
            <option value="dark" [selected]="advanced().theme === 'dark'">Dark (white icons)</option>
          </select>
        </star-field>
        @if (target() === 'png') {
          <star-field label="Padding (percent of width, 0 to 40)">
            <star-input-number size="sm" [value]="advanced().padding" [step]="1" [min]="0" [max]="40" [maxFractionDigits]="0" [useGrouping]="false" (valueChange)="padding.emit($event)" />
          </star-field>
        }
      </details>
    }
    @if (target() === 'framework') {
      <fieldset class="export-frameworks">
        <legend>Frameworks</legend>
        @for (choice of frameworks; track choice.framework) {
          <star-checkbox size="sm" [checked]="advanced().frameworks.includes(choice.framework)" (change)="toggleFramework.emit(choice.framework)">{{ choice.label }}</star-checkbox>
        }
      </fieldset>
      <star-field label="npm package name" hint="Each framework gets its own package, such as name-react.">
        <input starInput size="sm" type="text" maxlength="200" spellcheck="false" [value]="advanced().packageName"
          [placeholder]="placeholderName()" (change)="packageName.emit($event)">
      </star-field>
      <p class="hint">Nothing is published. You get the packages in a ZIP to check and publish yourself.</p>
      <details class="export-advanced">
        <summary>Advanced settings</summary>
        <p class="hint">Applies to this export only.</p>
        <star-field label="Coordinate precision" for="export-precision">
          <select id="export-precision" class="star-input star-input--sm" (change)="precision.emit($event)">
            @for (digits of [0, 1, 2, 3]; track digits) {
              <option [value]="digits" [selected]="advanced().precision === digits">{{ digits }} decimals</option>
            }
          </select>
        </star-field>
        <star-field label="Version">
          <input starInput size="sm" type="text" maxlength="40" spellcheck="false" [value]="advanced().packageVersion" (change)="packageVersion.emit($event)">
        </star-field>
        <star-field label="Element prefix (web components and Angular)">
          <input starInput size="sm" type="text" maxlength="24" spellcheck="false" [value]="advanced().elementPrefix" (change)="elementPrefix.emit($event)">
        </star-field>
      </details>
    }`,
})
export class ExportOptions {
  readonly target = input<ExportTarget>('svg');
  readonly advanced = input.required<ExportAdvanced>();
  readonly precision = output<Event>();
  readonly prefix = output<Event>();
  readonly toggleSize = output<number>();
  readonly theme = output<Event>();
  readonly padding = output<number | null>();
  readonly projectName = input('');
  readonly toggleFramework = output<Framework>();
  readonly packageName = output<Event>();
  readonly packageVersion = output<Event>();
  readonly elementPrefix = output<Event>();
  protected readonly frameworks = FRAMEWORK_CHOICES;
  protected placeholderName(): string { return defaultPackageName(this.projectName()); }
  protected readonly pngSizes = PNG_SIZE_CHOICES;
  protected readonly icoSizes = ICO_SIZE_CHOICES;
  /** The pixel sizes now chosen for the PNG or ICO target. */
  protected selected(): readonly number[] { return this.target() === 'png' ? this.advanced().pngSizes : this.advanced().icoSizes; }
}

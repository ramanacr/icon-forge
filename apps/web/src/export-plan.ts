import { Component, ViewEncapsulation, input, linkedSignal, output } from '@angular/core';
import { StarCheckbox } from '@star-ng/ui/checkbox';
import { ChoiceStyles } from './choice-styles.js';
import { formatBytes, licenceImpactSummary } from './export-cards.js';
import type { ExportPlan } from './export-wizard.js';

/**
 * The export dialog's plan: how many empty icons are left out (ADR-037) with the option to include them, warnings, files, size and
 * licences. Its stylesheet also turns the dialog into a full-screen sheet on a phone. Lazy: the shell defers it (500 kB budget).
 */
@Component({
  selector: 'iconforge-export-plan',
  imports: [StarCheckbox, ChoiceStyles],
  styleUrl: './export-sheet.scss',
  encapsulation: ViewEncapsulation.None,
  template: `
    @if (empty()) {
      <iconforge-choice-styles />
      <div class="export-empty">
        <p role="status">{{ empty() }} empty {{ empty() === 1 ? 'icon' : 'icons' }} {{ includeEmpty() ? 'included' : 'skipped' }}</p>
        <star-checkbox size="sm" [checked]="includeEmpty()" (change)="includeEmptyChange.emit(!includeEmpty())">Include empty icons</star-checkbox>
      </div>
    }
    @if (planning()) { <p class="hint" role="status">Preparing export…</p> }
    @if (plan(); as plan) {
      @if (plan.error) { <p class="export-error" role="alert">{{ plan.error }}</p> }
      @for (warning of plan.warnings; track warning) { <p class="export-warning" role="status">Warning: {{ warning }}</p> }
      @if (!plan.error) {
        <h3>Files</h3>
        <ul class="export-files" tabindex="0" aria-label="Files in this export">
          @for (file of plan.files; track file.path) { <li>{{ file.path }} <span>{{ bytes(file.bytes) }}</span></li> }
        </ul>
        <p class="export-size" role="status">{{ plan.sizeKind === 'exact' ? 'Total size' : 'Estimated size (up to)' }}: {{ bytes(plan.totalBytes) }}</p>
        <p class="export-licence">Licences: {{ licences(plan.licence) }}</p>
      }
    }`,
})
export class ExportPlanView {
  readonly plan = input<ExportPlan | null>(null);
  readonly planning = input(false);
  readonly includeEmpty = input(false);
  readonly includeEmptyChange = output<boolean>();
  protected readonly bytes = formatBytes;
  protected readonly licences = licenceImpactSummary;
  /** Kept while the next plan is built, so the checkbox (and its focus) stays put. */
  readonly empty = linkedSignal<ExportPlan | null, number>({
    source: this.plan, computation: (plan, previous) => plan ? plan.emptyIcons ?? 0 : previous?.value ?? 0,
  });
}

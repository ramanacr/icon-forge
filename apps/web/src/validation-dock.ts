import { Component, computed, input, output } from '@angular/core';
import type { RuleDiagnostic } from '@iconforge/rules';

/** `dismiss`: the fix only dismisses an info note on this icon (ADR-028), so the button reads Dismiss. */
export type DockDiagnostic = RuleDiagnostic & { fixable: boolean; fixReason?: string; dismiss?: true };
const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;
const SEVERITY_LABEL = { error: 'Error', warning: 'Warning', info: 'Info' } as const;
const SEVERITY_MARK = { error: '✕', warning: '▲', info: 'ℹ' } as const;

/** Summary line for the status region, for example "2 errors, 1 warning, 0 info". */
export function diagnosticSummary(items: readonly Pick<RuleDiagnostic, 'severity'>[]): string {
  const count = (severity: keyof typeof SEVERITY_ORDER): number => items.filter(item => item.severity === severity).length;
  const errors = count('error');
  const warnings = count('warning');
  return `${errors} ${errors === 1 ? 'error' : 'errors'}, ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}, ${count('info')} info`;
}

/**
 * Validation dock: the live diagnostics of the open icon (the same `evaluateIconRules` results the inspector shows),
 * grouped by severity with a text label and a shape mark (never colour alone). Each row can select its layer and, where
 * the rule proposes a mechanical correction, apply it through `rule.applyFix`.
 */
@Component({
  selector: 'iconforge-validation-dock',
  template: `
    <section class="validation-dock" aria-label="Validation diagnostics" data-validation-dock>
      <p class="hint" role="status" aria-live="polite">{{ items().length ? summary() : 'No current rule warnings for this icon.' }}</p>
      @if (items().length) {
        <ul class="rule-list">
          @for (item of items(); track item.code + ':' + item.nodeId + ':' + item.segmentIndex + ':' + item.message) {
            <li class="rule-row" [attr.data-severity]="item.severity" [attr.data-code]="item.code">
              <span class="severity"><span aria-hidden="true">{{ mark(item) }}</span> {{ label(item) }}</span>
              <span class="rule-text"><code>{{ item.code }}</code> {{ item.message }}
                <span class="remediation">{{ item.remediation }}</span></span>
              <span class="rule-actions">
                <button type="button" [attr.aria-label]="'Select layer for ' + item.code" [disabled]="!item.nodeId"
                  (click)="select.emit(item)">{{ item.nodeId ? 'Select layer' : 'Whole icon' }}</button>
                @if (item.fixable) {
                  <button type="button" [attr.aria-label]="(item.dismiss ? 'Dismiss ' : 'Fix ') + item.code" [disabled]="!editable()"
                    (click)="fix.emit(item)">{{ item.dismiss ? 'Dismiss' : 'Fix' }}</button>
                } @else { <span class="fix-reason hint" data-fix-reason>{{ item.fixReason ?? 'No automatic fix for this one.' }}</span> }
              </span>
            </li>
          }
        </ul>
      }
    </section>`,
})
export class ValidationDock {
  readonly diagnostics = input<DockDiagnostic[]>([]);
  readonly editable = input(false);
  readonly select = output<DockDiagnostic>();
  readonly fix = output<DockDiagnostic>();
  readonly items = computed(() => [...this.diagnostics()].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]));
  readonly summary = computed(() => diagnosticSummary(this.diagnostics()));
  label(item: DockDiagnostic): string { return SEVERITY_LABEL[item.severity]; }
  mark(item: DockDiagnostic): string { return SEVERITY_MARK[item.severity]; }
}

import { Component, input, output } from '@angular/core';
import type { BooleanOp } from '@iconforge/geometry';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { LazyIcon, type LazyIconName } from './icons-lazy.generated.js';
import { IfTooltip } from './tooltip.js';

const OPS: readonly { op: BooleanOp; label: string; icon: LazyIconName }[] = [
  { op: 'union', label: 'Union', icon: 'union' }, { op: 'subtract', label: 'Subtract', icon: 'subtract' },
  { op: 'intersect', label: 'Intersect', icon: 'intersect' }, { op: 'exclude', label: 'Exclude', icon: 'exclude' }];
const DESCRIBED = { nativeButton: { attrs: { 'aria-describedby': 'expert-op-reason' } } } as const;

/**
 * The Expert part of the editing toolbar: Add path, the four Boolean operations and Outline stroke (ADR-029 R3). It is a separate lazy
 * component (`@defer` in the shell template), so Beginner never downloads these buttons or their six icons, and the shell stays inside
 * its initial budget. Icon-only star buttons with the shared tooltip, like the rest of the toolbar; the reason a Boolean operation is
 * unavailable is the `role="status"` text every one of them is described by.
 */
@Component({
  selector: 'iconforge-expert-tools',
  imports: [StarButton, StarIconTemplate, LazyIcon, IfTooltip],
  template: `
    <div class="tool-group" role="group" aria-label="Path and combine tools">
      <star-button variant="secondary" iconOnly ariaLabel="Add path" ifTooltip="Add path" (pressed)="addPath.emit()" [disabled]="!canEdit() || !hasIcon()"><ng-template starIcon="icon"><if-lazy-icon name="bezier-curve" /></ng-template></star-button>
      @for (item of ops; track item.op) {
        <star-button variant="secondary" iconOnly [ariaLabel]="item.label" [ifTooltip]="item.label" [pt]="described" (pressed)="boolean.emit(item.op)"
          [disabled]="!canEdit() || !!booleanReason()"><ng-template starIcon="icon"><if-lazy-icon [name]="item.icon" /></ng-template></star-button>
      }
      <star-button variant="secondary" iconOnly ariaLabel="Outline stroke" ifTooltip="Outline stroke" [pt]="described" (pressed)="outline.emit()"
        [disabled]="!canEdit() || !!outlineReason()"><ng-template starIcon="icon"><if-lazy-icon name="path" /></ng-template></star-button>
    </div>
    <span id="expert-op-reason" class="hint" role="status">{{ reason() }}</span>`,
})
export class ExpertTools {
  readonly canEdit = input(false);
  readonly hasIcon = input(false);
  readonly booleanReason = input<string | null>(null);
  readonly outlineReason = input<string | null>(null);
  /** The text of the status region: why the Boolean operations are unavailable for the selection, or empty. */
  readonly reason = input('');
  readonly addPath = output<void>();
  readonly boolean = output<BooleanOp>();
  readonly outline = output<void>();
  readonly ops = OPS;
  readonly described = DESCRIBED;
}

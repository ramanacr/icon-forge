import { Component, computed, input, output, signal } from '@angular/core';
import type { NodeUpdateOp } from '@iconforge/commands';
import type { SceneNodeV1, StrokeV1 } from '@iconforge/project-model';
import type { RuleDiagnostic } from '@iconforge/rules';
import { evaluateNumber, fieldOps, inspectorGroups, type NumericField } from './expert-inspector.js';

/**
 * Expert mode panels. Loaded through `@defer`, so the shell stays inside its budget and Beginner never downloads them.
 * They only emit typed `node.update` operations; the host dispatches them as one journalled command each.
 */
@Component({
  selector: 'iconforge-expert-inspector',
  template: `
    <section class="expert-inspector" aria-label="Expert inspector">
      <h2>Exact values</h2>
      @if (node(); as current) {
        @for (group of groups(); track group.title; let gi = $index) {
          <h3>{{ group.title }}</h3>
          @if (group.reason) { <p class="hint" [id]="'expert-reason-' + gi">{{ group.reason }}</p> }
          <div class="numeric-fields">
            @for (field of group.fields; track field.key) {
              <label>{{ field.label }}
                <input type="text" inputmode="decimal" autocomplete="off" [attr.data-field]="field.key" [value]="field.value"
                  [disabled]="field.disabled || !editable()" [readOnly]="busy()"
                  [attr.aria-describedby]="group.reason ? 'expert-reason-' + gi + ' expert-help' : 'expert-help'"
                  (keydown)="onKeydown(field, $event)" (change)="onChange(field, $event)">
              </label>
            }
          </div>
        }
        @if (paint(); as p) {
          <div class="numeric-fields">
            @if (p.fillable) {
              <label>Fill
                <select [value]="p.fill" (change)="onFill($event)" [disabled]="!editable()">
                  <option value="none">None</option><option value="currentColor">Current color</option><option value="color">Colour</option>
                </select>
              </label>
              @if (p.fill === 'color') {
                <label>Fill colour <input type="color" [value]="p.fillColor" (change)="onFillColor($event)" [disabled]="!editable()"></label>
              }
            }
            @if (p.stroke) {
              <label>Stroke cap
                <select [value]="p.stroke.cap" (change)="onStroke('cap', $event)" [disabled]="!editable()">
                  <option value="butt">Butt</option><option value="round">Round</option><option value="square">Square</option>
                </select>
              </label>
              <label>Stroke join
                <select [value]="p.stroke.join" (change)="onStroke('join', $event)" [disabled]="!editable()">
                  <option value="miter">Miter</option><option value="round">Round</option><option value="bevel">Bevel</option>
                </select>
              </label>
            }
            @if (p.fillRule) {
              <label>Fill rule
                <select [value]="p.fillRule" (change)="onFillRule($event)" [disabled]="!editable()">
                  <option value="nonzero">Non-zero</option><option value="evenodd">Even-odd</option>
                </select>
              </label>
            }
          </div>
        }
        @if (current.locked) { <p class="hint">Unlock this layer to edit its values.</p> }
        <p class="hint" id="expert-help">Type a value or an expression such as 4+2 and press Enter. Arrow Up and Arrow Down step by
          the field increment; hold Shift for ten steps. Escape restores the value.</p>
      } @else { <p class="hint">Select one layer to see its exact values.</p> }
    </section>`,
})
export class ExpertInspector {
  readonly node = input<SceneNodeV1 | null>(null);
  readonly editable = input(false);
  readonly busy = input(false);
  readonly apply = output<NodeUpdateOp[]>();
  readonly failed = output<string>();
  readonly groups = computed(() => { const node = this.node(); return node ? inspectorGroups(node) : []; });
  readonly paint = computed(() => {
    const node = this.node();
    if (!node) return null;
    const fill = 'fill' in node ? node.fill : undefined;
    const stroke = 'stroke' in node ? node.stroke : undefined;
    return { fillable: node.type === 'rect' || node.type === 'ellipse' || node.type === 'path' || node.type === 'polyline',
      fill: !fill || fill.kind === 'none' ? 'none' : fill.kind === 'color' ? 'color' : 'currentColor',
      fillColor: fill?.kind === 'color' ? fill.value.slice(0, 7) : '#000000',
      stroke: stroke ?? null, fillRule: node.type === 'path' ? node.fillRule : null };
  });

  private emit(build: () => NodeUpdateOp[]): void {
    if (!this.editable() || this.busy()) return;
    try { this.apply.emit(build()); } catch (error) { this.failed.emit(error instanceof Error ? error.message : String(error)); }
  }

  onChange(field: NumericField, event: Event): void {
    const input = event.target as HTMLInputElement;
    const node = this.node();
    const value = evaluateNumber(input.value);
    if (value === null) {
      this.failed.emit(`${field.label}: enter a number or an arithmetic expression`);
      input.value = String(field.value);
      return;
    }
    if (value === field.value || !node) { input.value = String(field.value); return; }
    this.emit(() => fieldOps(node, field.key, value));
  }

  onKeydown(field: NumericField, event: KeyboardEvent): void {
    const input = event.target as HTMLInputElement;
    if (event.key === 'Escape') { input.value = String(field.value); event.preventDefault(); return; }
    if (event.key === 'Enter') { event.preventDefault(); this.onChange(field, event); return; }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const node = this.node();
    const step = field.step * (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1);
    if (node) this.emit(() => fieldOps(node, field.key, field.value + step));
  }

  onFill(event: Event): void {
    const kind = (event.target as HTMLSelectElement).value;
    const value = this.paint()?.fillColor ?? '#000000';
    this.emit(() => [{ op: 'setFill', fill: kind === 'none' ? null
      : kind === 'color' ? { kind: 'color', value } : { kind: 'token', token: 'currentColor' } }]);
  }

  onFillColor(event: Event): void {
    const value = (event.target as HTMLInputElement).value.toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(value)) this.emit(() => [{ op: 'setFill', fill: { kind: 'color', value } }]);
  }

  onStroke(key: 'cap' | 'join', event: Event): void {
    const stroke = this.paint()?.stroke;
    if (!stroke) return;
    const next = { ...stroke, [key]: (event.target as HTMLSelectElement).value } as StrokeV1;
    this.emit(() => [{ op: 'setStroke', stroke: next }]);
  }

  onFillRule(event: Event): void {
    const fillRule = (event.target as HTMLSelectElement).value === 'evenodd' ? 'evenodd' : 'nonzero';
    this.emit(() => [{ op: 'setFillRule', fillRule }]);
  }
}

const DOCK_TABS = ['SVG', 'Paths', 'Font', 'Preview', 'Validation', 'Recipe'] as const;
type DockTab = (typeof DOCK_TABS)[number];

@Component({
  selector: 'iconforge-expert-dock',
  template: `
    <section class="dock" aria-label="Playground dock">
      <div class="dock-tabs" role="tablist" aria-label="Playground panels" (keydown)="onKeydown($event)">
        @for (tab of tabs; track tab) {
          <button type="button" role="tab" [id]="'dock-tab-' + tab" [attr.aria-selected]="tab === active()"
            aria-controls="dock-panel" [tabindex]="tab === active() ? 0 : -1" (click)="active.set(tab)">{{ tab }}</button>
        }
      </div>
      <div class="dock-panel" id="dock-panel" role="tabpanel" [attr.aria-labelledby]="'dock-tab-' + active()" tabindex="0">
        @switch (active()) {
          @case ('Validation') {
            @if (diagnostics().length) {
              <ul>@for (item of diagnostics(); track item.code + item.nodeId + item.message) { <li>{{ item.message }}</li> }</ul>
            } @else { <p class="hint">No current rule warnings.</p> }
          }
          @case ('Paths') { <p class="hint">Select a path layer to edit its nodes.</p> }
          @default { <p class="hint">{{ active() }} tools are not available in this version yet.</p> }
        }
      </div>
    </section>`,
})
export class ExpertDock {
  readonly diagnostics = input<RuleDiagnostic[]>([]);
  readonly tabs = DOCK_TABS;
  readonly active = signal<DockTab>('Paths');

  onKeydown(event: KeyboardEvent): void {
    const index = DOCK_TABS.indexOf(this.active());
    const last = DOCK_TABS.length - 1;
    const next = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
    if (next < 0) return;
    event.preventDefault();
    this.active.set(DOCK_TABS[next]!);
    const tablist = event.currentTarget as HTMLElement;
    queueMicrotask(() => (tablist.querySelector(`#dock-tab-${DOCK_TABS[next]}`) as HTMLElement | null)?.focus());
  }
}

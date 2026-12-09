import { Component, ViewEncapsulation, computed, input, output, signal } from '@angular/core';
import { ChoiceStyles } from './choice-styles.js';
import type { NodeUpdateOp, PathSegmentEditV1 } from '@iconforge/commands';
import { quantize, type PathDataV1, type SceneNodeV1, type SegmentV1, type StrokeV1 } from '@iconforge/project-model';
import { convertSegmentEdits, deleteNodeEdits, insertNodeEdits, movePointEdits, pathAnchors, setClosedEdits, setPointEdits,
  type PathAnchorView, type PathPointRef } from '@iconforge/editor-core';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import type { ProposalProvider } from '@iconforge/recipes';
import { SvgEditor, type SourceApply } from './svg-editor.js';
import { ValidationDock, type DockDiagnostic } from './validation-dock.js';
import { FontLab } from './font-lab.js';
import { RecipePanel } from './recipe-panel.js';
import { ComponentsPanel, VariantsPanel, type PanelHost } from './component-panels.js';
import { evaluateNumber, fieldOps, inspectorGroups, type NumericField } from './expert-inspector.js';
import { StarField, StarInput } from '@star-ng/ui/field';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarRadio, StarRadioGroup } from '@star-ng/ui/radio';
import { IconForgeIcon } from './icons.generated.js';
import { LazyIcon } from './icons-lazy.generated.js';
import { IfTooltip } from './tooltip.js';

/**
 * Expert mode panels. Loaded through `@defer`, so the shell stays inside its budget and Beginner never downloads them.
 * They only emit typed `node.update` operations; the host dispatches them as one journalled command each.
 */
@Component({
  selector: 'iconforge-expert-inspector',
  imports: [StarField, StarInput],
  template: `
    <section class="expert-inspector" aria-label="Expert inspector">
      <h2>Exact values</h2>
      @if (node(); as current) {
        @for (group of groups(); track group.title; let gi = $index) {
          <h3>{{ group.title }}</h3>
          @if (group.reason) { <p class="hint" [id]="'expert-reason-' + gi">{{ group.reason }}</p> }
          <div class="numeric-fields">
            @for (field of group.fields; track field.key) {
              <star-field [label]="field.label">
                <input starInput size="sm" type="text" inputmode="decimal" autocomplete="off" [attr.data-field]="field.key" [value]="field.value"
                  [disabled]="field.disabled || !editable()" [readOnly]="busy()"
                  [ariaDescribedBy]="group.reason ? 'expert-reason-' + gi + ' expert-help' : 'expert-help'"
                  (keydown)="onKeydown(field, $event)" (change)="onChange(field, $event)">
              </star-field>
            }
          </div>
        }
        @if (paint(); as p) {
          <div class="numeric-fields">
            @if (p.fillable) {
              <star-field label="Fill" for="expert-fill">
                <select id="expert-fill" class="star-input star-input--sm" [value]="p.fill" (change)="onFill($event)" [disabled]="!editable()">
                  <option value="none">None</option><option value="currentColor">Current color</option><option value="color">Colour</option>
                </select>
              </star-field>
              @if (p.fill === 'color') {
                <star-field label="Fill colour" for="expert-fill-colour">
                  <input id="expert-fill-colour" class="color-input" type="color" [value]="p.fillColor" (change)="onFillColor($event)" [disabled]="!editable()">
                </star-field>
              }
            }
            @if (p.stroke) {
              <star-field label="Stroke cap" for="expert-stroke-cap">
                <select id="expert-stroke-cap" class="star-input star-input--sm" [value]="p.stroke.cap" (change)="onStroke('cap', $event)" [disabled]="!editable()">
                  <option value="butt">Butt</option><option value="round">Round</option><option value="square">Square</option>
                </select>
              </star-field>
              <star-field label="Stroke join" for="expert-stroke-join">
                <select id="expert-stroke-join" class="star-input star-input--sm" [value]="p.stroke.join" (change)="onStroke('join', $event)" [disabled]="!editable()">
                  <option value="miter">Miter</option><option value="round">Round</option><option value="bevel">Bevel</option>
                </select>
              </star-field>
            }
            @if (p.fillRule) {
              <star-field label="Fill rule" for="expert-fill-rule">
                <select id="expert-fill-rule" class="star-input star-input--sm" [value]="p.fillRule" (change)="onFillRule($event)" [disabled]="!editable()">
                  <option value="nonzero">Non-zero</option><option value="evenodd">Even-odd</option>
                </select>
              </star-field>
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

const DOCK_TABS = ['SVG', 'Paths', 'Components', 'Variants', 'Font', 'Preview', 'Validation', 'Recipe'] as const;
type DockTab = (typeof DOCK_TABS)[number];
export interface PathEditRequest { edits: PathSegmentEditV1[]; next: PathPointRef | null }
const PART_LABEL = { anchor: 'Node', in: 'Incoming handle', out: 'Outgoing handle' } as const;
const SEGMENT_LABEL = { L: 'Line', Q: 'Quadratic curve', C: 'Cubic curve' } as const;

@Component({
  selector: 'iconforge-expert-dock',
  styleUrl: './expert-panels.scss',
  encapsulation: ViewEncapsulation.None,
  imports: [ChoiceStyles, SvgEditor, ValidationDock, ComponentsPanel, VariantsPanel, FontLab, RecipePanel, StarButton, StarIconTemplate, StarField, StarInput, StarRadio, StarRadioGroup, IconForgeIcon, LazyIcon, IfTooltip],
  template: `
    <iconforge-choice-styles />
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
            @defer (on immediate) {
              <iconforge-validation-dock [diagnostics]="diagnostics()" [editable]="diagnosticsEditable()"
                (select)="selectDiagnostic.emit($event)" (fix)="fixDiagnostic.emit($event)" />
            } @placeholder { <p class="hint">Loading diagnostics…</p> }
          }
          @case ('Components') {
            @defer (on immediate) {
              <iconforge-components-panel [project]="sourceProject()" [icon]="sourceIcon()" [selected]="selectedNode()"
                [selectedCount]="selectedCount()" [editable]="sourceEditable() && !variantMode()" [host]="host()" [variantMode]="variantMode()" />
            } @placeholder { <p class="hint">Loading components…</p> }
          }
          @case ('Variants') {
            @defer (on immediate) {
              <iconforge-variants-panel [icon]="sourceIcon()" [editable]="sourceEditable()" [writable]="sourceEditable()"
                [editingId]="editingVariantId()" [host]="host()" />
            } @placeholder { <p class="hint">Loading variants…</p> }
          }
          @case ('Font') {
            @defer (on immediate) {
              <iconforge-font-lab [project]="sourceProject()" [editable]="sourceEditable()" [host]="host()" />
            } @placeholder { <p class="hint">Loading Font Lab…</p> }
          }
          @case ('Recipe') {
            @defer (on immediate) {
              <iconforge-recipe-panel [project]="sourceProject()" [icon]="sourceIcon()" [editable]="sourceEditable() && !variantMode()" [host]="host()"
                [stored]="recipe()" [providers]="providers()" />
            } @placeholder { <p class="hint">Loading recipes…</p> }
          }
          @case ('SVG') {
            @defer (on immediate) {
              <iconforge-svg-editor [project]="sourceProject()" [icon]="sourceIcon()" [editable]="sourceEditable()" (apply)="sourceApply.emit($event)" />
            } @placeholder { <p class="hint">Loading the SVG editor…</p> }
          }
          @case ('Paths') {
            @if (path(); as data) {
              <div class="path-editor">
                <div class="path-nodes" role="group" aria-label="Path nodes" aria-describedby="path-keys">
                  @for (view of anchors(); track view.subpath + ':' + view.anchor) {
                    <star-button class="path-node" [class.active]="isChosen(view)" variant="secondary" size="sm" [attr.data-anchor]="view.subpath + ',' + view.anchor"
                      [pt]="{ nativeButton: { attrs: { 'aria-pressed': isChosen(view) ? 'true' : 'false' } } }"
                      (pressed)="choose(view)" (keydown)="onNodeKeydown(view, $event)">
                      {{ data.length > 1 ? 'Subpath ' + (view.subpath + 1) + ' · ' : '' }}Node {{ view.anchor + 1 }} ({{ view.at[0] }}, {{ view.at[1] }})
                    </star-button>
                  }
                </div>
                <div class="path-tools">
                  @if (chosen(); as ref) {
                    <div class="path-part">
                      <span id="path-part-label" class="path-part-label">Edit</span>
                      <star-radio-group ariaLabelledBy="path-part-label" name="path-part" orientation="horizontal" size="sm" [value]="ref.part" (valueChange)="onPart($event)">
                        @for (part of parts; track part) {
                          <star-radio [value]="part" [disabled]="!hasPart(part)">{{ partLabel[part] }}</star-radio>
                        }
                      </star-radio-group>
                    </div>
                    <div class="numeric-fields">
                      <star-field [label]="partLabel[ref.part] + ' X'">
                        <input starInput size="sm" type="text" inputmode="decimal" autocomplete="off" [value]="point()?.[0]"
                          [disabled]="!editable()" (change)="setCoordinate(0, $event)" (keydown.enter)="setCoordinate(0, $event)">
                      </star-field>
                      <star-field [label]="partLabel[ref.part] + ' Y'">
                        <input starInput size="sm" type="text" inputmode="decimal" autocomplete="off" [value]="point()?.[1]"
                          [disabled]="!editable()" (change)="setCoordinate(1, $event)" (keydown.enter)="setCoordinate(1, $event)">
                      </star-field>
                      <star-field label="Segment after this node" for="path-segment-kind">
                        <select id="path-segment-kind" class="star-input star-input--sm" [disabled]="!editable() || !segmentAfter()" (change)="convert($event)">
                          @if (!segmentAfter()) { <option value="">None (last node)</option> }
                          @for (kind of kinds; track kind) {
                            <option [value]="kind" [selected]="segmentAfter()?.k === kind">{{ segmentLabel[kind] }}</option>
                          }
                        </select>
                      </star-field>
                    </div>
                    <div class="path-actions" role="group" aria-label="Path node actions">
                      <star-button variant="secondary" iconOnly ariaLabel="Add node after" ifTooltip="Add node after" ifTooltipKeys="+" (pressed)="addNode()" [disabled]="!editable() || !segmentAfter()"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template></star-button>
                      <star-button variant="secondary" iconOnly ariaLabel="Delete node" ifTooltip="Delete node" ifTooltipKeys="Delete" (pressed)="deleteNode()" [disabled]="!editable() || nodeCount() < 3"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template></star-button>
                      <star-button variant="secondary" iconOnly [ariaLabel]="closed() ? 'Open path' : 'Close path'" [ifTooltip]="closed() ? 'Open path' : 'Close path'" (pressed)="toggleClosed()" [disabled]="!editable()"><ng-template starIcon="icon">@if (closed()) { <if-lazy-icon name="link-simple-break" /> } @else { <if-lazy-icon name="link-simple" /> }</ng-template></star-button>
                    </div>
                  } @else {
                    <p class="hint">Choose a node to edit it.</p>
                    <div class="path-actions" role="group" aria-label="Path node actions">
                      <star-button variant="secondary" iconOnly [ariaLabel]="closed() ? 'Open path' : 'Close path'" [ifTooltip]="closed() ? 'Open path' : 'Close path'" (pressed)="toggleClosed()" [disabled]="!editable()"><ng-template starIcon="icon">@if (closed()) { <if-lazy-icon name="link-simple-break" /> } @else { <if-lazy-icon name="link-simple" /> }</ng-template></star-button>
                    </div>
                  }
                  @if (locked()) { <p class="hint">Unlock this layer to edit its nodes.</p> }
                  <p class="hint" id="path-keys">On a chosen node: arrow keys move it by 0.5 (Shift: 5), Delete removes it,
                    Plus adds a node after it. Drag nodes and handles on the canvas; each drag is one undo step.</p>
                </div>
              </div>
            } @else { <p class="hint">{{ variantMode() ? 'Path nodes cannot be edited while a variant is being edited. Finish the variant first.' : 'Select a path layer to edit its nodes.' }}</p> }
          }
          @default { <p class="hint">{{ active() }} tools are not available in this version yet.</p> }
        }
      </div>
    </section>`,
})
export class ExpertDock {
  readonly diagnostics = input<DockDiagnostic[]>([]);
  readonly diagnosticsEditable = input(false);
  readonly selectedNode = input<SceneNodeV1 | null>(null);
  readonly selectedCount = input(0);
  readonly editingVariantId = input<string | null>(null);
  readonly variantMode = input(false);
  readonly host = input<PanelHost | null>(null);
  readonly selectDiagnostic = output<DockDiagnostic>();
  readonly fixDiagnostic = output<DockDiagnostic>();
  readonly path = input<PathDataV1 | null>(null);
  readonly point$ = input<PathPointRef | null>(null, { alias: 'point' });
  readonly editable = input(false);
  readonly locked = input(false);
  readonly sourceProject = input<ProjectV1 | null>(null);
  readonly sourceIcon = input<IconV1 | null>(null);
  readonly sourceEditable = input(false);
  readonly recipe = input<unknown>(null);
  readonly providers = input<ProposalProvider[]>([]);
  readonly sourceApply = output<SourceApply>();
  readonly pathEdit = output<PathEditRequest>();
  readonly pointChange = output<PathPointRef | null>();
  readonly failed = output<string>();
  readonly tabs = DOCK_TABS;
  readonly parts = ['anchor', 'in', 'out'] as const;
  readonly kinds = ['L', 'Q', 'C'] as const;
  readonly partLabel = PART_LABEL;
  readonly segmentLabel = SEGMENT_LABEL;
  readonly active = signal<DockTab>('Paths');
  readonly anchors = computed(() => { const path = this.path(); return path ? pathAnchors(path) : []; });
  readonly chosen = computed(() => this.point$());
  readonly view = computed(() => {
    const ref = this.chosen();
    return ref ? this.anchors().find(view => view.subpath === ref.subpath && view.anchor === ref.anchor) ?? null : null;
  });
  readonly point = computed(() => {
    const ref = this.chosen();
    const view = this.view();
    return ref && view ? (ref.part === 'anchor' ? view.at : view[ref.part]) ?? null : null;
  });
  readonly segmentAfter = computed(() => {
    const ref = this.chosen();
    return ref ? this.path()?.[ref.subpath]?.segments[ref.anchor] ?? null : null;
  });
  readonly nodeCount = computed(() => {
    const ref = this.chosen();
    const subpath = ref ? this.path()?.[ref.subpath] : undefined;
    return subpath ? subpath.segments.length + 1 : 0;
  });
  readonly closed = computed(() => this.path()?.[this.chosen()?.subpath ?? 0]?.closed ?? false);

  isChosen(view: PathAnchorView): boolean {
    const ref = this.chosen();
    return Boolean(ref && ref.subpath === view.subpath && ref.anchor === view.anchor);
  }

  hasPart(part: PathPointRef['part']): boolean { return part === 'anchor' || Boolean(this.view()?.[part]); }

  choose(view: PathAnchorView): void { this.pointChange.emit({ subpath: view.subpath, anchor: view.anchor, part: 'anchor' }); }

  onPart(value: unknown): void { if (value === 'anchor' || value === 'in' || value === 'out') this.choosePart(value); }

  choosePart(part: PathPointRef['part']): void {
    const ref = this.chosen();
    if (ref) this.pointChange.emit({ ...ref, part });
  }

  private edit(build: () => PathSegmentEditV1[], next: PathPointRef | null = this.chosen()): void {
    if (!this.editable()) return;
    try {
      const edits = build();
      if (edits.length) this.pathEdit.emit({ edits, next });
    } catch (error) { this.failed.emit(pathMessage(error)); }
  }

  onNodeKeydown(view: PathAnchorView, event: KeyboardEvent): void {
    const path = this.path();
    if (!path) return;
    if (!this.isChosen(view)) {
      if (event.key === 'Enter' || event.key === ' ') return;
      if (!event.key.startsWith('Arrow') && event.key !== 'Delete' && event.key !== 'Backspace' && event.key !== '+') return;
      this.choose(view);
    }
    const ref = this.isChosen(view) ? this.chosen()! : { subpath: view.subpath, anchor: view.anchor, part: 'anchor' as const };
    const step = event.shiftKey ? 5 : 0.5;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (delta) { event.preventDefault(); this.edit(() => movePointEdits(path, ref, delta[0]!, delta[1]!), ref); return; }
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); this.deleteNode(ref); return; }
    if (event.key === '+') { event.preventDefault(); this.addNode(ref); }
  }

  setCoordinate(axis: 0 | 1, event: Event): void {
    const path = this.path();
    const ref = this.chosen();
    const current = this.point();
    const input = event.target as HTMLInputElement;
    if (!path || !ref || !current) return;
    const value = evaluateNumber(input.value);
    if (value === null) { this.failed.emit('Enter a number or an arithmetic expression'); input.value = String(current[axis]); return; }
    const at: [number, number] = [current[0], current[1]];
    at[axis] = quantize(value);
    if (at[axis] === current[axis]) return;
    this.edit(() => setPointEdits(path, ref, at));
  }

  convert(event: Event): void {
    const path = this.path();
    const ref = this.chosen();
    const kind = (event.target as HTMLSelectElement).value as SegmentV1['k'];
    if (path && ref && (kind === 'L' || kind === 'Q' || kind === 'C')) {
      this.edit(() => convertSegmentEdits(path, ref.subpath, ref.anchor, kind), { ...ref, part: 'anchor' });
    }
  }

  addNode(ref = this.chosen()): void {
    const path = this.path();
    if (path && ref) this.edit(() => insertNodeEdits(path, ref.subpath, ref.anchor), { subpath: ref.subpath, anchor: ref.anchor + 1, part: 'anchor' });
  }

  deleteNode(ref = this.chosen()): void {
    const path = this.path();
    if (path && ref) this.edit(() => deleteNodeEdits(path, ref.subpath, ref.anchor),
      { subpath: ref.subpath, anchor: Math.max(0, ref.anchor - 1), part: 'anchor' });
  }

  toggleClosed(): void {
    const path = this.path();
    const subpath = this.chosen()?.subpath ?? 0;
    if (path) this.edit(() => setClosedEdits(path, subpath, !this.closed()));
  }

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

function pathMessage(error: unknown): string {
  const code = error instanceof Error ? error.message : String(error);
  return code === 'path.node.minimum' ? 'A path needs at least two nodes.'
    : code === 'path.point.not-found' ? 'That node or handle no longer exists.' : code;
}

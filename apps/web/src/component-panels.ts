import { Component, computed, input, signal } from '@angular/core';
import type { ComponentV1, IconV1, ParamValueV1, ProjectV1, SceneNodeV1, VariantV1 } from '@iconforge/project-model';
import type { BrowserWorkspace } from './workspace.js';
import { FIELD_LABEL, addBinding, addParameter, bindableNodes, componentMessage, freeFields, instancesOf, overrideSummary, parseArgument,
  removeBinding, removeParameter, setParameterDefault, slugName, unboundParameters, variantLabel, type BindingField, type ComponentParameter } from './components-model.js';

/** Runs a workspace action as one journalled command (the App's busy/error handling wraps it). */
export interface PanelHost { run(action: (workspace: BrowserWorkspace) => Promise<void>): void }

const STYLES = ['', 'outline', 'filled', 'duotone'] as const;

/**
 * Components dock (SC §4). Every button is one journalled command: `component.add`, `component.update`,
 * `component.remove`, `component.instantiate`, or `node.update` with `setArguments` for a selected instance. Every
 * parameter is created together with a binding, because an unbound parameter cannot render or export.
 */
@Component({
  selector: 'iconforge-components-panel',
  template: `
    <section class="component-panel" aria-label="Components" data-components-panel>
      <div class="panel-row">
        <label>New component name <input #newName type="text" maxlength="64" autocomplete="off"></label>
        <button type="button" (click)="create(newName)" [disabled]="!editable() || !selectedCount()">Create from selection</button>
      </div>
      <p class="hint" id="component-create-hint">{{ selectedCount() ? 'Copies the selected layers into a new component; the icon is unchanged.' : 'Select one or more layers to create a component.' }}</p>
      @if (instanceNode(); as instance) {
        <fieldset class="instance-args">
          <legend>Selected instance of {{ nameOf(instance.componentId) }}</legend>
          @for (parameter of parametersOf(instance.componentId); track parameter.name) {
            <label>{{ parameter.name }}
              @if (parameter.type === 'boolean') {
                <input type="checkbox" [attr.data-arg]="parameter.name" [checked]="argOf(instance, parameter) === true" [disabled]="!editable()">
              } @else {
                <input type="text" inputmode="decimal" [attr.data-arg]="parameter.name" [value]="argOf(instance, parameter)" [disabled]="!editable()">
              }
            </label>
          }
          <button type="button" (click)="applyArguments(instance)" [disabled]="!editable() || !parametersOf(instance.componentId).length">Apply arguments</button>
        </fieldset>
      }
      @if (components().length) {
        <div class="component-picker" role="group" aria-label="Components in this project">
          @for (item of components(); track item.id) {
            <button type="button" [attr.aria-pressed]="item.id === current()?.id" (click)="choose(item.id)">{{ item.name }}
              ({{ count(item.id) }} {{ count(item.id) === 1 ? 'instance' : 'instances' }})</button>
          }
        </div>
      } @else { <p class="hint">No components yet.</p> }
      @if (current(); as component) {
        <fieldset class="component-edit">
          <legend>Component {{ component.name }}</legend>
          <div class="panel-row">
            <label>Name <input #renameField type="text" maxlength="64" [value]="component.name" [disabled]="!editable()"></label>
            <button type="button" (click)="rename(component, renameField.value)" [disabled]="!editable()">Rename</button>
            <button type="button" (click)="remove(component)" [disabled]="!editable() || count(component.id) > 0"
              [attr.aria-describedby]="count(component.id) ? 'component-remove-reason' : null">Remove component</button>
          </div>
          @if (count(component.id)) { <p class="hint" id="component-remove-reason">Placed instances use this component; delete them to remove it.</p> }
          <h4>Parameters</h4>
          @if (component.parameters.length) {
            <ul class="parameter-list">
              @for (parameter of component.parameters; track parameter.name) {
                <li>
                  <span class="param-name">{{ parameter.name }} ({{ parameter.type }}{{ limits(parameter) }})</span>
                  @if (parameter.type === 'boolean') {
                    <label>Default <input type="checkbox" [checked]="parameter.default === true" [disabled]="!editable()"
                      (change)="setDefault(component, parameter, $any($event.target).checked)"></label>
                  } @else {
                    <label>Default <input type="text" inputmode="decimal" [value]="parameter.default" [disabled]="!editable()"
                      (change)="setDefault(component, parameter, $any($event.target).value)"></label>
                  }
                  <button type="button" [attr.aria-label]="'Remove parameter ' + parameter.name" [disabled]="!editable()"
                    (click)="dropParameter(component, parameter)">Remove</button>
                </li>
              }
            </ul>
            <h4>Bindings</h4>
            <ul class="binding-list">
              @for (binding of component.bindings ?? []; track binding.parameter + binding.nodeId + binding.field) {
                <li>{{ binding.parameter }} → {{ nodeLabel(component, binding.nodeId) }} · {{ fieldLabel(binding.field) }}
                  <button type="button" [attr.aria-label]="'Remove binding of ' + binding.parameter + ' to ' + nodeLabel(component, binding.nodeId)"
                    [disabled]="!editable()" (click)="dropBinding(component, binding)">Remove</button></li>
              }
            </ul>
          } @else { <p class="hint">No parameters: every instance looks the same. Add one to vary a stroke width, a radius or visibility.</p> }
          <fieldset class="parameter-form">
            <legend>Add parameter</legend>
            <label>Parameter name <input #paramName type="text" maxlength="32" autocomplete="off"></label>
            <label>Type
              <select (change)="newType.set($any($event.target).value)"><option value="number">Number</option><option value="boolean">Boolean</option></select>
            </label>
            <label>Target layer
              <select #target (change)="newTarget.set(target.value)">
                @for (item of targets(); track item.id) { <option [value]="item.id" [selected]="item.id === targetId()">{{ item.label }}</option> }
              </select>
            </label>
            <label>Target field
              <select #field>@for (item of fields(); track item) { <option [value]="item">{{ fieldLabel(item) }}</option> }</select>
            </label>
            <label [hidden]="newType() !== 'number'">Default <input #def type="text" inputmode="decimal" value="1"></label>
            <label [hidden]="newType() !== 'number'">Minimum <input #min type="text" inputmode="decimal" placeholder="none"></label>
            <label [hidden]="newType() !== 'number'">Maximum <input #max type="text" inputmode="decimal" placeholder="none"></label>
            <label [hidden]="newType() !== 'boolean'">Default on <input #flag type="checkbox" checked></label>
            <button type="button" [disabled]="!editable() || !targets().length"
              (click)="newParameter(component, paramName, field.value, newType() === 'number' ? def.value : flag.checked, min.value, max.value)">Add parameter</button>
            @if (!targets().length) { <p class="hint">No layer in this component can take a {{ newType() }} parameter yet.</p> }
          </fieldset>
          @if (component.parameters.length) {
            <fieldset class="parameter-form">
              <legend>Bind a parameter to another layer</legend>
              <label>Parameter
                <select #bindParam (change)="bindName.set(bindParam.value)">
                  @for (parameter of component.parameters; track parameter.name) { <option [value]="parameter.name" [selected]="parameter.name === bindingName()">{{ parameter.name }}</option> }
                </select>
              </label>
              <label>Target layer
                <select #bindTarget (change)="bindNode.set(bindTarget.value)">
                  @for (item of bindTargets(); track item.id) { <option [value]="item.id" [selected]="item.id === bindingNodeId()">{{ item.label }}</option> }
                </select>
              </label>
              <label>Target field
                <select #bindField>@for (item of bindFields(); track item) { <option [value]="item">{{ fieldLabel(item) }}</option> }</select>
              </label>
              <button type="button" [disabled]="!editable() || !bindTargets().length"
                (click)="bind(component, bindParam.value, bindTarget.value, bindField.value)">Bind</button>
            </fieldset>
          }
          <fieldset class="parameter-form">
            <legend>Insert into {{ icon()?.name ?? 'the icon' }}</legend>
            @for (parameter of component.parameters; track parameter.name) {
              <label>{{ parameter.name }}
                @if (parameter.type === 'boolean') { <input type="checkbox" [attr.data-insert]="parameter.name" [checked]="parameter.default === true"> }
                @else { <input type="text" inputmode="decimal" [attr.data-insert]="parameter.name" [value]="parameter.default"> }
              </label>
            }
            <button type="button" (click)="insert(component)" [disabled]="!editable() || !icon() || !!insertReason(component)"
              [attr.aria-describedby]="insertReason(component) ? 'component-insert-reason' : null">Insert instance</button>
            @if (insertReason(component); as reason) { <p class="hint" id="component-insert-reason">{{ reason }}</p> }
          </fieldset>
        </fieldset>
      }
      <p class="hint" role="status" aria-live="polite">{{ message() }}</p>
    </section>`,
})
export class ComponentsPanel {
  readonly project = input<ProjectV1 | null>(null);
  readonly icon = input<IconV1 | null>(null);
  readonly selected = input<SceneNodeV1 | null>(null);
  readonly selectedCount = input(0);
  readonly editable = input(false);
  readonly host = input<PanelHost | null>(null);
  readonly variantMode = input(false);
  readonly message = signal('');
  readonly chosenId = signal<string | null>(null);
  readonly newType = signal<'number' | 'boolean'>('number');
  readonly newTarget = signal('');
  readonly bindName = signal('');
  readonly bindNode = signal('');
  readonly components = computed(() => this.project()?.components ?? []);
  readonly current = computed(() => this.components().find(item => item.id === this.chosenId()) ?? this.components()[0] ?? null);
  readonly instanceNode = computed(() => { const node = this.selected(); return node?.type === 'instance' ? node : null; });
  readonly targets = computed(() => {
    const component = this.current();
    return component ? bindableNodes(component).filter(item => freeFields(component, item.id, item.node, this.newType()).length) : [];
  });
  readonly targetId = computed(() => this.targets().some(item => item.id === this.newTarget()) ? this.newTarget() : this.targets()[0]?.id ?? '');
  readonly fields = computed((): BindingField[] => {
    const component = this.current();
    const target = this.targets().find(item => item.id === this.targetId());
    return component && target ? freeFields(component, target.id, target.node, this.newType()) : [];
  });
  readonly bindingName = computed(() => this.current()?.parameters.some(item => item.name === this.bindName()) ? this.bindName() : this.current()?.parameters[0]?.name ?? '');
  readonly bindTargets = computed(() => {
    const component = this.current();
    const type = component?.parameters.find(item => item.name === this.bindingName())?.type;
    return component && type ? bindableNodes(component).filter(item => freeFields(component, item.id, item.node, type).length) : [];
  });
  readonly bindingNodeId = computed(() => this.bindTargets().some(item => item.id === this.bindNode()) ? this.bindNode() : this.bindTargets()[0]?.id ?? '');
  readonly bindFields = computed((): BindingField[] => {
    const component = this.current();
    const type = component?.parameters.find(item => item.name === this.bindingName())?.type;
    const target = this.bindTargets().find(item => item.id === this.bindingNodeId());
    return component && type && target ? freeFields(component, target.id, target.node, type) : [];
  });

  fieldLabel(field: BindingField): string { return FIELD_LABEL[field]; }
  choose(id: string): void { this.chosenId.set(id); this.message.set(''); }
  count(componentId: string): number { const project = this.project(); return project ? instancesOf(project, componentId).length : 0; }
  nameOf(componentId: string): string { return this.components().find(item => item.id === componentId)?.name ?? 'a component'; }
  parametersOf(componentId: string): ComponentParameter[] { return this.components().find(item => item.id === componentId)?.parameters ?? []; }
  nodeLabel(component: ComponentV1, nodeId: string): string { return bindableNodes(component).find(item => item.id === nodeId)?.label ?? 'Layer'; }
  limits(parameter: ComponentParameter): string {
    return parameter.min === undefined && parameter.max === undefined ? '' : `, ${parameter.min ?? '…'} to ${parameter.max ?? '…'}`;
  }
  argOf(instance: Extract<SceneNodeV1, { type: 'instance' }>, parameter: ComponentParameter): ParamValueV1 { return instance.arguments[parameter.name] ?? parameter.default; }
  insertReason(component: ComponentV1): string {
    const unbound = unboundParameters(component);
    return this.variantMode() ? 'Finish editing the variant before inserting a component.'
      : unbound.length ? `Bind ${unbound.join(', ')} before inserting.` : '';
  }

  /** Runs one workspace action; validation errors from the pure helpers are shown in place and nothing is journalled. */
  private act(build: (workspace: BrowserWorkspace) => Promise<void>, done = ''): void {
    this.message.set('');
    try { this.host()?.run(async workspace => { await build(workspace); this.message.set(done); }); }
    catch (error) { this.message.set(componentMessage(error)); }
  }

  /** Builds the next component synchronously (errors stay local), then journals it as `component.update`. */
  private change(build: () => ComponentV1, done: string): void {
    this.message.set('');
    try {
      const next = build();
      this.act(workspace => workspace.saveComponent(next), done);
    } catch (error) { this.message.set(componentMessage(error)); }
  }

  create(field: HTMLInputElement): void {
    this.act(async workspace => { await workspace.createComponentFromSelection(field.value); field.value = ''; }, 'Component created. Add parameters, then insert instances.');
  }
  rename(component: ComponentV1, raw: string): void { this.change(() => ({ ...component, name: slugName(raw, 'Component name') }), 'Component renamed.'); }
  remove(component: ComponentV1): void { this.act(workspace => workspace.removeComponent(component.id), 'Component removed.'); }

  setDefault(component: ComponentV1, parameter: ComponentParameter, raw: string | boolean): void {
    this.change(() => {
      const value = parseArgument(parameter, raw);
      if (parameter.type === 'number' && typeof value === 'number' && ((parameter.min !== undefined && value < parameter.min) || (parameter.max !== undefined && value > parameter.max))) {
        throw new TypeError('The default must stay within the limits');
      }
      return setParameterDefault(component, parameter.name, value);
    }, 'Default updated.');
  }

  newParameter(component: ComponentV1, nameField: HTMLInputElement, field: string, def: string | boolean, min: string, max: string): void {
    this.change(() => {
      const type = this.newType();
      const probe: ComponentParameter = { name: nameField.value, type, default: type === 'boolean' ? false : 0 };
      if (type === 'number') {
        const lower = min.trim() ? parseArgument({ ...probe }, min) : undefined;
        const upper = max.trim() ? parseArgument({ ...probe }, max) : undefined;
        if (lower !== undefined && upper !== undefined && lower > upper) throw new TypeError('Minimum must not exceed maximum');
        if (lower !== undefined) probe.min = lower as number;
        if (upper !== undefined) probe.max = upper as number;
      }
      probe.default = parseArgument(probe, def);
      const next = addParameter(component, probe, { nodeId: this.targetId(), field: field as BindingField });
      nameField.value = '';
      return next;
    }, 'Parameter added and bound.');
  }

  dropParameter(component: ComponentV1, parameter: ComponentParameter): void {
    const project = this.project();
    if (project && instancesOf(project, component.id).some(({ node }) => parameter.name in node.arguments)) {
      this.message.set('An instance holds an argument for this parameter. Reset that instance first.');
      return;
    }
    this.change(() => removeParameter(component, parameter.name), 'Parameter removed.');
  }

  bind(component: ComponentV1, parameter: string, nodeId: string, field: string): void {
    this.change(() => addBinding(component, { parameter, nodeId, field: field as BindingField }), 'Binding added.');
  }

  dropBinding(component: ComponentV1, binding: NonNullable<ComponentV1['bindings']>[number]): void {
    this.change(() => removeBinding(component, binding), 'Binding removed.');
  }

  private readArguments(selector: string, parameters: ComponentParameter[], root: HTMLElement | null): Record<string, ParamValueV1> {
    const values: Record<string, ParamValueV1> = {};
    for (const parameter of parameters) {
      const field = root?.querySelector<HTMLInputElement>(`[${selector}="${parameter.name}"]`);
      if (!field) continue;
      values[parameter.name] = parseArgument(parameter, parameter.type === 'boolean' ? field.checked : field.value);
    }
    return values;
  }

  insert(component: ComponentV1): void {
    this.message.set('');
    try {
      const args = this.readArguments('data-insert', component.parameters, document.querySelector('[data-components-panel]'));
      this.act(workspace => workspace.insertComponent(component.id, args), 'Instance inserted and selected.');
    } catch (error) { this.message.set(componentMessage(error)); }
  }

  applyArguments(instance: Extract<SceneNodeV1, { type: 'instance' }>): void {
    this.message.set('');
    try {
      const args = this.readArguments('data-arg', this.parametersOf(instance.componentId), document.querySelector('.instance-args'));
      this.act(workspace => workspace.updateSelectedNode([{ op: 'setArguments', arguments: args }]), 'Arguments applied.');
    } catch (error) { this.message.set(componentMessage(error)); }
  }
}

/**
 * Variants dock (SC §4). Adding, renaming and removing are `variant.add`, `variant.update` and `variant.remove`.
 * "Edit geometry" shows the variant on the canvas; the numeric inspector then writes each edit as a `replaceNode`
 * override through `variant.update` instead of changing the base icon, and "Reset to base" drops a layer's override.
 */
@Component({
  selector: 'iconforge-variants-panel',
  template: `
    <section class="variant-panel" aria-label="Variants" data-variants-panel>
      <fieldset class="parameter-form">
        <legend>Add variant</legend>
        <label>Name <input #name type="text" maxlength="64" autocomplete="off"></label>
        <label>Style <select #style>@for (item of styles; track item) { <option [value]="item">{{ item || 'Any' }}</option> }</select></label>
        <label>Size <input #size type="text" inputmode="numeric" placeholder="none"></label>
        <label>State <input #state type="text" maxlength="32" placeholder="none"></label>
        <button type="button" (click)="add(name, style.value, size.value, state.value)"
          [disabled]="!editable() || !icon() || editing()">Add variant</button>
      </fieldset>
      @if (!icon()?.variants?.length) { <p class="hint">This icon has no variants. A variant overrides layers of the base icon.</p> }
      <ul class="variant-list">
        @for (variant of icon()?.variants ?? []; track variant.id) {
          <li [attr.data-variant]="variant.name">
            <span class="variant-name">{{ label(variant) }}</span>
            <button type="button" [attr.aria-pressed]="variant.id === editing()?.id" [attr.aria-label]="(variant.id === editing()?.id ? 'Stop editing ' : 'Edit geometry of ') + variant.name"
              [disabled]="!writable()" (click)="toggle(variant)">{{ variant.id === editing()?.id ? 'Done editing' : 'Edit geometry' }}</button>
            <button type="button" [attr.aria-label]="'Remove variant ' + variant.name" [disabled]="!editable() || (!!editing() && variant.id !== editing()?.id)"
              (click)="remove(variant)">Remove</button>
          </li>
        }
      </ul>
      @if (editing(); as variant) {
        <fieldset class="variant-edit">
          <legend>Editing {{ variant.name }}</legend>
          <p class="hint">The canvas shows this variant. Select a layer and use the exact values in the inspector; only this variant changes.
            Path nodes and the Beginner controls are unavailable until you finish.</p>
          <div class="panel-row">
            <label>Name <input #renameField type="text" maxlength="64" [value]="variant.name" [disabled]="!editable()"></label>
            <label>Style <select #restyle [disabled]="!editable()">@for (item of styles; track item) { <option [value]="item" [selected]="item === (variant.dimensions.style ?? '')">{{ item || 'Any' }}</option> }</select></label>
            <label>Size <input #resize type="text" inputmode="numeric" [value]="variant.dimensions.size ?? ''" [disabled]="!editable()"></label>
            <label>State <input #restate type="text" maxlength="32" [value]="variant.dimensions.state ?? ''" [disabled]="!editable()"></label>
            <button type="button" (click)="update(variant, renameField.value, restyle.value, resize.value, restate.value)" [disabled]="!editable()">Save details</button>
          </div>
          <h4>Overrides</h4>
          @if (overrides().length) {
            <ul class="override-list">
              @for (item of overrides(); track item.nodeId) {
                <li>{{ item.label }}: {{ item.ops }}
                  <button type="button" [attr.aria-label]="'Reset ' + item.label + ' to base'" [disabled]="!editable()" (click)="reset(variant, item.nodeId)">Reset to base</button></li>
              }
            </ul>
          } @else { <p class="hint">No overrides yet: this variant matches the base icon.</p> }
          <div class="panel-row">
            <button type="button" (click)="undo()" [disabled]="!writable()">Undo</button>
            <button type="button" (click)="redo()" [disabled]="!writable()">Redo</button>
          </div>
        </fieldset>
      }
      <p class="hint" role="status" aria-live="polite">{{ message() }}</p>
    </section>`,
})
export class VariantsPanel {
  readonly icon = input<IconV1 | null>(null);
  readonly editable = input(false);
  readonly writable = input(false);
  readonly editingId = input<string | null>(null);
  readonly host = input<PanelHost | null>(null);
  readonly message = signal('');
  readonly styles = STYLES;
  readonly editing = computed(() => this.icon()?.variants.find(variant => variant.id === this.editingId()) ?? null);
  readonly overrides = computed(() => { const variant = this.editing(); const icon = this.icon(); return variant && icon ? overrideSummary(variant, icon) : []; });

  label(variant: VariantV1): string { return variantLabel(variant); }

  private dimensions(style: string, size: string, state: string): VariantV1['dimensions'] {
    const dimensions: VariantV1['dimensions'] = {};
    if (style) dimensions.style = style as 'outline' | 'filled' | 'duotone';
    if (size.trim()) {
      const value = Number(size);
      if (!Number.isInteger(value) || value < 1 || value > 1024) throw new TypeError('Size must be a whole number from 1 to 1024');
      dimensions.size = value;
    }
    if (state.trim()) dimensions.state = state.trim();
    return dimensions;
  }

  private act(build: (workspace: BrowserWorkspace) => Promise<void>, done: string): void {
    this.message.set('');
    this.host()?.run(async workspace => { await build(workspace); this.message.set(done); });
  }

  add(nameField: HTMLInputElement, style: string, size: string, state: string): void {
    this.message.set('');
    try { const dimensions = this.dimensions(style, size, state); this.act(async workspace => { await workspace.addVariant(nameField.value, dimensions); nameField.value = ''; }, 'Variant added. Edit its geometry next.'); }
    catch (error) { this.message.set(componentMessage(error)); }
  }

  update(variant: VariantV1, name: string, style: string, size: string, state: string): void {
    this.message.set('');
    try {
      const next = { ...variant, name: slugName(name, 'Variant name'), dimensions: this.dimensions(style, size, state) };
      this.act(workspace => workspace.saveVariant(next), 'Variant saved.');
    } catch (error) { this.message.set(componentMessage(error)); }
  }

  remove(variant: VariantV1): void { this.act(workspace => workspace.removeVariant(variant.id), 'Variant removed.'); }
  toggle(variant: VariantV1): void {
    this.act(async workspace => { workspace.editingVariantId = workspace.editingVariantId === variant.id ? null : variant.id; workspace.selection.clear(); },
      variant.id === this.editingId() ? 'Back to the base icon.' : `Editing ${variant.name}.`);
  }
  reset(variant: VariantV1, nodeId: string): void {
    this.act(workspace => workspace.saveVariant({ ...variant, overrides: variant.overrides.filter(override => override.nodeId !== nodeId) }), 'Layer reset to base.');
  }
  undo(): void { this.act(workspace => workspace.undo(), 'Undone.'); }
  redo(): void { this.act(workspace => workspace.redo(), 'Redone.'); }
}

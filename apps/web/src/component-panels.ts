import { Component, computed, input, signal } from '@angular/core';
import type { ComponentV1, IconV1, ParamValueV1, ProjectV1, SceneNodeV1, VariantV1 } from '@iconforge/project-model';
import { StarButton } from '@star-ng/ui/button';
import { StarCheckbox } from '@star-ng/ui/checkbox';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarField, StarInput } from '@star-ng/ui/field';
import { IconForgeIcon } from './icons.generated.js';
import { LazyIcon } from './icons-lazy.generated.js';
import { IfTooltip } from './tooltip.js';
import type { BrowserWorkspace } from './workspace.js';
import { FIELD_LABEL, addBinding, addParameter, bindableNodes, componentMessage, freeFields, instancesOf, overrideSummary, parseArgument,
  removeBinding, removeParameter, setParameterDefault, slugName, unboundParameters, variantLabel, type BindingField, type ComponentParameter } from './components-model.js';

/** Runs a workspace action as one journalled command (the App's busy/error handling wraps it). */
export interface PanelHost { run(action: (workspace: BrowserWorkspace) => Promise<void>): void }

const STYLES = ['', 'outline', 'filled', 'duotone'] as const;
/** The star-ng controls, icon component and tooltip the Expert dock panels share (ADR-029 R3). */
const PANEL_CONTROLS = [StarButton, StarIconTemplate, StarField, StarInput, StarCheckbox, IconForgeIcon, LazyIcon, IfTooltip] as const;
const VARIANT_CONTROLS = [StarButton, StarIconTemplate, StarField, StarInput, StarCheckbox, IconForgeIcon, IfTooltip] as const;

/**
 * Components dock (SC §4). Every button is one journalled command: `component.add`, `component.update`,
 * `component.remove`, `component.instantiate`, or `node.update` with `setArguments` for a selected instance. Every
 * parameter is created together with a binding, because an unbound parameter cannot render or export.
 */
@Component({
  selector: 'iconforge-components-panel',
  imports: [PANEL_CONTROLS],
  template: `
    <section class="component-panel" aria-label="Components" data-components-panel>
      <div class="panel-row">
        <star-field label="New component name">
          <input starInput size="sm" #newName type="text" maxlength="64" autocomplete="off">
        </star-field>
        <star-button variant="primary" (pressed)="create(newName)" [disabled]="!editable() || !selectedCount()"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Create from selection</star-button>
      </div>
      <p class="hint" id="component-create-hint">{{ selectedCount() ? 'Copies the selected layers into a new component; the icon is unchanged.' : 'Select one or more layers to create a component.' }}</p>
      @if (instanceNode(); as instance) {
        <fieldset class="instance-args">
          <legend>Selected instance of {{ nameOf(instance.componentId) }}</legend>
          @for (parameter of parametersOf(instance.componentId); track parameter.name) {
            @if (parameter.type === 'boolean') {
              <star-checkbox size="sm" [pt]="{ input: { attrs: { 'data-arg': parameter.name } } }" [checked]="argOf(instance, parameter) === true" [disabled]="!editable()">{{ parameter.name }}</star-checkbox>
            } @else {
              <star-field [label]="parameter.name">
                <input starInput size="sm" type="text" inputmode="decimal" [attr.data-arg]="parameter.name" [value]="argOf(instance, parameter)" [disabled]="!editable()">
              </star-field>
            }
          }
          <star-button variant="primary" (pressed)="applyArguments(instance)" [disabled]="!editable() || !parametersOf(instance.componentId).length"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply arguments</star-button>
        </fieldset>
      }
      @if (components().length) {
        <div class="component-picker" role="group" aria-label="Components in this project">
          @for (item of components(); track item.id) {
            <star-button size="sm" variant="secondary" [class.active]="item.id === current()?.id" [pt]="{ nativeButton: { attrs: { 'aria-pressed': item.id === current()?.id ? 'true' : 'false' } } }"
              (pressed)="choose(item.id)">{{ item.name }}
              ({{ count(item.id) }} {{ count(item.id) === 1 ? 'instance' : 'instances' }})</star-button>
          }
        </div>
      } @else { <p class="hint">No components yet.</p> }
      @if (current(); as component) {
        <fieldset class="component-edit">
          <legend>Component {{ component.name }}</legend>
          <div class="panel-row">
            <star-field label="Name">
              <input starInput size="sm" #renameField type="text" maxlength="64" [value]="component.name" [disabled]="!editable()">
            </star-field>
            <star-button variant="secondary" (pressed)="rename(component, renameField.value)" [disabled]="!editable()"><ng-template starIcon="icon"><if-icon name="pencil-simple" /></ng-template>Rename</star-button>
            <star-button variant="secondary" (pressed)="remove(component)" [disabled]="!editable() || count(component.id) > 0"
              [pt]="{ nativeButton: { attrs: { 'aria-describedby': count(component.id) ? 'component-remove-reason' : null } } }"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template>Remove component</star-button>
          </div>
          @if (count(component.id)) { <p class="hint" id="component-remove-reason">Placed instances use this component; delete them to remove it.</p> }
          <h4>Parameters</h4>
          @if (component.parameters.length) {
            <ul class="parameter-list">
              @for (parameter of component.parameters; track parameter.name) {
                <li>
                  <span class="param-name">{{ parameter.name }} ({{ parameter.type }}{{ limits(parameter) }})</span>
                  @if (parameter.type === 'boolean') {
                    <star-checkbox size="sm" [checked]="parameter.default === true" [disabled]="!editable()"
                      (change)="setDefault(component, parameter, $any($event.target).checked)">Default</star-checkbox>
                  } @else {
                    <star-field label="Default">
                      <input starInput size="sm" type="text" inputmode="decimal" [value]="parameter.default" [disabled]="!editable()"
                        (change)="setDefault(component, parameter, $any($event.target).value)">
                    </star-field>
                  }
                  <star-button variant="secondary" size="sm" iconOnly [ariaLabel]="'Remove parameter ' + parameter.name" [ifTooltip]="'Remove parameter ' + parameter.name" [disabled]="!editable()"
                    (pressed)="dropParameter(component, parameter)"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template></star-button>
                </li>
              }
            </ul>
            <h4>Bindings</h4>
            <ul class="binding-list">
              @for (binding of component.bindings ?? []; track binding.parameter + binding.nodeId + binding.field) {
                <li>{{ binding.parameter }} → {{ nodeLabel(component, binding.nodeId) }} · {{ fieldLabel(binding.field) }}
                  <star-button variant="secondary" size="sm" iconOnly [ariaLabel]="'Remove binding of ' + binding.parameter + ' to ' + nodeLabel(component, binding.nodeId)"
                    [ifTooltip]="'Remove binding of ' + binding.parameter + ' to ' + nodeLabel(component, binding.nodeId)"
                    [disabled]="!editable()" (pressed)="dropBinding(component, binding)"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template></star-button></li>
              }
            </ul>
          } @else { <p class="hint">No parameters: every instance looks the same. Add one to vary a stroke width, a radius or visibility.</p> }
          <fieldset class="parameter-form">
            <legend>Add parameter</legend>
            <star-field label="Parameter name">
              <input starInput size="sm" #paramName type="text" maxlength="32" autocomplete="off">
            </star-field>
            <star-field label="Type" for="component-param-type">
              <select id="component-param-type" class="star-input star-input--sm" (change)="newType.set($any($event.target).value)"><option value="number">Number</option><option value="boolean">Boolean</option></select>
            </star-field>
            <star-field label="Target layer" for="component-param-target">
              <select id="component-param-target" class="star-input star-input--sm" #target (change)="newTarget.set(target.value)">
                @for (item of targets(); track item.id) { <option [value]="item.id" [selected]="item.id === targetId()">{{ item.label }}</option> }
              </select>
            </star-field>
            <star-field label="Target field" for="component-param-field">
              <select id="component-param-field" class="star-input star-input--sm" #field>@for (item of fields(); track item) { <option [value]="item">{{ fieldLabel(item) }}</option> }</select>
            </star-field>
            <star-field label="Default" [hidden]="newType() !== 'number'"><input starInput size="sm" #def type="text" inputmode="decimal" value="1"></star-field>
            <star-field label="Minimum" [hidden]="newType() !== 'number'"><input starInput size="sm" #min type="text" inputmode="decimal" placeholder="none"></star-field>
            <star-field label="Maximum" [hidden]="newType() !== 'number'"><input starInput size="sm" #max type="text" inputmode="decimal" placeholder="none"></star-field>
            <star-checkbox size="sm" #flag [hidden]="newType() !== 'boolean'" [checked]="true">Default on</star-checkbox>
            <star-button variant="primary" [disabled]="!editable() || !targets().length"
              (pressed)="newParameter(component, paramName, field.value, newType() === 'number' ? def.value : flag.checked(), min.value, max.value)"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Add parameter</star-button>
            @if (!targets().length) { <p class="hint">No layer in this component can take a {{ newType() }} parameter yet.</p> }
          </fieldset>
          @if (component.parameters.length) {
            <fieldset class="parameter-form">
              <legend>Bind a parameter to another layer</legend>
              <star-field label="Parameter" for="component-bind-param">
                <select id="component-bind-param" class="star-input star-input--sm" #bindParam (change)="bindName.set(bindParam.value)">
                  @for (parameter of component.parameters; track parameter.name) { <option [value]="parameter.name" [selected]="parameter.name === bindingName()">{{ parameter.name }}</option> }
                </select>
              </star-field>
              <star-field label="Target layer" for="component-bind-target">
                <select id="component-bind-target" class="star-input star-input--sm" #bindTarget (change)="bindNode.set(bindTarget.value)">
                  @for (item of bindTargets(); track item.id) { <option [value]="item.id" [selected]="item.id === bindingNodeId()">{{ item.label }}</option> }
                </select>
              </star-field>
              <star-field label="Target field" for="component-bind-field">
                <select id="component-bind-field" class="star-input star-input--sm" #bindField>@for (item of bindFields(); track item) { <option [value]="item">{{ fieldLabel(item) }}</option> }</select>
              </star-field>
              <star-button variant="secondary" [disabled]="!editable() || !bindTargets().length"
                (pressed)="bind(component, bindParam.value, bindTarget.value, bindField.value)"><ng-template starIcon="icon"><if-lazy-icon name="link-simple" /></ng-template>Bind</star-button>
            </fieldset>
          }
          <fieldset class="parameter-form">
            <legend>Insert into {{ icon()?.name ?? 'the icon' }}</legend>
            @for (parameter of component.parameters; track parameter.name) {
              @if (parameter.type === 'boolean') { <star-checkbox size="sm" [pt]="{ input: { attrs: { 'data-insert': parameter.name } } }" [checked]="parameter.default === true">{{ parameter.name }}</star-checkbox> }
              @else {
                <star-field [label]="parameter.name">
                  <input starInput size="sm" type="text" inputmode="decimal" [attr.data-insert]="parameter.name" [value]="parameter.default">
                </star-field>
              }
            }
            <star-button variant="primary" (pressed)="insert(component)" [disabled]="!editable() || !icon() || !!insertReason(component)"
              [pt]="{ nativeButton: { attrs: { 'aria-describedby': insertReason(component) ? 'component-insert-reason' : null } } }"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Insert instance</star-button>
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
  imports: [VARIANT_CONTROLS],
  template: `
    <section class="variant-panel" aria-label="Variants" data-variants-panel>
      <fieldset class="parameter-form">
        <legend>Add variant</legend>
        <star-field label="Name"><input starInput size="sm" #name type="text" maxlength="64" autocomplete="off"></star-field>
        <star-field label="Style" for="variant-add-style"><select id="variant-add-style" class="star-input star-input--sm" #style>@for (item of styles; track item) { <option [value]="item">{{ item || 'Any' }}</option> }</select></star-field>
        <star-field label="Size"><input starInput size="sm" #size type="text" inputmode="numeric" placeholder="none"></star-field>
        <star-field label="State"><input starInput size="sm" #state type="text" maxlength="32" placeholder="none"></star-field>
        <star-checkbox size="sm" [checked]="addMaster()" (change)="addMaster.set($any($event.target).checked)">Optical-size master (PNG and ICO use it near its size)</star-checkbox>
        <star-button variant="primary" (pressed)="add(name, style.value, size.value, state.value)"
          [disabled]="!editable() || !icon() || editing()"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Add variant</star-button>
      </fieldset>
      @if (!icon()?.variants?.length) { <p class="hint">This icon has no variants. A variant overrides layers of the base icon.</p> }
      <ul class="variant-list">
        @for (variant of icon()?.variants ?? []; track variant.id) {
          <li [attr.data-variant]="variant.name">
            <span class="variant-name">{{ label(variant) }}</span>
            <star-button variant="secondary" size="sm" [pt]="{ nativeButton: { attrs: { 'aria-pressed': variant.id === editing()?.id ? 'true' : 'false' } } }"
              [ariaLabel]="(variant.id === editing()?.id ? 'Stop editing ' : 'Edit geometry of ') + variant.name"
              [disabled]="!writable()" (pressed)="toggle(variant)"><ng-template starIcon="icon">@if (variant.id === editing()?.id) { <if-icon name="check" /> } @else { <if-icon name="pencil-simple" /> }</ng-template>{{ variant.id === editing()?.id ? 'Done editing' : 'Edit geometry' }}</star-button>
            <star-button variant="secondary" size="sm" iconOnly [ariaLabel]="'Remove variant ' + variant.name" [ifTooltip]="'Remove variant ' + variant.name" [disabled]="!editable() || (!!editing() && variant.id !== editing()?.id)"
              (pressed)="remove(variant)"><ng-template starIcon="icon"><if-icon name="trash" /></ng-template></star-button>
          </li>
        }
      </ul>
      @if (editing(); as variant) {
        <fieldset class="variant-edit">
          <legend>Editing {{ variant.name }}</legend>
          <p class="hint">The canvas shows this variant. Select a layer and use the exact values in the inspector; only this variant changes.
            Path nodes and the Beginner controls are unavailable until you finish.</p>
          <div class="panel-row">
            <star-field label="Name"><input starInput size="sm" #renameField type="text" maxlength="64" [value]="variant.name" [disabled]="!editable()"></star-field>
            <star-field label="Style" for="variant-edit-style"><select id="variant-edit-style" class="star-input star-input--sm" #restyle [disabled]="!editable()">@for (item of styles; track item) { <option [value]="item" [selected]="item === (variant.dimensions.style ?? '')">{{ item || 'Any' }}</option> }</select></star-field>
            <star-field label="Size"><input starInput size="sm" #resize type="text" inputmode="numeric" [value]="variant.dimensions.size ?? ''" [disabled]="!editable()"></star-field>
            <star-field label="State"><input starInput size="sm" #restate type="text" maxlength="32" [value]="variant.dimensions.state ?? ''" [disabled]="!editable()"></star-field>
            <star-checkbox size="sm" [checked]="!!variant.opticalMaster" (change)="editMaster.set($any($event.target).checked)" [disabled]="!editable()">Optical-size master</star-checkbox>
            <star-button variant="primary" (pressed)="update(variant, renameField.value, restyle.value, resize.value, restate.value)" [disabled]="!editable()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Save details</star-button>
          </div>
          <h4>Overrides</h4>
          @if (overrides().length) {
            <ul class="override-list">
              @for (item of overrides(); track item.nodeId) {
                <li>{{ item.label }}: {{ item.ops }}
                  <star-button variant="secondary" size="sm" [ariaLabel]="'Reset ' + item.label + ' to base'" [disabled]="!editable()" (pressed)="reset(variant, item.nodeId)"><ng-template starIcon="icon"><if-icon name="arrow-counter-clockwise" /></ng-template>Reset to base</star-button></li>
              }
            </ul>
          } @else { <p class="hint">No overrides yet: this variant matches the base icon.</p> }
          <div class="panel-row" role="group" aria-label="Variant history">
            <star-button variant="secondary" iconOnly ariaLabel="Undo" ifTooltip="Undo" (pressed)="undo()" [disabled]="!writable()"><ng-template starIcon="icon"><if-icon name="arrow-u-up-left" /></ng-template></star-button>
            <star-button variant="secondary" iconOnly ariaLabel="Redo" ifTooltip="Redo" (pressed)="redo()" [disabled]="!writable()"><ng-template starIcon="icon"><if-icon name="arrow-u-up-right" /></ng-template></star-button>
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
  readonly addMaster = signal(false);
  /** The edit form's master checkbox once touched; untouched, the variant keeps its stored flag. */
  readonly editMaster = signal<boolean | null>(null);
  readonly styles = STYLES;
  readonly editing = computed(() => this.icon()?.variants.find(variant => variant.id === this.editingId()) ?? null);
  readonly overrides = computed(() => { const variant = this.editing(); const icon = this.icon(); return variant && icon ? overrideSummary(variant, icon) : []; });

  label(variant: VariantV1): string { return variantLabel(variant); }

  private dimensions(style: string, size: string, state: string, master = false): VariantV1['dimensions'] {
    if (master && (style || state.trim() || !size.trim())) throw new TypeError('An optical-size master has a size and no style or state');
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
    const master = this.addMaster();
    try {
      const dimensions = this.dimensions(style, size, state, master);
      this.act(async workspace => { await workspace.addVariant(nameField.value, dimensions, master); nameField.value = ''; this.addMaster.set(false); },
        master ? 'Optical-size master added. Redraw it for its size next.' : 'Variant added. Edit its geometry next.'); }
    catch (error) { this.message.set(componentMessage(error)); }
  }

  update(variant: VariantV1, name: string, style: string, size: string, state: string): void {
    this.message.set('');
    try {
      const master = this.editMaster() ?? !!variant.opticalMaster;
      const { opticalMaster: _flag, ...rest } = variant;
      const next: VariantV1 = { ...rest, name: slugName(name, 'Variant name'), dimensions: this.dimensions(style, size, state, master),
        ...(master ? { opticalMaster: true as const } : {}) };
      this.act(async workspace => { await workspace.saveVariant(next); this.editMaster.set(null); }, 'Variant saved.');
    } catch (error) { this.message.set(componentMessage(error)); }
  }

  remove(variant: VariantV1): void { this.act(workspace => workspace.removeVariant(variant.id), 'Variant removed.'); }
  toggle(variant: VariantV1): void {
    this.editMaster.set(null);
    this.act(async workspace => { workspace.editingVariantId = workspace.editingVariantId === variant.id ? null : variant.id; workspace.selection.clear(); },
      variant.id === this.editingId() ? 'Back to the base icon.' : `Editing ${variant.name}.`);
  }
  reset(variant: VariantV1, nodeId: string): void {
    this.act(workspace => workspace.saveVariant({ ...variant, overrides: variant.overrides.filter(override => override.nodeId !== nodeId) }), 'Layer reset to base.');
  }
  undo(): void { this.act(workspace => workspace.undo(), 'Undone.'); }
  redo(): void { this.act(workspace => workspace.redo(), 'Redone.'); }
}

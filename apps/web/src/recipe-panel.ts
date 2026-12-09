import { Component, computed, input, signal } from '@angular/core';
import { serializeIconSvg } from '@iconforge/export-svg';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { MAX_INSTRUCTION_CHARS, MAX_PROPOSAL_BYTES, ProposalError, RecipeError, assertRecipe, evaluateRecipe, proposalRequest, reviewProposal,
  type IconRecipeV1, type ProposalProvider, type ProposalReview } from '@iconforge/recipes';
import type { PanelHost } from './component-panels.js';
import { StarButton } from '@star-ng/ui/button';
import { StarCheckbox } from '@star-ng/ui/checkbox';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarField, StarInput } from '@star-ng/ui/field';
import { IconForgeIcon } from './icons.generated.js';
import { LazyIcon } from './icons-lazy.generated.js';
import { FocusReturn } from './focus-return.js';
import { uuidV7, type RecipeConfirmation, type RecipeSpec } from './workspace.js';

const SAMPLE: IconRecipeV1 = { version: 1, canvas: { width: 24, height: 24 }, style: 'outline',
  parameters: { stroke: 1.75, radius: 2 },
  nodes: [{ type: 'document', id: 'body', x: 4, y: 2, width: 16, height: 20, radius: '$radius' },
    { type: 'medicalCross', id: 'cross', cx: 12, cy: 13, size: 6 }],
  paint: { stroke: 'currentColor', strokeWidth: '$stroke', lineCap: 'round', lineJoin: 'round' } };

const MESSAGES: Record<string, string> = {
  'proposal.not-text': 'The proposal must be text.',
  'proposal.too-large': `A proposal is limited to ${MAX_PROPOSAL_BYTES / 1024} KiB.`,
  'proposal.not-json': 'The proposal is not valid JSON. Only JSON recipes are accepted; prose and YAML are not.',
  'proposal.not-object': 'The proposal must be a JSON object.',
  'proposal.envelope': 'The proposal envelope is malformed.',
  'proposal.canvas-change': 'The proposal changes the canvas. Proposals that modify an icon must keep its size.',
  'proposal.component-unknown': 'The proposal uses a component this project does not have.',
  'recipe.schema': 'The recipe does not match the recipe schema.',
};

/** Human text for a validation failure; the code is stable, the detail is our own validator output (never project content). */
export function recipeProblem(error: unknown): string {
  if (error instanceof ProposalError || error instanceof RecipeError) {
    return error.code === 'recipe.schema' ? `${MESSAGES[error.code]} ${error.message.slice('recipe.schema: '.length)}` : MESSAGES[error.code] ?? error.message;
  }
  return error instanceof SyntaxError ? 'The recipe is not valid JSON.' : 'The recipe could not be read.';
}

interface Shot { label: string; url: string }
interface ParameterRow { name: string; kind: 'number' | 'boolean'; value: number | boolean; min?: number; max?: number }
interface Pending { review: ProposalReview; spec: RecipeSpec; confirmation: RecipeConfirmation | null }

const literal = (value: unknown): value is number => typeof value === 'number';

/**
 * Recipe tab (ICON_RECIPE; WU-41). A recipe is a declarative JSON document. This panel edits it, shows the live quantized
 * evaluation, and creates or updates an icon as one journalled command. AI proposals enter only as text (pasted, or from a
 * provider the host registered): they are schema-validated and evaluated before any preview exists, shown as a diff, and
 * applied only when the person confirms, as an `ai-proposal` command that is one undo step. Nothing here executes the text;
 * every value is rendered as text content.
 */
@Component({
  selector: 'iconforge-recipe-panel',
  imports: [StarButton, StarCheckbox, StarIconTemplate, StarField, StarInput, IconForgeIcon, LazyIcon],
  template: `
    <section class="recipe-panel" aria-label="Recipe editor" data-recipe-panel>
      @if (!project()) { <p class="hint">Open a project to use recipes.</p> } @else {
        <p class="hint" id="recipe-intro">A recipe describes an icon with named parameters. Changing a parameter regenerates only the geometry that uses it.
          {{ hasRecipe() ? 'This icon was made from a recipe.' : 'This icon is plain geometry; a recipe creates a separate icon.' }}</p>
        <star-field label="Recipe (JSON)" for="recipe-source">
          <textarea id="recipe-source" starInput class="recipe-source" rows="10" spellcheck="false" autocomplete="off" autocapitalize="off"
            [value]="text()" [invalid]="problem() !== ''" [touched]="true" ariaDescribedBy="recipe-status recipe-intro" (input)="onText($event)"></textarea>
        </star-field>
        <div id="recipe-status" role="status" aria-live="polite">
          @if (problem(); as message) { <p class="hint recipe-problem">{{ message }}</p> } @else { <p class="hint">The recipe is valid.</p> }
        </div>
        @if (rows().length) {
          <fieldset class="recipe-params">
            <legend>Parameters</legend>
            @for (row of rows(); track row.name) {
              @if (row.kind === 'boolean') {
                <star-checkbox size="sm" [pt]="{ input: { attrs: { 'data-param': row.name } } }" [checked]="row.value === true"
                  (change)="setParameter(row.name, $any($event.target).checked)">{{ row.name }}</star-checkbox>
              } @else {
                <star-field [label]="row.name">
                  <input starInput size="sm" type="number" step="any" [attr.min]="row.min ?? null" [attr.max]="row.max ?? null" [value]="row.value" [attr.data-param]="row.name"
                    (change)="setParameter(row.name, $any($event.target).valueAsNumber)">
                </star-field>
              }
            }
          </fieldset>
        }
        <div class="recipe-shots" role="group" aria-label="Recipe previews">
          @for (shot of shots(); track shot.label) {
            <figure><img [src]="shot.url" [alt]="shot.label" width="96" height="96"><figcaption>{{ shot.label }}</figcaption></figure>
          }
        </div>
        <div class="panel-row">
          <star-button variant="primary" (pressed)="update()" [disabled]="!editable() || !valid() || !hasRecipe() || !changed()"
            [pt]="{ nativeButton: { attrs: { 'aria-describedby': hasRecipe() ? null : 'recipe-update-reason' } } }"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Update this icon</star-button>
          <star-field label="New icon name"><input starInput size="sm" #newName type="text" maxlength="64" autocomplete="off" value="recipe-icon"></star-field>
          <star-button variant="secondary" (pressed)="create(newName.value)" [disabled]="!editable() || !valid()"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Create icon from recipe</star-button>
          <star-button variant="secondary" (pressed)="reset()" [disabled]="!dirty()"><ng-template starIcon="icon"><if-icon name="arrow-counter-clockwise" /></ng-template>Revert edits</star-button>
        </div>
        @if (!hasRecipe()) { <p class="hint" id="recipe-update-reason">Update is available for icons that were created from a recipe.</p> }

        <fieldset class="recipe-ai">
          <legend>AI proposal</legend>
          <p class="hint" id="recipe-ai-help">Proposals are data. Paste a proposal below (a JSON recipe, or an envelope with a rationale). It is validated and
            previewed here first; nothing changes until you apply it, and applying is one undo step. Nothing is sent anywhere unless you choose a provider.</p>
          <star-field label="Proposal text" for="recipe-proposal">
            <textarea id="recipe-proposal" starInput rows="5" spellcheck="false" autocomplete="off" ariaDescribedBy="recipe-ai-help" [value]="proposalText()"
              (input)="proposalText.set($any($event.target).value)"></textarea>
          </star-field>
          @if (!hasRecipe()) {
            <star-field label="Name if the proposal creates an icon"><input starInput size="sm" type="text" maxlength="64" autocomplete="off" [value]="proposalName()"
              (input)="proposalName.set($any($event.target).value)"></star-field>
          }
          <div class="panel-row">
            <star-button variant="primary" (pressed)="review($event)" [disabled]="!proposalText().trim()"><ng-template starIcon="icon"><if-lazy-icon name="magnifying-glass" /></ng-template>Review proposal</star-button>
            @if (pending()) { <star-button variant="secondary" (pressed)="discard()"><ng-template starIcon="icon"><if-icon name="x" /></ng-template>Discard proposal</star-button> }
          </div>
          @if (providers().length) {
            <fieldset class="recipe-provider">
              <legend>Ask a provider</legend>
              <star-field label="Provider" for="recipe-provider">
                <select id="recipe-provider" class="star-input star-input--sm" #providerChoice (change)="provider.set(providerChoice.value)">
                  @for (item of providers(); track item.id) { <option [value]="item.id" [selected]="item.id === provider()">{{ item.label }}</option> }
                </select>
              </star-field>
              <star-field label="What should change?"><input starInput size="sm" #instruction type="text" [maxLength]="instructionLimit" autocomplete="off"
                (input)="asked.set(instruction.value)"></star-field>
              <p class="hint">This exact request is what the provider receives:</p>
              <pre class="recipe-request" tabindex="0" aria-label="Request that will be sent to the provider">{{ request() }}</pre>
              <star-button variant="primary" (pressed)="ask()" [disabled]="asking() || !asked().trim()"><ng-template starIcon="icon"><if-lazy-icon name="paper-plane-tilt" /></ng-template>{{ asking() ? 'Waiting for the provider…' : 'Send request' }}</star-button>
            </fieldset>
          } @else {
            <p class="hint">No AI provider is configured. IconForge sends nothing to any service by default.</p>
          }
          <div id="recipe-proposal-status" role="status" aria-live="polite">
            @if (proposalProblem(); as message) { <p class="hint recipe-problem" data-proposal-error>{{ message }}</p> }
          </div>
          @if (pending(); as item) {
            <section class="recipe-review" aria-label="Proposal preview" data-proposal-review>
              <h4>Proposal preview</h4>
              @if (item.review.rationale) { <p data-rationale>{{ item.review.rationale }}</p> }
              <ul class="recipe-changes" aria-label="Changes in this proposal">
                @for (change of item.review.changes; track change.scope + change.id) { <li>{{ change.summary }}</li> }
                @empty { <li>No recipe changes.</li> }
              </ul>
              <p class="hint">{{ geometrySummary(item) }}</p>
              <p class="hint">{{ item.spec.target.kind === 'update' ? 'Applying updates this icon.' : 'Applying creates a new icon named ' + createdName(item) + '.' }}</p>
              <div class="panel-row">
                <star-button variant="primary" (pressed)="apply(item)" [disabled]="!editable() || !item.confirmation"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply proposal</star-button>
              </div>
            </section>
          }
        </fieldset>
      }
    </section>`,
})
export class RecipePanel {
  readonly project = input<ProjectV1 | null>(null);
  readonly icon = input<IconV1 | null>(null);
  readonly editable = input(false);
  readonly host = input<PanelHost | null>(null);
  /** The icon's stored recipe (untrusted data until validated here). */
  readonly stored = input<unknown>(null);
  readonly providers = input<ProposalProvider[]>([]);

  readonly instructionLimit = MAX_INSTRUCTION_CHARS;
  readonly edited = signal<string | null>(null);
  readonly proposalText = signal('');
  readonly proposalProblem = signal('');
  readonly pending = signal<Pending | null>(null);
  readonly provider = signal('');
  readonly asked = signal('');
  readonly asking = signal(false);
  private readonly iconNamespace = signal(uuidV7());

  readonly saved = computed<IconRecipeV1 | null>(() => {
    try { return this.icon()?.recipeRef === undefined ? null : assertRecipe(this.stored()); } catch { return null; }
  });
  readonly hasRecipe = computed(() => this.saved() !== null);
  readonly baseline = computed(() => JSON.stringify(this.saved() ?? SAMPLE, null, 2));
  readonly text = computed(() => this.edited() ?? this.baseline());
  readonly dirty = computed(() => this.edited() !== null && this.edited() !== this.baseline());
  readonly parsed = computed<{ recipe: IconRecipeV1; error: '' } | { recipe: null; error: string }>(() => {
    try { return { recipe: assertRecipe(JSON.parse(this.text())), error: '' }; } catch (error) { return { recipe: null, error: recipeProblem(error) }; }
  });
  readonly namespace = computed(() => this.icon()?.id ?? this.iconNamespace());
  readonly evaluation = computed(() => {
    const parsed = this.parsed();
    if (!parsed.recipe) return { evaluation: null, error: parsed.error };
    try { return { evaluation: evaluateRecipe(parsed.recipe, { idNamespace: this.namespace() }), error: '' }; }
    catch (error) { return { evaluation: null, error: recipeProblem(error) }; }
  });
  readonly problem = computed(() => this.evaluation().error);
  readonly valid = computed(() => this.evaluation().evaluation !== null);
  readonly changed = computed(() => this.text() !== this.baseline());
  readonly rows = computed<ParameterRow[]>(() => {
    const parameters = this.parsed().recipe?.parameters ?? {};
    return Object.entries(parameters).map(([name, parameter]): ParameterRow => {
      if (typeof parameter === 'boolean') return { name, kind: 'boolean', value: parameter };
      if (typeof parameter === 'number') return { name, kind: 'number', value: parameter };
      return parameter.type === 'boolean' ? { name, kind: 'boolean', value: parameter.default }
        : { name, kind: 'number', value: parameter.default as number, ...(literal(parameter.min) ? { min: parameter.min } : {}),
          ...(literal(parameter.max) ? { max: parameter.max } : {}) };
    });
  });
  readonly shots = computed<Shot[]>(() => {
    const shots: Shot[] = [];
    const current = this.icon();
    if (current && this.hasRecipe()) shots.push({ label: 'Current icon', url: this.svgUrl(current.viewBox, current.nodes) });
    const evaluation = this.evaluation().evaluation;
    if (evaluation) shots.push({ label: 'Recipe preview', url: this.svgUrl(evaluation.viewBox, evaluation.nodes) });
    const review = this.pending()?.review;
    if (review) shots.push({ label: 'Proposal preview', url: this.svgUrl(review.evaluation.viewBox, review.evaluation.nodes) });
    return shots;
  });
  readonly request = computed(() => JSON.stringify(proposalRequest(this.asked(), this.proposalBaseline()), null, 2));
  readonly proposalName = signal('proposed-icon');

  private proposalBaseline(): IconRecipeV1 | null { return this.saved(); }

  private svgUrl(viewBox: IconV1['viewBox'], nodes: IconV1['nodes']): string {
    const project = this.project();
    if (!project) return '';
    const icon: IconV1 = { id: this.namespace(), name: 'recipe-preview', aliases: [], tags: [], viewBox, nodes, variants: [],
      accessibility: { kind: 'decorative' }, provenanceIds: [] };
    try {
      const svg = serializeIconSvg({ ...project, icons: [icon] }, icon, { precision: 3, sizeAttrs: true, paintMode: 'resolved', metadata: false });
      return `data:image/svg+xml,${encodeURIComponent(svg.replaceAll('currentColor', '#1f2937'))}`;
    } catch { return ''; }
  }

  onText(event: Event): void { this.edited.set((event.target as HTMLTextAreaElement).value); }

  setParameter(name: string, value: number | boolean): void {
    const recipe = this.parsed().recipe;
    if (!recipe?.parameters || (typeof value === 'number' && !Number.isFinite(value))) return;
    const current = recipe.parameters[name];
    if (current === undefined) return;
    const next = structuredClone(recipe);
    next.parameters![name] = typeof current === 'object' ? { ...current, default: value } as typeof current : value as typeof current;
    this.edited.set(JSON.stringify(next, null, 2));
  }

  reset(): void { this.edited.set(null); }

  private spec(recipe: IconRecipeV1, target: RecipeSpec['target']): RecipeSpec {
    const evaluation = evaluateRecipe(recipe, { idNamespace: target.iconId });
    return { target, recipe: recipe as unknown as Record<string, unknown>, viewBox: evaluation.viewBox, nodes: evaluation.nodes };
  }

  update(): void {
    const recipe = this.parsed().recipe;
    const icon = this.icon();
    const host = this.host();
    if (!recipe || !icon || !host || !this.editable() || !this.valid()) return;
    host.run(async workspace => {
      await workspace.applyRecipe(this.spec(recipe, { kind: 'update', iconId: icon.id, recipeId: workspace.recipeIdFor(icon) }));
      this.edited.set(null);
    });
  }

  create(name: string): void {
    const recipe = this.parsed().recipe;
    const host = this.host();
    if (!recipe || !host || !this.editable() || !this.valid()) return;
    host.run(async workspace => {
      const iconId = workspace.newIconId();
      await workspace.applyRecipe(this.spec(recipe, { kind: 'create', iconId, recipeId: workspace.newIconId(), name }));
      this.edited.set(null);
    });
  }

  /** Where focus returns when the preview closes: its Discard and Apply buttons are removed with it. */
  private readonly previewFocus = new FocusReturn();

  /** Validate and preview a proposal; a rejected proposal never produces a preview. */
  review(origin?: Event): void {
    this.previewFocus.capture(origin);
    this.proposalProblem.set('');
    this.pending.set(null);
    const project = this.project();
    const host = this.host();
    if (!project || !host) return;
    const icon = this.hasRecipe() ? this.icon() : null;
    const iconId = icon?.id ?? this.iconNamespace();
    let review: ProposalReview;
    try {
      review = reviewProposal(this.proposalText(), { current: this.saved(), idNamespace: iconId, componentIds: project.components.map(component => component.id) });
    } catch (error) { this.proposalProblem.set(recipeProblem(error)); return; }
    const target: RecipeSpec['target'] = icon ? { kind: 'update', iconId: icon.id, recipeId: icon.recipeRef! }
      : { kind: 'create', iconId, recipeId: uuidV7(), name: this.proposalName() };
    const spec: RecipeSpec = { target, recipe: review.recipe as unknown as Record<string, unknown>, viewBox: review.evaluation.viewBox, nodes: review.evaluation.nodes };
    // The dispatcher's dry run is the confirmation record the later apply must cite (policy for the ai-proposal actor).
    host.run(async workspace => {
      if (target.kind === 'update') spec.target = { ...target, recipeId: workspace.recipeIdFor(this.icon()!) };
      this.pending.set({ review, spec, confirmation: workspace.previewRecipeProposal(spec) });
    });
  }

  createdName(item: Pending): string { return item.spec.target.kind === 'create' ? item.spec.target.name : ''; }

  geometrySummary(item: Pending): string {
    const count = (status: string): number => item.review.geometry.filter(change => change.status === status).length;
    return `Geometry: ${count('added')} added, ${count('changed')} changed, ${count('removed')} removed, `
      + `${item.review.evaluation.nodes.length - count('added') - count('changed')} unchanged.`;
  }

  apply(item: Pending): void {
    const host = this.host();
    const confirmation = item.confirmation;
    if (!host || !confirmation || !this.editable()) return;
    host.run(async workspace => {
      await workspace.confirmRecipeProposal(item.spec, confirmation);
      this.pending.set(null);
      // Applying clears the proposal text, which disables Review; the text box is where the next proposal goes.
      this.previewFocus.restore({ instead: () => document.getElementById('recipe-proposal') });
      this.proposalText.set('');
      this.edited.set(null);
    });
  }

  discard(): void { this.pending.set(null); this.proposalProblem.set(''); this.previewFocus.restore(); }

  /** Ask a registered provider; its reply is only ever text handed to `review`. */
  async ask(): Promise<void> {
    const provider = this.providers().find(item => item.id === this.provider()) ?? this.providers()[0];
    if (!provider || this.asking()) return;
    this.asking.set(true);
    this.proposalProblem.set('');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const reply = await provider.propose(proposalRequest(this.asked(), this.proposalBaseline()), { signal: controller.signal });
      this.proposalText.set(typeof reply === 'string' ? reply : '');
      this.review();
    } catch { this.proposalProblem.set('The provider did not return a proposal.'); }
    finally { clearTimeout(timer); this.asking.set(false); }
  }
}

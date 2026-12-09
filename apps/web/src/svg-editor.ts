import { Component, computed, effect, input, output, signal } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarField, StarInput } from '@star-ng/ui/field';
import { IconForgeIcon } from './icons.generated.js';
import { ImportError, parseSvgSourceInWorker, type ParsedSvgSource } from '@iconforge/import-svg';
import { serializeIconSource } from '@iconforge/export-svg';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { nodeIdList, reconcileNodes, sourceMessage, sourceOffset, sourceUnavailableReason } from './svg-source.js';

export interface SourceApply { source: string; idHints: string[]; viewBox: IconV1['viewBox']; nodes: IconV1['nodes'] }
interface Finding { code: string; text: string; line?: number; column?: number; severity: 'error' | 'info' }

const DEBOUNCE_MS = 300;

/**
 * Live SVG editor (UX Live SVG editor, SEC Live SVG source editor). The text is data: it is only ever bound to a
 * textarea value and parsed in the import worker, never inserted as markup. Edits parse after 300 ms of idle time;
 * invalid text produces inline line/column findings and cannot be applied, so the canvas is never touched. Apply
 * sends one `source.replaceIcon` through the host.
 */
@Component({
  selector: 'iconforge-svg-editor',
  imports: [StarButton, StarIconTemplate, StarField, StarInput, IconForgeIcon],
  template: `
    <section class="svg-editor" aria-label="SVG source editor">
      @if (unavailable(); as reason) { <p class="hint" role="status">{{ reason }}</p> }
      @else {
        <star-field label="SVG source" for="svg-source">
          <textarea id="svg-source" starInput #box class="svg-source" rows="10" spellcheck="false" autocomplete="off" autocapitalize="off"
            [value]="text()" [readOnly]="!editable()" [invalid]="state() === 'invalid'" [touched]="true"
            ariaDescribedBy="svg-source-status svg-source-help" (input)="onInput($event)"></textarea>
        </star-field>
        <div class="svg-actions">
          <star-button variant="primary" (pressed)="applyNow()" [disabled]="!canApply()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply to icon</star-button>
          <star-button variant="secondary" (pressed)="reset()" [disabled]="!dirty() && !stale()"><ng-template starIcon="icon"><if-icon name="arrow-counter-clockwise" /></ng-template>Revert to icon</star-button>
        </div>
        <div id="svg-source-status" role="status" aria-live="polite">
          @switch (state()) {
            @case ('parsing') { <p class="hint">Checking the source…</p> }
            @case ('valid') { <p class="hint">{{ dirty() ? 'The source is valid. Apply it to update the icon.' : 'The source matches the icon.' }}</p> }
            @case ('invalid') { <p class="hint">The source has problems, so nothing can be applied.</p> }
          }
          @if (stale()) { <p class="hint">The icon changed elsewhere. Revert to load the current icon before applying.</p> }
          <ul class="svg-findings">
            @for (finding of findings(); track $index) {
              <li [attr.data-severity]="finding.severity">
                @if (finding.line) {
                  <star-button variant="ghost" size="sm" class="link" (pressed)="goTo(finding)">Line {{ finding.line }}, column {{ finding.column }}</star-button>:
                }
                {{ finding.text }} ({{ finding.code }})
              </li>
            }
          </ul>
        </div>
        <p class="hint" id="svg-source-help">Each element carries a data-if-id hint that keeps layer identity when you edit; the hints are never exported.
          Edits are checked by the same importer as imported files.</p>
      }
    </section>`,
})
export class SvgEditor {
  readonly project = input<ProjectV1 | null>(null);
  readonly icon = input<IconV1 | null>(null);
  readonly editable = input(false);
  readonly apply = output<SourceApply>();
  readonly text = signal('');
  readonly baseline = signal('');
  readonly state = signal<'idle' | 'parsing' | 'valid' | 'invalid'>('idle');
  readonly findings = signal<Finding[]>([]);
  readonly stale = signal(false);
  private parsed: ParsedSvgSource | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sequence = 0;
  private loadedKey = '';
  /** Node ids sent with the last apply; the icon matching them means that apply landed. */
  private pending: string | null = null;
  readonly dirty = computed(() => this.text() !== this.baseline());
  readonly unavailable = computed(() => { const icon = this.icon(); return icon ? sourceUnavailableReason(icon) : 'Select an icon to edit its source.'; });
  readonly canApply = computed(() => this.editable() && this.dirty() && this.state() === 'valid' && !this.stale());

  constructor() {
    effect(() => {
      const project = this.project();
      const icon = this.icon();
      if (!project || !icon || sourceUnavailableReason(icon)) { this.baseline.set(''); this.text.set(''); this.loadedKey = ''; return; }
      const key = `${icon.id}:${project.revision}`;
      if (key === this.loadedKey) return;
      const sameIcon = this.loadedKey.startsWith(icon.id + ':');
      this.loadedKey = key;
      let generated: string;
      try { generated = serializeIconSource(project, icon); } catch { generated = ''; }
      const landed = this.pending !== null && JSON.stringify(nodeIdList(icon.nodes)) === this.pending;
      this.pending = null;
      if (!landed && sameIcon && this.dirty() && this.baseline() !== generated) { this.stale.set(true); return; }
      this.load(generated);
    });
  }

  private load(generated: string): void {
    clearTimeout(this.timer);
    this.sequence++;
    this.parsed = null;
    this.baseline.set(generated);
    this.text.set(generated);
    this.stale.set(false);
    this.state.set('idle');
    this.findings.set([]);
  }

  reset(): void {
    const project = this.project();
    const icon = this.icon();
    if (project && icon) this.load(serializeIconSource(project, icon));
  }

  onInput(event: Event): void {
    if (!(event.target instanceof HTMLTextAreaElement) || !this.editable()) return;
    this.text.set(event.target.value);
    this.parsed = null;
    clearTimeout(this.timer);
    const sequence = ++this.sequence;
    if (!this.dirty()) { this.state.set('idle'); this.findings.set([]); return; }
    this.state.set('parsing');
    this.timer = setTimeout(() => void this.parse(sequence), DEBOUNCE_MS);
  }

  private async parse(sequence: number): Promise<void> {
    const icon = this.icon();
    if (!icon) return;
    const source = this.text();
    try {
      const result = await parseSvgSourceInWorker(source, { iconId: icon.id, hintIds: nodeIdList(icon.nodes) });
      if (sequence !== this.sequence) return;
      this.parsed = result;
      this.findings.set(result.diagnostics.map(item => ({ code: item.code, text: item.message, severity: 'info' as const })));
      this.state.set('valid');
    } catch (error) {
      if (sequence !== this.sequence) return;
      const code = error instanceof Error ? error.message : 'import.parse-failed';
      const position = error instanceof ImportError && error.line !== undefined ? { line: error.line, column: error.column ?? 1 } : {};
      this.findings.set([{ code, text: sourceMessage(error), severity: 'error', ...position }]);
      this.state.set('invalid');
    }
  }

  applyNow(): void {
    const icon = this.icon();
    const result = this.parsed;
    if (!this.canApply() || !icon || !result) return;
    const nodes = reconcileNodes(icon.nodes, result.nodes);
    this.pending = JSON.stringify(nodeIdList(nodes));
    this.apply.emit({ source: this.text(), idHints: result.idHints, viewBox: result.viewBox, nodes });
  }

  goTo(finding: Finding): void {
    const box = document.getElementById('svg-source');
    if (!(box instanceof HTMLTextAreaElement) || !finding.line) return;
    const offset = sourceOffset(this.text(), finding.line, finding.column ?? 1);
    box.focus();
    box.setSelectionRange(offset, offset);
  }
}

import { Component, ViewEncapsulation, effect, input, output, signal, untracked } from '@angular/core';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import type { ExportPlan } from './export-wizard.js';
import { LazyIcon } from './icons-lazy.generated.js';
import { canShareFile, exportFile, shareFile } from './share-file.js';

/**
 * "Share…" beside Download in the export dialog, offered only where the browser can share files (ADR-037). The file is ready before the
 * click, since `navigator.share` needs the click's activation. Lazy: the shell defers it.
 */
@Component({
  selector: 'iconforge-export-share',
  imports: [StarButton, StarIconTemplate, LazyIcon],
  encapsulation: ViewEncapsulation.None,
  template: `
    @if (offered()) {
      <star-button class="export-share" variant="secondary" [disabled]="busy() || sharing()" (pressed)="share()"><ng-template starIcon="icon"><if-lazy-icon name="share-network" /></ng-template>Share…</star-button>
    }`,
})
export class ExportShare {
  readonly plan = input<ExportPlan | null>(null);
  readonly busy = input(false);
  /** Builds the file as a download would (the project file, or a font whose codepoints must be saved first). */
  readonly build = input.required<() => Promise<{ filename: string; bytes: Uint8Array }>>();
  readonly shared = output<void>();
  readonly fallback = output<void>();
  readonly offered = signal(false);
  readonly sharing = signal(false);
  private ready: File | null = null;

  constructor() {
    effect(() => {
      const plan = this.plan();
      untracked(() => void this.prepare(plan));
    });
  }

  private async prepare(plan: ExportPlan | null): Promise<void> {
    this.ready = null;
    this.offered.set(false);
    if (!plan || plan.error || typeof navigator.canShare !== 'function') return;
    try {
      let file: File;
      if (plan.archive) file = exportFile(plan.filename, plan.archive);
      else {
        const built = await this.build()();
        file = exportFile(built.filename, built.bytes);
      }
      if (plan !== this.plan() || !canShareFile(navigator, file)) return;
      // A font with new codepoints is rebuilt after they are saved, at the click.
      this.ready = plan.assignedCodepoints ? null : file;
      this.offered.set(true);
    } catch { /* no file to share: Download stays */ }
  }

  async share(): Promise<void> {
    this.sharing.set(true);
    try {
      let file = this.ready;
      if (!file) {
        const built = await this.build()();
        file = exportFile(built.filename, built.bytes);
      }
      const outcome = await shareFile(navigator, file);
      if (outcome === 'shared') this.shared.emit();
      else if (outcome === 'download') this.fallback.emit();
    } catch { this.fallback.emit(); }
    finally { this.sharing.set(false); }
  }
}

import { Component, ViewEncapsulation, computed, input } from '@angular/core';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { iconImage, stepIcon, type Surface } from './draw-tiles-model.js';

/** The sizes an interface icon is used at. */
export const PREVIEW_SIZES = [16, 20, 24, 32, 48] as const;

/**
 * The current icon as it will be used (ADR-037, D3): at 16 to 48 px and in a toolbar, a list row and a tab bar with its neighbours in the
 * set, on a light and a dark surface. It follows the project, so it changes as each stroke lands. The sample interfaces are one picture
 * each to assistive technology: nothing in them is a control.
 */
@Component({
  selector: 'iconforge-draw-previews',
  encapsulation: ViewEncapsulation.None,
  template: `
    <h3 id="draw-preview-title">Preview</h3>
    @for (sample of samples(); track sample.surface) {
      <div class="draw-sample" [class.dark]="sample.surface === 'dark'" [attr.data-surface]="sample.surface">
        <p class="draw-sample-name">{{ sample.title }}</p>
        <ul class="draw-sizes" [attr.aria-label]="'Sizes on a ' + sample.surface + ' surface'">
          @for (size of sizes; track size) {
            <li><img [src]="sample.current.src" [width]="size" [height]="size" [alt]="sample.current.name + ' at ' + size + ' px, ' + sample.surface"><span>{{ size }}</span></li>
          }
        </ul>
        <div class="draw-mock" role="img" [attr.aria-label]="sample.current.name + ' in a toolbar, a list row and a tab bar, ' + sample.surface">
          <div class="draw-mock-toolbar">
            @for (icon of sample.icons; track icon.id) { <span [class.on]="icon.current"><img [src]="icon.src" alt="" width="20" height="20"></span> }
          </div>
          <div class="draw-mock-row"><img [src]="sample.current.src" alt="" width="16" height="16"><span>{{ sample.current.name }}</span></div>
          <div class="draw-mock-tabs">
            @for (icon of sample.icons; track icon.id) { <span [class.on]="icon.current"><img [src]="icon.src" alt="" width="24" height="24"><span>{{ icon.name }}</span></span> }
          </div>
        </div>
      </div>
    }`,
})
export class DrawPreviews {
  readonly project = input<ProjectV1 | null>(null);
  readonly currentId = input<string | null>(null);
  readonly sizes = PREVIEW_SIZES;

  readonly samples = computed(() => {
    const project = this.project();
    const current = project?.icons.find(icon => icon.id === this.currentId());
    if (!project || !current) return [];
    // The previous and next icon of the set, each once (a set of two has one neighbour).
    const before = stepIcon(project.icons, current.id, -1);
    const after = stepIcon(project.icons, current.id, 1);
    const shown = [before, current.id, after === before ? null : after]
      .map(id => project.icons.find(icon => icon.id === id)).filter((icon): icon is IconV1 => !!icon);
    return (['light', 'dark'] as const).map((surface: Surface) => {
      const icons = shown.map(icon => ({ id: icon.id, name: icon.name, current: icon === current, src: iconImage(document, project, icon, surface) }));
      return { surface, title: surface === 'light' ? 'Light surface' : 'Dark surface', icons, current: icons.find(icon => icon.current)! };
    });
  });
}

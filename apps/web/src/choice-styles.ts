import { Component, ViewEncapsulation } from '@angular/core';

/**
 * The checkbox and radio styles of StarNG (`controls/choice`, about 5 kB raw), attached once to whichever lazy component uses a
 * `star-checkbox` or `star-radio` first (ADR-029 R4): put `<iconforge-choice-styles />` in its template. Angular adds a component's
 * stylesheet when the first instance is created and keeps it, so the Set overview, the Expert docks and the export options share one copy
 * instead of each bundling their own, and none of it is in the initial stylesheet (500 kB budget).
 */
@Component({
  selector: 'iconforge-choice-styles',
  styleUrl: './choice-styles.scss',
  encapsulation: ViewEncapsulation.None,
  template: '',
  host: { hidden: '' },
})
export class ChoiceStyles {}

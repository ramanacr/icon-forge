import { ApplicationRef, Component, ElementRef, ViewChild, ViewContainerRef, type ComponentRef, computed, inject, signal, type OnInit, type OnDestroy } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import type { Subscription } from 'rxjs';
import type { BatchKind, BatchStylePreview, BrowserWorkspace, RecentProject, StartStyle } from './workspace.js';
import { beginnerCapabilities, type BeginnerCapabilities } from './capabilities.js';
import { assertBrowserCapabilities } from './browser-capabilities.js';
import type { IconConsistencyWarning } from './consistency.js';
import { filterStarters, loadStarterLibrary, starterCategories, type StarterEntry, type StarterIconName } from './starter-library.js';
import { DEFAULT_ADVANCED, exportCards, type ExportAdvanced, type ExportTarget } from './export-cards.js';
import type { Framework } from '@iconforge/compiler-core';
import type { ExportPlan } from './export-wizard.js';
import { overviewWindow } from './overview-window.js';
import { validateSetInWorker, type SetValidation } from './validate-set.js';
import type { IconMotionV1, IconV1, MotionPresetV1, SceneNodeV1, TracedFromV1 } from '@iconforge/project-model';
import type { IconGridPreset, NodeUpdateOp } from '@iconforge/commands';
import type { BooleanOp } from '@iconforge/geometry';
import type { ExpertDock, ExpertInspector } from './expert-panels.js';
import type { CommandPalette } from './command-palette.js';
import type { DockTabName } from './palette-registry.js';
import type { RuleDiagnostic } from '@iconforge/rules';
import { configuredProviders } from './ai-providers.js';
import { describeImportError } from '@iconforge/import-svg/messages';
import { FocusReturn } from './focus-return.js';
import { StarButton } from '@star-ng/ui/button';
import { StarIconTemplate } from '@star-ng/ui/core';
import { StarDialog, StarDialogHeaderActions } from '@star-ng/ui/dialog';
import { IconForgeIcon } from './icons.generated.js';
import { StarField, StarInput } from '@star-ng/ui/field';
import { StarInputNumber } from '@star-ng/ui/input-number';
import { IfTooltip } from './tooltip.js';
import { ExpertTools } from './expert-tools.js';
import { Home, type StartChoices } from './home.js';
import { SetOverview } from './set-overview.js';
import { ExportOptions } from './export-options.js';
import { ExportPlanView } from './export-plan.js';
import { ExportShare } from './export-share.js';
import { Notices } from './notices.js';
import { StarterPicker } from './starter-picker.js';
import { setThemePreference, storedThemePreference, type ThemePreference } from './theme.js';
import { loadTraceDialog } from './trace-loader.js';
import type { IconName } from './icons.generated.js';

type IconAccessibilityKind = IconV1['accessibility']['kind'];
const isAccessibilityKind = (value: string): value is IconAccessibilityKind =>
  value === 'decorative' || value === 'informative' || value === 'interactive';

interface ToolButton { label: () => string; icon: IconName; run: () => void; off: () => boolean; keys?: string;
  pt: { nativeButton: { attrs: Record<string, string> } } | null }

@Component({
  selector: 'iconforge-root',
  template: `
    <main class="shell">
      <header class="topbar" [hidden]="drawing()">
        <strong class="brand">IconForge</strong>
        <span class="project-name">{{ projectName() }}</span>
        @if (hasProject()) {
          <button type="button" class="mode-switch" role="switch" [attr.aria-checked]="expert()" (click)="toggleExpert()"><if-icon name="sliders-horizontal" />Expert mode</button>
          <star-button variant="secondary" [pt]="{ nativeButton: { attrs: { 'aria-haspopup': 'dialog', 'aria-keyshortcuts': 'Control+K Meta+K' } } }" (pressed)="openPalette($event)"><ng-template starIcon="icon"><if-icon name="command" /></ng-template>Commands</star-button>
        }
        @if (hasProject()) { <star-button variant="secondary" (pressed)="openHome()" [disabled]="busy()"><ng-template starIcon="icon"><if-icon name="folder-open" /></ng-template>Projects</star-button> }
        <span class="status" role="status">{{ status() }}</span>
        @if (storageWarning()) {
          <span class="storage-warning" role="status">Browser storage may be cleared</span>
          <star-button variant="secondary" (pressed)="runSaveProject()" [disabled]="!canSave()"><ng-template starIcon="icon"><if-icon name="floppy-disk" /></ng-template>Save to file</star-button>
        }
        @if (fileReminder()) { <span class="file-reminder" role="status">Save a project file to back up recent changes</span> }
        @if (readOnly()) {
          <star-button variant="secondary" (pressed)="runTakeOver()" [disabled]="busy()"><ng-template starIcon="icon"><if-icon name="pencil-simple" /></ng-template>Take over editing</star-button>
        }
        @if (needsRecovery()) {
          <star-button variant="secondary" (pressed)="runRecover()" [disabled]="busy() || readOnly() || previewOnly()"><ng-template starIcon="icon"><if-icon name="arrow-counter-clockwise" /></ng-template>{{ checkpointRecovery() ? 'Recover as copy' : 'Recover valid edits' }}</star-button>
          <star-button variant="secondary" (pressed)="runDownloadRecoveryData()" [disabled]="busy() || previewOnly()"><ng-template starIcon="icon"><if-icon name="download-simple" /></ng-template>Download recovery data</star-button>
        }
        <star-field class="grid-preset" label="Grid preset" for="grid-preset">
          <select id="grid-preset" class="star-input star-input--sm" #gridPreset [disabled]="busy() || previewOnly()">
            <option value="16">16 × 16</option><option value="24" selected>24 × 24</option><option value="32">32 × 32</option>
          </select>
        </star-field>
        <star-button variant="secondary" (pressed)="runCreate(gridPreset.value)" [disabled]="busy() || previewOnly()"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Create project</star-button>
        <label class="file-pick star-btn star-btn--secondary star-btn--md"><if-icon name="upload-simple" />Open project file
          <input #openProjectInput type="file" accept=".iconproj,application/zip" (click)="onOpenProjectClick($event)" (change)="runOpenProject($event)" [disabled]="busy() || previewOnly()">
        </label>
        @if (!previewOnly()) { <star-button variant="primary" (pressed)="openExportWizard($event)" [disabled]="!hasProject() || busy()"><ng-template starIcon="icon"><if-icon name="export" /></ng-template>Export…</star-button> }
        <star-button variant="secondary" (pressed)="runExport()" [disabled]="!hasIcon() || previewOnly()"><ng-template starIcon="icon"><if-icon name="file-svg" /></ng-template>Export SVG</star-button>
        <star-button variant="secondary" (pressed)="runDownloadSprite()" [disabled]="!canExportSprite() || busy() || previewOnly()"><ng-template starIcon="icon"><if-icon name="stack" /></ng-template>Download sprite</star-button>
        @if (!previewOnly()) {
        <star-button variant="secondary" (pressed)="runSaveProject()" [disabled]="!canEdit()"><ng-template starIcon="icon"><if-icon name="floppy-disk" /></ng-template>Save project</star-button>
        <star-button variant="secondary" (pressed)="runSaveProjectAs()" [disabled]="!canEdit()"><ng-template starIcon="icon"><if-icon name="floppy-disk-back" /></ng-template>Save as…</star-button>
        <star-button variant="secondary" (pressed)="runDownloadProject()" [disabled]="!hasProject() || busy() || previewOnly()"><ng-template starIcon="icon"><if-icon name="download-simple" /></ng-template>Download project</star-button>
        }
        <div class="theme-group" role="group" aria-label="Theme">
          @for (option of themeOptions; track option.preference) {
            <star-button [variant]="themePreference() === option.preference ? 'primary' : 'secondary'" iconOnly [ariaLabel]="option.label" [ifTooltip]="option.label"
              [pt]="{ nativeButton: { attrs: { 'aria-pressed': themePreference() === option.preference ? 'true' : 'false' } } }"
              (pressed)="chooseTheme(option.preference)"><ng-template starIcon="icon"><if-icon [name]="option.icon" /></ng-template></star-button>
          }
        </div>
      </header>
      @if (previewOnly() && !drawing()) {
        <div class="mobile-preview"><p role="status">Mobile preview only. You can draw and export icons here.</p>
          @if (showHomeScreen()) { <star-button variant="primary" (pressed)="runDrawNewIcon($event)" [disabled]="busy() || (hasProject() && !canDraw())"><ng-template starIcon="icon"><if-icon name="pencil-simple" /></ng-template>Draw new icon</star-button> }
          @if (hasProject()) {
            <star-button variant="secondary" (pressed)="openExportWizard($event)" [disabled]="busy()"><ng-template starIcon="icon"><if-icon name="export" /></ng-template>Export…</star-button>
            <star-button variant="secondary" (pressed)="runSaveProject()" [disabled]="!canSave()"><ng-template starIcon="icon"><if-icon name="floppy-disk" /></ng-template>Save project file</star-button>
          }
        </div>
      }
      @defer (when updateReady() || !!recovered() || !!notice() || !!error()) {
        <iconforge-notices [updateReady]="updateReady()" [confirmUpdate]="confirmUpdateReload()" [canEdit]="canEdit()" [recovered]="recovered()"
          [showRecovered]="showRecovered()" [notice]="notice()" [error]="error()"
          (applyUpdate)="runApplyUpdate()" (dismissUpdate)="dismissUpdate()" (saveProject)="runSaveProject()" (reloadAnyway)="reloadForUpdate()"
          (notNow)="confirmUpdateReload.set(false)" (toggleRecovered)="showRecovered.set(!showRecovered())" (dismissRecovered)="dismissRecovered()" />
      }
      @if (showHomeScreen() && !drawing()) {
        @defer (on immediate) {
          <iconforge-home [disabled]="busy() || previewOnly()" [hasProject]="hasProject()" [recent]="recent()"
            (start)="runStart($event.kind, $event.choices)" (importSet)="runImportSet($event.event, $event.choices)"
            (openSaved)="openProjectInput.click()" (openRecent)="runOpenRecent($event)" (back)="showHome.set(false)" />
        }
      }
      <div class="layout" [hidden]="showHomeScreen() || drawing()">
        <aside class="sidebar" aria-label="Project assets">
          <h2>Icons</h2>
          <star-button class="rail-action" variant="secondary" fullWidth (pressed)="runAddIcon()" [disabled]="!canEdit()"><ng-template starIcon="icon"><if-icon name="plus" /></ng-template>Add icon</star-button>
          <star-button class="rail-action" variant="secondary" fullWidth (pressed)="runDrawNewIcon($event)" [disabled]="!canDraw()"><ng-template starIcon="icon"><if-icon name="pencil-simple" /></ng-template>Draw new icon</star-button>
          <star-button class="rail-action" variant="secondary" fullWidth (pressed)="toggleStarters()" [disabled]="!hasProject()"><ng-template starIcon="icon">@if (showStarters()) { <if-icon name="caret-up" /> } @else { <if-icon name="books" /> }</ng-template>{{ showStarters() ? 'Hide starters' : 'Pick starter' }}</star-button>
          @if (showStarters()) {
            @defer (on immediate) {
              <iconforge-starter-picker [query]="starterQuery()" [categories]="starterCategoryList()" [summary]="starterSummary()" [items]="starterPageItems()"
                [hasPrevious]="starterHasPrevious()" [hasNext]="starterHasNext()" [canEdit]="canEdit()"
                (search)="setStarterQuery($event)" (category)="setStarterCategory($event)" (page)="changeStarterPage($event)" (add)="runAddStarter($event)" />
            }
          }
          <label class="file-pick import-file star-btn star-btn--secondary star-btn--md star-btn--full"><if-icon name="upload-simple" />Import SVG
            <input type="file" accept=".svg,image/svg+xml" (change)="runImportSvg($event)" [disabled]="!canEdit()">
          </label>
          @if (tracerInBuild) {
            <star-button class="rail-action" variant="secondary" fullWidth (pressed)="openTraceImage($event)" [disabled]="!canEdit()"><ng-template starIcon="icon"><if-icon name="image-square" /></ng-template>Trace image</star-button>
          }
          @if (importMessages().length) {
            <div role="status">
              @for (message of importMessages(); track message) { <p>{{ message }}</p> }
            </div>
          }
          @for (icon of icons(); track icon.id) {
            <star-button class="asset" [class.active]="icon.id === activeIconId()" variant="secondary" fullWidth
              [pt]="{ nativeButton: { attrs: { 'aria-current': icon.id === activeIconId() ? 'true' : 'false' } } }"
              (pressed)="chooseIcon(icon.id)">{{ icon.name }}</star-button>
          }
          @if (hasIcon()) {
            <h2 class="layers-heading">Layers</h2>
            @for (layer of layers(); track layer.id) {
              <div class="layer-row">
                <star-button class="layer" [class.active]="layer.selected" variant="secondary" [ariaLabel]="layer.label + ' layer'"
                  [pt]="{ nativeButton: { attrs: { 'aria-pressed': layer.selected ? 'true' : 'false' } } }"
                  (pressed)="chooseLayer(layer.id, $event)" (keydown)="onLayerKeydown(layer.id, $event)">{{ layer.label }}</star-button>
                <star-button variant="secondary" iconOnly [ariaLabel]="(layer.visible ? 'Hide ' : 'Show ') + layer.label"
                  [ifTooltip]="(layer.visible ? 'Hide ' : 'Show ') + layer.label"
                  [disabled]="!canEdit() || layer.locked"
                  (pressed)="runLayerVisible(layer.id, !layer.visible)"><ng-template starIcon="icon">@if (layer.visible) { <if-icon name="eye" /> } @else { <if-icon name="eye-slash" /> }</ng-template></star-button>
                <star-button variant="secondary" iconOnly [ariaLabel]="(layer.locked ? 'Unlock ' : 'Lock ') + layer.label"
                  [ifTooltip]="(layer.locked ? 'Unlock ' : 'Lock ') + layer.label"
                  [disabled]="!canEdit()"
                  (pressed)="runLayerLocked(layer.id, !layer.locked)"><ng-template starIcon="icon">@if (layer.locked) { <if-icon name="lock-simple" /> } @else { <if-icon name="lock-simple-open" /> }</ng-template></star-button>
              </div>
            }
          }
        </aside>
        <section class="studio" aria-label="Icon editor">
          <div class="toolbar">
            <star-button variant="secondary" (pressed)="toggleOverview()" [disabled]="!hasProject()"><ng-template starIcon="icon">@if (showOverview()) { <if-icon name="pencil-simple" /> } @else { <if-icon name="stack" /> }</ng-template>{{ showOverview() ? 'Return to editor' : 'Set overview' }}</star-button>
            @if (!showOverview()) {
              <star-button variant="secondary" (pressed)="openDraw($event)" [disabled]="!canDraw() || !hasIcon()"><ng-template starIcon="icon"><if-icon name="pencil-simple" /></ng-template>Draw</star-button>
              @for (group of toolGroups(); track group.label) {
                <div class="tool-group" role="group" [attr.aria-label]="group.label">
                  @for (tool of group.tools; track tool.label) {
                    <star-button variant="secondary" iconOnly [ariaLabel]="tool.label()" [ifTooltip]="tool.label()" [ifTooltipKeys]="tool.keys ?? ''" [pt]="tool.pt"
                      (pressed)="tool.run()" [disabled]="tool.off()"><ng-template starIcon="icon"><if-icon [name]="tool.icon" /></ng-template></star-button>
                  }
                </div>
                @if ($first && expert()) {
                  @defer (on immediate) {
                    <iconforge-expert-tools [canEdit]="canEdit()" [hasIcon]="hasIcon()" [booleanReason]="booleanReason()" [outlineReason]="outlineReason()"
                      [reason]="canEdit() && selected() && booleanReason() && outlineReason() ? booleanReason()! : ''"
                      (addPath)="runAddPath()" (boolean)="runBoolean($event)" (outline)="runOutline()" />
                  }
                }
              }
            }
          </div>
          @defer (when showOverview()) {
            <iconforge-set-overview [shown]="showOverview()" [query]="overviewQuery()" [summary]="overviewSummary()" [items]="overviewItems()"
              [padTop]="overviewPadTop()" [padBottom]="overviewPadBottom()" [selected]="selectedIcons()" [canMakeConsistent]="canEdit() && hasIcon()"
              (search)="setOverviewQuery($event)" (makeConsistent)="runMakeConsistent()" (scrolled)="renderOverviewWindow()" (toggle)="toggleIconSelection($event)"
              (open)="chooseIcon($event)" (viewport)="attachOverviewViewport($event)"
              [icons]="icons()" [editable]="drawable() && !previewOnly()" [canEdit]="canEdit()" [removedName]="removedIcon()?.name ?? ''"
              (rename)="runRenameIconById($event)" (remove)="runRemoveIcon($event)" (undo)="runUndoRemove()" (dismiss)="removedIcon.set(null)" />
          }
          @if (variantName()) {
            <p class="variant-banner" role="status">Editing variant {{ variantName() }}: edits change only this variant. Finish in the Variants dock.</p>
          }
          <div class="stage" [hidden]="showOverview()">
            @if (!hasIcon()) { <p class="empty">Create a project and add an icon to start drawing.</p> }
            <div #canvas class="canvas" (click)="onCanvasClick($event)"
              (pointerdown)="onPointerDown($event)" (pointermove)="onPointerMove($event)"
              (pointerup)="onPointerUp($event)" (pointercancel)="onPointerCancel($event)"
              role="group" aria-label="Icon canvas"></div>
          </div>
          <div class="dock-host" [hidden]="showOverview()"><ng-container #expertDockHost /></div>
        </section>
        <aside class="inspector" aria-label="Selection inspector" tabindex="0">
          <h2>Project</h2>
          <div class="project-name-fields">
            <star-field label="Project name">
              <input starInput size="sm" #projectNameInput type="text" maxlength="120" [value]="projectName()" [disabled]="!canEdit()">
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runRenameProject(projectNameInput.value)" [disabled]="!canEdit()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply project name</star-button>
          </div>
          <h2>Set style</h2>
          <div class="set-style-fields">
            <star-field label="Visual language" for="set-style-language">
              <select id="set-style-language" class="star-input star-input--sm" #setStyle [value]="setStyleValue()" [disabled]="!canEdit()">
                <option value="outline">Outline</option><option value="filled">Filled</option>
                <option value="duotone">Duotone</option><option value="custom">Custom</option>
              </select>
            </star-field>
            <star-field label="Set stroke width">
              <star-input-number #setWidth size="sm" [value]="setStrokeWidth()" [step]="0.001" [maxFractionDigits]="6" [useGrouping]="false" [disabled]="!canEdit()" />
            </star-field>
            <star-field label="Roundness">
              <star-input-number #setRoundness size="sm" [value]="setCornerRadius()" [step]="0.001" [maxFractionDigits]="6" [useGrouping]="false" [disabled]="!canEdit()" />
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runUpdateSetStyle(setStyle.value, num(setWidth.value()), num(setRoundness.value()))"
              [disabled]="!canEdit()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply set style</star-button>
          </div>
          <div class="set-style-fields">
            <star-field label="Padding">
              <star-input-number #setPaddingInput size="sm" [value]="setPadding()" [step]="0.001" [maxFractionDigits]="6" [useGrouping]="false" [disabled]="!canEdit()" />
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runUpdateSetPadding(num(setPaddingInput.value()))" [disabled]="!canEdit()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply padding</star-button>
          </div>
          <p class="hint">Padding is the safe-area margin around every icon, in grid units.</p>
          <p class="hint">Sets the design policy. Existing icons are not changed.</p>
          <star-button variant="secondary" fullWidth (pressed)="runPreviewBatch('stroke')"
            [disabled]="!canEdit() || !hasIcon()"><ng-template starIcon="icon"><if-icon name="eye" /></ng-template>Preview matching stroke policy</star-button>
          @if (batchPreview(); as preview) {
            <section class="batch-preview" aria-label="Batch style preview">
              @if (preview.rejected) {
                <p role="alert">The set change is rejected as a whole: every icon must accept the change.</p>
              } @else {
                <p>{{ preview.changes.length }} shape changes across
                  {{ preview.subset ? preview.iconIds.length + (preview.selected ? ' selected icons' : ' eligible icons') : 'the set' }}</p>
              }
              <ul>
                @for (change of preview.changes; track $index) {
                  <li>{{ change.iconName }} / {{ change.nodeName }}: {{ change.before }} → {{ change.after }}</li>
                }
              </ul>
              <div class="batch-icon-previews">
                @for (icon of preview.icons; track icon.iconName) {
                  <div class="batch-icon-preview">
                    <strong>{{ icon.iconName }}</strong>
                    <figure><img [src]="icon.before" [alt]="icon.iconName + ' before style preview'">
                      <figcaption>Before</figcaption></figure>
                    <figure><img [src]="icon.after" [alt]="icon.iconName + ' after style preview'">
                      <figcaption>After</figcaption></figure>
                  </div>
                }
              </div>
              @if (preview.notApplicable.length) {
                <h3>Not applicable</h3>
                <ul>
                  @for (item of preview.notApplicable; track item.iconName) {
                    <li>{{ item.iconName }}: {{ item.reason }}</li>
                  }
                </ul>
              }
              @if (preview.rejected && preview.eligibleIconIds.length) {
                <star-button variant="secondary" fullWidth (pressed)="runPreviewBatch(preview.kind, preview.eligibleIconIds)"
                  [disabled]="!canEdit()">Preview eligible icons only ({{ preview.eligibleIconIds.length }})</star-button>
              }
              <star-button variant="secondary" fullWidth (pressed)="runApplyBatchStyle()"
                [disabled]="!canEdit() || preview.rejected || !preview.changes.length"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>{{ preview.kind === 'stroke' ? 'Apply stroke policy to set' : 'Apply consistency changes' }}</star-button>
            </section>
          }
          <h2>Icon</h2>
          <div class="icon-name-field">
            <star-field label="Icon name">
              <input starInput size="sm" #iconName type="text" [value]="activeIconName()" [disabled]="!canEdit() || !hasIcon()">
            </star-field>
          </div>
          <star-button variant="secondary" fullWidth (pressed)="runRenameIcon(iconName.value)" [disabled]="!canEdit() || !hasIcon()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply icon name</star-button>
          <p class="hint">Names become SVG filenames and sprite IDs.</p>
          @if (canvasNote()) { <p class="hint" data-canvas-mismatch>{{ canvasNote() }}</p> }
          <div class="icon-accessibility-fields">
            <star-field label="Icon use" for="icon-use">
              <select id="icon-use" class="star-input star-input--sm" #iconUse [value]="accessibilityKind()" (change)="setAccessibilityKind($event)"
                [disabled]="!canEdit() || !hasIcon()">
                <option value="decorative">Decorative</option><option value="informative">Informative</option>
                <option value="interactive">Interactive (only content of a button or link)</option>
              </select>
            </star-field>
            <star-field label="Accessible name">
              <input starInput size="sm" #accessibleName type="text" maxlength="120"
                [value]="accessibilityLabel()" [disabled]="!canEdit() || !hasIcon() || accessibilityKind() === 'decorative'">
            </star-field>
            @if (accessibilityKind() === 'interactive') {
              <p class="hint">The icon is hidden from screen readers. Exports list this name for the button or link that holds it.</p>
            }
            <star-button variant="secondary" fullWidth (pressed)="runIconAccessibility(iconUse.value, accessibleName.value)"
              [disabled]="!canEdit() || !hasIcon()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply icon use</star-button>
          </div>
          <div class="icon-motion-fields">
            <star-field label="Motion" for="icon-motion">
              <select id="icon-motion" class="star-input star-input--sm" #motionPresetField [value]="motionPreset()" [disabled]="!canEdit() || !hasIcon()">
                <option value="none">None</option><option value="spin">Spin</option><option value="pulse">Pulse</option>
                <option value="bounce">Bounce</option><option value="draw-on">Draw on (traces strokes)</option>
              </select>
            </star-field>
            <star-field label="Motion duration (ms)">
              <star-input-number #motionDurationField size="sm" [value]="motionDuration()" [min]="200" [max]="10000" [step]="100"
                [maxFractionDigits]="0" [useGrouping]="false" [disabled]="!canEdit() || !hasIcon()" />
            </star-field>
            <star-field label="Motion repeat" for="icon-motion-repeat">
              <select id="icon-motion-repeat" class="star-input star-input--sm" #motionRepeatField [value]="motionRepeat()" [disabled]="!canEdit() || !hasIcon()">
                <option value="infinite">Loop</option><option value="once">Once</option>
              </select>
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runIconMotion(motionPresetField.value, num(motionDurationField.value()), motionRepeatField.value)"
              [disabled]="!canEdit() || !hasIcon()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply motion</star-button>
            <star-button variant="secondary" fullWidth (pressed)="void previewMotion()" [disabled]="!hasIcon() || motionPreset() === 'none'">Preview motion</star-button>
            <p class="hint">Exports add motion.css with one class per moving icon. Motion stops for people who ask for reduced motion.</p>
          </div>
          <h2>Validation</h2>
          @if (ruleDiagnostics().length) {
            <ul class="rule-diagnostics">
              @for (item of ruleDiagnostics(); track item.code + item.nodeId + item.message) {
                <li>{{ item.message }}<span class="remediation"> {{ item.remediation }}</span>
                  @if (item.fixable) {
                    <star-button variant="secondary" size="sm" [ariaLabel]="(item.dismiss ? 'Dismiss ' : 'Fix ') + item.code"
                      [disabled]="!canEdit()" (pressed)="runApplyRuleFix(item)">{{ item.dismiss ? 'Dismiss' : 'Fix' }}</star-button>
                  } @else { <span class="fix-reason hint" data-fix-reason>{{ item.fixReason }}</span> }
                </li>
              }
            </ul>
          } @else { <p class="hint">No current rule warnings.</p> }
          <h2>Selection</h2>
          <p>{{ selected() ? 'Shape selected' : 'Select a shape on the canvas' }}</p>
          <div class="layout-fields">
            <star-field label="Align or distribute" for="layout-kind">
              <select id="layout-kind" class="star-input star-input--sm" #layoutKind [disabled]="!canEdit() || !canLayout()" [attr.aria-describedby]="caps().align.enabled ? null : 'align-reason'">
                <option value="left">Align left</option>
                <option value="center-x">Align horizontal centers</option>
                <option value="right">Align right</option>
                <option value="top">Align top</option>
                <option value="center-y">Align vertical centers</option>
                <option value="bottom">Align bottom</option>
                <option value="distribute-x">Distribute horizontally</option>
                <option value="distribute-y">Distribute vertically</option>
              </select>
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runLayout(layoutKind.value)"
              [disabled]="!canEdit() || !canLayout()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply layout</star-button>
            @if (!caps().align.enabled) { <p class="hint" id="align-reason">{{ caps().align.reason }}</p> }
          </div>
          <div class="position-fields">
            <star-field label="X position">
              <star-input-number #positionX size="sm" [value]="xPosition()" [step]="0.001" [maxFractionDigits]="6" [useGrouping]="false" [disabled]="!canEdit() || !canPosition()" />
            </star-field>
            <star-field label="Y position">
              <star-input-number #positionY size="sm" [value]="yPosition()" [step]="0.001" [maxFractionDigits]="6" [useGrouping]="false" [disabled]="!canEdit() || !canPosition()" />
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runPosition(num(positionX.value()), num(positionY.value()))"
              [disabled]="!canEdit() || !canPosition()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply position</star-button>
            <star-field label="Scale percent">
              <star-input-number #scalePercent size="sm" [value]="100" [step]="0.1" [maxFractionDigits]="6" [useGrouping]="false" [disabled]="!canEdit() || !canPosition()" />
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runScale(num(scalePercent.value()))"
              [disabled]="!canEdit() || !canPosition()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply scale</star-button>
            <star-field label="Rotate degrees">
              <star-input-number #rotateDegrees size="sm" [value]="0" [step]="1" [maxFractionDigits]="6" [useGrouping]="false" [disabled]="!canEdit() || !canPosition()" />
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runRotation(num(rotateDegrees.value()))"
              [disabled]="!canEdit() || !canPosition()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply rotation</star-button>
            <star-button variant="secondary" fullWidth (pressed)="runFlip('horizontal')"
              [disabled]="!canEdit() || !canPosition()"><ng-template starIcon="icon"><if-icon name="flip-horizontal" /></ng-template>Flip horizontal</star-button>
            <star-button variant="secondary" fullWidth (pressed)="runFlip('vertical')"
              [disabled]="!canEdit() || !canPosition()"><ng-template starIcon="icon"><if-icon name="flip-vertical" /></ng-template>Flip vertical</star-button>
            @if (!caps().size.enabled) { <p class="hint" id="size-reason">Size, padding and position: {{ caps().size.reason }}</p> }
          </div>
          <div class="appearance-fields">
            <star-button variant="secondary" fullWidth [disabled]="true" [pt]="{ nativeButton: { attrs: { 'aria-describedby': 'style-reason' } } }">Convert outline ↔ filled</star-button>
            <p class="hint" id="style-reason">{{ caps().style.reason }}</p>
            <star-field label="Fill color" for="fill-color">
              <input id="fill-color" class="color-input" #fillColor type="color" [value]="currentFillColor()" [disabled]="!canEdit() || !canStyle()"
                [attr.aria-describedby]="caps().colour.enabled ? null : 'colour-reason'">
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runFillColor(fillColor.value)" [disabled]="!canEdit() || !canStyle()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>Apply fill color</star-button>
            @if (!caps().colour.enabled) { <p class="hint" id="colour-reason">Colour: {{ caps().colour.reason }}</p> }
            <star-field [label]="fillMode() ? 'Thicken by (negative thins)' : 'Stroke width'">
              <star-input-number #strokeWidth size="sm" [value]="fillMode() ? 0 : currentStrokeWidth()" [step]="0.001" [maxFractionDigits]="6" [useGrouping]="false"
                [disabled]="!canEdit() || !canEditStroke()" [ariaDescribedBy]="caps().weight.enabled ? null : 'weight-reason'" />
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runStrokeWidth(num(strokeWidth.value()))"
              [disabled]="!canEdit() || !canEditStroke()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>{{ fillMode() ? 'Apply thickness' : 'Apply stroke width' }}</star-button>
            @if (!caps().weight.enabled) { <p class="hint" id="weight-reason">Weight: {{ caps().weight.reason }}</p> }
            <star-field [label]="fillCorners() ? 'Round corners (radius)' : 'Shape roundness'">
              <star-input-number #shapeRoundness size="sm" [value]="fillCorners() ? 0 : currentCornerRadius()" [step]="0.001" [maxFractionDigits]="6" [useGrouping]="false"
                [disabled]="!canEdit() || !canEditCornerRadius()" [ariaDescribedBy]="caps().roundness.enabled ? null : 'roundness-reason'" />
            </star-field>
            <star-button variant="secondary" fullWidth (pressed)="runCornerRadius(num(shapeRoundness.value()))"
              [disabled]="!canEdit() || !canEditCornerRadius()"><ng-template starIcon="icon"><if-icon name="check" /></ng-template>{{ fillCorners() ? 'Apply corner radius' : 'Apply shape roundness' }}</star-button>
            @if (!caps().roundness.enabled) { <p class="hint" id="roundness-reason">Roundness: {{ caps().roundness.reason }}</p> }
          </div>
          <ng-container #expertInspectorHost />
          <star-button variant="secondary" fullWidth (pressed)="toggleSizePreview()" [disabled]="!hasIcon()">{{ showSizePreview() ? 'Hide size preview' : 'Preview sizes' }}</star-button>
          <section class="size-preview" aria-label="Icon size and theme preview" [hidden]="!showSizePreview()">
            <h3>Sizes and themes</h3>
            <star-field class="preview-context-picker" label="Preview in" for="preview-context">
              <select id="preview-context" class="star-input star-input--sm" [value]="previewContext()" (change)="setPreviewContext($event)">
                <option value="Button">Button</option><option value="Navigation">Navigation</option>
                <option value="Toolbar">Toolbar</option>
              </select>
            </star-field>
            <div class="size-preview-grid">
              @for (sample of previewSamples(); track sample.theme + sample.size) {
                <div class="size-preview-tile" [class.dark]="sample.theme === 'Dark'">
                  <div class="preview-context" [class.as-button]="previewContext() === 'Button'"
                    [class.as-navigation]="previewContext() === 'Navigation'"
                    [class.as-toolbar]="previewContext() === 'Toolbar'">
                    <img [src]="sample.source" [alt]="sample.theme + ' ' + sample.size + ' px preview'"
                      [style.width.px]="sample.size" [style.height.px]="sample.size">
                    @if (previewContext() === 'Navigation') { <span>Home</span> }
                    @if (previewContext() === 'Toolbar') { <span aria-hidden="true">⋯</span> }
                  </div>
                  <span>{{ sample.theme }} · {{ sample.size }} px</span>
                </div>
              }
            </div>
          </section>
          <p class="hint">{{ gridHint() }} icon grid · drag snaps to whole units</p>
        </aside>
      </div>

      @if (exportOpen()) {
        <star-dialog class="export-dialog-host" header="Export" position="top" [pt]="{ frame: { class: 'export-dialog' } }" [visible]="exportOpen()"
          (visibleChange)="$event || closeExportWizard()">
          <ng-template starDialogHeaderActions>
            <star-button variant="ghost" [iconOnly]="true" ariaLabel="Close export dialog" (pressed)="closeExportWizard()"><ng-template starIcon="icon"><if-icon name="x" /></ng-template></star-button>
          </ng-template>
          <fieldset class="export-targets">
            <legend>Choose what to export</legend>
            @for (card of exportTargets(); track card.target) {
              <label class="export-card" [class.disabled]="card.unavailable">
                <input type="radio" name="export-target" [value]="card.target" [checked]="exportTarget() === card.target"
                  [disabled]="!!card.unavailable" (change)="chooseExportTarget(card.target)"
                  [attr.data-autofocus]="exportTarget() === card.target ? '' : null"
                  [attr.aria-describedby]="'export-note-' + card.target">
                <strong>{{ card.label }}</strong>
                <span id="export-note-{{ card.target }}">{{ card.unavailable ?? card.blurb }}</span>
              </label>
            }
          </fieldset>
          @if (exportTarget() === 'svg' || exportTarget() === 'sprite' || exportTarget() === 'png' || exportTarget() === 'ico' || exportTarget() === 'framework') {
            @defer (on immediate) {
              <iconforge-export-options [target]="exportTarget()" [advanced]="exportAdvanced()" [projectName]="projectName()" (precision)="setExportPrecision($event)"
                (prefix)="setExportPrefix($event)" (toggleSize)="toggleExportSize($event)" (theme)="setExportTheme($event)" (padding)="setExportPadding($event)"
                (toggleFramework)="toggleExportFramework($event)" (packageName)="setExportText('packageName', $event)"
                (packageVersion)="setExportText('packageVersion', $event)" (elementPrefix)="setExportText('elementPrefix', $event)" />
            }
          }
          @defer (on immediate) {
            <iconforge-export-plan [plan]="exportPlan()" [planning]="exportPlanning()" [includeEmpty]="exportAdvanced().includeEmpty"
              (includeEmptyChange)="setIncludeEmpty($event)" />
          }
          <div starDialogFooter class="star-dialog__footer">
            <star-button variant="primary" (pressed)="runExportWizard()" [disabled]="busy() || exportPlanning() || !exportPlan() || !!exportPlan()?.error"><ng-template starIcon="icon"><if-icon name="download-simple" /></ng-template>Download</star-button>
            @defer (on immediate) {
              <iconforge-export-share [plan]="exportPlan()" [busy]="busy()" [build]="buildExport" (shared)="closeExportWizard()"
                (fallback)="runExportWizard('This browser could not share the file, so it was downloaded.')" />
            }
            <star-button variant="secondary" (pressed)="closeExportWizard()">Close</star-button>
          </div>
        </star-dialog>
      }
      <ng-container #drawHost />
      <ng-container #paletteHost />
      <ng-container #traceHost />
    </main>`,
  imports: [StarButton, StarDialog, StarDialogHeaderActions, StarIconTemplate, IconForgeIcon, StarField, StarInput, StarInputNumber, IfTooltip, ExpertTools, Home, Notices, StarterPicker, SetOverview, ExportOptions, ExportPlanView, ExportShare],
})
export class App implements OnInit, OnDestroy {
  @ViewChild('canvas') canvas?: ElementRef<HTMLElement>;
  @ViewChild('expertInspectorHost', { read: ViewContainerRef }) expertInspectorHost?: ViewContainerRef;
  @ViewChild('expertDockHost', { read: ViewContainerRef }) expertDockHost?: ViewContainerRef;
  private pendingDockTab: DockTabName | null = null;
  private expertPanels: { inspector: ComponentRef<ExpertInspector>; dock: ComponentRef<ExpertDock> } | null = null;
  private expertLoading = false;
  @ViewChild('paletteHost', { read: ViewContainerRef }) paletteHost?: ViewContainerRef;
  private palette: ComponentRef<CommandPalette> | null = null;
  @ViewChild('traceHost', { read: ViewContainerRef }) traceHost?: ViewContainerRef;
  @ViewChild('drawHost', { read: ViewContainerRef }) drawHost?: ViewContainerRef;
  private drawScreen: ComponentRef<import('./draw-screen.js').DrawScreen> | null = null;
  readonly drawing = signal(false);
  private drawReturn = new FocusReturn();
  /** False in release builds until the tracer's legal review is recorded (types/build-flags.d.ts, BLOCKERS.md H-06). */
  readonly tracerInBuild = __ICONFORGE_TRACER__;
  private traceDialog: ComponentRef<InstanceType<Awaited<ReturnType<typeof loadTraceDialog>>['TraceDialog']>> | null = null;
  private registry: typeof import('./palette-registry.js') | null = null;
  private webMcp: { unregister(): void } | null = null;
  readonly rasterFailed = signal(false);
  readonly exportTargets = computed(() => exportCards(this.rasterFailed()));
  readonly exportPlanning = signal(false);
  private exportPlanSeq = 0;
  readonly exportOpen = signal(false);
  readonly exportTarget = signal<ExportTarget>('svg');
  readonly exportAdvanced = signal<ExportAdvanced>(DEFAULT_ADVANCED);
  readonly exportPlan = signal<ExportPlan | null>(null);
  private workspace!: BrowserWorkspace;
  private renderIconSvg!: typeof import('@iconforge/editor-core')['renderIconSvg'];
  private editorCore!: typeof import('@iconforge/editor-core');
  private pathFrame: { pointerId: number; startX: number; startY: number; inverse: DOMMatrix; tolerance: number } | null = null;
  private readonly phoneMedia = window.matchMedia('(max-width: 600px) and (pointer: coarse)');
  /** System follows the OS live through CSS (nothing pinned on `<html>`); Light and Dark are stored per browser. */
  readonly themePreference = signal<ThemePreference>(storedThemePreference());
  readonly themeOptions: readonly { preference: ThemePreference; label: string; icon: IconName }[] = [
    { preference: 'system', label: 'System theme', icon: 'desktop' },
    { preference: 'light', label: 'Light theme', icon: 'sun' },
    { preference: 'dark', label: 'Dark theme', icon: 'moon' },
  ];
  chooseTheme(preference: ThemePreference): void {
    setThemePreference(preference);
    this.themePreference.set(preference);
  }
  /** A number field's value as the text the validation in the `run*` methods expects (empty when the field is empty). */
  protected num(value: number | null): string { return value === null ? '' : String(value); }
  private readonly onPhoneMediaChange = (): void => {
    this.previewOnly.set(this.phoneMedia.matches);
    if (this.workspace) this.refresh();
  };
  private dragFrame: { pointerId: number; startX: number; startY: number; scaleX: number; scaleY: number;
    targets: { element: SVGElement; matrix: number[] }[] } | null = null;
  readonly busy = signal(true);
  readonly status = signal('Loading project…');
  readonly error = signal('');
  readonly projectName = signal('No project');
  readonly icons = signal<{ id: string; name: string }[]>([]);
  readonly importMessages = signal<string[]>([]);
  readonly layers = signal<{ id: string; label: string; selected: boolean; visible: boolean; locked: boolean }[]>([]);
  readonly activeIconId = signal<string | null>(null);
  readonly activeIconName = signal('');
  readonly accessibilityKind = signal<IconAccessibilityKind>('decorative');
  readonly accessibilityLabel = signal('');
  readonly motionPreset = signal<MotionPresetV1 | 'none'>('none');
  readonly motionDuration = signal(1000);
  readonly motionRepeat = signal<IconMotionV1['repeat']>('infinite');
  private motionPreviews: Animation[] = [];
  private static readonly MOTION_PRESETS: readonly MotionPresetV1[] = ['spin', 'pulse', 'bounce', 'draw-on'];
  readonly selected = signal(false);
  readonly hasIcon = signal(false);
  readonly hasProject = signal(false);
  readonly canExportSprite = signal(false);
  readonly storageWarning = signal(false);
  readonly fileReminder = signal(false);
  private readonly swUpdate = inject(SwUpdate);
  private updateSubscriptions: Subscription[] = [];
  private updateCheckTimer: ReturnType<typeof setInterval> | null = null;
  readonly updateReady = signal(false);
  readonly confirmUpdateReload = signal(false);
  private fileReminderTimer: ReturnType<typeof setTimeout> | null = null;
  readonly canEdit = signal(false);
  /** Editing is allowed ignoring a command in flight: keyboard shortcuts and the palette may queue behind it, controls stay disabled meanwhile. */
  readonly canQueueEdit = signal(false);
  /** Drawing is allowed on phones too (ADR-037), where the rest of the editor is preview only. */
  readonly drawable = signal(false);
  readonly canDraw = computed(() => this.drawable() && !this.busy());
  /** Saving the project file works on a phone too (ADR-037). */
  readonly canSave = computed(() => this.canEdit() || (this.previewOnly() && this.canDraw()));
  /** The icon last deleted from the Set overview, while its removal is the last edit (so Undo means it). */
  readonly removedIcon = signal<{ name: string; revision: number } | null>(null);
  /** The editing toolbar (ADR-029 R3): data, so one template renders every icon-only button. `label` is a function because the grid toggle's text follows its state. */
  private tool(label: string | (() => string), icon: IconName, run: () => void, off: () => boolean,
    options: { keys?: string; attrs?: Record<string, string> } = {}): ToolButton {
    return { label: typeof label === 'string' ? () => label : label, icon, run, off, ...(options.keys ? { keys: options.keys } : {}),
      pt: options.attrs ? { nativeButton: { attrs: options.attrs } } : null };
  }
  private readonly editOff = (): boolean => !this.canEdit() || !this.hasIcon();
  readonly toolGroups = computed((): { label: string; tools: ToolButton[] }[] => {
    const mod = this.mod;
    const key = (...codes: string[]): Record<string, string> => ({ 'aria-keyshortcuts': codes.join(' ') });
    const shapes = [
      this.tool('Add rectangle', 'rectangle-fill', () => this.runAddRectangle(), this.editOff),
      this.tool('Add rounded rectangle', 'square-fill', () => this.runAddRoundedRectangle(), this.editOff),
      this.tool('Add ellipse', 'circle-fill', () => this.runAddEllipse(), this.editOff),
      this.tool('Add outlined rectangle', 'rectangle', () => this.runAddRectangle(true), this.editOff),
      this.tool('Add outlined ellipse', 'circle', () => this.runAddEllipse(true), this.editOff),
      this.tool('Add line', 'line-segment', () => this.runAddLine(), this.editOff),
      this.tool('Add polygon', 'hexagon', () => this.runAddPolygon(), this.editOff),
      this.tool('Add polyline', 'line-segments', () => this.runAddPolyline(), this.editOff),
    ];
    const edit = [
      this.tool('Move right', 'arrow-right', () => this.runMoveRight(), () => !this.canEdit() || !this.selected()),
      this.tool('Undo', 'arrow-u-up-left', () => this.runUndo(), () => !this.canEdit(), { keys: `${mod}+Z`, attrs: key('Control+Z', 'Meta+Z') }),
      this.tool('Redo', 'arrow-u-up-right', () => this.runRedo(), () => !this.canEdit(), { keys: `${mod}+Shift+Z`, attrs: key('Control+Shift+Z', 'Meta+Shift+Z') }),
      this.tool('Group selection', 'plus-square', () => this.runGroup(), () => !this.canEdit() || !this.canGroup(), { keys: `${mod}+G`, attrs: key('Control+G', 'Meta+G') }),
      this.tool('Ungroup selection', 'minus-square', () => this.runUngroup(), () => !this.canEdit() || !this.canUngroup(), { keys: `${mod}+Shift+G`, attrs: key('Control+Shift+G', 'Meta+Shift+G') }),
      this.tool('Delete selection', 'trash', () => this.runDeleteSelection(), () => !this.canEdit() || !this.selected(), { keys: 'Delete' }),
      this.tool(() => this.showGrid() ? 'Hide grid' : 'Show grid', 'grid-four', () => this.toggleGrid(), () => !this.hasIcon()),
    ];
    return [{ label: 'Add shapes', tools: shapes }, { label: 'Edit', tools: edit }];
  });
  /** The modifier key named in shortcut tooltips (the shortcut itself accepts both Ctrl and Cmd). */
  readonly mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl';
  readonly booleanReason = signal<string | null>(null);
  readonly outlineReason = signal<string | null>(null);
  readonly canGroup = signal(false);
  readonly canUngroup = signal(false);
  readonly canStyle = signal(false);
  readonly canPosition = signal(false);
  readonly canLayout = signal(false);
  readonly xPosition = signal(0);
  readonly yPosition = signal(0);
  readonly currentFillColor = signal('#000000');
  readonly currentStrokeWidth = signal(1.75);
  readonly currentCornerRadius = signal(0);
  readonly canEditCornerRadius = signal(false);
  readonly setStyleValue = signal('outline');
  readonly setPadding = signal(2);
  readonly setStrokeWidth = signal(1.75);
  readonly setCornerRadius = signal(2);
  private readonly appRef = inject(ApplicationRef);
  readonly batchPreview = signal<BatchStylePreview | null>(null);
  readonly ruleDiagnostics = signal<(RuleDiagnostic & { fixable: boolean; fixReason?: string; dismiss?: true })[]>([]);
  readonly gridHint = signal('24 × 24');
  /** Set when the open icon's canvas is not the set grid (older projects, SVG source edits); empty otherwise. */
  readonly canvasNote = signal('');
  readonly canEditStroke = signal(false);
  readonly previewOnly = signal(this.phoneMedia.matches);
  readonly readOnly = signal(false);
  readonly caps = signal<BeginnerCapabilities>(beginnerCapabilities(null, 0, false));
  /** Weight and Roundness reshape a closed filled shape instead of editing a stroke or a rectangle radius. */
  readonly fillMode = computed(() => this.caps().weightMode === 'fill');
  readonly fillCorners = computed(() => this.caps().roundnessMode === 'fill');
  readonly notice = signal('');
  readonly recovered = signal<{ count: number; items: string[] } | null>(null);
  readonly showRecovered = signal(false);
  readonly showHome = signal(false);
  readonly recent = signal<RecentProject[]>([]);
  readonly showHomeScreen = computed(() => !this.hasProject() || this.showHome());
  readonly needsRecovery = signal(false);
  readonly checkpointRecovery = signal(false);
  readonly showGrid = signal(true);
  readonly showSizePreview = signal(false);
  readonly previewContext = signal<'Button' | 'Navigation' | 'Toolbar'>('Button');
  readonly previewSamples = signal<{ theme: 'Light' | 'Dark'; size: number; source: string }[]>([]);
  readonly showOverview = signal(false);
  /** Name of the variant being edited in Expert mode (the canvas shows it and edits become overrides), else empty. */
  readonly variantName = signal('');
  readonly expert = signal(false);
  readonly expertNode = signal<SceneNodeV1 | null>(null);
  readonly expertEditable = signal(false);
  readonly showStarters = signal(false);
  readonly starterQuery = signal('');
  readonly starterCategoryList = signal<string[]>([]);
  readonly starterPageItems = signal<StarterEntry[]>([]);
  readonly starterSummary = signal('Loading starters…');
  readonly starterHasPrevious = signal(false);
  readonly starterHasNext = signal(false);
  private starterEntries: readonly StarterEntry[] = [];
  private starterCategory = '';
  private starterPage = 0;
  readonly overviewQuery = signal('');
  readonly selectedIcons = signal<ReadonlySet<string>>(new Set());
  readonly selectedIconCount = computed(() => this.selectedIcons().size);
  readonly overviewItems = signal<{ id: string; name: string; preview: string; warnings: IconConsistencyWarning[]; moreWarnings: number }[]>([]);
  readonly overviewSummary = signal('');
  readonly overviewPadTop = signal(0);
  readonly overviewPadBottom = signal(0);
  private overviewViewport?: HTMLElement;
  private overviewFiltered: IconV1[] = [];
  private overviewFilteredKey = '';
  private overviewValidation: SetValidation | null = null;
  private overviewValidationKey = '';
  private validatingKey = '';
  private thumbnailCache = new Map<string, string>();
  private thumbnailCacheKey = '';
  private readonly onFocus = (): void => {
    if (!this.workspace) return;
    void this.workspace.refreshReadonly().then(() => this.refresh()).catch(error => this.error.set(this.message(error)));
  };
  private readonly onSaveKeydown = (event: KeyboardEvent): void => {
    if (!this.hasProject() || event.defaultPrevented) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.code === 'KeyK') {
      event.preventDefault();
      void this.openPalette();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.code === 'KeyS') {
      event.preventDefault();
      if (this.canEdit()) this.runSaveProject();
      return;
    }
    const id = this.registry?.matchShortcut(event);
    if (!id || document.querySelector('dialog[open]')) return;
    // Text fields keep their own undo, redo and selection shortcuts; everything else goes through the registry.
    const target = event.target;
    const editing = target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      && !(target instanceof HTMLInputElement && /^(checkbox|radio|button|range)$/.test(target.type));
    if (editing && id !== 'mode.expert') return;
    event.preventDefault();
    if (this.canQueueEdit() || id === 'mode.expert' || id === 'dock.validation') this.registry!.runPaletteCommand(this, id);
  };

  /** Service worker update flow (DO "Release and versioning"): prompt, never reload over unsaved-to-file work unconfirmed. */
  private watchForUpdates(): void {
    if (!this.swUpdate.isEnabled) return;
    this.updateSubscriptions.push(
      this.swUpdate.versionUpdates.subscribe(event => { if (event.type === 'VERSION_READY') this.updateReady.set(true); }),
      this.swUpdate.unrecoverable.subscribe(() => this.updateReady.set(true)));
    const check = (): void => { void this.swUpdate.checkForUpdate().catch(() => false); };
    this.updateCheckTimer = setInterval(check, 60 * 60 * 1000);
    document.addEventListener('visibilitychange', this.onVisibleCheck);
  }

  private readonly onVisibleCheck = (): void => {
    if (document.visibilityState === 'visible') void this.swUpdate.checkForUpdate().catch(() => false);
  };

  runApplyUpdate(): void {
    if (this.workspace?.hasUnsavedFileChanges) { this.confirmUpdateReload.set(true); return; }
    void this.reloadForUpdate();
  }

  dismissUpdate(): void { this.updateReady.set(false); this.confirmUpdateReload.set(false); }

  async reloadForUpdate(): Promise<void> {
    try { await this.swUpdate.activateUpdate(); } catch { /* an unrecoverable worker state is cleared by the reload itself */ }
    document.location.reload();
  }

  async ngOnInit(): Promise<void> {
    this.watchForUpdates();
    try {
      await assertBrowserCapabilities();
      const [{ BrowserWorkspace }, editorCore] = await Promise.all([
        import('./workspace.js'), import('@iconforge/editor-core'),
      ]);
      const { renderIconSvg } = editorCore;
      this.editorCore = editorCore;
      this.workspace = new BrowserWorkspace();
      this.workspace.onChanged = () => this.refresh();
      this.renderIconSvg = renderIconSvg;
      await this.workspace.openLast();
      void import('./palette-registry.js').then(registry => { this.registry = registry; });
      this.startWebMcp();
      window.addEventListener('focus', this.onFocus);
      window.addEventListener('keydown', this.onSaveKeydown);
      this.phoneMedia.addEventListener('change', this.onPhoneMediaChange);
      this.busy.set(false);
      this.refresh();
      void this.loadRecent();
    }
    catch (error) { this.error.set(this.message(error)); this.status.set('Could not open project'); }
  }

  /**
   * WU-39 / ADR-024: WebMCP is experimental. It loads only with the flag (`?webmcp=1`, or localStorage
   * `iconforge:flag:webmcp` = `1`) and a browser model context; otherwise nothing is fetched and nothing changes.
   */
  private startWebMcp(): void {
    let enabled = false;
    try { enabled = new URLSearchParams(location.search).get('webmcp') === '1' || localStorage.getItem('iconforge:flag:webmcp') === '1'; }
    catch { /* storage blocked: flag off */ }
    if (!enabled || !('modelContext' in document || 'modelContext' in navigator)) return;
    void import('./webmcp.js').then(({ startWebMcp }) => { this.webMcp = startWebMcp(this.workspace); })
      .catch(() => { /* experimental surface: absence or failure never affects the editor */ });
  }

  ngOnDestroy(): void {
    this.webMcp?.unregister();
    for (const subscription of this.updateSubscriptions) subscription.unsubscribe();
    if (this.updateCheckTimer) clearInterval(this.updateCheckTimer);
    document.removeEventListener('visibilitychange', this.onVisibleCheck);
    if (this.fileReminderTimer) clearTimeout(this.fileReminderTimer);
    window.removeEventListener('focus', this.onFocus);
    window.removeEventListener('keydown', this.onSaveKeydown);
    this.phoneMedia.removeEventListener('change', this.onPhoneMediaChange);
    if (this.workspace) void this.workspace.close();
  }

  private message(error: unknown): string {
    return describeImportError(error) ?? (error instanceof Error ? error.message : String(error));
  }

  private refresh(): void {
    this.drawScreen?.instance.keepIcon();
    const project = this.workspace.project;
    if (this.removedIcon() && this.removedIcon()!.revision !== project?.revision) this.removedIcon.set(null);
    if (this.batchPreview() && this.batchPreview()!.revision !== project?.revision) this.batchPreview.set(null);
    const icon = this.workspace.icon;
    this.ruleDiagnostics.set(this.workspace.ruleFindings);
    this.projectName.set(project?.name ?? 'No project');
    this.icons.set(project?.icons.map(item => ({ id: item.id, name: item.name })) ?? []);
    this.activeIconId.set(icon?.id ?? null);
    this.activeIconName.set(icon?.name ?? '');
    this.accessibilityKind.set(icon?.accessibility.kind ?? 'decorative');
    this.accessibilityLabel.set(icon?.accessibility.label ?? icon?.name ?? '');
    this.motionPreset.set(icon?.motion?.preset ?? 'none');
    this.motionDuration.set(icon?.motion?.durationMs ?? 1000);
    this.motionRepeat.set(icon?.motion?.repeat ?? 'infinite');
    const selectedIds = this.workspace.selection.snapshot.nodeIds;
    this.selected.set(selectedIds.length > 0);
    const layerBases = icon?.nodes.map(node => ({ id: node.id, visible: node.visible, locked: node.locked,
      label: node.name ?? (node.type === 'rect' ? 'Rectangle' : node.type[0]!.toUpperCase() + node.type.slice(1)) })) ?? [];
    const totals = new Map<string, number>();
    for (const layer of layerBases) totals.set(layer.label, (totals.get(layer.label) ?? 0) + 1);
    const sequence = new Map<string, number>();
    this.layers.set(layerBases.map(layer => {
      const number = (sequence.get(layer.label) ?? 0) + 1;
      sequence.set(layer.label, number);
      return { id: layer.id, label: totals.get(layer.label)! > 1 ? `${layer.label} ${number}` : layer.label,
        selected: selectedIds.includes(layer.id), visible: layer.visible, locked: layer.locked };
    }));
    this.canGroup.set(selectedIds.length > 1 && selectedIds.every(id => icon?.nodes.some(node => node.id === id)));
    this.canUngroup.set(this.workspace.canUngroupSelection);
    this.booleanReason.set(this.workspace.expertMode ? this.workspace.booleanBlockedReason : 'Expert mode only.');
    this.outlineReason.set(this.workspace.expertMode ? this.workspace.outlineBlockedReason : 'Expert mode only.');
    const caps = beginnerCapabilities(this.workspace.selectedNode, selectedIds.length, this.workspace.canLayoutSelection);
    this.caps.set(caps);
    this.canStyle.set(caps.colour.enabled);
    const position = this.workspace.position;
    this.canPosition.set(caps.size.enabled);
    this.canLayout.set(caps.align.enabled);
    this.xPosition.set(position?.[0] ?? 0);
    this.yPosition.set(position?.[1] ?? 0);
    this.currentFillColor.set(this.workspace.fillColor);
    this.currentStrokeWidth.set(this.workspace.strokeWidth ?? project?.designSystem.stroke.width ?? 1.75);
    this.currentCornerRadius.set(this.workspace.cornerRadius ?? 0);
    this.canEditCornerRadius.set(caps.roundness.enabled);
    this.setStyleValue.set(project?.designSystem.style ?? 'outline');
    this.setStrokeWidth.set(project?.designSystem.stroke.width ?? 1.75);
    this.setPadding.set(project?.designSystem.safeArea.top ?? 2);
    this.setCornerRadius.set(project?.designSystem.cornerRadius ?? 2);
    this.gridHint.set(icon ? `${icon.viewBox[2]} × ${icon.viewBox[3]}` : project
      ? `${project.designSystem.grid.width} × ${project.designSystem.grid.height}` : '24 × 24');
    this.canvasNote.set(project && icon && (icon.viewBox[0] !== 0 || icon.viewBox[1] !== 0
      || icon.viewBox[2] !== project.designSystem.grid.width || icon.viewBox[3] !== project.designSystem.grid.height)
      ? `Canvas mismatch: this icon is ${icon.viewBox[2]} × ${icon.viewBox[3]} but the set grid is ${project.designSystem.grid.width} × ${project.designSystem.grid.height}, so grid and safe-area checks use the icon's own units. Import the SVG again to fit it to the set.`
      : '');
    this.canEditStroke.set(caps.weight.enabled);
    this.refreshExpert();
    this.hasIcon.set(Boolean(icon));
    this.hasProject.set(Boolean(project));
    this.canExportSprite.set(this.workspace.canExportSprite);
    this.storageWarning.set(Boolean(project && this.workspace.storageDurability
      && this.workspace.storageDurability !== 'persistent'));
    this.refreshFileReminder();
    this.readOnly.set(Boolean(project) && !this.workspace.writable);
    this.needsRecovery.set(this.workspace.needsRecovery);
    this.checkpointRecovery.set(this.workspace.checkpointRecovery);
    this.variantName.set(this.workspace.activeVariant?.name ?? '');
    this.drawable.set(Boolean(project) && this.workspace.writable && !this.workspace.needsRecovery && !this.variantName());
    this.syncEditable();
    // While an action is in flight the chip keeps saying so: a refresh triggered by something else (storage durability, lock events)
    // must not show the previous "Saved ..." text next to an edit whose write has not completed.
    this.status.set(this.activity || this.workspace.saveStatus);
    this.notice.set(this.workspace.notice);
    this.recovered.set(this.workspace.recoveredChanges ? {
      count: this.workspace.recoveredChanges.count,
      items: this.workspace.recoveredChanges.items.map(type => type.replace(/([a-z])([A-Z])/g, '$1 $2').replace('.', ': ').toLowerCase()),
    } : null);
    this.error.set(this.workspace.error);
    this.refreshOverview(project);
    this.refreshSizePreview(project, icon);
    this.renderCanvas();
    // Undo can remove the icon being drawn (a new icon's own add): leave the Draw screen then.
    if (this.drawScreen && !icon) this.closeDraw();
    else this.drawScreen?.instance.refresh();
  }

  /** On a phone the editor takes edits only from the Draw screen. */
  private syncEditable(): void {
    const queueable = this.drawable() && (!this.previewOnly() || this.drawing());
    this.canQueueEdit.set(queueable);
    this.canEdit.set(queueable && !this.busy());
  }

  private renderCanvas(): void {
    const project = this.workspace.project;
    const icon = this.workspace.icon;
    const host = this.canvas?.nativeElement;
    if (!host) return;
    host.replaceChildren();
    if (!project || !icon) return;
    const options: Parameters<App['renderIconSvg']>[3] = {};
    const variant = this.workspace.activeVariant;
    if (this.workspace.preview) options.preview = this.workspace.preview;
    if (this.workspace.pathPreview) options.pathPreview = this.workspace.pathPreview;
    const shown = this.workspace.display;
    if (!shown) return;
    const svg = this.renderIconSvg(document, shown.project, shown.icon, options);
    svg.setAttribute('aria-label', `${icon.name}${variant ? ` (${variant.name} variant)` : ''} drawing`);
    if (this.showGrid()) this.addGuides(svg, project.designSystem.safeArea, icon.viewBox);
    for (const id of this.workspace.selection.snapshot.nodeIds) {
      svg.querySelector(`[data-node-id="${id}"]`)?.setAttribute('data-selected', 'true');
    }
    const pathNode = this.expert() ? this.workspace.selectedPath : null;
    const rendered = pathNode && svg.querySelector(`[data-node-id="${pathNode.id}"]`);
    if (pathNode && rendered) {
      // Node handles share the path's coordinate system: same parent, same transform.
      const handles = this.editorCore.renderPathHandles(document, this.workspace.pathPreview?.path ?? pathNode.path,
        this.workspace.currentPathPoint, Math.max(icon.viewBox[2], icon.viewBox[3]) / 24);
      const transform = rendered.getAttribute('transform');
      if (transform) handles.setAttribute('transform', transform);
      rendered.after(handles);
    }
    host.append(svg);
  }

  private refreshFileReminder(): void {
    if (!this.workspace.hasUnsavedFileChanges) {
      if (this.fileReminderTimer) clearTimeout(this.fileReminderTimer);
      this.fileReminderTimer = null;
      this.fileReminder.set(false);
    } else if (!this.fileReminderTimer && !this.fileReminder()) {
      this.fileReminderTimer = setTimeout(() => {
        this.fileReminderTimer = null;
        if (this.workspace.hasUnsavedFileChanges) this.fileReminder.set(true);
      }, 30 * 60 * 1000);
    }
  }

  private refreshSizePreview(project: NonNullable<BrowserWorkspace['project']> | null,
    icon: NonNullable<BrowserWorkspace['icon']> | null): void {
    if (!project || !icon || !this.showSizePreview()) { this.previewSamples.set([]); return; }
    const samples: { theme: 'Light' | 'Dark'; size: number; source: string }[] = [];
    for (const theme of ['Light', 'Dark'] as const) {
      const svg = this.renderIconSvg(document, project, icon, { theme: theme.toLowerCase() as 'light' | 'dark' });
      svg.setAttribute('color', theme === 'Light' ? '#17233d' : '#ffffff');
      const source = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
      for (const size of [16, 20, 24, 32]) samples.push({ theme, size, source });
    }
    this.previewSamples.set(samples);
  }

  private refreshOverview(project: NonNullable<BrowserWorkspace['project']> | null): void {
    if (!project || !this.showOverview()) { this.overviewItems.set([]); return; }
    const query = this.overviewQuery().trim().toLowerCase();
    const key = `${project.id}:${project.revision}:${query}`;
    if (key !== this.overviewFilteredKey) {
      this.overviewFilteredKey = key;
      this.overviewFiltered = project.icons.filter(icon => icon.name.toLowerCase().includes(query))
        .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    }
    const cacheKey = `${project.id}:${project.revision}`;
    if (cacheKey !== this.thumbnailCacheKey) { this.thumbnailCacheKey = cacheKey; this.thumbnailCache.clear(); }
    if (this.overviewValidationKey !== cacheKey && this.validatingKey !== cacheKey) {
      this.validatingKey = cacheKey;
      void validateSetInWorker(project).then(result => {
        this.overviewValidation = result;
        this.overviewValidationKey = cacheKey;
        this.renderOverviewWindow();
      }).catch(() => { this.overviewValidation = null; });
    }
    this.renderOverviewWindow();
  }

  /** Renders only the rows near the scroll position (hard cap LIVE_THUMBNAIL_LIMIT); the rest have no DOM. */
  renderOverviewWindow(): void {
    const project = this.workspace?.project;
    if (!project || !this.showOverview()) return;
    const viewport = this.overviewViewport;
    if (viewport && !viewport.clientWidth) { requestAnimationFrame(() => this.renderOverviewWindow()); }
    const filtered = this.overviewFiltered;
    const window = overviewWindow(filtered.length, viewport?.scrollTop ?? 0,
      viewport?.clientWidth || 800, viewport?.clientHeight || 600);
    const validation = this.overviewValidationKey === `${project.id}:${project.revision}` ? this.overviewValidation : null;
    this.overviewItems.set(filtered.slice(window.start, window.end).map(icon => {
      let preview = this.thumbnailCache.get(icon.id);
      if (!preview) {
        const svg = this.renderIconSvg(document, project, icon);
        preview = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
        this.thumbnailCache.set(icon.id, preview);
      }
      const warnings = validation?.warnings.get(icon.id) ?? [];
      return { id: icon.id, name: icon.name, preview, done: icon.done, warnings: warnings.slice(0, 2),
        moreWarnings: Math.max(0, warnings.length - 2) };
    }));
    this.overviewPadTop.set(window.padTop);
    this.overviewPadBottom.set(window.padBottom);
    const flagged = validation ? filtered.filter(icon => validation.warnings.has(icon.id)).length : 0;
    const done = filtered.filter(icon => icon.done).length;
    this.overviewSummary.set(filtered.length
      ? `${filtered.length} ${filtered.length === 1 ? 'icon' : 'icons'}${validation
        ? flagged ? `, ${flagged} with warnings` : ', no warnings' : ', checking…'}${done ? `, ${done} done` : ''}`
      : 'No matching icons');
  }

  attachOverviewViewport(viewport: HTMLElement): void { this.overviewViewport = viewport; this.renderOverviewWindow(); }

  private addGuides(svg: SVGSVGElement,
    safe: { top: number; right: number; bottom: number; left: number },
    viewBox: [number, number, number, number]): void {
    const guides = this.workspace.guides;
    if (!guides) return;
    const ns = 'http://www.w3.org/2000/svg';
    const group = document.createElementNS(ns, 'g');
    group.setAttribute('data-editor-grid', '');
    group.setAttribute('pointer-events', 'none');
    for (const x of guides.vertical) {
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', String(x));
      line.setAttribute('y1', String(viewBox[1]));
      line.setAttribute('x2', String(x));
      line.setAttribute('y2', String(viewBox[1] + viewBox[3]));
      group.append(line);
    }
    for (const y of guides.horizontal) {
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', String(viewBox[0]));
      line.setAttribute('y1', String(y));
      line.setAttribute('x2', String(viewBox[0] + viewBox[2]));
      line.setAttribute('y2', String(y));
      group.append(line);
    }
    const area = document.createElementNS(ns, 'rect');
    area.setAttribute('data-safe-area', '');
    area.setAttribute('x', String(viewBox[0] + safe.left));
    area.setAttribute('y', String(viewBox[1] + safe.top));
    area.setAttribute('width', String(viewBox[2] - safe.left - safe.right));
    area.setAttribute('height', String(viewBox[3] - safe.top - safe.bottom));
    group.append(area);
    svg.insertBefore(group, svg.querySelector('[data-node-id]'));
  }

  /** Status text of the action currently in flight; empty when idle. */
  private activity = '';

  /**
   * Editing commands run one at a time, in the order they were issued. A command that arrives while an earlier one is still being
   * persisted (a keyboard shortcut, the end of a drag, a click that raced the disabled state under heavy CPU load) waits in this queue
   * instead of being dropped. The editor stays busy until the queue is empty, so controls stay disabled and the status chip says
   * "Saving…" for the whole run. Every entry runs exactly once.
   */
  private readonly commandQueue: { action: () => Promise<void>; failureStatus: string; activity: string; phone: boolean; done: () => void }[] = [];
  private draining = false;
  /** Pending commands beyond this are refused with a message: a held-down shortcut must not build an unbounded backlog. */
  private static readonly MAX_PENDING_COMMANDS = 64;

  /** Resolves when `action` has finished (or was refused). Callers that do not need the result use `void this.run(...)`. */
  private run(action: () => Promise<void>, failureStatus = 'Save failed', activity = 'Saving…', phone = this.drawing()): Promise<void> {
    // Something else that is not a queued command (starting up, an export download) holds the editor: not a state to queue behind.
    if ((this.previewOnly() && !phone) || (this.busy() && !this.draining)) return Promise.resolve();
    if (this.commandQueue.length >= App.MAX_PENDING_COMMANDS) {
      this.error.set('Too many actions are waiting. Try again in a moment.');
      return Promise.resolve();
    }
    return new Promise<void>(done => {
      this.commandQueue.push({ action, failureStatus, activity, phone, done });
      if (!this.draining) void this.drain();
    });
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      for (let next = this.commandQueue.shift(); next; next = this.commandQueue.shift()) {
        if (this.previewOnly() && !next.phone) { next.done(); continue; } // the window became a phone-sized preview while this waited
        this.busy.set(true);
        this.canEdit.set(false);
        this.activity = next.activity;
        this.status.set(this.activity);
        // Render the disabled state before the click returns: otherwise the next click or edit can reach controls
        // that are about to be replaced.
        this.appRef.tick();
        try { await next.action(); }
        catch (error) {
          this.workspace.error = this.message(error);
          this.workspace.saveStatus = next.failureStatus;
        }
        finally {
          this.activity = '';
          // Still busy while more commands wait, so the controls do not flicker enabled between two queued commands.
          if (this.commandQueue.length === 0) this.busy.set(false);
          this.refresh();
          next.done();
        }
      }
    } finally { this.draining = false; }
  }

  private async loadRecent(): Promise<void> {
    try { this.recent.set(await this.workspace.listProjects()); }
    catch { this.recent.set([]); }
  }

  openHome(): void { this.showHome.set(true); void this.loadRecent(); }

  dismissRecovered(): void {
    this.workspace.dismissRecovered();
    this.showRecovered.set(false);
    this.refresh();
  }

  private startStyle(style: string, weight: string, roundness: string): StartStyle {
    if (!weight.trim() || !roundness.trim()) throw new TypeError('Enter stroke weight and roundness');
    if (style !== 'outline' && style !== 'filled' && style !== 'duotone') throw new TypeError('Choose a visual language');
    return { style, strokeWidth: Number(weight), cornerRadius: Number(roundness) };
  }

  private gridPreset(value: string): IconGridPreset {
    const size = Number(value);
    if (size !== 16 && size !== 24 && size !== 32) throw new TypeError('Unknown icon grid preset');
    return size;
  }

  runStart(kind: 'pick' | 'shapes', { grid, style, weight, roundness }: StartChoices): void {
    void this.run(async () => {
      await this.workspace.create(this.gridPreset(grid), this.startStyle(style, weight, roundness));
      this.resetOverview();
      this.showHome.set(false);
      if (kind === 'shapes') await this.workspace.addIcon();
      else this.toggleStarters();
    });
  }

  runImportSet(event: Event, { grid, style, weight, roundness }: StartChoices): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.files?.length) return;
    const files = Array.from(input.files).slice(0, 500);
    input.value = '';
    this.importMessages.set([]);
    void this.run(async () => {
      await this.workspace.create(this.gridPreset(grid), this.startStyle(style, weight, roundness));
      this.resetOverview();
      this.showHome.set(false);
      const messages: string[] = [];
      let imported = 0;
      for (const file of files) {
        if (file.size > 2 * 1024 * 1024) { messages.push(`${file.name}: skipped (import.source-limit)`); continue; }
        try {
          const diagnostics = await this.workspace.importSvg(new Uint8Array(await file.arrayBuffer()), file.name);
          imported++;
          for (const diagnostic of diagnostics) messages.push(`${file.name}: ${diagnostic.message}`);
        } catch (error) { messages.push(`${file.name}: skipped (${this.message(error)})`); }
      }
      this.importMessages.set([`Imported ${imported} of ${files.length} files`, ...messages.slice(0, 50)]);
    }, 'Import failed');
  }

  runOpenRecent(id: string): void {
    void this.run(async () => {
      await this.workspace.openProject(id);
      this.resetOverview();
      this.showHome.set(false);
    }, 'Open failed');
  }

  private resetOverview(): void {
    this.showOverview.set(false);
    this.showStarters.set(false);
    this.showSizePreview.set(false);
    this.overviewQuery.set('');
    this.overviewFilteredKey = '';
  }

  runCreate(value = '24'): void {
    const size = Number(value);
    if (size !== 16 && size !== 24 && size !== 32) { this.error.set('Unknown icon grid preset'); return; }
    void this.run(async () => { await this.workspace.create(size as IconGridPreset); this.resetOverview(); this.showHome.set(false); });
  }
  /** With the File System Access API, open through the native picker so the file stays bound for saving. */
  onOpenProjectClick(event: Event): void {
    if (!('showOpenFilePicker' in window)) return;
    event.preventDefault();
    if (this.busy() || this.previewOnly()) return;
    void this.workspace.pickProjectToOpen().then(opened => {
      if (opened === 'unsupported') { (event.target as HTMLInputElement).click(); return; }
      if (!opened) return;
      return this.run(async () => {
        await this.workspace.openProjectFile(opened.bytes, opened.handle);
        this.resetOverview();
        this.showHome.set(false);
      }, 'Open failed');
    }).catch(error => this.error.set(this.message(error)));
  }
  runOpenProject(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.files?.length) return;
    const file = input.files[0]!;
    input.value = '';
    if (file.size > 64 * 1024 * 1024) { this.error.set('project-archive.size-limit'); return; }
    void this.run(async () => {
      await this.workspace.openProjectFile(new Uint8Array(await file.arrayBuffer()));
      this.resetOverview();
      this.showHome.set(false);
    }, 'Open failed');
  }
  runRenameIconById({ id, name }: { id: string; name: string }): void { void this.run(() => this.workspace.renameIcon(name, id)); }
  runRemoveIcon(id: string): void {
    void this.run(async () => {
      const name = this.workspace.project?.icons.find(icon => icon.id === id)?.name;
      if (name === undefined) return;
      await this.workspace.removeIcon(id);
      if (this.selectedIcons().has(id)) this.toggleIconSelection(id);
      this.removedIcon.set({ name, revision: this.workspace.project!.revision });
    });
  }
  runUndoRemove(): void { void this.run(() => this.workspace.undo()); }
  runAddIcon(): void { void this.run(() => this.workspace.addIcon()); }
  runRenameProject(name: string): void { void this.run(() => this.workspace.renameProject(name)); }
  runAddStarter(name: StarterIconName): void { void this.run(() => this.workspace.addStarterIcon(name)); }
  toggleStarters(): void {
    this.showStarters.update(value => !value);
    if (!this.showStarters() || this.starterEntries.length) return;
    void loadStarterLibrary().then(entries => {
      this.starterEntries = entries;
      this.starterCategoryList.set(starterCategories(entries));
      this.updateStarters();
    }).catch(error => this.error.set(this.message(error)));
  }
  setStarterQuery(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    this.starterQuery.set(event.target.value);
    this.starterPage = 0;
    this.updateStarters();
  }
  setStarterCategory(event: Event): void {
    if (!(event.target instanceof HTMLSelectElement)) return;
    this.starterCategory = event.target.value;
    this.starterPage = 0;
    this.updateStarters();
  }
  changeStarterPage(delta: number): void { this.starterPage = Math.max(0, this.starterPage + delta); this.updateStarters(); }
  private updateStarters(): void {
    const pageSize = 24;
    const filtered = filterStarters(this.starterEntries, this.starterQuery(), this.starterCategory);
    this.starterPage = Math.min(this.starterPage, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
    const start = this.starterPage * pageSize;
    this.starterPageItems.set(filtered.slice(start, start + pageSize));
    this.starterSummary.set(filtered.length
      ? `Showing ${start + 1}–${Math.min(start + pageSize, filtered.length)} of ${filtered.length} starters`
      : 'No matching starters');
    this.starterHasPrevious.set(this.starterPage > 0);
    this.starterHasNext.set(start + pageSize < filtered.length);
  }
  runRenameIcon(name: string): void { void this.run(() => this.workspace.renameIcon(name)); }
  setAccessibilityKind(event: Event): void {
    const input = event.target;
    if (input instanceof HTMLSelectElement && isAccessibilityKind(input.value)) {
      this.accessibilityKind.set(input.value);
    }
  }
  runIconAccessibility(kind: string, label: string): void {
    if (!isAccessibilityKind(kind)) return;
    void this.run(() => this.workspace.setIconAccessibility(kind, label));
  }
  runIconMotion(preset: string, duration: string, repeat: string): void {
    if (preset === 'none') { void this.run(() => this.workspace.setIconMotion(null)); return; }
    if (!App.MOTION_PRESETS.includes(preset as MotionPresetV1) || (repeat !== 'infinite' && repeat !== 'once')) return;
    const durationMs = Number(duration);
    if (!duration.trim() || !Number.isInteger(durationMs) || durationMs < 200 || durationMs > 10000) {
      this.error.set('Enter a duration from 200 to 10000 milliseconds'); return;
    }
    void this.run(() => this.workspace.setIconMotion({ preset: preset as MotionPresetV1, durationMs, repeat }));
  }
  /** Plays the applied motion on the canvas with the same keyframes the export writes; a loop plays three times. */
  async previewMotion(): Promise<void> {
    const { MOTION_PRESETS, motionTiming, strokeLengthBound } = await import('@iconforge/project-model');
    const project = this.workspace.project;
    const icon = this.workspace.icon;
    const svg = this.canvas?.nativeElement.querySelector('svg');
    if (!project || !icon || !svg) return;
    if (!icon.motion) { this.error.set('Apply a motion first, then preview it.'); return; }
    for (const animation of this.motionPreviews) animation.cancel();
    const preset = MOTION_PRESETS[icon.motion.preset];
    const timing = { ...motionTiming(icon.motion), iterations: icon.motion.repeat === 'once' ? 1 : 3 };
    if (preset.transforms) {
      svg.style.transformOrigin = '50% 50%';
      this.motionPreviews = [svg.animate(preset.frames.map(frame => ({ offset: frame.offset,
        ...(frame.transform === undefined ? {} : { transform: frame.transform }),
        ...(frame.opacity === undefined ? {} : { opacity: frame.opacity }) })), timing)];
      return;
    }
    const length = String(strokeLengthBound(project, icon));
    const strokes = [...svg.querySelectorAll<SVGGeometryElement>('[data-node-id]')];
    this.motionPreviews = strokes.map(element => element.animate([
      { offset: 0, strokeDasharray: length, strokeDashoffset: length }, { offset: 1, strokeDasharray: length, strokeDashoffset: '0' }], timing));
  }
  runUpdateSetStyle(style: string, width: string, roundness: string): void {
    if (!width.trim() || !roundness.trim()) { this.error.set('Enter stroke width and roundness'); return; }
    void this.run(() => this.workspace.updateSetStyle(
      style as 'outline' | 'filled' | 'duotone' | 'custom', Number(width), Number(roundness)));
  }
  runUpdateSetPadding(padding: string): void {
    if (!padding.trim()) { this.error.set('Enter a padding'); return; }
    void this.run(() => this.workspace.updateSetPadding(Number(padding)));
  }
  runPreviewBatch(kind: BatchKind, subsetIconIds?: string[], selected = false): void {
    void this.run(async () => {
      try {
        this.batchPreview.set(await this.workspace.previewBatchStyle(kind, subsetIconIds, selected));
        this.workspace.error = '';
      } catch (error) {
        this.batchPreview.set(null);
        this.workspace.error = this.message(error);
      }
    }, 'Save failed', 'Preparing preview…');
  }
  /** Make Consistent: dry-run the combined stroke, corner and paint policy for the selected icons, else the whole set. */
  runMakeConsistent(): void {
    const chosen = [...this.selectedIcons()];
    this.runPreviewBatch('consistent', chosen.length ? chosen : undefined, chosen.length > 0);
  }
  toggleIconSelection(iconId: string): void {
    const next = new Set(this.selectedIcons());
    if (!next.delete(iconId)) next.add(iconId);
    this.selectedIcons.set(next);
  }
  runApplyBatchStyle(): void {
    const preview = this.batchPreview();
    if (preview) void this.run(async () => {
      await this.workspace.applyBatchStyle(preview);
      this.batchPreview.set(null);
    });
  }
  runApplyRuleFix(diagnostic: RuleDiagnostic): void {
    void this.run(() => this.workspace.applyRuleFix(diagnostic));
  }
  runImportSvg(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.files?.length) return;
    const file = input.files[0]!;
    input.value = '';
    this.importMessages.set([]);
    if (file.size > 2 * 1024 * 1024) { this.error.set('import.source-limit'); return; }
    void this.run(async () => {
      const diagnostics = await this.workspace.importSvg(new Uint8Array(await file.arrayBuffer()), file.name);
      this.importMessages.set(diagnostics.map(diagnostic => diagnostic.message));
    }, 'Import failed');
  }
  runAddRectangle(outline = false): void { void this.run(() => this.workspace.addRectangle(false, outline)); }
  runAddRoundedRectangle(): void { void this.run(() => this.workspace.addRectangle(true)); }
  runAddEllipse(outline = false): void { void this.run(() => this.workspace.addEllipse(outline)); }
  runAddLine(): void { void this.run(() => this.workspace.addLine()); }
  runAddPolygon(): void { void this.run(() => this.workspace.addPolygon()); }
  runAddPolyline(): void { void this.run(() => this.workspace.addPolygon(false)); }
  runTakeOver(): void { void this.run(() => this.workspace.takeOver(), undefined, undefined, true); }
  runRecover(): void { void this.run(() => this.workspace.recover()); }
  runGroup(): void { void this.run(() => this.workspace.groupSelected()); }
  runUngroup(): void { void this.run(() => this.workspace.ungroupSelected()); }
  runDeleteSelection(): void { void this.run(() => this.workspace.removeSelected()); }
    runPosition(x: string, y: string): void {
    if (!x.trim() || !y.trim()) { this.error.set('Enter both position values'); return; }
    void this.run(() => this.workspace.setPosition(Number(x), Number(y)));
  }
  runScale(percent: string): void {
    if (!percent.trim()) { this.error.set('Enter a scale percent'); return; }
    void this.run(() => this.workspace.scaleSelected(Number(percent)));
  }
  runRotation(degrees: string): void {
    if (!degrees.trim()) { this.error.set('Enter rotation degrees'); return; }
    void this.run(() => this.workspace.rotateSelected(Number(degrees)));
  }
  runFlip(axis: 'horizontal' | 'vertical'): void {
    void this.run(() => this.workspace.flipSelected(axis));
  }
  runLayout(kind: string): void {
    if (!['left', 'center-x', 'right', 'top', 'center-y', 'bottom', 'distribute-x', 'distribute-y'].includes(kind)) {
      this.error.set('Invalid layout action'); return;
    }
    void this.run(() => this.workspace.layoutSelected(kind as Parameters<BrowserWorkspace['layoutSelected']>[0]));
  }
  runLayerVisible(id: string, visible: boolean): void {
    void this.run(() => this.workspace.setLayerVisible(id, visible));
  }
  runLayerLocked(id: string, locked: boolean): void {
    void this.run(() => this.workspace.setLayerLocked(id, locked));
  }
  runFillColor(color: string): void { void this.run(() => this.workspace.setFillColor(color)); }
  runStrokeWidth(width: string): void {
    if (!width.trim()) { this.error.set(this.fillMode() ? 'Enter how much to thicken' : 'Enter a stroke width'); return; }
    void this.run(() => this.fillMode()
      ? this.workspace.reshapeSelected({ kind: 'offset', distance: Number(width), join: 'miter' })
      : this.workspace.setStrokeWidth(Number(width)));
  }
  runCornerRadius(radius: string): void {
    if (!radius.trim()) { this.error.set(this.fillCorners() ? 'Enter a corner radius' : 'Enter shape roundness'); return; }
    void this.run(() => this.fillCorners()
      ? this.workspace.reshapeSelected({ kind: 'round', radius: Number(radius) })
      : this.workspace.setCornerRadius(Number(radius)));
  }
  /** Command palette (lazy): Ctrl or Cmd+K, or the Commands button. Commands run through the same methods as the buttons. */
  async openPalette(origin?: Event): Promise<void> {
    if (!this.hasProject() || !this.paletteHost || (this.previewOnly() && this.drawing())) return;
    // Recorded before the lazy chunk loads, while the event still knows its control (WebKit does not focus clicked buttons).
    const invoker = FocusReturn.invokerOf(origin);
    try {
      if (!this.palette) {
        const { CommandPalette } = await import('./command-palette.js');
        this.palette = this.paletteHost.createComponent(CommandPalette);
      }
      this.palette.instance.open(this, invoker);
    } catch (error) { this.error.set(this.message(error)); }
  }

  /** Draw (ADR-037, lazy): the screen and the sketch engine load on first use. */
  async openDraw(origin?: Event): Promise<void> {
    if (!this.drawable() || !this.hasIcon() || !this.drawHost || this.drawing()) return;
    this.drawReturn.capture(origin);
    this.drawing.set(true);
    this.syncEditable();
    try {
      const { DrawScreen } = await import('./draw-screen.js');
      if (!this.drawing()) return;
      this.showHome.set(false);
      this.drawScreen = this.drawHost.createComponent(DrawScreen);
      const app = this;
      this.drawScreen.instance.open({ workspace: this.workspace, canQueueEdit: this.canQueueEdit, status: this.status, mod: this.mod,
        run: action => app.run(action), close: () => app.closeDraw(),
        trace: this.tracerInBuild && !this.previewOnly() ? (file, event) => void app.openTraceImage(event, file) : null,
        select: id => app.chooseIcon(id), export: event => app.openExportWizard(event) });
      this.appRef.tick();
      this.drawScreen.instance.refresh();
      this.drawScreen.location.nativeElement.querySelector('.draw-tools button')?.focus();
    } catch (error) { this.closeDraw(); this.error.set(this.message(error)); }
  }
  closeDraw(): void {
    if (!this.drawing()) return;
    this.drawScreen?.destroy();
    this.drawScreen = null;
    this.drawing.set(false);
    this.syncEditable();
    this.appRef.tick();
    this.drawReturn.restore();
  }
  runDrawNewIcon(origin?: Event): void {
    const invoker = FocusReturn.invokerOf(origin);
    void this.run(async () => {
      if (!this.workspace.project) { await this.workspace.create(24); this.resetOverview(); }
      await this.workspace.addIcon();
    }, undefined, undefined, true).then(() => this.openDraw(invoker ? ({ currentTarget: invoker } as unknown as Event) : undefined));
  }

  /**
   * Trace image (ADR-030, lazy): the dialog, its worker and the tracer load on first use. The traced SVG comes back through
   * `addTracedIcon` and enters as an ordinary `icon.importSvg` command.
   */
  async openTraceImage(origin?: Event, file?: File): Promise<void> {
    if (!this.canEdit() || !this.traceHost) return;
    // A build-time constant: when it is false the bundler drops this block, and with it the dialog, its worker and the tracer.
    if (__ICONFORGE_TRACER__) {
      const invoker = FocusReturn.invokerOf(origin);
      try {
        if (!this.traceDialog) {
          const { TraceDialog } = await loadTraceDialog();
          this.traceDialog = this.traceHost.createComponent(TraceDialog);
        }
        this.traceDialog.instance.open({
          gridSize: () => this.workspace.project?.designSystem.grid.width ?? 24,
          canEdit: () => this.canEdit() || this.traceBusy,
          addTracedIcon: (svg, fileName, tracedFrom) => this.addTracedIcon(svg, fileName, tracedFrom),
        }, invoker, file);
      } catch (error) { this.error.set(this.message(error)); }
    }
  }
  /** Set while Add icon runs: `run` disables editing, and the dialog's own button must not read that as "cannot edit". */
  private traceBusy = false;
  private async addTracedIcon(svg: Uint8Array, fileName: string, tracedFrom: TracedFromV1): Promise<string | null> {
    if (this.busy()) return 'The editor is busy. Try again in a moment.';
    let failure: string | null = null;
    this.importMessages.set([]);
    this.traceBusy = true;
    try {
      await this.run(async () => {
        try {
          const diagnostics = await this.workspace.importTracedSvg(svg, fileName, tracedFrom);
          this.importMessages.set(diagnostics.map(diagnostic => diagnostic.message));
        } catch (error) { failure = this.message(error); throw error; }
      }, 'Import failed');
    } finally { this.traceBusy = false; }
    return failure;
  }

  /** Validation dock: select the diagnostic's layer and move focus to it in the layer list. */
  jumpToDiagnostic(item: RuleDiagnostic): void {
    if (!item.nodeId) return;
    if (item.iconId !== this.workspace.currentIconId) { this.workspace.currentIconId = item.iconId; this.workspace.selection.clear(); }
    this.workspace.select(item.nodeId);
    this.refresh();
    this.appRef.tick();
    document.querySelector<HTMLElement>('.layer.active button')?.focus();
  }

  /** Switch the Expert dock to a tab and focus it (Expert mode only). */
  showDockTab(tab: DockTabName): void {
    const dock = this.expertPanels?.dock.instance;
    if (!dock) { if (this.expert()) this.pendingDockTab = tab; return; } // the lazy panels are still loading: open the tab as soon as they exist
    this.pendingDockTab = null;
    dock.active.set(tab);
    this.appRef.tick();
    document.getElementById(`dock-tab-${tab}`)?.focus();
  }

  toggleExpert(): void {
    this.workspace.setExpertMode(!this.expert());
    this.refresh();
  }

  private refreshExpert(): void {
    this.expert.set(Boolean(this.workspace.project) && this.workspace.expertMode);
    const node = this.expert() ? this.workspace.selectedNode : null;
    this.expertNode.set(node);
    this.expertEditable.set(Boolean(node && !node.locked && this.workspace.writable
      && !this.workspace.needsRecovery && !this.previewOnly()));
    if (!this.expert()) {
      this.expertPanels?.inspector.destroy();
      this.expertPanels?.dock.destroy();
      this.expertPanels = null;
      this.pendingDockTab = null;
      return;
    }
    if (this.expertPanels) { this.updateExpertPanels(); return; }
    if (this.expertLoading) return;
    // Expert panels are a lazy chunk: Beginner never downloads them and the shell stays inside its budget.
    this.expertLoading = true;
    void import('./expert-panels.js').then(({ ExpertDock, ExpertInspector }) => {
      this.expertLoading = false;
      if (!this.expert() || this.expertPanels || !this.expertInspectorHost || !this.expertDockHost) return;
      const inspector = this.expertInspectorHost.createComponent(ExpertInspector);
      inspector.instance.apply.subscribe(ops => this.applyExpert(ops));
      inspector.instance.failed.subscribe(message => this.error.set(message));
      const dock = this.expertDockHost.createComponent(ExpertDock);
      dock.instance.pointChange.subscribe(ref => { this.workspace.selectPathPoint(ref); this.refresh(); });
      dock.instance.pathEdit.subscribe(request => {
        if (this.expertEditable()) void this.run(() => this.workspace.editSelectedPath(request.edits, request.next));
      });
      dock.instance.sourceApply.subscribe(request => {
        if (this.workspace.writable && !this.workspace.needsRecovery) void this.run(() => this.workspace.replaceIconSource(request));
      });
      dock.instance.failed.subscribe(message => this.error.set(message));
      dock.instance.selectDiagnostic.subscribe(item => this.jumpToDiagnostic(item));
      dock.instance.fixDiagnostic.subscribe(item => this.runApplyRuleFix(item));
      dock.setInput('host', { run: (action: (workspace: BrowserWorkspace) => Promise<void>) => { void this.run(() => action(this.workspace)); } });
      this.expertPanels = { inspector, dock };
      this.updateExpertPanels();
      if (this.pendingDockTab) this.showDockTab(this.pendingDockTab);
    }, error => { this.expertLoading = false; this.error.set(this.message(error)); });
  }

  private updateExpertPanels(): void {
    const panels = this.expertPanels;
    if (!panels) return;
    panels.inspector.setInput('node', this.expertNode());
    panels.inspector.setInput('editable', this.expertEditable());
    panels.inspector.setInput('busy', this.busy());
    panels.dock.setInput('diagnostics', this.ruleDiagnostics());
    panels.dock.setInput('diagnosticsEditable', this.canEdit());
    panels.dock.setInput('selectedNode', this.workspace.selectedNode);
    panels.dock.setInput('selectedCount', this.workspace.selection.snapshot.nodeIds.length);
    panels.dock.setInput('editingVariantId', this.workspace.activeVariant?.id ?? null);
    panels.dock.setInput('variantMode', Boolean(this.workspace.activeVariant));
    const path = this.workspace.selectedPath;
    panels.dock.setInput('path', path?.path ?? null);
    panels.dock.setInput('point', path ? this.workspace.currentPathPoint : null);
    panels.dock.setInput('editable', Boolean(path) && this.expertEditable());
    panels.dock.setInput('locked', Boolean(path?.locked));
    panels.dock.setInput('sourceProject', this.workspace.project);
    panels.dock.setInput('sourceIcon', this.workspace.icon);
    panels.dock.setInput('recipe', this.workspace.recipeOf());
    panels.dock.setInput('providers', configuredProviders());
    panels.dock.setInput('sourceEditable', this.workspace.writable && !this.workspace.needsRecovery && !this.previewOnly() && !this.busy());
  }

  applyExpert(ops: NodeUpdateOp[]): void {
    if (!this.expertEditable()) return;
    void this.run(() => this.workspace.updateSelectedNode(ops));
  }

  toggleGrid(): void { this.showGrid.update(value => !value); this.refresh(); }
  runAddPath(): void { void this.run(() => this.workspace.addPath()); }
  runBoolean(op: BooleanOp): void { void this.run(() => this.workspace.booleanSelected(op)); }
  runOutline(): void { void this.run(() => this.workspace.outlineSelected()); }
  runMoveRight(): void { void this.run(() => this.workspace.moveRight()); }
  runUndo(): void { void this.run(() => this.workspace.undo()); }
  runRedo(): void { void this.run(() => this.workspace.redo()); }
  private readonly exportFocus = new FocusReturn();
  openExportWizard(origin?: Event): void {
    if (!this.exportOpen()) this.exportFocus.capture(origin);
    this.exportOpen.set(true);
    this.refreshExportPlan();
  }
  closeExportWizard(): void {
    // One task later: on Escape the dialog is still modal (the page inert) when `cancel` fires.
    this.exportFocus.restore({ defer: true });
    this.exportPlanSeq++; this.exportPlanning.set(false); this.exportOpen.set(false); this.exportPlan.set(null); }
  chooseExportTarget(target: ExportTarget): void { this.exportTarget.set(target); this.refreshExportPlan(); }
  setExportPrecision(event: Event): void {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const precision = Number(event.target.value);
    if (precision === 0 || precision === 1 || precision === 2 || precision === 3) {
      this.exportAdvanced.update(value => ({ ...value, precision }));
      this.refreshExportPlan();
    }
  }
  setExportPrefix(event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    this.exportAdvanced.update(value => ({ ...value, idPrefix: event.target instanceof HTMLInputElement ? event.target.value : value.idPrefix }));
    this.refreshExportPlan();
  }
  toggleExportSize(size: number): void {
    const key = this.exportTarget() === 'png' ? 'pngSizes' : 'icoSizes';
    this.exportAdvanced.update(value => {
      const next = value[key].includes(size) ? value[key].filter(item => item !== size) : [...value[key], size].sort((a, b) => a - b);
      return { ...value, [key]: next };
    });
    this.refreshExportPlan();
  }
  toggleExportFramework(framework: Framework): void {
    this.exportAdvanced.update(value => ({ ...value, frameworks: value.frameworks.includes(framework)
      ? value.frameworks.filter(item => item !== framework) : [...value.frameworks, framework] }));
    this.refreshExportPlan();
  }
  setExportText(key: 'packageName' | 'packageVersion' | 'elementPrefix', event: Event): void {
    if (!(event.target instanceof HTMLInputElement)) return;
    const text = event.target.value;
    this.exportAdvanced.update(value => ({ ...value, [key]: text }));
    this.refreshExportPlan();
  }
  setExportTheme(event: Event): void {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const theme = event.target.value === 'dark' ? 'dark' : 'light';
    this.exportAdvanced.update(value => ({ ...value, theme }));
    this.refreshExportPlan();
  }
  setExportPadding(value: number | null): void {
    const padding = value ?? 0;
    this.exportAdvanced.update(current => ({ ...current, padding: Number.isFinite(padding) ? Math.min(40, Math.max(0, Math.round(padding))) : 0 }));
    this.refreshExportPlan();
  }
  private refreshExportPlan(): void {
    const sequence = ++this.exportPlanSeq;
    this.exportPlanning.set(true);
    this.exportPlan.set(null);
    void this.workspace.planExport(this.exportTarget(), this.exportAdvanced())
      .then(plan => {
        if (sequence !== this.exportPlanSeq) return;
        if (plan.rasterUnavailable) {
          // WASM failed to load: PNG and ICO are disabled for this session, everything else keeps working.
          this.rasterFailed.set(true);
          this.exportTarget.set('svg');
          this.exportPlan.set(null);
          this.notice.set('PNG and ICO export are unavailable: the raster engine could not be loaded.');
          this.refreshExportPlan();
          return;
        }
        this.exportPlan.set(plan);
      })
      .catch(error => { if (sequence === this.exportPlanSeq) this.error.set(this.message(error)); })
      .finally(() => { if (sequence === this.exportPlanSeq) this.exportPlanning.set(false); });
  }
  setIncludeEmpty(includeEmpty: boolean): void {
    this.exportAdvanced.update(value => ({ ...value, includeEmpty }));
    this.refreshExportPlan();
  }
  readonly buildExport = () => this.workspace.buildExport(this.exportTarget(), this.exportAdvanced());
  runExportWizard(notice = ''): void {
    this.busy.set(true);
    void this.workspace.downloadExport(this.exportTarget(), this.exportAdvanced())
      .then(() => { this.closeExportWizard(); if (notice) this.workspace.notice = notice; })
      .catch(error => this.error.set(this.message(error)))
      .finally(() => { this.busy.set(false); this.refresh(); });
  }
  runExport(): void { try { this.workspace.exportSvg(); } catch (error) { this.error.set(this.message(error)); } }
  runDownloadProject(): void {
    void this.workspace.downloadProject().catch(error => this.error.set(this.message(error)));
  }
  runSaveProject(forcePicker = false): void {
    void this.run(async () => {
      try { await this.workspace.saveProject(forcePicker); }
      catch (error) {
        if (error instanceof Error && error.name === 'PickerRefusedError') {
          // Refusal (no user activation, or an instant reject): tell the user. A real Cancel stays silent.
          this.workspace.notice = 'Your browser blocked the save dialog. Click Save to file again.';
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') return;
        throw error;
      }
    }, 'File save failed', 'Saving…', this.drawable());
  }
  runSaveProjectAs(): void { this.runSaveProject(true); }
  runDownloadSprite(): void {
    void this.workspace.downloadSprite().catch(error => this.error.set(this.message(error)));
  }
  runDownloadRecoveryData(): void {
    void this.workspace.downloadRecoveryData().catch(error => this.error.set(this.message(error)));
  }

  toggleOverview(): void { this.showOverview.update(value => !value); this.refresh(); }

  toggleSizePreview(): void { this.showSizePreview.update(value => !value); this.refresh(); }

  setPreviewContext(event: Event): void {
    const input = event.target;
    if (input instanceof HTMLSelectElement && ['Button', 'Navigation', 'Toolbar'].includes(input.value)) {
      this.previewContext.set(input.value as 'Button' | 'Navigation' | 'Toolbar');
    }
  }

  setOverviewQuery(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    this.overviewQuery.set(input.value);
    if (this.overviewViewport) this.overviewViewport.scrollTop = 0;
    this.refresh();
  }

  chooseIcon(id: string): void {
    this.workspace.currentIconId = id;
    this.workspace.selection.clear();
    this.showOverview.set(false);
    this.refresh();
  }

  chooseLayer(id: string, event: MouseEvent): void {
    this.workspace.select(id, event.shiftKey);
    this.refresh();
  }

  onLayerKeydown(id: string, event: KeyboardEvent): void {
    if (!this.canEdit()) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (!this.workspace.selection.snapshot.nodeIds.includes(id)) this.workspace.select(id);
      void this.run(() => this.workspace.removeSelected());
      return;
    }
    const move: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    const delta = move[event.key];
    if (!delta) return;
    event.preventDefault();
    this.workspace.select(id);
    this.refresh();
    void this.run(() => this.workspace.translateSelected(delta[0], delta[1]));
  }

  onCanvasClick(event: MouseEvent): void {
    if (event.shiftKey) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const nodeId = target.closest('[data-node-id]')?.getAttribute('data-node-id');
    if (nodeId) { this.workspace.select(nodeId); this.refresh(); }
  }

  onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !this.canEdit()) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const pointElement = this.expert() ? target.closest('[data-path-point]') : null;
    const ref = pointElement ? this.editorCore.parsePathPointRef(pointElement.getAttribute('data-path-point')) : null;
    const handles = pointElement?.closest('g.path-handles');
    if (ref && handles instanceof SVGGraphicsElement) {
      const matrix = handles.getScreenCTM();
      if (!matrix) return;
      event.preventDefault();
      event.stopPropagation();
      this.workspace.beginPathDrag(ref);
      this.canvas!.nativeElement.setPointerCapture(event.pointerId);
      const inverse = matrix.inverse();
      this.pathFrame = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, inverse,
        tolerance: 6 * Math.hypot(inverse.a, inverse.b) };
      this.refresh();
      return;
    }
    const nodeId = target.closest('[data-node-id]')?.getAttribute('data-node-id');
    if (nodeId && event.shiftKey) {
      event.preventDefault();
      this.workspace.select(nodeId, true);
      this.refresh();
      return;
    }
    const icon = this.workspace.icon;
    const svg = this.canvas?.nativeElement.querySelector('svg');
    if (!nodeId || !icon || !svg) return;
    const bounds = svg.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    event.preventDefault();
    this.workspace.beginDrag(nodeId);
    this.canvas!.nativeElement.setPointerCapture(event.pointerId);
    this.refresh();
    const targets = this.workspace.selection.snapshot.nodeIds.flatMap(id => {
      const element = this.canvas?.nativeElement.querySelector(`[data-node-id="${id}"]`);
      if (!(element instanceof SVGElement)) return [];
      const transform = element.getAttribute('transform');
      const matrix = transform ? transform.slice(7, -1).split(/\s+/).map(Number) : [1, 0, 0, 1, 0, 0];
      return [{ element, matrix }];
    });
    this.dragFrame = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      scaleX: icon.viewBox[2] / bounds.width, scaleY: icon.viewBox[3] / bounds.height, targets };
    performance.clearMeasures('iconforge.transform-feedback');
  }

  onPointerMove(event: PointerEvent): void {
    const pathFrame = this.pathFrame;
    if (pathFrame && pathFrame.pointerId === event.pointerId) {
      const { inverse } = pathFrame;
      const ddx = event.clientX - pathFrame.startX;
      const ddy = event.clientY - pathFrame.startY;
      this.workspace.updatePathDrag(inverse.a * ddx + inverse.c * ddy, inverse.b * ddx + inverse.d * ddy, pathFrame.tolerance);
      this.renderCanvas();
      return;
    }
    const frame = this.dragFrame;
    if (!frame || frame.pointerId !== event.pointerId) return;
    const start = performance.now();
    const dx = (event.clientX - frame.startX) * frame.scaleX;
    const dy = (event.clientY - frame.startY) * frame.scaleY;
    this.workspace.updateDrag(dx, dy, 6 * Math.max(frame.scaleX, frame.scaleY));
    const preview = this.workspace.preview;
    if (preview) for (const { element, matrix } of frame.targets) {
      element.setAttribute('transform', `matrix(${matrix[0]} ${matrix[1]} ${matrix[2]} ${matrix[3]} ${
        Math.round((matrix[4]! + preview.matrix[4]) * 1000) / 1000} ${
        Math.round((matrix[5]! + preview.matrix[5]) * 1000) / 1000})`);
    }
    performance.measure('iconforge.transform-feedback', { start, end: performance.now() });
  }

  onPointerUp(event: PointerEvent): void {
    if (this.pathFrame && this.pathFrame.pointerId === event.pointerId) {
      this.pathFrame = null;
      if (this.canvas?.nativeElement.hasPointerCapture(event.pointerId)) this.canvas.nativeElement.releasePointerCapture(event.pointerId);
      void this.run(() => this.workspace.finishPathDrag());
      return;
    }
    if (!this.dragFrame || this.dragFrame.pointerId !== event.pointerId) return;
    this.dragFrame = null;
    if (this.canvas?.nativeElement.hasPointerCapture(event.pointerId)) {
      this.canvas.nativeElement.releasePointerCapture(event.pointerId);
    }
    void this.run(() => this.workspace.finishDrag());
  }

  onPointerCancel(event: PointerEvent): void {
    if (this.pathFrame && this.pathFrame.pointerId === event.pointerId) {
      this.pathFrame = null;
      this.workspace.cancelPathDrag();
      this.refresh();
      return;
    }
    if (!this.dragFrame || this.dragFrame.pointerId !== event.pointerId) return;
    this.dragFrame = null;
    this.workspace.cancelDrag();
    this.refresh();
  }
}

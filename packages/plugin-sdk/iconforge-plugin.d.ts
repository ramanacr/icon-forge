/**
 * Types for IconForge plugin authors (SDK 0.1). Reference this file from a plugin's script with
 * `/// <reference path="iconforge-plugin.d.ts" />` to get completion for the `iconforge` global.
 *
 * A plugin runs once per `iconforge plugin run`, top to bottom, synchronously. It has no network, files, timers, clock or
 * random numbers, and it is stopped after 2 seconds or 32 MiB of memory.
 */
declare namespace IconForgePlugin {
  type Severity = 'info' | 'warning' | 'error';
  interface Diagnostic {
    /** Lower-case words joined by . or -; reported as `plugin.<id>.<code>`. */
    code: string;
    /** Defaults to warning. */
    severity?: Severity;
    message: string;
    /** An icon in the project, and optionally one of its layers. */
    iconId?: string;
    nodeId?: string;
  }
  type ProposableCommand = 'icon.rename' | 'icon.updateMetadata' | 'node.add' | 'node.update' | 'node.reorder' | 'path.editSegments'
    | 'selection.transform' | 'selection.transformMany' | 'set.applyStyle' | 'rule.applyFix' | 'token.upsert' | 'variant.add' | 'variant.update';
  interface Proposal {
    /** A command type from `iconforge schemas`; the payload is checked against that schema before anything is applied. */
    type: ProposableCommand;
    payload: Record<string, unknown>;
    /** One line that says what the change does, shown next to it. */
    summary?: string;
  }
  interface Api {
    readonly sdkVersion: '0.1';
    readonly pluginId: string;
    readonly capabilities: readonly ('project.read' | 'diagnostics.report' | 'commands.propose')[];
    /** The project document (format 1.1), deeply frozen. Present only with the `project.read` capability. */
    readonly project?: Readonly<Record<string, unknown>> & { readonly icons: readonly Readonly<Record<string, unknown>>[] };
    /** Needs `diagnostics.report`. At most 1000 per run. */
    report(diagnostic: Diagnostic): void;
    /** Needs `commands.propose`. At most 100 per run; applied only when the person runs the plugin with `--apply`. */
    propose(command: Proposal): void;
    /** Shown with `--verbose`; at most 200 lines per run. */
    log(...parts: unknown[]): void;
  }
}
declare const iconforge: IconForgePlugin.Api;

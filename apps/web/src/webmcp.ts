import { AutomationSession, registerWebMcpTools, type WebMcpRegistration } from '@iconforge/automation';
import { importFailure, prepareSvgImportInWorker } from '@iconforge/import-svg';
import { uuidV7, type BrowserWorkspace } from './workspace.js';

/**
 * WU-39: WebMCP adapter, loaded as its own lazy chunk only when the experimental flag is on and the browser exposes a
 * model context (ADR-024). It reuses the MCP server's tool catalogue and session, dispatching through the open
 * workspace with the `webmcp` actor, so results match the MCP adapter and batch edits need a confirmed dry run.
 */
export function startWebMcp(workspace: BrowserWorkspace): WebMcpRegistration {
  const backend = {
    get project() {
      const project = workspace.project;
      if (!project) throw new TypeError('project.not-open: Open a project first');
      return project;
    },
    get revision() { return workspace.project?.revision ?? 0; },
    dispatch: workspace.dispatchExternal.bind(workspace),
  };
  const session = new AutomationSession({ backend }, {}, {
    actor: 'webmcp', newId: uuidV7, now: () => Date.now(),
    prepareImport: async (bytes, options) => {
      const prepared = await prepareSvgImportInWorker(bytes, options).catch((error: unknown) => { throw importFailure(error); });
      return { icon: prepared.icon, provenance: prepared.provenance, diagnostics: prepared.diagnostics, conversions: prepared.conversions,
        originalSvg: prepared.originalSvg };
    },
  }, { readOnly: () => !workspace.acceptsExternalCommands });
  return registerWebMcpTools(session, { enabled: true });
}

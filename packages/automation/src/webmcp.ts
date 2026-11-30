import { toCallToolResult, type AutomationSession } from './session.js';

/**
 * WebMCP adapter (AC "Adapter matrix", ADR-024, S-10). Experimental and feature-flagged: tools register only when the
 * host's flag is on and the browser exposes a model context. The entry point has already moved once, so both
 * `document.modelContext` (current) and `navigator.modelContext` (fallback) are detected, and both the per-tool
 * `registerTool` and the older `provideContext` shapes are accepted. The tool set, schemas, validation and results are
 * the MCP server's (shared `AutomationSession` and `toCallToolResult`); this file only translates transport.
 */
export interface WebMcpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
  execute(input: unknown, client?: unknown): Promise<ReturnType<typeof toCallToolResult>>;
}

export interface ModelContextLike {
  registerTool?(tool: WebMcpTool): unknown;
  unregisterTool?(name: string): unknown;
  provideContext?(context: { tools: WebMcpTool[] }): unknown;
  clearContext?(): unknown;
}

export type WebMcpRegistration =
  | { status: 'disabled' | 'unavailable'; unregister(): void }
  | { status: 'registered'; api: 'document' | 'navigator'; tools: string[]; unregister(): void };

const NOOP = (): void => undefined;

/** Capability detection only; never throws (a getter that throws counts as absent). */
export function detectModelContext(scope: { document?: unknown; navigator?: unknown } = globalThis as never):
  { api: 'document' | 'navigator'; context: ModelContextLike } | null {
  for (const api of ['document', 'navigator'] as const) {
    try {
      const context = (scope[api] as { modelContext?: unknown } | undefined)?.modelContext as ModelContextLike | undefined;
      if (context && (typeof context.registerTool === 'function' || typeof context.provideContext === 'function')) return { api, context };
    } catch { /* treat as absent */ }
  }
  return null;
}

/**
 * Register the session's tools. Mutations are dispatched with the `webmcp` actor, so the host confirmation policy
 * (dry run, then `confirmsDryRun` within 10 minutes at the same revision) applies exactly as for MCP. Calls are
 * serialized like the stdio server's so a confirmation cannot race another edit.
 */
export function registerWebMcpTools(session: AutomationSession, options: { enabled: boolean; scope?: { document?: unknown; navigator?: unknown } }):
  WebMcpRegistration {
  if (!options.enabled) return { status: 'disabled', unregister: NOOP };
  const found = detectModelContext(options.scope);
  if (!found) return { status: 'unavailable', unregister: NOOP };
  let queue: Promise<unknown> = Promise.resolve();
  const tools: WebMcpTool[] = session.listRegistrableTools().map(tool => ({
    name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema,
    annotations: { title: tool.title, ...tool.annotations },
    execute: input => {
      const run = queue.then(async () => toCallToolResult(await session.callTool(tool.name, input)));
      queue = run.catch(NOOP);
      return run;
    },
  }));
  const { context, api } = found;
  const registered: string[] = [];
  try {
    if (typeof context.registerTool === 'function') {
      for (const tool of tools) { context.registerTool(tool); registered.push(tool.name); }
    } else {
      context.provideContext!({ tools });
      registered.push(...tools.map(tool => tool.name));
    }
  } catch {
    unregisterAll(context, registered);
    return { status: 'unavailable', unregister: NOOP };
  }
  let active = true;
  return { status: 'registered', api, tools: [...registered], unregister: () => {
    if (!active) return;
    active = false;
    unregisterAll(context, registered);
  } };
}

function unregisterAll(context: ModelContextLike, names: string[]): void {
  try {
    if (typeof context.unregisterTool === 'function') for (const name of names) context.unregisterTool(name);
    else context.clearContext?.();
  } catch { /* best effort: the page is going away or the API changed */ }
}

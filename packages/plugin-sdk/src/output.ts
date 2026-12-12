import type { ProjectV1, SceneNodeV1 } from '@iconforge/project-model';
import type { PluginManifestV1 } from './manifest.js';

/** What a plugin run may hand back; anything beyond these limits fails the run rather than being cut silently. */
export const PLUGIN_LIMITS = {
  diagnostics: 1000,
  proposals: 100,
  logs: 200,
  messageLength: 500,
  logLength: 1000,
  /** The JSON text the sandbox returns. */
  outputBytes: 4 * 1024 * 1024,
} as const;

/**
 * Commands a plugin may propose. They edit what is already there or add to it; nothing that removes icons, nodes or tokens,
 * replaces sources, changes export profiles, rewrites history or creates a project. Each proposal is still checked by the
 * command validator and applied only when the person running the plugin asks for it (`--apply`).
 */
export const PROPOSABLE_COMMANDS = [
  'icon.rename', 'icon.updateMetadata', 'node.add', 'node.update', 'node.reorder', 'path.editSegments',
  'selection.transform', 'selection.transformMany', 'set.applyStyle', 'rule.applyFix', 'token.upsert',
  'variant.add', 'variant.update',
] as const;

export interface PluginDiagnosticV1 {
  severity: 'info' | 'warning' | 'error';
  /** Always `plugin.<plugin id>.<code the plugin gave>`. */
  code: string;
  message: string;
  location?: { iconId?: string; nodeId?: string };
}

export interface PluginProposalV1 { type: typeof PROPOSABLE_COMMANDS[number]; payload: Record<string, unknown>; summary?: string }
export interface PluginLogV1 { message: string }

export interface PluginOutputV1 {
  diagnostics: PluginDiagnosticV1[];
  proposals: PluginProposalV1[];
  logs: PluginLogV1[];
}

export class PluginOutputError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const LOCAL_CODE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

function collectNodeIds(nodes: readonly SceneNodeV1[], into: Set<string>): void {
  for (const node of nodes) {
    into.add(node.id);
    if ('children' in node && Array.isArray(node.children)) collectNodeIds(node.children as SceneNodeV1[], into);
  }
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new PluginOutputError('plugin.output.invalid', `${what} must be an object`);
  return value as Record<string, unknown>;
}

function text(value: unknown, what: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new PluginOutputError('plugin.output.invalid', `${what} must be a non-empty string`);
  if (value.length > max) throw new PluginOutputError('plugin.output.invalid', `${what} is longer than ${max} characters`);
  return value;
}

/**
 * Checks what the sandbox returned against the manifest and the project. Diagnostic codes get the plugin's prefix, locations
 * must name icons and nodes that exist, and proposals are limited to {@link PROPOSABLE_COMMANDS}.
 */
export function checkPluginOutput(manifest: PluginManifestV1, project: ProjectV1, raw: unknown): PluginOutputV1 {
  const input = record(raw, 'The plugin output');
  const list = (key: 'diagnostics' | 'proposals' | 'logs', limit: number): unknown[] => {
    const value = input[key] ?? [];
    if (!Array.isArray(value)) throw new PluginOutputError('plugin.output.invalid', `${key} must be an array`);
    if (value.length > limit) throw new PluginOutputError(`plugin.${key}.limit`, `The plugin returned more than ${limit} ${key}`);
    return value;
  };
  const diagnostics = list('diagnostics', PLUGIN_LIMITS.diagnostics);
  const proposals = list('proposals', PLUGIN_LIMITS.proposals);
  const logs = list('logs', PLUGIN_LIMITS.logs);
  const can = new Set(manifest.capabilities);
  if (diagnostics.length && !can.has('diagnostics.report')) throw new PluginOutputError('plugin.capability.missing', 'Reporting needs the diagnostics.report capability');
  if (proposals.length && !can.has('commands.propose')) throw new PluginOutputError('plugin.capability.missing', 'Proposing needs the commands.propose capability');

  const icons = new Map(project.icons.map(icon => {
    const ids = new Set<string>();
    collectNodeIds(icon.nodes, ids);
    return [icon.id, ids] as const;
  }));
  const checkedDiagnostics = diagnostics.map((item, index): PluginDiagnosticV1 => {
    const entry = record(item, `diagnostics[${index}]`);
    const local = text(entry.code, `diagnostics[${index}].code`, 64);
    if (!LOCAL_CODE.test(local)) throw new PluginOutputError('plugin.output.invalid', `diagnostics[${index}].code must be lower-case words joined by . or -`);
    const severity = entry.severity ?? 'warning';
    if (severity !== 'info' && severity !== 'warning' && severity !== 'error') {
      throw new PluginOutputError('plugin.output.invalid', `diagnostics[${index}].severity must be info, warning or error`);
    }
    const message = text(entry.message, `diagnostics[${index}].message`, PLUGIN_LIMITS.messageLength);
    const iconId = entry.iconId;
    const nodeId = entry.nodeId;
    if (iconId !== undefined && (typeof iconId !== 'string' || !icons.has(iconId))) {
      throw new PluginOutputError('plugin.output.location', `diagnostics[${index}].iconId does not name an icon in the project`);
    }
    if (nodeId !== undefined) {
      if (iconId === undefined) throw new PluginOutputError('plugin.output.location', `diagnostics[${index}].nodeId needs an iconId`);
      if (typeof nodeId !== 'string' || !icons.get(iconId as string)!.has(nodeId)) {
        throw new PluginOutputError('plugin.output.location', `diagnostics[${index}].nodeId does not name a layer of that icon`);
      }
    }
    const location = iconId === undefined ? undefined : { iconId: iconId as string, ...(nodeId === undefined ? {} : { nodeId: nodeId as string }) };
    return { severity, code: `plugin.${manifest.id}.${local}`, message, ...(location ? { location } : {}) };
  });
  const checkedProposals = proposals.map((item, index): PluginProposalV1 => {
    const entry = record(item, `proposals[${index}]`);
    if (!(PROPOSABLE_COMMANDS as readonly unknown[]).includes(entry.type)) {
      throw new PluginOutputError('plugin.proposal.type', `proposals[${index}].type must be one of ${PROPOSABLE_COMMANDS.join(', ')}`);
    }
    const payload = record(entry.payload, `proposals[${index}].payload`);
    const summary = entry.summary === undefined ? undefined : text(entry.summary, `proposals[${index}].summary`, PLUGIN_LIMITS.messageLength);
    return { type: entry.type as PluginProposalV1['type'], payload, ...(summary === undefined ? {} : { summary }) };
  });
  const checkedLogs = logs.map((item, index): PluginLogV1 => ({ message: text(record(item, `logs[${index}]`).message, `logs[${index}].message`, PLUGIN_LIMITS.logLength) }));
  return { diagnostics: checkedDiagnostics, proposals: checkedProposals, logs: checkedLogs };
}

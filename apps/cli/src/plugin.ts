import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import type { AutomationSession, MutationOutcome } from '@iconforge/automation';
import { PLUGIN_MANIFEST_FILE, PluginOutputError, parsePluginManifest, type PluginManifestV1, type PluginOutputV1 } from '@iconforge/plugin-sdk';
import { CliError } from './errors.js';
import { runPluginSource, SANDBOX_LIMITS } from './plugin-sandbox.js';

const MAX_MANIFEST_BYTES = 64 * 1024;

export interface LoadedPlugin { dir: string; manifest: PluginManifestV1; source: string; sourcePath: string }

/** Reads `iconforge-plugin.json` and its script. The script must be a regular file inside the plugin folder (no links out). */
export async function loadPlugin(dirArg: string): Promise<LoadedPlugin> {
  const dir = await realpath(resolve(dirArg)).catch(() => { throw new CliError('plugin.not-found', 2, `No plugin folder at ${dirArg}`); });
  const manifestPath = join(dir, PLUGIN_MANIFEST_FILE);
  const manifestStat = await lstat(manifestPath).catch(() => { throw new CliError('plugin.manifest.missing', 2, `${PLUGIN_MANIFEST_FILE} is missing`); });
  if (!manifestStat.isFile()) throw new CliError('plugin.manifest.missing', 2, `${PLUGIN_MANIFEST_FILE} must be a regular file`);
  if (manifestStat.size > MAX_MANIFEST_BYTES) throw new CliError('plugin.manifest.size-limit', 2, `${PLUGIN_MANIFEST_FILE} is larger than 64 KiB`);
  let json: unknown;
  try { json = JSON.parse(await readFile(manifestPath, 'utf8')); }
  catch { throw new CliError('plugin.manifest.invalid', 2, `${PLUGIN_MANIFEST_FILE} is not valid JSON`); }
  const parsed = parsePluginManifest(json);
  if (!parsed.ok) {
    throw new CliError('plugin.manifest.invalid', 2, `${PLUGIN_MANIFEST_FILE} is not valid: ${parsed.issues.map(issue => `${issue.path || '(root)'} ${issue.message}`).join('; ')}`);
  }
  const sourcePath = join(dir, ...parsed.manifest.main.split('/'));
  const real = await realpath(sourcePath).catch(() => { throw new CliError('plugin.main.missing', 2, `The plugin script ${parsed.manifest.main} is missing`); });
  const inside = relative(dir, real);
  if (inside.startsWith('..') || inside.startsWith(sep) || inside === '') throw new CliError('plugin.main.outside', 2, 'The plugin script must be inside the plugin folder');
  const sourceStat = await lstat(real);
  if (!sourceStat.isFile()) throw new CliError('plugin.main.missing', 2, `The plugin script ${parsed.manifest.main} must be a regular file`);
  if (sourceStat.size > SANDBOX_LIMITS.sourceBytes) throw new CliError('plugin.source.size-limit', 2, 'The plugin script is larger than 1 MiB');
  return { dir, manifest: parsed.manifest, source: await readFile(real, 'utf8'), sourcePath: real };
}

export async function runLoadedPlugin(plugin: LoadedPlugin, session: AutomationSession): Promise<PluginOutputV1> {
  try { return await runPluginSource(plugin.manifest, plugin.source, session.project); }
  catch (error) {
    if (error instanceof PluginOutputError) throw new CliError(error.code, 1, `${plugin.manifest.id}: ${error.message}`);
    throw error;
  }
}

export interface ProposalOutcome { index: number; type: string; summary?: string; status: 'dry-run' | 'applied' | 'rejected' | 'skipped';
  code?: string; message?: string; revision?: number }

/**
 * Proposals are only tried (`dryRun`) unless `apply` is set. Applied ones go in one by one through the ordinary command path
 * with the actor `cli` and id `plugin:<id>`, so each is its own undoable step; the first rejection stops the rest.
 */
export async function handleProposals(plugin: LoadedPlugin, output: PluginOutputV1, session: AutomationSession, apply: boolean): Promise<ProposalOutcome[]> {
  const outcomes: ProposalOutcome[] = [];
  let stopped = false;
  for (const [index, proposal] of output.proposals.entries()) {
    const base = { index, type: proposal.type, ...(proposal.summary === undefined ? {} : { summary: proposal.summary }) };
    if (stopped) { outcomes.push({ ...base, status: 'skipped' }); continue; }
    try {
      const outcome: MutationOutcome = await session.dispatchEnvelope({ type: proposal.type, payload: proposal.payload,
        expectedRevision: session.revision, actor: { id: `plugin:${plugin.manifest.id}` }, ...(apply ? {} : { dryRun: true }) });
      outcomes.push({ ...base, status: outcome.status === 'applied' ? 'applied' : 'dry-run', revision: outcome.revision });
    } catch (error) {
      const code = typeof (error as { code?: unknown }).code === 'string' ? (error as { code: string }).code : 'command.rejected';
      outcomes.push({ ...base, status: 'rejected', code, message: error instanceof Error ? error.message.slice(0, 500) : String(error) });
      if (apply) stopped = true;
    }
  }
  return outcomes;
}

/**
 * The plugin manifest (`iconforge-plugin.json`), SDK version 0.1.
 *
 * A plugin is one JavaScript file that runs in a sandbox with no network, file, clock or random access. What it may see and
 * do is limited to the capabilities its manifest asks for; the person running it grants them by running it.
 */
export const PLUGIN_SDK_VERSION = '0.1';
export const PLUGIN_MANIFEST_FILE = 'iconforge-plugin.json';

export const PLUGIN_CAPABILITIES = ['project.read', 'diagnostics.report', 'commands.propose'] as const;
export type PluginCapability = typeof PLUGIN_CAPABILITIES[number];

export interface PluginManifestV1 {
  sdkVersion: typeof PLUGIN_SDK_VERSION;
  /** Lower-case dotted name, such as `acme.naming`; it prefixes every diagnostic code the plugin reports. */
  id: string;
  name: string;
  /** Semantic version, such as `1.2.0`. */
  version: string;
  /** The script, relative to the manifest, with no `..` segment; it must end in `.js`. */
  main: string;
  capabilities: PluginCapability[];
  description?: string;
}

export interface ManifestIssue { path: string; message: string }
export type ManifestResult = { ok: true; manifest: PluginManifestV1 } | { ok: false; issues: ManifestIssue[] };

export const PLUGIN_ID = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const KEYS = new Set(['sdkVersion', 'id', 'name', 'version', 'main', 'capabilities', 'description']);

function mainIssue(main: string): string | null {
  if (main.length === 0 || main.length > 200) return 'must be 1 to 200 characters';
  if (!main.endsWith('.js')) return 'must name a .js file';
  if (main.startsWith('/') || /^[a-zA-Z]:/.test(main) || main.includes('\\')) return 'must be a relative path with forward slashes';
  if (main.split('/').some(part => part === '..' || part === '' || part === '.')) return 'must not contain empty, "." or ".." segments';
  return null;
}

/** Checks a parsed manifest. Unknown keys are refused so a later SDK version cannot be half-read by this one. */
export function parsePluginManifest(value: unknown): ManifestResult {
  const issues: ManifestIssue[] = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, issues: [{ path: '', message: 'must be an object' }] };
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KEYS.has(key)) issues.push({ path: key, message: 'is not a manifest field' });
  if (input.sdkVersion !== PLUGIN_SDK_VERSION) issues.push({ path: 'sdkVersion', message: `must be "${PLUGIN_SDK_VERSION}"` });
  if (typeof input.id !== 'string' || input.id.length > 64 || !PLUGIN_ID.test(input.id)) {
    issues.push({ path: 'id', message: 'must be a lower-case dotted name of up to 64 characters, such as acme.naming' });
  }
  if (typeof input.name !== 'string' || input.name.trim().length === 0 || input.name.length > 100) issues.push({ path: 'name', message: 'must be 1 to 100 characters' });
  if (typeof input.version !== 'string' || input.version.length > 64 || !SEMVER.test(input.version)) issues.push({ path: 'version', message: 'must be a semantic version such as 1.0.0' });
  if (typeof input.main !== 'string') issues.push({ path: 'main', message: 'must be a string' });
  else {
    const problem = mainIssue(input.main);
    if (problem) issues.push({ path: 'main', message: problem });
  }
  if (!Array.isArray(input.capabilities)) issues.push({ path: 'capabilities', message: 'must be an array' });
  else {
    input.capabilities.forEach((capability, index) => {
      if (!(PLUGIN_CAPABILITIES as readonly unknown[]).includes(capability)) {
        issues.push({ path: `capabilities/${index}`, message: `must be one of ${PLUGIN_CAPABILITIES.join(', ')}` });
      }
    });
    if (new Set(input.capabilities).size !== input.capabilities.length) issues.push({ path: 'capabilities', message: 'must not repeat a capability' });
  }
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 500)) {
    issues.push({ path: 'description', message: 'must be up to 500 characters' });
  }
  if (issues.length) return { ok: false, issues };
  return { ok: true, manifest: {
    sdkVersion: PLUGIN_SDK_VERSION, id: input.id as string, name: input.name as string, version: input.version as string,
    main: input.main as string, capabilities: [...input.capabilities as PluginCapability[]],
    ...(input.description === undefined ? {} : { description: input.description as string }) } };
}

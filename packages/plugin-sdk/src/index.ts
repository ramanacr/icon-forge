export { PLUGIN_CAPABILITIES, PLUGIN_ID, PLUGIN_MANIFEST_FILE, PLUGIN_SDK_VERSION, parsePluginManifest,
  type ManifestIssue, type ManifestResult, type PluginCapability, type PluginManifestV1 } from './manifest.js';
export { PLUGIN_LIMITS, PROPOSABLE_COMMANDS, PluginOutputError, checkPluginOutput,
  type PluginDiagnosticV1, type PluginLogV1, type PluginOutputV1, type PluginProposalV1 } from './output.js';
export { sandboxPrelude } from './prelude.js';

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import releaseSyncImport from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSSyncVariant, type QuickJSWASMModule } from 'quickjs-emscripten-core';
import { PLUGIN_LIMITS, PluginOutputError, checkPluginOutput, sandboxPrelude, type PluginManifestV1, type PluginOutputV1 } from '@iconforge/plugin-sdk';
import type { ProjectV1 } from '@iconforge/project-model';
import { sha256Hex } from './fs-util.js';

/** Replaced by `build.mjs` with the pinned QuickJS module (base64) in the bundled CLI; absent when run from source. */
declare const __QUICKJS_WASM_BASE64__: string | undefined;

/**
 * Plugins run in QuickJS (quickjs-emscripten 0.32.0, release build, MIT) compiled to WebAssembly. The module has no imports
 * that reach the network or files, and the only things passed in are the plugin's source and JSON literals, so a plugin can
 * read the project and hand back JSON but cannot reach anything else. The module's SHA-256 is pinned here, like the codecs.
 */
export const QUICKJS_WASM = { sha256: '105c3bed22d457e43e3d1c3c1c6959fda62a8fe06f0fc8a985303c3a2be72232' } as const;

export const SANDBOX_LIMITS = {
  memoryBytes: 32 * 1024 * 1024,
  stackBytes: 512 * 1024,
  /** Wall time for the prelude, the plugin and reading back its output. */
  timeMs: 2000,
  sourceBytes: 1024 * 1024,
} as const;

// The package's types describe its CommonJS build; Node and esbuild load its ES module, whose default export is the variant.
const releaseSync = releaseSyncImport as unknown as QuickJSSyncVariant;

let cached: Promise<QuickJSWASMModule> | undefined;

async function quickjs(): Promise<QuickJSWASMModule> {
  cached ??= (async () => {
    const bytes = typeof __QUICKJS_WASM_BASE64__ === 'string' ? Buffer.from(__QUICKJS_WASM_BASE64__, 'base64')
      : await readFile(createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm'));
    if (sha256Hex(bytes) !== QUICKJS_WASM.sha256) throw new Error('The plugin sandbox module does not match its pinned hash');
    const wasmModule = await WebAssembly.compile(bytes);
    return newQuickJSWASMModuleFromVariant(newVariant(releaseSync, { wasmModule }));
  })();
  try { return await cached; }
  catch (error) { cached = undefined; throw error; }
}

export interface SandboxOptions { timeMs?: number; memoryBytes?: number }

/**
 * Runs one plugin script against a project and returns its checked output. Throws PluginOutputError with a `plugin.*` code
 * when the plugin fails, runs out of time or memory, or returns something the SDK does not allow.
 */
export async function runPluginSource(manifest: PluginManifestV1, source: string, project: ProjectV1, options: SandboxOptions = {}): Promise<PluginOutputV1> {
  if (Buffer.byteLength(source) > SANDBOX_LIMITS.sourceBytes) throw new PluginOutputError('plugin.source.size-limit', 'The plugin script is larger than 1 MiB');
  const module = await quickjs();
  const runtime = module.newRuntime();
  const timeMs = options.timeMs ?? SANDBOX_LIMITS.timeMs;
  let expired = false;
  try {
    runtime.setMemoryLimit(options.memoryBytes ?? SANDBOX_LIMITS.memoryBytes);
    runtime.setMaxStackSize(SANDBOX_LIMITS.stackBytes);
    const deadline = performance.now() + timeMs;
    runtime.setInterruptHandler(() => (expired = performance.now() > deadline));
    const context = runtime.newContext();
    try {
      const evaluate = (code: string, filename: string): string | undefined => {
        const result = context.evalCode(code, filename, { type: 'global', strict: true });
        if (result.error) {
          const failure = context.dump(result.error) as { name?: unknown; message?: unknown } | string;
          result.error.dispose();
          const message = typeof failure === 'object' && failure !== null ? `${String(failure.name ?? 'Error')}: ${String(failure.message ?? '')}` : String(failure);
          if (expired) throw new PluginOutputError('plugin.time-limit', `The plugin ran for more than ${timeMs} ms`);
          if (/out of memory/i.test(message)) throw new PluginOutputError('plugin.memory-limit', 'The plugin used more than its memory limit');
          throw new PluginOutputError('plugin.failed', `The plugin stopped with ${message.slice(0, PLUGIN_LIMITS.logLength)}`);
        }
        const value = context.typeof(result.value) === 'string' ? context.getString(result.value) : undefined;
        result.value.dispose();
        return value;
      };
      evaluate(sandboxPrelude(manifest, JSON.stringify(project)), 'iconforge-prelude.js');
      evaluate(source, manifest.main);
      const text = evaluate('__iconforgeOutput()', 'iconforge-output.js');
      if (text === undefined) throw new PluginOutputError('plugin.output.invalid', 'The plugin output could not be read');
      if (Buffer.byteLength(text) > PLUGIN_LIMITS.outputBytes) throw new PluginOutputError('plugin.output.size-limit', 'The plugin output is larger than 4 MiB');
      return checkPluginOutput(manifest, project, JSON.parse(text));
    } finally {
      context.dispose();
    }
  } finally {
    runtime.dispose();
  }
}

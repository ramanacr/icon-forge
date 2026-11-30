/**
 * Named Trusted Types policy for script URLs (B-12 / ADR-027). The normative CSP lists `trusted-types angular
 * angular#bundler iconforge-preview` with `require-trusted-types-for 'script'`, so every Worker and service-worker URL
 * must be a TrustedScriptURL minted here. There is deliberately no `default` policy: a URL that is not on the allowlist
 * throws instead of being silently coerced.
 *
 * Allowlist: same-origin URLs whose path is exactly the document base directory plus one of
 *   - `worker-<8 hash chars>.js`  (Angular/esbuild-emitted worker chunk),
 *   - `ngsw-worker.js`            (Angular service worker),
 *   - `capability-worker.js`      (startup module-worker probe).
 * WASM is never loaded through a script-URL sink (fetch/WebAssembly are not Trusted Types sinks), so it needs no entry.
 */
export const TRUSTED_SCRIPT_POLICY = 'iconforge-preview';

const ALLOWED_FILE = /^(?:worker-[A-Za-z0-9_]{8}|ngsw-worker|capability-worker)\.js$/;

interface TrustedTypesApi {
  createPolicy(name: string, rules: { createScriptURL(value: string): string }): { createScriptURL(value: string): unknown };
}

/** Pure allowlist check, exported for tests. Throws `TypeError('worker.url.invalid')` for anything else. */
export function assertAllowedScriptUrl(value: string, base: { origin: string; baseUri: string }): string {
  let url: URL;
  try { url = new URL(value, base.baseUri); }
  catch { throw new TypeError('worker.url.invalid'); }
  const directory = new URL('.', base.baseUri).pathname;
  const file = url.pathname.startsWith(directory) ? url.pathname.slice(directory.length) : '';
  if (url.origin !== base.origin || url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== ''
    || !ALLOWED_FILE.test(file)) throw new TypeError('worker.url.invalid');
  return url.href;
}

let policy: { createScriptURL(value: string): unknown } | null | undefined;

function documentBase(): { origin: string; baseUri: string } {
  return { origin: location.origin, baseUri: document.baseURI };
}

/** Allowlist-checked script URL; a TrustedScriptURL where the browser supports Trusted Types, else the checked string. */
export function trustedScriptUrl(value: string | URL): string {
  const checked = assertAllowedScriptUrl(String(value), documentBase());
  if (policy === undefined) {
    const api = (globalThis as typeof globalThis & { trustedTypes?: TrustedTypesApi }).trustedTypes;
    policy = api ? api.createPolicy(TRUSTED_SCRIPT_POLICY, { createScriptURL: raw => assertAllowedScriptUrl(raw, documentBase()) }) : null;
  }
  return (policy ? policy.createScriptURL(checked) : checked) as string;
}

/**
 * Drop-in for the global `Worker` that takes the `new URL('./x.js', import.meta.url)` form the Angular bundler rewrites
 * (its worker transformer matches the identifier `Worker` syntactically, so modules `import { Worker }` from here and keep the
 * detected shape). Every construction therefore passes through the named policy.
 */
export const Worker = function IconForgeTrustedWorker(url: URL, options?: WorkerOptions): globalThis.Worker {
  return new globalThis.Worker(trustedScriptUrl(url) as string, options);
} as unknown as new (url: URL, options?: WorkerOptions) => globalThis.Worker;
export type Worker = globalThis.Worker;

# ADR-027: named Trusted Types policy for worker and service-worker URLs (closes B-12)

Status: accepted, 2026-11-30.

## Context
The normative CSP (`SEC`) enforces `require-trusted-types-for 'script'` and lists `trusted-types angular angular#bundler iconforge-preview`. Worker and service-worker constructors are script-URL sinks, so every URL must be a `TrustedScriptURL`. The first WU-35 deployment created a `default` policy to coerce the bundler-emitted `new Worker(new URL(...))` strings, which required adding `default` to the list (blocker B-12). A `default` policy is a global fallback: any future sink reaching it is silently coerced.

## Decision
- `packages/trusted-worker` creates exactly one policy, `iconforge-preview` (already normative), whose `createScriptURL` accepts only same-origin URLs in the document-base directory, without query, fragment or credentials, whose file name is `worker-<8 hash chars>.js` (bundler output), `ngsw-worker.js` or `capability-worker.js`. Anything else throws `TypeError('worker.url.invalid')`. Browsers without Trusted Types get the same allowlist check on a plain string.
- Angular's esbuild worker transformer (`@angular/build` `web-worker-transformer`) rewrites only `new Worker(new URL('<literal>', import.meta.url), ...)` and matches the identifier `Worker` syntactically. Wrapping the URL in a policy call would stop detection, so modules `import { Worker } from '@iconforge/trusted-worker'`; the shim keeps the detected shape, receives the rewritten `URL` and constructs the real worker with the trusted URL. The built output was verified to contain `new <shim>(new URL("worker-XXXXXXXX.js", import.meta.url), {type:"module"})` for all workers.
- `provideServiceWorker(trustedScriptUrl('ngsw-worker.js'), ...)`: Angular passes the injected value straight to `navigator.serviceWorker.register`.
- `deploy/web/headers.mjs` ships the normative directive unchanged; the deviation constant and test exception are removed. WASM is loaded with `fetch`/`WebAssembly.instantiate`, which are not Trusted Types sinks, so it needs no entry.
- The fallback considered in the work order (restricting a `default` policy to the same allowlist) was not needed.

## Verification
`tests/deploy/trusted-worker.test.ts` (allowlist), `tests/deploy/headers.test.ts` (CSP equals normative text), `tests/pwa/pwa.pw.ts` B-12 test (no TT console violations at startup, `createPolicy('default')`, string and blob worker URLs rejected, service worker registers) in Chromium and WebKit (Firefox 141 in Playwright 1.55 has no Trusted Types; the allowlist still runs). Import worker suites run the shim in all three engines.

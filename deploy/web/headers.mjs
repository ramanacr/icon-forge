// Single source of truth for the web app's HTTP security headers, cache policy and MIME types.
// Consumers: deploy/web/generate-nginx.mjs (nginx.conf), deploy/web/static-server.mjs (Node server used by Playwright and
// `pnpm serve:web`) and the header conformance test, which also checks this file against the normative CSP block in
// icon-platform-engineering/security/SECURITY_AND_LICENSING.md. Change a header here, then run
// `node deploy/web/generate-nginx.mjs` and commit nginx.conf.

/**
 * DOCUMENTED DEVIATION (BLOCKERS B-12): the normative `trusted-types` list does not name `default`, but the app creates one
 * `default` policy (apps/web/src/browser-capabilities.ts) so bundler-emitted `new Worker(new URL(...))` calls satisfy
 * `require-trusted-types-for 'script'` (it admits only same-origin `worker-<hash>.js`). Without it the editor cannot start,
 * and every existing Playwright server already allowed it. tests/deploy/headers.test.ts permits exactly this one token.
 */
export const TRUSTED_TYPES_DEVIATION = 'default';

/** Normative CSP (SEC "Content Security Policy"). `connect-src` gains origins only when an AI/cloud feature is enabled. */
export const CSP_DIRECTIVES = [
  ["default-src", "'self'"],
  ["script-src", "'self' 'wasm-unsafe-eval'"],
  ["style-src", "'self' 'unsafe-inline'"],
  ["img-src", "'self' blob: data:"],
  ["font-src", "'self' blob:"],
  ["worker-src", "'self' blob:"],
  ["connect-src", "'self'"],
  ["object-src", "'none'"],
  ["base-uri", "'none'"],
  ["frame-ancestors", "'none'"],
  ["form-action", "'none'"],
  ["require-trusted-types-for", "'script'"],
  ["trusted-types", `angular angular#bundler iconforge-preview ${TRUSTED_TYPES_DEVIATION}`],
  ["upgrade-insecure-requests", ""],
];

/**
 * @param {{ upgradeInsecureRequests?: boolean }} [options] `upgradeInsecureRequests: false` only for plain-HTTP loopback
 * test servers; every deployed response carries the full policy.
 */
export function contentSecurityPolicy(options = {}) {
  const { upgradeInsecureRequests = true } = options;
  return CSP_DIRECTIVES
    .filter(([name]) => upgradeInsecureRequests || name !== 'upgrade-insecure-requests')
    .map(([name, value]) => value ? `${name} ${value}` : name).join('; ');
}

/** Sent on every response (SEC "Additional headers"; COEP deliberately absent in V1: no SharedArrayBuffer/WASM threads). */
export const SECURITY_HEADERS = {
  'Content-Security-Policy': contentSecurityPolicy(),
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
};

export const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable';
export const CACHE_REVALIDATE = 'no-cache';

/** Angular output hashing (`outputHashing: all`) yields `name-HASH8.ext` for everything the build emits. */
export const HASHED_ASSET = /-[A-Za-z0-9_]{8}\.(?:js|css)$/;
/** Always revalidated: entry document, service worker, its manifest and the web app manifest (DO "Caching"). */
export const REVALIDATED_PATHS = new Set(['/', '/index.html', '/ngsw.json', '/ngsw-worker.js', '/safety-worker.js',
  '/manifest.webmanifest']);

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/** @param {string} pathname */
export function cacheControlFor(pathname) {
  if (REVALIDATED_PATHS.has(pathname)) return CACHE_REVALIDATE;
  return HASHED_ASSET.test(pathname) ? CACHE_IMMUTABLE : CACHE_REVALIDATE;
}

/** Complete header set for a static file response. */
export function headersFor(pathname, contentType, options = {}) {
  return { ...SECURITY_HEADERS, 'Content-Security-Policy': contentSecurityPolicy(options), 'Content-Type': contentType,
    'Cache-Control': cacheControlFor(pathname) };
}

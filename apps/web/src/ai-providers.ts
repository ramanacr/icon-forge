import type { ProposalProvider } from '@iconforge/recipes';

/**
 * AI proposal providers (WU-41). IconForge bundles none and has no default endpoint: CSP `connect-src` is `'self'`, no API
 * key ships, and nothing is transmitted unless a provider is registered AND the person sends the request shown to them.
 * A provider is an object a host page or deployment registers on `globalThis.iconforgeProposalProviders` (an array of
 * `{ id, label, propose(request, { signal }) => Promise<string> }`), read only while the flag `?ai=1` or localStorage
 * `iconforge:flag:ai` = `1` is set. Whatever it returns is untrusted text for the proposal gateway, never code.
 */
export const AI_FLAG = 'iconforge:flag:ai';
const MAX_PROVIDERS = 8;

export function aiEnabled(): boolean {
  try { return new URLSearchParams(location.search).get('ai') === '1' || localStorage.getItem(AI_FLAG) === '1'; }
  catch { return false; }
}

export function configuredProviders(): ProposalProvider[] {
  if (!aiEnabled()) return [];
  const list = (globalThis as { iconforgeProposalProviders?: unknown }).iconforgeProposalProviders;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const providers: ProposalProvider[] = [];
  for (const item of list.slice(0, MAX_PROVIDERS)) {
    if (item === null || typeof item !== 'object') continue;
    const { id, label, propose } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(id) || seen.has(id) || typeof label !== 'string' || typeof propose !== 'function') continue;
    seen.add(id);
    providers.push({ id, label: label.slice(0, 64), propose: (request, options) => Promise.resolve((propose as ProposalProvider['propose']).call(item, request, options)) });
  }
  return providers;
}

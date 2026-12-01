import type { Server } from 'node:http';
import { createStaticServer } from '../../deploy/web/static-server.mjs';

/**
 * Starts the production-header static server (single path-containment implementation, separator-aware) on an ephemeral
 * loopback port. Plain HTTP cannot honour upgrade-insecure-requests, so it is omitted from the CSP, and COOP is dropped (it stalls multi-page Firefox tests).
 */
export async function startStaticServer(root: string): Promise<{ server: Server; baseUrl: string }> {
  const server = createStaticServer(root, { upgradeInsecureRequests: false, crossOriginOpenerPolicy: false }) as Server;
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

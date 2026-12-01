import type { Server } from 'node:http';
export function createStaticServer(root: string, options?: { upgradeInsecureRequests?: boolean; crossOriginOpenerPolicy?: boolean }): Server;
export function resolveWithin(root: string, decodedPathname: string): string | null;

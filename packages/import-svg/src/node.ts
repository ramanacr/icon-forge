import { createHash, randomBytes } from 'node:crypto';
import type { IconV1, ProvenanceRecordV1 } from '@iconforge/project-model';
import { parseSvgAst } from './safe-ast.js';
import { canonicalizeSvgAst, type CanonicalSvgImport } from './canonicalize.js';

export interface NodeSvgImport extends CanonicalSvgImport { provenance: ProvenanceRecordV1; originalSvg: Uint8Array }

function uuidV7(): string {
  const bytes = randomBytes(16);
  let timestamp = Date.now();
  for (let index = 5; index >= 0; index--) {
    bytes[index] = timestamp & 0xff;
    timestamp = Math.floor(timestamp / 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * In-process import for Node adapters (CLI, MCP): the same hardened parse and canonicalization as the browser worker
 * (`prepareSvgImportInWorker`). `clipPath` flattening needs the Paper.js engine, which is browser-only, so a clip is
 * rejected with the importer's stable diagnostic instead of being flattened.
 */
export function prepareSvgImportSync(originalSvg: Uint8Array,
  options: { iconId: string; provenanceId: string; name: string }): NodeSvgImport {
  if (!(originalSvg instanceof Uint8Array)) throw new TypeError('import.source-invalid');
  if (originalSvg.length > 2 * 1024 * 1024) throw new TypeError('import.source-limit');
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(originalSvg); }
  catch { throw new TypeError('import.source-invalid'); }
  const canonical = canonicalizeSvgAst(parseSvgAst(source), { ...options, nextNodeId: uuidV7 });
  const icon: IconV1 = canonical.icon;
  return { ...canonical, icon, originalSvg: new Uint8Array(originalSvg), provenance: { id: options.provenanceId,
    originalSha256: createHash('sha256').update(originalSvg).digest('hex'), license: 'UNKNOWN', modified: false } };
}

export { uuidV7 };

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ProjectDispatcher } from '../../../packages/application/src/dispatcher.js';
import { prepareSvgImportSync } from '../../../packages/import-svg/src/node.js';
import { assertProject, type IconV1, type ProvenanceRecordV1, type TracedFromV1 } from '../../../packages/project-model/src/index.js';
import { TRACER_VERSION, runTraceJob, type RgbaImage } from '../../../packages/trace/src/index.js';
import { SYNTHETIC_CASES } from './synthetic.js';

// ADR-030 (T2): a traced icon enters through the ordinary icon.importSvg command, is undoable and journalled, passes the hardened importer
// in strict mode, and carries `tracedFrom` provenance. The raster is never stored; only the traced SVG is the preserved original.
const uid = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const base = { commandVersion: '1.0' as const, projectId: uid(1), issuedAt: '2026-12-10T00:00:00Z', actor: { kind: 'user' as const } };
const ring = SYNTHETIC_CASES.find(item => item.name === 'aa-ring-24')!;
const source: RgbaImage = ring.image;

function tracedCommand(job = runTraceJob(source, { gridSize: 24 })) {
  const bytes = new TextEncoder().encode(job.svg);
  const prepared = prepareSvgImportSync(bytes, { iconId: uid(0x20), provenanceId: uid(0x21), name: 'ring', nextNodeId: (() => { let n = 0x30; return () => uid(n++); })(),
    strict: true, fit: { width: 24, height: 24, safeArea: { top: 2, right: 2, bottom: 2, left: 2 } } });
  const tracedFrom: TracedFromV1 = { fileName: 'ring.png', mimeType: 'image/png', byteSize: 1234, sha256: createHash('sha256').update('raster').digest('hex'),
    width: source.width, height: source.height, tracerVersion: TRACER_VERSION,
    options: { threshold: 'otsu', invert: false, upscale: 'auto', resample: 'smooth', minSpeckleArea: 2, cornerThreshold: 1, curveTolerance: 0.2, gridSize: 24 } };
  const provenance: ProvenanceRecordV1 = { ...prepared.provenance, source: 'Traced from bitmap ring.png', tracedFrom };
  const icon: IconV1 = prepared.icon;
  return { bytes, prepared, provenance, tracedFrom, icon, command: { ...base, commandId: uid(0x40), type: 'icon.importSvg' as const,
    payload: { icon, provenance, diagnostics: prepared.diagnostics } } };
}

function started(): ProjectDispatcher {
  const dispatcher = new ProjectDispatcher();
  dispatcher.dispatch({ ...base, commandId: uid(2), type: 'project.create', payload: { id: uid(1), name: 'Traced' } });
  return dispatcher;
}

describe('traced icon through the import command (ADR-030)', () => {
  it('passes the strict hardened importer without diagnostics or conversions', () => {
    const { prepared } = tracedCommand();
    expect(prepared.diagnostics).toEqual([]);
    expect(prepared.conversions ?? []).toEqual([]);
    expect(prepared.icon.nodes).toHaveLength(1);
    expect(prepared.icon.nodes[0]).toMatchObject({ type: 'path' });
  });

  it('is one journalled command: undo removes the icon and its provenance, redo restores both, replay reproduces them', () => {
    const dispatcher = started();
    const { command, provenance, icon } = tracedCommand();
    dispatcher.dispatch(command);
    expect(dispatcher.project?.provenance).toEqual([provenance]);
    expect(dispatcher.project?.provenance[0]?.tracedFrom?.options).toMatchObject({ resample: 'smooth', gridSize: 24 });
    expect(dispatcher.project?.icons).toEqual([icon]);
    expect(dispatcher.journal.at(-1)?.command.type).toBe('icon.importSvg');
    expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(dispatcher.project);
    dispatcher.dispatch({ ...base, commandId: uid(0x41), type: 'history.undo', payload: {} });
    expect(dispatcher.project?.icons).toEqual([]);
    expect(dispatcher.project?.provenance).toEqual([]);
    dispatcher.dispatch({ ...base, commandId: uid(0x42), type: 'history.redo', payload: {} });
    expect(dispatcher.project?.provenance[0]?.tracedFrom?.fileName).toBe('ring.png');
    expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(dispatcher.project);
  });

  it('records the SVG as the original (its hash is originalSha256) and never the raster', () => {
    const { bytes, provenance, tracedFrom } = tracedCommand();
    expect(provenance.originalSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(provenance.originalSha256).not.toBe(tracedFrom.sha256);
    // The provenance block is plain data: names, sizes, hashes and settings, no pixel or byte payload.
    expect(JSON.stringify(provenance).length).toBeLessThan(1200);
    expect(Object.keys(tracedFrom).sort()).toEqual(['byteSize', 'fileName', 'height', 'mimeType', 'options', 'sha256', 'tracerVersion', 'width']);
  });

  it('rejects a malformed tracedFrom in a project and in the command payload', () => {
    const dispatcher = started();
    const { command, tracedFrom } = tracedCommand();
    for (const bad of [{ ...tracedFrom, byteSize: 'big' }, { ...tracedFrom, mimeType: 'image/gif' }, { ...tracedFrom, extra: 1 }, { ...tracedFrom, options: { nested: {} } },
      (({ sha256: _omit, ...rest }) => rest)(tracedFrom)]) {
      const payload = { ...command.payload, provenance: { ...command.payload.provenance, tracedFrom: bad as unknown as TracedFromV1 } };
      expect(() => dispatcher.dispatch({ ...command, payload })).toThrow();
    }
    expect(dispatcher.project?.icons).toEqual([]);
    const good = started();
    good.dispatch(command);
    const bad = structuredClone(good.project!);
    (bad.provenance[0] as { tracedFrom?: unknown }).tracedFrom = { fileName: 7 };
    expect(() => assertProject(bad)).toThrow();
  });

  it('traces deterministically, so the same picture and settings give the same original every time', () => {
    const a = tracedCommand(); const b = tracedCommand();
    expect(a.provenance.originalSha256).toBe(b.provenance.originalSha256);
  });
});

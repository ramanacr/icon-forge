import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ProjectDispatcher } from '../../../packages/application/src/dispatcher.js';
import { prepareSvgImportSync } from '../../../packages/import-svg/src/node.js';
import { assertProject, nameTracedLayers, tracedLayerNames, type IconV1, type ProvenanceRecordV1, type TracedFromV1 } from '../../../packages/project-model/src/index.js';
import { validateIconRules } from '../../../packages/rules/src/index.js';
import { TRACER_VERSION, runTraceJob, tracedOptionsRecord, type RgbaImage } from '../../../packages/trace/src/index.js';
import { SYNTHETIC_CASES } from './synthetic.js';
import { COLOR_CASES } from './synthetic-color.js';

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

// ADR-030 (T3): a multi-colour trace is one `icon.importSvg` command too: one literal-fill path node per colour, named by colour, with the
// palette and settings in provenance. Nothing about the command, importer or schema changed.
describe('multi-colour traced icon through the import command (ADR-030, T3)', () => {
  const quad = COLOR_CASES.find(item => item.name === 'quad-logo-96')!;

  function colourCommand(layering: 'stacked' | 'cutout' = 'stacked') {
    const job = runTraceJob(quad.image, { mode: 'colors', colors: 'auto', layering, gridSize: 24 });
    const bytes = new TextEncoder().encode(job.svg);
    const prepared = prepareSvgImportSync(bytes, { iconId: uid(0x20), provenanceId: uid(0x21), name: 'logo', nextNodeId: (() => { let n = 0x30; return () => uid(n++); })(),
      strict: true, fit: { width: 24, height: 24, safeArea: { top: 2, right: 2, bottom: 2, left: 2 } } });
    const tracedFrom: TracedFromV1 = { fileName: 'logo.png', mimeType: 'image/png', byteSize: 4321, sha256: createHash('sha256').update('raster').digest('hex'),
      width: quad.image.width, height: quad.image.height, tracerVersion: TRACER_VERSION,
      options: tracedOptionsRecord({ mode: 'colors', colors: 'auto', layering, keepBackground: false, threshold: 'otsu', invert: false, upscale: 'auto', resample: 'smooth',
        minSpeckleArea: 2, cornerThreshold: 1, curveTolerance: 0.2, gridSize: 24 }, job.palette) };
    const icon: IconV1 = { ...prepared.icon, nodes: nameTracedLayers(prepared.icon.nodes, tracedFrom) };
    const provenance: ProvenanceRecordV1 = { ...prepared.provenance, source: 'Traced from bitmap logo.png', tracedFrom };
    return { job, prepared, tracedFrom, icon, provenance, command: { ...base, commandId: uid(0x50), type: 'icon.importSvg' as const,
      payload: { icon, provenance, diagnostics: prepared.diagnostics } } };
  }

  it('imports one path per colour with a literal fill, in layer order, named after the colour', () => {
    const { icon, job, prepared } = colourCommand();
    expect(prepared.diagnostics).toEqual([]);
    expect(icon.nodes).toHaveLength(4);
    expect(icon.nodes.map(node => node.name)).toEqual(job.palette.map((hex, index) => `Colour ${index + 1} ${hex}`));
    expect(icon.nodes.map(node => (node as { fill?: unknown }).fill)).toEqual(job.palette.map(value => ({ kind: 'color', value })));
    expect(icon.nodes.every(node => node.type === 'path' && (node as { fillRule: string }).fillRule === 'evenodd')).toBe(true);
  });

  it('records the colour mode, count asked for, layering and palette in provenance, and no threshold', () => {
    const { tracedFrom, job } = colourCommand('cutout');
    expect(tracedFrom.options).toEqual({ mode: 'colors', colors: 'auto', layering: 'cutout', keepBackground: false, palette: job.palette.join(','),
      upscale: 'auto', resample: 'smooth', minSpeckleArea: 2, cornerThreshold: 1, curveTolerance: 0.2, gridSize: 24 });
    expect(tracedLayerNames(tracedFrom)).toHaveLength(4);
    expect(tracedLayerNames({ ...tracedFrom, options: { threshold: 'otsu' } })).toEqual([]);
    expect(Object.keys(tracedOptionsRecord({ threshold: 'otsu', invert: false, upscale: 'auto', resample: 'smooth', minSpeckleArea: 2, cornerThreshold: 1, curveTolerance: 0.2, gridSize: 24 })).sort())
      .toEqual(['cornerThreshold', 'curveTolerance', 'gridSize', 'invert', 'minSpeckleArea', 'resample', 'threshold', 'upscale']);
  });

  it('does not rename when the node count does not match the palette', () => {
    const { prepared, tracedFrom } = colourCommand();
    expect(nameTracedLayers(prepared.icon.nodes.slice(1), tracedFrom).every(node => node.name === undefined)).toBe(true);
  });

  it('is one journalled command: undo removes the icon, redo restores it with its names, replay reproduces it', () => {
    const dispatcher = started();
    const { command, icon, provenance } = colourCommand();
    dispatcher.dispatch(command);
    expect(dispatcher.project?.icons).toEqual([icon]);
    expect(dispatcher.project?.provenance).toEqual([provenance]);
    expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(dispatcher.project);
    dispatcher.dispatch({ ...base, commandId: uid(0x51), type: 'history.undo', payload: {} });
    expect(dispatcher.project?.icons).toEqual([]);
    expect(dispatcher.project?.provenance).toEqual([]);
    dispatcher.dispatch({ ...base, commandId: uid(0x52), type: 'history.redo', payload: {} });
    expect(dispatcher.project?.icons[0]?.nodes.map(node => node.name)).toEqual(icon.nodes.map(node => node.name));
    expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(dispatcher.project);
    assertProject(dispatcher.project);
  });

  it('keeps its literal colours in a default set: the paint rule reports each colour at info level (no new warning), the rest is geometry as for any trace', () => {
    const dispatcher = started();
    dispatcher.dispatch(colourCommand().command);
    const project = dispatcher.project!;
    const findings = validateIconRules(project, project.icons[0]!);
    const paint = findings.filter(finding => finding.code === 'rule.default-paint-token');
    expect(paint).toHaveLength(4);
    expect(paint.every(finding => finding.severity === 'info')).toBe(true);
    expect(new Set(findings.map(finding => finding.code))).toEqual(new Set(['rule.default-paint-token', 'rule.grid-alignment', 'rule.safe-area']));
    // The single-colour trace of the same picture is reported by the same paint rule (its black fill is literal too).
    const mono = started();
    const single = (() => {
      const job = runTraceJob(quad.image, { gridSize: 24 });
      const prepared = prepareSvgImportSync(new TextEncoder().encode(job.svg), { iconId: uid(0x60), provenanceId: uid(0x61), name: 'mono', nextNodeId: (() => { let n = 0x70; return () => uid(n++); })(),
        strict: true, fit: { width: 24, height: 24, safeArea: { top: 2, right: 2, bottom: 2, left: 2 } } });
      return { ...base, commandId: uid(0x62), type: 'icon.importSvg' as const, payload: { icon: prepared.icon, provenance: prepared.provenance, diagnostics: prepared.diagnostics } };
    })();
    mono.dispatch(single);
    expect(validateIconRules(mono.project!, mono.project!.icons[0]!).filter(finding => finding.code === 'rule.default-paint-token')).toHaveLength(1);
  });
});

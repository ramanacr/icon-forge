// Output (Selinger 2003, sections 2.5.1 scaling and 2.5.3 quantization): a minimal SVG with one even-odd path, absolute
// commands, no transforms, every coordinate rounded to the quantum and printed from integers (no float formatting noise).
import type { ColorTraceResult, Point, SvgOptions, TraceResult } from './types.js';

export const DEFAULT_QUANTUM = 0.001;

interface QuantumFormat { decimals: number; quantum: number }

const QUANTA = [1, 0.1, 0.01, 0.001, 0.0001, 0.00001, 0.000001];

function quantumFormat(quantum: number): QuantumFormat {
  const decimals = QUANTA.indexOf(quantum);
  if (decimals < 0) throw new TypeError('trace.option-invalid: quantum');
  return { decimals, quantum };
}

/** Round to the quantum and print without exponent or trailing zeros; -0 prints as 0. */
export function formatCoordinate(value: number, quantum = DEFAULT_QUANTUM): string {
  return formatWith(value, quantumFormat(quantum));
}

function formatWith(value: number, format: QuantumFormat): string {
  if (!Number.isFinite(value)) throw new RangeError('trace.internal: non-finite coordinate');
  const units = Math.round(value / format.quantum);
  if (units === 0) return '0';
  const digits = String(Math.abs(units));
  if (format.decimals === 0) return units < 0 ? `-${digits}` : digits;
  const padded = digits.padStart(format.decimals + 1, '0');
  const whole = padded.slice(0, padded.length - format.decimals);
  const fraction = padded.slice(padded.length - format.decimals).replace(/0+$/, '');
  return `${units < 0 ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Path data for the whole result (all outlines, in result order), after mapping and quantization. */
export function pathData(result: Pick<TraceResult, 'width' | 'height' | 'paths'>, options: SvgOptions = {}): string {
  const format = quantumFormat(options.quantum ?? DEFAULT_QUANTUM);
  const { scale, offsetX, offsetY } = placement(result, options.gridSize);
  const point = (p: Point): string => `${formatWith(p.x * scale + offsetX, format)} ${formatWith(p.y * scale + offsetY, format)}`;
  const parts: string[] = [];
  for (const path of result.paths) {
    const start = point(path.start);
    let current = start;
    let body = '';
    for (const segment of path.segments) {
      const to = point(segment.to);
      if (segment.kind === 'line') {
        if (to === current) continue;
        body += `L${to}`;
      } else {
        const c1 = point(segment.c1);
        const c2 = point(segment.c2);
        if (to === current && c1 === current && c2 === current) continue;
        body += `C${c1} ${c2} ${to}`;
      }
      current = to;
    }
    if (body === '') continue; // collapsed below the quantum
    parts.push(`M${start}${body}Z`);
  }
  return parts.join('');
}

function placement(result: Pick<TraceResult, 'width' | 'height'>, gridSize: SvgOptions['gridSize']): { scale: number; offsetX: number; offsetY: number; size: [number, number] } {
  if (gridSize === undefined) return { scale: 1, offsetX: 0, offsetY: 0, size: [result.width, result.height] };
  if (gridSize !== 16 && gridSize !== 24 && gridSize !== 32) throw new TypeError('trace.option-invalid: gridSize');
  const scale = gridSize / Math.max(result.width, result.height);
  return { scale, offsetX: (gridSize - result.width * scale) / 2, offsetY: (gridSize - result.height * scale) / 2,
    size: [gridSize, gridSize] };
}

/**
 * Minimal standalone SVG: a viewBox and one `<path fill-rule="evenodd">` (none when nothing was traced). A colour result gives one
 * `<path fill="#rrggbb" fill-rule="evenodd">` per layer, bottom layer first (later paths paint over earlier ones).
 */
export function toSvg(result: TraceResult | ColorTraceResult, options: SvgOptions = {}): string {
  const [width, height] = placement(result, options.gridSize).size;
  const head = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">`;
  if ('layers' in result) {
    const body = result.layers.map(layer => {
      const d = pathData({ width: result.width, height: result.height, paths: layer.paths }, options);
      return d === '' ? '' : `<path fill="${layer.color}" fill-rule="evenodd" d="${d}"/>`;
    }).join('');
    return `${head}${body}</svg>`;
  }
  const d = pathData(result, options);
  return `${head}${d === '' ? '' : `<path fill-rule="evenodd" d="${d}"/>`}</svg>`;
}

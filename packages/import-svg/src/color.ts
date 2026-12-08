import colorName from 'color-name';

/**
 * Colour parsing and the deterministic sRGB transfer used by gradient flattening (ADR-028).
 *
 * Determinism (CODING_AGENT_INSTRUCTIONS rule 6, S-01): only IEEE-754 `+ - * /` (Newton steps for the fifth root) are
 * used, which every JavaScript engine rounds identically; no `Math.pow`, `**` or transcendental functions (lint enforces it).
 * Results are quantized to 8-bit channels before they reach the project model.
 */

/** A parsed colour: `hex` is the canonical `#rrggbb` / `#rrggbbaa`; `linear` holds linear-light sRGB channels in [0, 1]. */
export interface ParsedColor { hex: string; linear: [number, number, number]; alpha: number }

/** x^(1/5) for x in (0, 1] by Newton's method from above, stopping when the iterate stops decreasing. */
function fifthRoot(x: number): number {
  if (x <= 0) return 0;
  let y = 1;
  for (let step = 0; step < 64; step++) {
    const square = y * y;
    const next = (4 * y + x / (square * square)) / 5;
    if (!(next < y)) break;
    y = next;
  }
  return y;
}

/** sRGB electro-optical transfer: encoded channel in [0, 1] to linear light, with t^2.4 computed as t^2 * (t^2)^(1/5). */
export function srgbToLinear(channel: number): number {
  if (channel <= 0.04045) return channel / 12.92;
  const t = (channel + 0.055) / 1.055;
  const square = t * t;
  return square * fifthRoot(square);
}

let thresholds: number[] | undefined;

/**
 * Linear light to the nearest 8-bit sRGB code: the count of decision thresholds `srgbToLinear((b + 0.5) / 255)` at or
 * below the value. The transfer is monotonic, so this equals `round(encode(x) * 255)` without the inverse power.
 */
export function linearToSrgbByte(value: number): number {
  thresholds ??= Array.from({ length: 255 }, (_, byte) => srgbToLinear((byte + 0.5) / 255));
  let low = 0;
  let high = 255;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (thresholds[middle]! <= value) low = middle + 1; else high = middle;
  }
  return low;
}

const hex2 = (byte: number): string => byte.toString(16).padStart(2, '0');

function functionalHex(value: string): string | undefined {
  const match = /^(rgb|rgba|hsl|hsla)\((.*)\)$/i.exec(value);
  if (!match) return undefined;
  const functionName = match[1]!.toLowerCase();
  const body = match[2]!.trim();
  const comma = body.includes(',');
  if (comma && body.includes('/')) return undefined;
  const parts = comma ? body.split(',').map(part => part.trim())
    : body.replace('/', ' / ').trim().split(/\s+/);
  const alphaIndex = parts.indexOf('/');
  const channels = comma ? parts.slice(0, 3) : alphaIndex < 0 ? parts : parts.slice(0, alphaIndex);
  const alphaText = alphaIndex < 0 ? (comma ? parts[3] : undefined) : parts[alphaIndex + 1];
  if (channels.length !== 3 || (comma && parts.length !== (functionName.endsWith('a') ? 4 : 3))
    || (!comma && (alphaIndex < 0 ? parts.length !== 3 : alphaIndex !== 3 || parts.length !== 5))
    || (functionName.endsWith('a') && alphaText === undefined)) return undefined;
  const alpha = alphaText === undefined ? 1 : unit(alphaText);
  if (alpha === undefined || alpha < 0 || alpha > 1) return undefined;
  let rgb: number[];
  if (functionName.startsWith('rgb')) {
    const percentChannels = channels.every(channel => PERCENTAGE.test(channel));
    if (!percentChannels && !channels.every(channel => NUMERIC.test(channel))) return undefined;
    rgb = channels.map(channel => Number(percentChannels ? channel.slice(0, -1) : channel));
    if (rgb.some(channel => channel < 0 || channel > (percentChannels ? 100 : 255))) return undefined;
    if (percentChannels) rgb = rgb.map(channel => channel * 255 / 100);
  } else {
    const hueText = channels[0]!.replace(/deg$/i, '');
    if (!NUMERIC.test(hueText)) return undefined;
    const hue = Number(hueText);
    if (!Number.isFinite(hue)) return undefined;
    const saturation = unit(channels[1]!, true);
    const lightness = unit(channels[2]!, true);
    if (saturation === undefined || lightness === undefined || saturation < 0 || saturation > 1
      || lightness < 0 || lightness > 1) return undefined;
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const sector = ((hue % 360) + 360) % 360 / 60;
    const secondary = chroma * (1 - Math.abs(sector % 2 - 1));
    const primaries = sector < 1 ? [chroma, secondary, 0] : sector < 2 ? [secondary, chroma, 0]
      : sector < 3 ? [0, chroma, secondary] : sector < 4 ? [0, secondary, chroma]
        : sector < 5 ? [secondary, 0, chroma] : [chroma, 0, secondary];
    rgb = primaries.map(channel => (channel + lightness - chroma / 2) * 255);
  }
  const bytes = [...rgb, ...(alphaText === undefined ? [] : [alpha * 255])];
  return `#${bytes.map(channel => hex2(Math.round(channel))).join('')}`;
}

const NUMERIC = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const PERCENTAGE = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)%$/;

function unit(text: string, percentOnly = false): number | undefined {
  if (PERCENTAGE.test(text)) return Number(text.slice(0, -1)) / 100;
  if (!percentOnly && NUMERIC.test(text)) return Number(text);
  return undefined;
}

/**
 * CSS Color 4 `color(srgb r g b [/ a])` and `color(srgb-linear r g b [/ a])`: channels are numbers or percentages,
 * clamped to [0, 1] (gamut clipping). Any other colour space stays unsupported.
 */
function colorFunction(value: string): ParsedColor | undefined {
  const match = /^color\(\s*(srgb|srgb-linear)\s+([^()]*)\)$/i.exec(value);
  if (!match) return undefined;
  const parts = match[2]!.replace('/', ' / ').trim().split(/\s+/);
  const slash = parts.indexOf('/');
  if (slash < 0 ? parts.length !== 3 : slash !== 3 || parts.length !== 5) return undefined;
  const numbers = [...parts.slice(0, 3), ...(slash < 0 ? [] : [parts[4]!])].map(part => unit(part));
  if (numbers.some(number => number === undefined || !Number.isFinite(number))) return undefined;
  const clamp = (number: number): number => number < 0 ? 0 : number > 1 ? 1 : number;
  const [r, g, b, a = 1] = numbers.map(number => clamp(number!)) as [number, number, number, number?];
  const linear: [number, number, number] = match[1]!.toLowerCase() === 'srgb'
    ? [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)] : [r, g, b];
  const bytes = match[1]!.toLowerCase() === 'srgb'
    ? [r, g, b].map(channel => Math.round(channel * 255)) : linear.map(linearToSrgbByte);
  const alphaByte = Math.round(a * 255);
  return { hex: `#${bytes.map(hex2).join('')}${a < 1 ? hex2(alphaByte) : ''}`, linear, alpha: a };
}

/**
 * The canonical hex form of a colour value (named, `#rgb[a]`, `#rrggbb[aa]`, `rgb()/rgba()/hsl()/hsla()`,
 * `color(srgb …)`, `color(srgb-linear …)`, `transparent`), or undefined for any other syntax.
 */
export function colorHex(value: string): string | undefined {
  return parseColor(value)?.hex;
}

/** Parse a colour value into its canonical hex form plus linear-light channels and alpha; undefined when unsupported. */
export function parseColor(value: string): ParsedColor | undefined {
  const fromColorFunction = colorFunction(value.trim());
  if (fromColorFunction) return fromColorFunction;
  const hex = plainHex(value.trim());
  if (!hex) return undefined;
  const bytes = [1, 3, 5, 7].filter(index => index < hex.length).map(index => Number.parseInt(hex.slice(index, index + 2), 16));
  return { hex, linear: [srgbToLinear(bytes[0]! / 255), srgbToLinear(bytes[1]! / 255), srgbToLinear(bytes[2]! / 255)],
    alpha: bytes.length === 4 ? bytes[3]! / 255 : 1 };
}

function plainHex(value: string): string | undefined {
  const key = value.toLowerCase();
  if (key === 'transparent') return '#00000000';
  const named = Object.hasOwn(colorName, key) ? colorName[key as keyof typeof colorName] : undefined;
  if (named) return `#${named.map(hex2).join('')}`;
  if (/^#[0-9a-fA-F]{3,4}$/.test(value)) return `#${[...key.slice(1)].map(digit => digit + digit).join('')}`;
  if (/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(value)) return key;
  return functionalHex(value);
}

/** Encode linear-light channels and an alpha in [0, 1] as `#rrggbb`, or `#rrggbbaa` when not opaque. */
export function linearToHex(linear: readonly [number, number, number], alpha: number): string {
  const alphaByte = Math.round(alpha * 255);
  return `#${linear.map(linearToSrgbByte).map(hex2).join('')}${alphaByte < 255 ? hex2(alphaByte) : ''}`;
}

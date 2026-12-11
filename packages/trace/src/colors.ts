// Colour tracing (ADR-030, T3): quantise the picture to a small palette, split it into one mask per colour and trace each mask with the
// same pipeline as the single-colour mode. The single-colour path (`traceBitmap`) is untouched.
import { hexOf } from './color.js';
import { classifyPixels, orderLayers, removeSmallRegions } from './labels.js';
import { forEachLayerMask } from './layer-masks.js';
import { autoUpscaleFactor, assertImage } from './mask.js';
import { resolveColorOptions } from './options.js';
import { fitPalette } from './palette.js';
import { tracePaths } from './trace.js';
import type { ColorLayer, ColorTraceOptions, ColorTraceResult, PaletteEntry, RgbaImage, TraceStats } from './types.js';

/**
 * Trace an RGBA image into one stack of closed outlines per colour. Pure and deterministic. `stacked` layering (default) lets each layer
 * cover its own region and everything above it, so colours meet without gaps; `cutout` keeps the regions apart.
 */
export function traceColors(image: RgbaImage, options: ColorTraceOptions = {}): ColorTraceResult {
  const settings = resolveColorOptions(options);
  assertImage(image);
  const factor = settings.upscale === 'auto' ? autoUpscaleFactor(image.width, image.height) : settings.upscale;
  const { palette, background, dropped } = fitPalette(image, settings.colors, settings.keepBackground);
  const blend = classifyPixels(image, palette, dropped);
  removeSmallRegions(blend, image.width, image.height, settings.minSpeckleArea);
  const order = orderLayers(blend, palette);
  const swatches: PaletteEntry[] = order.colors.map((colour, index) => ({ color: hexOf(colour), area: order.areas[index]!,
    included: !settings.exclude.includes(hexOf(colour)) }));
  const traced: ({ paths: ColorLayer['paths']; stats: TraceStats } | null)[] = order.colors.map(() => null);
  forEachLayerMask({ image, layers: order.colors.length, visible: swatches.map(entry => entry.included), ranks: order.ranks, first: order.first, second: order.second, share: order.share }, settings.layering, factor, settings.resample === 'smooth',
    (index, mask) => { traced[index] = tracePaths(mask, settings, factor); });
  const layers: ColorLayer[] = [];
  const total = { pathCount: 0, holeCount: 0, lineCount: 0, cubicCount: 0, nodeCount: 0 };
  order.colors.forEach((colour, index) => {
    const result = traced[index];
    if (!result || result.paths.length === 0) return;
    layers.push({ color: hexOf(colour), area: order.areas[index]!, paths: result.paths, stats: result.stats });
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += result.stats[key];
  });
  return { width: image.width, height: image.height, upscale: factor, layering: settings.layering,
    background: background.kind === 'color'
      ? { kind: 'color', color: hexOf(background.color), dropped: dropped !== null }
      : { kind: background.kind, dropped: background.kind === 'transparent' },
    palette: swatches, layers, stats: total };
}

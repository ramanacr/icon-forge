/**
 * Version of the tracing algorithm and its defaults, recorded in the provenance of every traced icon (ADR-030). Bump it whenever a
 * change can alter the output for the same input and options: 0.1.0 is T1 (nearest-neighbour upscale), 0.2.0 adds the smooth upscale
 * and makes `upscale: 'auto'` with `resample: 'smooth'` the default.
 */
export const TRACER_VERSION = '0.2.0';

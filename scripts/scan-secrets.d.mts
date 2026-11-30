export const PATTERNS: ReadonlyArray<readonly [string, RegExp]>;
export function scanText(path: string, text: string): { path: string; line: number; label: string }[];

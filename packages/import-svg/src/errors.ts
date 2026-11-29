/** Import failure with a stable `import.*` code as its message and, when known, the 1-based source position. */
export class ImportError extends TypeError {
  constructor(code: string, readonly line?: number, readonly column?: number) {
    super(code);
    this.name = 'ImportError';
  }
}

export interface SourcePosition { line: number; column: number }

/** Attach a source position to an import failure unless a deeper frame already did. */
export function locateError(error: unknown, position: SourcePosition | undefined): unknown {
  if (!position || !(error instanceof Error) || (error instanceof ImportError && error.line !== undefined)) return error;
  return new ImportError(error.message, position.line, position.column);
}

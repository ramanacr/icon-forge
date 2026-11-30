/** Exit codes (AC "CLI"): 0 success, 1 diagnostics at or above --fail-on (or a --check mismatch), 2 invalid input, 3 internal error. */
export type ExitCode = 0 | 1 | 2 | 3;

export class CliError extends Error {
  constructor(readonly code: string, readonly exitCode: ExitCode = 2, message: string = code) { super(message); }
}

export function classify(error: unknown): { code: string; message: string; exitCode: ExitCode } {
  if (error instanceof CliError) return { code: error.code, message: error.message, exitCode: error.exitCode };
  const message = error instanceof Error ? error.message : String(error);
  const errno = (error as NodeJS.ErrnoException | null)?.code;
  if (errno === 'ENOENT' || errno === 'EISDIR' || errno === 'ENOTDIR') return { code: 'cli.input.not-found', message, exitCode: 2 };
  if (errno === 'EACCES' || errno === 'EPERM') return { code: 'cli.io.denied', message, exitCode: 2 };
  if (error instanceof TypeError || error instanceof SyntaxError) {
    const head = message.split(':')[0]!.trim();
    return { code: /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/.test(head) ? head : 'cli.input.invalid', message, exitCode: 2 };
  }
  return { code: 'cli.internal', message, exitCode: 3 };
}

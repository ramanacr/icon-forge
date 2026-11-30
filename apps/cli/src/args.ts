import { CliError } from './errors.js';

export interface CommandSpec {
  /** Positional argument names, in order; all required. */
  positionals: string[];
  /** Optional trailing positionals. */
  optional?: string[];
  flags: Record<string, 'string' | 'boolean'>;
}
export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

/** Strict parser: unknown, repeated or value-less flags are invalid input (exit 2), never ignored. */
export function parseArgs(args: readonly string[], spec: CommandSpec): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const queue = [...args];
  while (queue.length) {
    const token = queue.shift()!;
    if (!token.startsWith('--')) { positionals.push(token); continue; }
    const eq = token.indexOf('=');
    const name = token.slice(2, eq < 0 ? undefined : eq);
    const kind = spec.flags[name];
    if (!kind) throw new CliError('cli.argument.unknown', 2, `Unknown option --${name}`);
    if (name in flags) throw new CliError('cli.argument.duplicate', 2, `Option --${name} given twice`);
    if (kind === 'boolean') {
      if (eq >= 0) throw new CliError('cli.argument.invalid', 2, `Option --${name} takes no value`);
      flags[name] = true;
      continue;
    }
    const value = eq >= 0 ? token.slice(eq + 1) : queue.shift();
    if (value === undefined || (eq < 0 && value.startsWith('--'))) throw new CliError('cli.argument.required', 2, `Option --${name} needs a value`);
    flags[name] = value;
  }
  const max = spec.positionals.length + (spec.optional?.length ?? 0);
  if (positionals.length < spec.positionals.length) {
    throw new CliError('cli.input.required', 2, `Missing <${spec.positionals[positionals.length]}>`);
  }
  if (positionals.length > max) throw new CliError('cli.argument.invalid', 2, `Unexpected argument "${positionals[max]}"`);
  return { positionals, flags };
}

#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { parseArgs } from './args.js';
import { COMMANDS, USAGE } from './commands.js';
import { CliError, classify, type ExitCode } from './errors.js';
import { runMcp } from './mcp.js';
import { CLI_VERSION } from './version.js';

function emitError(json: boolean, error: unknown): ExitCode {
  const { code, message, exitCode } = classify(error);
  if (json) console.log(JSON.stringify({ ok: false, exitCode, error: { code, message } }));
  else console.error(message);
  return exitCode;
}

export async function runCli(argv: string[]): Promise<ExitCode> {
  const json = argv.includes('--json');
  try {
    const [command, ...rest] = argv;
    if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
      console.log(USAGE);
      return command === undefined ? 2 : 0;
    }
    if (command === '--version') { console.log(CLI_VERSION); return 0; }
    if (command === 'mcp') {
      const args = parseArgs(rest, { positionals: ['project'], flags: { 'read-only': 'boolean', root: 'string' } });
      const root = args.flags.root;
      await runMcp(resolve(args.positionals[0]!), { readOnly: args.flags['read-only'] === true,
        ...(typeof root === 'string' ? { root } : {}) });
      return 0;
    }
    const entry = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
    if (!entry) throw new CliError('cli.command.unsupported', 2, `Unknown command "${command.slice(0, 64)}"; run iconforge --help`);
    const args = parseArgs(rest, entry.spec);
    const result = await entry.handler(args);
    if (result.data.sarif) console.log(JSON.stringify(result.data.sarif));
    else if (json || result.json) console.log(JSON.stringify({ ...result.data, exitCode: result.exitCode }));
    else if (result.text) console.log(result.text);
    if (result.exitCode === 1 && !json && !result.json && !result.data.sarif) console.error('iconforge: diagnostics at or above the failure threshold');
    return result.exitCode;
  } catch (error) {
    return emitError(json, error);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = await runCli(process.argv.slice(2));
}

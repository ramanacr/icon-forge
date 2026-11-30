// Cross-platform `lint:boundaries`: the Nx project graph must build, then ESLint (module boundaries, math rules) runs over
// packages and apps. No shell quoting or redirection, so this works in cmd, PowerShell and POSIX shells.
import { spawnSync } from 'node:child_process';

const shell = process.platform === 'win32';
const run = (args, stdout) => {
  const { status, error } = spawnSync('pnpm', ['exec', ...args], { stdio: ['ignore', stdout, 'inherit'], shell });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
};

// `nx show projects` prints the project list; only its exit status matters (the graph must exist before the lint runs).
run(['nx', 'show', 'projects'], 'ignore');
run(['eslint', 'packages/**/*.ts', 'apps/**/*.ts'], 'inherit');

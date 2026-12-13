// Tauri's beforeBuildCommand: builds the editor the desktop window embeds (dist/web/browser).
// Like the release web image (deploy/web/Dockerfile), the clean-room tracer is left out unless ICONFORGE_TRACER=on, the switch the
// release workflow sets from the TRACER_RELEASE_APPROVED repository variable; a build without it is checked to contain none of its code.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
const tracer = process.env.ICONFORGE_TRACER === 'on';
run('pnpm', ['--filter', '@iconforge/web', 'exec', 'ng', 'build', 'web', '--configuration', tracer ? 'production' : 'production,no-tracer']);
if (!tracer) run('node', ['scripts/check-tracer-excluded.mjs', 'dist/web/browser']);

// Runs the existing @perf budget suite (tests/performance/*, WU-36) in isolation and writes a results JSON and markdown
// file that a person can attach to the reference-hardware confirmation (docs/human-verification/reference-hardware-timings.md).
// Usage: node scripts/run-perf-report.mjs [--label "<machine description>"] [--projects chromium[,firefox,webkit]] [--out perf-results]
// Requires a built web app (pnpm --filter @iconforge/web build) and the pinned Playwright browsers. Budget values are read from
// tests/performance/budgets.ts and are never changed here. The exit code is the suite's exit code.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { cpus, platform, release, arch, totalmem } from 'node:os';
import { resolve, join } from 'node:path';
import { BUDGET, TOLERANCE } from '../tests/performance/budgets.ts';

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(`--${name}`); return index >= 0 && args[index + 1] ? args[index + 1] : fallback; };
const label = option('label', '');
const projects = option('projects', 'chromium,firefox,webkit').split(',').map(name => name.trim()).filter(Boolean);
const outDir = resolve(option('out', 'perf-results'));

if (!existsSync(resolve('dist/web/browser/index.html'))) {
  process.stderr.write('dist/web/browser is missing. Build first: pnpm --filter @iconforge/cli build && pnpm --filter @iconforge/web build\n');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const rawFile = join(outDir, `raw-${stamp}.json`);
const playwrightArgs = ['exec', 'playwright', 'test', '--grep', '@perf', '--workers=1', '--reporter=json', ...projects.flatMap(name => ['--project', name])];
const run = spawnSync('pnpm', playwrightArgs, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, shell: platform() === 'win32' });
writeFileSync(rawFile, run.stdout ?? '');

let report;
try { report = JSON.parse(run.stdout); } catch { process.stderr.write(`The Playwright JSON report could not be parsed; the raw output is in ${rawFile}\n`); process.exit(run.status || 1); }

const rows = [];
const walk = (suite, trail) => {
  const here = suite.title && !suite.file ? [...trail, suite.title] : trail;
  for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
    const result = test.results?.at(-1);
    rows.push({ file: spec.file, title: spec.title, project: test.projectName, status: test.status, durationMs: result?.duration ?? 0,
      metrics: (result?.annotations ?? test.annotations ?? []).filter(item => item.type === 'metric').map(item => item.description),
      error: result?.error?.message?.split('\n')[0] ?? null });
  }
  for (const child of suite.suites ?? []) walk(child, here);
};
for (const suite of report.suites ?? []) walk(suite, []);

const git = (...gitArgs) => spawnSync('git', gitArgs, { encoding: 'utf8' }).stdout?.trim() ?? '';
const processors = cpus();
const summary = {
  generatedAt: new Date().toISOString(),
  label: label || null,
  machine: { os: `${platform()} ${release()} ${arch()}`, cpuModel: processors[0]?.model ?? 'unknown', logicalCores: processors.length,
    memoryGiB: Math.round((totalmem() / 1024 ** 3) * 10) / 10, node: process.version },
  source: { commit: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain') !== '' },
  playwright: report.config?.version ?? null,
  projects,
  budgets: Object.fromEntries(Object.entries(BUDGET).map(([name, value]) => [name, { budget: value, enforcedLimit: value * TOLERANCE }])),
  totals: { passed: rows.filter(row => row.status === 'expected').length, failed: rows.filter(row => row.status === 'unexpected').length,
    flaky: rows.filter(row => row.status === 'flaky').length, skipped: rows.filter(row => row.status === 'skipped').length },
  results: rows,
};
const jsonFile = join(outDir, `perf-${stamp}.json`);
writeFileSync(jsonFile, `${JSON.stringify(summary, null, 2)}\n`);

const lines = [
  `# Performance timings ${summary.generatedAt}`, '',
  `- Machine label: ${label || '(not given: re-run with --label "model, OS, power mode")'}`,
  `- OS: ${summary.machine.os}; CPU: ${summary.machine.cpuModel} (${summary.machine.logicalCores} logical cores); RAM: ${summary.machine.memoryGiB} GiB; Node ${summary.machine.node}`,
  `- Commit: ${summary.source.commit}${summary.source.dirty ? ' (working tree has local changes)' : ''}; Playwright ${summary.playwright}; projects: ${projects.join(', ')}`,
  `- Result: ${summary.totals.passed} passed, ${summary.totals.failed} failed, ${summary.totals.flaky} flaky, ${summary.totals.skipped} skipped`, '',
  '| Browser | Test | Status | Time | Metrics |', '| --- | --- | --- | --- | --- |',
  ...rows.map(row => `| ${row.project} | ${row.title.replace(/\|/g, '\\|')} | ${row.status === 'expected' ? 'pass' : row.status} | ${(row.durationMs / 1000).toFixed(1)} s | ${row.metrics.join('; ').replace(/\|/g, '\\|') || (row.error ?? '')} |`),
  '', 'Budget gates are the table in icon-platform-engineering/implementation/BROWSER_AND_PERFORMANCE_BUDGETS.md plus 10 percent; they are enforced for Chromium only.', '',
];
const markdownFile = join(outDir, `perf-${stamp}.md`);
writeFileSync(markdownFile, lines.join('\n'));
process.stdout.write(`Wrote ${jsonFile}\nWrote ${markdownFile}\n${lines.slice(2, 6).join('\n')}\n`);
process.exit(run.status ?? 1);

// Repository secret scan (WU-37, SEC supply chain). Dependency-free so it runs identically locally and in CI:
// `node scripts/scan-secrets.mjs [--history]`. Scans tracked files (and, with --history, every blob reachable from HEAD)
// for credential shapes. A finding fails the run; false positives are listed in ALLOW below with a reason.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** [label, pattern]. Anchored on provider-specific prefixes so ordinary hashes and UUIDs do not match. */
export const PATTERNS = [
  ['private key block', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/],
  ['AWS access key id', /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Anthropic / OpenAI style key', /\bsk-(?:ant-)?[A-Za-z0-9_-]{32,}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ['credential in URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/@'"]{3,}@(?!localhost|127\.0\.0\.1)[a-z0-9.-]+/i],
  ['hard-coded secret assignment', /\b(?:api[_-]?key|secret|passwd|password|auth[_-]?token|access[_-]?token)\b["']?\s*[:=]\s*["'][A-Za-z0-9+/_-]{20,}["']/i],
];

/** Paths that legitimately contain secret-shaped text. */
const ALLOW = [
  [/^pnpm-lock\.yaml$/, 'integrity hashes'],
  [/^tests\/security\/secrets\.test\.ts$/, 'planted samples proving the scanner works'],
  [/^scripts\/scan-secrets\.mjs$/, 'the patterns themselves'],
  [/\.(?:png|ico|woff2?|wasm|zip|iconproj|gz)$/, 'binary'],
];

/** @param {string} path @param {string} text */
export function scanText(path, text) {
  if (ALLOW.some(([pattern]) => pattern.test(path))) return [];
  const findings = [];
  text.split('\n').forEach((line, index) => {
    if (line.length > 4000) return; // minified or generated; hashes there are not credentials
    for (const [label, pattern] of PATTERNS) if (pattern.test(line)) findings.push({ path, line: index + 1, label });
  });
  return findings;
}

function git(...args) { return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }); }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const findings = [];
  for (const path of git('ls-files', '-z').split('\0').filter(Boolean)) {
    let text;
    try { text = readFileSync(path, 'utf8'); } catch { continue; }
    findings.push(...scanText(path, text));
  }
  if (process.argv.includes('--history')) {
    for (const [commit, path] of git('log', '--all', '--pretty=format:%H', '--name-only', '--diff-filter=AM').split('\n\n')
      .flatMap(block => { const [hash, ...paths] = block.split('\n'); return paths.filter(Boolean).map(path => [hash, path]); })) {
      let text; try { text = git('show', `${commit}:${path}`); } catch { continue; }
      for (const finding of scanText(path, text)) findings.push({ ...finding, path: `${commit.slice(0, 8)}:${path}` });
    }
  }
  for (const finding of findings) process.stderr.write(`${finding.path}:${finding.line}: ${finding.label}\n`);
  if (findings.length) { process.stderr.write(`${findings.length} potential secret(s) found\n`); process.exit(1); }
  process.stdout.write('No secrets found in tracked files\n');
}

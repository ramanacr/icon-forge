// Dependency licence gate. `node scripts/check-prod-licenses.mjs`           production tree (what ships), strict allowlist
//                          `node scripts/check-prod-licenses.mjs --all`     full installed tree: allowlist + listed dev-tool exceptions
// An optional report path (pnpm licenses --json output) replaces running pnpm, for tests.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const policy = JSON.parse(readFileSync(new URL('./license-policy.json', import.meta.url), 'utf8'));
const allowed = new Set(policy.allowed);
const args = process.argv.slice(2);
const all = args.includes('--all');
const reportPath = args.find(arg => !arg.startsWith('--'));
const exceptions = (all ? [...policy.prodExceptions, ...policy.devExceptions] : policy.prodExceptions)
  .map(exception => ({ license: exception.license, name: new RegExp(exception.package) }));
const isWindows = process.platform === 'win32';
const source = reportPath
  ? readFileSync(reportPath, 'utf8')
  : execFileSync(isWindows ? 'pnpm.cmd' : 'pnpm', ['licenses', 'list', ...(all ? [] : ['--prod']), '--json'],
    { encoding: 'utf8', shell: isWindows, maxBuffer: 64 * 1024 * 1024 });
const report = JSON.parse(source);
if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('Invalid licence report');

/**
 * SPDX expressions: `A AND B` needs every term allowed (both licences bind), `A OR B` any one. Parentheses only group, so a
 * flat split is enough for the expressions registries publish; anything else falls through to the exact-match exceptions.
 */
function satisfiesAllowlist(license) {
  if (allowed.has(license)) return true;
  const expression = license.replace(/^\((.*)\)$/, '$1');
  if (/[()]/.test(expression)) return false;
  return expression.split(' OR ').some(alternative => alternative.split(' AND ').every(term => allowed.has(term.trim())))
    && /^[\w.+-]+(?: (?:AND|OR) [\w.+-]+)+$/.test(expression);
}

let count = 0;
const rejected = [];
for (const [license, packages] of Object.entries(report)) {
  if (!Array.isArray(packages)) throw new Error(`Invalid licence entries for ${license}`);
  for (const item of packages) {
    if (!item || typeof item.name !== 'string' || !Array.isArray(item.versions)) {
      throw new Error(`Invalid package entry for ${license}`);
    }
    count++;
    if (!satisfiesAllowlist(license) && !exceptions.some(exception => exception.license === license && exception.name.test(item.name))) {
      rejected.push(`${item.name}@${item.versions.join(',')} (${license})`);
    }
  }
}
const scope = all ? 'Full dependency tree' : 'Production';
if (count === 0) throw new Error(`${scope} licence report is empty`);
if (rejected.length) throw new Error(`${scope} dependency licences need review (add a replacement or a reasoned exception in scripts/license-policy.json):\n${rejected.join('\n')}`);
process.stdout.write(`${scope} licence policy passed for ${count} packages\n`);

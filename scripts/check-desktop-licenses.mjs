// Licence gate for the desktop shell's Rust crates (apps/desktop/src-tauri/Cargo.lock), the cargo counterpart of
// check-prod-licenses.mjs. Every crate needs a licence expression satisfied by `allowed` plus `desktopCrates.allowed`, or an
// exception listed in scripts/license-policy.json with a reason.
// Usage: node scripts/check-desktop-licenses.mjs [cargo-metadata.json]   (a saved `cargo metadata` output replaces running cargo, for tests)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const policy = JSON.parse(readFileSync(new URL('./license-policy.json', import.meta.url), 'utf8'));
const allowed = new Set([...policy.allowed, ...policy.desktopCrates.allowed]);
const exceptions = policy.desktopCrates.exceptions.map(entry => ({ ...entry, pattern: new RegExp(entry.package) }));

/** Cargo still accepts the old `A/B` form, which means `A OR B`. Parentheses only group here, as in check-prod-licenses.mjs. */
function licenceAllowed(expression) {
  const normalized = expression.replaceAll('/', ' OR ').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  return normalized.split(' OR ').some(alternative => alternative.split(' AND ').every(term => allowed.has(term.trim())));
}

const reportPath = process.argv[2];
const manifest = fileURLToPath(new URL('../apps/desktop/src-tauri/Cargo.toml', import.meta.url));
const metadata = JSON.parse(reportPath ? readFileSync(reportPath, 'utf8')
  : execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--manifest-path', manifest], { encoding: 'utf8', maxBuffer: 64 << 20 }));

const failures = [];
for (const crate of metadata.packages) {
  if (crate.source === null) continue; // the shell itself (MIT, this repository)
  const license = crate.license ?? '';
  if (license && licenceAllowed(license)) continue;
  if (exceptions.some(entry => entry.license === license && entry.pattern.test(crate.name))) continue;
  failures.push(`${crate.name} ${crate.version}: ${license || `no SPDX licence (${crate.license_file ?? 'no licence file'})`}`);
}
if (failures.length) {
  console.error(`Desktop crate licence policy failed for ${failures.length} crate(s):\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log(`Desktop crate licence policy passed for ${metadata.packages.length - 1} crates`);

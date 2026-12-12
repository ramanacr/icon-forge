import type { ExportProfileV1, IconV1, ProjectV1, SceneNodeV1, Severity } from '@iconforge/project-model';
import { RULES } from '@iconforge/rules';
import { projectDiagnostics, type FixableDiagnostic } from './session.js';

/**
 * Organization policy (ADR-032): one JSON file, kept by the team, that a CI job checks every icon project against. It adds
 * minimum rule severities and checks the rules cannot express (licences, metadata, naming, limits, required exports). It
 * changes nothing in the project; `iconforge policy check` only reports.
 */
export const POLICY_VERSION = '1' as const;
export const POLICY_FILE = 'iconforge-policy.json';
export const MAX_POLICY_BYTES = 256 * 1024;

type Active = 'info' | 'warning' | 'error';
type ExportTarget = ExportProfileV1['target'];

export interface IconPolicyV1 {
  policyVersion: '1';
  name?: string;
  /** Lowest severity that fails the check when the command line gives no --fail-on. Default error. */
  failOn?: Active;
  /** Minimum severity per design rule. A project or icon setting below it (including off) is raised for the check. */
  rules?: Record<string, Active>;
  licenses?: { allow?: string[]; requireForImports?: boolean };
  metadata?: { requireTags?: boolean; requireCategory?: boolean; requireLabel?: boolean };
  naming?: { maxLength?: number; forbiddenWords?: string[] };
  limits?: { maxIcons?: number; maxNodesPerIcon?: number };
  exports?: { requiredTargets?: ExportTarget[] };
  /** Icons traced from a bitmap: allowed (default), reported as warnings, or refused. */
  tracedIcons?: 'allow' | 'warn' | 'forbid';
}

export class PolicyError extends Error {
  readonly code = 'policy.invalid';
}

const ACTIVE: readonly Active[] = ['info', 'warning', 'error'];
const TARGETS: readonly ExportTarget[] = ['svg', 'sprite', 'png', 'ico', 'font', 'project'];
const RANK: Record<Severity, number> = { off: -1, info: 0, warning: 1, error: 2 };
const WORD = /^[a-z0-9]+$/;
const LICENSE = /^[A-Za-z0-9.+-]{1,64}$/;

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function object(value: unknown, path: string, keys: readonly string[]): Json {
  if (!isObject(value)) throw new PolicyError(`${path} must be an object`);
  const unknown = Object.keys(value).filter(key => !keys.includes(key));
  if (unknown.length) throw new PolicyError(`${path} has an unknown key: ${unknown[0]}`);
  return value;
}

function bool(value: unknown, path: string): boolean | undefined {
  if (value === undefined || typeof value === 'boolean') return value;
  throw new PolicyError(`${path} must be true or false`);
}

function count(value: unknown, path: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new PolicyError(`${path} must be a whole number from ${min} to ${max}`);
  }
  return value as number;
}

function choice<T extends string>(value: unknown, options: readonly T[], path: string): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && (options as readonly string[]).includes(value)) return value as T;
  throw new PolicyError(`${path} must be one of ${options.join(', ')}`);
}

function list<T extends string>(value: unknown, path: string, check: (item: string) => boolean, rule: string, max = 200): T[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > max) throw new PolicyError(`${path} must be a list of at most ${max} items`);
  for (const item of value) {
    if (typeof item !== 'string' || !check(item)) throw new PolicyError(`${path} items must be ${rule}`);
  }
  return [...new Set(value as T[])];
}

function compact<T extends Json>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}

/** Strict parse: unknown keys, unknown rule codes and out-of-range numbers are refused, so a typo never weakens a policy. */
export function parsePolicy(value: unknown): IconPolicyV1 {
  const root = object(value, 'policy', ['$schema', 'policyVersion', 'name', 'failOn', 'rules', 'licenses', 'metadata', 'naming', 'limits', 'exports', 'tracedIcons']);
  if (root['policyVersion'] !== POLICY_VERSION) throw new PolicyError(`policyVersion must be "${POLICY_VERSION}"`);
  const name = root['name'];
  if (name !== undefined && (typeof name !== 'string' || name.length > 120)) throw new PolicyError('name must be text of at most 120 characters');
  let rules: Record<string, Active> | undefined;
  if (root['rules'] !== undefined) {
    const codes = RULES.map(rule => rule.code);
    const raw = object(root['rules'], 'rules', codes);
    rules = Object.fromEntries(Object.entries(raw).map(([code, severity]) => [code, choice(severity, ACTIVE, `rules.${code}`)!]));
  }
  const licenses = root['licenses'] === undefined ? undefined : object(root['licenses'], 'licenses', ['allow', 'requireForImports']);
  const metadata = root['metadata'] === undefined ? undefined : object(root['metadata'], 'metadata', ['requireTags', 'requireCategory', 'requireLabel']);
  const naming = root['naming'] === undefined ? undefined : object(root['naming'], 'naming', ['maxLength', 'forbiddenWords']);
  const limits = root['limits'] === undefined ? undefined : object(root['limits'], 'limits', ['maxIcons', 'maxNodesPerIcon']);
  const exports = root['exports'] === undefined ? undefined : object(root['exports'], 'exports', ['requiredTargets']);
  return compact({
    policyVersion: POLICY_VERSION,
    name: name as string | undefined,
    failOn: choice(root['failOn'], ACTIVE, 'failOn'),
    rules,
    licenses: licenses && compact({ allow: list(licenses['allow'], 'licenses.allow', item => LICENSE.test(item), 'SPDX-style identifiers'),
      requireForImports: bool(licenses['requireForImports'], 'licenses.requireForImports') }),
    metadata: metadata && compact({ requireTags: bool(metadata['requireTags'], 'metadata.requireTags'),
      requireCategory: bool(metadata['requireCategory'], 'metadata.requireCategory'),
      requireLabel: bool(metadata['requireLabel'], 'metadata.requireLabel') }),
    naming: naming && compact({ maxLength: count(naming['maxLength'], 'naming.maxLength', 1, 200),
      forbiddenWords: list(naming['forbiddenWords'], 'naming.forbiddenWords', item => WORD.test(item) && item.length <= 40, 'lowercase words of letters and digits') }),
    limits: limits && compact({ maxIcons: count(limits['maxIcons'], 'limits.maxIcons', 1, 1_000_000),
      maxNodesPerIcon: count(limits['maxNodesPerIcon'], 'limits.maxNodesPerIcon', 1, 100_000) }),
    exports: exports && compact({ requiredTargets: list<ExportTarget>(exports['requiredTargets'], 'exports.requiredTargets',
      item => (TARGETS as readonly string[]).includes(item), `one of ${TARGETS.join(', ')}`) }),
    tracedIcons: choice(root['tracedIcons'], ['allow', 'warn', 'forbid'] as const, 'tracedIcons'),
  }) as unknown as IconPolicyV1;
}

export interface PolicyResult {
  /** Rule diagnostics (with the policy's minimum severities applied) followed by policy findings, in icon order. */
  diagnostics: FixableDiagnostic[];
  /** The policy's own failOn, or error. */
  failOn: Active;
}

function finding(code: string, severity: Active, message: string, remediation: string, iconId?: string): FixableDiagnostic {
  return { code, severity, message, remediation, ...(iconId === undefined ? {} : { location: { iconId } }), fixable: false };
}

function nodeCount(nodes: readonly SceneNodeV1[]): number {
  return nodes.reduce((total, node) => total + 1 + (node.type === 'group' ? nodeCount(node.children) : 0), 0);
}

/** The project with every rule severity below the policy minimum raised to it, and the findings that say where. */
function applyRuleFloors(project: ProjectV1, floors: Record<string, Active>): { project: ProjectV1; lowered: FixableDiagnostic[] } {
  const lowered: FixableDiagnostic[] = [];
  const severities = { ...project.designSystem.severities };
  for (const rule of RULES) {
    const floor = floors[rule.code];
    if (floor === undefined) continue;
    const current = severities[rule.code] ?? rule.defaultSeverity;
    if (RANK[current] < RANK[floor]) {
      severities[rule.code] = floor;
      if (project.designSystem.severities[rule.code] !== undefined) {
        lowered.push(finding('policy.rule-lowered', 'info', `The set turns ${rule.code} down to ${current}; the policy needs at least ${floor}.`,
          `Set ${rule.code} to ${floor} or higher in the set's rules.`));
      }
    }
  }
  const icons = project.icons.map(icon => {
    const overrides = icon.ruleOverrides;
    if (!overrides) return icon;
    let changed = false;
    const next = { ...overrides };
    for (const [code, floor] of Object.entries(floors)) {
      const current = overrides[code];
      if (current !== undefined && RANK[current] < RANK[floor]) {
        next[code] = floor;
        changed = true;
        lowered.push(finding('policy.rule-lowered', 'info', `This icon turns ${code} down to ${current}; the policy needs at least ${floor}.`,
          `Remove the override or set it to ${floor} or higher.`, icon.id));
      }
    }
    return changed ? { ...icon, ruleOverrides: next } : icon;
  });
  return { project: { ...project, designSystem: { ...project.designSystem, severities }, icons }, lowered };
}

function iconFindings(project: ProjectV1, icon: IconV1, policy: IconPolicyV1): FixableDiagnostic[] {
  const out: FixableDiagnostic[] = [];
  const records = new Map(project.provenance.map(record => [record.id, record]));
  const allow = policy.licenses?.allow;
  for (const id of icon.provenanceIds) {
    const record = records.get(id);
    if (!record) continue;
    if (record.license !== undefined && allow && !allow.includes(record.license)) {
      out.push(finding('policy.license.not-allowed', 'error', `Licence ${record.license} is not on the policy's allowed list.`,
        'Replace the icon with one under an allowed licence, or ask the policy owner to allow this one.', icon.id));
    }
    const imported = record.source !== undefined || record.originalSha256 !== undefined;
    if (policy.licenses?.requireForImports && imported && record.license === undefined) {
      out.push(finding('policy.license.missing', 'error', 'This imported icon has no licence recorded.',
        'Record the licence in the icon\'s source details.', icon.id));
    }
    if (record.tracedFrom !== undefined && policy.tracedIcons !== undefined && policy.tracedIcons !== 'allow') {
      out.push(finding('policy.traced-icon', policy.tracedIcons === 'forbid' ? 'error' : 'warning', 'This icon was traced from a bitmap.',
        'Redraw it as vector paths, or ask the policy owner to allow traced icons.', icon.id));
    }
  }
  if (policy.metadata?.requireTags && icon.tags.length === 0) {
    out.push(finding('policy.metadata.tags', 'error', 'This icon has no tags.', 'Add at least one search tag.', icon.id));
  }
  if (policy.metadata?.requireCategory && !icon.category) {
    out.push(finding('policy.metadata.category', 'error', 'This icon has no category.', 'Pick a category for it.', icon.id));
  }
  if (policy.metadata?.requireLabel && icon.accessibility.kind !== 'decorative' && !icon.accessibility.label) {
    out.push(finding('policy.metadata.label', 'error', 'This icon has no accessible label of its own.',
      'Write a label that says what the icon means, or mark it decorative.', icon.id));
  }
  const maxLength = policy.naming?.maxLength;
  if (maxLength !== undefined && icon.name.length > maxLength) {
    out.push(finding('policy.naming.length', 'error', `The name is ${icon.name.length} characters; the policy allows ${maxLength}.`,
      'Shorten the name; keep the old one as an alias if code uses it.', icon.id));
  }
  const forbidden = policy.naming?.forbiddenWords?.find(word => icon.name.split('-').includes(word));
  if (forbidden !== undefined) {
    out.push(finding('policy.naming.forbidden-word', 'error', `The name uses the word "${forbidden}", which the policy does not allow.`,
      'Rename the icon.', icon.id));
  }
  const maxNodes = policy.limits?.maxNodesPerIcon;
  const nodes = nodeCount(icon.nodes);
  if (maxNodes !== undefined && nodes > maxNodes) {
    out.push(finding('policy.limits.nodes', 'error', `The icon has ${nodes} layers; the policy allows ${maxNodes}.`,
      'Combine or remove layers.', icon.id));
  }
  return out;
}

/** Check a project against a parsed policy. Pure: the project is not changed. */
export function checkPolicy(project: ProjectV1, policy: IconPolicyV1): PolicyResult {
  const { project: raised, lowered } = applyRuleFloors(project, policy.rules ?? {});
  const projectWide: FixableDiagnostic[] = [...lowered.filter(item => item.location === undefined)];
  const maxIcons = policy.limits?.maxIcons;
  if (maxIcons !== undefined && project.icons.length > maxIcons) {
    projectWide.push(finding('policy.limits.icons', 'error', `The set has ${project.icons.length} icons; the policy allows ${maxIcons}.`,
      'Split the set or remove icons.'));
  }
  for (const target of policy.exports?.requiredTargets ?? []) {
    if (!project.exportProfiles.some(profile => profile.target === target)) {
      projectWide.push(finding('policy.exports.missing-target', 'error', `The set has no ${target} export.`, `Add an export profile for ${target}.`));
    }
  }
  const rules = projectDiagnostics(raised);
  const perIcon = project.icons.flatMap(icon => [
    ...lowered.filter(item => item.location?.iconId === icon.id),
    ...rules.filter(item => item.location?.iconId === icon.id),
    ...iconFindings(project, icon, policy),
  ]);
  const placed = new Set(perIcon);
  return { diagnostics: [...projectWide, ...rules.filter(item => !placed.has(item)), ...perIcon], failOn: policy.failOn ?? 'error' };
}

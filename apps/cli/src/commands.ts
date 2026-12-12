import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AutomationSession, MAX_POLICY_BYTES, MAX_REVIEW_BYTES, POLICY_FILE, PolicyError, RELEASE_CHANGELOG_FILE, RELEASE_INDEX_FILE, ReleaseError,
  ReviewError, addComment, changelogEntry, checkPolicy, checkVersion, diffRelease, emptyReview, importSarif, nextVersion, parsePolicy,
  parseReleaseIndex, parseReview, projectDiagnostics, recordDecision, releaseIndex, resolveThread, reviewStatus, toSarif, type ReviewFileV1,
  type FixableDiagnostic, type MutationOutcome, type TraceImageOptions, type ReleaseIndexV1 } from '@iconforge/automation';
import { runQuery, type QueryV1 } from '@iconforge/application/queries';
import { QUERY_TYPES } from '@iconforge/application/queries';
import '@iconforge/application/command-schemas';
import { encodeProjectArchive, openProjectArchive } from '@iconforge/persistence';
import { canonicalJson, type ProjectV1 } from '@iconforge/project-model';
import { parseArgs, type CommandSpec, type ParsedArgs } from './args.js';
import { buildFiles, buildFrameworkFiles, buildProfile } from './build.js';
import { CliError, type ExitCode } from './errors.js';
import { exists, sha256Hex, writeDirectoryAtomic, writeFileAtomic } from './fs-util.js';
import { createHost } from './host.js';
import { handleProposals, loadPlugin, runLoadedPlugin } from './plugin.js';
import { ProjectFile } from './project-file.js';
import { sync } from './sync.js';
import { CLI_VERSION } from './version.js';

export interface CommandResult { exitCode: 0 | 1; data: Record<string, unknown>; text?: string; json?: true }
type Handler = (args: ParsedArgs) => Promise<CommandResult>;

const SEVERITY_RANK = { info: 0, warning: 1, error: 2 } as const;
const MAX_COMMAND_BYTES = 1024 * 1024;

const FORMAT = ['text', 'json', 'sarif'] as const;
type Format = typeof FORMAT[number];

function flag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  return typeof value === 'string' ? value : undefined;
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], fallback: T, name: string): T {
  if (value === undefined) return fallback;
  if (!(allowed as readonly string[]).includes(value)) throw new CliError('cli.argument.invalid', 2, `--${name} must be one of ${allowed.join(', ')}`);
  return value as T;
}

function parseJson(text: string, what: string): unknown {
  try { return JSON.parse(text); }
  catch { throw new CliError('cli.json.invalid', 2, `${what} is not valid JSON`); }
}

async function openSession(file: ProjectFile, readOnly = false): Promise<AutomationSession> {
  const dryRuns = await file.loadDryRuns();
  return new AutomationSession(file.project, file.attachments, createHost(file, 'cli'), { readOnly, dryRuns });
}

function describe(outcome: MutationOutcome): string {
  const { added, updated, removed } = outcome.patchSummary;
  if (outcome.status === 'dry-run') {
    return `dry run ok at revision ${outcome.revision} (${added} added, ${updated} updated, ${removed} removed); confirm with --confirm ${outcome.commandId}`;
  }
  return `applied, revision ${outcome.revision} (${added} added, ${updated} updated, ${removed} removed)`;
}

/** Persist the unexpired dry-run records after a command: a dry run adds its token, an applied command invalidates all. */
async function syncDryRuns(file: ProjectFile, session: AutomationSession): Promise<void> {
  await file.saveDryRuns(session.exportDryRuns().filter(record => record.revision === session.revision));
}

function failOn(args: ParsedArgs): keyof typeof SEVERITY_RANK {
  return oneOf(flag(args, 'fail-on'), ['info', 'warning', 'error'] as const, 'error', 'fail-on');
}

function diagnosticText(project: ProjectV1, diagnostics: readonly FixableDiagnostic[]): string {
  const names = new Map(project.icons.map(icon => [icon.id, icon.name]));
  return diagnostics.map(diagnostic => `${diagnostic.severity} ${diagnostic.code} ${names.get(diagnostic.location?.iconId ?? '') ?? ''}${
    diagnostic.location?.nodeId ? `/${diagnostic.location.nodeId}` : ''}: ${diagnostic.message}${diagnostic.fixable ? ' [fixable]' : ''}`).join('\n');
}

const validate: Handler = async args => {
  const file = await new ProjectFile(args.positionals[0]!).load();
  const format: Format = args.flags.json === true ? 'json' : oneOf(flag(args, 'format'), FORMAT, 'text', 'format');
  const threshold = SEVERITY_RANK[failOn(args)];
  const diagnostics = projectDiagnostics(file.project);
  const failing = diagnostics.filter(diagnostic => SEVERITY_RANK[diagnostic.severity] >= threshold).length;
  const exitCode = failing > 0 ? 1 : 0;
  if (format === 'sarif') {
    const sarif = toSarif(file.project, diagnostics, { artifactUri: args.positionals[0]!.replace(/\\/g, '/'), toolVersion: CLI_VERSION });
    return { exitCode, data: { sarif }, text: JSON.stringify(sarif, null, 2) };
  }
  const counts = { error: 0, warning: 0, info: 0 };
  for (const diagnostic of diagnostics) counts[diagnostic.severity]++;
  return { exitCode, ...(format === 'json' ? { json: true as const } : {}), data: { ok: exitCode === 0, revision: file.project.revision, counts, failing, diagnostics },
    text: diagnostics.length ? `${diagnosticText(file.project, diagnostics)}\n${counts.error} errors, ${counts.warning} warnings, ${counts.info} info` : 'no diagnostics' };
};

const REVIEW_ACTIONS = ['status', 'list', 'comment', 'resolve', 'approve', 'request-changes'] as const;

/** The review sidecar next to a project: an absent file is an empty review; a bad one is invalid input (exit 2). */
async function loadReview(path: string, project: ProjectV1): Promise<{ review: ReviewFileV1; sha256: string | null }> {
  let bytes: Buffer;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_REVIEW_BYTES) throw new CliError('review.invalid', 2, `${path} is not a review file of at most ${MAX_REVIEW_BYTES / 1024 / 1024} MiB`);
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { review: emptyReview(project), sha256: null };
    throw error;
  }
  let json: unknown;
  try { json = JSON.parse(bytes.toString('utf8')); } catch { throw new CliError('review.invalid', 2, `${path} is not valid JSON`); }
  return { review: parseReview(json, project), sha256: sha256Hex(bytes) };
}

function reviewIcon(project: ProjectV1, ref: string): string {
  const icon = project.icons.find(item => item.id === ref || item.name === ref);
  if (!icon) throw new CliError('review.icon.unknown', 2, `No icon named or with id ${ref}`);
  return icon.id;
}

const review: Handler = async args => {
  const action = oneOf(args.positionals[0], REVIEW_ACTIONS, 'status', 'action');
  const projectPath = args.positionals[1]!;
  const file = await new ProjectFile(projectPath).load();
  const project = file.project;
  const sidecar = `${resolve(projectPath)}.review.json`;
  const projectSha256 = sha256Hex(new TextEncoder().encode(canonicalJson(project)));
  const names = new Map(project.icons.map(icon => [icon.id, icon.name]));
  try {
    const loaded = await loadReview(sidecar, project);
    if (action === 'status' || action === 'list') {
      const status = reviewStatus(loaded.review, projectSha256);
      const required = args.flags['require-approval'] === true;
      const exitCode = required && !status.approved ? 1 : 0;
      const threads = action === 'list' ? loaded.review.threads : undefined;
      const lines = action === 'list' ? loaded.review.threads.map(thread => `${thread.status === 'open' ? 'open    ' : 'resolved'} ${thread.id} ${
        thread.iconId ? names.get(thread.iconId) ?? '(removed icon)' : '(whole set)'}: ${thread.comments.map(comment => `${comment.author}: ${comment.text}`).join(' | ')}`) : [];
      const summary = `${status.approved ? 'approved' : 'not approved'} at revision ${project.revision}: ${status.openThreads} open threads, ${status.resolvedThreads} resolved, ${
        status.current.filter(item => item.decision === 'approved').length} current approvals, ${status.current.filter(item => item.decision === 'changes-requested').length} change requests, ${status.stale} reviewers on an older version`;
      return { exitCode, data: { ok: exitCode === 0, revision: project.revision, projectSha256, ...status, ...(threads ? { threads } : {}) },
        text: [...lines, summary].join('\n') };
    }
    const author = flag(args, 'author');
    if (author === undefined) throw new CliError('cli.argument.required', 2, 'Missing --author');
    const context = { author, at: new Date().toISOString(), newId: randomUUID };
    let next: ReviewFileV1;
    let message: string;
    if (action === 'comment') {
      const text = flag(args, 'text');
      if (text === undefined) throw new CliError('cli.argument.required', 2, 'Missing --text');
      const icon = flag(args, 'icon');
      const threadId = flag(args, 'thread');
      const result = addComment(loaded.review, project, { text, ...(icon === undefined ? {} : { iconId: reviewIcon(project, icon) }),
        ...(threadId === undefined ? {} : { threadId }) }, context);
      next = result.review;
      message = `${threadId === undefined ? 'started thread' : 'replied in thread'} ${result.thread.id}`;
    } else if (action === 'resolve') {
      const threadId = flag(args, 'thread');
      if (threadId === undefined) throw new CliError('cli.argument.required', 2, 'Missing --thread');
      next = resolveThread(loaded.review, threadId, context);
      message = `resolved thread ${threadId}`;
    } else {
      const note = flag(args, 'note');
      next = recordDecision(loaded.review, project, projectSha256, { decision: action === 'approve' ? 'approved' : 'changes-requested',
        ...(note === undefined ? {} : { note }) }, context);
      message = `${action === 'approve' ? 'approved' : 'requested changes on'} revision ${project.revision}`;
    }
    await writeFileAtomic(sidecar, new TextEncoder().encode(`${JSON.stringify(next, null, 2)}\n`), loaded.sha256);
    return { exitCode: 0, data: { ok: true, file: sidecar, revision: project.revision, status: reviewStatus(next, projectSha256) }, text: message };
  } catch (error) {
    if (error instanceof ReviewError) throw new CliError(error.code, 2, error.message);
    throw error;
  }
};

const MAX_RELEASE_INDEX_BYTES = 16 * 1024 * 1024;

/** The previous bundle's index and changelog, from the folder given with --since. */
async function previousRelease(dir: string, project: ProjectV1): Promise<{ index: ReleaseIndexV1; changelog: string }> {
  const indexPath = resolve(dir, RELEASE_INDEX_FILE);
  let text: string;
  try {
    if ((await stat(indexPath)).size > MAX_RELEASE_INDEX_BYTES) throw new CliError('release.previous.invalid', 2, `${indexPath} is too large`);
    text = await readFile(indexPath, 'utf8');
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('release.previous.not-found', 2, `No ${RELEASE_INDEX_FILE} in ${dir}`);
  }
  let json: unknown;
  try { json = JSON.parse(text); } catch { throw new CliError('release.previous.invalid', 2, `${indexPath} is not valid JSON`); }
  const index = parseReleaseIndex(json);
  if (index.projectId !== project.id) throw new CliError('release.previous.other-project', 2, 'The previous release was made from another project');
  let changelog = '';
  try { changelog = await readFile(resolve(dir, RELEASE_CHANGELOG_FILE), 'utf8'); } catch { changelog = ''; }
  return { index, changelog };
}

const release: Handler = async args => {
  const action = oneOf(args.positionals[0], ['plan', 'build'] as const, 'plan', 'action');
  const projectPath = args.positionals[1]!;
  const project = (await new ProjectFile(projectPath).load()).project;
  const projectSha256 = sha256Hex(new TextEncoder().encode(canonicalJson(project)));
  const hash = (text: string) => sha256Hex(new TextEncoder().encode(text));
  const requested = flag(args, 'profile')?.split(',').map(item => item.trim()).filter(Boolean);
  const profiles = requested ?? project.exportProfiles.filter(profile => profile.target !== 'project').map(profile => profile.name);
  const unknown = profiles.filter(name => !project.exportProfiles.some(profile => profile.name === name));
  if (unknown.length) throw new CliError('cli.argument.invalid', 2, `No export profile named ${unknown[0]}`);
  if (!profiles.length) throw new CliError('release.no-profiles', 2, 'The project has no export profile to build');
  try {
    const since = flag(args, 'since');
    const previous = since === undefined ? null : await previousRelease(since, project);
    const draft = releaseIndex(project, previous?.index.version ?? '0.0.0', projectSha256, profiles, hash);
    const diff = diffRelease(previous?.index ?? null, draft);
    const suggested = nextVersion(previous?.index.version ?? null, diff.bump === 'none' && previous ? 'patch' : diff.bump);
    const version = flag(args, 'version') ?? suggested;
    checkVersion(previous?.index ?? null, version, diff);
    const summary = `${previous ? `since ${previous.index.version}` : 'first release'}: ${diff.added.length} added, ${diff.removed.length} removed, ${
      diff.renamed.length} renamed, ${diff.changed.length} changed; ${previous ? `${diff.bump} change, ` : ''}version ${version}`;
    if (action === 'plan') {
      return { exitCode: 0, data: { ok: true, previous: previous?.index.version ?? null, suggested, version, profiles, ...diff }, text: summary };
    }
    const out = flag(args, 'out');
    if (!out) throw new CliError('cli.argument.required', 2, 'Missing --out');
    const index = { ...draft, version };
    const files: Record<string, Uint8Array> = {};
    for (const name of profiles) {
      for (const [path, bytes] of Object.entries(buildFiles(await buildProfile(project, name)))) files[`${name}/${path}`] = bytes;
    }
    const date = (flag(args, 'date') ?? new Date().toISOString()).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new CliError('cli.argument.invalid', 2, '--date must be YYYY-MM-DD');
    const entry = changelogEntry(version, date, diff, previous === null);
    const rest = previous?.changelog.replace(/^# Changelog\n+/, '') ?? '';
    files[RELEASE_CHANGELOG_FILE] = new TextEncoder().encode(`# Changelog\n\n${entry}${rest ? `\n${rest}` : ''}`);
    files[RELEASE_INDEX_FILE] = new TextEncoder().encode(`${JSON.stringify(index, null, 2)}\n`);
    await writeDirectoryAtomic(resolve(out), files);
    return { exitCode: 0, data: { ok: true, out: resolve(out), version, previous: previous?.index.version ?? null, profiles, files: Object.keys(files).length, ...diff },
      text: `${summary}\nwrote ${Object.keys(files).length} files to ${resolve(out)} (nothing was published)` };
  } catch (error) {
    if (error instanceof ReleaseError) throw new CliError(error.code, 2, error.message);
    throw error;
  }
};

/** Read and parse a policy file: a missing or unreadable file, bad JSON or an invalid policy is invalid input (exit 2). */
async function loadPolicy(path: string) {
  let bytes: Buffer;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new CliError('policy.invalid', 2, `Not a file: ${path}`);
    if (info.size > MAX_POLICY_BYTES) throw new CliError('policy.invalid', 2, `Policy file is larger than ${MAX_POLICY_BYTES / 1024} KiB`);
    bytes = await readFile(path);
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('policy.not-found', 2, `Cannot read policy file ${path}`);
  }
  let json: unknown;
  try { json = JSON.parse(bytes.toString('utf8')); } catch { throw new CliError('policy.invalid', 2, `Policy file ${path} is not valid JSON`); }
  try { return parsePolicy(json); } catch (error) {
    if (error instanceof PolicyError) throw new CliError('policy.invalid', 2, `Policy file ${path}: ${error.message}`);
    throw error;
  }
}

const policy: Handler = async args => {
  const action = args.positionals[0]!;
  if (action !== 'check') throw new CliError('cli.argument.invalid', 2, `Unknown policy action ${action}; use check`);
  const projectPath = args.positionals[1]!;
  const policyPath = flag(args, 'policy') ?? POLICY_FILE;
  const parsed = await loadPolicy(policyPath);
  const file = await new ProjectFile(projectPath).load();
  const format: Format = args.flags.json === true ? 'json' : oneOf(flag(args, 'format'), FORMAT, 'text', 'format');
  const result = checkPolicy(file.project, parsed);
  const level = flag(args, 'fail-on') === undefined ? result.failOn : failOn(args);
  const failing = result.diagnostics.filter(diagnostic => SEVERITY_RANK[diagnostic.severity] >= SEVERITY_RANK[level]).length;
  const exitCode = failing > 0 ? 1 : 0;
  if (format === 'sarif') {
    const sarif = toSarif(file.project, result.diagnostics, { artifactUri: projectPath.replace(/\\/g, '/'), toolVersion: CLI_VERSION });
    return { exitCode, data: { sarif }, text: JSON.stringify(sarif, null, 2) };
  }
  const counts = { error: 0, warning: 0, info: 0 };
  for (const diagnostic of result.diagnostics) counts[diagnostic.severity]++;
  const name = parsed.name ?? policyPath;
  return { exitCode, ...(format === 'json' ? { json: true as const } : {}),
    data: { ok: exitCode === 0, policy: name, failOn: level, revision: file.project.revision, counts, failing, diagnostics: result.diagnostics },
    text: `${result.diagnostics.length ? `${diagnosticText(file.project, result.diagnostics)}\n` : ''}policy ${name}: ${exitCode === 0 ? 'passed' : 'failed'} (${counts.error} errors, ${counts.warning} warnings, ${counts.info} info; fails on ${level})` };
};

const frameworkFlags = { framework: 'string', 'package-name': 'string', 'package-version': 'string', 'element-prefix': 'string' } as const;

const compile: Handler = async args => {
  const profile = flag(args, 'profile');
  const out = flag(args, 'out');
  if (!profile) throw new CliError('cli.argument.required', 2, 'Missing --profile');
  if (!out) throw new CliError('cli.argument.required', 2, 'Missing --out');
  const framework = flag(args, 'framework');
  const packageFlags = { packageName: flag(args, 'package-name'), version: flag(args, 'package-version'), elementPrefix: flag(args, 'element-prefix') };
  if (framework === undefined && Object.values(packageFlags).some(value => value !== undefined)) {
    throw new CliError('cli.argument.invalid', 2, '--package-name, --package-version and --element-prefix need --framework');
  }
  const file = await new ProjectFile(args.positionals[0]!).load();
  const files = buildFiles(framework === undefined
    ? await buildProfile(file.project, profile)
    : buildFrameworkFiles(file.project, profile, { frameworks: framework, ...packageFlags }));
  const dir = resolve(out);
  if (args.flags.check === true) {
    for (const [path, bytes] of Object.entries(files)) {
      try {
        if (!Buffer.from(await readFile(resolve(dir, path))).equals(Buffer.from(bytes))) throw new CliError('cli.output.mismatch', 1, `Output differs: ${path}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new CliError('cli.output.mismatch', 1, `Output missing: ${path}`);
        throw error;
      }
    }
    return { exitCode: 0, data: { ok: true, check: true, files: Object.keys(files).sort() } };
  }
  await writeDirectoryAtomic(dir, files);
  const manifest = files['manifest.json']!;
  return { exitCode: 0, data: { ok: true, out: dir, files: Object.keys(files).sort(), manifestSha256: sha256Hex(manifest) } };
};

const exec: Handler = async args => {
  const commandPath = flag(args, 'command');
  if (!commandPath) throw new CliError('cli.argument.required', 2, 'Missing --command');
  if ((await stat(commandPath)).size > MAX_COMMAND_BYTES) throw new CliError('cli.command.size-limit');
  const parsed = parseJson(await readFile(commandPath, 'utf8'), 'The command file');
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CliError('cli.command.invalid', 2, 'The command file must hold one command envelope object');
  const file = await new ProjectFile(args.positionals[0]!).load();
  const session = await openSession(file);
  const envelope: Record<string, unknown> = { ...parsed };
  if (args.flags['dry-run'] === true) envelope.dryRun = true;
  const confirm = flag(args, 'confirm');
  if (confirm !== undefined) {
    if (envelope.dryRun === true) throw new CliError('cli.argument.invalid', 2, '--confirm cannot be combined with --dry-run');
    envelope.confirmsDryRun = confirm;
    envelope.expectedRevision ??= session.revision;
  }
  const outcome = await session.dispatchEnvelope(envelope);
  await syncDryRuns(file, session);
  return { exitCode: 0, data: { ok: true, command: outcome }, text: describe(outcome) };
};

const QUERY_SET = new Set<string>(QUERY_TYPES);

const query: Handler = async args => {
  const type = args.positionals[1]!;
  if (!QUERY_SET.has(type)) throw new CliError('cli.query.unknown', 2, `Unknown query "${type}"; one of ${QUERY_TYPES.join(', ')}`);
  const paramsText = flag(args, 'params');
  const params = paramsText === undefined ? undefined : parseJson(paramsText, '--params');
  const file = await new ProjectFile(args.positionals[0]!).load();
  const result = runQuery(file.project, { type, ...(params === undefined ? {} : { params }) } as QueryV1) as unknown;
  const data = type === 'compile.run' ? (({ files: _files, ...rest }) => rest)(result as { files: unknown }) : result;
  return { exitCode: 0, data: { ok: true, query: type, result: data }, text: JSON.stringify(data, null, 2) };
};

const inspect: Handler = async args => {
  const file = await new ProjectFile(args.positionals[0]!).load();
  const { project } = file;
  const summary = runQuery(project, { type: 'project.summary' });
  const icons = runQuery(project, { type: 'icon.list' });
  const profiles = project.exportProfiles.map(profile => ({ name: profile.name, target: profile.target }));
  return { exitCode: 0, data: { ok: true, summary, icons, profiles },
    text: [`${summary.name} (revision ${summary.revision}, ${summary.grid.width}x${summary.grid.height}, ${summary.style})`,
      ...icons.map(icon => `  ${icon.name}  ${icon.nodeCount} nodes${icon.variantCount ? `, ${icon.variantCount} variants` : ''}${icon.tags.length ? `  [${icon.tags.join(', ')}]` : ''}`),
      ...profiles.map(profile => `  profile ${profile.name} -> ${profile.target}`)].join('\n') };
};

/**
 * ADR-028: by default gradients become a flat colour and render-neutral attributes are dropped; the import succeeds
 * (exit 0) and every conversion is reported in the text, JSON and SARIF output. `--strict` rejects them instead.
 */
const importSvg: Handler = async args => {
  const svg = flag(args, 'svg');
  if (!svg) throw new CliError('cli.argument.required', 2, 'Missing --svg');
  const format: Format = args.flags.json === true ? 'json' : oneOf(flag(args, 'format'), FORMAT, 'text', 'format');
  const file = await new ProjectFile(args.positionals[0]!).load();
  const session = await openSession(file);
  const input: Record<string, unknown> = { svg: await readSvgText(svg) };
  for (const name of ['name', 'license', 'source', 'author', 'attribution'] as const) {
    const value = flag(args, name);
    if (value !== undefined) input[name] = value;
  }
  if (input.name === undefined) input.name = svg.split(/[\\/]/).pop();
  if (args.flags['dry-run'] === true) input.dryRun = true;
  if (args.flags.strict === true) input.strict = true;
  const outcome = await session.callTool('import_svg', input);
  const result = await finishTool(file, session, outcome);
  const command = result.data.command as MutationOutcome;
  if (format === 'sarif') {
    const sarif = importSarif(command.conversions ?? [], { artifactUri: svg.replace(/\\/g, '/'), toolVersion: CLI_VERSION });
    return { exitCode: 0, data: { sarif }, text: JSON.stringify(sarif, null, 2) };
  }
  const notes = command.diagnostics.map(diagnostic => `${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`);
  return { ...result, ...(format === 'json' ? { json: true as const } : {}), text: [result.text, ...notes].join('\n') };
};

/**
 * ADR-030: trace a PNG, JPEG or WebP (found by its first bytes) into a single-colour icon, or (T3) a multi-colour icon with one layer per colour. With a project the result is imported through the same hardened importer and
 * command as `import` (so it is journalled, undoable and carries provenance: file name, size, SHA-256, tracer version and options;
 * the image itself is not stored). `--out` also writes the traced SVG; without a project it only writes the SVG.
 */
const trace: Handler = async args => {
  const image = flag(args, 'image');
  if (!image) throw new CliError('cli.argument.required', 2, 'Missing --image');
  const options = traceOptions(args);
  const out = flag(args, 'out');
  if (args.positionals.length === 0) {
    if (!out) throw new CliError('cli.argument.required', 2, 'Give a <project> to import into, or --out <file.svg> to write the traced SVG');
    const traced = await (await import('./trace.js')).traceFile(image, options);
    await writeFileAtomic(resolve(out), traced.svg);
    const stats = traced.job.stats;
    const palette = traced.job.palette;
    return { exitCode: 0, data: { ok: true, out, nodes: stats.nodeCount, paths: stats.pathCount, bytes: traced.svg.length, ...(palette.length > 0 ? { palette } : {}), tracedFrom: traced.tracedFrom },
      text: `wrote ${out} (${stats.nodeCount} nodes, ${traced.svg.length} bytes${palette.length > 0 ? `, ${palette.length} colours ${palette.join(' ')}` : ''})` };
  }
  const file = await new ProjectFile(args.positionals[0]!).load();
  const session = await openSession(file);
  const input: Record<string, unknown> = { path: image, ...options };
  for (const name of ['name', 'license', 'source', 'author', 'attribution'] as const) {
    const value = flag(args, name);
    if (value !== undefined) input[name] = value;
  }
  if (args.flags['dry-run'] === true) input.dryRun = true;
  const outcome = await session.callTool('trace_image', input);
  const result = await finishTool(file, session, outcome);
  if (out) await writeFileAtomic(resolve(out), (await (await import('./trace.js')).traceFile(image, options)).svg);
  const command = result.data.command as MutationOutcome;
  const notes = command.diagnostics.map(diagnostic => `${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`);
  return { ...result, ...(args.flags.json === true ? { json: true as const } : {}), text: [result.text, ...notes].join('\n') };
};

function traceOptions(args: ParsedArgs): TraceImageOptions {
  const number = (name: string, min: number, max: number, integer = false): number | undefined => {
    const text = flag(args, name);
    if (text === undefined) return undefined;
    const value = Number(text);
    if (!text.trim() || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new CliError('cli.argument.invalid', 2, `--${name} must be ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}`);
    }
    return value;
  };
  const threshold = flag(args, 'threshold');
  const grid = flag(args, 'grid');
  if (grid !== undefined && !['16', '24', '32'].includes(grid)) throw new CliError('cli.argument.invalid', 2, '--grid must be 16, 24 or 32');
  const options: TraceImageOptions = {};
  if (threshold !== undefined) options.threshold = threshold === 'otsu' ? 'otsu' : (number('threshold', 0, 255, true) as number);
  if (args.flags.invert === true) options.invert = true;
  const smoothness = number('smoothness', 0, 2); if (smoothness !== undefined) options.smoothness = smoothness;
  const specks = number('remove-specks', 0, 10000); if (specks !== undefined) options.removeSpecks = specks;
  const simplify = number('simplify', 0, 10); if (simplify !== undefined) options.simplify = simplify;
  if (args.flags['no-smooth-upscale'] === true) options.smoothUpscale = false;
  if (grid !== undefined) options.grid = Number(grid) as 16 | 24 | 32;
  const colors = flag(args, 'colors');
  if (colors !== undefined) {
    if (colors !== 'auto' && !/^[2-8]$/.test(colors)) throw new CliError('cli.argument.invalid', 2, '--colors must be auto or a whole number from 2 to 8');
    options.colors = colors === 'auto' ? 'auto' : Number(colors);
  }
  const layering = flag(args, 'layering');
  if (layering !== undefined) {
    if (layering !== 'stacked' && layering !== 'cutout') throw new CliError('cli.argument.invalid', 2, '--layering must be stacked or cutout');
    options.layering = layering;
  }
  if (args.flags['keep-background'] === true) options.keepBackground = true;
  return options;
}

async function readSvgText(path: string): Promise<string> {
  if ((await stat(path)).size > 2 * 1024 * 1024) throw new CliError('import.source-limit', 2, 'SVG exceeds 2 MB');
  return readFile(path, 'utf8');
}

async function finishTool(file: ProjectFile, session: AutomationSession, outcome: { isError: boolean; data: unknown }): Promise<CommandResult> {
  if (outcome.isError) {
    const { code, message } = (outcome.data as { error: { code: string; message: string } }).error;
    throw new CliError(code, 2, message);
  }
  await syncDryRuns(file, session);
  const command = outcome.data as MutationOutcome;
  return { exitCode: 0, data: { ok: true, command }, text: describe(command) };
}

const STYLE_OPS = { stroke: 'setStrokePolicy', corner: 'setCornerPolicy', paint: 'setPaintPolicy' } as const;

const makeConsistent: Handler = async args => {
  const file = await new ProjectFile(args.positionals[0]!).load();
  const session = await openSession(file);
  const names = (flag(args, 'ops') ?? 'stroke,corner,paint').split(',');
  const changes = names.map(name => {
    const op = (STYLE_OPS as Record<string, string | undefined>)[name];
    if (!op) throw new CliError('cli.argument.invalid', 2, '--ops takes stroke, corner and paint');
    return op;
  });
  const requested = flag(args, 'icons');
  const iconIds = requested === undefined ? file.project.icons.map(icon => icon.id) : requested.split(',');
  if (iconIds.length === 0) throw new CliError('cli.project.no-icons', 2, 'The project has no icons');
  const input: Record<string, unknown> = { iconIds, changes };
  if (args.flags['dry-run'] === true) input.dryRun = true;
  const confirm = flag(args, 'confirm');
  if (confirm !== undefined) input.confirmsDryRun = confirm;
  return finishTool(file, session, await session.callTool('apply_set_style', input));
};

const fix: Handler = async args => {
  const file = await new ProjectFile(args.positionals[0]!).load();
  const session = await openSession(file);
  const dryRun = args.flags['dry-run'] === true;
  const onlyIcon = flag(args, 'icon');
  const key = (d: FixableDiagnostic): string => [d.code, d.location?.iconId, d.location?.nodeId, d.location?.segmentIndex].join('|');
  const fixed: { code: string; iconId: string; nodeId?: string; status: string }[] = [];
  const attempted = new Set<string>();
  const next = (): FixableDiagnostic | undefined => projectDiagnostics(session.project, onlyIcon ? [onlyIcon] : undefined)
    .find(diagnostic => diagnostic.fixable && !attempted.has(key(diagnostic)));
  // Each fix is revalidated against the current revision, so fixes are applied one by one with fresh diagnostics.
  for (let diagnostic = next(); diagnostic && attempted.size < 1000; diagnostic = next()) {
    attempted.add(key(diagnostic));
    const outcome = await session.callTool('apply_fix', { iconId: diagnostic.location!.iconId, code: diagnostic.code,
      ...(diagnostic.location?.nodeId === undefined ? {} : { nodeId: diagnostic.location.nodeId }),
      ...(diagnostic.location?.segmentIndex === undefined ? {} : { segmentIndex: diagnostic.location.segmentIndex }),
      ...(dryRun ? { dryRun: true } : {}) });
    const entry = { code: diagnostic.code, iconId: diagnostic.location!.iconId!,
      ...(diagnostic.location?.nodeId === undefined ? {} : { nodeId: diagnostic.location.nodeId }),
      status: outcome.isError ? 'rejected' : (outcome.data as MutationOutcome).status };
    fixed.push(entry);
  }
  const remaining = projectDiagnostics(session.project, onlyIcon ? [onlyIcon] : undefined);
  const threshold = SEVERITY_RANK[failOn(args)];
  const failing = remaining.filter(diagnostic => SEVERITY_RANK[diagnostic.severity] >= threshold).length;
  const applied = fixed.filter(entry => entry.status === 'applied').length;
  return { exitCode: dryRun ? 0 : failing > 0 ? 1 : 0,
    data: { ok: failing === 0, dryRun, revision: session.revision, fixes: fixed, applied, remaining, failing },
    text: `${dryRun ? 'would fix' : 'fixed'} ${dryRun ? fixed.filter(entry => entry.status === 'dry-run').length : applied}, ${remaining.length} diagnostics remain at revision ${session.revision}` };
};

const migrate: Handler = async args => {
  const out = flag(args, 'out');
  if (!out) throw new CliError('cli.argument.required', 2, 'Missing --out');
  const input = resolve(args.positionals[0]!);
  const target = resolve(out);
  if (input === target) throw new CliError('cli.argument.invalid', 2, '--out must differ from the input');
  if (await exists(target)) throw new CliError('cli.output.exists', 2, 'Output file already exists');
  if ((await stat(input)).size > 64 * 1024 * 1024) throw new CliError('cli.project.size-limit');
  let opened: Awaited<ReturnType<typeof openProjectArchive>>;
  try { opened = await openProjectArchive(await readFile(input)); }
  catch (error) { throw new CliError('cli.project.invalid', 2, `cli.project.invalid: ${error instanceof Error ? error.message : String(error)}`); }
  if (opened.mode !== 'read-write') throw new CliError('cli.project.read-only', 2, `The project cannot be migrated (${opened.reason})`);
  const bytes = await encodeProjectArchive(opened.project, opened.attachments);
  await writeFileAtomic(target, bytes, null);
  return { exitCode: 0, data: { ok: true, out: target, schemaVersion: opened.project.schemaVersion, migratedFrom: opened.migratedFrom },
    text: opened.migratedFrom ? `migrated from ${opened.migratedFrom}` : 'already current; rewritten canonically' };
};

const schemas: Handler = async args => {
  const type = flag(args, 'command');
  const result = runQuery(null as unknown as ProjectV1, type === undefined ? { type: 'command.schemas' }
    : { type: 'command.schemas', params: { type: type as never } });
  return { exitCode: 0, data: { ok: true, ...result }, text: JSON.stringify(result, null, 2) };
};

const PLUGIN_ACTIONS = ['check', 'run'] as const;

const plugin: Handler = async args => {
  const action = oneOf(args.positionals[0], PLUGIN_ACTIONS, 'check', 'action');
  const loaded = await loadPlugin(args.positionals[1]!);
  const { manifest } = loaded;
  if (action === 'check') {
    if (args.positionals[2] !== undefined) throw new CliError('cli.argument.invalid', 2, 'plugin check takes only the plugin folder');
    return { exitCode: 0, data: { ok: true, manifest },
      text: `${manifest.id} ${manifest.version} ok (sdk ${manifest.sdkVersion}; capabilities: ${manifest.capabilities.join(', ') || 'none'})` };
  }
  const projectPath = args.positionals[2];
  if (projectPath === undefined) throw new CliError('cli.input.required', 2, 'Missing <project>');
  const apply = args.flags.apply === true;
  const file = await new ProjectFile(projectPath).load();
  const session = await openSession(file);
  const output = await runLoadedPlugin(loaded, session);
  const proposals = await handleProposals(loaded, output, session, apply);
  const threshold = SEVERITY_RANK[failOn(args)];
  const failing = output.diagnostics.filter(diagnostic => SEVERITY_RANK[diagnostic.severity] >= threshold).length;
  const rejected = proposals.filter(entry => entry.status === 'rejected').length;
  const exitCode = failing > 0 || rejected > 0 ? 1 : 0;
  const diagnostics = output.diagnostics.map(diagnostic => ({ ...diagnostic, fixable: false }));
  const lines = [
    ...(args.flags.verbose === true ? output.logs.map(entry => `log ${entry.message}`) : []),
    ...(diagnostics.length ? [diagnosticText(session.project, diagnostics)] : []),
    ...proposals.map(entry => `${entry.status} ${entry.type}${entry.summary ? `: ${entry.summary}` : ''}${entry.code ? ` (${entry.code}: ${entry.message})` : ''}`),
    `${manifest.id}: ${diagnostics.length} diagnostics, ${proposals.length} proposals${apply
      ? `, ${proposals.filter(entry => entry.status === 'applied').length} applied at revision ${session.revision}` : proposals.length ? ' (not applied; run with --apply)' : ''}`,
  ];
  return { exitCode, data: { ok: exitCode === 0, plugin: { id: manifest.id, version: manifest.version }, revision: session.revision, applied: apply,
    diagnostics, proposals, failing, logs: output.logs }, text: lines.join('\n') };
};

export interface CommandEntry { spec: CommandSpec; handler: Handler }
const common = { json: 'boolean' } as const;

export const COMMANDS: Record<string, CommandEntry> = {
  validate: { spec: { positionals: ['project'], flags: { ...common, format: 'string', 'fail-on': 'string' } }, handler: validate },
  compile: { spec: { positionals: ['project'], flags: { ...common, profile: 'string', out: 'string', check: 'boolean', ...frameworkFlags } }, handler: compile },
  export: { spec: { positionals: ['project'], flags: { ...common, profile: 'string', out: 'string', check: 'boolean', ...frameworkFlags } }, handler: compile },
  exec: { spec: { positionals: ['project'], flags: { ...common, command: 'string', 'dry-run': 'boolean', confirm: 'string' } }, handler: exec },
  query: { spec: { positionals: ['project', 'type'], flags: { ...common, params: 'string' } }, handler: query },
  inspect: { spec: { positionals: ['project'], flags: { ...common } }, handler: inspect },
  import: { spec: { positionals: ['project'], flags: { ...common, svg: 'string', name: 'string', license: 'string', source: 'string',
    author: 'string', attribution: 'string', 'dry-run': 'boolean', strict: 'boolean', format: 'string' } }, handler: importSvg },
  // Release builds leave the tracer out until its legal review is recorded (types/build-flags.d.ts); the tracer itself is only
  // reached through dynamic imports, so the bundler drops it with this entry.
  ...(__ICONFORGE_TRACER__ ? { trace: { spec: { positionals: [], optional: ['project'], flags: { ...common, image: 'string', out: 'string', name: 'string', license: 'string', source: 'string',
    author: 'string', attribution: 'string', 'dry-run': 'boolean', threshold: 'string', invert: 'boolean', smoothness: 'string', 'remove-specks': 'string',
    simplify: 'string', 'no-smooth-upscale': 'boolean', grid: 'string', colors: 'string', layering: 'string', 'keep-background': 'boolean' } }, handler: trace } } : {}),
  'make-consistent': { spec: { positionals: ['project'], flags: { ...common, ops: 'string', icons: 'string', 'dry-run': 'boolean', confirm: 'string' } }, handler: makeConsistent },
  fix: { spec: { positionals: ['project'], flags: { ...common, icon: 'string', 'dry-run': 'boolean', 'fail-on': 'string' } }, handler: fix },
  migrate: { spec: { positionals: ['project'], flags: { ...common, out: 'string' } }, handler: migrate },
  schemas: { spec: { positionals: [], flags: { ...common, command: 'string' } }, handler: schemas },
  review: { spec: { positionals: ['action', 'project'], flags: { ...common, author: 'string', text: 'string', icon: 'string', thread: 'string', note: 'string', 'require-approval': 'boolean' } }, handler: review },
  plugin: { spec: { positionals: ['action', 'plugin'], optional: ['project'], flags: { ...common, apply: 'boolean', 'fail-on': 'string', verbose: 'boolean' } }, handler: plugin },
  release: { spec: { positionals: ['action', 'project'], flags: { ...common, since: 'string', version: 'string', out: 'string', profile: 'string', date: 'string' } }, handler: release },
  policy: { spec: { positionals: ['action', 'project'], flags: { ...common, policy: 'string', format: 'string', 'fail-on': 'string' } }, handler: policy },
  sync: { spec: { positionals: ['action', 'project'], flags: { ...common, server: 'string', 'token-env': 'string', id: 'string', out: 'string', share: 'string' } }, handler: sync },
};

const TRACE_USAGE = `  trace    [<project>] --image <file.png|jpg> [--out <file.svg>] [--name n] [--license l] [--dry-run] [--threshold otsu|0-255] [--invert]
           [--smoothness 0-2] [--remove-specks px] [--simplify 0-10] [--no-smooth-upscale] [--grid 16|24|32]
           [--colors 2-8|auto] [--layering stacked|cutout] [--keep-background]
           (trace a PNG, JPEG or WebP up to 4096 x 4096 and 20 MiB into a single-colour icon, or with --colors/--layering/--keep-background into one layer per colour;
            imports into the project, or only writes --out without one)
`;

export const USAGE = `iconforge ${CLI_VERSION}
Usage: iconforge <command> [options]

  validate <project> [--format text|json|sarif] [--fail-on info|warning|error]
  compile  <project> --profile <name> --out <dir> [--check]      (alias: export)
           [--framework react,vue,angular,web-component --package-name <npm name> [--package-version 0.1.0] [--element-prefix if]]
           (framework packages are generated from an SVG profile; nothing is published)
  exec     <project> --command <file.json> [--dry-run | --confirm <dryRunCommandId>]
  query    <project> <type> [--params <json>]
  inspect  <project>
  import   <project> --svg <file.svg> [--name n] [--license l] [--dry-run] [--strict] [--format text|json|sarif]
           (gradients become a flat colour and are reported; --strict rejects them instead)
${__ICONFORGE_TRACER__ ? TRACE_USAGE : ''}  make-consistent <project> [--ops stroke,corner,paint] [--icons id,id] (--dry-run | --confirm <id>)
  fix      <project> [--icon <id>] [--dry-run] [--fail-on info|warning|error]
  migrate  <project> --out <file>
  schemas  [--command <type>]
  review   status|list <project> [--require-approval]
  review   comment <project> --author <name> --text <text> [--icon <name|id> | --thread <id>]
  review   resolve <project> --author <name> --thread <id>
  review   approve|request-changes <project> --author <name> [--note <text>]
           (comments and decisions live in <project>.review.json; the project itself is not changed)
  plugin   check <plugin-dir>
  plugin   run <plugin-dir> <project> [--apply] [--fail-on info|warning|error] [--verbose]
           (runs a plugin in a sandbox with no network, files, clock or randomness; its proposed edits are only tried unless --apply)
  release  plan <project> [--since <previous bundle>] [--version x.y.z] [--profile a,b]
  release  build <project> --out <dir> [--since <previous bundle>] [--version x.y.z] [--profile a,b] [--date YYYY-MM-DD]
           (a versioned folder of built icons with release.json and CHANGELOG.md; nothing is published)
  policy   check <project> [--policy iconforge-policy.json] [--format text|json|sarif] [--fail-on info|warning|error]
           (checks the project against an organization policy file; changes nothing)
  sync     push <project> [--server <url>]           (the first push links the project to the server in <project>.sync.json)
  sync     pull <project> [--server <url> --id <project id>] [--out <other file>]
  sync     status <project>
  sync     share|shares <project>
  sync     unshare <project> --share <id>
           (self-run sync server, see docs/SYNC_SERVER.md; the token is read from ICONFORGE_SYNC_TOKEN, or --token-env <name>)
  mcp      <project> [--read-only] [--root <dir>]

Global: --json machine-readable output, --help, --version.
Exit codes: 0 success, 1 diagnostics at or above --fail-on (or --check mismatch), 2 invalid input, 3 internal error.
`;

export { parseArgs };

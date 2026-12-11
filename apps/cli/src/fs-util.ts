import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { CliError } from './errors.js';

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Atomic file replacement: write a sibling temp file, fsync it, then rename over the target. Readers see the old or the
 * new file, never a torn one. `expectedSha256` (hash of the bytes this process last read or wrote, `null` for "file must
 * not exist") refuses to overwrite a file another process changed in the meantime.
 */
export async function writeFileAtomic(path: string, bytes: Uint8Array, expectedSha256?: string | null): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temp, 'wx', 0o644);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    if (expectedSha256 !== undefined) {
      let current: string | null = null;
      try { current = sha256Hex(await readFile(path)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (current !== expectedSha256) throw new CliError('cli.project.changed-on-disk', 2, 'The file changed on disk since it was read; nothing was written');
    }
    await rename(temp, path);
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(temp, { force: true });
    throw error;
  }
}

/** Write a new directory atomically: stage next to the target, then rename. Never overwrites. */
export async function writeDirectoryAtomic(out: string, files: Record<string, Uint8Array>): Promise<void> {
  if (await exists(out)) throw new CliError('cli.output.exists', 2, 'Output directory already exists');
  await mkdir(dirname(out), { recursive: true });
  const stage = join(dirname(out), `.${basename(out)}-iconforge-${randomBytes(6).toString('hex')}`);
  await mkdir(stage);
  try {
    for (const [path, bytes] of Object.entries(files)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(path) || path.split('/').some(part => part === '.' || part === '..' || !part)) {
        throw new CliError('cli.output.path', 2, 'Artifact path is not a safe relative path');
      }
      await mkdir(dirname(join(stage, path)), { recursive: true });
      await writeFile(join(stage, path), bytes, { flag: 'wx' });
    }
    if (await exists(out)) throw new CliError('cli.output.exists', 2, 'Output directory already exists');
    await rename(stage, out);
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}

const inside = (root: string, candidate: string): boolean => {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && !rel.startsWith(`..${sep}`));
};

/**
 * Directory sandbox for agent-supplied paths (SEC "AI and agent surfaces": no implicit filesystem access). Every path is
 * resolved against one root, must stay inside it lexically and after resolving symlinks, and cannot contain NUL bytes.
 */
export class Sandbox {
  private constructor(readonly root: string) {}

  static async create(root: string): Promise<Sandbox> {
    return new Sandbox(await realpath(resolve(root)));
  }

  /** Resolve `path` (relative to the root, or absolute inside it) to a contained absolute path. */
  async resolve(path: string, options: { mustExist: boolean }): Promise<string> {
    if (typeof path !== 'string' || path === '' || path.includes('\0') || path.length > 1024) throw new CliError('sandbox.path-invalid', 2, 'Invalid path');
    const candidate = resolve(this.root, path);
    // The root is realpath'd, but an absolute candidate may spell the same location differently (Windows 8.3 short names,
    // a symlinked parent that resolves inside the root). So compare the real location of the candidate's deepest existing
    // ancestor plus the not-yet-existing remainder, which also catches a symlink anywhere along the path.
    let probe = candidate;
    for (;;) {
      try {
        const real = join(await realpath(probe), relative(probe, candidate));
        if (!inside(this.root, real)) throw new CliError('sandbox.path-outside', 2, 'Path is outside the approved directory');
        return real;
      } catch (error) {
        if (error instanceof CliError) throw error;
        const code = (error as NodeJS.ErrnoException).code;
        // Anything but "does not exist" (ENAMETOOLONG, ELOOP, EACCES, ...) is an invalid path, never a raw errno to the caller.
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw new CliError('sandbox.path-invalid', 2, 'Invalid path');
        if (options.mustExist && probe === candidate) throw new CliError('cli.input.not-found', 2, 'File not found');
        const parent = dirname(probe);
        if (parent === probe) throw new CliError('sandbox.path-outside', 2, 'Path is outside the approved directory');
        probe = parent;
      }
    }
  }

  /** `extension` is one suffix (`.svg`) or several (`.png`, `.jpg`, `.jpeg`, `.webp` for images); matched case-insensitively on the resolved path. */
  async readFile(path: string, options: { extension: string | readonly string[]; maxBytes: number }): Promise<Uint8Array> {
    const absolute = await this.resolve(path, { mustExist: true });
    const extensions = typeof options.extension === 'string' ? [options.extension] : options.extension;
    if (!extensions.some(extension => absolute.toLowerCase().endsWith(extension))) throw new CliError('sandbox.extension', 2, `Only ${extensions.join(', ')} files can be read`);
    const info = await stat(absolute);
    if (!info.isFile()) throw new CliError('sandbox.not-a-file', 2, 'Not a regular file');
    if (info.size > options.maxBytes) throw new CliError('sandbox.size-limit', 2, 'File is too large');
    return new Uint8Array(await readFile(absolute));
  }

  async writeDirectory(path: string, files: Record<string, Uint8Array>): Promise<string> {
    const absolute = await this.resolve(path, { mustExist: false });
    if (absolute === this.root) throw new CliError('cli.output.exists', 2, 'Output directory already exists');
    await writeDirectoryAtomic(absolute, files);
    return relative(this.root, absolute) || '.';
  }
}

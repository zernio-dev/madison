import { constants, existsSync } from 'node:fs';
import { open, readdir, readlink, realpath, stat, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ApiError } from '@madison/core/api/errors';
import { ErrorCodes } from '@madison/core/api/error-codes';
import { MAX_FILE_BYTES, MAX_TREE_ENTRIES, type CompanyFile, type CompanyTree, type TreeNode } from './company-files-types';
import { BrainPathError, checkPathText, isHidden, MAX_PATH_LENGTH } from './store/paths';

/**
 * The company folder as the Brain page's Files view shows it: read-only, and only what is inside the folder.
 * No function here writes. A path is never trusted: it is checked as text, then resolved with realpath, and the result
 * must be a regular file inside the realpath of the folder, with no hidden part.
 */

export { MAX_FILE_BYTES, MAX_TREE_ENTRIES };
const MAX_DEPTH = 20;
/** The most entries that one tree looks at, listed or not. */
const MAX_TREE_EXAMINED = 4 * MAX_TREE_ENTRIES;

/** The clone's root, from any of its folders; elsewhere, the working directory (as company-settings.ts finds it). */
function cloneRoot(): string {
  const start = process.cwd();
  for (let folder = start; ; folder = dirname(folder)) {
    if (existsSync(join(/* turbopackIgnore: true */ folder, 'packages', 'core', 'package.json'))) return folder;
    if (folder === dirname(folder)) return start;
  }
}

const invalid = (message: string) => new ApiError({ code: ErrorCodes.INVALID_FIELD_VALUE, status: 400, message, param: 'path' });
const missing = (message: string) => new ApiError({ code: ErrorCodes.RESOURCE_NOT_FOUND, status: 404, message });

/** The real path of the company folder. A 404 when there is none (a hosted Madison without the folder), so the tab is not shown. */
async function companyRoot(): Promise<string> {
  const configured = resolve(cloneRoot(), process.env.MADISON_COMPANY_DIR || 'company');
  try {
    const real = await realpath(/* turbopackIgnore: true */ configured);
    if ((await stat(/* turbopackIgnore: true */ real)).isDirectory()) return real;
  } catch {
    // Falls through: no folder.
  }
  throw missing('There is no company folder here');
}

/** Folders first, then files, each by name (the same order for everyone, whatever the language of the computer). */
const byFoldersThenName = (a: TreeNode, b: TreeNode) => {
  if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
  const [x, y] = [a.name.toLowerCase(), b.name.toLowerCase()];
  return x < y ? -1 : x > y ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
};

/** `inside` is true when `target` is the folder `root` or a path below it. Both are real paths. */
function isInside(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === '' || (!path.startsWith('..' + sep) && path !== '..' && !isAbsolute(path));
}

/** The folder that the settings name, as the person's computer sees it. */
function hostPathOf(root: string): { hostPath: string; hostPathRelative: boolean } {
  const given = (process.env.MADISON_COMPANY_HOST_DIR ?? '').trim();
  if (given === '') return { hostPath: root, hostPathRelative: false };
  return { hostPath: given, hostPathRelative: !isAbsolute(given) };
}

/** What `readdir` gives, as far as the tree needs it. */
type Entry = { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean };

/**
 * The tree of the company folder. Folders open before files, hidden names (`.git`, `.DS_Store`) are left out, and so is a
 * link that leads out of the folder. A link to a folder is not followed (a loop could never end). The walk goes level by
 * level, and each level by name, so that a cut at the limit takes the deepest and last entries, never the top folders.
 */
export async function listCompanyTree(): Promise<CompanyTree> {
  const root = await companyRoot();
  const top: TreeNode[] = [];
  /** What is listed. */
  let listed = 0;
  /** What was looked at, listed or not: a folder of a million broken links must not take a minute. */
  let examined = 0;
  let truncated = false;
  /** A folder is deeper than the walk goes: the walk goes on with the others, and the tree is still cut. */
  let tooDeep = false;
  const queue: Array<{ folder: string; prefix: string; depth: number; into: TreeNode[] }> = [
    { folder: root, prefix: '', depth: 0, into: top },
  ];

  for (let next = queue.shift(); next && !truncated; next = queue.shift()) {
    const { folder, prefix, depth, into } = next;
    let entries: Entry[];
    try {
      entries = await readdir(/* turbopackIgnore: true */ folder, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (listed >= MAX_TREE_ENTRIES || examined >= MAX_TREE_EXAMINED) {
        truncated = true;
        break;
      }
      examined += 1;
      const path = prefix + entry.name;
      if (isHidden(entry.name) || entry.name.includes('\0') || entry.name.includes('\\') || path.length > MAX_PATH_LENGTH) continue;
      const full = join(folder, entry.name);
      if (entry.isSymbolicLink()) {
        // Only a link to a file inside the folder (and not to something hidden) is listed.
        try {
          const real = await realpath(/* turbopackIgnore: true */ full);
          const found = await stat(/* turbopackIgnore: true */ real);
          if (!found.isFile() || !isInside(root, real) || relative(root, real).split(sep).some(isHidden)) continue;
          listed += 1;
          into.push({ name: entry.name, path, type: 'file', size: found.size });
        } catch {
          continue;
        }
      } else if (entry.isDirectory()) {
        listed += 1;
        const children: TreeNode[] = [];
        into.push({ name: entry.name, path, type: 'folder', children });
        if (depth < MAX_DEPTH) queue.push({ folder: full, prefix: `${path}/`, depth: depth + 1, into: children });
        else tooDeep = true;
      } else if (entry.isFile()) {
        try {
          const size = (await stat(/* turbopackIgnore: true */ full)).size;
          listed += 1;
          into.push({ name: entry.name, path, type: 'file', size });
        } catch {
          continue;
        }
      }
    }
  }

  const order = (nodes: TreeNode[]) => {
    nodes.sort(byFoldersThenName);
    for (const node of nodes) if (node.type === 'folder') order(node.children);
  };
  order(top);
  return { children: top, truncated: truncated || tooDeep, ...hostPathOf(root) };
}

/** The path as text (store/paths.ts), with the error of this API. */
function checkPath(path: unknown): string[] {
  try {
    return checkPathText(path);
  } catch (error) {
    if (error instanceof BrainPathError) throw invalid(error.message);
    throw error;
  }
}

/** UTF-8 text, or null when the bytes are not (a NUL byte, or a sequence that is not UTF-8). */
function decodeText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

/** One file of the company folder, by its path in the tree. Refuses a path that leaves the folder, in any way. */
export async function readCompanyFile(path: unknown): Promise<CompanyFile> {
  const parts = checkPath(path);
  const clean = parts.join('/');
  const root = await companyRoot();
  let real: string;
  try {
    real = await realpath(/* turbopackIgnore: true */ join(root, ...parts));
  } catch {
    throw missing('No such file');
  }
  // After realpath: a link that leads out of the folder, or into a hidden part of it, ends here.
  if (!isInside(root, real) || relative(root, real).split(sep).some(isHidden))
    throw invalid('path must name a file inside the company folder');
  // Not a pipe or a device: opening one can have effects, so the type is looked at before the open too.
  const before = await stat(/* turbopackIgnore: true */ real).catch(() => null);
  if (!before) throw missing('No such file');
  if (before.isDirectory()) throw invalid('path names a folder, not a file');
  if (!before.isFile()) throw invalid('path must name a regular file');
  // O_NOFOLLOW: a link put in place of the file after the check is not followed. O_NONBLOCK: a pipe cannot hold the request.
  let handle: FileHandle;
  try {
    handle = await open(/* turbopackIgnore: true */ real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw missing('No such file');
  }
  try {
    // O_NOFOLLOW guards the last name only: a folder on the way, swapped for a link after the check, shows here, from the kernel.
    if (!(await stillThere(handle, real))) throw missing('No such file');
    const found = await handle.stat();
    if (!found.isFile()) throw invalid('path must name a regular file');
    if (found.size > MAX_FILE_BYTES) return { kind: 'too_big', path: clean, size: found.size };
    // Read to the end, one byte past the limit at most: a file that grew since the stat, or that reports size 0, is still read right.
    const bytes = await readUpTo(handle, MAX_FILE_BYTES + 1);
    if (bytes.length > MAX_FILE_BYTES) return { kind: 'too_big', path: clean, size: bytes.length };
    const text = decodeText(bytes);
    if (text === null) return { kind: 'binary', path: clean, size: bytes.length };
    return { kind: 'text', path: clean, size: bytes.length, markdown: /\.(md|markdown)$/i.test(clean), content: text };
  } finally {
    await handle.close();
  }
}

/** The open file is still the one at `real`, by the kernel's own answer (Linux), else by the path as it is now (macOS). */
async function stillThere(handle: FileHandle, real: string): Promise<boolean> {
  let now: string;
  try {
    now = await readlink(`/proc/self/fd/${handle.fd}`);
  } catch {
    try {
      now = await realpath(/* turbopackIgnore: true */ real);
    } catch {
      return false;
    }
  }
  return now === real;
}

async function readUpTo(handle: FileHandle, limit: number): Promise<Buffer> {
  const buffer = Buffer.alloc(limit);
  let length = 0;
  while (length < limit) {
    const { bytesRead } = await handle.read(buffer, length, limit - length, length);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  return buffer.subarray(0, length);
}

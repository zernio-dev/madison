// Client-safe and Workers-safe: no node imports. The checks every brain path and every workspace id passes before it names a
// file or an R2 key. A path is never trusted: the Files view, the R2 store and the import all check it here, as text.

/** The longest path of a brain file, in characters. */
export const MAX_PATH_LENGTH = 1024;
/**
 * The longest path that names an R2 key, in UTF-8 bytes. An R2 key is at most 1,024 bytes, and the longest key the store makes
 * for a path is its undo copy, `ws/<64>/brain-undo/<40 hex>/files/<path>`: 126 bytes before the path.
 */
const MAX_KEY_PATH_BYTES = 800;

/** The most parts of a new file's path: its folders and its name. A file of the brain that is deeper already stays as it is. */
export const MAX_PATH_DEPTH = 32;

/** A path, or a workspace id, that is refused. `param` names the field for the API error. */
export class BrainPathError extends Error {
  readonly param: string;
  constructor(message: string, param = 'path') {
    super(message);
    this.name = 'BrainPathError';
    this.param = param;
  }
}

export const isHidden = (name: string): boolean => name.startsWith('.');

/**
 * The parts of a brain path, checked as text: relative, with `/`, with no `.`, `..`, empty or hidden part, no NUL and no
 * backslash. The same rule as the Files view of a self-hosted Madison (company-files.ts), which uses it too.
 */
export function checkPathText(path: unknown): string[] {
  if (typeof path !== 'string' || path === '') throw new BrainPathError('path is required');
  if (path.length > MAX_PATH_LENGTH) throw new BrainPathError('path is too long');
  if (path.includes('\0')) throw new BrainPathError('path must not contain a NUL character');
  if (path.includes('\\')) throw new BrainPathError('path must use / and no backslash');
  if (path.startsWith('/') || /^[a-z]:\//i.test(path)) throw new BrainPathError('path must be relative to the company folder');
  const parts = path.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') throw new BrainPathError('path must not have an empty part, "." or ".."');
    if (isHidden(part)) throw new BrainPathError('hidden files are not shown');
  }
  return parts;
}

/**
 * The same, for a path that names an R2 key too: no control character either (a key holds any byte, a file name in the
 * sandbox's mount does not), and the text in Unicode form NFC, so that two spellings of one name are one key.
 */
export function checkBrainPath(path: unknown): string {
  const clean = checkPathText(path).join('/');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(clean)) throw new BrainPathError('path must not contain a control character');
  if (clean.normalize('NFC') !== clean) throw new BrainPathError('path must be in Unicode form NFC');
  if (new TextEncoder().encode(clean).length > MAX_KEY_PATH_BYTES) throw new BrainPathError('path is too long');
  return clean;
}

/** Why no new file can have this path, or null. Not for a file that is in the brain already: it is read, changed and deleted as before. */
export const tooDeep = (path: string): string | null =>
  path.split('/').length > MAX_PATH_DEPTH
    ? `${path.length > 120 ? `${path.slice(0, 120)}…` : path} is more than ${MAX_PATH_DEPTH} levels deep`
    : null;

/**
 * Tells whether a path is a folder of one of `paths`. It keeps the sorted paths and nothing for each folder, so a brain of deep
 * paths costs no more than their text: what is in a folder comes right after the folder's name and its `/`.
 */
export function folderCheck(paths: Iterable<string>): (path: string) => boolean {
  const sorted = [...paths].sort();
  return (path) => {
    const inside = `${path}/`;
    let [low, high] = [0, sorted.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle]! < inside) low = middle + 1;
      else high = middle;
    }
    return sorted[low]?.startsWith(inside) ?? false;
  };
}

/** The first folder of `path`, from the top, that `isFile` knows as a file. */
export function fileInTheWay(path: string, isFile: (folder: string) => boolean): string | null {
  for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) {
    const folder = path.slice(0, at);
    if (isFile(folder)) return folder;
  }
  return null;
}

/**
 * A workspace id as it may name an R2 prefix: letters, digits, `_` and `-`, at most 64, not starting with `-` or `_`. With no
 * `/` and no `.`, the prefix `ws/<id>/` of one workspace is never a part of another one's.
 */
export function checkWorkspaceId(id: unknown): string {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id))
    throw new BrainPathError('the workspace id is not one that names a brain', 'workspaceId');
  return id;
}

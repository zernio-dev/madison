// Workspaces with an agent user. The agent's workspace is a plain folder the agent user owns, under a root
// only it can write; this service never reads, writes or deletes in it by path. It keeps its own git worktree per
// conversation in its data folder (the agent cannot reach it), and the two meet only as data:
//   - into the service: `tar -c` run as the agent, read here by a strict reader that takes plain files and folders
//     only, under the stageable paths, and writes them into the private worktree;
//   - to the agent: a tar this service makes from its private worktree, extracted as the agent.
// Removing a workspace and the CLI's conversation files is done as the agent too. Git (status, diffs, learn commits,
// the push) runs only in the private worktree, with Workspaces from staging.ts and SAFE_GIT.
// Each workspace has a base: the commit its stageable files came from (a file in `stateDir`). The private worktree can
// move ahead (a sync, a rebased commit); before the agent's files are read again, the agent's copy is brought up to it
// (catchUp). Without that, main's newer files would be read back as the agent's and staged as reverts.
//
// With an overlay (overlay.ts: `defaults/` under a company folder) the agent's copy is the merged tree. It exists in git
// too, as a view commit made from a company commit and the defaults, so the base, the conflicts and the catch-up work the
// same when a default changes. The private worktree stays the company repository: what is read from the agent is mapped
// back to it, and a file that is still its default is left out. These workspaces are then used without an agent user too,
// with localFiles() in place of the agent's scripts.

import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { reportError } from '@madison/errors'
import { isGitControlPath, parents } from './agent-paths.ts'
import { blobId, type Overlay, parseTree, type SyncGit, type Tree } from './overlay.ts'
import {
  clipDiff,
  diffsOf,
  largeDiff,
  parseNumstat,
  removeSetAside,
  setAside,
  STAGEABLE,
  transcriptsDirOf,
  type CommitResult,
  type StagedSet,
  type PublishRequest,
  type StagedFile,
  type StagedStatus,
  Workspaces,
} from './staging.ts'

/** The workspace of a job (jobs.ts names it `job-<id>`), not of a chat. */
const isJobWorkspace = (id: string): boolean => id.startsWith('job-')

/** Runs a /bin/sh script as the agent user with the given arguments and stdin; resolves with stdout. */
export type AgentRun = (script: string, args: string[], input?: Buffer) => Promise<Buffer>
export type AgentRunSync = (script: string, args: string[], input?: Buffer) => Buffer

/** Most bytes one handoff from the agent may carry: the stageable paths are a few MB. */
export const IMPORT_MAX_BYTES = 64 * 1024 * 1024

/** More changed files than this after a sync: the agent gets the whole worktree in place of a list (scratch files go). */
const REFRESH_MAX_PATHS = 5000

/**
 * Git in the private worktrees: they hold the agent's files, so nothing in them may run a command. The tar reader
 * already refuses any `.git`; this is the second wall (no fsmonitor, hooks or nested repositories).
 */
export const SAFE_GIT = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'diff.ignoreSubmodules=all',
  '-c',
  'submodule.recurse=false',
  '-c',
  'fetch.recurseSubmodules=false',
  '-c',
  'status.submoduleSummary=false',
] as const

/** The tar the agent's scripts run: an absolute path, so the agent's own PATH does not pick it. */
const TAR = '/usr/bin/tar'

/**
 * As the agent: the given paths of its workspace as a tar on stdout (`flat`: folders without their contents). Symlinks
 * stay symlinks (refused here). A path
 * that does not exist is left out (the agent deleted it); one that cannot be read fails the handoff, never reads as a
 * deletion.
 */
export const PACK_SCRIPT = `cd -- "$1" || exit 1
mode=$2
shift 2
n=$#; i=0
while [ "$i" -lt "$n" ]; do
  p=$1; shift; i=$((i + 1))
  # Every folder on the way must be a real folder (a symlink would show other files under this name) that can be
  # searched (else a file under it would read as missing, that is deleted).
  a=.; rest=$p
  while case $rest in */*) true ;; *) false ;; esac; do
    a=$a/\${rest%%/*}; rest=\${rest#*/}
    if [ -L "$a" ]; then echo "not a plain file: \${a#./} (symlink)" >&2; exit 1; fi
    if [ -d "$a" ] && ! [ -x "$a" ]; then echo "cannot read $p" >&2; exit 1; fi
  done
  if [ -e "$p" ] || [ -L "$p" ]; then set -- "$@" "$p"; fi
done
if [ "$#" -eq 0 ]; then exec ${TAR} -c -f - -T /dev/null; fi
if [ "$mode" = flat ]; then exec ${TAR} -c -f - --hard-dereference --no-recursion -- "$@"; fi
exec ${TAR} -c -f - --hard-dereference -- "$@"`

/**
 * As the agent: make the workspace if missing, then put this service's tar in it. `all` replaces the whole workspace (a full copy of
 * the private worktree); `paths` replaces only the given paths, none of them inside another. The owner gives itself write first: a
 * read-only folder of the agent's own does not stop it.
 *
 * It works on open folders and follows no link, at any level: the agent's commands can swap a folder for a link at any time. The tar
 * goes into a temporary folder first, and what it replaces waits there too. When a step fails, or the script is stopped, each step is
 * taken back, so the workspace is as it was.
 */
export const UNPACK_SCRIPT = `exec /usr/bin/python3 -I -c '
import os, resource, secrets, signal, stat, subprocess, sys
ws, mode, paths = sys.argv[1], sys.argv[2], sys.argv[3:]
me = os.geteuid()
SIGNALS = (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)
resource.setrlimit(resource.RLIMIT_NOFILE, (resource.getrlimit(resource.RLIMIT_NOFILE)[1],) * 2)

# One signal is enough: a second one must not stop the way back.
def deaf():
    for one in SIGNALS: signal.signal(one, signal.SIG_IGN)
def stop(*_):
    deaf()
    raise SystemExit("stopped")
for one in SIGNALS: signal.signal(one, stop)

def kind(name, at):
    try: return stat.S_IFMT(os.stat(name, dir_fd=at, follow_symlinks=False).st_mode)
    except (FileNotFoundError, NotADirectoryError): return None

def enter(name, at=None):
    """The folder, open. Its owner gets the right to read, write and enter it."""
    held = os.open(name, os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=at)
    try:
        st = os.fstat(held)
        # This name of an open folder is the folder itself, whatever has its old name now.
        same = "/proc/self/fd/" + str(held)
        if st.st_uid == me and st.st_mode & 0o700 != 0o700: os.chmod(same, stat.S_IMODE(st.st_mode) | 0o700)
        return os.open(same, os.O_RDONLY | os.O_DIRECTORY)
    finally:
        os.close(held)

def remove(name, at):
    if kind(name, at) != stat.S_IFDIR: return os.unlink(name, dir_fd=at)
    fd = enter(name, at)
    try:
        for child in os.listdir(fd): remove(child, fd)
    finally:
        os.close(fd)
    os.rmdir(name, dir_fd=at)

os.makedirs(ws, exist_ok=True)
top = enter(ws)
tmp = ".handoff." + secrets.token_hex(6)
# Each step is here before it is done, so that a stop between the two is taken back too.
steps = []

def aside(name, at):
    found = kind(name, at)
    if found is None: return
    # A folder can move only when it can be written.
    if found == stat.S_IFDIR: os.close(enter(name, at))
    to = str(len(steps))
    steps.append(("moved", name, at, to))
    os.rename(name, to, src_dir_fd=at, dst_dir_fd=old)

def place(name, at, path):
    steps.append(("placed", name, at, str(len(steps))))
    os.rename(path, name, src_dir_fd=new, dst_dir_fd=at)

folders = {"": top}
def folder(path, make):
    """The open folder at this path. What is not a folder there goes. None when it is not there and make is false."""
    if path in folders: return folders[path]
    up, _, name = path.rpartition("/")
    at = folder(up, make)
    if at is None: return None
    if kind(name, at) != stat.S_IFDIR:
        aside(name, at)
        if not make: return None
        steps.append(("made", name, at, ""))
        os.mkdir(name, dir_fd=at)
    folders[path] = enter(name, at)
    return folders[path]

def back():
    """Takes the steps back, the last one first. False when one of them stays."""
    clean = True
    for step, name, at, to in reversed(steps):
        try:
            if step == "made": os.rmdir(name, dir_fd=at)
            elif step == "placed":
                if kind(name, at) is not None: os.rename(name, to, src_dir_fd=at, dst_dir_fd=old)
            elif kind(to, old) is not None: os.rename(to, name, src_dir_fd=old, dst_dir_fd=at)
        except OSError:
            clean = clean and step == "made"
    return clean

failed = None
clean = True
try:
    os.mkdir(tmp, 0o700, dir_fd=top)
    work = enter(tmp, top)
    for name in ("new", "old"): os.mkdir(name, 0o700, dir_fd=work)
    new, old = enter("new", work), enter("old", work)
    os.fchdir(new)
    if subprocess.run(["${TAR}", "-x", "-f", "-", "--no-same-owner"]).returncode != 0: raise SystemExit("the archive could not be unpacked")
    if mode == "all":
        for name in os.listdir(top):
            if name != tmp: aside(name, top)
        for name in os.listdir(new): place(name, top, name)
    else:
        for path in paths:
            up, _, name = path.rpartition("/")
            fresh = kind(path, new) is not None
            at = folder(up, fresh)
            if at is None: continue
            aside(name, at)
            if fresh: place(name, at, path)
    deaf()
except BaseException as err:
    deaf()
    failed = str(err)
    clean = back()
os.fchdir(top)
if clean:
    try: remove(tmp, top)
    except (OSError, RecursionError): subprocess.run(["/usr/bin/rm", "-rf", "--", tmp], stderr=subprocess.DEVNULL)
    if failed is None and kind(tmp, top) is not None: failed = "the temporary folder " + tmp + " could not be removed"
if failed is not None: sys.exit(failed + ("" if clean else " (some files wait in " + tmp + ")"))
' "$@"`

/** A folder the agent made read-only would stop rm: the owner gives itself write first. */
export const REMOVE_SCRIPT = 'chmod -R u+rwX -- "$@" 2>/dev/null; exec rm -rf -- "$@"'

export type TarEntry = { path: string; type: 'file' | 'dir'; mode: number; data: Buffer }

const cstr = (buf: Buffer, start: number, length: number): string => {
  const raw = buf.subarray(start, start + length)
  const end = raw.indexOf(0)
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8')
}

const octal = (buf: Buffer, start: number, length: number, what: string): number => {
  if (buf[start]! & 0x80) throw new Error(`tar: ${what} in base-256 is not accepted`)
  const text = cstr(buf, start, length).trim()
  if (text === '') return 0
  if (!/^[0-7]+$/.test(text)) throw new Error(`tar: bad ${what}`)
  return parseInt(text, 8)
}

/**
 * Reads a tar made by `tar -c` (GNU or POSIX format) and returns its plain files and folders. Anything else (symlink,
 * hard link, device, FIFO) is refused, with its name, as is a name that is absolute, has `..`, or lies outside `allowed`
 * ('any': a tar this service made).
 */
export function readTar(buf: Buffer, allowed: readonly string[] | 'any', maxBytes = IMPORT_MAX_BYTES): TarEntry[] {
  if (buf.length > maxBytes) throw new Error(`tar: ${buf.length} bytes, over the limit of ${maxBytes}`)
  const entries: TarEntry[] = []
  let offset = 0
  let longName: string | null = null
  let paxPath: string | null = null
  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512)
    if (header.every((b) => b === 0)) break
    let sum = 0
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i]!
    if (octal(header, 148, 8, 'checksum') !== sum) throw new Error('tar: bad header checksum')
    const size = octal(header, 124, 12, 'size')
    const type = String.fromCharCode(header[156]!)
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (dataEnd > buf.length) throw new Error('tar: truncated')
    const data = buf.subarray(dataStart, dataEnd)
    offset = dataStart + Math.ceil(size / 512) * 512
    if (type === 'L') {
      longName = cstr(data, 0, data.length)
      continue
    }
    if (type === 'x') {
      paxPath = paxRecord(data, 'path')
      continue
    }
    const magic = header.subarray(257, 263).toString('latin1')
    const prefix = magic === 'ustar\0' ? cstr(header, 345, 155) : ''
    const name = paxPath ?? longName ?? (prefix ? `${prefix}/${cstr(header, 0, 100)}` : cstr(header, 0, 100))
    longName = null
    paxPath = null
    const path = cleanName(name)
    if (type !== '0' && type !== '\0' && type !== '5') throw new Error(`not a plain file: ${path} (tar type ${JSON.stringify(type)})`)
    if (allowed !== 'any' && !allowed.some((spec) => path === spec || path.startsWith(`${spec}/`)))
      throw new Error(`tar: ${path} is outside ${allowed.join(', ')}`)
    entries.push({
      path,
      type: type === '5' ? 'dir' : 'file',
      mode: octal(header, 100, 8, 'mode') & 0o777,
      data: type === '5' ? Buffer.alloc(0) : Buffer.from(data),
    })
  }
  return entries
}

/** A tar of plain files, as readTar and the agent's tar read it (GNU long names). Their time is now: the CLI sees by it that a file changed. */
export function makeTar(files: readonly { path: string; mode: number; data: Buffer }[]): Buffer {
  const mtime = Math.floor(Date.now() / 1000)
  const header = (name: Buffer, type: string, mode: number, size: number): Buffer => {
    const h = Buffer.alloc(512)
    name.copy(h, 0, 0, 100)
    const number = (value: number, at: number, length: number) => h.write(`${value.toString(8).padStart(length - 1, '0')}\0`, at, 'latin1')
    number(mode, 100, 8)
    number(0, 108, 8)
    number(0, 116, 8)
    number(size, 124, 12)
    number(mtime, 136, 12)
    h.write('        ', 148, 'latin1')
    h.write(type, 156, 'latin1')
    h.write('ustar  \0', 257, 'latin1')
    h.write(
      `${h
        .reduce((sum, b) => sum + b, 0)
        .toString(8)
        .padStart(6, '0')}\0 `,
      148,
      'latin1',
    )
    return h
  }
  const padded = (data: Buffer): Buffer[] => [data, Buffer.alloc((512 - (data.length % 512)) % 512)]
  const parts: Buffer[] = []
  for (const { path, mode, data } of files) {
    const name = Buffer.from(path)
    if (name.length > 100) {
      const long = Buffer.concat([name, Buffer.alloc(1)])
      parts.push(header(Buffer.from('././@LongLink'), 'L', 0o644, long.length), ...padded(long))
    }
    parts.push(header(name, '0', mode, data.length), ...padded(data))
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)])
}

/** The `path` of a pax header; lengths count bytes. A pax `size` or `linkpath` is refused (never in plain files). */
function paxRecord(data: Buffer, key: string): string | null {
  let found: string | null = null
  let i = 0
  while (i < data.length) {
    const space = data.indexOf(0x20, i)
    if (space === -1) break
    const length = Number(data.subarray(i, space).toString('latin1'))
    if (!Number.isInteger(length) || length <= space - i || i + length > data.length) throw new Error('tar: bad pax record')
    const record = data.subarray(space + 1, i + length - 1).toString('utf8')
    const eq = record.indexOf('=')
    const name = eq > 0 ? record.slice(0, eq) : ''
    if (name === 'size' || name === 'linkpath' || name.startsWith('GNU.sparse')) throw new Error(`tar: pax ${name} is not accepted`)
    if (name === key) found = record.slice(eq + 1)
    i += length
  }
  return found
}

/** GNU tar patterns for the git control names (agent-paths.ts isGitControlPath), at any depth, in any case. */
const CONTROL_EXCLUDES = ['--ignore-case', '--exclude=.git', '--exclude=.gitattributes', '--exclude=.gitignore', '--exclude=.gitmodules']

function cleanName(name: string): string {
  if (name.includes('\0') || name.startsWith('/')) throw new Error(`tar: bad name ${JSON.stringify(name)}`)
  const path = name.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  const parts = path.split('/')
  if (path === '' || parts.some((p) => p === '' || p === '.' || p === '..')) throw new Error(`tar: bad name ${JSON.stringify(name)}`)
  // A nested repository (its config can run commands in git), submodule list, attributes or ignore rules: never taken in.
  if (isGitControlPath(path)) throw new Error(`not a plain file: ${path} (git metadata)`)
  return posix.normalize(path)
}

/** Replaces `paths` in `dir` (the private worktree) with the entries: what the agent deleted is gone here too. */
export function applyEntries(dir: string, paths: readonly string[], entries: readonly TarEntry[]): void {
  for (const path of paths) rmSync(join(dir, path), { recursive: true, force: true })
  for (const e of entries) {
    const target = join(dir, e.path)
    if (e.type === 'dir') mkdirSync(target, { recursive: true })
    else {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, e.data, { mode: e.mode & 0o111 ? 0o755 : 0o644 })
    }
  }
}

/** How the service reaches the agent's copies. */
export type AgentFiles = {
  /** The plain files and folders at `paths` (`flat`: folders without their contents); a missing path is left out, anything not plain is refused. */
  read: (dir: string, mode: 'tree' | 'flat', paths: readonly string[]) => Promise<TarEntry[]>
  /** Puts a tar of this service in `dir`: in place of everything there, or of `paths` only. */
  write: (dir: string, tar: Buffer, paths: readonly string[] | 'all') => Promise<void>
  writeSync: (dir: string, tar: Buffer, paths: readonly string[] | 'all') => void
  remove: (dir: string) => Promise<void>
  /** Before a first copy: moves a git worktree from before the overlay out of the way (it may hold staged edits); its new path, or null. */
  setAside?: (dir: string) => string | null
}

/** Through scripts run as the agent user: this service never touches the agent's copies by path. */
export function scriptFiles(run: AgentRun, runSync: AgentRunSync): AgentFiles {
  const unpackArgs = (dir: string, paths: readonly string[] | 'all') => [dir, ...(paths === 'all' ? ['all'] : ['paths', ...paths])]
  return {
    read: async (dir, mode, paths) => readTar(await run(PACK_SCRIPT, [dir, mode, ...paths]), mode === 'flat' ? STAGEABLE : paths),
    write: async (dir, tar, paths) => void (await run(UNPACK_SCRIPT, unpackArgs(dir, paths), tar)),
    writeSync: (dir, tar, paths) => void runSync(UNPACK_SCRIPT, unpackArgs(dir, paths), tar),
    remove: async (dir) => void (await run(REMOVE_SCRIPT, [dir])),
  }
}

/** Without an agent user the copies are this service's own files: no scripts (they need GNU tar, which macOS lacks). */
export function localFiles(): AgentFiles {
  const read = (dir: string, path: string, deep: boolean): TarEntry[] => {
    const st = lstatSync(join(dir, path), { throwIfNoEntry: false })
    if (!st) return []
    cleanName(path)
    if (st.isFile()) return [{ path, type: 'file', mode: st.mode & 0o777, data: readFileSync(join(dir, path)) }]
    if (!st.isDirectory()) throw new Error(`not a plain file: ${path}`)
    const inside = deep
      ? readdirSync(join(dir, path))
          .sort()
          .flatMap((name) => read(dir, `${path}/${name}`, true))
      : []
    return [{ path, type: 'dir', mode: st.mode & 0o777, data: Buffer.alloc(0) }, ...inside]
  }
  const writeSync: AgentFiles['writeSync'] = (dir, tar, paths) => {
    // Read whole first: a bad tar changes nothing.
    const entries = readTar(tar, 'any', tar.length)
    mkdirSync(dir, { recursive: true })
    const replaced = paths === 'all' ? readdirSync(dir) : paths
    // A file or symlink where a folder on the way must be goes.
    for (const folder of replaced.flatMap((path) => parents(path).reverse())) {
      const st = lstatSync(join(dir, folder), { throwIfNoEntry: false })
      if (st && !st.isDirectory()) rmSync(join(dir, folder), { force: true })
    }
    applyEntries(dir, replaced, entries)
  }
  return {
    read: async (dir, mode, paths) =>
      paths.flatMap((path) => {
        for (const folder of parents(path))
          if (lstatSync(join(dir, folder), { throwIfNoEntry: false })?.isSymbolicLink())
            throw new Error(`not a plain file: ${folder} (symlink)`)
        return read(dir, path, mode === 'tree')
      }),
    write: async (dir, tar, paths) => writeSync(dir, tar, paths),
    writeSync,
    remove: async (dir) => {
      removeSetAside(dir)
      rmSync(dir, { recursive: true, force: true })
    },
    setAside: (dir) => (existsSync(join(dir, '.git')) ? setAside(dir) : null),
  }
}

export type AgentWorkspacesOptions = {
  /** The agent's workspaces: `<root>/<id>`, a folder only the agent user can write. */
  root: string
  /**
   * With a shell user (agent-user.ts jobsDirOf): the jobs' workspaces go to `<jobs.root>/job-<id>` in place of `<root>`, and
   * `jobs.files` reaches them, as the agent user only. The shell user cannot enter that folder.
   */
  jobs?: { root: string; files: AgentFiles }
  /** The service's own worktrees, in its data folder (made with SAFE_GIT). */
  private: Workspaces
  /** The service's folder for each workspace's base commit. */
  stateDir: string
  files: AgentFiles
  /** `defaults/` with the company folder on top; null: the agent's copy is the private worktree as it is. */
  overlay?: Overlay | null
  /** The agent's CLI conversation files, and where they were before `AGENT_USER` was set (the service user's, removed directly). */
  transcriptsRoot: string
  oldTranscriptsRoot?: string
  log?: (msg: string) => void
}

/** Agent-controlled text (file names, stderr) as one plain line, for the log and the chat. */
export const oneLine = (text: string, max = 500): string =>
  text
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, max)

const same = (a: Buffer | null, b: Buffer | null): boolean => (a === null || b === null ? a === b : a.equals(b))

export class AgentWorkspaces {
  /** One queue per workspace: a slow agent script holds up only its own chat. */
  private chains = new Map<string, Promise<unknown>>()
  private root: string
  private jobs: { root: string; files: AgentFiles } | null
  private priv: Workspaces
  private stateDir: string
  private files: AgentFiles
  private overlay: Overlay | null
  private transcriptsRoot: string
  private oldTranscriptsRoot: string | null
  private log: (msg: string) => void

  constructor(opts: AgentWorkspacesOptions) {
    this.root = opts.root
    this.jobs = opts.jobs ?? null
    this.priv = opts.private
    this.stateDir = opts.stateDir
    this.files = opts.files
    this.overlay = opts.overlay ?? null
    this.transcriptsRoot = opts.transcriptsRoot
    this.oldTranscriptsRoot = opts.oldTranscriptsRoot ?? null
    this.log = opts.log ?? (() => {})
    this.priv.beforeFold = (id, commit) => this.writeBase(id, this.view(id, commit))
  }

  /** The agent's workspace: the CLI's cwd. */
  dir(id: string): string {
    return this.jobs && isJobWorkspace(id) ? join(this.jobs.root, id) : join(this.root, id)
  }

  /** How the service reaches a workspace: a job's through `jobs.files` when there are such, else as every chat's. */
  private filesOf(id: string): AgentFiles {
    return this.jobs && isJobWorkspace(id) ? this.jobs.files : this.files
  }

  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(id) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    const tail = next.catch(() => {})
    this.chains.set(id, tail)
    void tail.then(() => {
      if (this.chains.get(id) === tail) this.chains.delete(id)
    })
    return next
  }

  /** The service's own worktrees share the repository with the company folder; the agent's copies do not. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.priv.exclusive(fn)
  }

  async drain(): Promise<void> {
    await Promise.all([...this.chains.values()])
    await this.priv.drain()
  }

  private git(
    id: string,
    args: string[],
    encoding: 'utf8' | 'buffer' = 'utf8',
    env?: NodeJS.ProcessEnv,
    maxBuffer = 16 * 1024 * 1024,
  ): string | Buffer {
    return execFileSync('git', [...SAFE_GIT, '-C', this.priv.dir(id), ...args], {
      encoding,
      maxBuffer,
      stdio: ['ignore', 'pipe', 'ignore'],
      ...(env ? { env } : {}),
    } as never)
  }

  /** Git in the private worktree for overlay.ts. */
  private syncGit(id: string): SyncGit {
    return (args, opts = {}) =>
      execFileSync('git', [...SAFE_GIT, '-C', this.priv.dir(id), ...args], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        input: opts.input ?? '',
        stdio: ['pipe', 'pipe', 'pipe'],
        env: opts.env ?? process.env,
      })
  }

  /** What the agent sees for a commit of the private worktree: the commit itself, or the overlay's view of it. */
  private view(id: string, commit: string, layer?: Tree): string {
    if (!this.overlay) return commit
    mkdirSync(this.stateDir, { recursive: true, mode: 0o700 })
    return this.overlay.view(this.syncGit(id), commit, join(this.stateDir, `${id}.view`), layer)
  }

  /**
   * What the agent sees for the private worktree as it is now (what was last read from the agent), as a commit on top of
   * HEAD, made with a temporary index: HEAD, the index and the files do not change. Null when it cannot be made.
   * `layer`: the defaults to show, when not the ones on disk now.
   */
  private snapshot(id: string, layer?: Tree): string | null {
    const index = join(this.stateDir, `${id}.index`)
    const who = {
      GIT_AUTHOR_NAME: 'madison-agentd',
      GIT_AUTHOR_EMAIL: 'madison-agentd@localhost',
      GIT_COMMITTER_NAME: 'madison-agentd',
      GIT_COMMITTER_EMAIL: 'madison-agentd@localhost',
    }
    const env = { ...process.env, ...who, GIT_INDEX_FILE: index }
    try {
      mkdirSync(this.stateDir, { recursive: true, mode: 0o700 })
      rmSync(`${index}.lock`, { force: true })
      this.git(id, ['read-tree', 'HEAD'], 'utf8', env)
      // Only the stageable paths: nothing else is read from the agent. A path in neither the files nor HEAD is left out
      // (git refuses a path that matches nothing).
      const inHead = (p: string) => {
        try {
          this.git(id, ['cat-file', '-e', `HEAD:${p}`])
          return true
        } catch {
          return false
        }
      }
      const specs = (this.overlay?.companyPaths ?? STAGEABLE).filter((p) => existsSync(join(this.priv.dir(id), p)) || inHead(p))
      if (specs.length > 0) this.git(id, ['add', '-A', '--', ...specs.map((p) => `:(literal)${p}`)], 'utf8', env)
      const tree = (this.git(id, ['write-tree'], 'utf8', env) as string).trim()
      return this.view(id, (this.git(id, ['commit-tree', tree, '-p', 'HEAD', '-m', 'agent copy'], 'utf8', env) as string).trim(), layer)
    } catch {
      return null
    } finally {
      rmSync(index, { force: true })
    }
  }

  /** The private worktree's HEAD (null when it has none). */
  private commit(id: string): string | null {
    try {
      return (this.git(id, ['rev-parse', 'HEAD']) as string).trim()
    } catch {
      return null
    }
  }

  /** True when `commit` is an older commit of the history of `other`. */
  private isBefore(id: string, commit: string | null, other: string | null): boolean {
    if (!commit || !other) return false
    try {
      this.git(id, ['merge-base', '--is-ancestor', commit, other])
      return true
    } catch {
      return false
    }
  }

  /** What the agent's copy should hold without its edits: the view of HEAD. */
  private head(id: string): string | null {
    const commit = this.commit(id)
    return commit && this.view(id, commit)
  }

  /** A file of a commit, null when git says that the commit does not have it. Any other failure is no answer, so it stays one. */
  private blob(id: string, commit: string, path: string): Buffer | null {
    try {
      return this.git(id, ['cat-file', 'blob', `${commit}:${path}`], 'buffer', undefined, IMPORT_MAX_BYTES * 2) as Buffer
    } catch (err) {
      if (typeof (err as { status?: unknown }).status === 'number') return null
      throw err
    }
  }

  /** Paths that differ between two commits; null when one of them is not in the repository (a base gc removed). */
  private changed(id: string, from: string, to: string, specs: readonly string[] = []): string[] | null {
    try {
      // A git control file never reaches the agent's copy (cleanName): a change to the company's own is no change there.
      return (this.git(id, ['diff', '--no-renames', '--name-only', '-z', from, to, '--', ...specs]) as string)
        .split('\0')
        .filter((path) => path !== '' && !isGitControlPath(path))
    } catch {
      return null
    }
  }

  /** The private worktree, made from origin/main when missing (an idle chat from before `AGENT_USER` was set has none yet). */
  private ready(id: string): void {
    // With an overlay always: the company folder can have changed since this chat last ran.
    if (this.overlay || !existsSync(join(this.priv.dir(id), '.git'))) this.priv.ensure(id)
  }

  private basePath = (id: string): string => join(this.stateDir, id)

  private readBase(id: string): string | null {
    try {
      return readFileSync(this.basePath(id), 'utf8').trim() || null
    } catch {
      return null
    }
  }

  private writeBase(id: string, commit: string | null): void {
    if (!commit) return
    mkdirSync(this.stateDir, { recursive: true, mode: 0o700 })
    writeFileSync(this.basePath(id), `${commit}\n`)
    // A ref of this worktree keeps the base from git gc (a snapshot is in no branch); it goes with the worktree.
    try {
      this.git(id, ['update-ref', 'refs/worktree/agent-base', commit])
    } catch {}
  }

  /**
   * A tar of the private worktree: every file git tracks or would add (`all`), or only `paths`. With an overlay, of its
   * view. `head` is the view of HEAD that is written as the base afterwards: `all` has the staged edits on top of it, and
   * `paths` are files without an edit, so they come from `head` itself (the private worktree may still hold an edit the
   * agent has taken back since it was read).
   */
  private pack(id: string, paths: readonly string[] | 'all', head: string | null): Buffer {
    if (this.overlay) return this.packView(id, paths, paths === 'all' ? this.staged(id, head) : head)
    const dir = this.priv.dir(id)
    const opts = { maxBuffer: IMPORT_MAX_BYTES * 2, stdio: 'pipe' as const }
    // The company's git control files stay out of the agent's copy (cleanName refuses them there); take puts them back.
    if (paths !== 'all') {
      const plain = paths.filter((path) => !isGitControlPath(path))
      if (plain.length === 0) return makeTar([])
      return execFileSync('tar', ['-c', '-f', '-', '-C', dir, '--ignore-failed-read', ...CONTROL_EXCLUDES, '--', ...plain], opts)
    }
    const list = (this.git(id, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], 'buffer') as Buffer)
      .toString('utf8')
      .split('\0')
      .filter((path) => path !== '' && !isGitControlPath(path))
      .map((path) => `${path}\0`)
      .join('')
    return execFileSync('tar', ['-c', '-f', '-', '-C', dir, '--ignore-failed-read', '--null', '-T', '-'], { ...opts, input: list })
  }

  /** The staged edits on top of the view `on`, with the defaults that one shows. */
  private staged(id: string, on: string | null): string | null {
    return on && this.snapshot(id, this.overlay?.layerOf(this.syncGit(id), on))
  }

  private packView(id: string, paths: readonly string[] | 'all', now: string | null): Buffer {
    if (!now) throw new Error('the merged files could not be read')
    const under = (path: string) => paths === 'all' || paths.some((p) => path === p || path.startsWith(`${p}/`))
    const files = [...parseTree(this.git(id, ['ls-tree', '-r', '-z', '--full-tree', now]) as string)].filter(([path]) => under(path))
    // The blobs as they are, not `git archive`: that converts line endings, and a default would then read back as edited.
    const out = execFileSync('git', [...SAFE_GIT, '-C', this.priv.dir(id), 'cat-file', '--batch'], {
      input: files.map(([, { id }]) => `${id}\n`).join(''),
      maxBuffer: IMPORT_MAX_BYTES * 2,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let at = 0
    return makeTar(
      files.map(([path, { mode }]) => {
        const start = out.indexOf(0x0a, at) + 1
        const [, type, size] = out
          .subarray(at, start - 1)
          .toString('latin1')
          .split(' ')
        if (type !== 'blob') throw new Error(`${path} could not be read from git`)
        at = start + Number(size) + 1
        return { path, mode: mode === '100755' ? 0o755 : 0o644, data: out.subarray(start, at - 1) }
      }),
    )
  }

  /** The private worktree's files into the agent's workspace, as the agent. */
  private async give(id: string, list: readonly string[] | 'all', head: string | null): Promise<void> {
    // A path inside another one in the list is already covered (and would be removed after its folder was placed).
    const paths = list === 'all' ? list : [...new Set(list)].filter((p, _, all) => !all.some((q) => p.startsWith(`${q}/`)))
    if (paths !== 'all' && paths.length === 0) return
    await this.filesOf(id).write(this.dir(id), this.pack(id, paths, head), paths)
  }

  /**
   * Brings the agent's copy up to the private worktree's HEAD when it is behind its base (a sync or a commit whose
   * refresh failed). A file both main and the agent changed is not overwritten: the caller fails, and a discard resets
   * the copy.
   */
  private async catchUp(id: string): Promise<void> {
    const head = this.head(id)
    const base = this.readBase(id)
    if (!head || base === head) return
    const changed = base ? this.changed(id, base, head) : null
    const stageable = base ? this.changed(id, base, head, STAGEABLE) : null
    if (!base || !changed || !stageable) throw new Error(`the agent copy has no known base commit; discard the staged changes to reset it`)
    // Files the agent already has in main's version: not sent again (less time in which a new edit could be overwritten).
    const current = new Set<string>()
    if (stageable.length > 0) {
      // The changed files and every folder on their way (from the stageable root down), without folder contents: a
      // file of the agent where main now has a folder, or a folder where main has a file, is the agent's too.
      const ancestors = new Set<string>()
      for (const p of stageable) {
        const spec = STAGEABLE.find((s) => p === s || p.startsWith(`${s}/`))!
        for (let a = posix.dirname(p); a.length >= spec.length && a !== '.'; a = posix.dirname(a)) ancestors.add(a)
      }
      const entries = await this.filesOf(id).read(this.dir(id), 'flat', [...stageable, ...ancestors])
      const files = new Map(entries.filter((e) => e.type === 'file').map((e) => [e.path, e.data]))
      const dirs = new Set(entries.filter((e) => e.type === 'dir').map((e) => e.path))
      const conflicts = [
        ...stageable.filter((p) => {
          if (dirs.has(p)) return true
          const mine = files.get(p) ?? null
          if (same(mine, this.blob(id, base, p))) return false
          if (same(mine, this.blob(id, head, p))) return (current.add(p), false)
          // A default cannot be deleted, only replaced: one the agent removed is no edit, and comes back.
          if (mine === null && this.overlay?.isDefaultIn(this.syncGit(id), base, p)) return false
          return true
        }),
        ...[...ancestors].filter((a) => files.has(a) && !same(files.get(a)!, this.blob(id, base, a))),
      ]
      if (conflicts.length > 0)
        throw new Error(
          `main changed ${conflicts.join(', ')}, which this chat also edited; discard the staged changes to take main's version`,
        )
    }
    // Always the list: a full reset here would drop the agent's edits made since the last read.
    await this.give(
      id,
      changed.filter((p) => !current.has(p)),
      head,
    )
    this.writeBase(id, head)
    this.log(`workspace ${id}: agent copy caught up with ${head.slice(0, 7)}`)
  }

  /** After a sync moved the private worktree from `before` (no overlay): the agent gets what changed. */
  private async refresh(id: string, before: string | null): Promise<void> {
    const after = this.head(id)
    if (after === before) return
    const changed = before && after ? this.changed(id, before, after) : null
    await this.give(id, changed === null || changed.length > REFRESH_MAX_PATHS ? 'all' : changed, after)
    this.writeBase(id, after)
  }

  /**
   * The agent's stageable files (under `paths`) into the private worktree, as data. Throws on anything not plain.
   * Returns the files read, by the agent's paths.
   */
  private async take(id: string, paths: readonly string[] = STAGEABLE): Promise<Set<string>> {
    this.ready(id)
    try {
      await this.catchUp(id)
      // The agent's copy is in step with HEAD now. When commits of the private worktree become edits, HEAD moves back, the files stay,
      // and the base goes with HEAD (beforeFold).
      await this.priv.foldCommits(id)
      const entries = await this.filesOf(id).read(this.dir(id), 'tree', paths)
      if (this.overlay)
        this.applyToCompany(
          id,
          paths.map((p) => this.companyPath(p)),
          entries,
        )
      else {
        applyEntries(this.priv.dir(id), paths, entries)
        // The company's git control files are not in the agent's copy: that they are missing there is no deletion.
        const control = (this.git(id, ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', ...paths]) as string)
          .split('\0')
          .filter((path) => path !== '' && isGitControlPath(path))
        if (control.length > 0) this.git(id, ['--literal-pathspecs', 'checkout', '-q', 'HEAD', '--', ...control])
      }
      return new Set(entries.filter((e) => e.type === 'file').map((e) => e.path))
    } catch (err) {
      // File names in the message come from the agent: one line, for the log and the chat.
      throw new Error(oneLine((err as Error).message))
    }
  }

  private companyPath(path: string): string {
    const company = this.overlay ? this.overlay.toCompany(path) : path
    if (company === null) throw new Error(`${path} has no place in the company folder`)
    return company
  }

  private agentPath = (path: string): string => this.overlay?.toAgent(path) ?? path

  /** Puts the agent's files in the private worktree: at the company's paths, without the defaults the agent did not change. */
  private applyToCompany(id: string, paths: readonly string[], entries: readonly TarEntry[]): void {
    // The base, not the defaults on disk now: a default that changed a moment ago is still the old one in the agent's copy.
    const base = this.readBase(id)
    if (!base) throw new Error('the agent copy has no known base commit')
    const given = parseTree(this.git(id, ['ls-tree', '-r', '-z', '--full-tree', base]) as string)
    const tracked = parseTree(this.git(id, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD']) as string)
    const company = this.overlay!.plainFiles(this.syncGit(id), 'HEAD')
    const out: TarEntry[] = []
    for (const e of entries) {
      // Folders come with their files; git keeps no empty ones.
      if (e.type === 'dir') continue
      const path = this.companyPath(e.path)
      const was = given.get(e.path)
      if (was && !company.has(path) && was.id === blobId(e.data, was.id)) continue
      out.push({ ...e, path })
    }
    // A symlink on the way (a job's folder under a linked `knowledge`) would take the files out of the worktree.
    for (const folder of paths.flatMap(parents))
      if (lstatSync(join(this.priv.dir(id), folder), { throwIfNoEntry: false })?.isSymbolicLink())
        throw new Error(`${folder} is a symlink in the company folder`)
    applyEntries(this.priv.dir(id), paths, out)
    // The company's symlinks and git control files never reach the agent's copy: that they are missing there is no deletion.
    const taken = (path: string) => out.some((e) => e.path === path || e.path.startsWith(`${path}/`))
    const links = [...tracked]
      .filter(
        ([path, entry]) =>
          (entry.mode === '120000' || isGitControlPath(path)) && paths.some((p) => path === p || path.startsWith(`${p}/`)) && !taken(path),
      )
      .map(([path]) => path)
    if (links.length > 0) this.git(id, ['--literal-pathspecs', 'checkout', '-q', 'HEAD', '--', ...links])
  }

  /** The staged edits as the agent and staff see them: its paths, and an edited default against the default. */
  private viewStatus(id: string): StagedFile[] {
    // Both with the defaults the agent's copy has: one that changes right now is not the chat's edit.
    const from = this.readBase(id)
    const to = this.staged(id, from)
    if (!from || !to) throw new Error('the staged files could not be compared')
    const diff = (...args: string[]): string =>
      this.git(id, ['--literal-pathspecs', 'diff', '--no-renames', '--no-ext-diff', '--no-textconv', ...args]) as string
    const shown = (path: string): string => {
      try {
        return clipDiff(diff(from, to, '--', path))
      } catch (err) {
        return largeDiff(err)
      }
    }
    const counts = parseNumstat(diff('--numstat', '-z', from, to, '--', ...STAGEABLE))
    const names = diff('--name-status', '-z', from, to, '--', ...STAGEABLE)
      .split('\0')
      .filter(Boolean)
    const all = () => {
      try {
        return diff(from, to, '--', ...STAGEABLE)
      } catch (err) {
        return largeDiff(err)
      }
    }
    // One command for all of them, as in `Workspaces`.
    const texts = names.length > 2 ? diffsOf(all(), names.length / 2) : null
    const out: StagedFile[] = []
    for (let i = 0; i + 1 < names.length; i += 2) {
      const status: StagedStatus = names[i] === 'A' ? 'added' : names[i] === 'D' ? 'deleted' : 'modified'
      const path = names[i + 1]!
      out.push({ path, status, ...(counts[path] ?? { additions: 0, deletions: 0 }), diff: texts?.[i / 2] ?? shown(path) })
    }
    return out
  }

  /** A check written for the agent's folder, run on one: the merged files in a folder of their own, removed after. */
  private checkMerged(id: string, files: StagedFile[], check: NonNullable<PublishRequest['check']>): string | null {
    const dir = mkdtempSync(join(tmpdir(), 'madison-check-'))
    try {
      applyEntries(dir, [], readTar(this.packView(id, STAGEABLE, this.staged(id, this.readBase(id))), 'any'))
      return check(
        dir,
        files.map((f) => ({ ...f, path: this.agentPath(f.path) })),
      )
    } catch (err) {
      return `the files could not be checked: ${oneLine((err as Error).message, 300)}`
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  /** The defaults the agent's copy really has: those of its base, without the ones it deleted. Undefined without an overlay. */
  private layerIn(id: string, files: ReadonlySet<string>): Tree | undefined {
    const base = this.overlay && this.readBase(id)
    if (!this.overlay || !base) return undefined
    const stageable = (path: string) => STAGEABLE.some((s) => path === s || path.startsWith(`${s}/`))
    return new Map([...this.overlay.layerOf(this.syncGit(id), base)].filter(([path]) => !stageable(path) || files.has(path)))
  }

  private inAgentPaths = (result: CommitResult): CommitResult => ({ ...result, files: result.files.map(this.agentPath) })

  /**
   * The conversation's private worktree (created from origin/main when missing) and the agent's workspace, filled from
   * it when missing or without a base. Synchronous, like Workspaces.ensure: the CLI starts in it right away.
   */
  ensure(id: string): string {
    this.priv.ensure(id)
    const ws = this.dir(id)
    // No base means no complete copy (a first start, or an unpack that failed half way): it is made again.
    // With a base the copy is there: no agent script on the event loop (the CLI's cd fails visibly if it is gone).
    if (!this.readBase(id)) {
      const aside = this.overlay && this.filesOf(id).setAside?.(ws)
      if (aside) this.log(`workspace ${id}: the git worktree from before is in ${aside}, with any edits it had`)
      const head = this.head(id)
      this.filesOf(id).writeSync(ws, this.pack(id, 'all', head), 'all')
      this.writeBase(id, head)
      this.log(`workspace ${id}: agent copy made`)
    }
    return ws
  }

  /** Takes the agent's edits in, brings the private worktree up to origin/main (Workspaces.sync), gives the result back. */
  sync(id: string): Promise<void> {
    return this.serial(id, async () => {
      try {
        await this.take(id)
      } catch (err) {
        // The edits stay in the agent's copy; the private worktree is not updated over them.
        this.log(`workspace ${id}: not updated to origin/main: ${oneLine((err as Error).message, 300)}`)
        return
      }
      // The agent's copy was just read against its base, so the base is what it holds without its edits.
      const before = this.readBase(id)
      await this.priv.sync(id)
      // A failure leaves the base behind: the next read catches up first. With an overlay always the checked catch-up: a
      // default can have changed under an edit just now, which a change of main cannot (the fast-forward refuses that).
      await (this.overlay ? this.catchUp(id) : this.refresh(id, before)).catch((err: Error) =>
        this.log(`workspace ${id}: agent copy not refreshed: ${oneLine(err.message, 300)}`),
      )
    })
  }

  /** The version is of what a publish would commit, in the private worktree: it says the same of the files as the agent sees them. */
  stagedSet(id: string): Promise<StagedSet> {
    return this.serial(id, async () => {
      await this.take(id)
      const set = await this.priv.stagedSet(id)
      return this.overlay ? { ...set, files: this.viewStatus(id) } : set
    })
  }

  /** Its files only. */
  async status(id: string): Promise<StagedFile[]> {
    return (await this.stagedSet(id)).files
  }

  /** Never throws: a refused handoff (a symlink, say) is the result's `refused`, so the chat keeps its files and the person can discard them. */
  approve(id: string, opts: { userEmail: string | null; seen: string }): Promise<CommitResult> {
    return this.serial(id, async () => {
      let files: Set<string>
      try {
        files = await this.take(id)
      } catch (err) {
        const text =
          'Madison could not read the files of this chat, so nothing was published. Discard the staged changes, then ask Madison to make them again.'
        const { text: refused } = reportError({ where: `workspace ${id}: commit refused`, error: err, text, log: (line) => this.log(line) })
        return { sha: null, files: [], pushed: false, refused }
      }
      // What was just read from the agent, as a commit: once the commit is made and rebased, this is the base the
      // agent copy reflects (its own edits included), so the catch-up below sees only what main brought in.
      const before = this.commit(id)
      const read = this.snapshot(id, this.layerIn(id, files))
      const result = this.inAgentPaths(await this.priv.approve(id, opts))
      // HEAD can also have moved back (main was rewritten): the edits are edits still, and the base is right already (beforeFold).
      const after = this.commit(id)
      if (read && after !== before && !this.isBefore(id, after, before)) this.writeBase(id, read)
      // A new turn may have started during a slow commit and push, so this is a checked catch-up, not a blind refresh:
      // a file the agent changed since it was read stays, and is a conflict if main changed it too.
      await this.catchUp(id).catch((err: Error) => this.log(`workspace ${id}: agent copy not refreshed: ${oneLine(err.message, 300)}`))
      return result
    })
  }

  /** Never throws: a refused handoff is the result's `refused`, and nothing is published. */
  publish(key: string, req: PublishRequest): Promise<CommitResult> {
    return this.serial(key, async () => {
      try {
        await this.take(key, req.paths)
      } catch (err) {
        const refused = oneLine((err as Error).message)
        this.log(`workspace ${key}: not published: ${refused}`)
        return { sha: null, files: [], pushed: false, refused }
      }
      if (!this.overlay) return this.priv.publish(key, req)
      const { check } = req
      return this.inAgentPaths(
        await this.priv.publish(key, {
          ...req,
          paths: req.paths.map((p) => this.companyPath(p)),
          subject: (files) => req.subject(files.map(this.agentPath)),
          ...(check ? { check: (_dir: string, files: StagedFile[]) => this.checkMerged(key, files, check) } : {}),
        }),
      )
    })
  }

  /** Drops the staged edits here and in the agent's copy, which is then in step with the private worktree again. */
  reject(id: string): Promise<string[]> {
    return this.serial(id, async () => {
      let files: string[] = []
      let base: string | null = null
      this.ready(id)
      // The base as the agent's copy has it: the discard can move HEAD back, and the base with it (beforeFold).
      try {
        await this.take(id)
        base = this.readBase(id)
        files = await this.priv.discard(id)
      } catch (err) {
        // What the agent wrote, plain or not, is dropped: no need to read it.
        this.log(`workspace ${id}: discarding without a list: ${oneLine((err as Error).message, 300)}`)
        base ??= this.readBase(id)
        await this.priv.discard(id).catch(() => [])
      }
      const head = this.head(id)
      const behind = !base ? null : head && base !== head ? this.changed(id, base, head) : []
      // No known base (or one no longer in the repository): the whole copy is reset, scratch files too.
      await this.give(id, behind ? [...new Set([...STAGEABLE, ...behind])] : 'all', head)
      this.writeBase(id, head)
      // To main only now, and as a checked catch-up: the next turn can write while the remote answers.
      await this.priv.sync(id)
      await this.catchUp(id).catch((err: Error) => this.log(`workspace ${id}: agent copy not refreshed: ${oneLine(err.message, 300)}`))
      return files.map(this.agentPath)
    })
  }

  /** Removes the private worktree, its base, and the agent's copy as the agent. */
  remove(id: string): Promise<void> {
    return this.serial(id, async () => {
      try {
        await this.priv.remove(id)
      } finally {
        rmSync(this.basePath(id), { force: true })
        await this.filesOf(id).remove(this.dir(id))
      }
    })
  }

  /** remove(), and the CLI's conversation files: the agent's as the agent, the copy from before `AGENT_USER` was set directly. */
  async purge(id: string): Promise<void> {
    const cwd = this.dir(id)
    const errors: Error[] = []
    await this.remove(id).catch((err: Error) => errors.push(err))
    await this.files.remove(transcriptsDirOf(this.transcriptsRoot, cwd)).catch((err: Error) => errors.push(err))
    if (this.oldTranscriptsRoot) {
      const old = transcriptsDirOf(this.oldTranscriptsRoot, cwd)
      if (existsSync(old)) rmSync(old, { recursive: true, force: true })
    }
    if (errors.length > 0) throw errors[0]
    this.log(`workspace ${id}: conversation files removed`)
  }
}

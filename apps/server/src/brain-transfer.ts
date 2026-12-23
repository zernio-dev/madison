// The export and the import of the company brain: the files of the company folder as one zip, and a zip back into it.
// A self-hosted Madison only (app.ts). The web app has the folder read-only, so the zip goes through this service, which
// writes and commits the folder for it (as for the company's name). The agent has no way here: the routes need the
// service's token, and its shell may not name this service (guard.ts).
//
// What is "the brain" here: every regular file of the folder, with no hidden part in its path (no `.git`, no `.env`, no
// `.claude`) and not ignored by git. A link is never followed, never exported, and never written by an import.

import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  linkSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { promisify } from 'node:util'
import { isMap, parseDocument } from 'yaml'
import { SAFE_GIT } from './agent-workspaces.ts'
import { gitReason, workspaceOf, type Exclusive } from './company-accounts.ts'
import { LOCAL_MAIN, type Overlay } from './overlay.ts'
import { COMMIT_AUTHOR, type GitExec } from './staging.ts'
import { readZip, writeZip, ZIP_LIMITS, ZipError, type ZipFile, type ZipInput, type ZipLimits } from './zip.ts'

const SETTINGS = 'madison.yaml'
/** The start of the subject of every import commit: an undo takes back only such a commit. */
const IMPORT_SUBJECT = 'brain: import of a zip'
/** The most entries that one walk of the folder looks at: past this the folder is not a brain that this page can move. */
const MAX_WALK = 50_000

const execFileAsync = promisify(execFile)
/** No hook of the company folder runs here, whoever put it there. */
const safeGit: GitExec = async (cwd, args) =>
  (await execFileAsync('git', [...SAFE_GIT, ...args], { cwd, encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024 })).stdout

/** An import or an export that cannot be done, with the reason for the person. `state`: the folder is the reason, not the zip. */
export class TransferError extends Error {
  state: boolean
  constructor(message: string, { state = false }: { state?: boolean } = {}) {
    super(message)
    this.state = state
  }
}

export type ImportMode = 'merge' | 'replace'

/** What an import would do. The lists are paths with `/`, sorted. */
export type ImportPlan = {
  /** The files that the import takes from the zip. */
  files: number
  added: string[]
  changed: string[]
  unchanged: number
  /** What Replace removes: the files here that the zip does not have. Merge keeps them. */
  removed: string[]
  /** Entries of the zip that the import leaves out: hidden ones (`.git`, `.env`, `__MACOSX`) and ones that git ignores here. */
  skipped: string[]
  /** The id stays the one here. `zipId`: the zip has another one, which is not taken. */
  workspace: { id: string; zipId: string | null; name: string | null; zipName: string | null }
  /** Why Merge cannot take this zip (a file here is a folder in the zip, and only Replace removes it), or null. */
  mergeConflict: string | null
  /** The madison.yaml that the import writes (with the id of here), or null when the zip has none: the one here stays. */
  settings: string | null
  /** The zip and the folder as they were: the import is done only while both are the same. */
  token: string
}

export type ImportResult = {
  /** The commit of the import in the company folder; null when nothing changed. */
  commit: string | null
  added: number
  changed: number
  removed: number
  /** madison.yaml changed: Madison reads it at its start. */
  settingsChanged: boolean
}

const isHidden = (name: string) => name.startsWith('.')
/** A path the brain does not have: a hidden part, or the folder that a Mac adds to a zip. */
const outOfBrain = (path: string) => path.split('/').some(isHidden) || path === '__MACOSX' || path.startsWith('__MACOSX/')
/** A file of settings that can hold a secret, even with a name that is not hidden (`production.env`). */
const isEnvFile = (path: string) => /(^|\/)[^/]*\.env(\.[^/]*)?$/i.test(path)

type Git = (...args: string[]) => Promise<string>
type Found = { kind: 'file' | 'link' | 'folder' | 'other'; size: number; modified: Date }

/** The type of a path inside the folder, with no link followed; null when there is nothing. */
function kindOf(full: string): Found | null {
  let stats: ReturnType<typeof lstatSync>
  try {
    stats = lstatSync(full, { throwIfNoEntry: false })
  } catch (err) {
    // A file on the way: there is nothing at this path.
    if ((err as NodeJS.ErrnoException).code === 'ENOTDIR') return null
    throw err
  }
  if (!stats) return null
  const kind = stats.isSymbolicLink() ? 'link' : stats.isDirectory() ? 'folder' : stats.isFile() ? 'file' : 'other'
  return { kind, size: stats.size, modified: stats.mtime }
}

/**
 * The open file is the one at `full`, a path under the real `root` with no link on the way (the scan saw none): on Linux by the
 * kernel's own answer, the exact path; else by the real path as it is now, inside the folder and with no hidden part.
 */
function isOwnOpenFile(fd: number, root: string, full: string): boolean {
  try {
    return readlinkSync(`/proc/self/fd/${fd}`) === full
  } catch {
    const real = realpathSync(full)
    // And the file at that path now is the open one: a folder swapped for a link and back meanwhile is seen here.
    const open = fstatSync(fd)
    const now = lstatSync(real, { throwIfNoEntry: false })
    if (!now || now.dev !== open.dev || now.ino !== open.ino) return false
    return (
      real.startsWith(root + sep) &&
      !real
        .slice(root.length + 1)
        .split(sep)
        .some(isHidden)
    )
  }
}

/**
 * The bytes of a regular file of the folder `root`, read with no link followed; a file that is not one any more is refused.
 * O_NOFOLLOW guards the last name only: a folder on the way that became a link since the scan shows in where the file is.
 */
function readOwnFile(root: string, full: string, limit: number): Buffer {
  const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!isOwnOpenFile(fd, root, full)) throw new TransferError('a file of the brain is not where the scan saw it any more')
    const stats = fstatSync(fd)
    if (!stats.isFile()) throw new TransferError('a file of the brain is not a regular file any more')
    if (stats.size > limit) throw new TransferError(`a file of the brain is bigger than ${Math.round(limit / 1024 / 1024)} MB`)
    const buffer = Buffer.alloc(stats.size)
    let length = 0
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, length)
      if (read === 0) break
      length += read
    }
    return buffer.subarray(0, length)
  } finally {
    closeSync(fd)
  }
}

/** Errors of a file system that has no hard links (FAT, exFAT, some network and FUSE mounts). */
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK'])

/**
 * Moves the new file `source` to `target`, where nothing may be. A hard link fails when something is there, in one step, where
 * a rename would replace it; the source goes after. Where the file system has no hard links, the check and the rename are two
 * steps, as git does it. Throws, with nothing moved, when something is there.
 */
function moveInNew(source: string, target: string): void {
  try {
    linkSync(source, target)
  } catch (err) {
    if (!NO_HARD_LINKS.has((err as NodeJS.ErrnoException).code ?? '')) throw err
    if (kindOf(target)) throw new Error(`${target} is there since the plan`)
    renameSync(source, target)
    return
  }
  // The target is ours from here: a source that does not go only leaves a file in the import's own folder.
  try {
    unlinkSync(source)
  } catch {
    // Removed with the staging folder.
  }
}

/** The largest madison.yaml of a zip: it is read as YAML, which takes far more memory and time than its text. */
const SETTINGS_BYTES = 256 * 1024

/** A zip with every file under one folder, which has the settings or CLAUDE.md: that folder is the brain, as `zip -r x company` makes it. */
function withoutTopFolder(paths: string[]): string | null {
  const tops = new Set(paths.map((path) => path.split('/')[0]))
  if (tops.size !== 1 || paths.some((path) => !path.includes('/'))) return null
  const [top] = [...tops]
  return paths.includes(`${top}/${SETTINGS}`) || paths.includes(`${top}/CLAUDE.md`) ? `${top}/` : null
}

/**
 * The zip's madison.yaml with the id of here, and nothing else changed (the comments stay). The text is the zip's own when its
 * id is already the one here. Refused when it is not a map of settings.
 */
export function keepWorkspaceId(text: string, id: string): { text: string; zipId: string | null; zipName: string | null } {
  const doc = parseDocument(text)
  if (doc.errors.length > 0) throw new ZipError(`${SETTINGS} in the zip is not valid YAML`)
  if (!isMap(doc.contents)) throw new ZipError(`${SETTINGS} in the zip holds no settings`)
  let workspace = doc.get('workspace')
  if (workspace !== undefined && workspace !== null && !isMap(workspace))
    throw new ZipError(`workspace in ${SETTINGS} of the zip is not a map`)
  const zipId = isMap(workspace) && typeof workspace.get('id') === 'string' ? (workspace.get('id') as string) : null
  const zipName = isMap(workspace) && typeof workspace.get('name') === 'string' ? (workspace.get('name') as string) : null
  if (zipId === id) return { text, zipId, zipName }
  if (!isMap(workspace)) {
    doc.set('workspace', doc.createNode({}))
    workspace = doc.get('workspace')
  }
  ;(workspace as { set: (key: string, value: string) => void }).set('id', id)
  return { text: doc.toString({ lineWidth: 0 }), zipId, zipName }
}

/** The line of CLAUDE.md that names the workspace for the agent's database queries, as scripts/setup writes it. */
const CLAUDE_ID_LINE = /^(Workspace id in Madison's database: `)[^`\n]*(`[ \t\r]*)$/m

/** The zip's CLAUDE.md with the id of here on its workspace line, as madison.yaml keeps it; the text as it is without that line. */
export function keepClaudeWorkspaceId(text: string, id: string): string {
  return text.replace(CLAUDE_ID_LINE, (_line, start: string, end: string) => `${start}${id}${end}`)
}

/** The export and the import for one company folder. */
export class BrainTransfer {
  private dir: string
  private exec: GitExec
  private log: (msg: string) => void
  private exclusive: Exclusive
  private local: boolean
  private limits: ZipLimits

  /** `local`: the folder has no remote, so the commit on its own `main` is all. Else the import is pushed to its origin. */
  constructor(
    dir: string,
    log: (msg: string) => void,
    {
      exec = safeGit,
      exclusive,
      local = false,
      limits = ZIP_LIMITS,
    }: { exec?: GitExec; exclusive: Exclusive; local?: boolean; limits?: ZipLimits },
  ) {
    this.dir = dir
    this.exec = exec
    this.log = log
    this.exclusive = exclusive
    this.local = local
    this.limits = limits
  }

  /** The real path of the folder: every path below is joined to it, and a link on the way is refused. */
  private root(): string {
    return realpathSync(this.dir)
  }

  private git(root: string): Git {
    return (...args) => this.exec(root, args)
  }

  /** What git ignores here: paths, and folders with a `/` at the end. */
  private async ignored(git: Git): Promise<(path: string) => boolean> {
    let out: string
    try {
      out = await git('ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory')
    } catch (err) {
      this.log(`company folder: git cannot list what it ignores: ${gitReason(err)}`)
      throw new TransferError('git cannot read the company folder. The log of the agent service says why', { state: true })
    }
    const paths = new Set<string>()
    const folders: string[] = []
    for (const path of out.split('\0').filter(Boolean)) {
      if (path.endsWith('/')) folders.push(path)
      else paths.add(path)
    }
    return (path) => paths.has(path) || folders.some((folder) => path.startsWith(folder))
  }

  /** Which of `paths` git ignores here (`git check-ignore`), whether they are there or not. */
  private async ignoredPaths(git: Git, paths: string[]): Promise<Set<string>> {
    const found = new Set<string>()
    // In parts, for the length of a command line.
    for (let start = 0; start < paths.length; start += 200) {
      let out: string
      try {
        // One path a line (-z needs stdin). With quotePath off, only a name with `"` comes quoted: the zip has no control
        // character and no backslash in a path.
        out = await git('-c', 'core.quotePath=false', 'check-ignore', '--', ...paths.slice(start, start + 200))
      } catch (err) {
        // Exit 1: none of them is ignored.
        const { code, status, stdout } = err as { code?: unknown; status?: unknown; stdout?: unknown }
        if (code !== 1 && status !== 1) {
          this.log(`company folder: git cannot say what it ignores: ${gitReason(err)}`)
          throw new TransferError('git cannot read the company folder. The log of the agent service says why', { state: true })
        }
        out = typeof stdout === 'string' ? stdout : ''
      }
      for (const line of out.split('\n').filter(Boolean)) found.add(line.startsWith('"') ? (JSON.parse(line) as string) : line)
    }
    return found
  }

  /**
   * The files of the brain here, with no link followed: regular files and links, by path. Hidden names and what git ignores
   * are left out; so are the folders deeper than a zip may go.
   */
  private walk(root: string, ignored: (path: string) => boolean): Map<string, Found> {
    const found = new Map<string, Found>()
    const queue: Array<{ folder: string; prefix: string; depth: number }> = [{ folder: root, prefix: '', depth: 0 }]
    let examined = 0
    for (let next = queue.shift(); next; next = queue.shift()) {
      for (const entry of readdirSync(next.folder, { withFileTypes: true })) {
        examined += 1
        if (examined > MAX_WALK) throw new TransferError(`the company folder has more than ${MAX_WALK} entries`, { state: true })
        if (isHidden(entry.name)) continue
        const path = next.prefix + entry.name
        if (ignored(path) || ignored(`${path}/`)) continue
        const full = join(next.folder, entry.name)
        if (entry.isDirectory()) {
          if (next.depth + 1 < this.limits.depth) queue.push({ folder: full, prefix: `${path}/`, depth: next.depth + 1 })
          continue
        }
        const kind = kindOf(full)
        if (kind && (kind.kind === 'file' || kind.kind === 'link')) found.set(path, kind)
      }
    }
    return found
  }

  // ---- export

  /**
   * The files to export, checked against the limits of a zip first, so that the download does not stop half way. Hidden files,
   * what git ignores, links and files of settings (`*.env`) are left out.
   */
  async exportList(): Promise<{ name: string; files: Array<{ path: string; size: number; modified: Date }> }> {
    const root = this.root()
    const files = [...this.walk(root, await this.ignored(this.git(root))).entries()]
      .filter(([path, found]) => found.kind === 'file' && !isEnvFile(path))
      .map(([path, found]) => ({ path, size: found.size, modified: found.modified }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    const total = files.reduce((sum, file) => sum + file.size, 0)
    const big = files.find((file) => file.size > this.limits.fileBytes)
    if (big)
      throw new TransferError(`${big.path} is bigger than ${Math.round(this.limits.fileBytes / 1024 / 1024)} MB, too big for an export`, {
        state: true,
      })
    if (files.length > this.limits.files)
      throw new TransferError(`the brain has more than ${this.limits.files} files, too many for one export`, { state: true })
    if (total > this.limits.totalBytes)
      throw new TransferError(`the brain is more than ${Math.round(this.limits.totalBytes / 1024 / 1024)} MB, too big for one export`, {
        state: true,
      })
    const id = workspaceOf(readOwnFile(root, join(root, SETTINGS), this.limits.fileBytes).toString('utf8')).id
    const name = `${
      id
        .replace(/[^a-z0-9_-]+/gi, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'company'
    }-brain.zip`
    return { name, files }
  }

  /** The zip of the brain, one file after the other. A file that became a link or a folder meanwhile stops it. */
  async *exportZip(files: Array<{ path: string; modified: Date }>): AsyncGenerator<Buffer> {
    const root = this.root()
    const limit = this.limits.fileBytes
    function* inputs(): Generator<ZipInput> {
      for (const { path, modified } of files) yield { path, modified, data: readOwnFile(root, join(root, ...path.split('/')), limit) }
    }
    yield* writeZip(inputs())
  }

  // ---- import

  /** What the import of `zip` would do, without a change. Refused when the zip or the folder is not right. */
  preview(zip: Buffer): Promise<ImportPlan> {
    return this.exclusive(async () => (await this.plan(zip, this.git(this.root()))).plan)
  }

  /** The import, as `preview` showed it (`token`). Written all or not at all, then one commit. */
  apply(zip: Buffer, mode: ImportMode, token: string): Promise<ImportResult> {
    return this.exclusive(() => this.applyNow(zip, mode, token))
  }

  /** The folder can take an import: on main, and no file of the brain with changes that are not committed (the import would mix them in). */
  private async checkFolder(git: Git): Promise<void> {
    const branch = await git('rev-parse', '--abbrev-ref', 'HEAD').catch((err: unknown) => {
      this.log(`company folder: git cannot read the branch: ${gitReason(err)}`)
      throw new TransferError('git cannot read the company folder. The log of the agent service says why', { state: true })
    })
    if (branch.trim() !== 'main') throw new TransferError('the company folder is not on its main branch', { state: true })
    const status = (await git('status', '--porcelain=v1', '-z', '--untracked-files=all')).split('\0')
    for (let index = 0; index < status.length; index += 1) {
      const line = status[index]!
      if (line.length < 4) continue
      const path = line.slice(3)
      // A rename names the old path next.
      if (line[0] === 'R' || line[0] === 'C') index += 1
      // Staged, even a hidden file: the commit of the import is the whole index, so it must hold nothing else.
      const staged = line[0] !== ' ' && line[0] !== '?' && line[0] !== '!'
      if (staged || !outOfBrain(path))
        throw new TransferError(
          `${path} in the company folder has changes that are not committed. Commit them first, so that the import can be undone with git`,
          {
            state: true,
          },
        )
    }
  }

  private async plan(zip: Buffer, git: Git): Promise<{ plan: ImportPlan; take: Map<string, ZipFile>; root: string }> {
    const root = this.root()
    await this.checkFolder(git)
    const settingsHere = kindOf(join(root, SETTINGS))
    if (settingsHere?.kind !== 'file') throw new TransferError(`${SETTINGS} of the company folder is not a regular file`, { state: true })
    const id = workspaceOf(readOwnFile(root, join(root, SETTINGS), this.limits.fileBytes).toString('utf8'))
    let entries: ZipFile[]
    try {
      entries = readZip(zip, this.limits)
    } catch (err) {
      if (err instanceof ZipError) throw new TransferError(err.message)
      throw err
    }
    const top = withoutTopFolder(entries.filter((entry) => !outOfBrain(entry.path)).map((entry) => entry.path))
    const ignored = await this.ignored(git)
    const here = this.walk(root, ignored)
    const take = new Map<string, ZipFile>()
    const skipped: string[] = []
    const candidates = entries.map((entry) => ({
      entry,
      path: top && entry.path.startsWith(top) ? entry.path.slice(top.length) : entry.path,
    }))
    // A folder on the way that is a link here is refused before git looks (git refuses a path beyond a link).
    for (const { path } of candidates) {
      if (outOfBrain(path) || ignored(path)) continue
      const parts = path.split('/')
      for (let depth = 1; depth < parts.length; depth += 1)
        if (kindOf(join(root, ...parts.slice(0, depth)))?.kind === 'link')
          throw new TransferError(
            `the folder ${parts.slice(0, depth).join('/')} of the brain is a link here, so the import cannot write in it`,
            {
              state: true,
            },
          )
    }
    // What git ignores here, also for a path that is not there yet: the import never adds what git would not keep.
    const ignoredToo = await this.ignoredPaths(
      git,
      candidates.filter(({ path }) => !outOfBrain(path) && !ignored(path)).map(({ path }) => path),
    )
    for (const { entry, path } of candidates) {
      // A file here that git ignores is not in git: an import must not change what git cannot give back.
      if (outOfBrain(path) || ignored(path) || ignoredToo.has(path)) {
        skipped.push(entry.path)
        continue
      }
      const kind = kindOf(join(root, ...path.split('/')))?.kind
      if (kind === 'folder') throw new TransferError(`${path} is a folder here and a file in the zip`)
      if (kind === 'other') throw new TransferError(`${path} is a special file here, which the import does not replace`, { state: true })
      // On a folder that ignores letter case (a Mac, Windows), `Madison.yaml` is `madison.yaml`: a name that is not a file of
      // the scan but finds something here is refused, or the import would write over a file that it calls new.
      if (!here.has(path) && kind)
        throw new TransferError(
          `${path} in the zip names a file here that has other letters (case), is hidden from the brain, or is too deep`,
        )
      take.set(path, { ...entry, path })
    }
    if (take.size === 0) throw new TransferError('the zip has no file of a brain')

    // Every folder on the way must be a folder here, or be missing. A file on the way can only go when Replace removes it.
    const removed = [...here.keys()].filter((path) => !take.has(path) && path !== SETTINGS).sort()
    const removable = new Set(removed)
    let mergeConflict: string | null = null
    for (const path of take.keys()) {
      const parts = path.split('/')
      for (let depth = 1; depth < parts.length; depth += 1) {
        const folder = parts.slice(0, depth).join('/')
        const kind = kindOf(join(root, ...parts.slice(0, depth)))?.kind
        if (kind === undefined || kind === 'folder') continue
        if (kind === 'link')
          throw new TransferError(`the folder ${folder} of the brain is a link here, so the import cannot write in it`, { state: true })
        if (!removable.has(folder)) throw new TransferError(`${folder} is a file here and a folder in the zip`)
        mergeConflict ??= `${folder} is a file here and a folder in the zip: only Replace can take this zip`
      }
    }

    let settings: string | null = null
    let zipId: string | null = null
    let zipName: string | null = null
    const added: string[] = []
    const changed: string[] = []
    let unchanged = 0
    for (const [path, entry] of take) {
      let bytes = entry.read()
      if (path === SETTINGS) {
        if (bytes.length > SETTINGS_BYTES) throw new TransferError(`${SETTINGS} in the zip is over ${SETTINGS_BYTES / 1024} KB`)
        let text: string
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        } catch {
          throw new TransferError(`${SETTINGS} in the zip is not UTF-8 text`)
        }
        let kept: ReturnType<typeof keepWorkspaceId>
        try {
          kept = keepWorkspaceId(text, id.id)
        } catch (err) {
          if (err instanceof ZipError) throw new TransferError(err.message)
          throw err
        }
        settings = kept.text
        zipId = kept.zipId === id.id ? null : kept.zipId
        zipName = kept.zipName
        bytes = Buffer.from(kept.text, 'utf8')
      } else if (path === 'CLAUDE.md') {
        // A brain built elsewhere names another workspace there (the company-brain skill keeps the template's), and the
        // agent reads the id for its queries from that line: it keeps the id of here. A text that is not UTF-8 stays as it is.
        let text: string | null = null
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        } catch {
          text = null
        }
        const kept = text === null ? null : keepClaudeWorkspaceId(text, id.id)
        if (kept !== null && kept !== text) {
          const rewritten = Buffer.from(kept, 'utf8')
          bytes = rewritten
          take.set(path, { ...entry, size: rewritten.length, read: () => rewritten })
        }
      }
      const now = here.get(path)
      if (!now) added.push(path)
      else if (
        now.kind !== 'file' ||
        now.size !== bytes.length ||
        !readOwnFile(root, join(root, ...path.split('/')), bytes.length).equals(bytes)
      )
        changed.push(path)
      else unchanged += 1
    }
    const head = (await git('rev-parse', 'HEAD')).trim()
    const token = createHash('sha256').update(createHash('sha256').update(zip).digest('hex')).update(`:${head}`).digest('hex')
    return {
      root,
      take,
      plan: {
        files: take.size,
        added: added.sort(),
        changed: changed.sort(),
        unchanged,
        removed,
        skipped: skipped.sort(),
        workspace: { id: id.id, zipId, name: id.name, zipName },
        mergeConflict,
        settings,
        token,
      },
    }
  }

  /** A folder of this import, next to the company folder's git data when that is on the same disk (git never shows it), else hidden in the folder. */
  private async stagingFolder(root: string, git: Git): Promise<string> {
    const name = `madison-import-${randomUUID()}`
    try {
      const gitDir = (await git('rev-parse', '--absolute-git-dir')).trim()
      if (statSync(gitDir).dev === statSync(root).dev) return join(gitDir, name)
    } catch {
      // Falls through.
    }
    return join(root, `.${name}`)
  }

  /** With a remote: the commits that came from another computer go first, or the push of this change is refused. */
  private async takeRemoteFirst(git: Git): Promise<void> {
    if (this.local) return
    await this.checkFolder(git)
    await git('fetch', '-q', 'origin')
      .then(() => git('merge', '-q', '--ff-only', 'origin/main'))
      .catch((err: unknown) => {
        this.log(`company folder: the commits of the remote cannot come first: ${gitReason(err)}`)
        throw new TransferError('the company folder cannot take the commits of its remote first. The log of the agent service says why', {
          state: true,
        })
      })
  }

  /** The push of `made` when the folder has a remote. True when the remote has it, also after a push whose answer was lost. */
  private async pushed(git: Git, made: string): Promise<boolean> {
    if (this.local) return true
    try {
      await git('push', '-q', 'origin', `${made}:refs/heads/main`)
      return true
    } catch (err) {
      const there = await git('fetch', '-q', 'origin')
        .then(() => git('merge-base', '--is-ancestor', made, 'origin/main'))
        .then(
          () => true,
          () => false,
        )
      this.log(`company folder: the push of ${made.slice(0, 7)} ended with: ${gitReason(err)}${there ? ', but the remote has it' : ''}`)
      return there
    }
  }

  /**
   * Takes an import back, from the toast of the Brain page: one more commit, the revert of `commit`. Only while that import is
   * the last commit of main (nothing came after it, as the token of an import), and only a commit of an import. All or nothing.
   */
  undoImport(commit: string): Promise<{ commit: string; settingsChanged: boolean }> {
    return this.exclusive(() => this.undoNow(commit))
  }

  private async undoNow(commit: string): Promise<{ commit: string; settingsChanged: boolean }> {
    const root = this.root()
    const git = this.git(root)
    await this.takeRemoteFirst(git)
    await this.checkFolder(git)
    if ((await git('rev-parse', 'HEAD')).trim() !== commit)
      throw new TransferError('the brain changed since the import, so it cannot be undone here. Undo it with git in the company folder', {
        state: true,
      })
    const [author, subject] = (await git('log', '-1', '--format=%an <%ae>%x09%s', commit)).trim().split('\t')
    if (author !== COMMIT_AUTHOR || !subject?.startsWith(IMPORT_SUBJECT))
      throw new TransferError('the last commit of the company folder is not an import', { state: true })
    // What the import did, by path: A added, M changed, D removed (no rename: each path on its own).
    const lines = (await git('diff', '--no-renames', '--name-status', '-z', `${commit}^`, commit)).split('\0').filter(Boolean)
    const inImport: string[] = []
    const removedByImport: string[] = []
    for (let index = 0; index + 1 < lines.length; index += 2) (lines[index] === 'D' ? removedByImport : inImport).push(lines[index + 1]!)
    const staging = await this.stagingFolder(root, git)
    const back = join(staging, 'back')
    const message = `brain: undo the import ${commit.slice(0, 7)}`
    let made: string | null = null
    try {
      await git('revert', '--no-commit', commit)
      await git('commit', '-q', `--author=${COMMIT_AUTHOR}`, '-m', message)
      made = (await git('rev-parse', 'HEAD')).trim()
      if ((await git('rev-parse', `${made}^`)).trim() !== commit) throw new Error('another commit came between')
      if (!(await this.pushed(git, made))) throw new Error('the remote did not take the undo')
    } catch (err) {
      this.log(`company folder: the undo of ${commit.slice(0, 7)} is not committed: ${gitReason(err)}`)
      // Only this commit goes, and only while it is the last one.
      const undone =
        made === null ||
        (await git('update-ref', 'refs/heads/main', commit, made).then(
          () => true,
          () => false,
        ))
      if (!undone) {
        rmSync(staging, { recursive: true, force: true })
        throw new TransferError('the undo is committed, but git failed after that. Look at the last commit of the company folder', {
          state: true,
        })
      }
      // The files as the import left them: its own text where it wrote one, and no file where it removed one.
      try {
        await git('revert', '--quit').catch(() => {})
        await git('reset', '-q')
        if (inImport.length > 0) {
          mkdirSync(staging, { recursive: true, mode: 0o700 })
          writeFileSync(back, inImport.map((path) => `${path}\0`).join(''))
          await git('--literal-pathspecs', 'checkout', commit, `--pathspec-from-file=${back}`, '--pathspec-file-nul')
        }
        for (const path of removedByImport) rmSync(join(root, ...path.split('/')), { force: true })
      } catch (failure) {
        this.log(`company folder: the files of the import may not all be back: ${gitReason(failure)}`)
        throw new TransferError('git did not take the undo, and some files may have changed. Look at the company folder with git', {
          state: true,
        })
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
      throw new TransferError('git did not take the undo, and the brain is as the import left it. The log of the agent service says why', {
        state: true,
      })
    }
    rmSync(staging, { recursive: true, force: true })
    if (!this.local) await git('fetch', '-q', 'origin').catch(() => {})
    this.log(`company folder: ${message}`)
    return { commit: made, settingsChanged: inImport.includes(SETTINGS) || removedByImport.includes(SETTINGS) }
  }

  private async applyNow(zip: Buffer, mode: ImportMode, token: string): Promise<ImportResult> {
    const git = this.git(this.root())
    await this.takeRemoteFirst(git)
    const { plan, take, root } = await this.plan(zip, git)
    if (plan.token !== token)
      throw new TransferError('the zip or the brain changed since you looked. Choose the zip again', { state: true })
    if (mode === 'merge' && plan.mergeConflict) throw new TransferError(plan.mergeConflict)
    const removed = mode === 'replace' ? plan.removed : []
    const writes = [...plan.added, ...plan.changed]
    if (writes.length === 0 && removed.length === 0) return { commit: null, added: 0, changed: 0, removed: 0, settingsChanged: false }

    // Before any file moves: the commit below must have this one as its parent, and a failed read here changes nothing.
    const head = (await git('rev-parse', 'HEAD')).trim()
    const staging = await this.stagingFolder(root, git)
    const fresh = join(staging, 'new')
    const old = join(staging, 'old')
    /** What was done, to undo in the other order. */
    const undo: Array<() => void> = []
    const full = (path: string) => join(root, ...path.split('/'))
    /** Every folder on the way is a real folder of the folder (made when missing): a link put there since the plan is refused. */
    const folderFor = (path: string) => {
      const parts = path.split('/')
      for (let depth = 1; depth < parts.length; depth += 1) {
        const folder = join(root, ...parts.slice(0, depth))
        const kind = kindOf(folder)?.kind
        if (kind === 'folder') continue
        if (kind !== undefined) throw new Error(`${parts.slice(0, depth).join('/')} is not a folder any more`)
        mkdirSync(folder)
        undo.push(() => rmdirSync(folder))
      }
    }
    const changing = new Set(plan.changed)
    /** The paths for git, one list per command: a path that was a file and is a folder now must not be named to `git add`. */
    const written = join(staging, 'written')
    const gone = join(staging, 'removed')
    try {
      // 1. Every new text is written beside the folder: a zip that fails here changes nothing.
      mkdirSync(fresh, { recursive: true, mode: 0o700 })
      mkdirSync(old, { recursive: true, mode: 0o700 })
      writeFileSync(written, writes.map((name) => `${name}\0`).join(''))
      writeFileSync(gone, removed.map((name) => `${name}\0`).join(''))
      for (const path of writes) {
        const target = join(fresh, ...path.split('/'))
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, path === SETTINGS ? plan.settings! : take.get(path)!.read(), { flag: 'wx', mode: 0o644 })
      }
      // 2. Then each moves in place, in one step each; what was there moves aside. Removals first: a file can make room for a folder.
      for (const path of removed) {
        const aside = join(old, ...path.split('/'))
        mkdirSync(dirname(aside), { recursive: true })
        renameSync(full(path), aside)
        undo.push(() => {
          mkdirSync(dirname(full(path)), { recursive: true })
          renameSync(aside, full(path))
        })
      }
      for (const path of removed) {
        // The folders that the removals left empty go too, as git does not keep them.
        for (let folder = dirname(full(path)); folder !== root && folder.startsWith(root); folder = dirname(folder)) {
          try {
            rmdirSync(folder)
          } catch {
            break
          }
          undo.push(() => mkdirSync(folder, { recursive: true }))
        }
      }
      for (const path of writes) {
        folderFor(path)
        const source = join(fresh, ...path.split('/'))
        if (changing.has(path)) {
          const aside = join(old, ...path.split('/'))
          mkdirSync(dirname(aside), { recursive: true })
          renameSync(full(path), aside)
          undo.push(() => renameSync(aside, full(path)))
          renameSync(source, full(path))
        } else {
          // A new file must find nothing there, or its undo (unlink) would lose what was: a link fails when something is
          // there, in one step, where a rename would replace it.
          moveInNew(source, full(path))
        }
        undo.push(() => unlinkSync(full(path)))
      }
    } catch (err) {
      if (this.undo(undo, staging)) rmSync(staging, { recursive: true, force: true })
      if (err instanceof TransferError || err instanceof ZipError) throw new TransferError(err.message)
      this.log(`company folder: the import is not written: ${gitReason(err)}`)
      throw new TransferError('the import could not write the company folder, which is as it was. The log of the agent service says why', {
        state: true,
      })
    }

    // 3. One commit of exactly these paths, then the push when the folder has a remote. All or nothing.
    const subject = `${IMPORT_SUBJECT} (${mode}): ${plan.added.length} new, ${plan.changed.length} changed, ${removed.length} removed`
    let made: string | null = null
    try {
      // Never an empty list: no path names every path.
      if (removed.length > 0)
        await git('--literal-pathspecs', 'rm', '-q', '--cached', '--ignore-unmatch', `--pathspec-from-file=${gone}`, '--pathspec-file-nul')
      if (writes.length > 0) await git('--literal-pathspecs', 'add', '-f', `--pathspec-from-file=${written}`, '--pathspec-file-nul')
      // The index held nothing before (checkFolder), so it holds this import only.
      await git('commit', '-q', `--author=${COMMIT_AUTHOR}`, '-m', subject)
      made = (await git('rev-parse', 'HEAD')).trim()
      if ((await git('rev-parse', `${made}^`)).trim() !== head) throw new Error('another commit came between')
      if (!this.local) await git('push', '-q', 'origin', `${made}:refs/heads/main`)
    } catch (err) {
      // The remote can take a push whose answer is lost.
      if (
        made &&
        !this.local &&
        (await git('fetch', '-q', 'origin')
          .then(() => git('merge-base', '--is-ancestor', made!, 'origin/main'))
          .then(
            () => true,
            () => false,
          ))
      ) {
        this.log(`company folder: ${subject}; the remote has it, but the push ended with: ${gitReason(err)}`)
      } else {
        this.log(`company folder: the import is not committed: ${gitReason(err)}`)
        // Only this commit goes, and only while it is the last one.
        const undone =
          made === null ||
          (await git('update-ref', 'refs/heads/main', head, made).then(
            () => true,
            () => false,
          ))
        if (!undone) {
          rmSync(staging, { recursive: true, force: true })
          throw new TransferError('the import is committed, but git failed after that. Look at the last commit of the company folder', {
            state: true,
          })
        }
        const back = this.undo(undo, staging)
        // The index too: git add has the change in it.
        await git('reset', '-q').catch((failure: unknown) =>
          this.log(`company folder: git may still have the import as staged: ${gitReason(failure)}`),
        )
        if (back) rmSync(staging, { recursive: true, force: true })
        throw new TransferError('git did not take the import, and the company folder is as it was. The log of the agent service says why', {
          state: true,
        })
      }
    }
    rmSync(staging, { recursive: true, force: true })
    if (!this.local) await git('fetch', '-q', 'origin').catch(() => {})
    this.log(`company folder: ${subject}`)
    return {
      commit: made,
      added: plan.added.length,
      changed: plan.changed.length,
      removed: removed.length,
      settingsChanged: plan.changed.includes(SETTINGS) || plan.added.includes(SETTINGS),
    }
  }

  /** Takes every step back, the last one first. A step that fails is logged, and the others are still taken back. True when all are. */
  private undo(steps: Array<() => void>, staging: string): boolean {
    let failed = 0
    for (const step of steps.reverse()) {
      try {
        step()
      } catch (err) {
        failed += 1
        this.log(`company folder: a step of the import was not taken back: ${gitReason(err)}`)
      }
    }
    // With a step not taken back, the old files stay in the import's folder, for a person to find.
    if (failed > 0) this.log(`company folder: the files from before the import are in ${staging}`)
    return failed === 0
  }
}

/** Null where the settings are not a company folder of their own (as for the ad accounts): Madison's own checkout is changed by a deploy only. */
export function brainTransfer(
  overlay: Pick<Overlay, 'split' | 'companyDir' | 'mainRef'> | null | undefined,
  log: (msg: string) => void,
  exclusive: Exclusive,
): BrainTransfer | null {
  return overlay?.split && lstatSync(join(overlay.companyDir, SETTINGS), { throwIfNoEntry: false })
    ? new BrainTransfer(overlay.companyDir, log, { exclusive, local: overlay.mainRef === LOCAL_MAIN })
    : null
}

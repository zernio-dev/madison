// Learnings: Madison edits files under knowledge/ (and CLAUDE.md, assets, skills) during a chat. Each conversation
// works in its own git worktree of the repo, so its edits stay with the conversation, never block a deploy
// of the live checkout, and are always recoverable from git. After every turn the service reports what is
// staged (session.staged); a staff member then approves (commit as Madison, push to main) or rejects
// (reset the worktree) from the chat. Madison never runs git itself.

import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { PlainError, reportError } from '@madison/errors'
import { ALWAYS_LOADED_CAP, alwaysLoaded, MASTER, masterImports } from './always-loaded.ts'
import { AGENT_PATHS, isGitControlPath } from './agent-paths.ts'
import { LOCAL_MAIN, type Overlay, REMOTE_MAIN } from './overlay.ts'

const execFileAsync = promisify(execFile)

/**
 * Pathspecs that staged learnings may touch, in the agent's paths. Nothing else is ever committed. In a company folder
 * they are Overlay.companyPaths (`skills` for `.claude/skills`).
 */
export const STAGEABLE: readonly string[] = AGENT_PATHS

/** The author of the commits Madison makes: the one `scripts/setup` uses. */
export const COMMIT_AUTHOR = 'Madison <madison@localhost>'

/** Longest diff kept per file in a session.staged event. */
const DIFF_MAX = 20_000

export const clipDiff = (diff: string): string => (diff.length > DIFF_MAX ? `${diff.slice(0, DIFF_MAX)}\n… (truncated)` : diff)

/** The diff text of a file whose diff is over the limit of a git call: the file stays in the list, with its name and its counts. */
export const TOO_LARGE_TO_SHOW = 'This file is too large to show. Publish includes this change.'

/** What a git call's failure makes of one file's diff: too much output is a text, any other failure stays one. */
export function largeDiff(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || code === 'ENOBUFS') return TOO_LARGE_TO_SHOW
  throw err
}

/** The diff text of each of `count` changed files from one diff of them all; null when it has another number of parts. */
export function diffsOf(all: string, count: number): string[] | null {
  // Each line of a file has a sign before it, so no text in a file starts a part.
  const parts = all.split(/(?<=\n)(?=diff --git )/)
  return parts.length === count ? parts.map(clipDiff) : null
}

export type StagedStatus = 'modified' | 'added' | 'deleted'
export type StagedFile = { path: string; status: StagedStatus; additions: number; deletions: number; diff: string }
/** What a chat has staged. `version`: a person decides on the set that they saw, by it. */
export type StagedSet = { files: StagedFile[]; version: string }
/**
 * `refused`: why the change may not reach main; nothing was committed and the files are as they were. `changed`: because they are not the
 * ones of the version that was asked for.
 */
export type CommitResult = { sha: string | null; files: string[]; pushed: boolean; error?: string; refused?: string; changed?: true }
/** What staff read when the files are not the ones that they saw. */
export const STAGED_CHANGED = 'These files changed after you looked at them. Nothing was published. Look at them again'
/** What an unattended run asks to publish: only `paths`, at most `maxLines` changed lines, and only if `check` finds no problem. */
export type PublishRequest = {
  paths: string[]
  subject: (files: string[]) => string
  body: string
  maxLines: number
  /** The reason the change must not reach main, or null. Runs on the worktree before anything is committed. */
  check?: (dir: string, files: StagedFile[]) => string | null
}

export type GitExec = (cwd: string, args: string[]) => Promise<string>

/** A file name for the commit message and the log: on one line, whatever the agent put in it. */
const shownName = (path: string): string => path.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ')

/**
 * Git control files and folders (agent-paths.ts isGitControlPath) under `specs` of the worktree `dir`, and beside each
 * folder above them up to the top (a `.gitattributes` there acts on the specs too). Links are not followed.
 */
function gitControlFiles(dir: string, specs: readonly string[]): string[] {
  const out = new Set<string>()
  // A folder that is gone, or is a file or a link, has nothing in it; one that cannot be read is named, never its full path.
  const names = (path: string): string[] => {
    try {
      return lstatSync(join(dir, path)).isDirectory() ? readdirSync(join(dir, path)) : []
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return []
      throw new Error(`${shownName(path)} cannot be read (${code ?? 'error'})`)
    }
  }
  const walk = (path: string): void => {
    if (isGitControlPath(path)) return void out.add(path)
    for (const name of names(path)) walk(`${path}/${name}`)
  }
  const beside = (folder: string): void => {
    for (const name of names(folder)) {
      const path = folder === '.' ? name : `${folder}/${name}`
      // The top's own `.git` is the worktree's link to its repository, not a file of the chat.
      if (isGitControlPath(name) && path !== '.git') out.add(path)
    }
  }
  for (const spec of specs) {
    walk(spec)
    for (let up = dirname(spec); ; up = dirname(up)) {
      beside(up)
      if (up === '.') break
    }
  }
  return [...out]
}

/** The paths `git diff --raw -z` adds or changes that are git control files or gitlinks (mode 160000). */
export function addedControl(raw: string): string[] {
  const out: string[] = []
  const parts = raw.split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, newMode = '', , , status = ''] = parts[i]!.split(' ')
    const path = parts[i + 1]!
    if (status !== 'D' && (isGitControlPath(path) || newMode === '160000')) out.push(path)
  }
  return out
}

/** Subject line of a learn commit: the file names, at most three. */
export function commitSubject(files: string[]): string {
  const names = files.map((f) => basename(f))
  const shown = names.slice(0, 3).join(', ')
  return `learn: update ${shown}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`
}

/** What staff read when a change would take the files every chat loads over the cap. */
export const overCapMessage = (bytes: number): string =>
  `This change makes the instructions every chat loads ${bytes.toLocaleString('en-US')} bytes, over the limit of ${ALWAYS_LOADED_CAP.toLocaleString('en-US')}. Move detail into a file read on demand, then publish again.`

/** `git diff --raw -z --no-renames` to path and status. */
export function parseRaw(raw: string): { path: string; status: StagedStatus }[] {
  const files: { path: string; status: StagedStatus }[] = []
  const parts = raw.split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i]!.split(' ')[4]
    files.push({ path: parts[i + 1]!, status: status === 'D' ? 'deleted' : status === 'A' ? 'added' : 'modified' })
  }
  return files
}

/** The version of a staged set: of each file its path, its mode and its content, before and after. */
const versionOf = (raw: string): string => createHash('sha256').update(raw).digest('hex')

/** `git diff --numstat -z`; a rename counts for its new path. */
export function parseNumstat(out: string): Record<string, { additions: number; deletions: number }> {
  const counts: Record<string, { additions: number; deletions: number }> = {}
  const fields = out.split('\0')
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i]) continue
    const [a = '0', d = '0', ...rest] = fields[i]!.split('\t')
    const n = (v: string) => (v === '-' ? 0 : Number(v))
    let path = rest.join('\t')
    if (path === '') {
      path = fields[i + 2] ?? ''
      i += 2
    }
    counts[path] = { additions: n(a), deletions: n(d) }
  }
  return counts
}

/** Where the claude CLI keeps its conversation files: one folder per working directory, under its config folder. */
export const defaultTranscriptsRoot = (): string => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')

/** The folder of the CLI's conversation files for a working directory: the CLI names it after the path, with `-` for every other character. */
export const transcriptsDirOf = (root: string, cwd: string): string => join(root, cwd.replace(/[^a-zA-Z0-9]/g, '-'))

/** Moves a folder that may hold edits out of the way, next to where it was; returns its new path. */
export function setAside(dir: string): string {
  const aside = `${dir}.replaced-${Date.now()}`
  renameSync(dir, aside)
  return aside
}

/** Deletes what setAside() left of a folder. */
export function removeSetAside(dir: string): void {
  if (!existsSync(dirname(dir))) return
  for (const name of readdirSync(dirname(dir)))
    if (name.startsWith(`${basename(dir)}.replaced-`)) rmSync(join(dirname(dir), name), { recursive: true, force: true })
}

/** What SessionManager and JobRunner use: Workspaces here, or AgentWorkspaces (agent-workspaces.ts) with an agent user. */
export type WorkspaceStore = Pick<
  Workspaces,
  'dir' | 'drain' | 'ensure' | 'sync' | 'stagedSet' | 'approve' | 'publish' | 'reject' | 'remove' | 'purge' | 'exclusive'
>

/**
 * One git worktree per conversation under `root`, all attached to the live checkout at `repo` (with an overlay: the
 * company folder's repository; paths here are then that repository's, and AgentWorkspaces maps them).
 * Git runs one operation at a time: the worktrees share the repository and its remote refs.
 */
export class Workspaces {
  private chain: Promise<unknown> = Promise.resolve()
  private repo: string
  private root: string
  private exec: GitExec
  private config: readonly string[]
  private log: (msg: string) => void
  private transcriptsRoot: string
  private overlay: Overlay | null
  private stageable: readonly string[]
  /** The branch that learnings go to: `origin/main`, or the company folder's own `main` when it has no remote (overlay.ts). */
  private main: string
  private local: boolean
  /**
   * Called before HEAD of a worktree moves back (onMain), with the commit that it moves to: who keeps a base of its own for the worktree
   * (AgentWorkspaces) writes it first, so a stop in between loses no edit.
   */
  beforeFold: ((sessionId: string, commit: string) => void) | null = null

  /** `gitConfig`: `-c` options put before every git command (agent-workspaces.ts: these worktrees hold the agent's files). */
  constructor(
    repo: string,
    root: string,
    opts: {
      exec?: GitExec
      log?: (msg: string) => void
      transcriptsRoot?: string
      gitConfig?: readonly string[]
      overlay?: Overlay | null
    } = {},
  ) {
    this.repo = repo
    this.root = root
    this.overlay = opts.overlay ?? null
    this.stageable = this.overlay?.companyPaths ?? STAGEABLE
    this.main = this.overlay?.mainRef ?? REMOTE_MAIN
    this.local = this.main === LOCAL_MAIN
    this.transcriptsRoot = opts.transcriptsRoot ?? defaultTranscriptsRoot()
    this.exec =
      opts.exec ??
      (async (cwd, args) => {
        const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 })
        return stdout
      })
    this.log = opts.log ?? (() => {})
    const config = (this.config = opts.gitConfig ?? [])
    if (config.length > 0) {
      const exec = this.exec
      this.exec = (cwd, args) => exec(cwd, [...config, ...args])
    }
  }

  dir(sessionId: string): string {
    return join(this.root, sessionId)
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => {})
    return next
  }

  /** Runs `fn` while no git operation of the workspaces runs: for what else writes in the same repository (company-accounts.ts). */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.serial(fn)
  }

  /** Resolves once every queued git operation has finished (used at shutdown). */
  drain(): Promise<void> {
    return this.chain.then(() => {})
  }

  /**
   * The conversation's worktree, created from origin/main when missing. Synchronous: the CLI process is
   * started with it as cwd right away. A directory that is no longer a worktree is replaced; a worktree of another
   * repository (the company folder setting changed) is moved aside, or its learnings would be pushed there.
   */
  ensure(sessionId: string): string {
    const dir = this.dir(sessionId)
    const git = (args: string[]) =>
      execFileSync('git', [...this.config, '-C', this.repo, ...args], {
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    if (existsSync(join(dir, '.git'))) {
      if (!this.ofOtherRepository(dir)) return dir
      this.log(`workspace ${sessionId}: belongs to another repository, moved to ${setAside(dir)}`)
    }
    git(['worktree', 'prune'])
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    git(['worktree', 'add', '--quiet', '--detach', dir, this.main])
    this.log(`workspace ${sessionId}: created from ${this.main}`)
    return dir
  }

  private ofOtherRepository(dir: string): boolean {
    const common = (at: string) =>
      realpathSync(
        execFileSync('git', [...this.config, '-C', at, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
          encoding: 'utf8',
          timeout: 30_000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim(),
      )
    try {
      return common(dir) !== common(this.repo)
    } catch {
      // Not readable as a worktree: left as it is, and the next git command says why.
      return false
    }
  }

  /** Brings the worktree up to origin/main when that is a fast-forward; staged edits in the way keep it where it is. */
  sync(sessionId: string): Promise<void> {
    const dir = this.dir(sessionId)
    return this.serial(async () => {
      try {
        await this.toMain(dir)
      } catch (err) {
        this.log(`workspace ${sessionId}: not updated to ${this.main}: ${(err as Error).message.split('\n')[0]}`)
      }
    })
  }

  /**
   * With no remote, a person can rewrite `main` (an amend, a reset), which no fast-forward follows. What the chat published
   * before is in `main`, or the person took it out: the worktree goes to what `main` has now, with its staged edits.
   */
  private async toMain(dir: string): Promise<void> {
    await this.fetch(dir)
    if (this.local) await this.resetKeep(dir, this.main)
    else await this.exec(dir, ['merge', '-q', '--ff-only', this.main])
  }

  /** The worktree at `commit`, with its edits. It stops, as a fast-forward does, rather than write over an edit that is not committed. */
  private async resetKeep(dir: string, commit: string): Promise<void> {
    // A file written again with the same text counts as an edit until the index is refreshed, which a merge does by itself.
    // It exits with 1 when there are edits.
    await this.exec(dir, ['update-index', '-q', '--refresh']).catch(() => {})
    await this.exec(dir, ['reset', '-q', '--keep', commit])
  }

  /** What main has now. A company folder with no remote: its worktrees see its own `main` at once. */
  private async fetch(dir: string): Promise<void> {
    if (!this.local) await this.exec(dir, ['fetch', '-q', 'origin'])
  }

  /**
   * The stageable paths this worktree has, on disk or in git. Git refuses a pathspec that matches nothing, and a
   * conversation older than a path (`assets`) has neither until Madison creates a file there.
   */
  private async specs(dir: string, paths: readonly string[] = this.stageable): Promise<string[]> {
    const present: string[] = []
    for (const path of paths) {
      if (existsSync(join(dir, path)) || (await this.exec(dir, ['ls-files', '--', path])).trim() !== '') present.push(path)
    }
    return present
  }

  /**
   * The git control files under `specs` that HEAD does not have as they are: new, changed, or a nested repository. Git
   * acts on them in this worktree (they can hide a diff, or hide files from the commit), so nothing is staged with one.
   */
  private async foreignControl(dir: string, specs: readonly string[]): Promise<string[]> {
    const found = gitControlFiles(dir, specs)
    if (found.length === 0) return []
    const literal = found.map((p) => `:(literal)${p}`)
    const tracked = new Set((await this.exec(dir, ['ls-files', '-z', '--', ...literal])).split('\0').filter(Boolean))
    const changed = new Set((await this.exec(dir, ['diff', '--name-only', '-z', 'HEAD', '--', ...literal])).split('\0').filter(Boolean))
    return found.filter((p) => !tracked.has(p) || changed.has(p))
  }

  private controlFile(path: string): PlainError {
    return new PlainError(
      `${shownName(path)} is a git control file, which no chat may add or change: delete it, or discard the staged changes`,
    )
  }

  /**
   * The commit that the worktree's edits are on. A commit of the worktree that is not on main is no publish: a command of the chat made it,
   * or an earlier publish did not arrive. Its changes become edits again, so the set shows them. With no remote, such a commit is one that
   * a person took out of `main`, and a publish never adds it again (commitAndPush).
   */
  private async onMain(dir: string): Promise<string> {
    const head = (await this.exec(dir, ['rev-parse', 'HEAD'])).trim()
    const base = this.local ? head : (await this.exec(dir, ['merge-base', 'HEAD', this.main])).trim()
    if (base !== head) this.beforeFold?.(basename(dir), base)
    // HEAD itself, never a branch that a command checked out here: from now on no branch moves with it.
    await this.exec(dir, ['update-ref', '--no-deref', 'HEAD', base])
    if (base === head) return head
    await this.exec(dir, ['reset', '-q'])
    this.log(`workspace at ${head.slice(0, 7)}: its commits after ${base.slice(0, 7)} are edits again`)
    return base
  }

  /** `onMain`, before the edits are compared with HEAD. */
  foldCommits(sessionId: string): Promise<void> {
    const dir = this.dir(sessionId)
    return this.serial(async () => {
      if (existsSync(join(dir, '.git'))) await this.onMain(dir)
    })
  }

  /**
   * What a commit of `specs` holds now: everything under them is staged, and the index is written as a tree, which no command changes any
   * more. The caller resets the index. A deletion is allowed (a skill folder removed with the company's .gitignore in it); a nested
   * repository is added as a gitlink.
   */
  private async stage(dir: string, specs: readonly string[]): Promise<{ tree: string; raw: string }> {
    // With no path at all, git would add everything.
    if (specs.length > 0) await this.exec(dir, ['add', '-A', '--', ...specs])
    const tree = (await this.exec(dir, ['write-tree'])).trim()
    const raw = await this.exec(dir, ['diff-tree', '-r', '--raw', '--no-renames', '--ignore-submodules=none', '-z', 'HEAD', tree])
    const [control] = addedControl(raw)
    if (control !== undefined) {
      await this.exec(dir, ['reset', '-q'])
      throw this.controlFile(control)
    }
    return { tree, raw }
  }

  private async read(dir: string, paths: readonly string[] = this.stageable): Promise<StagedSet> {
    await this.onMain(dir)
    const specs = await this.specs(dir, paths)
    if (specs.length === 0) return { files: [], version: versionOf('') }
    const [control] = await this.foreignControl(dir, specs)
    if (control !== undefined) throw this.controlFile(control)
    // Something else that a command staged is no part of the set.
    await this.exec(dir, ['reset', '-q'])
    // The paths again: one that only the index still named (a new file that is gone since the last read) is no path any more.
    const { tree, raw } = await this.stage(dir, await this.specs(dir, paths))
    await this.exec(dir, ['reset', '-q'])
    // New files are not in `git diff` until they are intent-to-add.
    const present = await this.specs(dir, paths)
    if (present.length > 0) await this.exec(dir, ['add', '-N', '--', ...present])
    // All of it from the one tree: the diffs are those of the version, whatever a command writes meanwhile.
    const diff = (...args: string[]) => this.exec(dir, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', ...args])
    const counts = raw === '' ? {} : parseNumstat(await diff('--numstat', '-z', 'HEAD', tree))
    const changed = [...parseRaw(raw)]
    // One command for all of them. More than its output may hold: one command for each file.
    const texts = changed.length > 1 ? diffsOf(await diff('HEAD', tree).catch(largeDiff), changed.length) : null
    const files: StagedFile[] = []
    for (const [i, f] of changed.entries())
      files.push({
        ...f,
        ...(counts[f.path] ?? { additions: 0, deletions: 0 }),
        diff: texts?.[i] ?? clipDiff(await diff('HEAD', tree, '--', `:(literal)${f.path}`).catch(largeDiff)),
      })
    return { files, version: versionOf(raw) }
  }

  /** What the conversation has edited and not yet approved or rejected. */
  stagedSet(sessionId: string): Promise<StagedSet> {
    const dir = this.dir(sessionId)
    return this.serial(() => (existsSync(join(dir, '.git')) ? this.read(dir) : Promise.resolve({ files: [], version: versionOf('') })))
  }

  /** Its files only. */
  async status(sessionId: string): Promise<StagedFile[]> {
    return (await this.stagedSet(sessionId)).files
  }

  /** A file's text in a commit, '' when the commit does not have it. */
  private async textAt(dir: string, commit: string, path: string): Promise<string> {
    // git refuses a path outside the repository; an import of one adds nothing here.
    if (path.startsWith('/') || path.split('/').includes('..')) return ''
    // ls-tree first: a file that is not there (or a folder) is '', any other git failure is an error.
    if (!/^\d+ blob /.test(await this.exec(dir, ['ls-tree', commit, '--', path]))) return ''
    return this.exec(dir, ['show', `${commit}:${path}`])
  }

  /** `mine` and `theirs`, both made from `base`, merged as the rebase merges them; null when they conflict. */
  private async merged(dir: string, base: string, mine: string, theirs: string): Promise<string | null> {
    if (mine === base) return theirs
    if (theirs === base || theirs === mine) return mine
    const tmp = mkdtempSync(join(tmpdir(), 'madison-merge-'))
    try {
      const files = (
        [
          ['mine', mine],
          ['base', base],
          ['theirs', theirs],
        ] as const
      ).map(([name, text]) => {
        writeFileSync(join(tmp, name), text)
        return join(tmp, name)
      })
      // It exits with the number of conflicts. With no exit code (too much output, a time-out) there is no answer, so no publish.
      return await this.exec(dir, ['merge-file', '-p', '-q', ...files]).catch((err: { code?: unknown; status?: unknown }) => {
        if (typeof err.code === 'number' || typeof err.status === 'number') return null
        throw err
      })
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }

  /**
   * Why publishing the worktree's edits under `paths` would put too much in every chat (always-loaded.ts), or null. It
   * measures what main would hold afterwards: these edits merged with what main has now. A change that leaves main no
   * larger than it is passes, also over the cap, so an edit that makes the files smaller is never stuck.
   */
  private async overCap(dir: string, paths: readonly string[]): Promise<string | null> {
    // Offline: measured against the last main seen. The push then fails and says so.
    await this.fetch(dir).catch(() => {})
    const base = (await this.exec(dir, ['rev-parse', 'HEAD'])).trim()
    let conflict = false
    const mainCompanyText = (path: string) => this.textAt(dir, this.main, path)
    const resultCompanyText = async (path: string): Promise<string> => {
      const published = paths.some((spec) => path === spec || path.startsWith(`${spec}/`))
      const file = join(dir, path)
      const mine = !published
        ? await this.textAt(dir, 'HEAD', path)
        : statSync(file, { throwIfNoEntry: false })?.isFile()
          ? readFileSync(file, 'utf8')
          : ''
      const text = await this.merged(dir, await this.textAt(dir, base, path), mine, await mainCompanyText(path))
      if (text === null) conflict = true
      return text ?? mine
    }
    // CLAUDE.md names its imports by the agent's paths; a file the company does not have is the default, if there is one.
    const seen =
      (companyText: (path: string) => Promise<string>) =>
      async (path: string): Promise<string> => {
        if (!this.overlay) return companyText(path)
        const company = this.overlay.toCompany(path)
        return (company && (await companyText(company))) || this.overlay.defaultText(path)
      }
    const mainText = seen(mainCompanyText)
    const resultText = seen(resultCompanyText)
    const size = async (textOf: (path: string) => Promise<string>): Promise<number> => {
      const texts = new Map([[MASTER, await textOf(MASTER)]])
      for (const path of masterImports(texts.get(MASTER)!)) if (!texts.has(path)) texts.set(path, await textOf(path))
      return alwaysLoaded((path) => texts.get(path) ?? '').bytes
    }
    const bytes = await size(resultText)
    // A conflict stops the rebase, which reports it: there is no result to measure.
    if (conflict || bytes <= ALWAYS_LOADED_CAP || bytes <= (await size(mainText))) return null
    return overCapMessage(bytes)
  }

  /**
   * Why the company folder cannot take these files now, or null. Only with no remote: there the commit goes into the folder
   * that a person edits. Asked before the commit, so that the change stays staged and can be published again.
   */
  private async folderBusy(files: string[]): Promise<string | null> {
    if (!this.local) return null
    const branch = (await this.exec(this.repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
    if (branch !== 'main') return `The company folder is on the branch ${branch}. Switch it to main, then publish again.`
    const edited = []
    for (const file of files)
      if ((await this.exec(this.repo, ['status', '--porcelain', '--ignored', '--', `:(literal)${file}`])).trim() !== '')
        edited.push(shownName(file))
    if (edited.length === 0) return null
    return `The company folder has changes in ${edited.slice(0, 3).join(', ')}${edited.length > 3 ? ` and ${edited.length - 3} more` : ''} that are not committed. Commit them there, then publish again.`
  }

  /** The person's text of a git failure: git's own words can hold the repository's address and login, and paths, so they go to the log. */
  private reportFailure(key: string, where: string, err: unknown, text: string): string {
    return reportError({ where: `workspace ${key}: ${where}`, error: err, text, log: (line) => this.log(line) }).text
  }

  /** With no commit made as `refused`: the files are still staged, so the chat keeps them in its list, to publish again or to discard. */
  private commitFailed(key: string, files: string[], err: unknown): CommitResult {
    const reason = this.reportFailure(key, 'commit failed', err, 'Git could not commit the change. Publish it again, or discard it.')
    return { sha: null, files, pushed: false, refused: reason }
  }

  /**
   * Takes the commit `own` back, made on `before` and perhaps rebased since (`made`): its changes are edits of the worktree again, to
   * publish or to discard. False when git cannot, or when a command of the chat made another commit on it, whose files would go: then
   * the commits stay, and the next read makes them edits (onMain).
   */
  private async uncommit(dir: string, own: string, made: string, before: string): Promise<boolean> {
    try {
      const head = (await this.exec(dir, ['rev-parse', 'HEAD'])).trim()
      if (head !== own && head !== made) return false
      await this.resetKeep(dir, own)
      await this.exec(dir, ['reset', '-q', before])
      return true
    } catch (err) {
      this.log(`commit ${own.slice(0, 7)} not taken back: ${(err as Error).message.split('\n')[0]}`)
      return false
    }
  }

  /** `commit` to main of the remote. A push can arrive although git reports a failure (a time-out): main has it then. */
  private async push(dir: string, commit: string): Promise<void> {
    try {
      await this.exec(dir, ['push', '-q', 'origin', `${commit}:refs/heads/main`])
    } catch (err) {
      const arrived = await this.fetch(dir)
        .then(() => this.exec(dir, ['merge-base', '--is-ancestor', commit, this.main]))
        .then(
          () => true,
          () => false,
        )
      if (!arrived) throw err
    }
  }

  /**
   * Commits `files` (already read from `paths`) as Madison, rebases on main and pushes. Never throws. A change that does not get to
   * main is `refused` and stays staged, to publish again or to discard.
   */
  private async commitAndPush(
    dir: string,
    key: string,
    paths: readonly string[],
    files: string[],
    subject: string,
    body: string,
    /** Of the files as they were read: a commit of any other content is refused. */
    version: string,
  ): Promise<CommitResult> {
    let sha: string | null = null
    let before = ''
    let own = ''
    let made = ''
    let conflicts: string[] = []
    try {
      const refused = await this.folderBusy(files)
      if (refused) {
        this.log(`workspace ${key}: not published: ${refused}`)
        return { sha, files, pushed: false, refused }
      }
      before = await this.onMain(dir)
      const { tree, raw } = await this.stage(dir, await this.specs(dir, paths))
      let same = versionOf(raw) === version
      if (same) {
        await this.exec(dir, ['commit', '-q', `--author=${COMMIT_AUTHOR}`, '-m', subject, '-m', body])
        // The commit takes the index and HEAD as they are then: another command can have staged or committed something since.
        same = (await this.exec(dir, ['rev-parse', 'HEAD^{tree}', 'HEAD^@'])).trim() === `${tree}\n${before}`
      }
      if (!same) {
        await this.exec(dir, ['reset', '-q', before])
        this.log(`workspace ${key}: not published: the files changed after they were read`)
        return { sha, files, pushed: false, refused: STAGED_CHANGED, changed: true }
      }
      sha = own = (await this.exec(dir, ['rev-parse', 'HEAD'])).trim()
      this.log(`workspace ${key}: committed ${sha.slice(0, 7)} (${files.map(shownName).join(', ')})`)
    } catch (err) {
      // A commit that was not checked does not stay.
      if (before) await this.exec(dir, ['reset', '-q', before]).catch(() => {})
      return this.commitFailed(key, files, err)
    }
    try {
      await this.fetch(dir)
      // One that the chat had begun: it is not this rebase, and stopping it would change files. They stay as they are.
      await this.exec(dir, ['rebase', '--quit']).catch(() => {})
      try {
        // Without rename detection: an edit to a file that main moved (a skill into defaults/, say) is a conflict, not a
        // commit to wherever the file is now.
        // With no remote, this commit alone: an older one that main does not have is one that the person took out of it.
        await this.exec(dir, [
          '-c',
          'merge.renames=false',
          'rebase',
          '-q',
          '--autostash',
          ...(this.local ? ['--onto', this.main, before] : [this.main]),
        ])
      } catch (err) {
        conflicts = (await this.exec(dir, ['diff', '--name-only', '-z', '--diff-filter=U']).catch(() => '')).split('\0').filter(Boolean)
        await this.exec(dir, ['rebase', '--abort']).catch(() => {})
        throw err
      }
      // Only the commit of above is new on main: alone, or none when main has the change already. It goes by its name, not by HEAD.
      const [head = '', ...parents] = (await this.exec(dir, ['rev-parse', 'HEAD', 'HEAD^@'])).trim().split('\n')
      const onto = (await this.exec(dir, ['rev-parse', this.main])).trim()
      if (head !== onto && parents.join(' ') !== onto) throw new Error('the worktree has another commit, made during the publish')
      sha = made = head
      if (this.local) await this.mergeInCompanyFolder(sha)
      else await this.push(dir, sha)
      this.log(`workspace ${key}: ${this.local ? 'added' : 'pushed'} ${sha.slice(0, 7)} to main`)
      if (!this.local) await this.updateCompanyFolder()
      return { sha, files, pushed: true }
    } catch (err) {
      const refused =
        conflicts.length > 0
          ? `The company ${this.local ? 'folder' : 'repository'} has a newer ${conflicts.map(shownName).join(', ')}, changed in the same place. Discard this change, then ask Madison to make it again.`
          : this.local
            ? 'Git could not add the change to the company folder. Run `git status` there, finish or stop what it shows, then publish again.'
            : 'Madison could not send the change to the company repository. Publish it again, or discard it.'
      const kept = await this.uncommit(dir, own, made, before)
      const text = this.reportFailure(key, `not published, ${kept ? 'still staged' : `commit ${own.slice(0, 7)} stays`}`, err, refused)
      return { sha: null, files, pushed: false, refused: text }
    }
  }

  /**
   * A company folder has no deploy that pulls it, so what was just pushed is brought into it here: jobs and the menus
   * read its files. Only a fast-forward of `main`; a folder somebody is editing, or on another branch, is left as it is.
   */
  private async updateCompanyFolder(): Promise<void> {
    if (!this.overlay?.split) return
    try {
      await this.mergeInCompanyFolder(this.main)
    } catch (err) {
      this.log(`company folder: not updated to origin/main: ${(err as Error).message.split('\n')[0]}`)
    }
  }

  /** Brings `main` of the company folder and its files to `commit`. Git refuses when a file that changes has an edit which is not committed. */
  private async mergeInCompanyFolder(commit: string): Promise<void> {
    const branch = (await this.exec(this.repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
    if (branch !== 'main') throw new Error(`the company folder is on ${branch}, not main`)
    await this.exec(this.repo, ['merge', '-q', '--ff-only', ...(this.local ? ['--no-overwrite-ignore'] : []), commit])
  }

  /**
   * Commits the staged files as Madison on top of main and pushes to main. A refused change stays staged. Never throws.
   * `seen`: the version of the set that the person decides on. Any other set is `changed`, and nothing is committed.
   */
  approve(sessionId: string, { userEmail, seen }: { userEmail: string | null; seen: string }): Promise<CommitResult> {
    const dir = this.dir(sessionId)
    return this.serial(async () => {
      let files: string[] = []
      let refused: string | null = null
      try {
        const now = existsSync(join(dir, '.git')) ? await this.read(dir) : { files: [], version: versionOf('') }
        files = now.files.map((f) => f.path)
        if (now.version !== seen) return { sha: null, files, pushed: false, refused: STAGED_CHANGED, changed: true }
        if (files.length > 0) refused = await this.overCap(dir, this.stageable)
      } catch (err) {
        return this.commitFailed(sessionId, files, err)
      }
      if (files.length === 0) return { sha: null, files, pushed: false }
      if (refused) {
        this.log(`workspace ${sessionId}: not published: ${refused}`)
        return { sha: null, files, pushed: false, refused }
      }
      const body = [
        ...files.map((f) => `- ${shownName(f)}`),
        '',
        `Learned in a Madison chat session${userEmail ? `, approved by ${userEmail}` : ''}.`,
      ].join('\n')
      return this.commitAndPush(dir, sessionId, this.stageable, files, commitSubject(files.map(shownName)), body, seen)
    })
  }

  /**
   * What an unattended run changed under `paths`, committed as Madison and pushed to main with nobody approving, so
   * it is held to more: nothing deleted, at most `maxLines` changed lines, and `check` must pass. A refused change is
   * left in the worktree for the caller to remove. Never throws.
   */
  publish(key: string, { paths, subject, body, maxLines, check }: PublishRequest): Promise<CommitResult> {
    const dir = this.dir(key)
    return this.serial(async () => {
      let staged: StagedFile[] = []
      let version = ''
      let tooBig: string | null = null
      try {
        if (!existsSync(join(dir, '.git'))) return { sha: null, files: [], pushed: false }
        ;({ files: staged, version } = await this.read(dir, paths))
        if (staged.length > 0) tooBig = await this.overCap(dir, paths)
      } catch (err) {
        return {
          sha: null,
          files: [],
          pushed: false,
          error: this.reportFailure(key, 'not read', err, 'Madison could not read the changed files, so nothing was published.'),
        }
      }
      const files = staged.map((f) => f.path)
      if (files.length === 0) return { sha: null, files, pushed: false }
      const deleted = staged.find((f) => f.status === 'deleted')
      const lines = staged.reduce((sum, f) => sum + f.additions + f.deletions, 0)
      const refused = deleted
        ? `${shownName(deleted.path)} was deleted`
        : lines > maxLines
          ? `${lines} changed lines, over the limit of ${maxLines}`
          : (check?.(dir, staged) ?? tooBig)
      if (refused) {
        this.log(`workspace ${key}: not published: ${refused}`)
        return { sha: null, files, pushed: false, refused }
      }
      return this.commitAndPush(
        dir,
        key,
        paths,
        files,
        subject(files.map(shownName)),
        [...files.map((f) => `- ${shownName(f)}`), '', body].join('\n'),
        version,
      )
    })
  }

  /** Drops the staged edits; returns the paths that were discarded. The worktree is then on what main has now. */
  async reject(sessionId: string): Promise<string[]> {
    const files = await this.discard(sessionId)
    // A change that conflicts is made again after this, so on that main.
    if (files.length > 0) await this.sync(sessionId)
    return files
  }

  /** `reject` without the step to main, so with no wait for the remote. */
  discard(sessionId: string): Promise<string[]> {
    const dir = this.dir(sessionId)
    return this.serial(async () => {
      if (!existsSync(join(dir, '.git'))) return []
      // Nothing in common with main: there is no list then, and the worktree goes to main.
      await this.onMain(dir).catch(() => this.exec(dir, ['update-ref', '--no-deref', 'HEAD', this.main]))
      const specs = await this.specs(dir)
      // Git control files go first (an ignored one, a nested repository): git cannot stage with them there. Found by a
      // walk that follows no link. One HEAD has is checked out again, wherever it is; any other one is removed.
      const control = await this.foreignControl(dir, specs)
      const companyControl =
        control.length > 0
          ? new Set(
              (await this.exec(dir, ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', ...control.map((p) => `:(literal)${p}`)]))
                .split('\0')
                .filter(Boolean),
            )
          : new Set<string>()
      for (const path of control) if (!companyControl.has(path)) rmSync(join(dir, path), { recursive: true, force: true })
      if (companyControl.size > 0) await this.exec(dir, ['--literal-pathspecs', 'checkout', '-q', 'HEAD', '--', ...companyControl])
      const files = [...new Set([...control, ...(await this.read(dir)).files.map((f) => f.path)])]
      if (files.length === 0) return []
      await this.exec(dir, ['reset', '-q', '--', ...specs])
      // Only what HEAD has can be checked out; a path that exists only as new files is removed by the clean.
      const tracked: string[] = []
      for (const path of specs) if ((await this.exec(dir, ['ls-tree', '--name-only', 'HEAD', '--', path])).trim() !== '') tracked.push(path)
      if (tracked.length > 0) await this.exec(dir, ['checkout', '-q', '--', ...tracked])
      await this.exec(dir, ['clean', '-fdq', '--', ...specs])
      this.log(`workspace ${sessionId}: discarded ${files.map(shownName).join(', ')}`)
      return files
    })
  }

  /** Deletes the conversation's worktree, staged edits included. */
  remove(sessionId: string): Promise<void> {
    const dir = this.dir(sessionId)
    return this.serial(async () => {
      removeSetAside(dir)
      if (!existsSync(dir)) return
      await this.exec(this.repo, ['worktree', 'remove', '--force', dir]).catch(() => rmSync(dir, { recursive: true, force: true }))
      await this.exec(this.repo, ['worktree', 'prune']).catch(() => {})
      this.log(`workspace ${sessionId}: removed`)
    })
  }

  /** Removes the worktree and the claude CLI's conversation files kept for it. Those of Codex and Gemini: runtime/chat-files.ts. */
  async purge(sessionId: string): Promise<void> {
    await this.remove(sessionId)
    const transcripts = transcriptsDirOf(this.transcriptsRoot, this.dir(sessionId))
    if (!existsSync(transcripts)) return
    rmSync(transcripts, { recursive: true, force: true })
    this.log(`workspace ${sessionId}: conversation files removed`)
  }
}

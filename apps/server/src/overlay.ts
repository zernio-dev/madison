// The agent's folder from two roots (ZERNIO-4574): `defaults/`, which ships with the code, and the company folder on top.
// A company file replaces the default with the same path. The agent always sees today's paths (CLAUDE.md, knowledge/,
// assets/, .claude/skills/); on disk both roots keep skills in `skills/`, so this map goes both ways.
//
// The company folder is MADISON_COMPANY_DIR, or `./company` next to the code. With neither, a checkout that holds a full
// set of instructions itself (OWN_INSTRUCTIONS) has no overlay at all: readOverlay gives null, `defaults/` is not read and
// the agent works in the checkout and its worktrees, as before. Any other checkout is its own company folder in that same
// layout (`split` false): every file keeps its path, code included, and the defaults show under it.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  type Dirent,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import {
  AGENT_PATHS,
  agentToBrain,
  BRAIN_PATHS,
  brainToAgent,
  GIT_CONTROL_NAME,
  isGitControlPath,
  parents,
  visibleDefaults,
} from './agent-paths.ts'

/** A checkout with all of these has its own instructions: its files are the whole set, and a default must not show among them. */
const OWN_INSTRUCTIONS = ['CLAUDE.md', 'knowledge/INDEX.md', 'knowledge/guidelines.md', '.claude/skills/README.md'] as const
/** Git in the company folder starts no program that its settings name (agent-workspaces.ts has the longer list for the worktrees). */
const NO_PROGRAMS = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'] as const
/** The agent's permissions: always the code's own, never the company folder's. */
const SETTINGS = '.claude/settings.json'

/** Every plain file under `dir/path` (dotfiles too; symlinks and git control files left out), relative to `dir`. */
function filesUnder(dir: string, path: string): string[] {
  const st = lstatSync(join(dir, path), { throwIfNoEntry: false })
  if (st?.isFile()) return [path]
  if (!st?.isDirectory()) return []
  return readdirSync(join(dir, path), { withFileTypes: true })
    .filter((entry: Dirent) => !GIT_CONTROL_NAME.test(entry.name))
    .flatMap((entry) => (entry.isDirectory() ? filesUnder(dir, `${path}/${entry.name}`) : entry.isFile() ? [`${path}/${entry.name}`] : []))
}

const brainFiles = (dir: string): string[] => BRAIN_PATHS.flatMap((spec) => filesUnder(dir, spec))

/** The id git gives a file's content, in a repository whose ids are as long as `like`. */
export const blobId = (data: Buffer, like: string): string =>
  createHash(like.length === 64 ? 'sha256' : 'sha1')
    .update(`blob ${data.length}\0`)
    .update(data)
    .digest('hex')

export type Tree = Map<string, { mode: string; id: string }>
/** Not a symlink or a nested repository: the agent's folder holds plain files only. */
const isPlain = (entry: { mode: string }): boolean => entry.mode.startsWith('100')

/** `git ls-tree -r -z` as path → mode and id. */
export function parseTree(out: string): Tree {
  const files: Tree = new Map()
  for (const line of out.split('\0').filter(Boolean)) {
    const tab = line.indexOf('\t')
    const [mode, , id] = line.slice(0, tab).split(' ')
    files.set(line.slice(tab + 1), { mode: mode!, id: id! })
  }
  return files
}

export type SyncGit = (args: string[], opts?: { env?: NodeJS.ProcessEnv; input?: string }) => string

const VIEW_SUBJECT = 'agent view'
/** Fixed, so the same files on the same company commit always give the same view commit. */
const VIEW_ENV = {
  GIT_AUTHOR_NAME: 'madison-agentd',
  GIT_AUTHOR_EMAIL: 'madison-agentd@localhost',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'madison-agentd',
  GIT_COMMITTER_EMAIL: 'madison-agentd@localhost',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
}

export type OverlayOptions = {
  /** The company folder, or a checkout with the code and the brain together. A git repository of its own; `mainRef` is its main branch. */
  companyDir: string
  /** true: the company layout (`skills/`); false: a checkout with the code and the brain together, every path as it is. */
  split: boolean
  /** The branch that learnings go to: REMOTE_MAIN (the default), or LOCAL_MAIN for a company folder with no remote. */
  mainRef?: string
  defaultsDir: string
  /** The code's checkout: `.claude/settings.json` comes from here. */
  codeDir: string
  /** The merged folder jobs, the startup probe, the catalog and the brain map read. Only this service writes in it. */
  liveDir: string
}

export class Overlay {
  readonly companyDir: string
  readonly split: boolean
  readonly mainRef: string
  readonly defaultsDir: string
  readonly liveDir: string
  /** AGENT_PATHS as they are in the company repository. */
  readonly companyPaths: readonly string[]
  private codeDir: string
  /** What the live folder holds: path → stamp of the file it was copied from. Null until this process has built it. */
  private built: Map<string, string> | null = null
  private defaultsShown = new Set<string>()

  constructor(opts: OverlayOptions) {
    this.companyDir = opts.companyDir
    this.split = opts.split
    this.mainRef = opts.mainRef ?? REMOTE_MAIN
    this.defaultsDir = opts.defaultsDir
    this.codeDir = opts.codeDir
    this.liveDir = opts.liveDir
    this.companyPaths = opts.split ? BRAIN_PATHS : AGENT_PATHS
  }

  toAgent(path: string): string | null {
    return this.split ? brainToAgent(path) : path
  }

  toCompany(path: string): string | null {
    return this.split ? agentToBrain(path) : path
  }

  /** The lower layer, by agent path: the defaults and the code's permissions. */
  private defaults(): Map<string, string> {
    const files = new Map(brainFiles(this.defaultsDir).map((path) => [brainToAgent(path)!, join(this.defaultsDir, path)]))
    const settings = join(this.codeDir, SETTINGS)
    if (existsSync(settings)) files.set(SETTINGS, settings)
    return files
  }

  /** A default's text, '' when there is none. */
  defaultText(path: string): string {
    const brain = agentToBrain(path)
    if (!brain || brain.split('/').includes('..')) return ''
    try {
      return readFileSync(join(this.defaultsDir, brain), 'utf8')
    } catch {
      return ''
    }
  }

  /**
   * A commit that holds what the agent sees for `commit` of the company repository: its files at the agent's paths, and
   * the defaults under them. Its parent is `commit`. `index`: a scratch index file. `layer`: the defaults to use (those of
   * an earlier view) in place of the ones on disk now. The company's symlinks and git control files are left out.
   */
  view(git: SyncGit, commit: string, index: string, layer?: Tree): string {
    const tree: Tree = new Map()
    for (const [path, entry] of parseTree(git(['ls-tree', '-r', '-z', '--full-tree', commit]))) {
      const agentPath = this.toAgent(path)
      if (agentPath && isPlain(entry) && !isGitControlPath(path)) tree.set(agentPath, entry)
    }
    const defaults = layer ? new Map<string, string>() : this.defaults()
    if (layer) for (const path of visibleDefaults(tree.keys(), layer.keys())) tree.set(path, layer.get(path)!)
    const shown = visibleDefaults(tree.keys(), defaults.keys())
    if (shown.length > 0) {
      const ids = git(['hash-object', '-w', '--no-filters', '--stdin-paths'], {
        input: shown.map((path) => `${defaults.get(path)!}\n`).join(''),
      })
        .trim()
        .split('\n')
      shown.forEach((path, i) => tree.set(path, { mode: statSync(defaults.get(path)!).mode & 0o111 ? '100755' : '100644', id: ids[i]! }))
    }
    const env = { ...process.env, ...VIEW_ENV, GIT_INDEX_FILE: index }
    try {
      rmSync(`${index}.lock`, { force: true })
      git(['read-tree', '--empty'], { env })
      git(['update-index', '-z', '--index-info'], {
        env,
        input: [...tree].map(([path, { mode, id }]) => `${mode} ${id}\t${path}\0`).join(''),
      })
      return git(['commit-tree', git(['write-tree'], { env }).trim(), '-p', commit, '-m', VIEW_SUBJECT], { env }).trim()
    } finally {
      rmSync(index, { force: true })
    }
  }

  /** The company files of a commit that the view shows: a symlink or a git control file there does not hide a default. */
  plainFiles(git: SyncGit, commit: string): Tree {
    return new Map(
      [...parseTree(git(['ls-tree', '-r', '-z', '--full-tree', commit]))].filter(
        ([path, entry]) => isPlain(entry) && !isGitControlPath(path),
      ),
    )
  }

  /** The defaults a view commit shows. */
  layerOf(git: SyncGit, view: string): Tree {
    const company = this.plainFiles(git, `${view}^`)
    return new Map(
      [...parseTree(git(['ls-tree', '-r', '-z', '--full-tree', view]))].filter(([path]) => {
        const at = this.toCompany(path)
        return at === null || !company.has(at)
      }),
    )
  }

  /** True when `path` in the view commit `view` is a default, not a company file. */
  isDefaultIn(git: SyncGit, view: string, path: string): boolean {
    try {
      return git(['log', '-1', '--format=%s', view]).trim() === VIEW_SUBJECT && this.layerOf(git, view).has(path)
    } catch {
      return false
    }
  }

  // ---- the live folder

  /** The company's files: those that git tracks and, in the company layout, the new ones too (`newFiles`). */
  private companyFiles(): Map<string, string> {
    const tracked = this.listed('--cached')
    const paths = this.split ? this.plainOnDisk([...tracked, ...this.newFiles()]) : tracked
    return new Map(paths.map((path) => [this.toAgent(path)!, join(this.companyDir, path)]))
  }

  /** Of `paths` in the company folder, the plain files with no link and no git control name on the way. */
  private plainOnDisk(paths: readonly string[]): string[] {
    const folders = new Map<string, boolean>()
    const isFolder = (path: string): boolean => {
      const known = folders.get(path)
      if (known !== undefined) return known
      const found = lstatSync(join(this.companyDir, path), { throwIfNoEntry: false })?.isDirectory() ?? false
      folders.set(path, found)
      return found
    }
    // The top folder first: under a name that is a file or a link now, lstat throws.
    const plain = paths.filter(
      (path) =>
        !isGitControlPath(path) &&
        parents(path).reverse().every(isFolder) &&
        lstatSync(join(this.companyDir, path), { throwIfNoEntry: false })?.isFile(),
    )
    // One name can have two forms of the same letter (macOS): the tracked one, which comes first, stays.
    const byName = new Map<string, string>()
    for (const path of plain) if (!byName.has(path.normalize('NFC'))) byName.set(path.normalize('NFC'), path)
    return [...byName.values()]
  }

  /** What `git ls-files` lists in the company repository; in the company layout, only the brain. */
  private listed(...which: string[]): string[] {
    return execFileSync(
      'git',
      [...NO_PROGRAMS, '--literal-pathspecs', '-C', this.companyDir, 'ls-files', '-z', ...which, '--', ...(this.split ? BRAIN_PATHS : [])],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
    )
      .split('\0')
      .filter(Boolean)
  }

  /**
   * The files of the brain that are not committed yet, and that the agent may read: the live folder is open to its user, so a file that
   * git ignores, or that its owner closed to others (itself or a folder on the way), is not copied there.
   */
  private newFiles(): string[] {
    const open = (path: string, bit: number) => ((lstatSync(join(this.companyDir, path), { throwIfNoEntry: false })?.mode ?? 0) & bit) !== 0
    return this.listed('--others', '--exclude-standard').filter(
      (path) => open(path, 0o004) && parents(path).every((folder) => open(folder, 0o001)),
    )
  }

  /**
   * Brings the live folder up to the two roots: a deploy, a pull or an edit by hand shows on the next read. Only files
   * that changed are written, each in one step, so a job that reads the folder never sees half a file. Returns a key
   * that changes when the folder does.
   */
  refresh(): string {
    const company = this.companyFiles()
    const defaults = this.defaults()
    const shown = visibleDefaults(company.keys(), defaults.keys())
    const sources = new Map([...company, ...shown.map((path) => [path, defaults.get(path)!] as const)])
    const next = new Map<string, string>()
    for (const [path, from] of sources) {
      const st = lstatSync(from, { throwIfNoEntry: false })
      if (st?.isFile()) next.set(path, `${from}\0${st.size}\0${st.mtimeMs}\0${st.ino}\0${st.mode & 0o111 ? 'x' : ''}`)
    }
    // After a start nothing is known about what is there: every file is written again, and anything else goes.
    this.makeFolder('.')
    // Also when it was there: the agent user's startup check closes folders the service does not name (closeOpenEntries).
    chmodSync(this.liveDir, 0o755)
    const before = this.built ?? new Map(readdirSync(this.liveDir).map((name) => [name, '']))
    // A failure half way leaves the folder unknown, so the next call writes it whole.
    this.built = null
    const gone = [...before.keys()].filter((path) => !next.has(path))
    for (const path of gone) rmSync(join(this.liveDir, path), { recursive: true, force: true })
    for (const [path, stamp] of next) {
      if (before.get(path) === stamp) continue
      for (const folder of parents(path).reverse()) this.makeFolder(folder)
      const target = join(this.liveDir, path)
      const temp = join(this.liveDir, '.madison-next')
      writeFileSync(temp, readFileSync(sources.get(path)!))
      // Explicit modes: the agent user (AGENT_USER) reads here whatever this service's umask is.
      chmodSync(temp, stamp.endsWith('x') ? 0o755 : 0o644)
      if (lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) rmSync(target, { recursive: true, force: true })
      renameSync(temp, target)
    }
    this.built = next
    this.defaultsShown = new Set(shown)
    return createHash('sha256')
      .update(
        [...next]
          .map(([path, stamp]) => `${path}\0${stamp}`)
          .sort()
          .join('\n'),
      )
      .digest('hex')
  }

  private makeFolder(path: string): void {
    const dir = join(this.liveDir, path)
    if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return
    rmSync(dir, { force: true })
    mkdirSync(dir, { recursive: true })
    chmodSync(dir, 0o755)
  }

  /** True when the live folder's file comes from `defaults/` (as of the last refresh). */
  showsDefault(path: string): boolean {
    return this.defaultsShown.has(path)
  }
}

/** The folder jobs and the menus read, up to date: the merged one, or the checkout when there is no overlay. */
export function liveFolder(cfg: { agentCwd: string; overlay?: Overlay | null }): string {
  cfg.overlay?.refresh()
  return cfg.agentCwd
}

/** The main branch of a company folder with no remote: learnings are committed there and go nowhere else. */
export const LOCAL_MAIN = 'refs/heads/main'
/** The whole name: git reads a tag or a branch `origin/main` before the remote's. */
export const REMOTE_MAIN = 'refs/remotes/origin/main'

/** The main branch that learnings go to, or why the company folder cannot take them: it must be a git repository of its own, and with a remote it needs an `origin/main` to push to. */
function companyMain(dir: string): { ref: string } | { problem: string } {
  const git = (...args: string[]) =>
    execFileSync('git', [...NO_PROGRAMS, '-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    // Inside the code's clone, git would otherwise find the clone itself and commit learnings there.
    if (realpathSync(git('rev-parse', '--show-toplevel')) !== realpathSync(dir)) return { problem: 'is not a git repository of its own' }
  } catch {
    return { problem: 'is not a git repository' }
  }
  const local = git('remote') === ''
  try {
    git('rev-parse', '--verify', local ? LOCAL_MAIN : REMOTE_MAIN)
    return { ref: local ? LOCAL_MAIN : REMOTE_MAIN }
  } catch {
    return {
      problem: local ? 'has no branch main with a commit' : 'has no origin/main (add a remote named origin and push its main branch)',
    }
  }
}

/**
 * The overlay for this install, or null when the agent works in the checkout as before: no company folder, and the checkout
 * has its own instructions or `defaults/` has nothing. Throws on a company folder that is set and missing, that has no settings, or that cannot take learnings.
 */
export function readOverlay(env: NodeJS.ProcessEnv, opts: { codeDir: string; worktreesDir: string }): Overlay | null {
  const { codeDir } = opts
  const named = (env.MADISON_COMPANY_DIR ?? '').trim()
  const company = resolve(codeDir, named || 'company')
  const split = named !== '' || existsSync(company)
  let mainRef = REMOTE_MAIN
  const defaultsDir = join(codeDir, 'defaults')
  if (split) {
    if (!statSync(company, { throwIfNoEntry: false })?.isDirectory())
      throw new Error(`the company folder ${company} does not exist or is not a folder (MADISON_COMPANY_DIR)`)
    // The same rule as the web app and the scheduler (packages/core/madison/company-settings.ts), so a folder without settings stops all three.
    if (!existsSync(join(company, 'madison.yaml')) && !env.MADISON_COMPANY_CONFIG?.trim())
      throw new Error(`The company folder has no settings: there is no ${join(company, 'madison.yaml')}`)
    const main = companyMain(company)
    if ('problem' in main) throw new Error(`the company folder ${company} ${main.problem}: Madison commits what it learns there`)
    mainRef = main.ref
  }
  const checkout = resolve(env.AGENT_CWD || codeDir)
  if (!split && (brainFiles(defaultsDir).length === 0 || OWN_INSTRUCTIONS.every((path) => existsSync(join(checkout, path))))) return null
  return new Overlay({
    companyDir: split ? company : checkout,
    split,
    mainRef,
    defaultsDir,
    codeDir,
    // Beside the workspaces: outside the paths the agent is denied, and not inside their root, which the agent user owns.
    liveDir: `${opts.worktreesDir}-live`,
  })
}

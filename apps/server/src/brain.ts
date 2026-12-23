// The map of Madison's brain behind `GET /brain` (docs/internals/agent-api.md › Brain): every knowledge file, product,
// asset and skill as a node, plus the jobs that read them, linked by the paths and references their text
// names. Read from the checkout's files and git history, once per HEAD commit.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ALWAYS_LOADED_CAP, alwaysLoaded, MASTER } from './always-loaded.ts'
import { parseAssetIndex, parseFrontmatter, PRODUCTS_DIR, readSkills, SKILLS_DIR, walk } from './catalog.ts'
import { TASKS } from './job-prompts.ts'
import type { JobAccount, JobTask } from './job-prompts.ts'
import { AGENT_PATHS, brainToAgent } from './agent-paths.ts'
import type { Overlay } from './overlay.ts'

export type BrainNodeKind = 'core' | 'knowledge' | 'product' | 'asset' | 'skill' | 'job'
export type Commit = { sha: string; date: string; subject: string }
export type Learning = { date: string; who: string; learning: string; kind: string }
export type BrainNode = {
  id: string
  kind: BrainNodeKind
  title: string
  description: string
  group: string
  ref: string | null
  bytes: number
  updated: string | null
  lastCommit: Commit | null
  openQuestions: string[]
  learnings: Learning[]
  /** One of Madison's own files (`defaults/`), and not the company's. */
  own?: true
}
export type BrainEdge = { from: string; to: string; kind: 'imports' | 'mentions' | 'reads' | 'writes'; broken: boolean }
export type Brain = {
  head: { sha: string; date: string } | null
  alwaysLoaded: { bytes: number; cap: number }
  /** The company part is still the example of examples/company/, or missing (isStarter). */
  starter: boolean
  nodes: BrainNode[]
  edges: BrainEdge[]
}

const LEARNINGS = 'knowledge/learnings.md'
const GROUP_NAMES: Record<string, string> = { 'data-sources': 'Data sources' }

const read = (root: string, path: string): string => {
  try {
    return readFileSync(join(root, path), 'utf8')
  } catch {
    return ''
  }
}
const size = (root: string, path: string): number => {
  try {
    return statSync(join(root, path)).size
  } catch {
    return 0
  }
}
const humanize = (slug: string): string => {
  const words = slug
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const groupOf = (path: string, base: string, fallback: string): string => {
  const [first, ...rest] = path.slice(base.length + 1).split('/')
  return rest.length === 0 ? fallback : (GROUP_NAMES[first!] ?? humanize(first!))
}
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Bullets under `## Open questions for staff`, up to the next heading. */
export function openQuestions(text: string): string[] {
  const start = text.search(/^## Open questions for staff\s*$/m)
  if (start === -1) return []
  const body = text.slice(start).split('\n').slice(1)
  const out: string[] = []
  for (const line of body) {
    if (/^#{1,6} /.test(line)) break
    const bullet = /^[-*] (.+)$/.exec(line)
    if (bullet) out.push(oneLine(bullet[1]!))
    else if (/^\s{2,}\S/.test(line) && out.length > 0) out[out.length - 1] += ` ${oneLine(line)}`
  }
  return out
}

/** Rows of the learnings log: `| date | who | learning | kind | recorded in |`, with the files the last cell names. */
export function parseLearnings(text: string): (Learning & { files: string[] })[] {
  const out: (Learning & { files: string[] })[] = []
  for (const line of text.split('\n')) {
    const cells = /^\|\s*(\d{4}-\d{2}-\d{2})\s*\|(.*)\|\s*$/.exec(line)
    if (!cells) continue
    const rest = cells[2]!.split('|').map((c) => c.trim())
    if (rest.length < 4) continue
    const recordedIn = rest[rest.length - 1]!
    const files = [...recordedIn.matchAll(/`([^`]+\.[a-z0-9]+)`/g)].map((m) => m[1]!)
    out.push({ date: cells[1]!, who: rest[0]!, learning: rest.slice(1, -2).join(' | '), kind: rest[rest.length - 2]!, files })
  }
  return out
}

const PATH_MENTION = /(?<![A-Za-z0-9._/-])((?:knowledge|assets|\.claude\/skills)\/[A-Za-z0-9._/-]*[A-Za-z0-9_-](?:\.[a-z0-9]+)?)/g
const AT_MENTION = /(?:^|[\s(`])@((?:products|skills)\/[a-z0-9][a-z0-9-]*)/g

/**
 * The repo paths a text names: explicit paths under knowledge/, assets/ and .claude/skills/, chat references
 * (`@products/<slug>`, `@skills/<name>`), and skills named by name (`` `ad-copy` ``, "the keyword-research skill").
 * Paths that only name a folder are left out; a path inside a skill's folder stands for the skill.
 */
export function mentions(text: string, skills: Set<string>): string[] {
  const out = new Set<string>()
  const add = (path: string) => {
    const skill = /^\.claude\/skills\/([a-z0-9][a-z0-9_-]*)(?:\/|$)/.exec(path)
    if (skill) {
      if (skills.has(skill[1]!)) out.add(skillId(skill[1]!))
      else if (skill[1] !== 'README.md' && !path.includes('<')) out.add(path.endsWith('.md') ? path : skillId(skill[1]!))
      return
    }
    if (/\.[a-z0-9]+$/.test(path)) out.add(path)
  }
  for (const m of text.matchAll(PATH_MENTION)) {
    // `.claude/skills/<name>/SKILL.md` placeholders: the regex stops at `<`, which leaves a folder path.
    if (text[m.index! + m[0].length] === '<') continue
    add(m[1]!.replace(/\.+$/, ''))
  }
  for (const m of text.matchAll(AT_MENTION)) {
    const [kind, name] = m[1]!.split('/') as [string, string]
    if (kind === 'products') out.add(`${PRODUCTS_DIR}/${name}.md`)
    else if (skills.has(name)) out.add(skillId(name))
  }
  for (const m of text.matchAll(/`([a-z0-9][a-z0-9-]*)`|\b([a-z0-9][a-z0-9-]{0,63}) skill\b|\bskills\/([a-z0-9][a-z0-9-]*)/g)) {
    const name = m[1] ?? m[2] ?? m[3]!
    if (skills.has(name)) out.add(skillId(name))
  }
  return [...out]
}

/** The line that every template section of examples/company/ starts with. */
const TEMPLATE_LINE = '\n> Template.'
const COMPANY_FILE = 'knowledge/business/company.md'

/**
 * Whether nobody has described the company yet: CLAUDE.md still says "Not filled in yet." under `## The company` (the default
 * and the example both do), and knowledge/business/company.md is missing or still the template. The Brain page then offers the
 * company-brain skill. `read` gives a file's text, '' when there is none.
 */
export function isStarter(read: (path: string) => string): boolean {
  const company = /^## The company[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(read(MASTER))?.[1] ?? ''
  const file = read(COMPANY_FILE)
  return company.includes('Not filled in yet.') && (!file || file.includes(TEMPLATE_LINE))
}

const skillId = (name: string): string => `${SKILLS_DIR}/${name}/SKILL.md`

/** The last commit touching each path (`paths` limits the walk; `rename` gives the map's path), from one walk of the history. */
function lastCommits(
  root: string,
  paths: readonly string[] = AGENT_PATHS,
  rename: (path: string) => string | null = (path) => path,
): { head: Brain['head']; byPath: Map<string, Commit> } {
  const byPath = new Map<string, Commit>()
  let out: string
  try {
    out = execFileSync('git', ['-C', root, 'log', '--format=%x01%H%x09%cI%x09%s', '--name-only', '--relative', '--', ...paths], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return { head: null, byPath }
  }
  for (const block of out.split('\x01').slice(1)) {
    const [header, ...files] = block.split('\n')
    const [sha, date, ...subject] = header!.split('\t')
    const commit = { sha: sha!.slice(0, 12), date: date!, subject: subject.join('\t') }
    for (const file of files) {
      const path = file && rename(file)
      if (path && !byPath.has(path)) byPath.set(path, commit)
    }
  }
  let head: Brain['head'] = null
  try {
    const [sha, date] = execFileSync('git', ['-C', root, 'log', '-1', '--format=%H%x09%cI'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .trim()
      .split('\t')
    if (sha && date) head = { sha: sha.slice(0, 12), date }
  } catch {
    // no head: a checkout without git
  }
  return { head, byPath }
}

/** With an overlay: the company folder's history, and for a file that comes from `defaults/` the history of that folder. */
function overlayCommits(overlay: Overlay): ReturnType<typeof lastCommits> {
  const { head, byPath } = lastCommits(overlay.companyDir, overlay.companyPaths, (path) => overlay.toAgent(path))
  for (const [path, commit] of lastCommits(overlay.defaultsDir, ['.'], brainToAgent).byPath)
    if (overlay.showsDefault(path)) byPath.set(path, commit)
  return { head, byPath }
}

const newer = (a: Commit | null | undefined, b: Commit | null | undefined): Commit | null => {
  if (!a) return b ?? null
  if (!b) return a
  return a.date >= b.date ? a : b
}

const taskText = (task: JobTask): string => {
  const lines: string[] = []
  // Both platforms, so a per-account prompt names the files of each.
  const accounts = (['google', 'meta'] as const).map((platform) => ({ platform, currency: null }) as unknown as JobAccount)
  for (const acct of accounts) {
    try {
      lines.push(...(typeof task.task === 'function' ? task.task(acct) : task.task))
      lines.push(...(typeof task.tools === 'function' ? task.tools(acct) : task.tools).map((t) => `\`${t.doc}\``))
    } catch {
      // a per-account builder that needs more of the account: its static half is enough
    }
  }
  return lines.join('\n')
}

const JOB_TITLES: Record<string, string> = {
  'hourly-triage': 'Hourly sweep review',
  'daily-review': 'Daily brief',
  'weekly-review': 'Weekly review',
  'keyword-audit': 'Keyword audit',
}

/** The map of the checkout at `root`, or of the overlay's merged folder. */
export function buildBrain(root: string, tasks: Record<string, JobTask> = TASKS, overlay: Overlay | null = null): Brain {
  const { head, byPath } = overlay ? overlayCommits(overlay) : lastCommits(root)
  const skills = readSkills(root)
  const skillNames = new Set(skills.map((s) => s.name))
  const masterText = read(root, MASTER)
  const always = alwaysLoaded((path) => read(root, path))
  const core = new Set(always.paths)
  const assetRows = parseAssetIndex(read(root, 'assets/INDEX.md'))

  const nodes = new Map<string, BrainNode>()
  const texts = new Map<string, string>()
  const node = (
    n: Omit<BrainNode, 'lastCommit' | 'openQuestions' | 'learnings' | 'own'> & { text: string },
    commit: Commit | null,
    files = [n.id],
  ) => {
    const { text, ...rest } = n
    const own = overlay !== null && files.length > 0 && files.every((path) => overlay.showsDefault(path))
    nodes.set(n.id, { ...rest, lastCommit: commit, openQuestions: openQuestions(text), learnings: [], ...(own ? { own } : {}) })
    texts.set(n.id, text)
  }

  node(
    {
      id: MASTER,
      kind: 'core',
      title: 'Master prompt',
      description: 'CLAUDE.md: who Madison is and the files every session loads.',
      group: 'Core',
      ref: null,
      bytes: masterText.length,
      updated: null,
      text: masterText,
    },
    byPath.get(MASTER) ?? null,
  )

  for (const path of walk(root, 'knowledge')) {
    if (!path.endsWith('.md') || baseName(path) === 'README.md') continue
    const text = read(root, path)
    const fm = parseFrontmatter(text)
    const product =
      path.startsWith(`${PRODUCTS_DIR}/`) && baseName(path) !== 'INDEX.md' && !path.slice(PRODUCTS_DIR.length + 1).includes('/')
    const slug = baseName(path).replace(/\.md$/, '')
    node(
      {
        id: path,
        kind: core.has(path) ? 'core' : product ? 'product' : 'knowledge',
        title: fm.title || humanize(baseName(path)),
        description: oneLine(fm.description ?? ''),
        group: core.has(path) ? 'Core' : product ? 'Products' : groupOf(path, 'knowledge', 'Knowledge'),
        ref: product ? `products/${slug}` : fm.description ? path : null,
        bytes: size(root, path),
        updated: fm.updated || null,
        text,
      },
      byPath.get(path) ?? null,
    )
  }

  for (const path of walk(root, 'assets')) {
    if (baseName(path) === 'README.md') continue
    const md = path.endsWith('.md')
    const text = md ? read(root, path) : ''
    const fm = md ? parseFrontmatter(text) : {}
    const row = assetRows[path]
    node(
      {
        id: path,
        kind: core.has(path) ? 'core' : 'asset',
        title: fm.title || row?.title || humanize(baseName(path)),
        description: oneLine(fm.description || row?.description || ''),
        group: baseName(path) === 'INDEX.md' ? 'Assets' : groupOf(path, 'assets', 'Assets'),
        ref: baseName(path) === 'INDEX.md' || /\s/.test(path) ? null : path,
        bytes: size(root, path),
        updated: fm.updated || null,
        text,
      },
      byPath.get(path) ?? null,
    )
  }

  for (const skill of skills) {
    const dir = `${SKILLS_DIR}/${skill.name}`
    const files = walk(root, dir)
    const text = files
      .filter((f) => f.endsWith('.md'))
      .map((f) => read(root, f))
      .join('\n\n')
    const fm = parseFrontmatter(read(root, `${dir}/SKILL.md`))
    let commit: Commit | null = null
    for (const f of files) commit = newer(commit, byPath.get(f))
    node(
      {
        id: skillId(skill.name),
        kind: 'skill',
        title: skill.title,
        description: skill.description,
        group: skill.group,
        ref: `skills/${skill.name}`,
        bytes: files.reduce((sum, f) => sum + size(root, f), 0),
        updated: fm.updated || null,
        text,
      },
      commit,
      files,
    )
  }

  for (const [kind, task] of Object.entries(tasks)) {
    node(
      {
        id: `job/${kind}`,
        kind: 'job',
        title: JOB_TITLES[kind] ?? humanize(kind),
        description: '',
        group: 'Jobs',
        ref: null,
        bytes: 0,
        updated: null,
        text: taskText(task),
      },
      null,
    )
  }

  // Edges: CLAUDE.md's imports, then every path or reference a node's text names.
  const edges = new Map<string, BrainEdge>()
  const link = (from: string, to: string, kind: BrainEdge['kind']) => {
    if (from === to || edges.has(`${from}\n${to}`)) return
    edges.set(`${from}\n${to}`, { from, to, kind, broken: !nodes.has(to) && !existsSync(join(root, to)) })
  }
  for (const path of always.paths) link(MASTER, path, 'imports')
  for (const [id, text] of texts) {
    const kind = id.startsWith('job/') ? 'reads' : 'mentions'
    for (const path of mentions(text, skillNames)) {
      // A file that exists but is not a node (a script in a skill folder, an INDEX of a folder left out) is not drawn.
      if (nodes.has(path) || !existsSync(join(root, path))) link(id, path, kind)
    }
  }

  // Learnings land on the files that recorded them.
  for (const row of parseLearnings(read(root, LEARNINGS))) {
    const { files, ...learning } = row
    for (const file of new Set(files)) nodes.get(file)?.learnings.push(learning)
  }

  return {
    head,
    alwaysLoaded: { bytes: always.bytes, cap: ALWAYS_LOADED_CAP },
    starter: isStarter((path) => read(root, path)),
    nodes: [...nodes.values()],
    edges: [...edges.values()],
  }
}

/** The map, computed again only when HEAD moves (with an overlay: or when a file of the merged folder changes). */
export function brainReader(root: string, overlay: Overlay | null = null): () => Brain {
  let cached: { key: string; brain: Brain } | null = null
  return () => {
    const files = overlay ? overlay.refresh() : ''
    let key = ''
    try {
      key =
        files +
        execFileSync('git', ['-C', overlay?.companyDir ?? root, 'rev-parse', 'HEAD'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
    } catch {
      key = ''
    }
    if (cached && key && cached.key === key) return cached.brain
    const brain = buildBrain(root, TASKS, overlay)
    cached = { key, brain }
    return brain
  }
}

// The catalog behind the chat's `/` and `@` menus (docs/internals/agent-api.md › Catalog): Madison's skills and own
// tools as commands, its assets, skills and knowledge files as references, all read from the repo's files.
// The same catalog turns the tokens of a message into a note for Claude, so a picked skill, tool or file
// means something without relying on the CLI's own slash commands.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { CODEBASE_TOOL_NAME } from './codebase.ts'
import { WEB_FETCH_TOOL } from './web-page.ts'
import { skillOffered } from './features.ts'
import {
  type Command,
  MEDIA_TYPES,
  messageTokens,
  type Picked,
  recordRef,
  type RecordRef,
  type Reference,
  REPORT_TOOL_NAME,
  RULE_PROPOSAL_TOOL_NAME,
  tokenNote,
} from '@madison/chat-tools'

export {
  type Command,
  MEDIA_TYPES,
  type Picked,
  RECORD_KINDS,
  recordRef,
  type RecordRef,
  type Reference,
  tokenNote,
} from '@madison/chat-tools'

export type Catalog = { commands: Command[]; references: Reference[] }

export const SKILLS_DIR = join('.claude', 'skills')
/** One file per product; referenced in the chat as `products/<slug>`. */
export const PRODUCTS_DIR = 'knowledge/products'
/** What may follow the slash. */
export const COMMAND_NAME = /^[a-z0-9][a-z0-9_-]*$/
/** What may follow the at sign: a path without spaces. */
export const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const DESCRIPTION_MAX = 200

/** The service's own tools as commands; `name` is the tool's name on the madison MCP server. */
const TOOL_COMMANDS: Command[] = [
  {
    name: 'render_chart',
    kind: 'tool',
    title: 'Chart',
    description: 'Draw a line, area or bar chart in the chat from the numbers in question.',
    hint: 'the metric, the campaigns and the period',
    group: 'Tools',
  },
  {
    name: REPORT_TOOL_NAME,
    kind: 'tool',
    title: 'Report',
    description: 'Publish a report in the chat that staff can open, link to, copy and save as PDF.',
    hint: 'what the report covers and the period',
    group: 'Tools',
  },
  {
    name: RULE_PROPOSAL_TOOL_NAME,
    kind: 'tool',
    title: 'Propose rule',
    description: 'Suggest an ad rule as a card in the chat. You save it in the form that the card opens.',
    hint: 'what to watch, and when to act',
    group: 'Tools',
  },
  {
    name: CODEBASE_TOOL_NAME,
    kind: 'tool',
    title: 'Sync codebase',
    description: 'Pull the latest main of the product code that Madison reads.',
    hint: null,
    group: 'Tools',
  },
  {
    name: WEB_FETCH_TOOL,
    kind: 'tool',
    title: 'Read a web page',
    description: 'Read a public web page as text, with its title and links.',
    hint: null,
    group: 'Tools',
  },
  {
    name: 'list_routines',
    kind: 'tool',
    title: 'List routines',
    description: 'List the saved routines: prompt, scope, schedule, on or off, and how the last run went.',
    hint: null,
    group: 'Tools',
  },
  {
    name: 'read_records',
    kind: 'tool',
    title: 'Read alerts and reports',
    description: 'Read the open alerts, the last brief and weekly review, or one record that you name.',
    hint: null,
    group: 'Tools',
  },
  {
    name: 'create_routine',
    kind: 'tool',
    title: 'Create routine',
    description: 'Save a new routine for you: a prompt that runs by hand or on a schedule.',
    hint: 'what it checks, and when it runs',
    group: 'Tools',
  },
  {
    name: 'edit_routine',
    kind: 'tool',
    title: 'Edit routine',
    description: 'Change a routine: its prompt, schedule or scope, or switch it on or off.',
    hint: 'which routine, and what to change',
    group: 'Tools',
  },
  {
    name: 'edit_alert',
    kind: 'tool',
    title: 'Edit alert',
    description: 'Act on an alert for you: agree or disagree with a note, clear or restore it, or ask for a new review.',
    hint: 'which alert, and what to do',
    group: 'Tools',
  },
  {
    name: 'launch_chat',
    kind: 'tool',
    title: 'Launch chat',
    description: 'Open a new chat for you and send its first message. You approve it on a card.',
    hint: 'what the new chat should work on',
    group: 'Tools',
  },
  {
    name: 'delete_routine',
    kind: 'tool',
    title: 'Delete routine',
    description: 'Delete a routine, as the routine list does. You approve it on a card.',
    hint: 'which routine',
    group: 'Tools',
  },
  {
    name: 'delete_chat',
    kind: 'tool',
    title: 'Delete chat',
    description: 'Move a chat to Deleted for 30 days, where you can restore it. You approve it on a card.',
    hint: 'which chat',
    group: 'Tools',
  },
  {
    name: 'delete_alert',
    kind: 'tool',
    title: 'Delete alert',
    description: 'Clear an alert from the stream; it can be restored. You approve it on a card.',
    hint: 'which alert',
    group: 'Tools',
  },
]

/** `key: value` lines between the opening `---` and the next one. Values keep their colons; quotes are dropped. */
export function parseFrontmatter(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!text.startsWith('---')) return out
  const end = text.indexOf('\n---', 3)
  if (end === -1) return out
  for (const line of text.slice(3, end).split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0 || /^\s/.test(line)) continue
    const value = line
      .slice(colon + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, '$2')
    out[line.slice(0, colon).trim()] = value
  }
  return out
}

/** At most 200 characters, cut at a word. */
export function clip(text: string, max = DESCRIPTION_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max - 1)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd()}…`
}

/** The first sentence of a description: the menu's one-liner. */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const match = /^(.+?[.!?])(?=\s|$)/.exec(flat)
  return clip(match ? match[1]! : flat)
}

const humanize = (slug: string): string => {
  const words = slug
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const read = (path: string): string => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

/** Repo-relative paths (forward slashes) of every file under `dir`, dotfiles left out. */
export function walk(root: string, dir: string): string[] {
  if (!existsSync(join(root, dir))) return []
  const out: string[] = []
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) out.push(...walk(root, path))
    else if (entry.isFile()) out.push(path)
  }
  return out.sort()
}

/** Rows of assets/INDEX.md: `| `path` | title | description |`. */
export function parseAssetIndex(text: string): Record<string, { title: string; description: string }> {
  const rows: Record<string, { title: string; description: string }> = {}
  for (const line of text.split('\n')) {
    const match = /^\|\s*`([^`]+)`\s*\|([^|]*)\|([^|]*)\|/.exec(line)
    if (match) rows[match[1]!.trim()] = { title: match[2]!.trim(), description: match[3]!.trim() }
  }
  return rows
}

type Skill = { name: string; title: string; group: string; hint: string | null; description: string; invocable: boolean }

export function readSkills(root: string): Skill[] {
  const dir = join(root, SKILLS_DIR)
  if (!existsSync(dir)) return []
  const skills: Skill[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !COMMAND_NAME.test(entry.name)) continue
    const text = read(join(dir, entry.name, 'SKILL.md'))
    if (!text) continue
    const fm = parseFrontmatter(text)
    skills.push({
      name: entry.name,
      title: fm.title || humanize(entry.name),
      group: fm.group || 'Skills',
      hint: fm['argument-hint'] || null,
      description: firstSentence(fm.description ?? ''),
      invocable: fm['user-invocable'] !== 'false',
    })
  }
  return skills
}

const GROUP_NAMES: Record<string, string> = { 'data-sources': 'Data sources' }
/** The menu section of a file: its first folder under `base`, or `fallback` at the top. */
const groupOf = (path: string, base: string, fallback: string): string => {
  const [first, ...rest] = path.slice(base.length + 1).split('/')
  return rest.length === 0 ? fallback : (GROUP_NAMES[first!] ?? humanize(first!))
}
const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const isIndex = (path: string): boolean => ['INDEX.md', 'README.md'].includes(baseName(path))

function readAssets(root: string): Reference[] {
  const rows = parseAssetIndex(read(join(root, 'assets', 'INDEX.md')))
  const out: Reference[] = []
  for (const path of walk(root, 'assets')) {
    if (isIndex(path) || !REFERENCE.test(path)) continue
    const ext = extname(path).toLowerCase()
    const fm = ext === '.md' ? parseFrontmatter(read(join(root, path))) : {}
    const row = rows[path]
    out.push({
      ref: path,
      kind: 'asset',
      title: fm.title || row?.title || humanize(baseName(path)),
      description: clip(fm.description || row?.description || ''),
      group: groupOf(path, 'assets', 'Assets'),
      mediaType: MEDIA_TYPES[ext] ?? null,
    })
  }
  return out
}

const isProductFile = (path: string): boolean =>
  path.startsWith(`${PRODUCTS_DIR}/`) && /^[a-z0-9][a-z0-9-]*\.md$/.test(path.slice(PRODUCTS_DIR.length + 1))

function readProducts(root: string): Reference[] {
  const out: Reference[] = []
  for (const path of walk(root, PRODUCTS_DIR)) {
    if (!isProductFile(path)) continue
    const fm = parseFrontmatter(read(join(root, path)))
    const slug = baseName(path).replace(/\.md$/, '')
    out.push({
      ref: `products/${slug}`,
      kind: 'product',
      title: fm.title || humanize(slug),
      description: clip(fm.description ?? ''),
      group: 'Products',
      mediaType: null,
    })
  }
  return out
}

function readKnowledge(root: string): Reference[] {
  const out: Reference[] = []
  for (const path of walk(root, 'knowledge')) {
    if (!path.endsWith('.md') || baseName(path) === 'README.md' || !REFERENCE.test(path) || isProductFile(path)) continue
    const fm = parseFrontmatter(read(join(root, path)))
    if (!fm.description) continue
    out.push({
      ref: path,
      kind: 'knowledge',
      title: fm.title || humanize(baseName(path)),
      description: clip(fm.description),
      group: groupOf(path, 'knowledge', 'Knowledge'),
      mediaType: null,
    })
  }
  return out
}

const byGroupThenTitle = <T extends { group: string; title: string }>(a: T, b: T): number =>
  a.group.localeCompare(b.group) || a.title.localeCompare(b.title)

/** Everything the menus offer, read from the checkout at `root`. */
export function readCatalog(root: string): Catalog {
  const skills = readSkills(root).filter((s) => skillOffered(s.name))
  const commands: Command[] = [
    ...skills
      .filter((s) => s.invocable)
      .map((s): Command => ({ name: s.name, kind: 'skill', title: s.title, description: s.description, hint: s.hint, group: s.group })),
    ...TOOL_COMMANDS,
  ]
  const references: Reference[] = [
    ...readProducts(root),
    ...readAssets(root),
    ...skills.map((s): Reference => ({
      ref: `skills/${s.name}`,
      kind: 'skill',
      title: s.title,
      description: s.description,
      group: 'Skills',
      mediaType: null,
    })),
    ...readKnowledge(root),
  ]
  return { commands: commands.sort(byGroupThenTitle), references: references.sort(byGroupThenTitle) }
}

// ---- tokens in a message

/**
 * The catalog entries a message names: `/name` and `@ref` at the start of the text or after whitespace, as many
 * as it holds (punctuation after a reference is not part of it), and the records its references point at. Anything
 * else is ignored.
 */
export function resolveTokens(text: string, catalog: Catalog): Picked {
  const commands: Command[] = []
  const names = messageTokens(text)
  for (const name of names.commands) {
    const found = catalog.commands.find((c) => c.name === name)
    if (found && !commands.includes(found)) commands.push(found)
  }
  const references: Reference[] = []
  const records: RecordRef[] = []
  for (const { raw, bare } of names.references) {
    const found = catalog.references.find((r) => r.ref === raw) ?? catalog.references.find((r) => r.ref === bare)
    if (found) {
      if (!references.includes(found)) references.push(found)
      continue
    }
    const record = recordRef(bare)
    if (record && !records.some((r) => r.ref === record.ref)) records.push(record)
  }
  return { commands, references, records }
}

/** The text Claude receives for a message: the note first when the message names catalog entries or records, else the text itself. */
export function withTokenNote(text: string, catalog: Catalog): string {
  const note = tokenNote(resolveTokens(text, catalog))
  return note ? `${note}\n\n${text}` : text
}

// ---- checks shared by the tests and by what an unattended job may publish

const NAMED_PATH = /`((?:knowledge|assets|\.claude\/skills)\/[A-Za-z0-9._/-]+)`/g

/** Repo paths a file names in backticks. */
export function namedPaths(text: string): string[] {
  return [...text.matchAll(NAMED_PATH)].map((m) => m[1]!.replace(/\/$/, ''))
}

/** Why a knowledge or asset markdown file is not fit to be on main, or null: its frontmatter, and every path it names exists. */
export function checkKnowledgeFile(root: string, path: string): string | null {
  if (!existsSync(join(root, path))) return `${path} is missing`
  const text = read(join(root, path))
  const fm = parseFrontmatter(text)
  if (!fm.title) return `${path}: no frontmatter title`
  if (!fm.description || fm.description.length > DESCRIPTION_MAX)
    return `${path}: the frontmatter description is missing or over ${DESCRIPTION_MAX} characters`
  for (const named of namedPaths(text)) if (!existsSync(join(root, named))) return `${path} names ${named}, which does not exist`
  return null
}

/** The sections every product file keeps: skills edit them by heading. */
export const PRODUCT_SECTIONS = [
  '## What it is',
  '## Who it is for',
  '## What it does',
  '## Price',
  '## Pages',
  '## Messaging in use',
  '## Competitors',
  '## Search demand and keywords',
  '## In the ad accounts',
  '## What shipped',
]

/** Why a file under knowledge/products/ is not fit to be on main, or null. */
export function checkProductFile(root: string, path: string): string | null {
  const problem = checkKnowledgeFile(root, path)
  if (problem || !isProductFile(path)) return problem
  const text = read(join(root, path))
  const missing = PRODUCT_SECTIONS.find((heading) => !text.includes(`\n${heading}\n`))
  return missing ? `${path}: the section "${missing}" is gone` : null
}

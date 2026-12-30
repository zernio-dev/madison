// Workers-safe: no node imports. The Brain page's map of a cloud workspace (MADISON_MODE=cloud), built from its R2 brain
// store. A self-hosted Madison draws the map from madison-agentd's `GET /brain` (apps/server/src/brain.ts); this reads the
// same parts of the files with the same rules, so the page shows a cloud brain the same way. Skills are the brain's
// `skills/<name>/SKILL.md` (as a self-hosted company folder keeps them, apps/server/src/overlay.ts). Left out: git commits
// (no history here) and jobs (they run in the cloud's queue, not from the brain). A Worker has 128 MB, so the map reads at
// most READ_BUDGET bytes of text: past it, a file counts by its size only.
// With `own`, Madison's own files show under the workspace's, by the rule that lays them in the sandbox of a run (visibleDefaults).

import { visibleDefaults } from '../../../../../apps/server/src/agent-paths.ts';
import { isAssetFile } from '../asset-files';
import type { Brain, BrainEdge, BrainNode } from '../contract';
import { parseFrontmatter } from '../frontmatter';
import type { BrainEntry } from './types';

/** What the map reads of a store: its files and the bytes of one up to a size (R2BrainStore). */
export interface BrainFiles {
  list(): Promise<Map<string, BrainEntry>>;
  getAtMost(path: string, maxBytes: number): Promise<Uint8Array | 'too-big' | null>;
}

const MASTER = 'CLAUDE.md';
const LEARNINGS = 'knowledge/learnings.md';
const PRODUCTS_DIR = 'knowledge/products';
const SKILLS_DIR = 'skills';
const SKILL_FILE = /^skills\/([a-z0-9][a-z0-9_-]*)\/SKILL\.md$/;
const COMPANY_FILE = 'knowledge/business/company.md';
const TEMPLATE_LINE = '\n> Template.';
const GROUP_NAMES = new Map([['data-sources', 'Data sources']]);
/** The text files the map reads: the larger ones count by their size only. */
const MAX_TEXT_BYTES = 512 * 1024;
/** All the text the map reads in one request. */
const READ_BUDGET = 6 * 1024 * 1024;
/**
 * What a map says beside the names of its files, in characters of its JSON: descriptions, open questions, links and learnings. A
 * link names two files, and a learning stands in each file that it names, so a map can be larger than its texts. Past it, the
 * others are left out, and the map says so (`partial`). The texts go first, with their links and learnings: only after them the
 * descriptions of images and other assets, and the links to them. So a brain with very many images still has its texts.
 */
const SAID_BUDGET = 4 * 1024 * 1024;
/** What one of them costs beside its texts. */
const SAID_COST = 100;
/** The links that the map looks up, and the links to missing files that it draws. */
const MOST_LOOKS = 200_000;
const MOST_BROKEN = 500;
/** The longest short text of a file, in characters: more is cut with an ellipsis. */
const LONGEST = { title: 200, group: 100, updated: 40, description: 1500 };
/** Reads of R2 at once. */
const READS_AT_ONCE = 16;

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
/** One line without control characters, of at most `most` characters. */
const short = (text: string, most: number): string => {
  const line = oneLine(text.replace(/\p{Cc}/gu, ' '));
  // Not half of a letter that takes two characters.
  return line.length > most ? `${line.slice(0, most - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : line;
};
const humanize = (slug: string): string => {
  const words = slug
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const groupOf = (path: string, base: string, fallback: string): string => {
  const [first, ...rest] = path.slice(base.length + 1).split('/');
  return rest.length === 0 || !first ? fallback : (GROUP_NAMES.get(first) ?? humanize(first));
};

/** Bullets under `## Open questions for staff`, up to the next heading. */
function openQuestions(text: string): string[] {
  const start = text.search(/^## Open questions for staff\s*$/m);
  if (start === -1) return [];
  const out: string[] = [];
  for (const line of text.slice(start).split('\n').slice(1)) {
    if (/^#{1,6} /.test(line)) break;
    const bullet = /^[-*] (.+)$/.exec(line);
    if (bullet?.[1]) out.push(oneLine(bullet[1]));
    else if (/^\s{2,}\S/.test(line) && out.length > 0) out[out.length - 1] += ` ${oneLine(line)}`;
  }
  return out;
}

type Learning = BrainNode['learnings'][number];

/** Rows of the learnings log: `| date | who | learning | kind | recorded in |`, with the files the last cell names. */
function parseLearnings(text: string): Array<Learning & { files: string[] }> {
  const out: Array<Learning & { files: string[] }> = [];
  for (const line of text.split('\n')) {
    const cells = /^\|\s*(\d{4}-\d{2}-\d{2})\s*\|(.*)\|\s*$/.exec(line);
    if (!cells?.[1] || cells[2] === undefined) continue;
    const rest = cells[2].split('|').map((cell) => cell.trim());
    if (rest.length < 4) continue;
    const files = [...(rest[rest.length - 1] ?? '').matchAll(/`([^`]+\.[a-z0-9]+)`/g)].flatMap((m) => (m[1] ? [m[1]] : []));
    out.push({ date: cells[1], who: rest[0] ?? '', learning: rest.slice(1, -2).join(' | '), kind: rest[rest.length - 2] ?? '', files });
  }
  return out;
}

/** Rows of assets/INDEX.md: `| `path` | title | description |`. */
function parseAssetIndex(text: string): Record<string, { title: string; description: string }> {
  const rows: Record<string, { title: string; description: string }> = {};
  for (const line of text.split('\n')) {
    const match = /^\|\s*`([^`]+)`\s*\|([^|]*)\|([^|]*)\|/.exec(line);
    if (match?.[1]) rows[match[1].trim()] = { title: (match[2] ?? '').trim(), description: (match[3] ?? '').trim() };
  }
  return rows;
}

const PATH_MENTION = /(?<![A-Za-z0-9._/-])((?:knowledge|assets|skills)\/[A-Za-z0-9._/-]*[A-Za-z0-9_-](?:\.[a-z0-9]+)?)/g;
/** The address of a Markdown link, without its `#part`. */
const RELATIVE_LINK = /\]\(\s*<?([^)>#\n]{1,10000})/g;
/** The path that a link in the file `from` leads to. */
function resolveLink(from: string, link: string): string {
  let address = link.replace(/\s"[\s\S]*$/, '').trim();
  try {
    address = decodeURIComponent(address);
  } catch {
    // As it is written.
  }
  const parts = from.split('/').slice(0, -1);
  for (const part of address.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/');
}
const AT_MENTION = /(?:^|[\s(`])@((?:products|skills)\/[a-z0-9][a-z0-9-]*)/g;
const skillId = (name: string): string => `${SKILLS_DIR}/${name}/SKILL.md`;
/** A path in madison-agentd's layout (`.claude/skills/<name>/...`) as the cloud brain keeps it (`skills/<name>/...`). */
const cloudPathOf = (path: string): string => path.replace(/^\.claude\/skills\//, `${SKILLS_DIR}/`);

/**
 * The brain paths a text names, as madison-agentd's map reads them: paths under knowledge/, assets/ and skills/ (a folder
 * is left out; a path in a skill's folder stands for the skill), `@products/<slug>`, `@skills/<name>`, and skills named by name.
 * One at a time, and as often as the text names them.
 */
function* mentions(text: string, skills: Set<string>): Generator<string> {
  for (const m of text.matchAll(PATH_MENTION)) {
    const path = m[1] ?? '';
    const skill = /^skills\/([a-z0-9][a-z0-9_-]*)(?:\/|$)/.exec(path);
    if (skill?.[1]) {
      if (skills.has(skill[1])) yield skillId(skill[1]);
      else if (path.endsWith('.md')) yield path;
    } else if (/\.[a-z0-9]+$/.test(path)) yield path;
  }
  for (const m of text.matchAll(AT_MENTION)) {
    const [kind, name] = (m[1] ?? '').split('/');
    if (kind === 'products') yield `${PRODUCTS_DIR}/${name}.md`;
    else if (name && skills.has(name)) yield skillId(name);
  }
  // As madison-agentd's: a skill by name, and `skills/<name>` anywhere, as in the agent's own `.claude/skills/<name>/`.
  for (const m of text.matchAll(/`([a-z0-9][a-z0-9-]*)`|\b([a-z0-9][a-z0-9-]{0,63}) skill\b|\bskills\/([a-z0-9][a-z0-9_-]*)/g)) {
    const name = m[1] ?? m[2] ?? m[3] ?? '';
    if (skills.has(name)) yield skillId(name);
  }
}

/** The files whose text the map reads: CLAUDE.md, and the Markdown of knowledge/, assets/ and the skills. */
const isMapText = (path: string): boolean =>
  path === MASTER ||
  (path.endsWith('.md') && (path.startsWith('knowledge/') || path.startsWith('assets/') || path.startsWith(`${SKILLS_DIR}/`)));

/** The order in which the map reads, so that a brain past its budget still shows its core files: a stable sort keeps the paths' order within a rank. */
const readRank = (path: string): number =>
  path === MASTER ? 0 : path === LEARNINGS ? 1 : path.startsWith('knowledge/') ? 2 : path.startsWith(`${SKILLS_DIR}/`) ? 3 : 4;

/** The texts of the files the map reads, by path: none past MAX_TEXT_BYTES, and none once READ_BUDGET is spent. */
async function readTexts(files: BrainFiles, entries: BrainEntry[], readBudget: number): Promise<Map<string, string>> {
  let budget = readBudget;
  // CLAUDE.md first: the always-loaded part and the links of the map start there; the asset notes last.
  const wanted = entries
    .filter((entry) => isMapText(entry.path) && entry.size <= MAX_TEXT_BYTES)
    .sort((a, b) => readRank(a.path) - readRank(b.path))
    .filter((entry) => {
      if (entry.size > budget) return false;
      budget -= entry.size;
      return true;
    });
  const texts = new Map<string, string>();
  const decoder = new TextDecoder();
  for (let at = 0; at < wanted.length; at += READS_AT_ONCE) {
    await Promise.all(
      wanted.slice(at, at + READS_AT_ONCE).map(async ({ path }) => {
        // At most MAX_TEXT_BYTES: a file that grew past it since it was listed is not read. One that grew less is, so the
        // budget is a soft limit by at most that much a file.
        const bytes = await files.getAtMost(path, MAX_TEXT_BYTES);
        if (bytes && bytes !== 'too-big') texts.set(path, decoder.decode(bytes));
      }),
    );
  }
  return texts;
}

type MapEntry = Pick<BrainEntry, 'path' | 'size'>;

/**
 * The map of a cloud brain, in the shape of madison-agentd's `GET /brain` (contract.ts). `own`: Madison's own files, by path. They are
 * drawn where the workspace has no file in their place, and count for no limit. `starter`, `fileLinks` and `textsUnread` are about the
 * workspace's files only.
 */
export async function brainMapOf(
  files: BrainFiles,
  {
    readBudget = READ_BUDGET,
    saidBudget = SAID_BUDGET,
    own = new Map(),
  }: { readBudget?: number; saidBudget?: number; own?: ReadonlyMap<string, string> } = {},
): Promise<Brain> {
  const workspace = await files.list();
  const workspaceEntries = [...workspace.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const shown = new Map(visibleDefaults(workspace.keys(), own.keys()).map((path) => [path, own.get(path) ?? '']));
  const entries: MapEntry[] = [
    ...workspaceEntries,
    ...[...shown].map(([path, text]) => ({ path, size: new TextEncoder().encode(text).length })),
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const workspaceTexts = await readTexts(files, workspaceEntries, readBudget);
  const texts = new Map([...workspaceTexts, ...shown]);
  const read = (path: string): string => texts.get(path) ?? '';

  const masterText = read(MASTER);
  const imports = [...masterText.matchAll(/^@(\S+)$/gm)].flatMap((m) => (m[1] ? [m[1]] : []));
  const alwaysPaths = [...new Set([MASTER, ...imports])];
  const core = new Set(alwaysPaths);
  const assetRows = parseAssetIndex(read('assets/INDEX.md'));

  let partial = false;
  let room = saidBudget;
  /** Whether these texts still go on the map. After the first that do not, none do. */
  const fits = (...said: string[]): boolean => {
    if (room >= 0) room -= said.reduce((sum, text) => sum + JSON.stringify(text).length, SAID_COST);
    if (room < 0) partial = true;
    return room >= 0;
  };

  const nodes = new Map<string, BrainNode>();
  /** The texts of each node, by the path of the file: a skill of Madison's own can have a file of the workspace in its folder. */
  const nodeTexts = new Map<string, string[]>();
  /** The descriptions of the assets that are no texts, by id. */
  const assetDescriptions = new Map<string, string>();
  const node = (n: Omit<BrainNode, 'lastCommit' | 'openQuestions' | 'learnings' | 'own'>, ofFiles: string[]) => {
    const isOwn = ofFiles.every((path) => shown.has(path));
    const said = ofFiles.filter((path) => path.endsWith('.md'));
    const description = short(n.description, LONGEST.description);
    const asks = said.find((path) => openQuestions(read(path)).length > 0);
    const questions = asks === undefined ? [] : openQuestions(read(asks));
    const waits = isAssetFile(n.id) && !shown.has(n.id);
    if (waits && description) assetDescriptions.set(n.id, description);
    nodes.set(n.id, {
      ...n,
      title: short(n.title, LONGEST.title),
      group: short(n.group, LONGEST.group),
      updated: n.updated && short(n.updated, LONGEST.updated),
      description: !waits && description && (shown.has(n.id) || fits(description)) ? description : '',
      lastCommit: null,
      openQuestions: questions.filter((question) => (asks !== undefined && shown.has(asks)) || fits(question)),
      learnings: [],
      ...(isOwn ? { own: true } : {}),
    });
    nodeTexts.set(n.id, said);
  };

  if (byPath.has(MASTER))
    node(
      {
        id: MASTER,
        kind: 'core',
        title: 'Master prompt',
        description: 'CLAUDE.md: who Madison is and the files every session loads.',
        group: 'Core',
        ref: null,
        bytes: byPath.get(MASTER)?.size ?? 0,
        updated: null,
      },
      [MASTER],
    );

  for (const { path, size } of entries) {
    if (!path.startsWith('knowledge/') || !path.endsWith('.md') || baseName(path) === 'README.md') continue;
    const text = read(path);
    const fm = parseFrontmatter(text);
    const product =
      path.startsWith(`${PRODUCTS_DIR}/`) && baseName(path) !== 'INDEX.md' && !path.slice(PRODUCTS_DIR.length + 1).includes('/');
    node(
      {
        id: path,
        kind: core.has(path) ? 'core' : product ? 'product' : 'knowledge',
        title: fm.title || humanize(baseName(path)),
        description: fm.description ?? '',
        group: core.has(path) ? 'Core' : product ? 'Products' : groupOf(path, 'knowledge', 'Knowledge'),
        ref: product ? `products/${baseName(path).replace(/\.md$/, '')}` : fm.description ? path : null,
        bytes: size,
        updated: fm.updated || null,
      },
      [path],
    );
  }

  for (const { path, size } of entries) {
    if (!path.startsWith('assets/') || baseName(path) === 'README.md') continue;
    const text = path.endsWith('.md') ? read(path) : '';
    const fm = path.endsWith('.md') ? parseFrontmatter(text) : {};
    const row = assetRows[path];
    node(
      {
        id: path,
        kind: core.has(path) ? 'core' : 'asset',
        title: fm.title || row?.title || humanize(baseName(path)),
        description: fm.description || row?.description || '',
        group: baseName(path) === 'INDEX.md' ? 'Assets' : groupOf(path, 'assets', 'Assets'),
        ref: baseName(path) === 'INDEX.md' || /\s/.test(path) ? null : path,
        bytes: size,
        updated: fm.updated || null,
      },
      [path],
    );
  }

  const skillFiles = new Map<string, MapEntry[]>();
  for (const entry of entries) {
    const [top, name = ''] = entry.path.split('/', 2);
    if (top !== SKILLS_DIR) continue;
    const folder = skillFiles.get(name);
    if (folder) folder.push(entry);
    else skillFiles.set(name, [entry]);
  }
  const skills = new Set<string>();
  for (const { path } of entries) {
    const name = SKILL_FILE.exec(path)?.[1];
    if (!name) continue;
    skills.add(name);
    const text = read(path);
    const fm = parseFrontmatter(text);
    const folder = skillFiles.get(name) ?? [];
    node(
      {
        id: path,
        kind: 'skill',
        title: fm.title || humanize(name),
        description: fm.description ?? '',
        group: fm.group || 'Skills',
        ref: `skills/${name}`,
        bytes: folder.reduce((sum, entry) => sum + entry.size, 0),
        updated: fm.updated || null,
      },
      folder.map((entry) => entry.path),
    );
  }

  let looks = MOST_LOOKS;
  /** Whether the map looks one more link up. */
  const look = (): boolean => {
    looks -= 1;
    if (looks < 0) partial = true;
    return looks >= 0 && room >= 0;
  };

  // Edges: CLAUDE.md's imports, then every path a node's text names. A file that exists but is no node is not drawn.
  const edges = new Map<string, BrainEdge>();
  let brokenLinks = 0;
  /** `own`: a text of Madison's own says it. */
  const link = (from: string, to: string, kind: BrainEdge['kind'], own: boolean) => {
    if (from === to || edges.has(`${from}\n${to}`)) return;
    const broken = !nodes.has(to) && !byPath.has(to);
    if (own) {
      // Madison's own texts name files that a company may write: one that is not there yet is no broken link.
      if (!broken) edges.set(`${from}\n${to}`, { from, to, kind, broken });
      return;
    }
    // The links between files that exist come first: a brain with very many missing ones keeps its room for them.
    if (broken && brokenLinks === MOST_BROKEN) partial = true;
    else if (fits(from, to)) {
      if (broken) brokenLinks += 1;
      edges.set(`${from}\n${to}`, { from, to, kind, broken });
    }
  };
  if (nodes.has(MASTER)) for (const path of imports) link(MASTER, path, 'imports', shown.has(MASTER));
  /** The links to assets, after all others. */
  const toAssets: Array<{ from: string; to: string; own: boolean }> = [];
  let assetsCut = false;
  for (const [id, said] of nodeTexts)
    for (const file of said)
      for (const path of mentions(read(file), skills)) {
        const own = shown.has(file);
        if (isAssetFile(path)) {
          if (own || toAssets.length < MOST_LOOKS) toAssets.push({ from: id, to: path, own });
          else assetsCut = true;
          continue;
        }
        if (!own && !look()) break;
        if (nodes.has(path) || !byPath.has(path)) link(id, path, 'mentions', own);
      }

  const learnings = parseLearnings(read(LEARNINGS));
  const learn = (isWanted: (path: string) => boolean) => {
    for (const { files: recordedIn, ...learning } of learnings)
      for (const file of new Set(recordedIn.map(cloudPathOf))) {
        const named = isWanted(file) ? nodes.get(file) : undefined;
        if (named && fits(learning.who, learning.learning, learning.kind)) named.learnings.push(learning);
      }
  };
  learn((path) => !isAssetFile(path));
  // All that the page draws on its map is said now.
  const textsLeftOut = partial;
  partial ||= assetsCut;

  learn(isAssetFile);
  for (const [id, description] of assetDescriptions) if (fits(description)) nodes.get(id)!.description = description;
  for (const { from, to, own } of toAssets) {
    if (!own && !look()) continue;
    if (nodes.has(to) || !byPath.has(to)) link(from, to, 'mentions', own);
  }

  // The files that the map does not draw are named too (a README, a PDF in knowledge/, a script of a skill), and so are links
  // like `[prices](../prices.pdf)`. The page asks before a file is deleted.
  const fileLinks = new Map<string, { from: string; to: string }>();
  for (const { path: from } of workspaceEntries) {
    const text = read(from);
    const add = (to: string) => {
      const key = `${from}\n${to}`;
      if (to !== from && workspace.has(to) && !edges.has(key) && !fileLinks.has(key) && fits(from, to)) fileLinks.set(key, { from, to });
    };
    for (const m of text.matchAll(PATH_MENTION)) {
      if (!look()) break;
      add(m[1] ?? '');
    }
    for (const m of text.matchAll(RELATIVE_LINK)) {
      if (!look()) break;
      add(resolveLink(from, m[1] ?? ''));
    }
  }

  const workspaceMaster = workspaceTexts.get(MASTER) ?? '';
  const company = /^## The company[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(workspaceMaster)?.[1] ?? '';
  const companyFile = workspaceTexts.get(COMPANY_FILE) ?? '';
  // One that is too large to read is not the example.
  const unread = [MASTER, COMPANY_FILE].some((path) => workspace.has(path) && !workspaceTexts.has(path));
  return {
    head: null,
    alwaysLoaded: { bytes: alwaysPaths.reduce((sum, path) => sum + (byPath.get(path)?.size ?? 0), 0) },
    // A brain with no CLAUDE.md and no company file has no company in it either: a new cloud workspace's brain starts empty in R2. (The agent's
    // own brain always has its defaults; there an empty folder is no Madison brain, see apps/server's isStarter.)
    starter:
      !unread &&
      (!workspaceMaster.trim() || company.includes('Not filled in yet.')) &&
      (!companyFile || companyFile.includes(TEMPLATE_LINE)),
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    fileLinks: [...fileLinks.values()],
    textsUnread: workspaceEntries.some(({ path }) => isMapText(path) && !workspaceTexts.has(path)),
    partial,
    textsLeftOut,
  };
}

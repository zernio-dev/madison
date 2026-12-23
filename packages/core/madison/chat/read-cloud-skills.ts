import { brainStore } from '../brain/store';
import type { TreeNode } from '../brain/company-files-types';
import { parseFrontmatter } from '../brain/frontmatter';
import cloudSkills from './cloud-skills.json';
import type { ChatCatalog } from './contract';

type Commands = ChatCatalog['commands'];

const SKILL_FILE = /^skills\/([a-z0-9][a-z0-9_-]*)\/SKILL\.md$/;
/** The most skills of a workspace's own brain that the menu reads. */
const OWN_MAX = 40;
/** The bytes that the menu reads of all of them. Each gets the same part: the front matter is at the start of the file. */
const READ_BUDGET = 1024 * 1024;
const START_BYTES = Math.floor(READ_BUDGET / OWN_MAX);
/** The longest text of a row of the menu. */
const TEXT_MAX = 200;

/** A text of the `/` or the `@` menu, cut to the length of a row. */
export const clip = (text: string): string =>
  text.length > TEXT_MAX
    ? `${text
        .slice(0, TEXT_MAX - 1)
        // Half of a character that takes two places.
        .replace(/[\uD800-\uDBFF]$/, '')
        .trimEnd()}…`
    : text;

const filesOf = (nodes: TreeNode[]): string[] => nodes.flatMap((node) => (node.type === 'folder' ? filesOf(node.children) : [node.path]));

/** The first sentence of a skill's description, as madison-agentd's menu shows it. */
const firstSentence = (text: string): string => clip(/^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text);

/** The start of a file as text, or null for one that is not text. A character that the cut splits is left out. */
function textOf(start: Uint8Array): string | null {
  if (start.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(start, { stream: true });
  } catch {
    return null;
  }
}

/** The workspace's own skills by name; null for one that is kept out of the menu (`user-invocable: false`), also in place of Madison's. */
async function ownSkills(): Promise<Map<string, Commands[number] | null>> {
  const store = await brainStore();
  if (!store.getStart) return new Map();
  const getStart = store.getStart.bind(store);
  const paths = filesOf((await store.tree()).children).filter((path) => SKILL_FILE.test(path));
  const found = await Promise.all(
    paths.slice(0, OWN_MAX).map(async (path): Promise<[string, Commands[number] | null]> => {
      const start = await getStart(path, START_BYTES);
      const name = SKILL_FILE.exec(path)![1]!;
      const text = start && textOf(start);
      // A front matter that goes on past the start: what it says about the menu is not known.
      if (text === null || (start!.length === START_BYTES && text.startsWith('---') && !text.includes('\n---', 3))) return [name, null];
      const front = parseFrontmatter(text);
      if (front['user-invocable'] === 'false') return [name, null];
      const skill = {
        name,
        kind: 'skill',
        title: clip(front.title || name.charAt(0).toUpperCase() + name.slice(1).replaceAll('-', ' ')),
        description: firstSentence(front.description ?? ''),
        hint: clip(front['argument-hint'] ?? '') || null,
        group: clip(front.group || 'Skills'),
      };
      return [name, skill];
    }),
  );
  return new Map(found);
}

/**
 * The skills that a cloud chat has, for its `/` menu: Madison's (cloud-skills.json, made from `defaults/skills` for the tools of a cloud
 * chat; a test of apps/server keeps it true) and the workspace's own, which replace one of the same name. As the agent sees them in
 * its sandbox. A brain that cannot be read leaves Madison's.
 */
export async function readCloudSkills(onError: (error: unknown) => void): Promise<Commands> {
  const own = await ownSkills().catch((error: unknown) => {
    onError(error);
    return new Map<string, Commands[number] | null>();
  });
  return [
    ...(cloudSkills as Commands).filter((skill) => !own.has(skill.name)),
    ...[...own.values()].filter((skill) => skill !== null),
  ].sort((a, b) => a.group.localeCompare(b.group) || a.title.localeCompare(b.title));
}

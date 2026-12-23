// The note about what a person picked in the chat's `/` and `@` menus, which the model reads ahead of the message, as madison-agentd writes it
// (packages/chat-tools/src/tokens.ts). A name counts when the agent's folder has its file now: Madison's defaults, the brain and what
// this chat staged. The rest of the text is only text.

import {
  CHAT_TOOLS,
  type Command,
  MEDIA_TYPES,
  messageTokens,
  productFile,
  recordRef,
  type RecordRef,
  type Reference,
  skillFile,
  STANDS_FOR,
  tokenNote,
} from '@madison/chat-tools';
import { filesThere } from './brain-copy.ts';
import type { ContainerLike } from './ports.ts';

/** The most names of one message, of each kind. */
const MAX_NAMES = 20;
const SKILL_REF = /^skills\/[a-z0-9][a-z0-9_-]*$/;
const PRODUCT_REF = /^products\/[a-z0-9][a-z0-9-]*$/;
const FILE_REF = /^(?:knowledge|assets)\//;

const titleOf = (path: string): string => {
  const words = path
    .slice(path.lastIndexOf('/') + 1)
    .replace(/\.[a-z0-9]+$/i, '')
    .replaceAll(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const isTool = (name: string): boolean => (CHAT_TOOLS as readonly string[]).includes(name) && !Object.hasOwn(STANDS_FOR, name);

/** The file of a reference and its kind; null for a text that is no reference to a file of the brain. */
function fileOf(ref: string): { kind: Reference['kind']; path: string } | null {
  if (ref.split('/').some((part) => part === '' || part.startsWith('.'))) return null;
  if (SKILL_REF.test(ref)) return { kind: 'skill', path: skillFile(ref.slice('skills/'.length)) };
  if (PRODUCT_REF.test(ref)) return { kind: 'product', path: productFile(ref) };
  return FILE_REF.test(ref) ? { kind: ref.startsWith('assets/') ? 'asset' : 'knowledge', path: ref } : null;
}

/** The note for `text`, or null when it names nothing that is there. */
export async function messageNote(container: ContainerLike, text: string): Promise<string | null> {
  const names = messageTokens(text);
  const commands = [...new Set(names.commands)].slice(0, MAX_NAMES);
  const refs = names.references.slice(0, MAX_NAMES);
  const files = [
    ...commands.filter((name) => !isTool(name)).map(skillFile),
    ...refs.flatMap(({ raw, bare }) => [raw, bare]).flatMap((ref) => fileOf(ref)?.path ?? []),
  ];
  const there = await filesThere(container, [...new Set(files)]);
  const picked: Command[] = commands.flatMap((name) => {
    const kind = isTool(name) ? ('tool' as const) : there.has(skillFile(name)) ? ('skill' as const) : null;
    return kind ? [{ name, kind, title: titleOf(name), description: '', hint: null, group: '' }] : [];
  });
  const references = new Map<string, Reference>();
  const records = new Map<string, RecordRef>();
  for (const { raw, bare } of refs) {
    const ref = [raw, bare].find((one) => there.has(fileOf(one)?.path ?? ''));
    const record = recordRef(bare);
    if (ref) {
      const { kind } = fileOf(ref)!;
      const type = kind === 'asset' ? (MEDIA_TYPES[/\.[^./]+$/.exec(ref)?.[0].toLowerCase() ?? ''] ?? null) : null;
      references.set(ref, { ref, kind, title: titleOf(ref), description: '', group: '', mediaType: type });
    } else if (record) records.set(record.ref, record);
  }
  return tokenNote({ commands: picked, references: [...references.values()], records: [...records.values()] });
}

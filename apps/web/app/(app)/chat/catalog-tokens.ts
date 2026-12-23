import type { ChatCatalog } from '@madison/core/madison';
import { formatMoment } from '@madison/core/madison/format';
import { parseRecordRef, RECORD_KINDS } from '@madison/core/madison/chat/record-references';
import { browserTimeZone } from './chat-api';

export const EMPTY_CATALOG: ChatCatalog = { commands: [], references: [] };

/** `token` is what stands in the text: `/name` or `@ref`. */
export interface CatalogEntry {
  token: string;
  /** skill, tool, asset, knowledge, product or a record kind today; madison-agentd may add kinds, so anything else is shown generically. */
  kind: string;
  title: string;
  description: string;
  group: string;
  mediaType: string | null;
}

export interface CatalogTrigger {
  kind: 'command' | 'reference';
  /** Index of the `/` or the `@`. */
  start: number;
  query: string;
}

const MENU_ROWS = 50;
// These follow madison-agentd's own reading of a message (its docs/internals/agent-api.md, "Tokens in a message"): a command or a reference
// at the start or after whitespace, as many as the message holds, a reference minus trailing punctuation.
const COMMAND_AT_CARET = /(?:^|\s)\/(\S*)$/;
const REFERENCE_AT_CARET = /(?:^|\s)@(\S*)$/;
const TOKENS = /(?:^|\s)(\/[a-z0-9][a-z0-9_-]*)(?=\s|$)|(?:^|\s)(@\S+)/g;
const TRAILING_PUNCTUATION = /[.,;:)]+$/;

function commandEntries(catalog: ChatCatalog): CatalogEntry[] {
  return catalog.commands.map((command) => ({
    token: `/${command.name}`,
    kind: command.kind,
    title: command.title,
    description: command.description,
    group: command.group,
    mediaType: null,
  }));
}

const describeReference = ({ description, at, timeZone }: ChatCatalog['references'][number]) =>
  at
    ? `${description} · ${formatMoment({ iso: at, timeZone: browserTimeZone(), accountTimeZones: timeZone ? [timeZone] : [] })}`
    : description;

/** The entries of each catalog read: every message of a chat asks for them at each draw, and a date costs too much to write each time. */
const entriesOfCatalog = new WeakMap<ChatCatalog, CatalogEntry[]>();

function referenceEntries(catalog: ChatCatalog): CatalogEntry[] {
  const known = entriesOfCatalog.get(catalog);
  if (known) return known;
  const entries = catalog.references.map((reference) => ({
    token: `@${reference.ref}`,
    kind: reference.kind,
    title: reference.title,
    description: describeReference(reference),
    group: reference.group,
    mediaType: reference.mediaType,
  }));
  entriesOfCatalog.set(catalog, entries);
  return entries;
}

const SHORT_ID_LENGTH = 8;

/** The catalog lists only the latest records and no keyword item, so an older message's record token is named from the token alone. */
function unlistedRecordEntry(token: string): CatalogEntry | null {
  const record = token.startsWith('@') ? parseRecordRef(token.slice(1)) : null;
  if (!record) return null;
  const title = `${RECORD_KINDS[record.kind].label} ${record.id.slice(0, SHORT_ID_LENGTH)}`;
  return { token, kind: record.kind, title, description: '', group: '', mediaType: null };
}

export function findTrigger({ text, caret }: { text: string; caret: number }): CatalogTrigger | null {
  const before = text.slice(0, caret);
  const command = COMMAND_AT_CARET.exec(before);
  if (command) return { kind: 'command', start: caret - command[1].length - 1, query: command[1] };
  const reference = REFERENCE_AT_CARET.exec(before);
  return reference ? { kind: 'reference', start: caret - reference[1].length - 1, query: reference[1] } : null;
}

// Products and skills are what staff reference most, so they lead the @ menu whatever the query, then Madison's records; the other groups follow by name.
const LEADING_REFERENCE_GROUPS = ['Products', 'Skills', 'Alerts', 'Reports', 'Signals', 'Changes'];

function referenceGroupOrder(group: string): number {
  const leading = LEADING_REFERENCE_GROUPS.indexOf(group);
  return leading === -1 ? LEADING_REFERENCE_GROUPS.length : leading;
}

/** Lower is closer: the token's start, then a word of the title or a path segment, then anywhere in the token, the title, the description. */
function rank({ entry, query }: { entry: CatalogEntry; query: string }): number | null {
  if (!query) return 0;
  const name = entry.token.slice(1).toLowerCase();
  const title = entry.title.toLowerCase();
  if (name.startsWith(query)) return 0;
  if (title.split(/\s+/).some((word) => word.startsWith(query)) || name.split('/').some((segment) => segment.startsWith(query))) return 1;
  if (name.includes(query)) return 2;
  if (title.includes(query)) return 3;
  return entry.description.toLowerCase().includes(query) ? 4 : null;
}

/**
 * Every group gets an equal share of the menu's rows and what a short group leaves goes to the others, earlier groups first,
 * so a long group never pushes the ones after it out of the menu.
 */
function shareRows<Row>({ groups, rows }: { groups: Row[][]; rows: number }): Row[][] {
  const taken = groups.map(() => 0);
  let left = rows;
  while (left > 0) {
    const unfinished = groups.flatMap((group, index) => (taken[index] < group.length ? [index] : []));
    if (unfinished.length === 0) break;
    const share = Math.max(1, Math.floor(left / unfinished.length));
    for (const index of unfinished) {
      const more = Math.min(share, groups[index].length - taken[index], left);
      taken[index] += more;
      left -= more;
    }
  }
  return groups.map((group, index) => group.slice(0, taken[index]));
}

/** The entries the trigger's query matches, each group together: commands with the closest group first, references in their fixed order. */
export function matchCatalog({ catalog, trigger }: { catalog: ChatCatalog; trigger: CatalogTrigger }): CatalogEntry[] {
  const query = trigger.query.toLowerCase();
  const entries = trigger.kind === 'command' ? commandEntries(catalog) : referenceEntries(catalog);
  const groups = new Map<string, Array<{ entry: CatalogEntry; rank: number }>>();
  for (const entry of entries) {
    const ranked = rank({ entry, query });
    if (ranked === null) continue;
    groups.set(entry.group, [...(groups.get(entry.group) ?? []), { entry, rank: ranked }]);
  }
  const best = (rows: Array<{ rank: number }>) => Math.min(...rows.map((row) => row.rank));
  const ordered =
    trigger.kind === 'reference'
      ? [...groups.entries()]
          .sort(([a], [b]) => referenceGroupOrder(a) - referenceGroupOrder(b) || a.localeCompare(b))
          .map(([, rows]) => rows)
      : [...groups.values()].sort((a, b) => best(a) - best(b));
  const closestFirst = ordered.map((rows) => rows.sort((a, b) => a.rank - b.rank).map((row) => row.entry));
  return shareRows({ groups: closestFirst, rows: MENU_ROWS }).flat();
}

/** Replaces the whole token the caret is in, also the part after the caret. */
export function applyPick({ text, trigger, token }: { text: string; trigger: CatalogTrigger; token: string }): {
  text: string;
  caret: number;
} {
  const typedEnd = trigger.start + 1 + trigger.query.length;
  const rest = text.slice(typedEnd).replace(/^\S*/, '');
  const gap = /^[ \t]/.test(rest) ? '' : ' ';
  return { text: `${text.slice(0, trigger.start)}${token}${gap}${rest}`, caret: trigger.start + token.length + 1 };
}

export interface TextPart {
  text: string;
  entry: CatalogEntry | null;
}

/** Only tokens the catalog holds and record tokens are cut out; the parts joined give the text back unchanged. */
export function splitTokens({ text, catalog }: { text: string; catalog: ChatCatalog }): TextPart[] {
  const known = new Map([...commandEntries(catalog), ...referenceEntries(catalog)].map((entry) => [entry.token, entry]));
  const parts: TextPart[] = [];
  let plainFrom = 0;
  for (const match of text.matchAll(TOKENS)) {
    const typed = match[1] ?? match[2];
    const token = known.has(typed) ? typed : typed.replace(TRAILING_PUNCTUATION, '');
    const entry = known.get(token) ?? unlistedRecordEntry(token);
    if (!entry) continue;
    const start = match.index + match[0].length - typed.length;
    if (start > plainFrom) parts.push({ text: text.slice(plainFrom, start), entry: null });
    parts.push({ text: token, entry });
    plainFrom = start + token.length;
  }
  if (plainFrom < text.length || parts.length === 0) parts.push({ text: text.slice(plainFrom), entry: null });
  return parts;
}

/** A token the prompt box already shows as a pill: where it starts in the draft and what it reads. */
export interface DraftPill {
  start: number;
  token: string;
}

/**
 * The draft as the prompt box shows it. A token becomes a pill once it is complete: one the caret is still inside or right after
 * stays text, since it may be the start of a longer name (`/chart` on the way to `/charts`). `pills` are the tokens the box already
 * shows as pills, which stay pills wherever the caret is; a null caret means nothing is being typed, so every token is a pill.
 */
export function segmentDraft({
  text,
  catalog,
  caret,
  pills,
}: {
  text: string;
  catalog: ChatCatalog;
  caret: number | null;
  pills: DraftPill[];
}): TextPart[] {
  const parts: TextPart[] = [];
  let start = 0;
  for (const part of splitTokens({ text, catalog })) {
    const from = start;
    start += part.text.length;
    const beingTyped =
      caret !== null && caret > from && caret <= start && !pills.some((pill) => pill.start === from && pill.token === part.text);
    const entry = beingTyped ? null : part.entry;
    const last = parts.at(-1);
    if (!entry && last && !last.entry) last.text += part.text;
    else if (part.text) parts.push({ text: part.text, entry });
  }
  return parts;
}

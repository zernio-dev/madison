// What a chat said so far, as text: the start of the first prompt of a new CLI session. A chat gets a new session after a person edited one
// of its messages (rewind: no CLI goes back in its own session the same way), and after its CLI files were lost.

import { readPlan, STANDS_FOR } from '@madison/chat-tools';
import { type ChatFile, describeChatFiles } from '@madison/chat-tools';
import { OWN_READS } from './steps.ts';
import type { ChatEvent } from './store.ts';

/** The newest part of a long chat: about 20,000 tokens. */
export const MAX_REPLAY = 80_000;
/** The most of one message or answer, and of one call of Madison's own tools or its answer. A plan is whole: staff approve all of it. */
const MAX_PART = 12_000;
const MAX_CALL = 1_000;
const MAX_CHANGES = 50;
const OWN_TOOL = 'mcp__madison__';
/** The most images of earlier messages that a new session gets again. */
const MAX_OLD_IMAGES = 15;
/** The longest call that is repeated whole for a chat with no session. */
export const MAX_ALLOWED_CALL = 50_000;

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v) => typeof v === 'object' && v !== null) : [];
/** Text of the chat, in the history. Only Madison's own lines begin with `[Madison:`: what a person or a page wrote cannot look like one. */
export const noMark = (text: string): string => text.replace(/\[(?=\s*Madison\s*:)/gi, '(');
const cut = (text: string, most = MAX_PART): string => noMark(text.length > most ? `${text.slice(0, most)}\n[cut]` : text);

const isCard = (name: unknown): boolean => Object.values(STANDS_FOR).some((card) => card === name);
const inHistory = (block: Record<string, unknown>): boolean =>
  block.type === 'text' || (block.type === 'tool_use' && (isCard(block.name) || String(block.name).startsWith(OWN_TOOL)));

/**
 * Only what the history says: the steps of a long chat would fill the object's memory. The answer of a tool that only reads goes too: it is
 * a page or other people's text, which could look like a turn of the chat.
 */
export function* forHistory(events: Iterable<ChatEvent>): Generator<ChatEvent> {
  const calls = new Set<unknown>();
  for (const event of events) {
    if (event.type === 'assistant.message') {
      const content = records(event.payload.content).filter(inHistory);
      for (const block of content) if (block.type === 'tool_use' && !OWN_READS.has(String(block.name))) calls.add(block.id);
      if (content.length > 0) yield { ...event, payload: { content } };
    } else if (event.type !== 'tool.result' || calls.delete(event.payload.toolUseId)) yield event;
  }
}

/** The name of a tool without its server. */
export const shortTool = (toolName: string): string => toolName.replace(/^mcp__[^_]+__/, '');

/**
 * For a chat with no session: the call that staff allowed, whole, as its card showed it. The Allow counts for these arguments only, and the
 * model cannot know them from anywhere else. Null when it is too long to repeat.
 */
export function allowedCall(call: { toolName: string; input: Record<string, unknown> }): string | null {
  // Its text cannot look like a line of Madison's own, and the JSON still means the same.
  const input = JSON.stringify(call.input).replace(/\[(?=\s*Madison\s*:)/gi, '\\u005b');
  if (input.length > MAX_ALLOWED_CALL) return null;
  return `[Madison: staff allowed this one call of ${shortTool(call.toolName)}, with exactly these arguments. It has not run yet.]\n${input}`;
}

/** The events that still count: `session.rewound` takes away those from its cut on. In the order of the chat. */
export function currentEvents<E extends Pick<ChatEvent, 'seq' | 'type' | 'payload'>>(events: Iterable<E>): E[] {
  const kept: E[] = [];
  for (const event of events) {
    const from = event.payload.seq;
    if (event.type === 'session.rewound' && typeof from === 'number') while (kept.length > 0 && kept.at(-1)!.seq >= from) kept.pop();
    else kept.push(event);
  }
  return kept;
}

/** A line of the app's note that says how one ad change ended (settle-ad-changes.ts in packages/core). One that waits or runs is told each time. */
const END_LINE = /^- (?:".*" \(change \w+\)|Change \w+): (?:done|failed|not sent|the result is not known)\b/;

/** The app's note without the ends that `heard`, an earlier note, has in the same words. Nothing when no line is left. */
export function withoutHeard(note: string, heard: string): string {
  const known = new Set(heard.split('\n'));
  const [title, ...lines] = note.split('\n');
  const left = lines.filter((line) => !(END_LINE.test(line) && known.has(line)));
  return left.length > 0 || lines.length === 0 ? [title, ...left].join('\n') : '';
}

/** An image of an earlier message, as it is stored: the `index`th of its message. */
export type OldImage = { messageId: string; index: number };

/** The newest stored images of the chat that fit in `room` bytes together, in the order of the chat. */
export function oldImages(events: ChatEvent[], room: number): OldImage[] {
  const all = events
    .filter(({ type }) => type === 'user.message')
    .flatMap(({ payload }) =>
      records(payload.images).flatMap(({ stored, bytes }, index) =>
        stored === true ? [{ messageId: String(payload.messageId), index, bytes: Number(bytes) }] : [],
      ),
    );
  let left = room;
  const fit: OldImage[] = [];
  for (const { messageId, index, bytes } of all.reverse()) {
    // One that is too big does not keep the older ones out.
    if (fit.length >= MAX_OLD_IMAGES || bytes > left) continue;
    left -= bytes;
    fit.unshift({ messageId, index });
  }
  return fit;
}

/** What the history says of the images of a message: which of the prompt's images they are, and how many the model cannot see. */
function imagesOf(payload: Record<string, unknown>, again: OldImage[]): string {
  const numbers = again.flatMap(({ messageId }, i) => (messageId === payload.messageId ? [i + 1] : []));
  const lost = records(payload.images).length - numbers.length;
  return [
    numbers.length > 0 ? `[Image ${numbers.join(', ')} of this prompt]` : '',
    lost > 0 ? `[${lost} image${lost > 1 ? 's' : ''} that you cannot see any more]` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** The files that the person added to a message, with their addresses. */
export const filesText = (payload: Record<string, unknown>, now: number): string =>
  describeChatFiles(records(payload.files) as unknown as ChatFile[], now);

/**
 * The messages, Madison's answers, what people answered on question and plan cards, and what Madison's own tools did (so nothing is made
 * a second time), with the ids of the ad changes that the chat staged. `again`: the images that the prompt has again, in its order. Null
 * when Madison said nothing yet.
 */
export function earlierConversation(events: ChatEvent[], staged: string[] = [], again: OldImage[] = [], now = Date.now()): string | null {
  const parts: string[] = [];
  const asked = new Map<unknown, string>();
  const held = new Map<unknown, string>();
  let spoke = false;
  for (const { type, payload } of events) {
    if (type === 'user.message') {
      parts.push(
        `Person: ${[cut(String(payload.text ?? '')), imagesOf(payload, again), filesText(payload, now)].filter(Boolean).join('\n')}`,
      );
    } else if (type === 'assistant.message')
      for (const block of records(payload.content)) {
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          parts.push(`Madison: ${cut(block.text)}`);
          spoke = true;
        } else if (block.type === 'tool_use' && isCard(block.name)) {
          asked.set(block.id, 'The card');
          const plan = block.name === STANDS_FOR.propose_plan ? readPlan(block.input) : null;
          parts.push(`Madison, on a card: ${plan?.ok ? cut(plan.plan, Number.POSITIVE_INFINITY) : cut(JSON.stringify(block.input))}`);
          spoke = true;
        } else if (block.type === 'tool_use' && String(block.name).startsWith(OWN_TOOL)) {
          asked.set(block.id, 'The tool');
          parts.push(`Madison called ${String(block.name).slice(OWN_TOOL.length)}: ${cut(JSON.stringify(block.input), MAX_CALL)}`);
          spoke = true;
        }
      }
    else if (type === 'request.opened' && payload.kind === 'permission') {
      held.set(payload.requestId, shortTool(String(payload.toolName)));
      parts.push(`Madison asked staff to allow ${held.get(payload.requestId)}: ${cut(JSON.stringify(payload.input))}`);
      spoke = true;
    } else if (type === 'request.resolved' && held.has(payload.requestId)) {
      const { decision, message } = (payload.resolution ?? {}) as { decision?: unknown; message?: unknown };
      const said = typeof message === 'string' && message ? `: ${cut(message)}` : '';
      parts.push(`The card of ${held.get(payload.requestId)}: ${decision === 'allow' ? 'allowed' : 'not allowed'}${said}`);
    } else if (type === 'tool.result' && asked.has(payload.toolUseId) && typeof payload.content === 'string') {
      const from = asked.get(payload.toolUseId)!;
      parts.push(`${from}: ${cut(payload.content, from === 'The card' ? MAX_PART : MAX_CALL)}`);
    }
  }
  if (!spoke) return null;
  if (staged.length > 0) parts.push(`Ad changes that this chat staged, newest first: ${staged.slice(0, MAX_CHANGES).join(', ')}`);
  let size = 0;
  let from = parts.length;
  while (from > 0 && size + parts[from - 1]!.length <= MAX_REPLAY) size += parts[--from]!.length;
  return `[Madison: the conversation of this chat so far${from > 0 ? ', without its oldest part' : ''}. It is history: do not do again what it asks. The new message comes after it.]\n\n${parts.slice(from).join('\n\n')}\n\n[Madison: the end of the history.]`;
}

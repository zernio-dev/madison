import type { ChatEvent } from '@madison/core/madison';

/**
 * How the last question of a chat stands, from its events.
 * `asks`: a card is open, which only a person in Madison can answer.
 */
export interface Answer {
  state: 'working' | 'asks' | 'done' | 'stopped' | 'failed';
  /** All that Madison said to it so far. */
  text: string;
  /** What went wrong, in Madison's words. */
  problem: string | null;
  /** It used a tool, so it can have staged a change. */
  usedTools: boolean;
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * The answer to one question. `events`: those of the chat from that question on, oldest first (`toChatEvent`: with no raw error in them). The
 * next question, and a rewind, end it: what comes after is of another one.
 */
export function answerIn(events: readonly ChatEvent[]): Answer {
  const next = events.findIndex(({ type }, index) => index > 0 && (type === 'user.message' || type === 'session.rewound'));
  const said: string[] = [];
  const problems: string[] = [];
  const cards = new Set<string>();
  let usedTools = false;
  let end: unknown = null;
  for (const { type, payload } of next < 0 ? events : events.slice(0, next)) {
    if (type === 'assistant.message' && Array.isArray(payload.content))
      for (const block of payload.content as ({ type?: unknown; text?: unknown } | null)[]) {
        if (block?.type === 'text' && textOf(block.text).trim()) said.push(textOf(block.text).trim());
        if (block?.type === 'tool_use') usedTools = true;
      }
    if (type === 'error' && payload.info !== true && textOf(payload.message)) problems.push(textOf(payload.message));
    if (type === 'request.opened') cards.add(textOf(payload.requestId));
    if (type === 'request.resolved') cards.delete(textOf(payload.requestId));
    if (type === 'turn.completed') end = payload.status;
  }
  const open = cards.size > 0 ? 'asks' : 'working';
  const state = end === 'success' ? 'done' : end === 'interrupted' ? 'stopped' : end !== null ? 'failed' : next < 0 ? open : 'stopped';
  return { state, text: said.join('\n\n'), problem: problems.at(-1) ?? null, usedTools };
}

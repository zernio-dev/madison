// The steps of a turn, as the chat shows them on every install: a tool that Madison called, with what it answered. They come from the CLI's
// own output. The charts, cards and changes of Madison's own tools do not: the object stores those itself, when it makes them.

import { STANDS_FOR } from '@madison/chat-tools';
import type { CliCall, CliResult } from './cli.ts';

/** The most steps of one turn: each stays in the chat's log, which a browser reads whole. */
const MAX_STEPS = 200;
/** The most of one answer, and of one call's input. */
const MAX_CONTENT = 8_000;
const MAX_INPUT = 8_000;
const MAX_FIELD = 3_000;

/** Madison's own tools that only read: the object stores no card for them. */
export const OWN_READS: ReadonlySet<string> = new Set([
  'mcp__madison__web_fetch',
  'mcp__madison__list_routines',
  'mcp__madison__read_records',
]);
/** The names of the question and plan cards: the object opens those cards itself, so a call by such a name is none. */
const CARDS: ReadonlySet<string> = new Set(Object.values(STANDS_FOR));
const shown = (name: string): boolean => !CARDS.has(name) && (!name.startsWith('mcp__madison__') || OWN_READS.has(name));

/** Not in the middle of an emoji: half of one is no sign. */
const cut = (text: string, most: number): string =>
  text.length > most ? `${text.slice(0, most).replace(/[\ud800-\udbff]$/, '')}\n[cut]` : text;

function cutInput(input: Record<string, unknown>): Record<string, unknown> {
  if (JSON.stringify(input).length <= MAX_INPUT) return input;
  // Shorter and shorter, so that a call with many long fields still shows its short ones.
  for (const most of [MAX_FIELD, MAX_FIELD / 5, MAX_FIELD / 30]) {
    const short = Object.fromEntries(
      Object.entries(input)
        .slice(0, 20)
        .map(([key, value]) => [key, cut(typeof value === 'string' ? value : JSON.stringify(value), most)]),
    );
    if (JSON.stringify(short).length <= MAX_INPUT) return short;
  }
  return { input: '[too long to show]' };
}

export interface Step {
  name: string;
  input: Record<string, unknown>;
  content: string;
  isError: boolean;
}

/** The steps of one run. `secret`: the run's own token, which its tool addresses hold; it is in no step. */
export class Steps {
  private calls = new Map<string, CliCall>();
  private count = 0;
  private secret: string;

  constructor(secret: string) {
    this.secret = secret;
  }

  called(calls: CliCall[] = []): void {
    for (const call of calls) {
      if (!shown(call.name) || this.count + this.calls.size >= MAX_STEPS) continue;
      // Cleaned before the cut: a cut in the middle of the token would leave its first part.
      this.calls.set(call.id, { ...call, input: cutInput(JSON.parse(this.clean(JSON.stringify(call.input))) as Record<string, unknown>) });
    }
  }

  /** The calls that ended now, each once. */
  ended(results: CliResult[] = []): Step[] {
    return results.flatMap(({ id, content, isError }) => {
      const call = this.calls.get(id);
      if (!call) return [];
      this.calls.delete(id);
      this.count += 1;
      return [{ name: call.name.slice(0, 200), input: call.input, content: cut(this.clean(content), MAX_CONTENT), isError }];
    });
  }

  /** Without the run's own token. */
  clean(text: string): string {
    return text.replaceAll(this.secret, '…');
  }
}

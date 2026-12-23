import type { ChatSession } from '@madison/core/madison';

/** What a chat does now, in the open chat and in the list. Null: it is done, or it has not started. */
export type ChatState = 'working' | 'waiting' | 'failed' | 'stopped' | null;

export const STATE_LABELS: Record<NonNullable<ChatState>, string> = {
  working: 'Working',
  waiting: 'Waiting for you',
  failed: 'Failed',
  stopped: 'Stopped',
};

export type LastTurn = NonNullable<ChatSession['lastTurn']> | null;

/**
 * The one rule for the state of a chat. Its turn is open while subagents still work in the background, so that is `working`. A question
 * or an approval that is open is `waiting`, also when other work of the turn goes on.
 *
 * `asks`: whether a card is open. The open chat knows it from its cards, the list from its row.
 * `sending`: a message of this page is on its way, or its turn starts.
 */
export function chatState({
  status,
  lastTurn = null,
  asks = status === 'waiting',
  sending = false,
}: {
  status: ChatSession['status'];
  lastTurn?: LastTurn;
  asks?: boolean;
  sending?: boolean;
}): ChatState {
  const open = status === 'running' || status === 'waiting' || status === 'queued';
  if (open && asks) return 'waiting';
  if (open || sending) return 'working';
  if (status === 'closed') return null;
  if (lastTurn === 'error') return 'failed';
  return lastTurn === 'interrupted' ? 'stopped' : null;
}

/** The time of the open turn: `since` it began, less `paused`, the time that it waited for a person. `asked`: it waits since then. */
export interface TurnTime {
  since: number;
  paused: number;
  asked: number | null;
}

const two = (value: number) => String(value).padStart(2, '0');

/** `0:07`, `12:40`, `1:02:05`. */
export function clockText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

import type { MessageDraft } from './chat-api';
import { isBusy, type Transcript } from './transcript';

/**
 * A message typed while Madison answers. It waits in the browser and goes out when the turn ends. Its `id` is the
 * message id it is sent under, so a send that is tried again is the same message to the service.
 */
export interface QueuedMessage {
  id: string;
  /** The conversation it was typed in; null while the first message of a new conversation still creates it. */
  sessionId: string | null;
  draft: MessageDraft;
}

/**
 * True from the moment a message is sent until its turn has ended. The status alone is not enough: the message's own
 * event arrives a moment before the status that says the turn runs, and a send in that gap is refused (409).
 * A message the history already held counts only by the status, so an old turn that never ended blocks nothing.
 */
export function turnOpen({ transcript, liveSince }: { transcript: Transcript; liveSince: number }): boolean {
  if (isBusy(transcript)) return true;
  let lastUser = 0;
  let lastTurn = 0;
  for (const item of transcript.items) {
    if (item.kind === 'user') lastUser = Math.max(lastUser, item.seq);
    if (item.kind === 'turn') lastTurn = Math.max(lastTurn, item.seq);
  }
  return lastUser > liveSince && lastUser > lastTurn;
}

export const queuedIn = (queue: QueuedMessage[], sessionId: string | null) => queue.filter((message) => message.sessionId === sessionId);

/** The first message of a new conversation created it: what was queued behind it moves there too. */
export const adoptQueued = (queue: QueuedMessage[], sessionId: string) =>
  queue.map((message) => (message.sessionId === null ? { ...message, sessionId } : message));

/** A message that could not go out goes back to the front, so the order stays as typed. */
export const requeue = (queue: QueuedMessage[], message: QueuedMessage) => [message, ...queue.filter((other) => other.id !== message.id)];

/** One line for the queue: the text, or what the message carries when it has only images. */
export function describeQueued({ text, images }: MessageDraft): string {
  const pictures = images.length === 1 ? '1 image' : `${images.length} images`;
  if (!text) return pictures;
  return images.length > 0 ? `${text} (+ ${pictures})` : text;
}

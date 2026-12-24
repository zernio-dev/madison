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
  /** The new text of a sent message: its place is before all that waits, and it goes also while the others are held (`Hold`). */
  replaces?: true;
  /** It can have gone out already, so it waits for "Send again", whatever else goes out meanwhile. */
  held?: true;
}

/**
 * A failed message of a chat that goes out once more: the chat goes back to before it, and it is sent again. `going`: that runs now.
 * `unsure`: no answer said whether the chat went back, now or at an earlier try. When it did, the message is gone from the chat, so this
 * page keeps it until the chat shows which of the two is true.
 */
export interface SecondTry {
  sessionId: string;
  messageId: string;
  draft: MessageDraft;
  going: boolean;
  unsure: boolean;
}

/** The second tries with this one for its chat. Those of other chats stay. */
export const withTry = (tries: SecondTry[], one: SecondTry): SecondTry[] => [
  ...tries.filter(({ sessionId }) => sessionId !== one.sessionId),
  one,
];
export const withoutTry = (tries: SecondTry[], sessionId: string): SecondTry[] => tries.filter((one) => one.sessionId !== sessionId);

/**
 * A chat whose message was refused for want of a model. That message is older than the ones that wait, so they stay until it went out.
 * `inBox`: it is back in the box; false while it is on its way once more.
 */
export interface Hold {
  sessionId: string | null;
  inBox: boolean;
}

export const holdOf = (holds: Hold[], sessionId: string | null) => holds.find((hold) => hold.sessionId === sessionId) ?? null;

/** The holds with this one for its chat; `inBox` null ends the hold of that chat. The holds of other chats stay. */
export const withHold = (holds: Hold[], sessionId: string | null, inBox: boolean | null): Hold[] => {
  const others = holds.filter((hold) => hold.sessionId !== sessionId);
  return inBox === null ? others : [...others, { sessionId, inBox }];
};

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

/** The message from the box that was refused goes before the ones that wait, and after the new text of an earlier message. */
export const putBeforeWaiting = (queue: QueuedMessage[], message: QueuedMessage) => [
  ...queue.filter(({ replaces }) => replaces),
  message,
  ...queue.filter(({ replaces }) => !replaces),
];

/** A message that could not go out goes back to the front, so the order stays as typed. */
export const requeue = (queue: QueuedMessage[], message: QueuedMessage) => [message, ...queue.filter((other) => other.id !== message.id)];

/** One line for the queue: the text, or what the message carries when it has only images. */
export function describeQueued({ text, images }: MessageDraft): string {
  const pictures = images.length === 1 ? '1 image' : `${images.length} images`;
  if (!text) return pictures;
  return images.length > 0 ? `${text} (+ ${pictures})` : text;
}

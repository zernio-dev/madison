import type { ChatState } from './chat-state';

/** What a conversation row asks of the viewer: its state, and whether Madison wrote since the viewer last looked. */
export interface Attention {
  state: ChatState;
  unread: boolean;
}

/** The viewer's last seen seq per conversation; a conversation missing here has never been opened in this browser. */
export type SeenSeqs = Record<string, number>;

/** `marked` is a chat the viewer marked unread by hand. A chat whose turn is open gets new events all the time: that is no news yet. */
export function attentionOf({
  state,
  lastSeq,
  seenSeq,
  open,
  marked = false,
}: {
  state: ChatState;
  lastSeq: number;
  seenSeq: number | undefined;
  open: boolean;
  marked?: boolean;
}): Attention {
  const turnOpen = state === 'working' || state === 'waiting';
  return { state, unread: !turnOpen && !open && (marked || lastSeq > (seenSeq ?? 0)) };
}

const FOLDER_ORDER = ['waiting', 'working', 'failed'] as const;

/** What a closed folder shows of its chats: the one that needs a person first. A stopped chat asks for nothing. */
export function strongestAttention(conversations: Attention[]): Attention {
  const state = FOLDER_ORDER.find((one) => conversations.some((conversation) => conversation.state === one)) ?? null;
  return { state, unread: conversations.some((conversation) => conversation.unread) };
}

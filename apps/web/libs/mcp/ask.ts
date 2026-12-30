import { getDb } from '@madison/core/db';
import { newDatabaseId } from '@madison/core/api/database-id';
import { logger } from '@madison/core/logger';
import { agentBackend, createChatSession, removeChatSession, sendChatMessage } from '@madison/core/madison';
import { CONFIRMS_AT_ONCE } from '@madison/core/madison/chat/ad-change-ends';
import { type ConfirmedChangesDb, listOnTheirWay, monthBefore } from '@madison/core/madison/chat/confirmed-changes';
import { toChatEvent } from '@madison/core/madison/chat/map-rows';
import {
  findChatSession,
  findLastQuestion,
  findQuestion,
  listChatEvents,
  listChatsOfApps,
} from '@madison/core/madison/repositories/chat.repository';
import { wasNotTaken } from '@madison/core/madison/services/agent-client';

import { afterAnswer } from '@/libs/api/after-answer';

import type { McpCaller } from './caller';
import { type Answer, answerIn } from './answer-in';
import type { ToolAnswer } from './protocol';

/** Claude Code gives a call 60 seconds. An answer that takes longer is read with read_answer: it is in the chat, so nothing is lost. */
const WAIT_MS = 45_000;
const LOOK_EVERY_MS = 1_000;
const EVENTS_PAGE = 500;
/** The list of staged changes asks Zernio, and the answer does not wait long for it. */
const CHANGES_MS = 8_000;
/** A client takes about 25,000 tokens of one answer. */
const TEXT_MAX = 60_000;

export const cut = (text: string, most = TEXT_MAX): string =>
  text.length > most ? `${text.slice(0, most)}\n[cut: the rest is in Madison]` : text;

/** What `work` gives, or null when it takes longer: it goes on, and its answer counts no more. */
export async function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, ms));
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export const chatLink = (caller: McpCaller, chatId: string) => `${caller.site}/chat?conversation=${chatId}`;

const NO_CHAT: ToolAnswer = { data: 'Madison has no such chat. list_chats has their ids.', failed: true };
const ONLY_READ = 'A person started this chat, so an app only reads it. Leave chatId out to start a new chat.';

/** Looks at the chat from the question at `from` on until that question has its end, or a card, or the time is over. */
async function answerFrom(chat: { workspaceId: string; sessionId: string }, from: number, until: number): Promise<Answer> {
  const events: ReturnType<typeof toChatEvent>[] = [];
  for (;;) {
    for (;;) {
      const page = await listChatEvents(getDb(), { ...chat, after: events.at(-1)?.seq ?? from - 1, limit: EVENTS_PAGE });
      events.push(...page.map(toChatEvent));
      if (page.length < EVENTS_PAGE) break;
    }
    const answer = answerIn(events);
    if (answer.state !== 'working' || Date.now() + LOOK_EVERY_MS > until) return answer;
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
}

/** A question of an app. Its id is the id of the message, which is there before anyone took it. */
type Asked = { chatId: string; questionId?: string };
const NOTHING_YET: Answer = { state: 'working', text: '', problem: null, usedTools: false };

/** Why a question was not taken, when that came out after its call had answered: read_answer says it. The last ones, in this process. */
const notTaken = new Map<string, unknown>();
const NOT_TAKEN_MAX = 200;
function noteNotTaken(questionId: string, error: unknown): void {
  notTaken.set(questionId, error);
  if (notTaken.size > NOT_TAKEN_MAX) notTaken.delete(notTaken.keys().next().value!);
}

const HOW_IT_STANDS: Record<Answer['state'], string | null> = {
  working: 'Madison still works on it. Call read_answer with this chatId and questionId to wait for the rest.',
  asks: 'Madison waits for a person: a card is open in this chat. Only a person can answer it, in Madison, at the link. After that, call read_answer with this chatId and questionId.',
  done: null,
  stopped: 'A person stopped this answer.',
  failed: 'This answer ended in an error.',
};

/** How many ad changes of the chat wait for a person; null when that is not known in time. */
const changesWaiting = (workspaceId: string, chatId: string): Promise<number | null> => {
  const count = async () => {
    const { changes } = await agentBackend().listAdChanges({ sessionId: chatId });
    if (changes.length === 0) return 0;
    const db = getDb() as unknown as ConfirmedChangesDb;
    const confirmed = await listOnTheirWay(db, { workspaceId, sessionId: chatId, since: monthBefore(new Date()), limit: CONFIRMS_AT_ONCE });
    return changes.filter(({ id }) => !confirmed.has(id)).length;
  };
  return within(
    CHANGES_MS,
    count().catch(() => null),
  );
};

async function toToolAnswer(
  caller: McpCaller,
  { chatId, questionId }: Asked,
  { state, text, problem, usedTools }: Answer,
): Promise<ToolAnswer> {
  const waiting = usedTools && state !== 'working' ? await changesWaiting(caller.workspaceId, chatId) : 0;
  const note = [
    `chatId: ${chatId}`,
    questionId ? `questionId: ${questionId}` : null,
    `Link: ${chatLink(caller, chatId)}`,
    HOW_IT_STANDS[state],
    waiting === null ? 'Madison could not see whether ad changes wait in this chat. list_ad_changes asks again.' : null,
    waiting
      ? `${waiting === 1 ? 'One ad change waits' : `${waiting} ad changes wait`} in this chat. Nothing has changed in the ad account. Only a person can confirm or discard ${waiting === 1 ? 'it' : 'them'}, in Madison, at the link.`
      : null,
  ];
  return {
    data: cut([text, state === 'failed' || !text ? problem : null].filter(Boolean).join('\n\n') || 'Madison has said nothing yet.'),
    note: note.filter(Boolean).join('\n'),
    ...(state === 'failed' ? { failed: true as const } : {}),
  };
}

/** Sends a message to Madison as this person, through the app, and waits for the answer as long as a client waits. */
export async function askMadison(caller: McpCaller, { message, chatId }: { message: string; chatId?: string }): Promise<ToolAnswer> {
  const until = caller.since + WAIT_MS;
  const { workspaceId, email, app } = caller;
  if (chatId !== undefined) {
    if (!(await findChatSession(getDb(), { workspaceId, sessionId: chatId }))) return NO_CHAT;
    // The agent service has the last word on this (app-chats.ts): it knows a message that is on its way here.
    if (!(await listChatsOfApps(getDb(), { workspaceId, sessionIds: [chatId] })).has(chatId)) return { data: ONLY_READ, failed: true };
  }
  const sessionId = chatId ?? (await createChatSession({ workspaceId, userEmail: email, permissionMode: 'default' })).id;
  const questionId = newDatabaseId();
  const asked = { chatId: sessionId, questionId };
  const sending = sendChatMessage({
    workspaceId,
    sessionId,
    messageId: questionId,
    text: message,
    images: [],
    userEmail: email,
    fromApp: app,
    later: afterAnswer,
  }).then(
    (accepted) => ({ accepted, unsure: false }),
    async (error: unknown) => {
      // The agent may work on it already: nothing is thrown away, and read_answer finds out.
      if (!wasNotTaken(error)) {
        logger.warn('mcp: no answer to a question that was sent', { error });
        return { accepted: null, unsure: true };
      }
      noteNotTaken(questionId, error);
      // Nobody asked for an empty chat: it goes to Deleted.
      if (chatId === undefined) await removeChatSession({ workspaceId, sessionId }).catch(() => {});
      throw error;
    },
  );
  const sent = await within(until - Date.now(), sending);
  if (sent === null) {
    void sending.catch(() => {});
    return toToolAnswer(caller, asked, NOTHING_YET);
  }
  if (sent.unsure) return toToolAnswer(caller, asked, NOTHING_YET);
  if (!sent.accepted) return NO_CHAT;
  return toToolAnswer(caller, asked, await answerFrom({ workspaceId, sessionId }, sent.accepted.seq, until));
}

/**
 * The answer to one question of an app (`questionId`), whatever was asked after it. Without it: to the last message of the chat, of an app or
 * of a person. Waits for one that Madison still works on, or that is still on its way.
 */
export async function readAnswer(caller: McpCaller, asked: Asked): Promise<ToolAnswer> {
  const until = caller.since + WAIT_MS;
  const { chatId, questionId } = asked;
  const chat = { workspaceId: caller.workspaceId, sessionId: chatId };
  for (;;) {
    if (questionId && notTaken.has(questionId)) throw notTaken.get(questionId);
    const session = await findChatSession(getDb(), chat);
    if (!session) return NO_CHAT;
    const question = questionId ? await findQuestion(getDb(), { ...chat, messageId: questionId }) : await findLastQuestion(getDb(), chat);
    if (question) return toToolAnswer(caller, asked, await answerFrom(chat, question.seq, until));
    if (!questionId && session.status === 'idle')
      return { data: 'Nobody has asked anything in this chat yet.', note: `chatId: ${chatId}\nLink: ${chatLink(caller, chatId)}` };
    if (Date.now() + LOOK_EVERY_MS > until) {
      if (!questionId || session.status !== 'idle') return toToolAnswer(caller, asked, NOTHING_YET);
      return {
        data: 'Madison has no such question in this chat. Look in the chat, or ask it again.',
        note: `chatId: ${chatId}\nLink: ${chatLink(caller, chatId)}`,
        failed: true,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
}

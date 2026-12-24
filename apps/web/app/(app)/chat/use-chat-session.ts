'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { ChatEvent, ChatSession, ChatSessionDetail } from '@madison/core/madison';
import { ROTATE_EVENT } from '@madison/core/madison/chat/rotate';
import { leaveWhenSignedOut } from '@/libs/auth/signed-out';
import { failedRequest } from '@/libs/failed-request';
import { NoAnswerError, timedFetch } from '@/libs/timed-fetch';
import { getJson } from '../paged-list';
import { CHAT_API } from './chat-api';
import { applyEvent, emptyTranscript, type Transcript } from './transcript';

const HISTORY_PAGE = 500;
const RECONNECT_MS = [1000, 2000, 5000, 15_000];
/** The waits before the history is asked for again after a dropped connection, such as a change of network. Then the person is told. */
const RELOAD_MS = [1000, 2000, 5000];
/** From this try on, the page asks Madison why the stream does not open: a stream's error says nothing. */
const ASK_WHY_FROM = 3;
/** Shorter than the longest wait between two tries, so that a server that hangs gets an answer here too. */
const ASK_WHY_LIMIT_MS = 10_000;
/** The stream itself is asked this long: one that opens has no end, and says nothing about a refusal. */
const ASK_STREAM_LIMIT_MS = 2_000;
const NO_ANSWER = 'Madison does not answer. This chat goes on by itself when Madison is back.';
/** `error` is left out: EventSource reports a dropped connection under that name too, so it gets its own listener. */
const STREAMED_TYPES = [
  'user.message',
  'session.init',
  'assistant.delta',
  'assistant.message',
  'tool.result',
  'request.opened',
  'request.resolved',
  'mode.changed',
  'session.status',
  'session.mcp',
  'turn.completed',
  'session.staged',
  'session.committed',
  'session.discarded',
  'session.report',
  'session.rewound',
  'session.subagents',
];

/** `connecting` is the first connect after the history loaded; `reconnecting` follows a dropped connection. */
type Connection = 'loading' | 'connecting' | 'live' | 'reconnecting' | 'failed';

interface State {
  /** The session the rest of the state belongs to; a render under another id reads as still loading. */
  sessionId: string | null;
  transcript: Transcript;
  /** The last seq the history held; anything after it arrived live while the conversation was open. */
  liveSince: number;
  connection: Connection;
  error: string | null;
  /** How far this computer's clock is ahead of the server's, in ms: the events have the server's time. */
  clockAhead: number;
}

type Action =
  | { type: 'opened'; sessionId: string | null }
  | { type: 'loaded'; detail: ChatSessionDetail; clockAhead: number }
  | { type: 'event'; event: ChatEvent }
  | { type: 'mode'; permissionMode: ChatSession['permissionMode'] }
  | { type: 'connection'; connection: Connection; error?: string };

const INITIAL: State = {
  sessionId: null,
  transcript: emptyTranscript({ status: 'idle', permissionMode: 'default' }),
  liveSince: 0,
  connection: 'loading',
  error: null,
  clockAhead: 0,
};

function reduce(state: State, action: Action): State {
  if (action.type === 'opened') return { ...INITIAL, sessionId: action.sessionId };
  if (action.type === 'event') return { ...state, transcript: applyEvent(state.transcript, action.event) };
  if (action.type === 'mode') return { ...state, transcript: { ...state.transcript, permissionMode: action.permissionMode } };
  if (action.type === 'connection') return { ...state, connection: action.connection, error: action.error ?? null };
  // The mode is replayed from its events, not seeded from the session row: each message is tagged with the mode it was sent in.
  const start = emptyTranscript({ status: action.detail.session.status, permissionMode: 'default', model: action.detail.session.model });
  const transcript = action.detail.events.reduce(applyEvent, start);
  return { ...state, transcript, liveSince: transcript.lastSeq, connection: 'connecting', error: null, clockAhead: action.clockAhead };
}

async function loadHistory(sessionId: string): Promise<{ detail: ChatSessionDetail; clockAhead: number }> {
  const detail = await getJson<ChatSessionDetail>(`${CHAT_API}/sessions/${sessionId}?limit=${HISTORY_PAGE}`);
  // The app of before a deploy says no time.
  const clockAhead = Date.now() - (Date.parse(detail.now) || Date.now());
  let page = detail.events;
  while (page.length === HISTORY_PAGE) {
    const after = page[page.length - 1].seq;
    page = (await getJson<ChatSessionDetail>(`${CHAT_API}/sessions/${sessionId}?after=${after}&limit=${HISTORY_PAGE}`)).events;
    detail.events.push(...page);
  }
  return { detail, clockAhead };
}

const parseEvent = (message: Event): ChatEvent | null => {
  if (!(message instanceof MessageEvent) || typeof message.data !== 'string') return null;
  try {
    return JSON.parse(message.data) as ChatEvent;
  } catch {
    return null;
  }
};

/** The last event that a stream sent before the server ended it, or null when it does not say. */
const rotatedAfter = (message: Event): number | null => {
  const after = (parseEvent(message) as { after?: unknown } | null)?.after;
  return typeof after === 'number' && Number.isSafeInteger(after) ? after : null;
};

/**
 * History comes from Postgres, then the stream replays whatever the app has not stored yet and stays live.
 * Every reconnect resumes after the last stored seq applied, so a dropped connection loses nothing and repeats nothing.
 */
export function useChatSession(
  sessionId: string | null,
): Omit<State, 'sessionId'> & { assumeMode: (permissionMode: ChatSession['permissionMode']) => void; reload: () => void } {
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const [reloads, setReloads] = useState(0);
  /** Opens the chat again, after its history did not load. */
  const reload = useCallback(() => setReloads((count) => count + 1), []);
  const lastSeq = useRef(0);

  useEffect(() => {
    let closed = false;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    /** Counts up at each question and at each stream that opens: an answer counts only while its number is the last one. */
    let question = 0;
    let problem: string | undefined;

    const receive = (event: ChatEvent) => {
      if (event.seq !== null) lastSeq.current = Math.max(lastSeq.current, event.seq);
      dispatch({ type: 'event', event });
    };
    const streamUrl = () => `${CHAT_API}/sessions/${sessionId}/stream?after=${lastSeq.current}`;
    const connect = () => {
      if (closed) return;
      source = new EventSource(streamUrl());
      source.onopen = () => {
        attempt = 0;
        question += 1;
        problem = undefined;
        dispatch({ type: 'connection', connection: 'live' });
      };
      for (const type of STREAMED_TYPES) {
        source.addEventListener(type, (message) => {
          const event = parseEvent(message);
          if (event) receive(event);
        });
      }
      // The server ends each stream before its time limit, and one that has more than it keeps for a reader: reconnect at once, it is
      // no dropped connection. `after` counts the events that this page does not know, so it never asks for them again.
      source.addEventListener(ROTATE_EVENT, (message) => {
        const after = rotatedAfter(message);
        if (after !== null) lastSeq.current = Math.max(lastSeq.current, after);
        source?.close();
        connect();
      });
      source.addEventListener('error', (message) => {
        const event = parseEvent(message);
        if (event) return receive(event);
        source?.close();
        dispatch({ type: 'connection', connection: 'reconnecting', error: problem });
        retry = setTimeout(connect, RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)]);
        attempt += 1;
        if (attempt >= ASK_WHY_FROM) void askWhy();
      });
    };
    /**
     * Why the stream does not open. A signed-out person goes to the sign-in page. A refusal (the chat is deleted, or the person is no
     * member any more) ends the tries, in the route's words. No answer, or a failure of the server: Madison is away, and the tries go on.
     * When the chat itself is there, the stream says whether the person has too many chats open.
     */
    const askWhy = async () => {
      const asked = (question += 1);
      const response = await timedFetch(`${CHAT_API}/sessions/${sessionId}?limit=1`, {
        cache: 'no-store',
        limitMs: ASK_WHY_LIMIT_MS,
      }).catch(() => null);
      // Only Madison's own words end the tries: a 403 of a proxy or a firewall can pass.
      const refused = response !== null && [401, 403, 404].includes(response.status);
      const words = refused ? (await failedRequest(response, { fallback: '' })).message : '';
      // Another chat is open, the stream opened meanwhile, or a newer question is out.
      if (closed || question !== asked) return;
      if (response) leaveWhenSignedOut(response);
      if (words) {
        closed = true;
        clearTimeout(retry);
        source?.close();
        dispatch({ type: 'connection', connection: 'failed', error: words });
        return;
      }
      let full: string | undefined;
      if (response?.ok) {
        const stream = await timedFetch(streamUrl(), { cache: 'no-store', limitMs: ASK_STREAM_LIMIT_MS }).catch(() => null);
        if (stream?.status === 429) full = (await failedRequest(stream, { fallback: '' })).message || undefined;
        if (closed || question !== asked) return;
      }
      problem = response?.ok ? full : NO_ANSWER;
      dispatch({ type: 'connection', connection: 'reconnecting', error: problem });
    };

    lastSeq.current = 0;
    dispatch({ type: 'opened', sessionId });
    if (!sessionId) return undefined;
    const load = (tries = 0) =>
      loadHistory(sessionId)
        .then(({ detail, clockAhead }) => {
          if (closed) return;
          lastSeq.current = detail.events.reduce((max, event) => Math.max(max, event.seq ?? 0), 0);
          dispatch({ type: 'loaded', detail, clockAhead });
          connect();
        })
        .catch((error: Error) => {
          if (closed) return;
          const dropped = error instanceof NoAnswerError && !error.late;
          if (dropped && tries < RELOAD_MS.length) {
            retry = setTimeout(() => void load(tries + 1), RELOAD_MS[tries]);
            return;
          }
          dispatch({ type: 'connection', connection: 'failed', error: error.message });
          if (dropped) window.addEventListener('online', reload, { once: true });
        });
    void load();

    return () => {
      closed = true;
      clearTimeout(retry);
      window.removeEventListener('online', reload);
      source?.close();
    };
  }, [sessionId, reloads, reload]);

  /** The mode the service just confirmed over HTTP, shown until its `mode.changed` event arrives on the stream. */
  const assumeMode = useCallback((permissionMode: ChatSession['permissionMode']) => dispatch({ type: 'mode', permissionMode }), []);
  return { ...(state.sessionId === sessionId ? state : INITIAL), assumeMode, reload };
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import type { AgentLogin } from '@madison/core/madison/agent-login';

import { getJson, MADISON_QUERY_KEY, postJson } from '../paged-list';

const CLAUDE_LOGIN_API = '/api/claude-login';
export const CLAUDE_LOGIN_KEY = [...MADISON_QUERY_KEY, 'claude-login'];

/** `command`: what a person runs in a terminal to sign in with their Claude subscription, as this install needs it. */
type Answer = { login: AgentLogin | null; command: string | null };

/** What to do when the login works again. `auto`: the page goes on by itself, and no person pressed a button. */
export type OnSignedIn = (how: { auto: boolean }) => Promise<void> | void;

/** While a sign-in is open on the page: how often the page asks what the agent service knows. */
export const SIGN_IN_LOOK_MS = 4_000;
/**
 * How often the page has the agent service look at its login. Without Docker nothing else tells it of a sign-in in the terminal. In
 * Docker, scripts/setup does, so this is for a check that had no clear answer.
 */
export const SIGN_IN_CHECK_MS = { computer: 10_000, docker: 60_000 } as const;

const read = () => getJson<Answer>(CLAUDE_LOGIN_API);
/** Claude's own login also where Madison runs on another provider: a chat that started on Claude stays on it, and still needs it. */
export const readClaude = () => getJson<Answer>(`${CLAUDE_LOGIN_API}?of=claude`);
const WATCH_KEY = [...CLAUDE_LOGIN_KEY, 'watch'];
const check = () => postJson<Answer>(CLAUDE_LOGIN_API, {});

/** The Claude login as the agent service last knew it. A service that cannot be reached is not a login problem: no data. */
export function useClaudeLogin() {
  return useQuery({
    queryKey: CLAUDE_LOGIN_KEY,
    queryFn: read,
    select: ({ login }) => login,
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
    retry: false,
  });
}

/**
 * Follows an open sign-in until the login works: the page goes on by itself. `onSignedIn` runs once, and only when this page saw
 * the login needed first: a card of an old failure whose login works again already does nothing by itself (`works` is then true,
 * and the card has a button). `proof`: only when Claude answered with the new login, for what must not run on a guess. A tab in the background asks nothing, and looks again when it is shown. `follow` off: it reads once,
 * for the command.
 */
export function useSignInWatch({
  enabled = true,
  follow,
  proof = false,
  onSignedIn,
}: {
  enabled?: boolean;
  follow: boolean;
  proof?: boolean;
  onSignedIn?: OnSignedIn;
}) {
  const queryClient = useQueryClient();
  const [since] = useState(() => Date.now());
  const { data, dataUpdatedAt } = useQuery({
    queryKey: WATCH_KEY,
    queryFn: readClaude,
    enabled,
    // What the page knew before is from before the failure.
    staleTime: 0,
    refetchInterval: follow ? SIGN_IN_LOOK_MS : false,
    retry: false,
  });
  const state = data && dataUpdatedAt >= since ? data.login?.state : undefined;
  // After a start, the agent service says "ok" of a login that Claude refuses too.
  const goesOn = state === 'ok' && (!proof || data?.login?.proven === true);

  // `unknown`: the check of a start had no answer, and the service does not try again by itself.
  const checkEvery =
    enabled && follow && (state === 'needed' || state === 'unknown') && data?.login ? SIGN_IN_CHECK_MS[data.login.setup] : null;
  useEffect(() => {
    if (checkEvery === null) return;
    let asking = false;
    const timer = setInterval(() => {
      if (asking || document.visibilityState === 'hidden') return;
      asking = true;
      check()
        .then(
          (answer) => queryClient.setQueryData(WATCH_KEY, answer),
          () => undefined,
        )
        .finally(() => (asking = false));
    }, checkEvery);
    return () => clearInterval(timer);
  }, [checkEvery, queryClient]);
  // The chat's own look at the login (useClaudeLogin) learns it at once.
  useEffect(() => {
    if (state === 'ok') void queryClient.invalidateQueries({ queryKey: CLAUDE_LOGIN_KEY, exact: true });
  }, [state, queryClient]);

  const sawNeeded = useRef(false);
  const signedIn = useRef(onSignedIn);
  useEffect(() => {
    signedIn.current = onSignedIn;
  });
  useEffect(() => {
    if (!enabled) return;
    if (state === 'needed') sawNeeded.current = true;
    if (!goesOn || !sawNeeded.current) return;
    sawNeeded.current = false;
    void signedIn.current?.({ auto: true });
  }, [enabled, state, goesOn]);

  return { login: data?.login ?? null, command: data?.command ?? null, works: state === 'ok' };
}

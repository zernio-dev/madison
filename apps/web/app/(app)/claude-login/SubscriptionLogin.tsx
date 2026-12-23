'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { ClaudeSignInState } from '@madison/core/madison/agent-login';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { ExternalLink, Loader2 } from '@/components/ui/icons';
import { toast } from '@/components/ui/sonner';
import { isThisComputer } from '@/libs/setup/this-computer';

import { SETUP_KEY } from '../setup/use-setup';
import { CLAUDE_LOGIN_KEY, readClaude } from './claude-login-api';
import {
  cancelSubscriptionLogin,
  leaveSubscriptionLogin,
  proveClaudeLogin,
  reachesTheWayBack,
  readSubscriptionLogin,
  startSubscriptionLogin,
} from './subscription-login-api';

/** How often the page asks while the person logs in at Anthropic. */
export const SUBSCRIPTION_LOOK_MS = 2_000;

const FAILED: Record<Extract<ClaudeSignInState, { state: 'failed' }>['reason'], string> = {
  missing: 'Claude Code is not installed in this Madison yet.',
  no_link: 'Claude Code did not start the login.',
  refused: 'The login was refused at Anthropic.',
  expired: 'The time for the login is over.',
  ended: 'The login did not finish.',
};
const NOT_ACCEPTED = 'Claude does not accept this login. Your plan must include Claude Code.';
const NOT_CHECKED = 'You are logged in, but Madison could not check the login with Claude.';
const NOT_CHECKED_NOTICE = 'claude-login-not-checked';
const notHere = (command: string | null) =>
  `This login works only in a browser on the computer that runs Madison. ${command ? `In a terminal on that computer, run ${command} in Madison’s folder, or use` : 'Use'} an Anthropic API key.`;

const wordsOf = (error: unknown) => (error instanceof Error && error.message) || 'The login did not finish.';

type Step =
  | { at: 'button' }
  | { at: 'starting' }
  | { at: 'waiting'; url: string; blocked: boolean }
  | { at: 'checking' }
  /** `next`: what another try does. The login is there after `check` and `last check`: it is only checked again. */
  | { at: 'failed'; why: string; next?: 'check' | 'last check' };

/** Not in a browser on another computer: Anthropic sends that browser back to its own `localhost`, where no Madison runs. */
export function useThisComputer(): boolean {
  const [here, setHere] = useState(false);
  useEffect(() => setHere(isThisComputer(window.location.hostname)), []);
  return here;
}

/** The window opens at the press itself: after a request, a browser takes it for an advertisement and blocks it. */
function openWindow(): Window | null {
  const opened = window.open('about:blank', '_blank', 'popup,width=520,height=760');
  // Anthropic's page gets no way back to this one.
  if (opened) opened.opener = null;
  return opened;
}

/**
 * "Use your Claude subscription": Claude Code's own login, at Anthropic, in a window of its own. The page only opens the link that
 * Claude Code made, and asks how the login ended: no code and no token comes here (docs/user/claude-login.md). Anthropic's page cuts its tie to this page,
 * so this page can neither see that the window was closed nor close it: hence Cancel, and the time limit of the service. The login
 * ends with this page. Show it only with `useThisComputer`.
 */
export function SubscriptionLogin() {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>({ at: 'button' });
  /** Each press and each cancel is a new round: a late answer of the one before changes nothing. */
  const round = useRef(0);

  const open = step.at === 'starting' || step.at === 'waiting';
  useEffect(() => {
    if (!open) return;
    window.addEventListener('pagehide', leaveSubscriptionLogin);
    return () => window.removeEventListener('pagehide', leaveSubscriptionLogin);
  }, [open]);
  const isOpen = useRef(open);
  useEffect(() => {
    isOpen.current = open;
  }, [open]);
  useEffect(
    () => () => {
      round.current += 1;
      if (isOpen.current) leaveSubscriptionLogin();
    },
    [],
  );

  const finish = useCallback(
    async (mine: number, last = false) => {
      setStep({ at: 'checking' });
      try {
        const { login, proof } = await proveClaudeLogin();
        if (round.current !== mine) return;
        // The notice of a check before is not true any more.
        toast.dismiss(NOT_CHECKED_NOTICE);
        if (proof === 'refused' && login?.state === 'needed') return setStep({ at: 'failed', why: NOT_ACCEPTED });
        if (proof !== 'works' && login?.state !== 'ok') {
          // Null: Claude Code did not say that it has a login. If it says so again, only a new login helps.
          if (proof === null && last) return setStep({ at: 'failed', why: FAILED.ended });
          return setStep({ at: 'failed', why: NOT_CHECKED, next: proof === null ? 'last check' : 'check' });
        }
        // As scripts/setup does: with no clear answer, for example with no network, the login counts. The notice opens before the page
        // goes on, which takes this button away, and waits for the person, who can still be in Anthropic's window.
        if (proof === 'unclear')
          toast.warning(NOT_CHECKED, {
            id: NOT_CHECKED_NOTICE,
            duration: Infinity,
            cancel: { label: 'Close', onClick: () => undefined },
          });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: CLAUDE_LOGIN_KEY }),
          queryClient.invalidateQueries({ queryKey: SETUP_KEY }),
        ]);
        // The page around goes on by itself. Where it stays, the button is there again.
        if (round.current === mine) setStep({ at: 'button' });
      } catch (error) {
        if (round.current === mine) setStep({ at: 'failed', why: wordsOf(error), next: 'check' });
      }
    },
    [queryClient],
  );

  const waiting = step.at === 'waiting';
  useEffect(() => {
    if (!waiting) return;
    const mine = round.current;
    let asking = false;
    const look = () => {
      if (asking) return;
      asking = true;
      readSubscriptionLogin()
        .then(
          (signIn) => {
            if (round.current !== mine || signIn.state === 'waiting') return;
            if (signIn.state === 'signed_in') void finish(mine);
            else setStep({ at: 'failed', why: FAILED[signIn.state === 'failed' ? signIn.reason : 'ended'] });
          },
          // The next look asks again; the service has the time limit.
          () => undefined,
        )
        .finally(() => (asking = false));
    };
    const timer = setInterval(look, SUBSCRIPTION_LOOK_MS);
    // A page in the background is asked seldom by its browser.
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [waiting, finish]);

  const start = async () => {
    const mine = ++round.current;
    const opened = openWindow();
    setStep({ at: 'starting' });
    try {
      const signIn = await startSubscriptionLogin();
      if (round.current !== mine) return opened?.close();
      if (signIn.state !== 'waiting') {
        opened?.close();
        return setStep({ at: 'failed', why: FAILED[signIn.state === 'failed' ? signIn.reason : 'ended'] });
      }
      const reached = await reachesTheWayBack(signIn.url);
      if (round.current !== mine) return opened?.close();
      if (!reached) {
        opened?.close();
        cancelSubscriptionLogin().catch(() => undefined);
        const command = await readClaude().then(
          (answer) => answer.command,
          () => null,
        );
        if (round.current !== mine) return;
        return setStep({ at: 'failed', why: notHere(command) });
      }
      if (opened && !opened.closed) opened.location.replace(signIn.url);
      setStep({ at: 'waiting', url: signIn.url, blocked: !opened });
    } catch (error) {
      opened?.close();
      if (round.current === mine) setStep({ at: 'failed', why: wordsOf(error) });
    }
  };

  const cancel = () => {
    round.current += 1;
    setStep({ at: 'button' });
    // Its time limit ends a login that did not hear this.
    cancelSubscriptionLogin().catch(() => undefined);
  };

  if (step.at === 'waiting' || step.at === 'checking')
    return (
      <div className="space-y-3 rounded-md border border-border p-3" role="group" aria-label="Claude subscription">
        <p role="status" className="flex items-center gap-2 text-sm text-foreground">
          <Loader2 aria-hidden className="size-4 shrink-0 animate-spin" />
          {step.at === 'checking'
            ? 'Checking the login…'
            : step.blocked
              ? 'Your browser blocked the window. Open it here:'
              : 'Log in to Claude Code on Anthropic’s page.'}
        </p>
        {step.at === 'waiting' ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild size="sm" variant={step.blocked ? 'default' : 'outline'}>
              <a href={step.url} target="_blank" rel="noopener noreferrer">
                {step.blocked ? 'Open Anthropic’s login' : 'Open it again'}
                <ExternalLink aria-hidden className="size-4" />
              </a>
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </div>
        ) : null}
      </div>
    );
  if (step.at === 'failed')
    return (
      <Callout
        tone="danger"
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void (step.next ? finish(++round.current, step.next === 'last check') : start())}
          >
            Try again
          </Button>
        }
      >
        {step.why}
      </Callout>
    );
  return (
    <Button type="button" size="sm" variant="outline" className="w-fit" loading={step.at === 'starting'} onClick={() => void start()}>
      Use your Claude subscription
    </Button>
  );
}

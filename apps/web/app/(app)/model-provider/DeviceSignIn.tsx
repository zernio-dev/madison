'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { CodexDeviceSignIn, CodexLogin } from '@madison/core/madison/providers/agent-provider';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Copy, ExternalLink, Loader2, SquareCheck } from '@/components/ui/icons';
import { StatusPill, type PillVariant } from '@/components/ui/status-pill';

import { cancelDeviceSignIn, type DeviceAnswer, readDeviceSignIn, startDeviceSignIn } from './device-sign-in-api';
import { checkCodexLogin, type ModelStatus } from './model-api';

/** How often the page asks while the person signs in on OpenAI's page. */
export const DEVICE_POLL_MS = 3_000;

const CODEX_STATE: Record<CodexLogin, { label: string; variant: PillVariant }> = {
  chatgpt: { label: 'Logged in with ChatGPT', variant: 'success' },
  api_key: { label: 'Codex has an API key', variant: 'info' },
  none: { label: 'Not logged in', variant: 'neutral' },
  refused: { label: 'Login expired', variant: 'warning' },
  missing: { label: 'Codex not installed yet', variant: 'neutral' },
  unknown: { label: 'Not checked', variant: 'neutral' },
};

const FAILED: Record<Extract<CodexDeviceSignIn, { state: 'failed' }>['reason'], string> = {
  missing: 'Codex is not installed in this Madison yet. Update Madison, then try again.',
  no_code: 'Codex gave no login code. Try again, or use one of the other ways below.',
  ended: 'The login did not finish, or its code ran out. Try again.',
  expired: 'The code ran out. Try again to get a new one.',
};

const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/** The one-time code, large, with a button that copies it. */
function CodeToType({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    navigator.clipboard.writeText(code).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2_000);
      },
      () => setCopied(false),
    );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code
        className="rounded-sm bg-muted px-3 py-1.5 font-mono text-lg font-semibold tracking-widest text-foreground"
        aria-label="One-time code"
      >
        {code}
      </code>
      <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
        {copied ? <SquareCheck aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
        {copied ? 'Copied' : 'Copy code'}
      </Button>
    </div>
  );
}

/** The terminal command, the fallback: under "Other ways". */
function OtherWays({ model, onChange }: { model: ModelStatus; onChange: (model: ModelStatus) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const check = async () => {
    setBusy(true);
    setProblem(null);
    try {
      onChange(await checkCodexLogin());
    } catch (error) {
      setProblem(errorText(error, 'Madison could not check the login. Try again.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="text-sm text-muted-foreground">
      <summary className="cursor-pointer font-medium text-foreground hover:text-muted-foreground">Other ways</summary>
      <div className="mt-2 space-y-2">
        <p>Run this in a terminal, in Madison&apos;s folder, and follow the steps that it prints:</p>
        {model.codexSignIn ? (
          // The command wraps inside its box: on a phone it is longer than the screen, and it must not make the box wider.
          <code className="block w-fit max-w-full rounded-sm bg-muted px-2 py-1 font-mono text-xs whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
            {model.codexSignIn}
          </code>
        ) : (
          <Callout tone="warning">
            The agent service gives no command now: it does not answer, or it is older than this page. Start or update it, then reload this
            page.
          </Callout>
        )}
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void check()}>
          {busy ? 'Checking…' : 'Check again'}
        </Button>
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
      </div>
    </details>
  );
}

/**
 * The ChatGPT sign-in of Codex, for the one person who runs Madison: a button. The agent service runs Codex's device flow
 * (`codex login --device-auth`) as the user Codex runs as; the page gets OpenAI's link and the one-time code only, then asks until
 * `codex login status` says signed in. The login stays in Codex's folder: it never reaches this page or the agent's commands.
 * The terminal command stays under "Other ways".
 */
export function DeviceSignIn({
  model,
  stated = false,
  onChange,
}: {
  model: ModelStatus;
  /** The row around it says the state of the login. */
  stated?: boolean;
  onChange: (model: ModelStatus) => void;
}) {
  const [signIn, setSignIn] = useState<CodexDeviceSignIn | null>(null);
  // False when the agent service does not offer the button (older, or down): only the other ways are left.
  const [offered, setOffered] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const take = useCallback((answer: DeviceAnswer) => {
    setOffered(answer.signIn !== null);
    setSignIn(answer.signIn);
    if (answer.signIn?.state === 'signed_in') {
      setDone(true);
      if (answer.model) onChangeRef.current(answer.model);
    }
  }, []);

  // A sign-in that runs already (another tab, or a reload) shows its code again.
  useEffect(() => {
    let live = true;
    readDeviceSignIn().then(
      (answer) => {
        if (!live) return;
        // An old result (a sign-in of yesterday) is not news: only one that waits is shown.
        take(answer.signIn?.state === 'waiting' || answer.signIn === null ? answer : { signIn: { state: 'idle' } });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [take]);

  const [away, setAway] = useState(false);
  const waiting = signIn?.state === 'waiting';
  useEffect(() => {
    if (!waiting) return;
    setAway(false);
    const timer = setInterval(() => {
      readDeviceSignIn().then(
        (answer) => {
          setAway(false);
          take(answer);
        },
        () => setAway(true),
      );
    }, DEVICE_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, take]);

  const run = async (action: () => Promise<DeviceAnswer>, failed: string) => {
    setBusy(true);
    setProblem(null);
    setDone(false);
    try {
      take(await action());
    } catch (error) {
      setProblem(errorText(error, failed));
    } finally {
      setBusy(false);
    }
  };

  // A refused key that `codex login` saved is no ChatGPT sign-in that expired.
  const keyOfLogin = model.codexLogin === 'refused' && model.codexLoginRefused === 'api_key';
  const state = keyOfLogin ? { label: 'Key refused', variant: 'danger' as const } : CODEX_STATE[model.codexLogin ?? 'unknown'];
  return (
    <div className="space-y-2" role="group" aria-label="ChatGPT login">
      {stated || model.codexLogin === 'none' ? null : (
        <div className="flex">
          <StatusPill label={state.label} variant={state.variant} />
        </div>
      )}
      {model.codexLogin === 'refused' && !stated ? (
        <p className="text-sm text-foreground">
          {keyOfLogin
            ? 'OpenAI refused the API key that Codex logged in with (codex login). Log in with ChatGPT, or use an API key.'
            : 'Your ChatGPT login has expired. Log in again.'}
        </p>
      ) : null}

      {signIn?.state === 'waiting' ? (
        <div className="space-y-3 rounded-md border border-border p-3" aria-live="polite">
          <div className="space-y-1">
            <p className="text-sm text-foreground">1. Open OpenAI&apos;s page and log in to ChatGPT:</p>
            <a
              href={signIn.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-sm font-medium text-foreground underline underline-offset-2 hover:text-muted-foreground"
            >
              {signIn.url.replace(/^https:\/\//, '')}
              <ExternalLink aria-hidden className="size-4" />
            </a>
          </div>
          <div className="space-y-1">
            <p className="text-sm text-foreground">2. Enter this code there:</p>
            <CodeToType code={signIn.code} />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            <span>
              {away
                ? 'Madison does not answer now. This page asks again by itself.'
                : 'Waiting for you to finish. The code works for 15 minutes.'}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void run(cancelDeviceSignIn, 'Madison could not stop the login. Try again.')}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : offered ? (
        <Button
          type="button"
          size="sm"
          variant={model.codexLogin === 'chatgpt' ? 'outline' : 'default'}
          disabled={busy}
          onClick={() => void run(startDeviceSignIn, 'Madison could not start the login. Try again.')}
        >
          {busy ? 'Starting…' : model.codexLogin === 'chatgpt' ? 'Log in again' : 'Log in with ChatGPT'}
        </Button>
      ) : (
        <Callout tone="warning">This Madison cannot start the login from the page now. Use one of the other ways below.</Callout>
      )}

      {done && signIn?.state === 'signed_in' ? (
        // For a screen reader: the badge above shows it.
        <p role="status" className="sr-only">
          Logged in with ChatGPT.
        </p>
      ) : null}
      {signIn?.state === 'failed' ? <Callout tone="danger">{FAILED[signIn.reason]}</Callout> : null}
      {problem ? <Callout tone="danger">{problem}</Callout> : null}

      <OtherWays model={model} onChange={onChange} />
    </div>
  );
}
